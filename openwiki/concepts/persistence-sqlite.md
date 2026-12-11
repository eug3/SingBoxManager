---
type: concept
title: SQLite Persistence
description: The service's SQLite backend (db.go) — six-table schema (kv/routers/publish_log/apply_log/vps/vps_update_log), WAL single-writer setup, one-time legacy JSON migration, private file permissions, and which handler owns each table, including the single-source rule for managed VPS pool nodes.
tags: [sqlite, persistence, audit-trail, wal, migration, file-permissions, vps]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# SQLite Persistence

`db.go` consolidates what used to be scattered JSON files into one SQLite
database: runtime storage config, router SSH credentials, the remote VPS
ledger, and publish/apply/update audit trails. The `modernc.org/sqlite`
driver is pure Go (no CGO), which is what lets both `scripts/deploy_service.sh`
(`CGO_ENABLED=0`, `GOOS=linux GOARCH=amd64`) and the Dockerfile `service`
stage cross-compile the binary; a CGO-based driver would break both release
pipelines.

## File location and permissions

`dbFile()` returns `DB_FILE` or the default `/etc/vault-edit/sbm.db`; the
Docker image overrides it to `/var/lib/vault-edit/sbm.db`, which
`docker-compose.yml` places on the persistent `vault-data` volume. These are
secret-bearing files: `routers` and `vps` hold plaintext SSH passwords and
`kv.shareConfig` holds SMB/SFTP passwords, yet no API echoes them (list
endpoints return only a `configured`/`passSet` boolean, and `vps` records are
masked on output).

Permissions are load-bearing and regression-tested. `db()` creates the parent
directory as **0700** and re-chmods an existing one; it creates the main file
as **0600** *before* opening so SQLite's `-wal`/`-shm` sidecars inherit 0600,
then re-chmods all three files after schema setup because the sidecars may only
appear at first write. The original bug was a 0755 directory plus chmod of only
the main file, which left `sbm.db-wal` at 0644 and exposed the last-written
password to any local user. `service/db_perm_test.go` reproduces this with a
loose umask and asserts 0700 for the directory and 0600 for the file plus both
sidecars.

## Open lifecycle and operational choices

