---
type: architecture
title: Angular Console Architecture
description: How the Angular console (web/console) is structured — standalone components with signals and zoneless change detection, a five-main-tab shell, the root-provided Injectable service layer, Angular-free pure-function modules, the dialog family, the layer rules, and the shared-panel / subscription-editor structure.
tags: [angular, console, frontend, signals, zoneless, standalone, architecture]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-09636f21f80834d8e29a05df
    resource: repo://web/console/angular.json
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-a77e3ace512439f1af32c4c2
    resource: repo://web/console/src/app/app.config.ts
  - id: openwiki-source-e539162a35441b00cb09ea86
    resource: repo://web/console/src/app/app.html
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-ae8f5e754bda77f634474329
    resource: repo://web/console/src/app/backend-pane.html
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-623c03abf57a8c4c0d33a8f6
    resource: repo://web/console/src/app/clash.service.ts
  - id: openwiki-source-647f47328683d31423a2faf9
    resource: repo://web/console/src/app/config-core.ts
  - id: openwiki-source-661204de31f49a448950d3d0
    resource: repo://web/console/src/app/config-draft.service.ts
  - id: openwiki-source-7c35c8cfbbbe0cbb170e3000
    resource: repo://web/console/src/app/config-ops.ts
  - id: openwiki-source-5e2d2d4d96b4d776688555fa
    resource: repo://web/console/src/app/config-pane.ts
  - id: openwiki-source-8a3a1b7ae2012f55b79730f9
    resource: repo://web/console/src/app/config-pool-ops.ts
  - id: openwiki-source-5a3ab636294cf6a989b60583
    resource: repo://web/console/src/app/config-regroup.ts
  - id: openwiki-source-176c45ffa25e460f63181fd2
    resource: repo://web/console/src/app/config-tag-normalize.ts
  - id: openwiki-source-b03d695d72a3cc4b646a7e77
    resource: repo://web/console/src/app/config-tun.ts
  - id: openwiki-source-963c61eb6c50cb717dd04083
    resource: repo://web/console/src/app/confirm-dialog.ts
  - id: openwiki-source-f15cab096920a6daf15fb83b
    resource: repo://web/console/src/app/confirm.service.ts
  - id: openwiki-source-a0db583273f1bec691e201fe
    resource: repo://web/console/src/app/connections-model.ts
  - id: openwiki-source-40f8024d06541d41fba152a4
    resource: repo://web/console/src/app/connections.ts
  - id: openwiki-source-428d375333727799a23380fe
    resource: repo://web/console/src/app/flow-anim.ts
  - id: openwiki-source-9e99f7ae5fd0dcafd2ee526f
    resource: repo://web/console/src/app/flow-model.ts
  - id: openwiki-source-3f5169172349204e51b3382b
    resource: repo://web/console/src/app/flow-types.ts
  - id: openwiki-source-b5260589fdc7ebaf732635aa
    resource: repo://web/console/src/app/group-board.ts
  - id: openwiki-source-f5680b19d48b480885b53e74
    resource: repo://web/console/src/app/group-form.ts
  - id: openwiki-source-307dd84fe214261e9a2abeca
    resource: repo://web/console/src/app/line-diff.ts
  - id: openwiki-source-585adc977f44b0fe991c4981
    resource: repo://web/console/src/app/live-stat.service.ts
  - id: openwiki-source-3ae04f96af71c1fbb5e095ef
    resource: repo://web/console/src/app/logs-pane.ts
  - id: openwiki-source-a4eb7af806e5bfcc9337c1f0
    resource: repo://web/console/src/app/models.ts
  - id: openwiki-source-65fb2fa88baa8443bef2bca4
    resource: repo://web/console/src/app/monaco-editor.ts
  - id: openwiki-source-e846431d67b1556b1590e60a
    resource: repo://web/console/src/app/node-create-dialog.ts
  - id: openwiki-source-5587f982ce4de6a129bb819d
    resource: repo://web/console/src/app/node-form.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-6ca66ad6a256a03806f9f087
    resource: repo://web/console/src/app/rule-apply-batch.service.ts
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-a8de0b344ee1b94debd82756
    resource: repo://web/console/src/app/rule-order.ts
  - id: openwiki-source-e6de74f09252ee844a680b7c
    resource: repo://web/console/src/app/rule-selector.ts
  - id: openwiki-source-8d61837777fc6cc4f2bbb4a6
    resource: repo://web/console/src/app/rule-simulator.ts
  - id: openwiki-source-a0807abbb1c65ee180bb55f8
    resource: repo://web/console/src/app/save-progress.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-63ee07fe4089d83184693ecf
    resource: repo://web/console/src/app/shared-pool-model.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-23639f1fd696c550e9ebfb5d
    resource: repo://web/console/src/app/shared-subscribe-model.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
  - id: openwiki-source-5b377460a58c9db5071b9a1e
    resource: repo://web/console/src/app/toast.service.ts
  - id: openwiki-source-2b9a0518ac512166e86721f6
    resource: repo://web/console/src/app/tun-exclude-panel.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
  - id: openwiki-source-6928a9389ac2764f4acb65a2
    resource: repo://web/console/src/main.ts
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Angular Console Architecture

The console lives in `web/console/` and is one of the independently releasable
units (see [System Overview](overview.md)). It is an Angular 22 application
built with **standalone components + signals + zoneless change detection**, and
it deliberately wires **no Angular Router**: `app.config.ts` provides only
`provideBrowserGlobalErrorListeners()` and `provideHttpClient(withFetch())`, so
the main tabs and per-backend sub-tabs are plain signal switches
(`app.config.ts`, `app.ts`, `app.html`).

## Layering rule

The code base is organised in four layers, and the dependency direction is
strict — components depend on root services, services own every HTTP boundary,
and all structured logic lives in Angular-free modules:

| Layer | Files | Responsibility |
|---|---|---|
| Root shell | `app.ts` / `app.html` | Top bar (storage status dot + ⚙ gear + ⏻ logout), trust-origin banner, main tabs, footer; mounts the global confirm/toast hosts |
| Panels & pages | `backend-pane.ts` (+ `overview.ts`, `connections.ts`, `flow-anim.ts`, `logs-pane.ts`, `rule-order.ts`, `rule-simulator.ts`, `config-pane.ts`), `rule-editor.ts`, `version-pane.ts`, `shared-panel.ts` (+ `subscribe-graph.ts`, `bucket-picker.ts`), `vps-pane.ts` | One component tree per main tab; owns view state and wiring only |
| Service layer | `*.service.ts` (16 files, all `providedIn: 'root'`) | HTTP boundaries, shared polling, cross-tab state |
| Pure functions | `config-ops.ts` barrel → `config-core` / `config-tun` / `config-tag-normalize` / `config-regroup` / `config-pool-ops`; `flow-model.ts` barrel → `flow-types` / `flow-static` / `flow-graph` / `flow-layout`; `connections-model.ts`, `node-form.ts`, `group-form.ts`, `share-link.ts`, `line-diff.ts`, `group-board-model.ts`, `rule-model.ts`, `rule-editor-model.ts`, `backends-model.ts`, `dns-inbound.ts`, `group-default.ts`, `shared-pool-model.ts`, `shared-subscribe-model.ts`, `subscribe-compose-model.ts`, `subscribe-graph-model.ts`, `vps-model.ts`, `util.ts`, `models.ts` | No Angular DI, no component state, unit-testable in Node |
| Dialog family | `rule-set-dialog.ts`, `group-dialog.ts`, `group-create-dialog.ts`, `node-create-dialog.ts`, `rule-set-create-dialog.ts`, `rule-regroup-dialog.ts`, `rule-apply-batch-dialog.ts`, `ssh-cred-dialog.ts`, `save-progress.ts`, `share-config.ts`, `confirm-dialog.ts`, `toast.ts` | Edit modals that only emit new documents; global confirm/toast replacing native dialogs |

```mermaid
flowchart TD
    App["app.ts root shell: status dot, main tabs, footer"] --> BP["backend-pane.ts per-router panel"]
    App --> RE["rule-editor.ts rule editor tab"]
    App --> VP["version-pane.ts version manager tab"]
    App --> SP["shared-panel.ts shared pool + subscribe editor"]
    App --> VPS["vps-pane.ts remote VPS tab"]
    BP --> SUB["sub-tabs: overview, groups, connections, flow, logs, rules, config"]
    BP --> DIA["dialog family: rule-set, group, node-create, regroup, ssh-cred, save-progress"]
    BP --> SVC
    RE --> SVC
    VP --> SVC
    SP --> SVC
    VPS --> SVC
    DIA --> SVC
    SVC["service layer: backends, clash, vault, router, config-draft, live-stat, share-health, pool-api, shared-pool, rule-apply-batch, subscribe, ssh, version, vps, confirm, toast — all providedIn root"] --> PURE["pure-function modules: config-ops, flow-model, connections-model, line-diff, node-form, rule-model, group-default, dns-inbound, backends-model, shared-pool-model, subscribe-compose-model, vps-model, util"]
    SVC --> NET["HTTP: clash_api REST + WebSocket, 99 service router publish share vps ssh pool subscribe endpoints"]
    DIA --> PURE
```

*Layer map of the console: components depend on root services, services own the HTTP
boundaries, and all structured-logic lives in pure-function modules.*

### The pure-function vs service boundary

This boundary is not stylistic — it is what the regression runner can reach:

- `npm run test:ops` (`web/console/test/run-ops-tests.mjs`) esbuild-bundles a
  fixed list of entry points to ESM and runs them in plain Node, with **no
  Angular test bed and no browser**. That list is
  `config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
  `rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
  `backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
  `subscribe-graph-model.ts`, `subscribe-compose-model.ts`.
- Because only those entries are bundled, **logic that lives in a component is
  untestable here**. A helper shared by two components therefore belongs in a
  pure module (which is exactly why `config-ops.ts` and `flow-model.ts` are
  barrels over smaller files: new logic lands in a sub-module and is reachable
  through the bundled entry point without touching the runner).
- `SharedPoolService` is the one service on that list, and it is engineered for
  it: it never calls Angular's `inject()`, so the test can do
  `new SharedPoolService()`. Its HTTP transport lives in a separate
  `PoolApiService` implementing the `PoolRemoteTransport` interface, which the
  root shell attaches at startup — the service stays DI-free and the network
  boundary stays a service.

## Root shell (`app.ts`)

`App` is the fixed 100dvh shell; scrolling only happens inside panels. It owns:

- **Main tab state** in the `active` signal: `'b<n>'` selects the n-th backend
  panel, `'edit'` the rule editor, `'ver'` the sing-box version manager,
  `'pool'` the shared-pool / subscribe editor, `'vps'` the remote-VPS panel.
  The `activeIndex` computed parses `/^b(\d+)$/` and clamps to the backend
  list, so a removed backend falls back cleanly (first backend, or `edit` when
  none); an effect re-homes the tab when a server sync shortens the list, and a
  second effect remembers `lastBackendIdx` so the shared panel can default to
  the backend the user was last looking at (`activeBackend`).
- **Per-backend sub-tab memory**: the private `panes` signal maps a backend key
  → `PaneTab`, keyed by `backend.api` with a `draft:<index>` fallback for
  unsaved drafts; `BackendPane` receives it as `initialTab` and reports changes
  back via the `tabChange` output, so switching away and back does not reset to
  the overview page.
- **Cross-tab focus handoff**: the shared panel's VPS status chips call
  `openVpsHost({host, tab})`, which switches to the VPS tab with a focus host +
  tab + sequence number; the VPS pane can send the user back with
  `openSharedPool()`.
- **Startup side effects** in the constructor: `BackendsService.syncFromServer()`,
  `SharedPoolService.attachRemote(PoolApiService)` followed by
  `syncFromServer()` (migrating legacy localStorage pool data on first run), and
  `ShareHealthService.start()` which probes `/share/health` every 30 s.
- **Storage status dot**: the dot summarises file-channel (SMB/SFTP/local) plus
  public-URL health; clicking it re-probes immediately, and the ⚙ gear opens
  `ShareConfigDialog` (re-probe on `changed` close). The ⏻ button logs out
  (`location.href = '/logout'`).
- **Origin trust banner**: `originOk` compares `location.origin` against
  `PAGE_ORIGINS` from `models.ts`; on mismatch the shell shows a banner telling
  the user to enter through a whitelisted origin, because the routers'
  clash_api CORS whitelist will block the requests anyway (see
  [Auth and CORS](../concepts/auth-and-cors.md)).
- **Footer**: console version (`CONSOLE_VERSION`) plus the sing-box version,
  probed via `ClashService.version()` for the first valid backend whenever the
  effective backend (or its key) changes, de-duplicated by an `api|key` string.
- **Backend list dual persistence**: `BackendsService` seeds two default
  routers when localStorage is empty, keeps drafts memory-only, and syncs
  names+APIs to the server via `GET/POST /backends`
  (`backends-model.ts mergeRemoteBackends/toRemoteBackends` — server order and
  names win, per-API clash **keys stay local**, drafts stay in memory).

Adding a backend is an in-memory draft (`bsvc.addDraft()`); the shell switches
to its tab immediately, and the ✎ marker on the tab reminds the user that a
draft disappears on refresh.

## Per-router panel (`backend-pane.ts`)

Each backend tab renders exactly one `BackendPane` instance. `app.html`
materialises the active index as a one-element `@for` array
(`@for (ai of [activeIndex()])`) with an explicit `ai !== null` guard (index 0
is falsy, so the guard must compare against `null`, not rely on truthiness) —
the in-template comment records why: iterating all backends with a nested
`@if` created the pane twice on every tab switch. The component header carries
engine version, active-connection count and traffic from the shared live
snapshot, 401 / load-error banners, and the ⚙ backend config form
(`linkedSignal` fields for name/api/key).

The seven sub-tabs (`PaneTab`) are:
概览 overview · 分组与节点 groups · 连接 connections · 流向 flow ·
日志 logs · 规则 rules · 配置 config.

`enterTab` is now small: it only lazy-loads the runtime `GET /rules` table the
first time the **rules** sub-tab is entered (rendered as a collapsed cross-check
region under the rule-order table). Everything else owns its own lifecycle:

- **logs** — `logs-pane.ts` is a self-contained component: it opens the
  `/logs` WebSocket on mount (level selectable, `?token=` query auth because
  sing-box accepts nothing else), keeps the last 300 lines, auto-scrolls only
  while the user is pinned to the bottom, and closes the socket when the
  sub-tab is left or the backend changes (`ngOnDestroy`).
- **rules** — the tab stacks `RuleSimulator` (target-hit simulation, see below)
  and `RuleOrder` (drag / ↑↓ ordering of `route.rules`), both fed the shared
  `workDoc` (`draft ?? baseDoc`); reordering emits a new `ConfigDoc` that the
  pane stages into `ConfigDraftService`, so ordering edits ride the same
  pending-save bar as the flow-page dialogs.
- **overview / connections / flow / config** — data acquisition belongs to the
  child components, which subscribe to `LiveStatService` or read the config
  themselves and clean up on destroy.

The pane also hosts the **global pending-save bar**: edits made by the flow-page
dialogs, the rule-order table and the create dialogs are staged in
`ConfigDraftService` and stay visible across sub-tabs until「保存并重启」.
`saveDraft()` runs `validateDoc` and confirms (danger confirm when issues
exist), then `runSave()` drives the `SaveProgressDialog` — estimated step timing
(`advanceSaveSteps`, no percentage, because the backend apply is one blocking
SSH call) over the single apply call, failure classified onto the failing step
with an actionable hint (`classifySaveError`), and a missing-credential outcome
(`needCreds`) opens `SshCredDialog` and auto-retries the save after credentials
are stored.

### Rule simulation

`rule-simulator.ts` is the target-hit simulator at the top of the rules tab. It
posts the current document (`JSON.stringify(doc.root)`) plus a domain/IP target
to `RouterService.simulateRules` (`POST /router/rules/simulate`); the server
resolves
the target with the router's DNS, checks TUN exclude/route addresses first, then
evaluates `route.rules` in order and reports the hit index, evidence lines,
`status` (`hit` / `uncertain` / `miss`) and the rules that cannot be decided
from a target alone (`ignored` / `blockers`). It emits `RuleSimMark` to the host
so the rule table highlights the winning row (amber when `uncertain`). Nothing
is written and nothing restarts. A request sequence counter discards stale
responses, and when the config document changes the old result is kept but
marked `stale` while the table highlight is cleared.

## Service layer (Injectable, all `providedIn: 'root'`)

| Service | Owns | Notes |
|---|---|---|
| `BackendsService` | Backend list + global key | localStorage keys `clashBackends` / `vaultKey`; dual persistence with the server's `/backends` (names/APIs only); draft backends are memory-only; `keyFor(b)` = per-backend key, falling back to the global key; `vaultHeaders(b)` builds the `X-Vault-Key` headers every other service reuses |
| `ClashService` | clash_api client | Browser connects to the router's 9090 directly; REST uses `Authorization: Bearer`, WebSockets use `?token=` because sing-box only reads the query parameter |
| `VaultService` | Rule-bucket I/O | `GET /rule-set/index`, `GET /rule-set/search`, `GET/POST /rule-set/duplicates`, fetch `.json`, HEAD `.srs`, create/rename/delete, `POST /publish` with `X-Vault-Key`, `POST /rule-set/geoip-refresh`; `validate()` is the front-end pre-check mirroring the server's key whitelist |
| `RouterService` | `/router/*` client | `X-Vault-Key` = `keyFor(backend)`; `config`, `check`, `apply(config, expectSha)` optimistic-lock write, `writeConfig()` for the no-restart `/router/config/write`, `restart`, `apiStatus`, `simulateRules`, credential CRUD (`credentials/saveCredentials/deleteCredentials`), `clients`, DNS takeover (`dnsStatus/dnsTakeover/dnsRelease`), `clientIcons()/saveClientIcons()` |
| `ConfigDraftService` | Global flow-page config draft | `load` → `originalText/originalSha/baseDoc`; `stage(doc)`; `save` = credential pre-check → `serializeConfig` → `apply(expectSha)` → re-read base (3 retries degrade to a warn, never a false "save failed") |
| `LiveStatService` | Sole `/connections` poller | see below |
| `ShareHealthService` | `/share/health` + storage config client | periodic probe, `configGet/configSave/probeWith/importToLocal`, and the public-rules preview/apply used by the storage dialog |
| `SharedPoolService` | Cross-backend node/rule pool | `PoolRemoteTransport` abstraction; with `PoolApiService` attached it persists to the server's `/pool` (SQLite), migrating legacy localStorage on first fetch; no `inject()`, so tests can instantiate it |
| `PoolApiService` | `/pool` transport | `GET/POST /pool` with `X-Vault-Key`; kept separate so the pool service stays DI-free |
| `RuleApplyBatchService` | Batch apply of one shared rule | per-router read → `applyGroupRefs`/`detachGroupRefs` → check → apply, one router failing does not block the rest, already-consistent routers are skipped |
| `SubscribeService` | `/subscribe/*` client | `list()`, `content(name)`, `save({name, config, overwrite})`, `remove(name)`; same-origin, so no extra vault header |
| `VersionService` | `/router/versions/*` client | cached packages, upstream releases (mirrors), per-router deploy |
| `VpsService` | `/vps/*` client | ledger CRUD, preview/probe/deploy, client/clients/sync, inbound upsert/delete, version probe/upgrade/rollback/logs/progress, autoupdate config/policy/run |
| `SshService` | `/ssh/*` client | targets/open/input/resize/close; output via EventSource (SSE carries the login cookie) |
| `ConfirmService` | Confirm dialog state machine | `ask({...}) → Promise<boolean>`, queue-serialised |
| `ToastService` | Toast state machine | `show/ok/error`, auto-dismiss stack |

### LiveStatService: one poller, many consumers

Before this service existed, the header statistics only refreshed while the
connections page was open, and per-page pollers duplicated requests. Now:

- `subscribe(backend, ms?)` registers a consumer and returns an unsubscribe
  function; consumers on the same backend share one polling chain whose interval
  is the **minimum** across subscribers (header bar 2 s, connections page 2 s,
  flow page 1.5 s). The chain polls the backend of the most recent subscriber.
- Each snapshot carries `api` (which backend) and `at` (sample timestamp);
  consumers filter by `api` and de-duplicate by `at`, so signal replay cannot
  double-process a sample.
- The last unsubscribe stops the timer and clears `snap`; while
  `document.hidden` the fetch is skipped and a `visibilitychange` listener
  catches up immediately on return. `refresh()` forces a sample (connections
  "refresh" button).
- Consumers: `backend-pane` (header counts), `connections.ts` (feeds its
  `ConnTracker` for rate/idle/closed diffing), `flow-anim.ts` (activity), and
  `rule-order.ts` (hit counts per rule).

```mermaid
flowchart TD
    L["LiveStatService: sole /connections poller, min-interval chain"] --> H["backend-pane header counts, filtered by snapshot api"]
    L --> C["connections page: ConnTracker.apply diff, de-duped by snapshot at"]
    L --> F["flow-anim page: 1.5s activity for edges and nodes"]
    L --> R["rule-order table: per-rule hit counts"]
```

*One shared polling chain feeds the header bar, the connections table, the
flow animation and the rule-order hit column.*

The connections page feeds snapshots through `connections-model`'s
`ConnTracker.apply(conns, at)`, which diffs adjacent snapshots into
rate/idle/closed rows (rate = byte delta over the interval, idle = time since
last byte growth, vanished ids become closed rows capped at `CLOSED_LIMIT`
500) and is de-duplicated by the snapshot's `at` timestamp.

## Pure-function modules

These modules never touch Angular DI or component state; components call them
and render the results. This is what keeps the components thin and the logic
testable:

- **`config-ops.ts`** is now a **barrel** re-exporting five focused modules, so
  every caller keeps importing from `config-ops` while the logic is split:
  - `config-core.ts` — `ConfigDoc`/`AnyObj`, `parseConfig`,
    `serializeConfig`, `outbounds`/`endpoints`/`routeRules`/`groups`/`nodes`
    accessors, `addNode/updateNode/deleteNode` with `deleteImpact`,
    `fixGroupDefault`, rule-set definition helpers (`routeRuleSets`,
    `ruleSetRefs`, `addRuleSet`, `isIpRuleSetTag`, `isActionRule`,
    `ruleInsertPoint`, `previewRuleSetRef`, `addRuleSetRef(s)`), `moveRule`,
    `addGroup`, `validateDoc`, `pruneOrphanGroups` (keeps at least one group).
  - `config-tun.ts` — `tunInbounds`, `tunExcludeAddresses`,
    `isValidAddressPrefix`, `normalizeAddressPrefixes`, `applyTunExcludes`.
  - `config-tag-normalize.ts` — `tagCasing`, `normalizeOutboundTags`
    (uppercase outbound tags with full reference rewriting; bucket tags
    untouched).
  - `config-regroup.ts` — `ruleSetGroups`, `condRuleRows`, `mergeCondData`,
    `condIsEmpty`, `tidyCond`, `applyRegroupRows` (the 拆解与合并 engine).
  - `config-pool-ops.ts` — shared-pool operations on a document:
    `groupRuleRefs`, `groupsWithRuleRefs`, `applyGroupRefs`,
    `detachGroupRefs`, `ruleSetDefs`, `ruleSetUrlBucket`,
    `inferRuleSetPrefix`, `referencedRuleSetTags`, `ensureRuleSetDefs`,
    `staleRuleSetDefs`, `pruneRuleSetDefs`, `retagRuleSetDefs`,
    `countRuleSetRefs`, `dropBrokenRuleSetRefs`.
- **`flow-model.ts`** is the matching barrel for the six-column flow engine,
  split into `flow-types.ts` (shared shapes, column constants and badge
  helpers), `flow-static.ts` (`buildStatic` parses config into the ③④⑤ static
  skeleton of rule tiles, groups and node rows), `flow-graph.ts` (merges that
  skeleton with live connections into nodes/edges and computes activity
  expiry) and `flow-layout.ts` (pure SVG geometry: column bands and bezier
  trajectories).
- **`connections-model.ts`** — `ConnTracker.apply` snapshot diffing, regex
  search (space-separated AND terms, field OR, invalid regex degrades to
  literal), sort/group/column definitions.
- **`group-board-model.ts`** — `readBoard` / `moveMember` for the drag board;
  never mutates the input doc, clones via `structuredClone` first.
- **`rule-model.ts`** — `readRuleModel` / `filterRouteRules` / `countRuleHits`:
  read-only summaries of `route.rule_set` and `route.rules` (restart semantics:
  remote bucket content changes are restart-free, structural rule edits are
  not).
- **`rule-editor-model.ts`** — rule-editor tab state: multi-tab open/close/
  rename ordering, in-browser `searchBucketText` (mirrors the server's
  line/col semantics) merged with unsaved drafts, highlight segmentation,
  duplicate-report grouping/filtering and `removeRuleEntryFromJson`.
- **`node-form.ts`** — flat form model; `buildNode` validates per protocol and
  assembles the outbound object, returning `ok/error`; `formFromNode` flattens
  an existing outbound back into the form.
- **`group-form.ts`** — group dialog constants (`URLTEST_DEFAULT_URL` etc.) and
  `buildMemberCandidates` / `filterMemberCandidates`.
- **`share-link.ts`** — `parseShareLinks`: ss/vmess/vless/trojan/hysteria2/socks
  URIs (batch, base64 URL-safe tolerant) → outbound objects.
- **`group-default.ts`** — `setGroupDefault(configText, group, member)`: writes
  the selector's `default` field as a pure text transform (key order
  preserved) — the "设置为默认" action behind `/router/config/write`.
- **`dns-inbound.ts`** — `addDnsInbound(configText)`: pre-flight for DNS
  takeover; detects whether sing-box already serves DNS on 127.0.0.1:5335 and
  produces the inbound-add plan or the reason it must not proceed.
- **`backends-model.ts`** — `mergeRemoteBackends` / `toRemoteBackends` for the
  server-synced backend list (keys stripped, drafts preserved).
- **`shared-pool-model.ts`** — pool data shapes plus `nodeFingerprint`
  (tag-stripped stable JSON), `nodeIdentity`, `looksLikeSameNode`,
  `replaceSameNameNode`, `sameRefSet`, `routerGroupRefs`, `groupStatus`,
  `driftedRouters`, `unknownRouters`, `isAppliedEverywhere`,
  `groupPoolNodesByServer`, `normalizePoolImport`.
- **`shared-subscribe-model.ts`** — the subscription template model:
  `EMPTY_TEMPLATE` (a runnable client config: TUN + mixed inbounds, DNS,
  DIRECT/REJECT, rule_set routing), `templateFromJson`, `validateSubscribeName`
  (also rejects rule-bucket-shaped names), `randomSubscribeName`.
- **`subscribe-compose-model.ts`** — the compose canvas: `ComposeDraft`
  (nodes + groups), `addNode`/`addNodeToGroup`/`addGroup`/`addRule`/
  `addRuleSet`/`removeGroup`/`removeMember`/`removeRuleSet`/`setGroupType`,
  `composeSubscribeConfig` (template base + draft → client config),
  `applyPoolToDraft`, `mergeTemplateGroups`, `validateSubscribeConfig`
  (dangling rule_set / outbound / dns references that would fail at startup).
- **`subscribe-graph-model.ts`** — `buildSubscribeGraph`: the vertical
  three-tier graph (client → shared rules → shared nodes) plus badge helpers.
- **`line-diff.ts`** — LCS row diff for the staged-changes preview: caps the DP
  matrix at 4,000,000 cells (beyond that, detail lines are dropped rather than
  freezing the UI), returns at most 60 detail lines but full add/del counts.
- **`util.ts`** — `fmtBytes`, `fmtRate`, `fmtMib`, `mibToBytes`, `latClass`/
  `latText`, `ageText`/`ageClass`, `clockText`, `errMsg`, `isNetworkErr`,
  `runPool`, `copyText` and the safe `storageGet/Set/Remove/GetJson/SetJson`
  wrappers.
- **`models.ts`** — API shapes plus the load-bearing constants
  (`CONSOLE_VERSION`, `PAGE_ORIGINS`, `LAT_LOW`/`LAT_MID`).

### The `serializeConfig` invariant

Every structured edit funnels through one function (now in `config-core.ts`,
still exported from `config-ops.ts`):

```ts
export function serializeConfig(doc: ConfigDoc, like: string): string {
  const crlf = like.includes('\r\n');
  const indent = detectIndent(like); // probe: width of line 2's leading spaces, default 2
  let out = JSON.stringify(doc.root, null, indent);
  if (crlf) out = out.replace(/\n/g, '\r\n');
  return out + (like.endsWith('\n') ? (crlf ? '\r\n' : '\n') : '');
}
```

`serializeConfig(doc, originalText)` re-serialises the edited document using
the **original file's indentation width, CRLF/LF line endings and trailing
newline**. This is the key invariant for structured edits: a dialog that only
adds one group member produces a diff containing exactly that change, instead
of re-formatting the whole file. It is the single serialization path for every
staging chain — `ConfigPane.stageDoc`, `ConfigDraftService.save`,
`RuleApplyBatchService` and the rule editor's rule-set retag — and the residual
diff noise is limited to hand-tightened lines being normalised.

## Dialog family

Two kinds of dialogs exist, and they follow different rules.

**Edit/create dialogs** (rule-set ③, group ④, node-create ⑤, rule-set-create,
group-create, rule-regroup, rule-apply-batch, save-progress) never write back
themselves. They take a base `ConfigDoc` input, clone, apply pure-function
edits, and emit a **new document** through `docChange` (rule-set-create may
read `/rule-set/index` to pick existing bucket tags, but the write path is
still the host's staging chain). The host decides the staging chain:

- flow page (③④⑤ column「＋」buttons and edit cards) → `ConfigDraftService.stage`
  → the cross-tab pending bar →「保存并重启」;
- config page → `ConfigPane.stageDoc` → serialized text + diff review →
  「应用并重启」;
- shared panel → the shared-rule apply either stages into `ConfigDraftService`
  for one router, or runs through `RuleApplyBatchDialog` /
  `RuleApplyBatchService` for a batch.

`node-create-dialog` is shared verbatim by the flow page's ⑤ column and the
config page, with two entry tabs: the structured form (`node-form.ts`) and
batch share-link import (`share-link.ts`), both with group-membership
checkboxes. `rule-set-create-dialog` writes definition **and** reference in one
step (`config-ops.addRuleSet` + `addRuleSetRefs`) but intentionally does not
create NAS bucket files — it looks the buckets up via `/rule-set/index` and
tells the user to create and publish them in the rule editor first.

**Global interaction dialogs** replace the natives:

- `ConfirmService.ask({title, body, details, danger}) → Promise<boolean>` keeps
  the old `confirm()` call shape but queues concurrent requests and settles
  each promise independently. The reason it exists: browsers let users "block
  this page from creating more dialogs", after which native `confirm()`
  silently returns `false` — dangerous for destructive operations.
  `ConfirmDialog` renders it on a native `<dialog>` + `showModal()` (top-layer
  focus constraint, ESC and backdrop-click both cancel), reusing the `.modal`
  styling; danger prompts focus the cancel button.
- `ToastService.show/ok/error` replaces `alert()` with a non-blocking
  bottom-right stack (click to dismiss, auto-dismiss; errors stay 6.5 s).
  Both are mounted once in `app.html` and driven only by their services.

## Config sub-page state flow

The 配置 sub-page (`config-pane.ts`) is the textual editor and the host of the
structured panels. Its lifecycle is a strictly staged pipeline:

```mermaid
flowchart TD
    NOKEY["no global clash key"] --> GATE["connection gate: key + SSH credentials, stored then cleared from page memory"]
    NOKEY --> RELOAD
    GATE --> RELOAD["reload: GET /router/config, keep original text + sha256 as optimistic-lock base"]
    RELOAD --> EDIT["structured edits via config-ops dialogs, or Monaco hand edit"]
    EDIT --> PEND{"raw text differs from original"}
    PEND -->|no| IDLE["no pending banner"]
    PEND -->|yes| REV["stageDoc: serializeConfig with original indent and line endings, yellow banner + lineDiff preview"]
    REV --> CHK["check: validateDoc locally, /router/check runs sing-box check on the router"]
    CHK --> APP["apply: POST /router/apply with expectSha"]
    APP -->|409 STALE, base changed elsewhere| RELOAD
    APP -->|ok| REREAD["re-read base; server does backup, check, atomic replace, restart, health check, rollback on failure"]
```

*The config sub-page pipeline: read → stage → review → check → apply with an
optimistic lock. The server side of apply is documented in
[Router Config Apply](../workflows/router-config-apply.md).*

The section workbench (`ConfigSection`) is
`nodes · board · rules · tun · dns · json · term · creds`:
nodes table + create dialog, group board (`group-board.ts`), rule ordering
(`rule-selector.ts`), **TUN private-network exclusion panel**
(`tun-exclude-panel.ts` — manages
`inbounds[type=tun].route_exclude_address`, accumulating checks locally and
emitting one new document through 「应用到暂存」), **DNS takeover panel** (status → pre-flight via `dns-inbound.ts`; if the missing
dns-in inbound can be added safely it does check/backup/restart first, then
flips dnsmasq upstream to `127.0.0.1#5335` with automatic rollback if resolution
dies), raw JSON (Monaco), embedded SSH terminal (`SshConsole` with a fixed
target), and credentials (`/router/credentials` CRUD).

Key semantics to preserve when changing this page:

- `pending` is purely `raw !== original`; every structured panel bases its edits
  on `origDoc` (parsed from the last-read original, stable across staging) and
  hands a fresh `ConfigDoc` to `stageDoc`, so repeated drags never drift.
- `reload()` tolerates transient failures (two silent retries) and otherwise
  opens the connection gate with the error; the gate asks
  `/router/credentials` whether this router's SSH credentials are already
  stored and auto-retries the read once when both key and credentials are
  present.
- `apply()` blocks on JSON syntax errors outright; `validateDoc` issues are
  listed in a danger confirm (the router-side check remains the authority).
- `expectSha` makes concurrent edits safe: if someone else applied a config in
  between, the server answers 409/STALE and the user must re-read.
- Formatting (`normalizeOutboundTags` + 2-space re-indent) only touches the
  staging area; bucket tags (`route.rule_set[].tag`, which map to NAS file
  names) are never rewritten.
- The flow page's「设置为默认」uses a **different write channel**:
  `/router/config/write` (check + backup + atomic replace, **no restart**)
  via `group-default.ts`, then an immediate clash `PUT /proxies` so runtime
  matches the new default.

## Rule editor main tab

The 🧩 规则编辑 tab (`rule-editor.ts`) edits the NAS rule buckets, not the
router: the file tree is the live `/rule-set/index` listing filtered to buckets
that have a `.json` source (`.srs`-only compile artifacts are hidden), names
must match `^(rs-[a-z0-9-]+|bard-domains)$`, and Monaco (language json, strict
JSON diagnostics, no comments) is the editor. Open tabs, the last selected
bucket and their edit state are tracked per tab with localStorage-persisted tab
order; the tab switch confirms discarding unpublished edits. Publishing posts to
`/publish` (`vault.publish(bucket, text, key)`); the server validates, compiles
`.srs`, writes both files back to the bucket, and the routers pull the remote
rule-set on their ~60 s cycle with zero restart. Cross-bucket tooling is
server-backed: `GET /rule-set/search` (case/regex options, line/col matches per
file) and `/rule-set/duplicates` (exact + covered-by-wider reports, with
unsaved editor drafts POSTed for live checking) — both are pure-function
mirrored client-side by `rule-editor-model.ts` for draft-highlighting. A bucket
rename also syncs references: each affected router's config is rewritten with
`retagRuleSetDefs`, serialized, `sing-box check`ed and applied, and the shared
rule pool's refs are updated, because a stale `url` would 404 and sing-box
pre-downloads every rule-set definition at startup.

## The three fleet-wide tabs

- **⤓ 版本管理** (`version-pane.ts`): two columns — routers (arch/libc/version/
  disk/backup from `/router/versions`) and the version library (cached packages
  + upstream releases). Deploy = upload → verify → gzip backup → atomic
  replace → check → restart → health, auto-rollback on failure; download and
  delete are single-click toggles on the release rows.
- **⇄ 共享编辑** (`shared-panel.ts`): the shared pool as a full page, now with
  three independent sub-pages — ① shared nodes, ② shared rules, ③ subscribe
  composer. See the next section.
- **🛰 远程 VPS** (`vps-pane.ts` + `vps-model.ts`): ledger form → probe →
  preview (dry-run script) → deploy masque server → auto-write the generated
  masque-client endpoint into the shared pool; plus inbound/endpoint editors,
  per-host version management with live progress (`/vps/version/progress`,
  real bytes + `STAGE=` markers), auto-update policy, update logs, and an
  embedded SSH terminal. Status chips jump back to the pool via
  `openVps` output.

## Shared panel and subscription editor

`SharedPanel` (`shared-panel.ts`) is one component with a `Section` signal —
`'nodes' | 'rules' | 'subscribe'` — and a left column that is a tree of **all**
routers (expanding a router lazily loads its config and makes it the current
target for the section; each section keeps its own selected backend). Configs
are cached per API so switching sections does not re-fetch.

- **① 共享节点** — drag a node out of a router's tree into the pool; drag a
  pool entry back onto a **same-named node row** to overwrite that router's
  config (near-same server/port nodes ask first via `looksLikeSameNode`; never
  creates nodes). Pool entries show TCP latency measured server-side
  (`POST /pool/ping` from the 99 host, since the browser cannot open raw TCP),
  grouped by server, and can be linked to a VPS ledger item
  (`addNodeToVps`/`pullFromVps`).
- **② 共享规则** — drag a **group name** (with its whole rule_set set) into the
  pool, then apply it: single-router apply stages into `ConfigDraftService`
  (same pending bar /「保存并重启」as the flow page) using
  `config-pool-ops.applyGroupRefs`; batch apply is orchestrated by
  `RuleApplyBatchService` behind `RuleApplyBatchDialog`, which walks every
  eligible router one at a time (read → apply/detach → `sing-box check` →
  apply → restart → health → rollback), skips routers already consistent, and
  never lets one failure block the others. Live per-router status comes from
  `shared-pool-model.groupStatus` / `driftedRouters` / `isAppliedEverywhere`,
  and routers whose config could not be read are reported separately as
  unknown rather than as drift.
- **③ 订阅制作** — compose a client subscription from the shared pools:
  - the **draft** is a `ComposeDraft` (`subscribe-compose-model`): nodes
    dragged from the pool onto a group card, groups dragged from the shared
    rule pool or created manually, members referencing other groups allowed;
  - a **template** (user JSON, or `shared-subscribe-model.EMPTY_TEMPLATE`
    when empty) supplies log/inbounds/dns/experimental, non-rule_set rules and
    the built-in outbounds; it is persisted in localStorage
    (`sbm-subscribe-template`) and importing a new template asks whether to
    clear the canvas or only add missing groups;
  - `composeSubscribeConfig(template, draft, ruleBase)` merges them and
    `ensureRuleSetDefs`/`pruneRuleSetDefs` keep `route.rule_set` definitions in
    sync with what is actually referenced (a dangling definition is a 404 at
    client startup, and an unreferenced one is noise); `validateSubscribeConfig`
    then reports dangling rule_set / outbound / dns references as hard errors,
    and the canvas additionally flags members and buckets that do not exist in
    the pool or the NAS bucket list;
  - the preview is shown either as the vertical three-tier graph
    (`subscribe-graph.ts` over `subscribe-graph-model.buildSubscribeGraph`,
    same visual language as the flow tab) or as Monaco JSON, and the Monaco text
    is the final artifact that gets saved;
  - `SubscribeService.save({name, config, overwrite})` writes it into the
    storage bucket and returns the public subscription URL;
    `validateSubscribeName` enforces the name shape and forbids rule-bucket
    names, and the list of existing subscriptions (`GET /subscribe/list`,
    which also returns `ruleBase` for building `.srs` URLs) is loaded on first
    entry so an existing subscription can be re-opened for editing.

Pool state itself is `SharedPoolService` (signals + optimistic push through
`PoolRemoteTransport`): the server `/pool` row wins on sync, legacy
localStorage data is migrated by a push, and a failed push keeps a local
fallback copy plus a `retrySync()` path so a refresh cannot lose edits.

## Build & deployment facts

- Build command is `npx ng build --base-href=/edit/` (deploy script step 1);
  production config sets `outputHashing: "all"`, so the output is a set of
  hashed files (`main-<HASH>.js` …). The deploy replaces the whole remote
  directory (backup → wipe → extract) because overwriting only `index.html`
  would break hashed asset references.
- The deploy ships the page to `/usr/local/share/vault-edit/edit/` on the admin
  host and vendors Monaco 0.57.0 from `npm pack` `min/vs` into
  `/static/monaco/vs` (skipped when the remote `VERSION` file already
  matches). `monaco-editor.ts` loads the AMD loader from `/static/monaco/vs`
  at runtime — fully offline, no npm monaco and no CDN.
- Post-deploy checks: `/health` 200, `/login` 200, unauthenticated `/edit/`
  302 (login redirect), `/publish` without key 401, and — when `VAULT_KEY` is
  supplied — `/edit/` 200, `/static/monaco/vs/loader.js` 200, a rule-set JSON
  200, and the `main-<HASH>.js` referenced by the returned index 200.
- `models.ts` constants are load-bearing across the boundary:
  `CONSOLE_VERSION` (footer, manually bumped per release), `PAGE_ORIGINS`
  must equal the Go service's `allowOrigins` in `service/config.go` and the
  routers' clash_api CORS whitelist, and `LAT_LOW/LAT_MID` (400/800 ms) are the
  single latency threshold pair consumed by `util.latClass` and
  `flow-types.ts`. Change them in one place, never inline.
- Browser deps are minimal: Angular + rxjs + `@xterm/xterm` +
  `@xterm/addon-fit` (the SSH console). Monaco is vendored, not bundled.

## Dedup convergence points

A recurring refactor theme is that shared helpers live in dedicated modules and
components consume them, rather than re-implementing per component:

| Before | Now |
|---|---|
| byte formatting duplicated in overview / backend-pane / vault.service | `util.fmtBytes` (single B/K/M/G scheme) |
| latency classing + thresholds duplicated in two components | `util.latClass/latText` + `models.LAT_LOW/LAT_MID` |
| hand-written concurrency pool in two places | `util.runPool` (concurrency 6) |
| diff algorithm embedded in config-pane (~638 lines) | `line-diff.ts` |
| form validation/assembly embedded in config-pane | `node-form.ts` (`buildNode` returns ok/error; the component only displays) |
| rule reorder only as raw JSON edits | `config-ops.moveRule` + `RuleOrder`/`RuleSelector`; new refs get `ruleInsertPoint`/`previewRuleSetRef` |
| selector `default` edits as whole-file JSON surgery | `group-default.ts` text transform + `/router/config/write` |
| DNS-takeover pre-flight logic in the component | `dns-inbound.ts` (`addDnsInbound` returns plan or reason) |
| one 1,100-line `config-ops.ts` | barrel over `config-core` / `config-tun` / `config-tag-normalize` / `config-regroup` / `config-pool-ops` |
| one monolithic `flow-model.ts` | barrel over `flow-types` / `flow-static` / `flow-graph` / `flow-layout` |
| pool logic inside a DI-bound service | `shared-pool-model.ts` pure functions + `PoolApiService` transport |
| subscription composition inline in the panel | `shared-subscribe-model` + `subscribe-compose-model` + `subscribe-graph-model` |

**Convention for new features:** extend the pure modules instead of adding a
private copy inside a component. If a new helper is needed by two components,
or by the ops tests, it belongs in one of the bundled pure modules — component
files should shrink to state wiring + rendering.

## Focused tests

`npm run test:ops` (`test/run-ops-tests.mjs`) esbuild-bundles the eleven entry
points listed above to ESM under `.test-build/`, then runs the twenty assertion
modules in `test/ops/*.mjs`: `fingerprint`, `pool-nodes`, `pool-rules`,
`pool-override`, `rule-applied`, `group-apply`, `detach`, `format-casing`,
`cond-merge`, `string-rule-set`, `tun-exclude`, `vps-model`,
`rule-editor-model`, `dns-inbound`, `group-default`, `backends-model`,
`flow-device`, `rule-defs`, `subscribe`, `subscribe-compose`.

Fixture-dependent cases (`cond-merge`, `string-rule-set`) skip when
`test/ops/fixtures/router-32.json` is absent; fixtures contain real node
secrets → **never commit** (gitignored). There are no component-level unit
tests; the acceptance loop for UI behaviour is a real-browser pass through
gate → read → edit → stage → check → apply → revert after deployment, plus
`scripts/mock_clash.mjs` for data-shape-heavy pages like the connections
browser without a real router (see [Verification](../testing/verification.md)).

## Related pages

- [Auth and CORS](../concepts/auth-and-cors.md) — how `PAGE_ORIGINS`,
  `X-Vault-Key` and clash secrets gate the console's calls.
- [Console Data Flow](../workflows/console-data-flow.md) — end-to-end data
  paths behind the pages described here.
- [Shared Node Pool](../concepts/shared-node-pool.md) — the pool model behind
  the 共享编辑 tab and the subscription composer.
- [Rule Hit Simulation](../workflows/rule-hit-simulation.md) — the server side
  of the rules-tab simulator.
- [Subscription Compose](../workflows/subscription-compose.md) — template +
  draft → client config → published subscription.
- [Router Config Apply](../workflows/router-config-apply.md) — the server-side
  orchestration that `/router/apply` triggers.
- [Remote VPS Management](../concepts/remote-vps.md) — behind the 🛰 tab.
- [Verification](../testing/verification.md) — test and acceptance procedures.
