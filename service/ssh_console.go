package main

// ssh_console.go — 浏览器里的 SSH 终端（2026-11-29）
//
// 传输选型：**SSE 收输出 + POST 发输入**，不引入 WebSocket 依赖（服务是明文 HTTP，
// 且 EventSource 会自动带登录 Cookie，鉴权不用另造一套）。
//
// 安全边界：
//   · 目标只能是**已登记**的机器（routers 表里的路由 + vps 表里的远程 VPS），
//     不接受任意 host —— 否则这个接口等于把 99 变成公网 SSH 跳板；
//   · 鉴权沿用登录会话（Cookie）或 X-Vault-Key；
//   · 会话有上限（8 个）与空闲超时（15 分钟），进程退出时统一关闭；
//   · 密码只留在服务端，从不下发浏览器。

import (
	"encoding/base64"
	"fmt"
	"io"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	sshMaxSessions = 8
	sshIdleTimeout = 15 * time.Minute
	sshMaxLife     = 8 * time.Hour
)

// sshTarget 一个可连接的目标
type sshTarget struct {
	ID   string `json:"id"`   // router:<host> / vps:<host>
	Kind string `json:"kind"` // router | vps
	Name string `json:"name"`
	Host string `json:"host"`
	User string `json:"user"`
	Port int    `json:"port"`
}

// sshTargets 列出可打开的终端目标（路由 + 远程 VPS），都不含密码
func sshTargets() []sshTarget {
	out := []sshTarget{}
	if m, err := loadRouters(); err == nil {
		hosts := make([]string, 0, len(m))
		for h := range m {
			hosts = append(hosts, h)
		}
		sort.Strings(hosts)
		for _, h := range hosts {
			c := m[h]
			out = append(out, sshTarget{
				ID: "router:" + h, Kind: "router", Name: c.Name,
				Host: h, User: c.User, Port: c.Port,
			})
		}
	}
	if vs, err := loadVpsList(); err == nil {
		for _, v := range vs {
			out = append(out, sshTarget{
				ID: "vps:" + v.Host, Kind: "vps", Name: v.Name,
				Host: v.Host, User: v.User, Port: v.Port,
			})
		}
	}
	return out
}

// findSshTarget 按 id 找目标；找不到就拒绝（不允许任意 host）
func findSshTarget(id string) (sshTarget, bool) {
	for _, t := range sshTargets() {
		if t.ID == id {
			return t, true
		}
	}
	return sshTarget{}, false
}

// targetCred 取该目标的 SSH 凭据（服务端独有，不下发浏览器）
func targetCred(t sshTarget) (routerCred, bool) {
	if t.Kind == "vps" {
		if v, ok := getVps(t.Host); ok {
			return vpsCred(v), true
		}
		return routerCred{}, false
	}
	if m, err := loadRouters(); err == nil {
		if c, ok := m[t.Host]; ok {
			return c, true
		}
	}
	return routerCred{}, false
}

// ---- 会话 ----

// sshSession 一条交互式 SSH 会话（占一个 PTY）
type sshSession struct {
	ID     string
	Target sshTarget

	client *ssh.Client
	sess   *ssh.Session
	stdin  io.WriteCloser

	out       chan []byte
	done      chan struct{}
	closeOnce sync.Once

	createdAt  time.Time
	lastActive time.Time
	mu         sync.Mutex
	writeMu    sync.Mutex
}

func (s *sshSession) touch() {
	s.mu.Lock()
	s.lastActive = time.Now()
	s.mu.Unlock()
}

func (s *sshSession) idleFor() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	return time.Since(s.lastActive)
}

// Close 关会话：先关 stdin 让远端 shell 退出，再关 session/client
func (s *sshSession) Close() {
	s.closeOnce.Do(func() {
		close(s.done)
		if s.stdin != nil {
			_ = s.stdin.Close()
		}
		if s.sess != nil {
			_ = s.sess.Close()
		}
		if s.client != nil {
			_ = s.client.Close()
		}
	})
}

var (
	sshSessMu   sync.Mutex
	sshSessions = map[string]*sshSession{}
)

func newSessID() string { return randomToken(8) }

