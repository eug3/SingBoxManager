---
type: concept
title: Rule-Set Bucket Model
description: What a rule-set bucket is — the name whitelist, the .json source vs compiled .srs pair, the four legal rule keys, the 60-second remote pull, ordering and shadow-bucket semantics, the lifecycle endpoints and console editor behavior, the GeoIP .db refresh path, and the cross-bucket search/dedup tooling.
tags: [rule-sets, buckets, shadow-buckets, lifecycle, geoip, singbox]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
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
  - id: openwiki-source-5a0e0820a95d1e4febbd4d86
    resource: repo://web/console/src/app/rule-set-dialog.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Rule-Set Bucket Model

## What a bucket is

A **rule-set bucket** is a named pair of files on the rule share:

| File | Role |
|---|---|
| `<bucket>.json` | The editable source — `{"version": 1, "rules": [...]}` |
| `<bucket>.srs` | The sing-box binary compiled from that source; this is what routers pull |

Both halves are validated against whitelists in `service/config.go`:

- `bucketRe = ^(rs-[a-z0-9-]+|bard-domains)$` — legal *bucket names*;
- `rsFileRe = ^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$` — legal *file names*.

These regexes are the reason a bucket operation can never become an arbitrary
path write onto the NAS, so they are repeated at every boundary rather than
being checked once:

- `bucketRe` guards `POST /publish`, `POST /rule-set/create`,
  `POST /rule-set/rename` (both `from` and `to`), the draft keys of
  `POST /rule-set/duplicates`, and the rule-simulation bucket stem.
- `rsFileRe` guards `GET /rule-set/*`, `DELETE /rule-set/<bucket>.json`, the
  `/rule-set/index` directory scan, the `/rule-set/search` target list, and
  `POST /share/import` (only whitelisted pair files get copied to the local
  dir).
- The console repeats the same pattern client-side as `BUCKET_RE`
  (`rule-editor.ts`) before it calls the server, and `scripts/publish.sh`
  repeats it as a shell `case`.
- Subscriptions reuse the bucket pattern as a *reserved-name* guard
  (`subscribeReservedRe` in `subscribe.go`), so a subscription can never shadow
  a bucket file.

A bucket's source document is deliberately tiny. `parseRules` in
`service/publish.go` accepts only the four `ruleKeys` declared in
`config.go` — `domain`, `domain_suffix`, `domain_keyword`, `ip_cidr` — each
mapping to a **non-empty array of non-empty strings**, and reports per-index
errors (`rules[2]: unknown key "port"`). `rules` must be a non-empty array of
non-empty objects. Anything else — route-level fields, other matchers, full
`config.json` edits — is rejected here and belongs to the `/router/*` config
channel instead.

`.json` and `.srs` are treated as **one unit** everywhere: publish writes both,
rename moves both, delete removes both. Only *create* writes a lone `.json`,
because empty rules cannot be compiled.

## The 60-second remote-pull effect

Routers declare each bucket as a **remote** rule-set (`update_interval: 1m`)
pointing at the public read-only URL, so publishing is zero-downtime and
restart-free: within roughly 60 seconds of a successful publish every router
re-pulls the new `.srs` (router log line `updated rule-set <bucket>`). The
`/publish` response returns the json/srs byte sizes, a 16-hex-character sha256
prefix of the `.srs`, and a `hint` stating the ~60 s window.

sing-box decides whether to re-fetch by **content hash**, so touching a file
without changing bytes is a no-op on routers, while a recompile always changes
bytes. NAS-side handle caching (nginx keeps handles ~1 min) means a freshly
published URL can still serve the old bytes for a short window.

## The three read channels

Bucket bytes are served from the same ShareFS data through three surfaces:

1. **The public NAS entry** — nginx serves the share directory (the
   `rule-set/*.json|*.srs` files); this is where routers pull from.
2. **The main service, `GET /rule-set/<bucket>.{json,srs}`** (`files.go`) —
   whitelisted file name, `Cache-Control: no-store`, explicit `Content-Length`,
   `Last-Modified`, GET/HEAD only. Used by the same-origin console. Because the
   whole site sits behind the login gate, this read needs a session cookie or
   `X-Vault-Key`.
