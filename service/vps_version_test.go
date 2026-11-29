package main

// vps_version_test.go — 远程 VPS 版本管理、升级/回滚脚本、数据库迁移与鉴权回归（不连远端）

import (
	"bytes"
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestValidateVpsLayout(t *testing.T) {
	// 全部留空允许（表示默认布局 + 允许自动探测）
	if err := validateVpsLayout("", "", ""); err != nil {
		t.Fatalf("全空布局应放行：%v", err)
	}
	// 合法自定义布局
	if err := validateVpsLayout("/usr/local/bin/sing-box", "/etc/sing-box/config.json", "sing-box.service"); err != nil {
		t.Fatalf("合法自定义布局不应报错：%v", err)
	}
	if err := validateVpsLayout("/opt/sing-box/sb-1.15", "/etc/sing-box/conf", "sing-box@main"); err != nil {
		t.Fatalf("合法目录配置与实例单元不应报错：%v", err)
	}

	// 非法输入：相对路径、..、空格、引号/命令注入
	badPaths := []string{
		"usr/bin/sing-box",
		"/etc/../root/sing-box",
		"/opt/sing box/sing-box",
		`/opt/sing-box';id`,
		"/opt/sing-box$(whoami)",
	}
	for _, p := range badPaths {
		if err := validateVpsLayout(p, "", ""); err == nil {
			t.Fatalf("非法 binPath=%q 应被拒绝", p)
		}
		if err := validateVpsLayout("", p, ""); err == nil {
			t.Fatalf("非法 configPath=%q 应被拒绝", p)
		}
	}

	badUnits := []string{
		"sing box",
		"sing-box;id",
		"sing-box/../../x",
		".service",
	}
	for _, u := range badUnits {
		if err := validateVpsLayout("", "", u); err == nil {
			t.Fatalf("非法 serviceName=%q 应被拒绝", u)
		}
	}
}

func TestParseSingboxVersion(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{"sing-box version 1.15.0-alpha.15\n\nEnvironment: go1.27", "1.15.0-alpha.15"},
		{"\x1b[32msing-box version v1.14.3\x1b[0m", "1.14.3"},
		{"sing-box version 1.15.0-rc.2 (tags=...)", "1.15.0-rc.2"},
		{"1.14.8", "1.14.8"},
		{"v1.15.0-beta.1", "1.15.0-beta.1"},
		{"none", ""},
		{"", ""},
		{"bash: /opt/sing-box-masque/sing-box: No such file or directory", ""},
	}
	for _, c := range cases {
		if got := parseSingboxVersion(c.in); got != c.want {
			t.Fatalf("parseSingboxVersion(%q) = %q，期望 %q", c.in, got, c.want)
		}
	}
}

func TestSelectLatestReleaseAndShouldAutoUpdate(t *testing.T) {
	releases := []releaseItem{
		{Version: "1.15.0-alpha.15", Tag: "v1.15.0-alpha.15", Prerelease: true, Note: "alpha"},
		{Version: "1.15.0-alpha.13", Tag: "v1.15.0-alpha.13", Prerelease: true, Note: "alpha"},
		{Version: "1.14.9", Tag: "v1.14.9", Prerelease: false, Note: "stable"},
		{Version: "1.14.10", Tag: "v1.14.10", Prerelease: false, Note: "stable"},
	}

	pre, ok := selectLatestRelease(releases, "prerelease")
	if !ok || pre.Version != "1.15.0-alpha.15" {
		t.Fatalf("prerelease 通道应选出 1.15.0-alpha.15，实际 %+v ok=%v", pre, ok)
	}
	st, ok := selectLatestRelease(releases, "stable")
	if !ok || st.Version != "1.14.10" {
		t.Fatalf("stable 通道应选出 1.14.10，实际 %+v ok=%v", st, ok)
	}

	// 新版本 → 触发升级
	if need, _ := shouldAutoUpdate("1.15.0-alpha.13", "1.15.0-alpha.15"); !need {
		t.Fatal("1.15.0-alpha.13 → 1.15.0-alpha.15 应触发自动升级")
	}
	// 同版本 → 跳过
	if need, msg := shouldAutoUpdate("1.15.0-alpha.15", "1.15.0-alpha.15"); need || !strings.Contains(msg, "已是最新") {
		t.Fatalf("同版本应跳过，实际 need=%v msg=%q", need, msg)
	}
	// 1.15.0-alpha.15 切到 stable 1.14.10 → 绝不自动降级
	if need, msg := shouldAutoUpdate("1.15.0-alpha.15", "1.14.10"); need || !strings.Contains(msg, "不自动降级") {
		t.Fatalf("当前版本高于通道最新时绝不能自动降级，实际 need=%v msg=%q", need, msg)
	}
	// 空或非标准版本号 → 跳过
	for _, cur := range []string{"", "1.15.0-custom", "unknown"} {
		if need, _ := shouldAutoUpdate(cur, "1.15.0-alpha.15"); need {
			t.Fatalf("非标准/空版本 %q 不应触发自动升级", cur)
		}
	}
}

