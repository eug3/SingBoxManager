package main

import (
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

// bucketEntry 是 /rule-set/index 里的一条桶：名字 + .json/.srs 各自的大小与修改时间（缺哪个就省略）。
type bucketEntry struct {
	Name     string `json:"name"`
	JSONSize int64  `json:"jsonSize,omitempty"`
	JSONTime string `json:"jsonTime,omitempty"`
	SRSSize  int64  `json:"srsSize,omitempty"`
	SRSTime  string `json:"srsTime,omitempty"`
}

// handleRuleSetIndex 列出存储通道（NAS 桶目录）里的规则桶，供管理台下拉使用。
// 直接读目录而不是维护前端硬编码清单：桶的新增/删除/改名后页面自动跟上。
// 只回名字与文件元信息，不读内容；公开只读，口径与 /rule-set/<桶>.json 一致。
func handleRuleSetIndex(w http.ResponseWriter, r *http.Request) {
	fsys := currentShareFS()
	files, err := fsys.List()
	if err != nil {
		fail(w, 503, "存储通道不可用："+errText(err))
		return
	}
	byName := map[string]*bucketEntry{}
	for _, fi := range files {
		if fi.IsDir() {
			continue
		}
		name := fi.Name()
		if !rsFileRe.MatchString(name) {
			continue
		}
		base := strings.TrimSuffix(strings.TrimSuffix(name, ".json"), ".srs")
		e := byName[base]
		if e == nil {
			e = &bucketEntry{Name: base}
			byName[base] = e
		}
		mtime := fi.ModTime().UTC().Format(time.RFC3339)
		if strings.HasSuffix(name, ".json") {
			e.JSONSize, e.JSONTime = fi.Size(), mtime
		} else {
			e.SRSSize, e.SRSTime = fi.Size(), mtime
		}
	}
	list := make([]*bucketEntry, 0, len(byName))
	for _, e := range byName {
		list = append(list, e)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Name < list[j].Name })
	writeJSON(w, 200, map[string]any{"ok": true, "dir": fsys.Describe(), "buckets": list})
}

// bucketWriteAuth 桶写操作鉴权：管理台页面同源（与 /publish 同口径）或携带密钥（脚本）。
func bucketWriteAuth(w http.ResponseWriter, r *http.Request) bool {
	if publishAllowedOrigin(r) {
		return true
	}
	return routerAuth(w, r, "")
}

// emptyBucketDoc 新桶的初始内容：rules 为空（等用户在页面里填规则后再 /publish 编译 .srs）。
var emptyBucketDoc = []byte("{\n  \"version\": 1,\n  \"rules\": []\n}\n")

