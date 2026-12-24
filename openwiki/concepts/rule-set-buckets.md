---
type: concept
title: Rule-Set Bucket Model
description: What a rule-set bucket is — the bucket-name whitelist, the .json source plus compiled .srs pair on ShareFS, why .srs-only artifacts are invisible in the console, the ~60 s router pull that makes publishing restart-free, the producers and lifecycle endpoints with their auth rules, server-side search/duplicate tooling, ordering/shadow-bucket semantics, and local-only rule-sets.
tags: [rule-sets, buckets, shadow-buckets, lifecycle, singbox, dedup, search]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-24c3be5503e98f0dbde9e90e
    resource: repo://docs/plan-rules.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-3119737af88f8a4a91d7d2d1
    resource: repo://service/buckets_dedup_test.go
  - id: openwiki-source-b27df2eac3af604872f077f6
    resource: repo://service/buckets_dedup.go
  - id: openwiki-source-e62a49d21ccf42c82cdbea7f
    resource: repo://service/buckets_search_test.go
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-2627a7f9073b53d260da034e
    resource: repo://service/rules_simulate.go
  - id: openwiki-source-4de9d5159c4c459ecd5ae4f8
    resource: repo://service/rules_summary.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-647f47328683d31423a2faf9
    resource: repo://web/console/src/app/config-core.ts
  - id: openwiki-source-7c35c8cfbbbe0cbb170e3000
    resource: repo://web/console/src/app/config-ops.ts
  - id: openwiki-source-a86d5ec29ec591e823de3119
    resource: repo://web/console/src/app/rule-editor-model.ts
  - id: openwiki-source-34134a159577b375bdbd4e27
    resource: repo://web/console/src/app/rule-editor.html
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e6de74f09252ee844a680b7c
    resource: repo://web/console/src/app/rule-selector.ts
  - id: openwiki-source-1bdcf99802693f8cca44d7cf
    resource: repo://web/console/src/app/rule-set-create-dialog.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Rule-Set Bucket Model

A **bucket** is one remote rule-set on the NAS: a `<bucket>.json` source that
holds `{"version": 1, "rules": [...]}` and a compiled `<bucket>.srs` artifact
that routers download. The console edits the `.json`, `POST /publish` compiles
it with the admin host's `sing-box` and writes the pair back, and every router
picks the new binary up on its own within ~60 s. Nothing about a bucket content
change touches router config, so no restart is involved.

```mermaid
flowchart LR
  ED["Console editor"] --> PUB["POST /publish"]
  CLI["scripts/publish.sh"] --> PUB
  GEO["POST /rule-set/geoip-refresh"] --> PAIR
  PUB --> COMP["sing-box rule-set compile in a temp dir"]
  COMP --> PAIR["NAS pair: bucket.json and bucket.srs"]
  PAIR --> NGINX["NAS public site"]
  PAIR --> MAIN["Main service GET /rule-set/*"]
  PAIR --> PORT["Read-only file port :9098"]
  NGINX --> RT["Routers pull .srs every 60s"]
```

*Bucket producers, the single stored pair, and the three read channels that serve it.*

## Identifiers, whitelists and the file pair

- **Bucket names** must match `bucketRe = ^(rs-[a-z0-9-]+|bard-domains)$`;
  **bucket file names** must match `rsFileRe = ^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$`
  (`config.go`). The whitelist is what keeps a request from writing or reading an
  arbitrary path on the share.
- Every bucket-facing surface applies the same regexes before touching storage:
  `POST /publish`, `/rule-set/create` and `/rule-set/rename` check `bucketRe`;
  `GET /rule-set/index`, `GET /rule-set/search`, `GET /rule-set/<bucket>.{json,srs}`,
  `DELETE /rule-set/<bucket>.json`, the read-only file port, the duplicates
  scanner and `/share/import`'s copy filter check `rsFileRe`; the rule simulator
  maps a remote rule-set URL back to a managed bucket name through `bucketRe`.
  The console mirrors the rule client-side (`BUCKET_RE` in `rule-editor.ts`,
  `scripts/publish.sh` uses a `case` statement), and `TestBucketWhitelist`
  pins the accepted/rejected shapes.
