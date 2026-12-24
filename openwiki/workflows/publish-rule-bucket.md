---
type: workflow
title: Publish Rule Bucket Flow
description: The end-to-end bucket update path — console or scripts/publish.sh (and the GeoIP .db refresh as a second producer) → POST /publish → auth → name whitelist → rule validation → local sing-box compile → tmp+rename pair write on ShareFS → publish_log, with the ~60 s router pull that makes it restart-free and the failure semantics at each stage.
tags: [publish, rule-buckets, compile, zero-downtime, audit, geoip]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-24c3be5503e98f0dbde9e90e
    resource: repo://docs/plan-rules.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-34134a159577b375bdbd4e27
    resource: repo://web/console/src/app/rule-editor.html
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Publish Rule Bucket Flow

Changing a bucket's *content* is a different channel from changing router
config: the console editor or a CLI script `POST`s the bucket source, the admin
host validates it, compiles it to `.srs` with its own `sing-box`, and writes the
`.json` + `.srs` pair into share storage. Every router declares the bucket as a
`type: remote` rule-set with `update_interval: 1m`, so the new binary is picked
up on the next pull with **no restart and no config edit**
([plan-rules.md](../../docs/plan-rules.md): "改规则内容 ≠ 改 config"). Structural
config changes stay on the `/router/*` channel described in
[Health Checks & Rollback](../operations/health-checks-and-rollback.md).

```mermaid
sequenceDiagram
    participant ED as editor or publish.sh
    participant PU as publish.go
    participant FS as ShareFS NAS
    participant RT as routers sing-box
    ED->>PU: POST publish bucket content
    PU->>PU: auth then whitelist then parseRules
    PU->>PU: compile srs in temp dir
    PU->>FS: write json and srs pair
    PU->>PU: publish_log row
    RT->>FS: pull remote rule-set within 60s
```

*Auth → validate → compile → write → log → 60 s pull. A failed compile never lands on the NAS.*

## Entry points

| Producer | Entry | Notes |
|---|---|---|
| Console editor | `VaultService.publish()` → `POST /publish` | sends the active buffer as `content` (a *string*), re-`HEAD`s `.srs` afterwards |
| CLI | `VAULT_KEY=… scripts/publish.sh <bucket> <file.json>` | local bucket-name + JSON-syntax pre-checks, then `POST /publish` |
| GeoIP refresh | `POST /rule-set/geoip-refresh` | second producer through the same validate → compile → pair-write chain (see below) |

`POST /publish` is registered on the raw path (any method) so CORS preflight
works; `preflight` answers `OPTIONS` with 204 and sets
`Access-Control-Allow-Headers: Content-Type,X-Vault-Key,X-Router-Key`,
`Cache-Control: no-store`, and `Access-Control-Allow-Origin` only for whitelisted
origins.

### CLI path (`scripts/publish.sh`)

`VAULT_KEY=… scripts/publish.sh <bucket> <file.json>` is the scripted producer.
It fails locally before any network call when the key, bucket or file argument
is missing, when the file does not exist, when the bucket name fails the same
`rs-[a-z0-9-]*|bard-domains` shape rule the server uses, or when the local
`python3` `json.load` pre-check fails. The request body is assembled into a
`mktemp` file (`{"bucket":…, "content":"<raw text>"}`) rather than passed as a
shell argument, the file path is handed to `python3` through `argv` so quotes and
spaces are safe, `VAULT_KEY` is read only from the environment (never from a
command-line argument, so it stays out of `ps`), and the `curl` call uses
`-m 60`. `CONSOLE` overrides the target console URL.

## Authentication: origin whitelist or key

- **401** without `X-Vault-Key` unless the request comes from the console page
  itself. `publishAllowedOrigin` looks at `Origin`, falls back to `Referer`
  (scheme + host), and compares against `allowOrigins` in
  [service/config.go](../../service/config.go). Opening the console is treated as
  the permission to edit rules, so rule editing never requires typing a router
  clash secret — a decision recorded in the handler comments.
