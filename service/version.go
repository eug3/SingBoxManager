package main

// version.go — sing-box 路由版本探测与推送部署 HTTP 接口。
// 发行版清单、本地 .tar.gz 缓存与解包逻辑见 version_cache.go。

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

// ---- 路由侧探测 ----

// routerVersionInfo 一台路由的 sing-box 版本与磁盘现状
type routerVersionInfo struct {
	Host     string `json:"host"`
	Name     string `json:"name"`
	Arch     string `json:"arch"`    // 归一到 release 命名（amd64/arm64…）
	Libc     string `json:"libc"`    // musl / glibc / ""（未知）→ 决定下哪个变体
	Version  string `json:"version"` // 当前运行的 sing-box 版本
	Bin      string `json:"bin"`     // 二进制路径
	BinMB    int64  `json:"binMB"`   // 二进制大小
	FreeMB   int64  `json:"freeMB"`  // 二进制所在分区可用
	Backup   bool   `json:"backup"`  // 是否已有 .prev.gz 备份
	Error    string `json:"error"`   // 探测失败原因
	ProbedAt string `json:"probedAt"`
}

// probeRouterVersion 只读探测：uname、版本、二进制大小、分区可用、有无压缩备份。
// 一次 SSH 跑完，用 MARK 分隔各行，避免多命令输出串行。
func probeRouterVersion(host string, cred routerCred) routerVersionInfo {
	info := routerVersionInfo{Host: host, Name: cred.Name, Bin: routerBin()}
	bin := routerBin()
	cmd := "echo M1; uname -m; echo M2; " + bin + " version 2>&1 | head -1; echo M3; " +
		"ls -l " + bin + " 2>/dev/null | awk '{print $5}'; echo M4; df -k " + bin + " 2>/dev/null | tail -1 | awk '{print $4}'; echo M5; " +
		"ls " + bin + ".prev.gz 2>/dev/null | wc -l; echo M6; " +
		"ls /lib/ld-musl-*.so.1 2>/dev/null | wc -l; echo M7; ls /lib/ld-linux*.so.* 2>/dev/null | wc -l; echo M8"
	out, err := sshExec(host, cred, cmd, nil, 25*time.Second)
	info.ProbedAt = time.Now().UTC().Format(time.RFC3339)
	if err != nil {
		info.Error = cleanLine(err.Error() + " " + out)
		return info
	}
	lines := strings.Split(strings.ReplaceAll(out, "\r", ""), "\n")
	// 按 MARK 取值
	val := func(mark string) string {
		for i, l := range lines {
			if strings.TrimSpace(l) == mark && i+1 < len(lines) {
				return strings.TrimSpace(lines[i+1])
			}
		}
		return ""
	}
	info.Arch = unameArch(val("M1"))
	ver := val("M2")
	// 「sing-box version 1.15.0-alpha.13」
	if f := strings.Fields(ver); len(f) >= 3 && f[0] == "sing-box" {
		info.Version = f[len(f)-1]
	} else {
		info.Version = strings.TrimSpace(ver)
	}
	if n := parseIntPrefix(val("M3")); n > 0 {
		info.BinMB = n / (1 << 20)
	}
	if n := parseIntPrefix(val("M4")); n > 0 {
		info.FreeMB = n / 1024
	}
	info.Backup = strings.TrimSpace(val("M5")) != "0"
	// 注意取值对应关系：命令顺序是 …echo M6; <musl 计数>; echo M7; <glibc 计数>; echo M8
	// val(mark) 取的是该标记「下一行」，所以 musl 计数 = val("M6")，glibc 计数 = val("M7")
	switch musl, glibc := strings.TrimSpace(val("M6")), strings.TrimSpace(val("M7")); {
	case musl != "" && musl != "0":
		info.Libc = "musl"
	case glibc != "" && glibc != "0":
		info.Libc = "glibc"
	}
	if info.Version == "" {
		info.Error = "读不到 sing-box 版本（路径可能不是 " + bin + "）"
	}
	return info
}

// ---- GET /router/versions ----

func handleVersionList(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !routerAuth(w, r, "") {
		return
	}
	all, err := loadRouters()
	hosts := make([]string, 0, len(all))
	for h := range all {
		hosts = append(hosts, h)
	}
	sort.Strings(hosts)
	routers := make([]routerVersionInfo, len(hosts))
	if err == nil {
		var wg sync.WaitGroup
		for i, h := range hosts {
			wg.Add(1)
			go func(i int, h string) {
				defer wg.Done()
				routers[i] = probeRouterVersion(h, all[h])
			}(i, h)
		}
		wg.Wait()
	}
	writeJSON(w, 200, map[string]any{
		"ok":       true,
		"cacheDir": versionCacheDir(),
		"disk":     diskOf99(versionCacheDir()),
		"local":    scanVersionCache(),
		"routers":  routers,
		"mirrors":  versionMirrors(),
	})
}

