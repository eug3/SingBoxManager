---
type: concept
title: SQLite Persistence
description: The service's single-file SQLite backend (db.go) — its six-table schema, WAL/single-writer and 0600/0700 choices, one-time migration from legacy share.json/routers.json, the kv/routers/publish_log/apply_log/vps/vps_update_log consumers, and its audit-trail endpoints.
tags: [sqlite, persistence, audit-trail, wal, migration]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-b79fbbd921df689b4bbdc82f
    resource: repo://docker-compose.yml
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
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
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# SQLite Persistence

All durable state for the vault-edit service lives in one SQLite database managed
by `service/db.go`. It replaces the older scheme of scattered JSON files:
runtime storage config, router SSH credentials, the VPS ledger, and the
publish/apply/upgrade audit trails all go into the same file. The design is a
lazy, process-wide singleton that deliberately embraces SQLite's single-writer
model and treats every audit write as best-effort.

## The database file and driver

- The path comes from `DB_FILE`, defaulting to `/etc/vault-edit/sbm.db` on the
  bare-metal admin host. The container image overrides it to
  `/var/lib/vault-edit/sbm.db`, on the persistent `vault-data` volume. The path
  is exposed (never a value) by `/health` and `/db/info` and the config/list
  endpoints.
- The driver is pure-Go `modernc.org/sqlite`, so the service needs no CGO. This
  is what lets `scripts/deploy_service.sh` cross-compile `linux/amd64` with
  `CGO_ENABLED=0` and the Dockerfile `service` build stage do the same; a
  CGO-based driver would break both release pipelines.
- **Confidentiality.** The database stores plaintext router SSH passwords
  (`routers`) and potentially SMB/SFTP passwords (`kv.shareConfig`) and VPS SSH
  passwords (`vps`). `db()` creates the parent directory `0700`, creates the
  main file `0600` before SQLite opens it (so WAL/SHM sidecars inherit tight
  permissions), and re-chmods `sbm.db`, `sbm.db-wal`, and `sbm.db-shm` to `0600`
  after schema setup. The original 0755-directory bug left `sbm.db-wal` at
  0644, readable by any local user; `TestDbFilesArePrivate` in
  `db_perm_test.go` starts with a loose umask and asserts directory 0700 plus
  all three files 0600. No API echoes these secrets: the credentials list
  sends only a `configured` flag, share config is masked to a `passSet` flag,
  and VPS records are masked before output.

## Opening, schema, and invariants

`db()` is a lazy `sync.Once` singleton. On its single invocation it:

1. Creates/tightens the directory and main file permissions as above.
2. Opens the DSN with pragmas `busy_timeout(5000)`, `journal_mode(WAL)`, and
   `foreign_keys(1)`, then calls `SetMaxOpenConns(1)` so all statements
   serialize on one connection — SQLite's single-writer model, no lock
   contention.
3. Executes the idempotent `schemaSQL` and then `migrateVpsSchema`, which adds
   any missing `vps` columns to an existing production database via `PRAGMA
   table_info` + `ALTER TABLE` (it must close the read rows first because only
   one connection is available). Adding `ssh_verified` backfills it for
   already-managed/deployed VPS rows that had saved a password.
4. Re-chmods the three files, publishes `dbConn`, and finally runs
   `migrateFromFiles`.

Open/schema/migration-of-columns failures are latched in `dbErr` and never
retried — every later call receives the same result. A failure of
`migrateFromFiles` is only logged and ignored, so the service keeps running on
the database alone.

`schemaSQL` defines exactly six tables plus four indexes:

```mermaid
erDiagram
    KV {
        text key PK
        text value
        text updated_at
    }
    ROUTERS {
        text host PK
        text name
        text user
        text password
        int port
        text updated_at
    }
    VPS {
        text host PK
        text password
        text state
        text installed_version
        int auto_update
        text update_channel
    }
    PUBLISH_LOG {
        int id PK
        text bucket
        int json_bytes
        int srs_bytes
        text sha256
        text actor
        text ts
    }
    APPLY_LOG {
        int id PK
        text host
        int changed
        text sha_from
        text sha_to
        text backup
        int ms
        text actor
        text ts
    }
    VPS_UPDATE_LOG {
        int id PK
        text host
        text trigger
        text from_version
        text to_version
        text status
        text secs
        text ts
    }
```

*Entity relationships are conceptual only: these tables are independent rows;
the schema declares no foreign keys between them.*

The `vps` table also carries the masque parameters (sni, listen_port, addr_pool,
cert mode/paths, node_json), deploy state/log/timestamps, per-host layout
overrides (`bin_path`, `config_path`, `service_name`), arch/libc, `has_backup`,
`last_check_at`/`last_update_at`, `last_update_status`/`last_update_msg`, and
`ssh_verified`; `vpsSelectCols` enumerates the full set. Indexes exist on
`publish_log(ts)`, `apply_log(ts)`, `vps_update_log(ts)`, and
`vps_update_log(host, id DESC)`. Timestamps are RFC3339 text from `nowStr()`;
booleans are stored as 0/1 integers because SQLite has no bool (`boolInt`); and
the `actor` columns of the two log tables are reserved defaults that no current
writer populates.

## Table consumers

- **`kv(key, value, updated_at)`** is a general settings bag written through
  `kvSet`'s `INSERT … ON CONFLICT(key) DO UPDATE` upsert. Today it holds
  `shareConfig` (storage backend config, owned by `sharecfg.go`),
  `shared_pool_v2` (`pool.go`), `ui_backends` (`backends.go`),
  `client_icons_v1` (`client_icons.go`), and `vps_auto_update` (the global
  auto-update config in `vps_version.go`). New settings need no new file or
  column. `pool.go` and `client_icons.go` expose `poolKVGet/poolKVSet` and
  `clientIconsKVGet/clientIconsKVSet` injection hooks so tests can point them
  at an isolated temp database; production code uses the db.go globals.
- **`routers(host, name, user, password, port, updated_at)`** is the
  authoritative SSH credential store, owned by `router_store.go`.
  `GET|POST|DELETE /router/credentials` map to `routersFromDB`,
  `routerUpsertDB`, and `routerDeleteDB`; `routersToDB`/`routersToDBRaw` upsert
  a whole map inside one transaction. Reads default an empty user to `root`
  and port 0 to 22, deletes are idempotent, and the list returns only
  host/name/user/port plus `configured`. POST refuses hosts outside the
  `ROUTER_HOSTS` whitelist, so the service cannot become an arbitrary SSH jump
  box. `backends.go` keeps `name` in sync with console tab renames via
  `routerUpdateNameDB`. `pickRouter()` resolves credentials for the `/router/*`
  operations and the public-rules rewriter; when the host has no row its error
  embeds the literal keyword `未配置路由凭据`, which is the frontend
  connect-gate trigger and is asserted by `TestPickRouterMissingFile`, so the
  wording must not change.
- **`publish_log(id, bucket, json_bytes, srs_bytes, sha256, actor, ts)`** is
  produced by `publish.go`: `handlePublish` appends exactly one row via
  `logPublish` only after both `.json` and `.srs` are written to the share,
  recording both byte sizes and the 16-hex-character sha256 prefix of the
  compiled `.srs` — the same truncated digest returned in the HTTP response.
- **`apply_log(id, host, changed, sha_from, sha_to, backup, ms, actor, ts)`**
  is produced by `logApply`/`logApplyWrap`. `logApplyWrap` extracts the
  `BACKUP=` marker from the remote script output for the `backup` column.
  Current writers: `POST /router/apply` (changed, `sha_from` = expectSha,
  `sha_to` = digest of the submitted config, backup path, duration ms);
  `POST /router/restart` (a `changed=false` row with ms); and
  `POST /public/rules/apply` in `public_rules.go` (via `logApplyWrap`,
  `sha_from` = digest of the config as read, `sha_to` = digest of the rewritten
  config, duration ms).
