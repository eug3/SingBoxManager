package main

// client_icons.go — 流向图 ① 列终端设备图标的手动覆盖持久化（2026-11-29）。
//
// 仅保存「设备标识（小写 MAC 或 IP） → 图标类型（pc / phone / tablet / router）」，
// 自动识别在前端实时推断，手动选择通过本接口存进 SQLite `kv` 表，跨浏览器与刷新保持生效。

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
)

const (
	clientIconsKVKey      = "client_icons_v1"
	maxClientIconsEntries = 2000
)

var (
	clientIconsKVGet = kvGet
	clientIconsKVSet = kvSet
)

func normalizeClientIcons(in map[string]string) (map[string]string, error) {
	out := make(map[string]string, len(in))
	for rawK, rawV := range in {
		k := strings.ToLower(strings.TrimSpace(rawK))
		if k == "" {
			continue
		}
		if len(k) > 128 {
			return nil, fmt.Errorf("设备标识过长：%s", k[:32])
		}
		v := strings.ToLower(strings.TrimSpace(rawV))
		if v == "" || v == "auto" {
			continue
		}
		switch v {
		case "pc", "phone", "tablet", "router":
		default:
			return nil, fmt.Errorf("不支持的设备图标类型：%q（仅支持 pc / phone / tablet / router / auto）", rawV)
		}
		out[k] = v
	}
	if len(out) > maxClientIconsEntries {
		return nil, fmt.Errorf("设备图标配置条数过多（上限 %d）", maxClientIconsEntries)
	}
	return out, nil
}

func loadClientIcons() (map[string]string, bool) {
	raw, ok := clientIconsKVGet(clientIconsKVKey)
	if !ok || strings.TrimSpace(raw) == "" {
		return map[string]string{}, false
	}
	var items map[string]string
	if err := json.Unmarshal([]byte(raw), &items); err != nil || items == nil {
		return map[string]string{}, false
	}
	norm, err := normalizeClientIcons(items)
	if err != nil {
		return map[string]string{}, false
	}
	return norm, true
}

func saveClientIcons(items map[string]string) (map[string]string, error) {
	norm, err := normalizeClientIcons(items)
	if err != nil {
		return nil, err
	}
	b, err := json.Marshal(norm)
	if err != nil {
		return nil, err
	}
	if err := clientIconsKVSet(clientIconsKVKey, string(b)); err != nil {
		return nil, err
	}
	return norm, nil
}

// handleClientIconsGet GET /client-icons —— 读取设备图标手动配置
func handleClientIconsGet(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	items, saved := loadClientIcons()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"saved": saved,
		"items": items,
	})
}

// handleClientIconsSave POST /client-icons —— 保存设备图标手动配置
func handleClientIconsSave(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Items map[string]string `json:"items"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	savedItems, err := saveClientIcons(req.Items)
	if err != nil {
		fail(w, http.StatusBadRequest, err.Error())
		return
	}
	log.Printf("客户端设备图标配置已保存（共 %d 项）", len(savedItems))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"saved": true,
		"items": savedItems,
	})
}
