---
type: concept
title: Rule-Set Bucket Model
description: The domain model of rule buckets — naming whitelist, .json/.srs pairing, the four allowed rule keys, cross-bucket search and duplicate detection, ordering/shadow-bucket semantics on routers, the 60s remote-pull effect, GeoIP refresh, and bucket lifecycle (create/rename/delete, local-only rule-sets).
tags: [rule-sets, buckets, shadow-buckets, lifecycle, geoip, singbox]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Rule-Set Bucket Model

## Naming & structure invariants (enforced in code)

- Bucket names must match `^(rs-[a-z0-9-]+|bard-domains)$`
  (`config.go bucketRe`) — prevents arbitrary-path writes to the NAS.
  `bard-domains` is the single legacy non-`rs-` bucket.
- `/publish` accepts only the four `ruleKeys` (`domain`,
  `domain_suffix`, `domain_keyword`, `ip_cidr`) with non-empty string
  arrays (`parseRules` per-index errors, rejecting unknown keys).
- `.json` and `.srs` are written as a **pair**; rename/delete move
  both (`buckets.go`, `files.go`), and create writes only `.json` (empty rules
  can't compile).

Every bucket-facing surface validates the same whitelist before touching
storage: `POST /publish` and `POST /rule-set/create|rename` check `bucketRe`;
`GET /rule-set/*` and `DELETE /rule-set/<bucket>.json` and `POST /share/import`
check `rsFileRe`; and the console repeats the same regex client-side
(`BUCKET_RE` in `rule-editor.ts`) before calling the server.

The console's instant pre-validation (`VaultService.validate`) uses the same
four-key set (`ALLOWED`) as the server — frontend acceptance is a subset of
server validation, not a wider set.

## Ordering semantics & shadow buckets (runbook §2)

Routers evaluate `route.rules` **in order** (first match wins); buckets are
OR-inside. "Shadow buckets" (`rs-custom-2` at position 011, `rs-openai-2`
at 026, `rs-custom-3` at 033) are position-preserving merge products holding
one or two entries duplicated from main buckets. Their only job is to
intercept keyword-matched domains at a **specific sequence position**
(e.g. googleapis must land on `bard`/`bard-domains` at 014 before
`rs-openai-2`; youtube upload must hit `rs-iplc` at 030). Merging
shadow-bucket entries back into main buckets or moving any bucket changes
ordered-evaluation semantics — any restructuring requires re-running the
domain+IP dual-dimension equivalence check (the historical pitfall:
IP-only rules give a false pass under domain-only testing). The console's
rule-editor hint bar restates the same warning.

Some rule-sets are deliberately **local-only** and never exist as NAS
buckets: `cn_ip` and `hk_ip` (positions 064/065) live as local `.srs` files
on each router, alongside locally-kept items (sniff, hijack-dns, clash_mode,
port, ip_is_private, per-vendor IP ranges, self-signed domains, dns-in).
Their content changes are outside `/publish`'s reach and require the
`/router/apply` restart channel. Converting `cn.srs`/`geoip-hk.srs` to
remote remains an open backlog item.

The console encodes the ordering discipline into tooling: `config-core.ts`'s
`isIpRuleSetTag` classifies IP-type buckets by name only (cn_ip, hk_ip,
rs-ip-*, geoip-*), `ruleInsertPoint` places domain-bucket references before
the first IP-bucket rule and IP references after the last one,
`previewRuleSetRef`/`addRuleSetRefs` keep preview and write on the same code
path, and rule-selector's ↑↓ reordering is a config-structure change
(requires apply+restart) that pins the leading pure-action rules
(sniff/hijack-dns/resolve) so sniffing can never be reordered behind routing.

## The 60s remote-pull effect

Routers pull remote rule-set URLs every ~60 s (`update_interval=1m`),
detecting content changes by hash — so publishes are **restart-free**,
but touch-without-change is a no-op (坑2). Recompilation always changes bytes.

## Publish pipeline (publish.go)

The publish pipeline runs in a fixed order in `handlePublish`:
auth (same-origin whitelist or `X-Vault-Key` = `VAULT_KEY`) →
bucket-name whitelist (`bucketRe`) → `parseRules` →
share reachability probe (503 if down) →
canonical JSON output (`version: 1`, 2-space indent, trailing newline) →
compile `.srs` with the admin host's `sing-box` in a temp dir (2-minute timeout) →
write `<bucket>.json` then `<bucket>.srs` as a pair →
`logPublish` trail to SQLite.

Compilation happens entirely in a temp directory before anything touches the
NAS, so a failing bucket never reaches routers; ShareFS `WriteFile` is
temp-name-then-rename (`.tmp-sbm`) so routers never pull a half-written file.

Rule-bucket writes are authorized independently of router clash secrets:
`/publish` and the create/rename/delete endpoints pass requests whose
Origin/Referer matches the console's `allowOrigins` whitelist
(`publishAllowedOrigin`, shared via `bucketWriteAuth`); all other callers
must present `X-Vault-Key` equal to `VAULT_KEY` (`/publish`) or a key
accepted by `routerAuth` (`VAULT_KEY` or any configured router's clash
secret). The site-wide login gate `loginGate` also lets any request with a
correct `X-Vault-Key` through, so `publish.sh` and `check.sh` are unaffected
by the single-password login.

## Read channels (files.go / files_server.go)

Bucket bytes are served through three read channels backed by the same
ShareFS data:

1. The **public NAS entry** (nginx serves the share directory; routers
   pull `.srs` here).
2. The **main service's** `GET /rule-set/<bucket>.{json,srs}` (same-origin
   console reads, whitelist filenames, `no-store`, GET/HEAD).
