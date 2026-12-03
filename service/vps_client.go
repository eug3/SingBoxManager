package main

// vps_client.go — 远程 VPS 服务端配置 ↔ 共享节点池 client 双向提取与同步（2026-11-29）
//
// 目标：
//   1. POST /vps/client  —— 从 VPS 台账（nodeJson）或远端 sing-box 配置读取/构造主 client 节点，
//      同时支持 masque-server endpoint 与标准入站（hysteria2/tuic/trojan/vless/vmess/shadowsocks）；
//   2. POST /vps/clients —— 一次 SSH 只读采集远端全部 sing-box 服务配置与 Nginx/Caddy 反代提示，
//      返回这台 VPS 可供导入的完整服务端 Client 清单；
//   3. POST /vps/sync    —— 把共享节点修改同步回 VPS 台账，并按需更新远端 masque-server 配置并安全重启。

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

func jsonInt(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	default:
		return 0
	}
}

func jsonString(v any) string {
	s, _ := v.(string)
	return strings.TrimSpace(s)
}

func nodeKindForType(typ string) string {
	t := strings.ToLower(strings.TrimSpace(typ))
	if t == "masque-client" || strings.HasPrefix(t, "masque") {
		return "endpoint"
	}
	return "outbound"
}

func existingNodeMeta(nodeJSON string) (tag string, insecure *bool) {
	if strings.TrimSpace(nodeJSON) == "" {
		return "", nil
	}
	var m map[string]any
	if json.Unmarshal([]byte(nodeJSON), &m) != nil {
		return "", nil
	}
	tag = jsonString(m["tag"])
	if tlsMap, ok := m["tls"].(map[string]any); ok {
		if ins, ok := tlsMap["insecure"].(bool); ok {
			b := ins
			insecure = &b
		}
	}
	return tag, insecure
}

func cloneJSONMap(src map[string]any) map[string]any {
	if len(src) == 0 {
		return nil
	}
	b, err := json.Marshal(src)
	if err != nil {
		return nil
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		return nil
	}
	return out
}

func isIPHost(host string) bool {
	h := strings.Trim(strings.TrimSpace(host), "[]")
	return net.ParseIP(h) != nil
}

func clientTagForProtocol(baseTag, typ string) string {
	suffix := typ
	switch typ {
	case "shadowsocks":
		suffix = "ss"
	case "hysteria2":
		suffix = "hy2"
	}
	if suffix == "" || strings.HasSuffix(baseTag, "-"+suffix) || baseTag == suffix {
		return baseTag
	}
	return baseTag + "-" + suffix
}

// normalizeMasquePrimaryTag 修正历史遗留的 masque-client 主节点 tag。
// 主节点 tag 本该是 `ali`（或 `ali-masque`），但如果曾被手工改成别的协议名（例如 `ali-anytls`），
// 列表里真正的 AnyTLS 就会被挤成 `ali-anytls-2`。这里统一把这种「协议后缀被 masque 占用」的
// 主节点 tag 归一到 `<base>-masque`，保证真实协议节点能用回原名。
func normalizeMasquePrimaryTag(rec vpsRec, tag string) string {
	t := strings.TrimSpace(tag)
	if t == "" {
		return t
	}
	base := defaultVpsTag(rec.Name, rec.Host)
	for _, suffix := range []string{"anytls", "ss", "hy2", "hysteria2", "tuic", "trojan", "vless", "vmess", "socks"} {
		want := base + "-" + suffix
		if strings.EqualFold(t, want) {
			return base + "-masque"
		}
		if strings.HasPrefix(strings.ToLower(t), strings.ToLower(want)+"-") {
			if _, err := strconv.Atoi(t[len(want)+1:]); err == nil {
				return base + "-masque"
			}
		}
	}
	return t
}

func extractMasqueClientFromEndpoint(m map[string]any, rec vpsRec, tag string, prevInsecure *bool) (map[string]any, *adoptedVpsCfg) {
	port := jsonInt(m["listen_port"])
	if port <= 0 {
		port = rec.ListenPort
	}
	if port <= 0 {
		port = 443
	}
	user := vpsMasqueUser
	pw := ""
	if users, ok := m["users"].([]any); ok && len(users) > 0 {
		if u0, ok := users[0].(map[string]any); ok {
			if un := jsonString(u0["username"]); un != "" {
				user = un
			}
			pw = jsonString(u0["password"])
		}
	}
	addrPool := ""
	if addrs, ok := m["address"].([]any); ok && len(addrs) > 0 {
		addrPool = jsonString(addrs[0])
	}
	tlsMap, _ := m["tls"].(map[string]any)
	certPath := jsonString(tlsMap["certificate_path"])
	keyPath := jsonString(tlsMap["key_path"])
	sni := jsonString(tlsMap["server_name"])
	if sni == "" {
		sni = strings.TrimSpace(rec.SNI)
	}
	srv := rec.Host
	if sni != "" {
		srv = sni
	}
	node := masqueClientEndpoint(tag, srv, sni, port, pw)
	node["username"] = user
	if vers, ok := m["version"].([]any); ok && len(vers) > 0 {
		if v0 := jsonInt(vers[0]); v0 > 0 {
			node["version"] = v0
		}
	}
	if mtu := jsonInt(m["mtu"]); mtu > 0 {
		node["mtu"] = mtu
	}
	if prevInsecure != nil {
		if nt, ok := node["tls"].(map[string]any); ok {
			nt["insecure"] = *prevInsecure
		}
	}
	meta := &adoptedVpsCfg{
		Password:   pw,
		CertPath:   certPath,
		KeyPath:    keyPath,
		SNI:        sni,
		ListenPort: port,
		AddrPool:   addrPool,
	}
	return node, meta
}

type inboundExtractResult struct {
	Node          map[string]any
	Meta          *adoptedVpsCfg
	ListenPort    int
	ClientPort    int
	Server        string
	SNI           string
	TLS           bool
	Network       string
	TransportType string
	Path          string
	ViaProxy      string
	Warning       string
}

func isLoopbackListen(listen string) bool {
	l := strings.Trim(strings.ToLower(strings.TrimSpace(listen)), "[]")
	return l == "127.0.0.1" || l == "::1" || l == "localhost"
}

func matchProxyHint(hints []reverseProxyHint, targetPort int, trPath, wantSNI string) (reverseProxyHint, bool) {
	if targetPort <= 0 || len(hints) == 0 {
		return reverseProxyHint{}, false
	}
	bestIdx := -1
	bestScore := -1
	for i, h := range hints {
		if h.TargetPort != targetPort {
			continue
		}
		score := 0
		if h.Active {
			score += 100
		}
		if h.TLS {
			score += 40
		}
		if h.ServerName != "" {
			score += 10
			// 同一个后端可能被多个 SNI 复用；优先选与客户端 SNI 对得上的那条，
			// 这样界面上的「反代」提示才是实际命中的域名。
			if wantSNI != "" && strings.EqualFold(h.ServerName, wantSNI) {
				score += 50
			}
		}
		if trPath != "" && h.Path != "" {
			if trPath == h.Path {
				score += 20
			} else if strings.HasPrefix(trPath, h.Path) || strings.HasPrefix(h.Path, trPath) {
				score += 10
			}
		}
		if score > bestScore {
			bestScore = score
			bestIdx = i
		}
	}
	if bestIdx < 0 {
		return reverseProxyHint{}, false
	}
	return hints[bestIdx], true
}

// tlsCertLikelySelfSigned 判断服务端证书路径是否大概率是自签证书。
// 面板部署脚本默认用 `sing-box generate tls-keypair` 生成 /etc/sing-box-masque/cert.pem，
// 这类证书不在系统信任链里，客户端必须带 insecure:true；ACME / Let's Encrypt 签发的则不用。
func tlsCertLikelySelfSigned(certPath string) bool {
	p := strings.ToLower(strings.TrimSpace(certPath))
	if p == "" {
		return false
	}
	for _, marker := range []string{"acme", "letsencrypt", "lets-encrypt", "certbot", "fullchain"} {
		if strings.Contains(p, marker) {
			return false
		}
	}
	// 常见的自签落点：sing-box-masque / xray / 任何 *cert.pem。
	return strings.Contains(p, "self") || strings.Contains(p, "sing-box-masque") ||
		strings.Contains(p, "/xray/") || strings.HasSuffix(p, "/cert.pem")
}

