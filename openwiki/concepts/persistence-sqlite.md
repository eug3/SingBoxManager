---
type: concept
title: SQLite Persistence
description: The service's SQLite backend (db.go) — table schema (kv, routers, publish_log, apply_log, vps), WAL single-writer choices, the one-time migration from legacy share.json and routers.json, and what each table is consumed by.
tags: [sqlite, persistence, audit-log, migration, single-writer]
---

# SQLite Persistence

`db.go` consolidates all state into `/etc/vault-edit/sbm.db` (0600,
WAL) using **modernc.org/sqlite** (no CGO → trivially
cross-compilable), opened lazily via `sync.Once` with
`SetMaxOpenConns(1)` (single-writer serialization — the simple correct
choice). Migration failure is warn-and-continue; only `VAULT_KEY`
absence is fatal at startup.

```mermaid
erDiagram
    kv ||--o| sharecfg : shareConfig
    routers ||--o{ router_ssh : credentials
    publish_log }o--|| publish : records
    apply_log }o--|| router-apply : records
    vps ||--o{ vps-deploy : ledger
```

*Each table is owned by one flow; writers are best-effort — a failed
log write never aborts the operation it records.*

| Table | Owner / writer | Consumed by |
|---|---|---|
| `kv(key,value,updated_at)` | sharecfg.go hot swap | applyShareConfig at boot; env defaults when empty |
| `routers(host,name,user,password,port)` | router_store.go | SSH orchestration; never echoed |
| `publish_log(bucket,json_bytes,srs_bytes,sha256,ts)` | publish.go on every /publish | `/db/info` recent publishes |
| `apply_log(host,changed,sha_from,sha_to,backup,ms,ts)` | router_http.go | rollback forensics; /db/info stats |
| `vps(...)` (vps.go, own schema SQL) | VPS ledger + masque deployments | vps-pane; password write-only, masked on read |

**One-time migration**: empty `kv.shareConfig` → import legacy
`share.json`; empty `routers` → import `routers.json`. Old files are
kept for rollback, never read again afterwards.

**Permission hardening** (db_perm_test.go encodes it): directory 0700
before file creation so `-wal`/`-shm` sidecars inherit it — an earlier
version chmod'd only the main db, leaving the WAL 0644 and readable by
any local user (real incident).

**Audit trail**: `GET /db/info` exposes table row counts + last 5
publishes; check scripts and console use it to eyeball health without
reading the db directly.

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the kv-stored config's consumer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the apply_log writer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the publish_log writer.
- [Auth, Secrets & CORS Model](auth-and-cors.md) — why credential files are 0600.
