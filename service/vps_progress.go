package main

// vps_progress.go — 远程 VPS sing-box 版本升级/回滚/自动更新巡检的实时进度与状态跟踪。
//
// 所有进度全部基于后端真实阶段、真实 HTTP 下载字节、真实 SSH 上传字节与远端脚本输出的
// `STAGE=...` 标记驱动（无前端假进度条），供 GET /vps/version/progress 轮询读取。

import (
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	vpsProgressTTL          = 5 * time.Minute
	vpsProgressPollInterval = 200 * time.Millisecond
)

// ---- 流式进度读取器 & 行回调写入器 ----

// progressReader 包装底层 io.Reader，节流回调已读字节数、总字节数（未知为 <=0）与吞吐率 (B/s)。
type progressReader struct {
	r             io.Reader
	total         int64
	done          int64
	started       time.Time
	lastReport    time.Time
	interval      time.Duration
	cb            func(done, total int64, bps float64)
	reportedFinal bool
}

func newProgressReader(r io.Reader, total int64, cb func(done, total int64, bps float64)) io.Reader {
	if r == nil || cb == nil {
		return r
	}
	now := time.Now()
	return &progressReader{
		r:        r,
		total:    total,
		started:  now,
		interval: vpsProgressPollInterval,
		cb:       cb,
	}
}

func (pr *progressReader) Read(p []byte) (int, error) {
	n, err := pr.r.Read(p)
	if n > 0 {
		pr.done += int64(n)
	}
	now := time.Now()
	isEOF := err == io.EOF || (pr.total > 0 && pr.done >= pr.total)
	if isEOF && !pr.reportedFinal {
		pr.reportedFinal = true
		pr.lastReport = now
		pr.cb(pr.done, pr.total, pr.currentBps(now))
		return n, err
	}
	if n > 0 && (pr.lastReport.IsZero() || now.Sub(pr.lastReport) >= pr.interval) {
		pr.lastReport = now
		pr.cb(pr.done, pr.total, pr.currentBps(now))
	}
	return n, err
}

func (pr *progressReader) currentBps(now time.Time) float64 {
	elapsed := now.Sub(pr.started).Seconds()
	if elapsed < 0.1 {
		return 0
	}
	return float64(pr.done) / elapsed
}

// lineHookWriter 同时把写入的数据存进 syncBuffer，并按完整行实时触发 onLine 回调（锁外调用防死锁）。
type lineHookWriter struct {
	dst    *syncBuffer
	mu     sync.Mutex
	buf    []byte
	onLine func(string)
}

func (w *lineHookWriter) Write(p []byte) (int, error) {
	n, err := w.dst.Write(p)
	if w.onLine == nil || n == 0 {
		return n, err
	}
	var lines []string
	w.mu.Lock()
	w.buf = append(w.buf, p[:n]...)
	for {
		idx := -1
		for i, b := range w.buf {
			if b == '\n' {
				idx = i
				break
			}
		}
		if idx < 0 {
			break
		}
		line := strings.TrimRight(string(w.buf[:idx]), "\r")
		lines = append(lines, line)
		w.buf = append(w.buf[:0], w.buf[idx+1:]...)
	}
	w.mu.Unlock()

	for _, line := range lines {
		w.onLine(line)
	}
	return n, err
}

// Flush 把缓冲区最后不足一行的残余内容吐给 onLine（SSH 会话结束或超时收尾时调用）。
func (w *lineHookWriter) Flush() {
	if w == nil || w.onLine == nil {
		return
	}
	w.mu.Lock()
	if len(w.buf) == 0 {
		w.mu.Unlock()
		return
	}
	rem := strings.TrimRight(string(w.buf), "\r")
	w.buf = nil
	w.mu.Unlock()
	if rem != "" {
		w.onLine(rem)
	}
}

// ---- 进度数据结构与字节格式化 ----

type vpsTransferStat struct {
	Kind  string  `json:"kind"` // download | upload
	Done  int64   `json:"done"`
	Total int64   `json:"total"`
	Pct   int     `json:"pct"` // 0..100，未知总大小为 -1
	Bps   float64 `json:"bps"`
}