func extractInboundClient(m map[string]any, rec vpsRec, tag string, prevInsecure *bool, proxyHints []reverseProxyHint) (inboundExtractResult, bool) {
	typ := jsonString(m["type"])
	switch typ {
	case "hysteria2", "tuic", "trojan", "vless", "vmess", "shadowsocks", "anytls":
	default:
		return inboundExtractResult{}, false
	}
	port := jsonInt(m["listen_port"])
	if port <= 0 {
		port = rec.ListenPort
	}
	if port <= 0 {
		return inboundExtractResult{}, false
	}

	tlsCfg, _ := m["tls"].(map[string]any)
	tlsEnabled, _ := tlsCfg["enabled"].(bool)
	directTLS := tlsEnabled || typ == "hysteria2" || typ == "tuic" || typ == "anytls"

	tr := cloneJSONMap(func() map[string]any {
		v, _ := m["transport"].(map[string]any)
		return v
	}())
	trType := strings.ToLower(jsonString(tr["type"]))
	trPath := jsonString(tr["path"])

	netKind := strings.ToLower(jsonString(m["network"]))
	switch typ {
	case "hysteria2", "tuic":
		netKind = "udp"
	case "shadowsocks":
		if netKind != "tcp" && netKind != "udp" {
			netKind = "tcp+udp"
		}
	default:
		if netKind != "udp" {
			netKind = "tcp"
		}
	}

	listenAddr := jsonString(m["listen"])
	loopback := isLoopbackListen(listenAddr)
	srv := rec.Host
	sni := ""
	clientPort := port
	tlsActive := false
	viaProxy := ""
	warning := ""

	applyProxyHint := func(h reverseProxyHint) {
		clientPort = h.ListenPort
		if clientPort <= 0 {
			if h.TLS {
				clientPort = 443
			} else {
				clientPort = 80
			}
		}
		if !tlsActive {
			tlsActive = h.TLS
		}
		if sni == "" {
			sni = strings.TrimSpace(h.ServerName)
			if sni == "" {
				sni = strings.TrimSpace(rec.SNI)
			}
			if sni == "" && !isIPHost(rec.Host) {
				sni = rec.Host
			}
		}
		if sni != "" {
			srv = sni
		}
		if trPath == "" && h.Path != "" {
			trPath = h.Path
			if tr == nil {
				tr = map[string]any{}
			}
			tr["path"] = trPath
		}
		viaProxy = fmt.Sprintf("%s :%d → :%d", h.Proxy, clientPort, port)
		if !h.Active && warning == "" {
			warning = fmt.Sprintf("反代服务 %s 当前未运行（:%d → :%d）", h.Proxy, clientPort, port)
		}
	}

	if directTLS {
		tlsActive = true
		sni = jsonString(tlsCfg["server_name"])
		if sni == "" {
			sni = strings.TrimSpace(rec.SNI)
		}
		if sni == "" && !isIPHost(rec.Host) {
			sni = rec.Host
		}
		if sni != "" {
			srv = sni
		}
		// 直连 TLS 也可能只监听回环地址，由 Nginx stream（ssl_preread + SNI 分流）
		// 或 TCP 四层反代暴露到公网。此时客户端必须连公网端口，而不是回环端口。
		if loopback {
			if h, ok := matchProxyHint(proxyHints, port, trPath, sni); ok {
				applyProxyHint(h)
			} else {
				warning = fmt.Sprintf("仅监听回环地址 %s:%d 且未检测到 Nginx/Caddy 反代指向此端口", listenAddr, port)
			}
		}
	} else if typ != "shadowsocks" && (trType == "ws" || trType == "http" || trType == "grpc" || trType == "httpupgrade" || loopback) {
		if h, ok := matchProxyHint(proxyHints, port, trPath, ""); ok {
			applyProxyHint(h)
		} else if loopback {
			warning = fmt.Sprintf("仅监听回环地址 %s:%d 且未检测到 Nginx/Caddy 反代指向此端口", listenAddr, port)
		} else if trType != "" {
			warning = fmt.Sprintf("明文 %s 监听 :%d，未检测到 443 反代指向此端口", strings.ToUpper(trType), port)
		}
	}

	node := map[string]any{
		"type":        typ,
		"tag":         tag,
		"server":      srv,
		"server_port": clientPort,
	}
	pw := ""
	var firstUser map[string]any
	if users, ok := m["users"].([]any); ok && len(users) > 0 {
		firstUser, _ = users[0].(map[string]any)
	}
	switch typ {
	case "shadowsocks":
		if method := jsonString(m["method"]); method != "" {
			node["method"] = method
		}
		pw = jsonString(m["password"])
		if pw == "" && firstUser != nil {
			pw = jsonString(firstUser["password"])
		}
		if pw != "" {
			node["password"] = pw
		}
	case "vless", "vmess":
		if firstUser != nil {
			if uuid := jsonString(firstUser["uuid"]); uuid != "" {
				node["uuid"] = uuid
			}
			if typ == "vmess" {
				node["security"] = "auto"
				if aid := jsonInt(firstUser["alterId"]); aid > 0 {
					node["alter_id"] = aid
				}
			}
			if typ == "vless" {
				if flow := jsonString(firstUser["flow"]); flow != "" {
					node["flow"] = flow
				}
			}
		}
	case "trojan", "hysteria2", "anytls":
		if firstUser != nil {
			pw = jsonString(firstUser["password"])
		}
		if pw != "" {
			node["password"] = pw
		}
		if typ == "hysteria2" {
			if obfs, ok := m["obfs"].(map[string]any); ok && len(obfs) > 0 {
				if clonedObfs := cloneJSONMap(obfs); len(clonedObfs) > 0 {
					node["obfs"] = clonedObfs
				}
			}
		}
	case "tuic":
		if firstUser != nil {
			if uuid := jsonString(firstUser["uuid"]); uuid != "" {
				node["uuid"] = uuid
			}
			pw = jsonString(firstUser["password"])
			if pw != "" {
				node["password"] = pw
			}
		}
		if cc := jsonString(m["congestion_control"]); cc != "" {
			node["congestion_control"] = cc
		}
	}

	if tlsActive {
		outTLS := map[string]any{"enabled": true}
		if sni != "" {
			outTLS["server_name"] = sni
		}
		if directTLS {
			if tlsCertLikelySelfSigned(jsonString(tlsCfg["certificate_path"])) {
				// VPS 面板默认生成的是自签证书（/etc/sing-box-masque/cert.pem 等）；
				// 客户端不跳过校验会直接 TLS 握手失败，表现为「参数连不到服务器」。
				outTLS["insecure"] = true
			} else if prevInsecure != nil {
				outTLS["insecure"] = *prevInsecure
			}
		}
		// REALITY：服务端只有私钥，客户端要的是 public_key / short_id（这里从私钥推导）
		if realityCfg, ok := tlsCfg["reality"].(map[string]any); ok {
			if relOn, _ := realityCfg["enabled"].(bool); relOn {
				rel := map[string]any{"enabled": true}
				if pub, err := realityPublicKeyFromPrivate(jsonString(realityCfg["private_key"])); err == nil && pub != "" {
					rel["public_key"] = pub
				} else if warning == "" {
					warning = "REALITY 私钥无效，客户端 public_key 需手动填写"
				}
				if ids := realityShortIDs(realityCfg["short_id"]); len(ids) > 0 {
					rel["short_id"] = ids[0]
				}
				if _, hasSn := outTLS["server_name"]; !hasSn && sni != "" {
					outTLS["server_name"] = sni
				}
				outTLS["reality"] = rel
				// 浏览器指纹：REALITY 必须配 uTLS，否则服务端会按普通流量回落
				outTLS["utls"] = map[string]any{"enabled": true, "fingerprint": "chrome"}
			}
		}
		node["tls"] = outTLS
	}

	if len(tr) > 0 {
		if trType == "ws" && viaProxy != "" && srv != "" && !isIPHost(srv) {
			hdrs, _ := tr["headers"].(map[string]any)
			if hdrs == nil {
				hdrs = map[string]any{}
			}
			if jsonString(hdrs["Host"]) == "" && jsonString(hdrs["host"]) == "" {
				hdrs["Host"] = srv
				tr["headers"] = hdrs
			}
		}
		node["transport"] = tr
	}

	return inboundExtractResult{
		Node:          node,
		ListenPort:    port,
		ClientPort:    clientPort,
		Server:        srv,
		SNI:           sni,
		TLS:           tlsActive,
		Network:       netKind,
		TransportType: trType,
		Path:          trPath,
		ViaProxy:      viaProxy,
		Warning:       warning,
		Meta: &adoptedVpsCfg{
			ListenPort: clientPort,
			SNI:        sni,
			Password:   pw,
		},
	}, true
}

// extractClientNodeFromConfig 从远端 sing-box server 配置提取/生成主客户端节点 JSON
func extractClientNodeFromConfig(raw string, rec vpsRec) (map[string]any, string, *adoptedVpsCfg, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, "", nil, fmt.Errorf("远端配置文件为空")
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return nil, "", nil, fmt.Errorf("远端配置不是合法 JSON：%v", err)
	}

	prevTag, prevInsecure := existingNodeMeta(rec.NodeJSON)
	tag := prevTag
	if tag == "" {
		tag = defaultVpsTag(rec.Name, rec.Host)
	}

	// ① 优先匹配 endpoints[].type == masque-server
	if eps, ok := cfg["endpoints"].([]any); ok {
		for _, item := range eps {
			m, ok := item.(map[string]any)
			if !ok || jsonString(m["type"]) != "masque-server" {
				continue
			}
			node, meta := extractMasqueClientFromEndpoint(m, rec, normalizeMasquePrimaryTag(rec, tag), prevInsecure)
			return node, "endpoint", meta, nil
		}
	}

	// ② 兜底：识别常见代理入站（hysteria2 / tuic / trojan / vless / vmess / shadowsocks）
	if inb, ok := cfg["inbounds"].([]any); ok {
		for _, item := range inb {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if res, ok := extractInboundClient(m, rec, tag, prevInsecure, nil); ok {
				return res.Node, "outbound", res.Meta, nil
			}
		}
	}

	return nil, "", nil, fmt.Errorf("未在配置文件里找到可导出的 masque-server 或标准代理入站")
}

