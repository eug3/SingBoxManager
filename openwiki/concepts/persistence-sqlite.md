---
type: concept
title: SQLite Persistence
description: The service's SQLite backend (db.go) — the six-table schema (kv/routers/publish_log/apply_log/vps/vps_update_log), WAL/single-connection and file-permission hardening, the one-time migration from legacy share.json/routers.json, the kv key inventory, and what consumes each table.
tags: [sqlite, persistence, audit-trail, wal, migration]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-b79fbbd921df689b4bbdc82f
    resource: repo://docker-compose.yml
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-2541a020161330e859517d60
    resource: repo://service/backends_test.go
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-7d0334dd05bd55fb75417ba5
    resource: repo://service/client_icons_test.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
  - id: openwiki-source-0bed713c03de62cb8f782dc4
    resource: repo://service/db_perm_test.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-b63f2d6ad4ad17740164e02d
    resource: repo://service/go.mod
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-b9fb757b245cad585a4992ea
    resource: repo://service/pool_test.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-0c2a1e1c68a2b53187313da2
    resource: repo://service/vps_version_test.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# SQLite Persistence

`service/db.go` is the single durable store for the admin service. One
SQLite file holds every piece of server-side state — storage config,
router SSH credentials, the VPS ledger, and the publish/apply/version
audit trails — replacing the scattered `share.json` / `routers.json`
files the service used before. All access funnels through package-level
helpers in `db.go`; the feature files own their tables and keys but
never open the database themselves.

## Schema (`schemaSQL`)

`schemaSQL` (`db.go`) creates six tables plus four indexes, all
`CREATE ... IF NOT EXISTS` so the statement is idempotent on every
boot.

| Table | Columns | Owner / consumer |
|---|---|---|
| `kv` | `key` PK, `value`, `updated_at` | generic key/value; five keys today (see below) |
| `routers` | `host` PK, `name`, `user`, `password`, `port`, `updated_at` | [router_store.go](../../service/router_store.go) — SSH credentials, 0600, never echoed |
| `publish_log` | `id`, `bucket`, `json_bytes`, `srs_bytes`, `sha256`, `actor`, `ts` | [publish.go](../../service/publish.go) — one row per `/publish` |
| `apply_log` | `id`, `host`, `changed`, `sha_from`, `sha_to`, `backup`, `ms`, `actor`, `ts` | [router_http.go](../../service/router_http.go) / [public_rules.go](../../service/public_rules.go) — apply/restart forensics |
| `vps` | `host` PK + ~33 columns (creds, masque params, deploy state/log, generated endpoint, layout overrides, arch/libc/installed_version, auto-update policy, last-update status, `ssh_verified`) | [vps.go](../../service/vps.go) / [vps_http.go](../../service/vps_http.go) — remote VPS ledger |
| `vps_update_log` | `id`, `host`, `trigger`, `from_version`, `to_version`, `status`, `message`, `log`, `secs`, `ts` | [vps_version.go](../../service/vps_version.go) — one row per upgrade/rollback/auto sweep |

Indexes: `idx_publish_ts` on `publish_log(ts)`, `idx_apply_ts` on
`apply_log(ts)`, `idx_vps_update_ts` on `vps_update_log(ts)`, and
`idx_vps_update_host` on `vps_update_log(host, id DESC)`.

Conventions across tables: every timestamp (`updated_at` / `ts`) is
RFC3339 text from `nowStr()`; booleans are stored as `0/1` integers via
`boolInt` because SQLite has no boolean type (`apply_log.changed`,
`vps.has_backup`, `vps.auto_update`, `vps.ssh_verified`); the `actor`
columns on `publish_log` / `apply_log` are declared but no current
writer populates them.

### The `vps` additive migration

`vps` gained columns over time, so `migrateVpsSchema(conn)` runs right
after `schemaSQL`. It reads `PRAGMA table_info(vps)` and, for each entry
in `vpsExtraColumns` (`bin_path`, `config_path`, `service_name`, `arch`,
`libc`, `installed_version`, `has_backup`, `auto_update`,
`update_channel`, `last_check_at`, `last_update_at`,
`last_update_status`, `last_update_msg`, `ssh_verified`) that is
missing, issues `ALTER TABLE vps ADD COLUMN`. Because
`SetMaxOpenConns(1)` allows only one connection, it `Close()`s the
`PRAGMA` rows before altering. When it adds `ssh_verified` it back-fills
`= 1` for rows that already have a password and look deployed/probed, so
upgraded installs don't misreport managed hosts as unverified. It never
calls `db()` (that would re-enter `sync.Once` and deadlock).

