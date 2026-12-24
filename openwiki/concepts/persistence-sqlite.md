---
type: concept
title: SQLite Persistence
description: The service's single SQLite store — the kv hot-config keys (shareConfig, shared_pool_v2, ui_backends, client_icons_v1, vps_auto_update), the routers/vps/publish_log/apply_log/vps_update_log tables, the 0700/0600 file-permission rules, additive migration of old databases, and which feature reads or writes each key.
tags: [sqlite, persistence, audit-trail, wal, migration, kv]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-0c2a1e1c68a2b53187313da2
    resource: repo://service/vps_version_test.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# SQLite Persistence

All shared service state lives in one SQLite database implemented in
`service/db.go`: storage configuration, router SSH credentials, the
remote VPS ledger, and the three audit/log tables. The file path comes
from `DB_FILE`:

| Context | `DB_FILE` |
|---|---|
| bare-metal admin host (systemd) | `/etc/vault-edit/sbm.db` (default of `dbFile()`) |
| container image | `/var/lib/vault-edit/sbm.db` — set by the image `ENV`, on the `vault-data` volume |

State that deliberately lives *outside* SQLite: the login config
(`LOGIN_FILE`, default `/etc/vault-edit/login.json`), the sing-box
version cache (`SINGBOX_CACHE`), and the retired legacy JSON files
(`share.json`, `routers.json`), which are only ever read during the
one-time import.

The driver is the pure-Go `modernc.org/sqlite` (no CGO). That is what
lets both release paths cross-compile/static-build with
`CGO_ENABLED=0`: `scripts/deploy_service.sh` (`GOOS=linux GOARCH=amd64
CGO_ENABLED=0 go build`) and the `service` stage of the `Dockerfile`.
A CGO-based driver would break both.

## Bootstrap: `db()`

`db()` is a lazy `sync.Once` singleton (`dbConn`/`dbErr` package
globals); every accessor in the service funnels through it.

```mermaid
flowchart TD
    A["db() first call"] --> B["MkdirAll dir 0700 then Chmod dir 0700"]
    B --> C{"db file exists"}
    C -->|"yes"| D["Chmod file 0600"]
    C -->|"no"| E["create empty file 0600 so sidecars inherit it"]
    D --> F["sql.Open busy_timeout 5000 journal_mode WAL foreign_keys 1"]
    E --> F
    F --> G["SetMaxOpenConns 1"]
    G --> H["Exec schemaSQL"]
    H --> I["migrateVpsSchema additive columns"]
    I --> J["Chmod db plus wal and shm to 0600"]
    J --> K["store dbConn then migrateFromFiles warn and continue"]
```

*Lazy singleton open: any failure before `dbConn` is stored latches in
`dbErr` and is never retried; the legacy-file import is the only
best-effort step.*

Details that matter when changing this layer:

- **Pragmas** ride on the DSN:
  `?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)`.
- **`SetMaxOpenConns(1)`** serializes every statement through a single
  connection — SQLite has one writer, and holding exactly one pooled
  connection is also why code that reads metadata and then writes
  (for example `migrateVpsSchema`, which reads `PRAGMA table_info`)
  must `Close()` the rows *before* issuing an `ALTER TABLE`.
- **Failure latching**: a `MkdirAll`, `sql.Open`, `schemaSQL` or
  `migrateVpsSchema` failure closes the connection, sets `dbErr`, and
  returns a nil connection; every later caller sees the same error for
  the process lifetime. Only `migrateFromFiles` is warn-and-continue.
- **`kvGet` conflates "key absent" and "database unusable"** into
  `("", false)`, so every feature loader treats a broken database like
  an unconfigured one and falls back to environment defaults. `kvSet`
  does surface the error.
- **`dbHealthy()`** = `db()` plus `SELECT 1`. `main()` calls it as its
  first database touchpoint and only logs a warning when it fails — a
  missing `VAULT_KEY` is the sole fatal startup condition. `GET /health`
  re-runs it and reports `db` (the path), `dbOK`, `dbError`, and
  derives `routersReady` from `routersFromDB()`, so `/health` also
  reads the `routers` table.

## File permissions

`db()` tightens permissions on every open, because the file holds
plaintext secrets: `routers.password` and `vps.password` (SSH/root
passwords) and the SMB/SFTP passwords inside the `kv` `shareConfig`
value.

