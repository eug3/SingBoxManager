package main

// vps_http.go — /vps/* 接口：台账增删、dry-run 预览、探测、一键部署
//
// 鉴权沿用 /router/* 口径：X-Vault-Key（= VAULT_KEY）或登录会话。
// 部署编排：探测 → 选 99 缓存里的包 → 上传 → 跑脚本 → 回读校验 → 生成 client endpoint。

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// vpsCred 把台账记录转成 SSH 凭据（host 单独传）
func vpsCred(v vpsRec) routerCred {
	return routerCred{Name: v.Name, User: v.User, Password: v.Password, Port: v.Port}
}

// handleVpsList GET /vps/list
func handleVpsList(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	list, err := loadVpsList()
	if err != nil {
		fail(w, 500, "读 VPS 台账失败："+err.Error())
		return
	}
	items := make([]vpsRec, 0, len(list))
	used := []string{}
	for _, v := range list {
		items = append(items, maskVps(v))
		used = append(used, v.AddrPool)
	}
	// 99 缓存里可用的 sing-box 包（部署时按 VPS 的 arch/libc 从中选）
	cache := scanVersionCache()
	pkgs := make([]map[string]any, 0, len(cache))
	for _, c := range cache {
		pkgs = append(pkgs, map[string]any{
			"version": c.Version, "arch": c.Arch, "variant": c.Variant,
			"size": c.Size, "at": c.At,
		})
	}
	writeJSON(w, 200, map[string]any{
		"ok": true, "items": items, "cache": pkgs,
		"nextAddrPool": nextAddrPool(used),
		"autoUpdate":   currentVpsAutoUpdateCfg(),
		"latest":       peekLatestVersions(),
	})
}

// handleVpsSave POST /vps/save —— 只落台账，不连远端
func handleVpsSave(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req vpsReq
	if !readJSON(w, r, &req) {
		return
	}
	old, had := getVps(strings.TrimSpace(req.Host))
	requirePw := !req.AllowNoPassword && !(had && strings.TrimSpace(old.Password) == "" && strings.TrimSpace(req.Password) == "")
	_, rec, err := planFromReqOpts(req, requirePw)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if rec.State == "" {
		rec.State = "new"
	}
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := saveVps(rec); err != nil {
		fail(w, 500, "保存失败："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "item": maskVps(rec)})
}

// handleVpsDelete DELETE /vps?host= —— 只删台账，不动远端
func handleVpsDelete(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	host := strings.TrimSpace(r.URL.Query().Get("host"))
	if host == "" {
		fail(w, 400, "缺少 host")
		return
	}
	if err := deleteVps(host); err != nil {
		fail(w, 500, "删除失败："+err.Error())
		return
	}
	log.Printf("VPS 台账已删除：%s（远端未卸载）", host)
	writeJSON(w, 200, map[string]any{"ok": true})
}

// handleVpsPreview POST /vps/preview —— dry-run：回将执行的脚本与配置，不连 VPS
func handleVpsPreview(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req vpsReq
	if !readJSON(w, r, &req) {
		return
	}
	plan, rec, err := planFromReqOpts(req, false)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	cfg, err := masqueServerConfigJSON(plan)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok": true, "host": rec.Host, "tag": plan.Tag,
		"config": cfg, "script": vpsDeployScript(plan, cfg),
		"probe": vpsProbeScript(plan.ListenPort),
		"note":  "预览不连远端；确认无误后再点「部署」",
	})
}

// vpsProbe 探测一台 VPS 的部署前置条件
type vpsProbe struct {
	Arch        string `json:"arch"`
	Libc        string `json:"libc"`
	Root        bool   `json:"root"`
	HasSystemd  bool   `json:"hasSystemd"`
	PortInUse   bool   `json:"portInUse"`
	PortOwner   string `json:"portOwner"` // none | ours（自己管的 sing-box-masque，可重装）| other:<进程名>
	OS          string `json:"os"`
	Existing    bool   `json:"existing"`
	ExistingVer string `json:"existingVer"`
	Raw         string `json:"raw,omitempty"`
	// Remote 远端已有 masque-server 的配置摘要（不含密码），供前端回填台账
	Remote *vpsProbeRemote `json:"remote,omitempty"`
}

