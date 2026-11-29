package main

// vps_test.go — 远程 VPS 部署的纯函数回归（不连任何主机）

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func TestShqEscapesSingleQuote(t *testing.T) {
	cases := []struct{ in, want string }{
		{"abc", "'abc'"},
		{"a b", "'a b'"},
		{"it's", `'it'\''s'`},
		{"'; rm -rf / #", `''\''; rm -rf / #'`},
		{"", "''"},
	}
	for _, c := range cases {
		if got := shq(c.in); got != c.want {
			t.Fatalf("shq(%q) = %q，期望 %q", c.in, got, c.want)
		}
	}
}

func TestDefaultVpsTag(t *testing.T) {
	cases := []struct{ name, host, want string }{
		{"东京-01", "1.2.3.4", "vps-01"}, // 非 ASCII(含中文)被剥掉，只剩 01 → 加 vps- 前缀
		{"Tokyo A", "", "tokyo-a"},
		{"", "v6.sa.onino.xyz", "v6.sa.onino.xyz"},
		{"", "1.2.3.4", "vps-1.2.3.4"},
		{"HK_Edge#1", "", "hk_edge-1"},
	}
	for _, c := range cases {
		if got := defaultVpsTag(c.name, c.host); got != c.want {
			t.Fatalf("defaultVpsTag(%q,%q) = %q，期望 %q", c.name, c.host, got, c.want)
		}
	}
}

func TestNextAddrPool(t *testing.T) {
	if got := nextAddrPool(nil); got != "172.20.0.1/24" {
		t.Fatalf("空集应给 0，得到 %q", got)
	}
	if got := nextAddrPool([]string{"172.20.0.1/24", "172.20.1.1/24"}); got != "172.20.2.1/24" {
		t.Fatalf("应跳过已用，得到 %q", got)
	}
	// 非法/异网段条目不影响分配
	if got := nextAddrPool([]string{"10.0.0.1/24", "", "172.20.0.1/24"}); got != "172.20.1.1/24" {
		t.Fatalf("应忽略无关条目，得到 %q", got)
	}
}

func TestMasqueServerConfigJSON(t *testing.T) {
	plan := vpsDeployPlan{
		Host: "1.2.3.4", Tag: "vps-test", SNI: "test.onino.xyz",
		ListenPort: 443, AddrPool: "172.20.9.1/24", MasquePassword: "pw-123456",
		CertMode: "self", RemoteDir: "/etc/sing-box-masque",
	}
	out, err := masqueServerConfigJSON(plan)
	if err != nil {
		t.Fatalf("生成配置失败：%v", err)
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(out), &cfg); err != nil {
		t.Fatalf("生成的配置不是合法 JSON：%v\n%s", err, out)
	}
	eps, _ := cfg["endpoints"].([]any)
	if len(eps) != 1 {
		t.Fatalf("应有 1 个 endpoint，实际 %d", len(eps))
	}
	ep := eps[0].(map[string]any)
	for k, want := range map[string]any{
		"type": "masque-server", "tag": "masque-server", "listen": "::", "mtu": float64(1280),
	} {
		if ep[k] != want {
			t.Fatalf("endpoint.%s = %v，期望 %v", k, ep[k], want)
		}
	}
	if ep["listen_port"] != float64(443) {
		t.Fatalf("listen_port 错：%v", ep["listen_port"])
	}
	users := ep["users"].([]any)
	u := users[0].(map[string]any)
	if u["username"] != "masque" || u["password"] != "pw-123456" {
		t.Fatalf("用户字段错：%v", u)
	}
	addr := ep["address"].([]any)
	if len(addr) != 1 || addr[0] != "172.20.9.1/24" {
		t.Fatalf("address 错：%v", ep["address"])
	}
	tls := ep["tls"].(map[string]any)
	if tls["certificate_path"] != "/etc/sing-box-masque/cert.pem" ||
		tls["key_path"] != "/etc/sing-box-masque/key.pem" || tls["server_name"] != "test.onino.xyz" {
		t.Fatalf("tls 字段错：%v", tls)
	}
	// 校验失败分支
	bad := plan
	bad.ListenPort = 0
	if _, err := masqueServerConfigJSON(bad); err == nil {
		t.Fatal("端口 0 应报错")
	}
	bad = plan
	bad.MasquePassword = ""
	if _, err := masqueServerConfigJSON(bad); err == nil {
		t.Fatal("空密码应报错")
	}
	// existing 证书模式用给定路径
	ex := plan
	ex.CertMode, ex.CertPath, ex.KeyPath = "existing", "/c.pem", "/k.pem"
	out2, _ := masqueServerConfigJSON(ex)
	var cfg2 map[string]any
	_ = json.Unmarshal([]byte(out2), &cfg2)
	tls2 := cfg2["endpoints"].([]any)[0].(map[string]any)["tls"].(map[string]any)
	if tls2["certificate_path"] != "/c.pem" || tls2["key_path"] != "/k.pem" {
		t.Fatalf("existing 模式未用给定路径：%v", tls2)
	}
}

