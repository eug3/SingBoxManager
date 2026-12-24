---
type: architecture
title: Angular Console Architecture
description: How the Angular 22 console in web/console is structured — standalone components with signals and zoneless change detection, a signal-switched shell with no Angular Router, the per-router panel and fleet-wide tabs, the root-provided service layer, the Angular-free pure-function modules, and the build/deploy path including Monaco vendoring.
tags: [angular, console, frontend, signals, zoneless, standalone, architecture]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-1bdcf99802693f8cca44d7cf
    resource: repo://web/console/src/app/rule-set-create-dialog.ts
  - id: openwiki-source-a0807abbb1c65ee180bb55f8
    resource: repo://web/console/src/app/save-progress.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
  - id: openwiki-source-5b377460a58c9db5071b9a1e
    resource: repo://web/console/src/app/toast.service.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
  - id: openwiki-source-1048b6f408032302ce106ed3
    resource: repo://web/console/src/app/vps-pane.ts
  - id: openwiki-source-6928a9389ac2764f4acb65a2
    resource: repo://web/console/src/main.ts
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Angular Console Architecture

The console lives in `web/console/` and is one of the three independently
releasable units (see [System Overview](overview.md)). It is an Angular 22
application built with **standalone components + signals + zoneless change
detection**: there is no `NgModule`, no `zone.js` in the dependency graph, every
one of the 33 components declares `ChangeDetectionStrategy.OnPush`, and
`src/main.ts` bootstraps `App` with `appConfig` (which only provides
`provideBrowserGlobalErrorListeners()` and `provideHttpClient(withFetch())`).

It deliberately wires **no Angular Router**. `@angular/router` is not imported
anywhere under `src/`; the main tabs and the per-backend sub-tabs are plain
signal switches in `app.ts` and `backend-pane.ts`. The shell is a fixed `100dvh`
column (`styles.css`) — header, tabs and footer never scroll; only the content
area and each panel body do.

## Layer map

| Layer | Files | Responsibility |
|---|---|---|
| Root shell | `app.ts` / `app.html` | Top bar (storage status dot, ⚙ storage config, ⏻ logout), trust-origin banner, main tabs, footer; boots the server sync of backends and pool, and the `/share/health` probe |
| Tab panels | `backend-pane.ts` (one per backend) plus the fleet tabs `rule-editor.ts`, `shared-panel.ts`, `vps-pane.ts`, `version-pane.ts` | Per-screen state wiring and rendering; feature behaviour is covered by the linked pages |
| Service layer | 16 `*.service.ts`, every one `@Injectable({ providedIn: 'root' })` | HTTP boundaries, shared polling, cross-tab state |
| Pure modules | `config-ops.ts` barrel + parts, `connections-model.ts`, `flow-model.ts` barrel + parts, `rule-model.ts`, `rule-editor-model.ts`, `util.ts`, … (full list below) | No Angular, no component state, unit-testable |
| Dialog family | `*-dialog.ts`, `share-config.ts`, `confirm-dialog.ts`, `toast.ts`, `save-progress.ts` | Config edit modals that only emit new documents, settings/credential modals that call one service, plus the global confirm/toast/save-progress shell |

```mermaid
flowchart TD
    App["app.ts root shell: top bar, trust banner, main tabs, footer"] --> BP["backend-pane.ts per-router panel"]
    App --> RE["rule-editor.ts rule editor tab"]
    App --> SP["shared-panel.ts shared pool tab"]
    App --> VP["version-pane.ts version manager tab"]
    App --> VPS["vps-pane.ts remote VPS tab"]
    BP --> SUB["sub-tabs: overview, groups, connections, flow, logs, rules, config"]
    BP --> DIA["edit dialogs: rule-set, group, node-create, regroup, ssh-cred, save-progress"]
    BP --> SVC
    RE --> SVC
    SP --> SVC
    VP --> SVC
    VPS --> SVC
    DIA --> SVC
    SVC["service layer: 16 root-provided Injectable services"] --> PURE["pure modules: config-ops, connections-model, flow-model, rule-model, util and friends"]
    SVC --> NET["HTTP: clash_api REST and WebSocket, 99 router publish rule-set share pool vps ssh subscribe endpoints"]
    DIA --> PURE
```

