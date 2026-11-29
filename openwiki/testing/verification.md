---
type: verification
title: Verification & Test Inventory
description: What the repository can prove without the live fleet — the Go pure-function suite (go test ./...), the console ops regression (npm run test:ops over esbuild-bundled config-ops and shared-pool), the mock_clash local acceptance harness for data-shape-heavy UI, deploy-time and check.sh link assertions, and the boundaries where only a real-browser or real-router pass counts.
tags: [testing, verification, go-test, ops-tests, mock-clash, check-sh, acceptance]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Verification & Test Inventory

Verification in this repository is layered, and the layers are deliberately
scoped: **pure-function tests prove parsing, validation and transformation
semantics offline; scripts prove that a deployment is alive and shaped right;
only a real browser against a real router (or the local mock) proves the UI
experience.** Nothing here spins up a full fleet, and no test touches real
credentials — fixture files holding real node secrets are never committed.

```mermaid
flowchart LR
    GT["go test all in service"]
    OT["npm run test:ops console pure functions"]
    MC["scripts/mock_clash.mjs local acceptance"]
    DS["deploy scripts post-deploy asserts"]
    CK["scripts/check.sh four-section link check"]
    RB["real browser pass gate to apply"]
    GT --> L1["Offline semantics"]
    OT --> L1
    MC --> L2["UI data shapes without routers"]
    DS --> L3["Deployment liveness"]
    CK --> L3
    RB --> L4["End-to-end acceptance only here"]
```

*The verification pyramid: offline unit layers feed deployment assertions;
the only layer that can prove user-facing behaviour is a real-browser pass.*

## 1. Go service: `go test ./...` (offline, no network)

Three test files in `service/` cover the pure functions each workflow depends
on:

- **`service_test.go`** — the publish pipeline's validation core:
  `TestParseRules` pins nine cases (normal object, JSON-string content form,
  missing/empty `rules`, empty rule object, unknown key, non-array value,
  empty string in array, broken JSON); `TestSafeJoin` pins the path-containment
  invariant ("result never escapes base") for the static file servers.
- **`equivalence_test.go`** — the refactor-safety harness:
  `TestParseClients` (DHCP leases + ARP roster merge, hostname/zero-MAC
  rules), `TestNormalizePublicBase` and `TestRuleSetFilename` (public-base
  canonicalization used by the public-rules rewire), `TestKeepStoredPasswords`
  (blank password = keep stored value, both directions), and remote-script
  marker conventions.
- **`rules_summary_test.go`** — `summarizeRules` classification: remote rule
  sets get `contentRestartFree=true`, local/inline and every `route.rules`
  entry get `structural=true`; counts and "other keys" sample truncation.

These tests are the reason pure logic is kept out of components and handlers
(`config-ops.ts`, `node-form.ts`, `rules_summary.go` exist as importable
modules precisely so they can be tested like this).

## 2. Console: `npm run test:ops`

`web/console/test/run-ops-tests.mjs` bundles `config-ops.ts` and
`shared-pool.service.ts` to ESM with esbuild, then runs the assertion modules
in `test/ops/*.mjs`: `fingerprint`, `pool-nodes`, `pool-rules`,
`pool-override`, `rule-applied`, `group-apply`, `detach`, `format-casing`,
`cond-merge`, `string-rule-set` — the whole structured-config-edit surface
(rule insertion points, group ref application/detachment, fingerprint dedupe,
pool override semantics, formatting).

Fixture-dependent cases (`cond-merge`, `string-rule-set`) are **skipped**
unless `test/ops/fixtures/router-32.json` exists; those fixtures hold real
node secrets and are never committed (`test/ops/fixtures/README.md`).
There are no component unit tests (schematics configured `skipTests: true`,
no `.spec.ts` files exist) — UI behaviour is verified by the layers below.

## 3. UI acceptance without routers: `scripts/mock_clash.mjs`

A local fake clash_api that **also serves the built console**, so data-shape
heavy pages can be exercised with no network and no secrets:

```bash
cd web/console && npx ng build --configuration development --base-href=/
node ../../scripts/mock_clash.mjs        # default :8080
# open http://127.0.0.1:8080/  backend = http://127.0.0.1:8080  any key
MOCK_PORT=8081 MOCK_CONNS=800 node scripts/mock_clash.mjs
```

It emulates sing-box 1.15 response shapes (connection metadata fields,
`chains[0]` = actual egress with the group last, `rule` as a
`rule_set=… => route(…)` expression) and three dynamics — bytes growing,
connections naturally closing, manual disconnect — which is exactly what the
connections browser (three view tiers, closed-diff, sort/group/filter) needs
to be verifiable. Knobs: `MOCK_PORT`, `MOCK_CONNS` (default 420),
`MOCK_DIST`.

## 4. Deployment-time assertions

Each release script asserts its own success before exiting non-zero
([Deployment & Release Units](../operations/deployment.md)):

- `deploy_service.sh`: `/health` 200, `/edit/` 200, `/static/monaco` 200,
  `/rule-set/rs-tg.json` 200, `/publish` **without key must 401**.
- `deploy_console.sh`: `/edit/` 200, Monaco loader 200, the hashed
  `main-*.js` entry 200, `/publish` no-key 401.
- `deploy_web.sh`: homepage 200 (mind the ~1 min NAS nginx file-handle
  cache).

## 5. Fleet link check: `scripts/check.sh`

The four-section, from-inside-out health script
([Health Checks & Rollback](../operations/health-checks-and-rollback.md) has
the full matrix): console dual-entry page + bucket source + Monaco + hashed
entry + auth boundary; public boundary (public `/edit/` **must** 404, homepage
and sample buckets 200); per-router clash_api reachability plus OPTIONS
preflights asserting all three page origins appear in
`access-control-allow-origin`; and the `/share/health` double probe (file
channel + public URL) parsed into a verdict line.

## 6. The human pass (after any deploy)

The acceptance loop for UI behaviour that no offline layer covers: open the
console, walk the connection gate (no key → gate appears; connect), read a
router config, make a structured edit, stage → review diff → check → apply
(observe ~1–2 s interruption and the success banner), revert; then the rule
editor: open a bucket, edit, publish, and confirm the router log shows
`updated rule-set <bucket>` within ~60 s. For rule-structure changes
(adding/removing/reordering buckets or rules), the repository's own runbook
demands the **domain + IP two-dimension equivalence check** — pure-IP rules
are invisible to domain-only testing, a documented historical incident.

## What each layer cannot prove

| Layer | Cannot prove |
|---|---|
| Go / ops unit tests | router-side behaviour, SMB/SFTP reality, UI at all |
| `mock_clash.mjs` | real sing-box quirks, CORS from real origins, timing |
| deploy/check scripts | UI flows, rule semantics after a change |
| real-browser pass | multi-router drift over time (re-run equivalence checks) |

## Related pages

- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the runtime health surface check.sh consumes
- [Deployment & Release Units](../operations/deployment.md) — the deploy-time assertions in context
- [Angular Console Architecture](../architecture/console-frontend.md) — the modules the ops tests bundle
- [Go Service Module Map](../architecture/service-modules.md) — the pure functions behind the Go tests
- [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md) — the pipeline TestParseRules guards
- [Workflow: Router Config Apply](../workflows/router-config-apply.md) — the pipeline the real-browser pass exercises