// applyClientToMasqueServerConfig 将 client 节点的端口/SNI/密码等变更同步写回远端 masque-server 配置
// 保留 address、certificate_path、key_path、advertise_routes、outbounds/route/dns 与其它 endpoints。
func applyClientToMasqueServerConfig(rawServer string, clientNode map[string]any) (string, bool, error) {
	if strings.TrimSpace(rawServer) == "" {
		return "", false, fmt.Errorf("远端配置为空")
	}
	if len(clientNode) == 0 {
		return "", false, fmt.Errorf("client 节点配置不能为空")
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(rawServer), &cfg); err != nil {
		return "", false, fmt.Errorf("远端配置不是合法 JSON：%v", err)
	}
	beforeBytes, _ := json.Marshal(cfg)

	eps, _ := cfg["endpoints"].([]any)
	found := false
	for i, item := range eps {
		m, ok := item.(map[string]any)
		if !ok || jsonString(m["type"]) != "masque-server" {
			continue
		}
		found = true
		if port := jsonInt(clientNode["server_port"]); port > 0 && port <= 65535 {
			m["listen_port"] = port
		}
		if mtu := jsonInt(clientNode["mtu"]); mtu > 0 {
			m["mtu"] = mtu
		}
		pw := jsonString(clientNode["password"])
		user := jsonString(clientNode["username"])
		if pw != "" || user != "" {
			users, _ := m["users"].([]any)
			var u0 map[string]any
			if len(users) > 0 {
				u0, _ = users[0].(map[string]any)
			}
			if u0 == nil {
				u0 = map[string]any{"username": vpsMasqueUser}
			}
			if user != "" {
				u0["username"] = user
			} else if jsonString(u0["username"]) == "" {
				u0["username"] = vpsMasqueUser
			}
			if pw != "" {
				u0["password"] = pw
			}
			if len(users) > 0 {
				users[0] = u0
				m["users"] = users
			} else {
				m["users"] = []any{u0}
			}
		}
		if tlsClient, ok := clientNode["tls"].(map[string]any); ok {
			if sni := jsonString(tlsClient["server_name"]); sni != "" {
				tlsServer, _ := m["tls"].(map[string]any)
				if tlsServer == nil {
					tlsServer = map[string]any{"enabled": true}
				}
				tlsServer["server_name"] = sni
				m["tls"] = tlsServer
			}
		}
		eps[i] = m
		break
	}
	if !found {
		return "", false, fmt.Errorf("远端配置里没有 masque-server 端点")
	}
	cfg["endpoints"] = eps
	afterBytes, _ := json.Marshal(cfg)
	changed := !bytes.Equal(beforeBytes, afterBytes)
	out, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return "", false, err
	}
	return string(out) + "\n", changed, nil
}

// vpsConfigSyncScript 生成带备份、check 校验、原子替换与失败自动回滚的远端配置同步脚本
func vpsConfigSyncScript(layout vpsSingboxLayout, cfgJSON string) string {
	b64 := base64.StdEncoding.EncodeToString([]byte(cfgJSON))
	return `set -u
BIN=` + shq(layout.BinPath) + `
CFG=` + shq(layout.ConfigPath) + `
UNIT=` + shq(layout.ServiceName) + `
[ "$(id -u 2>/dev/null)" = "0" ] || { echo NOT_ROOT; exit 22; }
command -v systemctl >/dev/null 2>&1 || { echo NO_SYSTEMD; exit 21; }
[ -x "$BIN" ] || { echo NO_BIN; exit 25; }
[ ! -d "$CFG" ] || { echo DIR_CONFIG_UNSUPPORTED; exit 28; }
BAK=""
if [ -f "$CFG" ]; then
  BAK="$CFG.bak-$(date +%Y%m%d-%H%M%S)"
  cp -a "$CFG" "$BAK" || BAK=""
fi
TMP="$CFG.tmp"
echo '` + b64 + `' | base64 -d > "$TMP" || { rm -f "$TMP"; echo CFG_WRITE_FAILED; exit 28; }
chmod 600 "$TMP" 2>/dev/null || true
"$BIN" check -c "$TMP" >/tmp/sb-sync-check.log 2>&1 || {
  echo CHECK_FAILED
  head -5 /tmp/sb-sync-check.log 2>/dev/null
  rm -f "$TMP"
  exit 29
}
mv -f "$TMP" "$CFG" || { rm -f "$TMP"; echo CFG_WRITE_FAILED; exit 28; }
systemctl restart "$UNIT" >/dev/null 2>&1 || {
  echo RESTART_FAILED
  [ -n "$BAK" ] && cp -a "$BAK" "$CFG" 2>/dev/null && systemctl restart "$UNIT" >/dev/null 2>&1 || true
  exit 30
}
sleep 2
systemctl is-active --quiet "$UNIT" || {
  echo NOT_ACTIVE
  systemctl status "$UNIT" --no-pager -n 5 2>&1 | tail -6 || true
  if [ -n "$BAK" ]; then
    cp -a "$BAK" "$CFG" 2>/dev/null || true
    systemctl restart "$UNIT" >/dev/null 2>&1 || true
    echo RESTART_FAILED_RESTORED
  fi
  exit 31
}
echo SYNC_OK`
}

func vpsSyncFailReason(out string) string {
	switch {
	case strings.Contains(out, "NOT_ROOT"):
		return "SSH 用户不是 root，无法修改服务配置"
	case strings.Contains(out, "NO_SYSTEMD"):
		return "目标主机没有 systemd"
	case strings.Contains(out, "NO_BIN"):
		return "未找到远端 sing-box 二进制"
	case strings.Contains(out, "DIR_CONFIG_UNSUPPORTED"):
		return "远端是目录配置，暂不自动写回"
	case strings.Contains(out, "CHECK_FAILED"):
		return "新配置未通过 sing-box check（远端已保持原样）"
	case strings.Contains(out, "RESTART_FAILED_RESTORED"):
		return "配置生效后服务未健康，已自动恢复原配置"
	case strings.Contains(out, "CFG_WRITE_FAILED"):
		return "写入远端配置失败"
	default:
		return "同步远端配置失败"
	}
}

func applyAdoptedMeta(rec *vpsRec, meta *adoptedVpsCfg) {
	if meta == nil {
		return
	}
	if meta.ListenPort > 0 {
		rec.ListenPort = meta.ListenPort
	}
	if meta.SNI != "" {
		rec.SNI = meta.SNI
	}
	if meta.AddrPool != "" {
		rec.AddrPool = meta.AddrPool
	}
	if meta.CertPath != "" && meta.KeyPath != "" {
		rec.CertMode = "existing"
		rec.CertPath = meta.CertPath
		rec.KeyPath = meta.KeyPath
	}
}

