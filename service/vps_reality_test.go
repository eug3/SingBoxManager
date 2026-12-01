package main

import (
	"encoding/base64"
	"strings"
	"testing"
)

// REALITY 密钥对与 short_id 的纯函数回归（面板「生成密钥对」按钮的后端）

func TestRealityKeypairRoundtrip(t *testing.T) {
	priv, pub, err := newRealityKeypair()
	if err != nil {
		t.Fatalf("newRealityKeypair: %v", err)
	}
	// base64url 无填充、32 字节 → 43 字符
	if len(priv) != 43 || len(pub) != 43 {
		t.Fatalf("密钥长度应为 43 字符，实际 priv=%d pub=%d", len(priv), len(pub))
	}
	rawPriv, err := decodeRealityKey(priv)
	if err != nil || len(rawPriv) != realityKeyLen {
		t.Fatalf("私钥解析失败：%v len=%d", err, len(rawPriv))
	}
	// 由私钥应能推导出同一把公钥（客户端节点就是这么来的）
	derived, err := realityPublicKeyFromPrivate(priv)
	if err != nil {
		t.Fatalf("推导公钥失败：%v", err)
	}
	if derived != pub {
		t.Fatalf("推导公钥与生成公钥不一致：%q vs %q", derived, pub)
	}
	// 两把私钥不应相同
	priv2, _, err := newRealityKeypair()
	if err != nil {
		t.Fatalf("第二次生成失败：%v", err)
	}
	if priv2 == priv {
		t.Fatal("两次生成的私钥相同，随机源异常")
	}
}

func TestRealityPublicKeyRejectsInvalid(t *testing.T) {
	for _, bad := range []string{"", "not-base64!!", base64.RawURLEncoding.EncodeToString([]byte("short"))} {
		if _, err := realityPublicKeyFromPrivate(bad); err == nil {
			t.Fatalf("非法私钥 %q 应报错", bad)
		}
	}
}

func TestRealityShortID(t *testing.T) {
	sid, err := newRealityShortID()
	if err != nil {
		t.Fatalf("newRealityShortID: %v", err)
	}
	if len(sid) != 16 || !realityShortIDRe.MatchString(sid) {
		t.Fatalf("short_id 应为 16 位十六进制，实际 %q", sid)
	}
	if err := validateRealityShortID([]any{sid}); err != nil {
		t.Fatalf("合法 short_id 被拒：%v", err)
	}
	if err := validateRealityShortID(sid); err != nil {
		t.Fatalf("字符串形式 short_id 应接受：%v", err)
	}
	for _, bad := range []any{"", []any{}, "xyz", strings.Repeat("a", 17)} {
		if err := validateRealityShortID(bad); err == nil {
			t.Fatalf("非法 short_id %#v 应报错", bad)
		}
	}
}

func TestRealityShortIDsExtraction(t *testing.T) {
	if got := realityShortIDs([]any{"aa", "bb"}); len(got) != 2 || got[0] != "aa" {
		t.Fatalf("数组形式解析失败：%#v", got)
	}
	if got := realityShortIDs(" cc "); len(got) != 1 || got[0] != "cc" {
		t.Fatalf("字符串形式解析失败：%#v", got)
	}
	if got := realityShortIDs(nil); len(got) != 0 {
		t.Fatalf("nil 应得空列表：%#v", got)
	}
}

// validateServerInbound 对 REALITY 的必填项校验
func TestValidateServerInboundReality(t *testing.T) {
	base := func() map[string]any {
		return map[string]any{
			"type":        "vless",
			"tag":         "vless-reality-443",
			"listen":      "::",
			"listen_port": float64(8443),
			"users":       []any{map[string]any{"uuid": "7c8cbd1c-eedf-4253-89a7-2bf76359b71f", "flow": "xtls-rprx-vision"}},
			"tls": map[string]any{
				"enabled":     true,
				"server_name": "g.onino.xyz",
				"reality": map[string]any{
					"enabled":     true,
					"private_key": "oJAmBdqrFKK_483CACoGqr4RVgChxqXN_JHBe_gAnWc",
					"short_id":    []any{"0f1e2d3c4b5a6978"},
					"handshake":   map[string]any{"server": "127.0.0.1", "server_port": float64(443)},
				},
			},
		}
	}
	if err := validateServerInbound("inbounds", base()); err != nil {
		t.Fatalf("合法 REALITY 入站被拒：%v", err)
	}

	// 缺 server_name
	o := base()
	o["tls"].(map[string]any)["server_name"] = ""
	if err := validateServerInbound("inbounds", o); err == nil {
		t.Fatal("缺 server_name 应报错")
	}
	// 缺私钥
	o = base()
	o["tls"].(map[string]any)["reality"].(map[string]any)["private_key"] = ""
	if err := validateServerInbound("inbounds", o); err == nil {
		t.Fatal("缺 private_key 应报错")
	}
	// 私钥格式不对
	o = base()
	o["tls"].(map[string]any)["reality"].(map[string]any)["private_key"] = "bad-key"
	if err := validateServerInbound("inbounds", o); err == nil {
		t.Fatal("非法 private_key 应报错")
	}
	// 缺 short_id
	o = base()
	o["tls"].(map[string]any)["reality"].(map[string]any)["short_id"] = []any{}
	if err := validateServerInbound("inbounds", o); err == nil {
		t.Fatal("缺 short_id 应报错")
	}
}