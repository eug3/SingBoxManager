package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleVpsClientsRequiresAuth(t *testing.T) {
	oldKey := vaultKey
	vaultKey = "test-vps-clients-key"
	t.Cleanup(func() { vaultKey = oldKey })

	req := httptest.NewRequest(http.MethodPost, "/vps/clients", bytes.NewBufferString(`{"host":"ali.onino.xyz"}`))
	w := httptest.NewRecorder()
	handleVpsClients(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("未认证访问 /vps/clients 应返回 401，实际：%d body=%s", w.Code, w.Body.String())
	}
}

func TestParseNginxProxyHints(t *testing.T) {
	raw := `
### FILE /etc/nginx/sites-enabled/skn.conf
server {
    listen 80;
    listen [::]:443 ssl http2;
    listen 443 ssl;
    server_name _ skn.onino.xyz www.skn.onino.xyz;

    # 注释行里的 proxy_pass http://127.0.0.1:9999; 不应解析
    location / {
        return 404;
    }

    location ^~ /rayws {
        proxy_pass http://127.0.0.1:47923;
    }
}
server {
    listen 8080;
    server_name plain.example.com;
    location /h { proxy_pass http://localhost:16443; }
}
`
	hints := parseNginxProxyHints(raw, true)
	if len(hints) != 2 {
		t.Fatalf("期望识别 2 条 nginx 反代，实际 %d：%+v", len(hints), hints)
	}
	h0 := hints[0]
	if h0.Proxy != "nginx" || !h0.Active || h0.ListenPort != 443 || !h0.TLS ||
		h0.ServerName != "skn.onino.xyz" || h0.Path != "/rayws" || h0.TargetPort != 47923 {
		t.Fatalf("第一条 nginx 反代字段异常：%+v", h0)
	}
	h1 := hints[1]
	if h1.ListenPort != 8080 || h1.TLS || h1.ServerName != "plain.example.com" || h1.Path != "/h" || h1.TargetPort != 16443 {
		t.Fatalf("第二条 nginx 反代字段异常：%+v", h1)
	}
}

func TestParseCaddyProxyHints(t *testing.T) {
	raw := `
### FILE /etc/caddy/Caddyfile
{
    admin off
}
(common_headers) {
    header_up Host {upstream_hostport}
}
g.onino.xyz:443 {
    reverse_proxy /efba1234 127.0.0.1:31591
}
ws.example.com {
    @ws_matcher {
        path /myws*
    }
    reverse_proxy @ws_matcher http://127.0.0.1:12345 {
        import common_headers
    }
}
handle.example.com {
    handle /hpath {
        reverse_proxy localhost:5678
    }
}
### FILE /etc/caddy/sites/frag.conf
# 被 site import 的顶层片段
reverse_proxy /frag 127.0.0.1:24680
`
	hints := parseCaddyProxyHints(raw, true)
	if len(hints) != 4 {
		t.Fatalf("期望识别 4 条 caddy 反代，实际 %d：%+v", len(hints), hints)
	}
	if hints[0].ServerName != "g.onino.xyz" || hints[0].ListenPort != 443 || !hints[0].TLS ||
		hints[0].Path != "/efba1234" || hints[0].TargetPort != 31591 {
		t.Fatalf("Caddy #0 解析异常：%+v", hints[0])
	}
	if hints[1].ServerName != "ws.example.com" || hints[1].Path != "/myws" || hints[1].TargetPort != 12345 {
		t.Fatalf("Caddy #1 @matcher 解析异常：%+v", hints[1])
	}
	if hints[2].ServerName != "handle.example.com" || hints[2].Path != "/hpath" || hints[2].TargetPort != 5678 {
		t.Fatalf("Caddy #2 handle 解析异常：%+v", hints[2])
	}
	if hints[3].ServerName != "" || hints[3].ListenPort != 443 || !hints[3].TLS || hints[3].Path != "/frag" || hints[3].TargetPort != 24680 {
		t.Fatalf("Caddy #3 顶层片段解析异常：%+v", hints[3])
	}
}