// handleVpsClient POST /vps/client —— 读取/从远端生成用于加入共享节点池的 client 节点
func handleVpsClient(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Host    string `json:"host"`
		Refresh bool   `json:"refresh"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	host := strings.TrimSpace(req.Host)
	if host == "" {
		fail(w, 400, "缺少 host")
		return
	}
	rec, ok := getVps(host)
	if !ok {
		fail(w, 404, "台账里没有这台 VPS："+host)
		return
	}

	if !req.Refresh && strings.TrimSpace(rec.NodeJSON) != "" {
		var node map[string]any
		if err := json.Unmarshal([]byte(rec.NodeJSON), &node); err == nil && jsonString(node["type"]) != "" && jsonString(node["server"]) != "" {
			writeJSON(w, 200, map[string]any{
				"ok":     true,
				"host":   rec.Host,
				"kind":   nodeKindForType(jsonString(node["type"])),
				"node":   node,
				"source": "ledger",
				"item":   maskVps(rec),
			})
			return
		}
	}

	if strings.TrimSpace(rec.Password) == "" {
		fail(w, 400, "该 VPS 尚未配置 SSH 连接通道（未验证），请先填写 SSH 凭据并验证")
		return
	}
	raw, ok := readRemoteConfigRaw(rec)
	if !ok {
		layout, _ := resolveVpsLayout(rec)
		fail(w, 502, "通过 SSH 读取远端配置失败（请确认 SSH 连通性及路径 "+layout.ConfigPath+"）")
		return
	}

	rec.SshVerified = true
	node, kind, meta, err := extractClientNodeFromConfig(raw, rec)
	if err != nil {
		_ = saveVps(rec)
		fail(w, 422, err.Error())
		return
	}
	applyAdoptedMeta(&rec, meta)
	if jb, mErr := json.Marshal(node); mErr == nil {
		rec.NodeJSON = string(jb)
	}
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := saveVps(rec); err != nil {
		log.Printf("警告：提取 VPS client 后保存台账失败（%s）：%v", rec.Host, err)
	}
	writeJSON(w, 200, map[string]any{
		"ok":     true,
		"host":   rec.Host,
		"kind":   kind,
		"node":   node,
		"source": "remote",
		"item":   maskVps(rec),
	})
}

// handleVpsSync POST /vps/sync —— 将共享节点的修改同步回 VPS 台账，并按需同步远端 server 配置
func handleVpsSync(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Host        string         `json:"host"`
		Node        map[string]any `json:"node"`
		ListenPort  int            `json:"listenPort"`
		SNI         string         `json:"sni"`
		ApplyRemote bool           `json:"applyRemote"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	host := strings.TrimSpace(req.Host)
	if host == "" {
		fail(w, 400, "缺少 host")
		return
	}
	rec, ok := getVps(host)
	if !ok {
		fail(w, 404, "台账里没有这台 VPS："+host)
		return
	}

	var node map[string]any
	if len(req.Node) > 0 {
		node = req.Node
	} else if strings.TrimSpace(rec.NodeJSON) != "" {
		if err := json.Unmarshal([]byte(rec.NodeJSON), &node); err != nil {
			fail(w, 400, "台账 nodeJson 不是合法 JSON")
			return
		}
	} else {
		fail(w, 400, "缺少 node 且台账没有已保存的节点配置")
		return
	}

	if req.ListenPort > 65535 || req.ListenPort < 0 {
		fail(w, 400, fmt.Sprintf("监听端口不合法：%d", req.ListenPort))
		return
	}
	if req.ListenPort > 0 {
		node["server_port"] = req.ListenPort
		rec.ListenPort = req.ListenPort
	} else if sp := jsonInt(node["server_port"]); sp > 0 && sp <= 65535 {
		rec.ListenPort = sp
	}

	sni := strings.TrimSpace(req.SNI)
	if sni != "" {
		oldSNI := ""
		tlsMap, _ := node["tls"].(map[string]any)
		if tlsMap != nil {
			oldSNI = jsonString(tlsMap["server_name"])
			tlsMap["server_name"] = sni
			node["tls"] = tlsMap
		}
		if curSrv := jsonString(node["server"]); curSrv == "" || (oldSNI != "" && curSrv == oldSNI) {
			node["server"] = sni
		}
		rec.SNI = sni
	} else if tlsMap, ok := node["tls"].(map[string]any); ok {
		if sn := jsonString(tlsMap["server_name"]); sn != "" {
			rec.SNI = sn
		}
	}

	if jb, err := json.Marshal(node); err == nil {
		rec.NodeJSON = string(jb)
	}
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := saveVps(rec); err != nil {
		fail(w, 500, "保存 VPS 台账失败："+err.Error())
		return
	}

	typ := jsonString(node["type"])
	kind := nodeKindForType(typ)
	if !req.ApplyRemote {
		writeJSON(w, 200, map[string]any{
			"ok":           true,
			"remoteSynced": false,
			"kind":         kind,
			"node":         node,
			"item":         maskVps(rec),
		})
		return
	}

	if strings.TrimSpace(rec.Password) == "" {
		fail(w, 400, "该 VPS 尚未配置 SSH 连接通道（未验证），仅已更新台账；请先验证 SSH 后再同步远端服务端")
		return
	}
	if typ != "masque-client" {
		writeJSON(w, 200, map[string]any{
			"ok":           true,
			"remoteSynced": false,
			"kind":         kind,
			"node":         node,
			"note":         "已同步到 VPS 台账（非 masque-server 节点暂不自动改写远端服务端配置）",
			"item":         maskVps(rec),
		})
		return
	}

	mu := vpsLockFor(rec.Host)
	if !mu.TryLock() {
		fail(w, 409, "这台 VPS 正在执行其它操作，请稍候")
		return
	}
	defer mu.Unlock()

	raw, ok := readRemoteConfigRaw(rec)
	if !ok {
		fail(w, 502, "通过 SSH 读取远端配置文件失败（已更新台账）")
		return
	}
	updatedCfg, changed, err := applyClientToMasqueServerConfig(raw, node)
	if err != nil {
		fail(w, 422, err.Error())
		return
	}
	if !changed {
		rec.SshVerified = true
		rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		_ = saveVps(rec)
		writeJSON(w, 200, map[string]any{
			"ok":           true,
			"remoteSynced": true,
			"changed":      false,
			"kind":         kind,
			"node":         node,
			"note":         "远端服务端参数已是一致状态，无需重启",
			"item":         maskVps(rec),
		})
		return
	}

	layout, _ := resolveVpsLayout(rec)
	script := vpsConfigSyncScript(layout, updatedCfg)
	out, scriptErr := sshExec(rec.Host, vpsCred(rec), script, nil, 90*time.Second)
	cleanOut := strings.TrimSpace(truncOut(cleanANSI(out), 3000))
	if !strings.Contains(out, "SYNC_OK") || scriptErr != nil {
		msg := vpsSyncFailReason(out) + errSuffix(scriptErr)
		writeJSON(w, 502, map[string]any{
			"ok":           false,
			"remoteSynced": false,
			"error":        msg,
			"log":          cleanOut,
			"node":         node,
			"item":         maskVps(rec),
		})
		return
	}

	rec.SshVerified = true
	rec.LastLog = cleanOut
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_ = saveVps(rec)
	log.Printf("VPS %s server & client 配置已同步", rec.Host)
	writeJSON(w, 200, map[string]any{
		"ok":           true,
		"remoteSynced": true,
		"changed":      true,
		"kind":         kind,
		"node":         node,
		"log":          cleanOut,
		"note":         "已同步更新远端 masque-server 配置并重启服务",
		"item":         maskVps(rec),
	})
}

// ---- 多 Client 清单采集与解析（POST /vps/clients）----

type vpsClientServiceInfo struct {
	Service    string `json:"service"`
	ConfigPath string `json:"configPath"`
	Active     bool   `json:"active"`
	State      string `json:"state"`
	Count      int    `json:"count"`
}

type vpsClientEntry struct {
	ID           string         `json:"id"`
	Tag          string         `json:"tag"`
	Protocol     string         `json:"protocol"`
	Kind         string         `json:"kind"` // endpoint | outbound
	Section      string         `json:"section,omitempty"`
	Index        int            `json:"index"`
	Service      string         `json:"service"`
	ConfigPath   string         `json:"configPath"`
	SourceTag    string         `json:"sourceTag,omitempty"`
	Active       bool           `json:"active"`
	Server       string         `json:"server"`
	ClientPort   int            `json:"clientPort"`
	ListenPort   int            `json:"listenPort"`
	Network      string         `json:"network,omitempty"` // udp | tcp | tcp+udp
	TLS          bool           `json:"tls"`
	SNI          string         `json:"sni,omitempty"`
	Transport    string         `json:"transport,omitempty"`
	Path         string         `json:"path,omitempty"`
	ViaProxy     string         `json:"viaProxy,omitempty"`
	Egress       string         `json:"egress,omitempty"`
	Warning      string         `json:"warning,omitempty"`
	Primary      bool           `json:"primary,omitempty"`
	Node         map[string]any `json:"node"`
	ServerConfig map[string]any `json:"serverConfig,omitempty"`
}

type reverseProxyHint struct {
	Proxy      string // nginx | caddy
	Active     bool
	ListenPort int
	TLS        bool
	ServerName string
	Path       string
	TargetPort int
}

type remoteSingboxCfg struct {
	Service    string
	ConfigPath string
	State      string
	Active     bool
	Raw        string
}

type remoteClientsSnapshot struct {
	Configs    []remoteSingboxCfg
	ProxyHints []reverseProxyHint
}

var (
	nginxProxyPassRe = regexp.MustCompile(`(?i)\bproxy_pass\s+(https?)://(127\.0\.0\.1|localhost|\[::1\]):(\d+)`)
	caddyUpstreamRe  = regexp.MustCompile(`(?i)^(?:https?://)?(127\.0\.0\.1|localhost|\[::1\]):(\d+)$`)
)

func stripUnquotedHashComment(line string) string {
	var inQ byte
	escaped := false
	for i := 0; i < len(line); i++ {
		c := line[i]
		if escaped {
			escaped = false
			continue
		}
		if c == '\\' && inQ != 0 {
			escaped = true
			continue
		}
		if inQ == 0 {
			if c == '"' || c == '\'' || c == '`' {
				inQ = c
			} else if c == '#' {
				return line[:i]
			}
		} else if c == inQ {
			inQ = 0
		}
	}
	return line
}

