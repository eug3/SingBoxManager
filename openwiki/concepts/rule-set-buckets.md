---
type: concept
title: Rule-Set Bucket Model
description: The domain model of a rule bucket — the .json/.srs pair in the NAS share, the name and four-key rule whitelists, publish-time validation and compilation, cross-bucket search and duplicate analysis, GeoIP .db refresh, the three read channels, and how the console composes and preserves rule_set references.
tags: [rule-sets, buckets, shadow-buckets, lifecycle, singbox, geoip]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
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
  - id: openwiki-source-8a3a1b7ae2012f55b79730f9
    resource: repo://web/console/src/app/config-pool-ops.ts
  - id: openwiki-source-6ca66ad6a256a03806f9f087
    resource: repo://web/console/src/app/rule-apply-batch.service.ts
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
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Rule-Set Bucket Model

A **rule bucket** is one unit of routing data shared by every router: a `<bucket>.json`
rule source plus the compiled `<bucket>.srs` binary, stored as a pair in the NAS rule
share (see [Rule Storage (ShareFS)](storage-sharefs.md)). Routers declare each bucket as
a `type: remote` rule-set and pull the `.srs` on their own schedule. The console and the
publish API only ever touch that pair. Everything else on this page follows from it: a
name whitelist so a write can never escape the share, a four-key rule schema so only
"pure" rule buckets are accepted, a compile step that must succeed before anything
reaches the NAS, and reference bookkeeping on the router configs that point at the pair.

## The pair and its naming whitelist

- `bucketRe = ^(rs-[a-z0-9-]+|bard-domains)$` and
  `rsFileRe = ^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$` in `service/config.go` —
  bucket names and file names are whitelisted so no request can address an arbitrary
  path on the share.
- Every bucket-facing surface validates the same whitelist before touching storage:
  `POST /publish`, `POST /rule-set/create` and `POST /rule-set/rename` check `bucketRe`;
  `GET /rule-set/<file>`, `DELETE /rule-set/<bucket>.json`, `GET /rule-set/index`,
  `GET /rule-set/search`, `GET|POST /rule-set/duplicates` and `POST /share/import` filter
  with `rsFileRe`. The console repeats the same regex client-side as `BUCKET_RE` in
  `rule-editor.ts` (also applied to bucket names restored from `localStorage`), and
  `scripts/publish.sh` repeats it as a shell `case` pattern.
- `.json` is the editable source of truth; `.srs` is the compile artifact. Both live in
  the same directory. `ShareFS.WriteFile` writes `<name>.tmp-sbm` and then renames, so a
  router can never pull a half-written file.

## The four rule keys

`ruleKeys` (`service/config.go`) admits exactly `domain`, `domain_suffix`,
`domain_keyword` and `ip_cidr`. `parseRules` enforces that shape: `rules` must be a
non-empty array of non-empty objects, keys must be in `ruleKeys`, each value must be a
non-empty array of non-empty strings, and every violation is reported with a
`rules[i]` index. Full `config.json` edits (rule order, outbounds, DNS) go through
`/router/*`, not `/publish`.

The server owns the canonical form: every publish emits
`{"version": 1, "rules": [...]}` with 2-space indent and a trailing newline. A
`version` field sent by the client is ignored and normalized, and `content` may be either
a JSON object or a JSON *string* — the latter exists for the CLI publish path.

## Validation and compilation on publish

`handlePublish` runs a fixed pipeline. Nothing touches the NAS until compilation
succeeds, so a failing bucket never reaches routers.

```mermaid
sequenceDiagram
    participant Console as Console editor
    participant CLI as publish.sh
    participant Svc as vault-edit
    participant SB as sing-box compiler
    participant FS as ShareFS
    participant Pub as Public read-only URL
    participant Router as Router sing-box

    Console->>Svc: POST /publish same-origin
    CLI->>Svc: POST /publish with X-Vault-Key
    Svc->>Svc: auth, then bucketRe, then parseRules
    Svc->>FS: List reachability probe
    Svc->>SB: rule-set compile in temp dir, 2 min timeout
    SB-->>Svc: srs bytes
    Svc->>FS: WriteFile bucket.json then bucket.srs
    Svc->>Svc: logPublish row in publish_log
    Svc-->>Console: json and srs sizes, sha256 prefix, 60s hint
    Router->>Pub: pull bucket.srs every 60s
    Pub->>FS: serve the share directory
```