// openSshSession 建会话并申请 PTY
func openSshSession(t sshTarget, cols, rows int) (*sshSession, error) {
	if cols <= 0 || cols > 1000 {
		cols = 100
	}
	if rows <= 0 || rows > 500 {
		rows = 30
	}
	sshSessMu.Lock()
	n := len(sshSessions)
	sshSessMu.Unlock()
	if n >= sshMaxSessions {
		return nil, fmt.Errorf("会话数已达上限（%d），先关掉不用的终端", sshMaxSessions)
	}
	cred, ok := targetCred(t)
	if !ok {
		return nil, fmt.Errorf("找不到 %s 的 SSH 凭据（先在路由凭据 / VPS 台账里保存）", t.Host)
	}
	if t.Kind == "vps" && strings.TrimSpace(cred.Password) == "" {
		return nil, fmt.Errorf("该 VPS 尚未配置 SSH 连接通道（未验证），请先在「连接与 masque 部署」中填写 SSH 凭据并验证")
	}

	client, sess, err := sshDial(t.Host, cred)
	if err != nil {
		return nil, err
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := sess.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		sess.Close()
		client.Close()
		return nil, fmt.Errorf("申请 PTY 失败: %w", err)
	}
	stdin, err := sess.StdinPipe()
	if err != nil {
		sess.Close()
		client.Close()
		return nil, fmt.Errorf("stdin pipe: %w", err)
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		sess.Close()
		client.Close()
		return nil, fmt.Errorf("stdout pipe: %w", err)
	}
	if err := sess.Shell(); err != nil {
		sess.Close()
		client.Close()
		return nil, fmt.Errorf("启动 shell 失败: %w", err)
	}
	s := &sshSession{
		ID: newSessID(), Target: t, client: client, sess: sess, stdin: stdin,
		out: make(chan []byte, 256), done: make(chan struct{}),
		createdAt: time.Now(), lastActive: time.Now(),
	}
	sshSessMu.Lock()
	if len(sshSessions) >= sshMaxSessions {
		sshSessMu.Unlock()
		s.Close()
		return nil, fmt.Errorf("会话数已达上限（%d），先关掉不用的终端", sshMaxSessions)
	}
	sshSessions[s.ID] = s
	sshSessMu.Unlock()
	// 读循环：把 PTY 输出搬进 out（带背压，慢消费者会拖住远端 —— 这正是终端该有的行为）
	go func() {
		buf := make([]byte, 4096)
		for {
			n, rerr := stdout.Read(buf)
			if n > 0 {
				chunk := make([]byte, n)
				copy(chunk, buf[:n])
				select {
				case s.out <- chunk:
				case <-s.done:
					return
				}
			}
			if rerr != nil {
				close(s.out) // 远端 shell 结束
				dropSshSession(s.ID)
				return
			}
		}
	}()
	// 等 shell 退出后回收
	go func() {
		_ = sess.Wait()
		dropSshSession(s.ID)
	}()
	log.Printf("SSH 控制台：打开会话 %s → %s（%s@%s，%dx%d）", s.ID, t.Name, t.User, t.Host, cols, rows)
	return s, nil
}

func getSshSession(id string) (*sshSession, bool) {
	sshSessMu.Lock()
	defer sshSessMu.Unlock()
	s, ok := sshSessions[id]
	return s, ok
}

func dropSshSession(id string) {
	sshSessMu.Lock()
	s, ok := sshSessions[id]
	delete(sshSessions, id)
	sshSessMu.Unlock()
	if ok {
		s.Close()
	}
}

// sshJanitor 定期清理空闲/超时会话；main 里起一个 goroutine
func sshJanitor() {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for range t.C {
		sshSessMu.Lock()
		ids := make([]string, 0, len(sshSessions))
		for id := range sshSessions {
			ids = append(ids, id)
		}
		sshSessMu.Unlock()
		for _, id := range ids {
			s, ok := getSshSession(id)
			if !ok {
				continue
			}
			if s.idleFor() > sshIdleTimeout || time.Since(s.createdAt) > sshMaxLife {
				log.Printf("SSH 控制台：回收会话 %s（%s，空闲 %s）", id, s.Target.Host, s.idleFor().Round(time.Second))
				dropSshSession(id)
			}
		}
	}
}

