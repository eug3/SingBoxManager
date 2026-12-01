package main

// vps_inbound.go — 远程 VPS sing-box 服务端接入配置（inbounds / endpoints）的增删改接口（2026-11-29）
//
// 职责：
//   1. POST /vps/inbound/upsert —— 在现有 sing-box 配置里新增或原地修改一个 inbound / masque-server endpoint
//      （首次给 sing-box-proxy 新增入站时可自动初始化标准骨架与 systemd 单元）；
//   2. POST /vps/inbound/delete —— 删除非最后一项接入配置（或停用并清空非主服务），禁止误删主服务的最后一项。
//
// 安全护栏：
//   · 严格路径/服务名白名单与单引号转义；
//   · 跨配置端口冲突检测（按 TCP / UDP 传输层隔离，允许 UDP 443 + TCP 443 共存）；
//   · 修改先备份，写临时文件并运行 sing-box check -c 校验；重启后健康检查，异常自动恢复原配置；
//   · 绝不静默丢弃已有 outbounds / route / dns / fallback / advertise_routes 等配置段。

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"time"
)

const (
	vpsProxyServiceName = "sing-box-proxy"
	vpsProxyConfigPath  = "/etc/sing-box-proxy/config.json"
)

type vpsInboundUpsertReq struct {
	Host       string         `json:"host"`
	Mode       string         `json:"mode"` // create | update
	Service    string         `json:"service"`
	ConfigPath string         `json:"configPath"`
	Section    string         `json:"section"` // inbounds | endpoints
	OrigTag    string         `json:"origTag,omitempty"`
	OrigType   string         `json:"origType,omitempty"`
	OrigPort   int            `json:"origPort,omitempty"`
	OrigIndex  int            `json:"origIndex,omitempty"`
	Inbound    map[string]any `json:"inbound"`
}

type vpsInboundDeleteReq struct {
	Host       string `json:"host"`
	Service    string `json:"service"`
	ConfigPath string `json:"configPath"`
	Section    string `json:"section"` // inbounds | endpoints
	OrigTag    string `json:"origTag,omitempty"`
	OrigType   string `json:"origType,omitempty"`
	OrigPort   int    `json:"origPort,omitempty"`
	OrigIndex  int    `json:"origIndex"`
}

func validateInboundTargetPath(snap remoteClientsSnapshot, mode, section, service, cfgPath string) (resolvedService string, existingRaw string, isPrimary bool, layout vpsSingboxLayout, err error) {
	return "", "", false, vpsSingboxLayout{}, fmt.Errorf("use validateInboundTargetWithRec")
}

func validateInboundTargetWithRec(rec vpsRec, snap remoteClientsSnapshot, mode, section, service, cfgPath string) (resolvedService string, existingRaw string, err error) {
	cfgPath = strings.TrimSpace(cfgPath)
	service = strings.TrimSuffix(strings.TrimSpace(service), ".service")
	if cfgPath == "" {
		return "", "", fmt.Errorf("缺少 configPath")
	}
	if err := validateVpsLayout("", cfgPath, service); err != nil {
		return "", "", err
	}
	for _, sc := range snap.Configs {
		if sc.ConfigPath == cfgPath {
			svc := service
			if svc == "" {
				svc = sc.Service
			}
			return svc, sc.Raw, nil
		}
	}
	// 允许在尚未创建 sing-box-proxy 时自动初始化默认代理服务配置
	if mode == "create" && section == "inbounds" && cfgPath == vpsProxyConfigPath && (service == "" || service == vpsProxyServiceName) {
		return vpsProxyServiceName, "", nil
	}
	// 也允许对已关联台账配置首次生成（极少见：配置尚为空）
	layout, _ := resolveVpsLayout(rec)
	if cfgPath == layout.ConfigPath {
		return "", "", fmt.Errorf("远端配置 %s 不存在，请先探测或部署基础服务", cfgPath)
	}
	return "", "", fmt.Errorf("目标配置文件未在现网 sing-box 服务中纳管：%s", cfgPath)
}

