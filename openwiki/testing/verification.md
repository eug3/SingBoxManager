---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — Go unit/regression tests (including the subscribe, geoip and pool suites), the console ops regression runner over eleven bundled pure modules, real-router fixtures policy, the mock clash_api server, and the pre-deploy checklist.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance, subscribe]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-65256253ce904011fd84420e
    resource: repo://service/pool_ping_test.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-053c03d1f4d28007c3a3204d
    resource: repo://service/subscribe_test.go
  - id: openwiki-source-d1f515dc7fffc7b61b66b712
    resource: repo://web/console/.gitignore
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-cc8239c7aeec1c27aa5add57
    resource: repo://web/console/test/ops/fixtures/README.md
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Testing & Verification

Verification has three local tracks — Go tests, the console ops regression
runner, and browser acceptance against a fake clash_api — that must all be
green before the pre-deploy and post-deploy gates in `docs/architecture.md` §5
are applied.

```mermaid
flowchart TD
    GO["Go track: gofmt, go vet, go test ./..."] --> GATE["all green gate"]
    OPS["Console ops: npm run test:ops bundles 11 modules and runs test/ops cases"] --> GATE
    MOCK["mock clash_api: ng build plus mock_clash.mjs browser acceptance"] --> GATE
    GATE --> NG["ng build no ERROR"]
    NG --> BROWSER["real-browser closed loop: gate, read, form, stage, verify, apply, restore"]
    BROWSER --> RECHECK["post-apply recheck: version 200, api port reachable, egress 204"]
    RECHECK --> RULE["domain plus IP dual-dimension equivalence check"]
    RULE --> CHECK["scripts/check.sh after deploy"]
```

*The three local test tracks converge on a green gate, then the browser and
post-deploy gates finish verification.*

## Go suites (`cd service && go test ./...`)

- `service_test.go` — pure-function guards;
- `rules_summary_test.go` — route-rule summarization;
- `equivalence_test.go` — client-roster merge (lease+ARP), public-rules
  rewrite, password-reuse semantics, remote-script markers;
- `buckets_search_test.go` — search matching, UTF-16 columns,
  zero-width regex defense, summary windows, cache;
- `buckets_dedup_test.go` — exact/covered duplicate analysis;
- `router_dns_test.go` — takeover/release script generation;
- `router_config_write_test.go` — no-restart write channel;
- `subscribe_test.go` — subscription-store pure logic: name whitelist
  (3–64 chars, leading letter/digit, reserved `manifest`, no collision with
  rule buckets such as `rs-*` / `bard-domains`), config normalization from
  object / JSON-string / map to two-space-indented JSON with a required
  non-empty `outbounds`, `SUBSCRIBE_BASE` normalization and public URL
  composition, manifest filtering (`<valid-name>.json` only, name-sorted),
  and one-shot legacy migration out of the rule-bucket directory. Uses
  `localShare` + `t.TempDir()` — no network, no NAS;
- `geoip_test.go` — GeoIP mapping guards: `cn` → `geoip-cn.db` / `rs-cn-ip`,
  `hk` → `geoip.db` / `rs-hk-ip`, bucket names pass `bucketRe`, download URLs
  are built from `geoipRelease` with the expected file suffix and CN/HK do
  not share one source, plus result-shape fields;
- `pool_vps_test.go` — shared pool ↔ VPS ledger same-source merge:
  `vpsRecordToPoolNode` projects a ledger record to a read-only
  `vps:`-prefixed endpoint (normalizing a stale `ali-anytls` tag back to
  `ali-masque`), `mergeVpsProjection` keeps builtins and drops stale/duplicate
  projections, `stripVpsProjection` removes projections before save, and the
  merged pool follows a ledger port change (443 → 8443) with no second copy;
- `pool_ping_test.go` — `/pool/ping` pure logic: `pingHostPort` address
  assembly (IPv6 brackets, port range/type checks), success / sub-ms→1ms /
  timeout / refused / bad-port result shapes, empty-targets and
  `poolPingMaxTargets` 400s, and 401 without the vault key. `poolPingDial`
  is replaced with a fake dialer, so no external network is touched;
