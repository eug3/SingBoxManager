---
type: concept
title: Rule-Set Bucket Model
description: How rule buckets are named and validated, stored as .json/.srs pairs, published, read back, searched and deduplicated; plus router ordering and shadow-bucket semantics, the 60s remote pull, and the bucket lifecycle including the GeoIP-generated rs-cn-ip/rs-hk-ip buckets.
tags: [rule-sets, buckets, shadow-buckets, lifecycle, geoip, singbox]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-24c3be5503e98f0dbde9e90e
    resource: repo://docs/plan-rules.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-b27df2eac3af604872f077f6
    resource: repo://service/buckets_dedup.go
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
  - id: openwiki-source-647f47328683d31423a2faf9
    resource: repo://web/console/src/app/config-core.ts
  - id: openwiki-source-a86d5ec29ec591e823de3119
    resource: repo://web/console/src/app/rule-editor-model.ts
  - id: openwiki-source-34134a159577b375bdbd4e27
    resource: repo://web/console/src/app/rule-editor.html
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e6de74f09252ee844a680b7c
    resource: repo://web/console/src/app/rule-selector.ts
  - id: openwiki-source-5a0e0820a95d1e4febbd4d86
    resource: repo://web/console/src/app/rule-set-dialog.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Rule-Set Bucket Model

A rule bucket is one logical rule-set stored on the shared NAS directory as a
pair: an editable `.json` source and a compiled `.srs` artifact. The console's
「规则编辑」tab edits and publishes buckets through `POST /publish`; routers
declare each bucket as a remote rule-set and pull the `.srs` on a ~60 s cycle.
Bucket content has two origins: ordinary publishes (console or CLI) and the
official GeoIP refresh flow, which produces the `rs-cn-ip` / `rs-hk-ip`
buckets. What is *not* a bucket is the router's `config.json` — rule-set
definitions, `route.rules` references/order and local/inline rule-sets are
configuration structure and go through `/router/*`, not `/publish`.

## Naming and structure invariants (enforced in code)

- Bucket names must match `^(rs-[a-z0-9-]+|bard-domains)$`
  (`config.go bucketRe`) — `bard-domains` is the single legacy non-`rs-`
  bucket, and the pattern blocks arbitrary-path writes to the NAS. Served
  filenames must match `^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$`
  (`rsFileRe`). `TestBucketWhitelist` (`service_test.go`) pins both regexes.
- The same whitelist is applied at every storage-facing surface: `bucketRe`
  on `POST /publish`, `POST /rule-set/create` and `POST /rule-set/rename`
  (and on dedup draft names); `rsFileRe` on `GET /rule-set/*`, `DELETE
  /rule-set/<bucket>.json`, `/rule-set/index|search`, `/share/import` and
  the separate read-only file port. The console repeats `bucketRe` as
  `BUCKET_RE` (`rule-editor.ts`) before calling the server.
- `/publish` accepts only "pure rule buckets": `parseRules` requires a
  non-empty `rules[]` of non-empty objects whose keys are limited to the
  four `ruleKeys` — `domain`, `domain_suffix`, `domain_keyword`, `ip_cidr`
  — each a non-empty string array, with per-index error messages for bad
  entries. `content` may be an object or a JSON-encoded string (the CLI
  `publish.sh` shape). The console's `VaultService.validate` uses that
  same four-key whitelist for instant feedback, so frontend acceptance and
  server `/publish` validation agree on which keys are legal.
- `.json` and `.srs` are written as a **pair**; rename/delete move or remove
  both, and create writes only `.json` (empty rules cannot compile).

## Buckets from the official GeoIP refresh flow

`rs-cn-ip` and `rs-hk-ip` are generated buckets, not hand-edited ones:
`POST /rule-set/geoip-refresh` turns SagerNet's official `sing-geoip` `.db`
files into rule-source JSON, reuses the same `parseRules` / `compileRuleSet`
path as `/publish`, and writes the same `.json` + `.srs` pair to ShareFS.
Both names pass `bucketRe`; the local `cn_ip` / `hk_ip` rule-sets on each
router are left untouched. These buckets are **publish-only and never
auto-referenced** — they appear in the console tree and the user decides
whether to reference them. The pipeline, pinned version, auth and failure
semantics are documented in [GeoIP Bucket Refresh](geoip-bucket-refresh.md)
and are not repeated here.

## Bucket lifecycle

```mermaid
flowchart TD
    A["POST /rule-set/create"] --> B["bucket.json with empty rules"]
    B --> C["console edits the source"]
    C --> D["POST /publish validate and compile .srs"]
    K["GeoIP refresh official .db"] --> D
    D --> E["atomic .json plus .srs write via ShareFS"]
    E --> F["publish_log row on success"]
    E --> H["routers pull within about 60s"]
```

