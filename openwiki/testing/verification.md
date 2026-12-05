---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — the Go unit/regression suites, the console ops regression runner over bundled pure modules, real-router fixture policy, the mock clash_api acceptance server, scripts/check.sh, and the pre-deploy checklist including the rule-semantics dual-dimension rule.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, pre-deploy]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-0bed713c03de62cb8f782dc4
    resource: repo://service/db_perm_test.go
  - id: openwiki-source-52ccdf5cb207acab40fa1708
    resource: repo://service/equivalence_test.go
  - id: openwiki-source-4531c2d811b3a940d3784d73
    resource: repo://service/httpx_test.go
  - id: openwiki-source-a6dfad58139bf5e5f5085013
    resource: repo://service/login_test.go
  - id: openwiki-source-65256253ce904011fd84420e
    resource: repo://service/pool_ping_test.go
  - id: openwiki-source-2c165278eeb3d2f159ad83ff
    resource: repo://service/router_config_write_test.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-d1f515dc7fffc7b61b66b712
    resource: repo://web/console/.gitignore
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-cc8239c7aeec1c27aa5add57
    resource: repo://web/console/test/ops/fixtures/README.md
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Testing & Verification

Verification is layered: fast pure-function guards run locally before any
deploy, a real-browser loop and `scripts/check.sh` validate the deployed
system, and a rule-semantics rule governs any change to rule-bucket structure.
There are no component-level UI unit tests — console behaviour is proven by the
pure-model ops runner plus a real-browser acceptance pass (and the mock
clash_api server for data-shape-heavy pages).

## The verification pipeline

```mermaid
flowchart TD
  Local["local gates before deploy"] --> Go["cd service && gofmt -l . && go vet ./... && go test ./..."]
  Local --> Ops["cd web/console && npm run test:ops"]
  Local --> Build["ng build and tsc --noEmit"]
  Go --> Gate{"all green?"}
  Ops --> Gate
  Build --> Gate
  Gate -->|"no"| Fix["fix and rerun narrowest failing suite"]
  Fix --> Gate
  Gate -->|"yes"| Deploy["deploy_service.sh / deploy_console.sh"]
  Deploy --> Browser["real-browser loop gate to revert"]
  Browser --> Check["scripts/check.sh tiered by LOGIN_PW / VAULT_KEY"]
  Rebuild["bucket restructuring?"] --> Equiv["domain plus IP dual-dimension equivalence"]
  Equiv --> Gate
```
The layered gates: pure-function suites before deploy, browser and chain checks after, with the rule-semantics check as a gating condition on bucket changes.

Prefer the **narrowest quiet validation that proves the changed behavior**: run
the one Go test or the one `test/ops/*.mjs` file that covers the edit, and only
escalate to the full suites when the change is broad. When a gate fails, keep
the complete failure output (do not truncate a stack or assertion list) — that
is the evidence used to localize the regression.

## Go suites (`cd service && go test ./...`)

The service is one Go package (`package main`) with many files, so every test
compiles into the same package and can reach unexported helpers directly.
Most tests are pure-function or `httptest`-backed guards; they do not touch real
routers, the NAS, or the network.

Current `service/*_test.go` files and what each guards:

- `service_test.go` — `/publish` rule-structure validation (`parseRules`),
  static-path traversal safety (`safeJoin`), bucket/file-name whitelists,
  remote-output summarization (`cleanLine`), tail-preserving `trunc`, and
  router host whitelist + credential-file error wording (the front-end gate's
  trigger term 「未配置路由凭据」).
- `rules_summary_test.go` — `summarizeRules` counts and the no-restart/structure
  classification fields, over embedded sample configs with both string and
  array `rule_set` references.
- `equivalence_test.go` — equivalence-refactor guards: DHCP-lease + ARP client
  roster merge (lowercased MAC, `hostname=*` unnamed, all-zero MAC dropped),
  public rule-base normalization, rule-set filename fallback, remote URL
  rewrite (remote-only, filename preserved, idempotent, local untouched),
  stored-password reuse on blank input, remote-script failure markers, and a
  no-panic guard for an invalid stored `publicBase`.
- `buckets_search_test.go` — rule-set text search: plain/case matching, UTF-16
  column positions, regex with zero-width defense, long-line preview and cap,
  and the local-share search handler.
- `buckets_dedup_test.go` — exact/covered duplicate analysis across four
  layers, exact UTF-16 positions, and the duplicate handler's auth + draft
  overlay behavior.
- `router_dns_test.go` — DNS takeover/release script generation, poisoned vs
  taken-over status parsing, the Google probe classifier, and UCI value
  quoting.
- `router_config_write_test.go` — the no-restart write channel: the script must
  back up first, install atomically (`cp`+`chmod`+`mv`), verify sha256, and
  **must not** restart the service (otherwise 「设置为默认」 would cut the
  network for nothing).
- `geoip_test.go` — the cn/hk country→db/bucket map, download-URL prefix and
  suffix, and result-shape fields (guards against hand-edited bucket/version
  mistakes).