// diskOf99 99 缓存目录所在分区（给页面显示「够不够再下一个」）
func diskOf99(dir string) map[string]any {
	free, total := diskFree(dir)
	return map[string]any{"freeMB": free, "totalMB": total}
}

// diskFree 目录所在分区的可用/总空间（MB）；目录不存在时向上找已存在的父目录
func diskFree(dir string) (freeMB, totalMB int64) {
	var st syscall.Statfs_t
	p := dir
	for {
		if err := syscall.Statfs(p, &st); err == nil {
			bs := int64(st.Bsize)
			return int64(st.Bavail) * bs / (1 << 20), int64(st.Blocks) * bs / (1 << 20)
		}
		parent := filepath.Dir(p)
		if parent == p {
			return 0, 0
		}
		p = parent
	}
}

// ---- GET /router/versions/available ----

func handleVersionAvailable(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !routerAuth(w, r, "") {
		return
	}
	force := r.URL.Query().Get("refresh") == "1"
	items, warn := fetchReleases(force)
	cached := map[string]bool{}
	for _, c := range scanVersionCache() {
		cached[c.Version+"|"+c.Arch] = true
	}
	writeJSON(w, 200, map[string]any{
		"ok":       true,
		"releases": items,
		"cached":   cached,
		"warning":  warn,
	})
}

// ---- POST /router/versions/download ----

// handleVersionDownload 下载某个「版本 + 架构」到 99 缓存
func handleVersionDownload(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !routerAuth(w, r, "") {
		return
	}
	var req struct {
		Version string `json:"version"`
		Arch    string `json:"arch"`
		Variant string `json:"variant"`
		Force   bool   `json:"force"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	req.Version = strings.TrimSpace(strings.TrimPrefix(req.Version, "v"))
	req.Arch = strings.TrimSpace(req.Arch)
	if !versionRe.MatchString(req.Version) {
		fail(w, 400, "版本号不合法（只接受官方形如 1.15.0 / 1.15.0-alpha.15）")
		return
	}
	if !versionArches[req.Arch] {
		fail(w, 400, "不支持的架构："+req.Arch)
		return
	}
	if !versionVariants[req.Variant] {
		fail(w, 400, "不支持的变体："+req.Variant+"（可选 musl / glibc / 留空=默认包）")
		return
	}
	key := req.Version + "|" + req.Arch + "|" + req.Variant
	mu := lockFor(key)
	mu.Lock()
	defer mu.Unlock()

	dest := versionCachePath(req.Version, req.Arch, req.Variant)
	if fi, err := os.Stat(dest); err == nil && fi.Size() > 1<<20 && !req.Force {
		writeJSON(w, 200, map[string]any{"ok": true, "cached": true, "version": req.Version, "arch": req.Arch,
			"variant": req.Variant, "size": fi.Size()})
		return
	}
	dir := filepath.Dir(dest)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fail(w, 500, "建缓存目录失败："+err.Error())
		return
	}
	// 下载到暂存路径：校验通过之前绝不碰 dest。
	staging := fmt.Sprintf("%s.%d.part", dest, time.Now().UnixNano())
	defer os.Remove(staging)
	t0 := time.Now()
	src, size, err := downloadTo(staging, versionDownloadURL(req.Version, req.Arch, req.Variant))
	if err != nil {
		fail(w, 502, "下载失败（已试过所有镜像）："+err.Error())
		return
	}
	// 校验：能解出 sing-box 二进制才算有效包，同时算 sha256 存档
	sum, err := tarGzBinarySha(staging)
	if err != nil {
		fail(w, 502, "下载内容不是有效的 sing-box 安装包："+err.Error())
		return
	}
	if err := os.Rename(staging, dest); err != nil {
		fail(w, 500, "落盘失败："+err.Error())
		return
	}
	meta := cachedVersion{Version: req.Version, Arch: req.Arch, Variant: req.Variant, Size: size, Sha256: sum,
		At: time.Now().UTC().Format(time.RFC3339), Source: prefixLabel(src)}
	if raw, err := json.Marshal(meta); err == nil {
		_ = os.WriteFile(versionMetaPath(req.Version, req.Arch, req.Variant), raw, 0o600)
	}
	log.Printf("版本已下载：%s/%s/%s（%d 字节，来源 %s，%.1fs）", req.Version, req.Arch, variantLabel(req.Variant), size, prefixLabel(src), time.Since(t0).Seconds())
	writeJSON(w, 200, map[string]any{
		"ok": true, "version": req.Version, "arch": req.Arch, "variant": req.Variant,
		"size": size, "sha256": sum, "source": prefixLabel(src),
		"secs": time.Since(t0).Seconds(),
	})
}

// ---- POST /router/versions/deploy ----

// deployScript 路由侧部署脚本（经 sh <script> 执行）。
// 退出码：31 缺新文件；32 chmod 失败；33 新二进制跑不起来；34 版本不符；
// 35 备份失败；36 替换失败；37 新二进制 check 配置失败（未动旧文件）；38 重启后不健康（已尝试回滚）；
// 39 回滚还原失败。
func deployScript(version string) string {
	return healthSnippet() + `
set -u
BIN="` + routerBin() + `"
NEW="$BIN.new"
CFG="` + routerConfigPath() + `"
INIT="` + routerInit() + `"
PREV="$BIN.prev.gz"
CHECK_OUT=$(mktemp /tmp/sb-check.XXXXXX 2>/dev/null || echo /tmp/sb-check.out)

[ -s "$NEW" ] || { echo MISSING_NEW; rm -f "$CHECK_OUT"; exit 31; }
chmod 755 "$NEW" 2>/dev/null || { echo CHMOD_FAILED; rm -f "$NEW" "$CHECK_OUT"; exit 32; }

# 1) 新二进制能跑、且版本对（架构 / libc 不匹配会在这里暴露）
OUT=$("$NEW" version 2>&1) || { echo VERIFY_FAILED; echo "$OUT"; rm -f "$NEW" "$CHECK_OUT"; exit 33; }
case "$OUT" in
  *"` + version + `"*) : ;;
  *) echo VERSION_MISMATCH; echo "$OUT"; rm -f "$NEW" "$CHECK_OUT"; exit 34 ;;