- **`vps(host, …)`** is the VPS ledger, owned by `vps.go`/`vps_version.go`:
  `loadVpsList`/`getVps` read, `saveVps` upserts, `deleteVps` removes only the
  ledger row (never the remote). Passwords stay in memory for deployments and
  are masked before any response. It is the source of truth projected into the
  shared pool by `pool.go`.
- **`vps_update_log(id, host, trigger, from_version, to_version, status,
  message, log, secs, ts)`** records one row per VPS upgrade, rollback, or
  auto-update sweep via `logVpsUpdate` (default trigger `manual`, `log`
  truncated to 4000 characters). It is read by `recentVpsUpdates` and surfaced
  through `GET /vps/version/logs`, which is the only reader of this table.

All three log writers — `logPublish`, `logApply`, and `logVpsUpdate` — are
best-effort: a database outage or failed INSERT is only logged and never fails
the publish, apply, or upgrade. Only the audit row is lost.

## One-time legacy migration

`migrateFromFiles` runs at the end of the first successful `db()` open. It
imports each legacy file only when its target is empty: `share.json` becomes
the `kv` `shareConfig` value only if that key is absent, and `routers.json` is
loaded into `routers` only if the table is empty. It must use the
`kvSetRaw`/`routersToDBRaw` writer variants, which take an explicit connection,
because calling the normal helpers would re-enter `db()` inside `sync.Once`
and deadlock. Failure is warn-and-continue. The legacy files are never deleted;
afterwards they serve only as migration sources and as path echoes in
`/health` and the credentials list. The database is authoritative from then on.

## Observability and operations

- `main()` probes the database as its first database touchpoint with
  `dbHealthy()` (`db()` open plus `SELECT 1`), logging a warning and continuing
  on failure — a missing `VAULT_KEY` is the only fatal startup condition.
  `GET /health` exposes the db path plus `dbOK`/`dbError`, so a degraded
  database is advertised rather than hidden.
- `GET /db/info` is the audit window: `dbStats()` returns the file path, a row
  count for each of the six tables, and `lastPublish`/`lastApply`
  (`COALESCE(MAX(ts),'')`, an empty string on probe failure); the handler adds
  `publishes = recentPublishes(5)` (newest first by `id`, empty on failure) and
  maps a `dbStats` error to 500. `recentPublishes` and the `vps_update_log`
  reader are separate from `/db/info`. The handler has no per-endpoint key
  check but is not in `loginPublic`, so browsers need a session and scripts
  pass `X-Vault-Key`. `docs/deploy.md` shows it being curled with the key; the
  console's periodic check is `/share/health`, so `/db/info` is primarily the
  operator's audit view. The `backup` column it exposes is the forensic anchor
  for manual rollback, recording the router-side config backup path created
  before replacement.
- **Tests.** `db_perm_test.go` exercises the real SQLite layer for the
  permission regression. Otherwise the Go tests focus on pure helpers
  (`parseRules`, `safeJoin`, whitelists, `cleanLine`/`trunc`,
  `normalizePublicBase`, `rewriteRuleSetURLs`, `keepStoredPasswords`,
  remote-script markers) plus injected-kv pool/icon tests; behavior of the log
  tables is verified operationally via `/health` and `/db/info`.
  `scripts/deploy_service.sh` asserts `/health` returns 200 after a deploy.

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the kv `shareConfig`'s consumer.
- [Shared Pool](shared-pool.md) — the `shared_pool_v2` kv key.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — `publish_log` producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — `apply_log` producer.
- [Publish Subscription Flow](../workflows/publish-subscription.md) — another share consumer.
- [Remote VPS Management](remote-vps.md) — `vps`/`vps_update_log` producer.
