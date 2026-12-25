---
type: concept
title: SQLite Persistence
description: The admin host's single SQLite state store (service/db.go) — its six tables and their owners, the five kv keys, the modernc no-CGO driver, file/sidecar permissions, the lazy open lifecycle and legacy JSON migration, and the /db/info audit window.
tags: [sqlite, persistence, audit-trail, wal, migration]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# SQLite Persistence

One SQLite file holds all durable state that is not a rule-set or
subscription artifact: storage configuration, router SSH credentials,
the VPS ledger, and three append-only audit trails. Its path comes from
`DB_FILE`, default `/etc/vault-edit/sbm.db` on the bare-metal admin
host; the container image overrides it to
`/var/lib/vault-edit/sbm.db` on the persistent `vault-data` volume.

The driver is `modernc.org/sqlite` (pure Go, no CGO). That is what lets
`scripts/deploy_service.sh` cross-compile `GOOS=linux GOARCH=amd64` with
`CGO_ENABLED=0` and lets the Dockerfile `service` stage build the same
way; a CGO-backed driver would break both release pipelines.

## Tables and owners

| Table | Owner | Contents / consumer |
|---|---|---|
| `kv` | sharecfg.go / pool.go / backends.go / client_icons.go / vps_version.go | JSON blobs keyed by name — see [kv keys](#kv-keys) below; new settings need no new file |
| `routers` | router_store.go | SSH credentials (host PK, name, user, password, port); `backends.go` keeps `name` in sync with console tab renames |
| `vps` | vps.go | VPS ledger: credentials (password write-only, masked on output), masque params, deploy state/log, generated client endpoint (`node_json`), per-host layout overrides, arch/libc/installed version, auto-update policy, last update status |
| `publish_log` | publish.go | one row per successful `/publish`: bucket, `.json`/`.srs` byte sizes, sha, ts |
| `apply_log` | router_http.go / public_rules.go | one row per config apply or sing-box restart: host, changed, sha_from/to, backup path, ms, ts |
| `vps_update_log` | vps_version.go | one row per VPS upgrade/rollback/auto-update step: trigger, from/to version, status, message, log, secs, ts — read by `GET /vps/version/logs` |

Indexes: `publish_log(ts)`, `apply_log(ts)`, `vps_update_log(ts)`,
`vps_update_log(host, id DESC)`.

Column conventions:

- All timestamps are RFC3339 text written by `nowStr()`.
- Booleans are stored as `0`/`1` integers (`boolInt`) — SQLite has no
  bool column type (`changed`, `has_backup`, `auto_update`,
  `ssh_verified`).
- `publish_log.actor` and `apply_log.actor` exist in the schema but no
  writer populates them today.
- The `vps` table is the only one that grows: `migrateVpsSchema` adds
  any missing column from `vpsExtraColumns` (layout overrides,
  arch/libc/installed_version, `has_backup`, `auto_update`,
  `update_channel`, last check/update fields, `ssh_verified`) via
  `PRAGMA table_info` + `ALTER TABLE ADD COLUMN`, and backfills
  `ssh_verified = 1` for rows that already have a password and look
  deployed or probed. It closes the `PRAGMA` rows before issuing
  `ALTER TABLE`, because `SetMaxOpenConns(1)` leaves no second
  connection to run it on.

## kv keys

The `kv` table is a generic key/value store (key PK, value, updated_at)
with a single writer helper pair: `kvGet` returns `("", false)` both for
a missing key and for an unusable database, so every caller falls back
to environment defaults or "not configured"; `kvSet` is an
`INSERT ... ON CONFLICT(key) DO UPDATE` upsert.

| Key | Owner | Value |
|---|---|---|
| `shareConfig` | sharecfg.go | serialized `ShareConfig` (mode `smb`/`sftp`/`local`, SMB/SFTP/local params, `publicBase`, `filesListen`, `sample`) — may contain SMB/SFTP passwords |
| `shared_pool_v2` | pool.go | `sharedPoolRecord` v2: shared node list + shared rule-group list |
| `ui_backends` | backends.go | array of `{name, api}` for the console's router tabs (never the clash secret) |
| `client_icons_v1` | client_icons.go | map of device id (lowercase MAC or IP) → `pc` / `phone` / `tablet` / `router`, capped at 2000 entries |
| `vps_auto_update` | vps_version.go | global auto-update scheduler config: `enabled`, `intervalHours` (defaults to 6 when unset, capped at 168), last/next run stamps |

`shared_pool_v2` deliberately does **not** contain copies of
managed-VPS nodes. `pool_vps.go` treats the `vps` ledger as the single
source for those nodes: `GET /pool` projects ledger rows into read-only
pool entries with id prefix `vps:` (`mergeVpsProjection`), and
`POST /pool` strips any `vps:` entry (`stripVpsProjection`) before
saving, so a projection can never be written back as a second copy.
Pool entries the user added by hand stay in the kv blob as before.

## routers: the authoritative SSH credential store

`routersFromDB` reads the whole table (defaulting an empty user to
`root` and port 0 to 22), `routerUpsertDB` upserts one host,
`routerDeleteDB` is an idempotent `DELETE`, and `routerUpdateNameDB`
touches only the display name. The full-map writer `routersToDBRaw` is
used only by the one-time legacy migration — per-host writes go through
`routerUpsertDB`.

`GET /router/credentials` returns host/name/user/port plus a
`configured` flag and never the password; `POST` refuses any host
outside the `ROUTER_HOSTS` whitelist so the service cannot become an
arbitrary SSH jump box; `DELETE` 404s when the host has no row. All
`/router/*` callers resolve credentials through `pickRouter`, whose
"未配置路由凭据" wording is the frontend's connect-gate trigger.

## Opening lifecycle and failure semantics

`db()` is a lazy `sync.Once` singleton. On the first call it:

1. creates the parent directory with mode `0700` and re-chmods it
   `0700` when it already exists;
2. tightens an existing database file to `0600`, or pre-creates it with
   `O_CREATE|O_EXCL` at `0600` so SQLite (and therefore its `-wal` /
   `-shm` sidecars) inherits that mode;
3. opens the DSN with pragmas `busy_timeout(5000)`,
   `journal_mode(WAL)`, `foreign_keys(1)`;
4. calls `SetMaxOpenConns(1)` — every statement serializes through one
   connection, which matches SQLite's single-writer model;
5. executes the idempotent `schemaSQL` (`CREATE TABLE/INDEX IF NOT
   EXISTS`);
6. runs `migrateVpsSchema`;
7. chmods the database file and both sidecars to `0600`;
8. runs `migrateFromFiles`.

Steps 1–6 are fatal to the open: any error is latched into `dbErr`, the
connection is closed, and because the work happens inside `sync.Once`
every later call returns the same failure — there is no retry.
`migrateFromFiles` is the exception: its failure is logged and ignored
so the service keeps running on the database alone.

`dbHealthy()` wraps the same path as `db()` plus `SELECT 1` and returns
`(false, message)` on any failure. `main()` probes it first (logging a
warning and continuing — a missing `VAULT_KEY` is the only fatal startup
condition), and `GET /health` re-probes it so `db`, `dbOK` and
`dbError` advertise a degraded database instead of hiding it.
`routersReady` and `shareReady`/`shareError` in the same response come
from `routersFromDB` and the share backend.

## Legacy JSON migration

`migrateFromFiles` runs once at the end of the first successful `db()`
open and imports each legacy file only when its target is empty:
`share.json` becomes the `kv` key `shareConfig` only if that key is
absent, and `routers.json` is loaded into `routers` only if the table
has no rows. It must use the raw writer variants (`kvSetRaw`,
`routersToDBRaw`) because the normal helpers call `db()`, which would
re-enter the `sync.Once` that is still running and deadlock.

The legacy files are never deleted. After migration they serve only as
a migration source and as path echoes in `/health` and the credentials
list; the database is authoritative.

## Log tables and audit trail

All log writers are best-effort: a database outage or a failed insert
only logs, it never fails the publish/apply/upgrade that produced the
row.

- **`publish_log`** — `handlePublish` appends exactly one row after both
  `bucket.json` and `bucket.srs` have been written to the share,
  recording the bucket, both byte sizes, and the 16-hex-character
  sha256 prefix of the compiled `.srs` (the same truncated digest the
  HTTP response carries).
- **`apply_log`** — three flows, all via `logApplyWrap`, which pulls the
  backup path out of a `BACKUP=` line in the remote script output
  before calling `logApply`:
  `POST /router/apply` (changed, `sha_from` = the request's
  `expectSha`, `sha_to` = digest of the submitted config, ms);
  `POST /router/restart` (a `changed=0` row with no shas and the
  restart duration); and `POST /public/rules/apply` (per host that
  actually changed: `sha_from` = digest of the config as read,
  `sha_to` = digest of the rewritten config, ms). The no-restart write
  channel `POST /router/config/write` does not write an apply row.
  The `backup` column (the router-side
  `config.json.bak-<timestamp>-before-apply` path) is what makes
  manual rollback forensics possible.
- **`vps_update_log`** — `logVpsUpdate` is called from every
  upgrade/rollback path in `vps_version.go`, with `trigger` set to
  `manual` (`POST /vps/version/upgrade`), `rollback`,
  `manual-sweep` (`POST /vps/autoupdate/run`) or `auto` (the
  `vpsAutoUpdateLoop` scheduler). The remote log is truncated to 4000
  characters before insert. `GET /vps/version/logs` reads it back
  through `recentVpsUpdates(host, limit)`, newest first by id, with the
  limit clamped to 50 when it is `<= 0` or `> 200`.

## GET /db/info

`dbStats()` is the audit window over the store: the database file path,
a row count for each of the six tables (any count failure makes the
whole call return an error), and `lastPublish` / `lastApply` from
`COALESCE(MAX(ts),'')` (a failed probe simply leaves the empty string).
The handler attaches `publishes = recentPublishes(5)` — newest first by
id, an empty list when the query fails — and maps a `dbStats` error to
HTTP 500.

The handler performs no per-endpoint key check, but `/db/info` is not
in `loginPublic` (only `/login`, `/health`, `/favicon.ico` and
`/logout` are), so the login gate requires a browser session or an
`X-Vault-Key` header. In practice it is the operator's audit window:
the console's periodic status check is `/share/health`, not this
endpoint.

## Permissions, health and tests

The database holds plaintext SSH credentials (routers and vps tables)
and possibly SMB/SFTP passwords (kv `shareConfig`), so the file, both
SQLite sidecars and the containing directory are all tightened on open.
The original 0755-directory bug left `sbm.db-wal` world-readable, which
`service/db_perm_test.go` now regression-tests: it starts from a
0755 directory and a 0644 file, forces sidecar creation with a write,
and asserts `0700` on the directory and `0600` on the database, `-wal`
and `-shm`.

Unit tests that need the kv layer avoid the process-global `dbOnce`
entirely: `pool_test.go` and `client_icons_test.go` open their own
temporary SQLite connection, run `schemaSQL` against it, and swap the
injection hooks (`poolKVGet`/`poolKVSet`, `clientIconsKVGet`/
`clientIconsKVSet`) for closures over that connection;
`backends_test.go` drives `kvSetRaw`/`routerUpsertDBRaw` on a temp
connection to verify the `ui_backends` → `routers.name` sync;
`vps_version_test.go` replays an 18-column legacy `vps` table through
`migrateVpsSchema` twice to check idempotency, column coverage and the
`ssh_verified` backfill. Production code always uses the `db.go`
globals.

There is no unit test for the `publish_log` / `apply_log` /
`vps_update_log` writers, so those are verified operationally:
`scripts/deploy_service.sh` asserts `/health` returns 200 after a
deploy, and `/db/info` is the live check that the tables exist,
counters move and trail rows accrue.

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the `shareConfig` kv value's consumer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — `publish_log` producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — `apply_log` producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — kv hot swap and the public-rules apply path.
- [Remote VPS Management](remote-vps.md) — `vps` / `vps_update_log` producer and the `vps_auto_update` scheduler.
- [Go Service Module Map](../architecture/service-modules.md) — where `db.go` sits in the service package.
- [Deployment & Release Units](../operations/deployment.md) — `DB_FILE` on bare metal vs. the container volume.
