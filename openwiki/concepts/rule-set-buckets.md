---
type: concept
title: Rule-Set Bucket Model
description: The domain model of rule buckets — naming whitelist, .json/.srs pairing, the four allowed rule keys, search and duplicate detection, ordered evaluation with shadow buckets, the 60s remote pull, lifecycle endpoints, and GeoIP source buckets.
tags: [rule-sets, buckets, shadow-buckets, lifecycle, geoip, singbox]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
  - id: openwiki-source-5a0e0820a95d1e4febbd4d86
    resource: repo://web/console/src/app/rule-set-dialog.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Rule-Set Bucket Model

A rule bucket is a `<bucket>.json` source plus a compiled `<bucket>.srs` living in the shared rule-set directory. The Go service owns validation, compilation and the paired write on the admin host; routers only read the `.srs` through a remote rule-set URL. See [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) and [Rule Storage (ShareFS)](storage-sharefs.md).

## Naming & structure invariants (enforced in code)

- Bucket names must match `^(rs-[a-z0-9-]+|bard-domains)$` (`bucketRe` in `config.go`); `bard-domains` is the single legacy non-`rs-` name. Served files are further restricted by `rsFileRe` to `<bucket>.json`/`<bucket>.srs`. The same whitelist is checked on `/publish`, create/rename, read/delete, `/share/import` and client-side (`BUCKET_RE` in `rule-editor.ts`), which blocks arbitrary-path writes to storage.
- `/publish` accepts only "pure rule buckets": `parseRules` requires a non-empty `rules` array of non-empty objects whose keys are limited to `ruleKeys` = `domain`, `domain_suffix`, `domain_keyword`, `ip_cidr`, each carrying a non-empty string array; unknown or empty keys fail with a `rules[i]`-located error. `content` may be an object or a JSON string (the CLI shape). Full `route.rules` definitions, references and ordering are config structure and go through `/router/*`, not bucket content.
- The console's instant pre-validation (`VaultService.validate`) uses the **same four keys** as the server for fast feedback — it is not a wider whitelist — so a clean pre-check does not replace server validation; `/publish` re-validates.
- `.json` and `.srs` are written as a pair; rename and delete move both, create writes only `.json` (empty rules cannot compile).

## Bucket lifecycle

```mermaid
stateDiagram-v2
    [*] --> Absent
    Absent --> JsonOnly: POST /rule-set/create writes empty .json
    JsonOnly --> Published: POST /publish compiles .srs and writes pair
    Published --> Published: POST /publish recompiles new content
    JsonOnly --> JsonOnly: POST /rule-set/rename moves .json
    Published --> Published: POST /rule-set/rename moves .json and .srs
    JsonOnly --> Absent: DELETE removes .json and .srs
    Published --> Absent: DELETE removes .json and .srs
```

Lifecycle states of a bucket: create produces a json-only bucket, the first successful publish produces the pair, rename moves the pair, and delete removes both.

`GET /rule-set/index` lists the storage channel live (name plus `jsonSize`/`jsonTime`/`srsSize`/`srsTime`, no content, sorted by name) and is the console file tree's single source, so create/rename/delete are reflected automatically; `.srs`-only compile artifacts are hidden because they have no editable source. `POST /rule-set/create` writes `emptyBucketDoc` (`{version:1, rules:[]}`), and the editor blocks publishing an empty bucket with a `rules 为空` message, so a new bucket stays json-only until its first publish. `POST /rule-set/rename` is read-old → write-new → delete-old for `.json`, then the same for `.srs` when present (source missing 404, target exists 409, same name 400, stage-prefixed errors on failure). `DELETE /rule-set/<bucket>.json` tries both files, collects per-file errors into an `errors` array and always returns HTTP 200 — callers must inspect `ok`/`errors`, and deleting a bucket still referenced by router configs makes those routers fail their pulls. Console rename additionally scans router configs and the shared pool and syncs the old tag/url to the new name via check + apply, otherwise `rule_set` definitions would 404 at router start.

