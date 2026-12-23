package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"testing"
)

func simMemoryDeps(share, local map[string]string) simDeps {
	return simDeps{
		readShare: func(name string) ([]byte, error) {
			if v, ok := share[name]; ok {
				return []byte(v), nil
			}
			return nil, fmt.Errorf("not found: %s", name)
		},
		readLocal: func(name string) ([]byte, error) {
			if v, ok := local[name]; ok {
				return []byte(v), nil
			}
			return nil, fmt.Errorf("not found: %s", name)
		},
	}
}

func runSim(t *testing.T, cfg, target string, share, local map[string]string) *simResult {
	t.Helper()
	res, err := simulateRules(cfg, target, simMemoryDeps(share, local))
	if err != nil {
		t.Fatalf("simulateRules(%q) error: %v", target, err)
	}
	return res
}

func TestParseSimTarget(t *testing.T) {
	cases := []struct {
		in, kind, value string
		bad             bool
	}{
		{"Example.COM.", "domain", "example.com", false},
		{"https://User@Sub.Example.com:8443/path?q=1", "domain", "sub.example.com", false},
		{"1.2.3.4", "ip", "1.2.3.4", false},
		{"2001:db8::1", "ip", "2001:db8::1", false},
		{"[2001:db8::1]", "ip", "2001:db8::1", false},
		{"*.example.com", "", "", true},
		{"bad domain.com", "", "", true},
		{"-bad.example.com", "", "", true},
		{"", "", "", true},
		{"https://example.com:bad", "", "", true},
	}
	for _, c := range cases {
		got, err := parseSimTarget(c.in)
		if c.bad {
			if err == nil {
				t.Errorf("parseSimTarget(%q) 应报错，得到 %+v", c.in, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("parseSimTarget(%q) error: %v", c.in, err)
			continue
		}
		if got.Kind != c.kind || got.Value != c.value {
			t.Errorf("parseSimTarget(%q) = %s/%s，期望 %s/%s", c.in, got.Kind, got.Value, c.kind, c.value)
		}
	}
}

const simBaseConfig = `{
  "route": {
    "rule_set": [
      {"tag":"rs-openai","type":"remote","url":"https://rules.example.com/rule-set/rs-openai.srs"},
      {"tag":"lan-ip","type":"local","path":"/etc/sing-box/lan-ip.json"}
    ],
    "rules": [
      {"action":"sniff"},
      {"protocol":["dns"],"action":"hijack-dns"},
      {"ip_is_private":true,"outbound":"direct"},
      {"rule_set":"rs-openai","outbound":"OpenAi"},
      {"rule_set":["lan-ip"],"outbound":"lan-direct"},
      {"domain_suffix":".example.com","outbound":"sub-suffix"},
      {"domain_keyword":["tube"],"outbound":"video"},
      {"ip_cidr":["198.51.100.7","2001:db8:1::/48"],"outbound":"ip-only"},
      {"domain_regex":["^ads[0-9]+\\.example\\.net$"],"outbound":"ads"},
      {"domain":"exact.example.org","outbound":"exact"}
    ],
    "final": "fallback"
  }
}`

func TestSimulateRulesEndToEnd(t *testing.T) {
	share := map[string]string{
		"rs-openai.json": `{"version":1,"rules":[{"domain_suffix":["openai.com"]},{"domain":["chatgpt.com"]}]}`,
	}
	local := map[string]string{
		"/etc/sing-box/lan-ip.json": `{"version":1,"rules":[{"ip_cidr":["203.0.113.0/24"]}]}`,
	}
	cases := []struct {
		target   string
		status   string
		hitIndex int // -1 = 无 hit
		outbound string
	}{
		{"api.openai.com", "hit", 3, "OpenAi"},
		{"chatgpt.com", "hit", 3, "OpenAi"},
		{"notopenai.com", "final", -1, ""},
		{"203.0.113.5", "hit", 4, "lan-direct"},
		{"10.0.0.1", "hit", 2, "direct"},
		{"www.example.com", "hit", 5, "sub-suffix"},
		{"example.com", "final", -1, ""}, // ".example.com" 不匹配裸根域
		{"www.youtube.com", "hit", 6, "video"},
		{"198.51.100.7", "hit", 7, "ip-only"},
		{"2001:db8:1::5", "hit", 7, "ip-only"},
		{"ads12.example.net", "hit", 8, "ads"},
		{"exact.example.org", "hit", 9, "exact"},
		{"sub.exact.example.org", "final", -1, ""},
		{"unlisted.invalid", "final", -1, ""},
	}
	for _, c := range cases {
		res := runSim(t, simBaseConfig, c.target, share, local)
		if res.Status != c.status {
			t.Errorf("%s: status=%s，期望 %s（result=%+v）", c.target, res.Status, c.status, res)
		}
		if c.hitIndex < 0 {
			if res.Hit != nil {
				t.Errorf("%s: 不应命中，得到 #%d %s", c.target, res.Hit.Index, res.Hit.Outbound)
			}
		} else {
			if res.Hit == nil || res.Hit.Index != c.hitIndex || res.Hit.Outbound != c.outbound {
				t.Errorf("%s: hit=%+v，期望 #%d → %s", c.target, res.Hit, c.hitIndex, c.outbound)
			}
		}
		if res.TargetKind == "" || res.TotalRules != 10 {
			t.Errorf("%s: 元信息不对：%+v", c.target, res)
		}
	}
}

func TestSimulateRulesRemoteEvidenceAndIgnored(t *testing.T) {
	share := map[string]string{
		"rs-openai.json": `{"version":1,"rules":[{"domain_suffix":["openai.com"]},{"domain":["chatgpt.com"]}]}`,
	}
	res := runSim(t, simBaseConfig, "API.OpenAI.com.", share, nil)
	if res.Status != "hit" || res.Hit == nil || res.Hit.Index != 3 {
		t.Fatalf("应命中 #3，得到 %+v", res)
	}
	ev := strings.Join(res.Hit.Evidence, " | ")
	if !strings.Contains(ev, "rs-openai") || !strings.Contains(ev, "domain_suffix=openai.com") {
		t.Errorf("命中依据缺少规则集或具体条件：%q", ev)
	}
	if len(res.Hit.RuleSets) != 1 || res.Hit.RuleSets[0] != "rs-openai" {
		t.Errorf("ruleSets=%v", res.Hit.RuleSets)
	}
	// #1 只依赖 protocol 的 hijack-dns 不参与域名/IP 模拟；#0 sniff 不是终态动作，也不报命中。
	if len(res.Ignored) != 1 || res.Ignored[0] != 1 {
		t.Errorf("ignored=%v，期望 [1]", res.Ignored)
	}
	if len(res.Blockers) != 0 {
		t.Errorf("不应有 blocker：%+v", res.Blockers)
	}
	if res.Target != "api.openai.com" || res.TargetKind != "domain" {
		t.Errorf("目标规整不对：%s/%s", res.Target, res.TargetKind)
	}
}

func TestSimulateRulesUncertainOtherConditions(t *testing.T) {
	cfg := `{"route":{"rules":[
	  {"domain_suffix":["blocked.example"],"port":[443],"outbound":"P"},
	  {"domain_suffix":["allowed.example"],"port":[443],"outbound":"P2"},
	  {"domain_suffix":["blocked.example"],"outbound":"Q"}
	],"final":"fallback"}}`
	res := runSim(t, cfg, "x.blocked.example", nil, nil)
	if res.Status != "uncertain" || res.Hit == nil || res.Hit.Index != 2 {
		t.Fatalf("应报 uncertain 且给出候选候选 #2，得到 %+v", res)
	}
	if len(res.Blockers) != 1 || res.Blockers[0].Index != 0 {
		t.Fatalf("blockers=%+v，期望 #0", res.Blockers)
	}
	if !strings.Contains(res.Blockers[0].Reason, "port") {
		t.Errorf("blocker 应说明缺少 port：%q", res.Blockers[0].Reason)
	}
	ev := strings.Join(res.Blockers[0].Evidence, " | ")
	if !strings.Contains(ev, "domain_suffix=blocked.example") {
		t.Errorf("blocker 应带已满足的目标依据：%q", ev)
	}

	res = runSim(t, cfg, "x.allowed.example", nil, nil)
	if res.Status != "uncertain" || res.Hit != nil || res.Final != "fallback" {
		t.Fatalf("无候选命中时应 uncertain + final，得到 %+v", res)
	}
	if len(res.Blockers) != 1 || res.Blockers[0].Index != 1 {
		t.Fatalf("blockers=%+v", res.Blockers)
	}

	res = runSim(t, cfg, "x.other.example", nil, nil)
	if res.Status != "final" || res.Hit != nil || len(res.Blockers) != 0 {
		t.Fatalf("其他目标应确定走 final，得到 %+v", res)
	}
}

func TestSimulateRulesOrderAndFinal(t *testing.T) {
	cfgA := `{"route":{"rules":[
	  {"domain_suffix":["x.example"],"outbound":"A"},
	  {"domain_suffix":["x.example"],"outbound":"B"}
	],"final":"F"}}`
	res := runSim(t, cfgA, "a.x.example", nil, nil)
	if res.Hit == nil || res.Hit.Index != 0 || res.Hit.Outbound != "A" {
		t.Fatalf("第一条应命中 A：%+v", res.Hit)
	}
	cfgB := `{"route":{"rules":[
	  {"domain_suffix":["x.example"],"outbound":"B"},
	  {"domain_suffix":["x.example"],"outbound":"A"}
	],"final":"F"}}`
	res = runSim(t, cfgB, "a.x.example", nil, nil)
	if res.Hit == nil || res.Hit.Index != 0 || res.Hit.Outbound != "B" {
		t.Fatalf("调序后第一条应命中 B：%+v", res.Hit)
	}
	// 空 route.rules 走 final。
	res = runSim(t, `{"route":{"rules":[],"final":"DIRECT"}}`, "example.com", nil, nil)
	if res.Status != "final" || res.Final != "DIRECT" || res.Hit != nil {
		t.Fatalf("空规则应 final：%+v", res)
	}
}

func TestSimulateRulesLogicalAndInvert(t *testing.T) {
	cfg := `{"route":{"rules":[
	  {"type":"logical","mode":"or","rules":[
	    {"domain_suffix":["or.example"]},
	    {"ip_cidr":["203.0.113.0/24"]}
	  ],"outbound":"OR"},
	  {"type":"logical","mode":"and","rules":[
	    {"domain_suffix":["and.example"]},
	    {"domain_keyword":["and"]}
	  ],"outbound":"AND"},
	  {"type":"logical","mode":"and","rules":[
	    {"domain_suffix":["ctx.example"]},
	    {"port":[443]}
	  ],"outbound":"CTX"},
	  {"domain_suffix":["ctx.example"],"outbound":"CTX2"},
	  {"domain_suffix":["not.example"],"invert":true,"outbound":"INV"}
	],"final":"F"}}`
	if res := runSim(t, cfg, "a.or.example", nil, nil); res.Hit == nil || res.Hit.Outbound != "OR" {
		t.Errorf("logical or 域名应命中 OR：%+v", res.Hit)
	}
	if res := runSim(t, cfg, "203.0.113.8", nil, nil); res.Hit == nil || res.Hit.Outbound != "OR" {
		t.Errorf("logical or IP 应命中 OR：%+v", res.Hit)
	}
	if res := runSim(t, cfg, "foo.and.example", nil, nil); res.Hit == nil || res.Hit.Outbound != "AND" {
		t.Errorf("logical and 应命中 AND：%+v", res.Hit)
	}
	res := runSim(t, cfg, "ctx.example", nil, nil)
	if res.Status != "uncertain" || res.Hit == nil || res.Hit.Outbound != "CTX2" || len(res.Blockers) != 1 || res.Blockers[0].Index != 2 {
		t.Errorf("logical and 带 port 应不确定并给出候选 CTX2：%+v", res)
	}
	if res := runSim(t, cfg, "other.invalid", nil, nil); res.Hit == nil || res.Hit.Outbound != "INV" {
		t.Errorf("invert 应命中 INV：%+v", res.Hit)
	}
	cfgInv := `{"route":{"rules":[{"domain":["exact.example"],"invert":true,"outbound":"INV"}],"final":"F"}}`
	if res := runSim(t, cfgInv, "exact.example", nil, nil); res.Hit != nil || res.Status != "final" {
		t.Errorf("invert 对匹配目标应为 false：%+v", res)
	}
}

func TestSimulateRulesIPPrivateAndBareCIDR(t *testing.T) {
	cfg := `{"route":{"rules":[
	  {"ip_cidr":["2001:db8::/32"],"outbound":"V6"},
	  {"ip_is_private":true,"outbound":"LAN"},
	  {"ip_cidr":["8.8.8.8"],"outbound":"DNS"}
	],"final":"F"}}`
	if res := runSim(t, cfg, "2001:db8::abcd", nil, nil); res.Hit == nil || res.Hit.Outbound != "V6" {
		t.Errorf("IPv6 CIDR 未命中：%+v", res.Hit)
	}
	for _, target := range []string{"10.2.3.4", "172.16.0.1", "192.168.1.1", "127.0.0.1", "fd00::1", "fe80::1"} {
		res := runSim(t, cfg, target, nil, nil)
		if res.Hit == nil || res.Hit.Outbound != "LAN" {
			t.Errorf("%s 应命中私有 IP：%+v", target, res.Hit)
		}
	}
	if res := runSim(t, cfg, "8.8.8.8", nil, nil); res.Hit == nil || res.Hit.Outbound != "DNS" {
		t.Errorf("单 IP ip_cidr 应命中：%+v", res.Hit)
	}
	if res := runSim(t, cfg, "1.1.1.1", nil, nil); res.Hit != nil || res.Status != "final" {
		t.Errorf("公网未列出 IP 应走 final：%+v", res)
	}
}

func TestSimulateRulesRuleSetSources(t *testing.T) {
	cfg := `{"route":{
	  "rule_set":[
	    {"tag":"inline-set","type":"inline","rules":[{"domain":["inline.example"]}]},
	    {"tag":"local-set","type":"local","path":"local.json"},
	    {"tag":"missing-set","type":"remote","url":"https://rules.example.com/rule-set/rs-missing.srs"}
	  ],
	  "rules":[
	    {"rule_set":"inline-set","outbound":"INLINE"},
	    {"rule_set":"local-set","outbound":"LOCAL"},
	    {"rule_set":"missing-set","outbound":"MISSING"},
	    {"domain_suffix":["ok.example"],"outbound":"OK"}
	  ],
	  "final":"F"
	}}`
	local := map[string]string{"local.json": `{"version":1,"rules":[{"ip_cidr":["192.0.2.0/24"]}]}`}
	if res := runSim(t, cfg, "inline.example", nil, local); res.Hit == nil || res.Hit.Outbound != "INLINE" {
		t.Errorf("inline 规则集未命中：%+v", res)
	}
	if res := runSim(t, cfg, "192.0.2.9", nil, local); res.Hit == nil || res.Hit.Outbound != "LOCAL" {
		t.Errorf("local 规则集未命中：%+v", res)
	}
	res := runSim(t, cfg, "ok.example", nil, local)
	if res.Status != "uncertain" || res.Hit == nil || res.Hit.Outbound != "OK" || len(res.Blockers) != 1 {
		t.Fatalf("缺失规则集应让后续命中变成不确定：%+v", res)
	}
	if res.Blockers[0].Index != 2 || !strings.Contains(res.Blockers[0].Reason, "rs-missing") {
		t.Errorf("blocker 应指向缺失规则集：%+v", res.Blockers)
	}
	if len(res.RuleSetErrors) != 1 || res.RuleSetErrors[0].Tag != "missing-set" {
		t.Errorf("ruleSetErrors=%+v", res.RuleSetErrors)
	}
}

func TestSimulateRulesUnconditionalFinalAndNonFinal(t *testing.T) {
	cfg := `{"route":{"rules":[
	  {"action":"sniff"},
	  {"action":"resolve"},
	  {"domain_suffix":["x.example"],"outbound":"X"},
	  {"action":"reject","method":"drop"}
	],"final":"F"}}`
	res := runSim(t, cfg, "a.x.example", nil, nil)
	if res.Hit == nil || res.Hit.Index != 2 || res.Hit.Outbound != "X" {
		t.Fatalf("非终态动作应跳过：%+v", res.Hit)
	}
	// 不写 outbound 的旧式规则默认为 route；无条件 reject 确实会命中。
	cfg2 := `{"route":{"rules":[{"action":"reject"}],"final":"F"}}`
	res = runSim(t, cfg2, "anything.example", nil, nil)
	if res.Status != "hit" || res.Hit == nil || res.Hit.Action != "reject" || res.Hit.Index != 0 {
		t.Fatalf("无条件 reject 应命中：%+v", res)
	}
}

func TestBucketNameFromRuleSetURL(t *testing.T) {
	ok := []string{
		"https://rules.example.com/rule-set/rs-openai.srs",
		"http://nas.lan:888/rule-set/rs-a.json?x=1",
		"https://rules.example.com/rule-set/bard-domains.srs",
	}
	for _, raw := range ok {
		if _, err := bucketNameFromRuleSetURL(raw); err != nil {
			t.Errorf("bucketNameFromRuleSetURL(%q) error: %v", raw, err)
		}
	}
	bad := []string{
		"https://evil.example/rule-set/../../etc/passwd",
		"https://rules.example.com/rule-set/other.srs",
		"https://rules.example.com/rule-set/rs-a.txt",
		"://bad",
		"",
	}
	for _, raw := range bad {
		if got, err := bucketNameFromRuleSetURL(raw); err == nil {
			t.Errorf("bucketNameFromRuleSetURL(%q) 应报错，得到 %q", raw, got)
		}
	}
}

func TestSafeRouterRuleSetPath(t *testing.T) {
	t.Setenv("ROUTER_CONFIG", "/etc/sing-box/config.json")
	good := map[string]string{
		"/etc/sing-box/lan-ip.json":      "/etc/sing-box/lan-ip.json",
		"lan-ip.srs":                     "/etc/sing-box/lan-ip.srs",
		"sub/../lan-ip.json":             "/etc/sing-box/lan-ip.json",
		"/etc/sing-box/sub/cn_ip.srs":    "/etc/sing-box/sub/cn_ip.srs",
		"/etc/sing-box//./rule-set/a.js": "",
	}
	for raw, want := range good {
		got, err := safeRouterRuleSetPath(raw)
		if want == "" { // 非 .json/.srs 后缀应拒绝
			if err == nil {
				t.Errorf("safeRouterRuleSetPath(%q) 应报错，得到 %q", raw, got)
			}
			continue
		}
		if err != nil || got != want {
			t.Errorf("safeRouterRuleSetPath(%q) = %q, %v；期望 %q", raw, got, err, want)
		}
	}
	bad := []string{
		"/etc/sing-box/../shadow.json",
		"/etc/shadow.json",
		"../../shadow.json",
		"/etc/sing-box/file.txt",
		"",
		"/etc/sing-box/a\n.json",
	}
	for _, raw := range bad {
		if got, err := safeRouterRuleSetPath(raw); err == nil {
			t.Errorf("safeRouterRuleSetPath(%q) 应报错，得到 %q", raw, got)
		}
	}
}

func TestSimulateRulesStripsInlineBinaryRuleSetError(t *testing.T) {
	cfg := `{"route":{"rule_set":[{"tag":"bin","type":"local","path":"x.srs"}],"rules":[{"rule_set":"bin","outbound":"B"}],"final":"F"}}`
	deps := simDeps{
		readLocal: func(string) ([]byte, error) { return []byte("SRSbad"), nil },
		decompile: func([]byte) ([]byte, error) { return nil, fmt.Errorf("boom") },
	}
	res, err := simulateRules(cfg, "example.com", deps)
	if err != nil {
		t.Fatalf("不应返回顶层错误：%v", err)
	}
	if res.Status != "uncertain" || len(res.Blockers) != 1 || !strings.Contains(res.Blockers[0].Reason, "boom") {
		t.Errorf("SRS 解码失败应进入 blocker：%+v", res)
	}
}

func TestSimulateRulesIgnoresFalseTargetFlag(t *testing.T) {
	// sing-box 对 false 的布尔条件等同未写：ip_is_private:false 不应把规则变成“无条件命中”。
	cfg := `{"route":{"rules":[
	  {"ip_is_private":false,"port":[443],"outbound":"PORT_ONLY"},
	  {"domain_suffix":["x.example"],"outbound":"X"}
	],"final":"F"}}`
	res := runSim(t, cfg, "x.example", nil, nil)
	if res.Status != "hit" || res.Hit == nil || res.Hit.Index != 1 {
		t.Fatalf("ip_is_private:false 规则应归入其他条件规则并跳过：%+v", res)
	}
	if len(res.Ignored) != 1 || res.Ignored[0] != 0 {
		t.Errorf("ignored=%v，期望 [0]", res.Ignored)
	}
}

func TestRuleSimResponseFlattensResultJSON(t *testing.T) {
	b, err := json.Marshal(ruleSimResponse{
		OK: true, Host: "router-a.lan", Name: "甲",
		simResult: &simResult{Target: "x.example", TargetKind: "domain", Status: "hit", Final: "F", Blockers: []simBlocker{}, Ignored: []int{}, TotalRules: 1},
		MS:        3,
	})
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"ok", "host", "status", "target", "targetKind", "final", "blockers", "ignored", "totalRules", "ms"} {
		if _, ok := got[k]; !ok {
			t.Errorf("响应 JSON 缺少顶层字段 %q：%s", k, b)
		}
	}
	if _, nested := got["simResult"]; nested {
		t.Errorf("simResult 应被扁平化，不应出现嵌套键：%s", b)
	}
}

func simDepsWithDNS(ipsByDomain map[string][]string) simDeps {
	d := simMemoryDeps(nil, nil)
	d.dnsServer = "test-dns"
	d.resolve = func(domain string) ([]netip.Addr, error) {
		raws, ok := ipsByDomain[domain]
		if !ok {
			return nil, errors.New("NXDOMAIN")
		}
		out := make([]netip.Addr, 0, len(raws))
		for _, raw := range raws {
			ip, err := netip.ParseAddr(raw)
			if err != nil {
				return nil, err
			}
			out = append(out, ip)
		}
		return out, nil
	}
	return d
}

func TestSimulateRulesResolvedDomainMatchesIP(t *testing.T) {
	cfg := `{
	  "inbounds":[{"type":"tun","tag":"tun-in","auto_route":true,"route_exclude_address":["203.0.113.0/24"]}],
	  "route":{"rules":[
	    {"ip_cidr":["198.51.100.0/24"],"outbound":"IP_OUT"},
	    {"domain_suffix":["example.com"],"outbound":"DOMAIN_OUT"}
	  ],"final":"F"}
	}`
	res, err := simulateRules(cfg, "x.example", simDepsWithDNS(map[string][]string{
		"x.example": {"198.51.100.10"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "hit" || res.Hit == nil || res.Hit.Index != 0 || res.Hit.Outbound != "IP_OUT" {
		t.Fatalf("域名解析出的 IP 应能命中 ip_cidr 规则：%+v", res)
	}
	if !res.DNS.Queried || len(res.DNS.Addresses) != 1 || res.DNS.Addresses[0] != "198.51.100.10" {
		t.Errorf("DNS 结果不对：%+v", res.DNS)
	}
	if !res.TUN.Present || res.TUN.Tag != "tun-in" || res.TUN.ExcludeAddressCount != 1 {
		t.Errorf("TUN 摘要不对：%+v", res.TUN)
	}
	if len(res.Addresses) != 1 || res.Addresses[0].Tun != "included" || res.Addresses[0].Hit == nil || res.Addresses[0].Hit.Index != 0 {
		t.Errorf("逐 IP 结果不对：%+v", res.Addresses)
	}
}

func TestSimulateRulesDomainAndIPShareDestinationGroup(t *testing.T) {
	cfg := `{"route":{"rules":[
	  {"domain_suffix":["dual.example"],"ip_cidr":["198.51.100.0/24"],"outbound":"EITHER"},
	  {"ip_cidr":["203.0.113.0/24"],"outbound":"IP_ONLY"}
	],"final":"F"}}`
	deps := simDepsWithDNS(map[string][]string{
		"a.dual.example": {"192.0.2.1"},
		"other.example":  {"198.51.100.5"},
	})
	res, err := simulateRules(cfg, "a.dual.example", deps)
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "hit" || res.Hit == nil || res.Hit.Index != 0 {
		t.Fatalf("域名分支应命中同一 destination-address 组：%+v", res)
	}
	res, err = simulateRules(cfg, "other.example", deps)
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "hit" || res.Hit == nil || res.Hit.Index != 0 {
		t.Fatalf("解析 IP 分支应命中同一条规则：%+v", res)
	}
	if len(res.Hit.Evidence) == 0 || !strings.Contains(strings.Join(res.Hit.Evidence, " | "), "ip_cidr=198.51.100.0/24") {
		t.Errorf("应带 IP 命中依据：%+v", res.Hit.Evidence)
	}
}

func TestSimulateRulesTUNExcludedByAddress(t *testing.T) {
	cfg := `{
	  "inbounds":[{"type":"tun","tag":"tun-in","auto_route":true,"route_exclude_address":["203.0.113.0/24"]}],
	  "route":{"rules":[{"domain_suffix":["x.example"],"outbound":"PROXY"},{"ip_cidr":["203.0.113.0/24"],"outbound":"WOULD_HIT"}],"final":"F"}
	}`
	res, err := simulateRules(cfg, "www.x.example", simDepsWithDNS(map[string][]string{
		"www.x.example": {"203.0.113.7"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "tun-excluded" || res.Hit != nil {
		t.Fatalf("被 TUN 排除应不命中任何路由规则：%+v", res)
	}
	if len(res.Addresses) != 1 || res.Addresses[0].Tun != "excluded" || res.Addresses[0].Status != "tun-excluded" {
		t.Fatalf("逐 IP TUN 状态不对：%+v", res.Addresses)
	}
	if !strings.Contains(res.Addresses[0].TunReason, "route_exclude_address 203.0.113.0/24") {
		t.Errorf("TUN 原因应指出命中网段：%q", res.Addresses[0].TunReason)
	}
}

func TestSimulateRulesTUNExcludedByRuleSet(t *testing.T) {
	cfg := `{
	  "inbounds":[{"type":"tun","tag":"tun-in","auto_route":true,"route_exclude_address_set":["exclude-ip"]}],
	  "route":{
	    "rule_set":[{"tag":"exclude-ip","type":"inline","rules":[{"ip_cidr":["198.51.100.0/24"]}]}],
	    "rules":[{"domain_suffix":["x.example"],"outbound":"PROXY"}],"final":"F"
	  }
	}`
	res, err := simulateRules(cfg, "x.example", simDepsWithDNS(map[string][]string{
		"x.example": {"198.51.100.9"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "tun-excluded" || len(res.Addresses) != 1 || res.Addresses[0].Tun != "excluded" {
		t.Fatalf("route_exclude_address_set 命中应排除 TUN：%+v", res)
	}
	if !strings.Contains(res.Addresses[0].TunReason, "route_exclude_address_set exclude-ip") {
		t.Errorf("TUN 原因应指出规则集：%q", res.Addresses[0].TunReason)
	}
	if res.TUN.ExcludeSetCount != 1 {
		t.Errorf("TUN 摘要未记录 address_set：%+v", res.TUN)
	}
}

func TestSimulateRulesSplitAcrossResolvedIPs(t *testing.T) {
	cfg := `{
	  "inbounds":[{"type":"tun","tag":"tun-in","auto_route":true,"route_exclude_address":["203.0.113.0/24"]}],
	  "route":{"rules":[
	    {"ip_cidr":["198.51.100.0/24"],"outbound":"IP_OUT"}
	  ],"final":"F"}
	}`
	deps := simDepsWithDNS(map[string][]string{
		"split.example": {"203.0.113.5", "198.51.100.5"},
	})
	res, err := simulateRules(cfg, "split.example", deps)
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "split" || res.Hit != nil {
		t.Fatalf("不同解析 IP 结果不同应为 split 且不亮统一命中：%+v", res)
	}
	if len(res.Addresses) != 2 {
		t.Fatalf("应保留两个逐 IP 结果：%+v", res.Addresses)
	}
	if res.Addresses[0].Tun != "excluded" || res.Addresses[0].Status != "tun-excluded" {
		t.Errorf("203.0.113.5 应被 TUN 排除：%+v", res.Addresses[0])
	}
	if res.Addresses[1].Tun != "included" || res.Addresses[1].Status != "hit" || res.Addresses[1].Hit == nil || res.Addresses[1].Hit.Index != 0 {
		t.Errorf("198.51.100.5 应进 TUN 并命中 #0：%+v", res.Addresses[1])
	}
}

func TestSimulateRulesSplitAcrossDifferentHits(t *testing.T) {
	cfg := `{"route":{"rules":[
	  {"ip_cidr":["198.51.100.0/24"],"outbound":"A"},
	  {"ip_cidr":["192.0.2.0/24"],"outbound":"B"}
	],"final":"F"}}`
	res, err := simulateRules(cfg, "multi.example", simDepsWithDNS(map[string][]string{
		"multi.example": {"198.51.100.5", "192.0.2.5"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "split" || res.Hit != nil || len(res.Addresses) != 2 {
		t.Fatalf("不同 IP 命中不同规则应为 split：%+v", res)
	}
	if res.Addresses[0].Hit == nil || res.Addresses[0].Hit.Outbound != "A" || res.Addresses[1].Hit == nil || res.Addresses[1].Hit.Outbound != "B" {
		t.Errorf("逐 IP 命中出口不对：%+v", res.Addresses)
	}
	if res.Addresses[0].Tun != "not-applicable" {
		t.Errorf("无 TUN 入站时应为 not-applicable：%+v", res.Addresses[0])
	}
}

func TestSimulateRulesDNSFailureIsUnresolved(t *testing.T) {
	res, err := simulateRules(`{"route":{"rules":[{"domain_suffix":["example.com"],"outbound":"X"}],"final":"F"}}`, "missing.example", simDepsWithDNS(nil))
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "unresolved" || res.Hit != nil || len(res.Addresses) != 0 {
		t.Fatalf("DNS 失败不应退回只按域名瞎猜命中：%+v", res)
	}
	if !res.DNS.Queried || res.DNS.Error == "" {
		t.Errorf("应返回 DNS 查询失败信息：%+v", res.DNS)
	}
}

func TestSimulateRulesTUNRouteAddressAllowlist(t *testing.T) {
	cfg := `{
	  "inbounds":[{"type":"tun","tag":"tun-in","auto_route":true,"route_address":["10.0.0.0/8"]}],
	  "route":{"rules":[{"ip_cidr":["198.51.100.0/24"],"outbound":"X"}],"final":"F"}
	}`
	res, err := simulateRules(cfg, "198.51.100.9", simMemoryDeps(nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "tun-excluded" || res.Addresses[0].Tun != "excluded" || !strings.Contains(res.Addresses[0].TunReason, "route_address") {
		t.Fatalf("不在 route_address 白名单的 IP 不应进 TUN：%+v", res)
	}
	res, err = simulateRules(cfg, "10.1.2.3", simMemoryDeps(nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "final" || res.Addresses[0].Tun != "included" {
		t.Fatalf("命中 route_address 的 IP 应进入 TUN 流程：%+v", res)
	}
}

func TestParseNSLookupAddresses(t *testing.T) {
	out := `Server:		127.0.0.1
Address:	127.0.0.1#53

Non-authoritative answer:
Name:	chatgpt.com
Address: 172.64.155.209
Name:	chatgpt.com
Address: 104.18.32.47
Name:	chatgpt.com
Address: 2606:4700:4408::ac40:9bd1
Name:	chatgpt.com
Address: 172.64.155.209
`
	got := parseNSLookupAddresses(out)
	want := []string{"172.64.155.209", "104.18.32.47", "2606:4700:4408::ac40:9bd1"}
	if len(got) != len(want) {
		t.Fatalf("parseNSLookupAddresses 数量=%d，期望 %d：%v", len(got), len(want), got)
	}
	for i := range want {
		if got[i].String() != want[i] {
			t.Errorf("地址[%d]=%s，期望 %s", i, got[i], want[i])
		}
	}
	if n := len(parseNSLookupAddresses("Server: 127.0.0.1\nAddress: 127.0.0.1#53\n** server can't find missing.example: NXDOMAIN\n")); n != 0 {
		t.Errorf("NXDOMAIN/服务器地址不应被当成解析结果：%v", n)
	}
}
