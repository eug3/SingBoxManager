---
type: concept
title: GeoIP Bucket Refresh
description: How POST /rule-set/geoip-refresh turns pinned SagerNet sing-geoip .db files into the rs-cn-ip and rs-hk-ip rule buckets — download with mirror fallback, sing-box export, parseRules validation, compile, atomic pair write, and a roughly 60s router pull — published only and never auto-referenced.
tags: [geoip, rule-buckets, publish-only, singbox, one-click-refresh]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-a4eb7af806e5bfcc9337c1f0
    resource: repo://web/console/src/app/models.ts
  - id: openwiki-source-34134a159577b375bdbd4e27
    resource: repo://web/console/src/app/rule-editor.html
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# GeoIP Bucket Refresh

GeoIP refresh is a one-click way to republish two shared rule buckets,
`rs-cn-ip` and `rs-hk-ip`, from SagerNet's official `sing-geoip`
binary databases. SagerNet now ships `geoip.db` / `geoip-cn.db` rather
than precompiled `.srs`, so the service downloads a `.db` on the box,
exports it to rule-source JSON with the local `sing-box`, and reuses the
same validation and compilation path as ordinary publishes.

The defining rule is **publish-only, never auto-referenced**: refresh
writes the two buckets to shared storage and leaves router `config.json`
untouched (the local `cn_ip` / `hk_ip` rule-sets stay as they are). The
new buckets show up in the console's selectable bucket list, and the
user decides whether to reference them. Both routers pick up changed
bucket content on their normal ~60 s remote pull.

## Entrypoint, auth, and request shape

`POST /rule-set/geoip-refresh` is registered in `main.go` and handled by
`handleGeoIPRefresh` in `geoip.go`. Authentication mirrors `/publish`:
a request is accepted when it is page-same-origin (`Origin`, or `Referer`
falling back through `publishAllowedOrigin` / `originAllowed`) **or**
carries `X-Vault-Key` matching `VAULT_KEY` via constant-time
`vaultKeyEqual`. `OPTIONS` preflight is answered first.

The body is `{"countries":["cn","hk"]}`. The handler decodes it with
the shared size-limited decoder, lowercases and trims each entry,
drops anything outside the `geoipCountries` map and de-duplicates, then
processes the survivors in a fixed order so a bucket is never refreshed
twice in one call. Empty body list, or a list with no recognized codes,
is a `400`; auth failures are `401`. Buckets are refreshed sequentially,
and each outcome is returned individually rather than aborting the batch.

## Pipeline

```mermaid
flowchart TD
    A["POST /rule-set/geoip-refresh"] --> B["Auth: same-origin or X-Vault-Key"]
    B --> C["Normalize cn / hk list"]
    C --> D["Download .db via mirrors then direct"]
    D --> E["sing-box geoip export"]
    E --> F["parseRules validation"]
    F --> G["compileRuleSet to .srs"]
    G --> H["Normalize JSON to version 1"]
    H --> I["Atomic pair write to ShareFS"]
    I --> J["Routers pull within about 60s"]
```

*Each requested region is downloaded, exported, validated, compiled,
and written as a `.json` + `.srs` pair; routers see the result on their
next scheduled pull.*

1. **Download** — `fetchGeoIPDB` builds a URL from the pinned release
   and the region's `.db` filename, then iterates `versionMirrors()`.
   Each mirror prefix is prepended to the URL; the final empty prefix
   means a direct connection (`prefixLabel("")` reports "直连"). The
   matched prefix label is returned as the `source` field. A response
   is accepted only with HTTP 200 and at least 1024 bytes — the small
   1 KB floor deliberately differs from the 1 MB guard used for
   sing-box release tarballs, because `geoip-cn.db` is only about
   215 KB. Short or failed downloads delete the destination and move
   to the next source.
2. **Export** — `exportGeoIPRules` runs
   `sing-box geoip export <country> -f <db> -o <json>` under a
   **3-minute** `context` timeout and truncates compiler output to 400
   bytes on error. The exported document (shape
   `{"version":2,"rules":[{"ip_cidr":[...]}]}`) is fed to `parseRules`,
   and the total number of array entries becomes the `cidrs` count.
3. **Compile** — the exported JSON bytes go to `compileRuleSet`, the
   same helper `/publish` uses. It writes a temp file, runs
   `sing-box rule-set compile` under a separate **2-minute** timeout,
   and returns `.srs` bytes only on success.