func TestMasqueClientEndpoint(t *testing.T) {
	n := masqueClientEndpoint("vps-tokyo", "tokyo.onino.xyz", "tokyo.onino.xyz", 443, "pw")
	for k, want := range map[string]any{
		"type": "masque-client", "tag": "vps-tokyo", "server": "tokyo.onino.xyz",
		"server_port": 443, "username": "masque", "password": "pw",
		"version": 3, "mtu": 1280,
	} {
		if n[k] != want {
			t.Fatalf("client.%s = %v，期望 %v", k, n[k], want)
		}
	}
	tls := n["tls"].(map[string]any)
	if tls["enabled"] != true || tls["insecure"] != true || tls["server_name"] != "tokyo.onino.xyz" {
		t.Fatalf("client.tls 错：%v", tls)
	}
	// SNI 空则回落到 server
	n2 := masqueClientEndpoint("t", "1.2.3.4", "", 443, "pw")
	if n2["tls"].(map[string]any)["server_name"] != "1.2.3.4" {
		t.Fatalf("SNI 空时应回落 server：%v", n2["tls"])
	}
}

// 脚本里绝不能出现未转义的注入串，且配置必须以 base64 原样嵌入
func TestVpsDeployScriptIsInjectionSafe(t *testing.T) {
	nasty := `a'; rm -rf / #`
	plan := vpsDeployPlan{
		Host: "1.2.3.4", Tag: "t", SNI: nasty,
		ListenPort: 443, AddrPool: "172.20.0.1/24", MasquePassword: "pw",
		CertMode: "self", RemoteDir: "/etc/sing-box-masque", RemoteBin: "/opt/sing-box-masque/sing-box",
	}
	cfg, err := masqueServerConfigJSON(plan)
	if err != nil {
		t.Fatalf("配置生成失败：%v", err)
	}
	script := vpsDeployScript(plan, cfg)
	if strings.Contains(script, "\nrm -rf / #") {
		t.Fatal("SNI 未转义，脚本里出现裸注入串")
	}
	if !strings.Contains(script, `'\''`) {
		t.Fatal("应含单引号转义形式")
	}
	// 配置正文必须是 base64（不含原始 JSON 片段）
	b64 := base64.StdEncoding.EncodeToString([]byte(cfg))
	if !strings.Contains(script, b64) {
		t.Fatal("配置未以 base64 嵌入脚本")
	}
	if strings.Contains(script, `"masque-server"`) {
		t.Fatal("脚本里不应出现原始配置明文")
	}
	// 关键步骤齐全
	for _, want := range []string{
		"OK_DEPLOYED", "CHECK_OK", "systemctl daemon-reload", "sing-box-masque.service",
		"install -m 0755", "base64 -d", "MISSING_UPLOAD", "cert.pem",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("脚本缺少关键步骤：%s", want)
		}
	}
	// existing 证书模式不生成自签
	plan.CertMode, plan.CertPath, plan.KeyPath = "existing", "/c.pem", "/k.pem"
	cfg2, _ := masqueServerConfigJSON(plan)
	s2 := vpsDeployScript(plan, cfg2)
	if strings.Contains(s2, "openssl req") {
		t.Fatal("existing 模式不该再生成自签证书")
	}
	if !strings.Contains(s2, "/c.pem") {
		t.Fatal("existing 模式应校验给定证书路径")
	}
}