- **Scripts** send `X-Vault-Key`; `vaultKeyEqual` does a constant-time compare
  and returns false for an empty header or unset `VAULT_KEY` (the service
  refuses to start without `VAULT_KEY`).
- The site-wide `loginGate` wraps the whole mux and accepts a valid
  `sbm_session` cookie **or** a correct `X-Vault-Key` (only anonymous
  `GET`/`HEAD /subscribe/…` reads are exempted), so a logged-in editor never
  needs the key just to publish — and an anonymous request still cannot reach
  the handler. `handleGeoIPRefresh` repeats the same two conditions
  (`publishAllowedOrigin(r) || vaultKeyEqual(...)`) rather than sharing a helper.
- Bucket *write* endpoints elsewhere (`/rule-set/create`, `/rule-set/rename`,
  delete) use `bucketWriteAuth`, which is the same origin rule **or**
  `routerAuth` — so a script may use `VAULT_KEY` or a router clash secret there.

## Server-side validation

`handlePublish` decodes `{"bucket": …, "content": …}` through
`decodeJSONLimited` (16 MB body cap), then applies these checks in order:

1. **Bucket name** — `bucketRe = ^(rs-[a-z0-9-]+|bard-domains)$` (400
   `bad bucket name`). The same regex gates every bucket surface, so a name that
   passes here can never write outside the share subdirectory.
2. **Rule document** — `parseRules(req.Content)`:
   - `content` may be an object **or** a JSON-encoded string; a leading `"` makes
     `parseRules` unwrap one string layer. This exists because CLI publishing and
     the console both send the string form, so both take the identical path.
   - `rules` must be present and a non-empty array (`rules[] required`).
   - Each entry must be a non-empty object
     (`rules[i]: must be a non-empty object`).
   - Each key must be one of the four `ruleKeys` — `domain`, `domain_suffix`,
     `domain_keyword`, `ip_cidr`
     (`rules[i]: unknown key "port"`). Anything else belongs to config, not a
     bucket.
   - Each value must be a non-empty array of non-empty strings
     (`rules[i]: <key> must be a non-empty array`,
     `rules[i]: <key> entries must be non-empty strings`).
   - Errors keep the offending index so script output is actionable. Malformed
     JSON (including a truncated >16 MB body) returns `bad body: …` with the
     decoder message preserved for script debugging.
3. **`version` is not validated** — the incoming document's other top-level keys
   are ignored and the output is always re-serialized as `version: 1`. The
   `version === 1` check exists only in the console's `validate()`; a `version: 2`
   document (exactly what `sing-box geoip export` emits) is accepted and
   normalized. Extra top-level keys beyond `rules` are silently dropped.

Focused tests for this contract live in
[service/service_test.go](../../service/service_test.go) (`TestParseRules` covers
the object form, the JSON-string form, missing/empty `rules`, empty rule
objects, unknown keys, non-array values, empty strings, bad JSON;
`TestBucketWhitelist` pins accepted and rejected bucket names).

An empty `rules` array cannot be published (400). The complement of that rule is
that `POST /rule-set/create` writes the `.json` **only** (with
`{"version": 1, "rules": []}`) and never produces an `.srs`, and the console
refuses to publish a zero-rule buffer with the message "空桶不生成 .srs，先加规则再发布".

## Compile step

`compileRuleSet` owns the sing-box invocation:

- Creates a fresh `os.MkdirTemp` (`vault`) per publish, writes the normalized
  JSON to `a.json`, and runs
  `sing-box rule-set compile a.json -o a.srs` using the binary named by
  `SINGBOX` (default `/usr/local/bin/sing-box` on the admin host). The temp dir
  is removed on return.
- The subprocess runs under a **2-minute** `context.WithTimeout`, which is an
  explicit hardening: a hung `sing-box` used to hang the HTTP request forever.
  When the context expires the error is `compile 超时（2 分钟未结束，sing-box 可能卡住）`
  rather than a generic failure.
- Errors carry a stage prefix — `tmp:`, `write tmp:`, `compile failed:`,
  `read srs:` — and the compiler's stderr/stdout is truncated to the **last 400
  bytes** (`trunc`), because the tail of a sing-box error is the informative part.
