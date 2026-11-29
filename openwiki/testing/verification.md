---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — Go unit/regression tests, the console ops regression runner over bundled pure functions, real-router fixtures policy, the mock clash_api server, and the pre-deploy checklist.
tags: [testing, verification, go-test, ops-tests, mock-clash, checklist]
---

# Testing & Verification

## Go suites (`cd service && go test ./...`)

| Suite | Guards |
|---|---|
| service_test.go | pure functions |
| rules_summary_test.go | route-rule summarization |
| equivalence_test.go | client-roster merge (leases+ARP), public-rules rewrite, password-reuse semantics, remote-script markers |
| httpx_test.go / login_test.go / db_perm_test.go / ssh_console_test.go / vps_test.go | helpers, login gate incl. fail-closed, db sidecar permissions, session limits, VPS planning |

Deploy gates: `gofmt -l .` empty, `go vet ./...` clean, tests green.

## Console ops regression (`npm run test:ops`)

`test/run-ops-tests.mjs` bundles `config-ops.ts`,
`shared-pool.service.ts` and `vps-model.ts` to ESM with esbuild, then
runs `test/ops/*.mjs` — 12 modules covering fingerprint, pool
nodes/rules/override, rule-applied, group-apply, detach, format-casing,
cond-merge, string-rule-set, tun-exclude, vps-model. Fixture-dependent
cases (`test/ops/fixtures/router-*.json`) **skip when absent**; the
fixtures contain real node secrets and must never be committed
(gitignored; sanitized FAKE- placeholders since 2026-11-28).

## Mock acceptance without routers

`node scripts/mock_clash.mjs` serves a fake clash_api (~420 connections
with natural-expiry and zombie samples) plus the ng build at
127.0.0.1:8080 — run the full console with backend address
`http://127.0.0.1:8080` for data-shape-heavy pages (connections
browser, flow view).

## Pre-deploy checklist (docs/architecture.md §5)

1. `ng build` zero ERROR; Go fmt/vet/test green; `tsc --noEmit` clean.
2. Real-browser closed loop after deploy: gate → read → form → stage →
   validate → apply → revert.
3. Post-apply re-check: clash `/version` 200, API port reachable,
   egress probe 204.
4. **Rule-semantics rule**: any bucket restructuring requires the
   domain+IP dual-dimension equivalence check — IP-only test traffic
   gives a false pass under domain-only testing (historical incident).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the modules under test.
- [Deployment & Release Units](../operations/deployment.md) — what ships after verification.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the after-deploy half.
