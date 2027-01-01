---
type: concept
title: SQLite Persistence
description: The admin-host SQLite store behind vault-edit — its six tables and five kv keys, the lazy WAL single-writer open path, the 0700/0600 permission rule, the one-time legacy JSON import, the audit tables behind /db/info, and the projection invariant that keeps the VPS ledger as the only copy of managed nodes.
tags: [sqlite, persistence, audit-trail, wal, migration, invariants]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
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
  - id: openwiki-source-35d9ce065858a2846175a2e7
    resource: repo://service/ssh_console.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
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
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# SQLite Persistence

## What lives in the database (and what does not)

One SQLite file holds every **structured** piece of service state. Its path comes
from `DB_FILE` (default `/etc/vault-edit/sbm.db` on the bare-metal admin host; the
container image overrides it to `/var/lib/vault-edit/sbm.db` on the persistent
`vault-data` volume).

Not everything is in the database, and that boundary is deliberate:

- rule-set buckets and subscriptions live on the ShareFS backend
  ([Rule Storage (ShareFS)](storage-sharefs.md));
- the login password/session config lives in `/etc/vault-edit/login.json`
  (written 0600);
- downloaded sing-box packages live under `SINGBOX_CACHE`;
- `VAULT_KEY` lives only in the environment / `/etc/vault-edit.env`.

## Schema (`schemaSQL` in `service/db.go`)

| Table | Columns | Written by | Consumed by |
|---|---|---|---|
| `kv` | `key`, `value`, `updated_at` | the kv-backed feature stores below | same |
| `routers` | `host`, `name`, `user`, `password`, `port`, `updated_at` | `router_store.go`, `backends.go` (name only) | SSH credential lookup, credentials list |
| `publish_log` | `id`, `bucket`, `json_bytes`, `srs_bytes`, `sha256`, `actor`, `ts` | `publish.go` via `logPublish` | `/db/info` |
| `apply_log` | `id`, `host`, `changed`, `sha_from`, `sha_to`, `backup`, `ms`, `actor`, `ts` | `router_http.go`, `public_rules.go` via `logApplyWrap` | `/db/info` |
| `vps` | 32 columns: `host` PK, `name`, `user`, `password`, `port`, `sni`, `listen_port`, `addr_pool`, `cert_mode`, `cert_path`, `key_path`, `version`, `state`, `last_deploy_at`, `last_error`, `last_log`, `node_json`, `updated_at` + the 14 columns in `vpsExtraColumns` (`bin_path`, `config_path`, `service_name`, `arch`, `libc`, `installed_version`, `has_backup`, `auto_update`, `update_channel`, `last_check_at`, `last_update_at`, `last_update_status`, `last_update_msg`, `ssh_verified`) | `saveVps` (deploy, probe, client/inbound edits, version ops) | `/vps/list`, pool projection, SSH targets, auto-update loop |
| `vps_update_log` | `id`, `host`, `trigger`, `from_version`, `to_version`, `status`, `message`, `log`, `secs`, `ts` | `vps_version.go` via `logVpsUpdate` | `GET /vps/version/logs` |

Indexes: `publish_log(ts)`, `apply_log(ts)`, `vps_update_log(ts)` and
`vps_update_log(host, id DESC)`.

Storage conventions:

- all timestamps are RFC3339 text produced by `nowStr()` (`saveVps` falls back to
  `time.Now().UTC().Format(time.RFC3339)` when `UpdatedAt` is empty);
- SQLite has no boolean type, so `apply_log.changed` and the `vps` flags
  (`has_backup`, `auto_update`, `ssh_verified`) are 0/1 integers via `boolInt`, and
  are decoded back as `!= 0` in `scanVpsRow`;
- the `actor` columns in both log tables are reserved: no current writer populates
  them.

## The kv store and its keys

`kv` is a generic JSON-blob store: `kvGet` returns `("", false)` both for a missing
key and for an unusable database (callers treat both as "not configured"), and
`kvSet`/`kvSetRaw` do `INSERT ... ON CONFLICT(key) DO UPDATE`. Today exactly five
keys are used:

| Key | Owner | Semantics |
|---|---|---|
| `shareConfig` | `sharecfg.go` | hot-swappable storage config; startup `loadShareConfig()` reads it and `applyShareConfig` installs the `ShareFS`; a missing key or dead DB falls back to the env defaults from `defaultShareConfig()`, so env-only deployments keep working; `POST /share/config` runs `keepStoredPasswords` (blank password fields keep the stored value) before `saveShareConfig` |
| `ui_backends` | `backends.go` | console backend tabs (`name` + `api`, never the clash secret); `POST /backends` also mirrors each name into `routers.name` via `routerUpdateNameDB` |
| `shared_pool_v2` | `pool.go` | shared node pool + shared rule groups — **manual/built-in entries only**, managed nodes are projected from `vps` |
| `client_icons_v1` | `client_icons.go` | manual device-icon overrides (≤2000 entries, values `pc`/`phone`/`tablet`/`router`) |
| `vps_auto_update` | `vps_version.go` | global auto-update switch, interval (clamped 6–168 h), last run |

