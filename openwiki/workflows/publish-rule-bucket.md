---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end publish flow — console/CLI → POST /publish → auth → bucket whitelist → parseRules → local sing-box rule-set compile → atomic .json/.srs pair write to ShareFS → publish_log → routers pick up within 60s; plus the GeoIP refresh variant (POST /rule-set/geoip-refresh) and per-stage failure semantics.
tags: [publish, rule-buckets, compile, geoip, zero-downtime, audit]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Publish Rule Bucket Flow

A rule bucket is edited in the console or pushed from the CLI, but it only
reaches routers after the 99 host compiles it and writes the `.json`/`.srs`
pair to the share. This page traces that path end to end: the two entry
points, the fixed validation/compile/write order, atomicity, the audit trail,
and what each stage returns on failure. The model of a bucket (naming,
ordering, shadow buckets) lives in
[Rule-Set Bucket Model](../concepts/rule-set-buckets.md); the storage backend
in [Rule Storage (ShareFS)](../concepts/storage-sharefs.md); the audit row in
[SQLite Persistence](../concepts/persistence-sqlite.md).

```mermaid
sequenceDiagram
    participant ED as Editor or publish.sh
    participant PU as publish.go
    participant CG as compileRuleSet
    participant FS as ShareFS
    participant DB as SQLite
    participant RT as Routers sing-box
    ED->>PU: POST /publish bucket and content
    PU->>PU: auth then bucketRe then parseRules
    PU->>FS: List probe
    PU->>CG: normalized json
    CG->>CG: compile srs in temp dir
    CG-->>PU: srs bytes
    PU->>FS: WriteFile json then srs
    PU->>DB: logPublish
    RT->>FS: pull remote rule-set within 60s
```

*The `/publish` path — auth, validate, probe, compile in a temp dir, atomic
pair write, audit; routers pull the remote rule-set on their own timer.*