func TestVpsVersionProbeScriptAndParse(t *testing.T) {
	layout, auto := resolveVpsLayout(vpsRec{})
	if !auto || layout.BinPath != vpsRemoteBin || layout.ServiceName != vpsUnitName {
		t.Fatalf("空记录应解析为默认布局 + autoDetect=true：layout=%+v auto=%v", layout, auto)
	}
	script := vpsVersionProbeScript(layout, auto)
	if strings.Contains(script, `\+`) {
		t.Fatal("探测脚本不应包含 GNU sed 扩展 \\+（保持 POSIX 兼容）")
	}
	for _, want := range []string{
		"list-unit-files",
		"sing-box-masque",
		"--config-directory",
		"VER_PROBE_DONE",
		"HAS_BACKUP=",
		"BACKUP_VER=",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("探测脚本缺少：%s", want)
		}
	}

	// 验证自定义路径不启用 autoDetect 且参数经过 shq 转义
	customLayout, auto2 := resolveVpsLayout(vpsRec{
		BinPath:     "/usr/local/bin/sb'x",
		ConfigPath:  "/etc/sing-box/conf",
		ServiceName: "sing-box.service",
	})
	if auto2 || customLayout.ServiceName != "sing-box" {
		t.Fatalf("自定义布局解析错误：%+v auto=%v", customLayout, auto2)
	}
	customScript := vpsVersionProbeScript(customLayout, auto2)
	if strings.Contains(customScript, "list-unit-files") {
		t.Fatal("显式指定布局时不应再跑自动探测")
	}
	if !strings.Contains(customScript, shq(customLayout.BinPath)) {
		t.Fatal("探测脚本未用 shq 转义 BinPath")
	}

	// 解析模拟探活输出
	rawOut := strings.Join([]string{
		"ARCH=aarch64",
		"LIBC=glibc",
		"ROOT=0",
		"HAS_SYSTEMD=1",
		"OS=Debian GNU/Linux 12 (bookworm)",
		"BIN_PATH=/usr/bin/sing-box",
		"CONFIG_PATH=/etc/sing-box/conf",
		"SERVICE_NAME=sing-box.service",
		"DETECTED=1",
		"BIN_EXISTS=1",
		"CONFIG_EXISTS=1",
		"VERSION=sing-box version 1.15.0-alpha.13",
		"BIN_BYTES=33554432",
		"FREE_KB=2048000",
		"HAS_BACKUP=1",
		"BACKUP_VER=sing-box version 1.15.0-alpha.11",
		"SERVICE_ACTIVE=1",
		"SERVICE_SUBSTATE=running",
		"SERVICE_SINCE=Sun 2026-11-29 01:00:00 UTC",
		"VER_PROBE_DONE",
	}, "\n")
	info := parseVpsVersionProbe(vpsRec{Host: "1.2.3.4", Name: "arm"}, layout, rawOut, nil)
	if info.Error != "" || info.Arch != "arm64" || info.Libc != "glibc" || !info.Root || !info.HasSystemd ||
		!info.Detected || !info.BinExists || !info.ConfigExists || info.Version != "1.15.0-alpha.13" ||
		info.BinMB != 32 || info.FreeMB != 2000 || !info.HasBackup || info.BackupVer != "1.15.0-alpha.11" ||
		info.ServiceName != "sing-box" || !info.ServiceActive || info.ServiceSubState != "running" {
		t.Fatalf("探测输出解析不正确：%+v", info)
	}
}

