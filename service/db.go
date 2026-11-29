package main

// db.go — SQLite 后端（纯 Go 驱动 modernc.org/sqlite，无 CGO，可交叉编译）。
//
// 取代散落的 JSON 文件：存储配置、路由 SSH 凭据、发布记录、配置应用记录都进库。
// 位置：/etc/vault-edit/sbm.db（0600，WAL）；可用 DB_FILE 覆盖。
//
// 首次启动时如果库是空的，会自动把旧的 share.json / routers.json 导入（一次性迁移），
// 之后以库为准；旧文件留着不删，方便回滚。
//
// 表：
//   kv(key, value, updated_at)                     —— 存储配置等键值
//   routers(host, name, user, password, port, ...) —— 路由 SSH 凭据
//   vps(host, name, user, password, ...)           —— 远程 VPS 台账
//   publish_log(id, bucket, json_bytes, srs_bytes, sha256, actor, ts)
//   apply_log(id, host, changed, sha_from, sha_to, backup, ms, actor, ts)

import (
	"database/sql"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

var (
	dbOnce sync.Once
	dbConn *sql.DB
	dbErr  error
)

// dbFile 数据库文件路径（可用 DB_FILE 覆盖，默认 /etc/vault-edit/sbm.db）
func dbFile() string { return env("DB_FILE", "/etc/vault-edit/sbm.db") }

// db 惰性打开（进程内单例），并建表 + 迁移。
// 返回 (连接, 错误)：打开失败时连接为 nil，错误只发生一次（sync.Once），
// 之后所有调用都拿到同一份结果，不会反复重试。
func db() (*sql.DB, error) {
	dbOnce.Do(func() {
		path := dbFile()
		// 目录 0700：库里是路由 SSH 口令与存储口令的明文，且 SQLite 的 -wal / -shm 边车文件
		// 建出来时复制的是「当时」的权限（原写法目录 0755 + 只 chmod 主库 → 实测线上
		// sbm.db-wal 是 0644，任何本机用户都能读到最后写入的口令）。
		dir := filepath.Dir(path)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			dbErr = err
			return
		}
		_ = os.Chmod(dir, 0o700) // 已存在的目录也收紧
		if _, err := os.Stat(path); err == nil {
			_ = os.Chmod(path, 0o600)
		} else {
			// 主库还不存在：先以 0600 建空文件，SQLite 打开后沿用它，边车也随之 0600
			if f, cerr := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600); cerr == nil {
				_ = f.Close()
			}
		}
		conn, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
		if err != nil {
			dbErr = err
			return
		}
		conn.SetMaxOpenConns(1) // SQLite 单写者，串行化最省心
		if _, err := conn.Exec(schemaSQL); err != nil {
			dbErr = err
			_ = conn.Close()
			return
		}
		if err := migrateVpsSchema(conn); err != nil {
			dbErr = err
			_ = conn.Close()
			return
		}
		// 三个文件一并收紧（边车此时可能已被建出来）
		for _, p := range []string{path, path + "-wal", path + "-shm"} {
			_ = os.Chmod(p, 0o600)
		}
		dbConn = conn
		if err := migrateFromFiles(conn); err != nil {
			log.Printf("旧文件迁移失败（忽略，继续用库）：%v", err)
		}
	})
	return dbConn, dbErr
}