*The publish path from either client through compilation to the routers' periodic pull.*

Order and failure semantics:

| Step | Failure |
|---|---|
| auth (console same-origin, else `X-Vault-Key`) | 401 `bad key` |
| limited JSON body decode | 400 `bad body: ...` |
| `bucketRe` | 400 `bad bucket name` |
| `parseRules` | 400 with the `rules[i]` message |
| share reachability probe (`List`) | 503 |
| canonical JSON + `compileRuleSet` | 500 with a stage-prefixed error |
| write `<bucket>.json`, then `<bucket>.srs` | 500 `write json` / `write srs` |

`compileRuleSet` runs `sing-box rule-set compile` inside a fresh temp directory under a
2-minute context timeout (a hung compiler is treated as a failure rather than hanging the
request), returns stage-prefixed errors (`tmp` / `write tmp` / `compile failed` / `read
srs`) and keeps only the last 400 bytes of compiler output. The response carries the
json/srs byte sizes, the first 16 hex characters of the `.srs` SHA-256, and a
"routers refresh within about 60 s" hint. Each success also appends a best-effort row to
the SQLite `publish_log` table (`logPublish` — a database failure only logs and never
affects the publish).

The console's instant pre-validation (`VaultService.validate`) mirrors the server's
schema: the same four-key `ALLOWED` set, non-empty string arrays, plus a `version === 1`
check the server does not perform (it rewrites `version` to 1). The editor additionally
blocks a bucket with zero rules before sending anything ("rules 为空：空桶不生成 .srs"),
which the server would also reject as `rules[] required`. Frontend acceptance is
therefore a fast pre-check, not a guarantee — the server re-validates on `/publish`.

### Rule-semantics equivalence invariant

Bucket *content* changes are restart-free, but changing the *shape* of the split — moving
entries between buckets, renaming buckets, or reordering `route.rules` — changes ordered
evaluation. Any restructuring must be re-verified on **both** dimensions, domain and IP:
an `ip_cidr`-only rule that moved is invisible to domain-only testing. The recorded
failure is a telegram IP block moved ahead of `rs-tg`, which silently stole its traffic
(runbook §5 pitfall 1). Buckets are OR-inside and evaluated in `route.rules` order with
first-match-wins; domains are matched from the sniffed SNI and IPs from the resolved
address, so a hit on either dimension counts.

## Lifecycle endpoints

`GET /rule-set/index`, `POST /rule-set/create`, `POST /rule-set/rename` and
`DELETE /rule-set/<bucket>.json` are the whole bucket lifecycle. All three write
endpoints share `bucketWriteAuth`: a console request passes through the same
`publishAllowedOrigin` whitelist `/publish` uses, and any other caller must present a
key accepted by `routerAuth` — `VAULT_KEY` or a configured router's clash secret.
`/publish` and `/rule-set/geoip-refresh` are slightly narrower for scripts: they compare
`X-Vault-Key` against `VAULT_KEY` only. The site-wide login gate lets a correct
`X-Vault-Key` through, so scripted publishing is unaffected by the single-password login.

- **`GET /rule-set/index`** lists the share directory live: name plus
  `jsonSize`/`jsonTime`/`srsSize`/`srsTime` per entry, no content read, sorted by name,
  503 if the share is unavailable. There is no hardcoded bucket list anywhere, so create,
  rename and delete show up immediately. The console's file tree treats this endpoint as
  its single source and filters with `hasJsonSource`, so `.srs`-only compile artifacts
  never appear (they have no editable source).
- **`POST /rule-set/create`** validates `bucketRe`, returns 409 if `<bucket>.json`
  already exists, and writes only `emptyBucketDoc` (`{"version": 1, "rules": []}`) — no
  `.srs`, because empty rules cannot compile. A new bucket therefore stays json-only
  until its first successful publish produces the pair.
