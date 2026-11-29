---
type: concept
title: Rule-Set Bucket Model
description: The domain model of rule buckets — naming whitelist, .json/.srs pairing, the four allowed rule keys, bucket ordering and shadow-bucket semantics on routers, the 60s remote-pull effect, and bucket lifecycle (create/rename/delete).
tags: [rule-sets, buckets, semantics, shadow-buckets, lifecycle, whitelist]
---

# Rule-Set Bucket Model

A bucket = a pair of files on NAS storage: `<name>.json` (source) and
`<name>.srs` (compiled). Routers reference them as `type: remote`
rule_sets with `update_interval: 1m` — content changes (detected by hash)
take effect within ~60 s with **zero restart**; structural config edits
are the restart-requiring path.

## Invariants enforced in code

- **Naming whitelist** (`bucketRe`): `^(rs-[a-z0-9-]+|bard-domains)$` —
  prevents arbitrary NAS path writes; same regex mirrored in
  `rule-editor.ts` and `publish.sh`.
- **Publish accepts only the four ruleKeys** (`config.go ruleKeys`:
  domain / domain_suffix / domain_keyword / ip_cidr), each a non-empty
  string array; per-index error messages. Complete route rules belong to
  the config channel, not buckets.
- **Paired writes**: publish normalizes (version=1, 2-space, trailing
  newline), compiles `.srs` in a temp dir first (failed compile never
  lands on NAS), then writes both files; rename/delete move/delete both.

## Lifecycle endpoints (buckets.go / files.go)

`GET /rule-set/index` (live directory listing — the frontend file tree's
single source; only `.json`-bearing buckets shown, `.srs`-only compile
artifacts hidden) · `POST /rule-set/create` (empty `.json`, rules []
— empty rules can't compile, no `.srs` until first publish; duplicate →
409) · `POST /rule-set/rename` · `DELETE /rule-set/<name>.json`.
Write ops auth: same-origin page or key (`bucketWriteAuth`).

## Ordering & shadow-bucket semantics

Routers evaluate `route.rules` in order; bucket entries are OR-inside.
The deployed layout (~23 buckets) encodes order-sensitive semantics —
**shadow buckets** (`rs-custom-2`, `rs-openai-2`, `rs-custom-3`) are
one-or-two-entry buckets that exist purely to pin a keyword-matched
domain at a specific evaluation point (e.g. googleapis must land in
Bard, youtube upload must take IPLC). Moving entries between buckets —
or collapsing shadows into their main buckets — changes evaluation
order and **requires re-running the domain+IP dual-dimension equivalence
verification** (IP-only rules pass falsely under domain-only testing;
this burned the project once, runbook §5 pitfalls 1/20).

## Local-only rule sets

`cn_ip`, `hk_ip` etc. live only on routers (local `.srs`), never on NAS;
they don't participate in publish/rewrite flows.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the write path.
- [Rule Storage (ShareFS)](storage-sharefs.md) — the files underneath.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the structural counterpart.
- [Testing & Verification](../testing/verification.md) — the dual-dimension check.