3. The **dedicated read-only file port** `:9098` which mounts only
   `/rule-set/*` and `/health` (plus `/subscribe/*`) with permissive
   read-only CORS (`Access-Control-Allow-Origin: *`) and no auth surface,
   keeping "files outward" separate from the private console.

## Cross-bucket tooling (server-side)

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

## GeoIP refresh (geoip.go)

**`POST /rule-set/geoip-refresh`** — body: `{"countries":["cn","hk"]}`

One-click GeoIP database refresh from SagerNet official releases:

1. **Fixed release**: `geoipRelease = "20261112"` — no `latest` drift.
2. **Mapping**: `cn` → `geoip-cn.db` → `rs-cn-ip`; `hk` → `geoip.db` → `rs-hk-ip`.
3. **Download**: tries mirrors in order (`versionMirrors()`), falls back to direct GitHub.
4. **Export**: runs `sing-box geoip export <country> -f <db> -o <out>` (3-minute timeout).
5. **Validation**: passes through `parseRules` + `compileRuleSet`.
6. **Pair write**: writes `<bucket>.json` + `<bucket>.srs` atomically.
7. **Publish-only**: new buckets appear in the console file tree but are **not**
   auto-referenced in any router config — the user decides whether to reference them.

Auth: same as `/publish` (VAULT_KEY or same-origin console).

## Lifecycle endpoints (buckets.go / files.go)

`GET /rule-set/index` (live directory listing → frontend file tree),
`POST /rule-set/create`, `POST /rule-set/rename`, `DELETE
/rule-set/<bucket>.json` — all write ops share `bucketWriteAuth`
(same-origin page or key). The rule editor's tree lists only buckets
with a `.json` source (`.srs`-only compile artifacts are hidden via
`hasJsonSource`).

- **Create** writes only `.json` with `emptyBucketDoc` (`{version:1, rules:[]}`).
  The console blocks publishing an empty bucket with an explicit "rules 为空" message.
- **Rename** treats the `.json`/`.srs` pair as one unit: read-old → write-new → delete-old
  for each file (source missing 404, target exists 409, same name 400).
  The console scans router configs and shared pool references, then syncs them
  (tag + url) via `retagRuleSetDefs` after the rename.
- **Delete** attempts to remove both files, collecting per-file errors into an
  `errors` array while always returning HTTP 200 — callers must inspect `ok`/`errors`.

The `'规则编辑'` main tab's file tree is the console's only driver of the
bucket lifecycle: right-click on blank/root opens create, right-click on a
file row offers rename/delete (via `ConfirmService` dialogs that warn about
pair deletion and dangling router references), `VaultService` wraps the four
endpoints, and after each operation `initBuckets()` re-lists from `/rule-set/index`.

The editor tracks an unpublished-changes baseline: `baseline` is set on every
successful fetch and on publish success, `dirty` is computed as
`source !== baseline`, and closing/switching a dirty tab requires an explicit
discard confirmation — so the tree navigation never silently loses edits.

## Health check script (scripts/check.sh)

`check.sh` asserts the bucket chain end-to-end:
- Keyless `POST /publish` is rejected 401.
- The public `.srs` URLs for `rs-tg`/`rs-media`/`bard-domains` return 200.
- `/share/health` (when logged in) reports both the file channel and public URL healthy.

The CLI publish path `scripts/publish.sh` validates JSON syntax locally, then
POSTs `{bucket, content-as-string}` with `X-Vault-Key` to `/publish` — the
server's string-content tolerance in `parseRules` exists exactly for this shape.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — how content changes ship.
- [Rule Storage (ShareFS)](storage-sharefs.md) — where the pairs live.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab.
- [Service Modules](../architecture/service-modules.md) — the Go module layout.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the non-effect failure mode.
