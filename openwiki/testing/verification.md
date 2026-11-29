---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — Go unit/regression tests, the console ops regression runner over bundled pure functions, real-router fixtures policy, the mock clash_api server, and the pre-deploy checklist.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance]
---

# Testing & Verification

## Go suites (`cd service && go test ./...`)

- `service_test.go` — pure-function guards;
- `rules_summary_test.go` — route-rule summarization;
- `equivalence_test.go` — client-roster merge (lease+ARP), public-rules
  rewrite, password-reuse semantics, remote-script markers;
- `httpx_test.go`, `db_perm_test.go`, `login_test.go`,
  `ssh_console_test.go`, `vps_test.go` — HTTP helpers, DB permissions,
  login gate, SSH console, VPS planning.
Deploy gates: `gofmt -l .` empty, `go vet ./...` clean, tests green.

## Console ops runner (`npm run test:ops`)

`test/run-ops-tests.mjs` esbuild-bundles `config-ops.ts`,
`shared-pool.service.ts`, `vps-model.ts` to ESM, then runs
`test/ops/*.mjs`: fingerprint, pool-nodes/rules/override,
rule-applied, group-apply, detach, format-casing, cond-merge,
string-rule-set, tun-exclude, vps-model. Fixture-dependent cases
(`cond-merge`, `string-rule-set`) skip without
`test/ops/fixtures/router-32.json`; fixtures contain real node
secrets → **never commit** (gitignored; sanitized FAKE- placeholders
kept as defense in depth).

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
5. `scripts/check.sh` after deploy (basic 13 / full 23 assertions).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — what the ops tests cover.
- [Deployment & Release Units](../operations/deployment.md) — where gates run.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — post-deploy audit.