func splitNginxStatements(raw string) []string {
	var cleanLines []string
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		tr := strings.TrimSpace(line)
		if strings.HasPrefix(tr, "### FILE ") {
			continue
		}
		cleanLines = append(cleanLines, stripUnquotedHashComment(line))
	}
	cleaned := strings.Join(cleanLines, "\n")

	var out []string
	var cur strings.Builder
	var inQ byte
	escaped := false
	for i := 0; i < len(cleaned); i++ {
		c := cleaned[i]
		if escaped {
			cur.WriteByte(c)
			escaped = false
			continue
		}
		if c == '\\' && inQ != 0 {
			cur.WriteByte(c)
			escaped = true
			continue
		}
		if inQ == 0 {
			if c == '"' || c == '\'' {
				inQ = c
				cur.WriteByte(c)
				continue
			}
			if c == '{' || c == '}' || c == ';' {
				s := strings.TrimSpace(cur.String())
				switch c {
				case '{':
					out = append(out, strings.TrimSpace(s+" {"))
				case '}':
					if s != "" {
						out = append(out, s)
					}
					out = append(out, "}")
				case ';':
					if s != "" {
						out = append(out, s)
					}
				}
				cur.Reset()
				continue
			}
		} else if c == inQ {
			inQ = 0
		}
		cur.WriteByte(c)
	}
	if s := strings.TrimSpace(cur.String()); s != "" {
		out = append(out, s)
	}
	return out
}

func parseNginxListenDirective(fields []string) (port int, ssl bool, ok bool) {
	if len(fields) < 2 {
		return 0, false, false
	}
	addr := strings.Trim(fields[1], `"'`)
	if strings.HasPrefix(strings.ToLower(addr), "unix:") {
		return 0, false, false
	}
	pStr := addr
	if idx := strings.LastIndex(addr, ":"); idx >= 0 {
		pStr = addr[idx+1:]
	}
	p, err := strconv.Atoi(pStr)
	if err != nil || p <= 0 || p > 65535 {
		return 0, false, false
	}
	for _, tok := range fields[2:] {
		if strings.EqualFold(tok, "ssl") {
			ssl = true
		}
	}
	return p, ssl, true
}

func parseNginxLocationPath(hdr string) string {
	fields := strings.Fields(strings.TrimSpace(strings.TrimSuffix(hdr, "{")))
	if len(fields) < 2 {
		return ""
	}
	i := 1
	switch fields[1] {
	case "=", "~", "~*", "^~":
		i = 2
	}
	if i >= len(fields) {
		return ""
	}
	p := strings.Trim(fields[i], `"'`)
	if strings.HasPrefix(p, "^/") {
		p = p[1:]
	}
	return p
}

func parseNginxProxyHints(raw string, active bool) []reverseProxyHint {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	type nginxRoute struct {
		locPath    string
		targetPort int
	}
	type nginxServer struct {
		ports    []int
		sslPorts []int
		sslOn    bool
		names    []string
		routes   []nginxRoute
	}
	type nginxBlock struct {
		kind    string // server | location | other
		srv     *nginxServer
		locPath string
	}

	var hints []reverseProxyHint
	var stack []nginxBlock

	currentServer := func() *nginxServer {
		for i := len(stack) - 1; i >= 0; i-- {
			if stack[i].srv != nil {
				return stack[i].srv
			}
		}
		return nil
	}
	currentLoc := func() string {
		for i := len(stack) - 1; i >= 0; i-- {
			if stack[i].kind == "location" {
				return stack[i].locPath
			}
			if stack[i].kind == "server" {
				break
			}
		}
		return ""
	}

	for _, stmt := range splitNginxStatements(raw) {
		if stmt == "}" {
			if len(stack) == 0 {
				continue
			}
			top := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if top.kind == "server" && top.srv != nil && len(top.srv.routes) > 0 {
				srv := top.srv
				listenPort := 0
				tls := srv.sslOn || len(srv.sslPorts) > 0
				for _, p := range srv.sslPorts {
					if p == 443 {
						listenPort = 443
						break
					}
					if listenPort == 0 {
						listenPort = p
					}
				}
				if listenPort == 0 && srv.sslOn {
					listenPort = 443
				}
				if listenPort == 0 && len(srv.ports) > 0 {
					listenPort = srv.ports[0]
					if listenPort == 443 {
						tls = true
					}
				}
				if listenPort == 0 {
					listenPort = 80
				}
				sni := ""
				if len(srv.names) > 0 {
					sni = srv.names[0]
				}
				for _, r := range srv.routes {
					hints = append(hints, reverseProxyHint{
						Proxy:      "nginx",
						Active:     active,
						ListenPort: listenPort,
						TLS:        tls,
						ServerName: sni,
						Path:       r.locPath,
						TargetPort: r.targetPort,
					})
				}
			}
			continue
		}

		if strings.HasSuffix(stmt, "{") {
			hdr := strings.TrimSpace(strings.TrimSuffix(stmt, "{"))
			fields := strings.Fields(hdr)
			if len(fields) > 0 && fields[0] == "server" && len(fields) == 1 {
				stack = append(stack, nginxBlock{kind: "server", srv: &nginxServer{}})
				continue
			}
			if len(fields) > 0 && fields[0] == "location" {
				stack = append(stack, nginxBlock{kind: "location", locPath: parseNginxLocationPath(hdr)})
				continue
			}
			stack = append(stack, nginxBlock{kind: "other"})
			continue
		}

		srv := currentServer()
		if srv == nil {
			continue
		}
		fields := strings.Fields(stmt)
		if len(fields) == 0 {
			continue
		}
		switch strings.ToLower(fields[0]) {
		case "listen":
			if p, ssl, ok := parseNginxListenDirective(fields); ok {
				if ssl {
					srv.sslPorts = append(srv.sslPorts, p)
				} else {
					srv.ports = append(srv.ports, p)
				}
			}
		case "ssl":
			if len(fields) >= 2 && strings.EqualFold(fields[1], "on") {
				srv.sslOn = true
			}
		case "server_name":
			for _, tok := range fields[1:] {
				n := strings.Trim(tok, `"'`)
				if n == "" || n == "_" || strings.EqualFold(n, "localhost") || strings.HasPrefix(n, "~") || strings.Contains(n, "*") {
					continue
				}
				srv.names = append(srv.names, n)
			}
		case "proxy_pass":
			if m := nginxProxyPassRe.FindStringSubmatch(stmt); m != nil {
				if tp, err := strconv.Atoi(m[3]); err == nil && tp > 0 && tp <= 65535 {
					srv.routes = append(srv.routes, nginxRoute{
						locPath:    currentLoc(),
						targetPort: tp,
					})
				}
			}
		}
	}
	return append(hints, parseNginxStreamProxyHints(raw, active)...)
}

// parseNginxStreamProxyHints 解析 Nginx `stream {}` 四层反代（AnyTLS 常用这种姿势挂在 443）：
//
//	stream {
//	    map $ssl_preread_server_name $sni_backend {
//	        ali.onino.xyz 127.0.0.1:15443;
//	        default       127.0.0.1:10443;
//	    }
//	    server {
//	        listen 443;
//	        ssl_preread on;
//	        proxy_pass $sni_backend;
//	    }
//	}
//
// 产出 targetPort=15443、listenPort=443、serverName=ali.onino.xyz 的提示，
// 让只监听 127.0.0.1 的 TLS 入站能拿到正确的公网端口与 SNI。
func parseNginxStreamProxyHints(raw string, active bool) []reverseProxyHint {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	type mapEntry struct {
		name string
		port int
	}
	type streamServer struct {
		ports      []int
		proxyVar   string
		targetPort int
		sslPreread bool
	}
	type block struct {
		kind   string // stream | map | server | other
		mapVar string
		srv    *streamServer
	}

	var hints []reverseProxyHint
	var stack []block
	sniMaps := map[string][]mapEntry{}

	top := func() block {
		if len(stack) == 0 {
			return block{}
		}
		return stack[len(stack)-1]
	}

	for _, stmt := range splitNginxStatements(raw) {
		stmt = strings.TrimSpace(stmt)
		if stmt == "" {
			continue
		}
		if stmt == "}" {
			if len(stack) == 0 {
				continue
			}
			closed := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if closed.kind != "server" || closed.srv == nil {
				continue
			}
			srv := closed.srv
			seenPorts := map[int]bool{}
			seenHints := map[string]bool{}
			for _, lp := range srv.ports {
				if lp <= 0 || seenPorts[lp] {
					continue
				}
				seenPorts[lp] = true
				tls := srv.sslPreread || lp == 443
				addHint := func(name string, target int) {
					if target <= 0 {
						return
					}
					key := fmt.Sprintf("%d|%s|%d", lp, name, target)
					if seenHints[key] {
						return
					}
					seenHints[key] = true
					hints = append(hints, reverseProxyHint{
						Proxy: "nginx-stream", Active: active, ListenPort: lp, TLS: tls,
						ServerName: name, TargetPort: target,
					})
				}
				addHint("", srv.targetPort)
				for _, e := range sniMaps[srv.proxyVar] {
					addHint(normalizeStreamSNIName(e.name), e.port)
				}
			}
			continue
		}

		if strings.HasSuffix(stmt, "{") {
			hdr := strings.TrimSpace(strings.TrimSuffix(stmt, "{"))
			fields := strings.Fields(hdr)
			t := top()
			switch {
			case len(fields) == 1 && fields[0] == "stream":
				stack = append(stack, block{kind: "stream"})
			case t.kind == "stream" && len(fields) >= 1 && fields[0] == "map":
				v := ""
				if len(fields) >= 3 {
					v = strings.TrimPrefix(strings.Trim(fields[2], `"'`), "$")
					v = strings.TrimSpace(v)
				}
				stack = append(stack, block{kind: "map", mapVar: v})
			case t.kind == "stream" && len(fields) == 1 && fields[0] == "server":
				stack = append(stack, block{kind: "server", srv: &streamServer{}})
			default:
				stack = append(stack, block{kind: "other"})
			}
			continue
		}

		t := top()
		fields := strings.Fields(stmt)
		switch t.kind {
		case "map":
			if t.mapVar == "" || len(fields) < 2 {
				continue
			}
			name := strings.Trim(fields[0], `"'`)
			if strings.HasPrefix(name, "$") {
				continue
			}
			if p, ok := parseNginxUpstreamPort(fields[1]); ok {
				sniMaps[t.mapVar] = append(sniMaps[t.mapVar], mapEntry{name: name, port: p})
			}
		case "server":
			if t.srv == nil || len(fields) == 0 {
				continue
			}
			switch strings.ToLower(fields[0]) {
			case "listen":
				if p, _, ok := parseNginxListenDirective(fields); ok {
					t.srv.ports = append(t.srv.ports, p)
				}
			case "ssl_preread":
				if len(fields) >= 2 && strings.EqualFold(fields[1], "on") {
					t.srv.sslPreread = true
				}
			case "proxy_pass":
				if len(fields) < 2 {
					continue
				}
				v := strings.Trim(fields[1], `"'`)
				if strings.HasPrefix(v, "$") {
					t.srv.proxyVar = strings.TrimPrefix(v, "$")
				} else if p, ok := parseNginxUpstreamPort(v); ok {
					t.srv.targetPort = p
				}
			}
		}
	}
	return hints
}