type vpsProgressStep struct {
	Key    string  `json:"key"`
	Label  string  `json:"label"`
	State  string  `json:"state"` // pending | active | done | failed | skipped
	Detail string  `json:"detail,omitempty"`
	Secs   float64 `json:"secs,omitempty"`
}

type vpsOpProgress struct {
	Host          string            `json:"host"`
	Name          string            `json:"name"`
	Action        string            `json:"action"` // upgrade | rollback | check
	Trigger       string            `json:"trigger"`
	FromVersion   string            `json:"fromVersion"`
	TargetVersion string            `json:"targetVersion"`
	Status        string            `json:"status"` // running | ok | uptodate | skipped | rolled_back | failed
	Stage         string            `json:"stage"`
	StageLabel    string            `json:"stageLabel"`
	Detail        string            `json:"detail"`
	Percent       int               `json:"percent"` // 0..100 或 -1
	Transfer      *vpsTransferStat  `json:"transfer,omitempty"`
	Steps         []vpsProgressStep `json:"steps"`
	StartedAt     string            `json:"startedAt"`
	UpdatedAt     string            `json:"updatedAt"`
	ElapsedSecs   float64           `json:"elapsedSecs"`
	Error         string            `json:"error,omitempty"`
}

type vpsSweepProgress struct {
	Running     bool    `json:"running"`
	Trigger     string  `json:"trigger"`
	OnlyHost    string  `json:"onlyHost,omitempty"`
	Total       int     `json:"total"`
	Index       int     `json:"index"`
	CurrentHost string  `json:"currentHost,omitempty"`
	CurrentName string  `json:"currentName,omitempty"`
	Stage       string  `json:"stage"` // releases | host | done
	Detail      string  `json:"detail"`
	Updated     int     `json:"updated"`
	Skipped     int     `json:"skipped"`
	Failed      int     `json:"failed"`
	StartedAt   string  `json:"startedAt"`
	UpdatedAt   string  `json:"updatedAt"`
	ElapsedSecs float64 `json:"elapsedSecs"`
	Error       string  `json:"error,omitempty"`
}

func round1(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*10) / 10
}

func clampPct(pct int) int {
	if pct < 0 {
		return 0
	}
	if pct > 100 {
		return 100
	}
	return pct
}

