---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — Go unit/regression tests, the console ops regression runner over eight bundled pure modules, real-router fixtures policy, the mock clash_api server, and the pre-deploy checklist.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance]
---

# Testing & Verification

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
- `client_icons_test.go`, `pool_test.go`, `backends_test.go`,
  `login_test.go`, `db_perm_test.go`, `httpx_test.go`,
  `ssh_console_test.go`, `vps_test.go`, `vps_clients_test.go`,
  `vps_inbound_test.go`, `vps_version_test.go` — HTTP helpers, DB
  permissions, login gate, SSH console, pool/backend/icon kv
  handlers, VPS planning, client extraction, version orchestration.
Deploy gates: `gofmt -l .` empty, `go vet ./...` clean, tests green.

## Console ops runner (`npm run test:ops`)

`test/run-ops-tests.mjs` esbuild-bundles **eight** pure modules —
`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts` — to ESM, then runs
`test/ops/*.mjs`: fingerprint, pool-nodes, pool-rules, pool-override,
rule-applied, group-apply, detach, format-casing, cond-merge,
string-rule-set, tun-exclude, vps-model, rule-editor-model,
dns-inbound, group-default, backends-model, flow-device.
Fixture-dependent cases (`cond-merge`, `string-rule-set`) skip without
`test/ops/fixtures/router-32.json`; fixtures contain real node
secrets → **never commit** (gitignored; sanitized FAKE- placeholders
kept as defense in depth). Exit code 1 on any failed assertion; the
summary prints per-file pass counts.

## mock_clash.mjs acceptance mode

Fake clash_api with ~420 connections (incl. natural churn + zombie
samples) serving the ng build at `127.0.0.1:8080` — the full console
runs without routers (backend address = `http://127.0.0.1:8080`).
Data-shape-heavy pages (connections browser) are validated here.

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
time — the suite has grown since with the VPS/search/dedup/DNS files),
ops tests 183 assertions, `tsc --noEmit` 0 errors, `check.sh` basic
13 / full 23. Behavior changes that audit shipped: remote failures
report the real cause (no command retry), version deploy checks
config **before** replace, login password never logged + fail-closed,
16 MB body cap, 2-minute compile timeout, read timeout on the main
port, shared-rule refs taken per-router, publish-no-change and
quick-switch editor races fixed, numeric version sort.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — what the ops tests cover.
- [Deployment & Release Units](../operations/deployment.md) — where gates run.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — post-deploy audit.
