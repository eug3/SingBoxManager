---
type: concept
title: Rule-Set Bucket Model
description: The domain model of rule buckets — naming whitelist, .json/.srs pairing, the allowed rule keys, bucket ordering and shadow-bucket semantics on routers, the 60s remote-pull effect, and bucket lifecycle (create/rename/delete, local-only rule-sets).
tags: [rule-set, buckets, shadow-buckets, ordering, lifecycle, semantics]
---

# Rule-Set Bucket Model

A **bucket** is one rule-set file pair on the NAS (`<tag>.json` source +
`<tag>.srs` compiled binary), referenced by routers as remote rule-sets
with `update_interval: 1m`. Content changes publish through
[/publish](../workflows/publish-rule-bucket.md) and propagate in ≤60 s
**with zero restart**; routers re-pull only when the file hash changes
(touch without change does nothing).

## Invariants enforced in code

- Names must match `^(rs-[a-z0-9-]+|bard-domains)$` (`bucketRe`,
  config.go) — prevents arbitrary-path writes to the NAS; the file
  whitelist `rsFileRe` guards every read too.
- `/publish` accepts only rule documents whose keys are in the
  server's `ruleKeys` whitelist — domain/domain_suffix/domain_keyword/
  ip_cidr, non-empty string arrays (per-index validation errors).
  The frontend pre-check (`vault.service ALLOWED`) is intentionally
  wider and shows issues instantly; the server remains the authority.
- `.json` and `.srs` are always written as a pair; rename/delete moves
  both. `rule-set create` writes only the empty `.json` (an empty doc
  can't compile) — the editor tells users to fill + publish.
- Only buckets with a `.json` source appear in the rule editor's file
  tree; `.srs`-only artifacts are hidden compile outputs.

## Ordering & shadow-bucket semantics

Routers evaluate `route.rules` **in order**; entries inside a bucket
are OR'd. Runbook bucket table: ~23 numbered buckets where position
carries meaning. **Shadow buckets** (`rs-custom-2`, `rs-openai-2`,
`rs-custom-3` — one or two duplicate entries) exist purely to hold
order positions: e.g. googleapis must hit `bard` before the later
keyword bucket, youtube-upload must hit the IPLC bucket at its
position. Moving entries between buckets, or merging a shadow bucket
into its main bucket, **changes evaluation semantics** — any structural
change requires re-running the domain+IP dual-dimension equivalence
verification (the historical trap: pure-IP rules pass domain-only
testing falsely — the telegram range incident).

## Local-only rule-sets

`cn_ip`/`hk_ip` etc. live only on the routers (local `.srs`), never on
the NAS — they're entries in the routers' configs, not in the bucket
system, and are documented as "本地保留" in runbook §4.

## Lifecycle endpoints (buckets.go / files.go)

`GET /rule-set/index` (public listing straight from the storage
directory — the UI's tree follows bucket changes automatically),
`POST /rule-set/create`, `POST /rule-set/rename` (409 on collision),
`DELETE /rule-set/<bucket>.json`. Write ops authenticate via page
same-origin or key (`bucketWriteAuth`). The rule-editor tab drives all
of it, publishing via `/publish` after Monaco edits (strict JSON, no
comments).

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the write path.
- [Rule Storage (ShareFS)](storage-sharefs.md) — the atomic file layer.
- [System Overview & Topology](../architecture/overview.md) — the 60 s pull in context.
- [Testing & Verification](../testing/verification.md) — the dual-dimension equivalence rule.
