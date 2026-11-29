---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end publish flow — console/CLI to POST /publish, auth, whitelist, structure validation, local sing-box rule-set compile, atomic write to ShareFS, publish_log, routers pick up within 60s; plus failure semantics at each stage.
tags: [publish, compile, srs, atomic-write, rule-buckets, cli]
---

# Publish Rule Bucket Flow

The zero-outage write channel: bucket content changes flow from editor to
routers without touching any router process.

```mermaid
sequenceDiagram
    participant ED as rule-editor or publish.sh
    participant VE as vault-edit publish.go
    participant SB as local sing-box compiler
    participant FS as ShareFS NAS
    participant RT as routers sing-box

    ED->>VE: POST /publish bucket content
    VE->>VE: auth same-origin or X-Vault-Key
    VE->>VE: bucket whitelist and parseRules
    VE->>SB: rule-set compile temp dir 2min timeout
    SB-->>VE: srs bytes or compile failed
    VE->>FS: WriteFile json then srs tmp plus rename
    VE->>VE: publish_log row SQLite
    RT->>FS: remote rule-set pull within 60s
```

*Validate → compile off-NAS → write pair atomically → log → routers self-pull.*

## Stage-by-stage failure semantics

1. **Auth** — 401 without same-origin or `X-Vault-Key`. Page same-origin
   calls are accepted without a key (opening the page is the credential);
   scripts always send the key.
2. **Body/bucket** — 400 bad body, bucket-name whitelist reject
   (`bucketRe`), duplicate handled at create-time not publish-time.
3. **Structure** — `parseRules` errors are per-index
   (`rules[3]: unknown key "foo"`); accepts object or JSON-encoded-string
   content (the CLI sends the string form — compatibility shape).
4. **Share probe** — 503 when the share is unreachable (SMB really
   connects once).
5. **Compile** — in a temp dir with a 2-minute timeout (a hung sing-box
   once left requests hanging forever): **compile failure never lands on
   NAS**; error keeps the last 400 bytes of compiler output.
6. **Write** — `.json` then `.srs` via tmp+rename; a `.json`-written-but-
   `.srs`-failed window exists but routers ignore hash-unchanged json.
7. **Log** — publish_log row (bucket, bytes, sha256).

Output: `{ok, bucket, json, srs, sha256, hint: "两台路由约 60s 内自动刷新"}`.

## Frontend pre-validation & verification loop

`vault.service.ts validate()` mirrors the server check (version=1, rules
array, key whitelist — plus extra descriptive keys the console accepts
locally) for instant feedback. After publish: re-fetch the bucket to
confirm, optionally check zashboard `rule=rule_set:<bucket>` hits, wait
≤60 s, then `scripts/check.sh`.

## Editing without the console

`VAULT_KEY=xxx scripts/publish.sh <bucket> <file.json>` — local JSON
syntax check, body built to a temp file (never argv), single curl.
NAS-side manual edits also work but need manual `.srs` compilation.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the write primitives.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — publish_log.
- [Router Config Apply Flow](router-config-apply.md) — the other (restart-requiring) channel.
