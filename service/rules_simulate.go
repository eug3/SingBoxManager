package main

// rules_simulate.go — POST /router/rules/simulate：规则命中模拟的 HTTP 层与规则集读取。
//
// 请求：{host, target, config?}（config 是管理台当前的整份配置文本，草稿优先；
// 不带 config 时回退读路由当前 config.json）。
// 输出：见 rules_sim_match.go 的 simResult。
//
// 规则集读取：
//   - remote：URL 文件名取桶名（rs-* / bard-domains），直接读当前 NAS 共享里的 .json 源；
//     读不到 .json 再尝试同桶 .srs，并使用本机 sing-box decompile 成 JSON。
//   - local：只允许读取路由配置目录（routerConfigPath 的父目录）下的 .json/.srs，
//     经 SSH 取回；.srs 同样用本机 sing-box decompile。
//   - inline：直接用 config 里的 rules[]。
// 只读、不写路由配置、不发起 DNS 查询。

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const maxSimRuleSetBytes = 16 << 20

type ruleSimRequest struct {
	Host   string `json:"host"`
	Target string `json:"target"`
	Config string `json:"config,omitempty"`
}

type ruleSimResponse struct {
	OK   bool   `json:"ok"`
	Host string `json:"host"`
	Name string `json:"name,omitempty"`
	*simResult
	MS int64 `json:"ms"`
}

// handleRouterRulesSimulate POST /router/rules/simulate。
func handleRouterRulesSimulate(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	var req ruleSimRequest
	if !readJSON(w, r, &req) {
		return
	}
	cred, host, ok := requireRouter(w, r, req.Host)
	if !ok {
		return
	}
	t0 := time.Now()
	if _, err := parseSimTarget(req.Target); err != nil {
		fail(w, 400, err.Error())
		return
	}
	cfgText := req.Config
	if strings.TrimSpace(cfgText) == "" {
		var err error
		cfgText, err = remoteReadConfig(host, cred)
		if err != nil {
			fail(w, 502, "读取配置失败: "+err.Error())
			return
		}
	}
	deps := simDeps{
		readShare: func(name string) ([]byte, error) {
			fs := currentShareFS()
			if fs == nil {
				return nil, errors.New("共享存储尚未初始化")
			}
			b, _, err := fs.ReadFile(name)
			return b, err
		},
		readLocal: func(p string) ([]byte, error) {
			return readRouterLocalRuleSet(host, cred, p)
		},
		decompile: decompileRuleSetBytes,
		resolve: func(domain string) ([]netip.Addr, error) {
			return resolveRouterDomain(host, cred, domain)
		},
		dnsServer: "路由器 dnsmasq · 127.0.0.1",
	}
	res, err := simulateRules(cfgText, req.Target, deps)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, ruleSimResponse{
		OK: true, Host: host, Name: cred.Name, simResult: res,
		MS: time.Since(t0).Milliseconds(),
	})
}

// bucketNameFromRuleSetURL 从 remote rule_set.url 提取受管桶名。
// 只读当前共享存储里的受管文件，不对任意 URL 发起服务端请求。
func bucketNameFromRuleSetURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u == nil || u.Path == "" {
		return "", errors.New("remote 规则集 url 无效")
	}
	base := path.Base(u.Path)
	ext := strings.ToLower(path.Ext(base))
	if ext != ".srs" && ext != ".json" {
		return "", fmt.Errorf("remote 规则集 url 不是 .json/.srs 文件：%s", raw)
	}
	stem := strings.TrimSuffix(base, path.Ext(base))
	if !bucketRe.MatchString(stem) {
		return "", fmt.Errorf("remote 规则集不是受管的 NAS 桶（rs-* / bard-domains）：%s", base)
	}
	return stem, nil
}

// routerConfigDir 是路由本地规则集允许读取的目录（默认 /etc/sing-box）。
func routerConfigDir() string {
	d := path.Dir(strings.ReplaceAll(routerConfigPath(), "\\", "/"))
	if d == "" || d == "." {
		return "/etc/sing-box"
	}
	return path.Clean(d)
}

// safeRouterRuleSetPath 校验并规整 local rule_set.path。
// 只允许路由配置目录下的 .json/.srs，拒绝穿越到目录外。
func safeRouterRuleSetPath(raw string) (string, error) {
	p := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if p == "" || strings.ContainsAny(p, "\x00\r\n") {
		return "", errors.New("local 规则集 path 无效")
	}
	base := routerConfigDir()
	if !strings.HasPrefix(p, "/") {
		p = path.Join(base, p)
	}
	p = path.Clean(p)
	if p == base || !strings.HasPrefix(p, base+"/") {
		return "", fmt.Errorf("local 规则集路径越出路由配置目录 %s：%s", base, raw)
	}
	ext := strings.ToLower(path.Ext(p))
	if ext != ".json" && ext != ".srs" {
		return "", fmt.Errorf("local 规则集只允许读取 .json/.srs：%s", raw)
	}
	return p, nil
}