func TestVpsUpgradeAndRollbackScripts(t *testing.T) {
	layout := vpsSingboxLayout{
		BinPath:     "/opt/sb'test/sing-box",
		ConfigPath:  "/etc/sing-box/conf",
		ServiceName: "sing-box@main",
	}
	upg := vpsUpgradeScript(layout, "1.15.0-alpha.15", 443)
	for _, want := range []string{
		shq(layout.BinPath),
		shq(layout.ConfigPath),
		shq(layout.ServiceName),
		shq("1.15.0-alpha.15"),
		"STAGE=verify",
		"STAGE=check",
		"STAGE=backup",
		"STAGE=install",
		"STAGE=restart",
		"STAGE=health",
		"STAGE=rollback",
		"UNIT_NOT_FOUND",
		`check -C "$CFG"`,
		`check -c "$CFG"`,
		`"$PREV.tmp" "$PREV"`,
		`systemctl restart "$UNIT"`,
		"STALE_SERVICE",
		"sleep 2",
		"UNHEALTHY_ROLLBACK",
		"ROLLBACK_OK",
		"ROLLBACK_FAILED",
		"ROLLBACK_RESTORE_FAILED",
		"UPGRADED",
	} {
		if !strings.Contains(upg, want) {
			t.Fatalf("升级脚本缺少 %q", want)
		}
	}
	// systemctl restart 失败不得立即 exit（必须落入 vps_health + 自动回滚）
	if strings.Contains(upg, `systemctl restart "$UNIT" >/dev/null 2>&1 ||`) && !strings.Contains(upg, "RESTART_RC=") {
		t.Fatalf("systemctl restart 失败分支不能中断回滚流程")
	}

	rb := vpsRollbackScript(layout, 443)
	for _, want := range []string{
		"STAGE=decompress",
		"STAGE=verify",
		"STAGE=check",
		"STAGE=install",
		"STAGE=restart",
		"STAGE=health",
		"STAGE=rollback",
		"NO_BACKUP",
		"UNIT_NOT_FOUND",
		"CONFIG_CHECK_FAILED",
		`check -C "$CFG"`,
		`check -c "$CFG"`,
		"ROLLED_BACK",
		"ROLLBACK_REVERTED",
		"ROLLBACK_FAILED",
	} {
		if !strings.Contains(rb, want) {
			t.Fatalf("回滚脚本缺少 %q", want)
		}
	}
}

func TestVpsUpgradeFailReasons(t *testing.T) {
	cases := map[string]string{
		"ROLLBACK_RESTORE_FAILED": "还原旧二进制也失败",
		"ROLLBACK_FAILED":         "回滚后服务仍未健康",
		"ROLLBACK_OK":             "已自动回滚",
		"ROLLBACK_REVERTED":       "已自动切回原运行版本",
		"NOT_ROOT":                "root",
		"NO_SYSTEMD":              "systemd",
		"UNIT_NOT_FOUND":          "未找到对应的 systemd 服务单元",
		"NO_BACKUP":               "没有可用的 .prev.gz",
		"MISSING_NEW":             "临时新二进制文件缺失",
		"CHMOD_FAILED":            "可执行权限失败",
		"VERIFY_FAILED":           "二进制校验失败",
		"VERSION_MISMATCH":        "版本号与目标不一致",
		"CONFIG_CHECK_FAILED":     "sing-box check 未通过",
		"BACKUP_FAILED":           "备份或解压旧二进制失败",
		"INSTALL_FAILED":          "原子替换二进制失败",
		"STALE_SERVICE=200s":      "旧进程残留",
		"unknown":                 "操作失败",
	}
	for marker, want := range cases {
		if got := vpsUpgradeFailReason(marker); !strings.Contains(got, want) {
			t.Fatalf("vpsUpgradeFailReason(%q) = %q，期望含 %q", marker, got, want)
		}
	}
}

