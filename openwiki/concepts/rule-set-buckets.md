---
type: concept
title: Rule-Set Bucket Model
description: The domain model of rule buckets — naming whitelist, .json/.srs pairing, the four allowed rule keys, cross-bucket search and duplicate detection, bucket ordering/shadow-bucket semantics on routers, the 60s remote-pull effect, and bucket lifecycle (create/rename/delete, local-only rule-sets).
tags: [rule-sets, buckets, shadow-buckets, lifecycle, singbox]
---

# Rule-Set Bucket Model

## Naming & structure invariants (enforced in code)

- Bucket names must match `^(rs-[a-z0-9-]+|bard-domains)$`
  (`config.go bucketRe`) — prevents arbitrary-path writes to the NAS.
- `/publish` accepts only the four ruleKeys (`domain`,
  `domain_suffix`, `domain_keyword`, `ip_cidr`) with non-empty string
  arrays (`parseRules` per-index errors).
- `.json` and `.srs` are written as a **pair**; rename/delete move
  both (`buckets.go`), and create writes only `.json` (empty rules
  can't compile).

## Ordering semantics & shadow buckets (runbook §2)

Routers evaluate `route.rules` **in order**; buckets are OR-inside.
"Shadow buckets" (`rs-custom-2`, `rs-openai-2`, `rs-custom-3`) hold
one-or-two overlapping entries whose only job is to intercept
keyword-hit domains at a **specific sequence position** (e.g.
googleapis must fall to bard first, youtube upload must take IPLC).
Moving entries between buckets changes semantics — any restructuring
requires re-running the domain+IP dual-dimension equivalence check
(the historical pitfall: IP-only rules give a false pass under
domain-only testing).

## The 60s remote-pull effect

Routers pull remote rule-set URLs every ~60 s (`update_interval=1m`),
detecting content changes by hash — so publishes are **restart-free**,
but touch-without-change is a no-op (坑2). Local-only rule-sets
(`cn_ip`/`hk_ip` etc.) live on routers, not the NAS.

## Cross-bucket tooling (server-side, 2026-11-29)

- **`GET /rule-set/search?q=&case=&regex=&limit=`** (`buckets.go`)
  — keyword/regex search across all bucket `.json` sources; returns
  per-file match lists with **1-based UTF-16 line/col coordinates**
  ready for Monaco selection, capped at 2000 total / 100 per file
  with truncation flags. File texts are cached in-process keyed by
  (share, name, size, mtime) and evicted when a bucket disappears;
  zero-width regex patterns are rejected defensively.
- **`GET/POST /rule-set/duplicates`** (`buckets_dedup.go`) —
  whole-inventory duplicate analysis: **exact** duplicate groups
  (intra-bucket and cross-bucket) and **covered** entries (a value
  already subsumed by a wider rule, e.g. a domain inside a matching
  `domain_suffix`), normalized per kind (IPs parsed via `netip`;
  keyword checks capped at 2000 unique values and skippable). POST
  accepts unsaved editor **drafts** per bucket (whitelist-validated,
  size-capped) so the editor can check pre-publish state live.
  Results carry Monaco-addressable occurrences and a summary
  (buckets/entries scanned, group counts, elapsed ms).

## Lifecycle endpoints (buckets.go / files.go)

`GET /rule-set/index` (live directory listing → frontend file tree),
`POST /rule-set/create`, `POST /rule-set/rename`, `DELETE
/rule-set/<bucket>.json` — all write ops share the bucket auth
(same-origin page or key). The rule editor's tree lists only buckets
with a `.json` source (`.srs`-only compile artifacts are hidden).

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — how content changes ship.
- [Rule Storage (ShareFS)](storage-sharefs.md) — where the pairs live.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the non-effect failure mode.
