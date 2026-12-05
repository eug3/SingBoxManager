---
type: concept
title: Rule-Set Bucket Model
description: How sing-box rule buckets are named, paired as .json/.srs, validated against four rule keys, searched and deduplicated, ordered with shadow buckets on routers, refreshed from official GeoIP .db files, and pulled by routers every 60s.
tags: [rule-sets, buckets, shadow-buckets, geoip, lifecycle, singbox]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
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
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Rule-Set Bucket Model

A *rule bucket* is a pure rule source file on the shared storage (the NAS share, see [Rule Storage (ShareFS)](storage-sharefs.md)) that is compiled to a binary `.srs` and pulled by every router as a remote rule-set. The console's "规则编辑" tab is the authoring surface; `/publish`, `/rule-set/*`, and `/rule-set/geoip-refresh` on the admin host are the write path. Full `route.rules` structure (references, order, local/inline content) is *not* bucket content — it goes through the `/router/*` apply/restart channel instead ([Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md)).

## Naming and structure invariants (enforced in code)

- Bucket names must match `^(rs-[a-z0-9-]+|bard-domains)$` (`config.go bucketRe`); `bard-domains` is the single legacy non-`rs-` bucket. Served files are further restricted by `rsFileRe` to `<bucket>.json`/`.srs`. Together these block arbitrary-path writes/reads on the share. The mapping is pinned by `TestBucketWhitelist`.
- `/publish` accepts only **pure rule buckets**: `parseRules` requires a non-empty `rules` array of non-empty objects whose keys are limited to the four `ruleKeys` — `domain`, `domain_suffix`, `domain_keyword`, `ip_cidr` — each a non-empty array of non-empty strings. Unknown keys and structural faults are rejected with a `rules[i]`-located message. `content` may be an object or a JSON string (the CLI shape), so the console and `scripts/publish.sh` traverse the same validation.
- The console's instant pre-validation (`VaultService.validate`) uses the **same four keys** (`ALLOWED`), plus a `version === 1` and `rules[]` check, for fast feedback; the server still re-validates on `/publish`. Frontend acceptance alone does not create or publish anything — only a successful `/publish` writes to storage.
- `.json` and `.srs` are written as a **pair**: `/publish` writes `.json` then `.srs`; rename/delete move/remove both; create writes only `.json` because empty rules cannot compile (`config.go`, `publish.go`, `buckets.go`, `files.go`).

## Authoring and lifecycle

`GET /rule-set/index` lists the storage directory live (name plus `jsonSize`/`jsonTime`/`srsSize`/`srsTime`, sorted by name, no content read), so create/delete/rename is reflected without a hardcoded list. The console file tree takes this endpoint as its single source and shows only buckets that have a `.json` source (`hasJsonSource`) — `.srs`-only compile artifacts have no editable source and are hidden.

| Endpoint | Behavior |
|---|---|
| `POST /rule-set/create` | Writes only `<bucket>.json` with `emptyBucketDoc` (`{version:1, rules:[]}`); no `.srs` (empty rules cannot compile). Rejects invalid names (400) and existing targets (409). |
| `POST /rule-set/rename` | Moves the `.json` via read-old → write-new → delete-old, then repeats for `.srs` if present. Source missing 404, target exists 409, same name 400; each step fails with a stage-prefixed 502 error. |
| `DELETE /rule-set/<bucket>.json` | Attempts to remove both `.json` and `.srs`, collecting per-file failures into an `errors` array and always returning HTTP 200 — callers must inspect `ok`/`errors`. Deleting a bucket still referenced by router configs makes those routers fail their pulls. |
| `POST /publish` | Validates, compiles in a temp dir, then writes the pair; see below. |

Reads are served through three channels backed by the same ShareFS data: the public NAS entry (nginx serves the directory; routers pull `.srs` here), the main service's `GET /rule-set/<bucket>.{json,srs}` (whitelist filenames, `no-store`, GET/HEAD), and a dedicated read-only file port (default `:9098`) mounting only `/rule-set/*`, `/subscribe/*` and `/health` with permissive read-only CORS and no auth surface, keeping "files outward" separate from the private console.

