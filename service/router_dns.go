package main

// router_dns.go — 「DNS 接管」：把路由器 dnsmasq 的上游切到 sing-box 的本地 DNS
//
// 背景（2026-11-29 实测）：LAN 设备的 DNS 查询会被防火墙强制 REDIRECT 到本机 dnsmasq。
// 若 dnsmasq 的上游是运营商下发的明文 DNS，查询就带病出去（GFW 投毒）：
//   dnsmasq → 2400:3200::1:53 → 明文 WAN → 被投毒 → www.google.com 变成 Facebook 的 IP。
// 改之前之所以能解析，是因为这些查询恰好进了 TUN、被 sing-box 的 `port 53 → hijack-dns`
// 接住；一旦这个 DNS 目的地址被写进 TUN 的 route_exclude_address（例如排除
// 2400:3200::/32 = 阿里 IPv6 DNS 段），查询就绕过 TUN，劫持失效 → 恢复投毒。
//
// 所以这个开关不依赖 TUN：直接把 dnsmasq 上游指向 `127.0.0.1#5335`（sing-box 的 dns-in），
// DNS 走本机回环，排除列表怎么加都不受影响。
//
// 安全：
//   · 改前把 /etc/config/dhcp 备份到 /root/dhcp.bak-<ts>，路径写进 /root/.sbm-dhcp-backup；
//   · 改完立即用 nslookup 自检，无应答则**自动回滚**并报错；
//   · 「恢复原状」优先用备份文件整份还原（不是猜原来的值），没有备份才退回 noresolv=0。

import (
	"fmt"
	"log"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"
)

const (
	routerDnsPort  = 5335
	routerDnsMark  = "/root/.sbm-dhcp-backup"
	routerDnsName  = "www.google.com"
	routerDnsProbe = "127.0.0.1"
)

// dnsStatus 一台路由器的 DNS 接管现状
type dnsStatus struct {
	Host          string   `json:"host"`
	Name          string   `json:"name"`
	NoResolv      string   `json:"noResolv"`
	Servers       []string `json:"servers"`
	EffectiveFile string   `json:"effectiveFile"`
	Effective     []string `json:"effective"`     // 生效配置里的 no-resolv / server= / resolv-file
	SingboxDNS    bool     `json:"singboxDns"`    // sing-box 的 127.0.0.1:5335 是否在监听
	RedirectRules int      `json:"redirectRules"` // 防火墙里 "53 → 本机" 的重定向条数
	ProbeLocal    []string `json:"probeLocal"`    // 经 dnsmasq 解析 www.google.com 得到的地址
	Verdict       string   `json:"verdict"`       // ok | poisoned | nodata
	Backup        string   `json:"backup"`        // 接管前的备份文件（空=未接管过）
	TakenOver     bool     `json:"takenOver"`     // 已接管：noresolv=1 且上游含 127.0.0.1#5335
}

// ---- 脚本（纯函数，便于单测）----

// dnsStatusScript 只读：采集 uci / 生效配置 / 监听 / 重定向 / 实测解析 / 备份标记
func dnsStatusScript() string {
	return `echo "###UCI"
uci -q show dhcp 2>/dev/null | grep -E 'dnsmasq\[0\]\.(noresolv|server)' || true
echo "###EFFECTIVE"
for f in /var/etc/dnsmasq.conf.*; do
  [ -f "$f" ] || continue
  echo "FILE=$f"
  grep -E '^(no-resolv|server=|resolv-file)' "$f" 2>/dev/null || true
done
echo "###SB"
if (ss -lnup 2>/dev/null || netstat -lnup 2>/dev/null) | grep -q ':5335 '; then echo SB=1; else echo SB=0; fi
echo "###REDIRECT"
N=$(iptables -t nat -S 2>/dev/null | grep -c 'dport 53' || true)
echo "REDIRECT=${N:-0}"
echo "###PROBE"
echo "PROBE=$(nslookup ` + routerDnsName + ` ` + routerDnsProbe + ` 2>/dev/null | sed -n 's/^Address:[ \t]*//p' | grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}$|^[0-9a-fA-F:]+$' | tr '\n' ' ')"
echo "###MARK"
if [ -f ` + routerDnsMark + ` ]; then echo "BACKUP=$(cat ` + routerDnsMark + ` 2>/dev/null)"; else echo "BACKUP="; fi
echo "###END"`
}