// 隔离临时库（绝不碰全局 dbOnce）：模拟旧版 18 列 vps 表迁移到新表结构并保持幂等
func TestMigrateVpsSchema(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "legacy.db")
	conn, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatalf("打开临时 SQLite 失败：%v", err)
	}
	defer conn.Close()
	conn.SetMaxOpenConns(1)

	legacyDDL := `
CREATE TABLE vps (
  host           TEXT PRIMARY KEY,
  name           TEXT NOT NULL DEFAULT '',
  user           TEXT NOT NULL DEFAULT 'root',
  password       TEXT NOT NULL DEFAULT '',
  port           INTEGER NOT NULL DEFAULT 22,
  sni            TEXT NOT NULL DEFAULT '',
  listen_port    INTEGER NOT NULL DEFAULT 443,
  addr_pool      TEXT NOT NULL DEFAULT '',
  cert_mode      TEXT NOT NULL DEFAULT 'self',
  cert_path      TEXT NOT NULL DEFAULT '',
  key_path       TEXT NOT NULL DEFAULT '',
  version        TEXT NOT NULL DEFAULT '',
  state          TEXT NOT NULL DEFAULT 'new',
  last_deploy_at TEXT NOT NULL DEFAULT '',
  last_error     TEXT NOT NULL DEFAULT '',
  last_log       TEXT NOT NULL DEFAULT '',
  node_json      TEXT NOT NULL DEFAULT '',
  updated_at     TEXT NOT NULL
);`
	if _, err := conn.Exec(legacyDDL); err != nil {
		t.Fatalf("建旧表失败：%v", err)
	}
	if _, err := conn.Exec(`INSERT INTO vps(host,name,user,password,version,state,updated_at) VALUES('1.2.3.4','ali','root','pw','1.15.0-alpha.13','deployed','2026-11-15T00:00:00Z')`); err != nil {
		t.Fatalf("插入旧记录失败：%v", err)
	}
	if _, err := conn.Exec(`INSERT INTO vps(host,name,user,password,version,state,updated_at) VALUES('5.6.7.8','unverified','root','','','new','2026-11-15T00:00:00Z')`); err != nil {
		t.Fatalf("插入无密码旧记录失败：%v", err)
	}

	// 连续跑两次 migrateVpsSchema，验证幂等性
	for i := 0; i < 2; i++ {
		if err := migrateVpsSchema(conn); err != nil {
			t.Fatalf("第 %d 次 migrateVpsSchema 失败：%v", i+1, err)
		}
	}
	if _, err := conn.Exec(schemaSQL); err != nil {
		t.Fatalf("在迁移后的库上执行 schemaSQL 失败：%v", err)
	}

	// 核对 13 个新增列全部存在
	rows, err := conn.Query(`PRAGMA table_info(vps)`)
	if err != nil {
		t.Fatal(err)
	}
	cols := map[string]bool{}
	for rows.Next() {
		var cid, notnull, pk int
		var name, colType string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			t.Fatal(err)
		}
		cols[name] = true
	}
	_ = rows.Close()
	for _, c := range vpsExtraColumns {
		if !cols[c.name] {
			t.Fatalf("迁移后缺少列：%s", c.name)
		}
	}

	// 核对老记录完整保留且新列默认值正确（含 ssh_verified 存量回填）
	v, err := scanVpsRow(conn.QueryRow(`SELECT `+vpsSelectCols+` FROM vps WHERE host=?`, "1.2.3.4").Scan)
	if err != nil {
		t.Fatalf("读迁移后老记录失败：%v", err)
	}
	if v.Name != "ali" || v.Password != "pw" || v.Version != "1.15.0-alpha.13" ||
		v.AutoUpdate || v.UpdateChannel != "prerelease" || v.HasBackup || !v.SshVerified {
		t.Fatalf("迁移后老记录字段异常：%+v", v)
	}
	v2, err := scanVpsRow(conn.QueryRow(`SELECT `+vpsSelectCols+` FROM vps WHERE host=?`, "5.6.7.8").Scan)
	if err != nil {
		t.Fatalf("读无密码迁移记录失败：%v", err)
	}
	if v2.SshVerified {
		t.Fatalf("无密码记录迁移后不应标为 SshVerified：%+v", v2)
	}
}

