---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end bucket publish chain — console/CLI to POST /publish through auth, whitelist, validation, temp-dir sing-box .srs compile, atomic ShareFS pair write and publish_log, then router pull within 60s — with per-stage failure codes and the GeoIP .db refresh variant.
tags: [publish, rule-buckets, compile, zero-downtime, audit, geoip]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-a4eb7af806e5bfcc9337c1f0
    resource: repo://web/console/src/app/models.ts
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Publish Rule Bucket Flow

A *publish* turns an edited pure rule bucket (`.json`) into a compiled binary
rule-set (`.srs`) on the shared storage, which every router then pulls as a
remote rule-set. This page follows that chain end to end: the two entrypoints
(console and CLI), the server-side `POST /publish` pipeline, the audit trail,
the ~60 s router pull, and the `POST /rule-set/geoip-refresh` variant that
exports official GeoIP `.db` files through the same validate/compile/write
path. Only *pure rule buckets* go through here; full `route.rules` structure
changes use the `/router/*` channel instead (see
[Rule-Set Bucket Model](../concepts/rule-set-buckets.md)).

## Entrypoints

- **Console** — the rule editor's publish action calls
  `VaultService.publish(bucket, content, key)`, which POSTs `{ bucket, content }`
  to `/publish` with `Content-Type: application/json` and an `X-Vault-Key`
  header. The editor checks the client-side validation result and refuses to
  publish when validation fails or `rules` is empty, then — on success — resets
  the tab's baseline, stamps `publishedAt`, re-fetches the `.srs` head, and
  re-lists buckets.
- **CLI** — `scripts/publish.sh <bucket> <file.json>` requires `VAULT_KEY` in
  the environment (never on the command line, where `ps` could see it), the
  bucket name and the file path. It mirrors the server's bucket whitelist
  (`rs-*` or `bard-domains`) to reject typos, checks JSON syntax locally with
  `python3`, assembles the request body in a temporary file (so the content
  never enters argv), and posts it with `curl -X POST -H "X-Vault-Key: …"`
  to `${CONSOLE:-http://192.168.31.99:9099}/publish`. It sends `content` as a
  JSON-encoded *string*, a shape the server deliberately accepts.
- **GeoIP refresh** — the console's CN/HK toggles and "一键更新共享桶" button
  call `VaultService.refreshGeoIP(countries, key)` → `POST /rule-set/geoip-refresh`.

## The publish sequence

```mermaid
sequenceDiagram
    participant ED as Editor or CLI
    participant SV as vault-edit service
    participant FS as ShareFS share
    participant RT as Router sing-box

    ED->>SV: POST /publish with bucket and content
    SV->>SV: auth, bucket whitelist, parseRules
    SV->>SV: probe share reachability
    SV->>SV: canonicalize JSON then compile srs in temp dir
    SV->>FS: write bucket.json then bucket.srs atomically
    SV->>SV: append publish_log row
    SV-->>ED: 200 with sizes, sha256 prefix, 60s hint
    loop about every 60s
        RT->>FS: GET remote rule-set srs
        FS-->>RT: bytes or unchanged hash
    end
```

*Caption: Compilation happens in a temp directory before anything touches the
share, and each router independently pulls the new `.srs` on its 1-minute
interval; content-hash comparison makes an unchanged touch a no-op.*

## Pipeline order and failure semantics

`handlePublish` (`service/publish.go`) runs a fixed sequence. Each stage has a
distinct, script-consumable outcome:

1. **CORS preflight, then auth → 401 `bad key`.** `preflight` answers `OPTIONS`
   with 204. The handler admits a request when `publishAllowedOrigin` sees an
   `Origin` (or, falling back, a `Referer` scheme+host) in `allowOrigins`
   (`http://192.168.31.99:9099`, `http://10.1.1.99:9099`), or when
   `X-Vault-Key` equals `VAULT_KEY` by constant-time comparison. Because the
   page itself already sits behind the site-wide login gate, a logged-in editor
   needs no Clash key to publish; the key is only for script/direct callers. A
   keyless, non-same-origin `/publish` is rejected 401 (asserted by
   `scripts/check.sh`), and the login gate also passes any correct `X-Vault-Key`
   through, so `publish.sh` and `check.sh` are unaffected by single-password
   login.
2. **Decode body → 400 `bad body`.** `decodeJSONLimited` caps the body at
   `jsonBodyMax` (16 MB); the concrete parse error is preserved to help CLI
   debugging.
3. **Bucket whitelist → 400 `bad bucket name`.** The name must match
   `bucketRe` = `^(rs-[a-z0-9-]+|bard-domains)$`, which blocks arbitrary-path
   writes.