func isPrimaryServiceConfig(layout vpsSingboxLayout, service, cfgPath string) bool {
	if strings.TrimSpace(cfgPath) != "" && cfgPath == layout.ConfigPath {
		return true
	}
	if strings.TrimSpace(service) != "" && service == layout.ServiceName {
		return true
	}
	return false
}

func inboundPasswordValue(obj map[string]any) string {
	if pw := jsonString(obj["password"]); pw != "" {
		return pw
	}
	if users, ok := obj["users"].([]any); ok && len(users) > 0 {
		if u0, ok := users[0].(map[string]any); ok {
			return jsonString(u0["password"])
		}
	}
	return ""
}

func inboundUUIDValue(obj map[string]any) string {
	if u := jsonString(obj["uuid"]); u != "" {
		return u
	}
	if users, ok := obj["users"].([]any); ok && len(users) > 0 {
		if u0, ok := users[0].(map[string]any); ok {
			return jsonString(u0["uuid"])
		}
	}
	return ""
}

func validateServerInbound(section string, obj map[string]any) error {
	if len(obj) == 0 {
		return fmt.Errorf("接入配置不能为空")
	}
	typ := strings.ToLower(jsonString(obj["type"]))
	if section == "endpoints" {
		if typ != "masque-server" {
			return fmt.Errorf("endpoints 段仅支持 masque-server，当前为 %q", typ)
		}
	} else if section == "inbounds" {
		switch typ {
		case "shadowsocks", "vmess", "vless", "trojan", "hysteria2", "tuic", "anytls":
		default:
			return fmt.Errorf("不支持的入站协议 %q（仅支持 shadowsocks / vmess / vless / trojan / hysteria2 / tuic / anytls）", typ)
		}
	} else {
		return fmt.Errorf("section 必须为 inbounds 或 endpoints（实际 %q）", section)
	}

	port := jsonInt(obj["listen_port"])
	if port <= 0 || port > 65535 {
		return fmt.Errorf("listen_port 必须在 1..65535 之间（当前 %d）", port)
	}

	switch typ {
	case "masque-server":
		if inboundPasswordValue(obj) == "" {
			return fmt.Errorf("masque-server 缺少 users[0].password")
		}
		addrs, _ := obj["address"].([]any)
		if len(addrs) == 0 || jsonString(addrs[0]) == "" {
			return fmt.Errorf("masque-server 缺少 address（如 172.20.N.1/24）")
		}
	case "shadowsocks":
		if jsonString(obj["method"]) == "" {
			return fmt.Errorf("shadowsocks 缺少 method 加密方式")
		}
		if inboundPasswordValue(obj) == "" {
			return fmt.Errorf("shadowsocks 缺少 password")
		}
	case "vmess", "vless":
		if inboundUUIDValue(obj) == "" {
			return fmt.Errorf("%s 缺少 users[0].uuid", typ)
		}
	case "trojan", "hysteria2", "anytls":
		if inboundPasswordValue(obj) == "" {
			return fmt.Errorf("%s 缺少 users[0].password", typ)
		}
	case "tuic":
		if inboundUUIDValue(obj) == "" || inboundPasswordValue(obj) == "" {
			return fmt.Errorf("tuic 必须同时提供 users[0].uuid 与 users[0].password")
		}
	}

	tlsMap, _ := obj["tls"].(map[string]any)
	tlsOn, _ := tlsMap["enabled"].(bool)
	if tlsOn || typ == "masque-server" || typ == "hysteria2" || typ == "tuic" || typ == "anytls" {
		_, hasAcme := tlsMap["acme"]
		realityMap, _ := tlsMap["reality"].(map[string]any)
		realityOn, _ := realityMap["enabled"].(bool)
		if realityOn {
			// REALITY：不需要证书，但要 server_name / 私钥 / short_id 三项齐全且合法
			if strings.TrimSpace(jsonString(tlsMap["server_name"])) == "" {
				return fmt.Errorf("REALITY 必须填写 server_name（伪装域名，如 g.onino.xyz）")
			}
			priv := strings.TrimSpace(jsonString(realityMap["private_key"]))
			if priv == "" {
				return fmt.Errorf("REALITY 缺少 private_key（可在面板点「生成密钥对」）")
			}
			if _, err := decodeRealityKey(priv); err != nil {
				return err
			}
			if err := validateRealityShortID(realityMap["short_id"]); err != nil {
				return err
			}
			if hs, ok := realityMap["handshake"].(map[string]any); ok {
				if p := jsonInt(hs["server_port"]); p < 0 || p > 65535 {
					return fmt.Errorf("REALITY handshake.server_port 必须在 1..65535 之间（当前 %d）", p)
				}
			}
		} else if !hasAcme {
			certPath := jsonString(tlsMap["certificate_path"])
			keyPath := jsonString(tlsMap["key_path"])
			if certPath == "" || keyPath == "" {
				return fmt.Errorf("启用 TLS 时必须填写 certificate_path 与 key_path")
			}
		}
	}
	return nil
}

