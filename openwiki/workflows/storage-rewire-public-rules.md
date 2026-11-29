---
type: workflow
title: Storage Rewire & Public Rules Flow
description: What happens when the NAS/rule entry point changes — probing and importing bucket files, hot-swapping ShareFS config, /share/health as the status-dot source, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [rewire, public-rules, hot-swap, health-probe, share-config]
---

# Storage Rewire & Public Rules Flow

When the NAS/rule entry point changes (new NAS, share rename, switch to
local mode), two coupled things must move together: where the admin host
reads buckets from (ShareFS config) and where **routers** pull `.srs`
from (`route.rule_set[].url` in every router's config.json).

## The rewire sequence (share-config.ts dialog)

```mermaid
flowchart TD
    DLG["share-config dialog gear"] --> PRB["POST /share/probe candidate test without save"]
    PRB --> SAV["POST /share/config persist to SQLite kv and applyShareConfig hot swap"]
    SAV --> IMP["optional POST /share/import copy buckets to local dir"]
    IMP --> PRE["GET /public/rules/preview per-router affected counts and samples"]
    PRE --> APP["POST /public/rules/apply confirm true rewrite urls via apply channel"]
    APP --> HLT["GET /share/health status dot re-probe"]
```

*Probe → persist + hot swap (including the :9098 files port restart) →
optional import → preview → apply → verify. No service restart anywhere.*

`/share/health` payload contract (share_health.go): `file` = mode
description, ok, file count, sample (default `rs-tg.srs`), size, ms;
`http` = public URL, status, bytes, ms (cache-busting timestamp query,
1 MB read cap); `ok` = both green. **Consumers: the console top-bar
status dot and check.sh — new storage code must keep this accurate.**
A malformed `publicBase` once panicked the probe on every poll (invalid
request construction ignored); now errors are reported as a red probe
instead.

## public_rules.go: URL rewrite across routers

`GET /public/rules/preview?base=` reads each router's config read-only,
rewrites every `type=remote` rule_set's url to `<new-base>/<filename>`
(filename preserved from old url, fallback `<tag>.srs`; local/inline
untouched), reports per-router affected counts + old→new samples.
`normalizePublicBase` accepts bare domains and appends `/rule-set/`.
`POST /public/rules/apply {base, confirm:true}` runs the same writes
through the backup→check→replace→restart→health→rollback apply channel,
skipping restart when `changed=false`. Every apply lands in apply_log.
The console shows "预览规则改写" then "写入路由器规则" with a ~1 s outage
warning.

## Failure coupling

New share unreachable → `/publish` 503 and `/share/health` red
immediately. Rollback = re-point the kv config back to the previous
entry (hot swap again) or restore the prior entry point externally — no
binary/state surgery needed, which is the point of keeping config in kv
rather than env-only.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap mechanics.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the kv record.
- [Router Config Apply Flow](router-config-apply.md) — the apply channel reused.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the status dot's meaning.