// vpsProbeRemote 探测到的远端现网配置（密码只给"有没有"，不回传）
type vpsProbeRemote struct {
	ListenPort  int    `json:"listenPort"`
	AddrPool    string `json:"addrPool"`
	CertPath    string `json:"certPath"`
	KeyPath     string `json:"keyPath"`
	SNI         string `json:"sni"`
	HasPassword bool   `json:"hasPassword"`
}

// runVpsProbe 连上去跑只读探测
func runVpsProbe(rec vpsRec, listenPort int) (vpsProbe, error) {
	out, err := sshExec(rec.Host, vpsCred(rec), vpsProbeScript(listenPort), nil, 30*time.Second)
	p := vpsProbe{Raw: cleanLine(out)}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(cleanANSI(line))
		switch {
		case strings.HasPrefix(line, "ARCH="):
			p.Arch = strings.TrimPrefix(line, "ARCH=")
		case strings.HasPrefix(line, "LIBC="):
			p.Libc = strings.TrimPrefix(line, "LIBC=")
		case strings.HasPrefix(line, "ROOT="):
			p.Root = strings.TrimPrefix(line, "ROOT=") == "0"
		case strings.HasPrefix(line, "HAS_SYSTEMD="):
			p.HasSystemd = strings.TrimPrefix(line, "HAS_SYSTEMD=") == "1"
		case strings.HasPrefix(line, "PORT_INUSE="):
			p.PortInUse = strings.TrimPrefix(line, "PORT_INUSE=") == "1"
		case strings.HasPrefix(line, "PORT_OWNER="):
			p.PortOwner = strings.TrimPrefix(line, "PORT_OWNER=")
		case strings.HasPrefix(line, "OS="):
			p.OS = strings.TrimPrefix(line, "OS=")
		case strings.HasPrefix(line, "EXISTING="):
			p.Existing = strings.TrimPrefix(line, "EXISTING=") == "1"
		case strings.HasPrefix(line, "EXISTING_VER="):
			p.ExistingVer = strings.TrimPrefix(line, "EXISTING_VER=")
		}
	}
	if p.Arch == "" {
		if err != nil {
			return p, fmt.Errorf("探测失败：%v", err)
		}
		return p, fmt.Errorf("探测失败（拿不到架构）：%s", p.Raw)
	}
	return p, nil
}

// handleVpsProbe POST /vps/probe —— 只连不装
func handleVpsProbe(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req vpsReq
	if !readJSON(w, r, &req) {
		return
	}
	_, rec, err := planFromReq(req)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	p, perr := runVpsProbe(rec, rec.ListenPort)
	if perr != nil {
		fail(w, 502, perr.Error())
		return
	}
	// 探测成功且远端已有部署 → 把现网 masque 配置摘要带回（供「加入台账」直接回填）
	if p.Existing {
		if a, ok := readRemoteMasqueConfig(rec); ok {
			p.Remote = &vpsProbeRemote{
				ListenPort: a.ListenPort, AddrPool: a.AddrPool,
				CertPath: a.CertPath, KeyPath: a.KeyPath, SNI: a.SNI,
				HasPassword: a.Password != "",
			}
		}
	}
	resp := map[string]any{"ok": true, "probe": p}
	if dbRec, had := getVps(rec.Host); had && dbRec.User == rec.User && dbRec.Port == rec.Port && dbRec.Password == rec.Password {
		now := time.Now().UTC().Format(time.RFC3339)
		dbRec.SshVerified = true
		if p.Arch != "" {
			dbRec.Arch = unameArch(p.Arch)
		}
		if p.Libc != "" {
			dbRec.Libc = p.Libc
		}
		if ver := parseSingboxVersion(p.ExistingVer); ver != "" && dbRec.InstalledVersion == "" {
			dbRec.InstalledVersion = ver
		}
		dbRec.LastCheckAt = now
		dbRec.UpdatedAt = now
		if err := saveVps(dbRec); err == nil {
			resp["item"] = maskVps(dbRec)
		}
	}
	writeJSON(w, 200, resp)
}

// adoptedVpsCfg 从远端已有 masque 配置里"接管"的字段：重装时沿用，才不会踢掉现网节点
type adoptedVpsCfg struct {
	Password   string
	CertPath   string
	KeyPath    string
	SNI        string
	ListenPort int
	AddrPool   string
}

