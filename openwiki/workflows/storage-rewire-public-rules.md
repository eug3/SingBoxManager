---
type: workflow
title: Storage Rewire & Public Rules Flow
description: What happens when the NAS/rule entry point changes — probing and importing bucket files, hot-swapping ShareFS config, /share/health as the status-dot source, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite]
---

# Storage Rewire & Public Rules Flow

## The rewire sequence

```mermaid
flowchart TD
    DLG["share-config dialog"] --> PRB["POST share probe - test candidate without saving"]
    PRB --> SAVE["POST share config - persist to SQLite kv and hot-swap ShareFS"]
    SAVE --> PORT["file listener restarts on the new filesListen"]
    SAVE --> IMP["optional POST share import - copy existing buckets into local mode"]
    SAVE --> PUB["next publish writes through the new channel"]
```

*Test → persist → hot swap (no service restart). If the new share
is unreachable, `/publish` returns 503 and `/share/health` goes red;
rollback = re-point the kv config back or restore the prior entry.*

## /share/health payload contract

File channel: mode/files/sample size/ms; public URL:
status/bytes/ms. The console top-bar status dot (30 s poll + manual
re-probe) and check.sh both consume it — **new storage code must
keep this accurate**. `/share/probe` reuses the same `probeShare`
function against a candidate config (test-without-save).

## public_rules.go — rewriting the rule URLs

Two routers' configs carry ~24 `type=remote` rule_set entries whose
`url` embeds the public entry point. When the entry changes:

- `GET /public/rules/preview?base=` — per-router affected counts +
  old→new samples, read-only;
- `POST /public/rules/apply {base, confirm:true}` — rewrites
  `route.rule_set[].url` through the same backup→check→replace→
  restart→rollback channel, **skipping restart when changed=false**;
  filenames keep the old URL's last segment (buckets don't move),
  local/inline sets are untouched.

Every apply lands in `apply_log` for forensics.

## Failure coupling

Storage mode and rules-rewrite share the health surface: a broken
file channel blocks publishing (503) but existing router pulls
continue from the NAS until their next fetch fails; the status dot
surfaces both channels distinctly (file vs public).

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap implementation.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the kv record.
- [Router Config Apply Flow](router-config-apply.md) — the rewrite's write channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload.