// ---- HTTP ----

// handleSshTargets GET /ssh/targets
func handleSshTargets(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "targets": sshTargets()})
}

// handleSshOpen POST /ssh/open {target, cols, rows} → {id, target}
func handleSshOpen(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		Target string `json:"target"`
		Cols   int    `json:"cols"`
		Rows   int    `json:"rows"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	t, ok := findSshTarget(strings.TrimSpace(req.Target))
	if !ok {
		fail(w, 400, "未知目标（只能连已登记的路由 / VPS）")
		return
	}
	s, err := openSshSession(t, req.Cols, req.Rows)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": s.ID, "target": s.Target})
}

// handleSshStream GET /ssh/stream?id= —— SSE 输出流（base64 分块）
func handleSshStream(w http.ResponseWriter, r *http.Request) {
	if !sessionOrKeyAuth(w, r) {
		return
	}
	s, ok := getSshSession(strings.TrimSpace(r.URL.Query().Get("id")))
	if !ok {
		fail(w, 404, "会话不存在或已超时")
		return
	}
	fl, ok := w.(http.Flusher)
	if !ok {
		fail(w, 500, "服务器不支持流式输出")
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream; charset=utf-8")
	h.Set("Cache-Control", "no-cache")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	fmt.Fprint(w, ": connected\n\n")
	fl.Flush()

	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case chunk, open := <-s.out:
			if !open {
				fmt.Fprint(w, "event: end\ndata: closed\n\n")
				fl.Flush()
				return
			}
			s.touch()
			// SSE 的 data 不能含裸换行：用 base64 传原始字节，前端解码后写进 xterm
			fmt.Fprintf(w, "data: %s\n\n", base64.StdEncoding.EncodeToString(chunk))
			fl.Flush()
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			fl.Flush()
		case <-s.done:
			fmt.Fprint(w, "event: end\ndata: closed\n\n")
			fl.Flush()
			return
		case <-r.Context().Done():
			return // 浏览器断开：会话保留（可重连），由 janitor 兜底回收
		}
	}
}

// handleSshInput POST /ssh/input {id, data(base64)}
func handleSshInput(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		ID   string `json:"id"`
		Data string `json:"data"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	s, ok := getSshSession(strings.TrimSpace(req.ID))
	if !ok {
		fail(w, 404, "会话不存在或已超时")
		return
	}
	raw, err := base64.StdEncoding.DecodeString(req.Data)
	if err != nil {
		fail(w, 400, "输入不是合法 base64")
		return
	}
	if len(raw) == 0 {
		writeJSON(w, 200, map[string]any{"ok": true})
		return
	}
	s.touch()
	s.writeMu.Lock()
	_, err = s.stdin.Write(raw)
	s.writeMu.Unlock()
	if err != nil {
		dropSshSession(s.ID)
		fail(w, 502, "写入远端失败："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// handleSshResize POST /ssh/resize {id, cols, rows}
func handleSshResize(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		ID   string `json:"id"`
		Cols int    `json:"cols"`
		Rows int    `json:"rows"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	s, ok := getSshSession(strings.TrimSpace(req.ID))
	if !ok {
		fail(w, 404, "会话不存在或已超时")
		return
	}
	if req.Cols <= 0 || req.Rows <= 0 || req.Cols > 1000 || req.Rows > 500 {
		fail(w, 400, "终端尺寸不合法")
		return
	}
	s.touch()
	if err := s.sess.WindowChange(req.Rows, req.Cols); err != nil {
		fail(w, 502, "调整窗口失败："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// handleSshClose POST /ssh/close {id}
func handleSshClose(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	id := strings.TrimSpace(req.ID)
	if s, ok := getSshSession(id); ok {
		log.Printf("SSH 控制台：关闭会话 %s（%s）", id, s.Target.Host)
	}
	dropSshSession(id)
	writeJSON(w, 200, map[string]any{"ok": true})
}

// sshActiveCount 供 /health 之类展示（可选）
func sshActiveCount() int {
	sshSessMu.Lock()
	defer sshSessMu.Unlock()
	return len(sshSessions)
}