func TestBuildVpsClientsListAllTopologies(t *testing.T) {
	// ① ali 形态：masque-server + shadowsocks + WARP TCP egress
	t.Run("ali_warp_egress", func(t *testing.T) {
		masqueCfg := `{
		  "endpoints": [{
		    "type": "masque-server", "tag": "masque-server", "listen": "::", "listen_port": 443,
		    "version": [3], "address": ["172.20.2.1/24"], "mtu": 1280,
		    "users": [{"username": "masque", "password": "pw1"}],
		    "tls": {"enabled": true, "server_name": "ali.onino.xyz", "certificate_path": "/c.pem", "key_path": "/k.pem"}
		  }],
		  "outbounds": [
		    {"type": "direct", "tag": "direct"},
		    {"type": "socks", "tag": "warp-socks", "server": "127.0.0.1", "server_port": 40000}
		  ],
		  "route": {"rules": [{"network": "tcp", "outbound": "warp-socks"}], "final": "direct"}
		}`
		proxyCfg := `{
		  "inbounds": [
		    {"type": "shadowsocks", "tag": "ss-in", "listen": "::", "listen_port": 65345, "method": "aes-256-gcm", "password": "ss-pw"}
		  ],
		  "outbounds": [
		    {"type": "direct", "tag": "direct"},
		    {"type": "socks", "tag": "warp-socks", "server": "127.0.0.1", "server_port": 40000}
		  ],
		  "route": {"rules": [{"network": "tcp", "outbound": "warp-socks"}], "final": "direct"}
		}`
		rec := vpsRec{Host: "ali.onino.xyz", Name: "ali"}
		items, svcs := buildVpsClientsList(rec, remoteClientsSnapshot{
			Configs: []remoteSingboxCfg{
				{Service: "sing-box-masque", ConfigPath: "/etc/sing-box-masque/config.json", State: "active", Active: true, Raw: masqueCfg},
				{Service: "sing-box-proxy", ConfigPath: "/etc/sing-box-proxy/config.json", State: "active", Active: true, Raw: proxyCfg},
			},
		})
		if len(items) != 2 || len(svcs) != 2 {
			t.Fatalf("ali 期望 2 条 client、2 个服务，实际 %d / %d", len(items), len(svcs))
		}
		if items[0].Protocol != "masque-client" || !items[0].Primary || items[0].Tag != "ali" {
			t.Fatalf("ali 主节点异常：%+v", items[0])
		}
		if !strings.Contains(items[0].Egress, "warp-socks") || !strings.Contains(items[1].Egress, "TCP → warp-socks (127.0.0.1:40000)") {
			t.Fatalf("ali egress 摘要缺失：m=%q s=%q", items[0].Egress, items[1].Egress)
		}
		if items[1].Tag != "ali-ss" || items[1].ClientPort != 65345 || items[1].Network != "tcp+udp" || items[1].Server != "ali.onino.xyz" {
			t.Fatalf("ali ss 条目异常：%+v", items[1])
		}
		for _, forbidden := range []string{"listen", "listen_port", "users"} {
			if _, ok := items[1].Node[forbidden]; ok {
				t.Fatalf("ss client 不应包含服务端字段 %q", forbidden)
			}
		}
	})

	// ② skn-one 形态：masque-server + Nginx 443 反代 VMess-WS + Shadowsocks
	t.Run("skn_nginx_fronted", func(t *testing.T) {
		masqueCfg := `{"endpoints":[{"type":"masque-server","listen_port":443,"users":[{"password":"mpw"}],"tls":{"server_name":"skn.onino.xyz"}}]}`
		proxyCfg := `{
		  "inbounds": [
		    {"type":"vmess","tag":"vm-in","listen":"127.0.0.1","listen_port":47923,"users":[{"uuid":"u-1","alterId":0}],"transport":{"type":"ws","path":"/rayws"}},
		    {"type":"shadowsocks","tag":"ss-in","listen":"::","listen_port":48960,"method":"aes-256-gcm","password":"spw"}
		  ]
		}`
		hints := parseNginxProxyHints(`
server {
  listen 443 ssl http2;
  server_name skn.onino.xyz;
  location /rayws { proxy_pass http://127.0.0.1:47923; }
}`, true)
		rec := vpsRec{Host: "152.69.225.85", Name: "skn-one"}
		items, _ := buildVpsClientsList(rec, remoteClientsSnapshot{
			Configs: []remoteSingboxCfg{
				{Service: "sing-box-masque", ConfigPath: "/etc/sing-box-masque/config.json", State: "active", Active: true, Raw: masqueCfg},
				{Service: "sing-box-proxy", ConfigPath: "/etc/sing-box-proxy/config.json", State: "active", Active: true, Raw: proxyCfg},
			},
			ProxyHints: hints,
		})
		if len(items) != 3 {
			t.Fatalf("skn-one 期望 3 条 client，实际 %d", len(items))
		}
		vm := items[1]
		if vm.Protocol != "vmess" || vm.ClientPort != 443 || vm.ListenPort != 47923 || vm.Server != "skn.onino.xyz" || !vm.TLS || vm.ViaProxy != "nginx :443 → :47923" {
			t.Fatalf("vmess Nginx 反代识别异常：%+v", vm)
		}
		tr, _ := vm.Node["transport"].(map[string]any)
		hdrs, _ := tr["headers"].(map[string]any)
		if tr["type"] != "ws" || tr["path"] != "/rayws" || hdrs["Host"] != "skn.onino.xyz" || vm.Node["security"] != "auto" {
			t.Fatalf("vmess client node transport/headers 异常：%v", vm.Node)
		}
		if ss := items[2]; ss.Server != "152.69.225.85" || ss.ClientPort != 48960 || ss.TLS {
			t.Fatalf("ss 不应被反代或 TLS 污染：%+v", ss)
		}
	})

	// ③ g 形态：Caddy 443 反代 trojan+ws
	t.Run("g_caddy_fronted", func(t *testing.T) {
		proxyCfg := `{"inbounds":[{"type":"trojan","listen":"127.0.0.1","listen_port":31591,"users":[{"password":"tpw"}],"transport":{"type":"ws","path":"/efba"}}]}`
		hints := parseCaddyProxyHints("g.onino.xyz:443 {\n  reverse_proxy /efba 127.0.0.1:31591\n}\n", true)
		rec := vpsRec{Host: "g.onino.xyz", Name: "g"}
		items, _ := buildVpsClientsList(rec, remoteClientsSnapshot{
			Configs:    []remoteSingboxCfg{{Service: "sing-box-proxy", ConfigPath: "/etc/sing-box-proxy/config.json", State: "active", Active: true, Raw: proxyCfg}},
			ProxyHints: hints,
		})
		if len(items) != 1 || !items[0].Primary {
			t.Fatalf("无 masque 时首条应自动成为 Primary：%+v", items)
		}
		trj := items[0]
		if trj.ClientPort != 443 || trj.ListenPort != 31591 || !trj.TLS || trj.ViaProxy != "caddy :443 → :31591" {
			t.Fatalf("trojan Caddy 反代字段异常：%+v", trj)
		}
	})

	// ④ sa + skn-sec 形态：直接 TLS、fallback 隔离、未匹配 443 反代告警、同协议去重
	t.Run("sa_and_skn_sec_warnings_and_dedup", func(t *testing.T) {
		proxyCfg := `{
		  "inbounds": [
		    {"type":"trojan","tag":"t1","listen":"::","listen_port":12443,"users":[{"password":"tpw"}],"fallback":{"server":"127.0.0.1","server_port":80},"tls":{"enabled":true,"certificate_path":"/c.pem","key_path":"/k.pem"}},
		    {"type":"vmess","tag":"v1","listen":"::","listen_port":7299,"users":[{"uuid":"u-7299"}],"transport":{"type":"ws","path":"/ws"}},
		    {"type":"vmess","tag":"v2","listen":"::","listen_port":443,"users":[{"uuid":"u-443"}],"tls":{"enabled":true,"server_name":"sa.onino.xyz"},"transport":{"type":"ws","path":"/86RDNcfJ/"}}
		  ]
		}`
		// Nginx 指向错误的 16496，不匹配 7299
		hints := parseNginxProxyHints("server {\n listen 443 ssl;\n server_name skn-sec.onino.xyz;\n location /ws { proxy_pass http://127.0.0.1:16496; }\n}", true)
		rec := vpsRec{Host: "skn-sec.onino.xyz", Name: "skn-sec"}
		items, _ := buildVpsClientsList(rec, remoteClientsSnapshot{
			Configs:    []remoteSingboxCfg{{Service: "sing-box-proxy", ConfigPath: "/etc/sing-box-proxy/config.json", State: "active", Active: true, Raw: proxyCfg}},
			ProxyHints: hints,
		})
		if len(items) != 3 {
			t.Fatalf("期望 3 条，实际 %d", len(items))
		}
		if _, hasFB := items[0].Node["fallback"]; hasFB {
			t.Fatal("trojan client 不应包含服务端 fallback 字段")
		}
		if tlsObj, _ := items[0].Node["tls"].(map[string]any); tlsObj["certificate_path"] != nil || tlsObj["server_name"] != "skn-sec.onino.xyz" {
			t.Fatalf("trojan tls 字段异常：%v", tlsObj)
		}
		if !strings.Contains(items[1].Warning, "未检测到 443 反代") || items[1].ClientPort != 7299 {
			t.Fatalf("未匹配反代的 WS 应带告警：%+v", items[1])
		}
		if items[1].Tag == items[2].Tag {
			t.Fatalf("同协议多实例 tag 必须去重：%q vs %q", items[1].Tag, items[2].Tag)
		}
		if items[2].ClientPort != 443 || !items[2].TLS || items[2].Path != "/86RDNcfJ/" {
			t.Fatalf("直连 TLS WS 提取异常：%+v", items[2])
		}
	})
}

