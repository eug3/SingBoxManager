---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end publish flow — console/CLI → POST /publish → auth → whitelist → structure validation → local sing-box rule-set compile → atomic write to ShareFS → publish_log → routers pick up within 60s; plus failure semantics at each stage.
tags: [publish, rule-buckets, compile, zero-downtime, audit]
---

# Publish Rule Bucket Flow

```mermaid
sequenceDiagram
    participant ED as editor or publish.sh
    participant PU as publish.go
    participant FS as ShareFS NAS
    participant RT as routers sing-box
    ED->>PU: POST publish bucket content
    PU->>PU: auth then whitelist then parseRules
    PU->>PU: compile srs in temp dir
    PU->>FS: write json and srs pair
    PU->>PU: publish_log row
    RT->>FS: pull remote rule-set within 60s
```

*Auth → validate → compile → write → log → 60s pull. A failed
compile never lands on the NAS.*

## Stage-by-stage failure semantics

- **401** without `X-Vault-Key` unless the request is page-same-origin
  (Origin/Referer in `allowOrigins`) or already carries a login
  session — the login gate in front of everything accepts session
  cookies, so a logged-in editor never needs the clash key just to
  publish;
- **400** for bad body / bucket whitelist rejection / parseRules
  errors (per-index messages preserved for script debugging);
- **503** when the share is unreachable;
- **500** for compile or write failure. Compile runs in a temp dir
  first (2-minute timeout guard) — "编译失败不落 NAS"; the write is
  tmp+rename; a publish_log row lands only on success. The published
  `.json` is normalized server-side (version=1, 2-space indent,
  trailing newline).

## Request-shape compatibility

`content` may be an object or a JSON-encoded string (CLI
`publish.sh` sends the string form; `parseRules` unwraps it).

## Frontend pre-validation & the verification loop

`vault.service.ts validate()` mirrors the server's checks (version=1,
rules array, key whitelist, non-empty string arrays) for instant
feedback. After publishing: re-fetch confirm in the editor, watch
zashboard `rule=rule_set:<bucket>` hits, allow ≤60 s, run
`scripts/check.sh`. Remember: content-unchanged publishes are
no-ops on routers (hash-based), and NAS nginx caches handles ~1 min.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is, plus the search/dedup endpoints that read buckets back.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the write target.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the audit row.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the check loop.
