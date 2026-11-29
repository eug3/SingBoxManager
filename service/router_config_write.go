package main

// router_config_write.go — 只写盘、不重启的配置写入（2026-11-29）
//
// 用途：改「只影响下次启动」的字段，例如 selector 出站的 `default`。
// 这类改动重启 sing-box 纯属多余（还会断几秒网），所以单独给一个写入通道：
//   check（校验候选）→ 备份 → 原子替换 → 报 WRITTEN；**不重启、不做健康检查**。
// 运行态怎么立刻生效由调用方决定（「设置为默认」在前端随后调 clash 的 PUT /proxies
// 把该组成员切为当前出站，于是"立刻切过去 + 下次启动保持"两件事都成立）。

import (
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
)

// writeResult 只写盘的结果
type writeResult struct {
	Changed bool   `json:"changed"`
	Backup  string `json:"backup"`
	Sha     string `json:"sha"`
	Log     string `json:"log"`
}

// writeScript 构造「备份 → 安装候选 → 报 sha」的内联脚本（check 已在 Go 侧做过）。
func writeScript(tmp, newSha string) string {
	cfg := routerConfigPath()
	return `set -u
CFG=` + shq(cfg) + `
TMP=` + shq(tmp) + `
[ -f "$TMP" ] || { echo TMP_MISSING; exit 30; }
BK="$CFG.bak-$(date +%Y%m%d-%H%M%S)-before-write"
cp -p "$CFG" "$BK" || { echo BACKUP_FAILED; rm -f "$TMP"; exit 31; }
# 注意：OpenWrt/GL.iNet 固件没有 install（busybox 不带），必须用 cp+chmod+mv（与 applyScript 一致）
cp -p "$TMP" "$CFG.tmp" && chmod 644 "$CFG.tmp" && mv "$CFG.tmp" "$CFG" || { echo WRITE_FAILED; rm -f "$TMP"; exit 32; }
rm -f "$TMP"
GOT=$(sha256sum "$CFG" | cut -d' ' -f1)
if [ "$GOT" != ` + shq(newSha) + ` ]; then echo "SHA_MISMATCH got=$GOT"; exit 33; fi
echo "BACKUP=$BK"
echo "SHA=$GOT"
echo WRITTEN
`
}

// remoteWriteConfigNoRestart 校验并写盘，不重启服务。
func remoteWriteConfigNoRestart(host string, cred routerCred, content, expectSha string) (writeResult, error) {
	cur, err := remoteConfigSha(host, cred)
	if err != nil {
		return writeResult{}, fmt.Errorf("读取当前配置失败: %w", err)
	}
	newSha := sha256Hex(content)
	logLine := fmt.Sprintf("current_sha=%s\ncandidate_sha=%s\n", cur, newSha)
	if expectSha != "" && expectSha != cur {
		return writeResult{}, fmt.Errorf("STALE 配置已被他人修改（expected=%s current=%s），请刷新后重试", expectSha, cur)
	}
	if newSha == cur {
		return writeResult{Changed: false, Sha: cur, Log: logLine + "NO_CHANGE"}, nil
	}
	ok, out := remoteCheckConfig(host, cred, content)
	if !ok {
		return writeResult{}, fmt.Errorf("sing-box check 未通过：%s", cleanLine(out))
	}
	tmp := fmt.Sprintf("/tmp/vault-write-%d.json", time.Now().UnixNano())
	if err := remoteUpload(host, cred, tmp, []byte(content)); err != nil {
		return writeResult{}, err
	}
	scriptOut, serr := sshExec(host, cred, "sh -s", []byte(writeScript(tmp, newSha)), 90*time.Second)
	full := logLine + "check: " + cleanLine(out) + "\n" + scriptOut
	switch {
	case strings.Contains(scriptOut, "WRITTEN"):
		backup := ""
		for _, ln := range strings.Split(scriptOut, "\n") {
			if strings.HasPrefix(ln, "BACKUP=") {
				backup = strings.TrimPrefix(strings.TrimSpace(ln), "BACKUP=")
			}
		}
		return writeResult{Changed: true, Backup: backup, Sha: newSha, Log: full}, nil
	case serr != nil:
		return writeResult{}, fmt.Errorf("写入失败：%v %s", serr, cleanLine(full))
	default:
		return writeResult{}, fmt.Errorf("写入失败：%s", cleanLine(full))
	}
}

// handleRouterConfigWrite POST /router/config/write {host, config, expectSha}
// 只写盘不重启；返回 note 提醒调用方「运行态需另行切换」。
func handleRouterConfigWrite(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	var req routerOpReq
	if !readJSON(w, r, &req) {
		return
	}
	if strings.TrimSpace(req.Config) == "" {
		fail(w, 400, "config 为空")
		return
	}
	cred, host, ok := requireRouter(w, r, req.Host)
	if !ok {
		return
	}
	t0 := time.Now()
	res, err := remoteWriteConfigNoRestart(host, cred, req.Config, req.ExpectSha)
	if err != nil {
		code := 502
		switch {
		case strings.Contains(err.Error(), "STALE"):
			code = 409
		case strings.Contains(err.Error(), "check 未通过"):
			code = 422
		}
		log.Printf("router config write %s failed (%d): %s", host, code, err.Error())
		fail(w, code, err.Error())
		return
	}
	log.Printf("router config write %s changed=%v backup=%s", host, res.Changed, res.Backup)
	writeJSON(w, 200, map[string]any{
		"ok": true, "changed": res.Changed, "host": host, "backup": res.Backup,
		"sha": res.Sha, "log": res.Log, "ms": time.Since(t0).Milliseconds(),
		"note": "已写盘，未重启 sing-box（该字段在下次启动生效）；需要立刻生效请另行切换运行态",
	})
}
