---
type: concept
title: SQLite Persistence
description: How the vault-edit Go service persists all durable state in one SQLite file (db.go) — schema, WAL/single-writer and 0600/0700 permission invariants, one-time legacy migration, audit logs, and which features consume the kv table. Managed pool nodes are projected from the VPS ledger rather than stored in kv.
tags: [sqlite, persistence, audit-trail, wal, migration, kv]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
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
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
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
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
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
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# SQLite Persistence

All durable state for the `vault-edit` service lives in a **single SQLite database**. `service/db.go` owns the connection, schema, migrations, and the low-level helpers; feature files own the individual tables and keys. The service uses the pure-Go `modernc.org/sqlite` driver, so there is no CGO dependency.

## Opening the database (`db()`)

`db()` is a lazy process-wide singleton guarded by `sync.Once`. On its first call it:

1. resolves the path via `dbFile()` — `DB_FILE` or `/etc/vault-edit/sbm.db` (the container image sets `DB_FILE=/var/lib/vault-edit/sbm.db` on the `vault-data` volume);
2. creates the parent directory with `0700` (tightening an existing one too) and creates/chmods the main file `0600` **before** SQLite opens it;
3. opens the DSN with `_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)` and sets `SetMaxOpenConns(1)` — one connection serializes every statement, embracing SQLite's single-writer model;
4. applies the idempotent `schemaSQL`, then runs `migrateVpsSchema` to add any missing `vps` columns;
5. re-chmods the main file and the `-wal`/`-shm` sidecars to `0600`;
6. sets `dbConn`, then runs `migrateFromFiles` (legacy JSON import).

Open/schema/migration-of-columns failures are latched in `dbErr` and **never retried** — every later caller gets the same `(nil, err)`. The legacy-file migration is different: a failure is logged and ignored so the service keeps running on the database alone.

```mermaid
flowchart TD
    A["first db() call"] --> B["mkdir parent 0700; create/chmod DB 0600"]
    B --> C["sql.Open with WAL + busy_timeout pragmas; SetMaxOpenConns 1"]
    C --> D["Exec schemaSQL; migrateVpsSchema adds missing columns"]
    D --> E["chmod DB, -wal, -shm to 0600"]
    E --> F["dbConn set; migrateFromFiles imports empty targets"]
    F --> G["later callers reuse cached conn or latched error"]
    D --> H["column migration error: latched, no retry"]
    F --> I["legacy import error: warn and continue"]
```

*The one-time `db()` open sequence and the two different failure policies.*

### Permission invariant (worth preserving)

The database stores **plaintext** SSH passwords (`routers`, `vps`) and possibly SMB/SFTP passwords (`kv` `shareConfig`). The directory must stay `0700` and the main file plus its `-wal`/`-shm` sidecars `0600`. SQLite copies the creating directory's permissions onto sidecars, which is why the file is created `0600` up front and all three files are re-chmodded after opening — an earlier `0755`-directory bug left `sbm.db-wal` world-readable with the last written password. `service/db_perm_test.go` starts from a loose umask and asserts the final `0700`/`0600` modes. No API echoes these secrets (see below).

## Schema (`schemaSQL`)

| Table | Owner | Consumed for |
|---|---|---|
| `kv(key,value,updated_at)` | sharecfg.go, pool.go, backends.go, client_icons.go, vps_version.go | hot-swappable storage config (`shareConfig`), shared pool (`shared_pool_v2`), backend list (`ui_backends`), device icon overrides (`client_icons_v1`), global auto-update config (`vps_auto_update`) |
| `routers(host,name,user,password,port,updated_at)` | router_store.go | SSH credentials (host/user/port/name); password write-only. backends.go keeps `name` in sync with console tab renames |
| `vps(...)` | vps.go / db.go | remote VPS ledger: credentials (password write-only, masked on output), masque params, deploy state/log, generated client config, per-host layout overrides, arch/libc/version, auto-update policy and last-update status |
| `vps_update_log(id,host,trigger,from_version,to_version,status,message,log,secs,ts)` | vps_version.go | one row per VPS upgrade/rollback/auto-update sweep |
| `publish_log(id,bucket,json_bytes,srs_bytes,sha256,actor,ts)` | publish.go | every publish: bucket, both file sizes, `.srs` digest — audit trail |
| `apply_log(id,host,changed,sha_from,sha_to,backup,ms,actor,ts)` | router_http.go / public_rules.go | every apply/restart: host, changed, sha from/to, backup path, duration — rollback forensics |

