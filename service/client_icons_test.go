package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func setupIsolatedClientIconsDB(t *testing.T) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "client_icons.db")
	conn, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	conn.SetMaxOpenConns(1)
	if _, err := conn.Exec(schemaSQL); err != nil {
		_ = conn.Close()
		t.Fatal(err)
	}

	oldGet, oldSet, oldKey := clientIconsKVGet, clientIconsKVSet, vaultKey
	vaultKey = "test-client-icons-key"
	clientIconsKVGet = func(key string) (string, bool) {
		var v string
		if err := conn.QueryRow(`SELECT value FROM kv WHERE key=?`, key).Scan(&v); err != nil {
			return "", false
		}
		return v, true
	}
	clientIconsKVSet = func(key, value string) error {
		return kvSetRaw(conn, key, value)
	}
	t.Cleanup(func() {
		clientIconsKVGet, clientIconsKVSet, vaultKey = oldGet, oldSet, oldKey
		_ = conn.Close()
	})
}

func TestClientIconsHandlers(t *testing.T) {
	setupIsolatedClientIconsDB(t)

	// 1) 未鉴权访问均返回 401
	reqUnauthGet := httptest.NewRequest(http.MethodGet, "/client-icons", nil)
	w := httptest.NewRecorder()
	handleClientIconsGet(w, reqUnauthGet)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("未认证 GET /client-icons 应返回 401，实际 %d", w.Code)
	}

	reqUnauthPost := httptest.NewRequest(http.MethodPost, "/client-icons", bytes.NewBufferString(`{"items":{}}`))
	w = httptest.NewRecorder()
	handleClientIconsSave(w, reqUnauthPost)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("未认证 POST /client-icons 应返回 401，实际 %d", w.Code)
	}

	// 2) 首次 GET 返回 saved=false, items={}
	reqGet := httptest.NewRequest(http.MethodGet, "/client-icons", nil)
	reqGet.Header.Set("X-Vault-Key", "test-client-icons-key")
	w = httptest.NewRecorder()
	handleClientIconsGet(w, reqGet)
	if w.Code != http.StatusOK {
		t.Fatalf("首次 GET /client-icons 状态码错误：%d %s", w.Code, w.Body.String())
	}
	var got struct {
		OK    bool              `json:"ok"`
		Saved bool              `json:"saved"`
		Items map[string]string `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.OK || got.Saved || len(got.Items) != 0 {
		t.Fatalf("首次 GET 结果不对：%+v", got)
	}

	// 3) POST 大小写归一与 auto 自动剔除，再 GET 验证持久化
	body := `{"items":{"AA:BB:CC:DD:EE:FF":"Phone","192.168.31.10":"tablet","192.168.31.20":"auto"," ":"pc","10.0.0.1":"ROUTER"}}`
	reqPost := httptest.NewRequest(http.MethodPost, "/client-icons", bytes.NewBufferString(body))
	reqPost.Header.Set("X-Vault-Key", "test-client-icons-key")
	w = httptest.NewRecorder()
	handleClientIconsSave(w, reqPost)
	if w.Code != http.StatusOK {
		t.Fatalf("合法 POST /client-icons 应返回 200，实际 %d %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	handleClientIconsGet(w, reqGet)
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Saved || len(got.Items) != 3 ||
		got.Items["aa:bb:cc:dd:ee:ff"] != "phone" ||
		got.Items["192.168.31.10"] != "tablet" ||
		got.Items["10.0.0.1"] != "router" {
		t.Fatalf("读取持久化结果不对：%+v", got)
	}

	// 4) 非法设备类型返回 400
	reqBad := httptest.NewRequest(http.MethodPost, "/client-icons", bytes.NewBufferString(`{"items":{"192.168.31.9":"tv"}}`))
	reqBad.Header.Set("X-Vault-Key", "test-client-icons-key")
	w = httptest.NewRecorder()
	handleClientIconsSave(w, reqBad)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("非法设备类型应返回 400，实际 %d %s", w.Code, w.Body.String())
	}
}