- **Allowed rule keys** are exactly four: `domain`, `domain_suffix`,
  `domain_keyword`, `ip_cidr` (`ruleKeys`). `parseRules` requires a non-empty
  `rules` array, each rule a non-empty object, and each value a non-empty array
  of non-empty strings, returning per-index error strings. Full
  `route`/config edits go through the `/router/*` channel instead.

### The pair, and what is visible where

- `.json` is the editable source; `.srs` is a compile artifact produced by
  `sing-box rule-set compile`.
- `POST /publish` writes the two as a pair (`.json` first, then `.srs`).
  `POST /rule-set/create` writes **only** `.json` with `emptyBucketDoc`
  (`{"version": 1, "rules": []}`) because empty rules cannot compile; rename and
  delete move or remove both members.
- **Visibility rule:** everything the console reads — the file tree, the
  multi-file search and the duplicate analysis — scans only `*.json`. A bucket
  that exists as `.srs` alone has no editable source and therefore does not
  appear in the tree.
- **Serving rule:** both extensions are served. The read channels below hand out
  `rsFileRe`-matching `.json` and `.srs` alike, and because the NAS public site
  serves the whole share directory, `.json` sources are downloadable there too
  (a known, still-open exposure item in the runbook backlog).

## Read channels and the ~60 s pull

The same ShareFS bytes are exposed through three read paths, two of which share
`writeRuleSetData` so their bytes and headers match exactly
(`application/json` vs `application/octet-stream`, `Cache-Control: no-store`,
`Content-Length`, `Last-Modified`, `GET`/`HEAD` only):

| Channel | Surface | Notes |
|---|---|---|
| Public NAS entry | nginx over the share directory | routers pull `.srs` here; also reachable as the internal `:888` site |
| Main service | `GET/HEAD /rule-set/<bucket>.{json,srs}` (`serveRuleSet`) | `rsFileRe` whitelist, 404 JSON on bad name or unreadable file; this is what the console fetches |
| Dedicated file port | `:9098` (`files_server.go`) | only `/rule-set/*`, `/subscribe/*` and `/health`; `GET`/`HEAD` (405 otherwise), `Access-Control-Allow-Origin: *`, no auth surface, no directory listing; the listener hot-restarts when the storage config changes |

Routers declare each bucket as `type: remote`, `format: binary`,
`update_interval: 1m`. Consequences:

- **Zero downtime, no restart** — a successful publish reaches every router
  within about 60 s (sing-box logs `updated rule-set <bucket>`). The `/publish`
  response carries the json/srs byte sizes, a 16-hex `sha256` prefix of the
  `.srs`, and the 60 s hint the console displays.
- **Hash-based refresh** — sing-box compares content, so touching a file without
  changing its bytes does not trigger a re-pull; a recompile always changes the
  bytes.
- **Staleness window** — the NAS nginx caches file handles for roughly a minute,
  so a URL may still return the previous file for up to 0–60 s after publishing.

## Bucket producers

1. **Console editor** — the 「规则编辑」 tab publishes the active buffer.
2. **CLI** — `VAULT_KEY=… scripts/publish.sh <bucket> <file.json>` validates the
   bucket name and JSON syntax locally, then `POST`s `{bucket, content}` with
   `content` as a *string* and `X-Vault-Key` in the header. `parseRules` unwraps
   the string form precisely so CLI and console publishing take the same
   validation and compilation path.