All three bucket write endpoints (create, rename, delete) share `bucketWriteAuth`: console same-origin requests pass via `publishAllowedOrigin` (the same whitelist as `/publish`), everyone else needs a key accepted by `routerAuth` (`VAULT_KEY` or any configured router's clash secret). `/publish` itself accepts same-origin or `X-Vault-Key == VAULT_KEY`. The site-wide login gate `loginGate` also lets any request with a correct `X-Vault-Key` through, so `publish.sh` and `check.sh` are unaffected by the single-password login.

The rule editor's tree drives the lifecycle: right-click on blank/root opens create, right-click on a file row offers rename/delete (with confirmation dialogs warning about pair deletion and dangling router references); `VaultService` wraps the endpoints, and after each operation `initBuckets()` re-lists from `/rule-set/index`. A deleted current bucket falls back to the first remaining bucket (or an emptied editor); a renamed current bucket switches to the new name and reloads. The editor tracks an unpublished-changes baseline: it is set on every successful fetch and publish, dirty is computed as `source !== baseline`, and each open tab keeps its own draft when switching between buckets. An explicit confirmation guards *destructive* operations on a dirty tab — closing it, closing the others, or reloading it from NAS — so unsaved edits are not silently discarded.

## Publish pipeline and the 60s pull cycle

`handlePublish` runs a fixed order: auth (same-origin whitelist or `X-Vault-Key`) → bucket-name whitelist → `parseRules` → share reachability probe (503 if down) → canonical JSON output (`version 1`, 2-space indent, trailing newline) → `compileRuleSet` with the admin host's `sing-box` in a temp dir → write `<bucket>.json` then `<bucket>.srs` as a pair → `logPublish` trail to SQLite. Compilation happens entirely in a temp directory before anything touches the share, so a failing bucket never reaches routers; ShareFS `WriteFile` is temp-name-then-rename (`.tmp-sbm`), so routers never pull a half-written file. Errors are script-consumable: 401 bad key, 400 body/bucket/rule-structure, 503 share unreachable, 500 compile/write failure. Every successful publish appends a best-effort `publish_log` row (bucket, json/srs bytes, sha256 prefix, ts); a failed log write never fails the publish.

```mermaid
sequenceDiagram
    participant Admin as Console or CLI
    participant Service as vault-edit on admin host
    participant Share as ShareFS buckets
    participant Router as Each router sing-box

    Admin->>Service: POST /publish (bucket, content)
    Service->>Service: auth, whitelist, parseRules, canonical JSON
    Service->>Service: compile .srs in temp dir
    Service->>Share: write .json then .srs (temp then rename)
    Service-->>Admin: 200 with sizes, sha256 prefix, 60s hint
    loop about every 60s
        Router->>Share: GET remote rule-set .srs
        Share-->>Router: bytes (or unchanged hash)
        Router->>Router: log updated rule-set when hash changes
    end
```

*Caption: Publish compiles before touching the share, and each router independently pulls the new `.srs` on its 1m interval; content-hash comparison makes an unchanged touch a no-op.*

Routers declare each bucket as a remote rule-set with `update_interval=1m` pointing at the public read-only URL, so within about 60 seconds of a successful publish every router pulls the new `.srs` (log line `updated rule-set <bucket>`). Refresh has zero downtime and needs no restart. sing-box decides refresh by content hash — touching a file without changing content triggers no re-pull, but recompilation always changes bytes. The `/publish` response carries the json/srs byte sizes and sha256 prefix plus a 60s hint. NAS/nginx may serve a cached copy for 0–60s after publish.

## GeoIP .db → bucket refresh

Since SagerNet's `sing-geoip` now ships binary `geoip.db` / `geoip-cn.db` instead of prebuilt `.srs`, `POST /rule-set/geoip-refresh` performs a one-click refresh of the shared IP buckets. It is authenticated like `/publish` (same-origin or `X-Vault-Key`), accepts `{"countries":["cn","hk"]}` (unknown/deduplicated entries are ignored, at least one valid country required), and returns per-country results with `cidrs`, json/srs bytes, sha256 prefix, the matched download source, and any per-bucket error plus a 60s hint.

For each country `refreshOneGeoIP` runs entirely in a temp directory:

1. **Pinned download** — `geoipRelease` is a fixed verified tag (`20261112`), so `geoipDownloadURL` builds a stable GitHub release URL rather than drifting with `latest`. `fetchGeoIPDB` tries each `versionMirrors()` prefix in turn (last empty entry = direct) with a UA header, requires HTTP 200 and at least 1 KB (the ~215 KB `geoip-cn.db` is too small for the 1 MB floor used elsewhere), and records which mirror prefix served the file.
2. **Export** — `exportGeoIPRules` runs `sing-box geoip export <code> -f <db> -o <json>` under a 3-minute timeout, producing `{"version":2,"rules":[{"ip_cidr":[...]}]}`; the output is fed through `parseRules`, so it must satisfy the same four-key rule, and the CIDR count is tallied.
3. **Compile and canonicalize** — `compileRuleSet` (the same chain `/publish` uses) produces `.srs`; the rules are re-parsed and re-emitted as canonical JSON (`version 1`, 2-space indent, trailing newline) to match `/publish` exactly.
4. **Pair write-back** — only after export and compile succeed does it `List()` the share, write `<bucket>.json` then `<bucket>.srs`, then report sizes/sha. Failures at any stage set a per-bucket `error` and leave the old bucket intact.

The mapping is fixed and unit-tested (`geoip_test.go`): `cn` → `geoip-cn.db` → `rs-cn-ip`, `hk` → `geoip.db` → `rs-hk-ip`; both bucket names must pass `bucketRe`. The operation **publishes only, never auto-references**: the new/updated buckets simply appear in the console and shared rule pool for the user to reference — router config (`cn_ip`/`hk_ip` local rule-sets) is untouched, and the already-published buckets still converge via the 60s pull. The console exposes CN/HK toggles and a "⬇ 一键更新共享桶" button in the rule-editor footer; on success it re-lists buckets (and re-runs dedup if open).

## Ordering semantics and shadow buckets (runbook §2)

Routers evaluate `route.rules` **in order** with first match wins (35/37 rules in production); entries inside one bucket are OR-related, domains match via SNI sniffing and IPs via resolved addresses. A bucket's "position" is the position of its reference in `route.rules`; the runbook §2 table's 005…175 numbers are exactly this evaluation order (action rules → private/single-IP direct → domain buckets 005–036 → `cn_ip`/`hk_ip` 064/065 → late domain buckets 073+ → final).

"Shadow buckets" (`rs-custom-2` at position 011, `rs-openai-2` at 026, `rs-custom-3` at 033) are position-preserving merge products holding one or two entries duplicated from main buckets, existing so keyword-matched domains get intercepted at a specific sequence point (googleapis must land on bard/`bard-domains` at 014 before `rs-openai-2`; youtube upload must hit `rs-iplc` at 030). Merging shadow-bucket entries back into main buckets or moving any bucket changes ordered-evaluation semantics.

Historical pitfall enforced as procedure: any restructuring must re-run the domain+IP dual-dimension equivalence check, because order changes can be invisible to domain-only tests — a telegram IP-range move once hijacked `rs-tg` traffic, and pure `ip_cidr` ordering is exactly the class domain-only verification misses.

The console encodes this discipline into tooling: `config-ops` re-exports the pure config functions from `config-core`/`config-tun`/etc.; `isIpRuleSetTag` classifies IP-type buckets by name only (`cn_ip`, `hk_ip`, `rs-ip-*`, `geoip-*`), `ruleInsertPoint` places domain-bucket references before the first IP-bucket rule and IP references after the last one, and `previewRuleSetRef`/`addRuleSetRefs` keep preview and write on the same code path. `rule-selector`'s ↑↓ reordering is a config-structure change (requires apply+restart) that pins the leading pure-action rules (sniff/hijack-dns/resolve) so sniffing can never be reordered behind routing.

Some rule-sets are deliberately local-only and never exist as share buckets: `cn_ip` and `hk_ip` (positions 064/065) live as local `.srs` files on each router, alongside locally-kept items (sniff, hijack-dns, `clash_mode`, `port`, `ip_is_private`, per-vendor IP ranges, self-signed domains, `dns-in`). Their content changes are outside `/publish`'s reach and require the `/router/apply` restart channel; converting `cn.srs`/`geoip-hk.srs` to remote remains an open backlog item. (The GeoIP refresh writes *new shared* `rs-cn-ip`/`rs-hk-ip` buckets; it does not convert the routers' local `cn_ip`/`hk_ip`.)