*Layer map of the console: components depend on root services, services own the
HTTP boundaries, and all structured logic lives in pure modules.*

## Root shell (`app.ts` / `app.html`)

`App` owns the whole frame. Its state:

- **Main tab state** in the `active` signal, which takes five kinds of value:
  `'b<n>'` (the n-th backend panel), `'edit'` (rule editor), `'pool'` (shared
  editing), `'vps'` (remote VPS) and `'ver'` (sing-box version manager). Initial
  value is `'b0'`, or `'edit'` when the backend list is empty. The `activeIndex`
  computed parses `/^b(\d+)$/` and returns `null` unless the index is in range; a
  constructor `effect` then resets `active` to `'b0'` or `'edit'`, so a backend
  removed by a remote sync cannot leave the shell pointing at nothing.
- **Per-backend sub-tab memory**: the private `panes` signal maps a backend key
  to its `PaneTab`; `paneKey(i)` uses `b.api` when present and
  `draft:<index>` for unsaved drafts. `BackendPane` receives the remembered value
  as `initialTab`, restores it after first render (`afterNextRender`, because
  inputs are not set in the constructor), and reports changes back through the
  `tabChange` output. The map is in memory only, so it resets on reload.
- **Cross-tab focus handoff**: `openVpsHost({host, tab})` sets `vpsFocusHost` /
  `vpsFocusTab`, bumps `vpsFocusSeq` and switches `active` to `'vps'` — the
  shared pool's VPS status chips call it through the `openVps` output of
  `shared-panel`. The reverse direction is `openSharedPool()`, wired to the
  `openPool` output of `vps-pane`. `lastBackendIdx` / `activeBackend` remember
  the last backend the user was on so the shared panel gets a default source
  router even when `active` is no longer a `'b<n>'` tab.
- **Storage status dot**: `ShareHealthService.start()` probes `/share/health`
  immediately and then every 30 s. The dot's label (`statusText`) summarises the
  file channel (SMB / SFTP / local plus file count) and the public read URL
  (HTTP status), and `statusTitle` exposes the full probe detail as a tooltip.
  Clicking the dot calls `probeShare()`; the ⚙ button opens the
  `ShareConfigDialog` (`share-config.ts`) and re-probes on `changed`. ⏻ sets
  `location.href = '/logout'`.
- **Origin trust banner**: `originOk` is computed once at construction as
  `PAGE_ORIGINS.includes(location.origin)`. On mismatch the shell renders the
  warning banner listing the allowed origins, because the routers' clash_api CORS
  whitelist (and the `/router/*` proxying) would block the page's calls anyway —
  see [Auth, Secrets & CORS](../concepts/auth-and-cors.md).
- **Footer**: `CONSOLE_VERSION` plus the sing-box version of the first valid
  backend, probed through `ClashService.version()`. The probe is de-duplicated on
  `${api}|${keyFor(backend)}`, so it only re-runs when the effective backend or
  its key changes. The footer also carries the static publish-chain, entry URL
  and "公网只读" notes.

Startup work in the constructor, in order: `BackendsService.syncFromServer()`,
`pool.attachRemote(poolApi)` + `pool.syncFromServer()`, then
`shareHealth.start()`. Backends and the shared pool are both persisted
server-side; `BackendsService` keeps `clashBackends` / `vaultKey` in
localStorage, pushes only key-stripped names and URLs to `GET/POST /backends`,
and reconciles with `backends-model.mergeRemoteBackends` (see
[Console Data Flow](../workflows/console-data-flow.md)).

## Per-router panel (`backend-pane.ts`)

Each backend tab renders exactly one `BackendPane`. `app.html` materialises the
active index as a one-element `@for` array (`@for (ai of [activeIndex()])`)
containing an explicit `@if (ai !== null)` guard — the template comments record
both reasons: a nested `@if` inside the backends loop created the pane twice on
every tab switch, and `@if` tests JS truthiness, so index `0` must be compared
against `null` rather than relied on as truthy.