func normalizeServerInbound(section string, raw map[string]any) map[string]any {
	out := cloneJSONMap(raw)
	if out == nil {
		out = map[string]any{}
	}
	typ := strings.ToLower(jsonString(out["type"]))
	out["type"] = typ
	if jsonString(out["listen"]) == "" {
		out["listen"] = "::"
	}
	if jsonString(out["tag"]) == "" {
		port := jsonInt(out["listen_port"])
		if section == "endpoints" && typ == "masque-server" {
			out["tag"] = "masque-server"
		} else {
			out["tag"] = fmt.Sprintf("%s-%d-in", typ, port)
		}
	}
	return out
}

func inboundTransports(typ string, obj map[string]any) (tcp, udp bool) {
	switch strings.ToLower(strings.TrimSpace(typ)) {
	case "masque-server", "hysteria2", "tuic":
		return false, true
	case "shadowsocks":
		n := strings.ToLower(jsonString(obj["network"]))
		switch n {
		case "tcp":
			return true, false
		case "udp":
			return false, true
		default:
			return true, true
		}
	default:
		n := strings.ToLower(jsonString(obj["network"]))
		if n == "udp" {
			return false, true
		}
		return true, false
	}
}

func isWildcardListen(listen string) bool {
	l := strings.Trim(strings.ToLower(strings.TrimSpace(listen)), "[]")
	return l == "" || l == "::" || l == "0.0.0.0"
}

func listenAddrsOverlap(a, b string) bool {
	if isWildcardListen(a) || isWildcardListen(b) {
		return true
	}
	na := strings.Trim(strings.ToLower(strings.TrimSpace(a)), "[]")
	nb := strings.Trim(strings.ToLower(strings.TrimSpace(b)), "[]")
	return na == nb
}

func checkInboundPortConflict(snap remoteClientsSnapshot, targetPath, section string, skipIdx int, candidate map[string]any) error {
	port := jsonInt(candidate["listen_port"])
	if port <= 0 {
		return nil
	}
	candTyp := strings.ToLower(jsonString(candidate["type"]))
	candListen := jsonString(candidate["listen"])
	candTCP, candUDP := inboundTransports(candTyp, candidate)

	for _, sc := range snap.Configs {
		if strings.TrimSpace(sc.Raw) == "" {
			continue
		}
		var cfg map[string]any
		if err := json.Unmarshal([]byte(sc.Raw), &cfg); err != nil {
			continue
		}
		checkList := func(secName string, rawArr any) error {
			arr, ok := rawArr.([]any)
			if !ok {
				return nil
			}
			for idx, item := range arr {
				m, ok := item.(map[string]any)
				if !ok {
					continue
				}
				if sc.ConfigPath == targetPath && secName == section && idx == skipIdx {
					continue
				}
				otherPort := jsonInt(m["listen_port"])
				if otherPort != port {
					continue
				}
				if !listenAddrsOverlap(candListen, jsonString(m["listen"])) {
					continue
				}
				otherTyp := strings.ToLower(jsonString(m["type"]))
				otherTCP, otherUDP := inboundTransports(otherTyp, m)
				var clashes []string
				if candTCP && otherTCP {
					clashes = append(clashes, "TCP")
				}
				if candUDP && otherUDP {
					clashes = append(clashes, "UDP")
				}
				if len(clashes) > 0 {
					otherTag := jsonString(m["tag"])
					if otherTag == "" {
						otherTag = fmt.Sprintf("#%d", idx)
					}
					return fmt.Errorf("端口 %d (%s) 已被 %s 的 %s (%s) 占用", port, strings.Join(clashes, "+"), sc.Service, otherTyp, otherTag)
				}
			}
			return nil
		}
		if err := checkList("endpoints", cfg["endpoints"]); err != nil {
			return err
		}
		if err := checkList("inbounds", cfg["inbounds"]); err != nil {
			return err
		}
	}
	return nil
}