3. **GeoIP refresh** — `POST /rule-set/geoip-refresh` turns the pinned SagerNet
   `geoip.db` / `geoip-cn.db` release into rule JSON with `sing-box geoip
   export` and reuses the same validate → compile → pair-write pipeline, all in a
   temp directory first so a failed refresh never overwrites the old bucket. It
   produces the shared buckets `rs-cn-ip` (cn) and `rs-hk-ip` (hk) and only
   publishes them: router configs are never edited and the new buckets are never
   auto-referenced (see the [publish workflow](../workflows/publish-rule-bucket.md)
   for the shared pipeline and its failure semantics).

## Lifecycle endpoints and who may call them

| Endpoint | Behaviour | Auth |
|---|---|---|
| `GET /rule-set/index` | lists the share directory live (no content read): one entry per bucket with `jsonSize`/`jsonTime`/`srsSize`/`srsTime`, sorted by name | none in the handler |
| `GET /rule-set/search` | multi-file keyword/regex search over all `*.json` buckets | none in the handler |
| `GET`/`POST /rule-set/duplicates` | whole-inventory duplicate and coverage analysis (POST adds drafts) | `sessionOrKeyAuth` |
| `POST /rule-set/create` | `{bucket}`; 400 bad name, 409 already exists, 502 write failure; writes only `.json` | `bucketWriteAuth` |
| `POST /rule-set/rename` | `{from, to}`; 400 bad/same name, 404 missing source, 409 target exists; reads old → writes new → deletes old, then repeats for `.srs` if present, each step reporting a stage-prefixed 502 | `bucketWriteAuth` |
| `DELETE /rule-set/<bucket>.json` | removes `.json` then `.srs`, collecting per-file errors; **always HTTP 200** with `{ok, bucket, errors}` — callers must inspect the body | `bucketWriteAuth` |
| `POST /publish`, `POST /rule-set/geoip-refresh` | see above | `publishAllowedOrigin` or `X-Vault-Key` = `VAULT_KEY` |

Auth details:

- `publishAllowedOrigin` accepts a request whose `Origin` (falling back to
  `Referer`) is in the console's `allowOrigins` whitelist — opening the console
  is itself the permission, so rule editing never requires typing a clash secret.
- `bucketWriteAuth` is `publishAllowedOrigin` or `routerAuth(w, r, "")`, so a
  script may use `VAULT_KEY` **or** any configured router's clash secret.
- On top of all of it, the site-wide `loginGate` (session cookie **or** correct
  `X-Vault-Key`) wraps the entire mux, with only `GET`/`HEAD /subscribe/…`
  exempted. The handlers that do no auth of their own are therefore still not
  anonymous: `/rule-set/index`, `/rule-set/search` and `/rule-set/<file>` need a
  logged-in console session or the key.
- Deleting a bucket that a router config still references makes that router's
  pull fail (and sing-box pre-downloads all rule-set definitions at startup, so
  a rename that is not mirrored in the config breaks the next restart). The
  console's delete and rename dialogs say so explicitly.

## Server-side search and duplicate analysis

### `GET /rule-set/search`

- Query params: `q` (required, at most 200 runes), `case=0|1`, `regex=0|1`,
  `limit` (default 500, clamped to 2000). Invalid regex is a 400.
- Scans every `rsFileRe`-matching `*.json` in bucket-name order, skipping files
  that fail to read; per-file details are capped at 100 matches and the response
  carries `truncated`.
- Each match is Monaco-addressable: 1-based `line`, 1-based **UTF-16** `col` and
  `length`, plus a trimmed/`…`-windowed preview (160 runes max) with
  `matchStart`/`matchLen` in UTF-16 units. Zero-width regex hits (`a*`, `^`) are
  dropped so they cannot produce empty matches.
- File text is cached in-process keyed by share descriptor + file name, validated
  against size and mtime; entries for files that no longer exist are evicted on
  every run.
- Response shape: `{ok, query, totalFiles, totalMatches, scannedFiles, truncated,
  files: [{bucket, total, matches: [...]}]}`.
- The console overlays its own unsaved tab buffers on top of the server result
  (`mergeSearchWithDrafts`), marking such files with a `草稿` tag, so unpublished
  edits are searchable without a round trip.

