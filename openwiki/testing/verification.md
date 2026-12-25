---
type: testing
title: Testing & Verification
description: The verification surface for SingBoxManager — what each Go test file guards, how the console ops runner bundles pure modules into ESM and skips fixture-dependent cases, the mock_clash.mjs acceptance harness, the domain+IP equivalence discipline for rule-set restructuring, and the order of pre-deploy gates and check.sh assertions.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance, verification]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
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
  - id: openwiki-source-3a22aed83a34fe48a2dc6c34
    resource: repo://service/router_dns_test.go
  - id: openwiki-source-8789110d4dc3da7c8b11ce90
    resource: repo://service/rules_sim_match_test.go
  - id: openwiki-source-582ad72b88904786cb28032a
    resource: repo://service/vps_test.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Testing & Verification

Verification happens in four places, and each one catches a different class of
mistake:

| Layer | Entry point | Guards |
|---|---|---|
| Go unit suites | `cd service && go test ./...` | pure helpers, generated router scripts, auth/permission/secret invariants |
| Console pure-function regression | `cd web/console && npm run test:ops` | the modules the Angular components delegate to (`config-ops`, pool/subscribe/VPS models) |
| No-router acceptance | `node scripts/mock_clash.mjs` | data-shape-heavy UI (connections browser, flow canvas, rule editor) against a fake clash_api |
| Real-browser acceptance | manual, after deploy | gate → read → form → stage → check → apply → revert, plus post-apply probes and `scripts/check.sh` |

There are no component-level unit tests in the console (`web/console` has no
`*.spec.ts`; the `ng test` script has nothing to run). Behaviour of components
is verified by the ops runner for their pure modules and by a real-browser pass
for everything else — see
[Angular Console Architecture](../architecture/console-frontend.md).

## Go suites (`cd service && go test ./...`)

Deploy gates around the suite: `gofmt -l .` must print nothing, `go vet ./...`
must be clean, then `go test ./...` green (see
[Deployment & Release Units](../operations/deployment.md)).

| Files | What the tests pin |
|---|---|
| `service_test.go`, `rules_summary_test.go` | pure helpers behind rule parsing, `safeJoin` path containment, the bucket whitelist, line cleaning, truncation and router-host defaults; the structural summarization of `route.rules` |
| `equivalence_test.go` | the guard rails for refactors that are supposed to be *behaviour-preserving*: `parseClients` merging `dhcp.leases` with `/proc/net/arp` (ARP fills in MACs, lease names survive, all-zero MACs dropped, MACs lower-cased, `hostname=*` means unnamed), `normalizePublicBase` / `ruleSetFilename` / `rewriteRuleSetURLs` (remote rule-sets only, filename preserved or `tag.srs` fallback, idempotent second pass, trailing newline matching `/router/apply`), `keepStoredPasswords`, remote-script markers, and that a share probe with a bad public base does not panic |
| `rules_sim_match_test.go` | the rule-hit simulator: target parsing, first-terminal-match evaluation, domain and IP folded into one destination group, tri-state `unknown` for unmodelled connection conditions, per-IP TUN exclusion and allowlist gating, multi-IP `split` aggregation, NXDOMAIN → `unresolved` with no domain-only guess, and the flattened response shape (see [Rule-Hit Simulation Model](../concepts/rule-hit-simulation.md)) |
| `buckets_search_test.go`, `buckets_dedup_test.go` | rule-bucket search (case sensitivity, UTF-16 columns, zero-width regex defense, long-line preview cap, local-share handler) and duplicate analysis (four layers, UTF-16 positions, auth plus draft overlay) |
| `router_dns_test.go`, `router_config_write_test.go`, `router_ssh_dial_test.go` | the shell scripts the service generates for the routers: DNS takeover/release steps and status parsing, the no-restart config write channel, UCI value quoting, IPv4-preferred SSH dialing, auth-error classification. Scripts are asserted by their key steps and markers, not executed |
| `login_test.go`, `db_perm_test.go`, `httpx_test.go` | the login gate never logs the password and fails **closed** on a broken, empty or unreadable login file; DB sidecar files are private; `readJSON` rejects oversized bodies |
| `pool_test.go`, `pool_ping_test.go`, `pool_vps_test.go`, `backends_test.go`, `client_icons_test.go`, `geoip_test.go`, `sharecfg_test.go`, `subscribe_test.go` | the kv-backed endpoints and their pure projections: shared node/rule pool round trip and validation, ping address assembly and result shapes (the dialer is replaced, so no network), VPS record → pool node projection, UI backend normalization and SQLite sync isolation, client icons, geoip country map and download URL, subscribe-directory derivation as a sibling of the rule-set directory, subscribe name validation and legacy migration |
| `vps_test.go`, `vps_clients_test.go`, `vps_inbound_test.go`, `vps_reality_test.go`, `vps_version_test.go` | the remote-VPS path: `shq` single-quote escaping and injection-safe deploy scripts, masque server/client config JSON, tag collision and merge, inbound upsert/delete preserving routes, port-conflict checks, Reality keypair and short-ID handling, nginx/caddy client-hint parsing, sing-box version parsing and numeric ordering, upgrade/rollback scripts, schema migration, progress-tracker lifecycle |
| `ssh_console_test.go` | the web SSH console: endpoints require auth, unknown targets are rejected, bad base64 input is refused, the session limit and active-count bookkeeping |

