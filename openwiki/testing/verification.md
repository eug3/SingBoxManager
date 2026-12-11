---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — Go unit and regression suites, the esbuild-bundled console ops runner over eleven pure modules, real-router fixture policy, the mock clash_api acceptance server and the link-by-link check.sh体检, and the pre-deploy checklist.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance, check-script]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-cc8239c7aeec1c27aa5add57
    resource: repo://web/console/test/ops/fixtures/README.md
  - id: openwiki-source-83ee59d346bfc20bd296475c
    resource: repo://web/console/test/ops/rule-defs.mjs
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
  - id: openwiki-source-61cf31c0cb7d3f217f0bff09
    resource: repo://web/console/test/ops/subscribe.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Testing & Verification

Verification is layered: fast pure-function suites (Go `go test`, console
ops model tests) run before deploy; `scripts/check.sh` runs against a live
deployment after it; and `mock_clash.mjs` enables browser acceptance of
data-shape-heavy pages when no real router is reachable. The three layers
answer different questions — logic correctness, wiring/environment health,
and rendering with realistic data — and none substitutes for another.

```mermaid
flowchart TD
    GO["service: go vet and go test and gofmt clean"] --> GATE{"pre-deploy gate"}
    OPS["web/console: npm run test:ops bundles 11 pure modules and runs 20 test files"] --> GATE
    BUILD["web/console: ng build with no ERROR"] --> GATE
    GATE -->|pass| DEP["deploy: see Deployment and Release Units"]
    DEP --> CLOOP["real browser closed loop: gate, read, form, stage, check, apply, restore"]
    CLOOP --> RECHECK["post-apply recheck: clash /version 200, api port reachable, egress probe 204"]
    RECHECK --> CHECK["scripts/check.sh link-by-link; LOGIN_PW and VAULT_KEY unlock extra checks"]
    MOCK["mock_clash.mjs: fake clash_api and static dist, no router needed"] -.->|browser acceptance| CLOOP
    FIX["real-router fixtures: cond-merge and string-rule-set"] -.->|SKIP when absent| OPS
```

*The verification path: pure-function gates run first, deploy and live checks
follow; the mock server and real-router fixtures are optional aids.*

## Go suites (`cd service && go test ./...`)

The Go suite is pure-function regression coverage for the service package.
Notable files:

- `service_test.go` — pure-function guards;
- `rules_summary_test.go` — route-rule summarization;
- `equivalence_test.go` — client-roster merge (lease+ARP), public-rules
  rewrite, password-reuse semantics, remote-script markers;
- `buckets_search_test.go` — search matching, UTF-16 columns,
  zero-width regex defense, summary windows, cache;
- `buckets_dedup_test.go` — exact/covered duplicate analysis;
- `geoip_test.go` — the `geoipCountries` map (`cn` → `geoip-cn.db` /
  `rs-cn-ip`, `hk` → `geoip.db` / `rs-hk-ip`), that every bucket name passes
  `bucketRe`, and that the two download URLs have the expected
  `geoipRelease` prefix, distinct file suffixes and are not identical —
  guards against hand-editing bucket names or versions;
- `pool_vps_test.go` — shared pool / VPS ledger same-source merge:
  `vpsRecordToPoolNode` projection and `ali-anytls` → `ali-masque` tag
  normalization, `mergeVpsProjection` dropping stale/duplicate projections
  while keeping built-ins and same-server other-protocol nodes,
  `stripVpsProjection` before save, and a closed-loop test that editing a
  port in the ledger changes what the pool reads (no second copy shadowing
  it);
- `router_dns_test.go` — takeover/release script generation;
- `router_config_write_test.go` — no-restart write channel;
- `client_icons_test.go`, `pool_test.go`, `backends_test.go`,
  `login_test.go`, `db_perm_test.go`, `httpx_test.go`,
  `ssh_console_test.go`, `vps_test.go`, `vps_clients_test.go`,
  `vps_inbound_test.go`, `vps_version_test.go` — HTTP helpers, DB
  permissions, login gate, SSH console, pool/backend/icon kv handlers,
  VPS planning, client extraction, version orchestration.

Deploy gates (`docs/architecture.md` §5): `gofmt -l .` empty,
`go vet ./...` clean, `go test ./...` green.

Prefer narrow validation (`go test ./... -run <Pattern>`) while iterating;
keep the complete failure output when a suite fails rather than truncating
it, since these tests encode the invariants the deploy gates rely on.

## Console ops runner (`cd web/console && npm run test:ops`)

`test/run-ops-tests.mjs` uses esbuild to bundle **eleven** pure modules to ESM
in `web/console/.test-build/` — `config-ops.ts` (the barrel),
`shared-pool.service.ts`, `vps-model.ts`, `rule-editor-model.ts`,
`dns-inbound.ts`, `group-default.ts`, `backends-model.ts`, `flow-model.ts`,
plus the subscribe trio `shared-subscribe-model.ts`,
`subscribe-graph-model.ts` and `subscribe-compose-model.ts`. It then runs
**20** test files from `test/ops/`: `fingerprint`, `pool-nodes`,
`pool-rules`, `pool-override`, `rule-applied`, `group-apply`, `detach`,
`format-casing`, `cond-merge`, `string-rule-set`, `tun-exclude`, `vps-model`,
`rule-editor-model`, `dns-inbound`, `group-default`, `backends-model`,
`flow-device`, `rule-defs`, `subscribe`, `subscribe-compose`.

