package main

// backends.go — 前端路由页签（名称 + clash_api 地址）在 99 后端的持久化（2026-11-29）。
//
// 只存展示名与地址，**不保存 clash secret**（密钥仍只存浏览器 localStorage）。
// 每次保存同步把新名称写进 SQLite `routers.name`（对应 host 存在时），使 SSH 终端 / 版本管理 /
// DNS 接管等服务端视图也能立即看到改名后的名称。
//
// 接口：
//   GET  /backends  读取后端清单（saved=false 表示后端尚无保存记录，前端沿用本地缓存/默认清单）
//   POST /backends  保存后端清单并同步 routers.name

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
)

const uiBackendsKVKey = "ui_backends"

type uiBackend struct {
	Name string `json:"name"`
	API  string `json:"api"`
}

func backendHostOf(api string) string {
	u, err := url.Parse(strings.TrimSpace(api))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(u.Hostname())
}

// normalizeUiBackends 清洗、校验并按规范化 API 去重（保持原顺序）
func normalizeUiBackends(in []uiBackend) ([]uiBackend, error) {
	out := make([]uiBackend, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, b := range in {
		rawAPI := strings.TrimRight(strings.TrimSpace(b.API), "/")
		if rawAPI == "" {
			return nil, fmt.Errorf("后端地址不能为空")
		}
		lower := strings.ToLower(rawAPI)
		if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
			return nil, fmt.Errorf("后端地址必须以 http:// 或 https:// 开头：%s", rawAPI)
		}
		u, err := url.Parse(rawAPI)
		if err != nil || strings.TrimSpace(u.Host) == "" {
			return nil, fmt.Errorf("后端地址格式不合法：%s", rawAPI)
		}
		if seen[rawAPI] {
			continue
		}
		seen[rawAPI] = true
		name := strings.TrimSpace(b.Name)
		if name == "" {
			name = fmt.Sprintf("后端%d", len(out)+1)
		}
		out = append(out, uiBackend{Name: name, API: rawAPI})
	}
	return out, nil
}

func loadUiBackends() ([]uiBackend, bool) {
	raw, ok := kvGet(uiBackendsKVKey)
	if !ok || strings.TrimSpace(raw) == "" {
		return []uiBackend{}, false
	}
	var items []uiBackend
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return []uiBackend{}, false
	}
	if items == nil {
		items = []uiBackend{}
	}
	return items, true
}

func saveUiBackends(items []uiBackend) error {
	if items == nil {
		items = []uiBackend{}
	}
	b, err := json.Marshal(items)
	if err != nil {
		return err
	}
	if err := kvSet(uiBackendsKVKey, string(b)); err != nil {
		return err
	}
	for _, it := range items {
		if host := backendHostOf(it.API); host != "" && strings.TrimSpace(it.Name) != "" {
			_ = routerUpdateNameDB(host, it.Name)
		}
	}
	return nil
}

// handleBackendsGet GET /backends
func handleBackendsGet(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	items, saved := loadUiBackends()
	writeJSON(w, 200, map[string]any{
		"ok":    true,
		"saved": saved,
		"items": items,
	})
}

// handleBackendsSave POST /backends
func handleBackendsSave(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Items []uiBackend `json:"items"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	clean, err := normalizeUiBackends(req.Items)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if err := saveUiBackends(clean); err != nil {
		fail(w, 500, "保存后端列表失败："+err.Error())
		return
	}
	log.Printf("后端列表与显示名已保存（%d 台）", len(clean))
	writeJSON(w, 200, map[string]any{
		"ok":    true,
		"saved": true,
		"items": clean,
	})
}