func TestParseRemoteClientsCollectOutputAndScriptSafety(t *testing.T) {
	script := vpsClientsCollectScript(vpsSingboxLayout{
		BinPath:     "/opt/sb/sing-box",
		ConfigPath:  "/etc/sb';id/config.json",
		ServiceName: "sing-box-masque",
	})
	if strings.Contains(script, `\+`) {
		t.Fatal("采集脚本不应使用 GNU 专有 sed \\+ 语法")
	}
	if !strings.Contains(script, `DFLT_CFG='/etc/sb'\'';id/config.json'`) {
		t.Fatalf("采集脚本未安全转义 ConfigPath：%s", script)
	}

	sbB64 := base64.StdEncoding.EncodeToString([]byte(`{"endpoints":[{"type":"masque-server","listen_port":443,"users":[{"password":"pw"}]}]}`))
	ngB64 := base64.StdEncoding.EncodeToString([]byte("### FILE /etc/nginx/conf.d/a.conf\nserver {\n  listen 443 ssl;\n  server_name edge.example.com;\n  location /ws { proxy_pass http://127.0.0.1:47923; }\n}\n"))
	cdB64 := base64.StdEncoding.EncodeToString([]byte("### FILE /etc/caddy/Caddyfile\ng.example.com:443 {\n  reverse_proxy /efba 127.0.0.1:31591\n}\n"))

	rawOut := strings.Join([]string{
		"SB_CFG\tsing-box-masque\t/etc/sing-box-masque/config.json\tactive\t" + sbB64,
		"PROXY_CFG\tnginx\tactive\t" + ngB64,
		"PROXY_CFG\tcaddy\tinactive\t" + cdB64,
		"CLIENTS_DONE",
	}, "\n")

	snap := parseRemoteClientsCollectOutput(rawOut)
	if len(snap.Configs) != 1 || !snap.Configs[0].Active || snap.Configs[0].Service != "sing-box-masque" {
		t.Fatalf("解析 SB_CFG 失败：%+v", snap.Configs)
	}
	if len(snap.ProxyHints) != 2 || !snap.ProxyHints[0].Active || snap.ProxyHints[1].Active {
		t.Fatalf("解析 PROXY_CFG 失败：%+v", snap.ProxyHints)
	}

	// 验证 JSON 字段完整性（不包含服务端字段）
	rec := vpsRec{Host: "1.2.3.4", Name: "Edge"}
	items, _ := buildVpsClientsList(rec, snap)
	if len(items) != 1 {
		t.Fatalf("期望 1 条，实际 %d", len(items))
	}
	jb, err := json.Marshal(items[0].Node)
	if err != nil || !strings.Contains(string(jb), `"masque-client"`) {
		t.Fatalf("Node 序列化异常：%v %s", err, string(jb))
	}
}