- **`POST /rule-set/rename`** treats the pair as one unit: 400 for an invalid or
  unchanged name, 404 when the source `.json` is missing, 409 when the target exists.
  It moves `.json` by read-old → write-new → delete-old and then repeats for `.srs` if
  present, each step failing with a stage-prefixed 502 ("new json written but deleting
  the old one failed", and so on).
- **`DELETE /rule-set/<bucket>.json`** accepts only `.json` names (400 otherwise),
  attempts to remove `.json` then `.srs`, collects per-file failures into an `errors`
  array, and always answers HTTP 200 with `ok: true|false` — callers must inspect the
  body. Deleting a bucket that a router config still references makes that router fail
  its pull, and since sing-box pre-downloads every `rule_set` definition at startup, a
  404 URL is a startup failure.

### Console lifecycle and dirty tracking

The "规则编辑" tab's file tree drives the whole lifecycle: right-click on blank/root opens
create, right-click on a file row offers rename/delete through `ConfirmService` dialogs
that warn about pair deletion and dangling router references; `VaultService` wraps the
four endpoints; after each operation `initBuckets()` re-lists from `/rule-set/index`. A
deleted active bucket falls back to the first remaining bucket (or an emptied editor).

Rename is more than a file move. Before asking for confirmation, `scanBucketRefs`
counts `rule_set` definitions and references for the old tag on each router config and in
the shared rule pool, and the dialog states them. After the server renames the pair,
`syncRenameRefs` rewrites definitions (tag plus the URL file name) and rule references on
each affected router through `sing-box check` → apply, and rewrites the shared pool's
refs; if a backend fails, the rename has already happened and the console reports which
ones failed.

The editor keeps an unpublished-changes baseline per tab: `baseline` is set on every
successful fetch and on publish success, and `isTabDirty` is
`loaded && source !== baseline` (a loading tab is never dirty). Closing, closing others,
reloading or switching away from a dirty tab requires an explicit discard confirmation,
so tree navigation never silently loses edits.

## Cross-bucket analysis

Two read-only analysis endpoints operate on the `.json` sources of every bucket:

- **`GET /rule-set/search?q=&case=&regex=&limit=`** — keyword or regex search across all
  bucket sources. Returns per-file match lists with 1-based UTF-16 line/column
  coordinates (plus a trimmed preview window and UTF-16 highlight offsets) ready for
  Monaco selection, capped at 2000 total matches and 100 per file with truncation flags.
  Queries are limited to 200 characters, invalid regexes are rejected, and zero-width
  matches are skipped defensively. File texts are cached in-process keyed by
  (share description, name, size, mtime) and entries for vanished buckets are evicted on
  the next scan.
- **`GET|POST /rule-set/duplicates`** — whole-inventory duplicate analysis, explicitly
  guarded by `sessionOrKeyAuth` (login session or `X-Vault-Key`). It reports **exact**
  duplicate groups (intra-bucket, cross-bucket, or both) and **covered** entries — a
  value already subsumed by a wider rule, such as a domain inside a matching
  `domain_suffix`, an `ip_cidr` inside a larger prefix, or a `domain_keyword` containing a
  shorter one. Normalization is per kind (`netip` parsing for IPs); suffix and CIDR
  containment use tries, and keyword substring checks are skipped above 2000 unique
  keywords. Results carry Monaco-addressable occurrences plus a summary (buckets and
  entries scanned, group counts, elapsed ms, parse errors, truncation at 2000 items).
  `POST` accepts unsaved editor **drafts** per bucket (whitelist-checked and size-capped)
  so the editor can check pre-publish state live; the console feeds it every dirty tab and
  offers one-click removal of intra-bucket redundancy, which only mutates the editor
  buffer and never publishes.

## GeoIP `.db` → bucket refresh

`POST /rule-set/geoip-refresh` turns SagerNet's official binary GeoIP databases into
bucket pairs, because upstream now ships `geoip.db` / `geoip-cn.db` and no longer
publishes precompiled `.srs`. Auth matches `/publish` (console same-origin or
`X-Vault-Key`); the body is `{"countries": ["cn","hk"]}`, anything else is ignored and an
empty selection is a 400.

The mapping is fixed data (`geoipCountries`): `cn` → `geoip-cn.db` → `rs-cn-ip`,
`hk` → `geoip.db` → `rs-hk-ip`. Downloads go through the mirror prefix list with a direct
fallback and a 1 KB minimum so an error page cannot be mistaken for a database; the
release is pinned (`geoipRelease`) instead of following `latest`. Each country then goes
through `sing-box geoip export` (3-minute timeout), the exported rule document is
validated with the same `parseRules`, compiled with the same `compileRuleSet`, normalized
to the same canonical JSON, and written as a pair — all inside a temp directory, so a
failed export or compile never overwrites the existing bucket. Per-country results carry
country, bucket, CIDR count, json/srs sizes, SHA-256 prefix, the download source and any
error; the response is 200 with `ok: false` when some country failed.

The refresh only publishes shared buckets. It never touches a router config: the local
`cn_ip`/`hk_ip` rule-sets are left exactly as they are, and the new buckets simply appear
as options the user may reference.

## Reading buckets back out

Three read channels serve the same ShareFS data:

1. **The public NAS entry** — nginx serves the share directory at the public read-only
   URL; routers pull `.srs` from here. The NAS handle cache can serve the previous bytes
   for up to a minute after a publish.
2. **The main service's `GET|HEAD /rule-set/<bucket>.{json,srs}`** — `rsFileRe`
   whitelisted, `Cache-Control: no-store`, JSON or octet-stream content type,
   `Last-Modified` from the file mtime, explicit `Content-Length`, HEAD returning headers
   only, and 404 on a bad name or read error. It is inside the site-wide login gate, so
   the console reads it with its session cookie.
3. **The dedicated read-only file port** (default `:9098`, `filesListen`) — only
   `GET|HEAD` on `/rule-set/*` and `/subscribe/*.json` plus a minimal `/health`; no write
   endpoints, no auth surface, no directory browsing, `Access-Control-Allow-Origin: *`
   for read-only GETs, and plain-text 404s. Keeping it on its own port is what lets files
   face outward while `/edit`, `/router/*` and `/publish` stay private. The listener is
   hot-restarted when the share config is saved.

The main-service handler and the file-port handler share `writeRuleSetData`, so both
serve byte-identical responses.

## How the console composes `rule_set` references

The console encodes the ordering discipline in pure functions (`config-core.ts`,
re-exported by `config-ops.ts`):

- `isIpRuleSetTag` classifies a tag as IP-type **by name only** — the content of a remote
  `.srs` cannot be read — matching `cn_ip`, `hk_ip`, an `ip` segment (`rs-ip-*`,
  `xxx-ip`), or a `geoip-` prefix. `isIpRule` also treats explicit IP fields as IP
  conditions, and a rule referencing any non-IP bucket counts as a domain rule so it
  stays early.
- `ruleInsertPoint` places domain-bucket references before the first IP-bucket rule and
  IP references after the last one, falling back to just before `final`. It recognises
  only IP *buckets*, never safety pins such as `ip_is_private`, so a domain rule is never
  inserted ahead of those.
- `previewRuleSetRef` and `addRuleSetRefs` share one code path, so the dialog's "will be
  inserted at #N" preview matches what is actually written; several buckets become a
  single `{rule_set: [...], outbound}` rule (OR in sing-box).
- `rule-selector`'s ↑↓ reordering is a config-structure change (it needs apply plus
  restart) and pins the leading pure-action rules (`sniff`, `hijack-dns`, `resolve`) via
  `minMovable`, so sniffing can never be reordered behind routing.

