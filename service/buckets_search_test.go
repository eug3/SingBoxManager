package main

// buckets_search_test.go — 规则桶多文件检索（纯匹配、UTF-16 列号、零宽正则防护、摘要窗口与本地目录端到端缓存）

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestSearchRuleSetText_PlainAndCase(t *testing.T) {
	doc := "{\n  \"version\": 1,\n  \"rules\": [\n    {\"domain_suffix\": [\"Google.com\", \"mail.google.com\"]}\n  ]\n}\n"

	// 大小写不敏感：同行命中 2 次
	m, total, err := searchRuleSetText(doc, "google", false, false, 100)
	if err != nil {
		t.Fatalf("检索失败：%v", err)
	}
	if total != 2 || len(m) != 2 {
		t.Fatalf("期望命中 2 处，实际 total=%d len=%d (%+v)", total, len(m), m)
	}
	if m[0].Line != 4 || m[0].Col != 25 || m[0].Length != 6 {
		t.Fatalf("首处坐标不对：%+v", m[0])
	}
	if m[1].Line != 4 || m[1].Col != 44 || m[1].Length != 6 {
		t.Fatalf("第二处坐标不对：%+v", m[1])
	}

	// 大小写敏感：只命中 mail.google.com
	m2, total2, err := searchRuleSetText(doc, "google", true, false, 100)
	if err != nil {
		t.Fatalf("大小写敏感检索失败：%v", err)
	}
	if total2 != 1 || len(m2) != 1 || m2[0].Col != 44 {
		t.Fatalf("大小写敏感结果不对：total=%d %+v", total2, m2)
	}
}

func TestSearchRuleSetText_UnicodeUTF16Col(t *testing.T) {
	// 代理对 emoji（2 个 UTF-16 码元）与中文字符放在关键字前面
	line := `  "🚀中文": "openai.com"`
	m, total, err := searchRuleSetText(line, "openai", false, false, 100)
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(m) != 1 {
		t.Fatalf("期望命中 1 处，实际 %d", total)
	}
	// `  "🚀中文": "` = 2 spaces + 1 quote + 2 (rocket) + 2 (中文) + 1 quote + 2 (`: `) + 1 quote = 11 UTF-16 code units -> 1-based col = 12
	if m[0].Col != 12 || m[0].Length != 6 {
		t.Fatalf("UTF-16 列号或长度错误：col=%d len=%d (期望 12, 6)", m[0].Col, m[0].Length)
	}
	// 验证 preview 里的 matchStart/matchLen 按 UTF-16 切片确实就是 "openai"
	u16 := utf16.Encode([]rune(m[0].Text))
	gotHit := string(utf16.Decode(u16[m[0].MatchStart : m[0].MatchStart+m[0].MatchLen]))
	if gotHit != "openai" {
		t.Fatalf("preview 高亮切片=%q，期望 \"openai\"（text=%q start=%d len=%d）",
			gotHit, m[0].Text, m[0].MatchStart, m[0].MatchLen)
	}
}

func TestSearchRuleSetText_RegexAndZeroWidthGuard(t *testing.T) {
	doc := "alpha.example.com\nbeta.example.org\n"

	// 合法正则
	m, total, err := searchRuleSetText(doc, `example\.(com|org)`, false, true, 100)
	if err != nil || total != 2 || len(m) != 2 {
		t.Fatalf("正则检索结果不对：total=%d err=%v %+v", total, err, m)
	}

	// 非法正则应报错
	if _, _, err := searchRuleSetText(doc, `[unclosed`, false, true, 100); err == nil {
		t.Fatal("非法正则应返回 error")
	}

	// 零宽正则（a* / ^）不能产生空命中或死循环
	mZero, totalZero, err := searchRuleSetText("bcd\n", `a*`, false, true, 100)
	if err != nil {
		t.Fatal(err)
	}
	if totalZero != 0 || len(mZero) != 0 {
		t.Fatalf("纯零宽匹配不应产生空命中，实际 total=%d %+v", totalZero, mZero)
	}
}