New settings should become a new kv key rather than a new file.

Test seam: `poolKVGet`/`poolKVSet` and `clientIconsKVGet`/`clientIconsKVSet`
default to `kvGet`/`kvSet` and are swapped in unit tests onto an isolated temp DB
seeded with `schemaSQL`, so tests never touch the process-wide `dbOnce` singleton.
`backends.go` calls `kvGet`/`kvSet` directly (no seam) and is covered through raw
`kvSetRaw`/`routerUpsertDBRaw` helpers in its test.

## Projection invariant: managed nodes are never copied into kv

`pool_vps.go` fixes a class of bug where managed node info existed twice — in
`vps.node_json` (written at deploy/probe) and as a copy inside the shared pool —
so editing one left the other stale, and subscriptions disagreed with what was
actually running on the server.

The rule:

- the `vps` ledger is the **only** storage for managed nodes;
- the shared pool is still the only read/dispatch entry point, but it no longer
  persists managed nodes: `GET /pool` calls `mergeVpsProjection`, which projects
  each ledger row that has a usable `node_json` (non-empty `tag` and `server`)
  into a read-only pool node with `id = "vps:<host>"`, `sourceApi = "vps:<host>"`,
  `vpsHost` set, and `kind = "endpoint"` for `masque*` types; the response reports
  how many entries were projected;
- **`vps:<host>` entries are never written back to kv.** `POST /pool` runs
  `stripVpsProjection(req.Nodes)` before `normalizeSharedPool`/`saveSharedPool`,
  because a projection is derived state — persisting it would recreate the second
  copy the design just removed. `mergeVpsProjection` also drops `vps:`-prefixed
  rows already sitting in kv from older data;
- legacy duplicates that predate the rule are discarded in favour of the ledger:
  same `host` + `tag`, or (for copies that lost the `vpsHost` field) same `tag` +
  same `server`;
- hand-added nodes — including other protocols on the same server — still live in
  the `shared_pool_v2` value and are untouched.

The same ledger is what `/vps/list`, the SSH target list and the auto-update loop
read, so the console pool, the generated subscription and the server's actual
config all derive from one row set.

## Open path: lazy singleton, WAL, one connection

`db()` is a lazy `sync.Once` singleton:

1. `os.MkdirAll(dir, 0700)` and an explicit `Chmod(dir, 0700)` (an already existing
   directory is tightened too);
2. the main file is chmodded 0600, or, if it does not exist yet, pre-created as an
   empty 0600 file so SQLite inherits that mode and its sidecars inherit it as
   well;
3. `sql.Open("sqlite", path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")`;
4. `SetMaxOpenConns(1)` — SQLite's single-writer model, every statement serializes
   through one connection;
5. `Exec(schemaSQL)` (idempotent `CREATE TABLE/INDEX IF NOT EXISTS`), then
   `migrateVpsSchema`;
6. main file plus `-wal` and `-shm` are chmodded 0600 (the sidecars only exist by
   now);
7. `migrateFromFiles` runs last; a failure is logged and ignored.

An open or schema error is latched in `dbErr` and **never retried** — every later
caller gets the same nil connection and error. A `migrateFromFiles` failure is
warn-and-continue, so the service keeps running on the database alone.

### Permissions

Directory 0700 and main file + both sidecars 0600, regression-tested by
`TestDbFilesArePrivate` in `service/db_perm_test.go`, which deliberately starts
from a 0755 directory and a 0644 file with a permissive umask. The reason is
plaintext secrets: SSH passwords in `routers` and `vps`, SMB/SFTP passwords inside
the kv `shareConfig` blob. SQLite's `-wal`/`-shm` files copy the mode in force when
they are created, so the earlier "0755 dir + chmod the main file only" shape left
`sbm.db-wal` world-readable with the last written passwords in it.

No API echoes those secrets: the credentials list returns only
`host`/`name`/`user`/`port`/`configured`, every VPS response passes through
`maskVps` (password becomes `••••••` and `hasPassword` is set), and
`GET /share/config` returns `publicMasked`.

## Health degradation

`main()`'s first database touchpoint is `dbHealthy()` (open + `SELECT 1`); a
failure logs a warning and the process continues — a missing `VAULT_KEY` is the
only fatal startup condition. `GET /health` re-probes every time and exposes `db`
(the path), `dbOK`, `dbError`, plus `routersReady`/`shareReady`, so a degraded
database is advertised rather than hidden.

## One-time import of the legacy JSON files

`migrateFromFiles` runs once at the end of the first successful `db()` open and
imports each legacy file only when its target is empty:

- `share.json` (`SHARE_CONFIG`) becomes the kv `shareConfig` value only when that
  key is absent;
- `routers.json` (`ROUTERS_FILE`) is loaded into `routers` only when the table is
  empty.

