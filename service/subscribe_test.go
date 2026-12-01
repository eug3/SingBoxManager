package main

// subscribe_test.go — 订阅存储的纯逻辑测试：名字校验 / 配置规范化 / 公开 URL 前缀 / 清单过滤。
// 不碰网络与 NAS：配置与名字全部是字符串与 JSON 层面；清单用例用 localShare + t.TempDir()，
// 等价于「本机目录」存储后端，不会连 SMB，也不依赖任何环境变量以外的外部状态。

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 名字白名单：3..64 位、首字符字母/数字、其余字母/数字/_/-；且不得与规则桶撞名。
func TestValidSubscribeName(t *testing.T) {
	valid := []string{
		"sub", "abc", "my-sub", "Sub_2", "a1b", "bard-domains-x", strings.Repeat("a", 64),
	}
	for _, name := range valid {
		if err := validSubscribeName(name); err != nil {
			t.Fatalf("合法订阅名 %q 被拒：%v", name, err)
		}
	}

	invalid := []string{
		"", "a", "ab", "-abc", "_abc", "abc.json", "a b", "a/b", "../etc", "订阅", strings.Repeat("a", 65),
	}
	for _, name := range invalid {
		if err := validSubscribeName(name); err == nil {
			t.Fatalf("非法订阅名 %q 应被拒", name)
		} else if !strings.Contains(err.Error(), "不合法") {
			t.Fatalf("非法订阅名 %q 的文案应点明不合法，实际：%v", name, err)
		}
	}

	// 与规则桶撞名（rs-* / bard-domains），大小写不敏感
	for _, name := range []string{"rs-a", "rs-tg", "RS-TG", "rs-web", "bard-domains", "Bard-Domains"} {
		err := validSubscribeName(name)
		if err == nil {
			t.Fatalf("与规则桶撞名的订阅名 %q 应被拒", name)
		}
		if !strings.Contains(err.Error(), "规则桶") {
			t.Fatalf("%q 的错误文案应点明规则桶重名，实际：%v", name, err)
		}
	}
}

// 配置规范化：对象 / JSON 字符串 / map 三种入参 → 同一个两空格缩进 + 末尾换行的对象文本。
func TestNormalizeSubscribeConfigObject(t *testing.T) {
	in := `{"log":{"level":"warn"},"outbounds":[{"type":"direct","tag":"direct"}],"mtu":1e3}`
	out, err := normalizeSubscribeConfig(json.RawMessage(in))
	if err != nil {
		t.Fatalf("合法配置应通过：%v", err)
	}
	want := "{\n" +
		"  \"log\": {\n    \"level\": \"warn\"\n  },\n" +
		"  \"outbounds\": [\n    {\n      \"type\": \"direct\",\n      \"tag\": \"direct\"\n    }\n  ],\n" +
		"  \"mtu\": 1e3\n" +
		"}\n"
	if string(out) != want {
		t.Fatalf("规范化输出不符：\n得到 %q\n期望 %q", string(out), want)
	}
	// 首尾空白与缩进都应被规整（源文本带换行/制表也不影响落盘字节）
	if out2, err := normalizeSubscribeConfig(json.RawMessage("\n\t {\"outbounds\":[1]}\n")); err != nil {
		t.Fatalf("带空白配置应通过：%v", err)
	} else if string(out2) != "{\n  \"outbounds\": [\n    1\n  ]\n}\n" {
		t.Fatalf("空白规整不对：%q", string(out2))
	}
}