- **Compile-before-write invariant:** the `.srs` bytes are produced in temp
  storage and only returned on success, so "编译失败不落 NAS" — a router can never
  pull a half-built or stale-compiler bucket.

Normalization happens *before* compiling:
`json.MarshalIndent({"version":1,"rules":rules}, "", "  ")` plus a trailing
newline, matching the console's 「格式化」 output. The same normalization is
re-applied by the GeoIP producer.

## Write-back ordering and storage failure

- **Storage probe first.** `currentShareFS().List()` is called before any
  expensive work; a failure returns **503** `share 不可用：…`. This is a real
  round trip on SMB (a connect/mount attempt with a 15 s timeout and one retry),
  not a flag read.
- **Pair write, `.json` then `.srs`,** each through `ShareFS.WriteFile`. Every
  backend (`localShare`, `smbShare`, `sftpShare`) implements it as *write to
  `<name>.tmp-sbm` then rename*, so a router polling at that instant sees either
  the old file or the complete new file — never a partial read. `WriteFile`
  failures return **500** with `write json: …` or `write srs: …`.
- **Ordering consequence:** the two renames are not one transaction. If the
  `.json` write succeeds and the `.srs` write fails, the request is 500 and the
  stored source is already ahead of the compiled artifact; the next successful
  publish (or GeoIP refresh) re-syncs them. Until then the console's `.srs`
  `HEAD` metadata (`VaultService.head`: size + `Last-Modified`, refreshed only
  after a successful publish) still describes the previous compile.
- **Audit row last.** Only after both writes succeed does the handler log,
  compute the 16-hex `sha256` prefix of the compiled `.srs`, and call
  `logPublish` → `INSERT INTO publish_log(bucket,json_bytes,srs_bytes,sha256,ts)`.
  That insert is best-effort: a missing/broken SQLite database logs a warning
  and never fails the publish (see [SQLite Persistence](../concepts/persistence-sqlite.md)).
- **200 response** carries `{ok, bucket, json, srs, sha256, hint}` where `hint`
  repeats the "routers refresh in about 60 s" expectation. Failures reuse the
  uniform `{"error": "…"}` body shape, which is how `PublishResp` in the console
  models and `errMsg()` read it.

## GeoIP refresh: the second producer

`POST /rule-set/geoip-refresh` ([service/geoip.go](../../service/geoip.go))
exists because SagerNet's `sing-geoip` releases now ship only the binary
`geoip.db` / `geoip-cn.db` databases and no pre-compiled `.srs`. The handler
turns a `.db` into rule-source JSON with `sing-box geoip export` and then reuses
`parseRules` and `compileRuleSet` from the publish chain.

```mermaid
flowchart LR
  REQ["POST /rule-set/geoip-refresh"] --> AUTH["origin whitelist or X-Vault-Key"]
  AUTH --> PICK["dedupe countries, cn and hk only"]
  PICK --> DL["fetch pinned .db via mirror prefixes"]
  DL --> EXP["sing-box geoip export to rule-source JSON"]
  EXP --> VAL["parseRules validation"]
  VAL --> COMP["compileRuleSet in temp dir"]
  COMP --> PROBE["ShareFS List probe"]
  PROBE --> PAIR["write normalized json then srs"]
```

*Per-country refresh: every step happens in a temp directory, and only a fully exported, validated and compiled result reaches the NAS.*

Details that matter operationally:

- **Pinned release.** `geoipRelease = "20261112"` is baked into `geoipBaseURL`
  (`https://github.com/SagerNet/sing-geoip/releases/download/<release>/`), so
  refreshing never pulls `latest` and the bytes cannot drift under you.
  `geoipCountries` is the whole mapping table: `cn` → `geoip-cn.db` →
  `rs-cn-ip`, `hk` → `geoip.db` → `rs-hk-ip`.