3. **The dedicated read-only file port `:9098`** (`files_server.go`,
   `FILES_LISTEN`) — mounts only `GET/HEAD /rule-set/<bucket>.{json,srs}`,
   `GET/HEAD /subscribe/<name>.json` and a minimal `/health`; everything else
   404s. No write surface, no auth surface, no directory listing,
   `Access-Control-Allow-Origin: *` for reads. This is the "files outward,
   console inward" split.

Both HTTP surfaces share `writeRuleSetData`, so their bytes and headers are
identical.

## Publishing (model-level summary)

`POST /publish` runs a fixed pipeline (full stage-by-stage semantics live in
[Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md)):

```
auth → bucket-name whitelist → parseRules → share reachability probe (503)
     → canonical JSON (version 1, 2-space indent, trailing newline)
     → compile .srs with the admin host's sing-box in a temp dir (2-minute timeout)
     → write <bucket>.json then <bucket>.srs
     → publish_log row in SQLite → JSON response
```

Compilation happens entirely in a temp directory before anything touches the
NAS, so a bucket that fails to compile never reaches routers. ShareFS
`WriteFile` is temp-name-then-rename (`<path>.tmp-sbm`), so a router never
pulls a half-written file. `logPublish` is best-effort: a broken database only
logs and never fails the publish.

## Lifecycle endpoints and authorization

| Endpoint | Handler | Authorization |
|---|---|---|
| `GET /rule-set/index` | `buckets.go` | site login gate (session cookie or `X-Vault-Key`) |
| `GET /rule-set/search` | `buckets.go` | site login gate |
| `GET/POST /rule-set/duplicates` | `buckets_dedup.go` | explicit `sessionOrKeyAuth` (session or `X-Vault-Key`) |
| `POST /rule-set/create` | `buckets.go` | `bucketWriteAuth` |
| `POST /rule-set/rename` | `buckets.go` | `bucketWriteAuth` |
| `DELETE /rule-set/<bucket>.json` | `files.go` | `bucketWriteAuth` |
| `POST /publish` | `publish.go` | page origin, or `X-Vault-Key` = `VAULT_KEY` |
| `POST /rule-set/geoip-refresh` | `geoip.go` | page origin, or `X-Vault-Key` = `VAULT_KEY` |

Rule-bucket writes are authorized **independently of router clash secrets**.
`publishAllowedOrigin` (also used by `bucketWriteAuth`) treats a request as
trusted when its `Origin` — or, failing that, its `Referer` — matches the
console's `allowOrigins` whitelist: if you can open the console page, you may
edit buckets. Non-browser callers must send a key: `/publish` and
`/rule-set/geoip-refresh` compare against `VAULT_KEY` only, while the three
bucket write endpoints go through `bucketWriteAuth`, which falls back to
`routerAuth(w, r, "")` and therefore also accepts any configured router's clash
secret. The site-wide `loginGate` independently lets any request carrying a
correct `X-Vault-Key` through, which is why `scripts/publish.sh` and
`scripts/check.sh` keep working under the single-password login; browsers rely
on the session cookie instead.

### `GET /rule-set/index` — the live directory listing

The index reads the share directory on every call instead of returning a
hardcoded list, so bucket create/rename/delete is reflected automatically. It
returns `{ok, dir, buckets:[…]}` where each entry carries `name` plus whichever
of `jsonSize`/`jsonTime`/`srsSize`/`srsTime` exist, sorted by name; contents are
never read, and an unreachable share yields **503**. The console's file tree
treats this endpoint as its single source (`bucketSource` = `nas`) and filters
with `hasJsonSource`, so `.srs`-only compile artifacts (and buckets whose
`.json` disappeared) never appear as editable rows.

### Create, rename, delete

- **Create** writes only `<bucket>.json` containing `emptyBucketDoc`
  (`{\n  "version": 1,\n  "rules": []\n}\n`). No `.srs` is produced, because
  empty rules cannot compile; a duplicate name returns **409**. The console also
  refuses to publish a bucket with zero rules (`rules 为空：空桶不生成 .srs，先加
  规则再发布`), so a new bucket stays json-only until its first successful
  publish creates the pair.