## Console ops runner (`npm run test:ops`)

`web/console/test/run-ops-tests.mjs` is the whole frontend regression harness.
It deletes and recreates `web/console/.test-build/` (gitignored), esbuild-bundles
**eleven** pure modules to ESM, then imports each assertion module in
`test/ops/`:

| Bundled from `src/app/` | as |
|---|---|
| `config-ops.ts` | `config-ops.mjs` |
| `shared-pool.service.ts` | `shared-pool.mjs` |
| `vps-model.ts` | `vps-model.mjs` |
| `rule-editor-model.ts` | `rule-editor-model.mjs` |
| `dns-inbound.ts` | `dns-inbound.mjs` |
| `group-default.ts` | `group-default.mjs` |
| `backends-model.ts` | `backends-model.mjs` |
| `flow-model.ts` | `flow-model.mjs` |
| `shared-subscribe-model.ts` | `shared-subscribe-model.mjs` |
| `subscribe-graph-model.ts` | `subscribe-graph-model.mjs` |
| `subscribe-compose-model.ts` | `subscribe-compose.mjs` |

The assertion files the runner executes, in order, are:

```
fingerprint, pool-nodes, pool-rules, pool-override, rule-applied, group-apply,
detach, format-casing, cond-merge, string-rule-set, tun-exclude, vps-model,
rule-editor-model, dns-inbound, group-default, backends-model, flow-device,
rule-defs, subscribe, subscribe-compose
```

Their subject matter, in short:

- **shared pool + rule application** — `fingerprint` (node identity hash),
  `pool-nodes` (import, grouping, normalization), `pool-rules` (rule refs
  regardless of source), `pool-override` (same-name replacement, identity),
  `rule-applied` (`groupStatus` / `isAppliedEverywhere` / ref-set equality),
  `group-apply` (apply refs onto a router config, extend or insert a rule),
  `detach` (remove the matching rule-set reference, detect drift);
- **config surgery in `config-ops`** — `format-casing` (serialization keeps the
  file's indentation and line endings), `cond-merge` (merge adjacent
  condition-only rules), `string-rule-set` (string-form `rule_set` refs are
  normalized to arrays, an existing rule is extended instead of duplicated),
  `tun-exclude` (`inbounds[type=tun].route_exclude_address` normalization),
  `rule-defs` (fill missing / prune stale `route.rule_set` definitions, rename
  sync);
- **models behind console panels** — `vps-model` (VPS record → pool node, tag
  de-duplication), `rule-editor-model` (tab dirty state, full-text search),
  `dns-inbound` (plan the "add DNS inbound" fixup), `group-default` (set a group
  default member), `backends-model` (backend API normalization),
  `flow-device` (device-type detection and SVG layout projection);
- **subscriptions** — `subscribe` (name validation incl. reserved rule-bucket
  names, template parsing, template + pool nodes → client config, graph model)
  and `subscribe-compose` (drag-in nodes/rules, manual groups, compose to a
  config).

