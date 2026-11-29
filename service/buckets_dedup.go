package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"sort"
	"strings"
	"time"
)

const (
	dedupMaxKeywordUnique = 2000
	dedupMaxReturnItems   = 2000
)

// ruleDupOccurrence 规则条目在单个规则桶 JSON 中的精确位置。
// Line 和 Col 为 1-based UTF-16 坐标，可直接交给 Monaco 定位选中。
type ruleDupOccurrence struct {
	Bucket string `json:"bucket"`
	Line   int    `json:"line"`
	Col    int    `json:"col"`
	Length int    `json:"length"`
	Value  string `json:"value"`
	Kind   string `json:"kind"`
}

// ruleDupItem 单条查重结果：完全重复分组（exact）或被更宽泛规则覆盖（covered）。
type ruleDupItem struct {
	ID          string              `json:"id"`
	Type        string              `json:"type"`  // exact | covered
	Scope       string              `json:"scope"` // intra | cross | both
	Kind        string              `json:"kind"`  // domain | domain_suffix | domain_keyword | ip_cidr
	Norm        string              `json:"norm"`
	Occurrences []ruleDupOccurrence `json:"occurrences,omitempty"`
	Cover       *ruleDupOccurrence  `json:"cover,omitempty"`
	Target      *ruleDupOccurrence  `json:"target,omitempty"`
	Reason      string              `json:"reason"`
}

// ruleDupSummary 本次全量查重的统计摘要。
type ruleDupSummary struct {
	BucketsScanned      int      `json:"bucketsScanned"`
	EntriesScanned      int      `json:"entriesScanned"`
	ExactGroups         int      `json:"exactGroups"`
	IntraExactGroups    int      `json:"intraExactGroups"`
	CrossExactGroups    int      `json:"crossExactGroups"`
	CoveredCount        int      `json:"coveredCount"`
	IntraCoveredCount   int      `json:"intraCoveredCount"`
	CrossCoveredCount   int      `json:"crossCoveredCount"`
	ElapsedMs           int64    `json:"elapsedMs"`
	KeywordCheckSkipped bool     `json:"keywordCheckSkipped,omitempty"`
	Truncated           bool     `json:"truncated,omitempty"`
	ParseErrors         []string `json:"parseErrors,omitempty"`
}

type ruleDupResp struct {
	OK        bool           `json:"ok"`
	Algorithm string         `json:"algorithm"`
	Summary   ruleDupSummary `json:"summary"`
	Items     []ruleDupItem  `json:"items"`
}

type ruleDupReq struct {
	Drafts map[string]string `json:"drafts"`
}

type parsedRuleEntry struct {
	occ     ruleDupOccurrence
	norm    string
	prefix  netip.Prefix
	validIP bool
}

// buildLineStarts 记录归一化换行文本中每一行的起始字节偏移。
func buildLineStarts(normText string) []int {
	starts := make([]int, 1, 64)
	starts[0] = 0
	for i := 0; i < len(normText); i++ {
		if normText[i] == '\n' {
			starts = append(starts, i+1)
		}
	}
	return starts
}

func offsetToLineCol(normText string, lineStarts []int, byteOff int) (int, int) {
	if byteOff < 0 {
		byteOff = 0
	}
	if byteOff > len(normText) {
		byteOff = len(normText)
	}
	idx := sort.Search(len(lineStarts), func(i int) bool { return lineStarts[i] > byteOff }) - 1
	if idx < 0 {
		idx = 0
	}
	lineStart := lineStarts[idx]
	return idx + 1, utf16Len(normText[lineStart:byteOff]) + 1
}