## Cross-bucket search and duplicate tooling

- **`GET /rule-set/search?q=&case=&regex=&limit=`** (`buckets.go`) — keyword/regex search across all bucket `.json` sources; returns per-file match lists with **1-based UTF-16 line/col coordinates** (`Col = utf16Len(line[:start]) + 1`) ready for Monaco selection, capped at 2000 total / 100 per file with truncation flags. Keyword length is capped at 200 chars; zero-width regex matches are skipped defensively. File texts are cached in-process keyed by (share, name, size, mtime) and evicted when a bucket disappears. The console overlays results from dirty (unsaved) editor drafts via `mergeSearchWithDrafts`/`searchBucketText` in `rule-editor-model.ts`, keeping the same UTF-16 coordinate convention.
- **`GET/POST /rule-set/duplicates`** (`buckets_dedup.go`) — whole-inventory duplicate analysis with a four-layer algorithm: normalized hash index for **exact** duplicates (intra- and cross-bucket), a reversed-domain-suffix Trie and an IPv4/IPv6 binary-prefix Trie for **covered** entries (a value subsumed by a wider rule, e.g. a domain inside a matching `domain_suffix`, or a CIDR inside a larger network), and keyword substring containment. Values are normalized per kind (domains lowercased/trimmed, IPs parsed via `netip` and masked); the keyword layer is skipped above 2000 unique values and results are capped at 2000 items. `parseRuleBucketEntries` uses a streaming JSON decoder plus `utf16Len` to emit Monaco-addressable occurrences. Both endpoints require `sessionOrKeyAuth` (login session or `X-Vault-Key`). POST accepts unsaved editor **drafts** per bucket (whitelist-validated, size-capped) so the editor can check pre-publish state live. Results carry a summary (buckets/entries scanned, group counts, elapsed ms, skip/truncate flags). The console groups/filters these results and offers a safe one-click intra-bucket cleanup that refuses to empty `rules[]`.

## Health check

`scripts/check.sh` asserts the bucket chain end-to-end: the public `.srs` URLs for `rs-tg`/`rs-media`/`bard-domains` return 200, keyless `/publish` is rejected 401, unauthenticated `/edit/` → 302 and API → 401 through the login gate, and `/share/health` reports both the file channel and the public URL healthy.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — how content changes ship.
- [Publish Subscription](../workflows/publish-subscription.md) — the parallel client-config publish path.
- [Rule Storage (ShareFS)](storage-sharefs.md) — where the pairs live.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the non-effect failure mode.
- [Persistence (SQLite)](persistence-sqlite.md) — `publish_log` and config storage.
