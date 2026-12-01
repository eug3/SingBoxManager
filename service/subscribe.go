package main

// subscribe.go — 订阅：把一份 sing-box 客户端配置（JSON 对象，含 outbounds）以
// <名字>.json 存进 NAS 的 WebEdit/subscribe 目录（规则桶目录的**同级独立目录**，
// 不与 rule-set 混放），对外由 NAS 静态站点公开：
//
//   <SUBSCRIBE_BASE><名字>.json   →   默认 https://router.guaishoudejia.com/subscribe/<名字>.json
//
// 目录由共享配置派生（见 sharecfg.go subscribeShareConfig）：SMB WebEdit/rule-set → WebEdit/subscribe，
// SFTP /volume1/WebEdit/rule-set → /volume1/WebEdit/subscribe，local 同理取同级；首次写入自动建目录。
// 订阅名仍沿用白名单（3..64 位字母数字_-），另外保留若干系统名不可占用。
//
// 接口（主服务 9099；写操作与桶写同口径鉴权 bucketWriteAuth）：
//
//   GET    /subscribe/list          订阅清单（名字/大小/时间/公开 URL）
//   POST   /subscribe/save          落盘 <名字>.json（overwrite 控制是否覆盖）
//   DELETE /subscribe/<名字>         删除 <名字>.json
//   GET    /subscribe/<名字>.json    公开只读（免登录，CORS *；GET/HEAD）
//
// 独立文件端口（files_server.go，默认 :9098）另挂一个同口径的只读 GET /subscribe/。
//
// 环境变量：
//   SUBSCRIBE_BASE       订阅公开 URL 前缀（默认 NAS 静态站点的 subscribe 目录）
//   SUBSCRIBE_SUBDIR     订阅子目录名（默认 subscribe，与规则桶目录同级）
//   SUBSCRIBE_STORE_PATH 直接指定订阅目录（相对共享 / 绝对路径 / 本机目录，按模式解释）
//
// 文件口径：两空格缩进 + 末尾换行（json.Indent 只重排缩进，键顺序与数字/转义按原文保留），
// 与 /publish 的规则桶、/router/apply 的配置写回同一套格式化习惯。

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// defaultSubscribeBase 订阅公开 URL 前缀缺省值（NAS 静态站点的独立 subscribe 目录）
const defaultSubscribeBase = "https://router.guaishoudejia.com/subscribe/"

// subscribeOutboundsMsg 订阅配置缺 outbounds 的统一文案（前端/脚本按这句话提示）
const subscribeOutboundsMsg = "配置缺少 outbounds"