// findStringSpan 从 prevOff 向前跳过 JSON 分隔符和空白定位字符串字面量引号范围，
// 结合 dec.InputOffset() 得到精准的 UTF-16 起止列号（不含双引号）。
func findStringSpan(normText string, prevOff, endOff int, decoded string) (innerStart, innerEnd int) {
	i := prevOff
	for i < len(normText) {
		switch normText[i] {
		case ' ', '\t', '\r', '\n', ',', ':':
			i++
			continue
		}
		break
	}
	if i < len(normText) && normText[i] == '"' {
		innerStart = i + 1
	} else {
		innerStart = prevOff
	}
	if endOff > innerStart && endOff <= len(normText) && normText[endOff-1] == '"' {
		innerEnd = endOff - 1
		return innerStart, innerEnd
	}
	guessEnd := innerStart + len(decoded)
	if guessEnd <= len(normText) && guessEnd >= innerStart {
		return innerStart, guessEnd
	}
	return innerStart, innerStart
}

func skipJSONValue(dec *json.Decoder, first json.Token) error {
	d, ok := first.(json.Delim)
	if !ok || (d != '{' && d != '[') {
		return nil
	}
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		if sub, isDelim := tok.(json.Delim); isDelim {
			switch sub {
			case '{', '[':
				depth++
			case '}', ']':
				depth--
			}
		}
	}
	return nil
}

// parseRuleBucketEntries 用流式 JSON 解析提取单桶 rules 数组中四类规则条目的精准行列坐标。
func parseRuleBucketEntries(bucket, text string) ([]ruleDupOccurrence, error) {
	normText := strings.ReplaceAll(text, "\r\n", "\n")
	lineStarts := buildLineStarts(normText)

	dec := json.NewDecoder(strings.NewReader(normText))
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	if d, ok := tok.(json.Delim); !ok || d != '{' {
		return nil, fmt.Errorf("根节点必须是 JSON 对象")
	}

	var out []ruleDupOccurrence
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, err
		}
		topKey, ok := keyTok.(string)
		if !ok {
			return nil, fmt.Errorf("JSON 键格式异常")
		}
		if topKey != "rules" {
			valTok, err := dec.Token()
			if err != nil {
				return nil, err
			}
			if err := skipJSONValue(dec, valTok); err != nil {
				return nil, err
			}
			continue
		}

		arrTok, err := dec.Token()
		if err != nil {
			return nil, err
		}
		if d, ok := arrTok.(json.Delim); !ok || d != '[' {
			if err := skipJSONValue(dec, arrTok); err != nil {
				return nil, err
			}
			continue
		}

		for dec.More() {
			ruleTok, err := dec.Token()
			if err != nil {
				return nil, err
			}
			if d, ok := ruleTok.(json.Delim); !ok || d != '{' {
				if err := skipJSONValue(dec, ruleTok); err != nil {
					return nil, err
				}
				continue
			}

			for dec.More() {
				rkTok, err := dec.Token()
				if err != nil {
					return nil, err
				}
				ruleKey, ok := rkTok.(string)
				if !ok {
					return nil, fmt.Errorf("规则键格式异常")
				}
				if !ruleKeys[ruleKey] {
					valTok, err := dec.Token()
					if err != nil {
						return nil, err
					}
					if err := skipJSONValue(dec, valTok); err != nil {
						return nil, err
					}
					continue
				}

				listTok, err := dec.Token()
				if err != nil {
					return nil, err
				}
				if d, ok := listTok.(json.Delim); !ok || d != '[' {
					if err := skipJSONValue(dec, listTok); err != nil {
						return nil, err
					}
					continue
				}

				for dec.More() {
					prevOff := int(dec.InputOffset())
					itemTok, err := dec.Token()
					if err != nil {
						return nil, err
					}
					endOff := int(dec.InputOffset())
					val, ok := itemTok.(string)
					if !ok {
						if err := skipJSONValue(dec, itemTok); err != nil {
							return nil, err
						}
						continue
					}
					innerStart, innerEnd := findStringSpan(normText, prevOff, endOff, val)
					line, col := offsetToLineCol(normText, lineStarts, innerStart)
					length := utf16Len(normText[innerStart:innerEnd])
					if length <= 0 {
						length = utf16Len(val)
					}
					out = append(out, ruleDupOccurrence{
						Bucket: bucket,
						Line:   line,
						Col:    col,
						Length: length,
						Value:  val,
						Kind:   ruleKey,
					})
				}
				if _, err := dec.Token(); err != nil { // ']'
					return nil, err
				}
			}
			if _, err := dec.Token(); err != nil { // '}'
				return nil, err
			}
		}
		if _, err := dec.Token(); err != nil { // ']'
			return nil, err
		}
	}
	if _, err := dec.Token(); err != nil { // '}'
		return nil, err
	}
	// 检查尾随非法字符（EOF 表示正常结束）
	if _, err := dec.Token(); err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	return out, nil
}