Output contract: each assertion module exports rows of
`[name, ok, extra]` (as `default` or `results`); the runner prints
`PASS|FAIL <file>: <pass>/<total>` per file, lists every failing row with its
`extra` note, and ends with `ALL PASS（N 断言）` or `N FAILED`. Exit code is `1`
on any failed assertion, so it is usable as a gate. The runner `chdir`s into
`test/ops` before importing, which is why the assertion modules can use
`./fixtures/...` relative paths. Modules that touch `localStorage` shim it at
the top of the file (`globalThis.localStorage = { getItem, setItem, removeItem }`).

**Extension point:** a new pure module is only covered once it appears in three
places — the runner's `[entry, name]` bundle list, a `test/ops/<name>.mjs`
assertion module, and the runner's `files` array (plus `needsFixture` if it
needs a real router config).

## Real-router fixtures and the skip rule

Three fixture files can exist locally under `web/console/test/ops/fixtures/`:

```
router-32.json              # raw config.json of one router
router-172.16.8.1.json      # raw config.json of the second router
router-32-api.json          # a /router/config response ({"config": "...json string..."})
```

Capture recipes are in `test/ops/fixtures/README.md` (SSH `cat` for the raw
config, a `curl` with `X-Vault-Key` for the API response).

The skip rule has two levels:

- **Runner level.** The runner computes `existsSync('test/ops/fixtures/router-32.json')`
  and skips the whole module with `SKIP  <name>（缺 …router-32.json 真机夹具）`
  for every module in `needsFixture` (`cond-merge`, `string-rule-set`). Everything
  else still runs, so a clean checkout yields a green run minus those two.
- **Module level.** `format-casing` (and the fixture blocks of `cond-merge`)
  `continue` past a router whose fixture file is absent, so the non-fixture
  assertions in the same file still report.

Because the gate is keyed on `router-32.json` but `string-rule-set` actually
reads `router-32-api.json` at import time, a run that wants all twenty modules
needs **all three** files present — otherwise that module throws instead of
skipping.

Fixtures contain real node credentials, so they are gitignored
(`web/console/.gitignore` excludes `test/ops/fixtures/*.json`) and **never
committed**. As defense in depth the local copies had their secret fields
replaced with `FAKE-…` placeholders while keeping structure, tags and rules
intact — the assertions still pass on the sanitized copies.

## `mock_clash.mjs` acceptance mode

`scripts/mock_clash.mjs` is a single-process fake backend plus static host for
the built console, used whenever the real routers are unreachable (9090 is
internal-only and keyed) or the page under test needs a specific data shape.

```bash
cd web/console && npx ng build --configuration development --base-href=/
node ../../scripts/mock_clash.mjs          # 127.0.0.1:8080
# browser: http://127.0.0.1:8080/ , backend address http://127.0.0.1:8080 , any key
```

Knobs (environment variables):

| Variable | Default | Effect |
|---|---|---|
| `MOCK_PORT` | `8080` | listen port (binds `127.0.0.1` only) |
| `MOCK_CONNS` | `420` | number of generated connections |
| `MOCK_DIST` | `web/console/dist/console/browser` | static directory served |
| `MOCK_DEBUG` | – | log per-snapshot connection churn |
| `MOCK_TG_REF` | `rs-tg` | rule-set tag referenced by the "📲 电报信息" rule |
| `MOCK_CHECK_FAIL=1` | – | `/router/check` fails with a sing-box error line |
| `MOCK_CONFIG_FAIL=1` | – | `/router/config` returns an SSH auth failure (500) |
| `MOCK_NOCRED=1` | – | `/router/credentials` reports no stored credentials |
| `MOCK_APPLY` | `ok` | `fail` (sing-box check error, 400) or `slow` (9 s delay) |
| `MOCK_DEPLOY_FAIL=1` | – | `/router/versions/deploy` returns the pre-flight-failure shape |
| `MOCK_VPS_FAIL=1`, `MOCK_VPS_UPGRADE_FAIL=1`, `MOCK_VPS_UPGRADE_MS` | – | VPS deploy/upgrade failure branches and upgrade step timing |

