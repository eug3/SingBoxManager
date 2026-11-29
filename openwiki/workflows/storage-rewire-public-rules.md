---
type: workflow
title: Storage Rewire & Public Rules Flow
description: What happens when the NAS or rule entry point changes — probing and importing bucket files, hot-swapping ShareFS config, /share/health as the status-dot source, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [storage-rewire, share-health, public-rules, hot-swap, preview-apply]
---

# Storage Rewire & Public Rules Flow

When the NAS or the public rule entry point changes, two flows fire:
the **storage rewire** (SwapShareFS without restart) and the **public
rules rewrite** (point every router's remote rule-set URLs at the new
base).

## The rewire sequence (share-config.ts dialog)

```mermaid
flowchart TD
    GEAR["gear dialog share-config.ts"] --> PROBE["POST /share/probe test candidate without saving"]
    PROBE --> SAVE["POST /share/config persist to SQLite kv"]
    SAVE --> SWAP["applyShareConfig hot swap including files port restart"]
    SWAP --> IMPORT["optional POST /share/import copy buckets into local mode"]
```

*Test → save → hot-swap → optionally import: nothing touches routers
yet; the storage layer just points somewhere new.*

`/share/health` is the contract everyone trusts: its payload reports
the file channel (mode/files/sample size/ms) and the public URL
(status/bytes/ms). The console's top-bar status dot (30 s probe,
click-to-re-probe) and check.sh both consume it — **new storage code
must keep this accurate**, it's the only health surface the storage
layer has.

## Public rules rewrite (public_rules.go)

Routers carry ~24 `type=remote` rule_sets whose `url` embeds the public
base. The rewrite changes only those URLs — filenames preserved,
`local`/`inline` sets untouched, output normalized to 2-space indent.

- `GET /public/rules/preview?base=` — read-only: per-router affected
  counts + old→new samples.
- `POST /public/rules/apply {base, confirm:true}` — rewrites through
  the full backup → check → replace → restart → health → rollback
  channel ([Router Config Apply Flow](router-config-apply.md)),
  skipping restart when `changed=false`.

The UI flow: preview in the storage dialog → review counts → apply
(warns ~1 s outage) → rows land in `apply_log`.

## Failure coupling

If the new share is unreachable, `/publish` returns **503** and
`/share/health` goes red. Rollback means re-pointing the config back
(kv restore via the dialog) or restoring the prior entry — no router
state is touched by the rewire itself; only the rules rewrite reaches
routers.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap mechanics.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — where the config is persisted.
- [Router Config Apply Flow](router-config-apply.md) — the apply channel the rewrite reuses.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the health consumers.