// readRemoteConfigRaw 读远端配置原文（优先自定义/已识别 ConfigPath，默认 /etc/sing-box-masque/config.json；读不到返回 false）
func readRemoteConfigRaw(rec vpsRec) (string, bool) {
	layout, _ := resolveVpsLayout(rec)
	out, err := sshExec(rec.Host, vpsCred(rec),
		"cat "+shq(layout.ConfigPath)+" 2>/dev/null", nil, 20*time.Second)
	if err != nil || strings.TrimSpace(out) == "" {
		return "", false
	}
	return out, true
}

// readRemoteMasqueConfig 读远端 /etc/sing-box-masque/config.json 并解析 masque-server 字段。
// 只读；解析不出来就当没接管（返回 false），部署继续走新生成参数。
func readRemoteMasqueConfig(rec vpsRec) (adoptedVpsCfg, bool) {
	out, ok := readRemoteConfigRaw(rec)
	if !ok {
		return adoptedVpsCfg{}, false
	}
	return parseMasqueServerConfig(out)
}

// parseMasqueServerConfig 解析 masque-server 配置（纯函数，便于单测）
func parseMasqueServerConfig(raw string) (adoptedVpsCfg, bool) {
	if strings.TrimSpace(raw) == "" {
		return adoptedVpsCfg{}, false
	}
	var cfg struct {
		Endpoints []struct {
			Type       string   `json:"type"`
			ListenPort int      `json:"listen_port"`
			Address    []string `json:"address"`
			Users      []struct {
				Password string `json:"password"`
			} `json:"users"`
			TLS struct {
				CertPath   string `json:"certificate_path"`
				KeyPath    string `json:"key_path"`
				ServerName string `json:"server_name"`
			} `json:"tls"`
		} `json:"endpoints"`
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return adoptedVpsCfg{}, false
	}
	for _, e := range cfg.Endpoints {
		if e.Type != "masque-server" {
			continue
		}
		a := adoptedVpsCfg{
			CertPath: e.TLS.CertPath, KeyPath: e.TLS.KeyPath, SNI: e.TLS.ServerName,
			ListenPort: e.ListenPort,
		}
		if len(e.Address) > 0 {
			a.AddrPool = e.Address[0]
		}
		if len(e.Users) > 0 {
			a.Password = e.Users[0].Password
		}
		return a, true
	}
	return adoptedVpsCfg{}, false
}

// mergeAdopt 把「接管到的现值」合并进部署计划（纯函数）：密码一律沿用，
// 证书仅在用户没显式给路径时沿用（用户填了就以用户为准），端口/地址池同理。
func mergeAdopt(plan *vpsDeployPlan, a adoptedVpsCfg, userGaveCert bool, userGavePort bool, userGavePool bool) (adopted map[string]any) {
	adopted = map[string]any{}
	if a.Password != "" {
		plan.MasquePassword = a.Password
		adopted["password"] = true
	}
	if !userGaveCert && a.CertPath != "" && a.KeyPath != "" {
		plan.CertMode, plan.CertPath, plan.KeyPath = "existing", a.CertPath, a.KeyPath
		if a.SNI != "" {
			plan.SNI = a.SNI
		}
		adopted["cert"] = a.CertPath
	}
	if !userGavePort && a.ListenPort > 0 {
		plan.ListenPort = a.ListenPort
		adopted["listenPort"] = a.ListenPort
	}
	if !userGavePool && a.AddrPool != "" {
		plan.AddrPool = a.AddrPool
		adopted["addrPool"] = a.AddrPool
	}
	return adopted
}

// pickCachedBinary 从 99 缓存里挑一个匹配 arch/libc 的包（prefer 指定的 version）
func pickCachedBinary(arch, libc, wantVersion string) (cachedVersion, bool) {
	arch = unameArch(arch)
	variant := ""
	if libc == "musl" {
		variant = "musl"
	}
	var cands []cachedVersion
	for _, c := range scanVersionCache() {
		if unameArch(c.Arch) != arch {
			continue
		}
		switch variant {
		case "musl":
			if c.Variant == "musl" {
				cands = append(cands, c)
			}
		default:
			// glibc 优先默认包，实在没有再用 glibc 变体（官方默认就是 glibc 动态链接）
			if c.Variant == "" || c.Variant == "glibc" {
				cands = append(cands, c)
			}
		}
	}
	if wantVersion != "" {
		for _, c := range cands {
			if c.Version == wantVersion {
				return c, true
			}
		}
	}
	if len(cands) == 0 {
		return cachedVersion{}, false
	}
	sort.Slice(cands, func(i, j int) bool {
		if c := compareVersion(cands[i].Version, cands[j].Version); c != 0 {
			return c > 0
		}
		return cands[i].Variant < cands[j].Variant
	})
	return cands[0], true
}