What it serves:

- **clash_api shapes** — `/version`, `/proxies` (with `PUT /proxies/<group>` to
  switch a Selector's `now`, and `GET /proxies/<node>/delay` for a stable
  latency), `/rules`, `/configs`, `/connections` (GET advances the simulation,
  `DELETE /connections` and `DELETE /connections/<id>` drop rows). Connections
  mimic sing-box 1.15 metadata, with `chains[0]` as the real egress and the last
  element as the group; a slice of them is old enough to populate the age tiers,
  ~12 % carry a TTL so they disappear naturally (feeding the "closed" view), and
  ~8 % are *stuck* (never grow bytes) so idle detection and bulk-disconnect have
  something to act on. Deleted connections are not tombstoned — `step()`
  replenishes the list.
- **console service endpoints** — `/rule-set/index`, `/rule-set/search`
  (plain/case/regex), `/rule-set/duplicates` (with draft overlay),
  `/rule-set/<bucket>.json`, `HEAD` for `.srs`, `POST /publish`, `/share/health`,
  `/share/config`, `/backends`, `/pool`, `/client-icons`, `/router/clients`, and
  a mock `/router/config` that contains real `route_exclude_address` entries,
  mixed-case outbound tags and a configurable telegram rule-set reference.
  `host=router-b` returns a config whose telegram rule points at
  `rs-telegram-b`, which is how the "shared rule tree must take refs from the
  row's own router" regression is exercised.
- **stateful apply** — `/router/apply` remembers the applied config per host and
  `/router/config` returns it afterwards, mirroring the real service so
  "re-check status after apply" does not always mismatch.
- **VPS tab** — `/vps/list`, `/vps/versions/available`, `/vps/version/probe|upgrade|rollback|progress|logs`,
  `/vps/autoupdate/*`, `/vps/probe|client|clients|inbound/upsert|inbound/delete|sync|preview|deploy|save`.
- **static build** — the Angular output with SPA fallback to `index.html`, and
  `no-store` caching. `/static/*` is answered with an explicit 404 on purpose:
  Monaco lives on the real service, and falling back to `index.html` would make
  the browser parse HTML as JavaScript (`Unexpected token '<'`), looking like a
  frontend bug. If the build is missing, `/` returns a 404 telling you to run
  `ng build`.
- **CORS** — every `OPTIONS` request answers 204 with permissive
  `Access-Control-*` headers, so the console can talk to it from any origin.

Not mocked: `POST /router/rules/simulate` and the DNS/takeover endpoints. Those
depend on an SSH round trip and a real `nslookup` on the router, so the rule
simulator is covered by `rules_sim_match_test.go` (matching semantics) plus a
real-router pass, not by the mock.

## Domain+IP equivalence discipline

The one rule that is not enforced by any test file: **any restructuring of rule
buckets requires re-running a domain+IP dual-dimension equivalence check.** A
route rule's destination group ORs the domain dimension (SNI-sniffed) and the IP
dimension (resolved address), so a bucket whose entries are pure `ip_cidr` can
only be observed from the IP side. Verifying with domain probes alone therefore
gives a **false pass** — the historical failure was an IP range from one bucket
moved ahead of `rs-tg` and silently stealing its traffic (runbook §5).

Practical consequences:

- Moving, merging or re-ordering bucket entries — including the shadow buckets
  (`rs-custom-2`, `rs-openai-2`, `rs-custom-3`) whose only purpose is to
  intercept keyword-matched domains at a specific sequence point — is an
  ordering-semantics change, not a tidy-up. Re-verify with at least one domain
  probe and one IP probe per affected bucket before publishing.
- The rule-hit simulator is the tool for that check: it evaluates a target with
  both dimensions simultaneously and reports the first terminal hit, the ignored
  rules, and any blockers (see
  [Rule-Hit Simulation Model](../concepts/rule-hit-simulation.md)).
- The console encodes the ordering discipline where it can: `isIpRuleSetTag`
  classifies a tag as IP-type **by name only** (remote `.srs` contents are
  unreadable from the browser), and `ruleInsertPoint` places new domain refs
  before the first IP-bucket rule and new IP refs after the last one. See
  [Rule-Set Bucket Model](../concepts/rule-set-buckets.md).