- **Rename** treats the pair as one unit: `400` on identical names, `404` when
  the source `.json` is missing, `409` when the target exists, then
  read-old → write-new → delete-old for `.json` and the same for `.srs` if it
  exists. Each step fails with a stage-prefixed message (e.g. "new json written
  but deleting the old one failed").
- **Delete** accepts only `<bucket>.json`, attempts both `.json` and `.srs`,
  collects per-file failures into an `errors` array, and **always returns HTTP
  200** — callers must inspect `ok`/`errors`. Deleting a bucket still referenced
  by a router config makes that router's pulls fail.

### Console bucket management

The "规则编辑" tab drives the whole lifecycle from its file tree: right-click on
blank space/root opens create, right-click on a file row offers rename/delete,
and every operation is confirmed through `ConfirmService` dialogs (delete warns
that both files go and that dangling router references will break pulls).

After each operation `initBuckets()` re-lists from `/rule-set/index`: a deleted
current bucket falls back to the first remaining bucket (or an emptied editor),
a renamed current bucket switches to the new name and reloads if needed, and a
newly created bucket opens immediately.

Rename is more than a file move in the console: before renaming it scans every
live backend's `config.json` plus the shared rule pool for definitions and
references to the old name, and after the rename it retags those `rule_set`
definitions and references (tag **and** url filename) on each affected router —
`sing-box check` then `apply` per router — and rewrites shared-pool refs. The
rationale is visible in the code: the rule-set URL is built from the tag, so a
stale reference becomes a 404 that makes sing-box fail its startup pre-download
and the router restart fail. Failures are surfaced per router in the editor's
error line.

### Unpublished-changes baseline

Each open tab keeps its own buffer, so switching buckets never discards edits.
A tab records a `baseline` set on every successful fetch and again on publish
success; `isTabDirty` is `loaded && source !== baseline`. Dirty state is what
gates destructive actions with an explicit confirmation: closing a tab,
"close other tabs", and re-fetching over the buffer. Tab order and the last
selected bucket persist in `localStorage` (`vaultOpenTabs`, `vaultBucket`).

## GeoIP `.db` → bucket refresh

SagerNet's official `sing-geoip` releases now ship only binary `.db` files, no
precompiled `.srs`. `POST /rule-set/geoip-refresh` (`service/geoip.go`)
regenerates the shared buckets from those databases:

- **Fixed release.** The upstream version is pinned (`geoipRelease =
  "20261112"`, `geoipBaseURL` built from it) so repeated refreshes cannot drift
  with `latest`.
- **Country → bucket map.** `geoipCountries` holds only two entries: `cn` →
  `geoip-cn.db` → `rs-cn-ip`, and `hk` → `geoip.db` → `rs-hk-ip`. The request
  body is `{"countries":["cn","hk"]}`; unknown or duplicate codes are dropped,
  and an empty result is a 400.
- **Download.** `fetchGeoIPDB` walks the configured mirror prefixes (the last
  entry empty = direct) and rejects anything under 1 KB, so an error page or
  empty body cannot be mistaken for a database — note it deliberately does not
  apply the 1 MB floor used by the sing-box version cache, since
  `geoip-cn.db` is only ~215 KB.
- **Export.** `sing-box geoip export <country> -f <db> -o <json>` with a
  3-minute timeout; the output is `{"version":2,"rules":[{"ip_cidr":[…]}]}`.
- **Reuses the publish chain.** The exported JSON goes through `parseRules`,
  `compileRuleSet`, and the same canonical normalization (version 1, 2-space
  indent, trailing newline) as `/publish`. Everything — download, export,
  compile, normalization — happens in a temp directory first, so a failure can
  never overwrite a working bucket.
- **Publishes only, never auto-references.** After a share reachability probe,
  the pair is written with `WriteFile`; the response reports per-bucket
  `cidrs`/`json`/`srs`/`sha256`/`source`/`error`, plus the hint that routers
  refresh within ~60 s and that the new bucket is published but not referenced.
  No router `config.json` is touched, so local `cn_ip`/`hk_ip` definitions stay
  exactly as they are; the operator decides in the console whether to
  reference the new shared bucket.

```mermaid
sequenceDiagram
    participant ED as Rule editor
    participant GH as geoip.go
    participant MI as sing-geoip mirrors
    participant SB as sing-box on admin host
    participant FS as ShareFS NAS
    ED->>GH: POST rule-set geoip-refresh countries cn hk
    GH->>GH: page origin or X-Vault-Key check
    GH->>MI: GET geoip-cn.db or geoip.db from fixed release
    MI-->>GH: binary database bytes at least 1KB
    GH->>SB: geoip export country -f db -o out.json
    SB-->>GH: version 2 rules document
    GH->>GH: parseRules then compileRuleSet in temp dir
    GH->>FS: List probe then write json and srs pair
    GH-->>ED: per-bucket results with cidrs sizes sha256 source
    FS-->>ED: routers pull the new pair within 60s
```

*GeoIP refresh: pinned upstream database, local export and compile, then a
published-only bucket pair.*

## Ordering semantics and shadow buckets

Routers evaluate `route.rules` **in order**, first match wins; a bucket is an
**OR** across its entries, and matching can come from either dimension (domain
via SNI sniffing, IP via the resolved address). The bucket inventory in the
runbook (§2) therefore encodes priority by position, and three buckets exist
purely as *shadow* positions:

| Position | Bucket | Purpose |
|---|---|---|
| 011 | `rs-custom-2` | shadow slot — `googleapis` only becomes eligible after `bard` |
| 026 | `rs-openai-2` | shadow slot — the `googleapis` keyword entry must stay after `bard` |
| 033 | `rs-custom-3` | shadow slot |

A shadow bucket holds one or two entries duplicated from a main bucket, and its
only job is to intercept keyword-matched domains at a **specific sequence
point** (e.g. `googleapis` must fall to `bard`/`bard-domains` at 014 before
`rs-openai-2`, and YouTube upload must hit `rs-iplc` at 030). Merging
shadow-bucket entries back into the main bucket, or moving any bucket, changes
ordered-evaluation semantics; restructuring buckets requires re-running the
domain+IP dual-dimension equivalence check (the historical pitfall: IP-only
rules give a false pass under domain-only testing). The console's rule-editor
hint bar restates the same rule — sibling `-2`/`-3` buckets are in-place
ordering shadows, not spares.

The console encodes the ordering discipline into its tooling rather than
leaving it to operator memory:

- `isIpRuleSetTag` (`config-core.ts`) classifies a tag as IP-type **by name
  only** (remote `.srs` contents are unreadable from the browser): `cn_ip`,
  `hk_ip`, anything with an `ip` segment, and `geoip-*`.
- `ruleInsertPoint` puts new **domain** bucket references before the first
  IP-bucket rule and new **ip** references after the last one, so domain rules
  can never land behind the CN/HK IP rules.
- `previewRuleSetRef` and `addRuleSetRefs` keep the dialog's preview and the
  actual write on one code path (extend the group's existing `rule_set` rule if
  one sits on the right side of the insertion point, otherwise splice a new
  rule).
- `rule-selector`'s ↑↓ reordering is a **config-structure** change (it needs
  apply + restart) and pins the leading pure-action rules (`sniff`,
  `hijack-dns`, `resolve`) so sniffing can never be reordered behind routing.
