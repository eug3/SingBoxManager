---
type: architecture
title: Angular Console Architecture
description: How the Angular 22 management console (web/console) is layered — the signal-switched root shell, the per-router panel and its seven sub-tabs, the root-provided service layer, Angular-free pure-function modules and their invariants, the dialog family, the config sub-page staging flow, the rule editor, and the focused ops test wiring.
tags: [angular, console, frontend, signals, standalone, zoneless, architecture]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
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
  - id: openwiki-source-5124bd96361aa99b1c10fb78
    resource: repo://web/console/src/app/group-default.ts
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
  - id: openwiki-source-1bdcf99802693f8cca44d7cf
    resource: repo://web/console/src/app/rule-set-create-dialog.ts
  - id: openwiki-source-a0807abbb1c65ee180bb55f8
    resource: repo://web/console/src/app/save-progress.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
  - id: openwiki-source-5b377460a58c9db5071b9a1e
    resource: repo://web/console/src/app/toast.service.ts
  - id: openwiki-source-8da670b7f8dd0936209dde87
    resource: repo://web/console/src/app/toast.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
  - id: openwiki-source-6928a9389ac2764f4acb65a2
    resource: repo://web/console/src/main.ts
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Angular Console Architecture

The console lives in `web/console/` and is one of the three independently
releasable units (see [System Overview](overview.md)). It is an Angular 22
application built with **standalone components + signals + zoneless change
detection** (`app.config.ts` provides only `provideBrowserGlobalErrorListeners()`
and `provideHttpClient(withFetch())`), and it deliberately wires **no router
providers**: the main tabs and the per-backend sub-tabs are plain signal
switches (`main.ts` bootstraps `App` directly).

The code base is organised in five layers, and the layering rule is strict:

| Layer | Files | Responsibility |
|---|---|---|
| Root shell | `app.ts` / `app.html` | Top bar (storage status dot + ⚙ gear + ⏻ logout), trust-origin banner, main tabs, footer, global confirm/toast hosts |
| Main-tab panels | `backend-pane.ts` (+ its sub-panes), `rule-editor.ts`, `shared-panel.ts`, `vps-pane.ts`, `version-pane.ts` | One instance per main tab; own their signals and clash_api interactions |
| Service layer | the 16 `*.service.ts` files (all `providedIn: 'root'`) | HTTP boundaries, shared polling, cross-tab state |
| Pure functions | `config-ops.ts`, `flow-model.ts` (barrels), `connections-model.ts`, `node-form.ts`, `group-form.ts`, `share-link.ts`, `line-diff.ts`, `group-board-model.ts`, `rule-model.ts`, `rule-editor-model.ts`, `backends-model.ts`, `dns-inbound.ts`, `group-default.ts`, `vps-model.ts`, `shared-pool-model.ts`, `shared-subscribe-model.ts`, `subscribe-compose-model.ts`, `subscribe-graph-model.ts`, `util.ts` | No Angular, no component state, unit-testable |
| Dialog family | `*-dialog.ts`, `share-config.ts`, `confirm-dialog.ts`, `toast.ts`, `save-progress.ts` | Edit modals that only emit new documents; global confirm/toast replacing native dialogs |

```mermaid
flowchart TD
    App["app.ts root shell: status dot, main tabs, footer"] --> BP["backend-pane.ts per-router panel"]
    App --> RE["rule-editor.ts rule editor tab"]
    App --> VP["version-pane.ts version manager tab"]
    App --> SP["shared-panel.ts shared pool and subscribe tab"]
    App --> VPS["vps-pane.ts remote VPS tab"]
    BP --> SUB["sub-tabs: overview, groups, connections, flow, logs, rules, config"]
    BP --> DIA["dialog family: rule-set, group, node-create, regroup, ssh-cred, save-progress"]
    BP --> SVC
    RE --> SVC
    VP --> SVC
    SP --> SVC
    VPS --> SVC
    DIA --> SVC
    SVC["root services: backends, clash, vault, router, config-draft, live-stat, share-health, shared-pool, pool-api, subscribe, ssh, version, vps, rule-apply-batch, confirm, toast"] --> PURE["pure modules: config-ops barrel, flow-model barrel, connections-model, rule-model, rule-editor-model, line-diff, node-form, util"]
    SVC --> NET["HTTP: clash_api REST and WebSocket, 99 service router publish share pool vps ssh subscribe endpoints"]
    DIA --> PURE
```

*Layer map of the console: components depend on root services, services own the HTTP
boundaries, and all structured-logic lives in pure-function modules.*

## Root shell (`app.ts`)