The newer files extend coverage beyond config editing: `rule-defs` covers
inferring the rule-set URL prefix, adding missing definitions (idempotent,
refusing to guess without a remote prefix), finding stale/unused definitions,
renaming a definition together with its URL and rule references, and
dropping broken references; `subscribe` covers subscribe-name validation,
template parsing, replacing template nodes with shared-pool nodes while
rewriting selector/urltest members, and graph-model updates;
`subscribe-compose` covers dragging nodes/rules into a draft, dedup,
grouping/membership cleanup and composing a final client config.

Each test file exports its assertion rows; the runner counts passes per file,
prints a `PASS`/`FAIL` line plus every failed assertion, prints a total
assertion count, and exits 1 if any assertion fails (`ALL PASS` otherwise).

### Real-router fixtures policy

`cond-merge` and `string-rule-set` read real router configs from
`test/ops/fixtures/router-32.json` and `router-172.16.8.1.json` (with
`router-32-api.json` for the `/router/config` response shape). Those files
are **never committed** — `web/console/.gitignore` excludes
`test/ops/fixtures/*.json` because they contain node secrets; see
`test/ops/fixtures/README.md` for the local `sshpass`/`curl` capture
commands. When `router-32.json` is missing the runner prints `SKIP` for both
fixture-dependent files and runs the rest normally, so a clean `npm run
test:ops` in a fresh checkout is not proof that those two cases passed.

## mock_clash.mjs acceptance mode (`scripts/mock_clash.mjs`)

For acceptance without live routers: build the console
(`cd web/console && npx ng build --configuration development --base-href=/`),
then `node scripts/mock_clash.mjs`. It serves the built SPA at
`127.0.0.1:8080` (configurable with `MOCK_DIST`, `MOCK_PORT`) on the same
origin as a fake clash_api, so the console's backend address is simply
`http://127.0.0.1:8080` and any key is accepted.

The fake API models sing-box 1.15 response shapes — `/version`,
`/proxies`, `/rules`, `/configs`, `/connections`, `PUT /proxies/<group>`,
delay probes — plus the console's own endpoints (`/router/config`,
`/router/apply`, `/publish`, `/rule-set/*`, `/pool`, `/backends`,
`/share/health`, `/vps/*`, …). It generates ~420 connections by default
(`MOCK_CONNS`) with realistic metadata, chains, rule expressions, byte
growth, natural churn and zombie samples, so the connections browser's
tiered views, closed-connection diff, sorting, grouping and details can be
accepted with data that actually looks like a router's. Failures can be
injected for regression branches (for example `MOCK_CHECK_FAIL`,
`MOCK_DEPLOY_FAIL`, `MOCK_APPLY=fail|slow`, `MOCK_VPS_UPGRADE_FAIL`), and
applied configs are remembered per host so reading a config after apply
returns the new content. This is where data-shape-heavy pages are validated;
it does not replace check.sh against a real deployment.

## check.sh link-by-link体检 (`scripts/check.sh`)

`scripts/check.sh` is the post-deploy environment check. With no arguments
it runs the checks that need no credentials; `LOGIN_PW=…` adds the
authenticated console assertions and `VAULT_KEY=…` adds router clash_api and
CORS checks. Each printed line states its expected value; only a `✓` on
every line yields exit 0 (any `✗` makes it exit 1). Its sections:

1. **Console dual entries + auth** — unauthenticated `/edit/` → 302 on both
   LAN (:9099) and EasyTier entry origins, `/login` → 200 + HTML content
   type, API without key → 401, `/publish` without key → 401, Monaco loader
   and `/share/health` unauthenticated → blocked (pages redirect, APIs 401 —
   the `loginWantsHTML` split). With `LOGIN_PW`: login POST → 302,
   logged-in `/edit/`/`main-*.js`/Monaco/`/share/health` → 200, the
   `/share/health` JSON structure dump, and a logout cycle (the `-c` jar
   round-trip is required for the `Set-Cookie(Max-Age=0)` logout assertion).
2. **Public boundary** — public `/edit/` → 404, homepage → 200, sample
   buckets (`rs-tg`, `rs-media`, `bard-domains`) → 200.
3. **Both routers' clash_api and CORS** (needs `VAULT_KEY`) — `/version`
   with the bearer key, and an `OPTIONS` preflight from each allowed origin
   echoing an allow-origin header; the legacy `:888` origin is informational.
4. **Bucket channel** — via `/share/health` file + http parts under the
   logged-in session.

## Pre-deploy checklist (`docs/architecture.md` §5)

1. `ng build` — no ERROR;
2. real-browser closed loop: 门禁→读取→表单→暂存→校验→应用→还原;
3. post-apply re-check: clash `/version` 200, api port reachable,
   egress probe 204;
4. **rule-semantics rule**: any bucket restructuring requires the
   domain+IP dual-dimension equivalence check — IP-only rules give a
   false pass under domain-only testing;
5. `scripts/check.sh` after deploy.

## Audit snapshot (runbook §4.9, 2026-11-28)

The recorded verification bar at audit time: `go vet + go test` (27 cases
then — the suite has since grown; see the files listed above), ops tests
183 assertions, `tsc --noEmit` 0 errors, `check.sh` basic 13 / full 23.
These are historical snapshot numbers, not current counts. Behavior changes
that audit shipped: remote failures report the real cause (no command
retry), version deploy checks config **before** replace, login password
never logged + fail-closed, 16 MB body cap, 2-minute compile timeout,
read timeout on the main port, shared-rule refs taken per-router,
publish-no-change and quick-switch editor races fixed, numeric version sort.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — what the ops tests cover.
- [Deployment & Release Units](../operations/deployment.md) — where gates run.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — post-deploy audit.