// readRouterLocalRuleSet 经 SSH 取回路由本地规则集原文（cat 输出字节原样进
// sshExec 的 stdout；成功时 stderr 为空，失败时 err 非空、调用方忽略输出）。
func readRouterLocalRuleSet(host string, cred routerCred, raw string) ([]byte, error) {
	p, err := safeRouterRuleSetPath(raw)
	if err != nil {
		return nil, err
	}
	out, err := sshExec(host, cred, "cat < "+shq(p), nil, 30*time.Second)
	if err != nil {
		return nil, fmt.Errorf("%v %s", err, cleanLine(out))
	}
	data := []byte(out)
	if len(data) > maxSimRuleSetBytes {
		return nil, fmt.Errorf("规则集过大（%d 字节）", len(data))
	}
	return data, nil
}

var simNSLookupAddrRe = regexp.MustCompile(`(?i)^Address(?:\s+\d+)?:\s*([0-9a-fA-F:.]+)$`)

// parseNSLookupAddresses 解析 BusyBox nslookup 的回答区（只取 Non-authoritative answer / Name 后的 Address）。
// 路由上实测输出形如：
//
//	Server: 127.0.0.1
//	Address: 127.0.0.1#53
//	Non-authoritative answer:
//	Name: chatgpt.com
//	Address: 172.64.155.209
func parseNSLookupAddresses(out string) []netip.Addr {
	var ips []netip.Addr
	inAnswer := false
	for _, raw := range strings.Split(out, "\n") {
		t := strings.TrimSpace(strings.TrimRight(raw, "\r"))
		low := strings.ToLower(t)
		if strings.Contains(low, "non-authoritative answer") || strings.HasPrefix(low, "name:") {
			inAnswer = true
		}
		if !inAnswer {
			continue
		}
		m := simNSLookupAddrRe.FindStringSubmatch(t)
		if len(m) != 2 {
			continue
		}
		ip, err := netip.ParseAddr(strings.TrimSuffix(m[1], "."))
		if err == nil {
			ips = append(ips, ip)
		}
	}
	return uniqueSimAddrs(ips)
}

// resolveRouterDomain 通过路由当前 DNS 链路（dnsmasq 127.0.0.1 → sing-box dns-in / 上游）
// 解析域名；只读，不修改任何配置。
func resolveRouterDomain(host string, cred routerCred, domain string) ([]netip.Addr, error) {
	if err := validateSimDomain(domain); err != nil {
		return nil, err
	}
	out, err := sshExec(host, cred, "nslookup "+shq(domain)+" 127.0.0.1", nil, 20*time.Second)
	ips := parseNSLookupAddresses(out)
	if len(ips) == 0 {
		if strings.Contains(strings.ToUpper(out), "NXDOMAIN") {
			return nil, fmt.Errorf("域名不存在（NXDOMAIN）")
		}
		msg := cleanLine(out)
		if len(msg) > 300 {
			msg = truncOut(msg, 300)
		}
		if err != nil {
			return nil, fmt.Errorf("DNS 解析失败：%v %s", err, msg)
		}
		return nil, fmt.Errorf("DNS 未返回 A/AAAA 地址：%s", msg)
	}
	return ips, nil
}

// decompileRuleSetBytes 用本机 sing-box 把 .srs 解成 rule-set JSON 原文。
func decompileRuleSetBytes(srs []byte) ([]byte, error) {
	if len(srs) > maxSimRuleSetBytes {
		return nil, fmt.Errorf("规则集过大（%d 字节）", len(srs))
	}
	tmp, err := os.MkdirTemp("", "vault-sim")
	if err != nil {
		return nil, fmt.Errorf("tmp: %w", err)
	}
	defer os.RemoveAll(tmp)
	sp := filepath.Join(tmp, "rule.srs")
	jp := filepath.Join(tmp, "rule.json")
	if err := os.WriteFile(sp, srs, 0o600); err != nil {
		return nil, fmt.Errorf("write tmp: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, singBox, "rule-set", "decompile", sp, "-o", jp)
	out, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return nil, errors.New("decompile 超时")
	}
	if err != nil {
		return nil, fmt.Errorf("decompile failed: %s", truncOut(cleanLine(string(out)), 300))
	}
	data, err := os.ReadFile(jp)
	if err != nil {
		return nil, fmt.Errorf("read decompiled json: %w", err)
	}
	if len(data) > maxSimRuleSetBytes {
		return nil, fmt.Errorf("规则集过大（%d 字节）", len(data))
	}
	if !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) {
		return nil, errors.New("decompile 输出不是 JSON 对象")
	}
	return data, nil
}