*Create yields a json-only bucket; only a successful publish (or GeoIP
refresh) produces the pair that routers pull.*

- `POST /rule-set/create` writes only `<bucket>.json` with
  `emptyBucketDoc` (`{version:1, rules:[]}`) — no `.srs`, because empty
  rules cannot compile. The console blocks publishing an empty bucket with
  an explicit `rules 为空` message, so a new bucket stays json-only until
  its first successful publish produces the pair.
- `POST /publish` runs a fixed order in `handlePublish`: auth (same-origin
  `Origin`/`Referer` allow-list or `X-Vault-Key` = `VAULT_KEY`) →
  bucket-name whitelist → `parseRules` → share reachability probe (503 if
  down) → canonical JSON output (`version=1`, 2-space indent, trailing
  newline) → `compileRuleSet` with the admin host's `sing-box` in a temp
  dir (2-minute timeout) → write `<bucket>.json` then `<bucket>.srs` →
  `logPublish` trail to SQLite. Compilation finishes in the temp directory
  before anything touches the NAS, so a failed compile never reaches a
  router; `ShareFS.WriteFile` is temp-name-then-rename (`.tmp-sbm`), so
  routers never pull a half-written file. Errors are script-consumable via
  a uniform `{"error": ...}` body: 401 bad key, 400 body/name/structure,
  503 unavailable share, 500 compile/write failure. Each success appends a
  best-effort `publish_log` row (failure only logs); `GET /db/info` exposes
  table counts plus the 5 most recent publishes.
- Rename and delete treat the pair as one unit. `handleRuleSetRename` moves
  the json via read-old → write-new → delete-old, then repeats for `.srs`
  if present (source missing 404, target exists 409, same name 400, each
  step failing with a stage-prefixed error). `DELETE /rule-set/<bucket>.json`
  attempts both files, collects per-file errors into an `errors` array and
  always returns HTTP 200 — callers must inspect `ok`/`errors`. Deleting a
  bucket still referenced by router `config.json` makes routers fail their
  pulls, so the console warns about dangling references.
- All three bucket write endpoints (create, rename, delete) share
  `bucketWriteAuth`: console same-origin requests pass via
  `publishAllowedOrigin` (the same `allowOrigins` whitelist as `/publish`),
  everyone else needs a key accepted by `routerAuth` (`VAULT_KEY` or any
  configured router's clash secret). Rule-bucket writes are thus independent
  of any single router's clash secret. The site-wide `loginGate` also passes
  any request carrying a correct `X-Vault-Key`, so `publish.sh` and
  `check.sh` are unaffected by the single-password login.
- The console's file tree drives the whole lifecycle: right-click on blank
  root opens create, right-click on a file row offers rename/delete with
  `ConfirmService` dialogs that warn about pair deletion and dangling
  router references; `VaultService` wraps all four endpoints. A rename first
  scans router configs and the shared rule pool for references, then
  re-tags and `check`→`apply`s affected routers so the `<prefix><tag>.srs`
  URL does not 404 on restart. After each operation `initBuckets()` re-lists
  `/rule-set/index`: a deleted current bucket falls back to the first
  remaining bucket (or an emptied editor), and a renamed current bucket
  switches to the new name and reloads.

## `/rule-set/index` and the editor's file tree

`GET /rule-set/index` is a read-only endpoint that lists the storage
channel's directory live (bucket name plus `jsonSize`/`jsonTime` /
`srsSize`/`srsTime` per entry, no content read, sorted by name) instead of a
hardcoded list, so create/delete/rename is reflected automatically. It is
subject to the site-wide login gate; same-origin console reads pass with the
session. The console file tree treats this endpoint as its single source and
shows only buckets with a `.json` source (`hasJsonSource`) — `.srs`-only
compile artifacts are hidden because they have no editable source.

The editor keeps a per-tab unpublished-changes baseline: `baseline` is set
on every successful fetch and on publish success, `isTabDirty` is
`source !== baseline`, and switching tabs preserves each draft; explicitly
closing or reloading a dirty tab requires a discard confirmation, so tree
navigation never silently loses edits.

## Ordering semantics & shadow buckets (runbook §2)

