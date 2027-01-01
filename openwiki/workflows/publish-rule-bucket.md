---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end bucket edit-to-publish flow — console draft staging and CLI submission, same-origin/key auth, rule-key and bucket-name validation, local sing-box compile to .srs, atomic .json/.srs pair write to ShareFS, publish history, no-change pull behavior, the separate /subscribe write path, and the adjacent GeoIP refresh and public-rules rewrite paths.
tags: [publish, rule-buckets, compile, zero-downtime, audit]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Publish Rule Bucket Flow

A bucket content change travels through `POST /publish` on the admin host (`:9099`),
which validates a "pure" rule bucket, compiles it locally with `sing-box`, and writes the
`.json` source plus `.srs` artifact as an atomic pair into the current ShareFS. Routers
pull the `.srs` through the public read-only URL on their own ~60 s schedule — no router
restart and no config.json change. Full `config.json` edits (rule order, outbounds, DNS,
bucket references) belong to the [Router Config Apply Flow](router-config-apply.md), and
subscription publishing is a separate path (see below).

```mermaid
sequenceDiagram
    participant ED as rule-editor or publish.sh
    participant PU as publish.go
    participant SB as local sing-box
    participant FS as ShareFS NAS
    participant DB as SQLite publish_log
    participant RT as routers sing-box
    ED->>PU: POST /publish with bucket and content
    PU->>PU: auth, bucketRe, parseRules, share List probe
    PU->>PU: normalize version 1 JSON
    PU->>SB: rule-set compile in temp dir, 2 min timeout
    SB-->>PU: srs bytes
    PU->>FS: WriteFile bucket.json then bucket.srs
    PU->>DB: logPublish best-effort row
    PU-->>ED: sizes, sha256 prefix, 60s hint
    RT->>FS: pull bucket.srs via public URL within 60s
```

*Auth → validate → compile → atomic pair write → audit log → 60 s router pull. A failed compile never lands on the NAS.*

## Staging and submitting an edit

The "规则编辑" tab keeps one independent buffer per bucket: `source` (editor text),
`baseline` (last fetched or successfully published text), `check` (live validation),
`head` (`.srs` HEAD size/Last-Modified), `result` (last publish response), and
`publishedAt`. `dirty` is `loaded && source !== baseline`, so switching tabs keeps
unpublished drafts and closing or navigating away from a dirty tab asks for explicit
discard confirmation. File names come live from `GET /rule-set/index`; the editor tree
filters out `.srs`-only artifacts with `hasJsonSource`.

`VaultService.validate()` gives instant feedback: JSON syntax, `version === 1`, a
`rules` array, only the four allowed keys (`domain`, `domain_suffix`, `domain_keyword`,
`ip_cidr`), and non-empty string arrays. `RuleEditor.publish()` also refuses an empty
`rules` array locally ("rules 为空：空桶不生成 .srs"), because empty rules cannot
compile, and calls `VaultService.publish()` which POSTs `{bucket, content}` with
`X-Vault-Key` when a key is configured (the `keyHeaders` fallback leaves the header off
so a logged-in same-origin request proceeds without the clash key). On success the editor
updates `baseline`, `publishedAt`, and `head` via `HEAD <bucket>.srs`, then refreshes the
bucket tree and any active search/dedup scan; failures are shown in the tab result with
`failHint()` guidance.

`scripts/publish.sh` is the CLI equivalent:
`VAULT_KEY=xxx scripts/publish.sh <bucket> <file.json>` against `CONSOLE`
(default `http://192.168.31.99:9099`). It reads `VAULT_KEY` only from the environment
(never argv or disk), checks all three arguments, mirrors `bucketRe` with a shell
`case`, validates JSON syntax locally with `python3`, builds `{bucket, content}` in a
temp file with `content` as a **JSON-encoded string** (not an object), and POSTs with
`X-Vault-Key` and a 60 s curl timeout. Both clients therefore reach the same server
pipeline; `parseRules` unwraps the string form before validation.

## Server pipeline and failure semantics

`handlePublish` starts with `preflight` (CORS/OPTIONS) and then runs a fixed sequence:

1. **Auth** — `publishAllowedOrigin(r)` checks `Origin` first, falling back to the
   host of `Referer`, against `allowOrigins` (`http://192.168.31.99:9099`,
   `http://10.1.1.99:9099`). Otherwise `X-Vault-Key` must match `VAULT_KEY`
   (constant-time compare). Console pages can publish with their login session alone;
   scripts must supply `VAULT_KEY`, and a router clash secret is **not** accepted here.
   Failure: **401** `bad key`. (The site-wide `loginGate` already lets a correct
   `X-Vault-Key` through, so headless publishing works without a session cookie.)
2. **Body decode** — `decodeJSONLimited` caps the JSON body at 16 MiB into
   `publishReq{bucket, content}`; failure: **400** `bad body: ...` (the detailed parse
   error is preserved for script debugging).
3. **Bucket whitelist** — `bucketRe = ^(rs-[a-z0-9-]+|bard-domains)$` prevents path
   escape on the share; failure: **400** `bad bucket name`.
4. **Rule structure** — `parseRules` requires `rules` to be a non-empty array of
   non-empty objects, keys limited to `ruleKeys` (the four pure rule keys above), and
   values to be non-empty arrays of non-empty strings. Each violation includes its
   `rules[i]` index; failure: **400** with that message. `version` is ignored.
5. **Share reachability probe** — `currentShareFS().List()` actually connects (SMB
   session reuse with one reconnect retry, 15 s per attempt) or checks the local
   directory; failure: **503** with the share error.
6. **Canonical JSON + compile** — the server emits `{"version": 1, "rules": [...]}`
   with 2-space indent and a trailing newline, then `compileRuleSet` runs
   `sing-box rule-set compile` (`SINGBOX`, default `/usr/local/bin/sing-box`) in a
   fresh `os.MkdirTemp("", "vault")` directory under a 2-minute context timeout.
   Success returns the `.srs` bytes; failure returns **500** with a stage-prefixed
   error (`tmp`, `write tmp`, `compile failed` with only the last 400 bytes of compiler
   output, timeout, or `read srs`). Nothing has been written to the NAS at this point
   ("编译失败不落 NAS").
7. **Pair write** — `WriteFile(<bucket>.json, jtxt)` then `WriteFile(<bucket>.srs, srs)`.
   Every `ShareFS` implementation writes `<name>.tmp-sbm` and renames, so routers can
   never pull a half-written file; failures return **500** `write json` / `write srs`.
   Note the two writes are individually atomic, not one transaction: an `.srs` write
   failure leaves the new `.json` on the share with the old `.srs`.
8. **Audit and response** — `logPublish` inserts a best-effort row into SQLite
   `publish_log(bucket, json_bytes, srs_bytes, sha256, ts)` with the first 16 hex
   characters of the `.srs` SHA-256; a DB failure only logs and does not fail the
   publish. The 200 response returns `ok`, `bucket`, `json`, `srs`, `sha256`, and the
   hint "两台路由约 60s 内自动刷新". `GET /db/info` surfaces the row count and the
   five most recent entries through `recentPublishes(5)`.

## What happens on the routers (and why a no-op publish looks like one)

Routers declare buckets as `type: remote` `rule_set` entries with
`update_interval: "1m"` pointing at the public read-only URL (nginx serving the share
directory, or the dedicated read-only file port with `Cache-Control: no-store` and
`Last-Modified`). Within about 60 s of a successful publish, each router logs
`updated rule-set <bucket>` and uses the new bytes without restarting sing-box.
Deployment ops verify a change by re-fetching in the editor, watching zashboard's
connections table for `rule=rule_set=<bucket>` hits, allowing ≤60 s, and running
`scripts/check.sh` (which also asserts `POST /publish` without a key returns 401 and
that sample `.srs` URLs return 200).

Sing-box decides refresh by content hash, so republishing identical content does **not**
cause a router re-pull even though a fresh `.srs` is written and a `publish_log` row is
recorded. The NAS nginx handle cache can also serve previous bytes for about a minute
after a write. Conversely, deleting a bucket or renaming it without updating router
`rule_set` definitions breaks startup, because sing-box pre-downloads every definition;
the console's `RuleApplyBatchService` blocks applying shared rules when a stale
definition is still referenced and can clean unreferenced ones.

