package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func extractUTF16Span(t *testing.T, text string, occ ruleDupOccurrence) string {
	t.Helper()
	norm := strings.ReplaceAll(text, "\r\n", "\n")
	lines := strings.Split(norm, "\n")
	if occ.Line < 1 || occ.Line > len(lines) {
		t.Fatalf("line out of bounds: %+v (total %d)", occ, len(lines))
	}
	u16 := utf16.Encode([]rune(lines[occ.Line-1]))
	start := occ.Col - 1
	end := start + occ.Length
	if start < 0 || end > len(u16) || start >= end {
		t.Fatalf("col/length out of bounds: %+v line=%q (u16Len=%d)", occ, lines[occ.Line-1], len(u16))
	}
	return string(utf16.Decode(u16[start:end]))
}

func TestParseRuleBucketEntries_ExactUTF16Positions(t *testing.T) {
	doc := `{
  "version": 1,
  "note": "🚀中文标签",
  "rules": [
    {
      "domain": ["Alpha.COM.", "beta.org"],
      "domain_suffix": ["🚀.example.com"],
      "ip_cidr": ["1.1.1.5/24"]
    }
  ]
}
`
	occs, err := parseRuleBucketEntries("rs-test", doc)
	if err != nil {
		t.Fatalf("parseRuleBucketEntries 失败：%v", err)
	}
	if len(occs) != 4 {
		t.Fatalf("期望 4 条条目，实际 %d: %+v", len(occs), occs)
	}
	for _, occ := range occs {
		got := extractUTF16Span(t, doc, occ)
		if got != occ.Value {
			t.Fatalf("UTF-16 坐标切片 %q != 原值 %q (%+v)", got, occ.Value, occ)
		}
	}
	// 验证带 emoji 的第 7 行列号计算：`"domain_suffix": ["🚀.example.com"]`
	// `      "domain_suffix": ["` 共有 25 个 UTF-16 码元 → col = 26
	if occs[2].Line != 7 || occs[2].Col != 26 {
		t.Fatalf("意外坐标：%+v", occs[2])
	}
}

func TestAnalyzeRuleSetDuplicates_FourLayers(t *testing.T) {
	buckets := map[string]string{
		"rs-a": `{
  "version": 1,
  "rules": [
    {
      "domain": ["Example.COM.", "example.com", "api.github.com", "sub.dotonly.org", "dotonly.org"],
      "domain_suffix": ["github.com", "gist.github.com", ".dotonly.org", "SHARED.net"],
      "domain_keyword": ["google", "googleapis"],
      "ip_cidr": ["10.0.0.0/8", "10.1.0.5/16", "1.1.1.1", "2001:db8::/32", "2001:db8:abcd::/48"]
    }
  ]
}`,
		"rs-b": `{
  "version": 1,
  "rules": [
    {
      "domain": ["example.com", "mail.github.com"],
      "domain_suffix": [".shared.net"],
      "domain_keyword": ["googletagmanager"],
      "ip_cidr": ["1.1.1.1/32", "10.2.3.4/24"]
    }
  ]
}`,
		"rs-bad": `{invalid json`,
	}

	resp := analyzeRuleSetDuplicates(buckets)
	if !resp.OK {
		t.Fatal("OK 应为 true")
	}
	if resp.Summary.BucketsScanned != 2 {
		t.Fatalf("BucketsScanned = %d, want 2 (parseErrors=%v)", resp.Summary.BucketsScanned, resp.Summary.ParseErrors)
	}
	if len(resp.Summary.ParseErrors) != 1 || !strings.HasPrefix(resp.Summary.ParseErrors[0], "rs-bad:") {
		t.Fatalf("应记录坏桶 ParseErrors，实际 %v", resp.Summary.ParseErrors)
	}

	findExact := func(kind, norm string) *ruleDupItem {
		for i := range resp.Items {
			it := &resp.Items[i]
			if it.Type == "exact" && it.Kind == kind && it.Norm == norm {
				return it
			}
		}
		return nil
	}
	findCovered := func(kind, bucket, val string) *ruleDupItem {
		for i := range resp.Items {
			it := &resp.Items[i]
			if it.Type == "covered" && it.Kind == kind && it.Target != nil && it.Target.Bucket == bucket && it.Target.Value == val {
				return it
			}
		}
		return nil
	}

	// 1) both（rs-a 内重复两次 + rs-b 出现一次，且做尾点/大小写归一化）
	if ex := findExact("domain", "example.com"); ex == nil || ex.Scope != "both" || len(ex.Occurrences) != 3 {
		t.Fatalf("example.com 应识别为 scope=both 3 处：%#v", ex)
	}
	// 2) cross（SHARED.net vs .shared.net 归一化为 shared.net）
	if ex := findExact("domain_suffix", "shared.net"); ex == nil || ex.Scope != "cross" || len(ex.Occurrences) != 2 {
		t.Fatalf("shared.net 应识别为 scope=cross 2 处：%#v", ex)
	}
	// 3) cross IP（1.1.1.1 vs 1.1.1.1/32 归一化为 1.1.1.1/32）
	if ex := findExact("ip_cidr", "1.1.1.1/32"); ex == nil || ex.Scope != "cross" || len(ex.Occurrences) != 2 {
		t.Fatalf("1.1.1.1/32 应识别为 scope=cross 2 处：%#v", ex)
	}

	// 4) Layer 2: 倒序域名后缀 Trie 覆盖
	if cov := findCovered("domain", "rs-a", "api.github.com"); cov == nil || cov.Scope != "intra" || cov.Cover.Value != "github.com" {
		t.Fatalf("api.github.com 应被同桶 github.com 覆盖：%#v", cov)
	}
	if cov := findCovered("domain_suffix", "rs-a", "gist.github.com"); cov == nil || cov.Scope != "intra" || cov.Cover.Value != "github.com" {
		t.Fatalf("gist.github.com 应被同桶 github.com 覆盖：%#v", cov)
	}
	if cov := findCovered("domain", "rs-b", "mail.github.com"); cov == nil || cov.Scope != "cross" || cov.Cover.Bucket != "rs-a" {
		t.Fatalf("mail.github.com 应被 rs-a 覆盖：%#v", cov)
	}
	// sing-box ".dotonly.org" 不应误覆盖根域名 domain "dotonly.org"，但应覆盖 "sub.dotonly.org"
	if cov := findCovered("domain", "rs-a", "dotonly.org"); cov != nil {
		t.Fatalf("带前导点的 .dotonly.org 不应误覆盖裸根域名 dotonly.org：%#v", cov)
	}
	if cov := findCovered("domain", "rs-a", "sub.dotonly.org"); cov == nil || cov.Scope != "intra" {
		t.Fatalf("sub.dotonly.org 应被 .dotonly.org 覆盖：%#v", cov)
	}

	// 5) Layer 3: IPv4 / IPv6 二进制前缀树包含检测
	if cov := findCovered("ip_cidr", "rs-a", "10.1.0.5/16"); cov == nil || cov.Scope != "intra" || cov.Cover.Value != "10.0.0.0/8" {
		t.Fatalf("10.1.0.5/16 应被 10.0.0.0/8 覆盖：%#v", cov)
	}
	if cov := findCovered("ip_cidr", "rs-b", "10.2.3.4/24"); cov == nil || cov.Scope != "cross" || cov.Cover.Bucket != "rs-a" {
		t.Fatalf("10.2.3.4/24 应被 rs-a 的 10.0.0.0/8 覆盖：%#v", cov)
	}
	if cov := findCovered("ip_cidr", "rs-a", "2001:db8:abcd::/48"); cov == nil || cov.Scope != "intra" || cov.Cover.Value != "2001:db8::/32" {
		t.Fatalf("IPv6 子网应被 2001:db8::/32 覆盖：%#v", cov)
	}

	// 6) Layer 4: domain_keyword 子串包含检测
	if cov := findCovered("domain_keyword", "rs-a", "googleapis"); cov == nil || cov.Scope != "intra" || cov.Cover.Value != "google" {
		t.Fatalf("googleapis 应被同桶 google 关键词覆盖：%#v", cov)
	}
	if cov := findCovered("domain_keyword", "rs-b", "googletagmanager"); cov == nil || cov.Scope != "cross" || cov.Cover.Bucket != "rs-a" {
		t.Fatalf("googletagmanager 应被 rs-a 的 google 关键词覆盖：%#v", cov)
	}
}

