---
type: testing
title: Testing & Verification
description: How changes are verified before deploy — Go unit/regression suites, the console ops runner over bundled pure modules, real-router fixture policy, the mock clash_api acceptance server, and the pre-deploy checklist including the domain+IP dual-dimension equivalence rule.
tags: [testing, go-test, ops-tests, fixtures, mock-clash, acceptance, pre-deploy]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-f3f9eb8a6d5da5e1e7a8a396
    resource: repo://service/geoip_test.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-053c03d1f4d28007c3a3204d
    resource: repo://service/subscribe_test.go
  - id: openwiki-source-d1f515dc7fffc7b61b66b712
    resource: repo://web/console/.gitignore
  - id: openwiki-source-cc8239c7aeec1c27aa5add57
    resource: repo://web/console/test/ops/fixtures/README.md
  - id: openwiki-source-93dc995e11dcecd7e1055292
    resource: repo://web/console/test/ops/pool-nodes.mjs
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Testing & Verification

Verification has four complementary layers. Nothing here needs a real router unless
you explicitly opt into fixtures or the `scripts/check.sh` live link check:

1. **Go suites** (`cd service && go test ./...`) — pure functions and handlers with
   `httptest`/temp dirs, no remote SSH or SMB.
2. **Console ops regression** (`cd web/console && npm run test:ops`) — esbuild-bundled
   pure modules exercised by Node assertion files.
3. **`scripts/mock_clash.mjs`** — a local fake `clash_api` plus static console host
   for real-browser acceptance without a router.
4. **`scripts/check.sh`** — the live, link-by-link post-deploy health check.

## Go suites (`cd service && go test ./...`)

`service/` currently has **24 `_test.go` files** (≈126 `Test*` functions); all run
offline. Deploy gates from
[docs/architecture.md §5](../../docs/architecture.md) are `gofmt -l .` empty,
`go vet ./...` clean, and `go test ./...` green.

| File(s) | What is guarded |
|---|---|
| `service_test.go` | pure-function guards |
| `rules_summary_test.go` | route-rule summarization |
| `equivalence_test.go` | client-roster merge (lease+ARP), public-rule path normalization/rewrite, password-reuse semantics, remote-script markers |
| `buckets_search_test.go` | multi-file rule-set search — plain/regex/case matching, UTF-16 column numbers, zero-width-regex defense, summary windows, local-directory end-to-end cache |
| `buckets_dedup_test.go` | exact/covered duplicate analysis with UTF-16 coordinates; `httptest` handler coverage |
| `router_dns_test.go` | DNS takeover/release script generation |
| `router_config_write_test.go` | no-restart write channel |
| `client_icons_test.go`, `pool_test.go`, `pool_ping_test.go`, `backends_test.go`, `login_test.go`, `db_perm_test.go`, `httpx_test.go`, `ssh_console_test.go` | HTTP helpers, DB permissions, login gate, SSH console, pool/backend/icon kv handlers, pool ping address shaping/concurrency |
| `sharecfg_test.go`, `subscribe_test.go` | subscribe directory derivation and env overrides; subscribe name whitelist/reserved names, config normalization (object/JSON-string/map), `SUBSCRIBE_BASE` prefix, listing/filtering, legacy migration |
| `geoip_test.go` | GeoIP country map / download URL / result shape (see below) |
| `pool_vps_test.go` | pool ↔ VPS-ledger single-source projection (see below) |
| `vps_test.go`, `vps_clients_test.go`, `vps_inbound_test.go`, `vps_reality_test.go`, `vps_version_test.go` | VPS planning, client extraction and masque tag normalization, inbound parsing, REALITY keys/short-id, version orchestration (probe/upgrade/rollback scripts, schema migration, auth, progress tracker) |

Three recent additions deserve explicit call-outs:

- **`geoip_test.go`** guards the pure data behind `POST /rule-set/geoip-refresh`:
  the exact `cn → geoip-cn.db → rs-cn-ip` / `hk → geoip.db → rs-hk-ip`
  mappings, that both bucket names pass `bucketRe`, the pinned-release download
  URL prefix and distinct `.db` suffixes, and the shape of
  `geoipBucketResult`. Download/export/write are **not** unit-tested; they are
  verified through the publish-style check loop. See
  [GeoIP Bucket Refresh](../concepts/geoip-bucket-refresh.md).