### `GET`/`POST /rule-set/duplicates`

- Reads every `*.json` bucket. A `POST` body `{drafts: {bucket: text}}` replaces
  that bucket's text before analysis (each draft must pass `bucketRe` and stay
  under the JSON body cap), and drafts for buckets not present on the NAS are
  added — this is how the editor checks its current, unpublished state.
- `analyzeRuleSetDuplicates` runs four layers: a normalized exact-hash index
  (`exact` groups, scope `intra`/`cross`/`both`), a reverse domain-suffix trie
  (a domain already covered by a matching `domain_suffix`), IPv4/IPv6 binary
  prefix tries (CIDR containment), and keyword substring containment (skipped and
  flagged `keywordCheckSkipped` above 2000 unique keywords).
- Items are `{id, type: exact|covered, scope, kind, norm, occurrences[], cover,
  target, reason}`; occurrences carry `bucket/line/col/length/value/kind` so the
  UI can jump straight to the location. The summary reports buckets and entries
  scanned, group counts, `elapsedMs`, `truncated` (items capped at 2000) and
  `parseErrors`.
- The console groups/filters the report and offers safe clean-up actions
  (per-bucket intra-duplicate purge, drop the duplicate keeping the first, remove
  a covered entry). Those actions rewrite the **editor buffer only**, re-run
  client validation and immediately re-scan; publishing stays a separate,
  explicit step. The pure helpers (`cleanIntraBucketDuplicates`,
  `removeRuleEntryFromJson`, grouping/filtering) are covered by
  `web/console/test/ops/rule-editor-model.mjs`, while the algorithm itself is
  covered by `buckets_dedup_test.go` and the search by
  `buckets_search_test.go`.

## Console editor mechanics (brief)

- The left sidebar switches between the bucket tree, the search panel and the
  dedup panel. The tree is driven solely by `/rule-set/index` filtered through
  `hasJsonSource` (rows show the `.json` size/time); if the endpoint fails the
  list stays empty and the page says so instead of falling back to a hardcoded
  bucket list.
- Editing is multi-tab. Each tab keeps `{loaded, source, baseline, check, head,
  result}`, `dirty` is `loaded && source !== baseline`, and the baseline is set
  on a successful fetch and again on publish success. Closing a dirty tab,
  overwriting it on reload, or closing others prompts for confirmation, so tab
  navigation never silently discards edits. The open-tab list and last-selected
  bucket persist in `localStorage` and are filtered through `BUCKET_RE` on load.
- Right-clicking blank space offers create; right-clicking a file row offers
  rename and delete, both behind confirmation dialogs that warn about pair
  removal and dangling router references.
- Create validates the name and duplicates locally, calls `POST /rule-set/create`,
  re-lists, then opens the tab. Delete calls `DELETE`, re-lists, closes the tab
  and falls back to the first remaining bucket (or an empty editor).
- Rename is now a *reference-aware* operation: before calling
  `POST /rule-set/rename` the console scans every backend's config for rule-set
  definitions/references (`countRuleSetRefs`) plus shared-pool references, and
  after the rename retags those definitions and `route.rules` references
  (`retagRuleSetDefs`) and the pool refs, pushing each router through
  `sing-box check` then apply. Sync failures are reported without rolling the
  rename back.
- `VaultService.validate` mirrors the server contract for instant feedback
  (`version === 1`, `rules` array, the same four-key `ALLOWED` set, non-empty
  strings) but it is *not* the server: it wraps scalar values into arrays, so a
  document it accepts can still be rejected by `parseRules`; conversely the
  server ignores `version` and normalizes output to version 1. Frontend
  acceptance therefore never guarantees publish success.
- Publishing is blocked unless validation passes **and** `rules` is non-empty
  (`rules 为空：空桶不生成 .srs，先加规则再发布`). On success the tab baseline,
  publish timestamp and `.srs` `HEAD` metadata refresh, and the tree, search and
  dedup panels re-run.