- the containing directory is created **0700** and re-`chmod`ed to
  **0700** even when it already exists;
- an existing main file is `chmod`ed **0600**; a missing one is
  pre-created empty with mode **0600** so SQLite inherits it;
- after the schema runs, `db`, `db-wal` and `db-shm` are all
  `chmod`ed **0600**.

The reason for touching the sidecars at all: SQLite copies the
permissions in effect *when* the `-wal`/`-shm` files are created, so
the earlier 0755 directory plus chmod-main-file-only left
`sbm.db-wal` at 0644 and any local user could read the last-written
passwords. `service/db_perm_test.go`
(`TestDbFilesArePrivate`) locks this in: it sets `DB_FILE` to a temp
path, deliberately starts from a 0755 directory and 0644 file, calls
`db()` for real, writes a `kv` row to force sidecar creation, and
asserts 0700 on the directory and 0600 on all three files.

No API echoes those secrets: the credentials list and VPS list return
`configured`/`hasPassword`-style flags, and `/share/config` returns
`publicMasked` with `passSet` booleans only.

## Schema (`schemaSQL`)

Six tables, all created with `IF NOT EXISTS`, plus four indexes:

| Table | Key | Written by | Read by |
|---|---|---|---|
| `kv(key, value, updated_at)` | `key` | `kvSet`/`kvSetRaw` from `sharecfg.go`, `pool.go`, `backends.go`, `client_icons.go`, `vps_version.go` | the same loaders |
| `routers(host, name, user, password, port, updated_at)` | `host` | `router_store.go` (single upsert, delete), `backends.go` (`name` sync), `migrateFromFiles` | `routersFromDB` → SSH paths, `/health`, credentials list |
| `vps(...)` — 32 columns | `host` | `saveVps`, `deleteVps` | `loadVpsList`, `getVps`, `/vps/*` |
| `publish_log(id, bucket, json_bytes, srs_bytes, sha256, actor, ts)` | `id` autoincrement | `logPublish` | `dbStats` / `recentPublishes` via `/db/info` |
| `apply_log(id, host, changed, sha_from, sha_to, backup, ms, actor, ts)` | `id` autoincrement | `logApply` (via `logApplyWrap`) | `dbStats` via `/db/info` |
| `vps_update_log(id, host, trigger, from_version, to_version, status, message, log, secs, ts)` | `id` autoincrement | `logVpsUpdate` | `recentVpsUpdates` → `GET /vps/version/logs` |

Indexes: `publish_log(ts)`, `apply_log(ts)`, `vps_update_log(ts)` and
`vps_update_log(host, id DESC)` (the last one serves
`GET /vps/version/logs?host=`).

Conventions:

- Timestamps are RFC3339 **text** from `nowStr()`; `saveVps` falls back
  to `time.Now().UTC().Format(time.RFC3339)` when `updated_at` is empty.
- SQLite has no boolean type: booleans are stored as 0/1 via `boolInt`
  (`publish_log` has none; `apply_log.changed` and the `vps` flags
  `has_backup`, `auto_update`, `ssh_verified` do) and converted back on
  scan.
- `secs` in `vps_update_log` is the one `REAL` column.
- The `actor` columns in `publish_log` and `apply_log` are reserved:
  no writer populates them today, so they always hold the `''` default.
- No retention or pruning exists anywhere: the only `DELETE`s in
  `db.go` target `routers` and `vps`. The three log tables grow
  monotonically (`vps_update_log.log` is the only field truncated, to
  4000 characters).

## The `kv` table: catch-all for hot config and console state

`kv` is a plain `key` → JSON-text store with an upsert
(`INSERT ... ON CONFLICT(key) DO UPDATE SET value=excluded.value`).
Each key belongs to exactly one feature:

| Key | Owner | Value | Load / save semantics |
|---|---|---|---|
| `shareConfig` | `sharecfg.go` | JSON `ShareConfig` (`mode`, `smb`, `sftp`, `local`, `publicBase`, `filesListen`, `sample`) | `loadShareConfig()` runs at startup; a missing row, dead database or unparsable JSON falls back to `defaultShareConfig()` built from `SHARE_MODE`/`SMB_*`/`SFTP_*`/`SHARE_LOCAL_DIR`/`PUBLIC_BASE`/`HEALTH_SAMPLE`, so env-only deployments keep working. `POST /share/config` runs `keepStoredPasswords` (blank password field = keep the stored one), then `kvSet`, then `applyShareConfig` hot-swaps the global `ShareFS`, drops the cached subscribe backend and re-applies the file-listener port. |
| `shared_pool_v2` | `pool.go` | JSON `{version:2, nodes[], rules[], updatedAt}` | `loadSharedPool()` returns `saved=false` when the key is absent, empty or unparsable (the console then offers to migrate its old localStorage pool); `POST /pool` normalizes then writes the whole document. |
| `ui_backends` | `backends.go` | JSON array of `{name, api}` | only display names and `clash_api` URLs — the clash secret stays in browser localStorage. `saveUiBackends` additionally calls `routerUpdateNameDB(host, name)` so `routers.name` matches a renamed console tab. |
| `client_icons_v1` | `client_icons.go` | JSON map `device-id → pc\|phone\|tablet\|router` | both load and save pass through `normalizeClientIcons` (lowercases keys, drops `auto`, rejects unknown types, caps at 2000 entries); an invalid stored value reads back as "not saved". |
| `vps_auto_update` | `vps_version.go` | JSON `{enabled, intervalHours, lastRunAt, lastRunNote, nextRunAt, running}` | defaults `enabled=true`, 6 h, clamped 1–168 h; `nextRunAt`/`running` are runtime state, blanked/false-ed on save; saving wakes the scheduler goroutine. |

`pool.go` and `client_icons.go` reach the table through injectable
hooks (`poolKVGet/poolKVSet`, `clientIconsKVGet/clientIconsKVSet`)
whose production values are the `db.go` globals; unit tests swap them
for an isolated temp DB.

**Additive-migration expectations for `kv`:**

- A new key needs **no schema change**: add a key constant, a
  load/save pair, and treat "absent or unparsable" as "not configured"
  (return `saved=false` and let the caller fall back to defaults or
  localStorage).
- Values are decoded with Go's default JSON decoder, so **adding a
  field is backward compatible** in both directions: older builds
  ignore it, newer builds read a zero value and re-derive the default
  on load (`loadVpsAutoUpdateCfg`, `loadSharedPool`, `loadClientIcons`,
  `normalizeShareConfig` all do this).
- **Removing, renaming or re-meaning a field is not compatible.**
  `kvSet` replaces the entire value, so a writer that does not
  round-trip an unknown field silently drops it; a changed shape has
  to be handled by leaving the old field readable or by introducing a
  new key name — which is why two keys carry version suffixes
  (`shared_pool_v2`, `client_icons_v1`).
- `kv` holds secrets too (`shareConfig` SMB/SFTP passwords), so any new
  key inherits the 0600/WAL protection and must never be echoed raw by
  an API.

## The `routers` table: authoritative SSH credentials

`router_store.go` owns it, behind
`GET|POST|DELETE /router/credentials`:

- `routersFromDB()` reads the whole table, defaulting empty `user` to
  `root` and `port` 0 to 22; an empty table is not an error (the
  wrapper `loadRouters()` turns it into the "credential store is empty"
  message the console keys off).
- Writes: `routerUpsertDB` (one host), `routersToDB` (whole map, one
  transaction, used by migration), `routerDeleteDB` (idempotent
  `DELETE`), `routerUpdateNameDB` (name only, called from `backends.go`).
- The list endpoint returns `host`/`name`/`user`/`port` plus
  `configured` (`password != ""`) and the whitelist — never the
  password. The POST returns only `host` and `user`.
- POST rejects any host outside the `ROUTER_HOSTS` whitelist
  (default `192.168.31.32,172.16.8.1`) so the service cannot be turned
  into an arbitrary SSH jump box, and requires a non-empty user and
  password.

## The `vps` table: ledger and single source for managed nodes

`vps.go` / `vps_http.go` / `vps_client.go` / `vps_inbound.go` own it:
`loadVpsList()` (`ORDER BY name, host`), `getVps(host)`, `saveVps`
(full-row upsert), `deleteVps` (ledger only — the remote host is
untouched).