It must use the raw writer variants (`kvSetRaw`, `routersToDBRaw`) because the
normal helpers would re-enter `db()` from inside `sync.Once` and deadlock. Both
legacy files are left on disk: `share.json` is afterwards only a migration source,
while `routers.json` is additionally echoed as a path in `/health` (`routers`) and
in the credentials list (`file`) — the wording of the "no credentials configured"
error also points at that path.

## In-place schema migration for `vps`

`migrateVpsSchema` keeps existing production databases readable: it reads
`PRAGMA table_info(vps)` and issues `ALTER TABLE vps ADD COLUMN` for every entry of
`vpsExtraColumns` that is missing, so adding a field to `vpsRec` is a two-line
change (column in `schemaSQL` + entry in `vpsExtraColumns`) that upgrades old
databases on the next start. Two details matter:

- the `PRAGMA` cursor must be closed before any `ALTER TABLE`, because with
  `SetMaxOpenConns(1)` the connection would otherwise still be held;
- when `ssh_verified` is the column being added, existing rows with a saved
  password and evidence of prior work (`state = 'deployed'`, or a non-empty
  `last_check_at` / `arch` / `installed_version`) are backfilled to 1, so upgraded
  hosts are not suddenly displayed as unverified.

`TestMigrateVpsSchema` builds a legacy `vps` table, runs the migration twice
(idempotency), re-runs `schemaSQL` on top, and asserts all extra columns exist and
that the backfill only touched the row with a password.

## Audit trail

Log writes are best-effort everywhere: a database outage never breaks publishing
or applying, it only loses the audit row (logged).

- **`publish_log`** — `handlePublish` calls `logPublish` only after both
  `<bucket>.json` and `<bucket>.srs` are written, recording the bucket name, both
  byte sizes and the 16-hex-character `sha256` prefix of the compiled `.srs` (the
  same digest the HTTP response returns).
- **`apply_log`** — written through `logApplyWrap`, which parses a `BACKUP=` line
  out of the remote script output so the backup path is recorded for manual
  rollback forensics:
  - `POST /router/apply`: `changed`, `sha_from = expectSha`, `sha_to =
    sha256Hex(req.Config)`, `ms` = round-trip duration;
  - `POST /router/restart`: `changed = false`, empty digests, `ms`;
  - `POST /public/rules/apply` (via `applyPublicBaseToRouter`, and only when the
    rewrite actually changed something): `sha_from` = digest of the config as read,
    `sha_to` = digest of the rewritten config, real `ms`.
- **`vps_update_log`** — `logVpsUpdate` is called from the upgrade, rollback and
  scheduled auto-update paths in `vps_version.go`; the log text is truncated to
  4000 characters, `trigger` defaults to `manual`, and `GET /vps/version/logs`
  serves it via `recentVpsUpdates` (newest first, optional `host` filter, `limit`
  defaults to 50 and is clamped to ≤200).

`GET /db/info` is the audit window over the tables: `dbStats()` returns the file
path, a `COUNT(*)` per table (all six), and `lastPublish`/`lastApply`
(`COALESCE(MAX(ts),'')`, a failed probe just leaving the empty string); the handler
adds `publishes = recentPublishes(5)` (newest first by `id`, empty on failure) and
maps a `dbStats` error to 500. It is the only reader of `publish_log` and
`apply_log`. It performs no per-endpoint key check of its own, but it is not in
`loginPublic`, so browsers need a session and scripts must send `X-Vault-Key`.

## Tests and operational verification

- `service/db_perm_test.go` runs the real `db()` against a temp `DB_FILE` and
  asserts the 0700/0600 permission contract.
- `service/vps_version_test.go` (`TestMigrateVpsSchema`) covers the `ALTER TABLE`
  upgrade path and the `ssh_verified` backfill.
- `service/pool_test.go`, `service/client_icons_test.go` and
  `service/backends_test.go` open isolated temp databases, execute `schemaSQL` and
  drive the HTTP handlers with the kv injection hooks, so kv round-trips, the
  VPS-projection rules and the `routers.name` sync are covered without the global
  singleton. `service/pool_vps_test.go` covers the projection/dedup pure functions.
- `scripts/deploy_service.sh` asserts `GET /health` returns 200 after a restart and
  prints the body, which is the operational check that the database opened and the
  legacy import did not break startup.

## Related pages

- [Remote VPS Management](remote-vps.md) — the `vps` / `vps_update_log` producers.
- [Shared Node Pool](shared-node-pool.md) — the consumer of the projection rule.
- [Rule Storage (ShareFS)](storage-sharefs.md) — what the `shareConfig` kv key configures.
- [Service Modules](../architecture/service-modules.md) — where `db.go` sits in the service.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — `/health`, `/db/info` and the `apply_log` backup trail.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — `publish_log` producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — `apply_log` producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — kv hot swap and the public-rules `apply_log` row.