// 配置为「JSON 字符串」的形态：前端直接贴文本时会这样传（对象外层多一层引号）。
func TestNormalizeSubscribeConfigString(t *testing.T) {
	text := `{"outbounds":[{"type":"direct","tag":"d"}]}`
	want := "{\n  \"outbounds\": [\n    {\n      \"type\": \"direct\",\n      \"tag\": \"d\"\n    }\n  ]\n}\n"

	// 1) 请求体里 config 是 JSON 字符串（json.RawMessage 形式，带外层引号）
	quoted := json.RawMessage(`"{\"outbounds\":[{\"type\":\"direct\",\"tag\":\"d\"}]}"`)
	if out, err := normalizeSubscribeConfig(quoted); err != nil {
		t.Fatalf("字符串形态配置应通过：%v", err)
	} else if string(out) != want {
		t.Fatalf("字符串形态输出不符：\n得到 %q\n期望 %q", string(out), want)
	}

	// 2) 直接给 Go 字符串（测试与内部调用常见的形态）
	if out, err := normalizeSubscribeConfig(text); err != nil {
		t.Fatalf("Go 字符串配置应通过：%v", err)
	} else if string(out) != want {
		t.Fatalf("Go 字符串输出不符：%q", string(out))
	}

	// 3) 直接给对象（map）：map 键顺序由 Go 排序决定，所以这里只断言格式与内容不丢失
	obj := map[string]any{"outbounds": []any{map[string]any{"type": "direct", "tag": "d"}}}
	out3, err := normalizeSubscribeConfig(obj)
	if err != nil {
		t.Fatalf("对象配置应通过：%v", err)
	}
	if !strings.HasPrefix(string(out3), "{\n  \"outbounds\": [\n") || !strings.HasSuffix(string(out3), "\n}\n") {
		t.Fatalf("对象形态格式化不对：%q", string(out3))
	}
	var back map[string]any
	if err := json.Unmarshal(out3, &back); err != nil {
		t.Fatalf("规范化输出应是合法 JSON：%v", err)
	}
	if outs, _ := back["outbounds"].([]any); len(outs) != 1 {
		t.Fatalf("对象形态 outbounds 丢失：%q", string(out3))
	}
}

// 缺 outbounds / outbounds 为空 / 不是数组 / 非对象 / 非法 JSON：一律报错。
func TestNormalizeSubscribeConfigRejects(t *testing.T) {
	missing := []struct {
		name string
		v    any
	}{
		{"缺 outbounds", json.RawMessage(`{"inbounds":[]}`)},
		{"outbounds 空数组", json.RawMessage(`{"outbounds":[]}`)},
		{"outbounds 非数组", json.RawMessage(`{"outbounds":{}}`)},
		{"outbounds 为 null", json.RawMessage(`{"outbounds":null}`)},
		{"没有 config", nil},
		{"config 为空串", ""},
		{"字符串里缺 outbounds", json.RawMessage(`"{\"inbounds\":[]}"`)},
	}
	for _, tc := range missing {
		_, err := normalizeSubscribeConfig(tc.v)
		if err == nil {
			t.Fatalf("%s 应被拒", tc.name)
		}
		if !strings.Contains(err.Error(), subscribeOutboundsMsg) {
			t.Fatalf("%s 应报「%s」，实际：%v", tc.name, subscribeOutboundsMsg, err)
		}
	}

	badJSON := []json.RawMessage{
		json.RawMessage(`{"outbounds":[`),
		json.RawMessage(`[1,2]`),
		json.RawMessage(`"just a text"`),
		json.RawMessage(`null`),
		json.RawMessage(`{"outbounds":[]} trailing`),
	}
	for _, raw := range badJSON {
		if _, err := normalizeSubscribeConfig(raw); err == nil {
			t.Fatalf("%q 应被判为非法配置", string(raw))
		}
	}
}

// 公开 URL 前缀：SUBSCRIBE_BASE 缺失用默认值，结尾斜杠规范化（多余斜杠折叠、空白去掉）。
func TestValidSubscribeNameReserved(t *testing.T) {
	if err := validSubscribeName("manifest"); err == nil {
		t.Fatal("manifest 是存储里的系统文件，应被拒绝")
	}
	if err := validSubscribeName("Manifest"); err == nil {
		t.Fatal("保留名应大小写不敏感")
	}
	if err := validSubscribeName("manifestx"); err != nil {
		t.Fatalf("manifestx 不是保留名：%v", err)
	}
}