func TestVpsVersionAuthRequired(t *testing.T) {
	endpoints := []struct {
		method, path string
		handler      http.HandlerFunc
	}{
		{http.MethodGet, "/vps/versions/available", handleVpsVersionsAvailable},
		{http.MethodPost, "/vps/version/probe", handleVpsVersionProbe},
		{http.MethodPost, "/vps/version/upgrade", handleVpsVersionUpgrade},
		{http.MethodPost, "/vps/version/rollback", handleVpsVersionRollback},
		{http.MethodGet, "/vps/version/logs", handleVpsVersionLogs},
		{http.MethodGet, "/vps/version/progress", handleVpsVersionProgress},
		{http.MethodGet, "/vps/autoupdate/config", handleVpsAutoUpdateConfigGet},
		{http.MethodPost, "/vps/autoupdate/config", handleVpsAutoUpdateConfigSet},
		{http.MethodPost, "/vps/autoupdate/policy", handleVpsAutoUpdatePolicy},
		{http.MethodPost, "/vps/autoupdate/run", handleVpsAutoUpdateRun},
		{http.MethodPost, "/vps/client", handleVpsClient},
		{http.MethodPost, "/vps/sync", handleVpsSync},
	}
	for _, ep := range endpoints {
		req := httptest.NewRequest(ep.method, ep.path, strings.NewReader("{}"))
		rec := httptest.NewRecorder()
		ep.handler(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s 未鉴权应返回 401，实际 %d (%s)", ep.method, ep.path, rec.Code, rec.Body.String())
		}
	}
}