All bucket write endpoints share `bucketWriteAuth`: same-origin console requests pass through `publishAllowedOrigin` (Origin, else Referer, against `allowOrigins`), otherwise a key is required — `X-Vault-Key = VAULT_KEY` for `/publish`, or a key accepted by `routerAuth` (VAULT_KEY or any configured router's clash secret) for create/rename/delete. The site-wide `loginGate` also lets requests with a correct `X-Vault-Key` through, so `publish.sh` and `check.sh` are unaffected by single-password login.

The editor tracks unpublished changes per open tab: `baseline` is set on every successful fetch and on publish success, and dirty is `loaded && source !== baseline`. Switching between open tabs preserves each buffer; closing or reloading a dirty tab requires an explicit discard confirmation.

## Publish pipeline and read channels

```mermaid
sequenceDiagram
    participant Console
    participant Go as Go service /publish
    participant SB as Admin sing-box
    participant NAS as ShareFS NAS
    participant Router as Router sing-box
    Console->>Go: POST /publish bucket + content
    Go->>Go: auth, bucketRe, parseRules, share probe
    Go->>SB: rule-set compile in temp dir
    SB-->>Go: .srs bytes
    Go->>NAS: WriteFile bucket.json then bucket.srs
    Go-->>Console: 200 json/srs sizes + sha256 + 60s hint
    Router->>NAS: GET bucket.srs every 1m
    NAS-->>Router: .srs bytes on hash change
```

`handlePublish` runs in a fixed order: auth → bucket whitelist → `parseRules` → share-reachability probe (503 if down) → canonical JSON (`version:1`, 2-space indent, trailing newline) → `compileRuleSet` in a temp dir with the admin host's `sing-box` (2-minute timeout, stage-prefixed errors) → write `<bucket>.json` then `<bucket>.srs` → best-effort `logPublish` row in SQLite. Compilation finishes entirely in the temp directory before anything touches storage, and `ShareFS.WriteFile` writes a `.tmp-sbm` temp name then renames, so a failing compile never reaches routers and routers never pull a half-written file. Error semantics: 401 bad key, 400 body/bucket/rule problems, 503 share unreachable, 500 compile/write failure.

Bucket bytes are served through three read channels on the same ShareFS data: the public NAS/nginx entry (routers pull `.srs` here), the main service's `GET/HEAD /rule-set/<bucket>.{json,srs}` (whitelisted names, `no-store`), and a dedicated read-only file port (default `:9098`) that mounts only `/rule-set/*`, `/subscribe/*` and `/health` with permissive read-only CORS and no auth surface. `scripts/publish.sh` validates JSON locally then POSTs `{bucket, content-as-string}` with `X-Vault-Key`. `scripts/check.sh` asserts the chain: keyless `/publish` → 401, public `.srs` URLs for rs-tg/rs-media/bard-domains → 200, public `/edit/` → 404, and `/share/health` (with a login session) reports both the file channel and the public URL healthy.

## Ordering semantics & shadow buckets (runbook §2 / pitfall 20)

Routers evaluate `route.rules` top-down with first match wins; entries inside one bucket are OR-related; domains match via SNI sniffing and IPs via resolved addresses. A bucket's "position" is the position of its reference in `route.rules` (the runbook's 005…175 numbers). Shadow buckets (`rs-custom-2` at 011, `rs-openai-2` at 026, `rs-custom-3` at 033) hold one or two entries duplicated from main buckets, positioned so keyword-matched domains are intercepted at specific order points:

```mermaid
flowchart TD
    Start["route.rules top-down, first match wins"] --> P011["011 rs-custom-2 shadow"]
    P011 --> P014["014 bard: googleapis lands here"]
    P014 --> P026["026 rs-openai-2 shadow"]
    P026 --> P030["030 rs-iplc: youtube upload via IPLC"]
    P030 --> P033["033 rs-custom-3 shadow"]
```

Selected ordered positions around the shadow buckets; the full 005…175 table is in the runbook.

