package main

// ssh_console_test.go — SSH 控制台的边界与安全回归（不建立真实 SSH 连接）

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 只允许已登记的目标：任意 host 必须被拒（否则 99 就成了 SSH 跳板）
func TestFindSshTargetRejectsUnknown(t *testing.T) {
	for _, id := range []string{"", "router:8.8.8.8", "vps:evil.example.com", "garbage", "router:"} {
		if _, ok := findSshTarget(id); ok {
			t.Fatalf("不该接受未登记的目标：%q", id)
		}
	}
}

func TestNewSessIDIsRandomHex(t *testing.T) {
	a, b := newSessID(), newSessID()
	if len(a) != 16 {
		t.Fatalf("会话 id 应为 16 位 hex，实际 %q", a)
	}
	if a == b {
		t.Fatal("两次生成不应相同")
	}
	if strings.Trim(a, "0123456789abcdef") != "" {
		t.Fatalf("会话 id 含非 hex 字符：%q", a)
	}
}

// 没有鉴权 → 401（open / targets 都一样）
func TestSshEndpointsRequireAuth(t *testing.T) {
	h := map[string]http.HandlerFunc{
		"open":    handleSshOpen,
		"targets": handleSshTargets,
		"input":   handleSshInput,
		"resize":  handleSshResize,
		"close":   handleSshClose,
	}
	for name, fn := range h {
		req := httptest.NewRequest("POST", "/ssh/"+name, strings.NewReader("{}"))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		fn(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s 无鉴权应 401，实际 %d", name, rec.Code)
		}
	}
}

// 带密钥但目标未登记 → 400，且不发起任何 SSH 连接
// （go test 下没有 VAULT_KEY 环境变量，这里临时给一个并还原）
func withTestVaultKey(t *testing.T) {
	t.Helper()
	old := vaultKey
	vaultKey = "test-vault-key"
	t.Cleanup(func() { vaultKey = old })
}

func TestSshOpenRejectsUnknownTargetWithKey(t *testing.T) {
	withTestVaultKey(t)
	body := `{"target":"router:8.8.8.8","cols":100,"rows":30}`
	req := httptest.NewRequest("POST", "/ssh/open", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Vault-Key", "test-vault-key")
	rec := httptest.NewRecorder()
	handleSshOpen(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("未登记目标应 400，实际 %d：%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "未知目标") {
		t.Fatalf("错误信息应说明未知目标：%s", rec.Body.String())
	}
}

// 输入必须是合法 base64（在写远端之前就拦掉）
func TestSshInputRejectsBadBase64(t *testing.T) {
	withTestVaultKey(t)
	id := "test-sess-bad-b64"
	sshSessMu.Lock()
	sshSessions[id] = &sshSession{ID: id, out: make(chan []byte, 1), done: make(chan struct{})}
	sshSessMu.Unlock()
	defer dropSshSession(id)

	body, _ := json.Marshal(map[string]string{"id": id, "data": "不是 base64!!"})
	req := httptest.NewRequest("POST", "/ssh/input", strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Vault-Key", "test-vault-key")
	rec := httptest.NewRecorder()
	handleSshInput(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("坏 base64 应 400，实际 %d：%s", rec.Code, rec.Body.String())
	}
}

// 会话数上限：达到上限后 open 直接拒绝（在拨号之前），避免把 99 的连接数打满
func TestSshSessionLimit(t *testing.T) {
	sshSessMu.Lock()
	saved := sshSessions
	fake := make(map[string]*sshSession, sshMaxSessions)
	for i := 0; i < sshMaxSessions; i++ {
		fake[string(rune('a'+i))] = &sshSession{out: make(chan []byte, 1), done: make(chan struct{})}
	}
	sshSessions = fake
	sshSessMu.Unlock()
	defer func() {
		sshSessMu.Lock()
		sshSessions = saved
		sshSessMu.Unlock()
	}()

	_, err := openSshSession(sshTarget{ID: "router:1.2.3.4", Kind: "router", Host: "1.2.3.4"}, 80, 24)
	if err == nil {
		t.Fatal("达到上限应报错")
	}
	if !strings.Contains(err.Error(), "上限") {
		t.Fatalf("错误信息应提到上限，实际：%v", err)
	}
}

func TestSshActiveCountTracksMap(t *testing.T) {
	before := sshActiveCount()
	id := "test-sess-count"
	sshSessMu.Lock()
	sshSessions[id] = &sshSession{ID: id, out: make(chan []byte, 1), done: make(chan struct{})}
	sshSessMu.Unlock()
	if got := sshActiveCount(); got != before+1 {
		t.Fatalf("会话计数应 +1：before=%d after=%d", before, got)
	}
	dropSshSession(id)
	if got := sshActiveCount(); got != before {
		t.Fatalf("关闭后计数应回到 %d，实际 %d", before, got)
	}
	// dropSshSession 必须关闭 done 通道且幂等，二次调用不能 panic
	select {
	case <-func() chan struct{} {
		sess := &sshSession{ID: "test-drop-idempotent", out: make(chan []byte, 1), done: make(chan struct{})}
		sshSessMu.Lock()
		sshSessions[sess.ID] = sess
		sshSessMu.Unlock()
		dropSshSession(sess.ID)
		dropSshSession(sess.ID)
		return sess.done
	}():
	default:
		t.Fatal("dropSshSession 未关闭 done 通道")
	}
}