The header (`.bp-topbar`) shows name, API URL, engine version and the
`liveStat()` projection of the shared connection snapshot (active count, up/down
bytes), plus group and node counts; the `⚙ 后端配置` form edits name / api / key
with `linkedSignal` fields and persists through `BackendsService.saveAsync`
(names and URLs sync to the 99 service, keys stay local). 401 and load errors
render as separate banners.

The seven sub-tabs (`PaneTab`) and what actually renders them:

| `PaneTab` | Label | Child component |
|---|---|---|
| `overview` | 概览 | `overview.ts` |
| `groups` | 分组与节点 | inline in `backend-pane.html` (group cards, `select`, `testAll` through `util.runPool` at concurrency 6) |
| `connections` | 连接 | `connections.ts` |
| `flow` | 流向 | `flow-anim.ts` |
| `logs` | 日志 | `logs-pane.ts` |
| `rules` | 规则 | `rule-simulator.ts` + `rule-order.ts`, plus a collapsed `GET /rules` runtime cross-check |
| `config` | 配置 | `config-pane.ts` |

`setTab()` sets the signal, emits `tabChange` and calls the private
`enterTab()`, which now does exactly one thing: if the tab is `rules` and the
runtime rule table is still empty, lazy-load it via `GET /rules`. Every other
sub-tab owns its own lifecycle, because the content area is a `@switch` — a
component is mounted on tab entry and destroyed on tab leave:

- `logs-pane.ts` owns the log WebSocket. It opens the `clash_api` `/logs`
  stream (`?token=` query auth, the only form sing-box accepts), keeps a rolling
  buffer of the last 300 lines, auto-scrolls only while the user is pinned to the
  bottom, and closes the socket in `ngOnDestroy` — switching tab or backend
  destroys the component. `refreshAll()` on the header also re-fetches the rule
  table when the rules tab is open.
- `overview`, `connections`, `flow` and `config` acquire their own data on mount
  and clean up on destroy.
- The pending-save bar, the ③④⑤ edit dialogs, `SaveProgressDialog` and
  `SshCredDialog` are all mounted at the panel root (fixed overlays outside the
  `@switch`), so they survive sub-tab switches.

### The cross-tab pending-save bar

`ConfigDraftService` holds one global draft (with the backend it belongs to
recorded in `backend`). When `draft.dirty()` is true, the panel shows the
pending bar with 保存并重启 / 取消. `saveDraft()` runs `validateDoc(doc)` first;
issues become a `danger` confirm with the first eight listed, otherwise a plain
confirm. `runSave()` then drives `SaveProgressDialog`: it opens in `running`
state while `advanceSaveSteps()` walks four estimated waits, because the backend
`apply` is a single blocking SSH call that only reports at the end. Outcomes:

- `needCreds` → the dialog switches state and `openCredsForSave()` opens
  `SshCredDialog`; `onCredSaved()` clears the flag and re-runs `runSave()`
  without asking again;
- a failure string is mapped by `classifySaveError()` (in `save-progress.ts`) to
  a title, a step index, an actionable hint and a footer that only claims a
  rollback when one actually happened (`isNetworkErr` is reported as
  "outcome unknown");
- success closes the draft and shows the byte size and whether the server
  reported `changed`.

```mermaid
flowchart TD
    DIRTY["ConfigDraftService.dirty is true"] --> BAR["backend-pane pending bar, visible on every sub-tab"]
    BAR --> CONFIRM["saveDraft: validateDoc issues become a danger confirm"]
    CONFIRM --> RUN["runSave: SaveProgressDialog in running state"]
    RUN --> SAVE["ConfigDraftService.save"]
    SAVE --> CRED{"SSH credential stored on the 99 host"}
    CRED -->|no| NEED["needCreds: SshCredDialog opens, save auto-retries after it is saved"]
    CRED -->|yes| SER["serializeConfig against originalText, then router.apply with expectSha"]
    SER --> OK{"apply succeeded"}
    OK -->|yes| REREAD["clear draft, re-read base with 3 retries, degrade to warn"]
    OK -->|no| FAIL["classifySaveError maps the text to a step and a hint"]
```