// AnyTLS 入站必须被解析成 client（2026-12-01：昨天在多台 VPS 加的 anytls 接入在页面上显示不出来，
// 原因是 extractInboundClient 的协议白名单漏了 anytls）
func TestExtractAnyTlsClient(t *testing.T) {
	proxyCfg := `{
	  "inbounds": [
	    {"type":"anytls","tag":"anytls-443","listen":"::","listen_port":443,
	     "users":[{"password":"at-pw"}],
	     "tls":{"enabled":true,"server_name":"arm.onino.xyz","certificate_path":"/etc/sing-box-masque/cert.pem","key_path":"/etc/sing-box-masque/key.pem"}}
	  ]
	}`
	rec := vpsRec{Host: "arm.onino.xyz", Name: "masque-arm"}
	items, svcs := buildVpsClientsList(rec, remoteClientsSnapshot{
		Configs: []remoteSingboxCfg{
			{Service: "sing-box-proxy", ConfigPath: "/etc/sing-box-proxy/config.json", State: "active", Active: true, Raw: proxyCfg},
		},
	})
	if len(items) != 1 || len(svcs) != 1 {
		t.Fatalf("anytls 期望 1 条 client / 1 个服务，实际 %d / %d", len(items), len(svcs))
	}
	it := items[0]
	if it.Protocol != "anytls" || it.Kind != "outbound" || it.ListenPort != 443 || it.ClientPort != 443 {
		t.Fatalf("anytls 条目基础字段异常：%+v", it)
	}
	if !it.TLS || it.SNI != "arm.onino.xyz" || it.Server != "arm.onino.xyz" {
		t.Fatalf("anytls TLS/SNI 字段异常：%+v", it)
	}
	if it.Node["type"] != "anytls" || it.Node["password"] != "at-pw" {
		t.Fatalf("anytls 客户端节点缺 password：%+v", it.Node)
	}
	tlsObj, _ := it.Node["tls"].(map[string]any)
	if tlsObj == nil || tlsObj["enabled"] != true || tlsObj["server_name"] != "arm.onino.xyz" {
		t.Fatalf("anytls 客户端节点 tls 异常：%+v", it.Node["tls"])
	}
	if tlsObj["insecure"] != true {
		t.Fatalf("自签证书（/etc/sing-box-masque/cert.pem）的 anytls 客户端必须 insecure=true：%+v", tlsObj)
	}
	for _, forbidden := range []string{"users", "listen", "listen_port"} {
		if _, ok := it.Node[forbidden]; ok {
			t.Fatalf("anytls client 不应包含服务端字段 %q", forbidden)
		}
	}
}