func locateConfigItem(arr []any, origIndex int, origTag, origType string, origPort int) (int, error) {
	if len(arr) == 0 {
		return -1, fmt.Errorf("配置文件中没有接入条目，请先刷新清单")
	}
	matchesField := func(m map[string]any, checkTag bool) bool {
		if origType != "" && !strings.EqualFold(jsonString(m["type"]), origType) {
			return false
		}
		if origPort > 0 && jsonInt(m["listen_port"]) != origPort {
			return false
		}
		if checkTag && origTag != "" && jsonString(m["tag"]) != origTag {
			return false
		}
		return true
	}

	if origIndex >= 0 && origIndex < len(arr) {
		if m, ok := arr[origIndex].(map[string]any); ok && matchesField(m, true) {
			return origIndex, nil
		}
	}

	if origTag != "" {
		var tagHits []int
		for i, item := range arr {
			if m, ok := item.(map[string]any); ok && jsonString(m["tag"]) == origTag {
				if origType == "" || strings.EqualFold(jsonString(m["type"]), origType) {
					tagHits = append(tagHits, i)
				}
			}
		}
		if len(tagHits) == 1 {
			return tagHits[0], nil
		}
		if len(tagHits) > 1 {
			return -1, fmt.Errorf("存在多条同名 tag「%s」的接入配置，请刷新清单后再试", origTag)
		}
	}

	if origType != "" && origPort > 0 {
		var tpHits []int
		for i, item := range arr {
			if m, ok := item.(map[string]any); ok && matchesField(m, false) {
				tpHits = append(tpHits, i)
			}
		}
		if len(tpHits) == 1 {
			return tpHits[0], nil
		}
		if len(tpHits) > 1 {
			return -1, fmt.Errorf("存在多条 %s:%d 接入配置，请刷新清单后再试", origType, origPort)
		}
	}

	return -1, fmt.Errorf("未在远端配置中找到目标接入项（可能已被外部改动），请刷新清单")
}

func defaultSingboxProxySkeleton() map[string]any {
	return map[string]any{
		"log":       map[string]any{"level": "warn", "timestamp": true},
		"inbounds":  []any{},
		"outbounds": []any{map[string]any{"type": "direct", "tag": "direct"}},
		"route":     map[string]any{"final": "direct"},
	}
}