// normalizeRuleValue 对四类规则值做语义归一化（大小写、前后点、CIDR 网络地址掩码化）。
func normalizeRuleValue(kind, raw string) (norm string, prefix netip.Prefix, validIP bool) {
	s := strings.TrimSpace(raw)
	switch kind {
	case "domain":
		return strings.ToLower(strings.TrimRight(s, ".")), netip.Prefix{}, false
	case "domain_suffix":
		return strings.ToLower(strings.Trim(s, ".")), netip.Prefix{}, false
	case "domain_keyword":
		return strings.ToLower(s), netip.Prefix{}, false
	case "ip_cidr":
		if p, err := netip.ParsePrefix(s); err == nil {
			p = p.Masked()
			return p.String(), p, true
		}
		if addr, err := netip.ParseAddr(s); err == nil {
			addr = addr.Unmap()
			p := netip.PrefixFrom(addr, addr.BitLen())
			return p.String(), p, true
		}
		return strings.ToLower(s), netip.Prefix{}, false
	default:
		return strings.ToLower(s), netip.Prefix{}, false
	}
}

func reverseDomainLabels(normDomain string) []string {
	if normDomain == "" {
		return nil
	}
	parts := strings.Split(normDomain, ".")
	labels := make([]string, 0, len(parts))
	for i := len(parts) - 1; i >= 0; i-- {
		if parts[i] == "" {
			continue
		}
		labels = append(labels, parts[i])
	}
	return labels
}

type domainTrieNode struct {
	children map[string]*domainTrieNode
	owners   []ruleDupOccurrence
}

func insertDomainSuffixTrie(root *domainTrieNode, norm string, occ ruleDupOccurrence) {
	labels := reverseDomainLabels(norm)
	if len(labels) == 0 {
		return
	}
	cur := root
	for _, lbl := range labels {
		if cur.children == nil {
			cur.children = make(map[string]*domainTrieNode, 2)
		}
		next := cur.children[lbl]
		if next == nil {
			next = &domainTrieNode{}
			cur.children[lbl] = next
		}
		cur = next
	}
	cur.owners = append(cur.owners, occ)
}

func pickPreferredCoverer(owners []ruleDupOccurrence, targetBucket string) (ruleDupOccurrence, string, bool) {
	if len(owners) == 0 {
		return ruleDupOccurrence{}, "", false
	}
	for _, o := range owners {
		if o.Bucket == targetBucket {
			return o, "intra", true
		}
	}
	return owners[0], "cross", true
}

