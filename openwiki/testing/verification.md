---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — Go unit/regression tests, the console ops regression runner over bundled pure functions, real-router fixtures policy, the mock clash_api server, and the pre-deploy checklist.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, pre-deploy]
---

# Testing & Verification

## Go suites (`cd service && go test ./...`)

- **service_test** — pure-function guards.
- **rules_summary_test** — route-rule summarization.
- **equivalence_test** — regression guards for refactors: client-roster
  merge (lease/ARP precedence, zero-MAC drop), public-rules rewrite +
  base normalization, password-reuse semantics, remote-script markers.
- **db_perm_test** — the SQLite sidecar permission incident (dir 0700,
  db/-wal/-shm 0600).
- **httpx_test / login_test / ssh_console_test / vps_test** — helper
  contracts, login fail-closed paths, session/targets, deploy-plan
  functions.

Deploy gates: `gofmt -l .` empty, `go vet ./...` clean, tests green.

## Console ops runner (`npm run test:ops`)

`test/run-ops-tests.mjs` esbuild-bundles `config-ops.ts`,
`shared-pool.service.ts`, `vps-model.ts` to ESM, then asserts
`test/ops/*.mjs`: fingerprint, pool-nodes/pool-rules/pool-override,
group-apply, detach, rule-applied, format-casing, cond-merge,
string-rule-set, tun-exclude, vps-model (~180 assertions with fixtures).

**Fixture policy**: fixture-dependent cases (cond-merge, string-rule-set)
skip when `test/ops/fixtures/router-32.json` is absent; fixtures hold
real node secrets and are gitignored — the committed sample versions use
`FAKE-…` placeholders so structure tests still run. Never commit real
fixtures.

## Acceptance modes for UI work

- **mock_clash.mjs** — fake clash_api with ~420 connections (natural
  churn + zombie samples) while serving the ng build at
  `127.0.0.1:8080`; full console runs without routers (backend address =
  `http://127.0.0.1:8080`). For data-shape-heavy pages (connections
  browser) and pre-deploy screenshots.
- **Real-browser closed loop** after deploy: gate → read → form edit →
  stage → check → apply → revert. No component-level unit tests exist;
  this loop plus the ops runner is the UI acceptance bar.
- Type gate: `npx tsc --noEmit -p tsconfig.app.json` (0 errors).

## Pre-deploy checklist

1. `gofmt -l` / `go vet` / `go test` (service changes).
2. `ng build` without ERROR (frontend changes).
3. `npm run test:ops` all-pass.
4. Deploy per unit (see [Deployment](../operations/deployment.md)).
5. `scripts/check.sh` green (basic 13 / full with credentials 23 items).
6. Post-apply re-check: `/version` 200, api port reachable, egress 204.

## The rule-semantics rule

Any bucket restructuring requires the **domain+IP dual-dimension
equivalence check** — IP-only rules pass falsely under domain-only
testing (historical incident: telegram IP ranges jumped ahead of rs-tg).
Keep structural rule edits backed by both dimensions before publishing.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the ops-tested pure modules.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — post-deploy checks.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — shadow-bucket semantics.
