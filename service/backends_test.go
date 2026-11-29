package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

func TestNormalizeUiBackends(t *testing.T) {
	in := []uiBackend{
		{Name: "  主干·改  ", API: " http://192.168.31.32:9090/// "},
		{Name: "重复地址", API: "http://192.168.31.32:9090"},
		{Name: "", API: "https://router.example.com:9443/"},
	}
	got, err := normalizeUiBackends(in)
	if err != nil {
		t.Fatalf("合法列表不应报错：%v", err)
	}
	if len(got) != 2 {
		t.Fatalf("去重后应有 2 项，实际 %d：%+v", len(got), got)
	}
	if got[0].Name != "主干·改" || got[0].API != "http://192.168.31.32:9090" {
		t.Fatalf("第 1 项规范化不对：%+v", got[0])
	}
	if got[1].Name != "后端2" || got[1].API != "https://router.example.com:9443" {
		t.Fatalf("第 2 项默认名称/地址不对：%+v", got[1])
	}

	empty, err := normalizeUiBackends(nil)
	if err != nil || len(empty) != 0 {
		t.Fatalf("空列表应允许：empty=%+v err=%v", empty, err)
	}

	bad := [][]uiBackend{
		{{Name: "空地址", API: "   "}},
		{{Name: "非 http", API: "ftp://192.168.1.1:21"}},
		{{Name: "缺 host", API: "http://"}},
	}
	for _, tc := range bad {
		if _, err := normalizeUiBackends(tc); err == nil {
			t.Fatalf("非法输入 %+v 应报错", tc)
		}
	}
}

func TestBackendHostOf(t *testing.T) {
	cases := map[string]string{
		"http://192.168.31.32:9090":  "192.168.31.32",
		"https://gw.example.com":     "gw.example.com",
		"http://[fd00::1]:9090/path": "fd00::1",
		"://bad-url":                 "",
		"":                           "",
	}
	for in, want := range cases {
		if got := backendHostOf(in); got != want {
			t.Fatalf("backendHostOf(%q) = %q，期望 %q", in, got, want)
		}
	}
}

func TestBackendsAuthRequired(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		h            http.HandlerFunc
	}{
		{http.MethodGet, "/backends", handleBackendsGet},
		{http.MethodPost, "/backends", handleBackendsSave},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{"items":[]}`))
		rec := httptest.NewRecorder()
		tc.h(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s 未鉴权应返回 401，实际 %d", tc.method, tc.path, rec.Code)
		}
	}
}

// 隔离临时库验证 ui_backends KV 与 routers.name 同步（绝不碰全局 dbOnce）
func TestUiBackendsSQLiteSyncIsolated(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "backends.db")
	conn, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetMaxOpenConns(1)

	if _, err := conn.Exec(schemaSQL); err != nil {
		t.Fatal(err)
	}
	if err := routerUpsertDBRaw(conn, "192.168.31.32", routerCred{
		Name: "甲 · 主干", User: "root", Password: "secret", Port: 22,
	}); err != nil {
		t.Fatal(err)
	}

	items := []uiBackend{{Name: "家里主路由", API: "http://192.168.31.32:9090"}}
	b, _ := json.Marshal(items)
	if err := kvSetRaw(conn, uiBackendsKVKey, string(b)); err != nil {
		t.Fatal(err)
	}
	if host := backendHostOf(items[0].API); host != "" {
		if _, err := conn.Exec(`UPDATE routers SET name=?, updated_at=? WHERE host=?`, items[0].Name, nowStr(), host); err != nil {
			t.Fatal(err)
		}
	}

	var storedKV, rName, rPass string
	if err := conn.QueryRow(`SELECT value FROM kv WHERE key=?`, uiBackendsKVKey).Scan(&storedKV); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(storedKV, "家里主路由") {
		t.Fatalf("kv 存储异常：%s", storedKV)
	}
	if err := conn.QueryRow(`SELECT name, password FROM routers WHERE host=?`, "192.168.31.32").Scan(&rName, &rPass); err != nil {
		t.Fatal(err)
	}
	if rName != "家里主路由" || rPass != "secret" {
		t.Fatalf("routers.name 未同步更新或凭据被意外改动：name=%q pass=%q", rName, rPass)
	}
}

func routerUpsertDBRaw(conn *sql.DB, host string, c routerCred) error {
	_, err := conn.Exec(
		`INSERT INTO routers(host,name,user,password,port,updated_at) VALUES(?,?,?,?,?,?)
		 ON CONFLICT(host) DO UPDATE SET name=excluded.name, user=excluded.user,
		   password=excluded.password, port=excluded.port, updated_at=excluded.updated_at`,
		host, c.Name, c.User, c.Password, c.Port, nowStr(),
	)
	return err
}
