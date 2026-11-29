package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestVpsInboundEndpointsRequireAuth(t *testing.T) {
	oldKey := vaultKey
	vaultKey = "test-inbound-key"
	t.Cleanup(func() { vaultKey = oldKey })

	for _, tc := range []struct {
		path    string
		handler http.HandlerFunc
	}{
		{"/vps/inbound/upsert", handleVpsInboundUpsert},
		{"/vps/inbound/delete", handleVpsInboundDelete},
	} {
		req := httptest.NewRequest(http.MethodPost, tc.path, bytes.NewBufferString(`{"host":"ali.onino.xyz"}`))
		w := httptest.NewRecorder()
		tc.handler(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("未认证访问 %s 应返回 401，实际 %d", tc.path, w.Code)
		}
	}
}

func TestValidateServerInboundAndPathGuard(t *testing.T) {
	// 合法 shadowsocks
	if err := validateServerInbound("inbounds", map[string]any{
		"type":        "shadowsocks",
		"listen_port": 59487,
		"method":      "aes-256-gcm",
		"password":    "pw-123",
	}); err != nil {
		t.Fatalf("合法 shadowsocks 应通过：%v", err)
	}

	// 非法协议 / 非法 section / 端口越界 / 缺必填字段
	badCases := []struct {
		name    string
		section string
		obj     map[string]any
	}{
		{"unsupported_protocol", "inbounds", map[string]any{"type": "socks", "listen_port": 1080}},
		{"bad_section", "outbounds", map[string]any{"type": "shadowsocks", "listen_port": 1000, "method": "aes-256-gcm", "password": "p"}},
		{"endpoints_only_masque", "endpoints", map[string]any{"type": "shadowsocks", "listen_port": 1000}},
		{"port_zero", "inbounds", map[string]any{"type": "vmess", "listen_port": 0, "users": []any{map[string]any{"uuid": "u"}}}},
		{"ss_missing_method", "inbounds", map[string]any{"type": "shadowsocks", "listen_port": 8388, "password": "p"}},
		{"vmess_missing_uuid", "inbounds", map[string]any{"type": "vmess", "listen_port": 8080}},
		{"tls_missing_cert", "inbounds", map[string]any{"type": "trojan", "listen_port": 443, "users": []any{map[string]any{"password": "p"}}, "tls": map[string]any{"enabled": true}}},
	}
	for _, c := range badCases {
		if err := validateServerInbound(c.section, c.obj); err == nil {
			t.Fatalf("%s 应被拒绝", c.name)
		}
	}

	// 路径安全白名单
	snap := remoteClientsSnapshot{
		Configs: []remoteSingboxCfg{
			{Service: "sing-box-masque", ConfigPath: "/etc/sing-box-masque/config.json", Raw: `{"endpoints":[]}`},
		},
	}
	rec := vpsRec{Host: "ali.onino.xyz"}
	if _, _, err := validateInboundTargetWithRec(rec, snap, "update", "inbounds", "evil", "/etc/passwd"); err == nil {
		t.Fatal("非法任意系统路径 /etc/passwd 必须被拒绝")
	}
	if _, _, err := validateInboundTargetWithRec(rec, snap, "create", "inbounds", "sing-box-proxy", "../etc/shadow"); err == nil {
		t.Fatal("含 .. 路径必须被拒绝")
	}
	// 首次新建 default sing-box-proxy 允许放行
	svc, raw, err := validateInboundTargetWithRec(rec, snap, "create", "inbounds", "sing-box-proxy", "/etc/sing-box-proxy/config.json")
	if err != nil || svc != "sing-box-proxy" || raw != "" {
		t.Fatalf("新建默认 sing-box-proxy 应放行：svc=%q raw=%q err=%v", svc, raw, err)
	}
}

