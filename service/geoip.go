package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// geoip.go — GeoIP 官方 .db → 规则桶一键刷新（POST /rule-set/geoip-refresh）。
//
// 背景：SagerNet 官方（sing-geoip）现在只发 geoip.db / geoip-cn.db（二进制地理库），
// 不再发预编译 .srs。本接口在 99 上把 .db 经 sing-box geoip export 导出成规则源 JSON，
// 再复用 publish.go 的校验/编译链路，成对写回 NAS 桶（rs-cn-ip / rs-hk-ip），
// 两台路由约 60s 内自动拉取。不触碰任何路由 config（local cn_ip/hk_ip 原样保留）。
//
// 只发布共享桶、不自动引用：新桶出现在管理台/共享规则池的可选清单里，
// 由用户在控制台自行决定引用——这是用户 2026-12-03 拍板的口径。

const (
	geoipRelease = "20261112" // 固定已验证版本，避免每次拉 latest 造成漂移
	geoipBaseURL = "https://github.com/SagerNet/sing-geoip/releases/download/" + geoipRelease + "/"
)

// geoipCountry 定义一个地区的下载文件名与产物桶名。
type geoipCountry struct {
	Code   string // cn / hk（geoip export 的位置参数）
	DBFile string // geoip-cn.db / geoip.db
	Bucket string // rs-cn-ip / rs-hk-ip
}

// geoipCountries 支持的地区 → 源/产物映射（纯数据，便于单测）。
var geoipCountries = map[string]geoipCountry{
	"cn": {Code: "cn", DBFile: "geoip-cn.db", Bucket: "rs-cn-ip"},
	"hk": {Code: "hk", DBFile: "geoip.db", Bucket: "rs-hk-ip"},
}

// geoipBucketResult 单桶刷新结果（返回给前端展示）。
type geoipBucketResult struct {
	Country string `json:"country"`
	Bucket  string `json:"bucket"`
	CIDRs   int    `json:"cidrs"`
	JSON    int    `json:"json"`
	SRS     int    `json:"srs"`
	SHA256  string `json:"sha256"`
	Source  string `json:"source"` // 命中的下载来源前缀（镜像/直连）
	Error   string `json:"error,omitempty"`
}

// geoipDownloadURL 返回某地区的下载 URL（纯函数，便于单测）。
func geoipDownloadURL(c geoipCountry) string {
	return geoipBaseURL + c.DBFile
}

// fetchGeoIPDB 下载 .db 到 dest，依次尝试镜像前缀（versionMirrors 末项空=直连）。
// 与 version_cache.go 的 fetchToFile 不同：geoip-cn.db 只有 ~215KB，不能套 1MB 下限。
func fetchGeoIPDB(url, dest string) (source string, size int64, err error) {
	var lastErr error
	for _, prefix := range versionMirrors() {
		full := prefix + url
		req, e := http.NewRequest(http.MethodGet, full, nil)
		if e != nil {
			lastErr = e
			continue
		}
		req.Header.Set("User-Agent", "vault-edit/1.0 (+singbox-manager geoip-refresh)")
		resp, e := downloadClient.Do(req)
		if e != nil {
			lastErr = fmt.Errorf("%s: %w", prefixLabel(prefix), e)
			log.Printf("GeoIP 下载失败（%s）：%v", prefixLabel(prefix), e)
			continue
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			lastErr = fmt.Errorf("%s: HTTP %d", prefixLabel(prefix), resp.StatusCode)
			continue
		}
		f, e := os.Create(dest)
		if e != nil {
			resp.Body.Close()
			return "", 0, e
		}
		n, e := io.Copy(f, resp.Body)
		resp.Body.Close()
		if e == nil {
			e = f.Close()
		} else {
			f.Close()
		}
		if e != nil || n < 1024 { // 至少 1KB，挡住错误页/空文件
			os.Remove(dest)
			lastErr = fmt.Errorf("%s: 内容异常（%d 字节）：%v", prefixLabel(prefix), n, e)
			continue
		}
		return prefixLabel(prefix), n, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("没有可用下载源")
	}
	return "", 0, lastErr
}

// exportGeoIPRules 调 sing-box geoip export 把 .db 导出成规则源 JSON，返回条目总数。
// export 输出形如 {"version":2,"rules":[{"ip_cidr":[...]}]}，经 parseRules 校验后交给 compileRuleSet。
func exportGeoIPRules(country, dbPath, outPath string) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, singBox, "geoip", "export", country, "-f", dbPath, "-o", outPath)
	out, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return 0, fmt.Errorf("geoip export 超时（3 分钟）")
	}
	if err != nil {
		return 0, fmt.Errorf("geoip export 失败：%s", trunc(out, 400))
	}
	data, err := os.ReadFile(outPath)
	if err != nil {
		return 0, fmt.Errorf("读导出结果：%w", err)
	}
	rules, emsg := parseRules(json.RawMessage(data))
	if emsg != "" {
		return 0, fmt.Errorf("导出规则校验失败：%s", emsg)
	}
	n := 0
	for _, r := range rules {
		for _, v := range r {
			if arr, ok := v.([]any); ok {
				n += len(arr)
			}
		}
	}
	return n, nil
}