func formatBytesText(n int64) string {
	if n < 0 {
		return "0 B"
	}
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.2f GB", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.0f KB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

func formatTransferDetail(done, total int64, bps float64) string {
	speed := ""
	if bps > 0 {
		speed = fmt.Sprintf(" · %s/s", formatBytesText(int64(bps)))
	}
	if total > 0 {
		pct := clampPct(int(done * 100 / total))
		return fmt.Sprintf("%s / %s (%d%%)%s", formatBytesText(done), formatBytesText(total), pct, speed)
	}
	return fmt.Sprintf("%s%s", formatBytesText(done), speed)
}

// ---- 线程安全进度存储 ----

type vpsHostProgressEntry struct {
	data        vpsOpProgress
	started     time.Time
	stepStarted time.Time
	finishedAt  time.Time
	done        bool
}

type vpsSweepEntry struct {
	seq        uint64
	data       vpsSweepProgress
	started    time.Time
	finishedAt time.Time
	done       bool
}

var (
	vpsProgressMu   sync.Mutex
	vpsHostProgress = make(map[string]*vpsHostProgressEntry)
	vpsSweepState   *vpsSweepEntry
	vpsSweepSeq     uint64
)

func buildVpsSteps(action string) []vpsProgressStep {
	switch action {
	case "rollback":
		return []vpsProgressStep{
			{Key: "probe", Label: "探测远端环境与备份", State: "pending"},
			{Key: "apply", Label: "解压备份并重启服务", State: "pending"},
			{Key: "verify", Label: "回读确认回滚状态", State: "pending"},
		}
	case "check":
		return []vpsProgressStep{
			{Key: "probe", Label: "探测远端当前版本", State: "pending"},
			{Key: "check", Label: "比对通道最新版本", State: "pending"},
		}
	default:
		return []vpsProgressStep{
			{Key: "probe", Label: "探测远端环境", State: "pending"},
			{Key: "package", Label: "准备安装包", State: "pending"},
			{Key: "upload", Label: "上传二进制到 VPS", State: "pending"},
			{Key: "apply", Label: "校验配置并替换重启", State: "pending"},
			{Key: "verify", Label: "回读确认新状态", State: "pending"},
		}
	}
}

func vpsProgressStatusLabel(status string) string {
	switch status {
	case "ok":
		return "操作完成"
	case "uptodate":
		return "已是最新"
	case "skipped":
		return "已跳过"
	case "rolled_back":
		return "已自动回滚"
	case "failed":
		return "操作失败"
	default:
		return "进行中"
	}
}

func pruneVpsProgressLocked(now time.Time) {
	for h, e := range vpsHostProgress {
		if e.done && !e.finishedAt.IsZero() && now.Sub(e.finishedAt) > vpsProgressTTL {
			delete(vpsHostProgress, h)
		}
	}
	if vpsSweepState != nil && vpsSweepState.done && !vpsSweepState.finishedAt.IsZero() && now.Sub(vpsSweepState.finishedAt) > vpsProgressTTL {
		vpsSweepState = nil
	}
}

// vpsHostTracker 绑定某一次操作实例，保证旧操作 defer 不会误覆盖新操作。
type vpsHostTracker struct {
	host  string
	entry *vpsHostProgressEntry
}

func startVpsOpProgress(host, name, action, trigger, fromVer, targetVer string) *vpsHostTracker {
	now := time.Now()
	nowStr := now.UTC().Format(time.RFC3339)
	entry := &vpsHostProgressEntry{
		started:     now,
		stepStarted: now,
		data: vpsOpProgress{
			Host:          host,
			Name:          name,
			Action:        action,
			Trigger:       trigger,
			FromVersion:   fromVer,
			TargetVersion: targetVer,
			Status:        "running",
			Stage:         "init",
			StageLabel:    "准备执行",
			Detail:        "正在初始化操作…",
			Percent:       0,
			Steps:         buildVpsSteps(action),
			StartedAt:     nowStr,
			UpdatedAt:     nowStr,
		},
	}
	vpsProgressMu.Lock()
	pruneVpsProgressLocked(now)
	vpsHostProgress[host] = entry
	vpsProgressMu.Unlock()
	return &vpsHostTracker{host: host, entry: entry}
}

func (t *vpsHostTracker) activeLocked() bool {
	if t == nil || t.entry == nil || t.entry.done {
		return false
	}
	return vpsHostProgress[t.host] == t.entry
}

func (t *vpsHostTracker) setFromVersion(ver string) {
	if t == nil || ver == "" {
		return
	}
	vpsProgressMu.Lock()
	if t.activeLocked() {
		t.entry.data.FromVersion = ver
		t.entry.data.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	vpsProgressMu.Unlock()
}

func (t *vpsHostTracker) setTargetVersion(ver string) {
	if t == nil || ver == "" {
		return
	}
	vpsProgressMu.Lock()
	if t.activeLocked() {
		t.entry.data.TargetVersion = ver
		t.entry.data.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	vpsProgressMu.Unlock()
}

func (t *vpsHostTracker) setPercentLocked(pct int) {
	if pct < 0 {
		return
	}
	p := clampPct(pct)
	if t.entry.data.Percent < 0 || p > t.entry.data.Percent {
		t.entry.data.Percent = p
	}
}

func (t *vpsHostTracker) activateStep(key, detail string, pct int) {
	if t == nil {
		return
	}
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if !t.activeLocked() {
		return
	}
	t.entry.stepStarted = now
	t.entry.data.Transfer = nil
	t.entry.data.Stage = key
	for i := range t.entry.data.Steps {
		s := &t.entry.data.Steps[i]
		if s.Key == key {
			s.State = "active"
			s.Detail = detail
			t.entry.data.StageLabel = s.Label
			break
		}
	}
	t.entry.data.Detail = detail
	t.setPercentLocked(pct)
	t.entry.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	t.entry.data.ElapsedSecs = round1(now.Sub(t.entry.started).Seconds())
}

func (t *vpsHostTracker) updateStepDetail(key, detail string, pct int) {
	if t == nil {
		return
	}
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if !t.activeLocked() {
		return
	}
	for i := range t.entry.data.Steps {
		if t.entry.data.Steps[i].Key == key {
			t.entry.data.Steps[i].Detail = detail
			break
		}
	}
	if detail != "" {
		t.entry.data.Detail = detail
	}
	t.setPercentLocked(pct)
	t.entry.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	t.entry.data.ElapsedSecs = round1(now.Sub(t.entry.started).Seconds())
}

func (t *vpsHostTracker) updateTransfer(stepKey, kind string, done, total int64, bps float64, detail string, basePct, spanPct int) {
	if t == nil {
		return
	}
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if !t.activeLocked() {
		return
	}
	pct := -1
	overallPct := -1
	if total > 0 {
		pct = clampPct(int(done * 100 / total))
		overallPct = basePct + int(math.Round(float64(spanPct)*float64(done)/float64(total)))
		if overallPct > basePct+spanPct {
			overallPct = basePct + spanPct
		}
	} else {
		fallback := basePct + spanPct/4
		if t.entry.data.Percent < fallback {
			overallPct = fallback
		}
	}
	t.entry.data.Transfer = &vpsTransferStat{
		Kind:  kind,
		Done:  done,
		Total: total,
		Pct:   pct,
		Bps:   round1(bps),
	}
	for i := range t.entry.data.Steps {
		if t.entry.data.Steps[i].Key == stepKey {
			t.entry.data.Steps[i].Detail = detail
			break
		}
	}
	if detail != "" {
		t.entry.data.Detail = detail
	}
	if overallPct >= 0 {
		t.setPercentLocked(overallPct)
	}
	t.entry.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	t.entry.data.ElapsedSecs = round1(now.Sub(t.entry.started).Seconds())
}

func (t *vpsHostTracker) completeStep(key, detail string, pct int) {
	if t == nil {
		return
	}
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if !t.activeLocked() {
		return
	}
	t.entry.data.Transfer = nil
	secs := round1(now.Sub(t.entry.stepStarted).Seconds())
	for i := range t.entry.data.Steps {
		s := &t.entry.data.Steps[i]
		if s.Key == key {
			s.State = "done"
			s.Secs = secs
			if detail != "" {
				s.Detail = detail
			}
			break
		}
	}
	if detail != "" {
		t.entry.data.Detail = detail
	}
	t.setPercentLocked(pct)
	t.entry.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	t.entry.data.ElapsedSecs = round1(now.Sub(t.entry.started).Seconds())
}

func (t *vpsHostTracker) skipStep(key, detail string, pct int) {
	if t == nil {
		return
	}
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if !t.activeLocked() {
		return
	}
	t.entry.data.Transfer = nil
	for i := range t.entry.data.Steps {
		s := &t.entry.data.Steps[i]
		if s.Key == key {
			s.State = "skipped"
			if detail != "" {
				s.Detail = detail
			}
			break
		}
	}
	if detail != "" {
		t.entry.data.Detail = detail
	}
	t.setPercentLocked(pct)
	t.entry.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	t.entry.data.ElapsedSecs = round1(now.Sub(t.entry.started).Seconds())
}

func (t *vpsHostTracker) failStep(key, detail string) {
	if t == nil {
		return
	}
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if !t.activeLocked() {
		return
	}
	t.entry.data.Transfer = nil
	secs := round1(now.Sub(t.entry.stepStarted).Seconds())
	for i := range t.entry.data.Steps {
		s := &t.entry.data.Steps[i]
		if s.Key == key {
			s.State = "failed"
			s.Secs = secs
			if detail != "" {
				s.Detail = detail
			}
			break
		}
	}
	if detail != "" {
		t.entry.data.Detail = detail
	}
	t.entry.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	t.entry.data.ElapsedSecs = round1(now.Sub(t.entry.started).Seconds())
}

// finish 幂等地把一次进度记录置为终态，安全配合 defer 兜底防止异常退出卡在 running。
func (t *vpsHostTracker) finish(status, detail, errMsg string) {
	if t == nil || t.entry == nil {
		return
	}
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if t.entry.done {
		return
	}
	t.entry.done = true
	t.entry.finishedAt = now
	if cur := vpsHostProgress[t.host]; cur != nil && cur != t.entry {
		return
	}
	if status == "failed" || status == "rolled_back" {
		for i := range t.entry.data.Steps {
			s := &t.entry.data.Steps[i]
			if s.State == "active" {
				s.State = "failed"
				s.Secs = round1(now.Sub(t.entry.stepStarted).Seconds())
				if errMsg != "" && s.Detail == "" {
					s.Detail = errMsg
				}
			}
		}
	}
	t.entry.data.Status = status
	t.entry.data.Stage = "done"
	t.entry.data.StageLabel = vpsProgressStatusLabel(status)
	if detail != "" {
		t.entry.data.Detail = detail
	}
	t.entry.data.Error = errMsg
	t.entry.data.Transfer = nil
	if status == "ok" || status == "uptodate" || status == "skipped" {
		t.entry.data.Percent = 100
	}
	t.entry.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	t.entry.data.ElapsedSecs = round1(now.Sub(t.entry.started).Seconds())
}

// handleScriptLine 解析远端升级/回滚脚本吐出的 `STAGE=...` 实时子阶段标记。
func (t *vpsHostTracker) handleScriptLine(line string) {
	if t == nil {
		return
	}
	cleaned := strings.TrimSpace(cleanANSI(line))
	if !strings.HasPrefix(cleaned, "STAGE=") {
		return
	}
	stage := strings.TrimPrefix(cleaned, "STAGE=")
	isRollback := t.entry != nil && t.entry.data.Action == "rollback"
	switch stage {
	case "decompress":
		t.updateStepDetail("apply", "正在从 .prev.gz 解压备份二进制…", 28)
	case "verify":
		pct := 82
		if isRollback {
			pct = 42
		}
		t.updateStepDetail("apply", "正在校验二进制可执行性与版本号…", pct)
	case "check":
		pct := 85
		if isRollback {
			pct = 56
		}
		t.updateStepDetail("apply", "正在执行 sing-box check 校验配置…", pct)
	case "backup":
		t.updateStepDetail("apply", "正在压缩备份旧二进制 (.prev.gz)…", 88)
	case "install":
		pct := 90
		if isRollback {
			pct = 70
		}
		t.updateStepDetail("apply", "正在原子替换二进制文件…", pct)
	case "restart":
		pct := 92
		if isRollback {
			pct = 80
		}
		t.updateStepDetail("apply", "正在重启 systemd 服务…", pct)
	case "health":
		pct := 94
		if isRollback {
			pct = 86
		}
		t.updateStepDetail("apply", "正在等待新进程稳定并做健康检查…", pct)
	case "rollback":
		pct := 93
		if isRollback {
			pct = 88
		}
		t.updateStepDetail("apply", "新版本启动异常，正在从 .prev.gz 自动回滚…", pct)
	}
}

// ---- 全局巡检 / 滚动更新进度 ----

func startVpsSweepProgress(trigger, onlyHost string, total int, detail string) uint64 {
	now := time.Now()
	nowStr := now.UTC().Format(time.RFC3339)
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	pruneVpsProgressLocked(now)
	vpsSweepSeq++
	seq := vpsSweepSeq
	vpsSweepState = &vpsSweepEntry{
		seq:     seq,
		started: now,
		data: vpsSweepProgress{
			Running:   true,
			Trigger:   trigger,
			OnlyHost:  onlyHost,
			Total:     total,
			Stage:     "releases",
			Detail:    detail,
			StartedAt: nowStr,
			UpdatedAt: nowStr,
		},
	}
	return seq
}

func updateVpsSweepProgress(seq uint64, patch func(p *vpsSweepProgress)) {
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if vpsSweepState == nil || vpsSweepState.seq != seq || vpsSweepState.done {
		return
	}
	if patch != nil {
		patch(&vpsSweepState.data)
	}
	vpsSweepState.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	vpsSweepState.data.ElapsedSecs = round1(now.Sub(vpsSweepState.started).Seconds())
}

func finishVpsSweepProgress(seq uint64, detail, errMsg string, updated, skipped, failed int) {
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	if vpsSweepState == nil || vpsSweepState.seq != seq || vpsSweepState.done {
		return
	}
	vpsSweepState.done = true
	vpsSweepState.finishedAt = now
	vpsSweepState.data.Running = false
	vpsSweepState.data.Stage = "done"
	if detail != "" {
		vpsSweepState.data.Detail = detail
	}
	vpsSweepState.data.Error = errMsg
	vpsSweepState.data.Updated = updated
	vpsSweepState.data.Skipped = skipped
	vpsSweepState.data.Failed = failed
	vpsSweepState.data.UpdatedAt = now.UTC().Format(time.RFC3339)
	vpsSweepState.data.ElapsedSecs = round1(now.Sub(vpsSweepState.started).Seconds())
}

func cloneVpsOpProgress(e *vpsHostProgressEntry, now time.Time) vpsOpProgress {
	cp := e.data
	if len(e.data.Steps) > 0 {
		cp.Steps = make([]vpsProgressStep, len(e.data.Steps))
		copy(cp.Steps, e.data.Steps)
	} else {
		cp.Steps = []vpsProgressStep{}
	}
	if e.data.Transfer != nil {
		tr := *e.data.Transfer
		cp.Transfer = &tr
	}
	if !e.done {
		cp.ElapsedSecs = round1(now.Sub(e.started).Seconds())
	}
	return cp
}

// snapshotVpsProgress 深拷贝当前内存进度，供 HTTP 响应序列化使用。
func snapshotVpsProgress(host string) (*vpsOpProgress, map[string]vpsOpProgress, []string, *vpsSweepProgress) {
	now := time.Now()
	vpsProgressMu.Lock()
	defer vpsProgressMu.Unlock()
	pruneVpsProgressLocked(now)

	items := make(map[string]vpsOpProgress, len(vpsHostProgress))
	activeHosts := make([]string, 0, len(vpsHostProgress))
	var single *vpsOpProgress

	for h, e := range vpsHostProgress {
		cp := cloneVpsOpProgress(e, now)
		items[h] = cp
		if cp.Status == "running" {
			activeHosts = append(activeHosts, h)
		}
		if host != "" && h == host {
			s := cloneVpsOpProgress(e, now)
			single = &s
		}
	}
	sort.Strings(activeHosts)

	var sweep *vpsSweepProgress
	if vpsSweepState != nil {
		sc := vpsSweepState.data
		if !vpsSweepState.done {
			sc.ElapsedSecs = round1(now.Sub(vpsSweepState.started).Seconds())
		}
		sweep = &sc
	}
	return single, items, activeHosts, sweep
}

// handleVpsVersionProgress GET /vps/version/progress?host= —— 返回当前及最近完成的 VPS 版本操作进度。
func handleVpsVersionProgress(w http.ResponseWriter, r *http.Request) {
	if preflight(w, r) {
		return
	}
	if !sessionOrKeyAuth(w, r) {
		return
	}
	host := strings.TrimSpace(r.URL.Query().Get("host"))
	item, items, activeHosts, sweep := snapshotVpsProgress(host)
	resp := map[string]any{
		"ok":          true,
		"items":       items,
		"activeHosts": activeHosts,
	}
	if item != nil {
		resp["item"] = item
	}
	if sweep != nil {
		resp["sweep"] = sweep
	}
	writeJSON(w, 200, resp)
}