const schemaSQL = `
CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS routers (
  host       TEXT PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  user       TEXT NOT NULL DEFAULT 'root',
  password   TEXT NOT NULL DEFAULT '',
  port       INTEGER NOT NULL DEFAULT 22,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS publish_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket     TEXT NOT NULL,
  json_bytes INTEGER NOT NULL,
  srs_bytes  INTEGER NOT NULL,
  sha256     TEXT NOT NULL,
  actor      TEXT NOT NULL DEFAULT '',
  ts         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS apply_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  host       TEXT NOT NULL,
  changed    INTEGER NOT NULL,
  sha_from   TEXT NOT NULL DEFAULT '',
  sha_to     TEXT NOT NULL DEFAULT '',
  backup     TEXT NOT NULL DEFAULT '',
  ms         INTEGER NOT NULL DEFAULT 0,
  actor      TEXT NOT NULL DEFAULT '',
  ts         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS vps (
  host               TEXT PRIMARY KEY,
  name               TEXT NOT NULL DEFAULT '',
  user               TEXT NOT NULL DEFAULT 'root',
  password           TEXT NOT NULL DEFAULT '',
  port               INTEGER NOT NULL DEFAULT 22,
  sni                TEXT NOT NULL DEFAULT '',
  listen_port        INTEGER NOT NULL DEFAULT 443,
  addr_pool          TEXT NOT NULL DEFAULT '',
  cert_mode          TEXT NOT NULL DEFAULT 'self',
  cert_path          TEXT NOT NULL DEFAULT '',
  key_path           TEXT NOT NULL DEFAULT '',
  version            TEXT NOT NULL DEFAULT '',
  state              TEXT NOT NULL DEFAULT 'new',
  last_deploy_at     TEXT NOT NULL DEFAULT '',
  last_error         TEXT NOT NULL DEFAULT '',
  last_log           TEXT NOT NULL DEFAULT '',
  node_json          TEXT NOT NULL DEFAULT '',
  updated_at         TEXT NOT NULL,
  bin_path           TEXT NOT NULL DEFAULT '',
  config_path        TEXT NOT NULL DEFAULT '',
  service_name       TEXT NOT NULL DEFAULT '',
  arch               TEXT NOT NULL DEFAULT '',
  libc               TEXT NOT NULL DEFAULT '',
  installed_version  TEXT NOT NULL DEFAULT '',
  has_backup         INTEGER NOT NULL DEFAULT 0,
  auto_update        INTEGER NOT NULL DEFAULT 0,
  update_channel     TEXT NOT NULL DEFAULT 'prerelease',
  last_check_at      TEXT NOT NULL DEFAULT '',
  last_update_at     TEXT NOT NULL DEFAULT '',
  last_update_status TEXT NOT NULL DEFAULT '',
  last_update_msg    TEXT NOT NULL DEFAULT '',
  ssh_verified       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS vps_update_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  host         TEXT NOT NULL,
  trigger      TEXT NOT NULL DEFAULT 'manual',
  from_version TEXT NOT NULL DEFAULT '',
  to_version   TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT '',
  message      TEXT NOT NULL DEFAULT '',
  log          TEXT NOT NULL DEFAULT '',
  secs         REAL NOT NULL DEFAULT 0,
  ts           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_publish_ts ON publish_log(ts);
CREATE INDEX IF NOT EXISTS idx_apply_ts   ON apply_log(ts);
CREATE INDEX IF NOT EXISTS idx_vps_update_ts   ON vps_update_log(ts);
CREATE INDEX IF NOT EXISTS idx_vps_update_host ON vps_update_log(host, id DESC);
`

// nowStr 当前时间的 RFC3339 文本（各表 updated_at/ts 统一用它）
func nowStr() string { return time.Now().Format(time.RFC3339) }

// ---- kv ----

// kvGet 读键值；键不存在或库不可用都返回 ("", false)，调用方按「未配置」兜底
func kvGet(key string) (string, bool) {
	conn, err := db()
	if err != nil {
		return "", false
	}
	var v string
	if err := conn.QueryRow(`SELECT value FROM kv WHERE key=?`, key).Scan(&v); err != nil {
		return "", false
	}
	return v, true
}

// kvSet 写键值（upsert）；库不可用或写失败返回 error
func kvSet(key, value string) error {
	conn, err := db()
	if err != nil {
		return err
	}
	return kvSetRaw(conn, key, value)
}