4. **Write** — the rules are re-parsed, re-emitted as `version: 1`
   with two-space indentation and a trailing newline (the same
   normalization `/publish` applies), then written as
   `<bucket>.json` and `<bucket>.srs` through `currentShareFS()`.
   `ShareFS.WriteFile` is an atomic temp-name-plus-rename write, so a
   router never pulls a half-written pair. The result records both
   byte sizes and the first 16 hex characters of the `.srs` SHA-256.

## Invariants and failure behavior

- **Pinned version.** `geoipRelease = "20261112"` and
  `geoipBaseURL` are compile-time constants; refresh never follows
  `latest`, avoiding silent drift. The country map is pure data:
  `cn` → `geoip-cn.db` → `rs-cn-ip`, `hk` → `geoip.db` → `rs-hk-ip`,
  and both bucket names pass the existing `bucketRe` whitelist.
- **Temp-dir-only work, no NAS write on failure.** `refreshOneGeoIP`
  creates an `os.MkdirTemp("", "geoip")` directory and defers its
  removal. Download, export, validation, and compilation all happen
  there; the share is written only after export and compile both
  succeed, so a bad upstream file cannot overwrite a good bucket.
- **Share availability.** The share is probed with `fsys.List()`
  before either write; an unavailable channel becomes a per-bucket
  error rather than an HTTP failure.
- **HTTP status versus per-bucket errors.** Only auth and malformed
  requests produce `401`/`400`. Everything else is reported inside a
  `200` response: each `geoipBucketResult` carries an optional `error`,
  and the top-level `ok` is false if any region failed. This differs
  from `/publish`, which returns `503` for an unavailable share and
  `500` for compile/write errors.
- **No audit row.** Unlike `/publish`, which calls `logPublish` to
  record a SQLite publish row on success, GeoIP refresh only emits a
  `log.Printf` line; it does not write `publish_log`.

## Response shape and console integration

The server returns `{"ok": bool, "results": [...], "hint": "..."}`.
Each result is a `geoipBucketResult` with `country`, `bucket`, `cidrs`,
`json`, `srs`, `sha256`, `source`, and optional `error`; the frontend
mirrors this as `GeoipBucketResult` and `GeoipRefreshResp` in
`models.ts`. `VaultService.refreshGeoIP(countries, key)` POSTs the
request using the same `keyHeaders` helper as `/publish`, so an empty
key falls back to the backends-provided headers.

The rule editor renders a "GeoIP 库更新" panel with independent **CN**
and **HK** toggle buttons (`geoipSelected`) and a single "⬇ 一键更新共享桶"
button (`refreshGeoIP`). Selecting no region is rejected client-side;
while the request runs the button is disabled and shows a busy label.
On success the editor reloads the bucket tree via `initBuckets()` and,
if the dedup panel is open, reruns the duplicate scan; `geoipSummary()`
renders one compact line per successful bucket (`bucket`, CIDR count,
formatted `.srs` size) plus a failure count. Nothing is auto-referenced
in router rules.

## Configuration and operations

- `SINGBOX` (default `/usr/local/bin/sing-box`) must point at a binary
  supporting both `geoip export` and `rule-set compile`.
- `SINGBOX_MIRRORS` supplies the comma-separated mirror prefixes used
  by `versionMirrors()`; the default ends with an empty entry for
  direct GitHub access. These are public release URLs — no credentials.
- `VAULT_KEY` is the key required for script/CLI calls; same-origin
  console calls need no key. `allowOrigins` fixes the two console
  origins (`192.168.31.99:9099` and `10.1.1.99:9099`).
- The storage channel itself comes from the hot-swappable ShareFS
  configuration, as for any other bucket publish.

## Focused tests

`geoip_test.go` guards the pure functions against accidental drift:
`TestGeoipCountryMap` asserts the exact cn/hk file-and-bucket mappings,
that both bucket names satisfy `bucketRe`, and that the map has exactly
two entries; `TestGeoipDownloadURL` checks the pinned-release URL
prefix and `.db` suffixes and that cn/hk do not point at the same file;
`TestGeoipResultShape` checks that the result fields remain populated.
Download/export/write behavior is not unit-tested and is verified
through the publish-style check loop instead.

## Related pages

- [Rule-Set Bucket Model](rule-set-buckets.md) — buckets, the 60 s pull, and publish-only versus referenced rule-sets.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the shared validation/compile/write path and its failure semantics.
- [Rule Storage (ShareFS)](storage-sharefs.md) — the atomic pair write target.
- [Service Modules](../architecture/service-modules.md) — where `geoip.go` sits in the Go service.
- [Console Frontend Architecture](../architecture/console-frontend.md) — the rule editor tab.
- [Verification & Testing](../testing/verification.md) — post-publish check loop.