// handleVpsDeploy POST /vps/deploy —— 真部署
func handleVpsDeploy(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req vpsReq
	if !readJSON(w, r, &req) {
		return
	}
	plan, rec, err := planFromReqOpts(req, false)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	t0 := time.Now()
	resp := map[string]any{"ok": false, "host": rec.Host, "tag": plan.Tag}

	// ① 探测
	probe, err := runVpsProbe(rec, plan.ListenPort)
	if err != nil {
		rec.State, rec.LastError = "failed", err.Error()
		rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		_ = saveVps(rec)
		resp["error"] = "探测失败：" + err.Error()
		resp["probe"] = probe
		writeJSON(w, 502, resp)
		return
	}
	rec.SshVerified = true
	resp["probe"] = probe
	if !probe.HasSystemd {
		resp["error"] = "目标没有 systemd，本功能只支持 systemd 的 Linux（Debian/Ubuntu 等）"
		writeJSON(w, 400, resp)
		return
	}
	if !probe.Root {
		resp["error"] = "SSH 用户不是 root，部署需要 root 权限"
		writeJSON(w, 400, resp)
		return
	}
	if probe.PortInUse && probe.PortOwner != "ours" {
		resp["error"] = fmt.Sprintf("UDP %d 被其它进程占用（%s），换个端口或先腾出；我只接管自己装的 sing-box-masque",
			plan.ListenPort, strings.TrimPrefix(probe.PortOwner, "other:"))
		writeJSON(w, 409, resp)
		return
	}

	// 接管已有部署：一次读取同时拿合并底配置与 masque-server 现值，并将沿用值同步回台账记录
	var adopted map[string]any
	baseRaw := ""
	if probe.Existing {
		if raw, ok := readRemoteConfigRaw(rec); ok {
			baseRaw = raw // 作为合并底：保留远端 outbounds/route/dns 等定制
			if a, ok := parseMasqueServerConfig(raw); ok {
				adopted = mergeAdopt(&plan, a,
					req.CertMode == "existing" || strings.TrimSpace(req.CertPath) != "",
					req.ListenPort > 0,
					strings.TrimSpace(req.AddrPool) != "")
				rec.SNI = plan.SNI
				rec.ListenPort = plan.ListenPort
				rec.AddrPool = plan.AddrPool
				rec.CertMode = plan.CertMode
				rec.CertPath = plan.CertPath
				rec.KeyPath = plan.KeyPath
				resp["adopted"] = adopted
				log.Printf("VPS %s 接管已有部署：%v", rec.Host, adopted)
			}
		}
	}

	// 先构建/校验目标配置，避免配置本身报错还白传几十 MB 二进制
	cfg, err := buildMasqueConfig(plan, baseRaw)
	if err != nil {
		resp["error"] = err.Error()
		writeJSON(w, 400, resp)
		return
	}

	// ② 选包（99 缓存）→ 解出二进制
	pkg, ok := pickCachedBinary(probe.Arch, probe.Libc, rec.Version)
	if !ok {
		resp["error"] = fmt.Sprintf("99 缓存里没有匹配 %s/%s 的 sing-box 包，先去「版本管理」下载",
			unameArch(probe.Arch), libcLabel(probe.Libc))
		writeJSON(w, 400, resp)
		return
	}
	rec.Version = pkg.Version
	archive := versionCachePath(pkg.Version, pkg.Arch, pkg.Variant)
	tmp, err := os.MkdirTemp("", "vps-bin-")
	if err != nil {
		fail(w, 500, "建临时目录失败："+err.Error())
		return
	}
	defer os.RemoveAll(tmp)
	binPath := filepath.Join(tmp, "sing-box")
	size, err := extractBinaryFromTarGz(archive, binPath)
	if err != nil {
		resp["error"] = "解包失败：" + err.Error()
		writeJSON(w, 500, resp)
		return
	}
	resp["binary"] = map[string]any{
		"version": pkg.Version, "arch": pkg.Arch, "variant": pkg.Variant,
		"sizeMB": size / (1 << 20),
	}

	// ③ 流式上传二进制（到 /tmp，装完脚本自己清理）
	if upErr := sshUploadFile(rec.Host, vpsCred(rec), vpsUploadPath, "077", binPath, 10*time.Minute); upErr != nil {
		resp["error"] = "上传二进制失败：" + cleanLine(upErr.Error())
		writeJSON(w, 502, resp)
		return
	}

	// ④ 生成脚本并执行
	script := vpsDeployScript(plan, cfg)
	out, scriptErr := sshExec(rec.Host, vpsCred(rec), script+`; rc=$?; rm -f `+vpsUploadPath+`; exit $rc`, nil, 5*time.Minute)
	resp["log"] = strings.TrimSpace(truncOut(cleanANSI(out), 4000))
	resp["secs"] = time.Since(t0).Seconds()

	if !strings.Contains(out, "OK_DEPLOYED") {
		rec.State, rec.LastError = "failed", cleanLine(out)
		rec.LastLog = resp["log"].(string)
		rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		_ = saveVps(rec)
		resp["error"] = deployFailReason(out) + errSuffix(scriptErr)
		writeJSON(w, 502, resp)
		return
	}

	// ⑤ 成功：生成 client endpoint（写进共享节点池的形状）并落台账
	srv := rec.Host
	if strings.TrimSpace(rec.SNI) != "" {
		srv = rec.SNI // 有域名就用域名（SNI 同名，证书才对得上）
	}
	node := masqueClientEndpoint(plan.Tag, srv, rec.SNI, plan.ListenPort, plan.MasquePassword)
	nodeJSON, _ := json.Marshal(node)
	rec.State = "deployed"
	rec.SshVerified = true
	rec.LastError = ""
	rec.LastDeployAt = time.Now().UTC().Format(time.RFC3339)
	rec.LastLog = resp["log"].(string)
	rec.NodeJSON = string(nodeJSON)
	rec.Arch = unameArch(probe.Arch)
	rec.Libc = probe.Libc
	rec.InstalledVersion = pkg.Version
	rec.LastCheckAt = rec.LastDeployAt
	rec.UpdatedAt = rec.LastDeployAt
	if err := saveVps(rec); err != nil {
		log.Printf("警告：部署成功但台账保存失败：%v", err)
	}
	resp["ok"] = true
	resp["node"] = node
	resp["version"] = pkg.Version
	log.Printf("VPS masque 部署成功：%s（%s/%s，节点 %s，%.1fs）",
		rec.Host, pkg.Version, pkg.Variant, plan.Tag, resp["secs"].(float64))
	writeJSON(w, 200, resp)
}

