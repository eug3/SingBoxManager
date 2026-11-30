package main

// vps_reality.go — REALITY（VLESS + reality）接入面板的服务端支撑（2026-11-30）
//
// 职责：
//   1. POST /vps/reality/keypair —— 生成 X25519 密钥对（base64url，无填充，与 sing-box / Xray 一致）；
//      也支持只传 privateKey 反过来推导 publicKey（面板「推算公钥」用）；
//   2. 私钥 / short_id 的校验工具，供 inbound 表单校验与客户端节点生成共用。
//
// 说明：密钥在 99 本地生成，不经过远端 SSH；私钥只出现在服务端配置 JSON 里。

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"
	"regexp"
	"strings"
)

// realityKeyLen = X25519 私钥 / 公钥的字节长度
const realityKeyLen = 32

// realityShortIDRe = REALITY short_id：1..16 位十六进制（Xray 约定）
var realityShortIDRe = regexp.MustCompile(`^[0-9a-fA-F]{1,16}$`)

func b64urlRaw(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// newRealityKeypair 生成一对 X25519 密钥（base64url 无填充）
func newRealityKeypair() (priv string, pub string, err error) {
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", "", err
	}
	return b64urlRaw(k.Bytes()), b64urlRaw(k.PublicKey().Bytes()), nil
}

// decodeRealityKey 解析 base64url 私钥/公钥（兼容带填充的写法）
func decodeRealityKey(s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, fmt.Errorf("REALITY 密钥为空")
	}
	for _, enc := range []*base64.Encoding{
		base64.RawURLEncoding,
		base64.URLEncoding,
		base64.RawStdEncoding,
		base64.StdEncoding,
	} {
		if b, err := enc.DecodeString(s); err == nil && len(b) == realityKeyLen {
			return b, nil
		}
	}
	return nil, fmt.Errorf("REALITY 密钥必须是 %d 字节的 base64url 字符串", realityKeyLen)
}

// realityPublicKeyFromPrivate 由私钥推导公钥（供客户端节点配置）
func realityPublicKeyFromPrivate(privB64 string) (string, error) {
	raw, err := decodeRealityKey(privB64)
	if err != nil {
		return "", err
	}
	k, err := ecdh.X25519().NewPrivateKey(raw)
	if err != nil {
		return "", fmt.Errorf("REALITY 私钥无效：%v", err)
	}
	return b64urlRaw(k.PublicKey().Bytes()), nil
}

// newRealityShortID 生成 8 字节十六进制 short_id
func newRealityShortID() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// realityShortIDs 从配置里的 short_id（字符串或数组）取出非空列表
func realityShortIDs(v any) []string {
	out := []string{}
	switch t := v.(type) {
	case string:
		if s := strings.TrimSpace(t); s != "" {
			out = append(out, s)
		}
	case []any:
		for _, x := range t {
			if s := strings.TrimSpace(jsonString(x)); s != "" {
				out = append(out, s)
			}
		}
	case []string:
		for _, s := range t {
			if strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
	}
	return out
}

// validateRealityShortID 校验 short_id 列表（至少一个、每个 1..16 位十六进制）
func validateRealityShortID(v any) error {
	ids := realityShortIDs(v)
	if len(ids) == 0 {
		return fmt.Errorf("REALITY 必须填写 short_id")
	}
	for _, s := range ids {
		if !realityShortIDRe.MatchString(s) {
			return fmt.Errorf("REALITY short_id 必须是 1..16 位十六进制（当前 %q）", s)
		}
	}
	return nil
}

// handleVpsRealityKeypair POST /vps/reality/keypair —— 生成 REALITY 密钥对 / 由私钥推算公钥
//
// 请求：{ "privateKey": "" }（留空则生成新密钥对）
// 应答：{ ok, privateKey, publicKey, shortId }
func handleVpsRealityKeypair(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		PrivateKey string `json:"privateKey"`
	}
	// body 可省略（纯生成）：解析失败不写应答
	_ = readJSONLenient(w, r, &req)

	priv := strings.TrimSpace(req.PrivateKey)
	var pub string
	var err error
	if priv != "" {
		pub, err = realityPublicKeyFromPrivate(priv)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
	} else {
		priv, pub, err = newRealityKeypair()
		if err != nil {
			fail(w, 500, "生成 REALITY 密钥对失败："+err.Error())
			return
		}
	}
	sid := ""
	if s, e := newRealityShortID(); e == nil {
		sid = s
	}
	writeJSON(w, 200, map[string]any{
		"ok":         true,
		"privateKey": priv,
		"publicKey":  pub,
		"shortId":    sid,
	})
}