## Do not confuse with /subscribe publishing

`/subscribe/*` is a separate write path for **client sing-box configs**, stored as
`<name>.json` in a sibling `WebEdit/subscribe` directory (derived from the rule-set
share config, created on first write). `POST /subscribe/save` validates `outbounds`
and uses `bucketWriteAuth` (same-origin, `VAULT_KEY`, or a router clash secret), not
`/publish`'s compile pipeline; `GET /subscribe/<name>.json` is the only path exempted
from the site-wide login gate, so clients can pull anonymously. Subscription names
must not collide with bucket names (`subscribeReservedRe` wraps `bucketRe` case-insensitively),
preventing a subscription from overwriting a file a router pulls as a rule-set.

## Adjacent paths that produce or retarget buckets

### GeoIP refresh (`POST /rule-set/geoip-refresh`)

SagerNet now ships binary `geoip.db` / `geoip-cn.db` instead of precompiled `.srs`.
`handleGeoIPRefresh` uses the same auth as `/publish` (same-origin or `X-Vault-Key`),
accepts `{"countries":["cn","hk"]}` (deduplicated, unknown values ignored, empty
selection 400), and for each country runs `refreshOneGeoIP` in a temp dir:
download via `versionMirrors()` with direct fallback and a 1 KB minimum (pinned
`geoipRelease`, not `latest`) → `sing-box geoip export` (3-minute timeout) →
`parseRules` → `compileRuleSet` → canonical JSON → `List` probe → atomic `.json`/`.srs`
pair write to `rs-cn-ip` / `rs-hk-ip`. A failed export or compile never overwrites the
existing bucket. The response is always 200 with `ok` plus per-country results
(country, bucket, CIDR count, sizes, SHA-256 prefix, download source, error), and the
editor's `refreshGeoIP()` re-lists buckets on success. This path **only publishes
shared buckets**; it does not touch router configs or local `cn_ip`/`hk_ip` rulesets,
leaving users to reference the new buckets from the console.

### Public-rules rewrite (`/public/rules/preview|apply`)

When the public read-only entry point changes, `GET /public/rules/preview?base=`
(guarded by `routerAuth`) reads each router's config and previews how many
`type=remote` `route.rule_set[].url` entries would change, with up to three `old→new`
samples. `POST /public/rules/apply {base, hosts?, confirm:true}` requires `confirm=true`
and rewrites those URLs through `remoteApplyConfig` (the same
`expectSha` → check → backup → replace → restart → health → rollback channel as
[Router Config Apply](router-config-apply.md)), recording `apply_log` rows. Skip when
`changed=false`; a single router's failure does not block the others. The filename is
taken from the old URL's last segment (fallback `<tag>.srs`), local/inline rule sets
are untouched, and `normalizePublicBase` defaults a bare host to `/rule-set/`.

## Tests and operational checks

- `service/service_test.go` — `TestParseRules` (including the JSON-string `content`
  form, missing/empty `rules`, empty objects, unknown keys, non-array and empty-string
  values, bad JSON) and `TestBucketWhitelist`.
- `service/geoip_test.go` — country→bucket→DB mapping, pinned download URLs, result
  shape; `service/equivalence_test.go` — public-base URL rewriting.
- `service/httpx_test.go` — 16 MiB body cap; `service/db_perm_test.go` — SQLite file
  permissions; `scripts/check.sh` — `/publish` auth and public `.srs` availability.
- `scripts/mock_clash.mjs` — a local fake `/publish` handler for console acceptance
  without routers.
- Verification after a real publish: re-fetch the bucket, watch router logs
  `updated rule-set <bucket>` / zashboard `rule=rule_set:<bucket>` within ~60 s, and
  run `scripts/check.sh`. Rollback is re-publishing the previous `.json` content or
  restoring both NAS files.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the pair, whitelists, and reference bookkeeping.
- [Auth, Secrets & CORS](../concepts/auth-and-cors.md) — origin whitelist, login gate, and helper boundaries.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swappable write target.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `publish_log` / `apply_log` rows.
- [Router Config Apply Flow](router-config-apply.md) — config-structure changes and the rewrite's write channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the check loop and rollback conventions.