// deployFailReason 把远端标记翻成人话
func deployFailReason(out string) string {
	switch {
	case strings.Contains(out, "MISSING_UPLOAD"):
		return "上传的二进制不见了（可能 /tmp 不可写或被清理）"
	case strings.Contains(out, "MKDIR_FAILED"):
		return "创建目标目录失败（权限或磁盘只读）"
	case strings.Contains(out, "NOT_ROOT"):
		return "SSH 不是 root"
	case strings.Contains(out, "NO_SYSTEMD"):
		return "目标没有 systemd"
	case strings.Contains(out, "INSTALL_FAILED"):
		return "安装二进制失败（磁盘满？权限？）"
	case strings.Contains(out, "VERIFY_FAILED"):
		return "新二进制跑不起来（架构/libc 不匹配）"
	case strings.Contains(out, "CERT_FAILED"):
		return "生成/校验证书失败"
	case strings.Contains(out, "CHECK_FAILED"):
		return "sing-box check 未通过（配置被拒，远端保持原样）"
	case strings.Contains(out, "CFG_WRITE_FAILED"):
		return "写 config.json 失败"
	case strings.Contains(out, "START_FAILED"):
		return "systemd 启动失败"
	case strings.Contains(out, "NOT_ACTIVE"):
		return "服务启动后不是 active 状态"
	case strings.Contains(out, "STALE_SERVICE"):
		return "systemd 重启后进程启动时间未更新（可能未成功加载新二进制）"
	default:
		return "部署失败"
	}
}

// libcLabel 给页面显示
func libcLabel(v string) string {
	if v == "" {
		return "未知 libc"
	}
	return v
}

var ansiRe = regexp.MustCompile(`\x1b\[[0-9;]*[A-Za-z]`)

// cleanANSI 去掉终端颜色/控制序列（sing-box / systemctl 输出常带）
func cleanANSI(s string) string { return ansiRe.ReplaceAllString(s, "") }