*The staged draft → save pipeline; the server side of apply is in
[Router Config Apply Flow](../workflows/router-config-apply.md).*

The 配置 sub-page (`config-pane.ts`) has a different, textual staging chain
(gate → reload → edit → `pending` banner + `lineDiff` → `check` → `apply` with
`expectSha`, 409/STALE meaning someone else changed the config). That pipeline is
only summarised here — see
[Router Config Apply Flow](../workflows/router-config-apply.md).

## Fleet-wide tabs

These four tabs are mounted directly by `app.html`; each is a full page with its
own internal navigation and its own deep-dive page or concept:

- **🧩 规则编辑** (`rule-editor.ts`) — edits the NAS rule buckets, not the router.
  The file tree is the live `GET /rule-set/index` listing (only buckets with a
  `.json` source), bucket names must match `/^(rs-[a-z0-9-]+|bard-domains)$/`,
  and Monaco edits JSON with strict diagnostics (`allowComments: false`).
  发布 posts to `/publish`; server-side compile and the routers' pull cycle are
  described in [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) and
  [Publishing a Rule Bucket](../workflows/publish-rule-bucket.md). Cross-bucket
  search, duplicate checking and GeoIP refresh are server-backed and mirrored
  client-side by `rule-editor-model.ts`.
- **⇄ 共享编辑** (`shared-panel.ts`) — three sections: ① shared node pool,
  ② shared rule pool, ③ subscription authoring. Pool state is server-side
  (`SharedPoolService` + `PoolApiService` → `/pool`); the batch rule apply /
  detach orchestration lives in `rule-apply-batch.service.ts`; the subscription
  section uses `SubscribeService` and `shared-subscribe-model.ts`. VPS status
  chips emit `openVps`, which the shell turns into a focus handoff.
- **🛰 远程 VPS** (`vps-pane.ts` + `vps-model.ts`) — ledger, probe, deploy,
  inbound/endpoint editors, per-host version management, auto-update, embedded
  SSH terminal; receives `focusHost` / `focusTab` / `focusSeq` from the shell and
  emits `openPool`. See [Remote VPS Management](../concepts/remote-vps.md).
- **⤓ 版本管理** (`version-pane.ts`) — two columns: router inventory
  (`/router/versions`) and the version library (cache on the 99 host plus
  upstream releases). Deploy is orchestrated by the 99 service; the page only
  shows state and logs.

## Service layer

All 16 services are `@Injectable({ providedIn: 'root' })`, so there is exactly
one instance per tab set and cross-tab state (drafts, pool, polling) survives
panel re-creation.