// dnsTakeoverScript 开启接管：备份 → uci 改两项 → commit → 重启 dnsmasq → 自检
func dnsTakeoverScript() string {
	return `set -u
MARK=` + routerDnsMark + `
if [ ! -s "$MARK" ] || [ ! -f "$(cat "$MARK" 2>/dev/null)" ]; then
  BK=/root/dhcp.bak-$(date +%Y%m%d-%H%M%S)
  cp -a /etc/config/dhcp "$BK" || { echo BACKUP_FAILED; exit 41; }
  echo "$BK" > "$MARK"
fi
echo "BACKUP=$(cat "$MARK")"
uci set dhcp.@dnsmasq[0].noresolv='1' || { echo UCI_SET_FAILED; exit 42; }
uci -q delete dhcp.@dnsmasq[0].server
uci add_list dhcp.@dnsmasq[0].server='127.0.0.1#` + strconv.Itoa(routerDnsPort) + `' || { echo UCI_SET_FAILED; exit 42; }
uci commit dhcp || { echo UCI_COMMIT_FAILED; exit 43; }
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || /etc/init.d/dnsmasq reload >/dev/null 2>&1
sleep 2
echo "###VERIFY"
grep -E '^(no-resolv|server=)' /var/etc/dnsmasq.conf.* 2>/dev/null || true
P=$(nslookup ` + routerDnsName + ` ` + routerDnsProbe + ` 2>/dev/null | sed -n 's/^Address:[ \t]*//p' | grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}$|^[0-9a-fA-F:]+$' | tr '\n' ' ')
echo "PROBE=$P"
if [ -n "${P:-}" ]; then echo DNS_TAKEOVER_DONE; else echo DNS_TAKEOVER_NO_ANSWER; fi`
}

// dnsReleaseScript 恢复原状：有备份就整份还原，没有就退回 noresolv=0
func dnsReleaseScript() string {
	return `set -u
MARK=` + routerDnsMark + `
if [ -s "$MARK" ]; then
  BK=$(cat "$MARK" 2>/dev/null)
  if [ -n "${BK:-}" ] && [ -f "$BK" ]; then
    cp -a "$BK" /etc/config/dhcp || { echo RESTORE_FAILED; exit 44; }
    rm -f "$MARK"
    echo "RESTORED_FROM=$BK"
  fi
fi
if [ -f ` + routerDnsMark + ` ]; then
  uci set dhcp.@dnsmasq[0].noresolv='0'
  uci -q delete dhcp.@dnsmasq[0].server
  uci commit dhcp || { echo UCI_COMMIT_FAILED; exit 43; }
fi
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || /etc/init.d/dnsmasq reload >/dev/null 2>&1
sleep 2
echo "PROBE=$(nslookup ` + routerDnsName + ` ` + routerDnsProbe + ` 2>/dev/null | sed -n 's/^Address:[ \t]*//p' | grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}$|^[0-9a-fA-F:]+$' | tr '\n' ' ')"
echo DNS_RELEASE_DONE`
}

// ---- 解析（纯函数）----

var googleRanges = []string{
	"142.250.0.0/15", "142.251.0.0/16", "74.125.0.0/16", "172.217.0.0/16",
	"216.58.0.0/16", "216.239.32.0/19", "64.233.160.0/19", "108.177.0.0/17",
}