func TestSubscribeBase(t *testing.T) {
	cases := []struct{ envVal, want string }{
		{"", defaultSubscribeBase},
		{"https://sub.example.com", "https://sub.example.com/"},
		{"https://sub.example.com/", "https://sub.example.com/"},
		{"  https://sub.example.com/rule-set//  ", "https://sub.example.com/rule-set/"},
	}
	for _, c := range cases {
		t.Setenv("SUBSCRIBE_BASE", c.envVal)
		if got := subscribeBase(); got != c.want {
			t.Fatalf("SUBSCRIBE_BASE=%q 时 subscribeBase() = %q，期望 %q", c.envVal, got, c.want)
		}
	}

	t.Setenv("SUBSCRIBE_BASE", "https://sub.example.com/rule-set")
	if got, want := subscribeURL("my-sub"), "https://sub.example.com/rule-set/my-sub.json"; got != want {
		t.Fatalf("subscribeURL(%q) = %q，期望 %q", "my-sub", got, want)
	}
	if got := normalizeSubscribeBase("   "); got != defaultSubscribeBase {
		t.Fatalf("空白前缀应回退默认值，实际 %q", got)
	}
	if got := normalizeSubscribeBase(""); got != defaultSubscribeBase {
		t.Fatalf("空前缀应回退默认值，实际 %q", got)
	}
}

