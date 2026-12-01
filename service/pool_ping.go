package main

// pool_ping.go — 共享节点池的「测试延时」：从 99 本机对节点的服务器做一次 TCP 连接测速。
//
// 为什么在服务端测：浏览器拿不到原始 TCP，客户端也未必装得下这些节点；
// 99 到各机场/自建机房的连通性与实际下发后路由的连通性最接近，够用来排序挑节点。
//
// 接口（需登录 Cookie 或 X-Vault-Key，与共享池同口径 bucketWriteAuth）：
//
//	POST /pool/ping
//	  body: {"targets":[{"id":"<池内 id>","server":"host","port":443}]}
//	  resp: {"ok":true,"results":{"<id>":{"ok":true,"ms":42}}}
//	        失败项带 "error"（如 "connect: connection refused"、"timeout"），ms 为 0。
//
// 语义与约束：
//   - 每个目标只测一次 TCP 握手（含 DNS 解析），超时 2.5s，整体并发上限 12；
//   - 目标数上限 200，超过直接 400（避免被当成扫描器）；
//   - UDP-only 的协议（masque/quic）TCP 握手通常失败，会回 error，前端按「不可测」处理；
//   - 只读操作，不改任何配置，不写存储。

import (
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// poolPingTimeout 单次 TCP 连接测速的超时（含 DNS）
const poolPingTimeout = 2500 * time.Millisecond

// poolPingConcurrency 同时进行的测速连接数上限
const poolPingConcurrency = 12

// poolPingMaxTargets 单次请求最多测多少个（防滥用）
const poolPingMaxTargets = 200

// poolPingTarget 一个待测目标：池内 id + 服务器地址/端口
type poolPingTarget struct {
	ID     string `json:"id"`
	Server string `json:"server"`
	Port   any    `json:"port"` // 可能是数字或字符串，统一按字符串解析
}

// poolPingResult 测速结果：ok + 毫秒；失败给 error，ms 为 0
type poolPingResult struct {
	OK    bool   `json:"ok"`
	MS    int64  `json:"ms"`
	Error string `json:"error,omitempty"`
}

// poolPingDial 可替换的连接函数（单测注入，避免真连外网）
var poolPingDial = func(addr string, timeout time.Duration) (time.Duration, error) {
	start := time.Now()
	conn, err := net.DialTimeout("tcp", addr, timeout)
	if err != nil {
		return 0, err
	}
	_ = conn.Close()
	return time.Since(start), nil
}

// pingHostPort 解析端口并拼地址；端口不合法直接返回错误
func pingHostPort(server string, rawPort any) (string, error) {
	port := ""
	switch v := rawPort.(type) {
	case float64:
		port = strconv.Itoa(int(v))
	case int:
		port = strconv.Itoa(v)
	case string:
		port = v
	case json.Number:
		port = v.String()
	}
	n, err := strconv.Atoi(port)
	if err != nil || n <= 0 || n > 65535 {
		return "", errPortInvalid
	}
	if server == "" {
		return "", errServerMissing
	}
	return net.JoinHostPort(server, strconv.Itoa(n)), nil
}

type poolPingError string

func (e poolPingError) Error() string { return string(e) }

const (
	errPortInvalid   = poolPingError("端口不合法")
	errServerMissing = poolPingError("服务器地址为空")
)

// handlePoolPing POST /pool/ping —— 批量 TCP 连接测速（并发有上限，结果按 id 回）
func handlePoolPing(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !bucketWriteAuth(w, r) {
		return
	}
	var req struct {
		Targets []poolPingTarget `json:"targets"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if len(req.Targets) == 0 {
		fail(w, 400, "targets 不能为空")
		return
	}
	if len(req.Targets) > poolPingMaxTargets {
		fail(w, 400, "一次最多测 "+strconv.Itoa(poolPingMaxTargets)+" 个目标")
		return
	}

	results := make(map[string]poolPingResult, len(req.Targets))
	var mu sync.Mutex
	sem := make(chan struct{}, poolPingConcurrency)
	var wg sync.WaitGroup
	for _, t := range req.Targets {
		if t.ID == "" {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(t poolPingTarget) {
			defer wg.Done()
			defer func() { <-sem }()
			res := poolPingResult{}
			addr, err := pingHostPort(t.Server, t.Port)
			if err != nil {
				res.Error = err.Error()
			} else if d, derr := poolPingDial(addr, poolPingTimeout); derr != nil {
				// 超时/拒绝/解析失败统一回错误文案（前端显示为「不可测」）
				if ne, ok := derr.(net.Error); ok && ne.Timeout() {
					res.Error = "timeout"
				} else {
					res.Error = derr.Error()
				}
			} else {
				res.OK = true
				res.MS = d.Milliseconds()
				if res.MS == 0 {
					res.MS = 1 // 0ms 会让人以为是没测，按最小 1ms 记
				}
			}
			mu.Lock()
			results[t.ID] = res
			mu.Unlock()
		}(t)
	}
	wg.Wait()
	writeJSON(w, 200, map[string]any{"ok": true, "results": results})
}