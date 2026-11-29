package main

// vps_client.go — 远程 VPS 服务端配置 ↔ 共享节点池 client 双向提取与同步（2026-11-29）
//
// 目标：
//   1. POST /vps/client —— 从 VPS 台账（nodeJson）或远端 sing-box 配置读取/构造 client 节点，
//      同时支持 masque-server endpoint 与标准入站（hysteria2/tuic/trojan/vless/vmess/shadowsocks）；
//   2. POST /vps/sync   —— 把共享节点修改同步回 VPS 台账，并按需更新远端 masque-server 配置并安全重启。

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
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

// extractClientNodeFromConfig 从远端 sing-box server 配置提取/生成客户端节点 JSON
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
			typ := jsonString(m["type"])
			switch typ {
			case "hysteria2", "tuic", "trojan", "vless", "vmess", "shadowsocks":
			default:
				continue
			}
			port := jsonInt(m["listen_port"])
			if port <= 0 {
				port = rec.ListenPort
			}
			if port <= 0 {
				continue
			}
			tlsCfg, _ := m["tls"].(map[string]any)
			sni := jsonString(tlsCfg["server_name"])
			if sni == "" {
				sni = strings.TrimSpace(rec.SNI)
			}
			srv := rec.Host
			if sni != "" {
				srv = sni
			}
			node := map[string]any{
				"type":        typ,
				"tag":         tag,
				"server":      srv,
				"server_port": port,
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
					if typ == "vless" {
						if flow := jsonString(firstUser["flow"]); flow != "" {
							node["flow"] = flow
						}
					}
				}
			case "trojan", "hysteria2":
				if firstUser != nil {
					pw = jsonString(firstUser["password"])
				}
				if pw != "" {
					node["password"] = pw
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
			}
			if tlsEnabled, _ := tlsCfg["enabled"].(bool); tlsEnabled || typ == "hysteria2" || typ == "tuic" {
				outTLS := map[string]any{"enabled": true}
				if sni != "" {
					outTLS["server_name"] = sni
				}
				if prevInsecure != nil {
					outTLS["insecure"] = *prevInsecure
				}
				node["tls"] = outTLS
			}
			if tr, ok := m["transport"].(map[string]any); ok && len(tr) > 0 {
				node["transport"] = tr
			}
			meta := &adoptedVpsCfg{
				ListenPort: port,
				SNI:        sni,
				Password:   pw,
			}
			return node, "outbound", meta, nil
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