// kvSetRaw 直接对给定连接写（迁移阶段用，避免 dbOnce 重入死锁）
func kvSetRaw(conn *sql.DB, key, value string) error {
	_, err := conn.Exec(
		`INSERT INTO kv(key,value,updated_at) VALUES(?,?,?)
		 ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
		key, value, nowStr(),
	)
	return err
}

// ---- 路由凭据 ----

// routersFromDB 读全部路由凭据（host → 凭据）；user/port 缺省补 root/22。
// 库不可用或查询失败返回 error；空表返回空 map（不是 error）。
func routersFromDB() (map[string]routerCred, error) {
	conn, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := conn.Query(`SELECT host,name,user,password,port FROM routers`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]routerCred{}
	for rows.Next() {
		var host string
		var c routerCred
		if err := rows.Scan(&host, &c.Name, &c.User, &c.Password, &c.Port); err != nil {
			return nil, err
		}
		if c.User == "" {
			c.User = "root"
		}
		if c.Port == 0 {
			c.Port = 22
		}
		out[host] = c
	}
	return out, rows.Err()
}

// routersToDB 整表 upsert 路由凭据（事务内逐台写入）
func routersToDB(m map[string]routerCred) error {
	conn, err := db()
	if err != nil {
		return err
	}
	return routersToDBRaw(conn, m)
}

// routersToDBRaw 直接对给定连接写（迁移阶段用）
func routersToDBRaw(conn *sql.DB, m map[string]routerCred) error {
	tx, err := conn.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for host, c := range m {
		if _, err := tx.Exec(
			`INSERT INTO routers(host,name,user,password,port,updated_at) VALUES(?,?,?,?,?,?)
			 ON CONFLICT(host) DO UPDATE SET name=excluded.name, user=excluded.user,
			   password=excluded.password, port=excluded.port, updated_at=excluded.updated_at`,
			host, c.Name, c.User, c.Password, c.Port, nowStr(),
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// routerUpsertDB 单台 upsert 路由凭据
func routerUpsertDB(host string, c routerCred) error {
	conn, err := db()
	if err != nil {
		return err
	}
	_, err = conn.Exec(
		`INSERT INTO routers(host,name,user,password,port,updated_at) VALUES(?,?,?,?,?,?)
		 ON CONFLICT(host) DO UPDATE SET name=excluded.name, user=excluded.user,
		   password=excluded.password, port=excluded.port, updated_at=excluded.updated_at`,
		host, c.Name, c.User, c.Password, c.Port, nowStr(),
	)
	return err
}

// routerDeleteDB 删除一台路由的凭据；host 不存在时不报错（DELETE 幂等）
func routerDeleteDB(host string) error {
	conn, err := db()
	if err != nil {
		return err
	}
	_, err = conn.Exec(`DELETE FROM routers WHERE host=?`, host)
	return err
}

// routerUpdateNameDB 按 host 同步更新 routers 表里的展示名（不改 SSH 凭据）
func routerUpdateNameDB(host, name string) error {
	conn, err := db()
	if err != nil {
		return err
	}
	_, err = conn.Exec(`UPDATE routers SET name=?, updated_at=? WHERE host=?`, name, nowStr(), host)
	return err
}

// ---- vps ----

var vpsExtraColumns = []struct {
	name string
	def  string
}{
	{"bin_path", "TEXT NOT NULL DEFAULT ''"},
	{"config_path", "TEXT NOT NULL DEFAULT ''"},
	{"service_name", "TEXT NOT NULL DEFAULT ''"},
	{"arch", "TEXT NOT NULL DEFAULT ''"},
	{"libc", "TEXT NOT NULL DEFAULT ''"},
	{"installed_version", "TEXT NOT NULL DEFAULT ''"},
	{"has_backup", "INTEGER NOT NULL DEFAULT 0"},
	{"auto_update", "INTEGER NOT NULL DEFAULT 0"},
	{"update_channel", "TEXT NOT NULL DEFAULT 'prerelease'"},
	{"last_check_at", "TEXT NOT NULL DEFAULT ''"},
	{"last_update_at", "TEXT NOT NULL DEFAULT ''"},
	{"last_update_status", "TEXT NOT NULL DEFAULT ''"},
	{"last_update_msg", "TEXT NOT NULL DEFAULT ''"},
	{"ssh_verified", "INTEGER NOT NULL DEFAULT 0"},
}

// migrateVpsSchema 兼容已有生产库：补齐 vps 表新增列（绝不调用 db() 防止 sync.Once 重入死锁）
func migrateVpsSchema(conn *sql.DB) error {
	rows, err := conn.Query(`PRAGMA table_info(vps)`)
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for rows.Next() {
		var cid, notnull, pk int
		var name, colType string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		have[name] = true
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	// MaxOpenConns(1)：必须先 Close() 释放连接，再执行 ALTER TABLE
	_ = rows.Close()
	for _, col := range vpsExtraColumns {
		if !have[col.name] {
			if _, err := conn.Exec(`ALTER TABLE vps ADD COLUMN ` + col.name + ` ` + col.def); err != nil {
				return err
			}
			// 存量已纳管/已部署且保存过 SSH 密码的 VPS，自动回填为已验证，避免升级后误显示为未验证
			if col.name == "ssh_verified" {
				if _, err := conn.Exec(`
					UPDATE vps SET ssh_verified = 1
					WHERE password != '' AND (state = 'deployed' OR last_check_at != '' OR arch != '' OR installed_version != '')
				`); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

const vpsSelectCols = `host,name,user,password,port,sni,listen_port,addr_pool,
	cert_mode,cert_path,key_path,version,state,last_deploy_at,last_error,last_log,node_json,updated_at,
	bin_path,config_path,service_name,arch,libc,installed_version,has_backup,auto_update,update_channel,
	last_check_at,last_update_at,last_update_status,last_update_msg,ssh_verified`

func scanVpsRow(scan func(dest ...any) error) (vpsRec, error) {
	var v vpsRec
	var hasBak, autoUpd, sshVer int
	err := scan(
		&v.Host, &v.Name, &v.User, &v.Password, &v.Port, &v.SNI, &v.ListenPort,
		&v.AddrPool, &v.CertMode, &v.CertPath, &v.KeyPath, &v.Version, &v.State,
		&v.LastDeployAt, &v.LastError, &v.LastLog, &v.NodeJSON, &v.UpdatedAt,
		&v.BinPath, &v.ConfigPath, &v.ServiceName, &v.Arch, &v.Libc, &v.InstalledVersion,
		&hasBak, &autoUpd, &v.UpdateChannel, &v.LastCheckAt, &v.LastUpdateAt,
		&v.LastUpdateStatus, &v.LastUpdateMsg, &sshVer,
	)
	if err != nil {
		return vpsRec{}, err
	}
	v.HasBackup = hasBak != 0
	v.AutoUpdate = autoUpd != 0
	v.SshVerified = sshVer != 0
	if v.UpdateChannel == "" {
		v.UpdateChannel = "prerelease"
	}
	return v, nil
}

// loadVpsList 读全部 VPS（密码保留在内存里供部署用；对外输出前要 maskVps）
func loadVpsList() ([]vpsRec, error) {
	conn, err := db()
	if err != nil {
		return nil, err
	}
	rows, err := conn.Query(`SELECT ` + vpsSelectCols + ` FROM vps ORDER BY name, host`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []vpsRec{}
	for rows.Next() {
		v, err := scanVpsRow(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// getVps 按 host 单行查询一台 VPS 台账
func getVps(host string) (vpsRec, bool) {
	conn, err := db()
	if err != nil {
		return vpsRec{}, false
	}
	v, err := scanVpsRow(conn.QueryRow(`SELECT `+vpsSelectCols+` FROM vps WHERE host=?`, host).Scan)
	if err != nil {
		return vpsRec{}, false
	}
	return v, true
}

// saveVps 新增/更新 VPS 台账
func saveVps(v vpsRec) error {
	conn, err := db()
	if err != nil {
		return err
	}
	if v.UpdatedAt == "" {
		v.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	if v.UpdateChannel == "" {
		v.UpdateChannel = "prerelease"
	}
	_, err = conn.Exec(`INSERT INTO vps(`+vpsSelectCols+`)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(host) DO UPDATE SET name=excluded.name,user=excluded.user,password=excluded.password,
		port=excluded.port,sni=excluded.sni,listen_port=excluded.listen_port,addr_pool=excluded.addr_pool,
		cert_mode=excluded.cert_mode,cert_path=excluded.cert_path,key_path=excluded.key_path,
		version=excluded.version,state=excluded.state,last_deploy_at=excluded.last_deploy_at,
		last_error=excluded.last_error,last_log=excluded.last_log,node_json=excluded.node_json,
		updated_at=excluded.updated_at,bin_path=excluded.bin_path,config_path=excluded.config_path,
		service_name=excluded.service_name,arch=excluded.arch,libc=excluded.libc,
		installed_version=excluded.installed_version,has_backup=excluded.has_backup,
		auto_update=excluded.auto_update,update_channel=excluded.update_channel,
		last_check_at=excluded.last_check_at,last_update_at=excluded.last_update_at,
		last_update_status=excluded.last_update_status,last_update_msg=excluded.last_update_msg,
		ssh_verified=excluded.ssh_verified`,
		v.Host, v.Name, v.User, v.Password, v.Port, v.SNI, v.ListenPort, v.AddrPool, v.CertMode,
		v.CertPath, v.KeyPath, v.Version, v.State, v.LastDeployAt, v.LastError, v.LastLog,
		v.NodeJSON, v.UpdatedAt,
		v.BinPath, v.ConfigPath, v.ServiceName, v.Arch, v.Libc, v.InstalledVersion,
		boolInt(v.HasBackup), boolInt(v.AutoUpdate), v.UpdateChannel,
		v.LastCheckAt, v.LastUpdateAt, v.LastUpdateStatus, v.LastUpdateMsg, boolInt(v.SshVerified))
	if err != nil {
		return err
	}
	log.Printf("VPS 台账已保存：%s（%s）", v.Host, v.State)
	return nil
}

// deleteVps 只删台账，不动远端
func deleteVps(host string) error {
	conn, err := db()
	if err != nil {
		return err
	}
	_, err = conn.Exec(`DELETE FROM vps WHERE host=?`, host)
	return err
}

// vpsUpdateLogEntry 一次 VPS 升级/回滚记录
type vpsUpdateLogEntry struct {
	ID          int64   `json:"id"`
	Host        string  `json:"host"`
	Trigger     string  `json:"trigger"`
	FromVersion string  `json:"fromVersion"`
	ToVersion   string  `json:"toVersion"`
	Status      string  `json:"status"`
	Message     string  `json:"message"`
	Log         string  `json:"log"`
	Secs        float64 `json:"secs"`
	Ts          string  `json:"ts"`
}

// logVpsUpdate 留痕一次 VPS 升级/回滚动作（尽力而为，不阻塞主流程）
func logVpsUpdate(e vpsUpdateLogEntry) {
	conn, err := db()
	if err != nil {
		return
	}
	if e.Ts == "" {
		e.Ts = nowStr()
	}
	if e.Trigger == "" {
		e.Trigger = "manual"
	}
	_, err = conn.Exec(
		`INSERT INTO vps_update_log(host,trigger,from_version,to_version,status,message,log,secs,ts)
		 VALUES(?,?,?,?,?,?,?,?,?)`,
		e.Host, e.Trigger, e.FromVersion, e.ToVersion, e.Status, e.Message, truncOut(e.Log, 4000), e.Secs, e.Ts,
	)
	if err != nil {
		log.Printf("写 vps_update_log 失败：%v", err)
	}
}

// recentVpsUpdates 读取最近 limit 条 VPS 升级/回滚日志（新→旧；host 非空时过滤单台）
func recentVpsUpdates(host string, limit int) []vpsUpdateLogEntry {
	out := []vpsUpdateLogEntry{}
	conn, err := db()
	if err != nil {
		return out
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var rows *sql.Rows
	if host != "" {
		rows, err = conn.Query(
			`SELECT id,host,trigger,from_version,to_version,status,message,log,secs,ts
			 FROM vps_update_log WHERE host=? ORDER BY id DESC LIMIT ?`, host, limit)
	} else {
		rows, err = conn.Query(
			`SELECT id,host,trigger,from_version,to_version,status,message,log,secs,ts
			 FROM vps_update_log ORDER BY id DESC LIMIT ?`, limit)
	}
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var e vpsUpdateLogEntry
		if err := rows.Scan(&e.ID, &e.Host, &e.Trigger, &e.FromVersion, &e.ToVersion,
			&e.Status, &e.Message, &e.Log, &e.Secs, &e.Ts); err == nil {
			out = append(out, e)
		}
	}
	return out
}

// ---- 日志表 ----

// logPublish 留痕一次发布（桶名/双文件字节数/srs 摘要）。
// 尽力而为：库不可用或写失败只打日志，绝不影响发布主流程。
func logPublish(bucket string, jsonBytes, srsBytes int, sha string) {
	conn, err := db()
	if err != nil {
		return
	}
	_, err = conn.Exec(`INSERT INTO publish_log(bucket,json_bytes,srs_bytes,sha256,ts) VALUES(?,?,?,?,?)`,
		bucket, jsonBytes, srsBytes, sha, nowStr())
	if err != nil {
		log.Printf("写 publish_log 失败：%v", err)
	}
}

// logApply 留痕一次配置应用/重启（是否变更/前后摘要/备份路径/耗时）。
// 与 logPublish 同样是尽力而为，失败只打日志。
func logApply(host string, changed bool, shaFrom, shaTo, backup string, ms int64) {
	conn, err := db()
	if err != nil {
		return
	}
	_, err = conn.Exec(`INSERT INTO apply_log(host,changed,sha_from,sha_to,backup,ms,ts) VALUES(?,?,?,?,?,?,?)`,
		host, boolInt(changed), shaFrom, shaTo, backup, ms, nowStr())
	if err != nil {
		log.Printf("写 apply_log 失败：%v", err)
	}
}

// logApplyWrap 供 handler 调用：把 res.Log 里的 backup= 抽出来一起留痕
func logApplyWrap(host string, changed bool, shaFrom, shaTo, detail string, ms int64) {
	backup := ""
	for _, line := range strings.Split(detail, "\n") {
		if strings.HasPrefix(line, "BACKUP=") {
			backup = strings.TrimPrefix(line, "BACKUP=")
		}
	}
	logApply(host, changed, shaFrom, shaTo, backup, ms)
	log.Printf("router op %s changed=%v (%dms) %s", host, changed, ms, cleanLine(detail))
}

// boolInt bool → 0/1（SQLite 没有布尔列，changed 用整数存）
func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// dbStats 给 /db/info 与页面用：库文件路径、五张表行数、最近发布/应用时间。
// 库不可用或任一计数查询失败返回 error；最近时间查询失败则留空串。
func dbStats() (map[string]any, error) {
	conn, err := db()
	if err != nil {
		return nil, err
	}
	out := map[string]any{"file": dbFile()}
	for _, t := range []string{"kv", "routers", "vps", "vps_update_log", "publish_log", "apply_log"} {
		var n int
		if err := conn.QueryRow(`SELECT COUNT(*) FROM ` + t).Scan(&n); err != nil {
			return nil, err
		}
		out[t] = n
	}
	var lastPublish, lastApply string
	_ = conn.QueryRow(`SELECT COALESCE(MAX(ts),'') FROM publish_log`).Scan(&lastPublish)
	_ = conn.QueryRow(`SELECT COALESCE(MAX(ts),'') FROM apply_log`).Scan(&lastApply)
	out["lastPublish"] = lastPublish
	out["lastApply"] = lastApply
	return out, nil
}

// recentPublishes 最近 limit 条发布记录（新→旧），给页面显示最近动作。
// 库不可用或查询失败返回 nil（页面按空列表渲染）。
func recentPublishes(limit int) []map[string]any {
	conn, err := db()
	if err != nil {
		return nil
	}
	rows, err := conn.Query(`SELECT bucket,json_bytes,srs_bytes,sha256,ts FROM publish_log ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var bucket, sha, ts string
		var jb, sb int
		if err := rows.Scan(&bucket, &jb, &sb, &sha, &ts); err == nil {
			out = append(out, map[string]any{"bucket": bucket, "json": jb, "srs": sb, "sha256": sha, "ts": ts})
		}
	}
	return out
}