// classifyGoogleProbe 判断解析结果像不像"真 Google"
//
//	ok       = 命中 Google 网段
//	poisoned = 有地址但全在别的网段（实测投毒常返 Facebook/Twitter 的 IP）
//	nodata   = 没有地址
func classifyGoogleProbe(ips []string) string {
	if len(ips) == 0 {
		return "nodata"
	}
	for _, s := range ips {
		ip, err := netip.ParseAddr(strings.TrimSpace(s))
		if err != nil {
			continue
		}
		for _, c := range googleRanges {
			p, err := netip.ParsePrefix(c)
			if err == nil && p.Contains(ip) {
				return "ok"
			}
		}
	}
	return "poisoned"
}

// parseDnsStatus 解析 dnsStatusScript 的输出
func parseDnsStatus(host, name, out string) dnsStatus {
	st := dnsStatus{Host: host, Name: name, Verdict: "nodata"}
	section := ""
	for _, raw := range strings.Split(out, "\n") {
		line := strings.TrimRight(cleanANSI(raw), "\r")
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "###") {
			section = strings.TrimPrefix(t, "###")
			continue
		}
		switch section {
		case "UCI":
			switch {
			case strings.Contains(t, ".noresolv="):
				if v, ok := uciValue(t); ok {
					st.NoResolv = v
				}
			case strings.Contains(t, ".server="):
				if v, ok := uciValue(t); ok {
					st.Servers = append(st.Servers, v)
				}
			}
		case "EFFECTIVE":
			if strings.HasPrefix(t, "FILE=") {
				st.EffectiveFile = strings.TrimPrefix(t, "FILE=")
				continue
			}
			if t != "" {
				st.Effective = append(st.Effective, t)
			}
		case "SB":
			st.SingboxDNS = t == "SB=1"
		case "REDIRECT":
			if strings.HasPrefix(t, "REDIRECT=") {
				if n, err := strconv.Atoi(strings.TrimPrefix(t, "REDIRECT=")); err == nil {
					st.RedirectRules = n
				}
			}
		case "PROBE":
			if strings.HasPrefix(t, "PROBE=") {
				for _, ip := range strings.Fields(strings.TrimPrefix(t, "PROBE=")) {
					st.ProbeLocal = append(st.ProbeLocal, ip)
				}
			}
		case "MARK":
			if strings.HasPrefix(t, "BACKUP=") {
				st.Backup = strings.TrimPrefix(t, "BACKUP=")
			}
		}
	}
	if st.Servers == nil {
		st.Servers = []string{}
	}
	if st.Effective == nil {
		st.Effective = []string{}
	}
	if st.ProbeLocal == nil {
		st.ProbeLocal = []string{}
	}
	st.Verdict = classifyGoogleProbe(st.ProbeLocal)
	// 已接管 = noresolv 打开且上游含本机 sing-box 端口
	if st.NoResolv == "1" {
		for _, s := range st.Servers {
			if strings.Contains(s, "127.0.0.1#"+strconv.Itoa(routerDnsPort)) {
				st.TakenOver = true
				break
			}
		}
	}
	return st
}

// uciValue 从 `dhcp.@dnsmasq[0].server='127.0.0.1#5335'` 取引号内的值
func uciValue(line string) (string, bool) {
	i := strings.Index(line, "=")
	if i < 0 || i+1 >= len(line) {
		return "", false
	}
	return strings.Trim(line[i+1:], "'"), true
}

// ---- HTTP ----

// runDnsScript 在目标路由上跑一段脚本
func runDnsScript(host string, cred routerCred, script string) (string, error) {
	return sshExec(host, cred, script, nil, 90*time.Second)
}

// dnsStatusFor 采集一台路由的现状
func dnsStatusFor(host string, cred routerCred) (dnsStatus, error) {
	out, err := runDnsScript(host, cred, dnsStatusScript())
	if err != nil {
		return dnsStatus{Host: host}, fmt.Errorf("采集失败: %w %s", err, cleanLine(out))
	}
	return parseDnsStatus(host, cred.Name, out), nil
}