func applyInboundUpsertToConfig(rawCfg, mode, section string, origIdx int, origTag, origType string, origPort int, inbound map[string]any) (string, bool, error) {
	var cfg map[string]any
	if strings.TrimSpace(rawCfg) == "" {
		if mode != "create" {
			return "", false, fmt.Errorf("远端配置文件为空，无法更新")
		}
		cfg = defaultSingboxProxySkeleton()
	} else {
		if err := json.Unmarshal([]byte(rawCfg), &cfg); err != nil {
			return "", false, fmt.Errorf("远端配置不是合法 JSON：%v", err)
		}
	}
	beforeBytes, _ := json.Marshal(cfg)

	arr, _ := cfg[section].([]any)
	nextObj := cloneJSONMap(inbound)
	newTag := jsonString(nextObj["tag"])

	if mode == "create" {
		for _, item := range arr {
			if m, ok := item.(map[string]any); ok && newTag != "" && jsonString(m["tag"]) == newTag {
				return "", false, fmt.Errorf("当前配置中已存在同 tag「%s」的条目，请换一个 tag", newTag)
			}
		}
		arr = append(arr, nextObj)
	} else if mode == "update" {
		idx, err := locateConfigItem(arr, origIdx, origTag, origType, origPort)
		if err != nil {
			return "", false, err
		}
		for i, item := range arr {
			if i == idx {
				continue
			}
			if m, ok := item.(map[string]any); ok && newTag != "" && jsonString(m["tag"]) == newTag {
				return "", false, fmt.Errorf("当前配置中已存在同 tag「%s」的条目，请换一个 tag", newTag)
			}
		}
		if prevMap, ok := arr[idx].(map[string]any); ok && section == "endpoints" && jsonString(nextObj["type"]) == "masque-server" {
			if _, hasAdv := nextObj["advertise_routes"]; !hasAdv {
				if prevAdv, ok := prevMap["advertise_routes"]; ok {
					nextObj["advertise_routes"] = prevAdv
				}
			}
			if _, hasVer := nextObj["version"]; !hasVer {
				if prevVer, ok := prevMap["version"]; ok {
					nextObj["version"] = prevVer
				}
			}
		}
		arr[idx] = nextObj
	} else {
		return "", false, fmt.Errorf("不支持的 mode：%q", mode)
	}

	cfg[section] = arr
	afterBytes, _ := json.Marshal(cfg)
	changed := !bytes.Equal(beforeBytes, afterBytes)
	out, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return "", false, err
	}
	return string(out) + "\n", changed, nil
}

func applyInboundDeleteFromConfig(rawCfg, section string, origIdx int, origTag, origType string, origPort int, isPrimary bool) (string, int, error) {
	if strings.TrimSpace(rawCfg) == "" {
		return "", 0, fmt.Errorf("远端配置文件为空")
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(rawCfg), &cfg); err != nil {
		return "", 0, fmt.Errorf("远端配置不是合法 JSON：%v", err)
	}
	arr, _ := cfg[section].([]any)
	idx, err := locateConfigItem(arr, origIdx, origTag, origType, origPort)
	if err != nil {
		return "", 0, err
	}
	nextArr := make([]any, 0, len(arr)-1)
	nextArr = append(nextArr, arr[:idx]...)
	nextArr = append(nextArr, arr[idx+1:]...)
	cfg[section] = nextArr

	otherSection := "endpoints"
	if section == "endpoints" {
		otherSection = "inbounds"
	}
	otherArr, _ := cfg[otherSection].([]any)
	remaining := len(nextArr) + len(otherArr)
	if isPrimary && remaining == 0 {
		return "", 0, fmt.Errorf("不能删除主服务的最后一个接入配置（如需调整参数请点击编辑）")
	}

	out, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return "", 0, err
	}
	return string(out) + "\n", remaining, nil
}

