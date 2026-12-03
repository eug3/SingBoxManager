package main

// pool_vps_test.go — 共享池与 VPS 台账同源合并的纯函数测试。

import (
	"encoding/json"
	"testing"
)

func mkPoolNode(id, tag, vpsHost, typ, server string) sharedPoolNode {
	n, _ := json.Marshal(map[string]any{"type": typ, "tag": tag, "server": server, "server_port": 443})
	return sharedPoolNode{ID: id, Tag: tag, VpsHost: vpsHost, Kind: "outbound", Node: n}
}

func TestVpsRecordToPoolNode(t *testing.T) {
	rec := vpsRec{Host: "ali.onino.xyz", Name: "ali", NodeJSON: `{"type":"masque-client","tag":"ali","server":"ali.onino.xyz","server_port":443}`}
	p, ok := vpsRecordToPoolNode(rec)
	if !ok {
		t.Fatal("应当投影成功")
	}
	if p.ID != "vps:ali.onino.xyz" || p.VpsHost != "ali.onino.xyz" || p.Tag != "ali" || p.Kind != "endpoint" {
		t.Errorf("投影结果不对：%+v", p)
	}
	if !isVpsProjection(p) {
		t.Error("投影条目应被识别为 vps 投影（只读）")
	}
	// 历史脏数据：masque-client 主节点被写成 ali-anytls，投影时要归一成 ali-masque，
	// 否则池里真实 anytls 会被挤成 ali-anytls-2。
	badTag := vpsRec{Host: "ali.onino.xyz", Name: "ali", NodeJSON: `{"type":"masque-client","tag":"ali-anytls","server":"ali.onino.xyz","server_port":443}`}
	p2, ok := vpsRecordToPoolNode(badTag)
	if !ok || p2.Tag != "ali-masque" {
		t.Fatalf("masque 主节点 tag 应归一为 ali-masque：%+v ok=%v", p2, ok)
	}
	var payload map[string]any
	if err := json.Unmarshal(p2.Node, &payload); err != nil || jsonString(payload["tag"]) != "ali-masque" {
		t.Fatalf("投影的 node JSON 里 tag 也应同步为 ali-masque：%s", string(p2.Node))
	}
	// 没部署过 / JSON 坏 / 缺 tag：不投影
	for _, bad := range []vpsRec{
		{Host: "a", NodeJSON: ""},
		{Host: "a", NodeJSON: "{坏"},
		{Host: "a", NodeJSON: `{"type":"vless","server":"a.onino.xyz"}`},
	} {
		if _, ok := vpsRecordToPoolNode(bad); ok {
			t.Errorf("不该投影：%+v", bad)
		}
	}
}

func TestMergeVpsProjection(t *testing.T) {
	vpsList := []vpsRec{
		{Host: "ali.onino.xyz", Name: "ali", NodeJSON: `{"type":"masque-client","tag":"ali","server":"ali.onino.xyz","server_port":443}`},
		{Host: "g.onino.xyz", Name: "g", NodeJSON: `{"type":"masque-client","tag":"g.t","server":"g.onino.xyz","server_port":443}`},
	}
	kv := []sharedPoolNode{
		mkPoolNode("builtin:direct", "DIRECT", "", "direct", ""),                          // 内建：保留
		mkPoolNode("old-alias", "ali", "ali.onino.xyz", "masque-client", "ali.onino.xyz"), // 与台账重复的旧副本：丢掉
		mkPoolNode("manual-anytls", "ali-anytls", "", "anytls", "ali.onino.xyz"),          // 同服务器其它协议：保留
		mkPoolNode("vps:stale", "x", "x.onino.xyz", "vless", "x.onino.xyz"),               // 历史遗留投影：丢掉
		mkPoolNode("dup-lost-host", "g.t", "", "masque-client", "g.onino.xyz"),            // 丢了 vpsHost 的同名同服务器副本：丢掉
	}
	merged, projected := mergeVpsProjection(kv, vpsList)
	if projected != 2 {
		t.Errorf("投影条目数 %d，期望 2", projected)
	}
	ids := make([]string, 0, len(merged))
	for _, n := range merged {
		ids = append(ids, n.ID)
	}
	want := []string{"vps:ali.onino.xyz", "vps:g.onino.xyz", "builtin:direct", "manual-anytls"}
	if len(ids) != len(want) {
		t.Fatalf("合并后 %d 条 %v，期望 %v", len(ids), ids, want)
	}
	for i := range want {
		if ids[i] != want[i] {
			t.Errorf("第 %d 条是 %q，期望 %q（全量 %v）", i, ids[i], want[i], ids)
		}
	}
}

func TestStripVpsProjection(t *testing.T) {
	in := []sharedPoolNode{
		mkPoolNode("vps:a", "a", "a.onino.xyz", "vless", "a.onino.xyz"),
		mkPoolNode("manual", "m", "", "vless", "m.onino.xyz"),
	}
	out := stripVpsProjection(in)
	if len(out) != 1 || out[0].ID != "manual" {
		t.Errorf("保存前应只剔除投影条目，实际 %+v", out)
	}
}

// 同源闭环：台账里的端口改了，池读取结果必须跟着变（不再有第二份副本挡着）
func TestPoolFollowsVpsRecord(t *testing.T) {
	kv := []sharedPoolNode{mkPoolNode("old", "ali", "ali.onino.xyz", "masque-client", "ali.onino.xyz")}
	before, _ := mergeVpsProjection(kv, []vpsRec{{Host: "ali.onino.xyz", Name: "ali",
		NodeJSON: `{"type":"masque-client","tag":"ali","server":"ali.onino.xyz","server_port":443}`}})
	after, _ := mergeVpsProjection(kv, []vpsRec{{Host: "ali.onino.xyz", Name: "ali",
		NodeJSON: `{"type":"masque-client","tag":"ali","server":"ali.onino.xyz","server_port":8443}`}})
	port := func(nodes []sharedPoolNode) int {
		var m map[string]any
		_ = json.Unmarshal(nodes[0].Node, &m)
		if f, ok := m["server_port"].(float64); ok {
			return int(f)
		}
		return 0
	}
	if port(before) != 443 || port(after) != 8443 {
		t.Errorf("池应跟随台账：before=%d after=%d", port(before), port(after))
	}
}
