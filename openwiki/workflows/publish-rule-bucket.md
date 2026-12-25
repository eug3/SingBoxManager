---
type: workflow
title: Publish Rule Bucket Flow
description: The publish pipeline from an edited bucket document to a NAS .json plus compiled .srs pair — the two auth gates, bucket-name and rule-key validation, local sing-box compilation, atomic paired writes, the publish_log row, per-stage failure codes, and the console's pre-validation and verification loop.
tags: [publish, rule-buckets, compile, zero-downtime, audit]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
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
  - id: openwiki-source-a4eb7af806e5bfcc9337c1f0
    resource: repo://web/console/src/app/models.ts
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Publish Rule Bucket Flow

Publishing is the only path that regenerates a bucket's rule content together
with its compiled `.srs` (create writes a lone empty `.json`, rename and delete
only move or remove existing bytes). Three callers reach the same chain:

- the console's rule editor ("保存并发布") → `VaultService.publish()` → `POST /publish`,
  sending `content` as a JSON **string**;
- the CLI `scripts/publish.sh <bucket> <file.json>` → the same endpoint, same
  string form;
- `POST /rule-set/geoip-refresh` (`service/geoip.go`), which never crosses HTTP
  for the write itself but calls the very same `parseRules` → `compileRuleSet`
  → canonical-normalize → paired-write chain.

The route is registered as `mux.HandleFunc("/publish", handlePublish)` with no
method prefix: `OPTIONS` is answered `204` by `preflight`, everything else
falls through to the handler.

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

*Auth → validate → compile → write → log → 60 s pull. A failed compile never
lands on the NAS.*

## Two gates, not one

A browser publish passes **both** of these; a script only has to satisfy the
second.

1. **Site-wide login gate.** `loginGate` (`service/login.go`) wraps the whole
   mux. It lets through the `loginPublic` paths (`/login`, `/health`,
   `/favicon.ico`, `/logout`), any request with a valid `sbm_session` cookie,
   and any request carrying a correct `X-Vault-Key`; everything else gets
   `401 {"error":"未登录…"}` (or a `302` to `/login` for HTML navigations).
2. **The handler's own check.** `handlePublish` then requires
   `publishAllowedOrigin(r)` **or** `vaultKeyEqual(X-Vault-Key)`.
   `publishAllowedOrigin` looks at `Origin` (modern browsers always send it on
   a same-origin POST), falls back to the `Referer`'s scheme+host, and compares
   for exact membership in `allowOrigins`. `vaultKeyEqual` is a constant-time
   compare against the `VAULT_KEY` env value and returns false when either side
   is empty; `main()` refuses to start when `VAULT_KEY` is unset.

Consequences worth remembering when changing either side:

- A logged-in editor at `http://192.168.31.99:9099/edit/` passes gate 2 on
  `Origin` alone, so publishing never requires the operator to type the clash
  secret — the "发布密钥" box only feeds `X-Vault-Key` (empty when unset).
- Bucket writes are authorized **independently of router `clash_api` secrets**:
  unlike `/router/*`, `/publish` never accepts a router secret, only `VAULT_KEY`
  or a whitelisted page origin.
- Scripts (`scripts/publish.sh`, and the `check.sh` / `deploy_console.sh` /
  `deploy_service.sh` assertions that `/publish` without a key returns `401`)
  rely on `VAULT_KEY` for both gates.
- `bucketWriteAuth` in `buckets.go` reuses `publishAllowedOrigin`, so
  create/rename/delete share gate 2's origin rule.

## Stages

1. **Body decode** — `decodeJSONLimited` caps the body at 16 MB
   (`jsonBodyMax`). Unlike the generic `readJSON` helper, `/publish` keeps the
   concrete parse error in the response (`400 bad body: <err>`) so CLI users can
   debug.
2. **Bucket-name whitelist** — `bucketRe = ^(rs-[a-z0-9-]+|bard-domains)$`
   (`service/config.go`); a miss is `400 bad bucket name`. This is what keeps a
   publish from becoming an arbitrary path write onto the NAS.
3. **Rule validation** — `parseRules` (see below); per-index messages
   (`rules[2]: unknown key "port"`) are preserved.
4. **Share reachability probe** — `currentShareFS().List()`; SMB really
   connects, local mode reads the directory. Failure is `503`, before any work
   is done.
