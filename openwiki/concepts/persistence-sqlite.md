---
type: concept
title: SQLite Persistence
description: The service's SQLite backend (db.go) — table schema (kv/routers/vps/publish_log/apply_log), WAL and single-writer choices, the one-time migration from legacy share.json/routers.json, and what each table is consumed by.
tags: [sqlite, persistence, wal, migration, audit-trail, modernc]
---

# SQLite Persistence

All service state lives in one database — `DB_FILE`, default
`/etc/vault-edit/sbm.db` — opened lazily via `sync.Once` by db.go using
**modernc.org/sqlite** (pure Go, no CGO, cross-compilable).

## Hardening (code encodes a real incident)

Directory `0700`, db + `-wal` + `-shm` all chmod `0600`. The comment
explains why: the WAL sidecar inherits permissions at creation time, and
an earlier version chmod'ed only the main db — live `sbm.db-wal` was
0644, world-readable, holding freshly-written SSH passwords. There's a
dedicated regression test (`db_perm_test.go`).

Operational choices: `journal_mode(WAL)`, `busy_timeout(5000)`,
`SetMaxOpenConns(1)` (single writer, serialized — simplest correct
model). Schema creation and migration failure are **warn-and-continue**:
the service runs degraded, exposed via `/health` `dbOK`.

## Tables and their owners

```mermaid
erDiagram
    kv ||--|| sharecfg : "shareConfig key"
    routers ||--|| router_ssh : "SSH credentials"
    vps ||--|| vps_http : "VPS ledger"
    publish_log ||--|| publish : "one row per publish"
    apply_log ||--|| router_apply : "one row per apply or restart"
```

*Writers are named by file; readers are /db/info, the console, and
check scripts.*

| Table | Written by | Consumed by |
|---|---|---|
| `kv` | sharecfg.go (hot swap of `shareConfig`) | storage config on boot |
| `routers` | router_store.go (`/router/credentials`) | every /router/* SSH op |
| `vps` | vps.go (`vpsSchemaSQL`, self-ensured) | /vps/* ledger + deploy |
| `publish_log` | publish.go (`logPublish`, best-effort) | `/db/info` recent publishes |
| `apply_log` | router ops (`logApplyWrap`, extracts `BACKUP=`) | rollback forensics |

## One-time migration

On first open with empty tables, `migrateFromFiles` imports legacy
`share.json` (→ kv) and `routers.json` (→ routers); old files are kept,
never deleted. Failure logs a warning and continues on the db.

## Audit-trail role

`GET /db/info` exposes table row counts + last-5 publishes (used by the
console and check scripts); `apply_log` rows carry host/changed/
sha_from/sha_to/backup/ms — the data behind rollback forensics. Both
log writes are deliberately best-effort: a db outage must never fail a
publish or apply.

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the kv consumer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the apply_log producer.
- [Auth, Secrets & CORS Model](auth-and-cors.md) — why the file permissions matter.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the publish_log producer.
