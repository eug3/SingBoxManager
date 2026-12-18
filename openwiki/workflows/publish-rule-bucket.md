---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end POST /publish flow — same-origin/key auth, bucket whitelist, parseRules validation, local sing-box compile in a temp dir, atomic .json/.srs pair write to ShareFS, best-effort publish_log, and the routers' ~60s remote pull — with the 401/400/503/500 failure semantics and the reuse of this chain by GeoIP refresh.
tags: [publish, rule-buckets, compile, zero-downtime, audit]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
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
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Publish Rule Bucket Flow

`POST /publish` is the single write path for "pure rule buckets" (the four
match keys `domain`, `domain_suffix`, `domain_keyword`, `ip_cidr`). It is the
server-side half of the console's 「规则编辑」flow and of
`scripts/publish.sh`; full `config.json` changes go through `/router/*`, not
here. The handler `handlePublish` in `service/publish.go` runs a fixed sequence
and is fail-closed: a failed compile never reaches the NAS, and routers converge
on the new content through their normal remote rule-set pull.

```mermaid
sequenceDiagram
    participant ED as editor or publish.sh
    participant PU as publish.go
    participant FS as ShareFS NAS
    participant RT as routers sing-box
    ED->>PU: POST publish bucket content
    PU->>PU: auth then whitelist then parseRules
    PU->>FS: List probe for share availability
    PU->>PU: normalize JSON and compile srs in temp dir
    PU->>FS: write json and srs pair
    PU->>PU: publish_log row
    RT->>FS: pull remote rule-set within 60s
```

*Request path: auth → whitelist → validate → share probe → compile in a temp
dir → atomic pair write → log, after which each router pulls within roughly
60 s. A failed compile never lands on the NAS.*

## Entrypoints and pipeline stages

Both callers POST the same shape. `scripts/publish.sh` reads `VAULT_KEY` only
from the environment (never argv or disk), verifies the bucket name against a
local mirror of the whitelist, checks JSON syntax with `python3`, assembles the
body in a temp file, and sends `X-Vault-Key` plus a 60 s `curl` timeout. The
console's `VaultService.publish(bucket, content, key)` posts `{bucket, content}`
with `X-Vault-Key` from `keyHeaders` (falling back to the backend-provided
headers when the key is empty).

Inside `handlePublish` the order is:

1. **Preflight/auth** — `preflight` answers `OPTIONS` with 204. The request is
   admitted when it is page-same-origin (`publishAllowedOrigin`: `Origin`, or
   `Referer` reduced to `scheme://host`, in the `allowOrigins` whitelist) **or**
   carries `X-Vault-Key` accepted by the constant-time `vaultKeyEqual`. The
   site-wide `loginGate` in front of the mux independently passes session
   cookies and correct keys, so a logged-in editor publishing from the console
   (which sends `Origin`) needs no clash key.
2. **Body and whitelist** — `decodeJSONLimited` caps the body at `jsonBodyMax`
   (16 MB); then `bucketRe` (`^(rs-[a-z0-9-]+|bard-domains)$`) rejects arbitrary
   NAS paths.
3. **`parseRules`** — requires a non-empty `rules[]` of non-empty objects whose
   keys are limited to the four `ruleKeys` and whose values are non-empty string
   arrays; errors carry a per-index prefix (`rules[i]: …`) for script debugging.
4. **Share probe** — `currentShareFS().List()` must succeed; SMB performs a real
   connect here, local mode checks the directory.
5. **Normalization** — the accepted rules are re-emitted as
   `{"version":1,"rules":…}` with two-space indentation and a trailing newline,
   matching the console's "format" action.
6. **Compile** — `compileRuleSet(jtxt)` writes `a.json` into
   `os.MkdirTemp("", "vault")`, runs `sing-box rule-set compile a.json -o a.srs`
   under a **2-minute** context timeout, and returns the `.srs` bytes. The temp
   directory is removed on every path; errors are stage-prefixed
   (`tmp`, `write tmp`, `compile failed`, `read srs`) and compiler output is
   truncated to its last 400 bytes.
7. **Write and log** — `<bucket>.json` then `<bucket>.srs` are written through
   `currentShareFS()`; each `ShareFS.WriteFile` uses a `<target>.tmp-sbm`
   temp-name-plus-rename so a router never pulls a half-written file. On success
   the first 16 hex characters of the `.srs` SHA-256 are computed, a line is
   logged, `logPublish` appends a best-effort `publish_log` row, and the handler
   returns `200` with `{ok, bucket, json, srs, sha256, hint}`.