5. **Canonicalization** — the accepted rules are re-marshalled as
   `{"version": 1, "rules": [...]}` with 2-space indent and a trailing newline.
   Every other top-level key in the submitted document is **dropped**, and the
   client's `version` and formatting are ignored.
6. **Compile** — `compileRuleSet` writes the canonical JSON to a fresh
   `os.MkdirTemp("", "vault")` directory and runs
   `<SINGBOX> rule-set compile a.json -o a.srs` (binary path from the `SINGBOX`
   env var, default `/usr/local/bin/sing-box`) under a 2-minute
   `context.WithTimeout`. Error texts are stage-prefixed: `tmp`, `write tmp`,
   `compile 超时（2 分钟…）`, `compile failed: <last 400 bytes of output>`,
   `read srs`. Nothing touches the NAS until the `.srs` bytes are in hand.
7. **Paired write** — `<bucket>.json` then `<bucket>.srs`, each through
   `ShareFS.WriteFile`, which is temp-name-then-rename (`<path>.tmp-sbm`) in all
   three backends, so a router never pulls a half-written file. Failures are
   `500 write json: …` / `500 write srs: …`.
8. **Audit** — `logPublish(bucket, len(json), len(srs), sha)` inserts into
   `publish_log(bucket, json_bytes, srs_bytes, sha256, ts)` (the `actor` column
   exists but is not populated by this path). It is best-effort: a missing or
   broken database only logs, never fails the publish. The rows surface through
   `GET /db/info` as `publishes` (the 5 newest, newest first).
9. **Response** — `200 {"ok":true,"bucket":…,"json":<bytes>,"srs":<bytes>,
   "sha256":<16 hex>,"hint":"两台路由约 60s 内自动刷新"}`. The `sha256` is the
   **first 16 hex characters** of the compiled `.srs` digest, and the same value
   is printed in the `published <bucket>: …` server log line.

## Failure semantics by stage

| Status | Stage | Notes |
|---|---|---|
| `401` | login gate | `未登录：请先在页面登录（一周内免登录）`; the gate runs before the handler |
| `401` | handler auth | `bad key` — neither a whitelisted page origin nor a matching `X-Vault-Key` |
| `400` | body decode | `bad body: <concrete json error>` |
| `400` | bucket name | `bad bucket name` |
| `400` | rule structure | per-index text from `parseRules` |
| `503` | share probe | `share 不可用：<err>` |
| `500` | compile | stage-prefixed compile error, output tail only |
| `500` | write | `write json: …` or `write srs: …` |
| `200` | success | sizes + sha prefix + 60 s hint |

The pair is two independent atomic writes, so a failure on the `.srs` write
leaves a **new `.json` next to the old `.srs`** and no `publish_log` row. That
skew is repaired by simply publishing again (compilation always re-derives the
`.srs` from the `.json`); routers keep serving whatever `.srs` is on disk
meanwhile, which is the old content, not a broken one.

## `parseRules` — what a bucket document may contain

- `content` may be an **object or a JSON-encoded string**. `parseRules` checks
  whether the raw bytes start with `"` and unwraps one string layer first, so
  the CLI's string form and the console's object/string form are both accepted.
- `rules` must be a non-empty array of non-empty objects (`rules[] required`,
  `rules[N]: must be a non-empty object`).
- Every key must be in `ruleKeys` — `domain`, `domain_suffix`,
  `domain_keyword`, `ip_cidr` — otherwise `rules[N]: unknown key "…"`.
- Every value must be a **non-empty array of non-empty strings**
  (`rules[N]: <key> must be a non-empty array`, `… entries must be non-empty
  strings`).
- The server never validates or preserves `version`; it always rewrites it to 1.

`service/service_test.go` (`TestParseRules`) pins exactly these cases, plus
`TestBucketWhitelist` for `bucketRe` / `rsFileRe`. There is no unit test for
`compileRuleSet` (it needs the sing-box binary) and no HTTP-level test of
`handlePublish`; the pipeline's operational guards are the `401` assertions in
`scripts/check.sh`, `scripts/deploy_console.sh` and `scripts/deploy_service.sh`.

## Request-shape compatibility

Both of these are relied on by existing callers, so changing them breaks the
CLI and the console at once:

- **`content`** — object *or* JSON string, per above. `scripts/publish.sh` reads
  the file as text and posts `{"bucket": …, "content": "<file text>"}`.