// 清单过滤：只列 <合法订阅名>.json（排除规则桶、非 .json、名字不合规、目录），按名字升序。
// 用 localShare + 临时目录，不连 NAS。
func TestListSubscribeFiles(t *testing.T) {
	t.Setenv("SUBSCRIBE_BASE", "https://sub.example.com/rule-set/")
	dir := t.TempDir()
	write := func(name, content string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	alphaDoc := "{\n  \"outbounds\": []\n}\n"
	write("my-sub.json", alphaDoc)
	write("alpha.json", alphaDoc)
	write("rs-tg.json", "{}")                                                  // 规则桶：不能混进订阅清单
	write("bard-domains.json", "{}")                                           // 规则桶：同上
	write("notes.txt", "x")                                                    // 非 .json
	write("Bad.Name.json", "{}")                                               // 名字不合规（含点）
	write("ab.json", "{}")                                                     // 名字太短
	if err := os.Mkdir(filepath.Join(dir, "nested.json"), 0o755); err != nil { // 目录：跳过
		t.Fatal(err)
	}

	items, err := listSubscribeFiles(&localShare{dir: dir})
	if err != nil {
		t.Fatalf("列订阅失败：%v", err)
	}
	if len(items) != 2 {
		t.Fatalf("应只列出 2 个订阅（alpha/my-sub），实际 %d：%+v", len(items), items)
	}
	if items[0].Name != "alpha" || items[1].Name != "my-sub" {
		t.Fatalf("清单应按名字升序：%+v", items)
	}
	if items[1].URL != "https://sub.example.com/rule-set/my-sub.json" {
		t.Fatalf("公开 URL 拼接不对：%q", items[1].URL)
	}
	if items[1].Size != int64(len(alphaDoc)) {
		t.Fatalf("size 应取文件字节数 %d，实际 %d", len(alphaDoc), items[1].Size)
	}
	if _, terr := time.Parse(time.RFC3339, items[1].Time); terr != nil {
		t.Fatalf("time 应是 RFC3339，实际 %q（%v）", items[1].Time, terr)
	}
}

// 旧订阅从规则桶目录搬到订阅目录；规则桶/manifest/非配置不动；新目录已有同名则删旧留新
func TestMigrateLegacySubscriptions(t *testing.T) {
	ruleDir, subDir := t.TempDir(), t.TempDir()
	cfg := []byte(`{"outbounds":[{"type":"direct","tag":"DIRECT"}]}`)

	writeOrFail(t, os.WriteFile(filepath.Join(ruleDir, "my-old-sub.json"), cfg, 0o644)) // 老订阅 → 搬
	writeOrFail(t, os.WriteFile(filepath.Join(ruleDir, "rs-tg.json"), []byte(`{"version":1,"rules":[]}`), 0o644)) // 规则桶 → 不动
	writeOrFail(t, os.WriteFile(filepath.Join(ruleDir, "manifest.json"), []byte(`{"a":1}`), 0o644))               // 系统文件 → 不动
	writeOrFail(t, os.WriteFile(filepath.Join(ruleDir, "notes.txt"), []byte("x"), 0o644))                         // 非 json → 不动
	writeOrFail(t, os.WriteFile(filepath.Join(ruleDir, "dup-sub.json"), cfg, 0o644))                              // 新目录已有 → 删旧
	writeOrFail(t, os.WriteFile(filepath.Join(subDir, "dup-sub.json"), []byte(`{"outbounds":[]}`), 0o644))

	ruleFS := &localShare{dir: ruleDir}
	subFS := &localShare{dir: subDir}
	moved, skipped, err := migrateLegacySubscriptions(ruleFS, subFS)
	if err != nil {
		t.Fatalf("迁移出错：%v", err)
	}
	if moved != 2 {
		t.Errorf("moved = %d，期望 2（my-old-sub + dup-sub）", moved)
	}
	// skipped 只数「是 .json 但不能当订阅搬」的（rs-tg / manifest）；notes.txt 非 .json，直接不参与
	if skipped != 2 {
		t.Errorf("skipped = %d，期望 2（rs-tg + manifest）", skipped)
	}
	if _, err := os.Stat(filepath.Join(subDir, "my-old-sub.json")); err != nil {
		t.Errorf("老订阅没搬过来：%v", err)
	}
	if _, err := os.Stat(filepath.Join(ruleDir, "my-old-sub.json")); !os.IsNotExist(err) {
		t.Errorf("老订阅没从规则桶目录删掉")
	}
	if _, err := os.Stat(filepath.Join(ruleDir, "rs-tg.json")); err != nil {
		t.Errorf("规则桶被误删：%v", err)
	}
	if _, err := os.Stat(filepath.Join(ruleDir, "manifest.json")); err != nil {
		t.Errorf("manifest 被误删：%v", err)
	}
	// 新目录的同名文件内容保持不变（以新为准）
	if b, _ := os.ReadFile(filepath.Join(subDir, "dup-sub.json")); string(b) != `{"outbounds":[]}` {
		t.Errorf("同名文件被旧数据覆盖：%s", b)
	}
	// 幂等：再跑一次什么都不动
	m2, _, err2 := migrateLegacySubscriptions(ruleFS, subFS)
	if err2 != nil || m2 != 0 {
		t.Errorf("第二次迁移应无事可做，moved=%d err=%v", m2, err2)
	}
}

// 非配置 JSON（没有 outbounds）不当订阅搬
func TestMigrateLegacySubscriptionsSkipsNonConfig(t *testing.T) {
	ruleDir, subDir := t.TempDir(), t.TempDir()
	writeOrFail(t, os.WriteFile(filepath.Join(ruleDir, "looks-like-sub.json"), []byte(`{"version":1,"rules":[]}`), 0o644))
	moved, skipped, err := migrateLegacySubscriptions(&localShare{dir: ruleDir}, &localShare{dir: subDir})
	if err != nil {
		t.Fatalf("迁移出错：%v", err)
	}
	if moved != 0 || skipped != 1 {
		t.Errorf("moved=%d skipped=%d，期望 0/1", moved, skipped)
	}
	if _, err := os.Stat(filepath.Join(ruleDir, "looks-like-sub.json")); err != nil {
		t.Errorf("非配置 JSON 被搬走了")
	}
}

// writeOrFail 测试里写夹具文件：失败直接 Fatal
func writeOrFail(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("写夹具失败：%v", err)
	}
}
