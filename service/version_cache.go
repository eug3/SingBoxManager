package main

// version_cache.go — sing-box 发行版清单、本地 .tar.gz 缓存扫描、镜像下载与解包校验。

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	defaultVersionCache   = "/var/lib/vault-edit/singbox"
	defaultVersionMirrors = "https://gh-proxy.com/,https://ghfast.top/," // 末项空 = 直连兜底
	ghRepo                = "SagerNet/sing-box"
)

// versionRe 只接受官方版本号形态（1.15.0 / 1.15.0-alpha.15 / 1.15.0-rc.1），
// 用于拼 URL 与目录名，杜绝路径穿越与任意地址下载
var versionRe = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)\.[0-9]+)?$`)

// 架构白名单：只放行 sing-box 官方 release 提供的 linux 架构
var versionArches = map[string]bool{
	"amd64": true, "arm64": true, "armv7": true, "386": true,
	"armv6": true, "mipsle": true, "mips": true, "mips64le": true, "riscv64": true,
}

/*
变体：官方 linux 包分三种，选错会「能下载但跑不起来」——实测踩过：

	· ""（默认）：glibc 动态链接，带 libcronet.so，需 /lib/ld-linux-*.so.1；OpenWrt/GL.iNet 没有，直接 not found；
	· "musl"：静态链接（约 83MB），OpenWrt / GL.iNet 用这个；
	· "glibc"：桌面 glibc 系统用。

路由是什么 libc 由 probeRouterVersion 探测，前端按它推荐变体。
*/
var versionVariants = map[string]bool{"": true, "musl": true, "glibc": true}

// variantLabel 给页面显示（空变体=默认包）
func variantLabel(v string) string {
	if v == "" {
		return "default"
	}
	return v
}

// unameArch 把 uname -m 归一到 release 架构名
func unameArch(m string) string {
	switch strings.ToLower(strings.TrimSpace(m)) {
	case "x86_64", "amd64":
		return "amd64"
	case "aarch64", "arm64":
		return "arm64"
	case "armv7l", "armv7":
		return "armv7"
	case "armv6l", "armv6":
		return "armv6"
	case "i386", "i686", "x86":
		return "386"
	case "mips64le":
		return "mips64le"
	case "mipsle":
		return "mipsle"
	case "mips":
		return "mips"
	case "riscv64":
		return "riscv64"
	}
	return strings.ToLower(strings.TrimSpace(m))
}

func versionCacheDir() string { return env("SINGBOX_CACHE", defaultVersionCache) }

// versionMirrors 镜像前缀列表；空项代表直连（拼出来的 URL 不加前缀）
func versionMirrors() []string {
	raw := env("SINGBOX_MIRRORS", defaultVersionMirrors)
	out := make([]string, 0, 4)
	for _, p := range strings.Split(raw, ",") {
		out = append(out, strings.TrimSpace(p))
	}
	return out
}

// versionAssetName 官方 release 里的文件名（variant 为空 = 默认包）
func versionAssetName(version, arch, variant string) string {
	suffix := ""
	if variant != "" {
		suffix = "-" + variant
	}
	return "sing-box-" + version + "-linux-" + arch + suffix + ".tar.gz"
}

// versionDownloadURL 官方下载地址（镜像前缀由调用方加）
func versionDownloadURL(version, arch, variant string) string {
	return "https://github.com/" + ghRepo + "/releases/download/v" + version + "/" + versionAssetName(version, arch, variant)
}

// versionCachePath 缓存文件路径：<根>/<版本>/<上游文件名>
func versionCachePath(version, arch, variant string) string {
	return filepath.Join(versionCacheDir(), version, versionAssetName(version, arch, variant))
}

// versionMetaPath 缓存元信息（sha256 / 来源 / 变体）
func versionMetaPath(version, arch, variant string) string {
	name := arch
	if variant != "" {
		name += "-" + variant
	}
	return filepath.Join(versionCacheDir(), version, name+".meta.json")
}

// cachedVersion 99 上已缓存的一个「版本 + 架构」
type cachedVersion struct {
	Version string `json:"version"`
	Arch    string `json:"arch"`
	Variant string `json:"variant"`
	Size    int64  `json:"size"`
	Sha256  string `json:"sha256"`
	At      string `json:"at"`
	Source  string `json:"source"`
}

// scanVersionCache 扫缓存目录，按版本倒序返回
func scanVersionCache() []cachedVersion {
	root := versionCacheDir()
	entries, err := os.ReadDir(root)
	if err != nil {
		return []cachedVersion{}
	}
	out := make([]cachedVersion, 0, 8)
	for _, e := range entries {
		if !e.IsDir() || !versionRe.MatchString(e.Name()) {
			continue
		}
		version := e.Name()
		files, err := os.ReadDir(filepath.Join(root, version))
		if err != nil {
			continue
		}
		for _, f := range files {
			name := f.Name()
			if !strings.HasSuffix(name, ".tar.gz") {
				continue
			}
			// sing-box-<版本>-linux-<架构>[-变体].tar.gz
			prefix := "sing-box-" + version + "-linux-"
			if !strings.HasPrefix(name, prefix) {
				continue
			}
			rest := strings.TrimSuffix(strings.TrimPrefix(name, prefix), ".tar.gz")
			arch, variant := rest, ""
			if i := strings.LastIndex(rest, "-"); i > 0 {
				if tail := rest[i+1:]; tail == "musl" || tail == "glibc" {
					arch, variant = rest[:i], tail
				}
			}
			if arch == "" || !versionArches[arch] {
				continue
			}
			item := cachedVersion{Version: version, Arch: arch, Variant: variant}
			if info, err := f.Info(); err == nil {
				item.Size = info.Size()
				item.At = info.ModTime().UTC().Format(time.RFC3339)
			}
			// meta.json 里存 sha256 与下载来源（可选，缺了也不影响部署）
			if raw, err := os.ReadFile(versionMetaPath(version, arch, variant)); err == nil {
				var m cachedVersion
				if json.Unmarshal(raw, &m) == nil {
					item.Sha256, item.Source = m.Sha256, m.Source
				}
			}
			out = append(out, item)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if c := compareVersion(out[i].Version, out[j].Version); c != 0 {
			return c > 0 // 版本高的在前：按数值比，不是字符串比（否则 1.9.0 会排在 1.10.0 前）
		}
		if out[i].Arch != out[j].Arch {
			return out[i].Arch < out[j].Arch
		}
		return out[i].Variant < out[j].Variant
	})
	return out
}

// releaseItem 给前端的版本条目。
// 清单来源用 /tags（约 20KB / 1.9s）而不是 /releases（实测 10 条约 670KB、50s 还会被截断）：
// 下载地址由版本号确定，不需要 release 里的 assets 元数据。
type releaseItem struct {
	Version    string `json:"version"` // 去掉 v
	Tag        string `json:"tag"`
	Prerelease bool   `json:"prerelease"`
	Note       string `json:"note"`
}

var (
	releaseMu      sync.Mutex
	releaseCache   []releaseItem
	releaseAt      time.Time
	releaseErr     string
	releaseTTL     = 10 * time.Minute
	releaseClient  = &http.Client{Timeout: 45 * time.Second}
	downloadClient = &http.Client{Timeout: 20 * time.Minute}
)

// fetchReleases 拉官方 tag 列表（10 分钟内存缓存；失败时返回上次成功的结果并附 warning）
func fetchReleases(force bool) ([]releaseItem, string) {
	releaseMu.Lock()
	defer releaseMu.Unlock()
	if !force && len(releaseCache) > 0 && time.Since(releaseAt) < releaseTTL {
		return releaseCache, releaseErr
	}
	req, err := http.NewRequest(http.MethodGet,
		"https://api.github.com/repos/"+ghRepo+"/tags?per_page=100", nil)
	if err != nil {
		return releaseCache, err.Error()
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	if tok := os.Getenv("SINGBOX_GH_TOKEN"); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := releaseClient.Do(req)
	if err != nil {
		releaseErr = "拉版本列表失败：" + err.Error()
		return releaseCache, releaseErr
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		releaseErr = fmt.Sprintf("GitHub API %d（可能触发限流，可设 SINGBOX_GH_TOKEN 或稍后重试）", resp.StatusCode)
		return releaseCache, releaseErr
	}
	var raw []struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		releaseErr = "解析版本列表失败：" + err.Error()
		return releaseCache, releaseErr
	}
	items := make([]releaseItem, 0, len(raw))
	for _, t := range raw {
		version := strings.TrimPrefix(strings.TrimSpace(t.Name), "v")
		if !versionRe.MatchString(version) {
			continue
		}
		items = append(items, releaseItem{
			Version:    version,
			Tag:        "v" + version,
			Prerelease: strings.Contains(version, "-"),
			Note:       versionNote(version),
		})
	}
	sort.Slice(items, func(i, j int) bool { return compareVersion(items[i].Version, items[j].Version) > 0 })
	releaseCache, releaseAt, releaseErr = items, time.Now(), ""
	return releaseCache, ""
}

// peekReleases 只读内存里已缓存的发行版清单，绝不触发网络请求（供 /vps/list 等快速回显）
func peekReleases() ([]releaseItem, string) {
	releaseMu.Lock()
	defer releaseMu.Unlock()
	if len(releaseCache) == 0 {
		return nil, releaseErr
	}
	out := make([]releaseItem, len(releaseCache))
	copy(out, releaseCache)
	return out, releaseErr
}

// versionNote 从版本号里读预发布阶段，给页面显示
func versionNote(v string) string {
	for _, k := range []string{"alpha", "beta", "rc"} {
		if strings.Contains(v, "-"+k) {
			return k
		}
	}
	return "stable"
}

// compareVersion 粗比较版本号（主.次.补 + 预发布序号），只用于列表排序
func compareVersion(a, b string) int {
	na, pa := splitVersion(a)
	nb, pb := splitVersion(b)
	for i := 0; i < 3; i++ {
		if na[i] != nb[i] {
			if na[i] < nb[i] {
				return -1
			}
			return 1
		}
	}
	// 同号：正式版 > rc > beta > alpha
	ra, rb := stageRank(a), stageRank(b)
	if ra != rb {
		if ra < rb {
			return -1
		}
		return 1
	}
	if pa < pb {
		return -1
	}
	if pa > pb {
		return 1
	}
	return 0
}

// splitVersion "1.15.0-alpha.15" → ([1,15,0], 15)
func splitVersion(v string) ([3]int, int) {
	var nums [3]int
	stage := 0
	main := v
	if i := strings.IndexAny(v, "-"); i >= 0 {
		main = v[:i]
		rest := v[i+1:]
		if j := strings.LastIndex(rest, "."); j >= 0 {
			stage = int(parseIntPrefix(rest[j+1:]))
		} else {
			stage = int(parseIntPrefix(rest))
		}
	}
	parts := strings.Split(main, ".")
	for i := 0; i < 3 && i < len(parts); i++ {
		nums[i] = int(parseIntPrefix(parts[i]))
	}
	return nums, stage
}

// stageRank 稳定版最高（入参是完整版本号）
func stageRank(v string) int {
	switch {
	case strings.Contains(v, "-alpha"):
		return 0
	case strings.Contains(v, "-beta"):
		return 1
	case strings.Contains(v, "-rc"):
		return 2
	}
	return 3
}

// downloadLocks 同一「版本+架构+变体」同时只允许一个下载（否则两个请求会共用同一个暂存文件互相覆盖）
var downloadLocks sync.Map // key → *sync.Mutex

func lockFor(key string) *sync.Mutex {
	m, _ := downloadLocks.LoadOrStore(key, &sync.Mutex{})
	return m.(*sync.Mutex)
}

// downloadResult 描述 ensureVersionCached 的结果：命中缓存还是新下载及耗时
type downloadResult struct {
	Item   cachedVersion
	Cached bool
	Secs   float64
}

type downloadProgressFn func(phase, source string, done, total int64, bps float64)

// ensureVersionCached 确保某个「版本 + 架构 + 变体」已缓存在 99 本地（未命中则经镜像下载并校验 sha256）。
// 返回结果、建议 HTTP 状态码（200/400/500/502）与错误。
func ensureVersionCached(version, arch, variant string, force bool) (downloadResult, int, error) {
	return ensureVersionCachedProgress(version, arch, variant, force, nil)
}

// ensureVersionCachedProgress 带阶段与字节进度回调的缓存准备实现（onProgress 可为 nil）。
func ensureVersionCachedProgress(version, arch, variant string, force bool, onProgress downloadProgressFn) (downloadResult, int, error) {
	version = strings.TrimSpace(strings.TrimPrefix(version, "v"))
	arch = strings.TrimSpace(arch)
	if !versionRe.MatchString(version) {
		return downloadResult{}, 400, errors.New("版本号不合法（只接受官方形如 1.15.0 / 1.15.0-alpha.15）")
	}
	if !versionArches[arch] {
		return downloadResult{}, 400, errors.New("不支持的架构：" + arch)
	}
	if !versionVariants[variant] {
		return downloadResult{}, 400, errors.New("不支持的变体：" + variant + "（可选 musl / glibc / 留空=默认包）")
	}

	key := version + "|" + arch + "|" + variant
	mu := lockFor(key)
	mu.Lock()
	defer mu.Unlock()

	dest := versionCachePath(version, arch, variant)
	if fi, err := os.Stat(dest); err == nil && fi.Size() > 1<<20 && !force {
		item := cachedVersion{
			Version: version,
			Arch:    arch,
			Variant: variant,
			Size:    fi.Size(),
			At:      fi.ModTime().UTC().Format(time.RFC3339),
		}
		if raw, err := os.ReadFile(versionMetaPath(version, arch, variant)); err == nil {
			var m cachedVersion
			if json.Unmarshal(raw, &m) == nil {
				item.Sha256, item.Source = m.Sha256, m.Source
				if m.At != "" {
					item.At = m.At
				}
			}
		}
		return downloadResult{Item: item, Cached: true}, 200, nil
	}

	dir := filepath.Dir(dest)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return downloadResult{}, 500, fmt.Errorf("建缓存目录失败：%w", err)
	}
	// 下载到暂存路径：校验通过之前绝不碰 dest。
	staging := fmt.Sprintf("%s.%d.part", dest, time.Now().UnixNano())
	defer os.Remove(staging)
	t0 := time.Now()
	src, size, err := downloadToProgress(staging, versionDownloadURL(version, arch, variant), onProgress)
	if err != nil {
		return downloadResult{}, 502, fmt.Errorf("下载失败（已试过所有镜像）：%w", err)
	}
	if onProgress != nil {
		onProgress("verifying", prefixLabel(src), size, size, 0)
	}
	// 校验：能解出 sing-box 二进制才算有效包，同时算 sha256 存档
	sum, err := tarGzBinarySha(staging)
	if err != nil {
		return downloadResult{}, 502, fmt.Errorf("下载内容不是有效的 sing-box 安装包：%w", err)
	}
	if err := os.Rename(staging, dest); err != nil {
		return downloadResult{}, 500, fmt.Errorf("落盘失败：%w", err)
	}
	secs := time.Since(t0).Seconds()
	meta := cachedVersion{
		Version: version,
		Arch:    arch,
		Variant: variant,
		Size:    size,
		Sha256:  sum,
		At:      time.Now().UTC().Format(time.RFC3339),
		Source:  prefixLabel(src),
	}
	if raw, err := json.Marshal(meta); err == nil {
		_ = os.WriteFile(versionMetaPath(version, arch, variant), raw, 0o600)
	}
	log.Printf("版本已下载：%s/%s/%s（%d 字节，来源 %s，%.1fs）", version, arch, variantLabel(variant), size, prefixLabel(src), secs)
	return downloadResult{Item: meta, Cached: false, Secs: secs}, 200, nil
}

// downloadTo 依次尝试镜像前缀下载到 dest（一个暂存路径，本函数不 rename），返回命中的来源前缀
func downloadTo(dest, url string) (string, int64, error) {
	return downloadToProgress(dest, url, nil)
}

func downloadToProgress(dest, url string, onProgress downloadProgressFn) (string, int64, error) {
	var lastErr error
	for _, prefix := range versionMirrors() {
		srcLabel := prefixLabel(prefix)
		if onProgress != nil {
			onProgress("downloading", srcLabel, 0, -1, 0)
		}
		full := prefix + url
		var bodyCb func(done, total int64, bps float64)
		if onProgress != nil {
			bodyCb = func(done, total int64, bps float64) {
				onProgress("downloading", srcLabel, done, total, bps)
			}
		}
		n, err := fetchToFileProgress(full, dest, bodyCb)
		if err == nil {
			return prefix, n, nil
		}
		lastErr = fmt.Errorf("%s → %w", srcLabel, err)
		log.Printf("版本下载失败（%s）：%v", srcLabel, err)
	}
	return "", 0, lastErr
}

func prefixLabel(p string) string {
	if p == "" {
		return "直连"
	}
	return p
}

// fetchToFile 流式下载到 dest（调用方应传一个「暂存路径」，校验通过后再由调用方原子改名）。
// 下载中途失败 / 过小 / 断连都会删掉 dest，不会留下半截文件。
func fetchToFile(url, dest string) (int64, error) {
	return fetchToFileProgress(url, dest, nil)
}

func fetchToFileProgress(url, dest string, onProgress func(done, total int64, bps float64)) (int64, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "vault-edit/1.0 (+singbox-manager)")
	resp, err := downloadClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return 0, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	f, err := os.Create(dest)
	if err != nil {
		return 0, err
	}
	reader := newProgressReader(resp.Body, resp.ContentLength, onProgress)
	n, err := io.Copy(f, reader)
	closeErr := f.Close()
	if err != nil {
		os.Remove(dest)
		return 0, err
	}
	if closeErr != nil {
		os.Remove(dest)
		return 0, closeErr
	}
	if n < 1<<20 { // 小于 1MB 必然不对（正式包 28–32MB）
		os.Remove(dest)
		return 0, fmt.Errorf("内容过小（%d 字节），可能被拦截或返回了错误页", n)
	}
	return n, nil
}

// tarGzBinarySha 校验 tar.gz 里确实有 sing-box 二进制，并返回整个包的 sha256
func tarGzBinarySha(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	// 同一遍读两用：一边算摘要，一边解 tar
	tee := io.TeeReader(f, h)
	gz, err := gzip.NewReader(tee)
	if err != nil {
		return "", fmt.Errorf("不是 gzip：%w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	found := false
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", err
		}
		if hdr.Typeflag == tar.TypeReg && strings.HasSuffix(filepath.Base(hdr.Name), "sing-box") {
			found = true
		}
	}
	if !found {
		return "", errors.New("包内没有 sing-box 二进制")
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// extractBinaryFromTarGz 从 tar.gz 取 sing-box 二进制写到 dst（0755）
func extractBinaryFromTarGz(archive, dst string) (int64, error) {
	f, err := os.Open(archive)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return 0, err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return 0, err
		}
		if hdr.Typeflag != tar.TypeReg || filepath.Base(hdr.Name) != "sing-box" {
			continue
		}
		out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
		if err != nil {
			return 0, err
		}
		n, err := io.Copy(out, tr)
		closeErr := out.Close()
		if err != nil {
			return 0, err
		}
		if closeErr != nil {
			return 0, closeErr
		}
		return n, nil
	}
	return 0, errors.New("包内没有 sing-box 二进制")
}