`App` is the fixed 100dvh shell; scrolling only happens inside panels. It owns:

- **Main tab state** in the `active` signal: `'b<n>'` selects the n-th backend
  panel, `'edit'` the rule editor, `'pool'` the shared-pool panel, `'vps'` the
  remote-VPS panel, `'ver'` the sing-box version manager. The initial value is
  `'b0'` when backends exist, otherwise `'edit'`. The `activeIndex` computed
  parses `/^b(\d+)$/` and clamps to the backend list (`null` when the value is
  not a backend tab), and an effect snaps `active` back to `'b0'`/`'edit'` if
  the list shrinks — e.g. after the server sync drops a router.
- **Per-backend sub-tab memory**: the private `panes` signal maps a key →
  `PaneTab`, keyed by `backend.api` and falling back to `draft:<index>` for
  unsaved drafts. `paneOf(i)` defaults to `'overview'`; `BackendPane` receives
  the value as `initialTab` and reports changes back through the `tabChange`
  output, so switching away and back does not reset to the overview page.
- **Cross-tab focus handoff**: the shared pool's VPS chips emit
  `openVpsHost({host, tab})`, which sets `vpsFocusHost` / `vpsFocusTab` /
  `vpsFocusSeq` and switches to `'vps'`; the VPS pane can send the user back
  with `openSharedPool()`. `activeBackend` (active backend index, falling back
  to the last visited backend) is passed to the shared panel as
  `initialBackend`.
- **Startup bootstrap**: the constructor calls `bsvc.syncFromServer()`,
  `pool.attachRemote(poolApi)` then `pool.syncFromServer()` (the shared pool
  binds its `/pool` transport here and migrates legacy localStorage on first
  fetch), and `shareHealth.start()`.
- **Storage status dot**: `ShareHealthService.start()` probes `/share/health`
  every 30 s (skipped while `document.hidden`); `statusText` / `statusTitle`
  summarise the file channel (SMB/SFTP/local) plus the public read URL,
  clicking it re-probes immediately, and the ⚙ gear opens `ShareConfigDialog`
  (re-probe on `changed` close). The ⏻ button logs out
  (`location.href = '/logout'`).
- **Origin trust banner**: `originOk` compares `location.origin` against
  `PAGE_ORIGINS` from `models.ts`; on mismatch the shell shows a banner telling
  the user to enter through a whitelisted origin, because the routers'
  clash_api CORS whitelist will block the requests anyway (see
  [Auth and CORS](../concepts/auth-and-cors.md)).
- **Footer**: console version (`CONSOLE_VERSION`) plus the sing-box version,
  probed via `ClashService.version()` for the first backend that passes
  `BackendsService.valid()`; the probe is keyed by `api|key` (`lastVerKey`) so
  it re-runs only when the effective backend or its key changes.

Adding a backend is an in-memory draft (`bsvc.addDraft()`); the shell switches
to its tab immediately, and the ✎ marker on the tab reminds the user that a
draft disappears on refresh. `onRemoved()` returns to the first backend (or the
rule editor when none remain).

## Per-router panel (`backend-pane.ts`)

Each backend tab renders exactly one `BackendPane` instance. `app.html`
materialises the active index as a one-element `@for` array
(`@for (ai of [activeIndex()]; track ai)`) with an explicit `ai !== null` guard
(index 0 is falsy, so the guard must compare against `null`, not rely on
truthiness) — the in-template comment records why: iterating all backends with a
nested `@if` created the pane twice on every tab switch. Inputs are `backend`,
`index` and `initialTab`; outputs are `tabChange` and `removed`.

The component header carries engine version, active-connection count and traffic
from the shared live snapshot (`liveStat`, filtered by `snap.api`), 401 /
load-error banners, and the ⚙ backend config form (`linkedSignal` fields for
name/api/key). An effect keyed on `backend()` + `globalKey()` resets the
per-backend dialog state, re-subscribes `LiveStatService`, calls `load()`
(`/version` + `/proxies`) and `draft.load(b)`; `afterNextRender` restores the
`initialTab` remembered by the shell.

The seven sub-tabs (`PaneTab`) are:
概览 overview · 分组与节点 groups · 连接 connections · 流向 flow ·
日志 logs · 规则 rules · 配置 config. The tab buttons carry live badges
(group count, active-connection count, staged rule count).

`enterTab` is now a single-purpose hook: it lazy-loads the runtime
`GET /rules` table the first time the rules sub-tab is entered. Everything else
belongs to child components, which acquire data on mount and clean up on
destroy:

- **logs** — `LogsPane` owns the WebSocket: it opens
  `ClashService.logsUrl()` (`?token=` query auth plus `level`, because sing-box
  accepts nothing else), reconnects on level change, keeps the last 300 lines,
  auto-scrolls only while the user is pinned to the bottom (30 px threshold),
  supports pause/clear, and closes the socket on destroy (i.e. on tab switch).
- **overview / connections / flow / config** — independent components
  (`OverviewPane`, `Connections`, `FlowAnim`, `ConfigPane`).
- **groups** — rendered inline: Selector chips switch members via
  `PUT /proxies` (URLTest groups are read-only), 全部测速 fans out over
  `ClashService.delay` with `runPool(..., 6, ...)` and patches each node's
  `history`.
- **rules** — `RuleSimulator` (see
  [Rule Hit Simulation](../concepts/rule-hit-simulation.md)), the
  `RuleOrder` table (drag / ↑↓ reordering) and a collapsed read-only runtime
  `GET /rules` cross-check table.

The pane also hosts the **cross-tab pending-save bar**: edits from the flow
page's ③④⑤ dialogs, the creation dialogs and the rules sub-tab's reorder table
are staged in `ConfigDraftService` (`onRuleOrder` / `onCreateDoc` →
`draft.stage(doc)`) and stay visible across sub-tabs while `draft.dirty()`.
`saveDraft()` runs `validateDoc` and confirms through `ConfirmService` (a
danger confirm listing the first 8 issues when there are any), then `runSave()`
drives the `SaveProgressDialog`:

```mermaid
sequenceDiagram
    participant BP as BackendPane
    participant CD as ConfigDraftService
    participant RS as RouterService
    participant S99 as Service99
    participant R as Router
    BP->>CD: save of backend
    CD->>RS: credentials
    RS->>S99: GET /router/credentials
    S99-->>CD: hosts with configured flag
    alt SSH credentials missing
        CD-->>BP: needCreds true plus error text
        BP->>BP: open SshCredDialog, retry save after saved
    else credentials present
        CD->>CD: serializeConfig of draft against originalText
        CD->>RS: apply with text and originalSha
        RS->>S99: POST /router/apply with expectSha
        S99->>R: backup, check, replace, restart, health, rollback on failure
        S99-->>CD: ok and changed
        CD->>CD: clear draft, reload base with 3 retries
    end
```

*The「保存并重启」chain: credential pre-check, optimistic-lock apply, and the
auto-retry path after the SSH credential dialog.*

Progress steps advance on estimated timing (`advanceSaveSteps`) in parallel
with the single blocking apply call, so the dialog never claims a percentage;
on failure `classifySaveError` maps the error text onto the failing step, a
title, an actionable hint and a footer note; a `needCreds` outcome opens
`SshCredDialog` and `onCredSaved()` retries the save automatically.

## Service layer (Injectable, all `providedIn: 'root'`)