func TestVpsProbeScriptMentionsPortAndMarkers(t *testing.T) {
	s := vpsProbeScript(24443)
	for _, want := range []string{"ARCH=", "LIBC=", "HAS_SYSTEMD=", "PORT_INUSE=", ":24443$", "PROBE_DONE"} {
		if !strings.Contains(s, want) {
			t.Fatalf("探测脚本缺少：%s", want)
		}
	}
}

func TestDeployFailReason(t *testing.T) {
	cases := map[string]string{
		"xxx MISSING_UPLOAD":  "上传的二进制不见了（可能 /tmp 不可写或被清理）",
		"CHECK_FAILED\nFATAL": "配置被拒",
		"NOT_ACTIVE":          "不是 active",
		"VERIFY_FAILED":       "跑不起来",
		"nothing-here":        "部署失败",
	}
	for out, want := range cases {
		got := deployFailReason(out)
		if !strings.Contains(got, want) {
			t.Fatalf("deployFailReason(%q) = %q，应含 %q", out, got, want)
		}
	}
}

func TestCleanANSI(t *testing.T) {
	in := "\x1b[31mFATAL\x1b[0m test"
	if got := cleanANSI(in); got != "FATAL test" {
		t.Fatalf("cleanANSI = %q", got)
	}
}

// 接管现网配置：解析 masque-server 的密码/证书/端口/地址池
func TestParseMasqueServerConfig(t *testing.T) {
	raw := `{
	  "log": {"level": "info"},
	  "endpoints": [
	    {"type": "tailscale", "tag": "x"},
	    {"type": "masque-server", "tag": "masque-server", "listen_port": 443,
	     "address": ["172.20.2.1/24"],
	     "users": [{"username": "masque", "password": "abcdef123456"}],
	     "tls": {"certificate_path": "/root/.acme.sh/ali/fullchain.cer",
	             "key_path": "/root/.acme.sh/ali/ali.key", "server_name": "ali.onino.xyz"}}
	  ]
	}`
	a, ok := parseMasqueServerConfig(raw)
	if !ok {
		t.Fatal("应能解析出 masque-server")
	}
	if a.Password != "abcdef123456" || a.CertPath != "/root/.acme.sh/ali/fullchain.cer" ||
		a.KeyPath != "/root/.acme.sh/ali/ali.key" || a.SNI != "ali.onino.xyz" ||
		a.ListenPort != 443 || a.AddrPool != "172.20.2.1/24" {
		t.Fatalf("解析结果不对：%+v", a)
	}
	if _, ok := parseMasqueServerConfig(""); ok {
		t.Fatal("空配置应返回 false")
	}
	if _, ok := parseMasqueServerConfig("{not json"); ok {
		t.Fatal("坏 JSON 应返回 false")
	}
	if _, ok := parseMasqueServerConfig(`{"endpoints":[{"type":"tailscale"}]}`); ok {
		t.Fatal("没有 masque-server 应返回 false")
	}
}