// parseNginxUpstreamPort 从 upstream 地址里取端口（支持 127.0.0.1:15443 / [::1]:15443 / http://host:port）。
func parseNginxUpstreamPort(raw string) (int, bool) {
	s := strings.Trim(strings.TrimSpace(raw), `"'`)
	if s == "" || strings.HasPrefix(strings.ToLower(s), "unix:") {
		return 0, false
	}
	if i := strings.Index(s, "://"); i >= 0 {
		s = s[i+3:]
	}
	if i := strings.IndexAny(s, "/?#"); i >= 0 {
		s = s[:i]
	}
	portStr := ""
	if strings.HasPrefix(s, "[") {
		end := strings.Index(s, "]")
		if end < 0 || len(s) <= end+1 || s[end+1] != ':' {
			return 0, false
		}
		portStr = s[end+2:]
	} else {
		i := strings.LastIndex(s, ":")
		if i < 0 {
			return 0, false
		}
		portStr = s[i+1:]
	}
	p, err := strconv.Atoi(portStr)
	if err != nil || p <= 0 || p > 65535 {
		return 0, false
	}
	return p, true
}

// normalizeStreamSNIName 把 nginx map 的 default 键视作「没有具体 SNI」。
func normalizeStreamSNIName(name string) string {
	n := strings.Trim(strings.TrimSpace(name), `"'`)
	if n == "" || n == "_" || strings.EqualFold(n, "default") {
		return ""
	}
	return n
}

func parseCaddySiteHeader(hdr string) (serverName string, listenPort int, tls bool) {
	listenPort = 443
	tls = true
	rawAddrs := strings.Fields(strings.ReplaceAll(hdr, ",", " "))
	for _, a := range rawAddrs {
		a = strings.TrimSpace(a)
		if a == "" {
			continue
		}
		explicitHTTP := false
		explicitHTTPS := false
		switch {
		case strings.HasPrefix(strings.ToLower(a), "http://"):
			explicitHTTP = true
			a = a[len("http://"):]
		case strings.HasPrefix(strings.ToLower(a), "https://"):
			explicitHTTPS = true
			a = a[len("https://"):]
		}
		if idx := strings.Index(a, "/"); idx >= 0 {
			a = a[:idx]
		}
		host := a
		port := 0
		if strings.HasPrefix(a, "[") {
			if end := strings.Index(a, "]"); end >= 0 {
				host = a[:end+1]
				if len(a) > end+1 && a[end+1] == ':' {
					if p, err := strconv.Atoi(a[end+2:]); err == nil && p > 0 && p <= 65535 {
						port = p
					}
				}
			}
		} else if colon := strings.LastIndex(a, ":"); colon >= 0 {
			if p, err := strconv.Atoi(a[colon+1:]); err == nil && p > 0 && p <= 65535 {
				port = p
				host = a[:colon]
			}
		}
		host = strings.Trim(host, `"'`)
		if explicitHTTP {
			tls = false
			if port == 0 {
				port = 80
			}
		} else if explicitHTTPS {
			tls = true
			if port == 0 {
				port = 443
			}
		} else if port == 80 {
			tls = false
		}
		if port > 0 {
			listenPort = port
		}
		if serverName == "" && host != "" && host != "*" && host != "0.0.0.0" && host != "[::]" && !strings.EqualFold(host, "localhost") && !strings.Contains(host, "*") {
			serverName = host
		}
		if serverName != "" {
			break
		}
	}
	return serverName, listenPort, tls
}

func parseCaddyProxyHints(raw string, active bool) []reverseProxyHint {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	type caddyBlock struct {
		kind       string // site | matcher | handle | global | snippet | other
		serverName string
		listenPort int
		tls        bool
		matchers   map[string]string
		matcherKey string
		handlePath string
	}

	var hints []reverseProxyHint
	sections := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	var stack []caddyBlock

	activeSite := func() *caddyBlock {
		for i := len(stack) - 1; i >= 0; i-- {
			if stack[i].kind == "site" {
				return &stack[i]
			}
		}
		return nil
	}
	inIgnored := func() bool {
		for i := len(stack) - 1; i >= 0; i-- {
			if stack[i].kind == "global" || stack[i].kind == "snippet" {
				return true
			}
		}
		return false
	}
	currentHandlePath := func() string {
		for i := len(stack) - 1; i >= 0; i-- {
			if stack[i].handlePath != "" {
				return stack[i].handlePath
			}
			if stack[i].kind == "site" {
				break
			}
		}
		return ""
	}

	for _, line := range sections {
		tr := strings.TrimSpace(line)
		if strings.HasPrefix(tr, "### FILE ") {
			stack = nil
			continue
		}
		tr = strings.TrimSpace(stripUnquotedHashComment(line))
		if tr == "" {
			continue
		}
		for strings.HasPrefix(tr, "}") {
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
			tr = strings.TrimSpace(tr[1:])
		}
		if tr == "" {
			continue
		}

		opensBlock := strings.HasSuffix(tr, "{")
		body := tr
		if opensBlock {
			body = strings.TrimSpace(strings.TrimSuffix(tr, "{"))
		}
		fields := strings.Fields(body)

		// Named matcher definitions: `@ws path /foo` or `@ws {`
		if len(fields) > 0 && strings.HasPrefix(fields[0], "@") && !inIgnored() {
			if opensBlock {
				stack = append(stack, caddyBlock{kind: "matcher", matcherKey: fields[0]})
				continue
			}
			if len(fields) >= 3 && fields[1] == "path" {
				if site := activeSite(); site != nil {
					site.matchers[fields[0]] = strings.TrimSuffix(fields[2], "*")
				}
			}
			continue
		}
		if len(stack) > 0 && stack[len(stack)-1].kind == "matcher" && len(fields) >= 2 && fields[0] == "path" {
			if site := activeSite(); site != nil {
				site.matchers[stack[len(stack)-1].matcherKey] = strings.TrimSuffix(fields[1], "*")
			}
		}

		// Handle reverse_proxy directives anywhere inside a site block or top-level imported file
		if len(fields) > 0 && fields[0] == "reverse_proxy" && !inIgnored() {
			var matchPath string
			site := activeSite()
			if len(fields) >= 2 {
				arg := fields[1]
				if strings.HasPrefix(arg, "/") {
					matchPath = strings.TrimSuffix(arg, "*")
				} else if strings.HasPrefix(arg, "@") && site != nil {
					matchPath = site.matchers[arg]
				}
			}
			if matchPath == "" {
				matchPath = currentHandlePath()
			}
			sni := ""
			listenPort := 443
			tls := true
			if site != nil {
				sni = site.serverName
				listenPort = site.listenPort
				tls = site.tls
			}
			for _, tok := range fields[1:] {
				if m := caddyUpstreamRe.FindStringSubmatch(tok); m != nil {
					if tp, err := strconv.Atoi(m[2]); err == nil && tp > 0 && tp <= 65535 {
						hints = append(hints, reverseProxyHint{
							Proxy:      "caddy",
							Active:     active,
							ListenPort: listenPort,
							TLS:        tls,
							ServerName: sni,
							Path:       matchPath,
							TargetPort: tp,
						})
					}
				}
			}
		}

		if opensBlock {
			if len(stack) == 0 {
				switch {
				case body == "":
					stack = append(stack, caddyBlock{kind: "global"})
				case strings.HasPrefix(body, "(") && strings.HasSuffix(body, ")"):
					stack = append(stack, caddyBlock{kind: "snippet"})
				default:
					sn, lp, tls := parseCaddySiteHeader(body)
					stack = append(stack, caddyBlock{
						kind:       "site",
						serverName: sn,
						listenPort: lp,
						tls:        tls,
						matchers:   map[string]string{},
					})
				}
			} else {
				hp := ""
				if len(fields) >= 2 && (fields[0] == "handle" || fields[0] == "handle_path" || fields[0] == "route") && strings.HasPrefix(fields[1], "/") {
					hp = strings.TrimSuffix(fields[1], "*")
				}
				stack = append(stack, caddyBlock{kind: "handle", handlePath: hp})
			}
		}
	}
	return hints
}