| Service | Owns | Notes |
|---|---|---|
| `BackendsService` | Backend list + global key | localStorage keys `clashBackends` / `vaultKey`; dual persistence with the server's `/backends` (names/APIs only, keys stay local); drafts are memory-only; `keyFor(b)` = per-backend key falling back to the global key; `vaultKey()` / `vaultHeaders()` is the shared `X-Vault-Key` builder used by every `/router`, `/vps`, `/ssh`, `/share`, `/pool`, `/router/versions` client; `pushEpoch` guards a late `syncFromServer` against overwriting local edits |
| `ClashService` | clash_api client | Browser connects to the router's 9090 directly; REST uses `Authorization: Bearer`, WebSockets use `?token=` because sing-box only reads the query parameter; `version/proxies/connections/rules/select/delay/kill/killAll/configs/setMode` plus `wsUrl` / `logsUrl` |
| `VaultService` | Rule-bucket I/O | `GET /rule-set/index`, `/rule-set/search`, `GET/POST /rule-set/duplicates`, `create`/`rename`/`delete` bucket, fetch `.json`, HEAD `.srs`, `POST /publish` with `X-Vault-Key`, `POST /rule-set/geoip-refresh`; `validate()` is the front-end pre-check mirroring the server's key whitelist; `keyHeaders()` falls back to the global vault key when the caller passes none |
| `RouterService` | `/router/*` client | `X-Vault-Key` carries `keyFor(backend)` and the `host` parameter is derived from `backend.api`; `apply(config, expectSha)` optimistic-lock write; `check`; `writeConfig()` for the no-restart `/router/config/write`; `dnsStatus/dnsTakeover/dnsRelease`; `credentials/setCredentials/deleteCredentials`; `clients`; `simulateRules`; `clientIcons()/saveClientIcons()` |
| `ConfigDraftService` | Flow-page config draft | see below |
| `LiveStatService` | Sole `/connections` poller | see below |
| `ShareHealthService` | `/share/health` + storage config client | 30 s probe, `configGet/configSave/probeWith/importToLocal`, and the public-rules `preview`/`apply` pair |
| `SharedPoolService` | Cross-backend node/rule pool | storage-agnostic via the `PoolRemoteTransport` interface; `attachRemote(PoolApiService)` makes the server `/pool` (SQLite) authoritative and migrates legacy localStorage on first fetch; `nodeFingerprint` = tag-stripped stable JSON |
| `PoolApiService` | `/pool` transport | implements `PoolRemoteTransport` (`fetch` / `save`), kept separate so `SharedPoolService` can be constructed in Node tests without DI |
| `SubscribeService` | `/subscribe/*` client | list / content / save / remove for composed client subscriptions (same-origin, no extra key header) |
| `RuleApplyBatchService` | Shared-rule batch orchestration | per-router read → apply refs → check → apply, one router at a time, skipping routers already in the target state |
| `VersionService` | `/router/versions/*` client | cached packages, upstream releases (mirrors), per-router deploy |
| `VpsService` | `/vps/*` client | ledger CRUD, preview/probe/deploy, client/clients/sync, inbound upsert/delete, version probe/upgrade/rollback/logs/progress, autoupdate config/policy/run |
| `SshService` | `/ssh/*` client | targets/open/input/resize/close; output via EventSource (SSE carries the login cookie) |
| `ConfirmService` | Confirm dialog state machine | `ask({...}) → Promise<boolean>`, queue-serialised |
| `ToastService` | Toast state machine | `show/ok/error`, auto-dismiss stack |

### LiveStatService: one poller, many consumers

Before this service existed, the header statistics only refreshed while the
connections page was open, and per-page pollers duplicated requests. Now:

- `subscribe(backend, ms?)` registers a consumer and returns an unsubscribe
  function. There is **one** timer chain and **one** `snap` signal for the whole
  app: the interval is the minimum across all current subscribers (header 2 s
  default, connections 2 s default, flow 1.5 s), and each tick polls the backend
  of the most recently registered subscriber — which is safe only because the
  shell renders one backend panel at a time.
- Each snapshot carries `api` (which backend) and `at` (sample timestamp);
  consumers filter by `api` and de-duplicate by `at`, so signal replay cannot
  double-process a sample.
- The last unsubscribe stops the timer and clears `snap`; while
  `document.hidden` the fetch is skipped and a `visibilitychange` listener
  catches up immediately on return; `refresh()` forces one immediate pull (used
  by the connections refresh button and the header refresh); a `busy` guard
  keeps a slow response from stacking; failures land in `err` with dedicated
  401 wording.
- Consumers: `backend-pane` (header counts), `connections.ts` (feeds its
  `ConnTracker` for rate/idle/closed diffing), `flow-anim.ts` (activity).

```mermaid
flowchart TD
    L["LiveStatService: sole /connections poller, min-interval chain"] --> H["backend-pane header counts, filtered by snapshot api"]
    L --> C["connections page: ConnTracker.apply diff, de-duped by snapshot at"]
    L --> F["flow-anim page: 1.5s activity for edges and nodes"]
```

*One shared polling chain feeds the header bar, the connections table and the
flow animation.*

## Pure-function modules

These modules never touch Angular or component state; components call them and
render the results. This is what keeps the components thin and the logic
testable:

- **`config-ops.ts`** — a barrel that re-exports the whole structured-editor
  library, split by responsibility into `config-core.ts` (parse/serialize,
  outbound/endpoint/rule accessors, node and group CRUD, rule-set refs, rule
  ordering, `validateDoc`, `pruneOrphanGroups`), `config-tun.ts` (TUN exclude
  addresses and prefix normalisation), `config-tag-normalize.ts`,
  `config-regroup.ts` (拆解与合并) and `config-pool-ops.ts` (shared-rule pool
  refs). Highlights: `addNode/updateNode/deleteNode` with `deleteImpact`
  analysis, `addGroup`, `addRuleSet` + `addRuleSetRef(s)` with
  `previewRuleSetRef`/`ruleInsertPoint` (domain rules before IP buckets, new
  refs before the final fallback rule), `moveRule`,
  `applyRegroupRows`/`ruleSetGroups`/`condRuleRows` (the regroup engine),
  `applyGroupRefs`/`detachGroupRefs`/`ensureRuleSetDefs`/`pruneRuleSetDefs`/
  `retagRuleSetDefs`/`dropBrokenRuleSetRefs` (the pool engine),
  `pruneOrphanGroups` (never removes the last group), `normalizeOutboundTags`,
  and `validateDoc` as a front-end pre-check whose authority remains
  `sing-box check` on the router.
