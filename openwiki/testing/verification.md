---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — the Go test suite file by file, the console ops regression runner and the eleven modules it bundles, the real-router fixture policy and skip behavior, the mock_clash.mjs acceptance harness, and the pre-deploy checklist including the rule-semantics equivalence rule.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-4531c2d811b3a940d3784d73
    resource: repo://service/httpx_test.go
  - id: openwiki-source-a6dfad58139bf5e5f5085013
    resource: repo://service/login_test.go
  - id: openwiki-source-65256253ce904011fd84420e
    resource: repo://service/pool_ping_test.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-a28d1d37f769424b4eb8eca6
    resource: repo://service/router_ssh_dial_test.go
  - id: openwiki-source-8789110d4dc3da7c8b11ce90
    resource: repo://service/rules_sim_match_test.go
  - id: openwiki-source-46efbab75eb20bd10c40b603
    resource: repo://service/sharecfg_test.go
  - id: openwiki-source-053c03d1f4d28007c3a3204d
    resource: repo://service/subscribe_test.go
  - id: openwiki-source-e0de5d5fab0c3780d0084c5a
    resource: repo://service/vps_reality_test.go
  - id: openwiki-source-d1f515dc7fffc7b61b66b712
    resource: repo://web/console/.gitignore
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-538f82788985e55bedd440d3
    resource: repo://web/console/test/ops/cond-merge.mjs
  - id: openwiki-source-cc8239c7aeec1c27aa5add57
    resource: repo://web/console/test/ops/fixtures/README.md
  - id: openwiki-source-c3e605809cd772bc31dddb40
    resource: repo://web/console/test/ops/format-casing.mjs
  - id: openwiki-source-5f95ea5688101f569b3ca567
    resource: repo://web/console/test/ops/string-rule-set.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Testing & Verification

There is no CI test workflow in this repository (the only workflow is the
documentation updater), so verification is a local, hand-run gate. Three
independent layers cover different risks:

| Layer | Command | What it protects |
|---|---|---|
| Go suites | `cd service && go test ./...` | server-side pure functions, script generation, auth gates, storage round-trips |
| Console ops runner | `cd web/console && npm run test:ops` | the console's framework-free model/helper modules (rules, pool, subscription canvas) |
| Live acceptance | `scripts/mock_clash.mjs`, then a real browser + `scripts/check.sh` | data-shape-heavy pages, and the deployed end-to-end topology |

Component-level Angular tests do not exist (`*.spec.ts` is absent from
`web/console/src`), which is why the pure logic was extracted into plain
TypeScript modules that the ops runner can exercise under Node.

## Go suites (`cd service && go test ./...`)

Deploy gate (per `docs/architecture.md` §5): `gofmt -l .` prints nothing,
`go vet ./...` is clean, and `go test ./...` is green before anything ships.

The suite currently spans 26 `_test.go` files in the single `main` package:

**Pure helpers, whitelists and equivalence**

- `service_test.go` — `parseRules`, `safeJoin`, the rule-bucket whitelist,
  `cleanLine`, `trunc`, router-host defaults and the missing-routers file path;
- `equivalence_test.go` — client-roster merge (lease+ARP), public-rule URL
  rewriting, stored-password reuse, remote-script markers, and the bad
  `publicBase` probe that must not panic;
- `rules_summary_test.go` — route-rule summarization;
- `sharecfg_test.go` — the subscribe directory is derived as a sibling of the
  rule-set directory for `smb`/`sftp`/`local`, per-mode overrides apply, and the
  default subscribe base never collapses onto the rule-set base;
- `geoip_test.go` — the country→DB/bucket map (`cn` → `geoip-cn.db`/`rs-cn-ip`,
  `hk` → `geoip.db`/`rs-hk-ip`), generated download URLs, and result shape;
- `buckets_search_test.go` — plain/case-insensitive search, UTF-16 columns,
  the zero-width regex defense, long-line preview/cap, and `/rule-set/search`
  over a local share;