Definitions are maintained separately from references (`config-pool-ops.ts`):
`ensureRuleSetDefs` generates missing
`{type: "remote", tag, format: "binary", url, update_interval: "1m"}` entries from the
inferred URL prefix; `staleRuleSetDefs` flags remote definitions whose URL bucket is no
longer in the NAS listing; `pruneRuleSetDefs` deletes unreferenced ones (an unreferenced
404 definition is still fatal because sing-box pre-downloads all definitions);
`retagRuleSetDefs` rewrites tag, URL and references on rename; `dropBrokenRuleSetRefs`
removes references to dead tags — and any rule left with no matcher — only when the user
explicitly opts into ignoring broken references. Applying a shared rule group runs the
same sequence (`rule-apply-batch.service`), blocking with an explicit reason when a stale
definition is still referenced.

### `rule_set` reference preservation in subscription composition

`composeSubscribeConfig` must keep a definition whenever **anything** in the composed
config references it, not only the group rules it generates. It collects the references
the groups contribute, then walks the template's `dns` subtree with
`collectRuleSetRefs` (DNS rules may reference buckets such as `geosite-cn`), takes the
union as the keep set, ensures those definitions exist, and prunes only definitions
outside it. Dropping a definition that `dns.rules` still references is a real outage: the
client aborts at startup with `initialize dns router: rule-set not found`.
`validateSubscribeConfig` repeats the check as a pre-flight, walking both `route.rules`
and `dns` for any reference without a definition and also checking DNS server, `dns.final`,
`detour` and route outbound links. When the template has no inferable remote prefix, the
stored public rule-set base is used to synthesize the definitions instead.

