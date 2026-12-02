package main

// pool.go — 共享节点池与共享规则池在 99 后端 SQLite（kv 表）的持久化。
//
// 接口（均需登录 Cookie 或 X-Vault-Key）：
//   GET  /pool   读取共享池（saved=false 表示服务端尚无记录，前端自动迁移旧 localStorage 并推送）
//   POST /pool   全量保存共享节点与共享规则组

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
)

const sharedPoolKVKey = "shared_pool_v2"

// 测试注入钩子：默认直接读写 db.go 全局 kvGet/kvSet，单测可替换为隔离临时库。
var (
	poolKVGet = kvGet
	poolKVSet = kvSet
)

type sharedPoolNode struct {
	ID         string          `json:"id"`
	SourceAPI  string          `json:"sourceApi"`
	SourceName string          `json:"sourceName"`
	VpsHost    string          `json:"vpsHost,omitempty"`
	Tag        string          `json:"tag"`
	Kind       string          `json:"kind"`
	Node       json.RawMessage `json:"node"`
	AddedAt    int64           `json:"addedAt"`
}

type sharedPoolRule struct {
	ID         string   `json:"id"`
	Group      string   `json:"group"`
	Refs       []string `json:"refs"`
	Applied    bool     `json:"applied,omitempty"`
	AppliedAt  int64    `json:"appliedAt,omitempty"`
	OriginName string   `json:"originName,omitempty"`
	AddedAt    int64    `json:"addedAt"`
}

type sharedPoolRecord struct {
	Version   int              `json:"version"`
	Nodes     []sharedPoolNode `json:"nodes"`
	Rules     []sharedPoolRule `json:"rules"`
	UpdatedAt string           `json:"updatedAt,omitempty"`
}

// normalizeSharedPool 校验并清洗共享节点与共享规则条目；
// 节点配置使用 json.RawMessage 原样校验对象合法性并保留全部字段（不丢失密钥/特殊数值）。
func normalizeSharedPool(nodes []sharedPoolNode, rules []sharedPoolRule) ([]sharedPoolNode, []sharedPoolRule, error) {
	nowMs := time.Now().UnixMilli()

	outNodes := make([]sharedPoolNode, 0, len(nodes))
	seenNodeID := make(map[string]bool, len(nodes))
	for i, n := range nodes {
		tag := strings.TrimSpace(n.Tag)
		if tag == "" {
			return nil, nil, fmt.Errorf("共享节点第 %d 条缺少 tag", i+1)
		}
		rawNode := bytes.TrimSpace(n.Node)
		if len(rawNode) == 0 {
			return nil, nil, fmt.Errorf("共享节点「%s」缺少 node 对象", tag)
		}
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(rawNode, &obj); err != nil || obj == nil {
			return nil, nil, fmt.Errorf("共享节点「%s」的 node 必须是 JSON 对象", tag)
		}

		kind := "outbound"
		if strings.TrimSpace(n.Kind) == "endpoint" {
			kind = "endpoint"
		}
		id := strings.TrimSpace(n.ID)
		if id == "" || seenNodeID[id] {
			id = fmt.Sprintf("n-%d-%d", nowMs, i)
		}
		seenNodeID[id] = true

		addedAt := n.AddedAt
		if addedAt <= 0 {
			addedAt = nowMs
		}
		outNodes = append(outNodes, sharedPoolNode{
			ID:         id,
			SourceAPI:  strings.TrimSpace(n.SourceAPI),
			SourceName: strings.TrimSpace(n.SourceName),
			VpsHost:    strings.TrimSpace(n.VpsHost),
			Tag:        tag,
			Kind:       kind,
			Node:       json.RawMessage(rawNode),
			AddedAt:    addedAt,
		})
	}

	outRules := make([]sharedPoolRule, 0, len(rules))
	idxByGroup := make(map[string]int, len(rules))
	for i, r := range rules {
		group := strings.TrimSpace(r.Group)
		if group == "" {
			return nil, nil, fmt.Errorf("共享规则第 %d 条缺少组名 group", i+1)
		}
		cleanRefs := make([]string, 0, len(r.Refs))
		seenRef := make(map[string]bool, len(r.Refs))
		for _, ref := range r.Refs {
			t := strings.TrimSpace(ref)
			if t == "" || seenRef[t] {
				continue
			}
			seenRef[t] = true
			cleanRefs = append(cleanRefs, t)
		}
		if len(cleanRefs) == 0 {
			return nil, nil, fmt.Errorf("共享规则「%s」至少需要一个 rule_set 引用", group)
		}
		id := strings.TrimSpace(r.ID)
		if id == "" {
			id = fmt.Sprintf("r-%d-%d", nowMs, i)
		}
		addedAt := r.AddedAt
		if addedAt <= 0 {
			addedAt = nowMs
		}
		entry := sharedPoolRule{
			ID:         id,
			Group:      group,
			Refs:       cleanRefs,
			Applied:    r.Applied,
			AppliedAt:  r.AppliedAt,
			OriginName: strings.TrimSpace(r.OriginName),
			AddedAt:    addedAt,
		}
		if idx, exists := idxByGroup[group]; exists {
			outRules[idx] = entry
		} else {
			idxByGroup[group] = len(outRules)
			outRules = append(outRules, entry)
		}
	}

	return outNodes, outRules, nil
}

