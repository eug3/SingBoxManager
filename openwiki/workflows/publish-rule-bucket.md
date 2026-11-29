---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end publish flow — console or CLI, then POST /publish with auth, whitelist, structure validation, local sing-box rule-set compile, atomic write to ShareFS, publish_log, and routers picking up within 60s — plus failure semantics at each stage.
tags: [publish, rule-bucket, compile, atomic-write, validation, cli]
---

# Publish Rule Bucket Flow

```mermaid
sequenceDiagram
    participant ED as Editor (rule-editor / publish.sh)
    participant VE as vault-edit /publish
    participant FS as ShareFS (NAS)
    participant RT as Router sing-box
    ED->>VE: POST /publish bucket + content
    VE->>VE: auth (X-Vault-Key or page origin) then whitelist then parseRules
    VE->>VE: sing-box rule-set compile in temp dir
    VE->>FS: WriteFile .json then .srs (tmp + rename)
    VE->>VE: publish_log row (bytes sha actor)
    VE-->>ED: ok json srs sha256 hint
    RT->>FS: remote rule-set pull within 60s
```

*Compile before any NAS write: a failed compile never lands, so routers
never pull a half-finished bucket (compile failure does not land on NAS).*

## Stage-by-stage failure semantics

| Stage | Failure | HTTP |
|---|---|---|
| auth | no/wrong `X-Vault-Key`, non-whitelisted origin | 401 |
| bucket name | outside `^(rs-[a-z0-9-]+|bard-domains)$` | 400 |
| structure | `parseRules` errors are per-index (`rules[3]: unknown key …`) | 400 |
| share probe | SMB/SFTP/local unreachable | 503 |
| compile | sing-box error (tail 400 bytes kept) or 2-min timeout | 500 |
| write | NAS write failure (json first, then srs) | 500 |

Compile runs in a temp dir with a 2-minute context timeout (a hung
compiler used to hang requests forever). Output is normalized
(`version:1`, 2-space indent, trailing newline) before compiling, so
re-publishing after formatting produces byte-stable hashes.

## Request-shape compatibility

`content` may be an object **or a JSON-encoded string** — the CLI
(`scripts/publish.sh`) sends the string form (`json.dump({"bucket",
"content"})` with content as text); the console sends an object. The
server sniffs the leading `"` and unwraps one layer.

## Front-end pre-validation and verification loop

`vault.service.ts validate()` mirrors the server checks for instant
feedback (JSON parse, `version===1`, `rules` array, key whitelist,
non-empty string arrays) — but the server remains authoritative. After
publishing: re-fetch the bucket to confirm, optionally check zashboard
connections for `rule=rule_set:<bucket>` hits, wait ≤60 s, and run
`scripts/check.sh`.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — naming/ordering rules.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the atomic write layer.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — publish_log.
- [Router Config Apply Flow](router-config-apply.md) — the other write channel.