googleapis must land on bard/bard-domains at 014 before `rs-openai-2`, and youtube upload must hit `rs-iplc` at 030. Merging shadow entries back into main buckets or moving any bucket changes ordered-evaluation semantics and requires re-running domain+IP dual-dimension equivalence verification — a domain-only check misses IP-only effects (a telegram IP-range move once hijacked rs-tg). The console encodes the same discipline: `isIpRuleSetTag` classifies IP buckets by name (cn_ip, hk_ip, rs-ip-*, geoip-*), `ruleInsertPoint` places domain references before the first IP-bucket rule and IP references after the last, `previewRuleSetRef`/`addRuleSetRefs` share the preview and write paths, and `rule-selector`'s ↑↓ reordering pins the leading pure-action rules (sniff/hijack-dns/resolve) — reordering is a config-structure change requiring apply + restart.

Some rule-sets are deliberately local-only and never exist as NAS buckets: `cn_ip`/`hk_ip` at 064/065 are local `.srs` files on each router, alongside sniff/hijack-dns/clash_mode/port/ip_is_private, per-vendor IP ranges, self-signed domains and dns-in. Their content changes are outside `/publish`'s reach and go through `/router/apply`; converting `cn.srs`/`geoip-hk.srs` to remote is an open backlog item.

## The 60s remote-pull effect

Routers declare each bucket as a remote rule-set with `update_interval=1m` pointing at the public read-only URL, so a successful publish is restart-free and converges within about 60 seconds (router log `updated rule-set <bucket>`). sing-box decides refresh by content hash — touching a file without changing content does not trigger a re-pull, but recompilation always changes bytes — and the `/publish` response carries json/srs byte sizes, a sha256 prefix and the 60s hint.

## Cross-bucket tooling (server-side)

- **`GET /rule-set/search?q=&case=&regex=&limit=`** — keyword/regex search across all bucket `.json` sources; per-file match lists with **1-based UTF-16 line/col coordinates** ready for Monaco selection, capped at 2000 total / 100 per file with truncation flags. File texts are cached in-process keyed by (share, name, size, mtime) and evicted when a bucket disappears; zero-width regex matches are skipped defensively.
- **`GET/POST /rule-set/duplicates`** — whole-inventory duplicate analysis: **exact** duplicate groups (intra- and cross-bucket) and **covered** entries (a value already subsumed by a wider rule, e.g. a domain inside a matching `domain_suffix`), normalized per kind (IPs via `netip`; keyword checks capped at 2000 unique values and skippable). POST accepts unsaved editor **drafts** per bucket (whitelist-validated, size-capped) so the editor can check pre-publish state live. Results carry Monaco-addressable occurrences and a summary (buckets/entries scanned, group counts, elapsed ms).

## GeoIP source buckets (post-baseline refresh)

SagerNet's official `sing-geoip` now publishes binary `geoip.db`/`geoip-cn.db` rather than precompiled `.srs`. `POST /rule-set/geoip-refresh` (auth like `/publish`: same-origin or `X-Vault-Key`) accepts `countries` of `cn`/`hk` and deduplicates them in fixed order. `refreshOneGeoIP` downloads the pinned-release `.db` through the mirror list, runs the admin host's `sing-box geoip export <code> -f <db> -o <json>`, validates the export with `parseRules`, compiles it through `compileRuleSet`, normalizes JSON to the same `version:1` canonical form, and writes `<bucket>.json` + `<bucket>.srs` as a pair to `rs-cn-ip` (cn) / `rs-hk-ip` (hk). Download, export and compile all happen in a temp directory, so a failure never overwrites an existing bucket. The response reports per-country CIDR count, json/srs sizes, sha256 prefix and download source, with a 60s hint; the console's GeoIP panel posts selected countries and re-lists buckets on success.

The refresh only **publishes shared buckets — it does not add any router reference**. The new buckets appear in the console/shared pool as selectable sources and the user decides whether to reference them; local `cn_ip`/`hk_ip` rules on routers remain untouched.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — how content changes ship.
- [Rule Storage (ShareFS)](storage-sharefs.md) — where the pairs live.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the non-effect failure mode.