// findCoveringDomainSuffix 在倒序域名后缀 Trie 中查找覆盖 target 的最相关祖先节点。
// strict=true（目标也是 domain_suffix）仅匹配严格更宽泛祖先，避免同级与 Layer1 重复；
// 优先返回同桶内的最长后缀覆盖者，其次返回跨桶最长后缀覆盖者。
func findCoveringDomainSuffix(root *domainTrieNode, norm string, target ruleDupOccurrence, strict bool) (ruleDupOccurrence, string, bool) {
	labels := reverseDomainLabels(norm)
	if len(labels) == 0 {
		return ruleDupOccurrence{}, "", false
	}
	maxDepth := len(labels)
	if strict {
		maxDepth = len(labels) - 1
	}
	cur := root
	var bestIntra, bestCross *ruleDupOccurrence
	for depth := 1; depth <= maxDepth; depth++ {
		if cur.children == nil {
			break
		}
		next := cur.children[labels[depth-1]]
		if next == nil {
			break
		}
		cur = next
		if len(cur.owners) == 0 {
			continue
		}
		// sing-box 语义中 ".example.com" 不匹配裸根域名 "example.com"；仅严格子域才受覆盖。
		candidates := make([]ruleDupOccurrence, 0, len(cur.owners))
		for _, o := range cur.owners {
			if target.Kind == "domain" && depth == len(labels) && strings.HasPrefix(strings.TrimSpace(o.Value), ".") {
				continue
			}
			candidates = append(candidates, o)
		}
		if len(candidates) == 0 {
			continue
		}
		if occ, scope, ok := pickPreferredCoverer(candidates, target.Bucket); ok {
			copyOcc := occ
			if scope == "intra" {
				bestIntra = &copyOcc
			} else {
				bestCross = &copyOcc
			}
		}
	}
	if bestIntra != nil {
		return *bestIntra, "intra", true
	}
	if bestCross != nil {
		return *bestCross, "cross", true
	}
	return ruleDupOccurrence{}, "", false
}

type cidrTrieNode struct {
	child  [2]*cidrTrieNode
	owners []ruleDupOccurrence
}

func insertCIDRTrie(root *cidrTrieNode, p netip.Prefix, occ ruleDupOccurrence) {
	addrBytes := p.Masked().Addr().AsSlice()
	bits := p.Bits()
	cur := root
	for i := 0; i < bits; i++ {
		bit := (addrBytes[i/8] >> (7 - uint(i%8))) & 1
		if cur.child[bit] == nil {
			cur.child[bit] = &cidrTrieNode{}
		}
		cur = cur.child[bit]
	}
	cur.owners = append(cur.owners, occ)
}

func findCoveringCIDR(root *cidrTrieNode, p netip.Prefix, targetBucket string) (ruleDupOccurrence, string, bool) {
	addrBytes := p.Masked().Addr().AsSlice()
	bits := p.Bits()
	cur := root
	var bestIntra, bestCross *ruleDupOccurrence
	checkOwners := func(owners []ruleDupOccurrence) {
		if occ, scope, ok := pickPreferredCoverer(owners, targetBucket); ok {
			copyOcc := occ
			if scope == "intra" {
				bestIntra = &copyOcc
			} else {
				bestCross = &copyOcc
			}
		}
	}
	// 包含 /0 祖先节点
	if len(cur.owners) > 0 && bits > 0 {
		checkOwners(cur.owners)
	}
	// 严格真前缀（0 .. bits-1），同长度完全重复由 Layer1 处理
	for i := 0; i < bits-1; i++ {
		bit := (addrBytes[i/8] >> (7 - uint(i%8))) & 1
		next := cur.child[bit]
		if next == nil {
			break
		}
		cur = next
		if len(cur.owners) > 0 {
			checkOwners(cur.owners)
		}
	}
	if bestIntra != nil {
		return *bestIntra, "intra", true
	}
	if bestCross != nil {
		return *bestCross, "cross", true
	}
	return ruleDupOccurrence{}, "", false
}