- Match semantics of a bucket as routers see it are not modelled here — see
  [Rule Hit Simulation](rule-hit-simulation.md), whose simulator also reads
  bucket sources by name through `bucketRe`.

## Ordering discipline, shadow buckets and IP/domain placement

Routers evaluate `route.rules` **top-down, first hit wins**, and entries inside a
bucket are OR'd (domain matched from SNI, IP from the resolved address). Bucket
position is therefore semantics, not cosmetics.

- **Shadow buckets** (`rs-custom-2` at 011, `rs-openai-2` at 026, `rs-custom-3`
  at 033) are position-preserving merge products holding one or two entries
  duplicated from a main bucket, so that keyword-matched domains get intercepted
  at a specific point in the sequence (googleapis must land on `bard` at 014
  before `rs-openai-2`; youtube upload must hit `rs-iplc` at 030). Merging their
  entries back into main buckets, or moving them, changes ordered-evaluation
  semantics; the runbook requires re-running the domain+IP dual-dimension
  equivalence check after any restructuring, because IP-only rules give a false
  pass under domain-only testing. The editor's hint bar restates the shadow
  bucket warning.
- The console encodes the same discipline in pure config functions. They now
  live in `config-core.ts` (`config-ops.ts` is a barrel that re-exports it):
  `isIpRuleSetTag` classifies IP-type buckets **by name only** (`cn_ip`, `hk_ip`,
  `(^|[-_])ip([-_]|$)`, `^geoip[-_]`, `[-_]ip[-_]`) because remote `.srs`
  contents are not readable locally; `ruleInsertPoint` places domain-bucket
  references before the first IP-bucket rule and IP references after the last
  one (falling back to just before `final`); `previewRuleSetRef` is the single
  computation that `addRuleSetRefs` also uses, so the create dialog's predicted
  landing spot and the actual write cannot drift apart.
- `rule-selector`'s ↑↓ reordering calls `moveRule` and emits a new config
  document — a config-structure change that needs apply + restart. `minMovable`
  pins the leading contiguous pure-action rules (`sniff`, `hijack-dns`,
  `resolve`, detected by `isActionRule`) so sniffing can never be moved behind
  routing.

## Local-only rule-sets

Some rule-sets deliberately never exist as NAS buckets: `cn_ip` and `hk_ip`
(positions 064/065) are local `.srs` files on each router, alongside other
locally kept items (sniff, hijack-dns, clash_mode, port, ip_is_private,
per-vendor IP ranges, self-signed domains, dns-in). `/publish` cannot reach them
— changing them means editing the router config through the apply/restart
channel. Converting `cn.srs`/`geoip-hk.srs` to remote remains an open backlog
item; the GeoIP refresh buckets `rs-cn-ip`/`rs-hk-ip` are published to the NAS
but never auto-referenced in place of these local files.

## Operational checks

`scripts/check.sh` asserts the bucket chain without any credentials first, then
with them: the login gate (unauthenticated `/edit/` → 302, `/publish` without a
key → 401, API without a key → 401), the public site (`/edit/` → 404, `/` → 200,
and `.srs` for `rs-tg`, `rs-media`, `bard-domains` → 200), and — with a logged-in
session — `/share/health` reporting both the file channel and the public URL
healthy. With `VAULT_KEY` set it additionally probes each router's clash API and
its CORS whitelist.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the /publish pipeline, failure semantics and the GeoIP producer's shared stages.
- [Rule Storage (ShareFS)](storage-sharefs.md) — atomic temp+rename writes and the hot-swappable storage config behind the pairs.
- [Auth and CORS](auth-and-cors.md) — login gate, `X-Vault-Key`, `routerAuth` and origin whitelists.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab in context.
- [Rule Hit Simulation](rule-hit-simulation.md) — how bucket contents are evaluated against a domain or IP.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the verification loop after a publish.