// AnyTLS 挂在 Nginx stream（ssl_preread + SNI 分流）后面时，客户端必须连公网 443，
// 而不是后端回环端口。2026-12-03 现网 ali 就是这种拓扑：anytls 监听 127.0.0.1:15443，
// stream 把 ali.onino.xyz:443 转发过去；旧解析只给 15443，客户端连不上。
func TestExtractAnyTlsClientBehindNginxStream(t *testing.T) {
	proxyCfg := `{
	  "inbounds": [
	    {"type":"anytls","tag":"anytls-15443","listen":"127.0.0.1","listen_port":15443,
	     "users":[{"name":"u0","password":"at-stream-pw"}],
	     "tls":{"enabled":true,"server_name":"ali.onino.xyz",
	            "certificate_path":"/root/.acme.sh/ali.onino.xyz_ecc/fullchain.cer",
	            "key_path":"/root/.acme.sh/ali.onino.xyz_ecc/ali.onino.xyz.key"}}
	  ]
	}`
	nginxCfg := `stream {
    map $ssl_preread_server_name $sni_backend {
        ali.onino.xyz 127.0.0.1:15443;
        default       127.0.0.1:10443;
    }
    server {
        listen 443;
        listen [::]:443;
        ssl_preread on;
        proxy_pass $sni_backend;
    }
}`
	hints := parseNginxProxyHints(nginxCfg, true)
	if len(hints) != 2 {
		t.Fatalf("期望解析出 2 条 nginx stream 反代，实际 %d：%+v", len(hints), hints)
	}
	hit := false
	for _, h := range hints {
		if h.TargetPort == 15443 {
			hit = true
			if h.ListenPort != 443 || !h.TLS || h.ServerName != "ali.onino.xyz" || h.Proxy != "nginx-stream" {
				t.Fatalf("ali stream 反代字段异常：%+v", h)
			}
		}
	}
	if !hit {
		t.Fatalf("没有解析到目标端口 15443 的 stream 反代：%+v", hints)
	}

	rec := vpsRec{Host: "ali.onino.xyz", Name: "ali"}
	items, _ := buildVpsClientsList(rec, remoteClientsSnapshot{
		Configs:    []remoteSingboxCfg{{Service: "sing-box-proxy", ConfigPath: "/etc/sing-box-proxy/config.json", State: "active", Active: true, Raw: proxyCfg}},
		ProxyHints: hints,
	})
	if len(items) != 1 {
		t.Fatalf("期望 1 条 anytls client，实际 %d", len(items))
	}
	it := items[0]
	if it.ClientPort != 443 || it.ListenPort != 15443 {
		t.Fatalf("anytls 客户端端口异常（应连 443 / 监听 15443）：%+v", it)
	}
	if it.Server != "ali.onino.xyz" || it.SNI != "ali.onino.xyz" || it.ViaProxy != "nginx-stream :443 → :15443" {
		t.Fatalf("anytls 反代字段异常：%+v", it)
	}
	if it.Node["server_port"] != 443 {
		t.Fatalf("客户端节点 server_port 应为 443：%+v", it.Node)
	}
	tlsObj, _ := it.Node["tls"].(map[string]any)
	if tlsObj == nil || tlsObj["server_name"] != "ali.onino.xyz" {
		t.Fatalf("客户端 TLS SNI 异常：%+v", it.Node["tls"])
	}
	if _, hasInsecure := tlsObj["insecure"]; hasInsecure {
		t.Fatalf("ACME 证书不应默认 insecure：%+v", tlsObj)
	}
}