// handleRouterDnsStatus POST /router/dns/status {host}
func handleRouterDnsStatus(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	var req struct{ Host string }
	if !readJSON(w, r, &req) {
		return
	}
	cred, host, ok := requireRouter(w, r, req.Host)
	if !ok {
		return
	}
	st, err := dnsStatusFor(host, cred)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "status": st})
}

// handleRouterDnsTakeover POST /router/dns/takeover {host} —— 开启接管（失败自动回滚）
func handleRouterDnsTakeover(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	var req struct{ Host string }
	if !readJSON(w, r, &req) {
		return
	}
	cred, host, ok := requireRouter(w, r, req.Host)
	if !ok {
		return
	}
	// 前置检查：sing-box 没在本机 5335 提供 DNS 时，接管会让整网断解析 → 直接拒绝
	if pre, perr := dnsStatusFor(host, cred); perr == nil {
		if !pre.SingboxDNS {
			writeJSON(w, 400, map[string]any{
				"ok":     false,
				"host":   host,
				"error":  fmt.Sprintf("本机 %d 端口没有 sing-box 在提供 DNS（这台可能没有 dns-in 入站），接管会断网，已拒绝", routerDnsPort),
				"status": pre,
			})
			return
		}
	}
	t0 := time.Now()
	out, err := runDnsScript(host, cred, dnsTakeoverScript())
	resp := map[string]any{"ok": false, "host": host, "log": truncOut(cleanLine(out), 2000),
		"secs": time.Since(t0).Seconds()}
	if err != nil && !strings.Contains(out, "DNS_TAKEOVER_") {
		resp["error"] = "执行失败：" + err.Error()
		writeJSON(w, 502, resp)
		return
	}
	// 远端自检没拿到任何地址 → 说明 DNS 断了，立刻回滚，避免整网断解析
	if !strings.Contains(out, "DNS_TAKEOVER_DONE") {
		rbOut, rbErr := runDnsScript(host, cred, dnsReleaseScript())
		resp["error"] = "接管后 DNS 无应答，已自动回滚"
		resp["rollback"] = truncOut(cleanLine(rbOut), 800)
		if rbErr != nil {
			resp["error"] = "接管后 DNS 无应答，且回滚也失败，请人工检查：" + rbErr.Error()
		}
		log.Printf("DNS 接管失败并%s：%s", map[bool]string{true: "已回滚", false: "回滚失败"}[rbErr == nil], host)
		writeJSON(w, 502, resp)
		return
	}
	st, serr := dnsStatusFor(host, cred)
	if serr != nil {
		resp["warning"] = "接管已在远端生效，但状态刷新失败：" + serr.Error()
	}
	log.Printf("DNS 接管已开启：%s（%d 个地址，%.1fs）", host, len(st.ProbeLocal), resp["secs"].(float64))
	resp["ok"] = true
	resp["status"] = st
	writeJSON(w, 200, resp)
}

// handleRouterDnsRelease POST /router/dns/release {host} —— 恢复原状
func handleRouterDnsRelease(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	var req struct{ Host string }
	if !readJSON(w, r, &req) {
		return
	}
	cred, host, ok := requireRouter(w, r, req.Host)
	if !ok {
		return
	}
	out, err := runDnsScript(host, cred, dnsReleaseScript())
	resp := map[string]any{"ok": false, "host": host, "log": truncOut(cleanLine(out), 2000)}
	if !strings.Contains(out, "DNS_RELEASE_DONE") {
		resp["error"] = "恢复失败：" + strings.TrimSpace(errSuffix(err)+" "+cleanLine(out))
		writeJSON(w, 502, resp)
		return
	}
	st, serr := dnsStatusFor(host, cred)
	if serr != nil {
		resp["warning"] = "已恢复，但状态刷新失败：" + serr.Error()
	}
	log.Printf("DNS 接管已关闭：%s", host)
	resp["ok"] = true
	resp["status"] = st
	writeJSON(w, 200, resp)
}