esac

# 2) 用新二进制校验现有配置 —— 放在替换之前做。
if ! "$NEW" check -c "$CFG" >"$CHECK_OUT" 2>&1; then
  echo CONFIG_CHECK_FAILED
  head -5 "$CHECK_OUT" 2>/dev/null
  rm -f "$NEW" "$CHECK_OUT"
  exit 37
fi
rm -f "$CHECK_OUT"

# 3) 压缩备份旧二进制：先写 .tmp 再 mv，避免中途失败毁掉上一份好备份（gz 省一半磁盘）
gzip -c "$BIN" > "$PREV.tmp" 2>/dev/null && mv "$PREV.tmp" "$PREV" || {
  echo BACKUP_FAILED; rm -f "$NEW" "$PREV.tmp"; exit 35
}
echo "BACKUP=$PREV"

# 4) 原子替换（rename 不影响正在运行的进程）
mv "$NEW" "$BIN" 2>/dev/null || { echo INSTALL_FAILED; rm -f "$NEW"; exit 36; }
chmod 755 "$BIN" || { echo CHMOD_FAILED; exit 32; }
echo INSTALLED

# 5) 重启 + 健康检查；不健康则还原备份并重启，按还原结果如实报告
restore() {
  gzip -dc "$PREV" > "$BIN.rb" 2>/dev/null && chmod 755 "$BIN.rb" && mv "$BIN.rb" "$BIN"
}
OLD=$(sbg_pid)
T0=$(date +%s)
"$INIT" restart >/dev/null 2>&1
if health "$OLD"; then
  echo DEPLOYED
  echo "downtime_s=$(( $(date +%s) - T0 ))"
  exit 0
fi
echo UNHEALTHY_ROLLBACK
if restore; then
  OLD=$(sbg_pid)
  "$INIT" restart >/dev/null 2>&1
  if health "$OLD"; then echo ROLLBACK_OK; else echo ROLLBACK_FAILED; fi
  exit 38