The compile-in-temp invariant is the core safety property: compilation and all
temporary files finish before anything touches the NAS, so a bad document
cannot overwrite a good bucket. The two `WriteFile` calls are individually
atomic but are not one transaction — a failure writing `.srs` after `.json`
returns `500` with the normalized `.json` already in place; `publish_log` is
only written after both succeed.

## Failure semantics

Every error uses the uniform `{"error": "..."}` body from `fail`, so scripts can
branch on status and message.

| Status | Error body | Cause |
|---|---|---|
| `401` | `bad key` | Neither same-origin (`Origin`/`Referer` in `allowOrigins`) nor a valid `X-Vault-Key`. Requests with neither a session nor a key are stopped earlier by `loginGate` (`未登录…` for API calls, `302` to `/login` for page navigation). |
| `400` | `bad body: …` / `bad bucket name` / `rules[i]: …` / `rules[] required` | Body decode failure (including the 16 MB cap), `bucketRe` rejection, or any `parseRules` validation error. The concrete parse error is preserved for CLI debugging. |
| `503` | `share 不可用：…` | `currentShareFS().List()` failed — the storage channel is unreachable. This is checked before any compile or write. |
| `500` | `compile …` / `write json: …` / `write srs: …` | `compileRuleSet` failed (including the 2-minute timeout) or a `ShareFS.WriteFile` failed. No `publish_log` row is written. |

## Request-shape compatibility

`content` may be a JSON object or a JSON-encoded string; `parseRules` detects a
leading `"` and unwraps one string layer before parsing. This is why
`scripts/publish.sh` can send the file verbatim as a string while the console
sends the same value, and both pass the same validation.

## Frontend pre-validation and the verification loop

`VaultService.validate` mirrors the server's checks (`version === 1`, `rules`
array, the same four-key `ALLOWED` whitelist, non-empty string arrays) for
instant editor feedback; the server still validates authoritatively. On a
successful publish the rule editor advances the tab's `baseline`, records a
"已发布" timestamp, refreshes the `.srs` HEAD info, and re-lists the bucket tree
(and any open search/dedup results).

After publishing, follow the standard loop: re-fetch in the editor to confirm,
watch zashboard connections for `rule=rule_set=<bucket>` on the target domain,
allow up to ~60 s for the router pull (router log `updated rule-set <bucket>`),
then run `scripts/check.sh`. Two recurring gotchas: publishing unchanged
content is a no-op on routers because sing-box refreshes by content hash, and
the NAS nginx keeps file handles for about a minute, so a freshly published URL
may briefly serve the old file.

## Relationship to GeoIP refresh

GeoIP refresh (`POST /rule-set/geoip-refresh`) does **not** reimplement this
chain: its `refreshOneGeoIP` calls the same `parseRules`, `compileRuleSet`, and
`currentShareFS` helpers before writing the same `.json`/`.srs` pair, so the
compile-in-temp and atomic-write guarantees apply unchanged. See
[GeoIP Bucket Refresh](../concepts/geoip-bucket-refresh.md) for its download,
pinned-version, and per-bucket error semantics (it reports failures inside a
`200` response and writes no `publish_log`).

## Configuration and extension points

- `SINGBOX` (default `/usr/local/bin/sing-box`) must support `rule-set compile`;
  `VAULT_KEY` is the script key, and `allowOrigins` fixes the two console
  origins (`192.168.31.99:9099`, `10.1.1.99:9099`).
- The write target is the hot-swappable `ShareFS` backend (smb/sftp/local); a
  new backend only has to satisfy `ShareFS.WriteFile`'s atomic-write contract.
  A new bucket name must pass `bucketRe`, and only the four `ruleKeys` are
  accepted — richer routing rules belong in `/router/*`.
- The `publish_log` table lives in SQLite (`DB_FILE` overrides the default
  `/etc/vault-edit/sbm.db`); `GET /db/info` exposes table counts and the five
  most recent publishes.

## Focused tests and operations

`service_test.go` `TestParseRules` pins the accepted and rejected document
shapes (including the JSON-string form and per-index errors) and
`TestBucketWhitelist` pins `bucketRe`/`rsFileRe`. `scripts/check.sh` asserts that
`POST /publish` without a key returns `401`; the compile/write path itself is
validated through the post-publish check loop above rather than unit tests. Run
`cd service && go vet ./... && go test ./...` before deploying.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is, plus the search/dedup endpoints that read buckets back.
- [GeoIP Bucket Refresh](../concepts/geoip-bucket-refresh.md) — the other producer that reuses this validate/compile/write chain.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the write target and its atomic-write contract.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the audit row.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the check loop and bucket rollback.