func TestHandleRuleSetDuplicates_AuthAndDraftOverlay(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "rs-one.json"), []byte(`{"version":1,"rules":[{"domain":["a.com"]}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "rs-two.json"), []byte(`{"version":1,"rules":[{"domain":["b.com"]}]}`), 0o644); err != nil {
		t.Fatal(err)
	}

	shareFSMu.Lock()
	oldFS := shareFS
	shareFS = &localShare{dir: dir}
	shareFSMu.Unlock()
	oldKey := vaultKey
	vaultKey = "test-dedup-key"
	t.Cleanup(func() {
		shareFSMu.Lock()
		shareFS = oldFS
		shareFSMu.Unlock()
		vaultKey = oldKey
	})

	// 1) 未鉴权 → 401
	{
		req := httptest.NewRequest(http.MethodGet, "/rule-set/duplicates", nil)
		rec := httptest.NewRecorder()
		handleRuleSetDuplicates(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("未登录调用应回 401，实际 %d", rec.Code)
		}
	}

	// 2) GET 已鉴权 → 无重复
	{
		req := httptest.NewRequest(http.MethodGet, "/rule-set/duplicates", nil)
		req.Header.Set("X-Vault-Key", "test-dedup-key")
		rec := httptest.NewRecorder()
		handleRuleSetDuplicates(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET 期望 200，实际 %d: %s", rec.Code, rec.Body.String())
		}
		var body ruleDupResp
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Summary.BucketsScanned != 2 || len(body.Items) != 0 {
			t.Fatalf("初始应无重复：%+v", body)
		}
	}

	// 3) POST 传入前端未保存草稿（使 rs-two 与 rs-one 重叠，并忽略非法桶名）
	{
		payload := `{"drafts":{"rs-two":"{\"version\":1,\"rules\":[{\"domain\":[\"a.com\",\"b.com\"]}]}","../evil":"{\"version\":1,\"rules\":[{\"domain\":[\"a.com\"]}]}"}}`
		req := httptest.NewRequest(http.MethodPost, "/rule-set/duplicates", bytes.NewBufferString(payload))
		req.Header.Set("X-Vault-Key", "test-dedup-key")
		rec := httptest.NewRecorder()
		handleRuleSetDuplicates(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST 期望 200，实际 %d: %s", rec.Code, rec.Body.String())
		}
		var body ruleDupResp
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Summary.BucketsScanned != 2 || body.Summary.CrossExactGroups != 1 || len(body.Items) != 1 {
			t.Fatalf("草稿叠加查重结果异常：%+v", body)
		}
	}
}