- **`pool_vps_test.go`** locks the single-source ownership boundary:
  `vpsRecordToPoolNode` projection shape, masque primary-tag normalization
  (`ali-anytls → ali-masque`, including the node JSON), skipping un-deployed or
  malformed ledger rows, `mergeVpsProjection` dedup (host+tag and tag+server)
  that keeps built-in/manual nodes, `stripVpsProjection` on save, and the
  anti-drift closed loop `TestPoolFollowsVpsRecord` (ledger port 443 → 8443
  changes the merged node's port). See
  [Shared Pool & VPS Ledger Single Source](../concepts/pool-vps-single-source.md).
- **`subscribe_test.go`** (with `sharecfg_test.go` and the ops tests below) covers
  the subscription pipeline: 3–64-char name whitelist that excludes rule-bucket
  names and the reserved `manifest`, config normalization to two-space JSON,
  base-URL normalization, list filtering (only valid `<name>.json`, sorted),
  one-time migration from the rule-bucket directory, and subscribe-store
  directory derivation. See the subscription pipeline docs and the related
  [Shared Pool & VPS Ledger Single Source](../concepts/pool-vps-single-source.md).

## Console ops runner (`cd web/console && npm run test:ops`)

`test/run-ops-tests.mjs` (invoked by the `test:ops` npm script) esbuild-bundles
**eleven** pure modules from `src/app/` to ESM under `.test-build/`:
`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, and `subscribe-compose-model.ts`. It then imports
**twenty** `test/ops/*.mjs` files: fingerprint, pool-nodes, pool-rules,
pool-override, rule-applied, group-apply, detach, format-casing, cond-merge,
string-rule-set, tun-exclude, vps-model, rule-editor-model, dns-inbound,
group-default, backends-model, flow-device, rule-defs, subscribe, and
**subscribe-compose**. Each file exports an assertion array (`[name, ok, extra]`);
the runner prints `PASS`/`FAIL` per file with per-file pass counts, prints every
failed assertion, and exits 1 if any assertion fails. Node's `localStorage` is
stubbed where a service needs it; pure models need no shim.

Coverage highlights beyond the fingerprint/pool-rule/group-apply/detach/format
basics:

- `pool-nodes.mjs` — node/group rules, same-source dedup, import with tag
  prefixes, export/import round-trip, localStorage migration, debounced server
  push with failure fallback, server-authoritative VPS projection
  (`upsertVpsClient` no longer writes into the pool), idempotent built-in
  DIRECT seeding, and `normalizePoolImport` shapes.
- `vps-model.mjs` — the largest file (≈89 assertions) covering VPS planning and
  layout model behavior.
- `rule-defs.mjs` — rule-set definition maintenance (infer prefix, fill missing
  definitions, prune stale ones, retag, ignore bad references) — a renamed bucket
  otherwise 404s and breaks router startup.
- `subscribe.mjs` — subscribe name validation, template parsing, node-vs-group
  detection, and template+pool → client config.
- **`subscribe-compose.mjs`** — the subscription-canvas model
  (`subscribe-compose-model.mjs`): adding/deduping nodes and rule groups, manual
  selector/urltest groups and members, composing a config over a template
  (replacing old nodes/groups, building `route.rule_set` definitions, pruning
  unreferenced definitions while preserving non-rule-set rules and DNS-referenced
  sets), `fallbackBase` synthesis of `rule_set` URLs, missing-member warnings,
  `draftFromConfig` reverse-derivation and `mergeTemplateGroups` template merge,
  pool-authoritative node refresh (`applyPoolToDraft`), built-in DIRECT/REJECT
  handling, and `validateSubscribeConfig` broken-link checks (including the
  `geosite-cn`-cut regression that broke client DNS initialization).
- `flow-device.mjs`, `dns-inbound.mjs`, `backends-model.mjs`, `group-default.mjs`,
  `rule-editor-model.mjs` — the analogous pure-model guards for their panels.

### Fixture policy: never commit secrets

`cond-merge` and `string-rule-set` need real-router config fixtures and are
**SKIP**-ped by the runner when `test/ops/fixtures/router-32.json` is absent:
the runner prints `SKIP  <name>（缺 test/ops/fixtures/router-32.json 真机夹具）`
and runs everything else. The README lists the local-only names
`router-32.json`, `router-172.16.8.1.json`, and `router-32-api.json`. Real router
configs contain node secrets, so fixtures are **never committed**:
`web/console/.gitignore` has `test/ops/fixtures/*.json` (and `.test-build/`).
Keep any checked-in sample/sanitized fixtures strictly placeholder-valued
(FAKE-style, e.g. `example.com` domains and all-zero UUIDs, as used inline in
`pool-nodes.mjs` and `subscribe-compose.mjs`) — never a copied real config.

## `mock_clash.mjs` acceptance mode

`scripts/mock_clash.mjs` is a local fake `clash_api` **plus** a static host for the
built console. Start it after a development build:

```bash
cd web/console && npx ng build --configuration development --base-href=/
node ../../scripts/mock_clash.mjs            # default 127.0.0.1:8080; MOCK_PORT/MOCK_CONNS/MOCK_DIST override
# browser: http://127.0.0.1:8080/ , backend address = http://127.0.0.1:8080 , any key
```

It generates ~420 connections (`MOCK_CONNS`) with sing-box 1.15-shaped metadata,
natural churn, zombie samples, and byte growth, plus proxy groups, routes,
`/connections` list and close (“断开”), selector switching (`PUT /proxies/:tag`)
and delay tests. This is where data-shape-heavy pages — above all the
connections browser (three views, closed-connection diff, sorting, grouping,
detail) — are accepted, because real-router 9090 is LAN-only and secret-bearing.

The mock also stands in for the console's own backend endpoints so most tabs can
be exercised without a router: rule-set index/search/duplicates/publish,
`/router/config` (per-`host` variants, e.g. `router-b` uses `rs-telegram-b` to
verify per-row shared-rule refs), `/router/check`, `/router/apply`, version
deploy, `/backends`, `/pool` + `/router/clients` + `/client-icons`, the
version-manager endpoints (`/router/versions*`), and the remote-VPS ledger,
probe, upgrade/rollback, progress, auto-update and deploy/sync endpoints
(`/vps/*`). A VPS upgrade animates staged progress (probe → package → upload →
apply → verify) over `MOCK_VPS_UPGRADE_MS`; failure/rollback and precheck
branches are selectable with env switches such as `MOCK_VPS_UPGRADE_FAIL=1`,
`MOCK_CHECK_FAIL=1`, `MOCK_CONFIG_FAIL=1`, `MOCK_APPLY=fail`, and
`MOCK_DEPLOY_FAIL=1`. `/static/*` is deliberately 404 (Monaco lives on the real
service) so a missing loader does not masquerade as an HTML-as-JS bug. Note the
mock does **not** implement `POST /rule-set/geoip-refresh` or the `/subscribe/*`
storage endpoints — GeoIP refresh and subscription publish/list are verified by
the Go suites and the ops pure-model tests instead.

## `scripts/check.sh` live link check

`scripts/check.sh` is the post-deploy, link-by-link health probe (details in
[Health Checks & Rollback](../operations/health-checks-and-rollback.md)). Each
line prints its expectation; exit code 0 only when all pass. Sections:

1. **Console dual entries + auth** — unauthenticated `/edit/` → 302, `/login`
   200 + HTML, API without key → 401, `/publish` without key → 401, Monaco loader
   and `/share/health` gated; with `LOGIN_PW`, the login/asset/logout cycle and
   the `/share/health` file+http dump.
2. **Public boundary** — public `/edit/` 404, homepage 200, sample buckets 200.
3. **Both routers' clash_api + CORS** — `/version` with `VAULT_KEY`, exact allowed
   origins (legacy `:888` informational).
4. **Bucket channel** — via `/share/health`.

At audit time the recorded bar was basic 13 / full 23 checks. Preserve complete
failure output when validating: `check.sh` prints the actual value next to the
expected one on every `✗`, and the ops runner prints every failed assertion with
its `extra` diagnostic; do not truncate these when reporting a failure.

## Pre-deploy checklist (docs/architecture.md §5)

1. `ng build` — no ERROR;
2. real-browser closed loop: 门禁→读取→表单→暂存→校验→应用→还原;
3. post-apply re-check: clash `/version` 200, api port reachable, egress probe
   204;
4. **rule-semantics rule (dual-dimension equivalence)**: any bucket restructuring
   requires the **domain+IP dual-dimension equivalence check** — an IP-only rule
   that is moved can steal traffic (a past change pushed the Telegram IP range
   ahead of `rs-tg`), so testing domains alone gives a false pass. Shadow buckets
   (`rs-*-2`/`rs-*-3`) are in-place, order-preserving merges: moving them changes
   the first-match-wins order and must be re-verified on both dimensions. See
   [runbook §5](../../docs/runbook.md) and
   [Rule-Set Bucket Model](../concepts/rule-set-buckets.md);
5. `scripts/check.sh` after deploy.

## Audit snapshot (runbook §4.9, 2026-11-28)

The recorded verification bar at the audit was `go vet + go test` (27 cases then —
the suite has since grown to 24 test files / ≈126 cases across
VPS/search/dedup/GeoIP/pool-VPS/subscribe), ops tests 183 assertions,
`tsc --noEmit` 0 errors, `check.sh` basic
13 / full 23. These are historical counts, not current caps. Behavior changes
that audit shipped: remote failures report the real cause (no command retry),
version deploy checks config **before** replace, login password never logged +
fail-closed, 16 MB body cap, 2-minute compile timeout, read timeout on the main
port, shared-rule refs taken per-router, publish-no-change and quick-switch editor
races fixed, numeric version sort.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — what the ops tests cover.
- [Go Service Module Map](../architecture/service-modules.md) — where the Go suites attach.
- [Deployment & Release Units](../operations/deployment.md) — where gates run.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — post-deploy audit.
- [GeoIP Bucket Refresh](../concepts/geoip-bucket-refresh.md) — the GeoIP pipeline behind `geoip_test.go`.
- [Shared Pool & VPS Ledger Single Source](../concepts/pool-vps-single-source.md) — the invariant behind `pool_vps_test.go`.
- [Console Data Flow](../workflows/console-data-flow.md) — how the console's persisted state is exercised.