// handleRuleSetCreate 新建空桶：只写 <桶>.json，不生成 .srs（空规则无法编译）。
// 鉴权与删除同口径（VAULT_KEY 或路由 clash 密钥）；重名返回 409。
func handleRuleSetCreate(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !bucketWriteAuth(w, r) {
		return
	}
	var req struct {
		Bucket string `json:"bucket"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		fail(w, 400, "bad json")
		return
	}
	name := strings.TrimSpace(req.Bucket)
	if !bucketRe.MatchString(name) {
		fail(w, 400, "桶名不合法："+name+"（只能是 rs-小写字母/数字/- 或 bard-domains）")
		return
	}
	fsys := currentShareFS()
	file := name + ".json"
	if _, err := fsys.Stat(file); err == nil {
		fail(w, 409, "桶已存在："+name)
		return
	}
	if err := fsys.WriteFile(file, emptyBucketDoc); err != nil {
		fail(w, 502, "写入失败："+errText(err))
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "bucket": name})
}

// handleRuleSetRename 重命名桶：.json 与 .srs 一起搬（.srs 不存在就只搬 .json）。
// 鉴权同新建；目标已存在返回 409。先读旧→写新→删旧，失败时按 step 回明确错误。
func handleRuleSetRename(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !bucketWriteAuth(w, r) {
		return
	}
	var req struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		fail(w, 400, "bad json")
		return
	}
	from, to := strings.TrimSpace(req.From), strings.TrimSpace(req.To)
	if !bucketRe.MatchString(from) || !bucketRe.MatchString(to) {
		fail(w, 400, "桶名不合法："+from+" → "+to)
		return
	}
	if from == to {
		fail(w, 400, "新旧桶名相同")
		return
	}
	fsys := currentShareFS()
	if _, err := fsys.Stat(from + ".json"); err != nil {
		fail(w, 404, "源桶不存在："+from)
		return
	}
	if _, err := fsys.Stat(to + ".json"); err == nil {
		fail(w, 409, "目标桶已存在："+to)
		return
	}
	// .json：只有源存在时才会走到这里
	data, _, err := fsys.ReadFile(from + ".json")
	if err != nil {
		fail(w, 502, "读取源 json 失败："+errText(err))
		return
	}
	if err := fsys.WriteFile(to+".json", data); err != nil {
		fail(w, 502, "写入新 json 失败："+errText(err))
		return
	}
	if err := fsys.Remove(from + ".json"); err != nil {
		fail(w, 502, "新 json 已写入，但删旧 json 失败："+errText(err))
		return
	}
	// .srs：有就一起搬，没有不影响结果
	if srs, _, err := fsys.ReadFile(from + ".srs"); err == nil {
		if err := fsys.WriteFile(to+".srs", srs); err != nil {
			fail(w, 502, "json 已改名，但写新 srs 失败："+errText(err))
			return
		}
		if err := fsys.Remove(from + ".srs"); err != nil {
			fail(w, 502, "json/srs 已改名，但删旧 srs 失败："+errText(err))
			return
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "from": from, "to": to})
}

// ---- 多文件关键字检索（GET /rule-set/search）----

// ruleSearchMatch 单个匹配行信息（line/col 均为 1-based，col 与 matchStart/matchLen 按 UTF-16 码元对齐 Monaco/JS）
type ruleSearchMatch struct {
	Line       int    `json:"line"`
	Col        int    `json:"col"`
	Length     int    `json:"length"`
	Text       string `json:"text"`
	MatchStart int    `json:"matchStart"`
	MatchLen   int    `json:"matchLen"`
}

// ruleSearchFile 单文件检索命中摘要
type ruleSearchFile struct {
	Bucket  string            `json:"bucket"`
	Total   int               `json:"total"`
	Matches []ruleSearchMatch `json:"matches"`
}

type cachedRuleFile struct {
	size        int64
	modUnixNano int64
	text        string
}

var (
	ruleSearchCacheMu sync.Mutex
	ruleSearchCache   = map[string]cachedRuleFile{}
)

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// makeSearchPreview 生成裁剪前导空白与超长行窗口的摘要文本，并返回高亮起止（UTF-16 偏移）
func makeSearchPreview(line string, byteStart, byteEnd int) (string, int, int) {
	trimLeft := 0
	for trimLeft < len(line) && (line[trimLeft] == ' ' || line[trimLeft] == '\t') {
		trimLeft++
	}
	if trimLeft > byteStart {
		trimLeft = byteStart
	}
	trimmed := line[trimLeft:]
	relStart := byteStart - trimLeft
	relEnd := byteEnd - trimLeft

	runes := []rune(trimmed)
	runeStart := utf8.RuneCountInString(trimmed[:relStart])
	runeEnd := runeStart + utf8.RuneCountInString(trimmed[relStart:relEnd])

	const maxPreviewRunes = 160
	winStart, winEnd := 0, len(runes)
	if len(runes) > maxPreviewRunes {
		winStart = runeStart - 40
		if winStart < 0 {
			winStart = 0
		}
		winEnd = winStart + maxPreviewRunes
		if winEnd > len(runes) {
			winEnd = len(runes)
			winStart = winEnd - maxPreviewRunes
			if winStart < 0 {
				winStart = 0
			}
		}
		if winStart > runeStart {
			winStart = runeStart
			winEnd = winStart + maxPreviewRunes
			if winEnd > len(runes) {
				winEnd = len(runes)
			}
		}
	}

	prefix := ""
	if winStart > 0 {
		prefix = "…"
	}
	suffix := ""
	if winEnd < len(runes) {
		suffix = "…"
	}
	sliceRunes := runes[winStart:winEnd]
	hitStartRune := runeStart - winStart
	hitEndRune := runeEnd - winStart
	if hitEndRune > len(sliceRunes) {
		hitEndRune = len(sliceRunes)
	}
	text := prefix + string(sliceRunes) + suffix
	matchStart := utf16Len(prefix) + utf16Len(string(sliceRunes[:hitStartRune]))
	matchLen := utf16Len(string(sliceRunes[hitStartRune:hitEndRune]))
	return text, matchStart, matchLen
}

func compileSearchRegexp(query string, caseSensitive, useRegex bool) (*regexp.Regexp, error) {
	pat := query
	if !useRegex {
		pat = regexp.QuoteMeta(query)
	}
	if !caseSensitive {
		pat = "(?i)" + pat
	}
	return regexp.Compile(pat)
}

// searchRuleSetText 在单文件文本中检索所有行内匹配（纯函数）；忽略零宽匹配并按 maxPerFile 限制返回明细数
func searchRuleSetText(text, query string, caseSensitive, useRegex bool, maxPerFile int) ([]ruleSearchMatch, int, error) {
	re, err := compileSearchRegexp(query, caseSensitive, useRegex)
	if err != nil {
		return nil, 0, err
	}
	norm := strings.ReplaceAll(text, "\r\n", "\n")
	lines := strings.Split(norm, "\n")
	matches := make([]ruleSearchMatch, 0, 8)
	total := 0
	for idx, line := range lines {
		locs := re.FindAllStringIndex(line, -1)
		for _, loc := range locs {
			if loc[0] == loc[1] {
				continue // 防零宽正则（如 a* / ^）产生空命中
			}
			total++
			if maxPerFile > 0 && len(matches) >= maxPerFile {
				continue
			}
			preview, mStart, mLen := makeSearchPreview(line, loc[0], loc[1])
			matches = append(matches, ruleSearchMatch{
				Line:       idx + 1,
				Col:        utf16Len(line[:loc[0]]) + 1,
				Length:     utf16Len(line[loc[0]:loc[1]]),
				Text:       preview,
				MatchStart: mStart,
				MatchLen:   mLen,
			})
		}
	}
	return matches, total, nil
}

func readRuleSetCached(fsys ShareFS, desc, name string, size, modUnixNano int64) (string, error) {
	key := desc + "\x00" + name
	ruleSearchCacheMu.Lock()
	if ent, ok := ruleSearchCache[key]; ok && ent.size == size && ent.modUnixNano == modUnixNano {
		ruleSearchCacheMu.Unlock()
		return ent.text, nil
	}
	ruleSearchCacheMu.Unlock()

	data, info, err := fsys.ReadFile(name)
	if err != nil {
		return "", err
	}
	text := string(data)
	actualSize := int64(len(data))
	actualMod := modUnixNano
	if info != nil {
		actualSize = info.Size()
		actualMod = info.ModTime().UnixNano()
	}
	ruleSearchCacheMu.Lock()
	ruleSearchCache[key] = cachedRuleFile{size: actualSize, modUnixNano: actualMod, text: text}
	ruleSearchCacheMu.Unlock()
	return text, nil
}

// handleRuleSetSearch GET /rule-set/search?q=&case=0|1&regex=0|1&limit=500
func handleRuleSetSearch(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	q := r.URL.Query().Get("q")
	if q == "" {
		fail(w, 400, "请输入检索关键字")
		return
	}
	if utf8.RuneCountInString(q) > 200 {
		fail(w, 400, "检索关键字过长（最多 200 字符）")
		return
	}
	caseSensitive := r.URL.Query().Get("case") == "1"
	useRegex := r.URL.Query().Get("regex") == "1"
	if _, err := compileSearchRegexp(q, caseSensitive, useRegex); err != nil {
		fail(w, 400, "正则表达式不合法："+err.Error())
		return
	}
	limit := int(parseIntPrefix(r.URL.Query().Get("limit")))
	if limit <= 0 {
		limit = 500
	} else if limit > 2000 {
		limit = 2000
	}
	const perFileCap = 100

	fsys := currentShareFS()
	entries, err := fsys.List()
	if err != nil {
		fail(w, 503, "存储通道不可用："+errText(err))
		return
	}

	type jsonTarget struct {
		name        string
		bucket      string
		size        int64
		modUnixNano int64
	}
	desc := fsys.Describe()
	targets := make([]jsonTarget, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for _, fi := range entries {
		if fi.IsDir() {
			continue
		}
		name := fi.Name()
		if !rsFileRe.MatchString(name) || !strings.HasSuffix(name, ".json") {
			continue
		}
		seen[desc+"\x00"+name] = true
		targets = append(targets, jsonTarget{
			name:        name,
			bucket:      strings.TrimSuffix(name, ".json"),
			size:        fi.Size(),
			modUnixNano: fi.ModTime().UnixNano(),
		})
	}
	sort.Slice(targets, func(i, j int) bool { return targets[i].bucket < targets[j].bucket })

	// 清理已删除桶的缓存条目
	prefix := desc + "\x00"
	ruleSearchCacheMu.Lock()
	for k := range ruleSearchCache {
		if strings.HasPrefix(k, prefix) && !seen[k] {
			delete(ruleSearchCache, k)
		}
	}
	ruleSearchCacheMu.Unlock()

	files := make([]ruleSearchFile, 0, 8)
	totalFiles := 0
	totalMatches := 0
	scannedFiles := 0
	collected := 0
	truncated := false

	for _, t := range targets {
		text, err := readRuleSetCached(fsys, desc, t.name, t.size, t.modUnixNano)
		if err != nil {
			continue
		}
		scannedFiles++
		rem := limit - collected
		if rem <= 0 {
			truncated = true
			break
		}
		capForFile := perFileCap
		if rem < capForFile {
			capForFile = rem
		}
		matches, fileTotal, err := searchRuleSetText(text, q, caseSensitive, useRegex, capForFile)
		if err != nil || fileTotal == 0 {
			continue
		}
		totalFiles++
		totalMatches += fileTotal
		collected += len(matches)
		if fileTotal > len(matches) {
			truncated = true
		}
		files = append(files, ruleSearchFile{
			Bucket:  t.bucket,
			Total:   fileTotal,
			Matches: matches,
		})
		if collected >= limit {
			truncated = true
			break
		}
	}

	writeJSON(w, 200, map[string]any{
		"ok":           true,
		"query":        q,
		"totalFiles":   totalFiles,
		"totalMatches": totalMatches,
		"scannedFiles": scannedFiles,
		"truncated":    truncated,
		"files":        files,
	})
}