- **Response** — the console's `PublishResp` interface expects
  `{ok, bucket, json, srs, sha256, hint?, error?}`; error bodies are
  `{"error": "…"}` (`fail()`), which the console's `errMsg()` unwraps. Keep the
  field names and keep `json`/`srs` as byte counts.
- **`scripts/publish.sh`** — reads `VAULT_KEY` from the environment only (never
  argv, so it stays out of `ps`), defaults `CONSOLE` to
  `http://192.168.31.99:9099`, pre-checks that the file parses as JSON, builds
  the body into a `mktemp` file so the payload never lands in the command line,
  and posts with `curl -m 60`. Its local bucket check is a shell `case`
  (`rs-[a-z0-9-]*|bard-domains`) that is deliberately coarser than `bucketRe`:
  `rs-` and uppercase variants pass locally and are then rejected `400` by the
  server, which stays authoritative.

## Frontend pre-validation and the verification loop

`VaultService.validate()` (`web/console/src/app/vault.service.ts`) runs on
every editor keystroke and mirrors the server's rule checks — `version === 1`,
`rules` is an array, per-entry object shape, the same four-key `ALLOWED` set,
non-empty string arrays — and returns a summary such as
`合法 · 3 条规则 / 12 条目`. It is *advisory*; the server still validates. Two
deliberate divergences:

- the client requires `version === 1` (the server ignores `version` and
  overwrites it), and
- the client accepts an empty `rules` array and a bare string value (it wraps
  non-arrays into a one-element array), while the server rejects both. The
  editor compensates by refusing to publish zero-rule documents itself
  (`rules 为空：空桶不生成 .srs，先加规则再发布`), which matches the fact that
  `POST /rule-set/create` writes a json-only bucket.

`RuleEditor.publish()` blocks on a failed `check`, clears the previous result,
then on success sets `baseline` to the published text (clearing the dirty
state), stamps `publishedAt`, re-`HEAD`s the `.srs` for size/`Last-Modified`,
and refreshes the bucket list, the active search, and the dedup scan. HTTP
errors are unwrapped from the response body and shown in the tab's result area
without losing the draft.

After publishing, the operator's loop is:

1. wait ≤60 s (routers declare buckets as remote rule-sets with
   `update_interval: 1m`; the router log line is `updated rule-set <bucket>`);
2. confirm in the editor with "重新拉取" (`reloadActive()` → `loadTab`, which
   re-`GET`s `/rule-set/<bucket>.json` and re-`HEAD`s the `.srs`, prompting
   first if the tab is dirty);
3. watch zashboard's connection table for `rule=rule_set:<bucket>`;
4. run `scripts/check.sh` for the channel-level health pass.

Two operational gotchas: re-publishing byte-identical content changes nothing
on the routers (sing-box decides by content hash, so the NAS rewrite is
invisible), and the NAS nginx keeps file handles for ~1 min, so a freshly
published URL can briefly serve the previous bytes.

## GeoIP refresh reuses this chain

`POST /rule-set/geoip-refresh` does **not** add its own validation, compile or
write logic. `refreshOneGeoIP` downloads the pinned `sing-geoip` `.db`, runs
`sing-box geoip export`, then hands the exported document to the same
`parseRules`, the same `compileRuleSet`, the same `version: 1` + 2-space-indent
+ trailing-newline normalization, the same `currentShareFS().List()` probe and
the same `WriteFile` pair (`.json` then `.srs`), and reports the same 16-hex
`sha256` prefix. Auth is identical too (`publishAllowedOrigin` or
`vaultKeyEqual`), which is why a change to the publish chain changes GeoIP
refresh for free — and why a break in it breaks both. The one difference is
reporting: refresh returns per-bucket results with `error` fields and HTTP
`200` even on partial failure (`ok:false`), instead of a per-stage status code.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is, the name whitelists, the lifecycle endpoints, and the search/dedup endpoints that read buckets back.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the write target and the temp+rename `WriteFile` contract.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `publish_log` audit row and `/db/info`.
- [Auth and CORS](../concepts/auth-and-cors.md) — the login gate, `allowOrigins`, and `VAULT_KEY`.
- [Router Config Apply](router-config-apply.md) — the other half of rule-set edits: referencing buckets from `route.rule_set` on the routers.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — `scripts/check.sh` and the "published rules not taking effect" triage.
