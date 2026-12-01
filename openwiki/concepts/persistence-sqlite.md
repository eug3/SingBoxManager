---
type: concept
title: SQLite Persistence
description: The service's SQLite backend (db.go) — table schema (kv/routers/publish_log/apply_log/vps/vps_update_log), WAL/single-writer choices, the one-time migration from legacy share.json/routers.json, and what each table is consumed by.
tags: [sqlite, persistence, audit-trail, wal, migration]
---

# SQLite Persistence

## Schema (db.go)

| Table | Owner | Consumer |
|---|---|---|
| `kv` | sharecfg.go / pool.go / backends.go / client_icons.go / vps_version.go | hot-swap storage config (`shareConfig`), shared pool (`shared_pool_v2`), backend list (`ui_backends`), device icons (`client_icons_v1`), auto-update config (`vps_auto_update`); future settings need no new files |
| `routers` | router_store.go | SSH credentials (host/user/port/name); 0600, never echoed. `backends.go` keeps `name` in sync with console tab renames |
| `publish_log` | publish.go | every /publish: bucket, json/srs bytes, sha, ts — audit trail |
| `apply_log` | router_http.go | every apply/restart: host, changed, sha_from/to, backup, ms — rollback forensics |
| `vps` | vps.go | VPS ledger: credentials (password write-only, masked out), masque params, deploy state/log, generated client endpoint, per-host layout overrides (`bin_path/config_path/service_name`), arch/libc/installed_version, auto-update policy (`auto_update`, `update_channel`), last update status |
| `vps_update_log` | vps_version.go | one row per VPS upgrade/rollback/auto-update sweep: trigger, from/to version, status, message, log, secs — surfaced via `GET /vps/version/logs` |

Indexed columns: `publish_log(ts)`, `apply_log(ts)`,
`vps_update_log(ts)` and `vps_update_log(host, id DESC)`.

## Operational choices

- `modernc.org/sqlite` — no CGO, cross-compilable.
- DB file `/etc/vault-edit/sbm.db` (0600, WAL; `DB_FILE` overrides).
  Directory is **0700** and sidecars (`-wal`/`-shm`) re-chmodded
  0600 — the original 0755-dir bug left `sbm.db-wal` world-readable
  with plaintext SSH passwords (regression-tested in
  db_perm_test.go).
- `SetMaxOpenConns(1)` — single writer, serialized; lazy
  `sync.Once` open; busy_timeout 5000.
- Migration failure is **warn-and-continue**; old `share.json` /
  `routers.json` are imported once when the corresponding tables are
  empty, then only the DB is authoritative (old files kept for
  rollback).
- Tests can swap the kv layer via injection hooks
  (`poolKVGet/poolKVSet`, `clientIconsKVGet/...`) pointed at an
  isolated temp DB — production code always uses the db.go globals.

## Audit-trail role

`GET /db/info` exposes table row counts + last publish/apply
timestamps + the 5 most recent publishes — consumed by the console
and check scripts. `apply_log`'s `backup` column (extracted from
`BACKUP=` markers) is what makes manual rollback forensics possible.
`vps_update_log` gives the same forensics for remote VPS upgrades,
including automatic sweeps (trigger distinguishes `manual` from
scheduled runs).

Log writes are best-effort: a DB outage never breaks publishing or
applying — it only loses the audit row (logged).

## Related pages

- [Rule Storage (ShareFS)](storage-sharefs.md) — the kv config's consumer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — publish_log producer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — apply_log producer.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — kv hot swap.
- [Remote VPS Management](remote-vps.md) — vps/vps_update_log producer.