- `buckets_dedup_test.go` — UTF-16 entry positions, the four-layer duplicate
  analysis, and `/rule-set/duplicates` auth plus draft overlay.

**Rule-hit simulation** (the largest single file, behavioural mirror of the
feature documented in [Rule Hit Simulation](../concepts/rule-hit-simulation.md))

- `rules_sim_match_test.go` — target parsing (domain/URL/IP), ordered
  evaluation and `final`, logical rules and `invert`, private-IP and bare-CIDR
  handling, `rule_set` sources across share/local/inline binary, TUN
  `route_exclude_address` and rule-set exclusions, resolved-domain hits,
  DNS failure as "unresolved", `nslookup` parsing, and response flattening.

**Router channels and networking**

- `router_dns_test.go` — DNS takeover/release script steps, status parsing,
  `uci` value quoting;
- `router_config_write_test.go` — the key steps of the no-restart write script;
- `router_ssh_dial_test.go` — SSH dial prefers IPv4, retries on the second
  address family only for connection failures (an auth error is returned as
  is), and both failure reasons are preserved when both families fail;
- `pool_ping_test.go` — host:port assembly (IPv6 bracketing, port bounds,
  numeric vs string ports), concurrency/cap limits, and success/failure/timeout
  result shapes with the dialer stubbed (no outbound traffic).

**Auth, HTTP limits, persistence, SSH console**

- `login_test.go` — default login creation, the password never reaching the
  log, fail-closed behavior on broken JSON / empty password / unreadable file,
  and both form and fetch submit paths;
- `httpx_test.go` — the oversized-body rejection and the lenient reader that
  stays limited;
- `db_perm_test.go` — DB and sidecar files land as `0600`;
- `ssh_console_test.go` — unknown targets rejected, random session ids,
  endpoints requiring auth, bad base64 input, session limit, live session count.

**Shared pool, backends, icons, subscriptions**

- `pool_test.go` — pool auth requirement plus SQLite round-trip/validation;
- `pool_vps_test.go` — VPS record → pool projection (endpoint kind, legacy
  `masque-client` tag normalized to `ali-masque`), merge that drops stale
  duplicates while keeping builtins and sibling protocols, projection strip, and
  pool-follows-VPS-record;
- `backends_test.go` — UI backend normalization, host extraction, auth
  requirement, SQLite isolation of backend config;
- `client_icons_test.go` — the client-icons handlers;
- `subscribe_test.go` — subscribe name whitelist (`3..64` chars, reserved and
  rule-bucket-colliding names rejected), config normalization from object /
  JSON string / map, rejects, `subscribeBase`, `listSubscribeFiles` and legacy
  migration over `localShare` + `t.TempDir()` (never SMB).

**VPS / version orchestration**

- `vps_test.go` — shell-quote escaping, default tags, address pool, MASQUE
  server/client config, deploy-script injection safety, stale-start guard and
  restore-on-check-fail, probe markers, fail reasons, ANSI cleaning, adopt
  merge, client extraction;
- `vps_clients_test.go` — client-list auth, nginx/caddy proxy-hint parsing,
  client list across topologies, remote-script safety, anytls client extraction
  (including behind nginx stream), self-signed cert detection, MASQUE tag
  collision;
- `vps_inbound_test.go` — inbound endpoint auth, server-inbound validation and
  path guard, TCP/UDP port-conflict checks, upsert/delete preserving other
  routes, apply-script security and markers;
- `vps_reality_test.go` — REALITY keypair round-trip (43-char unpadded
  base64url), public-key derivation from the private key, short-id generation
  and extraction, and REALITY field validation;
- `vps_version_test.go` — layout validation, version parsing, latest-release
  and auto-update decisions, probe script, upgrade/rollback scripts and fail
  reasons, schema migration, auth, and the progress reader/tracker lifecycle.

