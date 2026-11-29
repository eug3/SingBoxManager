package main

// vps_version.go — 远程 VPS 的 sing-box 版本管理、升级/回滚编排与后台自动更新调度器。
//
// 口径（2026-11-29）：
//   · 执行与分发：99 后台定时调度 + 99 本地版本缓存，不向 VPS 下发常驻脚本或 cron；
//   · 版本通道：按台配置 autoUpdate（默认关闭，需显式开启）与 updateChannel（prerelease | stable）；
//     自动更新仅在「发现更高版本」时触发，绝不自动降级；手动切换允许任意版本；
//   · 布局兼容：默认标准 masque 路径（/opt/sing-box-masque/sing-box + /etc/sing-box-masque/config.json + sing-box-masque），
//     支持探测自动识别非标准 systemd 布局，也允许按台自定义覆盖；
//   · 安全护栏：所有路径/服务名参数白名单校验并经 shq() 单引号转义；先 check 配置、原子 gzip 备份旧二进制，
//     systemctl restart 后连续健康检查（含陈旧进程与 crash-loop 防护），失败自动回滚。

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---- 布局与安全校验 ----

// vpsSingboxLayout 一台 VPS 上 sing-box 的二进制、配置与 systemd 单元名
type vpsSingboxLayout struct {
	BinPath     string `json:"binPath"`
	ConfigPath  string `json:"configPath"`
	ServiceName string `json:"serviceName"`
}

var (
	vpsSafePathRe = regexp.MustCompile(`^/[a-zA-Z0-9._/@+\-]+$`)
	vpsSafeUnitRe = regexp.MustCompile(`^[a-zA-Z0-9@_.:-]+$`)
)