Routers evaluate `route.rules` **in order**, first match wins (~35/37 rules
in production; the runbook's 005…175 numbers are that evaluation order);
entries inside one bucket are OR-related. Domains match via SNI sniffing and
IPs via resolved addresses, so a bucket matches if *either* dimension hits.
"Shadow buckets" (`rs-custom-2`, `rs-openai-2`, `rs-custom-3`) hold one or
two entries duplicated from main buckets, existing only to intercept
keyword-hit domains at a **specific sequence position** (googleapis must
land on `bard`/`bard-domains` at 014 before `rs-openai-2`; youtube upload
must hit `rs-iplc` at 030). Merging shadow-bucket entries back into main
buckets or moving any bucket changes ordered-evaluation semantics — any
restructuring must re-run the **domain+IP dual-dimension equivalence check**
(the historical pitfall: pure `ip_cidr` moves are invisible under
domain-only testing, and once hijacked `rs-tg` traffic). The console's
rule-editor hint bar restates the OR/position warning.

The console encodes this discipline in tooling: `config-core.ts`
`isIpRuleSetTag` classifies IP-type buckets by name only (`cn_ip`, `hk_ip`,
`rs-ip-*`, `geoip-*`, suffix `-ip-`), `ruleInsertPoint` places domain-bucket
references before the first IP-bucket rule and IP references after the last
one, and `previewRuleSetRef` / `addRuleSetRefs` share the preview-and-write
path. `rule-selector`'s ↑↓ reordering is a config-structure change that
requires apply+restart and pins the leading pure-action rules
(`sniff`/`hijack-dns`/`resolve`) so sniffing can never be reordered behind
routing. The effect split is explicit: remote bucket content changes are
restart-free (`rules_summary.go` marks them `contentRestartFree`), while
`config.json` structure changes are `structural` and take effect only via
`POST /router/apply` with a ~1–2 s interruption, as the rule-selector legend
shows.

Some rule-sets are deliberately local-only and never exist as NAS buckets:
`cn_ip` / `hk_ip` (positions 064/065) are local `.srs` files on each router,
alongside locally-kept items (`sniff`, `hijack-dns`, `clash_mode`, `port`,
`ip_is_private`, per-vendor IP ranges, self-signed domains, `dns-in`).
Their content changes are outside `/publish`'s reach and require the
`/router/apply` restart channel; converting `cn.srs` / `geoip-hk.srs` to
remote remains an open backlog item. The generated `rs-cn-ip` / `rs-hk-ip`
shared buckets are separate, opt-in rule-sets and do not change this.

## The 60s remote-pull effect

Routers declare each bucket as a remote rule-set with `update_interval=1m`
pointing at the public read-only `.srs` URL, so within about 60 seconds of a
successful publish every router pulls the new `.srs` (log line `updated
rule-set <bucket>`). Publishing is therefore restart-free and the `/publish`
response carries the json/srs byte sizes, a sha256 prefix plus a 60 s hint.
sing-box decides refresh by content hash — touching a file without changing
content is a no-op (坑2), while recompilation always changes bytes. The
independent read-only file port (default `:9098`) and the main service's
`GET /rule-set/<bucket>.{json,srs}` both serve from the same ShareFS data
with a whitelist, `no-store`, GET/HEAD and no auth surface on the file port;
routers pull `.srs` from the public NAS/nginx entry.

## Cross-bucket tooling (server-side)

- **`GET /rule-set/search?q=&case=&regex=&limit=`** (`buckets.go`) —
  keyword/regex search across all bucket `.json` sources; returns per-file
  match lists with **1-based UTF-16 line/col coordinates** ready for Monaco
  selection, capped at 2000 total / 100 per file with truncation flags.
  File texts are cached in-process keyed by (share, name, size, mtime) and
  evicted when a bucket disappears; zero-width regex patterns are rejected
  defensively. The editor overlays dirty tabs onto the results so unsaved
  drafts are searchable live.
- **`GET/POST /rule-set/duplicates`** (`buckets_dedup.go`) — whole-inventory
  duplicate analysis gated by session-or-key auth: **exact** duplicate
  groups (intra-bucket and cross-bucket) and **covered** entries (a value
  already subsumed by a wider rule, e.g. a domain inside a matching
  `domain_suffix`, or a CIDR inside a larger prefix), normalized per kind
  (IPs parsed via `netip`; keyword checks capped at 2000 unique values and
  skippable). POST accepts unsaved editor **drafts** per bucket
  (whitelist-validated, size-capped) so the editor can check pre-publish
  state live. Results carry Monaco-addressable occurrences and a summary
  (buckets/entries scanned, group counts, elapsed ms). Safe cleanups edit
  only the editor buffer and still require a publish to take effect.

## Focused tests

`service_test.go TestBucketWhitelist` pins `bucketRe`/`rsFileRe`;
`geoip_test.go` pins the cn/hk → bucket mapping and pinned-release URL;
`buckets_search_test.go` and `buckets_dedup_test.go` cover the search
coordinates/caps and the four-layer dedup plus draft overlay;
`equivalence_test.go` covers remote URL rewriting; `rules_summary_test.go`
pins the remote/`update_interval` shape.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — how content changes ship.
- [GeoIP Bucket Refresh](geoip-bucket-refresh.md) — the rs-cn-ip/rs-hk-ip source pipeline.
- [Rule Storage (ShareFS)](storage-sharefs.md) — where the pairs live.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the non-effect failure mode.