## The `kv` key inventory

`kv` is a general key/value table; each feature owns one JSON blob key
and reads/writes it through `kvGet` / `kvSet` (an
`INSERT ... ON CONFLICT(key) DO UPDATE` upsert):

| Key | Owner | Content |
|---|---|---|
| `shareConfig` | [sharecfg.go](../../service/sharecfg.go) | ShareFS storage config (mode + SMB/SFTP/local params, public base, files port, sample) |
| `shared_pool_v2` | [pool.go](../../service/pool.go) | shared node pool + shared rule groups |
| `ui_backends` | [backends.go](../../service/backends.go) | console backend tabs (name + clash_api URL; secret stays in the browser) |
| `client_icons_v1` | [client_icons.go](../../service/client_icons.go) | manual device-icon overrides (MAC/IP → icon type) |
| `vps_auto_update` | [vps_version.go](../../service/vps_version.go) | global auto-update scheduler config (enabled, interval, last/next run) |

A missing key or an unreachable database is treated as "not configured":
each loader falls back to empty defaults (and, for `shareConfig`, to
`defaultShareConfig()` built from env vars), so env-only deployments keep
working. Adding a new settings blob needs no schema change — just a new
key.

## Operational choices

- **Pure-Go driver.** `modernc.org/sqlite` (imported blank in `db.go`,
  pinned in `service/go.mod`) needs no CGO, which is what lets both
  release pipelines build with `CGO_ENABLED=0`: the cross-compile step
  in `scripts/deploy_service.sh` and the `service` stage of the
  `Dockerfile`.
- **Lazy `sync.Once` singleton.** `db()` opens the database exactly once
  per process. Open/schema failures are latched in `dbErr` and never
  retried — every later caller gets the same `(conn, err)`.
- **Single connection + WAL.** The DSN sets `busy_timeout(5000)`,
  `journal_mode(WAL)` and `foreign_keys(1)`, then `SetMaxOpenConns(1)`
  serializes every statement through one connection, embracing SQLite's
  single-writer model.
- **DB path.** `dbFile()` is `DB_FILE` (default
  `/etc/vault-edit/sbm.db`); the container image overrides it to
  `/var/lib/vault-edit/sbm.db` on the persistent `vault-data` volume.
- **Permission hardening.** The DB and its sidecars hold plaintext SSH
  credentials (`routers`, `vps`) and possibly SMB/SFTP passwords
  (`shareConfig`), so `db()` creates the parent directory `0700`,
  pre-creates the main file `0600` when absent, and after the schema runs
  chmods `sbm.db`, `sbm.db-wal` and `sbm.db-shm` all to `0600`. This is
  a regression fix: a `0755` directory with only the main file locked
  down left `sbm.db-wal` world-readable, exposing the last-written
  password to any local user. `db_perm_test.go`
  (`TestDbFilesArePrivate`) reproduces the loose-umask start and asserts
  the directory is `0700` and all three files are `0600`.

## Startup, health and the one-time file migration

```mermaid
flowchart TD
    START["main startup"] --> KV{"VAULT_KEY set"}
    KV -->|"no"| FATAL["log.Fatal"]
    KV -->|"yes"| HEALTH["dbHealthy open and SELECT 1"]
    HEALTH -->|"fail"| WARN["log warning and continue"]
    HEALTH -->|"ok"| APPLY["applyShareConfig loadShareConfig"]
    WARN --> APPLY
    APPLY --> LISTEN["serve routes"]
```

*Database problems degrade the service but never abort startup; only a
missing `VAULT_KEY` is fatal.*

`main()` touches the database first through `dbHealthy()` (open +
`SELECT 1`) and merely logs a warning on failure. `GET /health` reports
`"db": dbFile()`, `"dbOK"` and `"dbError"` so a degraded database is
advertised rather than hidden.

`migrateFromFiles(conn)` runs once at the end of the first successful
`db()` open and imports each legacy file only when its target is empty:
`share.json` (path from `shareConfigFile()`) becomes the `shareConfig`
kv value only if that key is absent; `routers.json` (from
`routersFile()`) is loaded into `routers` only if the table is empty. It
must use the `...Raw` writer variants (`kvSetRaw` / `routersToDBRaw`)
because the normal helpers would re-enter `db()` inside `sync.Once` and
deadlock. A migration error is logged and ignored
(warn-and-continue), and the legacy files are never deleted — afterwards
they serve only as migration sources and as path echoes in `/health` and
the credentials list.