// analyzeRuleSetDuplicates 执行 4 层去重与覆盖检测算法：
// Layer 1 哈希索引精确去重；Layer 2 倒序域名后缀 Trie 包含检测；
// Layer 3 IPv4/IPv6 二进制前缀树 CIDR 包含检测；Layer 4 关键词子串包含检测。
func analyzeRuleSetDuplicates(bucketTexts map[string]string) ruleDupResp {
	start := time.Now()
	buckets := make([]string, 0, len(bucketTexts))
	for b := range bucketTexts {
		buckets = append(buckets, b)
	}
	sort.Strings(buckets)

	var summary ruleDupSummary
	var entries []parsedRuleEntry
	for _, bucket := range buckets {
		occs, err := parseRuleBucketEntries(bucket, bucketTexts[bucket])
		if err != nil {
			summary.ParseErrors = append(summary.ParseErrors, fmt.Sprintf("%s: %s", bucket, err.Error()))
			continue
		}
		summary.BucketsScanned++
		for _, occ := range occs {
			norm, prefix, validIP := normalizeRuleValue(occ.Kind, occ.Value)
			if norm == "" {
				continue
			}
			summary.EntriesScanned++
			entries = append(entries, parsedRuleEntry{
				occ:     occ,
				norm:    norm,
				prefix:  prefix,
				validIP: validIP,
			})
		}
	}

	type exactKey struct {
		kind string
		norm string
	}
	exactGroups := make(map[exactKey][]ruleDupOccurrence, len(entries))
	domainSuffixTrie := &domainTrieNode{}
	v4Trie := &cidrTrieNode{}
	v6Trie := &cidrTrieNode{}
	kwOwners := make(map[string][]ruleDupOccurrence)

	for _, e := range entries {
		k := exactKey{kind: e.occ.Kind, norm: e.norm}
		exactGroups[k] = append(exactGroups[k], e.occ)
		switch e.occ.Kind {
		case "domain_suffix":
			insertDomainSuffixTrie(domainSuffixTrie, e.norm, e.occ)
		case "ip_cidr":
			if e.validIP {
				if e.prefix.Addr().Is4() {
					insertCIDRTrie(v4Trie, e.prefix, e.occ)
				} else {
					insertCIDRTrie(v6Trie, e.prefix, e.occ)
				}
			}
		case "domain_keyword":
			kwOwners[e.norm] = append(kwOwners[e.norm], e.occ)
		}
	}

	// 保持Trie内部 owners 排序确定性
	sortOccs := func(s []ruleDupOccurrence) {
		sort.Slice(s, func(i, j int) bool {
			if s[i].Bucket != s[j].Bucket {
				return s[i].Bucket < s[j].Bucket
			}
			if s[i].Line != s[j].Line {
				return s[i].Line < s[j].Line
			}
			return s[i].Col < s[j].Col
		})
	}

	items := make([]ruleDupItem, 0, 32)

	// Layer 1: Exact normalized duplicates
	for k, occs := range exactGroups {
		if len(occs) < 2 {
			continue
		}
		sortOccs(occs)
		bucketCounts := make(map[string]int, len(occs))
		hasIntra := false
		for _, o := range occs {
			bucketCounts[o.Bucket]++
			if bucketCounts[o.Bucket] >= 2 {
				hasIntra = true
			}
		}
		scope := "cross"
		if len(bucketCounts) == 1 {
			scope = "intra"
		} else if hasIntra {
			scope = "both"
		}
		summary.ExactGroups++
		if scope == "intra" || scope == "both" {
			summary.IntraExactGroups++
		}
		if scope == "cross" || scope == "both" {
			summary.CrossExactGroups++
		}
		var reason string
		switch scope {
		case "intra":
			reason = fmt.Sprintf("同一规则桶内重复出现 %d 次（%s）", len(occs), k.kind)
		case "cross":
			reason = fmt.Sprintf("跨 %d 个规则桶重复（%s）", len(bucketCounts), k.kind)
		default:
			reason = fmt.Sprintf("跨 %d 个规则桶重复，且同桶内也重复出现（%s）", len(bucketCounts), k.kind)
		}
		items = append(items, ruleDupItem{
			ID:          fmt.Sprintf("exact:%s:%s", k.kind, k.norm),
			Type:        "exact",
			Scope:       scope,
			Kind:        k.kind,
			Norm:        k.norm,
			Occurrences: occs,
			Reason:      reason,
		})
	}

	// Layer 2 & Layer 3: Domain Suffix Trie + IPv4/IPv6 CIDR Trie
	addCoveredItem := func(e parsedRuleEntry, cover ruleDupOccurrence, scope, reason string) {
		summary.CoveredCount++
		if scope == "intra" {
			summary.IntraCoveredCount++
		} else {
			summary.CrossCoveredCount++
		}
		coverCopy := cover
		targetCopy := e.occ
		items = append(items, ruleDupItem{
			ID:     fmt.Sprintf("covered:%s:%s:%s:%d:%d", e.occ.Kind, e.norm, e.occ.Bucket, e.occ.Line, e.occ.Col),
			Type:   "covered",
			Scope:  scope,
			Kind:   e.occ.Kind,
			Norm:   e.norm,
			Cover:  &coverCopy,
			Target: &targetCopy,
			Reason: reason,
		})
	}

	for _, e := range entries {
		switch e.occ.Kind {
		case "domain":
			if cover, scope, ok := findCoveringDomainSuffix(domainSuffixTrie, e.norm, e.occ, false); ok {
				addCoveredItem(e, cover, scope, fmt.Sprintf("已被 %s 中的 domain_suffix \"%s\" 覆盖", cover.Bucket, cover.Value))
			}
		case "domain_suffix":
			if cover, scope, ok := findCoveringDomainSuffix(domainSuffixTrie, e.norm, e.occ, true); ok {
				addCoveredItem(e, cover, scope, fmt.Sprintf("已被 %s 中更宽泛的 domain_suffix \"%s\" 覆盖", cover.Bucket, cover.Value))
			}
		case "ip_cidr":
			if !e.validIP {
				continue
			}
			trie := v6Trie
			if e.prefix.Addr().Is4() {
				trie = v4Trie
			}
			if cover, scope, ok := findCoveringCIDR(trie, e.prefix, e.occ.Bucket); ok {
				addCoveredItem(e, cover, scope, fmt.Sprintf("已被 %s 中更大网段 \"%s\" 包含", cover.Bucket, cover.Value))
			}
		}
	}

	// Layer 4: Domain Keyword Substring Containment (bounded by unique keyword count)
	if len(kwOwners) > dedupMaxKeywordUnique {
		summary.KeywordCheckSkipped = true
	} else if len(kwOwners) > 1 {
		uniqueKws := make([]string, 0, len(kwOwners))
		for kw, occs := range kwOwners {
			sortOccs(occs)
			kwOwners[kw] = occs
			uniqueKws = append(uniqueKws, kw)
		}
		sort.Slice(uniqueKws, func(i, j int) bool {
			if len(uniqueKws[i]) != len(uniqueKws[j]) {
				return len(uniqueKws[i]) < len(uniqueKws[j])
			}
			return uniqueKws[i] < uniqueKws[j]
		})
		for i := 1; i < len(uniqueKws); i++ {
			targetNorm := uniqueKws[i]
			targetOccs := kwOwners[targetNorm]
			for _, targetOcc := range targetOccs {
				var bestIntra, bestCross *ruleDupOccurrence
				for j := 0; j < i; j++ {
					cand := uniqueKws[j]
					if len(cand) >= len(targetNorm) {
						break
					}
					if !strings.Contains(targetNorm, cand) {
						continue
					}
					if cover, scope, ok := pickPreferredCoverer(kwOwners[cand], targetOcc.Bucket); ok {
						copyOcc := cover
						if scope == "intra" && bestIntra == nil {
							bestIntra = &copyOcc
							break // 已有最短同桶关键词覆盖者
						} else if scope == "cross" && bestCross == nil {
							bestCross = &copyOcc
						}
					}
				}
				if bestIntra != nil {
					addCoveredItem(parsedRuleEntry{occ: targetOcc, norm: targetNorm}, *bestIntra, "intra",
						fmt.Sprintf("已被 %s 中更短的 domain_keyword \"%s\" 包含", bestIntra.Bucket, bestIntra.Value))
				} else if bestCross != nil {
					addCoveredItem(parsedRuleEntry{occ: targetOcc, norm: targetNorm}, *bestCross, "cross",
						fmt.Sprintf("已被 %s 中更短的 domain_keyword \"%s\" 包含", bestCross.Bucket, bestCross.Value))
				}
			}
		}
	}

	scopeRank := func(s string) int {
		switch s {
		case "intra":
			return 0
		case "both":
			return 1
		default:
			return 2
		}
	}
	typeRank := func(t string) int {
		if t == "exact" {
			return 0
		}
		return 1
	}
	firstOcc := func(it ruleDupItem) ruleDupOccurrence {
		if it.Type == "exact" && len(it.Occurrences) > 0 {
			return it.Occurrences[0]
		}
		if it.Target != nil {
			return *it.Target
		}
		return ruleDupOccurrence{}
	}
	sort.Slice(items, func(i, j int) bool {
		if tr1, tr2 := typeRank(items[i].Type), typeRank(items[j].Type); tr1 != tr2 {
			return tr1 < tr2
		}
		if sr1, sr2 := scopeRank(items[i].Scope), scopeRank(items[j].Scope); sr1 != sr2 {
			return sr1 < sr2
		}
		if items[i].Kind != items[j].Kind {
			return items[i].Kind < items[j].Kind
		}
		o1, o2 := firstOcc(items[i]), firstOcc(items[j])
		if o1.Bucket != o2.Bucket {
			return o1.Bucket < o2.Bucket
		}
		if o1.Line != o2.Line {
			return o1.Line < o2.Line
		}
		if o1.Col != o2.Col {
			return o1.Col < o2.Col
		}
		return items[i].ID < items[j].ID
	})

	if len(items) > dedupMaxReturnItems {
		items = items[:dedupMaxReturnItems]
		summary.Truncated = true
	}

	summary.ElapsedMs = time.Since(start).Milliseconds()
	return ruleDupResp{
		OK:        true,
		Algorithm: "归一化哈希索引 + 倒序域名后缀 Trie + IPv4/IPv6 CIDR 二进制前缀树 + 关键词子串包含检测",
		Summary:   summary,
		Items:     items,
	}
}