- `pool_ping_test.go` — address assembly (numeric/string port, IPv6 brackets,
  invalid ports), concurrency/limits, and success/failure/timeout result
  shapes, with `poolPingDial` replaced so no external network is used.
- `pool_vps_test.go` — projecting VPS records into pool nodes and merge /
  strip projection round-trips.
- `sharecfg_test.go` — subscribe directory derivation from the rule-set share
  (sibling path), `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides, and the
  default subscribe base no longer pointing at `/rule-set/`.
- `client_icons_test.go`, `backends_test.go`, `pool_test.go`, `login_test.go`,
  `db_perm_test.go`, `httpx_test.go`, `ssh_console_test.go`, `subscribe_test.go`,
  `vps_test.go`, `vps_clients_test.go`, `vps_inbound_test.go`, `vps_reality_test.go`,
  `vps_version_test.go` — the remaining HTTP helpers, DB permissions, login
  gate, SSH console, pool/backend/icon handlers, subscription config, and VPS
  planning/client-extraction/version orchestration. Notably: `db_perm_test.go`
  pins the SQLite directory at 0700 and the db plus `-wal`/`-shm` sidecars at
  0600; `login_test.go` pins that the password never appears in logs and that a
  corrupt/empty/unreadable config is fail-closed; `httpx_test.go` pins the 16 MB
  request-body cap on both `readJSON` and `readJSONLenient`; `vps_*` tests pin
  script injection-safety and version/progress lifecycle semantics.

Deploy gates for the Go side (`docs/architecture.md` §5): `gofmt -l .` empty,
`go vet ./...` clean, and `go test ./...` all green before any deploy.

## Console ops runner (`npm run test:ops`)

`web/console/test/run-ops-tests.mjs` is the console's regression harness. It
wipes and recreates `web/console/.test-build`, esbuild-bundles the current
**eleven** "pure" modules to ESM, then imports each `test/ops/*.mjs` file and
tallies its assertion rows. The bundled entries are `config-ops.ts`,
`shared-pool.service.ts`, `vps-model.ts`, `rule-editor-model.ts`, `dns-inbound.ts`,
`group-default.ts`, `backends-model.ts`, `flow-model.ts`,
`shared-subscribe-model.ts`, `subscribe-graph-model.ts`, and
`subscribe-compose-model.ts`. The tests deliberately import only these bundled
pure modules, so they need no browser, no Angular bootstrap, and no
`localStorage`.

The current `test/ops/*.mjs` entry list (20 files, in runner order):

`fingerprint`, `pool-nodes`, `pool-rules`, `pool-override`, `rule-applied`,
`group-apply`, `detach`, `format-casing`, `cond-merge`, `string-rule-set`,
`tun-exclude`, `vps-model`, `rule-editor-model`, `dns-inbound`, `group-default`,
`backends-model`, `flow-device`, `rule-defs`, `subscribe`, `subscribe-compose`.

These cover rule fingerprinting and rule-applied detection, pool node/rule/
override composition, group apply and detach flows, config-format casing,
condition merging, string rule sets, TUN private-network exclusion, the VPS
model, the rule editor, DNS inbound handling, group defaults, backend selection,
flow grouping, rule-set definition maintenance (missing-definition fill-in,
stale-definition cleanup, rename sync), subscribe-name validation and template
composition, and the subscribe canvas model.

The runner `chdir`s to `test/ops` so relative fixture paths resolve, logs each
file as `PASS`/`FAIL` with a `n/total` assertion count and any failed row names,
prints an `ALL PASS` / `N FAILED` summary with the total assertion count, and
exits 1 if any assertion failed. A skipped fixture case is printed as `SKIP`,
not counted as a pass.

### Fixture policy

`cond-merge` and `string-rule-set` are the two fixture-dependent cases. The
runner skips them when `test/ops/fixtures/router-32.json` is absent; the other
cases run normally. The fixtures are real router `config.json` files that
**contain real node secrets**, so they are gitignored
(`web/console/.gitignore`: `test/ops/fixtures/*.json`) and **must never be
committed**. Operators fetch them locally from the router via ssh / the
`/router/config` API (see `test/ops/fixtures/README.md`). As defense in depth,
the local fixture files have had their sensitive fields replaced with `FAKE-…`
placeholders while preserving structure, tags and rules, so the tests still
pass even if a copy leaks. The README documents three local files:
`router-32.json`, `router-172.16.8.1.json`, and `router-32-api.json`.

## mock_clash.mjs acceptance mode

`scripts/mock_clash.mjs` is a local fake clash_api plus static host for the
Angular console build, used to acceptance-test the UI in an environment with
no real router (real routers' `:9090` is typically LAN-only and key-protected).
Usage: build the console with
`cd web/console && npx ng build --configuration development --base-href=/`,
run `node ../../scripts/mock_clash.mjs`, open `http://127.0.0.1:8080/`, and set
the backend address to `http://127.0.0.1:8080` (any key works). `MOCK_PORT`,
`MOCK_CONNS` and `MOCK_DIST` override the defaults (port `8080`, ~420
connections, `web/console/dist/console/browser`).

It simulates the sing-box 1.15 clash_api response shapes (metadata fields,
`chains[0]` as the actual exit and the last as the group, `rule` as a
`rule_set=… => route(…)` expression) and three dynamics: growing byte counters,
natural connection churn, and manual disconnect. By default ~420 connections
are seeded (the first 15% aged 30 min–2 h to populate the ≥5 min / ≥30 min
views), about 12% have a TTL so they disappear and get replaced, and about 8%
are "stuck" (never grow) to demonstrate idle/zombie samples and bulk
disconnect. `GET /connections` advances the simulation and returns
`connections` plus total upload/download; `DELETE /connections` and
`DELETE /connections/:id` remove connections. The mock also stands in for the
console's same-origin endpoints (`/share/health`, `/share/config`, `/publish`,
`/router/*`, `/vps/*`, pool/backends/icons, `/configs`) and then falls back to
serving the built SPA with an `index.html` fallback. This is where
data-shape-heavy pages — above all the connections browser — get validated.

## Pre-deploy checklist (docs/architecture.md §5)

1. `ng build` — no ERROR; for the Go side also `gofmt -l .` empty and
   `go vet ./...` clean, then `go test ./...` green.
2. Real-browser closed loop after deploy: 门禁→读取→表单→暂存→校验→应用→还原
   (gate → read → form → stage → check → apply → revert).
3. Post-apply re-check: clash `/version` 200, api port reachable, egress probe
   204; config backups (`config.json.bak-<ts>-before-apply`) live on the router,
   rollback = copy back + restart.
4. **Rule-semantics rule**: any rule-bucket restructuring (add/remove/move a
   bucket, reorder rules, merge a shadow bucket into its main bucket) requires
   the **domain + IP dual-dimension equivalence check**. Rule evaluation is
   ordered and shadow buckets (`rs-custom-2`, `rs-openai-2`, `rs-custom-3`) only
   work by intercepting a keyword at a specific order position, so a domain-only
   test gives a false pass: IP-only `ip_cidr` rules (e.g. a Telegram IP range
   moved ahead of `rs-tg`) are invisible to domain testing. This is a hard
   gate — see `docs/runbook.md` §5 pitfall 1 and §7, and `HANDOFF.md`.
5. `scripts/check.sh` after deploy (see below).

### The whole-chain gate: scripts/check.sh

`scripts/check.sh` is tiered by the environment variables passed to it; every
line prints what it expects and the exit code is 0 only when nothing failed:

- **Always** — console `/health` body; unauthenticated `/edit/` → 302 on both
  the LAN (`192.168.31.99:9099`) and EasyTier (`10.1.1.99:9099`) entries;
  `/login` 200 with `text/html`; `/router/config` without a key → 401; `/publish`
  without key → 401; unauthenticated Monaco loader → 302 and `/share/health` →
  401 (the `loginWantsHTML` pages-vs-APIs split); public `/edit/` → 404, public
  `/` 200, and the three sample buckets `rs-tg`/`rs-media`/`bard-domains`
  `.srs` 200.
- **`LOGIN_PW=…`** — login POST → 302, then logged-in `/edit/` 200, the
  `main-*.js` asset scraped from the page 200, Monaco loader 200, `/share/health`
  200 plus a JSON dump of its `file` and `http` channels, and the logout
  round-trip (the `-c` cookie-jar write-back is required, otherwise the stale
  cookie produces a false negative).
- **`VAULT_KEY=…`** — each router's clash_api `GET :9090/version` with the
  bearer key and CORS preflight for the exact page origins must return
  `Access-Control-Allow-Origin`; the legacy `http://192.168.31.8:888` origin is
  reported as information only, not enforced.

The deploy scripts each assert only their own unit; `check.sh` is the single
gate that spans console, public boundary, both routers, and the rule-bucket
channel. See [Health Checks & Rollback](../operations/health-checks-and-rollback.md)
for the payload details and rollback mapping.

## Audit snapshot (runbook §4.9, 2026-11-28)

The recorded verification bar at audit time: `go vet + go test` **27 cases**;
ops tests **183 assertions**; `npx tsc --noEmit -p tsconfig.app.json` 0 errors;
`scripts/check.sh` basic **13** / full **23** items. Those counts are a snapshot,
not the current bar — the Go suite has since grown substantially (the search,
dedup, DNS, geoip, ping, share-config and expanded VPS test files) and the ops
runner now has 20 entry files. Always enumerate the current test files rather
than relying on a recorded count.

Behavior changes that audit shipped and that verification guards: remote
failures report the real cause (connection failures retried, command failures
not retried), version deploy checks config **before** replace, login password
never logged + fail-closed config, 16 MB body cap, 2-minute compile timeout,
read timeout on the main port, shared-rule refs taken per-router,
publish-no-change and quick-switch editor races fixed, and numeric version
sort.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the pure modules the ops tests cover.
- [Deployment & Release Units](../operations/deployment.md) — where the gates run.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — post-deploy audit and rollback.
- [Rule-Set Buckets](../concepts/rule-set-buckets.md) — the buckets whose restructuring triggers the dual-dimension check.