fi
echo ROLLBACK_RESTORE_FAILED
exit 39
`
}

func handleVersionDeploy(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	var req struct {
		Host    string `json:"host"`
		Version string `json:"version"`
		Arch    string `json:"arch"`
		Variant string `json:"variant"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	req.Version = strings.TrimSpace(strings.TrimPrefix(req.Version, "v"))
	req.Arch = strings.TrimSpace(req.Arch)
	if !versionRe.MatchString(req.Version) {
		fail(w, 400, "版本号不合法")
		return
	}
	cred, host, ok := requireRouter(w, r, req.Host)
	if !ok {
		return
	}
	if !versionVariants[req.Variant] {
		fail(w, 400, "不支持的变体："+req.Variant)
		return
	}
	archive := versionCachePath(req.Version, req.Arch, req.Variant)
	if fi, err := os.Stat(archive); err != nil || fi.Size() < 1<<20 {
		fail(w, 400, fmt.Sprintf("%s/%s/%s 还没下载到 99，先在版本库里下载", req.Version, req.Arch, variantLabel(req.Variant)))
		return
	}

	// 架构必须与路由一致（防止把 amd64 推到 arm64 上）
	info := probeRouterVersion(host, cred)
	if info.Error != "" {
		fail(w, 502, "探测路由失败："+info.Error)
		return
	}
	if info.Arch != req.Arch {
		fail(w, 400, fmt.Sprintf("架构不匹配：路由 %s 是 %s，这是 %s 的包", host, info.Arch, req.Arch))
		return
	}
	// libc 预检：musl 路由（OpenWrt / GL.iNet）必须用 musl 静态包，默认包是 glibc 动态链接，推上去只会 not found
	if info.Libc == "musl" && req.Variant != "musl" {
		fail(w, 400, fmt.Sprintf("包变体不匹配：路由 %s 是 musl（OpenWrt/GL.iNet），必须用 musl 静态包；当前选的是 %s", host, variantLabel(req.Variant)))
		return
	}
	if info.Libc == "glibc" && req.Variant == "musl" {
		fail(w, 400, fmt.Sprintf("包变体不匹配：路由 %s 是 glibc 系统，不该用 musl 包", host))
		return
	}

	// 磁盘预检：新二进制 + gz 备份（约 40%）+ 8MB 余量
	tmp := filepath.Join(os.TempDir(), fmt.Sprintf("sing-box-%s-%s-%d", req.Version, req.Arch, time.Now().UnixNano()))
	size, err := extractBinaryFromTarGz(archive, tmp)
	if err != nil {
		fail(w, 500, "解包失败："+err.Error())
		return
	}
	defer os.Remove(tmp)
	needMB := size/(1<<20) + size*40/100/(1<<20) + 8
	if info.FreeMB > 0 && info.FreeMB < needMB {
		fail(w, 507, fmt.Sprintf("路由磁盘不够：%s 只剩 %d MB，部署约需 %d MB（新二进制 %d MB + 压缩备份）", host, info.FreeMB, needMB, size/(1<<20)))
		return
	}

	t0 := time.Now()
	bin := routerBin()
	newBin := bin + ".new"
	cleanRemoteNew := func() {
		_, _ = sshExec(host, cred, "rm -f "+shq(newBin), nil, 15*time.Second) // 别把几十 MB 留在紧张的路由盘上
	}
	// 流式上传到 <bin>.new（同一分区，后面 rename 才是原子的；避免几十 MB 整个 read 进内存）
	if err := sshUploadFile(host, cred, newBin, "022", tmp, 15*time.Minute); err != nil {
		cleanRemoteNew()
		fail(w, 502, "上传新二进制失败："+cleanLine(err.Error()))
		return
	}
	uploadSecs := time.Since(t0).Seconds()
	// 回读校验：远端大小必须与本地一致（SSH 上传静默截断过一次，不能只信退出码）
	if chk, err := sshExec(host, cred, "ls -l "+shq(newBin)+" 2>&1; echo RC=$?", nil, 20*time.Second); err != nil || !uploadBytesMatch(chk, size) {
		log.Printf("上传校验失败 %s：want=%d 远端=%q err=%v", host, size, truncOut(chk, 300), err)
		cleanRemoteNew()
		fail(w, 502, fmt.Sprintf("上传后校验失败（本地 %d 字节）：%s", size, cleanLine(chk+" "+fmt.Sprint(err))))
		return
	}

	// 脚本先落到路由 /tmp 再执行（而不是 sh -s 走 stdin）：便于失败后 cat 出来排查，
	// 也避免「stdin 脚本 + 大文件传输」在某些 dropbear 上互相干扰
	scriptPath := fmt.Sprintf("/tmp/vault-deploy-%d.sh", time.Now().UnixNano())
	if upOut, upErr := sshExec(host, cred, "umask 077; cat > "+shq(scriptPath), []byte(deployScript(req.Version)), 30*time.Second); upErr != nil {
		cleanRemoteNew()
		fail(w, 502, "上传部署脚本失败："+cleanLine(upErr.Error()+" "+upOut))
		return
	}
	out, scriptErr := sshExec(host, cred, "sh "+shq(scriptPath)+"; rc=$?; echo SCRIPT_RC=$rc; exit $rc", nil, 240*time.Second)
	if strings.Contains(out, "SCRIPT_RC=0") {
		_, _ = sshExec(host, cred, "rm -f "+shq(scriptPath), nil, 10*time.Second)
	}
	log.Printf("版本部署 %s %s/%s/%s：scriptErr=%v out=%q", host, req.Version, req.Arch, variantLabel(req.Variant), scriptErr, truncOut(out, 2000))
	after := probeRouterVersion(host, cred)
	resp := map[string]any{
		"ok": false, "host": host, "version": req.Version, "arch": req.Arch,
		"sizeMB": size / (1 << 20), "uploadSecs": uploadSecs,
		"secs": time.Since(t0).Seconds(), "log": strings.TrimSpace(truncOut(out, 4000)),
		"before": info.Version, "after": after.Version, "backup": after.Backup,
		"freeMB": after.FreeMB,
	}
	switch {
	// 结果判定按「最危险的状态优先」排列，避免标记词互相包含时被前面的分支抢走。
	// 最危险的是「回滚还原本身失败」：此时磁盘上是健康检查未通过的新二进制，进程还在跑但下次重启可能异常。
	case strings.Contains(out, "ROLLBACK_RESTORE_FAILED"):
		resp["error"] = "部署失败，且还原旧二进制也失败（磁盘上是健康检查未通过的新二进制）。请立即登录路由处理：" + cleanLine(out)
		writeJSON(w, 500, resp)
		return
	case strings.Contains(out, "ROLLBACK_OK"):
		resp["error"] = "部署失败（新二进制重启后不健康），已自动回滚到旧二进制并重启：" + cleanLine(out)
		writeJSON(w, 502, resp)
		return
	case strings.Contains(out, "ROLLBACK_FAILED"):
		resp["error"] = "部署失败且回滚后仍不健康，请立即登录路由处理：" + cleanLine(out)
		writeJSON(w, 500, resp)
		return
	case strings.Contains(out, "VERSION_MISMATCH"), strings.Contains(out, "VERIFY_FAILED"),
		strings.Contains(out, "CONFIG_CHECK_FAILED"), strings.Contains(out, "BACKUP_FAILED"),
		strings.Contains(out, "CHMOD_FAILED"), strings.Contains(out, "INSTALL_FAILED"),
		strings.Contains(out, "MISSING_NEW"), scriptErr != nil:
		resp["error"] = "部署失败：" + cleanLine(out) + errSuffix(scriptErr)
		writeJSON(w, 502, resp)
		return
	case !strings.Contains(out, "DEPLOYED"):
		resp["error"] = "部署未确认成功：" + cleanLine(out) + errSuffix(scriptErr)
		writeJSON(w, 502, resp)
		return
	}
	resp["ok"] = true
	log.Printf("版本部署成功：%s %s → %s（上传 %.1fs，总 %.1fs）", host, info.Version, req.Version, uploadSecs, time.Since(t0).Seconds())
	writeJSON(w, 200, resp)
}