func TestProgressReaderAndLineHookWriter(t *testing.T) {
	payload := bytes.Repeat([]byte("singbox-binary-chunk-0123456789\n"), 200)
	if got := newProgressReader(bytes.NewReader(payload), int64(len(payload)), nil); got == nil {
		t.Fatal("nil callback 时应直接返回原始 reader")
	}

	type report struct {
		done, total int64
	}
	var reports []report
	pr := newProgressReader(bytes.NewReader(payload), int64(len(payload)), func(done, total int64, _ float64) {
		reports = append(reports, report{done: done, total: total})
	})
	var gotBuf bytes.Buffer
	buf := make([]byte, 512)
	for {
		n, err := pr.Read(buf)
		if n > 0 {
			gotBuf.Write(buf[:n])
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("读取失败：%v", err)
		}
	}
	if !bytes.Equal(gotBuf.Bytes(), payload) {
		t.Fatalf("progressReader 篡改了数据流（长度 %d vs %d）", gotBuf.Len(), len(payload))
	}
	if len(reports) == 0 || reports[len(reports)-1].done != int64(len(payload)) || reports[len(reports)-1].total != int64(len(payload)) {
		t.Fatalf("progressReader EOF 上报异常：%+v", reports)
	}

	// 未知总长 total=-1 时也应在 EOF 时上报真实已读字节
	var unkReports []report
	prUnk := newProgressReader(bytes.NewReader(payload[:100]), -1, func(done, total int64, _ float64) {
		unkReports = append(unkReports, report{done: done, total: total})
	})
	outUnk, err := io.ReadAll(prUnk)
	if err != nil || len(outUnk) != 100 {
		t.Fatalf("未知长度读取失败：len=%d err=%v", len(outUnk), err)
	}
	if len(unkReports) == 0 || unkReports[len(unkReports)-1] != (report{done: 100, total: -1}) {
		t.Fatalf("未知长度 EOF 上报异常：%+v", unkReports)
	}

	// lineHookWriter：\r\n / 分片换行 / Flush 残余行 + 并发写竞态检测
	var dst syncBuffer
	var linesMu sync.Mutex
	var gotLines []string
	hw := &lineHookWriter{
		dst: &dst,
		onLine: func(l string) {
			linesMu.Lock()
			gotLines = append(gotLines, l)
			linesMu.Unlock()
		},
	}
	chunks := []string{"STAGE=verify\r\nST", "AGE=check\nUPGRAD", "ED\nlast-partial"}
	for _, c := range chunks {
		if _, err := hw.Write([]byte(c)); err != nil {
			t.Fatalf("Write 失败：%v", err)
		}
	}
	hw.Flush()
	hw.Flush() // 幂等

	linesMu.Lock()
	joined := strings.Join(gotLines, "|")
	linesMu.Unlock()
	wantLines := "STAGE=verify|STAGE=check|UPGRADED|last-partial"
	if joined != wantLines {
		t.Fatalf("lineHookWriter 分行不符：got=%q want=%q", joined, wantLines)
	}
	var emptyErr syncBuffer
	if combined := dst.combined(&emptyErr); combined != strings.Join(chunks, "") {
		t.Fatalf("lineHookWriter 未完整保留原始缓冲区：got=%q", combined)
	}

	// 并发 Write + Flush，验证 -race 无数据竞争
	var concDst syncBuffer
	concHW := &lineHookWriter{dst: &concDst, onLine: func(string) {}}
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				_, _ = concHW.Write([]byte("line\npart"))
			}
		}()
	}
	wg.Wait()
	concHW.Flush()
}