// handleRuleSetDuplicates GET/POST /rule-set/duplicates
// 扫描全量规则桶（POST 可传入尚未发布的前端编辑草稿覆盖对应桶），返回重复与覆盖包含清单。
func handleRuleSetDuplicates(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}

	var req ruleDupReq
	if r.Method == http.MethodPost {
		if !readJSONLenient(w, r, &req) && r.ContentLength != 0 {
			fail(w, 400, "bad body")
			return
		}
	}

	fsys := currentShareFS()
	entries, err := fsys.List()
	if err != nil {
		fail(w, 503, "存储通道不可用："+errText(err))
		return
	}

	desc := fsys.Describe()
	bucketTexts := make(map[string]string, len(entries))
	for _, fi := range entries {
		if fi.IsDir() {
			continue
		}
		name := fi.Name()
		if !rsFileRe.MatchString(name) || !strings.HasSuffix(name, ".json") {
			continue
		}
		bucket := strings.TrimSuffix(name, ".json")
		if draft, ok := req.Drafts[bucket]; ok && len(draft) <= jsonBodyMax {
			bucketTexts[bucket] = draft
			continue
		}
		text, err := readRuleSetCached(fsys, desc, name, fi.Size(), fi.ModTime().UnixNano())
		if err != nil {
			continue
		}
		bucketTexts[bucket] = text
	}
	for bucket, draft := range req.Drafts {
		if !bucketRe.MatchString(bucket) || len(draft) > jsonBodyMax {
			continue
		}
		if _, exists := bucketTexts[bucket]; !exists {
			bucketTexts[bucket] = draft
		}
	}

	writeJSON(w, 200, analyzeRuleSetDuplicates(bucketTexts))
}