// mergeAdopt：密码必须沿用；证书/端口/地址池只在用户没指定时沿用
func TestMergeAdopt(t *testing.T) {
	base := func() vpsDeployPlan {
		return vpsDeployPlan{Host: "h", SNI: "new.example", ListenPort: 443,
			AddrPool: "172.20.9.1/24", MasquePassword: "NEWPASS", CertMode: "self"}
	}
	remote := adoptedVpsCfg{
		Password: "OLDPASS", CertPath: "/acme/full.cer", KeyPath: "/acme/k.key",
		SNI: "ali.onino.xyz", ListenPort: 443, AddrPool: "172.20.2.1/24",
	}
	// 用户什么都没指定 → 全部沿用（密码一定沿用）
	{
		p := base()
		ad := mergeAdopt(&p, remote, false, false, false)
		if p.MasquePassword != "OLDPASS" {
			t.Fatalf("密码应沿用现网：%s", p.MasquePassword)
		}
		if p.CertMode != "existing" || p.CertPath != "/acme/full.cer" || p.SNI != "ali.onino.xyz" {
			t.Fatalf("证书/SNI 应沿用：%+v", p)
		}
		if ad["password"] != true || ad["cert"] != "/acme/full.cer" {
			t.Fatalf("adopted 元信息不对：%v", ad)
		}
	}
	// 用户显式给了证书 → 以用户为准，但密码仍沿用
	{
		p := base()
		p.CertMode, p.CertPath, p.KeyPath = "existing", "/mine/c.pem", "/mine/k.pem"
		mergeAdopt(&p, remote, true, true, true)
		if p.CertPath != "/mine/c.pem" || p.MasquePassword != "OLDPASS" {
			t.Fatalf("用户证书应优先、密码仍沿用：%+v", p)
		}
	}
	// 远端没有密码（新装）→ 保持新生成
	{
		p := base()
		mergeAdopt(&p, adoptedVpsCfg{}, false, false, false)
		if p.MasquePassword != "NEWPASS" {
			t.Fatalf("无现网密码时应保留新密码：%s", p.MasquePassword)
		}
	}
}

// 探测脚本必须用 ss 的第 4 列（Local），并报告端口占用者
func TestVpsProbeScriptPortOwner(t *testing.T) {
	s := vpsProbeScript(443)
	if strings.Contains(s, "print $5") {
		t.Fatal("不该再用 $5（那是 Peer 列）")
	}
	for _, want := range []string{"print $4", "PORT_OWNER=ours", "PORT_OWNER=none", "':443$'"} {
		if !strings.Contains(s, want) {
			t.Fatalf("探测脚本缺少：%s", want)
		}
	}
}

// 合并式配置：接管已有部署时必须保留 outbounds/route/log 与其它 endpoints
func TestBuildMasqueConfigMerge(t *testing.T) {
	plan := vpsDeployPlan{
		Host: "ali.onino.xyz", SNI: "ali.onino.xyz", ListenPort: 443,
		AddrPool: "172.20.2.1/24", MasquePassword: "pw", CertMode: "existing",
		CertPath: "/acme/full.cer", KeyPath: "/acme/k.key", RemoteDir: vpsRemoteDir,
	}
	base := `{
	  "log": {"level": "info", "timestamp": true},
	  "outbounds": [{"type": "direct", "tag": "direct"}],
	  "route": {"final": "direct"},
	  "dns": {"servers": [{"tag": "local", "address": "223.5.5.5"}]},
	  "endpoints": [
	    {"type": "tailscale", "tag": "ts0"},
	    {"type": "masque-server", "tag": "masque-server", "listen_port": 9999,
	     "users": [{"username": "masque", "password": "OLD"}]}
	  ]
	}`
	out, err := buildMasqueConfig(plan, base)
	if err != nil {
		t.Fatalf("合并失败：%v", err)
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(out), &cfg); err != nil {
		t.Fatalf("产物不是合法 JSON：%v", err)
	}
	// 保留的顶层段
	if _, ok := cfg["outbounds"]; !ok {
		t.Fatal("outbounds 被丢了")
	}
	if _, ok := cfg["route"]; !ok {
		t.Fatal("route 被丢了")
	}
	if _, ok := cfg["dns"]; !ok {
		t.Fatal("dns 被丢了")
	}
	// log 保留用户原值（不降级成 warn）
	if cfg["log"].(map[string]any)["level"] != "info" {
		t.Fatalf("log.level 被改了：%v", cfg["log"])
	}
	// endpoints：tailscale 保留，masque-server 被替换成新的
	eps := cfg["endpoints"].([]any)
	if len(eps) != 2 {
		t.Fatalf("endpoints 数量应为 2，实际 %d", len(eps))
	}
	var ms map[string]any
	for _, e := range eps {
		m := e.(map[string]any)
		if m["type"] == "masque-server" {
			ms = m
		} else if m["type"] != "tailscale" {
			t.Fatalf("出现了意外 endpoint：%v", m)
		}
	}
	if ms == nil {
		t.Fatal("masque-server 端点丢失")
	}
	if ms["listen_port"] != float64(443) {
		t.Fatalf("端口没被替换：%v", ms["listen_port"])
	}
	users := ms["users"].([]any)
	if users[0].(map[string]any)["password"] != "pw" {
		t.Fatalf("密码没被替换")
	}

	// 新装（base 空）：只有 log + endpoints，且 log 默认 warn
	out2, err := masqueServerConfigJSON(plan)
	if err != nil {
		t.Fatalf("新装生成失败：%v", err)
	}
	var c2 map[string]any
	_ = json.Unmarshal([]byte(out2), &c2)
	if len(c2) != 2 {
		t.Fatalf("新装配置应只有 log/endpoints，实际 %v", c2)
	}
	if c2["log"].(map[string]any)["level"] != "warn" {
		t.Fatalf("新装 log.level 应为 warn")
	}
	// 远端配置坏了 → 拒绝覆盖（不能把用户配置写坏）
	if _, err := buildMasqueConfig(plan, "{not json"); err == nil {
		t.Fatal("非法底配置应报错而不是覆盖")
	}
}