- **`flow-model.ts`** — also a barrel over `flow-types.ts` (column and badge
  vocabulary, key helpers), `flow-static.ts` (parse the config into the ③④⑤
  static skeleton), `flow-graph.ts` (`buildFlow`, `stepActivity`,
  `markActive`, chain resolution) and `flow-layout.ts` (geometry: layout
  build, bezier paths, point/tangent lookups).
- **`connections-model.ts`** — `ConnTracker.apply(list, now)` diffs adjacent
  snapshots into active and closed rows (rate = byte delta over the interval,
  with the interval floored at 0.2 s; idle = time since the last byte growth;
  vanished ids become closed rows with frozen `lastSeen` and zeroed rates,
  sorted by last-seen and capped at `CLOSED_LIMIT` 500), plus regex search
  (space-separated AND terms, invalid regex degrades to literal), sort, group
  and column definitions.
- **`rule-model.ts`** — `readRuleModel` / `filterRouteRules` / `countRuleHits`:
  read-only summaries of `route.rule_set` and `route.rules`.
- **`rule-editor-model.ts`** — rule-editor tab state: multi-tab open/close/
  rename ordering, `isTabDirty`, in-browser `searchBucketText` (mirrors the
  server's line/col semantics) merged with unsaved drafts
  (`mergeSearchWithDrafts`), highlight segmentation, and the duplicate-report
  types consumed from `/rule-set/duplicates` with grouping/filtering helpers
  and JSON rewrite helpers (`removeRuleEntryFromJson`,
  `cleanIntraBucketDuplicates`).
- **`node-form.ts`** — flat form model; `buildNode` validates per protocol and
  assembles the outbound object, returning `ok/error`; `formFromNode` flattens
  an existing outbound back into the form. **`group-form.ts`** builds and
  filters group-member candidates.
- **`share-link.ts`** — `parseShareLinks`: ss/vmess/vless/trojan/hysteria2/socks
  URIs (batch, base64 URL-safe tolerant) → outbound objects.
- **`group-default.ts`** — `setGroupDefault(configText, group, member)`: writes
  the selector's `default` field as a pure text transform (key order
  preserved) — the "设置为默认" action behind `/router/config/write`.
- **`dns-inbound.ts`** — `addDnsInbound(configText)`: pre-flight for DNS
  takeover; detects whether sing-box already serves DNS on 127.0.0.1:5335 and
  produces the inbound-add plan or the reason it must not proceed;
  `takeoverBlock` classifies the takeover state.
- **`backends-model.ts`** — `mergeRemoteBackends` / `toRemoteBackends` for the
  server-synced backend list (keys stripped, drafts preserved).
- **`line-diff.ts`** — LCS row diff for the staged-changes preview: caps the DP
  matrix at 4,000,000 cells (beyond that the result is empty — no detail lines
  and zero counts — rather than freezing the UI) and returns at most 60 detail
  lines with full add/del counts otherwise.
- **`group-board-model.ts`** — `readBoard` / `moveMember` for the drag board;
  never mutates the input doc.
- **`shared-pool-model.ts`, `shared-subscribe-model.ts`,
  `subscribe-compose-model.ts`, `subscribe-graph-model.ts`** — pool
  fingerprints/identity/matching and import normalisation, plus the
  subscription template/compose/graph logic (see
  [Shared Pools and Subscriptions](../concepts/shared-pools-and-subscriptions.md)).
- **`util.ts`** — see the dedup table below.

### The `serializeConfig` invariant

Every structured edit funnels through one function in `config-core.ts`
(re-exported by `config-ops.ts`):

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
of re-formatting the whole file. The staging paths all use it —
`ConfigPane.stageDoc` (against the last-read original),
`ConfigDraftService.save` (against `originalText`), and the batch/rename paths
in `RuleApplyBatchService` and `rule-editor.ts` — and the residual diff noise is
limited to hand-tightened lines being normalised.

## Dialog family

Two kinds of dialogs exist, and they follow different rules.