| Service | Owns | Notes |
|---|---|---|
| `BackendsService` | Backend list + global key | `clashBackends` / `vaultKey` in localStorage; `keyFor(b)` = per-backend key falling back to the global key; `vaultHeaders(b?)` centralises the `X-Vault-Key` header that every 99 endpoint needs; drafts are memory-only; `syncFromServer` / `pushToServer` / `saveAsync` / `removeAsync` reconcile with `/backends` |
| `ClashService` | browser-direct `clash_api` client | REST uses `Authorization: Bearer`; WebSockets use `?token=` because sing-box only reads the query parameter (`wsUrl`, `logsUrl`); `version` / `proxies` / `connections` / `rules` / `configs` / `select` / `delay` / `kill` / `killAll` / `setMode` |
| `VaultService` | Rule-bucket I/O | `listBuckets` (`/rule-set/index`), `searchBuckets`, `findDuplicates`, `createBucket` / `renameBucket` / `deleteBucket`, `fetch`, `head`, `publish` (`/publish` with `X-Vault-Key`), `refreshGeoIP`; `validate()` is the front-end pre-check mirroring the server's key whitelist |
| `RouterService` | `/router/*` client | `X-Vault-Key` = `keyFor(backend)` (server accepts `VAULT_KEY` or the router's clash secret); `config`, `apiStatus`, `check`, `apply(config, expectSha)`, `restart`, `writeConfig`, `simulateRules`, `clients`, `dnsStatus` / `dnsTakeover` / `dnsRelease`, `credentials` / `setCredentials` / `deleteCredentials`, `clientIcons` / `saveClientIcons` |
| `ConfigDraftService` | flow-page config draft | `load` → `originalText` / `originalSha` / `baseDoc`; `stage(doc)`; `cancel()`; `save()` = SSH credential pre-check → `serializeConfig` → `apply(expectSha)` → re-read base (3 retries, then a warn instead of a false "save failed"); `CRED_ERR` regex shared with the config-page gate |
| `LiveStatService` | sole `/connections` poller | See below |
| `ShareHealthService` | `/share/health` + storage config | 30 s probe of the file channel and public URL, `configGet` / `configSave` / `probeWith` / `importToLocal`, plus public-rules `preview` / `apply`; skips the tick while `document.hidden` |
| `SharedPoolService` | cross-backend node/rule pool | storage-agnostic via `PoolRemoteTransport`; `PoolApiService` attaches `/pool` (SQLite) and legacy localStorage migrates on first fetch; `nodeFingerprint` (re-exported from `shared-pool-model`) is a tag-stripped stable identity |
| `PoolApiService` | `/pool` transport | Implements `PoolRemoteTransport` for `SharedPoolService` |
| `RuleApplyBatchService` | batch rule apply / detach | Walks per-router: read config → apply refs → `sing-box check` → apply; skips already-identical routers; one failure does not stop the rest |
| `VersionService` | `/router/versions/*` | cached packages, upstream releases, download, per-router deploy |
| `VpsService` | `/vps/*` | ledger CRUD, probe / preview / deploy, clients, inbound editors, version management, auto-update |
| `SshService` | `/ssh/*` | targets / open / input / resize / close; terminal output rides SSE so the login cookie is sent |
| `SubscribeService` | `/subscribe/*` | list, content, save, delete for authored subscriptions |
| `ConfirmService` | confirm state machine | `ask(...) → Promise<boolean>`, queue-serialised |
| `ToastService` | toast state machine | `show` / `ok` / `error`, auto-dismiss stack |

### `LiveStatService`: one poller, many consumers

`subscribe(backend, intervalMs?)` returns an unsubscribe function and registers a
consumer; all consumers share one chain whose interval is the **minimum** across
subscribers (`DEFAULT_MS` 2000; the connections page and the panel header use the
default, `flow-anim` passes `1500`). Each snapshot carries `api` and `at`, so
consumers filter by backend and de-duplicate by timestamp. `tick()` skips the
fetch while `document.hidden` (a `visibilitychange` listener catches up on
return) and while a previous fetch is still in flight, but always re-schedules.
The last unsubscribe clears `snap`. `refresh()` forces one immediate sample for
the "刷新" buttons.

Consumers: `backend-pane` (header counts), `connections.ts` (feeds
`ConnTracker.apply`), `flow-anim.ts` (1.5 s activity). Connection diffing details
(rate/idle/closed rows, `CLOSED_LIMIT` 500, regex search) belong to
[Console Data Flow](../workflows/console-data-flow.md).

## Pure-function modules

Nothing below imports Angular or holds component state. Two of them are barrels
over responsibility-split parts:

- **`config-ops.ts`** — barrel re-exporting `config-core`, `config-tun`,
  `config-tag-normalize`, `config-regroup`, `config-pool-ops`. Together they are
  the structured editor for the whole `config.json`: `parseConfig` /
  `serializeConfig`, `outbounds` / `endpoints` / `routeRules` / `ruleSetDefs` /
  `nodes` / `groups`, `addNode` / `updateNode` / `deleteNode` with `deleteImpact`,
  `addGroup`, `addRuleSet` + `addRuleSetRef(s)` with `previewRuleSetRef` /
  `ruleInsertPoint`, `moveRule`, `applyGroupRefs` / `detachGroupRefs`,
  `applyRegroupRows` (the 拆解与合并 engine), `pruneOrphanGroups` /
  `pruneRuleSetDefs`, `retagRuleSetDefs`, `normalizeOutboundTags`, TUN helpers
  (`tunInbounds`, `tunExcludeAddresses`, `applyTunExcludes`,
  `normalizeAddressPrefixes`), and `validateDoc` — a front-end pre-check whose
  authority remains `sing-box check` on the router.
- **`flow-model.ts`** — barrel re-exporting `flow-types`, `flow-static`,
  `flow-graph`, `flow-layout` (the six-column band model and its layout/activity
  stepping).
- **`connections-model.ts`** — `ConnTracker.apply` (adjacent-snapshot diff into
  rate / idle / closed rows, `CLOSED_LIMIT` 500), search-as-regex, sort, filter,
  grouping and column definitions.
- **`rule-model.ts`** — read-only summaries of `route.rule_set` and
  `route.rules` plus regrouping plans.
- **`rule-editor-model.ts`** — rule-editor tab state: multi-tab open/close/rename
  ordering, in-browser `searchBucketText` merged with unsaved drafts, highlight
  segmentation, duplicate-report shaping.
- **`group-board-model.ts`** — `readBoard` / `moveMember` for the drag board
  (never mutates its input; clones first).
- **`group-form.ts`** — shared group dialog constants and member candidates.
- **`group-default.ts`** — `setGroupDefault`: writes a selector's `default` as a
  pure text transform, behind the restart-free `/router/config/write` channel.
- **`dns-inbound.ts`** — `addDnsInbound` / `takeoverBlock`: pre-flight for DNS
  takeover, returning a plan or the reason it must not proceed.
- **`node-form.ts`** — flat node form; `buildNode` validates per protocol and
  returns `ok` / `error`, `formFromNode` flattens an existing outbound.
- **`share-link.ts`** — `parseShareLinks`: ss / vmess / vless / trojan /
  hysteria2 / socks URIs (batch, base64 tolerant) to outbound objects.
- **`line-diff.ts`** — LCS row diff for the staged-change preview: the DP matrix
  is abandoned above 4,000,000 cells (empty detail and zeroed counts rather than
  freezing the UI), otherwise at most 60 detail lines are returned with full
  add/del counts.
- **`backends-model.ts`** — `mergeRemoteBackends` / `toRemoteBackends` for the
  server-synced backend list (keys stripped, drafts preserved).
- **`shared-pool-model.ts`**, **`shared-subscribe-model.ts`**,
  **`subscribe-graph-model.ts`**, **`subscribe-compose-model.ts`**,
  **`vps-model.ts`** — pool identity/import/grouping, subscription name rules and
  template composition, the subscription canvas, and the VPS ledger/policy model.
- **`util.ts`** — convergence point for the shared helpers: `fmtBytes` (single
  B/K/M/G scheme), `fmtRate` / `fmtMib` / `mibToBytes`, `latClass` / `latText`,
  `ageText` / `ageClass`, `clockText`, `errMsg`, `isNetworkErr`, the safe
  `storage*` wrappers, `copyText`, and `runPool` (fixed-concurrency worker pool,
  concurrency 6 for 全部测速).
- **`models.ts`** — the wire types plus the load-bearing constants below.

**Convention for new features:** extend these modules (or add a new pure module)
instead of a private copy inside a component; anything two components need is
also reachable by the ops tests. `area-chart.ts` and `monaco-editor.ts` are the
only Angular components that live in otherwise "shared" territory.

### The `serializeConfig` formatting invariant

Every structured edit funnels through one function in `config-core.ts`:

```ts
/** 探测原文缩进宽度（取第二行前导空格），默认 2 */
function detectIndent(raw: string): number {
  const line = raw.split(/\r?\n/)[1] ?? '';
  const m = line.match(/^( +)/);
  return m ? m[1].length : 2;
}

/** 序列化回文本：沿用 like 的缩进/行尾/末尾换行，保持最小 diff */
export function serializeConfig(doc: ConfigDoc, like: string): string {
  const crlf = like.includes('\r\n');
  const indent = detectIndent(like);
  let out = JSON.stringify(doc.root, null, indent);
  if (crlf) out = out.replace(/\n/g, '\r\n');
  return out + (like.endsWith('\n') ? (crlf ? '\r\n' : '\n') : '');
}
```

`serializeConfig(doc, originalText)` re-serialises the edited document using the
**original file's indentation width, CRLF/LF line endings and trailing newline**.
That is the invariant that makes structured edits reviewable: a dialog that adds
one group member produces a diff containing exactly that change instead of
re-formatting the whole file. It is the single serialization path for both
staging chains (`ConfigPane` review text and `ConfigDraftService.save`), and the
residual diff noise is limited to hand-tightened lines being normalised.

## Load-bearing constants

`models.ts` keeps three values that are duplicated across a process boundary;
change them in one place, never inline:

```ts
/** 管理台版本号（页脚展示；语义化版本，发版时手工更新） */
export const CONSOLE_VERSION = '0.1.0';

/** 页面允许的来源（与两台路由 clash_api 的 CORS 白名单对应） */
export const PAGE_ORIGINS = ['http://192.168.31.99:9099', 'http://10.1.1.99:9099'];

/** zashboard 默认阈值：<400ms 绿、<800ms 黄、其余红 */
export const LAT_LOW = 400;
/** 黄→红 阈值（ms） */
export const LAT_MID = 800;
```

- `CONSOLE_VERSION` is the footer version and is bumped by hand per release.
- `PAGE_ORIGINS` is compared against `location.origin` (`originOk`), drives the
  trust banner's text, and must stay equal to the Go service's `allowOrigins` and
  the routers' clash_api CORS whitelist. The same two URLs are also repeated
  literally in the shell's footer markup — consider them one value.
- `LAT_LOW` / `LAT_MID` are the single latency threshold pair consumed by
  `util.latClass` and the flow model (`flow-types.ts`) — the zashboard tiers
  (<400 ms green, <800 ms yellow, otherwise red).

## Dialog and notification conventions

Two kinds of dialogs, with different rules.

**Config edit dialogs** (`rule-set-dialog`, `group-dialog`,
`rule-set-create-dialog`, `group-create-dialog`, `node-create-dialog`,
`rule-regroup-dialog`) never write back themselves. They take a base `ConfigDoc`,
clone, apply pure-function edits, and emit a **new document** through `docChange`.
The host decides the chain: the flow page (③④⑤ column "＋" buttons and edit cards)
calls `ConfigDraftService.stage`, the config page calls its own `stageDoc()`
serialisation path. `node-create-dialog` is shared verbatim by both, with three
entry modes (`form`, `links`, `pool`), backed by `node-form.ts`, `share-link.ts`
and the shared pool. `rule-set-create-dialog` writes definition **and** reference
in one step (`addRuleSet` + `addRuleSetRefs`) but never creates NAS bucket files
— it only looks them up via `/rule-set/index` and points the user at the rule
editor.

**Settings / credential / batch dialogs** (`share-config.ts` behind the top-bar
gear, `ssh-cred-dialog.ts` on a missing save credential,
`rule-apply-batch-dialog.ts` over `RuleApplyBatchService`) are the exception:
they own a narrow write of their own through one service
(`ShareHealthService.configSave`, `RouterService.setCredentials`,
`RuleApplyBatchService`) and report back with an output such as `changed` /
`saved`. `save-progress.ts` is purely presentational — it renders
`backend-pane`'s save state, and `classifySaveError()` lives beside it so error
classification stays a pure function.

**Global interaction** replaces the natives:

- `ConfirmService.ask({title, body, details, okText, cancelText, danger}) →
  Promise<boolean>` keeps the `confirm()` call shape but queues concurrent
  requests and settles each promise independently. The reason it exists:
  browsers let users "block this page from creating more dialogs", after which
  native `confirm()` silently returns `false` — dangerous for destructive
  operations. `ConfirmDialog` renders it on a native `<dialog>` with
  `showModal()`, ESC and backdrop-click cancel, and danger prompts focus the
  cancel button.
- `ToastService.show/ok/error` replaces `alert()` with a non-blocking
  bottom-right stack (click to dismiss, auto-dismiss at 4 s, `error` at 6.5 s).

Both are mounted once at the end of `app.html` and driven only by their services.

## Build, deployment and Monaco

- Build command: `npx ng build --base-href=/edit/` (`scripts/deploy_console.sh`
  step 1, after `npm ci` if `node_modules` is missing). Production sets
  `outputHashing: "all"`, so the output is a set of hashed files
  (`main-<HASH>.js` …), with budgets 900 kB warning / 1.5 MB error for the
  initial bundle and 4 kB / 8 kB for component styles.
- Because the artefacts are hashed, `deploy_console.sh` replaces the whole remote
  page directory: the remote script backs the old directory up to
  `edit.bak-<ts>`, wipes it, extracts the new tarball and re-applies permissions.
  Overwriting only `index.html` would break hashed asset references.
- Monaco is vendored, not bundled: step 2 runs `npm pack monaco-editor@0.57.0`
  (cached under `/tmp/monaco-pack` and `/tmp/monaco-vendor-0.57.0`) and unpacks
  `package/min/vs`. Step 3 compares the remote
  `/usr/local/share/vault-edit/static/monaco/VERSION` and uploads `vs` only when
  it differs. `monaco-editor.ts` loads `/static/monaco/vs/loader.js` at runtime,
  configures `paths: { vs: '/static/monaco/vs' }`, requires
  `vs/editor/editor.main`, and turns on strict JSON diagnostics
  (`allowComments: false`) — fully offline, no CDN and no npm Monaco in the
  bundle.
- Post-deploy checks (step 6): `/health` 200, `/login` 200, unauthenticated
  `/edit/` 302, `/publish` without a key 401. With `VAULT_KEY` set it also checks
  `/edit/` 200, `/static/monaco/vs/loader.js` 200, `/rule-set/rs-tg.json` 200 and
  the `main-<HASH>.js` referenced by the served `index.html` 200; without it, the
  loader is expected to answer 302 for an unauthenticated request.
- Browser dependencies are minimal: Angular + rxjs + `@xterm/xterm` +
  `@xterm/addon-fit` (the SSH console). `@angular/router` is present in
  `package.json` but unused.
- `scripts/mock_clash.mjs` serves a fake clash_api plus the built console, for
  data-shape-heavy pages such as the connections browser when no router is
  reachable.

## Tests and acceptance

There are no component-level unit tests (`*.spec.ts` does not exist; the
schematics in `angular.json` skip tests). Instead `npm run test:ops`
(`test/run-ops-tests.mjs`) esbuild-bundles **eleven** modules to ESM —
`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, `subscribe-compose-model.ts` — and then runs the
assertion modules in `test/ops/*.mjs` (fingerprint, pool-nodes, pool-rules,
pool-override, rule-applied, group-apply, detach, format-casing, cond-merge,
string-rule-set, tun-exclude, vps-model, rule-editor-model, dns-inbound,
group-default, backends-model, flow-device, rule-defs, subscribe,
subscribe-compose). Cases that need a real-router fixture (`cond-merge`,
`string-rule-set`) are skipped when `test/ops/fixtures/router-32.json` is absent;
that fixture contains real node secrets and is never committed.

UI acceptance remains a real-browser pass after deployment (gate → read → edit →
stage → check → apply → revert), plus `scripts/mock_clash.mjs` for pages whose
value depends on realistic data shapes. See
[Verification](../testing/verification.md) for the cross-component procedure.

## Related pages

- [System Overview](overview.md) — where `web/console` sits among the three deployable units.
- [Service Modules](service-modules.md) — the Go service the console talks to.
- [Auth, Secrets & CORS](../concepts/auth-and-cors.md) — how `PAGE_ORIGINS`, `X-Vault-Key` and clash secrets gate the console's calls.
- [Console Data Flow](../workflows/console-data-flow.md) — end-to-end data paths behind the pages described here.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the server-side orchestration `/router/apply` triggers, and the config-page pipeline.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) and [Publishing a Rule Bucket](../workflows/publish-rule-bucket.md) — what the rule-editor tab writes.
- [Storage, ShareFS & Public Rules](../workflows/storage-rewire-public-rules.md) — the storage config dialog and the `/share/*` endpoints.
- [Remote VPS Management](../concepts/remote-vps.md) — behind the 🛰 tab.
- [Verification](../testing/verification.md) — test and acceptance procedures.
