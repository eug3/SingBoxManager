package main

// pool_vps.go — 共享节点池与「远程 VPS 台账」的同源合并。
//
// 问题：受管的节点信息以前存两份——VPS 台账的 node_json（部署/探测时写入）和共享池里的一条副本。
// 两边各存一份就会出现「改了一处，另一处还是旧值」，订阅（按池生成）与服务器实际配置对不上。
//
// 口径（单一数据源）：
//   · VPS 台账 = 受管节点的唯一存储（部署/探测写好 node_json 就是权威值）；
//   · 共享池 = 唯一的读取/下发入口，但**不再持久化**受管节点的副本——读取时把台账记录投影成
//     id 为 "vps:<host>" 的池条目（managed=true，只读）；
//   · 池里手工新增的节点（含同服务器的其它协议）继续保存在池 KV，不受影响；
//   · 保存池时丢弃 "vps:" 前缀的投影条目（它们由台账派生，不该被写回 KV）。
//
// 这样控制台看到的池、订阅合成用的池、服务器上的实际配置三者同源，不会再各存一份。

import (
	"encoding/json"
	"strings"
)

// vpsPoolIDPrefix 台账投影条目的 id 前缀（只读，不落 KV）
const vpsPoolIDPrefix = "vps:"

// vpsPoolID 台账主机 → 投影条目 id
func vpsPoolID(host string) string { return vpsPoolIDPrefix + strings.TrimSpace(host) }

// isVpsProjection 判断一条池条目是否是台账投影（只读）
func isVpsProjection(n sharedPoolNode) bool {
	return strings.HasPrefix(strings.TrimSpace(n.ID), vpsPoolIDPrefix)
}

// vpsRecordToPoolNode 把一条 VPS 台账记录投影成共享池条目。
// node_json 为空或解析不出 tag/server 的记录跳过（还没部署过的台账没有节点信息）。
func vpsRecordToPoolNode(rec vpsRec) (sharedPoolNode, bool) {
	raw := strings.TrimSpace(rec.NodeJSON)
	if raw == "" {
		return sharedPoolNode{}, false
	}
	var node map[string]any
	if err := json.Unmarshal([]byte(raw), &node); err != nil || node == nil {
		return sharedPoolNode{}, false
	}
	tag := jsonString(node["tag"])
	server := jsonString(node["server"])
	if tag == "" || server == "" {
		return sharedPoolNode{}, false
	}
	typ := jsonString(node["type"])
	if strings.HasPrefix(typ, "masque") {
		if fixed := normalizeMasquePrimaryTag(rec, tag); fixed != tag {
			tag = fixed
			node["tag"] = tag
			if b, err := json.Marshal(node); err == nil {
				raw = string(b)
			}
		}
	}
	kind := "outbound"
	if strings.HasPrefix(typ, "masque") {
		kind = "endpoint"
	}
	host := strings.TrimSpace(rec.Host)
	return sharedPoolNode{
		ID:         vpsPoolID(host),
		SourceAPI:  "vps:" + host,
		SourceName: strings.TrimSpace(rec.Name),
		VpsHost:    host,
		Tag:        tag,
		Kind:       kind,
		Node:       json.RawMessage(raw),
	}, true
}

// mergeVpsProjection 合并「台账投影 + 池内手工/内建条目」。
//
// 去重口径：池 KV 里若遗留了与投影同主机、同 tag 的旧副本（历史数据），以台账为准丢弃旧副本；
// 同主机其它 tag 的条目（例如手工加的 anytls 变体）保留，不算重复。
func mergeVpsProjection(kvNodes []sharedPoolNode, vpsList []vpsRec) (merged []sharedPoolNode, projected int) {
	projections := make([]sharedPoolNode, 0, len(vpsList))
	type key struct{ host, tag string }
	managed := make(map[key]bool, len(vpsList))
	// 投影节点的「tag → server」：池里同名同服务器的旧副本也算重复（历史上有些副本丢了 vpsHost 字段）
	projTagServer := make(map[string]string, len(vpsList))
	for _, rec := range vpsList {
		p, ok := vpsRecordToPoolNode(rec)
		if !ok {
			continue
		}
		projections = append(projections, p)
		managed[key{strings.ToLower(strings.TrimSpace(p.VpsHost)), p.Tag}] = true
		var payload map[string]any
		if err := json.Unmarshal(p.Node, &payload); err == nil {
			if srv := jsonString(payload["server"]); srv != "" {
				projTagServer[p.Tag] = strings.ToLower(srv)
			}
		}
	}
	kept := make([]sharedPoolNode, 0, len(kvNodes))
	for _, n := range kvNodes {
		if isVpsProjection(n) {
			continue // 投影条目不落 KV，历史遗留的也丢掉
		}
		if n.VpsHost != "" && managed[key{strings.ToLower(strings.TrimSpace(n.VpsHost)), n.Tag}] {
			continue // 与台账投影重复的旧副本：以台账为准
		}
		if srv, ok := projTagServer[n.Tag]; ok {
			var payload map[string]any
			if err := json.Unmarshal(n.Node, &payload); err == nil {
				if strings.ToLower(jsonString(payload["server"])) == srv {
					continue // 同名同服务器：同一个节点的旧副本，以台账为准
				}
			}
		}
		kept = append(kept, n)
	}
	merged = append(projections, kept...)
	return merged, len(projections)
}

// stripVpsProjection 保存池之前剔除投影条目（它们由台账派生，写回 KV 会变成第二份副本）
func stripVpsProjection(nodes []sharedPoolNode) []sharedPoolNode {
	out := make([]sharedPoolNode, 0, len(nodes))
	for _, n := range nodes {
		if isVpsProjection(n) {
			continue
		}
		out = append(out, n)
	}
	return out
}