func extractEgressSummary(cfg map[string]any) string {
	outMap := map[string]map[string]any{}
	if obs, ok := cfg["outbounds"].([]any); ok {
		for _, item := range obs {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			tag := jsonString(m["tag"])
			typ := jsonString(m["type"])
			if tag == "" || typ == "" || typ == "direct" || typ == "block" || typ == "dns" {
				continue
			}
			outMap[tag] = m
		}
	}
	if len(outMap) == 0 {
		return ""
	}

	describeOut := func(tag string) string {
		m, ok := outMap[tag]
		if !ok {
			return ""
		}
		typ := jsonString(m["type"])
		srv := jsonString(m["server"])
		port := jsonInt(m["server_port"])
		if srv != "" && port > 0 {
			return fmt.Sprintf("%s (%s:%d)", tag, srv, port)
		}
		if typ != "" {
			return fmt.Sprintf("%s (%s)", tag, typ)
		}
		return tag
	}

	var parts []string
	seen := map[string]bool{}
	routeMap, _ := cfg["route"].(map[string]any)
	if rules, ok := routeMap["rules"].([]any); ok {
		for _, r := range rules {
			rm, ok := r.(map[string]any)
			if !ok {
				continue
			}
			ob := jsonString(rm["outbound"])
			desc := describeOut(ob)
			if desc == "" {
				continue
			}
			netLabel := strings.ToUpper(jsonString(rm["network"]))
			if netLabel == "" {
				netLabel = "指定流量"
			}
			item := netLabel + " → " + desc
			if !seen[item] {
				seen[item] = true
				parts = append(parts, item)
			}
		}
	}
	if finalTag := jsonString(routeMap["final"]); finalTag != "" {
		if desc := describeOut(finalTag); desc != "" {
			prefix := "全部 → "
			if len(parts) > 0 {
				prefix = "默认 → "
			}
			item := prefix + desc
			if !seen[item] {
				parts = append(parts, item)
			}
		}
	}
	return strings.Join(parts, "；")
}

func extractClientsFromConfig(raw string, rec vpsRec, svc remoteSingboxCfg, proxyHints []reverseProxyHint) []vpsClientEntry {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return nil
	}

	baseTag := defaultVpsTag(rec.Name, rec.Host)
	prevTag, prevInsecure := existingNodeMeta(rec.NodeJSON)
	egress := extractEgressSummary(cfg)
	var out []vpsClientEntry

	if eps, ok := cfg["endpoints"].([]any); ok {
		for idx, item := range eps {
			m, ok := item.(map[string]any)
			if !ok || jsonString(m["type"]) != "masque-server" {
				continue
			}
			tag := prevTag
			if tag == "" {
				tag = baseTag
			}
			tag = normalizeMasquePrimaryTag(rec, tag)
			node, meta := extractMasqueClientFromEndpoint(m, rec, tag, prevInsecure)
			srv := jsonString(node["server"])
			cPort := jsonInt(node["server_port"])
			sni := ""
			if meta != nil {
				sni = meta.SNI
			}
			warn := ""
			if !svc.Active {
				warn = fmt.Sprintf("服务 %s 当前状态为 %s", svc.Service, svc.State)
			}
			out = append(out, vpsClientEntry{
				Tag:          tag,
				Protocol:     "masque-client",
				Kind:         "endpoint",
				Section:      "endpoints",
				Index:        idx,
				Service:      svc.Service,
				ConfigPath:   svc.ConfigPath,
				SourceTag:    jsonString(m["tag"]),
				Active:       svc.Active,
				Server:       srv,
				ClientPort:   cPort,
				ListenPort:   cPort,
				Network:      "udp",
				TLS:          true,
				SNI:          sni,
				Egress:       egress,
				Warning:      warn,
				Primary:      true,
				Node:         node,
				ServerConfig: cloneJSONMap(m),
			})
		}
	}

	if inb, ok := cfg["inbounds"].([]any); ok {
		for idx, item := range inb {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			typ := jsonString(m["type"])
			tag := clientTagForProtocol(baseTag, typ)
			res, ok := extractInboundClient(m, rec, tag, nil, proxyHints)
			if !ok {
				continue
			}
			warn := res.Warning
			if !svc.Active && warn == "" {
				warn = fmt.Sprintf("服务 %s 当前状态为 %s", svc.Service, svc.State)
			}
			out = append(out, vpsClientEntry{
				Tag:          tag,
				Protocol:     typ,
				Kind:         "outbound",
				Section:      "inbounds",
				Index:        idx,
				Service:      svc.Service,
				ConfigPath:   svc.ConfigPath,
				SourceTag:    jsonString(m["tag"]),
				Active:       svc.Active,
				Server:       res.Server,
				ClientPort:   res.ClientPort,
				ListenPort:   res.ListenPort,
				Network:      res.Network,
				TLS:          res.TLS,
				SNI:          res.SNI,
				Transport:    res.TransportType,
				Path:         res.Path,
				ViaProxy:     res.ViaProxy,
				Egress:       egress,
				Warning:      warn,
				Primary:      false,
				Node:         res.Node,
				ServerConfig: cloneJSONMap(m),
			})
		}
	}
	return out
}

func buildVpsClientsList(rec vpsRec, snap remoteClientsSnapshot) ([]vpsClientEntry, []vpsClientServiceInfo) {
	services := make([]vpsClientServiceInfo, 0, len(snap.Configs))
	var all []vpsClientEntry
	for _, sc := range snap.Configs {
		entries := extractClientsFromConfig(sc.Raw, rec, sc, snap.ProxyHints)
		services = append(services, vpsClientServiceInfo{
			Service:    sc.Service,
			ConfigPath: sc.ConfigPath,
			Active:     sc.Active,
			State:      sc.State,
			Count:      len(entries),
		})
		all = append(all, entries...)
	}

	if len(all) == 0 {
		return []vpsClientEntry{}, services
	}

	hasPrimary := false
	for _, e := range all {
		if e.Primary {
			hasPrimary = true
			break
		}
	}
	if !hasPrimary {
		all[0].Primary = true
		if prevTag, _ := existingNodeMeta(rec.NodeJSON); prevTag != "" {
			all[0].Tag = prevTag
			all[0].Node["tag"] = prevTag
		}
	}

	sort.SliceStable(all, func(i, j int) bool {
		if all[i].Primary != all[j].Primary {
			return all[i].Primary
		}
		return false
	})

	usedTags := map[string]bool{}
	usedIDs := map[string]int{}
	for i := range all {
		tag := all[i].Tag
		if tag == "" {
			tag = defaultVpsTag(rec.Name, rec.Host)
		}
		if usedTags[tag] {
			for n := 2; n <= 99; n++ {
				cand := fmt.Sprintf("%s-%d", tag, n)
				if !usedTags[cand] {
					tag = cand
					break
				}
			}
		}
		usedTags[tag] = true
		all[i].Tag = tag
		if all[i].Node != nil {
			all[i].Node["tag"] = tag
		}

		baseID := fmt.Sprintf("%s:%s:%d", all[i].Service, all[i].Protocol, all[i].ListenPort)
		usedIDs[baseID]++
		if usedIDs[baseID] > 1 {
			all[i].ID = fmt.Sprintf("%s#%d", baseID, usedIDs[baseID])
		} else {
			all[i].ID = baseID
		}
	}
	return all, services
}

