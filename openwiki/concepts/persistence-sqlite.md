---
type: concept
title: SQLite Persistence
description: The service's SQLite backend (db.go) — table schema (kv/routers/publish_log/apply_log, plus the vps ledger), WAL/single-writer choices, the one-time migration from legacy share.json/routers.json, and what each table is consumed by.
tags: [sqlite, persistence, audit-log, wal, migration, single-writer]
---

# SQLite Persistence

`db.go` replaces scattered JSON files. Pure-Go driver
(`modernc.org/sqlite`, no CGO → cross-compilable). DB at
`/etc/vault-edit/sbm.db` (0600, WAL; `DB_FILE` overridable),
`MaxOpenConns(1)` — single writer, serialized, simplest correct mode.
Lazy `sync.Once` open; migration failure is warn-and-continue.

## Tables and their consumers

```mermaid
erDiagram
    kv ||--|| sharecfg : holds shareConfig JSON
    routers ||--|| router_ssh : credentials per host
    vps ||--|| vps_http : VPS ledger per host
    publish_log }o--|| publish : one row per publish
    apply_log }o--|| router_http : one row per apply or restart

    kv { TEXT key  TEXT value  TEXT updated_at }
    routers { TEXT host TEXT name TEXT user TEXT password INTEGER port }
    vps { TEXT host TEXT state TEXT node_json TEXT addr_pool }
    publish_log { TEXT bucket INTEGER json_bytes INTEGER srs_bytes TEXT sha256 }
    apply_log { TEXT host INTEGER changed TEXT sha_from TEXT sha_to TEXT backup INTEGER ms }
```

*Four core tables plus the vps ledger; publish_log and apply_log are the
audit trail for the two write channels.*

- **kv** — `shareConfig` (storage hot-swap state, sharecfg.go); future
  settings need no new files.
- **routers** — SSH credentials (router_store.go); password never echoed.
- **vps** — the remote VPS ledger (vps.go, own schema, ensured lazily):
  state/deploy log/masque-client endpoint JSON; passwords masked in list
  output.
- **publish_log** — every `/publish`: bucket, json/srs bytes, sha256,
  ts; surfaced by `GET /db/info` (row counts + last 5 publishes) and
  check scripts.
- **apply_log** — every apply/restart: host, changed, sha_from→sha_to,
  backup path, ms — the rollback-forensics record.

Audit writes are best-effort: DB trouble never breaks the main flow
(publish/apply succeed; only logging warns).

## The permission incident (encoded in tests)

The DB holds plaintext router/storage passwords; SQLite sidecars
(`-wal`/`-shm`) inherit the *original* file mode, so the early "chmod
only the main db" approach left `sbm.db-wal` at 0644 — readable by every
local user. Now: dir created/chmodded 0700, db pre-created 0600, all
three files chmodded after open. `db_perm_test.go` guards this.

## One-time migration

Empty tables + old files present → import `share.json` into kv and
`routers.json` into routers (once; old files kept for rollback, never
touched again). Thereafter the DB is authoritative.

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the kv-driven hot swap.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — apply_log producer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — publish_log producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — kv round-trip.