- `rule-set-dialog` defaults its insertion position to `domain`.

## Local-only rule-sets

Some rule-sets are deliberately local and never exist as NAS buckets. `cn_ip`
and `hk_ip` (positions 064/065) are local `.srs` files on each router,
alongside the other locally kept items — `sniff`, `hijack-dns`, `clash_mode`,
`port`, `ip_is_private`, per-vendor IP ranges, self-signed domains, `dns-in`.
Their content is outside `/publish`'s reach and changes require the
`/router/apply` restart channel. Converting `cn.srs`/`geoip-hk.srs` to remote
remains an open backlog item; the GeoIP refresh path above is the additive
alternative — it publishes `rs-cn-ip`/`rs-hk-ip` as *new* shared buckets and
leaves the local definitions untouched.

## Cross-bucket tooling (server-side)

- **`GET /rule-set/search?q=&case=&regex=&limit=`** (`buckets.go`) — keyword or
  regex search across all bucket `.json` sources (never `.srs`). Query length is
  capped at 200 characters, invalid regexes are 400, `limit` defaults to 500 and
  is clamped to 2000, and per-file detail is capped at 100 matches. Results
  carry **1-based UTF-16 line/col coordinates** (plus preview window offsets)
  ready for Monaco selection; zero-width matches (e.g. `a*`, `^`) are skipped
  defensively, and truncation is reported. File texts are cached in-process
  keyed by share description + file name with size/mtime validation, and entries
  for buckets that disappeared are evicted on the next search.