func TestVpsProgressTrackerLifecycle(t *testing.T) {
	resetStore := func() {
		vpsProgressMu.Lock()
		vpsHostProgress = make(map[string]*vpsHostProgressEntry)
		vpsSweepState = nil
		vpsProgressMu.Unlock()
	}
	resetStore()
	defer resetStore()

	host := "unit-vps.example"
	tr := startVpsOpProgress(host, "unit", "upgrade", "manual", "", "1.15.0-alpha.15")
	tr.activateStep("probe", "探测中…", 3)
	tr.setFromVersion("1.15.0-alpha.13")
	tr.completeStep("probe", "amd64/glibc · 当前 1.15.0-alpha.13", 8)

	tr.activateStep("package", "检查缓存…", 10)
	// 未知总长下载 + 已知总长下载（验证分母与百分比单调递增）
	tr.updateTransfer("package", "download", 512*1024, -1, 128*1024, "下载中", 10, 13)
	snapUnk, _, _, _ := snapshotVpsProgress(host)
	if snapUnk == nil || snapUnk.Transfer == nil || snapUnk.Transfer.Pct != -1 || snapUnk.Percent < 10 {
		t.Fatalf("未知总长传输状态异常：%+v", snapUnk)
	}
	tr.updateTransfer("package", "download", 10<<20, 20<<20, 2<<20, "下载 50%", 10, 13)
	snapKnown, _, _, _ := snapshotVpsProgress(host)
	if snapKnown == nil || snapKnown.Transfer == nil || snapKnown.Transfer.Pct != 50 || snapKnown.Percent < snapUnk.Percent {
		t.Fatalf("已知总长百分比应单调递增且为 50%%：%+v", snapKnown)
	}
	tr.completeStep("package", "已准备 20.0 MB", 25)

	tr.activateStep("upload", "上传中…", 26)
	tr.updateTransfer("upload", "upload", 40<<20, 80<<20, 2<<20, "上传 50%", 26, 52)
	tr.completeStep("upload", "上传完成", 80)

	tr.activateStep("apply", "执行远端脚本…", 81)
	for _, st := range []string{"verify", "check", "backup", "install", "restart", "health"} {
		prevPct := snapKnown.Percent
		tr.handleScriptLine("STAGE=" + st)
		cur, _, active, _ := snapshotVpsProgress(host)
		if cur == nil || cur.Percent < prevPct || len(active) != 1 || active[0] != host {
			t.Fatalf("STAGE=%s 更新异常：%+v active=%v", st, cur, active)
		}
		snapKnown = cur
	}
	tr.completeStep("apply", "重启健康", 95)
	tr.activateStep("verify", "回读确认…", 97)
	tr.completeStep("verify", "1.15.0-alpha.13 → 1.15.0-alpha.15", 100)
	tr.finish("ok", "1.15.0-alpha.13 → 1.15.0-alpha.15", "")

	// 深拷贝防护：篡改返回的 Steps 不应影响 store
	doneSnap, items, active, _ := snapshotVpsProgress(host)
	if doneSnap == nil || doneSnap.Status != "ok" || doneSnap.Percent != 100 || len(doneSnap.Steps) != 5 || len(active) != 0 {
		t.Fatalf("终态快照异常：%+v active=%v", doneSnap, active)
	}
	for _, s := range doneSnap.Steps {
		if s.State != "done" {
			t.Fatalf("所有步骤应为 done：%+v", s)
		}
	}
	doneSnap.Steps[0].State = "hacked"
	freshSnap, _, _, _ := snapshotVpsProgress(host)
	if items[host].Steps[0].State != "done" || freshSnap == nil || freshSnap.Steps[0].State != "done" {
		t.Fatal("snapshotVpsProgress 应深拷贝 Steps，避免外部篡改")
	}

	// 自动回滚与异常退出兜底
	trRb := startVpsOpProgress(host, "unit", "rollback", "rollback", "1.15.0-alpha.15", "1.15.0-alpha.13")
	trRb.activateStep("probe", "探测备份", 5)
	trRb.completeStep("probe", "发现备份", 20)
	trRb.activateStep("apply", "执行回滚", 24)
	trRb.handleScriptLine("STAGE=decompress")
	trRb.handleScriptLine("STAGE=rollback")
	trRb.finish("rolled_back", "已回滚", "新版不健康，已自动回滚")
	rbSnap, _, _, _ := snapshotVpsProgress(host)
	if rbSnap == nil || rbSnap.Status != "rolled_back" || len(rbSnap.Steps) != 3 || rbSnap.Steps[1].State != "failed" {
		t.Fatalf("rollback 终态应把仍在 active 的步骤标为 failed：%+v", rbSnap)
	}

	// 全局 sweep 快照
	seq := startVpsSweepProgress("manual-sweep", "", 2, "准备检查 2 台 VPS")
	updateVpsSweepProgress(seq, func(p *vpsSweepProgress) {
		p.Index = 1
		p.Stage = "host"
		p.CurrentHost = host
		p.Detail = "正在检查 (1/2)：unit"
	})
	_, _, _, swRun := snapshotVpsProgress("")
	if swRun == nil || !swRun.Running || swRun.Index != 1 || swRun.Total != 2 {
		t.Fatalf("sweep 运行态快照异常：%+v", swRun)
	}
	finishVpsSweepProgress(seq, "检查 2 台：升级 1，无需/跳过 1，失败 0", "", 1, 1, 0)
	_, _, _, swDone := snapshotVpsProgress("")
	if swDone == nil || swDone.Running || swDone.Updated != 1 || swDone.Skipped != 1 || swDone.Stage != "done" {
		t.Fatalf("sweep 完成态快照异常：%+v", swDone)
	}
}