func hasDotDotSegment(p string) bool {
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

// validateVpsLayout 校验自定义路径与 systemd 单元名（空串 = 使用默认布局，放行）
func validateVpsLayout(binPath, configPath, serviceName string) error {
	for _, item := range []struct {
		label, val string
	}{
		{"二进制路径", binPath},
		{"配置路径", configPath},
	} {
		if item.val == "" {
			continue
		}
		if !strings.HasPrefix(item.val, "/") || hasDotDotSegment(item.val) || !vpsSafePathRe.MatchString(item.val) {
			return fmt.Errorf("%s不合法（须为安全绝对路径，不能含空白或特殊符号）：%s", item.label, item.val)
		}
	}
	if serviceName != "" {
		unit := strings.TrimSuffix(serviceName, ".service")
		if unit == "" || !vpsSafeUnitRe.MatchString(unit) {
			return fmt.Errorf("systemd 服务名不合法：%s", serviceName)
		}
	}
	return nil
}

// resolveVpsLayout 把台账记录解析成实际使用的路径；三项全空时允许探测阶段自动识别非标准布局
func resolveVpsLayout(v vpsRec) (vpsSingboxLayout, bool) {
	bin := strings.TrimSpace(v.BinPath)
	cfg := strings.TrimSpace(v.ConfigPath)
	unit := strings.TrimSuffix(strings.TrimSpace(v.ServiceName), ".service")
	autoDetect := bin == "" && cfg == "" && unit == ""
	if bin == "" {
		bin = vpsRemoteBin
	}
	if cfg == "" {
		cfg = vpsRemoteDir + "/config.json"
	}
	if unit == "" {
		unit = vpsUnitName
	}
	return vpsSingboxLayout{BinPath: bin, ConfigPath: cfg, ServiceName: unit}, autoDetect
}

// ---- 版本解析与通道策略（纯函数）----

// parseSingboxVersion 从 `sing-box version` 输出里提取纯版本号（去掉前导 v；无有效版本返回 ""）
func parseSingboxVersion(raw string) string {
	cleaned := cleanANSI(strings.ReplaceAll(raw, "\r", ""))
	for _, line := range strings.Split(cleaned, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.EqualFold(line, "none") {
			return ""
		}
		f := strings.Fields(line)
		if len(f) >= 3 && f[0] == "sing-box" && f[1] == "version" {
			v := strings.TrimPrefix(f[2], "v")
			if v != "" && !strings.EqualFold(v, "none") {
				return v
			}
			return ""
		}
		if len(f) == 1 {
			v := strings.TrimPrefix(f[0], "v")
			if versionRe.MatchString(v) {
				return v
			}
		}
		return ""
	}
	return ""
}

// normalizeUpdateChannel 归一化更新通道（仅 prerelease | stable，默认 prerelease）
func normalizeUpdateChannel(ch string) string {
	if strings.EqualFold(strings.TrimSpace(ch), "stable") {
		return "stable"
	}
	return "prerelease"
}

// selectLatestRelease 从上游清单里按通道挑出版本号最高的一项
func selectLatestRelease(releases []releaseItem, channel string) (releaseItem, bool) {
	ch := normalizeUpdateChannel(channel)
	var best releaseItem
	found := false
	for _, r := range releases {
		if ch == "stable" && r.Prerelease {
			continue
		}
		if !found || compareVersion(r.Version, best.Version) > 0 {
			best = r
			found = true
		}
	}
	return best, found
}

// shouldAutoUpdate 判断是否需要自动升级：必须两方均为标准版本号且 latest > current（绝不自动降级）
func shouldAutoUpdate(currentVer, latestVer string) (bool, string) {
	cur := strings.TrimSpace(strings.TrimPrefix(currentVer, "v"))
	lat := strings.TrimSpace(strings.TrimPrefix(latestVer, "v"))
	if lat == "" || !versionRe.MatchString(lat) {
		return false, "未获取到有效的上游最新版本"
	}
	if cur == "" {
		return false, "未探测到当前运行版本，跳过自动更新"
	}
	if !versionRe.MatchString(cur) {
		return false, fmt.Sprintf("当前版本 %s 非标准版本号，跳过自动更新", cur)
	}
	cmp := compareVersion(lat, cur)
	if cmp > 0 {
		return true, fmt.Sprintf("发现新版本 %s（当前 %s）", lat, cur)
	}
	if cmp == 0 {
		return false, fmt.Sprintf("已是最新版本 %s", cur)
	}
	return false, fmt.Sprintf("当前版本 %s 高于所选通道最新 %s（不自动降级）", cur, lat)
}

// peekLatestVersions 非阻塞读取内存缓存里的预发布/正式版最新版本号
func peekLatestVersions() map[string]any {
	rels, warn := peekReleases()
	pre, _ := selectLatestRelease(rels, "prerelease")
	st, _ := selectLatestRelease(rels, "stable")
	return map[string]any{
		"prerelease": pre.Version,
		"stable":     st.Version,
		"warning":    warn,
	}
}

// ---- 远端探活 / 升级 / 回滚脚本（全 POSIX sh/awk/sed，参数经 shq() 转义）----

// vpsVersionProbeScript 构造只读探测脚本：架构、libc、权限、二进制/配置/服务、磁盘与备份情况
func vpsVersionProbeScript(layout vpsSingboxLayout, autoDetect bool) string {
	autoBlock := ""
	if autoDetect {
		autoBlock = `
if [ ! -x "$BIN" ] && command -v systemctl >/dev/null 2>&1; then
  CANDS="sing-box-masque sing-box"
  EXTRA=$(systemctl list-unit-files --type=service --no-legend '*sing-box*' 2>/dev/null | awk '{print $1}' | sed 's/\.service$//')
  for u in $CANDS $EXTRA; do
    [ -n "$u" ] || continue
    EX=$(systemctl show -p ExecStart --value "$u" 2>/dev/null || true)
    B=""
    if [ -n "$EX" ]; then
      B=$(printf '%s\n' "$EX" | awk '{
        for (i=1; i<=NF; i++) {
          if ($i ~ /^path=/) { v=$i; sub(/^path=/, "", v); sub(/;$/, "", v); print v; exit }
        }
      }')
      if [ -z "$B" ]; then
        B=$(printf '%s\n' "$EX" | awk '{
          for (i=1; i<=NF; i++) {
            v=$i; sub(/^argv\[\]=/, "", v); sub(/;$/, "", v)
            if (v ~ /^\// && v ~ /sing-box/) { print v; exit }
          }
        }')
      fi
    fi
    if [ -n "$B" ] && [ -x "$B" ]; then
      BIN="$B"
      UNIT="$u"
      DETECTED=1
      C=$(printf '%s\n' "$EX" | awk '{
        for (i=1; i<=NF; i++) {
          if (($i == "-c" || $i == "--config" || $i == "-C" || $i == "--config-directory") && i+1 <= NF) {
            v=$(i+1); sub(/;$/, "", v); sub(/^"/, "", v); sub(/"$/, "", v); print v; exit
          }
          if ($i ~ /^--config=/) { v=$i; sub(/^--config=/, "", v); sub(/;$/, "", v); print v; exit }
          if ($i ~ /^--config-directory=/) { v=$i; sub(/^--config-directory=/, "", v); sub(/;$/, "", v); print v; exit }
        }
      }')
      if [ -n "$C" ] && [ -e "$C" ]; then
        CFG="$C"
      fi
      break
    fi
  done
fi
if [ ! -x "$BIN" ]; then
  CMD_SB=$(command -v sing-box 2>/dev/null || true)
  for b in /opt/sing-box-masque/sing-box /usr/local/bin/sing-box /usr/bin/sing-box /opt/sing-box/sing-box "$CMD_SB"; do
    if [ -n "$b" ] && [ -x "$b" ]; then
      BIN="$b"
      DETECTED=1
      break
    fi
  done
  if [ "$DETECTED" = "1" ] && [ ! -e "$CFG" ]; then
    for c in /etc/sing-box-masque/config.json /etc/sing-box/config.json /usr/local/etc/sing-box/config.json /etc/sing-box/conf; do
      if [ -e "$c" ]; then
        CFG="$c"
        break
      fi
    done
  fi
fi`
	}

	return `set -u
BIN=` + shq(layout.BinPath) + `
CFG=` + shq(layout.ConfigPath) + `
UNIT=` + shq(layout.ServiceName) + `
DETECTED=0` + autoBlock + `
echo "ARCH=$(uname -m 2>/dev/null)"
if command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | head -1 | grep -qi musl; then
  echo "LIBC=musl"
elif ls /lib/ld-musl-* >/dev/null 2>&1; then
  echo "LIBC=musl"
else
  echo "LIBC=glibc"
fi
echo "ROOT=$(id -u 2>/dev/null)"
if command -v systemctl >/dev/null 2>&1; then echo "HAS_SYSTEMD=1"; else echo "HAS_SYSTEMD=0"; fi
echo "OS=$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || echo unknown)"
echo "BIN_PATH=$BIN"
echo "CONFIG_PATH=$CFG"
echo "SERVICE_NAME=$UNIT"
echo "DETECTED=$DETECTED"
if [ -x "$BIN" ]; then
  echo "BIN_EXISTS=1"
  echo "VERSION=$($BIN version 2>&1 | head -1)"
  echo "BIN_BYTES=$(wc -c < "$BIN" 2>/dev/null | tr -d ' ')"
  echo "FREE_KB=$(df -k "$(dirname "$BIN")" 2>/dev/null | tail -1 | awk '{print $4}')"
else
  echo "BIN_EXISTS=0"
  echo "VERSION=none"
  echo "BIN_BYTES=0"
  D=$(dirname "$BIN")
  while [ ! -d "$D" ] && [ "$D" != "/" ]; do D=$(dirname "$D"); done
  echo "FREE_KB=$(df -k "$D" 2>/dev/null | tail -1 | awk '{print $4}')"
fi
if [ -e "$CFG" ]; then echo "CONFIG_EXISTS=1"; else echo "CONFIG_EXISTS=0"; fi
if [ -s "$BIN.prev.gz" ]; then echo "HAS_BACKUP=1"; else echo "HAS_BACKUP=0"; fi
if [ -f "$BIN.prev.ver" ]; then echo "BACKUP_VER=$(head -1 "$BIN.prev.ver" 2>/dev/null)"; else echo "BACKUP_VER="; fi
if command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet "$UNIT" 2>/dev/null; then echo "SERVICE_ACTIVE=1"; else echo "SERVICE_ACTIVE=0"; fi
  echo "SERVICE_SUBSTATE=$(systemctl show -p SubState --value "$UNIT" 2>/dev/null || echo unknown)"
  echo "SERVICE_SINCE=$(systemctl show -p ActiveEnterTimestamp --value "$UNIT" 2>/dev/null || echo "")"
else
  echo "SERVICE_ACTIVE=0"
  echo "SERVICE_SUBSTATE=none"
  echo "SERVICE_SINCE="
fi
echo VER_PROBE_DONE`
}

// vpsHealthSnippet 内联健康检查：systemd running + MainPID 已更换 + 非陈旧进程 + 2s 稳定（防 crash-loop）
func vpsHealthSnippet() string {
	return `vps_health() {
  old_pid="$1"
  unit="$2"
  i=0
  while [ "$i" -lt 15 ]; do
    if systemctl is-active --quiet "$unit" 2>/dev/null; then
      sub=$(systemctl show -p SubState --value "$unit" 2>/dev/null || true)
      mpid=$(systemctl show -p MainPID --value "$unit" 2>/dev/null || true)
      if [ "$sub" = "running" ] && [ -n "$mpid" ] && [ "$mpid" != "0" ] && [ "$mpid" != "$old_pid" ]; then
        act=$(systemctl show -p ActiveEnterTimestampMonotonic --value "$unit" 2>/dev/null | cut -d. -f1)
        if [ -n "$act" ] && [ "$act" -gt 0 ] 2>/dev/null && [ -r /proc/uptime ]; then
          nowus=$(awk '{printf "%.0f", $1*1000000}' /proc/uptime)
          age=$(( (nowus - act) / 1000000 ))
          if [ "$age" -gt 180 ]; then
            echo "STALE_SERVICE=${age}s"
            return 1
          fi
        fi
        sleep 2
        sub2=$(systemctl show -p SubState --value "$unit" 2>/dev/null || true)
        mpid2=$(systemctl show -p MainPID --value "$unit" 2>/dev/null || true)
        if [ "$sub2" = "running" ] && [ "$mpid2" = "$mpid" ]; then
          return 0
        fi
      fi
    fi
    i=$((i+1))
    sleep 1
  done
  return 1
}`
}

// vpsCheckConfigSnippet 兼容单文件 (-c) 与配置目录 (-C) 的 sing-box check 片段
func vpsCheckConfigSnippet(binVar string) string {
	return `if [ -d "$CFG" ]; then
  if ! "` + binVar + `" check -C "$CFG" >"$CHECK_OUT" 2>&1; then
    echo CONFIG_CHECK_FAILED
    head -5 "$CHECK_OUT" 2>/dev/null
    rm -f "` + binVar + `" "$CHECK_OUT"
    exit 37
  fi
elif [ -f "$CFG" ]; then
  if ! "` + binVar + `" check -c "$CFG" >"$CHECK_OUT" 2>&1; then
    echo CONFIG_CHECK_FAILED
    head -5 "$CHECK_OUT" 2>/dev/null
    rm -f "` + binVar + `" "$CHECK_OUT"
    exit 37
  fi
else
  echo "CONFIG_MISSING=$CFG"
fi
rm -f "$CHECK_OUT"`
}

// vpsUpgradeScript 仅升级 sing-box 二进制，不改配置文件与证书；失败自动还原 .prev.gz 并重启
func vpsUpgradeScript(layout vpsSingboxLayout, targetVersion string, listenPort int) string {
	return vpsHealthSnippet() + `
set -u
BIN=` + shq(layout.BinPath) + `
CFG=` + shq(layout.ConfigPath) + `
UNIT=` + shq(layout.ServiceName) + `
WANT_VER=` + shq(targetVersion) + `
PORT=` + strconv.Itoa(listenPort) + `
NEW="$BIN.new"
PREV="$BIN.prev.gz"
PREV_VER="$BIN.prev.ver"
CHECK_OUT=$(mktemp /tmp/sb-vps-check.XXXXXX 2>/dev/null || echo /tmp/sb-vps-check.out)

[ "$(id -u 2>/dev/null)" = "0" ] || { echo NOT_ROOT; rm -f "$NEW" "$CHECK_OUT"; exit 22; }
command -v systemctl >/dev/null 2>&1 || { echo NO_SYSTEMD; rm -f "$NEW" "$CHECK_OUT"; exit 21; }
systemctl cat "$UNIT" >/dev/null 2>&1 || { echo UNIT_NOT_FOUND; rm -f "$NEW" "$CHECK_OUT"; exit 30; }
[ -s "$NEW" ] || { echo MISSING_NEW; rm -f "$CHECK_OUT"; exit 31; }
chmod 755 "$NEW" 2>/dev/null || { echo CHMOD_FAILED; rm -f "$NEW" "$CHECK_OUT"; exit 32; }

echo STAGE=verify
OUT=$("$NEW" version 2>&1) || { echo VERIFY_FAILED; echo "$OUT" | head -5; rm -f "$NEW" "$CHECK_OUT"; exit 33; }
case "$OUT" in
  *"$WANT_VER"*) : ;;
  *) echo VERSION_MISMATCH; echo "$OUT" | head -5; rm -f "$NEW" "$CHECK_OUT"; exit 34 ;;
esac

echo STAGE=check
` + vpsCheckConfigSnippet("$NEW") + `

HAD_OLD=0
if [ -f "$BIN" ]; then
  HAD_OLD=1
  echo STAGE=backup
  OLD_VER=$("$BIN" version 2>/dev/null | head -1 || true)
  gzip -c "$BIN" > "$PREV.tmp" 2>/dev/null && mv -f "$PREV.tmp" "$PREV" || {
    echo BACKUP_FAILED; rm -f "$NEW" "$PREV.tmp"; exit 35
  }
  printf '%s\n' "$OLD_VER" > "$PREV_VER" 2>/dev/null || true
  echo "BACKUP=$PREV"
fi

echo STAGE=install
mv -f "$NEW" "$BIN" 2>/dev/null || { echo INSTALL_FAILED; rm -f "$NEW"; exit 36; }
chmod 755 "$BIN" 2>/dev/null || { echo CHMOD_FAILED; exit 32; }
echo INSTALLED

OLD_PID=$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null || echo 0)
T0=$(date +%s)
echo STAGE=restart
systemctl restart "$UNIT" >/dev/null 2>&1 || echo "RESTART_RC=$?"
echo STAGE=health
if vps_health "$OLD_PID" "$UNIT"; then
  echo "NEW_VERSION=$("$BIN" version 2>/dev/null | head -1)"
  echo "downtime_s=$(( $(date +%s) - T0 ))"
  if [ "$PORT" -gt 0 ] 2>/dev/null && command -v ss >/dev/null 2>&1; then
    if ss -lunH 2>/dev/null | awk '{print $4}' | grep -q ":$PORT\$"; then
      echo "LISTEN_OK=$PORT/udp"
    else
      echo "LISTEN_INFO=$PORT/udp_not_detected"
    fi
  fi
  echo UPGRADED
  exit 0
fi

echo UNHEALTHY_ROLLBACK
echo STAGE=rollback
systemctl status "$UNIT" --no-pager -n 5 2>&1 | tail -6 || true
if [ "$HAD_OLD" = "1" ] && [ -s "$PREV" ]; then
  if gzip -dc "$PREV" > "$BIN.rb" 2>/dev/null && chmod 755 "$BIN.rb" && mv -f "$BIN.rb" "$BIN"; then
    OLD_PID=$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null || echo 0)
    systemctl restart "$UNIT" >/dev/null 2>&1 || true
    if vps_health "$OLD_PID" "$UNIT"; then
      echo ROLLBACK_OK
    else
      echo ROLLBACK_FAILED
    fi
    exit 38
  fi
  rm -f "$BIN.rb"
  echo ROLLBACK_RESTORE_FAILED
  exit 39
fi
echo ROLLBACK_NO_BACKUP
exit 38
`
}

// vpsRollbackScript 从远端 .prev.gz 备份回滚二进制并验证配置/健康；失败时恢复当前二进制
func vpsRollbackScript(layout vpsSingboxLayout, listenPort int) string {
	return vpsHealthSnippet() + `
set -u
BIN=` + shq(layout.BinPath) + `
CFG=` + shq(layout.ConfigPath) + `
UNIT=` + shq(layout.ServiceName) + `
PORT=` + strconv.Itoa(listenPort) + `
PREV="$BIN.prev.gz"
RB="$BIN.rb"
CUR_TMP="$BIN.cur.tmp"
CHECK_OUT=$(mktemp /tmp/sb-vps-rb-check.XXXXXX 2>/dev/null || echo /tmp/sb-vps-rb-check.out)

[ "$(id -u 2>/dev/null)" = "0" ] || { echo NOT_ROOT; rm -f "$CHECK_OUT"; exit 22; }
command -v systemctl >/dev/null 2>&1 || { echo NO_SYSTEMD; rm -f "$CHECK_OUT"; exit 21; }
systemctl cat "$UNIT" >/dev/null 2>&1 || { echo UNIT_NOT_FOUND; rm -f "$CHECK_OUT"; exit 30; }
[ -s "$PREV" ] || { echo NO_BACKUP; rm -f "$CHECK_OUT"; exit 31; }

echo STAGE=decompress
gzip -dc "$PREV" > "$RB" 2>/dev/null || { echo RESTORE_DECOMPRESS_FAILED; rm -f "$RB" "$CHECK_OUT"; exit 35; }
chmod 755 "$RB" 2>/dev/null || { echo CHMOD_FAILED; rm -f "$RB" "$CHECK_OUT"; exit 32; }
echo STAGE=verify
OUT=$("$RB" version 2>&1) || { echo VERIFY_FAILED; echo "$OUT" | head -5; rm -f "$RB" "$CHECK_OUT"; exit 33; }

echo STAGE=check
` + vpsCheckConfigSnippet("$RB") + `

HAD_CUR=0
if [ -f "$BIN" ]; then
  HAD_CUR=1
  cp -p "$BIN" "$CUR_TMP" 2>/dev/null || { echo BACKUP_FAILED; rm -f "$RB" "$CUR_TMP"; exit 35; }
fi

echo STAGE=install
mv -f "$RB" "$BIN" 2>/dev/null || { echo INSTALL_FAILED; rm -f "$RB" "$CUR_TMP"; exit 36; }
chmod 755 "$BIN" 2>/dev/null || { echo CHMOD_FAILED; rm -f "$CUR_TMP"; exit 32; }

OLD_PID=$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null || echo 0)
T0=$(date +%s)
echo STAGE=restart
systemctl restart "$UNIT" >/dev/null 2>&1 || echo "RESTART_RC=$?"
echo STAGE=health
if vps_health "$OLD_PID" "$UNIT"; then
  rm -f "$CUR_TMP"
  echo "NEW_VERSION=$("$BIN" version 2>/dev/null | head -1)"
  echo "downtime_s=$(( $(date +%s) - T0 ))"
  if [ "$PORT" -gt 0 ] 2>/dev/null && command -v ss >/dev/null 2>&1; then
    if ss -lunH 2>/dev/null | awk '{print $4}' | grep -q ":$PORT\$"; then
      echo "LISTEN_OK=$PORT/udp"
    else
      echo "LISTEN_INFO=$PORT/udp_not_detected"
    fi
  fi
  echo ROLLED_BACK
  exit 0
fi

echo ROLLBACK_UNHEALTHY
echo STAGE=rollback
systemctl status "$UNIT" --no-pager -n 5 2>&1 | tail -6 || true
if [ "$HAD_CUR" = "1" ] && [ -f "$CUR_TMP" ]; then
  if mv -f "$CUR_TMP" "$BIN" 2>/dev/null; then
    OLD_PID=$(systemctl show -p MainPID --value "$UNIT" 2>/dev/null || echo 0)
    systemctl restart "$UNIT" >/dev/null 2>&1 || true
    if vps_health "$OLD_PID" "$UNIT"; then
      echo ROLLBACK_REVERTED
    else
      echo ROLLBACK_FAILED
    fi
    exit 38
  fi
fi
echo ROLLBACK_FAILED
exit 38
`
}

// ---- 探测结构与解析 ----

// vpsVersionInfo 一台 VPS 的 sing-box 版本、布局与磁盘/备份状态
type vpsVersionInfo struct {
	Host            string `json:"host"`
	Name            string `json:"name"`
	Arch            string `json:"arch"`
	Libc            string `json:"libc"`
	Root            bool   `json:"root"`
	HasSystemd      bool   `json:"hasSystemd"`
	OS              string `json:"os"`
	BinPath         string `json:"binPath"`
	ConfigPath      string `json:"configPath"`
	ServiceName     string `json:"serviceName"`
	Detected        bool   `json:"detected"`
	BinExists       bool   `json:"binExists"`
	ConfigExists    bool   `json:"configExists"`
	Version         string `json:"version"`
	BinMB           int64  `json:"binMB"`
	FreeMB          int64  `json:"freeMB"`
	HasBackup       bool   `json:"hasBackup"`
	BackupVer       string `json:"backupVer"`
	ServiceActive   bool   `json:"serviceActive"`
	ServiceSubState string `json:"serviceSubState"`
	ServiceSince    string `json:"serviceSince"`
	ProbedAt        string `json:"probedAt"`
	Error           string `json:"error"`
}

func parseVpsVersionProbe(rec vpsRec, layout vpsSingboxLayout, out string, sshErr error) vpsVersionInfo {
	info := vpsVersionInfo{
		Host:        rec.Host,
		Name:        rec.Name,
		BinPath:     layout.BinPath,
		ConfigPath:  layout.ConfigPath,
		ServiceName: layout.ServiceName,
		ProbedAt:    time.Now().UTC().Format(time.RFC3339),
	}
	for _, line := range strings.Split(strings.ReplaceAll(out, "\r", ""), "\n") {
		line = strings.TrimSpace(cleanANSI(line))
		switch {
		case strings.HasPrefix(line, "ARCH="):
			info.Arch = unameArch(strings.TrimPrefix(line, "ARCH="))
		case strings.HasPrefix(line, "LIBC="):
			info.Libc = strings.TrimPrefix(line, "LIBC=")
		case strings.HasPrefix(line, "ROOT="):
			info.Root = strings.TrimPrefix(line, "ROOT=") == "0"
		case strings.HasPrefix(line, "HAS_SYSTEMD="):
			info.HasSystemd = strings.TrimPrefix(line, "HAS_SYSTEMD=") == "1"
		case strings.HasPrefix(line, "OS="):
			info.OS = strings.TrimPrefix(line, "OS=")
		case strings.HasPrefix(line, "BIN_PATH="):
			if v := strings.TrimPrefix(line, "BIN_PATH="); v != "" {
				info.BinPath = v
			}
		case strings.HasPrefix(line, "CONFIG_PATH="):
			if v := strings.TrimPrefix(line, "CONFIG_PATH="); v != "" {
				info.ConfigPath = v
			}
		case strings.HasPrefix(line, "SERVICE_NAME="):
			if v := strings.TrimPrefix(line, "SERVICE_NAME="); v != "" {
				info.ServiceName = strings.TrimSuffix(v, ".service")
			}
		case strings.HasPrefix(line, "DETECTED="):
			info.Detected = strings.TrimPrefix(line, "DETECTED=") == "1"
		case strings.HasPrefix(line, "BIN_EXISTS="):
			info.BinExists = strings.TrimPrefix(line, "BIN_EXISTS=") == "1"
		case strings.HasPrefix(line, "CONFIG_EXISTS="):
			info.ConfigExists = strings.TrimPrefix(line, "CONFIG_EXISTS=") == "1"
		case strings.HasPrefix(line, "VERSION="):
			info.Version = parseSingboxVersion(strings.TrimPrefix(line, "VERSION="))
		case strings.HasPrefix(line, "BIN_BYTES="):
			if n := parseIntPrefix(strings.TrimPrefix(line, "BIN_BYTES=")); n > 0 {
				info.BinMB = n / (1 << 20)
			}
		case strings.HasPrefix(line, "FREE_KB="):
			if n := parseIntPrefix(strings.TrimPrefix(line, "FREE_KB=")); n > 0 {
				info.FreeMB = n / 1024
			}
		case strings.HasPrefix(line, "HAS_BACKUP="):
			info.HasBackup = strings.TrimPrefix(line, "HAS_BACKUP=") == "1"
		case strings.HasPrefix(line, "BACKUP_VER="):
			info.BackupVer = parseSingboxVersion(strings.TrimPrefix(line, "BACKUP_VER="))
		case strings.HasPrefix(line, "SERVICE_ACTIVE="):
			info.ServiceActive = strings.TrimPrefix(line, "SERVICE_ACTIVE=") == "1"
		case strings.HasPrefix(line, "SERVICE_SUBSTATE="):
			info.ServiceSubState = strings.TrimPrefix(line, "SERVICE_SUBSTATE=")
		case strings.HasPrefix(line, "SERVICE_SINCE="):
			info.ServiceSince = strings.TrimPrefix(line, "SERVICE_SINCE=")
		}
	}
	if info.Arch == "" {
		if sshErr != nil {
			info.Error = cleanLine(sshErr.Error() + " " + out)
		} else {
			info.Error = "探测失败（拿不到系统架构）：" + cleanLine(out)
		}
	} else if !info.BinExists {
		info.Error = "未找到 sing-box 二进制（" + info.BinPath + "）"
	} else if info.Version == "" {
		info.Error = "无法解析 sing-box 版本（" + info.BinPath + "）"
	}
	return info
}

// probeVpsVersion 只读探测一台 VPS 的 sing-box 版本与环境
func probeVpsVersion(rec vpsRec) vpsVersionInfo {
	if strings.TrimSpace(rec.Password) == "" {
		return vpsVersionInfo{
			Host:     rec.Host,
			Name:     rec.Name,
			ProbedAt: time.Now().UTC().Format(time.RFC3339),
			Error:    "未配置 SSH 连接通道（未验证），请先填写 SSH 凭据并验证",
		}
	}
	layout, autoDetect := resolveVpsLayout(rec)
	out, err := sshExec(rec.Host, vpsCred(rec), vpsVersionProbeScript(layout, autoDetect), nil, 30*time.Second)
	return parseVpsVersionProbe(rec, layout, out, err)
}

// ---- 包选择 / 升级 / 回滚编排 ----

var vpsHostLocks sync.Map // host → *sync.Mutex

func vpsLockFor(host string) *sync.Mutex {
	m, _ := vpsHostLocks.LoadOrStore(host, &sync.Mutex{})
	return m.(*sync.Mutex)
}

// ensureVpsPackage 按 arch/libc 从 99 缓存取或自动下载匹配包
func ensureVpsPackage(version, arch, libc string) (cachedVersion, bool, float64, error) {
	return ensureVpsPackageProgress(version, arch, libc, nil)
}

func ensureVpsPackageProgress(version, arch, libc string, onProgress downloadProgressFn) (cachedVersion, bool, float64, error) {
	arch = unameArch(arch)
	if libc == "musl" {
		res, _, err := ensureVersionCachedProgress(version, arch, "musl", false, onProgress)
		return res.Item, res.Cached, res.Secs, err
	}
	if pkg, ok := pickCachedBinary(arch, "glibc", version); ok && pkg.Version == version {
		return pkg, true, 0, nil
	}
	res, _, err := ensureVersionCachedProgress(version, arch, "", false, onProgress)
	return res.Item, res.Cached, res.Secs, err
}

// vpsUpgradeFailReason 把远端升级/回滚脚本文案转为人话
func vpsUpgradeFailReason(out string) string {
	switch {
	case strings.Contains(out, "ROLLBACK_RESTORE_FAILED"):
		return "升级失败，且从备份还原旧二进制也失败（请立即登录 VPS 检查）"
	case strings.Contains(out, "ROLLBACK_FAILED"):
		return "操作失败且回滚后服务仍未健康（请立即登录 VPS 检查）"
	case strings.Contains(out, "ROLLBACK_OK"):
		return "新版本启动不健康，已自动回滚到旧版本并重启"
	case strings.Contains(out, "ROLLBACK_REVERTED"):
		return "回滚版本启动不健康，已自动切回原运行版本"
	case strings.Contains(out, "NOT_ROOT"):
		return "SSH 用户不是 root，无法替换系统目录与重启 systemd"
	case strings.Contains(out, "NO_SYSTEMD"):
		return "目标主机没有 systemd"
	case strings.Contains(out, "UNIT_NOT_FOUND"):
		return "未找到对应的 systemd 服务单元（请检查或填写自定义服务名）"
	case strings.Contains(out, "NO_BACKUP"):
		return "远端没有可用的 .prev.gz 备份文件"
	case strings.Contains(out, "MISSING_NEW"):
		return "远端临时新二进制文件缺失（可能被清理）"
	case strings.Contains(out, "CHMOD_FAILED"):
		return "设置二进制可执行权限失败"
	case strings.Contains(out, "VERIFY_FAILED"):
		return "二进制校验失败（架构或 libc 不匹配）"
	case strings.Contains(out, "VERSION_MISMATCH"):
		return "新二进制版本号与目标不一致"
	case strings.Contains(out, "CONFIG_CHECK_FAILED"):
		return "sing-box check 未通过（已拒绝替换，远端保持原样）"
	case strings.Contains(out, "BACKUP_FAILED"), strings.Contains(out, "RESTORE_DECOMPRESS_FAILED"):
		return "备份或解压旧二进制失败（磁盘空间不足？）"
	case strings.Contains(out, "INSTALL_FAILED"):
		return "原子替换二进制失败"
	case strings.Contains(out, "STALE_SERVICE"):
		return "systemd 重启后进程启动时间未更新（旧进程残留）"
	default:
		return "操作失败"
	}
}

func probeAfterUpdate(rec vpsRec, layout vpsSingboxLayout) vpsVersionInfo {
	out, err := sshExec(rec.Host, vpsCred(rec), vpsVersionProbeScript(layout, false), nil, 30*time.Second)
	return parseVpsVersionProbe(rec, layout, out, err)
}

func saveProbedLayout(rec *vpsRec, info vpsVersionInfo) {
	if info.Arch != "" {
		rec.SshVerified = true
	}
	if info.Error != "" {
		return
	}
	if rec.BinPath == "" && rec.ConfigPath == "" && rec.ServiceName == "" && info.Detected {
		rec.BinPath = info.BinPath
		rec.ConfigPath = info.ConfigPath
		rec.ServiceName = info.ServiceName
	}
	if info.Arch != "" {
		rec.Arch = info.Arch
	}
	if info.Libc != "" {
		rec.Libc = info.Libc
	}
	if info.Version != "" {
		rec.InstalledVersion = info.Version
		if rec.Version == "" {
			rec.Version = info.Version
		}
	}
	rec.HasBackup = info.HasBackup
	rec.LastCheckAt = info.ProbedAt
}

// performVpsUpgrade 执行单台 VPS 的 sing-box 升级/切换（串行锁 + 自动补包 + 校验 + 备份 + 原子替换 + 回滚）
func performVpsUpgrade(rec vpsRec, targetVersion, trigger string) (map[string]any, int) {
	targetVersion = strings.TrimSpace(strings.TrimPrefix(targetVersion, "v"))
	if !versionRe.MatchString(targetVersion) {
		return map[string]any{"ok": false, "host": rec.Host, "error": "版本号不合法：" + targetVersion}, 400
	}
	mu := vpsLockFor(rec.Host)
	if !mu.TryLock() {
		return map[string]any{"ok": false, "host": rec.Host, "error": "这台 VPS 正在执行版本操作，请稍候"}, 409
	}
	defer mu.Unlock()

	// 锁内重新读一次台账，确保拿到最新凭据/布局
	if latestRec, ok := getVps(rec.Host); ok {
		rec = latestRec
	}
	if strings.TrimSpace(rec.Password) == "" {
		return map[string]any{"ok": false, "host": rec.Host, "error": "该 VPS 尚未配置 SSH 连接通道（未验证），请先填写 SSH 凭据并验证"}, 400
	}

	t0 := time.Now()
	now := time.Now().UTC().Format(time.RFC3339)
	resp := map[string]any{"ok": false, "host": rec.Host, "version": targetVersion}
	tr := startVpsOpProgress(rec.Host, rec.Name, "upgrade", trigger, rec.InstalledVersion, targetVersion)
	defer tr.finish("failed", "操作异常中断", "操作异常中断")

	// ① 探测现状与布局
	tr.activateStep("probe", "正在连接 VPS 并探测架构、版本与磁盘空间…", 3)
	info := probeVpsVersion(rec)
	if info.Arch == "" {
		msg := info.Error
		tr.failStep("probe", msg)
		tr.finish("failed", msg, msg)
		rec.LastCheckAt, rec.LastUpdateAt = now, now
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: rec.InstalledVersion, ToVersion: targetVersion,
			Status: "failed", Message: msg, Secs: time.Since(t0).Seconds(), Ts: now,
		})
		resp["error"] = msg
		return resp, 502
	}
	if !info.Root {
		msg := "SSH 用户不是 root，无法升级"
		tr.failStep("probe", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 400
	}
	if !info.HasSystemd {
		msg := "目标没有 systemd，无法托管重启"
		tr.failStep("probe", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 400
	}
	saveProbedLayout(&rec, info)
	layout := vpsSingboxLayout{BinPath: info.BinPath, ConfigPath: info.ConfigPath, ServiceName: info.ServiceName}
	beforeVer := info.Version
	resp["before"] = beforeVer
	resp["arch"] = info.Arch
	resp["libc"] = info.Libc
	tr.setFromVersion(beforeVer)
	tr.completeStep("probe", fmt.Sprintf("%s/%s · 当前 %s · 可用 %d MB", info.Arch, info.Libc, beforeVer, info.FreeMB), 8)

	// ② 确保 99 缓存有对应架构/libc 包（缺则自动下载）
	tr.activateStep("package", "正在检查 99 本地版本缓存…", 10)
	pkg, hitCache, dlSecs, dlErr := ensureVpsPackageProgress(targetVersion, info.Arch, info.Libc, func(phase, src string, done, total int64, bps float64) {
		switch phase {
		case "downloading":
			tr.updateTransfer("package", "download", done, total, bps,
				fmt.Sprintf("从 %s 下载：%s", src, formatTransferDetail(done, total, bps)), 10, 13)
		case "verifying":
			tr.updateStepDetail("package", "正在校验安装包 sha256…", 23)
		}
	})
	if dlErr != nil {
		msg := "准备安装包失败：" + dlErr.Error()
		tr.failStep("package", msg)
		tr.finish("failed", msg, msg)
		rec.LastCheckAt, rec.LastUpdateAt = now, now
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "failed", Message: msg, Secs: time.Since(t0).Seconds(), Ts: now,
		})
		resp["error"] = msg
		return resp, 502
	}

	archive := versionCachePath(pkg.Version, pkg.Arch, pkg.Variant)
	tmpDir, err := os.MkdirTemp("", "vps-upg-")
	if err != nil {
		msg := "建临时目录失败：" + err.Error()
		tr.failStep("package", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 500
	}
	defer os.RemoveAll(tmpDir)
	tr.updateStepDetail("package", "正在解包提取 sing-box 二进制…", 24)
	localBin := filepath.Join(tmpDir, "sing-box")
	size, err := extractBinaryFromTarGz(archive, localBin)
	if err != nil {
		msg := "解包失败：" + err.Error()
		tr.failStep("package", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 500
	}
	sizeMB := size / (1 << 20)
	needMB := sizeMB + size*40/100/(1<<20) + 8
	if info.FreeMB > 0 && info.FreeMB < needMB {
		msg := fmt.Sprintf("VPS 磁盘空间不足：可用 %d MB，升级约需 %d MB", info.FreeMB, needMB)
		tr.failStep("package", msg)
		tr.finish("failed", msg, msg)
		rec.LastCheckAt, rec.LastUpdateAt = now, now
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "failed", Message: msg, Secs: time.Since(t0).Seconds(), Ts: now,
		})
		resp["error"] = msg
		return resp, 507
	}
	if hitCache {
		tr.completeStep("package", fmt.Sprintf("命中 99 缓存（%.1f MB，免下载）", float64(size)/(1<<20)), 25)
	} else {
		tr.completeStep("package", fmt.Sprintf("已下载并解包 %.1f MB（%.1fs）", float64(size)/(1<<20), dlSecs), 25)
	}

	// ③ 上传新二进制到 <bin>.new 并核对字节数
	newBin := layout.BinPath + ".new"
	cleanRemoteNew := func() {
		_, _ = sshExec(rec.Host, vpsCred(rec), "rm -f "+shq(newBin), nil, 15*time.Second)
	}
	tUp := time.Now()
	tr.activateStep("upload", fmt.Sprintf("正在上传 %.1f MB 到 %s…", float64(size)/(1<<20), newBin), 26)
	if upErr := sshUploadFileProgress(rec.Host, vpsCred(rec), newBin, "022", localBin, 15*time.Minute, func(done, total int64, bps float64) {
		tr.updateTransfer("upload", "upload", done, total, bps,
			"正在上传二进制："+formatTransferDetail(done, total, bps), 26, 52)
	}); upErr != nil {
		cleanRemoteNew()
		msg := "上传新二进制失败：" + cleanLine(upErr.Error())
		tr.failStep("upload", msg)
		tr.finish("failed", msg, msg)
		rec.LastCheckAt, rec.LastUpdateAt = now, now
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "failed", Message: msg, Secs: time.Since(t0).Seconds(), Ts: now,
		})
		resp["error"] = msg
		return resp, 502
	}
	uploadSecs := time.Since(tUp).Seconds()
	tr.updateStepDetail("upload", "正在核对远端文件字节数…", 79)
	if chk, chkErr := sshExec(rec.Host, vpsCred(rec), "ls -l "+shq(newBin)+" 2>&1; echo RC=$?", nil, 20*time.Second); chkErr != nil || !uploadBytesMatch(chk, size) {
		cleanRemoteNew()
		msg := fmt.Sprintf("上传后字节校验失败（本地 %d 字节）：%s", size, cleanLine(chk+" "+fmt.Sprint(chkErr)))
		tr.failStep("upload", msg)
		tr.finish("failed", msg, msg)
		rec.LastCheckAt, rec.LastUpdateAt = now, now
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "failed", Message: msg, Log: chk, Secs: time.Since(t0).Seconds(), Ts: now,
		})
		resp["error"] = msg
		return resp, 502
	}
	tr.completeStep("upload", fmt.Sprintf("已上传 %.1f MB（%.1fs，校验一致）", float64(size)/(1<<20), uploadSecs), 80)

	// ④ 上传并执行升级脚本
	tr.activateStep("apply", "正在上传并执行远端升级脚本…", 81)
	checkPort := 0
	if layout.ServiceName == vpsUnitName && rec.ListenPort > 0 {
		checkPort = rec.ListenPort
	}
	script := vpsUpgradeScript(layout, targetVersion, checkPort)
	scriptPath := fmt.Sprintf("/tmp/vault-vps-upgrade-%d.sh", time.Now().UnixNano())
	if upOut, upErr := sshExec(rec.Host, vpsCred(rec), "umask 077; cat > "+shq(scriptPath), []byte(script), 30*time.Second); upErr != nil {
		cleanRemoteNew()
		msg := "上传升级脚本失败：" + cleanLine(upErr.Error()+" "+upOut)
		tr.failStep("apply", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 502
	}
	out, scriptErr := sshExecOnLine(rec.Host, vpsCred(rec), "sh "+shq(scriptPath)+"; rc=$?; echo SCRIPT_RC=$rc; exit $rc", nil, 4*time.Minute, tr.handleScriptLine)
	if strings.Contains(out, "SCRIPT_RC=0") {
		_, _ = sshExec(rec.Host, vpsCred(rec), "rm -f "+shq(scriptPath), nil, 10*time.Second)
	}

	if strings.Contains(out, "UPGRADED") && scriptErr == nil {
		tr.completeStep("apply", "配置校验通过，已备份并重启服务", 95)
		tr.activateStep("verify", "正在回读确认新版本与服务运行状态…", 97)
	} else {
		tr.failStep("apply", vpsUpgradeFailReason(out))
		tr.activateStep("verify", "正在回读确认远端当前状态…", 96)
	}

	cleanOut := strings.TrimSpace(truncOut(cleanANSI(out), 4000))
	secs := time.Since(t0).Seconds()
	after := probeAfterUpdate(rec, layout)
	if after.Version != "" {
		rec.InstalledVersion = after.Version
	}
	rec.HasBackup = after.HasBackup
	if after.Arch != "" {
		rec.Arch = after.Arch
	}
	if after.Libc != "" {
		rec.Libc = after.Libc
	}
	finishAt := time.Now().UTC().Format(time.RFC3339)
	rec.LastCheckAt = finishAt
	rec.LastUpdateAt = finishAt
	rec.LastLog = cleanOut
	rec.UpdatedAt = finishAt

	resp["after"] = after.Version
	resp["sizeMB"] = sizeMB
	resp["uploadSecs"] = uploadSecs
	resp["downloadSecs"] = dlSecs
	resp["cached"] = hitCache
	resp["secs"] = secs
	resp["hasBackup"] = after.HasBackup
	resp["freeMB"] = after.FreeMB
	resp["log"] = cleanOut

	// 结果判定按最危险状态优先
	switch {
	case strings.Contains(out, "ROLLBACK_RESTORE_FAILED"):
		msg := vpsUpgradeFailReason(out)
		if after.Error != "" {
			tr.failStep("verify", after.Error)
		} else {
			tr.completeStep("verify", "已回读远端状态", 98)
		}
		tr.finish("failed", msg, msg)
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "failed", Message: msg, Log: cleanOut, Secs: secs, Ts: finishAt,
		})
		resp["error"] = msg
		return resp, 500

	case strings.Contains(out, "ROLLBACK_FAILED"):
		msg := vpsUpgradeFailReason(out)
		if after.Error != "" {
			tr.failStep("verify", after.Error)
		} else {
			tr.completeStep("verify", "已回读远端状态", 98)
		}
		tr.finish("failed", msg, msg)
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "failed", Message: msg, Log: cleanOut, Secs: secs, Ts: finishAt,
		})
		resp["error"] = msg
		return resp, 500

	case strings.Contains(out, "ROLLBACK_OK"):
		msg := vpsUpgradeFailReason(out)
		verLabel := after.Version
		if verLabel == "" {
			verLabel = beforeVer
		}
		tr.completeStep("verify", fmt.Sprintf("已自动回滚并保持 %s", verLabel), 98)
		tr.finish("rolled_back", msg, msg)
		rec.LastUpdateStatus, rec.LastUpdateMsg = "rolled_back", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "rolled_back", Message: msg, Log: cleanOut, Secs: secs, Ts: finishAt,
		})
		resp["error"] = msg
		resp["rolledBack"] = true
		return resp, 502

	case !strings.Contains(out, "UPGRADED") || scriptErr != nil:
		msg := vpsUpgradeFailReason(out) + errSuffix(scriptErr)
		if after.Error != "" {
			tr.failStep("verify", after.Error)
		} else {
			tr.completeStep("verify", "已回读远端状态", 98)
		}
		tr.finish("failed", msg, msg)
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: targetVersion,
			Status: "failed", Message: msg, Log: cleanOut, Secs: secs, Ts: finishAt,
		})
		resp["error"] = msg
		return resp, 502
	}

	afterVer := after.Version
	if afterVer == "" {
		afterVer = targetVersion
	}
	tr.completeStep("verify", fmt.Sprintf("服务运行中 · %s → %s", beforeVer, afterVer), 100)
	tr.finish("ok", fmt.Sprintf("%s → %s", beforeVer, afterVer), "")
	rec.Version = afterVer
	rec.InstalledVersion = afterVer
	rec.LastUpdateStatus = "ok"
	rec.LastUpdateMsg = fmt.Sprintf("%s → %s", beforeVer, afterVer)
	if err := saveVps(rec); err != nil {
		log.Printf("警告：VPS %s 升级成功但保存台账失败：%v", rec.Host, err)
	}
	logVpsUpdate(vpsUpdateLogEntry{
		Host: rec.Host, Trigger: trigger, FromVersion: beforeVer, ToVersion: afterVer,
		Status: "ok", Message: rec.LastUpdateMsg, Log: cleanOut, Secs: secs, Ts: finishAt,
	})
	resp["ok"] = true
	resp["after"] = afterVer
	log.Printf("VPS %s sing-box 升级成功（%s）：%s → %s（%.1fs）", rec.Host, trigger, beforeVer, afterVer, secs)
	return resp, 200
}