// 部署脚本必须 restart（enable --now 对已运行服务是空操作）并检测陈旧进程
func TestDeployScriptRestartsWithStaleGuard(t *testing.T) {
	plan := vpsDeployPlan{Host: "h", SNI: "s", ListenPort: 443, AddrPool: "172.20.0.1/24",
		MasquePassword: "pw", CertMode: "self", RemoteBin: vpsRemoteBin, RemoteDir: vpsRemoteDir}
	cfg, _ := masqueServerConfigJSON(plan)
	script := vpsDeployScript(plan, cfg)
	for _, want := range []string{"systemctl restart sing-box-masque", "STALE_SERVICE", "SERVICE_AGE"} {
		if !strings.Contains(script, want) {
			t.Fatalf("脚本缺少：%s", want)
		}
	}
	// 注释里提到过这个词是正常的；只禁止真的执行 `systemctl enable --now`
	if strings.Contains(strings.Join(strings.Fields(script), " "), "systemctl enable --now") {
		t.Fatal("不该再用 systemctl enable --now（对已运行服务无效）")
	}
}

// SNI 带单引号/命令替换字符时必须被单引号转义，且 CHECK_FAILED 会还原旧配置
func TestVpsDeployScriptQuotesSNIAndRestoresOnCheckFail(t *testing.T) {
	plan := vpsDeployPlan{
		Host: "h", SNI: `evil"$(id)'x`, ListenPort: 443, AddrPool: "172.20.0.1/24",
		MasquePassword: "pw", CertMode: "self", RemoteBin: vpsRemoteBin, RemoteDir: vpsRemoteDir,
	}
	cfg, err := masqueServerConfigJSON(plan)
	if err != nil {
		t.Fatal(err)
	}
	script := vpsDeployScript(plan, cfg)
	if strings.Contains(script, `-subj "/CN=`) {
		t.Fatalf("-subj 不应直接拼在双引号里（有注入风险）：%s", script)
	}
	if !strings.Contains(script, `-subj `+shq("/CN="+plan.SNI)) {
		t.Fatalf("-subj 未用 shq 安全转义：%s", script)
	}
	if !strings.Contains(script, `if [ -n "$BAK" ]; then cp -a "$BAK" "$DIR/config.json"`) {
		t.Fatal("CHECK_FAILED 分支缺少恢复 $BAK 逻辑")
	}
	if got := deployFailReason("...MKDIR_FAILED..."); !strings.Contains(got, "目录") {
		t.Fatalf("deployFailReason 未识别 MKDIR_FAILED：%q", got)
	}
	if got := deployFailReason("STALE_SERVICE=200s"); !strings.Contains(got, "进程") {
		t.Fatalf("deployFailReason 未识别 STALE_SERVICE：%q", got)
	}
}