func TestSearchRuleSetText_LongLinePreviewAndCap(t *testing.T) {
	longPrefix := strings.Repeat("a", 120)
	longSuffix := strings.Repeat("b", 120)
	line := "    " + longPrefix + "TARGET_KEY" + longSuffix
	m, total, err := searchRuleSetText(line, "target_key", false, false, 100)
	if err != nil || total != 1 || len(m) != 1 {
		t.Fatalf("长行检索失败：total=%d err=%v", total, err)
	}
	if !strings.Contains(m[0].Text, "TARGET_KEY") || !strings.HasPrefix(m[0].Text, "…") {
		t.Fatalf("长行摘要应含窗口省略与目标串：%q", m[0].Text)
	}
	u16 := utf16.Encode([]rune(m[0].Text))
	got := string(utf16.Decode(u16[m[0].MatchStart : m[0].MatchStart+m[0].MatchLen]))
	if got != "TARGET_KEY" {
		t.Fatalf("长行高亮偏移错误：%q", got)
	}

	// maxPerFile 上限截断明细但保留 total
	many := strings.Repeat("\"hit.com\",\n", 10)
	mCap, totalCap, err := searchRuleSetText(many, "hit.com", false, false, 3)
	if err != nil {
		t.Fatal(err)
	}
	if totalCap != 10 || len(mCap) != 3 {
		t.Fatalf("maxPerFile 应截断为 3 且保留 total=10：len=%d total=%d", len(mCap), totalCap)
	}
}

func TestHandleRuleSetSearch_LocalShare(t *testing.T) {
	dir := t.TempDir()
	// 写入两个有效桶、一个同名 .srs 二进制（必须忽略）、一个非桶文件（必须忽略）
	if err := os.WriteFile(filepath.Join(dir, "rs-tg.json"), []byte(`{"version":1,"rules":[{"domain_suffix":["telegram.org","t.me"]}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "rs-tg.srs"), []byte("telegram.org binary srs should be ignored"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "rs-ai.json"), []byte(`{"version":1,"rules":[{"domain_suffix":["openai.com","telegram.org"]}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "other.json"), []byte(`{"note":"telegram.org"}`), 0o644); err != nil {
		t.Fatal(err)
	}

	shareFSMu.Lock()
	oldFS := shareFS
	shareFS = &localShare{dir: dir}
	shareFSMu.Unlock()
	t.Cleanup(func() {
		shareFSMu.Lock()
		shareFS = oldFS
		shareFSMu.Unlock()
	})

	// 1) 空关键字 → 400
	{
		req := httptest.NewRequest(http.MethodGet, "/rule-set/search", nil)
		rec := httptest.NewRecorder()
		handleRuleSetSearch(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("空关键字应回 400，实际 %d", rec.Code)
		}
	}

	// 2) 非法正则 → 400
	{
		req := httptest.NewRequest(http.MethodGet, "/rule-set/search?q=[bad&regex=1", nil)
		rec := httptest.NewRecorder()
		handleRuleSetSearch(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("非法正则应回 400，实际 %d", rec.Code)
		}
	}

	// 3) 正常检索：按桶名升序（rs-ai、rs-tg），不扫 .srs 与 other.json
	{
		req := httptest.NewRequest(http.MethodGet, "/rule-set/search?q=telegram.org", nil)
		rec := httptest.NewRecorder()
		handleRuleSetSearch(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("期望 200，实际 %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			OK           bool             `json:"ok"`
			TotalFiles   int              `json:"totalFiles"`
			TotalMatches int              `json:"totalMatches"`
			ScannedFiles int              `json:"scannedFiles"`
			Files        []ruleSearchFile `json:"files"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if !body.OK || body.ScannedFiles != 2 || body.TotalFiles != 2 || body.TotalMatches != 2 {
			t.Fatalf("检索统计异常：%+v", body)
		}
		if body.Files[0].Bucket != "rs-ai" || body.Files[1].Bucket != "rs-tg" {
			t.Fatalf("排序结果异常：%+v", body.Files)
		}
	}

	// 4) 文件修改后（大小/时间变化）缓存必须自动刷新
	if err := os.WriteFile(filepath.Join(dir, "rs-ai.json"), []byte(`{"version":1,"rules":[{"domain_suffix":["claude.ai","anthropic.com"]}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	{
		req := httptest.NewRequest(http.MethodGet, "/rule-set/search?q=claude.ai", nil)
		rec := httptest.NewRecorder()
		handleRuleSetSearch(rec, req)
		var body struct {
			TotalFiles   int              `json:"totalFiles"`
			TotalMatches int              `json:"totalMatches"`
			Files        []ruleSearchFile `json:"files"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.TotalFiles != 1 || body.TotalMatches != 1 || body.Files[0].Bucket != "rs-ai" {
			t.Fatalf("修改文件后未命中新内容（缓存未失效）：%+v", body)
		}
	}
}