func vpsInboundApplyScript(binPath, cfgPath, unitName, cfgJSON string, stopWhenEmpty bool) string {
	b64 := base64.StdEncoding.EncodeToString([]byte(cfgJSON))
	dir := filepath.Dir(cfgPath)
	unitFile := "/etc/systemd/system/" + unitName + ".service"
	stopVal := "0"
	if stopWhenEmpty {
		stopVal = "1"
	}
	return `set -u
BIN=` + shq(binPath) + `
CFG=` + shq(cfgPath) + `
DIR=` + shq(dir) + `
UNIT=` + shq(unitName) + `
UNIT_FILE=` + shq(unitFile) + `
STOP_EMPTY=` + stopVal + `
[ "$(id -u 2>/dev/null)" = "0" ] || { echo NOT_ROOT; exit 22; }
command -v systemctl >/dev/null 2>&1 || { echo NO_SYSTEMD; exit 21; }
if [ ! -x "$BIN" ]; then
  for cand in /opt/sing-box-masque/sing-box /usr/local/bin/sing-box /usr/bin/sing-box; do
    [ -x "$cand" ] && { BIN="$cand"; break; }
  done
fi
[ -x "$BIN" ] || { echo NO_BIN; exit 25; }
[ ! -d "$CFG" ] || { echo DIR_CONFIG_UNSUPPORTED; exit 28; }
mkdir -p "$DIR" || { echo CFG_WRITE_FAILED; exit 28; }
chmod 700 "$DIR" 2>/dev/null || true
BAK=""
if [ -f "$CFG" ]; then
  BAK="$CFG.bak-$(date +%Y%m%d-%H%M%S)"
  cp -a "$CFG" "$BAK" || BAK=""
fi
TMP="$CFG.tmp"
echo '` + b64 + `' | base64 -d > "$TMP" || { rm -f "$TMP"; echo CFG_WRITE_FAILED; exit 28; }
chmod 600 "$TMP" 2>/dev/null || true
"$BIN" check -c "$TMP" >/tmp/sb-inbound-check.log 2>&1 || {
  echo CHECK_FAILED
  head -5 /tmp/sb-inbound-check.log 2>/dev/null
  rm -f "$TMP"
  exit 29
}
mv -f "$TMP" "$CFG" || { rm -f "$TMP"; echo CFG_WRITE_FAILED; exit 28; }
if [ "$STOP_EMPTY" = "1" ]; then
  systemctl stop "$UNIT" >/dev/null 2>&1 || true
  systemctl disable "$UNIT" >/dev/null 2>&1 || true
  echo APPLY_STOPPED_OK
  exit 0
fi
if [ "$UNIT" = "sing-box-proxy" ] && [ ! -f "$UNIT_FILE" ]; then
  printf '[Unit]\nDescription=sing-box multi-protocol proxy (managed by vault-edit)\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nExecStart=%s run -c %s\nRestart=always\nRestartSec=3\nLimitNOFILE=65535\n\n[Install]\nWantedBy=multi-user.target\n' "$BIN" "$CFG" > "$UNIT_FILE" || { echo UNIT_WRITE_FAILED; exit 30; }
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl enable "$UNIT" >/dev/null 2>&1 || true
fi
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
echo APPLY_OK`
}

func syncLedgerAfterPrimaryEdit(rec *vpsRec, updatedCfg string) {
	if node, _, meta, err := extractClientNodeFromConfig(updatedCfg, *rec); err == nil {
		applyAdoptedMeta(rec, meta)
		if jb, mErr := json.Marshal(node); mErr == nil {
			rec.NodeJSON = string(jb)
		}
	}
}

func buildClientsRespPayload(rec vpsRec, snap remoteClientsSnapshot) map[string]any {
	items, services := buildVpsClientsList(rec, snap)
	return map[string]any{
		"ok":       true,
		"host":     rec.Host,
		"source":   "remote",
		"probedAt": time.Now().UTC().Format(time.RFC3339),
		"services": services,
		"items":    items,
	}
}