func vpsClientsCollectScript(layout vpsSingboxLayout) string {
	return `set -u
DFLT_UNIT=` + shq(layout.ServiceName) + `
DFLT_CFG=` + shq(layout.ConfigPath) + `
SEEN_CFGS="|"
emit_sb() {
  u="$1"; p="$2"
  [ -n "$p" ] && [ -f "$p" ] && [ ! -d "$p" ] || return 0
  case "$SEEN_CFGS" in *"|$p|"*) return 0 ;; esac
  SEEN_CFGS="${SEEN_CFGS}${p}|"
  act="unknown"
  if command -v systemctl >/dev/null 2>&1 && [ -n "$u" ]; then
    act=$(systemctl is-active "$u" 2>/dev/null || true)
    [ -n "$act" ] || act="inactive"
  fi
  b64=$(base64 < "$p" 2>/dev/null | tr -d '\r\n')
  [ -n "$b64" ] || return 0
  printf 'SB_CFG\t%s\t%s\t%s\t%s\n' "$u" "$p" "$act" "$b64"
}
emit_sb "$DFLT_UNIT" "$DFLT_CFG"
emit_sb "sing-box-proxy" "/etc/sing-box-proxy/config.json"
emit_sb "sing-box" "/etc/sing-box/config.json"
for uf in /etc/systemd/system/sing-box*.service /lib/systemd/system/sing-box*.service /usr/lib/systemd/system/sing-box*.service; do
  [ -f "$uf" ] || continue
  case "$uf" in *@*.service) continue ;; esac
  un=$(basename "$uf" .service)
  ex=$(grep -E '^[[:space:]]*ExecStart=' "$uf" 2>/dev/null | tail -1 || true)
  cfg=""
  if [ -n "$ex" ]; then
    ex="${ex#*=}"
    prev=""
    for tok in $ex; do
      tok_clean=$(printf '%s' "$tok" | tr -d "\"'")
      case "$prev" in
        -c|--config) cfg="$tok_clean"; break ;;
      esac
      case "$tok_clean" in
        --config=*) cfg="${tok_clean#--config=}"; break ;;
      esac
      prev="$tok_clean"
    done
  fi
  [ -n "$cfg" ] && emit_sb "$un" "$cfg"
done

emit_proxy() {
  kind="$1"; shift
  act="inactive"
  if command -v systemctl >/dev/null 2>&1; then
    act=$(systemctl is-active "$kind" 2>/dev/null || true)
    [ -n "$act" ] || act="inactive"
  fi
  seen="|"
  files=""
  for f in "$@"; do
    [ -f "$f" ] && [ ! -d "$f" ] || continue
    canon=$(readlink -f "$f" 2>/dev/null || echo "$f")
    case "$seen" in *"|$canon|"*) continue ;; esac
    seen="${seen}${canon}|"
    files="$files $f"
  done
  [ -n "$files" ] || return 0
  b64=$(
    for f in $files; do
      printf '### FILE %s\n' "$f"
      cat "$f" 2>/dev/null || true
      printf '\n'
    done | head -c 131072 | base64 2>/dev/null | tr -d '\r\n'
  )
  [ -n "$b64" ] || return 0
  printf 'PROXY_CFG\t%s\t%s\t%s\n' "$kind" "$act" "$b64"
}
emit_proxy nginx /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf /etc/nginx/conf.d/*.cfg /etc/nginx/nginx.conf
emit_proxy caddy /etc/caddy/Caddyfile /etc/caddy/*.conf /etc/caddy/*/*.conf /etc/caddy/sites/* /etc/caddy/233boy/* /etc/caddy/conf.d/*
echo CLIENTS_DONE`
}

func parseRemoteClientsCollectOutput(out string) remoteClientsSnapshot {
	var snap remoteClientsSnapshot
	for _, line := range strings.Split(strings.ReplaceAll(out, "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(cleanANSI(line))
		switch {
		case strings.HasPrefix(line, "SB_CFG\t"):
			parts := strings.SplitN(line, "\t", 5)
			if len(parts) != 5 {
				continue
			}
			rawBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(parts[4]))
			if err != nil || len(bytes.TrimSpace(rawBytes)) == 0 {
				continue
			}
			state := strings.TrimSpace(parts[3])
			snap.Configs = append(snap.Configs, remoteSingboxCfg{
				Service:    strings.TrimSpace(parts[1]),
				ConfigPath: strings.TrimSpace(parts[2]),
				State:      state,
				Active:     state == "active",
				Raw:        string(rawBytes),
			})
		case strings.HasPrefix(line, "PROXY_CFG\t"):
			parts := strings.SplitN(line, "\t", 4)
			if len(parts) != 4 {
				continue
			}
			kind := strings.TrimSpace(parts[1])
			act := strings.TrimSpace(parts[2]) == "active"
			rawBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(parts[3]))
			if err != nil || len(bytes.TrimSpace(rawBytes)) == 0 {
				continue
			}
			switch kind {
			case "nginx":
				snap.ProxyHints = append(snap.ProxyHints, parseNginxProxyHints(string(rawBytes), act)...)
			case "caddy":
				snap.ProxyHints = append(snap.ProxyHints, parseCaddyProxyHints(string(rawBytes), act)...)
			}
		}
	}
	return snap
}

func ledgerClientEntry(rec vpsRec) (vpsClientEntry, bool) {
	if strings.TrimSpace(rec.NodeJSON) == "" {
		return vpsClientEntry{}, false
	}
	var node map[string]any
	if err := json.Unmarshal([]byte(rec.NodeJSON), &node); err != nil {
		return vpsClientEntry{}, false
	}
	typ := jsonString(node["type"])
	srv := jsonString(node["server"])
	if typ == "" || srv == "" {
		return vpsClientEntry{}, false
	}
	tag := jsonString(node["tag"])
	if tag == "" {
		tag = defaultVpsTag(rec.Name, rec.Host)
		node["tag"] = tag
	} else if strings.HasPrefix(typ, "masque") {
		if fixed := normalizeMasquePrimaryTag(rec, tag); fixed != tag {
			tag = fixed
			node["tag"] = tag
		}
	}
	port := jsonInt(node["server_port"])
	if port <= 0 {
		port = rec.ListenPort
	}
	tlsMap, _ := node["tls"].(map[string]any)
	tlsOn, _ := tlsMap["enabled"].(bool)
	sni := jsonString(tlsMap["server_name"])
	trMap, _ := node["transport"].(map[string]any)
	trType := strings.ToLower(jsonString(trMap["type"]))
	trPath := jsonString(trMap["path"])
	netKind := "tcp"
	switch typ {
	case "masque-client", "hysteria2", "tuic":
		netKind = "udp"
	case "shadowsocks":
		netKind = "tcp+udp"
	}
	return vpsClientEntry{
		ID:         fmt.Sprintf("ledger:%s:%d", typ, port),
		Tag:        tag,
		Protocol:   typ,
		Kind:       nodeKindForType(typ),
		Index:      -1,
		Service:    "ledger",
		ConfigPath: "",
		Active:     true,
		Server:     srv,
		ClientPort: port,
		ListenPort: port,
		Network:    netKind,
		TLS:        tlsOn,
		SNI:        sni,
		Transport:  trType,
		Path:       trPath,
		Primary:    true,
		Node:       node,
	}, true
}

// handleVpsClients POST /vps/clients —— 只读采集远端全部 sing-box 服务与反代提示，返回 Client 清单
func handleVpsClients(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Host string `json:"host"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	host := strings.TrimSpace(req.Host)
	if host == "" {
		fail(w, 400, "缺少 host")
		return
	}
	rec, ok := getVps(host)
	if !ok {
		fail(w, 404, "台账里没有这台 VPS："+host)
		return
	}

	if strings.TrimSpace(rec.Password) == "" {
		items := []vpsClientEntry{}
		warn := "SSH 尚未验证，暂无已保存的 Client 记录；请先配置并验证 SSH 后读取完整清单"
		if e, ok := ledgerClientEntry(rec); ok {
			items = append(items, e)
			warn = "SSH 尚未验证，当前仅展示台账已记录的主 Client；验证 SSH 后可自动读取全部服务端 Client"
		}
		writeJSON(w, 200, map[string]any{
			"ok":       true,
			"host":     rec.Host,
			"source":   "ledger",
			"probedAt": time.Now().UTC().Format(time.RFC3339),
			"services": []vpsClientServiceInfo{},
			"items":    items,
			"warning":  warn,
		})
		return
	}

	layout, _ := resolveVpsLayout(rec)
	out, sshErr := sshExec(rec.Host, vpsCred(rec), vpsClientsCollectScript(layout), nil, 25*time.Second)
	snap := parseRemoteClientsCollectOutput(out)
	if !strings.Contains(out, "CLIENTS_DONE") && len(snap.Configs) == 0 {
		fail(w, 502, "通过 SSH 读取远端 Client 清单失败"+errSuffix(sshErr))
		return
	}

	items, services := buildVpsClientsList(rec, snap)
	writeJSON(w, 200, map[string]any{
		"ok":       true,
		"host":     rec.Host,
		"source":   "remote",
		"probedAt": time.Now().UTC().Format(time.RFC3339),
		"services": services,
		"items":    items,
	})
}