func TestCheckInboundPortConflictTcpUdpAndSameItem(t *testing.T) {
	snap := remoteClientsSnapshot{
		Configs: []remoteSingboxCfg{
			{
				Service:    "sing-box-masque",
				ConfigPath: "/etc/sing-box-masque/config.json",
				Raw:        `{"endpoints":[{"type":"masque-server","tag":"masque-server","listen":"::","listen_port":443}]}`,
			},
			{
				Service:    "sing-box-proxy",
				ConfigPath: "/etc/sing-box-proxy/config.json",
				Raw: `{"inbounds":[
					{"type":"shadowsocks","tag":"ss-in","listen":"::","listen_port":65345,"method":"aes-256-gcm","password":"p"},
					{"type":"vmess","tag":"vm-443","listen":"::","listen_port":443,"users":[{"uuid":"u"}],"tls":{"enabled":true,"certificate_path":"/c","key_path":"/k"}}
				]}`,
			},
		},
	}

	// sa.onino.xyz 场景：UDP 443 masque-server 与 TCP 443 vmess 共存允许（新增 TCP trojan 443 也允许还是冲突？vm-443 占了 TCP 443 会冲突，但如果只在 UDP 443 下新增 TCP vless 443 不冲突！）
	onlyMasqueSnap := remoteClientsSnapshot{Configs: snap.Configs[:1]}
	if err := checkInboundPortConflict(onlyMasqueSnap, "/etc/sing-box-proxy/config.json", "inbounds", -1, map[string]any{
		"type": "vmess", "listen": "::", "listen_port": 443,
	}); err != nil {
		t.Fatalf("UDP 443 已存在时新增 TCP 443 应允许：%v", err)
	}

	// 但新增 shadowsocks(tcp+udp) 到 443 应报 UDP/TCP 冲突
	if err := checkInboundPortConflict(onlyMasqueSnap, "/etc/sing-box-proxy/config.json", "inbounds", -1, map[string]any{
		"type": "shadowsocks", "listen": "::", "listen_port": 443,
	}); err == nil || !strings.Contains(err.Error(), "443") {
		t.Fatalf("shadowsocks 占用 443 应与 masque-server 冲突：%v", err)
	}

	// 端口 65345 已有 SS -> 再加 SS 到 65345 冲突
	if err := checkInboundPortConflict(snap, "/etc/sing-box-proxy/config.json", "inbounds", -1, map[string]any{
		"type": "shadowsocks", "listen": "::", "listen_port": 65345,
	}); err == nil || !strings.Contains(err.Error(), "65345") {
		t.Fatalf("同端口 65345 应冲突：%v", err)
	}

	// 原位更新 index=0 (65345) 本身 -> 跳过自身，不误报
	if err := checkInboundPortConflict(snap, "/etc/sing-box-proxy/config.json", "inbounds", 0, map[string]any{
		"type": "shadowsocks", "listen": "::", "listen_port": 65345,
	}); err != nil {
		t.Fatalf("更新自身端口不应误报冲突：%v", err)
	}
}

