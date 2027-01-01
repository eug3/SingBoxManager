---
type: testing
title: Testing & Verification
description: How changes are verified before and after deploy — the Go test suites per subsystem (including rule-hit simulation, pool/VPS projection, ping, SSH dial and console), the console ops runner over eleven bundled pure modules and its fixture policy, mock_clash acceptance mode, tsc, and the pre-deploy checklist.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance, pre-deploy]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-cb0d0751c3d354edf012528c
    resource: repo://docs/plan-subscribe.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-65256253ce904011fd84420e
    resource: repo://service/pool_ping_test.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-a28d1d37f769424b4eb8eca6
    resource: repo://service/router_ssh_dial_test.go
  - id: openwiki-source-8789110d4dc3da7c8b11ce90
    resource: repo://service/rules_sim_match_test.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-b7409febac993a0063f19be7
    resource: repo://service/ssh_console_test.go
  - id: openwiki-source-d1f515dc7fffc7b61b66b712
    resource: repo://web/console/.gitignore
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-cc8239c7aeec1c27aa5add57
    resource: repo://web/console/test/ops/fixtures/README.md
  - id: openwiki-source-c3e605809cd772bc31dddb40
    resource: repo://web/console/test/ops/format-casing.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Testing & Verification

Verification is layered: fast offline Go unit/regression tests, esbuild-bundled
pure-function ops tests for the Angular console, TypeScript type-checking and
`ng build`, a local fake clash_api for data-shape-heavy UI acceptance, and
live HTTP/CORS checks plus a real-browser closed loop after deploy. The
assertions are deterministic and network-free (fake dialers, in-memory deps,
`httptest` servers); real-router proof is a separate step.

## Go suites (`cd service && go test ./...`)