// performVpsRollback 执行单台 VPS 的 sing-box 回滚（从远端 .prev.gz 恢复）
func performVpsRollback(rec vpsRec) (map[string]any, int) {
	mu := vpsLockFor(rec.Host)
	if !mu.TryLock() {
		return map[string]any{"ok": false, "host": rec.Host, "error": "这台 VPS 正在执行版本操作，请稍候"}, 409
	}
	defer mu.Unlock()

	if latestRec, ok := getVps(rec.Host); ok {
		rec = latestRec
	}
	if strings.TrimSpace(rec.Password) == "" {
		return map[string]any{"ok": false, "host": rec.Host, "error": "该 VPS 尚未配置 SSH 连接通道（未验证），请先填写 SSH 凭据并验证"}, 400
	}
	t0 := time.Now()
	now := time.Now().UTC().Format(time.RFC3339)
	resp := map[string]any{"ok": false, "host": rec.Host}
	tr := startVpsOpProgress(rec.Host, rec.Name, "rollback", "rollback", rec.InstalledVersion, "")
	defer tr.finish("failed", "回滚操作异常中断", "回滚操作异常中断")

	tr.activateStep("probe", "正在探测远端环境与 .prev.gz 备份…", 5)
	info := probeVpsVersion(rec)
	if info.Arch == "" {
		tr.failStep("probe", info.Error)
		tr.finish("failed", info.Error, info.Error)
		resp["error"] = info.Error
		return resp, 502
	}
	if !info.Root {
		msg := "SSH 用户不是 root，无法回滚"
		tr.failStep("probe", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 400
	}
	if !info.HasSystemd {
		msg := "目标没有 systemd，无法托管重启"
		tr.failStep("probe", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 400
	}
	saveProbedLayout(&rec, info)
	layout := vpsSingboxLayout{BinPath: info.BinPath, ConfigPath: info.ConfigPath, ServiceName: info.ServiceName}
	beforeVer := info.Version
	resp["before"] = beforeVer
	tr.setFromVersion(beforeVer)
	if info.BackupVer != "" {
		tr.setTargetVersion(info.BackupVer)
	}
	if !info.HasBackup {
		msg := "远端没有可用的 .prev.gz 备份文件"
		tr.failStep("probe", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 400
	}
	backupLabel := ".prev.gz"
	if info.BackupVer != "" {
		backupLabel = info.BackupVer
	}
	tr.completeStep("probe", fmt.Sprintf("当前 %s · 备份 %s", beforeVer, backupLabel), 20)

	tr.activateStep("apply", "正在上传并执行回滚脚本…", 24)
	checkPort := 0
	if layout.ServiceName == vpsUnitName && rec.ListenPort > 0 {
		checkPort = rec.ListenPort
	}
	script := vpsRollbackScript(layout, checkPort)
	scriptPath := fmt.Sprintf("/tmp/vault-vps-rollback-%d.sh", time.Now().UnixNano())
	if upOut, upErr := sshExec(rec.Host, vpsCred(rec), "umask 077; cat > "+shq(scriptPath), []byte(script), 30*time.Second); upErr != nil {
		msg := "上传回滚脚本失败：" + cleanLine(upErr.Error()+" "+upOut)
		tr.failStep("apply", msg)
		tr.finish("failed", msg, msg)
		resp["error"] = msg
		return resp, 502
	}
	out, scriptErr := sshExecOnLine(rec.Host, vpsCred(rec), "sh "+shq(scriptPath)+"; rc=$?; echo SCRIPT_RC=$rc; exit $rc", nil, 3*time.Minute, tr.handleScriptLine)
	if strings.Contains(out, "SCRIPT_RC=0") {
		_, _ = sshExec(rec.Host, vpsCred(rec), "rm -f "+shq(scriptPath), nil, 10*time.Second)
	}

	if strings.Contains(out, "ROLLED_BACK") && scriptErr == nil {
		tr.completeStep("apply", "备份校验通过，已恢复二进制并重启", 94)
		tr.activateStep("verify", "正在回读确认回滚后版本与服务状态…", 97)
	} else {
		tr.failStep("apply", vpsUpgradeFailReason(out))
		tr.activateStep("verify", "正在回读确认远端当前状态…", 96)
	}

	cleanOut := strings.TrimSpace(truncOut(cleanANSI(out), 4000))
	secs := time.Since(t0).Seconds()
	after := probeAfterUpdate(rec, layout)
	finishAt := time.Now().UTC().Format(time.RFC3339)
	if after.Version != "" {
		rec.InstalledVersion = after.Version
	}
	rec.HasBackup = after.HasBackup
	rec.LastCheckAt = finishAt
	rec.LastUpdateAt = finishAt
	rec.LastLog = cleanOut
	rec.UpdatedAt = finishAt

	resp["after"] = after.Version
	resp["secs"] = secs
	resp["hasBackup"] = after.HasBackup
	resp["log"] = cleanOut

	if !strings.Contains(out, "ROLLED_BACK") || scriptErr != nil {
		msg := vpsUpgradeFailReason(out) + errSuffix(scriptErr)
		if after.Error != "" {
			tr.failStep("verify", after.Error)
		} else {
			tr.completeStep("verify", "已回读远端状态", 98)
		}
		tr.finish("failed", msg, msg)
		rec.LastUpdateStatus, rec.LastUpdateMsg = "failed", msg
		_ = saveVps(rec)
		logVpsUpdate(vpsUpdateLogEntry{
			Host: rec.Host, Trigger: "rollback", FromVersion: beforeVer, ToVersion: after.Version,
			Status: "failed", Message: msg, Log: cleanOut, Secs: secs, Ts: finishAt,
		})
		resp["error"] = msg
		code := 502
		if strings.Contains(out, "ROLLBACK_FAILED") {
			code = 500
		}
		return resp, code
	}

	afterVer := after.Version
	if afterVer == "" {
		afterVer = info.BackupVer
	}
	tr.setTargetVersion(afterVer)
	tr.completeStep("verify", fmt.Sprintf("服务运行中 · %s → %s", beforeVer, afterVer), 100)
	tr.finish("ok", fmt.Sprintf("已回滚：%s → %s", beforeVer, afterVer), "")
	rec.Version = afterVer
	rec.InstalledVersion = afterVer
	rec.LastUpdateStatus = "ok"
	rec.LastUpdateMsg = fmt.Sprintf("已回滚：%s → %s", beforeVer, afterVer)
	_ = saveVps(rec)
	logVpsUpdate(vpsUpdateLogEntry{
		Host: rec.Host, Trigger: "rollback", FromVersion: beforeVer, ToVersion: afterVer,
		Status: "ok", Message: rec.LastUpdateMsg, Log: cleanOut, Secs: secs, Ts: finishAt,
	})
	resp["ok"] = true
	resp["after"] = afterVer
	log.Printf("VPS %s sing-box 已回滚：%s → %s（%.1fs）", rec.Host, beforeVer, afterVer, secs)
	_ = now
	return resp, 200
}

// ---- 全局自动更新调度器 ----

const vpsAutoUpdateKVKey = "vps_auto_update"

type vpsAutoUpdateCfg struct {
	Enabled       bool   `json:"enabled"`
	IntervalHours int    `json:"intervalHours"`
	LastRunAt     string `json:"lastRunAt"`
	LastRunNote   string `json:"lastRunNote"`
	NextRunAt     string `json:"nextRunAt"`
	Running       bool   `json:"running"`
}

var (
	vpsAutoMu     sync.Mutex
	vpsAutoNextAt time.Time
	vpsAutoActive bool
	vpsAutoWakeCh = make(chan struct{}, 1)
	vpsAutoRunMu  sync.Mutex
)

func clampIntervalHours(h int) int {
	if h <= 0 {
		return 6
	}
	if h > 168 {
		return 168
	}
	return h
}

func loadVpsAutoUpdateCfg() vpsAutoUpdateCfg {
	cfg := vpsAutoUpdateCfg{Enabled: true, IntervalHours: 6}
	if raw, ok := kvGet(vpsAutoUpdateKVKey); ok && raw != "" {
		var saved vpsAutoUpdateCfg
		if json.Unmarshal([]byte(raw), &saved) == nil {
			cfg = saved
		}
	}
	cfg.IntervalHours = clampIntervalHours(cfg.IntervalHours)
	return cfg
}

func saveVpsAutoUpdateCfg(cfg vpsAutoUpdateCfg) error {
	cfg.IntervalHours = clampIntervalHours(cfg.IntervalHours)
	cfg.NextRunAt = ""
	cfg.Running = false
	b, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	if err := kvSet(vpsAutoUpdateKVKey, string(b)); err != nil {
		return err
	}
	wakeVpsAutoUpdateLoop()
	return nil
}

func wakeVpsAutoUpdateLoop() {
	select {
	case vpsAutoWakeCh <- struct{}{}:
	default:
	}
}

func currentVpsAutoUpdateCfg() vpsAutoUpdateCfg {
	cfg := loadVpsAutoUpdateCfg()
	vpsAutoMu.Lock()
	if vpsAutoActive {
		cfg.Running = true
	}
	if cfg.Enabled && !vpsAutoNextAt.IsZero() {
		cfg.NextRunAt = vpsAutoNextAt.UTC().Format(time.RFC3339)
	}
	vpsAutoMu.Unlock()
	return cfg
}

// vpsAutoUpdateLoop 后台定时检查并滚动更新开启了 autoUpdate 的 VPS
func vpsAutoUpdateLoop() {
	for {
		cfg := loadVpsAutoUpdateCfg()
		if !cfg.Enabled {
			vpsAutoMu.Lock()
			vpsAutoNextAt = time.Time{}
			vpsAutoMu.Unlock()
			<-vpsAutoWakeCh
			continue
		}

		now := time.Now()
		interval := time.Duration(cfg.IntervalHours) * time.Hour
		var due time.Time
		if cfg.LastRunAt != "" {
			if last, err := time.Parse(time.RFC3339, cfg.LastRunAt); err == nil {
				due = last.Add(interval)
				if due.Before(now.Add(2 * time.Minute)) {
					due = now.Add(2 * time.Minute)
				}
			}
		}
		if due.IsZero() {
			due = now.Add(interval)
		}

		vpsAutoMu.Lock()
		vpsAutoNextAt = due
		vpsAutoMu.Unlock()

		wait := time.Until(due)
		if wait < time.Second {
			wait = time.Second
		}
		timer := time.NewTimer(wait)
		select {
		case <-timer.C:
			_, _ = runVpsAutoUpdateSweep("auto", "")
		case <-vpsAutoWakeCh:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		}
	}
}

// runVpsAutoUpdateSweep 对目标 VPS（单台或全部开启 autoUpdate 的主机）串行检查并滚动更新
func runVpsAutoUpdateSweep(trigger, onlyHost string) (map[string]any, int) {
	if !vpsAutoRunMu.TryLock() {
		return map[string]any{"ok": false, "error": "后台自动更新正在执行中，请稍候"}, 409
	}
	defer vpsAutoRunMu.Unlock()

	vpsAutoMu.Lock()
	vpsAutoActive = true
	vpsAutoMu.Unlock()
	defer func() {
		vpsAutoMu.Lock()
		vpsAutoActive = false
		vpsAutoMu.Unlock()
	}()

	var sweepUpdated, sweepSkipped, sweepFailed int
	var sweepDetail, sweepErr string
	sweepSeq := startVpsSweepProgress(trigger, onlyHost, 0, "正在读取 VPS 台账…")
	defer func() {
		finishVpsSweepProgress(sweepSeq, sweepDetail, sweepErr, sweepUpdated, sweepSkipped, sweepFailed)
	}()

	list, err := loadVpsList()
	if err != nil {
		sweepErr = "读 VPS 台账失败：" + err.Error()
		sweepDetail = sweepErr
		return map[string]any{"ok": false, "error": sweepErr}, 500
	}

	var targets []vpsRec
	skippedUnverified := 0
	for _, v := range list {
		if onlyHost != "" {
			if v.Host == onlyHost {
				if strings.TrimSpace(v.Password) == "" {
					errMsg := "该 VPS 尚未配置 SSH 连接通道（未验证），请先填写 SSH 凭据并验证"
					sweepErr = errMsg
					sweepDetail = errMsg
					return map[string]any{"ok": false, "host": v.Host, "error": errMsg}, 400
				}
				targets = append(targets, v)
			}
		} else if v.AutoUpdate {
			if strings.TrimSpace(v.Password) == "" || !v.SshVerified {
				skippedUnverified++
				continue
			}
			targets = append(targets, v)
		}
	}
	if onlyHost != "" && len(targets) == 0 {
		sweepErr = "台账里没有这台 VPS：" + onlyHost
		sweepDetail = sweepErr
		return map[string]any{"ok": false, "error": sweepErr}, 404
	}
	if len(targets) == 0 {
		note := "没有开启自动更新的 VPS"
		if skippedUnverified > 0 {
			note = fmt.Sprintf("跳过 %d 台 SSH 未验证的 VPS（没有可巡检的已验证 VPS）", skippedUnverified)
		}
		sweepDetail = note
		if onlyHost == "" {
			cfg := loadVpsAutoUpdateCfg()
			cfg.LastRunAt = time.Now().UTC().Format(time.RFC3339)
			cfg.LastRunNote = note
			_ = saveVpsAutoUpdateCfg(cfg)
		}
		return map[string]any{"ok": true, "checked": 0, "updated": 0, "skipped": skippedUnverified, "failed": 0, "results": []any{}, "note": note}, 200
	}

	updateVpsSweepProgress(sweepSeq, func(p *vpsSweepProgress) {
		p.Total = len(targets)
		p.Stage = "releases"
		p.Detail = fmt.Sprintf("准备检查 %d 台 VPS，正在拉取官方版本清单…", len(targets))
	})

	releases, warn := fetchReleases(true)
	if len(releases) == 0 {
		msg := "拉取官方版本清单失败"
		if warn != "" {
			msg = warn
		}
		sweepErr = msg
		sweepDetail = msg
		if trigger == "auto" {
			cfg := loadVpsAutoUpdateCfg()
			cfg.LastRunAt = time.Now().UTC().Format(time.RFC3339)
			cfg.LastRunNote = msg
			_ = saveVpsAutoUpdateCfg(cfg)
		}
		return map[string]any{"ok": false, "error": msg}, 502
	}

	results := make([]map[string]any, 0, len(targets))
	updatedCnt, skippedCnt, failedCnt := 0, 0, 0

	for idx, rec := range targets {
		hostLabel := rec.Name
		if hostLabel == "" {
			hostLabel = rec.Host
		}
		updateVpsSweepProgress(sweepSeq, func(p *vpsSweepProgress) {
			p.Index = idx + 1
			p.Stage = "host"
			p.CurrentHost = rec.Host
			p.CurrentName = rec.Name
			p.Detail = fmt.Sprintf("正在检查 (%d/%d)：%s", idx+1, len(targets), hostLabel)
		})
		chk := startVpsOpProgress(rec.Host, rec.Name, "check", trigger, rec.InstalledVersion, "")
		chk.activateStep("probe", "正在探测 VPS 当前版本…", 25)

		now := time.Now().UTC().Format(time.RFC3339)
		info := probeVpsVersion(rec)
		if info.Arch == "" || !info.BinExists || info.Version == "" {
			msg := info.Error
			if msg == "" {
				msg = "无法探测当前版本"
			}
			chk.failStep("probe", msg)
			chk.finish("failed", msg, msg)
			rec.LastCheckAt = now
			rec.LastUpdateStatus = "failed"
			rec.LastUpdateMsg = msg
			_ = saveVps(rec)
			failedCnt++
			sweepFailed = failedCnt
			updateVpsSweepProgress(sweepSeq, func(p *vpsSweepProgress) {
				p.Failed = failedCnt
			})
			results = append(results, map[string]any{
				"host": rec.Host, "ok": false, "status": "failed", "error": msg,
			})
			continue
		}
		saveProbedLayout(&rec, info)
		chk.setFromVersion(info.Version)
		chk.completeStep("probe", fmt.Sprintf("当前版本 %s (%s)", info.Version, info.Arch), 55)
		chk.activateStep("check", "正在比对通道最新版本…", 75)

		ch := normalizeUpdateChannel(rec.UpdateChannel)
		best, ok := selectLatestRelease(releases, ch)
		if !ok {
			msg := "该通道暂无可用版本"
			chk.completeStep("check", msg, 100)
			chk.finish("skipped", msg, "")
			rec.LastUpdateStatus, rec.LastUpdateMsg = "skipped", msg
			_ = saveVps(rec)
			skippedCnt++
			sweepSkipped = skippedCnt
			updateVpsSweepProgress(sweepSeq, func(p *vpsSweepProgress) {
				p.Skipped = skippedCnt
			})
			results = append(results, map[string]any{
				"host": rec.Host, "ok": true, "status": "skipped", "version": info.Version, "message": msg,
			})
			continue
		}

		need, reason := shouldAutoUpdate(info.Version, best.Version)
		if !need {
			status := "uptodate"
			if !strings.HasPrefix(reason, "已是最新版本") {
				status = "skipped"
			}
			chk.setTargetVersion(best.Version)
			chk.completeStep("check", reason, 100)
			chk.finish(status, reason, "")
			rec.LastUpdateStatus, rec.LastUpdateMsg = status, reason
			_ = saveVps(rec)
			skippedCnt++
			sweepSkipped = skippedCnt
			updateVpsSweepProgress(sweepSeq, func(p *vpsSweepProgress) {
				p.Skipped = skippedCnt
			})
			results = append(results, map[string]any{
				"host": rec.Host, "ok": true, "status": status,
				"version": info.Version, "latest": best.Version, "message": reason,
			})
			continue
		}

		chk.setTargetVersion(best.Version)
		chk.completeStep("check", fmt.Sprintf("发现新版本 %s，准备升级", best.Version), 100)
		chk.finish("ok", fmt.Sprintf("发现新版本 %s", best.Version), "")
		updateVpsSweepProgress(sweepSeq, func(p *vpsSweepProgress) {
			p.Detail = fmt.Sprintf("正在升级 (%d/%d)：%s (%s → %s)", idx+1, len(targets), hostLabel, info.Version, best.Version)
		})

		upResp, _ := performVpsUpgrade(rec, best.Version, trigger)
		results = append(results, upResp)
		if upOK, _ := upResp["ok"].(bool); upOK {
			updatedCnt++
			sweepUpdated = updatedCnt
		} else {
			failedCnt++
			sweepFailed = failedCnt
		}
		updateVpsSweepProgress(sweepSeq, func(p *vpsSweepProgress) {
			p.Updated = updatedCnt
			p.Failed = failedCnt
		})
	}

	summary := fmt.Sprintf("检查 %d 台：升级 %d，无需/跳过 %d，失败 %d", len(targets), updatedCnt, skippedCnt, failedCnt)
	sweepDetail = summary
	finishVpsSweepProgress(sweepSeq, summary, "", updatedCnt, skippedCnt, failedCnt)
	if onlyHost == "" {
		cfg := loadVpsAutoUpdateCfg()
		cfg.LastRunAt = time.Now().UTC().Format(time.RFC3339)
		cfg.LastRunNote = summary
		_ = saveVpsAutoUpdateCfg(cfg)
	}
	return map[string]any{
		"ok":      failedCnt == 0,
		"checked": len(targets),
		"updated": updatedCnt,
		"skipped": skippedCnt,
		"failed":  failedCnt,
		"note":    summary,
		"warning": warn,
		"results": results,
	}, 200
}

// ---- HTTP 接口 ----

// handleVpsVersionsAvailable GET /vps/versions/available?refresh=1
func handleVpsVersionsAvailable(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	force := r.URL.Query().Get("refresh") == "1"
	items, warn := fetchReleases(force)
	pre, _ := selectLatestRelease(items, "prerelease")
	st, _ := selectLatestRelease(items, "stable")
	writeJSON(w, 200, map[string]any{
		"ok":       true,
		"releases": items,
		"latest": map[string]any{
			"prerelease": pre.Version,
			"stable":     st.Version,
		},
		"warning": warn,
	})
}

func probeAndSyncVps(rec vpsRec) vpsVersionInfo {
	info := probeVpsVersion(rec)
	mu := vpsLockFor(rec.Host)
	if !mu.TryLock() {
		return info // 正在升级/回滚，不覆盖台账
	}
	defer mu.Unlock()
	if latestRec, ok := getVps(rec.Host); ok {
		rec = latestRec
	}
	saveProbedLayout(&rec, info)
	if info.Error != "" {
		rec.LastCheckAt = info.ProbedAt
		if rec.LastUpdateStatus == "" {
			rec.LastUpdateMsg = info.Error
		}
	}
	_ = saveVps(rec)
	return info
}

// handleVpsVersionProbe POST /vps/version/probe —— 探测单台或全部台账 VPS 的 sing-box 版本与布局
func handleVpsVersionProbe(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Host string `json:"host"`
	}
	_ = readJSONLenient(w, r, &req)
	host := strings.TrimSpace(req.Host)

	if host != "" {
		rec, ok := getVps(host)
		if !ok {
			fail(w, 404, "台账里没有这台 VPS："+host)
			return
		}
		info := probeAndSyncVps(rec)
		writeJSON(w, 200, map[string]any{
			"ok":    true,
			"item":  info,
			"items": []vpsVersionInfo{info},
		})
		return
	}

	list, err := loadVpsList()
	if err != nil {
		fail(w, 500, "读 VPS 台账失败："+err.Error())
		return
	}
	results := make([]vpsVersionInfo, len(list))
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	for i, rec := range list {
		wg.Add(1)
		go func(i int, rec vpsRec) {
			defer wg.Done()
			sem <- struct{}{}
			info := probeAndSyncVps(rec)
			<-sem
			results[i] = info
		}(i, rec)
	}
	wg.Wait()
	writeJSON(w, 200, map[string]any{"ok": true, "items": results})
}

// handleVpsVersionUpgrade POST /vps/version/upgrade —— 手动升级或切换指定 VPS 的 sing-box 版本
func handleVpsVersionUpgrade(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Host    string `json:"host"`
		Version string `json:"version"`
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
	resp, code := performVpsUpgrade(rec, req.Version, "manual")
	writeJSON(w, code, resp)
}

// handleVpsVersionRollback POST /vps/version/rollback —— 从远端 .prev.gz 备份回滚
func handleVpsVersionRollback(w http.ResponseWriter, r *http.Request) {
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
	resp, code := performVpsRollback(rec)
	writeJSON(w, code, resp)
}

// handleVpsVersionLogs GET /vps/version/logs?host=&limit=
func handleVpsVersionLogs(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	host := strings.TrimSpace(r.URL.Query().Get("host"))
	limit := int(parseIntPrefix(r.URL.Query().Get("limit")))
	items := recentVpsUpdates(host, limit)
	writeJSON(w, 200, map[string]any{"ok": true, "items": items})
}

// handleVpsAutoUpdateConfigGet GET /vps/autoupdate/config
func handleVpsAutoUpdateConfigGet(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "config": currentVpsAutoUpdateCfg()})
}

