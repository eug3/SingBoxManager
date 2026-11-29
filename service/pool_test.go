package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"
)

func setupIsolatedPoolDB(t *testing.T) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "pool.db")
	conn, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	conn.SetMaxOpenConns(1)
	if _, err := conn.Exec(schemaSQL); err != nil {
		_ = conn.Close()
		t.Fatal(err)
	}

	oldGet, oldSet, oldKey := poolKVGet, poolKVSet, vaultKey
	vaultKey = "test-pool-key"
	poolKVGet = func(key string) (string, bool) {
		var v string
		if err := conn.QueryRow(`SELECT value FROM kv WHERE key=?`, key).Scan(&v); err != nil {
			return "", false
		}
		return v, true
	}
	poolKVSet = func(key, value string) error {
		return kvSetRaw(conn, key, value)
	}
	t.Cleanup(func() {
		poolKVGet, poolKVSet, vaultKey = oldGet, oldSet, oldKey
		_ = conn.Close()
	})
}

func TestPoolAuthRequired(t *testing.T) {
	setupIsolatedPoolDB(t)
	for _, tc := range []struct {
		method, path string
		h            http.HandlerFunc
	}{
		{http.MethodGet, "/pool", handlePoolGet},
		{http.MethodPost, "/pool", handlePoolSave},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{"version":2,"nodes":[],"rules":[]}`))
		rec := httptest.NewRecorder()
		tc.h(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s 未鉴权应返回 401，实际 %d", tc.method, tc.path, rec.Code)
		}
	}
}

func TestPoolHandlers_SQLiteRoundTripAndValidation(t *testing.T) {
	setupIsolatedPoolDB(t)

	// 1) 初始空库：saved=false + 空数组
	{
		req := httptest.NewRequest(http.MethodGet, "/pool", nil)
		req.Header.Set("X-Vault-Key", "test-pool-key")
		rec := httptest.NewRecorder()
		handlePoolGet(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /pool 期望 200，实际 %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			OK    bool             `json:"ok"`
			Saved bool             `json:"saved"`
			Nodes []sharedPoolNode `json:"nodes"`
			Rules []sharedPoolRule `json:"rules"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if !body.OK || body.Saved || len(body.Nodes) != 0 || len(body.Rules) != 0 {
			t.Fatalf("初始返回异常：%+v", body)
		}
	}

	// 2) POST 保存节点（含密钥、endpoints、vpsHost）与规则组，验证读回完全一致
	payload := `{
  "version": 2,
  "nodes": [
    {
      "id": "n-1",
      "sourceApi": "vps:1.2.3.4",
      "sourceName": "",
      "vpsHost": " 1.2.3.4 ",
      "tag": " tokyo-masque ",
      "kind": "endpoint",
      "node": {
        "type": "masque",
        "tag": "tokyo-masque",
        "server": "1.2.3.4",
        "server_port": 443,
        "private_key": "SUPER-SECRET-KEY",
        "tls": { "enabled": true, "server_name": "cdn.example.com" }
      },
      "addedAt": 1700000000000
    }
  ],
  "rules": [
    {
      "id": "r-1",
      "group": " 🚀 节点选择 ",
      "refs": [" rs-ai ", "rs-ai", "rs-tg"],
      "applied": true,
      "appliedAt": 1700000005000,
      "originName": "甲 · 主干",
      "addedAt": 1700000001000
    }
  ]
}`
	{
		req := httptest.NewRequest(http.MethodPost, "/pool", bytes.NewBufferString(payload))
		req.Header.Set("X-Vault-Key", "test-pool-key")
		rec := httptest.NewRecorder()
		handlePoolSave(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /pool 期望 200，实际 %d: %s", rec.Code, rec.Body.String())
		}
	}
	{
		req := httptest.NewRequest(http.MethodGet, "/pool", nil)
		req.Header.Set("X-Vault-Key", "test-pool-key")
		rec := httptest.NewRecorder()
		handlePoolGet(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("二次 GET /pool 期望 200，实际 %d", rec.Code)
		}
		var body struct {
			OK        bool             `json:"ok"`
			Saved     bool             `json:"saved"`
			Version   int              `json:"version"`
			UpdatedAt string           `json:"updatedAt"`
			Nodes     []sharedPoolNode `json:"nodes"`
			Rules     []sharedPoolRule `json:"rules"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if !body.OK || !body.Saved || body.Version != 2 || body.UpdatedAt == "" {
			t.Fatalf("读回头部状态异常：%+v", body)
		}
		if len(body.Nodes) != 1 || len(body.Rules) != 1 {
			t.Fatalf("读回条数异常：nodes=%d rules=%d", len(body.Nodes), len(body.Rules))
		}
		n := body.Nodes[0]
		if n.Tag != "tokyo-masque" || n.Kind != "endpoint" || n.VpsHost != "1.2.3.4" {
			t.Fatalf("节点字段不对：%+v", n)
		}
		if !strings.Contains(string(n.Node), `"private_key":"SUPER-SECRET-KEY"`) {
			t.Fatalf("嵌套密钥字段未完整保留：%s", string(n.Node))
		}
		r := body.Rules[0]
		if r.Group != "🚀 节点选择" || !r.Applied || r.OriginName != "甲 · 主干" || len(r.Refs) != 2 || r.Refs[0] != "rs-ai" || r.Refs[1] != "rs-tg" {
			t.Fatalf("规则组字段不对：%+v", r)
		}
	}

	// 3) 保存空池仍允许且保持 saved=true（避免用户清空池子后又重新迁回老数据）
	{
		req := httptest.NewRequest(http.MethodPost, "/pool", strings.NewReader(`{"version":2,"nodes":[],"rules":[]}`))
		req.Header.Set("X-Vault-Key", "test-pool-key")
		rec := httptest.NewRecorder()
		handlePoolSave(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("空池保存期望 200，实际 %d: %s", rec.Code, rec.Body.String())
		}
		req2 := httptest.NewRequest(http.MethodGet, "/pool", nil)
		req2.Header.Set("X-Vault-Key", "test-pool-key")
		rec2 := httptest.NewRecorder()
		handlePoolGet(rec2, req2)
		var body struct {
			Saved bool             `json:"saved"`
			Nodes []sharedPoolNode `json:"nodes"`
			Rules []sharedPoolRule `json:"rules"`
		}
		if err := json.Unmarshal(rec2.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if !body.Saved || len(body.Nodes) != 0 || len(body.Rules) != 0 {
			t.Fatalf("空池保存后应 saved=true 且空数组：%+v", body)
		}
	}

	// 4) 非法输入应返回 400
	badPayloads := []string{
		`{"version":2,"nodes":[{"tag":"","kind":"outbound","node":{"type":"ss"}}],"rules":[]}`,
		`{"version":2,"nodes":[{"tag":"a","kind":"outbound","node":["not-obj"]}],"rules":[]}`,
		`{"version":2,"nodes":[],"rules":[{"group":" ","refs":["rs-tg"]}]}`,
		`{"version":2,"nodes":[],"rules":[{"group":"G1","refs":[]}]}`,
	}
	for _, p := range badPayloads {
		req := httptest.NewRequest(http.MethodPost, "/pool", strings.NewReader(p))
		req.Header.Set("X-Vault-Key", "test-pool-key")
		rec := httptest.NewRecorder()
		handlePoolSave(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("非法载荷 %s 期望 400，实际 %d: %s", p, rec.Code, rec.Body.String())
		}
	}
}
