---
type: concept
title: Rule-Set Bucket Model
description: The domain model of rule buckets — naming whitelist, .json/.srs pairing, the four allowed rule keys, bucket ordering/shadow-bucket semantics on routers, the 60s remote-pull effect, and bucket lifecycle (create/rename/delete, local-only rule-sets).
tags: [rule-sets, buckets, ordering-semantics, shadow-buckets, lifecycle]
---

# Rule-Set Bucket Model

A **bucket** is a pair of files on the NAS: `<name>.json` (source) and
`<name>.srs` (compiled binary), always written together. Names must
match `^(rs-[a-z0-9-]+|bard-domains)$` (server `bucketRe`, mirrored in
rule-editor.ts) — this prevents arbitrary path writes onto the share.
`/publish` accepts only pure rule buckets whose rules use the four
server-side keys (`domain`, `domain_suffix`, `domain_keyword`,
`ip_cidr`) with non-empty string arrays; the frontend pre-check allows
a wider set but the server gate is authoritative. Full route-rule
changes belong to config.json, not buckets.

## Ordering & shadow-bucket semantics

Routers evaluate `route.rules` **in order**; bucket entries are
OR-inside. The ~35 rules map onto ~23 buckets in a fixed order. Some
buckets exist only as **shadow buckets** (`rs-custom-2`, `rs-openai-2`,
`rs-custom-3`): one-or-two duplicate entries pinned at a specific
position so a keyword hit lands in the right outbound at the right
point (googleapis must fall to bard *first*; youtube uploads must hit
IPLC). Moving entries between buckets — or merging shadow buckets into
their parents — changes evaluation order semantics and **requires
re-running the domain+IP dual-dimension equivalence check** (pure-IP
rules are invisible to domain-only tests; this bit once when telegram
IP ranges jumped ahead of rs-tg).

## The 60-second effect model

Routers hold `type: remote` rule_sets with `update_interval: 1m`;
content changes are detected by hash, so **publishes need no restart**
and no downtime. Gotchas: touching a file without changing content
doesn't trigger re-pull (recompiling always changes bytes); NAS nginx
caches handles ~1 min. **Local-only rule-sets** (`cn_ip`, `hk_ip`, etc.)
live on the routers themselves, not the NAS — they're invisible to this
pipeline.

## Lifecycle (buckets.go / files.go, driven by rule-editor's file tree)

| Action | Endpoint | Semantics |
|---|---|---|
| list | `GET /rule-set/index` | live directory listing; only buckets with `.json` appear (`.srs`-only artifacts hidden) |
| create | `POST /rule-set/create` | writes only `.json` (empty rules can't compile); duplicate → 409 |
| rename | `POST /rule-set/rename` | moves `.json` **and** `.srs`; target exists → 409 |
| delete | `DELETE /rule-set/<b>.json` | removes both files |

Write actions accept a page same-origin call or a key (same auth family
as /publish). The console's rule-set-create dialog deliberately does
**not** create NAS bucket files — it looks buckets up via `/rule-set/index`
and tells the user to create and publish them in the rule editor first,
avoiding router-side 404 pulls.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the write path.
- [System Overview & Topology](../architecture/overview.md) — where buckets sit.
- [Router Config Apply Flow](router-config-apply.md) — the structural-change channel.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor main tab.