Indexes: `publish_log(ts)`, `apply_log(ts)`, `vps_update_log(ts)` and `vps_update_log(host, id DESC)`. Timestamps are RFC3339 text from `nowStr()`; `changed` and the various boolean flags are `0/1` integers via `boolInt` (SQLite has no boolean type). The `actor` columns on the two log tables are reserved with a default and no current writer populates them. `migrateVpsSchema` uses `PRAGMA table_info(vps)` and `ALTER TABLE vps ADD COLUMN` to bring older production databases up to the current column set; it closes the read rows before altering because the pool holds only one connection.

## The `kv` table and its consumers

`kvGet`/`kvSet` are simple `SELECT`/upsert helpers (`INSERT ... ON CONFLICT(key) DO UPDATE`); a missing key or unavailable database reads as `("", false)` so callers fall back to defaults. Keys in use:

- **`shareConfig`** — owned by sharecfg.go. `loadShareConfig()` reads it at startup and `applyShareConfig()` hot-installs the result as the global `ShareFS`; a missing key or dead database falls back to environment defaults (`defaultShareConfig`), so env-only deployments keep working. `POST /share/config` preserves blank password fields (`keepStoredPasswords`), saves via `kvSet`, then atomically swaps the `ShareFS` (and invalidates the cached subscribe backend). Passwords are masked on output — `publicMasked` returns only a `passSet` bool.
- **`shared_pool_v2`** — owned by pool.go (`GET|POST /pool`) for hand-added nodes and shared rule groups. See the projection note below.
- **`ui_backends`** — owned by backends.go (`GET|POST /backends`) for console tab names and API addresses; no clash secret is stored (that stays in browser localStorage). Saving also syncs each host's `name` into `routers.name` via `routerUpdateNameDB`.
- **`client_icons_v1`** — owned by client_icons.go for manual device-icon overrides (MAC/IP → `pc`/`phone`/`tablet`/`router`).
- **`vps_auto_update`** — owned by vps_version.go for the global auto-update scheduler config (enabled flag, interval hours, last/next run, running). Saving it wakes the background loop via `wakeVpsAutoUpdateLoop()`.

### Managed pool nodes are not stored in kv

This is an important ownership boundary: the **VPS ledger (`vps.node_json`) is the single source of truth for managed nodes**, and the shared pool is the single read/delivery entry point — but it does **not persist a copy** of managed nodes. `GET /pool` projects each ledger record into a read-only pool entry with id `vps:<host>` (via `vpsRecordToPoolNode`/`mergeVpsProjection`), marked `managed`/`projected` in the response; `POST /pool` strips those `vps:` entries (`stripVpsProjection`) before saving so they never become a second copy in kv. Hand-added pool nodes (including other protocols on the same server) remain in kv; historical duplicate copies are discarded in favor of the ledger. See [VPS single-source projection](pool-vps-single-source.md).

## Credentials (`routers` and `vps`)

`routers` is the authoritative SSH credential store. `GET/POST/DELETE /router/credentials` map to the db.go helpers (`routersFromDB` / `routerUpsertDB` / `routerDeleteDB`); reads default an empty user to `root` and port `0` to `22`, deletes are idempotent, the list returns only host/name/user/port plus a `configured` flag (never the password), and `POST` rejects hosts outside the `ROUTER_HOSTS` whitelist so the service cannot become an arbitrary SSH jump box. `pickRouter()` resolves credentials for every router operation; its "未配置路由凭据" error is a frontend connect-gate trigger. The `vps` ledger similarly keeps passwords write-only and masks them before output.

