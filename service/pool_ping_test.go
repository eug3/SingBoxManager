package main

// pool_ping_test.go — 测速接口的纯逻辑测试：地址拼装、并发/上限、成功/失败/超时结果形状。
// 不碰外网：poolPingDial 被替换成假连接函数。

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPingHostPort(t *testing.T) {
	cases := []struct {
		name   string
		server string
		port   any
		want   string
		wantOK bool
	}{
		{"数字端口", "example.com", float64(443), "example.com:443", true},
		{"字符串端口", "example.com", "8443", "example.com:8443", true},
		{"IPv6", "2603:c024::1", float64(443), "[2603:c024::1]:443", true},
		{"端口为 0", "a.com", float64(0), "", false},
		{"端口越界", "a.com", float64(70000), "", false},
		{"端口非数字", "a.com", "abc", "", false},
		{"空服务器", "", float64(443), "", false},
	}
	for _, c := range cases {
		got, err := pingHostPort(c.server, c.port)
		if c.wantOK && (err != nil || got != c.want) {
			t.Errorf("%s: got %q err=%v，期望 %q", c.name, got, err, c.want)
		}
		if !c.wantOK && err == nil {
			t.Errorf("%s: 期望报错，实际 got %q", c.name, got)
		}
	}
}

// pingServer 起一个只信任 vault key 的处理器（bucketWriteAuth 需要密钥或同源）
func pingServer(t *testing.T) *httptest.Server {
	t.Helper()
	// vaultKey 是包内全局（启动时从环境读），单测里直接替换并在结束时还原
	old := vaultKey
	vaultKey = "test-key"
	t.Cleanup(func() { vaultKey = old })
	mux := http.NewServeMux()
	mux.HandleFunc("POST /pool/ping", handlePoolPing)
	return httptest.NewServer(mux)
}

func postPing(t *testing.T, url, body string) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, url, strings.NewReader(body))
	if err != nil {
		t.Fatalf("建请求失败：%v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Vault-Key", "test-key")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("请求失败：%v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp, raw
}

func TestPoolPingResults(t *testing.T) {
	orig := poolPingDial
	defer func() { poolPingDial = orig }()
	poolPingDial = func(addr string, timeout time.Duration) (time.Duration, error) {
		switch {
		case strings.HasPrefix(addr, "ok.example.com:"):
			return 42 * time.Millisecond, nil
		case strings.HasPrefix(addr, "fast.example.com:"):
			return 0, nil // 亚毫秒：应记成 1ms
		case strings.HasPrefix(addr, "slow.example.com:"):
			return 0, timeoutErr{}
		default:
			return 0, errRefused
		}
	}
	srv := pingServer(t)
	defer srv.Close()

	body := `{"targets":[
		{"id":"a","server":"ok.example.com","port":443},
		{"id":"b","server":"fast.example.com","port":"8443"},
		{"id":"c","server":"slow.example.com","port":443},
		{"id":"d","server":"dead.example.com","port":443},
		{"id":"e","server":"ok.example.com","port":0}
	]}`
	resp, raw := postPing(t, srv.URL+"/pool/ping", body)
	if resp.StatusCode != 200 {
		t.Fatalf("状态 %d：%s", resp.StatusCode, raw)
	}
	var got struct {
		OK      bool                      `json:"ok"`
		Results map[string]poolPingResult `json:"results"`
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("解析应答失败：%v（%s）", err, raw)
	}
	if !got.OK || len(got.Results) != 5 {
		t.Fatalf("结果数 %d（%s）", len(got.Results), raw)
	}
	if r := got.Results["a"]; !r.OK || r.MS != 42 {
		t.Errorf("a: %+v，期望 ok 42ms", r)
	}
	if r := got.Results["b"]; !r.OK || r.MS != 1 {
		t.Errorf("b: %+v，期望 ok 1ms（亚毫秒按 1 记）", r)
	}
	if r := got.Results["c"]; r.OK || r.Error != "timeout" {
		t.Errorf("c: %+v，期望 timeout", r)
	}
	if r := got.Results["d"]; r.OK || r.Error == "" {
		t.Errorf("d: %+v，期望带 error", r)
	}
	if r := got.Results["e"]; r.OK || r.Error != "端口不合法" {
		t.Errorf("e: %+v，期望端口不合法", r)
	}
}

func TestPoolPingRejects(t *testing.T) {
	srv := pingServer(t)
	defer srv.Close()
	if resp, _ := postPing(t, srv.URL+"/pool/ping", `{"targets":[]}`); resp.StatusCode != 400 {
		t.Errorf("空 targets 期望 400，实际 %d", resp.StatusCode)
	}
	// 超过上限
	var sb strings.Builder
	sb.WriteString(`{"targets":[`)
	for i := 0; i < poolPingMaxTargets+1; i++ {
		if i > 0 {
			sb.WriteString(",")
		}
		sb.WriteString(`{"id":"x","server":"a.com","port":443}`)
	}
	sb.WriteString(`]}`)
	if resp, _ := postPing(t, srv.URL+"/pool/ping", sb.String()); resp.StatusCode != 400 {
		t.Errorf("超上限期望 400，实际 %d", resp.StatusCode)
	}
	// 无密钥
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/pool/ping", strings.NewReader(`{"targets":[{"id":"a","server":"a.com","port":443}]}`))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("请求失败：%v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 401 {
		t.Errorf("无密钥期望 401，实际 %d", resp.StatusCode)
	}
}

// timeoutErr 模拟 net.Error 超时
type timeoutErr struct{}

func (timeoutErr) Error() string   { return "i/o timeout" }
func (timeoutErr) Timeout() bool   { return true }
func (timeoutErr) Temporary() bool { return true }

// errRefused 模拟连接被拒
var errRefused = refusedErr{}

type refusedErr struct{}

func (refusedErr) Error() string { return "connect: connection refused" }