func TestTlsCertLikelySelfSigned(t *testing.T) {
	cases := []struct {
		path string
		want bool
	}{
		{"/etc/sing-box-masque/cert.pem", true},
		{"/usr/local/etc/xray/cert.pem", true},
		{"/root/.acme.sh/ali.onino.xyz_ecc/fullchain.cer", false},
		{"/etc/letsencrypt/live/a.example/fullchain.pem", false},
		{"", false},
	}
	for _, c := range cases {
		if got := tlsCertLikelySelfSigned(c.path); got != c.want {
			t.Fatalf("tlsCertLikelySelfSigned(%q) = %v，期望 %v", c.path, got, c.want)
		}
	}
}

// 主 masque-client 的 tag 被历史数据写成了 ali-anytls 时，真实 AnyTLS 不能被迫叫 ali-anytls-2。
func TestNormalizeMasquePrimaryTagCollision(t *testing.T) {
	rec := vpsRec{Host: "ali.onino.xyz", Name: "ali", NodeJSON: `{"type":"masque-client","tag":"ali-anytls","server":"ali.onino.xyz","server_port":443}`}
	cases := map[string]string{
		"ali-anytls":   "ali-masque",
		"ali-anytls-2": "ali-masque",
		"ali-masque":   "ali-masque",
		"alt-anytls":   "alt-anytls", // 不是本机 base tag，别乱改
		"ali":          "ali",
	}
	for in, want := range cases {
		if got := normalizeMasquePrimaryTag(rec, in); got != want {
			t.Errorf("normalizeMasquePrimaryTag(%q) = %q，期望 %q", in, got, want)
		}
	}

	masqueCfg := `{"endpoints":[{"type":"masque-server","tag":"masque-server","listen_port":443,
	  "users":[{"password":"mpw"}],"tls":{"enabled":true,"server_name":"ali.onino.xyz"}}]}`
	proxyCfg := `{"inbounds":[{"type":"anytls","tag":"anytls-15443","listen":"::","listen_port":15443,
	  "users":[{"password":"apw"}],"tls":{"enabled":true,"server_name":"ali.onino.xyz"}}]}`
	items, _ := buildVpsClientsList(rec, remoteClientsSnapshot{Configs: []remoteSingboxCfg{
		{Service: "sing-box-masque", ConfigPath: "/etc/sing-box-masque/config.json", State: "active", Active: true, Raw: masqueCfg},
		{Service: "sing-box-proxy", ConfigPath: "/etc/sing-box-proxy/config.json", State: "active", Active: true, Raw: proxyCfg},
	}})
	if len(items) != 2 {
		t.Fatalf("期望 2 条，实际 %d", len(items))
	}
	if items[0].Protocol != "masque-client" || items[0].Tag != "ali-masque" {
		t.Fatalf("主 masque-client 应归一为 ali-masque：%+v", items[0])
	}
	if items[1].Protocol != "anytls" || items[1].Tag != "ali-anytls" {
		t.Fatalf("真实 anytls 应叫 ali-anytls：%+v", items[1])
	}
}