## Audit logs

```mermaid
flowchart TD
    P["handlePublish"] --> PL["publish_log one row after .json and .srs written"]
    A["POST /router/apply"] --> AW["logApplyWrap"]
    R["POST /router/restart"] --> AW
    PR["POST /public/rules/apply"] --> AW
    AW --> AL["apply_log row with backup parsed from BACKUP marker"]
    U["VPS upgrade / rollback / auto sweep"] --> UL["vps_update_log row"]
    PL --> I["GET /db/info audit window"]
    AL --> I
    UL --> L["GET /vps/version/logs"]
```

*The three log tables, their producers, and where they are read back.*

- **`publish_log`** — `handlePublish` writes exactly one row only after both bucket files (`.json` + `.srs`) are written to the share, recording the bucket, both byte sizes, and the 16-hex-character SHA-256 prefix of the compiled `.srs` (the same truncated digest returned in the HTTP response).
- **`apply_log`** — all current writers go through `logApplyWrap`, which parses the `BACKUP=` line out of the remote script's log and records duration in ms. `POST /router/apply` records `changed`, `sha_from = expectSha`, `sha_to = digest(config)`, and the backup path; `POST /router/restart` records `changed=false` with empty sha fields; `POST /public/rules/apply` (when it actually rewrites) records `sha_from = digest(config as read)`, `sha_to = digest(rewritten config)`, and the elapsed ms. The `backup` column is the forensic anchor for rollback.
- **`vps_update_log`** — one row per upgrade/rollback/auto-update sweep with trigger, from/to version, status, message, truncated log (4000 chars), and seconds; surfaced by `GET /vps/version/logs`.

All log writes are **best-effort**: a database outage never fails the primary publish/apply/update operation — it only loses the audit row (logged and skipped).

## Audit window: `GET /db/info`

`dbStats()` returns the database file path, a row count for every table (`kv`, `routers`, `vps`, `vps_update_log`, `publish_log`, `apply_log`), and `lastPublish`/`lastApply` via `COALESCE(MAX(ts),'')` (a failed probe just leaves the empty string). The handler attaches `publishes = recentPublishes(5)` (newest first by id, empty list on failure) and maps a `dbStats` error to 500. It performs no per-endpoint key check, but the whole service sits behind the login gate (`subscribePublicGate` only exempts public subscription reads), so browsers need a session and scripts pass `X-Vault-Key`.

## Startup and health

`main()` checks `dbHealthy()` (open + `SELECT 1`) early, logs a warning and continues on failure — a missing `VAULT_KEY` is the only fatal startup condition. `GET /health` exposes the db path together with `dbOK`/`dbError`, so a degraded database is advertised rather than hidden. `deploy_service.sh` cross-compiles `linux/amd64` with `CGO_ENABLED=0` (as does the Dockerfile service stage) and asserts `/health` returns 200 after a deploy.

## Testing

There is a dedicated permission regression test (`db_perm_test.go`) for the 0700/0600 invariant. Several kv consumers expose injection hooks (`poolKVGet/poolKVSet`, `clientIconsKVGet/...`) so their unit tests point at an isolated temp database; production code always uses the db.go globals. Most database behavior is verified operationally via `/health` and `/db/info` rather than by testing db.go directly.

## Related pages

- [VPS single-source projection](pool-vps-single-source.md) — why managed pool nodes are not stored in kv.
- [Rule Storage (ShareFS)](storage-sharefs.md) — the `shareConfig` consumer.
- [Remote VPS Management](remote-vps.md) — vps/vps_update_log producer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — `publish_log` producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — `apply_log` producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — kv config hot swap.