// migrateFromFiles 一次性把旧的 JSON 文件导入库（只在对应表为空时）
func migrateFromFiles(conn *sql.DB) error {
	// 存储配置
	var kvCount int
	if err := conn.QueryRow(`SELECT COUNT(*) FROM kv WHERE key='shareConfig'`).Scan(&kvCount); err == nil && kvCount == 0 {
		if b, err := os.ReadFile(shareConfigFile()); err == nil && len(b) > 0 {
			if err := kvSetRaw(conn, "shareConfig", string(b)); err != nil {
				return err
			}
			log.Printf("已从 %s 迁移存储配置到 SQLite", shareConfigFile())
		}
	}
	// 路由凭据
	var rCount int
	if err := conn.QueryRow(`SELECT COUNT(*) FROM routers`).Scan(&rCount); err == nil && rCount == 0 {
		if all, err := loadRoutersFile(); err == nil && len(all) > 0 {
			if err := routersToDBRaw(conn, all); err != nil {
				return err
			}
			log.Printf("已从 %s 迁移 %d 台路由凭据到 SQLite", routersFile(), len(all))
		}
	}
	return nil
}

// dbHealthy 给 /health 快速判断：库能打开且 SELECT 1 成功 → (true, "")；
// 否则 (false, 错误文案)。
func dbHealthy() (bool, string) {
	if _, err := db(); err != nil {
		return false, err.Error()
	}
	var one int
	if err := dbConn.QueryRow(`SELECT 1`).Scan(&one); err != nil {
		return false, err.Error()
	}
	return true, ""
}