// uploadBytesMatch 判断远端 ls -l 输出里的字节数是否等于本地大小
func uploadBytesMatch(lsOut string, want int64) bool {
	for _, line := range strings.Split(lsOut, "\n") {
		f := strings.Fields(line)
		if len(f) < 5 || !strings.HasPrefix(f[0], "-") {
			continue
		}
		if parseIntPrefix(f[4]) == want {
			return true
		}
	}
	return false
}

// ---- POST /router/versions/remove ----

func handleVersionRemove(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !routerAuth(w, r, "") {
		return
	}
	var req struct {
		Version string `json:"version"`
		Arch    string `json:"arch"`
		Variant string `json:"variant"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	req.Version = strings.TrimSpace(strings.TrimPrefix(req.Version, "v"))
	req.Arch = strings.TrimSpace(req.Arch)
	if !versionRe.MatchString(req.Version) || !versionArches[req.Arch] || !versionVariants[req.Variant] {
		fail(w, 400, "版本号 / 架构 / 变体不合法")
		return
	}
	mu := lockFor(req.Version + "|" + req.Arch + "|" + req.Variant)
	mu.Lock()
	defer mu.Unlock()

	removed := []string{}
	for _, p := range []string{versionCachePath(req.Version, req.Arch, req.Variant), versionMetaPath(req.Version, req.Arch, req.Variant)} {
		if err := os.Remove(p); err == nil {
			removed = append(removed, filepath.Base(p))
		}
	}
	// 目录空了就删掉
	_ = os.Remove(filepath.Join(versionCacheDir(), req.Version))
	if len(removed) == 0 {
		fail(w, 404, "缓存里没有这个版本")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "removed": removed})
}