// handleVpsInboundUpsert POST /vps/inbound/upsert —— 新增或编辑远端 sing-box 接入配置并原子校验生效
func handleVpsInboundUpsert(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req vpsInboundUpsertReq
	if !readJSON(w, r, &req) {
		return
	}
	host := strings.TrimSpace(req.Host)
	if host == "" {
		fail(w, 400, "缺少 host")
		return
	}
	mode := strings.TrimSpace(req.Mode)
	if mode != "create" && mode != "update" {
		fail(w, 400, "mode 必须为 create 或 update")
		return
	}
	section := strings.TrimSpace(req.Section)
	if section == "" {
		section = "inbounds"
	}

	if err := validateVpsLayout("", strings.TrimSpace(req.ConfigPath), strings.TrimSpace(req.Service)); err != nil {
		fail(w, 400, err.Error())
		return
	}
	if err := validateServerInbound(section, req.Inbound); err != nil {
		fail(w, 400, err.Error())
		return
	}
	normalized := normalizeServerInbound(section, req.Inbound)

	rec, ok := getVps(host)
	if !ok {
		fail(w, 404, "台账里没有这台 VPS："+host)
		return
	}
	if strings.TrimSpace(rec.Password) == "" {
		fail(w, 400, "该 VPS 尚未配置 SSH 连接通道（未验证），请先填写 SSH 凭据并验证")
		return
	}

	mu := vpsLockFor(rec.Host)
	if !mu.TryLock() {
		fail(w, 409, "这台 VPS 正在执行其它操作，请稍候")
		return
	}
	defer mu.Unlock()

	layout, _ := resolveVpsLayout(rec)
	snapOut, snapErr := sshExec(rec.Host, vpsCred(rec), vpsClientsCollectScript(layout), nil, 25*time.Second)
	snap := parseRemoteClientsCollectOutput(snapOut)
	if !strings.Contains(snapOut, "CLIENTS_DONE") && len(snap.Configs) == 0 {
		fail(w, 502, "通过 SSH 读取远端现网配置失败"+errSuffix(snapErr))
		return
	}

	cfgPath := strings.TrimSpace(req.ConfigPath)
	resolvedSvc, rawCfg, err := validateInboundTargetWithRec(rec, snap, mode, section, req.Service, cfgPath)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}

	skipIdx := -1
	if mode == "update" {
		var curCfgMap map[string]any
		if err := json.Unmarshal([]byte(rawCfg), &curCfgMap); err == nil {
			if arr, ok := curCfgMap[section].([]any); ok {
				if foundIdx, locErr := locateConfigItem(arr, req.OrigIndex, req.OrigTag, req.OrigType, req.OrigPort); locErr == nil {
					skipIdx = foundIdx
				}
			}
		}
	}
	if err := checkInboundPortConflict(snap, cfgPath, section, skipIdx, normalized); err != nil {
		fail(w, 400, err.Error())
		return
	}

	updatedCfg, changed, err := applyInboundUpsertToConfig(rawCfg, mode, section, req.OrigIndex, req.OrigTag, req.OrigType, req.OrigPort, normalized)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if !changed {
		writeJSON(w, 200, map[string]any{
			"ok":      true,
			"host":    rec.Host,
			"changed": false,
			"note":    "远端配置已是一致状态，无需重启",
			"clients": buildClientsRespPayload(rec, snap),
			"item":    maskVps(rec),
		})
		return
	}

	script := vpsInboundApplyScript(layout.BinPath, cfgPath, resolvedSvc, updatedCfg, false)
	out, scriptErr := sshExec(rec.Host, vpsCred(rec), script, nil, 60*time.Second)
	cleanOut := strings.TrimSpace(truncOut(cleanANSI(out), 3000))
	if !strings.Contains(out, "APPLY_OK") || scriptErr != nil {
		msg := vpsSyncFailReason(out) + errSuffix(scriptErr)
		writeJSON(w, 502, map[string]any{
			"ok":    false,
			"host":  rec.Host,
			"error": msg,
			"log":   cleanOut,
		})
		return
	}

	rec.SshVerified = true
	if isPrimaryServiceConfig(layout, resolvedSvc, cfgPath) && section == "endpoints" {
		syncLedgerAfterPrimaryEdit(&rec, updatedCfg)
	}
	rec.LastLog = cleanOut
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_ = saveVps(rec)

	freshOut, _ := sshExec(rec.Host, vpsCred(rec), vpsClientsCollectScript(layout), nil, 25*time.Second)
	freshSnap := parseRemoteClientsCollectOutput(freshOut)
	if len(freshSnap.Configs) == 0 {
		freshSnap = snap
	}

	verb := "更新"
	if mode == "create" {
		verb = "新增"
	}
	tag := jsonString(normalized["tag"])
	typ := jsonString(normalized["type"])
	port := jsonInt(normalized["listen_port"])
	note := fmt.Sprintf("已%s接入 %s (%s:%d) 并重启 %s 校验通过", verb, tag, typ, port, resolvedSvc)
	log.Printf("VPS %s %s", rec.Host, note)

	writeJSON(w, 200, map[string]any{
		"ok":      true,
		"host":    rec.Host,
		"changed": true,
		"note":    note,
		"log":     cleanOut,
		"clients": buildClientsRespPayload(rec, freshSnap),
		"item":    maskVps(rec),
	})
}

