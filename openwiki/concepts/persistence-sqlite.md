---
type: persistence
title: SQLite Persistence
description: The vault-edit service's single-file SQLite backend in service/db.go — the kv/routers/publish_log/apply_log schema with each table's owner and consumers, the pure-Go modernc.org/sqlite driver with WAL and one serialized connection, the warn-and-continue one-time migration from legacy share.json/routers.json, and the GET /db/info audit trail.
tags: [persistence, sqlite, vault-edit, db, audit-log, migration, wal, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# SQLite Persistence

`vault-edit` keeps **all durable state in one SQLite file**: the rule-set storage
configuration, the routers' SSH credentials, and two append-only audit trails
(publishes and config applies). The backend lives entirely in `service/db.go` and
is a deliberately thin layer — four tables, raw SQL, no ORM, no background jobs —
that every other module reaches through a handful of helpers (`kvGet`/`kvSet`,
`routersFromDB`/`routersToDB`/`routerDeleteDB`, `logPublish`/`logApply`,
`dbStats`/`recentPublishes`, `dbHealthy`). Two design rules shape everything else
on this page:

1. **The database is an enhancement, not a dependency.** A publish, an apply, or
   a restart never fails because SQLite is down; only the trail row is lost.
2. **One process, one connection, one file.** SQLite's single-writer model is
   embraced rather than worked around: the pool is capped at one connection and
   every statement is serialized.

## Why SQLite, and why this driver

Two operational choices define the backend:

- **Pure-Go driver, no CGO.** `service/db.go` imports only `modernc.org/sqlite`
  (a SQLite transpiled to Go, pinned at v1.62.0 in `service/go.mod`). Because
  nothing links against C, the binary builds with `CGO_ENABLED=0` — which is
  exactly how it ships: `scripts/deploy_service.sh` cross-compiles
  `linux/amd64` on the dev machine, and the `service` stage of the `Dockerfile`
  builds the same way inside the image. A CGO-based driver would have broken
  both pipelines (cross-compiling with CGO needs a C cross-toolchain).
- **One file, one writer.** Writes happen only on request paths — saving the
  storage config, updating credentials, appending trail rows. Volumes are tiny
  and the admin host is the only writer, so a heavyweight database would buy
  nothing.

## File location and permissions

`dbFile()` resolves the path from `DB_FILE`, defaulting to
`/etc/vault-edit/sbm.db` on the bare-metal admin host (the same `/etc/vault-edit`
directory that also holds `vault-edit.env` and `login.json`). The container image
overrides the default to `/var/lib/vault-edit/sbm.db` via its `DB_FILE` env, which
sits on the `/var/lib/vault-edit` volume so state survives image upgrades
(`docker-compose.yml` mounts it as the named volume `vault-data`).

After the schema is applied, `db()` chmods the file to `0600`. That mode is the
**security boundary** for the whole database: the `routers` table stores SSH
passwords in plaintext, and the `kv` row for the storage config may contain SMB
or SFTP passwords. Nothing but the service process is meant to read the file,
and no API ever echoes those secrets back (see
[Auth, Secrets and CORS Model](auth-and-cors.md)).

## Opening the database: `db()`

`db()` is the only place that touches `sql.Open`. It runs at most once per
process behind a `sync.Once`:

1. `os.MkdirAll` the parent directory (`0755`).
2. Open the DSN with three pragmas baked into the connection string:
   `busy_timeout(5000)` (wait up to 5 s instead of failing on a locked file),
   `journal_mode(WAL)` (writers don't block the readers that back
   `/db/info`), and `foreign_keys(1)`.
3. `conn.SetMaxOpenConns(1)` — the single-writer discipline. Every read and
   write in the process queues through one connection, so SQLite never sees
   concurrent write transactions and `SQLITE_BUSY` storms are impossible.
4. Execute `schemaSQL` — an idempotent `CREATE TABLE IF NOT EXISTS` script, so
   an existing database is simply verified, never rebuilt.
5. `os.Chmod(path, 0600)`.
6. Run `migrateFromFiles` (the one-time JSON import). Its failure is **logged
   and ignored** — the service continues on the database alone.

The `sync.Once` also **latches failure**: if the open or the schema execution
fails, `dbErr` is stored and every later caller gets the same `(nil, err)`
result without retrying. There is no reconnect loop; recovery means restarting
the service. `main()` calls `dbHealthy()` (open + `SELECT 1`) as its first
database touchpoint and merely logs a warning on failure — a missing
`VAULT_KEY` is the only condition that exits the process, consistent with the
service-wide "run degraded, expose the problem" philosophy documented in
[Go Service (vault-edit) Module Map](../architecture/service-modules.md).

## Schema: four tables

`schemaSQL` defines exactly four tables plus two indexes. All timestamps are
RFC3339 text produced by `nowStr()`; `updated_at`/`ts` are written on every
insert or upsert.

| Table | Columns | Role |
|---|---|---|
| `kv` | `key` PK, `value`, `updated_at` | generic string key-value store; today the single key `shareConfig` holds the whole storage config JSON |
| `routers` | `host` PK, `name`, `user` (default `root`), `password`, `port` (default `22`), `updated_at` | one row per managed router's SSH credential |
| `publish_log` | `id` autoincrement, `bucket`, `json_bytes`, `srs_bytes`, `sha256`, `actor` (default `''`), `ts` | one row per successful `POST /publish` |
| `apply_log` | `id` autoincrement, `host`, `changed` (0/1 int — SQLite has no bool), `sha_from`, `sha_to`, `backup`, `ms`, `actor` (default `''`), `ts` | one row per config apply or sing-box restart |

`idx_publish_ts` and `idx_apply_ts` index the `ts` columns, which is what
`dbStats`' `MAX(ts)` probes read.

## Who owns and reads each table

```mermaid
erDiagram
    KV {
        TEXT key PK
        TEXT value
        TEXT updated_at
    }
    ROUTERS {
        TEXT host PK
        TEXT user
        TEXT password
        INTEGER port
    }
    PUBLISH_LOG {
        INTEGER id PK
        TEXT bucket
        INTEGER json_bytes
        INTEGER srs_bytes
        TEXT sha256
        TEXT ts
    }
    APPLY_LOG {
        INTEGER id PK
        TEXT host
        INTEGER changed
        TEXT sha_from
        TEXT backup
        INTEGER ms
        TEXT ts
    }
    SHARECFG ||--o{ KV : "sharecfg.go saves and loads shareConfig"
    CRED_API ||--o{ ROUTERS : "router_store.go manages SSH credentials"
    PUBLISH ||--o{ PUBLISH_LOG : "publish.go appends one row per publish"
    ROUTER_HTTP ||--o{ APPLY_LOG : "router_http.go logs apply and restart"
    PUBLIC_RULES ||--o{ APPLY_LOG : "public_rules.go logs URL rewrites"
    DB_INFO ||--o{ PUBLISH_LOG : "db info reads the 5 most recent rows"
    DB_INFO ||--o{ APPLY_LOG : "db info reads lastApply"
```

*Producers and consumers of the four tables: `kv` and `routers` are
read-modify-write state owned by one module each, the two log tables are
append-only trails fed by the write channels, and `GET /db/info` is the only
reader of the logs.*

### `kv` — storage configuration (owner: `sharecfg.go`)

`kv` is a generic key-value table reserved by convention: adding a future
setting means a new key, not a new file (the `docs/architecture.md` table note
says exactly that). Today it holds one key, `shareConfig`:

- **Read path.** `loadShareConfig()` calls `kvGet("shareConfig")` at startup
  (`main.go`: `applyShareConfig(loadShareConfig())`), unmarshals the JSON into a
  `ShareConfig`, normalizes it, and hot-installs the global `ShareFS`. If the
  key is missing or the database is unavailable, `kvGet` returns
  `("", false)` and the config is **built from environment defaults**
  (`defaultShareConfig()`: `SHARE_MODE`, `SMB_ADDR`, `SFTP_ADDR`,
  `PUBLIC_BASE`, …) — so an env-only legacy deployment keeps working with no
  database row at all.
- **Write path.** `POST /share/config` validates, applies
  `keepStoredPasswords` (blank password fields mean "keep the stored one" —
  the page never echoes passwords, so the round-trip must not clobber them),
  then `saveShareConfig()` upserts the JSON via `kvSet`
  (`INSERT … ON CONFLICT(key) DO UPDATE`). Only after the write succeeds does
  `applyShareConfig` atomically swap the live `ShareFS` and hot-restart the
  read-only file listener.
- Consumers downstream of the config include `/share/health`, `/share/probe`,
  `POST /share/import` (which copies buckets into `Local.Dir` before a switch
  to `local` mode), the public-rules rewriter (`PublicBase` is the default
  rewrite target), and the read-only file port (`FilesListen`).
  `publicMasked` even reports the database path itself as `file` in the
  masked config echo.

### `routers` — SSH credentials (owner: `router_store.go`)

The `routers` table replaced the legacy `routers.json` as the **authoritative
credential store**. `routerCred` (`name`, `user`, `password`, `port`) maps
one-to-one onto a row keyed by `host`.

- **Management API.** `GET/POST/DELETE /router/credentials` go through
  `routersFromDB` / `routersToDB` / `routerDeleteDB`. Reads default an empty
  `user` to `root` and `port 0` to `22`; writes are a **single transaction**
  that upserts the whole map row by row (`routersToDBRaw`); deletes are plain
  `DELETE`s and therefore idempotent. The list endpoint returns only
  `host`/`name`/`user`/`port` plus a `configured` flag (`password != ""`) —
  passwords are never echoed.
- **Gate on writes.** `POST /router/credentials` refuses any `host` outside the
  `ROUTER_HOSTS` whitelist (default `192.168.31.32,172.16.8.1`), so the admin
  host can never be turned into an arbitrary SSH jump box.
- **Consumers.** Every `/router/*` operation and the public-rules rewriter
  resolve credentials through `pickRouter(host)`, which loads the whole table
  via `loadRouters()` and fails with the literal keyword `未配置路由凭据`
  when the database is unreachable or the host has no row — that exact string
  is the frontend's connect-gate trigger and must not be reworded.
  `routerAuth` with an empty host (credential list, share config) additionally
  probes each stored router's clash secret, and
  `POST /public/rules/apply` iterates all stored routers by default.

### `publish_log` — the publish trail (writer: `publish.go`)

`handlePublish` appends exactly one row **after** both files are safely on the
share (the compile-then-pair-write pipeline is documented in
[Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md)):
bucket name, `json_bytes`, `srs_bytes`, and `sha256` — which stores the
**16-hex-character prefix** of the compiled `.srs` digest (the same truncated
digest the response and log line carry). `logPublish` is best-effort: a dead
database or a failed insert only produces a log line and never fails the
publish. The table has an `actor` column, but no current writer populates it —
attribution is a schema reservation, not a feature yet.

### `apply_log` — the apply/restart trail (writers: `router_http.go`, `public_rules.go`)

Three flows write here, all best-effort in the same style. The columns are
filled unevenly by design — each writer records what it actually knows:

- **`POST /router/apply`** (via `logApplyWrap`): `changed`,
  `sha_from = expectSha` (the caller's optimistic-lock base), the backup path
  parsed out of the remote script's `BACKUP=` marker, and the wall-clock
  duration in `ms`. `sha_to` is left empty — the applied digest is carried in
  the response's `log` field (`candidate_sha=`) rather than the row.
- **`POST /router/restart`** (via `logApplyWrap`): a `changed=false` row with
  the restart duration and no digests — restarts are configuration-neutral but
  still worth a trail entry.
- **`POST /public/rules/apply`** (via `logApply` directly): `sha_from` = digest
  of the config as read, `sha_to` = digest of the rewritten config, `ms = 0`,
  no backup (the rewrite reuses the apply channel, whose own script produces
  the backup on the router).

`boolInt` converts the Go bool into SQLite's 0/1 integer. Like `publish_log`,
the `actor` column is reserved but currently always empty.

The end-to-end apply pipeline that feeds this table (check → backup → atomic
replace → restart → health → rollback) is documented in
[Workflow: Router Config Apply](../workflows/router-config-apply.md), and the
public-URL rewrite variant in
[Workflow: Storage Rewire (Public Rules)](../workflows/storage-rewire-public-rules.md).

## One-time migration from the legacy JSON files

`migrateFromFiles` runs once, at the end of the first successful `db()` open,
and imports each legacy file **only if its target is empty**:

- if `kv` has no `shareConfig` row, the legacy `share.json`
  (`SHARE_CONFIG`, default `/etc/vault-edit/share.json`) is read and stored
  verbatim as the `shareConfig` value;
- if `routers` is empty, the legacy `routers.json`
  (`ROUTERS_FILE`, default `/etc/vault-edit/routers.json`) is loaded via
  `loadRoutersFile()` (which applies the same `root`/`22` defaults) and upserted
  through the transactional raw writer.

After migration the database is the single source of truth. The legacy files are
**never deleted or rewritten** — they are kept deliberately so an operator can
roll back to a pre-SQLite binary. Their only remaining roles in the code are as
migration sources and as path echoes: `/health` reports `routersFile()` and the
credentials list returns `file: routersFile()` (and the masked storage config
echoes the db path as `file`).

Two details worth knowing before touching this code:

- The migration uses the `Raw` writer variants (`kvSetRaw`,
  `routersToDBRaw`) because they accept the connection as a parameter — calling
  the normal helpers from inside `db()`'s `sync.Once` would re-enter `db()` and
  deadlock.
- Failure is warn-and-continue: a migration error is logged
  (`旧文件迁移失败（忽略，继续用库）`) and the service starts anyway, on the
  assumption that an empty-but-valid database beats refusing to boot.

## The audit trail: `GET /db/info` and `/health`

`GET /db/info` is the audit window over the database and the **only reader of
the two log tables**. `dbStats()` returns the db file path, a row count for each
of the four tables, and `lastPublish`/`lastApply` (`COALESCE(MAX(ts),'')` of
each log table; a failed probe just leaves the empty string). The handler then
attaches `publishes` = `recentPublishes(5)` — the five newest
`publish_log` rows (`ORDER BY id DESC`), each with bucket, byte sizes, sha
prefix, and timestamp. It is read-only and secret-free and performs no
per-endpoint key check, but it is not in the login gate's public path list, so
browsers need a session and scripts pass `X-Vault-Key` — which is exactly how
`docs/deploy.md` shows it being curled:

```bash
curl -s -H "X-Vault-Key: $VAULT_KEY" localhost:9099/db/info
```

`docs/architecture.md` bills the endpoint as consumed by both the console page
and the health-check scripts; the current console source calls `/share/health`
and the `/router/*` endpoints but has no `/db/info` call site, so in practice it
is primarily the operator's curl window — and the only place
`apply_log` is visible at all.

`GET /health` surfaces database state through `dbHealthy()` (open + `SELECT 1`):
the response carries `db` (path), `dbOK`, and `dbError`, so a degraded database
is advertised rather than hidden. `apply_log`'s forensic value pairs with this:
each row pins down *what* changed (`sha_from`/`sha_to`), *how long* the restart
took (`ms`), and — most importantly — *where the backup lives* (`backup`), since
the router-side apply script saves `config.json.bak-<timestamp>-before-apply`
before touching the live config. After a bad apply or a rollback, that column
tells the operator exactly which file to restore.

## Failure semantics: degrade, expose, never block

| Situation | Behavior |
|---|---|
| DB cannot open (first call) | error latched by `sync.Once`; `main()` logs a warning and boots anyway; `/health` reports `dbOK=false`; `/db/info` returns 500 |
| `kvGet` miss or DB down | `("", false)` → storage config falls back to env defaults; the gear page still works, changes just are not persisted |
| credential reads fail | `loadRouters` error surfaces as `pickRouter`'s `未配置路由凭据` 400 — the frontend prompts for credentials |
| `logPublish` / `logApply` fail | log line only; the publish/apply response is unaffected |
| migration fails | warn-and-continue; legacy files remain on disk for a manual retry |

The pattern is uniform: **anything that only records state is best-effort;
anything that gates writes (credentials) fails loudly.**

## Configuration and operations

- `DB_FILE` — database path (default `/etc/vault-edit/sbm.db`; container image
  sets `/var/lib/vault-edit/sbm.db`). The directory is created if missing.
- Backing up state means copying that one file (plus, if you still have them,
  the untouched legacy JSONs). Restoring onto an existing database is not
  merge-safe — the schema uses `CREATE TABLE IF NOT EXISTS`, so a restored file
  simply *is* the state.
- Adding a persisted setting: pick a new `kv` key and go through
  `kvGet`/`kvSet`; no schema change or new file is needed.
- The WAL journal means the on-disk state spans `sbm.db` plus transient
  `sbm.db-wal`/`sbm.db-shm` sidecars while the service runs; copy all three (or
  stop the service) for a consistent backup.

## Tests and verification

The unit-test suite (`go test ./...` in `service/`) covers pure functions only —
`parseRules`, `safeJoin`, the bucket/filename whitelists, `cleanLine`/`trunc`,
`normalizePublicBase`, `rewriteRuleSetURLs`, `keepStoredPasswords`, and the
remote-script markers — and never touches the SQLite layer, which would require
filesystem fixtures. Database behavior is therefore verified operationally:
`scripts/deploy_service.sh` asserts `/health` returns 200 after a deploy (its
body carries `dbOK`/`dbError`), and `/db/info` is the live check that tables
exist, counters move, and publishes are being trailed.

## Related pages

- [Go Service (vault-edit) Module Map](../architecture/service-modules.md) — where `db.go` sits among the modules and routes
- [Storage: ShareFS](storage-sharefs.md) — the backends configured by the `kv` table's `shareConfig`
- [Auth, Secrets and CORS Model](auth-and-cors.md) — why the 0600 file mode is the credential boundary
- [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md) — the flow that appends `publish_log` rows
- [Workflow: Router Config Apply](../workflows/router-config-apply.md) — the flow that appends `apply_log` rows
- [Workflow: Storage Rewire (Public Rules)](../workflows/storage-rewire-public-rules.md) — the third `apply_log` writer
- [System Overview and Topology](../architecture/overview.md) — the admin host where the database lives