`db()` is a lazy `sync.Once` singleton. On first call it creates/chmods the
directory and file, opens the DSN with `busy_timeout(5000)`, `journal_mode(WAL)`,
`foreign_keys(1)`, calls `SetMaxOpenConns(1)` so all statements serialize through
one connection (embracing SQLite's single-writer model), executes idempotent
`schemaSQL`, runs `migrateVpsSchema`, re-chmods the files, publishes the
connection, then runs `migrateFromFiles`. Open/schema/migration-of-columns
failures are latched in `dbErr` and never retried; migration of *legacy files*
is logged and ignored so the service keeps running on the database alone.

`main()` probes the database via `dbHealthy()` (open + `SELECT 1`) as its first
database touchpoint, logs a warning and continues on failure — a missing
`VAULT_KEY` is the only fatal startup condition — and `GET /health` reports the
db path plus `dbOK`/`dbError`, so a degraded database is advertised, not hidden.

## Schema and table consumers

`schemaSQL` defines six tables plus four indexes. All `updated_at`/`ts`
columns are RFC3339 text from `nowStr()`; `changed`, `has_backup`,
`auto_update` and `ssh_verified` are 0/1 integers (`boolInt`, since SQLite has
no bool type); the `actor` columns on the two log tables are reserved defaults
that no current writer populates.

| Table | Owner / writer | Consumer and content |
|---|---|---|
| `kv(key,value,updated_at)` | `sharecfg.go`, `pool.go`, `backends.go`, `client_icons.go`, `vps_version.go` | `shareConfig` (storage config, hot-installed into the global `ShareFS`), `shared_pool_v2` (shared nodes/rules), `ui_backends`, `client_icons_v1`, `vps_auto_update` (global scheduler settings). Adding a setting needs no new file. |
| `routers(host,name,user,password,port,updated_at)` | `router_store.go` | Authoritative SSH credentials; `backends.go` keeps `name` in sync with console tab renames. Password never echoed; host restricted to `ROUTER_HOSTS`. |
| `publish_log(id,bucket,json_bytes,srs_bytes,sha256,actor,ts)` | `publish.go` | One row per successful `/publish`; indexed on `ts`. |
| `apply_log(id,host,changed,sha_from,sha_to,backup,ms,actor,ts)` | `router_http.go`, `public_rules.go` | Config applies/restarts and public-base rewrites; `backup` enables rollback forensics; indexed on `ts`. |
| `vps(host,password,node_json,state,arch,libc,installed_version,auto_update,update_channel,last_update_*,ssh_verified,…)` | `vps.go` | Remote VPS ledger: password write-only and masked on output, masque params, deploy state/log, generated client endpoint, per-host path overrides, auto-update policy and last-update status. |
| `vps_update_log(id,host,trigger,from_version,to_version,status,message,log,secs,ts)` | `vps_version.go` | One row per VPS upgrade/rollback/auto-update sweep (`trigger` distinguishes `manual` from scheduled); indexed on `ts` and `(host, id DESC)`. |

The `vps` table is designed for schema evolution: `migrateVpsSchema` reads
`PRAGMA table_info(vps)` inside `db()` and `ALTER TABLE`-adds any missing column
from `vpsExtraColumns` before the database is published. When it adds
`ssh_verified`, it backfills 1 for existing deployed/probed hosts that already
have a saved password, so an upgrade does not wrongly show them as unverified.
It takes the `conn` argument directly rather than calling `db()` to avoid
re-entering `sync.Once`.

### kv: storage config and other settings

`loadShareConfig()` reads `shareConfig` via `kvGet`; a missing key, bad JSON,
or dead database falls back to `defaultShareConfig()` from environment
variables, so env-only deployments keep working. At startup `main()` calls
`applyShareConfig(loadShareConfig())` to hot-install the global `ShareFS`.
`POST /share/config` (via `saveShareConfig` → `kvSet`'s
`INSERT..ON CONFLICT` upsert) preserves blank password fields through
`keepStoredPasswords`, then `applyShareConfig` atomically swaps the `ShareFS`
and drops the cached subscribe backend.

The other kv keys follow the same "empty means fall back" pattern:
`pool.loadSharedPool`/`saveSharedPool` (`shared_pool_v2`),
`backends.go` (`ui_backends`), `client_icons.go` (`client_icons_v1`), and
`vps_version.go` (`vps_auto_update`). `pool.go`, `client_icons.go`,
`backends.go` and `vps_version_test.go` expose `poolKVGet/poolKVSet`,
`clientIconsKVGet/...` and isolated `*sql.DB` hooks so unit tests run against a
temp SQLite DB; production code uses the db.go globals.

### routers: credentials and the connect-gate

`GET/POST/DELETE /router/credentials` map to `routersFromDB`, the single-host
`routerUpsertDB`, and `routerDeleteDB` (an idempotent `DELETE`; the whole-map
`routersToDB` is used by migration and tests). Reads default an empty user to
`root` and port 0 to 22. The list handler returns only host/name/user/port plus
`configured: password != ""` — never the password — and `POST` refuses any host
outside the `ROUTER_HOSTS` whitelist so the service cannot become an arbitrary
SSH jump box. `pickRouter` loads the whole table for every `/router/*` call and
the public-rules rewriter; when the database is unreachable or the host has no
row, its error embeds the literal keyword `未配置路由凭据`, which is the
frontend connect-gate trigger and is asserted by a unit test — that wording
must not change.

### Managed VPS nodes: one source, projected at read time

After the baseline change, managed VPS nodes are **not** persisted as copies
in the shared pool kv. The `vps` ledger's `node_json` is the only stored value
for a managed node; `pool.handlePoolGet` calls `loadVpsList()` and
`mergeVpsProjection` to project each record into a read-only pool node identified
by the `vps:<host>` id prefix. Conversely `handlePoolSave` passes
`req.Nodes` through `stripVpsProjection` before `normalizeSharedPool`/`saveSharedPool`,
so projected entries are never written back to `shared_pool_v2`. The merge is
dedup-aware: it drops stale same-host/same-tag (or same-tag/same-server) legacy
copies from kv in favour of the ledger, while keeping manual nodes on the same
server with other tags. This keeps the console pool, subscription synthesis and
on-server config single-sourced; a `/pool` projection failure only logs and
falls back to the kv pool contents. Full detail lives in
[Remote VPS Management](remote-vps.md).

## Audit trail

All log writes are best-effort: `logPublish`, `logApply` and `logVpsUpdate`
return (after logging) if the database is unavailable or the insert fails, so
a DB outage never breaks publishing, applying or upgrading — it only loses the
audit row.

- `publish.go` writes both `.json` and `.srs` to the share first, then appends
  one `publish_log` row with the bucket, both byte sizes and the 16-hex
  character sha256 prefix of the compiled `.srs` (the same truncated digest
  returned in the HTTP response).
- `apply_log` is written from three flows: `POST /router/apply` via
  `logApplyWrap` (changed, `sha_from` = `expectSha`, backup path parsed from the
  remote `BACKUP=` marker, elapsed ms, `sha_to` left empty); `POST /router/restart`
  via `logApplyWrap` (changed=false, ms); and `applyPublicBaseToRouter` for
  `POST /public/rules/apply` via `logApply` directly (`sha_from` = digest of the
  config as read, `sha_to` = digest of the rewritten config, `ms=0`).
- `vps_version.go` calls `logVpsUpdate` from manual upgrade/rollback and from
  auto-update sweeps, recording trigger, version transition, status, message,
  truncated log and elapsed seconds.

`GET /db/info` is the operator's audit window: `dbStats()` returns the db file
path, row counts for all six tables, and `lastPublish`/`lastApply` via
`COALESCE(MAX(ts),'')` (a failed probe just leaves an empty string); the handler
adds `publishes = recentPublishes(5)` (newest first by id, empty list on
failure) and maps a `dbStats` error to 500. It has no per-endpoint key check but
is not in `loginGate`'s public path list, so browsers need a session and scripts
pass `X-Vault-Key`. No `/db/info` call site exists in the current console source
(its periodic check is `/share/health`); the endpoint is primarily used by
operators/check scripts, and the `backup` column is the forensic anchor for
manual rollback.

## Legacy migration

`migrateFromFiles` runs once at the end of the first successful `db()` open and
imports each legacy file only when its target is empty: `share.json` becomes
the `kv.shareConfig` value only if that key is absent, and `routers.json` is
loaded into `routers` only if the table is empty. It must use the `kvSetRaw`/
`routersToDBRaw` variants because the normal helpers would re-enter `db()`
inside `sync.Once` and deadlock. Failure is warn-and-continue, and the legacy
files are never deleted — afterwards they serve only as migration sources and
path echoes in `/health` and the credentials list.

## Tests

`db_perm_test.go` is the one SQLite-layer regression test: it locks down the
0600/0700 invariant described above. The rest of `go test` covers pure functions
(`parseRules`, `safeJoin`, whitelists, `cleanLine`/`trunc`,
`normalizePublicBase`, `rewriteRuleSetURLs`, `keepStoredPasswords`, remote-script
markers) plus KV-backed tests that inject a temp DB hook. Deployment is checked
operationally: `scripts/deploy_service.sh` asserts `/health` returns 200 after a
deploy, and `/db/info` is the live check that tables exist, counters move and
trail rows accrue.

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the kv config's consumer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — publish_log producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — apply_log producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — kv hot swap.
- [Remote VPS Management](remote-vps.md) — vps/vps_update_log producer and the single-source projection rule.