// handleVpsInboundDelete POST /vps/inbound/delete —— 删除远端 sing-box 接入配置并安全重启/停用
func handleVpsInboundDelete(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req vpsInboundDeleteReq
	if !readJSON(w, r, &req) {
		return
	}
	host := strings.TrimSpace(req.Host)
	if host == "" {
		fail(w, 400, "缺少 host")
		return
	}
	section := strings.TrimSpace(req.Section)
	if section != "inbounds" && section != "endpoints" {
		fail(w, 400, "section 必须为 inbounds 或 endpoints")
		return
	}
	if err := validateVpsLayout("", strings.TrimSpace(req.ConfigPath), strings.TrimSpace(req.Service)); err != nil {
		fail(w, 400, err.Error())
		return
	}

	rec, ok := getVps(host)
	if !ok {
		fail(w, 404, "台账里没有这台 VPS："+host)
		return
	}
	if strings.TrimSpace(rec.Password) == "" {
		fail(w, 400, "该 VPS 尚未配置 SSH 连接通道（未验证），请先填写 SSH 凭据并验证")
		return
	}

	mu := vpsLockFor(rec.Host)
	if !mu.TryLock() {
		fail(w, 409, "这台 VPS 正在执行其它操作，请稍候")
		return
	}
	defer mu.Unlock()

	layout, _ := resolveVpsLayout(rec)
	snapOut, snapErr := sshExec(rec.Host, vpsCred(rec), vpsClientsCollectScript(layout), nil, 25*time.Second)
	snap := parseRemoteClientsCollectOutput(snapOut)
	if !strings.Contains(snapOut, "CLIENTS_DONE") && len(snap.Configs) == 0 {
		fail(w, 502, "通过 SSH 读取远端现网配置失败"+errSuffix(snapErr))
		return
	}

	cfgPath := strings.TrimSpace(req.ConfigPath)
	resolvedSvc, rawCfg, err := validateInboundTargetWithRec(rec, snap, "delete", section, req.Service, cfgPath)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}

	isPrimary := isPrimaryServiceConfig(layout, resolvedSvc, cfgPath)
	updatedCfg, remaining, err := applyInboundDeleteFromConfig(rawCfg, section, req.OrigIndex, req.OrigTag, req.OrigType, req.OrigPort, isPrimary)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}

	stopEmpty := !isPrimary && remaining == 0
	script := vpsInboundApplyScript(layout.BinPath, cfgPath, resolvedSvc, updatedCfg, stopEmpty)
	out, scriptErr := sshExec(rec.Host, vpsCred(rec), script, nil, 60*time.Second)
	cleanOut := strings.TrimSpace(truncOut(cleanANSI(out), 3000))
	okMarker := "APPLY_OK"
	if stopEmpty {
		okMarker = "APPLY_STOPPED_OK"
	}
	if !strings.Contains(out, okMarker) || scriptErr != nil {
		msg := vpsSyncFailReason(out) + errSuffix(scriptErr)
		writeJSON(w, 502, map[string]any{
			"ok":    false,
			"host":  rec.Host,
			"error": msg,
			"log":   cleanOut,
		})
		return
	}

	rec.SshVerified = true
	rec.LastLog = cleanOut
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	_ = saveVps(rec)

	freshOut, _ := sshExec(rec.Host, vpsCred(rec), vpsClientsCollectScript(layout), nil, 25*time.Second)
	freshSnap := parseRemoteClientsCollectOutput(freshOut)
	if len(freshSnap.Configs) == 0 {
		freshSnap = snap
	}

	note := fmt.Sprintf("已从 %s 删除接入（%s:%d）", resolvedSvc, req.OrigType, req.OrigPort)
	if stopEmpty {
		note += "，该服务已无入站并安全停用"
	}
	log.Printf("VPS %s %s", rec.Host, note)

	writeJSON(w, 200, map[string]any{
		"ok":      true,
		"host":    rec.Host,
		"note":    note,
		"log":     cleanOut,
		"clients": buildClientsRespPayload(rec, freshSnap),
		"item":    maskVps(rec),
	})
}