- **Mirrors.** `fetchGeoIPDB` iterates `versionMirrors()` (env
  `SINGBOX_MIRRORS`, default `https://gh-proxy.com/,https://ghfast.top/,` — the
  trailing empty entry means direct). The first prefix returning HTTP 200 and at
  least 1 KB wins; the winning prefix label is reported back as `source`
  (`直连` for direct). The 1 KB floor is deliberately much smaller than the 1 MB
  floor used by the sing-box binary download, because `geoip-cn.db` is only a
  couple of hundred KB; a short/odd body is deleted and the next mirror is tried.
  Downloads use the shared `downloadClient` and set their own `User-Agent`.
- **Export.** `exportGeoIPRules` runs
  `sing-box geoip export <code> -f <db> -o <out>` under a **3-minute** timeout,
  then validates the result with `parseRules`. The export emits
  `{"version":2,"rules":[{"ip_cidr":[…]}]}` — the publish chain's `parseRules`
  accepts it because it never inspects `version`, and the CIDR count returned to
  the UI is the total number of array entries across all rules.
- **Same tail as publish.** Compile, then normalize to `version: 1` + 2-space
  indent + trailing newline, then `ShareFS.List()` probe, then `.json` and `.srs`
  writes. Storage problems here are *reported*, not 503: the handler has already
  spent the download/export time, so a probe failure becomes that bucket's
  `error: "存储通道不可用：…"`.
- **Response shape.** Always **200** with `{ok, results:[{country,bucket,cidrs,json,srs,sha256,source,error?}], hint}`;
  `ok` is false if any country failed. Countries are processed sequentially and
  independently, so a `cn` failure never blocks `hk` — each bucket carries its
  own `error` string and the loop keeps going. Request validation failures are the only
  4xx: empty `countries` → 400, and a list containing no `cn`/`hk` entry → 400
  after dedupe (unknown values are ignored, and the survivors are processed in
  the order first seen). The response hint states the policy:
  "两台路由约 60s 内自动刷新；新桶只发布，不自动引用".
- **No `publish_log` row.** Unlike `/publish`, a GeoIP refresh only writes a log
  line (`GeoIP 刷新 <bucket>: cidrs=… json=… srs=… sha=… 来源=…`).
- **Publish, never auto-reference.** This is an explicit product decision
  recorded in the file header (user ruling of 2026-12-03): the refresh writes
  the shared buckets only. It does not edit any router `config.json`, does not
  add `route.rule_set` entries, and leaves local `cn_ip`/`hk_ip` definitions
  untouched. The refreshed bucket simply appears in the console/file-tree and in
  the shared rule pool, and a human decides whether to reference it — which is a
  config change requiring check + restart. The console reflects the same stance:
  the button is labelled 「一键更新共享桶」 with the tooltip 「只发布，不自动引用」.
- **Focused tests** in [service/geoip_test.go](../../service/geoip_test.go) pin
  the two-country map (including that both bucket names satisfy `bucketRe` and
  that the region count stays 2), the generated download URLs (pinned release
  prefix, `.db` suffixes, cn ≠ hk), and the result struct fields.

## Router pickup, no-change and prefix rewrite

- Routers pull each bucket every 60 s (`update_interval: 1m`,
  `format: binary`) from the NAS public site; the console's verification loop is
  described below. The full serving picture is in
  [Rule-Set Bucket Model](../concepts/rule-set-buckets.md).
- **No-change publishes are no-ops on routers.** The server does not diff: every
  `/publish` recompiles and rewrites both files, so the `.srs` is rewritten even
  when nothing changed. sing-box decides by content hash, so a publish whose
  compiled bytes are identical does not trigger a re-download on any router
  (touching a file without changing its content does nothing). The remaining
  staleness on the read side is the NAS nginx file-handle cache, 0–60 s.
- **Prefix rewrites are a separate channel.** If the public entry that routers
  fetch from changes, the `url` of every remote rule-set must change with it;
  that is `POST /public/rules/apply` in
  [service/public_rules.go](../../service/public_rules.go), which rewrites
  `route.rule_set[].url` to `normalizePublicBase(base) + <filename>` — the bucket
  **file name is preserved** from the old URL (falling back to `<tag>.srs`) so
  publishing needs no renaming, `local`/inline rule-sets are untouched, and
  identical URLs are skipped and not counted as changes. Because it edits config,
  it goes through `/router/apply` (backup → check → replace → restart → rollback)
  and therefore **does** restart routers. `GET /public/rules/preview` shows the
  per-router change count and up to three `from → to` samples first.