A failed compile never lands on the NAS: `compileRuleSet` writes and compiles
entirely inside a temp dir and returns bytes only on success
([publish.go:79-116](../../service/publish.go#L79-L116)). `ShareFS.WriteFile`
is temp-name-then-rename, so routers never read a half-written file
([share.go:44-49](../../service/share.go#L44-L49)).

## Entry points

**Console** — `RuleEditor.publish()` blocks an empty `rules` array, then calls
`VaultService.publish(bucket, content, key)` → `POST /publish` with the editor
text as `content` ([rule-editor.ts:1143-1210](../../web/console/src/app/rule-editor.ts#L1143-L1210),
[vault.service.ts:144-148](../../web/console/src/app/vault.service.ts#L144-L148)).
On success it advances the tab baseline, re-`HEAD`s the `.srs` for size/mtime,
and refreshes the tree/search/dedup views.

**CLI** — `scripts/publish.sh <bucket> <file.json>` reads `VAULT_KEY` from the
environment only (never argv/disk), validates JSON syntax with `python3`
before sending, checks the bucket name against the same `rs-`/`bard-domains`
whitelist, builds the body in a temp file, and `curl`s `POST /publish` with
`X-Vault-Key` and `content` as a **JSON-encoded string**
([publish.sh:1-49](../../scripts/publish.sh#L1-L49)).

## Request-shape compatibility

`content` may be a JSON **object** or a JSON-**encoded string**. `parseRules`
unwraps a leading string layer before validating, which is exactly the string
form the CLI sends ([publish.go:24-70](../../service/publish.go#L24-L70)).

## The publish pipeline (publish.go)

`handlePublish` runs a fixed order; each stage's failure maps to a status code
([publish.go:124-181](../../service/publish.go#L124-L181)):

1. **Auth** — `publishAllowedOrigin` (Origin/Referer in `allowOrigins`) OR
   `X-Vault-Key == VAULT_KEY` → else **401** `bad key`.
2. **Body** — `decodeJSONLimited` (16 MB cap) → **400** `bad body: …`.
3. **Bucket whitelist** — `bucketRe` `^(rs-[a-z0-9-]+|bard-domains)$` → **400**
   `bad bucket name`.
4. **Structure** — `parseRules` → **400** with per-index messages (unknown key,
   non-array/non-string values).
5. **Share reachability** — `currentShareFS().List()` (SMB really connects;
   local stats the dir) → **503** `share 不可用`.
6. **Normalize** — `json.MarshalIndent({version:1, rules}, "", "  ")` + trailing
   newline.
7. **Compile** — `compileRuleSet` runs `sing-box rule-set compile` in a temp
   dir with a 2-minute timeout → **500** on failure (compiler output tail kept).
8. **Pair write** — `<bucket>.json` then `<bucket>.srs` via `ShareFS.WriteFile`
   → **500** on write failure.
9. **Audit** — `logPublish(bucket, jsonBytes, srsBytes, sha[:16])` inserts a
   `publish_log` row (best-effort) and the handler returns **200** with sizes +
   sha + a "routers refresh within 60s" hint.

The site-wide `loginGate` runs in front of the mux and lets any request with a
correct `X-Vault-Key` (or a login session) through, so a logged-in editor never
needs the key and `publish.sh`/`check.sh` keep working
([login.go:198-211](../../service/login.go#L198-L211)).

## Stage-by-stage failure semantics

- **401** — no `X-Vault-Key` and not a page-same-origin request (and no login
  session, which the gate already accepted).
- **400** — bad body, bucket-whitelist rejection, or `parseRules` errors;
  per-index messages are preserved for script debugging.
- **503** — the share is unreachable.
- **500** — compile or write failure. Compile runs in a temp dir first
  (2-minute guard) so a failed compile never lands on the NAS; the write is
  temp+rename; the `publish_log` row lands only on success. The published
  `.json` is normalized server-side (version=1, 2-space indent, trailing
  newline).

## Storage write & atomicity (share.go / sharecfg.go)

`ShareFS` is the minimal file interface the publish path needs; `WriteFile`
**must be atomic** (temp name then rename) so routers never pull a partial
file. All three backends honor this with a `.tmp-sbm` sibling:

- `localShare` — `os.WriteFile(tmp)` then `os.Rename`
  ([share.go:72-82](../../service/share.go#L72-L82));
- `smbShare` — `fs.WriteFile(tmp)` then `fs.Rename`
  ([share.go:225-236](../../service/share.go#L225-L236));
- `sftpShare` — write temp then `PosixRename` with delete-then-`Rename`
  fallback ([share.go:414-441](../../service/share.go#L414-L441)).

The active backend is the global `currentShareFS()`, hot-swapped by
`applyShareConfig` when storage config is saved
([sharecfg.go:276-280](../../service/sharecfg.go#L276-L280)). A `/publish`
therefore writes to whatever backend is currently configured
(smb default / sftp / local).

## Audit trail (db.go)

`logPublish` inserts `(bucket, json_bytes, srs_bytes, sha256, ts)` into
`publish_log`; a DB error only logs and never fails the publish
([db.go:557-568](../../service/db.go#L557-L568)). `recentPublishes` reads the
latest rows back for `/db/info` and the console
([db.go:630-648](../../service/db.go#L630-L648)), giving operators a
"what was published, when, and with what sha" record to reconcile against
routers.

## GeoIP refresh variant (geoip.go)

`POST /rule-set/geoip-refresh` (body `{"countries":["cn","hk"]}`) is a second
entry path that reuses `parseRules` + `compileRuleSet` and writes the
`rs-cn-ip` / `rs-hk-ip` pair **without touching any router config**
([geoip.go:208-261](../../service/geoip.go#L208-L261)). Auth is the same as
`/publish` (VAULT_KEY or same-origin console).

Per country, `refreshOneGeoIP` runs entirely in a temp dir and only writes the
NAS after every step succeeds ([geoip.go:144-206](../../service/geoip.go#L144-L206)):

1. **Download** the official `.db` from a **fixed** release
   `geoipRelease = "20261112"` (no `latest` drift), trying `versionMirrors()`
   prefixes then direct GitHub, rejecting bodies < 1 KB
   ([geoip.go:26-30](../../service/geoip.go#L26-L30),
   [geoip.go:62-108](../../service/geoip.go#L62-L108)).
2. **Export** via `sing-box geoip export <country> -f <db> -o <out>` (3-minute
   timeout), then `parseRules` the exported source
   ([geoip.go:112-142](../../service/geoip.go#L112-L142)).
3. **Compile** with the shared `compileRuleSet` (same temp-dir/2-minute rule).
4. **Normalize + pair write** the `rs-cn-ip`/`rs-hk-ip` `.json` (version=1,
   2-space, trailing newline) and `.srs` through `currentShareFS()`
   ([geoip.go:183-204](../../service/geoip.go#L183-L204)).

Mapping is pure data (`geoipCountries`: `cn`→`geoip-cn.db`→`rs-cn-ip`,
`hk`→`geoip.db`→`rs-hk-ip`), pinned by `geoip_test.go`
([geoip.go:38-43](../../service/geoip.go#L38-L43),
[geoip_test.go:8-52](../../service/geoip_test.go#L8-L52)). The handler dedups
and fixes the country order, returns **400** for an empty/invalid `countries`
list, and **200** with a per-bucket result array (`ok` false if any bucket
errored). New buckets appear in the console tree but are **not** auto-referenced
in router configs — the user decides whether to reference them. The console
drives this via `refreshGeoIP()` / `VaultService.refreshGeoIP`
([rule-editor.ts:1227-1249](../../web/console/src/app/rule-editor.ts#L1227-L1249),
[vault.service.ts:150-158](../../web/console/src/app/vault.service.ts#L150-L158)).

## Frontend pre-validation & the verification loop

`VaultService.validate()` mirrors the server's checks (version=1, `rules`
array, key whitelist `ALLOWED`, non-empty string arrays) for instant feedback,
and `RuleEditor` re-runs it on load/edit/format
([vault.service.ts:161-193](../../web/console/src/app/vault.service.ts#L161-L193),
[rule-editor.ts:558](../../web/console/src/app/rule-editor.ts#L558)). Frontend
acceptance is a subset of server validation, not a wider set.

After publishing, verify the effect: re-fetch to confirm in the editor, watch
zashboard `rule=rule_set:<bucket>` hits, allow ≤ 60 s for the routers' remote
pull, and run `scripts/check.sh`. Remember two no-op traps: content-unchanged
publishes are no-ops on routers (hash-based), and the NAS nginx caches file
handles ~1 min, so a fresh URL may briefly serve old bytes
([docs/runbook.md:292-296](../../docs/runbook.md#L292-L296)).

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is, plus the search/dedup endpoints that read buckets back.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the write target and its backends.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `publish_log` audit row.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the check loop and failure-mode table.