## Console ops regression runner (`npm run test:ops`)

`test/run-ops-tests.mjs` esbuild-bundles **eleven** framework-free modules from
`src/app/` into ESM under `web/console/.test-build/` (wiped and recreated on
every run, gitignored):

`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, `subscribe-compose-model.ts`.

It then runs **twenty** assertion modules from `test/ops/*.mjs`, in this fixed
order: fingerprint, pool-nodes, pool-rules, pool-override, rule-applied,
group-apply, detach, format-casing, cond-merge, string-rule-set, tun-exclude,
vps-model, rule-editor-model, dns-inbound, group-default, backends-model,
flow-device, rule-defs, subscribe, subscribe-compose. Each module default-
exports an array of `[name, ok, extra]` rows; the runner prints
`PASS|FAIL <file>: pass/total`, prints every failing row, then the grand total
(`ALL PASS (<n> 断言)` / `<k> FAILED`), and exits 1 if any assertion failed.
The runner `chdir`s into `test/ops` so fixture paths resolve relative to it.

What each family of assertion modules pins down:

- **rule config editing** — `config-ops.ts` through `pool-rules`,
  `rule-applied`, `group-apply`, `group-default`, `detach`, `format-casing`
  (outbound tag casing normalization and name collisions), `tun-exclude`
  (TUN `route_exclude_address` normalization), `cond-merge` (merge adjacent
  conditional rules), `string-rule-set` (`rule_set` given as a bare string),
  `rule-defs`;
- **shared pool** — `shared-pool.service.ts` through `fingerprint` (node
  fingerprinting), `pool-nodes`, `pool-override`;
- **VPS / backends / DNS / flow** — `vps-model`, `backends-model`,
  `dns-inbound`, `flow-device`;
- **subscription studio** — `subscribe` (`shared-subscribe-model.ts` plus
  `subscribe-graph-model.ts`) and `subscribe-compose`
  (`subscribe-compose-model.ts`: drag-in nodes/rules, manual grouping, compose
  into a client config);
- **rule editor workspace** — `rule-editor-model` (tab dirty/order/close
  semantics, full-text search).

### Fixture policy and skip behavior

The two modules that need a real router configuration — `cond-merge` and
`string-rule-set` — are listed in the runner's `needsFixture` set. When
`test/ops/fixtures/router-32.json` is missing, the runner prints
`SKIP <file>（缺 test/ops/fixtures/router-32.json 真机夹具）` and continues with
everything else.

Fixtures contain **real node secrets** and are policy-excluded from the
repository: `web/console/.gitignore` ignores `test/ops/fixtures/*.json`, and
only `test/ops/fixtures/README.md` is tracked. The README documents how to pull
the three files by hand:

```
test/ops/fixtures/router-32.json            # 192.168.31.32 config.json (raw)
test/ops/fixtures/router-172.16.8.1.json    # 172.16.8.1 config.json
test/ops/fixtures/router-32-api.json        # /router/config response ({"config": "...json string..."})
```

As defense in depth, the maintainer's local copies had their sensitive fields
replaced with `FAKE-…` placeholders (structure, tags and rules preserved) and
the ops suite still passed — recorded in `docs/runbook.md` §7.

Two things to know when reading the skip logic:

- the gate tests only for `router-32.json`, but `cond-merge` reads *both*
  `router-32.json` and `router-172.16.8.1.json`, and `string-rule-set` reads
  `router-32-api.json`. Providing only the sentinel file makes those modules
  throw at import rather than skip, so drop in all three;
- `format-casing` is **not** in `needsFixture`; it checks `existsSync` itself
  and simply skips its per-router assertions, so it reports `PASS` with a
  smaller assertion count when no fixture is present.

## mock_clash.mjs acceptance mode

`scripts/mock_clash.mjs` is a single local Node HTTP server (bound to
`127.0.0.1`) that is three things at once: a fake clash_api, a fake vault-edit
service, and a static host for the Angular build (default
`web/console/dist/console/browser`, with SPA fallback to `index.html`). Because
everything shares one origin, pointing the console's backend address at the
mock (e.g. `http://127.0.0.1:8080`, any key) exercises the whole UI with no
router reachable — useful because real `:9090` listeners are typically
lan-only and secret-protected.

Usage:

```bash
cd web/console && npx ng build --configuration development --base-href=/
node ../../scripts/mock_clash.mjs          # default 8080
# open http://127.0.0.1:8080/ , backend address http://127.0.0.1:8080 , key arbitrary
MOCK_PORT=8081 MOCK_CONNS=800 node scripts/mock_clash.mjs
```

It exists mainly for **data-shape-heavy pages**, the connections browser above
all: `/connections` returns connections shaped like sing-box 1.15
(`metadata` limited to
`destinationIP/destinationPort/dnsMode/host/network/processPath/sourceIP/sourcePort/type`,
`chains[0]` the real egress and the last entry the group, `rule` as a
`rule_set=… => route(…)` expression), default 420 rows with ~15% aged 30 min–2 h
so the age tiers are populated. Every `GET /connections` snapshot mutates
state: about a third of the non-stuck rows grow bytes, rows with a positive TTL
drop out and are replaced by fresh ones, and ~8% are `stuck` samples that never
grow bytes (to exercise idle detection and bulk disconnect). `DELETE
/connections` and `DELETE /connections/<id>` disconnect, `PUT /proxies/<tag>`
switches a Selector's `now`, and `/proxies/<name>/delay` returns stable delays.

The same server also answers enough of the console's non-router surface for the
other tabs to render without errors: `/version`, `/proxies`, `/rules`,
`/rule-set/index|search|duplicates`, `/publish`, `/router/check|config|apply|
clients|credentials|versions|versions/deploy`, `/backends`, `/pool`,
`/client-icons`, `/vps/*` (list, probe, client, clients, inbound
upsert/delete, versions, autoupdate, preview, deploy, save),
`/share/health` and `/share/config`. Failure branches are switchable through
`MOCK_CHECK_FAIL=1` (`/router/check` fails, for batch-apply error paths) and
`MOCK_CONFIG_FAIL=1` (`/router/config` reports an SSH failure, for connection
and credential logic); `MOCK_VPS_UPGRADE_MS`, `MOCK_TG_REF` and `MOCK_DEBUG`
tune upgrade duration, the rule-set referenced by 📲 电报信息, and snapshot
logging.

## Pre-deploy checklist

Deploy gates (`docs/architecture.md` §5):

1. Go: `gofmt -l .` empty, `go vet ./...` clean, `go test ./...` green;
2. Front end: `ng build` with no ERROR, then a **real-browser closed loop**
   against a deployment: gate → read → form → stage → validate → apply → revert;
3. After **any** apply/restart, re-check: clash `/version` returns 200, the API
   port is reachable, and the egress probe returns 204;
4. Config changes are backed up on the router before applying
   (`config.json.bak-<ts>-before-apply`); rollback = copy back + restart.

Local shell check before deploying the front end: `node scripts/mock_clash.mjs`
(see above) — documented in `docs/runbook.md` §3 as the offline acceptance
path.

**Rule-semantics equivalence rule** (`docs/runbook.md` §2 semantics model and
§5 pitfalls 1 and 20). Route rules are evaluated in order and a bucket is an
OR over its entries (domains via SNI sniffing, IPs via resolved address), and
shadow buckets (`rs-custom-2`, `rs-openai-2`, `rs-custom-3`, …) only work
because they sit at a specific position in that order. Consequently: any bucket
restructuring requires the **domain + IP dual-dimension equivalence check** —
testing domains alone gives a false pass for pure `ip_cidr` rules (telegram IP
ranges were once moved ahead of `rs-tg` and stole its traffic), and relocating
or folding a shadow bucket's entries changes order semantics even when the set
of entries is unchanged.

**Post-deploy**: `VAULT_KEY='<clash_api secret>' scripts/check.sh` (see
`docs/deploy.md` §7). The script exits 0 only when every check passes; it
reports each line with what was expected.

- Base run (no env vars) makes 13 checks: 8 on the console entry — `/edit/`
  redirects to `/login` (302) on both the LAN and the virtual-LAN origins,
  `/login` 200 and `text/html`, API without a key 401, `/publish` without a key
  401, unauthenticated Monaco loader 302 (page/static assets redirect) and
  unauthenticated `/share/health` 401 (APIs answer 401 JSON) — plus 5 on the
  public boundary (`/edit/` 404, `/` 200, and the three `.srs` buckets 200);
- `LOGIN_PW=…` adds 7 checks: login POST 302, authenticated `/edit/` 200, the
  hashed `main-*.js` entry asset 200, Monaco loader 200, `/share/health` 200
  plus a JSON-shape check of its `file`/`http` halves, and `/logout` 302
  followed by `/edit/` 302 again (the `-c` jar write-back is required, or the
  logout check yields a false negative);
- `VAULT_KEY=…` adds 4 CORS preflight assertions — `Access-Control-Allow-Origin`
  present for the LAN and virtual-LAN origins on both routers' `:9090/version`.
  The legacy origin `http://192.168.31.8:888` is probed as an **information
  item only** (still in the router whitelist, no longer served by Go).

## Audit snapshot (runbook §4.9, 2026-11-28) — historical

`docs/runbook.md` §4.9 records the verification bar of the 2026-11-28 full
read-only audit: `go vet ./... && go test ./...` **27 cases**; ops tests
**183 assertions**; `npx tsc --noEmit -p tsconfig.app.json` **0 errors**;
`scripts/check.sh` basic **13** / full **23** items. Treat those numbers as the
audit's record, not as a current count: the Go suite has grown from 27 cases to
26 test files with well over a hundred test functions (VPS, subscription,
pool-ping, geoip, REALITY, rule-simulation and dedup/search files were added),
the ops runner bundles 11 modules over 20 assertion files (subscription studio
and rule-defs came later). The base `check.sh` count is still 13 by inspection
of the script, while the optional blocks now contribute 7 + 4 on top of it.

The audit's shipped behavior changes, kept here because they define what a
failure looks like today:

- remote failures report the real cause — only connection failures are retried,
  commands are not, so `BACKUP_FAILED` / `UNHEALTHY_ROLLBACK` /
  `ROLLBACK_FAILED` surface as themselves instead of a lost temp-file error;
- version deploy runs `check -c` on the new binary **before** replacing, so a
  config failure needs no rollback, and a rollback failure reports
  `ROLLBACK_RESTORE_FAILED` (HTTP 500) instead of claiming it recovered;
- the login password is never logged and a broken/empty/unreadable login config
  fails closed; `/etc/vault-edit/` is `0700` and the DB plus sidecars are `0600`;
- a 16 MB request-body cap, a 2-minute compile timeout, and a read timeout on
  the main port (no write timeout, so long deploys are not cut off);
- shared-rule tree refs are taken per row's router; "apply to all" refreshes
  state afterwards; rapid bucket switching no longer crosses editor content; the
  version list sorts numerically.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the
  modules the ops runner bundles and what each tab owns.
- [Rule Hit Simulation](../concepts/rule-hit-simulation.md) — the behavior
  `rules_sim_match_test.go` mirrors.
- [Publishing a Rule Bucket](../workflows/publish-rule-bucket.md) — the publish
  path `publish.sh` and `scripts/check.sh` exercise.
- [Deployment & Release Units](../operations/deployment.md) — where the gates
  run and what each deploy script re-verifies.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) —
  post-deploy probes and the audit follow-up.