## Pre-deploy checklist

```mermaid
flowchart TD
  A["Go gates: gofmt -l . empty, go vet ./..., go test ./..."] --> B["Console gates: ng build, tsc --noEmit, npm run test:ops"]
  B --> C["Deploy the affected unit"]
  C --> D["Browser closed loop: gate, read, form, stage, check, apply, revert"]
  D --> E["Post-apply probes: clash /version 200, api port reachable, egress 204"]
  E --> F["scripts/check.sh with VAULT_KEY and LOGIN_PW"]
  F --> G{"any failure"}
  G -->|yes| H["restore the router config backup and restart"]
  G -->|no| I["release is verified"]
```

The gate ladder a change walks before and after a deploy; a failure at the last
step falls back to the router-side config backup.

1. `cd service && gofmt -l .` (empty), `go vet ./...`, `go test ./...` — all green
   before anything is deployed;
2. `cd web/console && npx ng build` with no ERROR, `npx tsc --noEmit -p tsconfig.app.json`
   with zero errors, and `npm run test:ops` all pass;
3. deploy the affected unit (`deploy_service.sh` / `deploy_console.sh` /
   `deploy_web.sh` — see [Deployment & Release Units](../operations/deployment.md));
4. in a real browser, run the closed loop
   **门禁 → 读取 → 表单 → 暂存 → 校验 → 应用 → 还原** against a router;
5. after any apply or restart, re-check: clash `/version` returns 200, the api
   port is reachable, and the egress probe returns 204 — the same probes
   documented in
   [Health Checks & Rollback](../operations/health-checks-and-rollback.md);
6. run `scripts/check.sh` (below) against the deployed service.

The ops runner prints a total assertion count and the Go suite has grown file by
file; treat those numbers as informational rather than as a fixed bar — the
gates are the commands, not the counts.

## Full-chain health check (`scripts/check.sh`)

`scripts/check.sh` is a curl-based end-to-end audit whose every line carries its
own expectation. It prints `✓`/`✗ <label> <actual>（应 <expected>）`, counts
failures, and exits `1` if any check failed (0 otherwise).

- **Baseline (no credentials needed):** the admin console answers `/health`; an
  unauthenticated `/edit/` on both console origins redirects (302) rather than
  serving the page; `/login` is reachable and is HTML; API endpoints without a
  key are 401 (`/router/config`, `POST /publish`, `/share/health`); the Monaco
  loader is 302 (page/asset → redirect, API → 401 JSON, the `loginWantsHTML`
  split). Then the public boundary: `/edit/` must be **404**, `/` 200, and the
  three public buckets `*.srs` 200.
- **`LOGIN_PW=…`** additionally exercises the post-login path: the login POST
  redirects, `/edit/` and the hashed `main-*.js` entry asset and the Monaco
  loader and `/share/health` all return 200, `/share/health` is parsed as JSON
  and must report both a healthy file channel and a healthy public URL, and
  `/logout` (with the cookie jar written back — otherwise the stale cookie
  produces a false negative) is followed by `/edit/` → 302 again.
- **`VAULT_KEY=…`** additionally probes each router's clash_api with a bearer
  token (`/version`) and asserts that an `OPTIONS` preflight from each console
  origin is answered with `Access-Control-Allow-Origin`. A legacy origin that is
  still present in the router CORS whitelist is reported for information only
  and never fails the run.

`docs/deploy.md` §7 lists the same expectations as a flat "all green" checklist,
and `docs/architecture.md` §5 records the verification bar that steps 1–5 above
implement.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the pure modules the ops tests cover, and the convention for adding more.
- [Rule-Hit Simulation Model](../concepts/rule-hit-simulation.md) — the dual-dimension matching the equivalence check relies on.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — shadow buckets and why bucket order is semantics.
- [Deployment & Release Units](../operations/deployment.md) — where each gate runs.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the post-deploy probes and the rollback path.
- [Quickstart & Task Routing](../quickstart.md) — the same commands in the local dev loop.