// handleVpsAutoUpdateConfigSet POST /vps/autoupdate/config
func handleVpsAutoUpdateConfigSet(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Enabled       *bool `json:"enabled"`
		IntervalHours *int  `json:"intervalHours"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	cfg := loadVpsAutoUpdateCfg()
	if req.Enabled != nil {
		cfg.Enabled = *req.Enabled
	}
	if req.IntervalHours != nil {
		if *req.IntervalHours < 1 || *req.IntervalHours > 168 {
			fail(w, 400, "检查周期必须在 1–168 小时之间")
			return
		}
		cfg.IntervalHours = *req.IntervalHours
	}
	if err := saveVpsAutoUpdateCfg(cfg); err != nil {
		fail(w, 500, "保存自动更新配置失败："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "config": currentVpsAutoUpdateCfg()})
}

// handleVpsAutoUpdatePolicy POST /vps/autoupdate/policy —— 保存单台 VPS 的自动更新开关、通道或自定义布局
func handleVpsAutoUpdatePolicy(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Host          string  `json:"host"`
		AutoUpdate    *bool   `json:"autoUpdate"`
		UpdateChannel string  `json:"updateChannel"`
		BinPath       *string `json:"binPath"`
		ConfigPath    *string `json:"configPath"`
		ServiceName   *string `json:"serviceName"`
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
	if req.AutoUpdate != nil {
		rec.AutoUpdate = *req.AutoUpdate
	}
	if strings.TrimSpace(req.UpdateChannel) != "" {
		rec.UpdateChannel = normalizeUpdateChannel(req.UpdateChannel)
	}
	if req.BinPath != nil {
		rec.BinPath = strings.TrimSpace(*req.BinPath)
	}
	if req.ConfigPath != nil {
		rec.ConfigPath = strings.TrimSpace(*req.ConfigPath)
	}
	if req.ServiceName != nil {
		rec.ServiceName = strings.TrimSuffix(strings.TrimSpace(*req.ServiceName), ".service")
	}
	if err := validateVpsLayout(rec.BinPath, rec.ConfigPath, rec.ServiceName); err != nil {
		fail(w, 400, err.Error())
		return
	}
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := saveVps(rec); err != nil {
		fail(w, 500, "保存策略失败："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "item": maskVps(rec)})
}

// handleVpsAutoUpdateRun POST /vps/autoupdate/run —— 立即按通道检查并更新（可指定单台 host，或全部开启 autoUpdate 的）
func handleVpsAutoUpdateRun(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Host string `json:"host"`
	}
	_ = readJSONLenient(w, r, &req)
	resp, code := runVpsAutoUpdateSweep("manual-sweep", strings.TrimSpace(req.Host))
	writeJSON(w, code, resp)
}