var (
	// 订阅名白名单：3..64 位，首字符字母或数字，其余只允许字母/数字/_/-。
	// 纯文件名（不含 / 与 .），不可能产生子目录，也不会与 .json/.srs 后缀混淆。
	subscribeNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`)
	// 与规则桶撞名的判据：桶名白名单 + 大小写不敏感（RS-TG 会落到 rs-tg 上，同样算撞名）。
	subscribeReservedRe = regexp.MustCompile("(?i)" + bucketRe.String())
	// 共享目录里属于 NAS 站点自己的基础设施文件（不是订阅），既不能列进清单，也不许被覆盖
	subscribeReservedNames = map[string]bool{"manifest": true}
)

// subscribeItem /subscribe/list 的一项：订阅名、字节数、修改时间（RFC3339）、公开 URL。
type subscribeItem struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	Time string `json:"time"`
	URL  string `json:"url"`
}

// ---- 名字与 URL ----

// validSubscribeName 校验订阅名（返回 error 便于 handler 直接 fail 400）。
// 规则：3..64 位、首字符字母或数字、其余只允许字母/数字/_/-；且不得与规则桶同名
// （rs-* / bard-domains，大小写不敏感）——同名会覆盖路由正在拉的规则源。
func validSubscribeName(name string) error {
	if !subscribeNameRe.MatchString(name) {
		return fmt.Errorf("订阅名不合法：%q（3-64 位，以字母或数字开头，只能含字母/数字/_/-）", name)
	}
	if subscribeReservedRe.MatchString(name) {
		return fmt.Errorf("订阅名不能与规则桶重名：%s", name)
	}
	if subscribeReservedNames[strings.ToLower(name)] {
		return fmt.Errorf("订阅名与存储里的系统文件重名：%s", name)
	}
	return nil
}

// subscribeFileName 订阅在共享目录里的文件名：<名字>.json
func subscribeFileName(name string) string { return name + ".json" }

// subscribeBase 当前生效的订阅公开 URL 前缀：读 SUBSCRIBE_BASE，缺省 NAS 静态站点的
// rule-set 目录。每次调用都读环境变量（测试可 t.Setenv 覆盖），返回值保证以 / 结尾，
// 便于直接拼 <名字>.json。
func subscribeBase() string {
	return normalizeSubscribeBase(env("SUBSCRIBE_BASE", defaultSubscribeBase))
}

// normalizeSubscribeBase 规整 URL 前缀：去首尾空白、去掉多余结尾斜杠、补一个 /；
// 空值回退默认值。
func normalizeSubscribeBase(base string) string {
	base = strings.TrimSpace(base)
	if base == "" {
		return defaultSubscribeBase
	}
	return strings.TrimRight(base, "/") + "/"
}

// subscribeURL 订阅的公开 URL：<前缀><名字>.json
func subscribeURL(name string) string { return subscribeBase() + subscribeFileName(name) }

// ---- 配置校验与格式化 ----

// subscribeConfigRaw 把请求里的 config 折算成 JSON 文本。允许两种形态：
//  1. 对象（主用）；
//  2. 「JSON 字符串里再包一层对象」——前端可能直接贴文本，CLI 也常这么传。
//
// 对象形态在 handler 里以 json.RawMessage 传入，数字与转义按原文保留（不经 float64）。
func subscribeConfigRaw(v any) ([]byte, error) {
	var raw []byte
	switch c := v.(type) {
	case nil:
		return nil, errors.New(subscribeOutboundsMsg)
	case json.RawMessage:
		raw = c
	case string:
		raw = []byte(c)
	default: // 其它（map/slice…：测试与内部调用）先序列化成文本，再走同一套校验
		b, err := json.Marshal(c)
		if err != nil {
			return nil, fmt.Errorf("配置无法序列化：%v", err)
		}
		raw = b
	}
	text := bytes.TrimSpace(raw)
	if len(text) == 0 {
		return nil, errors.New(subscribeOutboundsMsg)
	}
	if text[0] == '"' { // 先解一层字符串（配置以 JSON 文本下发的情况）
		var s string
		if err := json.Unmarshal(text, &s); err != nil {
			return nil, fmt.Errorf("配置不是合法 JSON：%v", err)
		}
		text = bytes.TrimSpace([]byte(s))
		if len(text) == 0 {
			return nil, errors.New(subscribeOutboundsMsg)
		}
	}
	return text, nil
}

// normalizeSubscribeConfig 校验并规范化订阅配置：必须是 JSON 对象、且含非空 outbounds
// 数组（sing-box 客户端配置的最低要求），否则返回 error（handler 按 400 回给前端）。
// 输出统一「两空格缩进 + 末尾换行」；json.Indent 只重排缩进，键顺序与数字/转义保持原文，
// 所以人读的 NAS 文件与前端贴进来的顺序一致。
func normalizeSubscribeConfig(v any) ([]byte, error) {
	text, err := subscribeConfigRaw(v)
	if err != nil {
		return nil, err
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(text, &doc); err != nil {
		return nil, fmt.Errorf("配置必须是 JSON 对象：%v", err)
	}
	if doc == nil { // 顶层是 JSON null
		return nil, errors.New("配置必须是 JSON 对象")
	}
	outbounds, ok := doc["outbounds"]
	if !ok {
		return nil, errors.New(subscribeOutboundsMsg)
	}
	var arr []json.RawMessage
	if err := json.Unmarshal(outbounds, &arr); err != nil || len(arr) == 0 {
		return nil, errors.New(subscribeOutboundsMsg)
	}
	var buf bytes.Buffer
	if err := json.Indent(&buf, text, "", "  "); err != nil {
		return nil, fmt.Errorf("配置不是合法 JSON：%v", err)
	}
	buf.WriteByte('\n')
	return buf.Bytes(), nil
}

// ---- 旧文件迁移 ----

// migrateLegacySubscriptions 把「以前存在规则桶目录里的订阅」搬到订阅目录。
//
// 历史原因：订阅最初与规则桶同放 WebEdit/rule-set/，切到独立目录后老文件留在原处，
// 列表（只读订阅目录）就看不见它们。这里按「名字像订阅、内容是配置、且不像规则桶」把
// 老文件搬到新目录：先写新目录再删旧文件；新目录已有同名则跳过（不覆盖新数据）。
// 规则桶（rs-* / bard-domains）、manifest.json、非 .json 一律不动。
//
// 返回 (moved, skipped, err)。可重复调用（幂等）：没有可搬的就 moved=0。
func migrateLegacySubscriptions(ruleFS, subFS ShareFS) (moved, skipped int, err error) {
	ents, lerr := ruleFS.List()
	if lerr != nil {
		return 0, 0, lerr
	}
	existing := map[string]bool{}
	if subEnts, serr := subFS.List(); serr == nil {
		for _, e := range subEnts {
			if !e.IsDir() {
				existing[e.Name()] = true
			}
		}
	}
	for _, e := range ents {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		stem := strings.TrimSuffix(name, ".json")
		if validSubscribeName(stem) != nil {
			skipped++ // 规则桶 / manifest / 其它非订阅文件
			continue
		}
		if existing[name] {
			// 新目录已有同名：删掉旧的副本（内容以新目录为准），避免两处并存
			if rerr := ruleFS.Remove(name); rerr != nil {
				skipped++
				continue
			}
			moved++
			continue
		}
		data, _, rerr := ruleFS.ReadFile(name)
		if rerr != nil {
			skipped++
			continue
		}
		// 必须是 sing-box 配置（含 outbounds 数组）才当作订阅搬走
		var probe struct {
			Outbounds []json.RawMessage `json:"outbounds"`
		}
		if json.Unmarshal(data, &probe) != nil || probe.Outbounds == nil {
			skipped++
			continue
		}
		if werr := subFS.WriteFile(name, data); werr != nil {
			skipped++
			continue
		}
		if rmerr := ruleFS.Remove(name); rmerr != nil {
			skipped++
			continue
		}
		moved++
		existing[name] = true
	}
	return moved, skipped, nil
}

var (
	subscribeMigrateMu   sync.Mutex
	subscribeMigratedFor string // 已成功迁移过的订阅目录描述（换配置后重新迁移）
)

// ensureLegacySubscriptionsMigrated 懒迁移：每次列清单前尝试一次，成功后按目录描述记住不再重复。
func ensureLegacySubscriptionsMigrated() {
	subscribeMigrateMu.Lock()
	defer subscribeMigrateMu.Unlock()
	desc := currentShareCfg().Mode + "|" + currentShareCfg().SMB.Path + "|" + currentShareCfg().SFTP.Path + "|" + currentShareCfg().Local.Dir
	if subscribeMigratedFor == desc {
		return
	}
	ruleFS := currentShareFS()
	subFS := currentSubscribeFS()
	if ruleFS == nil || subFS == nil || ruleFS == subFS {
		return
	}
	if _, _, err := migrateLegacySubscriptions(ruleFS, subFS); err == nil {
		subscribeMigratedFor = desc
	}
}

// ---- 清单 ----

// listSubscribeFiles 列共享目录里的订阅：只认 <合法订阅名>.json（规则桶 rs-*/bard-domains、
// 非 .json 文件、名字不合规的文件全部排除），按名字升序。
// fsys 由调用方给：生产是 currentSubscribeFS()，测试用 localShare + 临时目录（不碰 NAS）。
func listSubscribeFiles(fsys ShareFS) ([]subscribeItem, error) {
	files, err := fsys.List()
	if err != nil {
		return nil, err
	}
	base := subscribeBase()
	items := make([]subscribeItem, 0, len(files))
	for _, fi := range files {
		if fi.IsDir() {
			continue
		}
		name := fi.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		sub := strings.TrimSuffix(name, ".json")
		if validSubscribeName(sub) != nil {
			continue // 名字不合规（含被排除的规则桶）不进清单
		}
		items = append(items, subscribeItem{
			Name: sub,
			Size: fi.Size(),
			Time: fi.ModTime().UTC().Format(time.RFC3339),
			URL:  base + name,
		})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

// ---- 主服务接口 ----

// handleSubscribeList GET /subscribe/list —— 订阅清单（bucketWriteAuth 鉴权）。
// 直接读共享目录现算（与 /rule-set/index 同思路），页面新增/删除订阅后自动跟上；
// 应答带当前 base，前端不必自己拼公开 URL。
func handleSubscribeList(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !bucketWriteAuth(w, r) {
		return
	}
	ensureLegacySubscriptionsMigrated()
	items, err := listSubscribeFiles(currentSubscribeFS())
	if err != nil {
		fail(w, 503, "存储通道不可用："+errText(err))
		return
	}
	// base = 订阅公开前缀；ruleBase = 规则桶公开前缀（前端合成 rule_set 定义时拼 .srs 用，别混用）
	writeJSON(w, 200, map[string]any{
		"ok": true, "base": subscribeBase(), "ruleBase": currentShareCfg().PublicBase, "items": items,
	})
}

// handleSubscribeSave POST /subscribe/save —— 落盘 <名字>.json（bucketWriteAuth 鉴权）。
// body: {"name":string,"config":any,"overwrite":bool}；config 可以是对象，也可以是 JSON 文本。
// 错误语义：400=名字/配置不合法（配置缺 outbounds 时文案就是「配置缺少 outbounds」）；
// 409=同名订阅已存在且 overwrite=false；502=共享写入失败。
func handleSubscribeSave(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !bucketWriteAuth(w, r) {
		return
	}
	var req struct {
		Name      string          `json:"name"`
		Config    json.RawMessage `json:"config"` // RawMessage：数字/转义按原文存，不经过 float64
		Overwrite bool            `json:"overwrite"`
	}
	if err := decodeJSONLimited(r, &req); err != nil {
		fail(w, 400, "bad body: "+err.Error())
		return
	}
	name := strings.TrimSpace(req.Name)
	if err := validSubscribeName(name); err != nil {
		fail(w, 400, err.Error())
		return
	}
	data, err := normalizeSubscribeConfig(req.Config)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	fsys := currentSubscribeFS()
	file := subscribeFileName(name)
	// 已存在且没勾覆盖：409（先 Stat 再用 WriteFile 覆盖，避免调用方误覆盖别人的订阅）
	if _, err := fsys.Stat(file); err == nil && !req.Overwrite {
		fail(w, 409, "订阅已存在："+name)
		return
	}
	if err := fsys.WriteFile(file, data); err != nil {
		fail(w, 502, "写入失败："+errText(err))
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok": true, "name": name, "size": len(data), "url": subscribeURL(name),
	})
}

// handleSubscribeDelete DELETE /subscribe/<名字> —— 删除 <名字>.json（bucketWriteAuth 鉴权）。
// 名字不合法 400、文件不存在 404、删除失败 502；成功回 {ok,name}。
func handleSubscribeDelete(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !bucketWriteAuth(w, r) {
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/subscribe/")
	if err := validSubscribeName(name); err != nil {
		fail(w, 400, err.Error())
		return
	}
	fsys := currentSubscribeFS()
	file := subscribeFileName(name)
	if _, err := fsys.Stat(file); err != nil {
		fail(w, 404, "订阅不存在："+name)
		return
	}
	if err := fsys.Remove(file); err != nil {
		fail(w, 502, "删除失败："+errText(err))
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "name": name})
}

// serveSubscribe GET|HEAD /subscribe/<名字>.json —— 公开只读订阅文件（免登录，CORS *）。
// 路径必须精确是 <合法订阅名>.json（多一段、少后缀都 404，避免拿它当目录浏览）；
// 写应答复用 writeRuleSetData（JSON Content-Type / no-store / Last-Modified / HEAD 无体）。
func serveSubscribe(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/subscribe/")
	if !strings.HasSuffix(rest, ".json") {
		fail(w, 404, "not found")
		return
	}
	name := strings.TrimSuffix(rest, ".json")
	if err := validSubscribeName(name); err != nil {
		fail(w, 404, "not found")
		return
	}
	file := subscribeFileName(name)
	data, info, err := currentSubscribeFS().ReadFile(file)
	if err != nil {
		fail(w, 404, "not found: "+errText(err))
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", "*") // 公开订阅：任意来源可拉
	writeRuleSetData(w, r, file, data, info)
}

// ---- 登录门例外（订阅是给客户端直接拉取的公开资源）----

// subscribePublicPath 主服务里可以免登录的路径：正好是 /subscribe/<合法订阅名>.json。
// 手机/路由上的 sing-box 拉订阅时没有管理台会话，所以这条只读路径必须绕开登录门；
// 其余路径（含 /subscribe/list、/subscribe/save、/subscribe/<名字> 删除）一律照旧走登录门。
func subscribePublicPath(p string) bool {
	rest := strings.TrimPrefix(p, "/subscribe/")
	if rest == p || !strings.HasSuffix(rest, ".json") {
		return false
	}
	return validSubscribeName(strings.TrimSuffix(rest, ".json")) == nil
}

// subscribePublicGate 登录门例外包装：只放行订阅只读路径（GET/HEAD），其余原样交给 loginGate。
// 主服务默认全站登录（见 login.go 的 loginGate），订阅要能被客户端匿名拉取，
// 因此在最外层开这一个最小口子（main.go 的 Handler 用它包 mux）。
func subscribePublicGate(next http.Handler) http.Handler {
	gated := loginGate(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && subscribePublicPath(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		gated.ServeHTTP(w, r)
	})
}