- The row carries SSH access (`host`, `name`, `user`, `password`,
  `port`), masque parameters, deploy state/output (`state`,
  `last_deploy_at`, `last_error`, `last_log`), the generated client
  endpoint in `node_json`, per-host layout overrides (`bin_path`,
  `config_path`, `service_name`), detected `arch`/`libc`/`installed_version`,
  the auto-update policy (`auto_update`, `update_channel`, defaulting
  to `prerelease` on scan), last update status, and the
  `has_backup`/`ssh_verified` flags.
- A blank password on save keeps the stored one; `maskVps` blanks or
  masks the password on every outward response.

**The `vps` records — not the pool `kv` — are the single source for
managed nodes.** `node_json` is authoritative; `GET /pool` projects
each ledger row into a read-only pool entry with id `vps:<host>`
(`mergeVpsProjection`), legacy pool copies of the same managed node
are dropped in favour of the ledger, and `POST /pool` strips any
`vps:`-prefixed entry before writing (`stripVpsProjection`) so no
second copy can appear in `shared_pool_v2`. Manually added pool nodes
live in the `kv` value only. See
[Shared Node Pool](shared-node-pool.md).

## Migrations

### Additive column migration (`migrateVpsSchema`)

`CREATE TABLE IF NOT EXISTS` never alters an existing table, so new
`vps` columns must be added by `ALTER TABLE`. The mechanism, run inside
`db()` right after `schemaSQL`:

1. read `PRAGMA table_info(vps)` into a name set;
2. `Close()` the rows — mandatory with `SetMaxOpenConns(1)` before any
   `ALTER TABLE`;
3. for each entry of `vpsExtraColumns` that is missing, run
   `ALTER TABLE vps ADD COLUMN <name> <def>` (every new column is
   `NOT NULL DEFAULT ''`/`0`/`'prerelease'`, so existing rows stay
   valid);
4. when the missing column is `ssh_verified`, backfill existing rows
   that have a saved password plus signs of prior use (`state =
   'deployed'`, or a non-empty `last_check_at`, `arch` or
   `installed_version`) to `ssh_verified = 1`.

Unlike the legacy-file import, a failure here is **fatal to the
database layer** (latched in `dbErr`). `TestMigrateVpsSchema` builds a
legacy 18-column `vps` table with two rows, runs `migrateVpsSchema`
twice to prove idempotency, then applies `schemaSQL` on top.

Adding a `vps` column therefore means touching four places in
`db.go` that must stay aligned: `schemaSQL` (fresh databases),
`vpsExtraColumns` (old databases), `vpsSelectCols`/`scanVpsRow`
(reads), and the `saveVps` insert + parameter list (writes).

The `kv` JSON documents have no column-migration problem at all — see
the additive-migration expectations above.

### Legacy JSON import (`migrateFromFiles`)

Runs once at the end of the first successful `db()` open, after
`dbConn` is already stored:

- `share.json` (`SHARE_CONFIG`, default `/etc/vault-edit/share.json`)
  becomes the `kv` value of `shareConfig` **only if no such row
  exists** and the file is non-empty;
- `routers.json` (`ROUTERS_FILE`, default
  `/etc/vault-edit/routers.json`) is loaded via `loadRoutersFile()`
  (defaulting `user`/`port`) into `routers` **only if that table is
  empty**.

It must write through the `Raw` variants (`kvSetRaw`,
`routersToDBRaw`) that take the open connection: the normal helpers
call `db()` again, which would re-enter `sync.Once` and deadlock. A
migration error is logged ("旧文件迁移失败（忽略，继续用库）") and
ignored. The legacy files are never deleted; from then on `share.json`
is purely a migration source (`shareConfigFile()` is referenced
nowhere else), while `routers.json` is still echoed as a path in
`/health` (`routers`), in the credentials list (`file`) and in
`pickRouter`'s "not configured" error text.

## Audit trail

### `publish_log`

`handlePublish` writes `<bucket>.json` and then `<bucket>.srs` to the
share; only after both writes succeed does it call `logPublish` with
the bucket name, both byte sizes and `sha` — the first 16 hex
characters of the `.srs` SHA-256, which is the same digest the HTTP
response returns. Bucket/rule/share failures return before it, so one
row per successful publish. `logPublish` is best-effort: a database
failure only logs.