func loadSharedPool() (sharedPoolRecord, bool) {
	empty := sharedPoolRecord{
		Version: 2,
		Nodes:   []sharedPoolNode{},
		Rules:   []sharedPoolRule{},
	}
	raw, ok := poolKVGet(sharedPoolKVKey)
	if !ok || strings.TrimSpace(raw) == "" {
		return empty, false
	}
	var rec sharedPoolRecord
	if err := json.Unmarshal([]byte(raw), &rec); err != nil {
		return empty, false
	}
	if rec.Version == 0 {
		rec.Version = 2
	}
	if rec.Nodes == nil {
		rec.Nodes = []sharedPoolNode{}
	}
	if rec.Rules == nil {
		rec.Rules = []sharedPoolRule{}
	}
	return rec, true
}

func saveSharedPool(nodes []sharedPoolNode, rules []sharedPoolRule) (sharedPoolRecord, error) {
	if nodes == nil {
		nodes = []sharedPoolNode{}
	}
	if rules == nil {
		rules = []sharedPoolRule{}
	}
	rec := sharedPoolRecord{
		Version:   2,
		Nodes:     nodes,
		Rules:     rules,
		UpdatedAt: nowStr(),
	}
	b, err := json.Marshal(rec)
	if err != nil {
		return rec, err
	}
	if err := poolKVSet(sharedPoolKVKey, string(b)); err != nil {
		return rec, err
	}
	return rec, nil
}

// handlePoolGet GET /pool
func handlePoolGet(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	rec, saved := loadSharedPool()
	// 同源：受管节点的权威值在 VPS 台账，这里投影成只读池条目（id = "vps:<host>"），池 KV 不再存副本
	vpsList, err := loadVpsList()
	if err != nil {
		log.Printf("共享池投影 VPS 台账失败（按池内数据返回）：%v", err)
	}
	nodes, projected := mergeVpsProjection(rec.Nodes, vpsList)
	writeJSON(w, 200, map[string]any{
		"ok":        true,
		"saved":     saved,
		"version":   rec.Version,
		"nodes":     nodes,
		"rules":     rec.Rules,
		"updatedAt": rec.UpdatedAt,
		"projected": projected,
	})
}

// handlePoolSave POST /pool
func handlePoolSave(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Version int              `json:"version"`
		Nodes   []sharedPoolNode `json:"nodes"`
		Rules   []sharedPoolRule `json:"rules"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	// 投影条目（id 前缀 vps:）由台账派生，不写回 KV，避免又变成第二份副本
	cleanNodes, cleanRules, err := normalizeSharedPool(stripVpsProjection(req.Nodes), req.Rules)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	rec, err := saveSharedPool(cleanNodes, cleanRules)
	if err != nil {
		fail(w, 500, "保存共享池失败："+errText(err))
		return
	}
	log.Printf("共享池已保存：节点 %d 条，规则组 %d 条", len(rec.Nodes), len(rec.Rules))
	writeJSON(w, 200, map[string]any{
		"ok":        true,
		"saved":     true,
		"version":   rec.Version,
		"nodes":     rec.Nodes,
		"rules":     rec.Rules,
		"updatedAt": rec.UpdatedAt,
	})
}