## Ordering semantics and shadow buckets on the routers

Routers evaluate `route.rules` **in order**, first match wins; buckets are OR-inside.
"Shadow buckets" (`rs-custom-2` at position 011, `rs-openai-2` at 026, `rs-custom-3` at
033) are position-preserving merge products holding one or two entries duplicated from
main buckets, whose only job is to intercept keyword-matched domains at a specific
sequence position — googleapis must land on bard/bard-domains at 014 before `rs-openai-2`,
and youtube upload must hit `rs-iplc` at 030. Merging shadow-bucket entries back into
main buckets, or moving any bucket, changes ordered-evaluation semantics; the rule
editor's hint bar restates the same warning.

Some rule-sets are deliberately local-only and never exist as NAS buckets: `cn_ip` and
`hk_ip` (positions 064/065) are local `.srs` files on each router, alongside the other
locally kept items (`sniff`, `hijack-dns`, `clash_mode`, `port`, `ip_is_private`,
per-vendor IP ranges, self-signed domains, `dns-in`). `/publish` cannot reach them —
changing them requires the `/router/apply` restart channel — and converting
`cn.srs`/`geoip-hk.srs` to remote remains an open backlog item.

## The 60 s remote-pull effect

Routers declare each bucket as a remote rule-set with `update_interval: 1m` pointing at
the public read-only URL, so a successful publish is live within about 60 seconds with no
restart and no downtime; the router logs `updated rule-set <bucket>`. sing-box decides
refresh by content hash, so touching a file without changing content does not trigger a
re-pull, while a recompile always changes bytes. The publish response carries the
json/srs sizes, the SHA-256 prefix and a 60 s hint.

## Operations scripts

- **`scripts/publish.sh`** — the CLI path: `VAULT_KEY` is read from the environment only,
  the bucket name is checked locally against the same whitelist shape, JSON syntax is
  validated with a local `python3` pass, and the body `{"bucket", "content"}` (content as
  a string) is assembled into a temp file and POSTed with `X-Vault-Key`. The server's
  string-content tolerance in `parseRules` exists for exactly this shape, so CLI and
  console publishes traverse identical validation and compilation.
- **`scripts/check.sh`** — link health. Unauthenticated assertions cover the login gate
  (both console origins redirect `/edit/` to `/login`, `/login` returns HTML, an API call
  without a key returns 401, `POST /publish` without a key returns 401, the Monaco loader
  redirects and `/share/health` returns 401); the public read-only entry is asserted
  unconditionally (public `/edit/` 404, public `/` 200, and the public `.srs` URLs for
  `rs-tg`, `rs-media` and `bard-domains` returning 200). With `LOGIN_PW` it also asserts
  the post-login page and assets and parses `/share/health` to require both the file
  channel and the public URL to be healthy; with `VAULT_KEY` it checks each router's
  clash-api and CORS preflight.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the operator-level flow for shipping a content change.
- [Rule Storage (ShareFS)](storage-sharefs.md) — where the pairs live and how the share is addressed.
- [Auth and CORS](auth-and-cors.md) — the origin whitelist, `X-Vault-Key` and the login gate.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab and its services.
- [Shared Node Pool](shared-node-pool.md) — the shared rule groups whose `refs` point at buckets.
- [Router Config Apply](../workflows/router-config-apply.md) — how config-structure changes (ordering, definitions) reach a router.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — verifying a publish took effect.