- **`GET/POST /rule-set/duplicates`** (`buckets_dedup.go`) — whole-inventory
  duplicate analysis, requiring a session or `X-Vault-Key`. It reports **exact**
  duplicate groups (intra- and cross-bucket) and **covered** entries (a value
  already subsumed by a wider rule, e.g. a domain inside a matching
  `domain_suffix`), normalized per kind — IPs parsed via `netip`, keyword
  substring checks capped at 2000 unique values and skippable. The POST form
  accepts unsaved editor **drafts** per bucket (whitelist-validated keys, each
  draft capped at the 16 MB JSON body limit) so the editor can check
  pre-publish state live. Results carry Monaco-addressable occurrences plus a
  summary (buckets/entries scanned, intra/cross exact and covered counts,
  elapsed ms, parse errors, truncation).

## Client-side pre-validation

`VaultService.validate()` mirrors the server for instant feedback: JSON syntax,
`version === 1`, `rules` is an array, each rule a non-empty object, keys limited
to the **same four** as the server's `ruleKeys`, values non-empty string arrays.
It is still only a pre-check — the server re-validates on `/publish` — and two
divergences are visible in the code: the client wraps a scalar value into a
one-element array (`Array.isArray(v) ? v : [v]`), so `{"domain": "a.com"}`
passes locally but the server rejects it with "must be a non-empty array"; and
an empty `rules` array passes `validate()` yet is blocked by the editor's own
`rules 为空` guard at publish time (server: `rules[] required`).

## Operational assertions

- **`scripts/check.sh`** asserts the bucket chain and the gate around it: the
  login gate (unauthenticated `/edit/` → 302 on both console origins, `/login`
  → 200, `/router/config` and `POST /publish` without a key → 401, Monaco loader
  → 302, `/share/health` → 401); with `LOGIN_PW` it additionally logs in and
  requires the page, the hashed `main-*.js`, the Monaco loader and
  `/share/health` to return 200, with `/share/health` reporting both the file
  channel and the public URL healthy; publicly it requires `/edit/` → 404, `/`
  → 200 and the `.srs` URLs for `rs-tg`, `rs-media` and `bard-domains` → 200;
  with `VAULT_KEY` it checks each router's clash API and CORS preflight.
- **`scripts/publish.sh`** is the CLI publish path: it checks the bucket name
  with the same whitelist, validates JSON syntax locally via `python3`, builds
  the request body as `{bucket, content}` with `content` as a **string**, and
  POSTs it to `/publish` with `X-Vault-Key` from the environment (never on the
  command line). The string-content tolerance in `parseRules` exists exactly for
  this shape, so CLI and console publishing traverse the same validation and
  compilation chain.

## Related pages

- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — stage-by-stage publish and failure semantics.
- [Rule Storage (ShareFS)](storage-sharefs.md) — where the pair lives and how writes stay atomic.
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab and its services.
- [Service Modules](../architecture/service-modules.md) — which file owns which endpoint.
- [Auth, Keys & CORS](auth-and-cors.md) — the login gate, `X-Vault-Key`, and router clash secrets.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the check loop and the non-effect failure mode.