- `client_icons_test.go`, `pool_test.go`, `backends_test.go`,
  `login_test.go`, `db_perm_test.go`, `httpx_test.go`,
  `ssh_console_test.go`, `vps_test.go`, `vps_clients_test.go`,
  `vps_inbound_test.go`, `vps_version_test.go` — HTTP helpers, DB
  permissions, login gate, SSH console, pool/backend/icon kv
  handlers, VPS planning, client extraction, version orchestration.
Deploy gates: `gofmt -l .` empty, `go vet ./...` clean, tests green.

## Console ops runner (`npm run test:ops`)

`test/run-ops-tests.mjs` esbuild-bundles **eleven** pure modules to ESM in
`.test-build/` — `config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, `subscribe-compose-model.ts` — then imports and
runs these `test/ops/*.mjs` files: fingerprint, pool-nodes, pool-rules,
pool-override, rule-applied, group-apply, detach, format-casing, cond-merge,
string-rule-set, tun-exclude, vps-model, rule-editor-model, dns-inbound,
group-default, backends-model, flow-device, rule-defs, subscribe,
subscribe-compose.

The newer cases cover the subscribe and rule-definition work: `subscribe`
(name validation, template parsing, node replacement / group rewriting, tag
conflicts and warnings, built-in template), `subscribe-compose` (canvas
add/dedupe of nodes and groups, membership cleanup, config composition,
`fallbackBase` rule_set synthesis and `draftFromConfig` reverse inference),
and `rule-defs` (infer prefix, add missing definitions, detect/prune stale
ones, retag definitions together with rule references, drop broken refs).
Fixture-dependent cases (`cond-merge`, `string-rule-set`) skip without
`test/ops/fixtures/router-32.json`; fixtures contain **real node secrets →
never commit** (gitignored via `test/ops/fixtures/*.json`; sanitized FAKE-
placeholders kept as defense in depth). Exit code 1 on any failed assertion;
the summary prints per-file pass counts and a total assertion count.

## mock_clash.mjs acceptance mode

Fake clash_api with ~420 connections (incl. natural churn + zombie samples)
serving the ng build at `127.0.0.1:8080` — the full console runs without
routers (backend address = `http://127.0.0.1:8080`). Data-shape-heavy pages
(connections browser) are validated here. The mock also simulates the
stateful paths the pure suites cannot: `/router/config` → `/router/apply`
round-trip (`appliedByHost` remembers the applied config so a re-read matches),
Selector switching and per-node delay, `MOCK_APPLY=fail|slow` for the save-
and-restart failure/progress branches, and the `/vps/*`, `/pool`, rule-search
and duplicates adjacent UI flows. Subscribe / geoip / ping logic itself is
verified at the Go and ops-test layers rather than by the mock.

## Pre-deploy checklist (docs/architecture.md §5)

1. `ng build` — no ERROR;
2. real-browser closed loop: 门禁→读取→表单→暂存→校验→应用→还原;
3. post-apply re-check: clash `/version` 200, api port reachable,
   egress probe 204;
4. **rule-semantics rule**: any bucket restructuring requires the
   domain+IP dual-dimension equivalence check — IP-only rules give a
   false pass under domain-only testing;
5. `scripts/check.sh` after deploy.

## Audit snapshot (runbook §4.9, 2026-11-28)

The recorded verification bar: `go vet + go test` (27 cases at audit
time — the suite has grown since with the subscribe/geoip/pool and
VPS/search/dedup/DNS files), ops tests 183 assertions, `tsc --noEmit` 0
errors, `check.sh` basic 13 / full 23. Behavior changes that audit shipped:
remote failures report the real cause (no command retry), version deploy checks
config **before** replace, login password never logged + fail-closed,
16 MB body cap, 2-minute compile timeout, read timeout on the main
port, shared-rule refs taken per-router, publish-no-change and
quick-switch editor races fixed, numeric version sort.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — what the ops tests cover.
- [Deployment & Release Units](../operations/deployment.md) — where gates run.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — post-deploy audit.