**Edit/create dialogs** (rule-set ③, group ④, node-create ⑤, rule-set-create,
group-create, rule-regroup, save-progress) never write back themselves. They
take a base `ConfigDoc` input, clone, apply pure-function edits, and emit a
**new document** through `docChange` (rule-set-create may read
`/rule-set/index` to pick existing bucket tags, but the write path is still the
host's staging chain). The host decides the staging chain:

- flow page (③④⑤ column「＋」buttons and edit cards) and the rules sub-tab's
  reorder table → `ConfigDraftService.stage` → the cross-tab pending bar →
  「保存并重启」;
- config page → `ConfigPane.stageDoc` → serialized text + diff review →
  「应用并重启」.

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
  Both are mounted once at the bottom of `app.html` (`<app-confirm-dialog />`,
  `<app-toast />`) and driven only by their services.

## Config sub-page state flow

The 配置 sub-page (`config-pane.ts`) is the textual editor and the host of the
structured panels. Its lifecycle is a strictly staged pipeline:

```mermaid
flowchart TD
    NOKEY["no usable key or credentials"] --> GATE["connection gate: clash key plus SSH credentials, password cleared from page memory after submit"]
    GATE --> RELOAD["reload: GET /router/config, keep original text and sha256 as optimistic-lock base"]
    RELOAD --> EDIT["structured edits via config-ops dialogs, or Monaco hand edit"]
    EDIT --> PEND{"raw text differs from original"}
    PEND -->|no| IDLE["no pending banner"]
    PEND -->|yes| STAGE["stageDoc: serializeConfig with the original indent and line endings, yellow banner plus lineDiff preview"]
    STAGE --> CHK["check: local JSON gate, then /router/check runs sing-box check on the router"]
    CHK --> APP["apply: POST /router/apply with expectSha"]
    APP -->|409 STALE, base changed elsewhere| RELOAD
    APP -->|ok| REREAD["re-read base; server does backup, check, atomic replace, restart, health check, rollback on failure"]
```

*The config sub-page pipeline: read → stage → review → check → apply with an
optimistic lock. The server side of apply is documented in
[Router Config Apply](../workflows/router-config-apply.md).*

The section workbench (`ConfigSection`) is
`nodes · board · rules · tun · dns · json · term · creds`:
nodes table + create dialog, group board, rule ordering, **TUN private-network
exclusion panel** (`tun-exclude-panel.ts` — accumulate checks locally, one
「应用到暂存」, never per-click emits so a multi-select does not re-serialise the
whole config on every click), **DNS takeover panel** (status → pre-flight via
`dns-inbound.ts`; if the missing dns-in inbound can be added safely it does
check/backup/restart first, then flips dnsmasq upstream to `127.0.0.1#5335`
with automatic rollback if resolution dies), raw JSON (Monaco), embedded SSH
terminal (`SshConsole` with a fixed `router:<host>` target), and credentials.

Key semantics to preserve when changing this page:

- The connection gate opens when `reload()` fails with a credential/key/SSH
  signature; it pre-fills the known key, asks `/router/credentials` whether a
  password is already stored, and auto-retries once when the key and the stored
  credentials are both present. Transient errors (timeouts) are retried twice
  silently before the gate appears.
- `pending` is purely `raw !== original` (and non-empty); `doc()` re-parses the
  staging text, so every structured panel edits that document and hands a fresh
  `ConfigDoc` back to `stageDoc` — repeated drags never drift.
- `apply()` blocks on JSON syntax errors outright; `validateDoc` issues are
  listed in a danger confirm (the router-side check remains the authority).
- `expectSha` makes concurrent edits safe: if someone else applied a config in
  between, the server answers 409/STALE and the user must re-read.
- Formatting (`normalizeOutboundTags` + 2-space re-indent) only touches the
  staging area; bucket tags (`route.rule_set[].tag`, which map to NAS file
  names) are never rewritten. `normalizeOutboundTags` uppercases selector/
  urltest groups and built-in outbounds, lowercases server nodes and everything
  in `endpoints`, merges same-type case collisions and rewrites every reference
  (group members, `default`, `detour` including `dns.servers[].detour`,
  `route.rules[].outbound`, action outbounds, `route.final`).
- The flow page's「设置为默认」uses a **different write channel**:
  `/router/config/write` (check + backup + atomic replace, **no restart**)
  via `group-default.ts`, then an immediate clash `PUT /proxies` so runtime
  matches the new default. Restart would be downtime for a field that only
  matters at next boot.

### ConfigDraftService (the flow-page draft)

`ConfigDraftService` is the single global draft behind the pending bar, and it
is deliberately separate from the config page's staging text:

- `load(backend)` fetches `/router/config` into `originalText` /
  `originalSha` / `baseDoc` and clears the previous draft (a parse failure
  leaves `baseDoc` null but does not break the flow view).
- `stage(doc)` holds the in-memory draft; `cancel()` discards it; nothing is
  persisted, so a refresh loses it.
- `save(backend)` pre-checks `/router/credentials` for the router host and sets
  `needCreds` instead of running a doomed apply; it serialises with
  `serializeConfig(doc, originalText)`, applies with `originalSha`, clears the
  draft, and re-reads the base up to 3 times. Persistent re-read failure
  degrades to a `warn` ("配置已写回并重启成功…") instead of a false
  save-failure error. Credential-shaped apply errors also set `needCreds`.
- `lastChanged` records the server's `changed` flag for the success summary.

## Rule editor main tab

The 🧩 规则编辑 tab (`rule-editor.ts`) edits the NAS rule buckets, not the
router: the file tree is the live `/rule-set/index` listing (only buckets with
a `.json` source are shown; `.srs`-only compile artifacts are hidden), names
must match `^(rs-[a-z0-9-]+|bard-domains)$`, and Monaco (language json, strict
JSON diagnostics, no comments) is the editor. Publishing posts to `/publish`
with the global vault key; the server validates, compiles `.srs`, writes both
files back to the bucket, and the routers pull the remote rule-set on their
~60 s cycle with zero restart. See
[Rule-Set Bucket Model](../concepts/rule-set-buckets.md).

Around that core the tab adds multi-tab editing (opened tabs and the last
bucket persist in localStorage under `vaultOpenTabs` / `vaultBucket`, each tab
keeps its own baseline so「未发布改动」is per-bucket), a client-side
`VaultService.validate` gate before publish (empty `rules` blocks publishing),
cross-bucket tooling backed by `GET /rule-set/search` (case/regex options,
line/col matches per file, jumps straight to the Monaco position) and
`/rule-set/duplicates` (exact + covered-by-wider reports, with unsaved editor
drafts POSTed for live checking) — both mirrored client-side by
`rule-editor-model.ts` for draft highlighting — plus bucket
create/rename/delete (rename re-tags `rule_set` definitions across router
configs through `retagRuleSetDefs` + `serializeConfig`) and the GeoIP refresh
action (`POST /rule-set/geoip-refresh`).

## The fleet-wide tabs

- **⤓ 版本管理** (`version-pane.ts`): two columns — routers (arch/libc/version/
  disk/backup from `/router/versions`) and the version library (cached packages
  + upstream releases, per-arch downloads, mirror list). Deploy = upload →
  verify → gzip backup → atomic replace → check → restart → health,
  auto-rollback on failure; results and logs are shown on the page.
- **⇄ 共享编辑** (`shared-panel.ts`): three sections — ① shared nodes, ② shared
  rules, ③ subscription authoring. The left column is a tree of all routers
  (expanded on demand, each sub-tab remembers its own selected router); pool
  state is server-side via `SharedPoolService` → `/pool`. Rule application runs
  through `RuleApplyBatchService` and can fall back into `ConfigDraftService`
  so the pending bar and apply chain match the flow page. Composition,
  subscription templates and the pool↔VPS link are documented in
  [Shared Pools and Subscriptions](../concepts/shared-pools-and-subscriptions.md)
  and [Subscribe, Compose and Publish](../workflows/subscribe-compose-publish.md).
- **🛰 远程 VPS** (`vps-pane.ts` + `vps-model.ts`): ledger form → probe →
  preview (dry-run script) → deploy masque server → auto-write the generated
  masque-client endpoint into the shared pool; plus inbound/endpoint editors,
  per-host version management with live progress, auto-update policy, update
  logs, and an embedded SSH terminal. Status chips jump back to the pool via
  the `openVps` output (see [Remote VPS Management](../concepts/remote-vps.md)).

## Build & deployment facts

- Build command is `npx ng build --base-href=/edit/` (deploy script step 1);
  production config sets `outputHashing: "all"`, so the output is a set of
  hashed files (`main-<HASH>.js` …). The deploy replaces the whole remote page
  directory (backup → wipe → extract) because overwriting only `index.html`
  would break hashed asset references.
- The deploy ships the page to `/usr/local/share/vault-edit/edit/` on the admin
  host and vendors Monaco 0.57.0 from `npm pack` `min/vs` into
  `/static/monaco/vs` (skipped when the remote `VERSION` file already
  matches). `monaco-editor.ts` loads the AMD loader from `/static/monaco/vs` at
  runtime — fully offline, no npm monaco and no CDN.
- Post-deploy checks: `/health` 200, `/login` 200, `/edit/` **302** when
  unauthenticated, `/publish` without a key 401, and `/static/monaco/vs/
  loader.js` 302 without a key. When `VAULT_KEY` is supplied the script also
  checks `/edit/` 200, `/static/monaco/vs/loader.js` 200,
  `/rule-set/rs-tg.json` 200, and that the `main-*.js` referenced by the index
  page is 200.
- `models.ts` constants are load-bearing across the boundary:
  `CONSOLE_VERSION` (footer, manually bumped per release), `PAGE_ORIGINS`
  must equal the Go service's `allowOrigins` in `service/config.go` and the
  routers' clash_api CORS whitelist, and `LAT_LOW/LAT_MID` (400/800 ms) are the
  single latency threshold pair consumed by `util.latClass` and the flow model.
  Change them in one place, never inline.
- Browser deps are minimal: Angular + rxjs + `@xterm/xterm` +
  `@xterm/addon-fit` (the SSH console). Monaco is vendored, not bundled.

## Dedup convergence points

A recurring refactor theme (architecture doc §3.3) is that shared helpers live
in dedicated modules and components consume them, rather than re-implementing
per component:

| Before | After |
|---|---|
| byte formatting duplicated in overview / backend-pane / vault.service | `util.fmtBytes` (single B/K/M/G scheme) |
| latency classing + thresholds duplicated in two components | `util.latClass/latText` + `models.LAT_LOW/LAT_MID` |
| hand-written concurrency pool in two places | `util.runPool` (concurrency 6 for 全部测速 and connection kills) |
| localStorage / clipboard access written inline | `util.storageGet/Set/Remove`, `storageGetJson/SetJson`, `copyText` |
| diff algorithm embedded in config-pane (~638 lines) | `line-diff.ts` |
| form validation/assembly embedded in config-pane | `node-form.ts` (`buildNode` returns ok/error; the component only displays) |
| rule reorder only as raw JSON edits | `config-ops.moveRule` + ↑↓ panels; new refs get `ruleInsertPoint`/`previewRuleSetRef` |
| selector `default` edits as whole-file JSON surgery | `group-default.ts` text transform + `/router/config/write` |
| DNS-takeover pre-flight logic in the component | `dns-inbound.ts` (`addDnsInbound` returns plan or reason) |

**Convention for new features:** extend `util.ts`, `line-diff.ts`,
`node-form.ts` and the `config-*` modules instead of adding a private copy
inside a component. Component files should shrink to state wiring + rendering;
if a new helper is needed by two components, it belongs in a pure module (which
also makes it reachable by the ops tests below).

## Focused tests

`npm run test:ops` (`test/run-ops-tests.mjs`) esbuild-bundles eleven pure
modules (`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, `subscribe-compose-model.ts`) to ESM, then runs the
assertion modules in `test/ops/*.mjs` (fingerprint, pool-nodes, pool-rules,
pool-override, rule-applied, group-apply, detach, format-casing, cond-merge,
string-rule-set, tun-exclude, vps-model, rule-editor-model, dns-inbound,
group-default, backends-model, flow-device, rule-defs, subscribe,
subscribe-compose). Fixture-dependent cases (`cond-merge`, `string-rule-set`)
skip without `test/ops/fixtures/router-32.json`; fixtures contain real node
secrets → **never commit** (gitignored; sanitized FAKE- placeholders kept as
defense in depth). There are no component-level unit tests; the acceptance
loop for UI behaviour is a real-browser pass through gate → read → edit →
stage → check → apply → revert after deployment, plus `scripts/mock_clash.mjs`
for data-shape-heavy pages like the connections browser without a real router
(see [Verification](../testing/verification.md)).

## Related pages

- [Auth and CORS](../concepts/auth-and-cors.md) — how `PAGE_ORIGINS`,
  `X-Vault-Key` and clash secrets gate the console's calls.
- [Console Data Flow](../workflows/console-data-flow.md) — end-to-end data
  paths behind the pages described here.
- [Router Config Apply](../workflows/router-config-apply.md) — the server-side
  orchestration that `/router/apply` triggers.
- [Rule Hit Simulation](../concepts/rule-hit-simulation.md) — the rule
  simulator UI behind the rules sub-tab.
- [Shared Pools and Subscriptions](../concepts/shared-pools-and-subscriptions.md)
  — the pool, subscription composition and the graph view.
- [Subscribe, Compose and Publish](../workflows/subscribe-compose-publish.md) —
  the publish chain behind the subscription section.
- [Remote VPS Management](../concepts/remote-vps.md) — behind the 🛰 tab.
- [Verification](../testing/verification.md) — test and acceptance procedures.