## Frontend pre-validation and the verification loop

- `VaultService.validate()` in
  [web/console/src/app/vault.service.ts](../../web/console/src/app/vault.service.ts)
  mirrors the server's structural rules for instant feedback: JSON parses,
  `version === 1`, `rules` is an array, each rule is a non-empty object whose
  keys are all in `ALLOWED` (`domain`, `domain_suffix`, `domain_keyword`,
  `ip_cidr`), and each value a non-empty array of non-blank strings. It reports
  per-rule positions and a `domain_suffix×N` style tally. It is stricter than
  the server on `version` (which the server overwrites) and is *not* the
  authority: the server re-validates everything.
- `RuleEditor.publish()` in
  [web/console/src/app/rule-editor.ts](../../web/console/src/app/rule-editor.ts)
  short-circuits on a failed `check`, on zero rules, and on unparseable JSON
  before calling `/publish`. On success it records the published text as the tab
  baseline (clearing the dirty flag), stamps `publishedAt`, re-`HEAD`s the `.srs`
  for size/`Last-Modified`, and refreshes the bucket list, the active search
  results and any dedup panel so the rest of the console shows the new state.
- After publishing: confirm in the editor (`publishedAt` + the `.srs` HEAD
  metadata), watch zashboard `rule=rule_set:<bucket>` hits, allow ≤ 60 s, and
  run `scripts/check.sh` — the checks themselves are described in
  [Health Checks & Rollback](../operations/health-checks-and-rollback.md).
- `RuleEditor.refreshGeoIP()` posts the ticked countries (CN/HK checkboxes),
  then re-lists buckets so `rs-cn-ip` / `rs-hk-ip` appear in the file tree, and
  summarizes per-bucket results as `rs-cn-ip 8101条 / 216KB` style text with a
  failure count when any country errored.

## Failure semantics at a glance

| Stage | Failure | Reply |
|---|---|---|
| CORS preflight | `OPTIONS` | 204, no handler work |
| Login gate | no session, no key | 401 `未登录：…` (before the handler) |
| Publish auth | neither whitelisted origin nor correct key | 401 `bad key` |
| Body | unparseable / oversize | 400 `bad body: …` (decoder message kept) |
| Bucket name | fails `bucketRe` | 400 `bad bucket name` |
| Rule structure | any `parseRules` error | 400 with the per-index message |
| Storage | `List()` fails | 503 `share 不可用：…` (checked *before* compiling) |
| Compile | sing-box nonzero exit / timeout / temp I/O | 500 with stage prefix, last 400 bytes of output |
| Write | `.json` or `.srs` rename fails | 500 `write json: …` / `write srs: …` |
| Audit | SQLite unavailable | ignored beyond a log line; publish still 200 |
| GeoIP refresh | download / export / validate / compile / storage / write | HTTP 200, per-bucket `error` string, top-level `ok: false` |

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is, the whitelists, the read channels, and the search/dedup endpoints that read buckets back.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the atomic tmp+rename write target and how the backend is chosen or hot-swapped.
- [Auth and CORS](../concepts/auth-and-cors.md) — the origin whitelist and the login gate shared with the rest of the console API.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `publish_log` audit row.
- [Rule Hit Simulation](../concepts/rule-hit-simulation.md) — verifying that a freshly published bucket actually matches, before and after the 60 s pull.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the `check.sh` loop and the config-channel path that carries the restart.
- [Storage Rewire & Public Rules Flow](storage-rewire-public-rules.md) — the full NAS/entry-point change sequence, including the URL prefix rewrite and `/share/health`.
- [Console Data Flow](console-data-flow.md) — how the console fetches, validates and refreshes the data this workflow writes.
- [Verification](../testing/verification.md) — the test files and assertions that pin the validation and GeoIP-mapping contracts.