All tests live in the single `main` package alongside the implementation, so
they can swap package-level dependencies (e.g. `vaultKey`, `poolPingDial`,
`sshDialPreferIPv4`'s dialer) and exercise HTTP handlers through
`httptest`. Deploy gates: `gofmt -l .` empty, `go vet ./...` clean,
`go test ./...` green. There are no component-level Angular unit tests; the
Go suite is the backend regression net.

| Area | Files | What is guarded |
|---|---|---|
| Core parsing & path safety | `service_test.go` | `/publish` rule schema validation (`parseRules`), static-dir traversal (`safeJoin`), bucket/file regex whitelists, remote output summarization (`cleanLine`), tail-preserving `trunc`, `ROUTER_HOSTS` whitelist and `pickRouter` missing-credential error |
| Rule summary & equivalence | `rules_summary_test.go`, `equivalence_test.go` | route-rule summarization; lease+ARP client roster merge, public rule URL normalization/rewrite, stored-password retention, remote-script markers |
| Rule sets: search, dedup, geoip | `buckets_search_test.go`, `buckets_dedup_test.go`, `geoip_test.go` | plain/case/Unicode UTF-16 column search, regex and zero-width regex defense, long-line preview/cap, local+share handler auth; exact and covered duplicate analysis with draft overlay; geoip country→bucket mapping, download URLs and result shape |
| Rule-hit simulator | `rules_sim_match_test.go` | target parsing (domain/IP/URL/wildcard rejection), ordered rule evaluation with `final`, three-valued logic and `invert`, rule-set sources (remote/local), path safety, evidence flattening; DNS-resolved IP hits, domain+IP shared destination group, TUN address/`route_exclude_address` exclusion, `route_address` allowlist, multi-IP split and DNS-failure `unresolved`, `nslookup` parsing |
| Router config & DNS | `router_config_write_test.go`, `router_dns_test.go`, `router_ssh_dial_test.go` | no-restart write channel key steps; DNS takeover/release script generation and status parsing; `sshDialPreferIPv4` IPv4-first fallback with auth-error short-circuit and dual-stack error reporting, `isSSHAuthError` |
| Pool & VPS projection | `pool_test.go`, `pool_vps_test.go`, `pool_ping_test.go` | pool auth + SQLite round-trip/validation; `vpsRec` → `sharedPoolNode` projection (`vps:<host>` ID, `endpoint` kind, read-only), masque tag normalization, VPS-ledger merge/strip and single-source-of-truth port propagation; `/pool/ping` host:port assembly (IPv6, invalid ports), success/sub-ms/timeout/error result shape, target cap and auth |
| SSH console | `ssh_console_test.go` | registered-target allowlist (no arbitrary-host jump), random hex session IDs, 401 on all `/ssh/*` endpoints without auth, unknown target 400, base64 input validation, session cap and active-count/idempotent close |
| HTTP, login, DB permissions | `httpx_test.go`, `login_test.go`, `db_perm_test.go`, `client_icons_test.go`, `backends_test.go` | 16 MB body cap and lenient JSON reader; default/broken/empty login fail-closed and password never logged, login form handler; private DB file permissions; client-icon and backend handlers with SQLite isolation and auth |
| VPS lifecycle | `vps_test.go`, `vps_clients_test.go`, `vps_inbound_test.go`, `vps_reality_test.go`, `vps_version_test.go`, `sharecfg_test.go`, `subscribe_test.go` | injection-safe deploy/probe scripts, masque config merge, adopt/clean ANSI, injection-safe quoting and stale-guard restart; client topology parsing and extraction; inbound conflict/upsert/delete preserving routes and script markers; Reality keypair/short_id; version parsing, layout validation, release selection, upgrade/rollback scripts and progress tracker lifecycle; share config sibling/override and subscribe name/config/list/migration |

The newer suites matter for safe changes: `rules_sim_match_test.go` encodes
the domain+IP dual-dimension semantics behind the rule-semantics rule below;
`pool_vps_test.go` ensures the shared pool follows the VPS ledger rather than
keeping a stale duplicate; `pool_ping_test.go` and `router_ssh_dial_test.go`
prove network behavior without touching the network; `ssh_console_test.go`
guards the jump-host security boundary.

## Console ops runner (`cd web/console && npm run test:ops`)

`test/run-ops-tests.mjs` deletes and recreates `web/console/.test-build/`,
esbuild-bundles **eleven** pure modules to ESM, `chdir`s into `test/ops` so
relative fixture paths resolve, then imports each assertion module and totals
its `[name, ok, extra]` rows. It prints `PASS`/`FAIL` per file plus failing
case names and `ALL PASS`/`<n> FAILED（<total> 断言）`, exiting 1 on any
failed assertion.

Bundled entry points:

- `config-ops.ts` (barrel over `config-core`, `config-tun`,
  `config-tag-normalize`, `config-regroup`, `config-pool-ops`) → `config-ops.mjs`
- `shared-pool.service.ts` → `shared-pool.mjs`
- `vps-model.ts` → `vps-model.mjs`
- `rule-editor-model.ts` → `rule-editor-model.mjs`
- `dns-inbound.ts` → `dns-inbound.mjs`
- `group-default.ts` → `group-default.mjs`
- `backends-model.ts` → `backends-model.mjs`
- `flow-model.ts` (barrel over `flow-types`, `flow-static`, `flow-graph`,
  `flow-layout`) → `flow-model.mjs`
- `shared-subscribe-model.ts` → `shared-subscribe-model.mjs`
- `subscribe-graph-model.ts` → `subscribe-graph-model.mjs`
- `subscribe-compose-model.ts` → `subscribe-compose-model.mjs`

The **twenty** assertion modules in `test/ops/` (in runner order):
`fingerprint`, `pool-nodes`, `pool-rules`, `pool-override`, `rule-applied`,
`group-apply`, `detach`, `format-casing`, `cond-merge`, `string-rule-set`,
`tun-exclude`, `vps-model`, `rule-editor-model`, `dns-inbound`,
`group-default`, `backends-model`, `flow-device`, `rule-defs`, `subscribe`,
`subscribe-compose`. They cover node fingerprints and pool/rule operations,
group apply and detach, casing/formatting and rule-set definition maintenance
(`rule-defs`), TUN exclusions, VPS planning, rule-editor and DNS inbound
models, device flows, subscriptions and subscription-canvas composition.

### Fixture policy

`cond-merge` and `string-rule-set` require real-router configs placed locally
as `test/ops/fixtures/router-32.json`, `router-172.16.8.1.json` and
`router-32-api.json` (see `test/ops/fixtures/README.md`). `format-casing`
also runs extra assertions when `router-32.json`/`router-172.16.8.1.json`
exist. When `router-32.json` is absent the runner prints `SKIP` for
`cond-merge` and `string-rule-set` and runs the rest normally.

Real-router fixtures contain all node credentials and must **never be
committed**: `web/console/.gitignore` ignores `test/ops/fixtures/*.json`, and
local copies are additionally sanitized to `FAKE-…` placeholders (structure,
tags and rules preserved so the tests still pass) as defense in depth.

## TypeScript and Angular build

- `cd web/console && npx tsc --noEmit -p tsconfig.app.json` — zero errors;
- `ng build` / `ng build --base-href=/edit/` — no ERROR (the pre-existing
  initial bundle budget warning is expected); hashed multi-file output must
  be deployed as a whole directory, not just `index.html`.

## mock_clash.mjs acceptance mode

`scripts/mock_clash.mjs` is a local fake clash_api plus static host for the
Angular build, used to accept the console without routers. Build first:
`cd web/console && npx ng build --configuration development --base-href=/`,
then `node ../../scripts/mock_clash.mjs` and open
`http://127.0.0.1:8080/` with backend address `http://127.0.0.1:8080` and
any key. `MOCK_PORT`, `MOCK_CONNS` (default 420), `MOCK_DIST` and fault
switches (`MOCK_CHECK_FAIL`, `MOCK_CONFIG_FAIL`, `MOCK_APPLY`, `MOCK_NOCRED`,
`MOCK_DEPLOY_FAIL`, `MOCK_VPS_FAIL`, `MOCK_VPS_UPGRADE_FAIL`,
`MOCK_VPS_UPGRADE_MS`, `MOCK_TG_REF`) vary shapes and failure branches.

It mimics sing-box 1.15 `/connections` shapes (metadata fields, `chains` with
the real outbound first and group last, `rule` expressions) and three
dynamics — growing byte counters, TTL-driven natural churn, and per-connection
or bulk `DELETE /connections` for manual disconnect — plus `/proxies`,
`/rules`, `/rule-set/*`, `/version`, `/router/*`, `/vps/*`, `/pool`,
`/publish`, `/share/health` and `/share/config`. Stateful selector switching
via `PUT /proxies/<tag>` and `/proxies/<name>/delay` are reflected on readback;
SPA fallback serves static files from `web/console/dist/console/browser`. This
is where data-shape-heavy pages (notably the connections browser's three age
buckets, closed-connection diff, sorting/grouping and detail view, and
disconnect operations deliberately not clicked on live routers) are validated.

## Pre-deploy checklist (`docs/architecture.md` §5)

1. `gofmt -l .` empty, `go vet ./...`, `cd service && go test ./...` green.
2. `cd web/console && npm run test:ops` all pass, `tsc --noEmit` 0 errors,
   `ng build` no ERROR.
3. Real-browser closed loop after deploy: 门禁→读取→表单→暂存→校验→应用→还原.
4. Post-apply re-check: clash `/version` 200, api port reachable, egress probe
   204.
5. **Rule-semantics rule**: any bucket restructuring requires the
   domain+IP dual-dimension equivalence check — pure `ip_cidr` rules are
   order-sensitive and IP-only rules give a false pass under domain-only
   testing; shadow buckets must stay in place (see
   [Health Checks & Rollback](../operations/health-checks-and-rollback.md)).
6. `scripts/check.sh` after deploy: basic mode (no secrets) asserts the login
   gate split (pages/static → 302, APIs → 401), `/login` HTML, public
   boundary (`/edit/` 404, homepage and sample buckets 200), and prints
   `/health`;
   `LOGIN_PW=…` adds logged-in page/`main-*.js`/Monaco/`/share/health`
   and logout assertions; `VAULT_KEY=…` adds both routers' `/version` and
   exact CORS-origin checks. Exit code 0 only when all assertions pass.

## Audit snapshot (`docs/runbook.md` §4.9, 2026-11-28)

The historical verification bar recorded there: `go vet + go test` (27 cases
at audit time — the suite has grown substantially since with the simulator,
pool/VPS/ping, SSH dial, search/dedup, DNS, geoip, subscribe and version
files), ops tests 183 assertions, `tsc --noEmit` 0 errors, `check.sh` basic
13 / full 23. These numbers are a snapshot, not the current assertion count;
the suite total has since passed 479 assertions in `docs/plan-subscribe.md`
and `vps-model.mjs` has grown further. Behavior changes that audit shipped:
remote failures report the real cause (no command retry), version deploy
checks config **before** replace, login password never logged + fail-closed,
16 MB body cap, 2-minute compile timeout, read timeout on the main port,
shared-rule refs taken per-router, publish-no-change and quick-switch editor
races fixed, numeric version sort.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the
  bundled pure modules and what the ops tests cover.
- [Go Service Module Map](../architecture/service-modules.md) — the endpoint
  table behind the Go tests and `check.sh`.
- [Deployment & Release Units](../operations/deployment.md) — where gates run.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) —
  `check.sh` sections, backups and post-deploy audit.
- [Rule Hit Simulation](../workflows/rule-hit-simulation.md) — semantics
  exercised by `rules_sim_match_test.go`.