4. **Structure validation → 400 with a `rules[i]`-located message.**
   `parseRules` unwraps a string-encoded `content` into an object, then requires
   a non-empty `rules` array of non-empty objects whose keys are limited to the
   four `ruleKeys` — `domain`, `domain_suffix`, `domain_keyword`, `ip_cidr` —
   each a non-empty array of non-empty strings. Messages identify the offending
   index and key (`rules[] required`, `must be a non-empty object`, `unknown
   key`, `must be a non-empty array`, `must be non-empty strings`, `bad json`).
5. **Share reachability → 503.** A `currentShareFS().List()` probe runs before
   any compile; SMB actually connects, local mode checks the directory.
6. **Canonicalize → compile → 500 on failure.** The validated rules are
   re-emitted as `{"version":1, "rules":…}` with 2-space indent and a trailing
   newline (matching the console's "format"). `compileRuleSet` writes that JSON
   into an `os.MkdirTemp` directory, runs the admin host's `sing-box` binary
   (`SINGBOX`, default `/usr/local/bin/sing-box`) as `sing-box rule-set compile
   <tmp.json> -o <tmp.srs>` under a 2-minute context timeout, reads back the
   `.srs` bytes, and removes the temp directory. Errors carry a stage prefix
   (`tmp:`, `write tmp:`, `compile failed:`, `compile 超时`, `read srs:`), with
   compiler output truncated to its last 400 bytes. Compiling before any write
   is the "编译失败不落 NAS" invariant: a broken bucket never reaches routers.
   The timeout also prevents a hung compiler from holding the request forever.
7. **Pair write → 500 `write json` / `write srs`.** `<bucket>.json` is written
   before `<bucket>.srs`. Every `ShareFS.WriteFile` is temp-name-then-rename
   (`<name>.tmp-sbm`), so a router pulling mid-write never sees a half file.
8. **Audit + 200 response.** The `.srs` SHA-256 is truncated to its first 16
   hex characters. `logPublish` appends a best-effort `publish_log` row
   (`bucket`, `json_bytes`, `srs_bytes`, `sha256`, `ts`); a DB failure is only
   logged and never fails the publish. The response is
   `{ ok: true, bucket, json, srs, sha256, hint: "两台路由约 60s 内自动刷新" }`.

Request-shape compatibility is intentional: `publishReq.Content` is a
`json.RawMessage`, so `content` may be an object or a JSON-encoded string.
`parseRules` detects a leading quote and unwraps the string first, letting the
console and `scripts/publish.sh` share one validation path.

## Router pull and the verification loop

Each router declares every published bucket as a remote rule-set
(`type: remote`, `format: binary`, `url: …/rule-set/<bucket>.srs`,
`update_interval: 1m`) pointing at the public read-only files port. Within
about 60 seconds of a successful publish each router re-pulls the `.srs`, logs
`updated rule-set <bucket>`, and applies it with zero downtime and no restart.
Refresh is content-hash based: touching a file without changing its bytes
causes no re-pull, while recompilation always changes bytes. NAS/nginx may
serve a cached handle for roughly a minute after publish, so a 0–60 s window of
old bytes is expected.

The operational loop after publishing is: re-fetch the bucket in the editor to
confirm the stored content, watch the zashboard connection table for
`rule=rule_set:<bucket>` on the target domain, allow up to 60 s for convergence,
and run `scripts/check.sh`. That script asserts the public `.srs` URLs for
`rs-tg`/`rs-media`/`bard-domains` return 200, that keyless `/publish` returns
401, that unauthenticated `/edit/` → 302 and APIs → 401 through the login gate,
and that `/share/health` reports both the file channel and the public URL
healthy. If a publish does not take effect, check the content hash (unchanged
content is a no-op), the 60 s window, and `/share/health` before suspecting the
write; recovery is by re-publishing the old content (see
[Health Checks & Rollback](../operations/health-checks-and-rollback.md)).

## Frontend pre-validation

`VaultService.validate(text)` gives instant feedback and mirrors the server's
rules: JSON parses, `version === 1`, `rules` is an array, every rule is a
non-empty object whose keys are in `ALLOWED` (the same four keys as server-side
`ruleKeys`), and each value is a non-empty string array. It also reports a
per-key entry count. The editor calls it on every keystroke, on load, and after
formatting, and blocks publish when `check.ok` is false or `rules` is empty
("空桶不生成 .srs"). The server still re-validates on `/publish`, so passing
the client check alone never writes anything. `keyHeaders` attaches
`X-Vault-Key` when a key is configured, otherwise falls back to the backend
service's stored key.

## GeoIP `.db` → bucket refresh (publish-chain variant)

Since SagerNet's `sing-geoip` now ships binary `geoip.db` / `geoip-cn.db`
instead of prebuilt `.srs`, `POST /rule-set/geoip-refresh` exports those files
to rule-source JSON and feeds them through the **same validate/compile/write
chain** as `/publish`. It uses the same auth as `/publish` (same-origin or
`X-Vault-Key`), accepts `{"countries":["cn","hk"]}` — only `cn`/`hk` are valid,
duplicates are dropped, at least one valid country is required (400 otherwise)
— and returns per-country results with `cidrs`, json/srs bytes, sha256 prefix,
the matched download source, and any per-bucket `error`, plus a 60 s hint.

```mermaid
flowchart TD
    A["POST /rule-set/geoip-refresh"] --> B["auth, decode countries, dedupe cn and hk"]
    B --> C["per-country temp directory"]
    C --> D["fetch pinned db from mirror or direct"]
    D --> E["sing-box geoip export to JSON"]
    E --> F["parseRules validate and count CIDRs"]
    F --> G["compileRuleSet to srs"]
    G --> H["canonicalize JSON version 1"]
    H --> I{"share reachable"}
    I -- no --> J["per-country error old bucket intact"]
    I -- yes --> K["write json then srs pair"]
    K --> L["result with sizes and sha256 prefix"]
```

*Caption: Each country's refresh runs entirely in a temp directory and writes
the share pair only after export and compile succeed; failures are reported
per country without touching the old bucket.*

For each country `refreshOneGeoIP` (`service/geoip.go`) runs in one temp
directory:

1. **Pinned download** — `geoipRelease` is a fixed verified tag (`20261112`),
   so `geoipDownloadURL` builds a stable GitHub release URL rather than
   drifting with `latest`. `fetchGeoIPDB` tries each `versionMirrors()` prefix
   in turn (the last, empty prefix means direct) with a `vault-edit/1.0` UA,
   requires HTTP 200 and at least 1 KB — the ~215 KB `geoip-cn.db` is too small
   for the 1 MB floor used elsewhere — and records which prefix served the file.
2. **Export** — `exportGeoIPRules` runs `sing-box geoip export <code> -f <db>
   -o <json>` under a 3-minute timeout, producing version-2 JSON whose rules
   are fed through `parseRules` (same four-key rule); the CIDR count is tallied.
3. **Compile and canonicalize** — `compileRuleSet` (the same function
   `/publish` uses) produces the `.srs`; the rules are re-parsed and re-emitted
   as canonical JSON (`version 1`, 2-space indent, trailing newline) to match
   `/publish` exactly.
4. **Pair write-back** — only after export and compile succeed does it `List()`
   the share, write `<bucket>.json` then `<bucket>.srs`, and report sizes/sha.
   Any failure sets that country's `error` and leaves the previous bucket
   intact. The top-level `ok` is true only when every requested country
   succeeded.

The mapping is fixed and unit-tested: `cn` → `geoip-cn.db` → `rs-cn-ip`,
`hk` → `geoip.db` → `rs-hk-ip`, and both bucket names pass `bucketRe`. The
operation **publishes only, never auto-references**: the new/updated shared
buckets simply appear in the console file tree and shared rule pool for the
user to reference — each router's local `cn_ip`/`hk_ip` config is untouched,
and successful refreshes converge via the same ~60 s remote pull. On success
the console re-lists buckets (and re-runs dedup if open).

## Focused tests

- `service/service_test.go` `TestParseRules` pins the validator: object and
  JSON-string forms pass; missing/empty `rules`, empty rule objects, unknown
  keys, non-array values, empty-string entries, and bad JSON are rejected with
  the expected messages.
- `service/service_test.go` `TestBucketWhitelist` pins `bucketRe` and `rsFileRe`
  (accepting `rs-tg`, `bard-domains`, rejecting `../rs-tg`, `rs-TG`, `rs-tg.json`,
  and non-`.json/.srs` files).
- `service/geoip_test.go` `TestGeoipCountryMap`, `TestGeoipDownloadURL` and
  `TestGeoipResultShape` pin the `cn`/`hk` source→bucket mapping, the pinned
  release URL prefix/suffix, and the result shape.
- `service/service_test.go` `TestTrunc` pins the tail-preserving helper used
  to cap compile error output at 400 bytes.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is, plus the search/dedup endpoints that read buckets back.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the atomic write target and the read-only files port.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `publish_log` audit row.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — `check.sh`, the 60 s window and re-publish recovery.