### `apply_log`

Three producer flows, all through `logApplyWrap`, which scans the
remote script's output for a `BACKUP=` line and stores the path so
manual rollback forensics has it:

| Route | Call |
|---|---|
| `POST /router/apply` | `logApplyWrap(host, res.Changed, req.ExpectSha, sha256Hex(req.Config), res.Log, ms)` — `sha_from` is the caller's expected hash, `sha_to` the hash of the config actually applied |
| `POST /router/restart` | `logApplyWrap(host, false, "", "", "RESTART "+…, ms)` — `changed=false`, no hashes |
| `POST /public/rules/apply` | per router, after a rewrite with changes: `logApplyWrap(host, ar.Changed, sha256Hex(cur), sha256Hex(newText), ar.Log, ms)`; a router with nothing to rewrite returns before applying and writes no row |

`logApply` itself is best-effort (log and move on). Note the gaps: it
is only these apply/restart paths — `POST /router/config/write` and the
`/router/dns/*` takeover/release flows do not write `apply_log`.

### `vps_update_log`

`logVpsUpdate` records one row per VPS upgrade, check, rollback and
auto-update sweep, with `trigger` distinguishing `manual`, `auto` and
`rollback`, from/to versions, status, message, the script log
truncated to 4000 characters, duration in seconds and a timestamp. It
is best-effort like the other log writers. Reads go through
`recentVpsUpdates(host, limit)` (newest first by `id DESC`; a limit
`<= 0` or `> 200` becomes 50) and are exposed as
`GET /vps/version/logs?host=&limit=` (session cookie or `X-Vault-Key`).

### `GET /db/info` — the audit window

`dbStats()` returns the database file path, a `COUNT(*)` for each of
the six tables, plus `lastPublish`/`lastApply` from
`COALESCE(MAX(ts),'')` (those two probes ignore errors, leaving an
empty string). The handler attaches `publishes = recentPublishes(5)`
(newest five by `id DESC`, rendered as an empty list on failure) and
maps a `dbStats` error to HTTP 500. These two functions are the only
reader of `publish_log` and `apply_log`.

The handler does no per-endpoint key check, but `/db/info` is **not**
in `loginPublic` (`/login`, `/health`, `/favicon.ico`, `/logout`), so
`loginGate` still requires a session cookie for browsers or an
`X-Vault-Key` header for scripts.

## Verification

Database behaviour is covered by unit tests that never touch the
process-global `dbOnce`: each opens its own temp SQLite file, runs
`schemaSQL`, and either injects the kv hooks or calls a `Raw` helper.

- `db_perm_test.go` — `TestDbFilesArePrivate`: the 0700/0600
  permission contract, going through the real `db()` with a temp
  `DB_FILE`.
- `pool_test.go` — `TestPoolHandlers_SQLiteRoundTripAndValidation`:
  `/pool` round-trip through the injected kv hooks.
- `client_icons_test.go` — `TestClientIconsHandlers`: persistence and
  normalization through the handlers.
- `backends_test.go` — `TestUiBackendsSQLiteSyncIsolated`: the
  `ui_backends` row plus the `routers.name` sync, and that the
  password column is untouched.
- `vps_version_test.go` — `TestMigrateVpsSchema`: legacy 18-column
  `vps` table → current schema, idempotent.

The rest is operational: `scripts/deploy_service.sh` asserts `/health`
returns 200 after restarting the service (and dumps the body), and
`GET /db/info` is the live check that tables exist, counters move and
audit rows accrue.

## Related pages

- [Shared Node Pool](shared-node-pool.md) — why the `vps` ledger, not
  `shared_pool_v2`, owns managed nodes.
- [Rule Storage (ShareFS)](storage-sharefs.md) — consumer of the
  `shareConfig` kv value.
- [Remote VPS Management](remote-vps.md) — `vps` / `vps_update_log`
  producers.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) —
  `publish_log` producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) —
  `apply_log` producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md)
  — kv hot swap and the public-base apply log.
- [Service Modules](../architecture/service-modules.md) and
  [Deployment](../operations/deployment.md) — where `DB_FILE` is set
  and what the volumes hold.