func TestApplyInboundUpsertAndDeletePreservesRoutes(t *testing.T) {
	// 1) 全新初始化 sing-box-proxy 骨架
	ssObj := normalizeServerInbound("inbounds", map[string]any{
		"type":        "shadowsocks",
		"listen_port": 51234,
		"method":      "aes-256-gcm",
		"password":    "pw1",
	})
	freshCfg, changed, err := applyInboundUpsertToConfig("", "create", "inbounds", -1, "", "", 0, ssObj)
	if err != nil || !changed {
		t.Fatalf("新建骨架失败：err=%v changed=%v", err, changed)
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(freshCfg), &parsed); err != nil {
		t.Fatalf("新配置 JSON 非法：%v", err)
	}
	if _, ok := parsed["route"]; !ok || len(parsed["inbounds"].([]any)) != 1 {
		t.Fatalf("新建骨架结构异常：%s", freshCfg)
	}

	// 2) 向含 warp-socks 出站和 fallback 的配置追加与修改，必须完好保留路由与未知字段
	withWarp := `{
	  "log": {"level": "warn"},
	  "inbounds": [
	    {"type":"trojan","tag":"tj-in","listen":"::","listen_port":12443,"users":[{"password":"p1"}],"fallback":{"server":"127.0.0.1","server_port":80},"tls":{"enabled":true,"certificate_path":"/c","key_path":"/k"}}
	  ],
	  "outbounds": [
	    {"type":"direct","tag":"direct"},
	    {"type":"socks","tag":"warp-socks","server":"127.0.0.1","server_port":40000}
	  ],
	  "route": {"rules":[{"network":"tcp","outbound":"warp-socks"}],"final":"direct"}
	}`
	addedCfg, changed, err := applyInboundUpsertToConfig(withWarp, "create", "inbounds", -1, "", "", 0, ssObj)
	if err != nil || !changed {
		t.Fatalf("追加失败：%v", err)
	}
	if !strings.Contains(addedCfg, `"warp-socks"`) || !strings.Contains(addedCfg, `"fallback"`) {
		t.Fatalf("追加时丢失了 route/outbounds 或现有入站字段：%s", addedCfg)
	}

	// 修改第 0 条端口
	editedTrojan := map[string]any{
		"type":        "trojan",
		"tag":         "tj-in",
		"listen":      "::",
		"listen_port": 13443,
		"users":       []any{map[string]any{"password": "p2"}},
		"fallback":    map[string]any{"server": "127.0.0.1", "server_port": 80},
		"tls":         map[string]any{"enabled": true, "certificate_path": "/c", "key_path": "/k"},
	}
	updatedCfg, changed, err := applyInboundUpsertToConfig(addedCfg, "update", "inbounds", 0, "tj-in", "trojan", 12443, editedTrojan)
	if err != nil || !changed || !strings.Contains(updatedCfg, `13443`) || !strings.Contains(updatedCfg, `"warp-socks"`) {
		t.Fatalf("更新入站失败：changed=%v err=%v cfg=%s", changed, err, updatedCfg)
	}

	// 删除第 1 条 ss -> 剩余 1
	afterDel, rem, err := applyInboundDeleteFromConfig(updatedCfg, "inbounds", 1, "shadowsocks-51234-in", "shadowsocks", 51234, false)
	if err != nil || rem != 1 {
		t.Fatalf("删除第 2 条失败：rem=%d err=%v", rem, err)
	}
	// 非主服务删空最后一条 -> remaining=0 允许
	_, remZero, err := applyInboundDeleteFromConfig(afterDel, "inbounds", 0, "tj-in", "trojan", 13443, false)
	if err != nil || remZero != 0 {
		t.Fatalf("非主服务删空应返回 remaining=0：rem=%d err=%v", remZero, err)
	}

	// 主服务最后一条禁止删除
	masqueOnly := `{"endpoints":[{"type":"masque-server","tag":"masque-server","listen_port":443,"advertise_routes":["0.0.0.0/0"],"version":[3]}]}`
	if _, _, err := applyInboundDeleteFromConfig(masqueOnly, "endpoints", 0, "masque-server", "masque-server", 443, true); err == nil {
		t.Fatal("主服务最后一条接入应禁止删除")
	}

	// masque-server update 保留 advertise_routes & version
	upMasque, ch, err := applyInboundUpsertToConfig(masqueOnly, "update", "endpoints", 0, "masque-server", "masque-server", 443, map[string]any{
		"type": "masque-server", "tag": "masque-server", "listen": "::", "listen_port": 9443,
	})
	if err != nil || !ch || !strings.Contains(upMasque, `"advertise_routes"`) || !strings.Contains(upMasque, `"version"`) {
		t.Fatalf("masque-server 更新未保留 advertise_routes/version：err=%v cfg=%s", err, upMasque)
	}
}

func TestVpsInboundApplyScriptSecurityAndMarkers(t *testing.T) {
	s1 := vpsInboundApplyScript("/opt/sb';id", "/etc/sing-box-proxy/config.json", "sing-box-proxy", `{"inbounds":[]}`, false)
	for _, want := range []string{
		`BIN='/opt/sb'\'';id'`,
		`check -c "$TMP"`,
		`sing-box-proxy.service`,
		`RESTART_FAILED_RESTORED`,
		`APPLY_OK`,
	} {
		if !strings.Contains(s1, want) {
			t.Fatalf("启用脚本缺少 %q：%s", want, s1)
		}
	}

	s2 := vpsInboundApplyScript("/opt/sing-box-masque/sing-box", "/etc/sing-box-proxy/config.json", "sing-box-proxy", `{"inbounds":[]}`, true)
	if !strings.Contains(s2, "APPLY_STOPPED_OK") || !strings.Contains(s2, "STOP_EMPTY=1") {
		t.Fatalf("停用脚本缺少 APPLY_STOPPED_OK：%s", s2)
	}
}