// refreshOneGeoIP 刷新单个地区：下载→导出→校验编译→成对写回 NAS。
// 全程先在临时目录完成，只有导出与编译都成功才写 NAS，避免失败覆盖旧桶。
func refreshOneGeoIP(c geoipCountry) geoipBucketResult {
	res := geoipBucketResult{Country: c.Code, Bucket: c.Bucket}
	tmp, err := os.MkdirTemp("", "geoip")
	if err != nil {
		res.Error = "临时目录：" + err.Error()
		return res
	}
	defer os.RemoveAll(tmp)

	dbPath := filepath.Join(tmp, c.DBFile)
	src, _, err := fetchGeoIPDB(geoipDownloadURL(c), dbPath)
	if err != nil {
		res.Error = "下载失败：" + err.Error()
		return res
	}
	res.Source = src

	jsonPath := filepath.Join(tmp, c.Bucket+".json")
	cidrs, err := exportGeoIPRules(c.Code, dbPath, jsonPath)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	res.CIDRs = cidrs

	jtxt, err := os.ReadFile(jsonPath)
	if err != nil {
		res.Error = "读规则源：" + err.Error()
		return res
	}
	srs, err := compileRuleSet(jtxt)
	if err != nil {
		res.Error = "编译：" + err.Error()
		return res
	}

	// 规范化 JSON（version=1 + 2 空格缩进 + 末尾换行），与 /publish 口径一致。
	rules, emsg := parseRules(json.RawMessage(jtxt))
	if emsg != "" {
		res.Error = "规则校验：" + emsg
		return res
	}
	doc, _ := json.MarshalIndent(map[string]any{"version": 1, "rules": rules}, "", "  ")
	jnorm := append(doc, '\n')

	fsys := currentShareFS()
	if _, err := fsys.List(); err != nil {
		res.Error = "存储通道不可用：" + err.Error()
		return res
	}
	if err := fsys.WriteFile(c.Bucket+".json", jnorm); err != nil {
		res.Error = "写 json：" + err.Error()
		return res
	}
	if err := fsys.WriteFile(c.Bucket+".srs", srs); err != nil {
		res.Error = "写 srs：" + err.Error()
		return res
	}
	res.JSON, res.SRS = len(jnorm), len(srs)
	res.SHA256 = sha256BytesHex(srs)[:16]
	log.Printf("GeoIP 刷新 %s: cidrs=%d json=%dB srs=%dB sha=%s 来源=%s", c.Bucket, cidrs, len(jnorm), len(srs), res.SHA256, src)
	return res
}

// handleGeoIPRefresh POST /rule-set/geoip-refresh
// body: {"countries":["cn","hk"]} —— 只接受 cn/hk，其余忽略。
// 鉴权同 /publish（VAULT_KEY 或管理台同源）。
func handleGeoIPRefresh(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !publishAllowedOrigin(r) && !vaultKeyEqual(r.Header.Get("X-Vault-Key")) {
		fail(w, 401, "bad key")
		return
	}
	var req struct {
		Countries []string `json:"countries"`
	}
	if err := decodeJSONLimited(r, &req); err != nil {
		fail(w, 400, "bad body: "+err.Error())
		return
	}
	if len(req.Countries) == 0 {
		fail(w, 400, "countries 不能为空")
		return
	}
	// 去重并按固定顺序处理，避免重复下载。
	seen := map[string]bool{}
	order := []string{}
	for _, raw := range req.Countries {
		c := strings.ToLower(strings.TrimSpace(raw))
		if _, ok := geoipCountries[c]; !ok || seen[c] {
			continue
		}
		seen[c] = true
		order = append(order, c)
	}
	if len(order) == 0 {
		fail(w, 400, "countries 只能是 cn / hk")
		return
	}

	results := make([]geoipBucketResult, 0, len(order))
	ok := true
	for _, code := range order {
		res := refreshOneGeoIP(geoipCountries[code])
		results = append(results, res)
		if res.Error != "" {
			ok = false
			log.Printf("GeoIP 刷新失败 %s: %s", code, res.Error)
		}
	}
	writeJSON(w, 200, map[string]any{
		"ok":      ok,
		"results": results,
		"hint":    "两台路由约 60s 内自动刷新；新桶只发布，不自动引用",
	})
}