## What each table is consumed by

- **`routers`** is the authoritative SSH credential store. Reads
  (`routersFromDB` → `loadRouters` → `pickRouter`) default an empty
  `user` to `root` and port `0` to `22`; writes upsert inside a
  transaction; deletes are idempotent. `backends.go` also calls
  `routerUpdateNameDB` to keep `routers.name` in sync with console tab
  renames without touching the credential. The list endpoint returns
  only `host`/`name`/`user`/`port` plus a `configured` flag, and
  `POST /router/credentials` refuses any host outside the
  `ROUTER_HOSTS` whitelist so the service can't become an arbitrary SSH
  jump box.
- **`publish_log`** gets exactly one row per successful publish,
  appended by `logPublish` only after both bucket files (`.json` +
  `.srs`) are written to the share. It records the bucket, both byte
  sizes, and the 16-hex-char `sha256` prefix of the compiled `.srs` —
  the same truncated digest the HTTP response carries. See
  [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md).
- **`apply_log`** records config applies and restarts through the
  best-effort `logApplyWrap` (which parses the `BACKUP=` path out of the
  remote script output) and `logApply`: `POST /router/apply` (changed,
  `sha_from`=`expectSha`, backup, ms), `POST /router/restart`
  (changed=false, ms), and `POST /public/rules/apply` (`sha_from` =
  digest as read, `sha_to` = digest of rewritten config). The `backup`
  column — the router-side `config.json.bak-<ts>-before-apply` path — is
  what makes manual rollback forensics possible. See
  [Router Config Apply Flow](../workflows/router-config-apply.md).
- **`vps`** is the remote-VPS ledger; passwords are write-only in
  storage and masked (`maskVps`) before any output. See
  [Remote VPS Management](remote-vps.md).
- **`vps_update_log`** gets one row per upgrade/rollback/auto sweep via
  `logVpsUpdate` (`log` truncated to 4000 chars), surfaced by
  `GET /vps/version/logs` (`recentVpsUpdates`). The `trigger`
  column distinguishes `manual` / `manual-sweep` / `rollback` / `auto`.

**Log writes are best-effort.** `logPublish`, `logApply` and
`logVpsUpdate` open lazily and only log on failure — a database outage
never breaks publishing, applying or upgrading; it only loses the audit
row.

## Audit window: `GET /db/info`

`dbStats()` returns the DB file path, a `COUNT(*)` per table, and
`lastPublish` / `lastApply` (`COALESCE(MAX(ts),'')`; a failed probe just
leaves the empty string). The `/db/info` handler attaches
`publishes = recentPublishes(5)` (newest first by `id`, empty list on
failure) and maps a `dbStats` error to 500. The handler does no per-key
check, but `/db/info` is not in `loginPublic`'s allow-list, so browsers
need a session and scripts pass `X-Vault-Key` (as `docs/deploy.md`
shows). It is the one place `apply_log` becomes visible to an operator.

## Testing the persistence layer

The SQLite helpers themselves are exercised only by
`db_perm_test.go` (permissions) and by handler tests that swap the kv
layer through the injection hooks `poolKVGet/poolKVSet` and
`clientIconsKVGet/clientIconsKVSet`, pointed at an isolated temp DB
(`pool_test.go`, `client_icons_test.go`); `backends_test.go` and
`vps_version_test.go` (`TestMigrateVpsSchema`) similarly build a
throwaway DB and apply `schemaSQL` / `migrateVpsSchema` directly, never
touching the global `dbOnce`. Production code always uses the `db.go`
globals. The broad `service_test.go` suite covers pure functions
(`parseRules`, `safeJoin`, whitelists, `cleanLine`/`trunc`,
`normalizePublicBase`, `rewriteRuleSetURLs`, `keepStoredPasswords`,
remote-script markers), not the database. Database behavior is therefore
also verified operationally: `deploy_service.sh` asserts `/health`
returns 200 after a deploy, and `/db/info` is the live check that tables
exist, counters move and trail rows accrue.

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the `shareConfig` kv consumer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — `publish_log` producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — `apply_log` producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the `shareConfig` hot swap.
- [Remote VPS Management](remote-vps.md) — `vps` / `vps_update_log` producer.
- [Deployment & Release Units](../operations/deployment.md) — the admin-host state files, including `sbm.db`.
