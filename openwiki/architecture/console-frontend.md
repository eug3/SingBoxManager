---
type: architecture
title: Angular Console Architecture
description: How the Angular 22 management console (web/console) is structured — standalone components with signals and zoneless change detection, a five-main-tab shell (backends, rule editor, shared pool, remote VPS, version manager), the root-provided Injectable service layer, the config-ops barrel over focused pure modules, the dialog family, and the dedup conventions that keep components thin.
tags: [angular, console, frontend, signals, zoneless, standalone, architecture]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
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
  - id: openwiki-source-5b377460a58c9db5071b9a1e
    resource: repo://web/console/src/app/toast.service.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
  - id: openwiki-source-6928a9389ac2764f4acb65a2
    resource: repo://web/console/src/main.ts
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Angular Console Architecture

The console lives in `web/console/` and is one of the three independently
releasable units (see [System Overview](overview.md)). It is an Angular 22
application built with **standalone components + signals + zoneless change
detection**. `main.ts` calls `bootstrapApplication(App, appConfig)` and
`app.config.ts` provides only browser error listeners and a fetch-backed
`HttpClient`; there is **no Angular Router** — main tabs and per-backend
sub-tabs are plain signal switches (`docs/architecture.md` §3).

The code base is organised in five layers, and the layering rule is strict:

| Layer | Files | Responsibility |
|---|---|---|
| Root shell | `app.ts` / `app.html` | Top bar (storage status dot + ⚙ gear + ⏻ logout), trust-origin banner, main tabs, footer |
| Per-router panel | `backend-pane.ts` / `.html` + child components | One instance per backend tab; owns the 7 sub-tabs and their clash_api interactions |
| Full-page tabs | `rule-editor.ts`, `version-pane.ts`, `shared-panel.ts`, `vps-pane.ts` | Rule buckets, version library, shared pool, remote VPS |
| Service layer | `*.service.ts` (all `providedIn: 'root'`) | HTTP boundaries, shared polling, cross-tab state |
| Pure functions | `config-ops.ts` (a barrel over `config-core` / `config-tun` / `config-tag-normalize` / `config-regroup` / `config-pool-ops`), plus `connections-model`, `flow-*` , `subscribe-*`, `node-form`, `share-link`, `line-diff`, `group-board-model`, `rule-model`, `rule-editor-model`, `backends-model`, `dns-inbound`, `group-default`, `vps-model`, `util` | No Angular, no component state, unit-testable |
| Dialog family | `*-dialog.ts`, `confirm-dialog.ts`, `toast.ts`, `save-progress.ts`, `share-config.ts` | Edit modals that only emit new documents; global confirm/toast replacing native dialogs |

```mermaid
flowchart TD
    App["app.ts root shell: status dot, main tabs, footer"] --> BP["backend-pane.ts per-router panel"]
    App --> RE["rule-editor.ts rule editor main tab"]
    App --> VP["version-pane.ts version manager tab"]
    App --> SP["shared-panel.ts shared pool and subscribe tabs"]
    App --> VPS["vps-pane.ts remote VPS tab"]
    BP --> SUB["sub-tabs: overview, groups, connections, flow, logs, rules, config"]
    BP --> DIA["dialog family: rule-set, group, node-create, regroup, ssh-cred, save-progress"]
    BP --> SVC
    RE --> SVC
    VP --> SVC
    SP --> SVC
    VPS --> SVC
    DIA --> SVC
    SVC["service layer: backends, clash, vault, router, config-draft, live-stat, share-health, pool-api, ssh, version, vps, subscribe, shared-pool, rule-apply-batch, confirm, toast — all providedIn root"] --> PURE["pure-function modules: config-ops barrel, connections-model, flow-types, flow-static, flow-graph, flow-layout, shared-subscribe-model, subscribe-graph-model, subscribe-compose-model, line-diff, node-form, rule-model, group-default, dns-inbound, vps-model, util"]
    SVC --> NET["HTTP: clash_api REST and WebSocket, plus 99 service router publish share vps ssh pool subscribe endpoints"]
    DIA --> PURE
```

*Layer map of the console: components depend on root services, services own the HTTP
boundaries, and all structured-logic lives in pure-function modules.*

## Root shell (`app.ts`)

`App` is the fixed 100dvh shell; scrolling only happens inside panels. It owns:

- **Main tab state** in the `active` signal: `'b<n>'` selects the n-th backend
  panel, `'edit'` the rule editor, `'pool'` the shared-pool panel, `'vps'` the
  remote-VPS panel, `'ver'` the sing-box version manager. The
  `activeIndex` computed parses `/^b(\d+)$/` and clamps to the backend list, so
  a removed backend falls back cleanly (first backend, or `edit` when none);
  an `effect` re-applies that clamp if a remote sync shortens the list.
- **Per-backend sub-tab memory**: the private `panes` signal maps backend →
  `PaneTab` (keyed by `backend.api`, drafts by index); `BackendPane` receives it
  as `initialTab` and reports changes back via the `tabChange` output, so
  switching away and back does not reset to the overview page.
- **Cross-tab focus handoff**: the shared pool's VPS status chips call
  `openVpsHost({host, tab})`, which switches to `'vps'` with a focus host + tab +
  sequence number; the VPS pane's `openPool` output sends the user back via
  `openSharedPool()` (switching to `'pool'`).
- **Storage status dot**: `ShareHealthService.start()` runs a `/share/health`
  probe every 30 s; the dot summarises file-channel (SMB/SFTP/local) plus
  public-URL health, clicking it re-probes immediately, and the ⚙ gear opens
  `ShareConfigDialog` (re-probe on `changed` close). The ⏻ button logs out
  (`location.href = '/logout'`).
- **Origin trust banner**: `originOk` compares `location.origin` against
  `PAGE_ORIGINS` from `models.ts`; on mismatch the shell shows a banner telling
  the user to enter through a whitelisted origin, because the routers'
  clash_api CORS whitelist will block the requests anyway (see
  [Auth and CORS](../concepts/auth-and-cors.md)).
- **Footer**: console version (`CONSOLE_VERSION`) plus the sing-box version,
  probed via `ClashService.version()` for the first valid backend whenever the
  backend list changes (de-duplicated by `api|key`).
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
`@if` created the pane twice on every tab switch. The component header carries engine version, active-connection
count and traffic from the shared live snapshot, 401 / load-error banners, and
the ⚙ backend config form (`linkedSignal` fields for name/api/key).

The seven sub-tabs (`PaneTab`) are:
概览 overview · 分组与节点 groups · 连接 connections · 流向 flow ·
日志 logs · 规则 rules · 配置 config. `backend-pane.html` switches over `tab()`
and renders one child component per sub-tab; `setTab()` updates the signal,
emits `tabChange` to the shell, and calls `enterTab`.

Tab-scoped behaviour is deliberately split between the panel and its children:

- **`enterTab` on the panel** only lazy-loads the runtime `GET /rules` table on
  the first entry to the rules sub-tab (rendered as a collapsed cross-check
  region under the rule-order table).
- **overview / groups / connections / flow / logs / config** acquire their own
  data on mount and clean up on destroy. Notably the **log WebSocket belongs to
  `LogsPane`**, not to `BackendPane`: it is opened (`ClashService.logsUrl`,
  `?token=` query auth because sing-box accepts nothing else) when the child is
  mounted on the logs tab and closed in `ngOnDestroy` when the tab is left or
  the pane destroyed. The child keeps the last 300 lines and auto-scrolls only
  while the user is pinned to the bottom. Connections and flow subscribe to
  `LiveStatService` themselves; config runs its own read/gate pipeline.

The pane also hosts the **global pending-save bar**: edits made by the flow-page
dialogs are staged in `ConfigDraftService` and stay visible across sub-tabs
until「保存并重启」. `saveDraft()` runs `validateDoc` behind a danger confirm,
then `runSave()` drives the `SaveProgressDialog` (estimated step timing via
`advanceSaveSteps` over one blocking apply call, failure classified by
`classifySaveError` onto the failing step with an actionable hint). A
missing-credential outcome flips to `needCreds`, opens `SshCredDialog`, and
`onCredSaved()` auto-retries the save without a second confirm.

## Service layer (Injectable, all `providedIn: 'root'`)

| Service | Owns | Notes |
|---|---|---|
| `BackendsService` | Backend list + global key | localStorage keys `clashBackends` / `vaultKey`; dual persistence with the server's `/backends` (names/APIs only); draft backends are memory-only; `keyFor(b)` = per-backend key, falling back to the global key; `vaultHeaders()` builds the shared `X-Vault-Key` header |
| `ClashService` | clash_api client | Browser connects to the router's 9090 directly; REST uses `Authorization: Bearer`, WebSockets use `?token=` because sing-box only reads the query parameter |
| `VaultService` | Rule-bucket I/O | `GET /rule-set/index`, `GET /rule-set/search`, `GET/POST /rule-set/duplicates`, fetch `.json`, HEAD `.srs`, create/rename/delete, `POST /publish` with `X-Vault-Key`; `validate()` is the front-end pre-check mirroring the server's four-key whitelist |
| `RouterService` | `/router/*` client | `X-Vault-Key` header carries `keyFor(backend)`; `apply(config, expectSha)` optimistic-lock write; `writeConfig()` for the no-restart `/router/config/write`; `check()` (sing-box check); credentials/clients/client-icons; DNS takeover via `dnsStatus/dnsTakeover/dnsRelease` |
| `ConfigDraftService` | Flow-page config draft | `load` → `originalText/originalSha/baseDoc`; `stage(doc)`; `save` = credential pre-check → `serializeConfig` → `apply(expectSha)` → re-read base (3 retries degrade to a warn, never a false "save failed") |
| `LiveStatService` | Sole `/connections` poller | see below |
| `ShareHealthService` | `/share/health` + storage config client | 30 s periodic probe, `configGet/configSave/probeWith/importToLocal`, and the `/public/rules/preview|apply` public-rules rewrite used by the storage dialog |
| `SharedPoolService` | Cross-backend node/rule pool | `PoolRemoteTransport` abstraction; with `PoolApiService` attached it persists to the server's `/pool` (SQLite), migrating legacy localStorage on first fetch (deliberately DI-free in its constructor for Node tests); `nodeFingerprint` = tag-stripped stable JSON |
| `PoolApiService` | `/pool` transport | Implements `PoolRemoteTransport` for `SharedPoolService` with `X-Vault-Key` |
| `VersionService` | `/router/versions/*` client | cached packages, upstream releases (mirrors), download, per-router deploy |
| `VpsService` | `/vps/*` client | ledger CRUD, preview/probe/deploy, client/clients/sync, inbound upsert/delete, version probe/upgrade/rollback/logs/progress, autoupdate config/policy/run |
| `SshService` | `/ssh/*` client | targets/open/input/resize/close; output via EventSource (SSE carries the login cookie) |
| `SubscribeService` | `/subscribe/*` client | list/content/save/remove of composed client subscriptions (same-origin, no vault header); `shared-panel.ts` composes them via the `subscribe-*` pure models and `SubscribeGraph` |
| `RuleApplyBatchService` | Shared-rule batch orchestration | plans/detaches across all routers with a same-named outbound, maintaining `route.rule_set` defs; each router independently goes check → apply with rollback; a failure does not block the others |
| `ConfirmService` | Confirm dialog state machine | `ask({...}) → Promise<boolean>`, queue-serialised |
| `ToastService` | Toast state machine | `show/ok/error`, auto-dismiss stack |

### LiveStatService: one poller, many consumers

Before this service existed, the header statistics only refreshed while the
connections page was open, and per-page pollers duplicated requests. Now:

- `subscribe(backend, ms?)` registers a consumer; consumers on the same backend
  share one polling chain whose interval is the **minimum** across subscribers
  (header bar 2 s default, connections page 2 s default, flow page 1.5 s via
  `SAMPLE_MS`).
- Each snapshot carries `api` (which backend) and `at` (sample timestamp);
  consumers filter by `api` and de-duplicate by `at`, so signal replay cannot
  double-process a sample.
- The last unsubscribe stops the timer and clears `snap`; while
  `document.hidden` the fetch is skipped and a `visibilitychange` listener
  catches up immediately on return. An `epoch`/`busy` guard drops in-flight
  responses after a subscribe change and skips overlapping ticks.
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

- **`config-ops.ts` is now a barrel.** It contains only five `export *`
  statements re-exporting `config-core.ts`, `config-tun.ts`,
  `config-tag-normalize.ts`, `config-regroup.ts`, and `config-pool-ops.ts`. All
  callers (config-pane, backend-pane, dialogs, rule-editor, shared-pool,
  rule-apply-batch, ops tests) import from the barrel, so the split did not
  change the public API.
- **`config-core.ts`** owns the base document model and the whole sing-box
  `config.json` core: `parseConfig`/`serializeConfig`, `ConfigDoc`/`AnyObj`,
  and the `outbounds`/`endpoints`/`routeRules`/`routeRuleSets` accessors plus
  `nodes`/`groups`/`findNode`. It also owns node add/update/delete with
  `deleteImpact` analysis, `addGroup`, `addRuleSet` + `addRuleSetRef(s)` with
  `previewRuleSetRef`/`ruleInsertPoint` (domain rules before IP buckets, new
  refs before the final fallback rule), `moveRule`, `pruneOrphanGroups` (keeps
  at least one group), and `validateDoc` (front-end pre-check; the authoritative
  gate remains `sing-box check` on the router). All write functions mutate the
  passed `ConfigDoc`, so callers clone first.
- **`config-tun.ts`** — `tunInbounds`, `tunExcludeAddresses`,
  `normalizeAddressPrefixes`, `applyTunExcludes`, and `TUN_EXCLUDE_PRESETS` for
  private-network exclusion.
- **`config-tag-normalize.ts`** — `normalizeOutboundTags` / `tagCasing`:
  selector/urltest and built-in outbounds go **uppercase**, server nodes and
  endpoints go **lowercase**, with full reference rewriting (group members,
  `default`, all `detour` layers, `route.rules[].outbound`, `route.final`) and
  collision merging; `route.rule_set[].tag` (NAS file names) are never touched.
- **`config-regroup.ts`** — `ruleSetGroups` / `condRuleRows` / `mergeCondData`
  / `applyRegroupRows`: the 拆解与合并 regroup engine for rule_set refs and
  pure condition rules.
- **`config-pool-ops.ts`** — `groupRuleRefs` / `applyGroupRefs` /
  `detachGroupRefs` and rule-set definition maintenance for the shared rule
  pool, used by the batch-apply service.
- **`connections-model.ts`** — `ConnTracker.apply` diffs adjacent snapshots
  into rate/idle/closed rows (closed connections kept up to `CLOSED_LIMIT`
  500), plus regex search (space-separated AND terms, field OR, invalid regex
  degrades to literal), sort/group/column definitions.
- **`flow-*` modules** — `flow-model.ts` is a barrel over `flow-types`,
  `flow-static`, `flow-graph`, `flow-layout`. It implements the six-column flow
  engine (`FLOW_COLS` pc → router → rule → group → node → cloud): `buildStatic`
  parses config into tiles/groups/node rows, `buildFlow` merges live
  connections, and layout/activity (`buildLayout`, `stepActivity`,
  `markActive`) are separate pure functions.
- **`subscribe-*` modules** — `shared-subscribe-model.ts` (apply a pool
  selection to a client template, name validation, default template),
  `subscribe-graph-model.ts` (vertical device → rule → node graph logic), and
  `subscribe-compose-model.ts` (`composeSubscribeConfig`, `validateSubscribeConfig`
  to build a client config from selected nodes/groups/rules).
- **`group-board-model.ts`** — `readBoard` / `moveMember` for the drag board;
  never mutates the input doc, clones via `structuredClone` first.
- **`rule-model.ts`** — `readRuleModel` / `filterRouteRules`: read-only
  summaries of `route.rule_set` and `route.rules` (restart semantics: remote
  bucket content changes are restart-free, structural rule edits are not).
- **`rule-editor-model.ts`** — rule-editor tab state: multi-tab open/close/
  rename ordering, in-browser `searchBucketText` (mirrors the server's
  line/col semantics) merged with unsaved drafts, highlight segmentation,
  duplicate-report types and `removeRuleEntryFromJson` consumed from
  `/rule-set/duplicates`.
- **`node-form.ts`** — flat form model; `buildNode` validates per protocol and
  assembles the outbound object, returning `ok/error`; `formFromNode` flattens
  an existing outbound back into the form.
- **`share-link.ts`** — `parseShareLinks`: ss/vmess/vless/trojan/hysteria2/socks
  URIs (batch, base64 URL-safe tolerant) → outbound objects.
- **`group-default.ts`** — `setGroupDefault(configText, group, member)`: writes
  the selector's `default` field as a pure text transform (key order
  preserved) — the "设置为默认" action behind `/router/config/write`.
- **`dns-inbound.ts`** — `addDnsInbound(configText)`: pre-flight for DNS
  takeover; detects whether sing-box already serves DNS on 127.0.0.1:5335
  (`direct`/`udp` inbound) and produces the inbound-add plan or the reason it
  must not proceed (e.g. dns section without upstream would loop).
- **`backends-model.ts`** — `mergeRemoteBackends` / `toRemoteBackends` /
  `normalizeBackendApi` for the server-synced backend list (keys stripped,
  drafts preserved).
- **`vps-model.ts`** — planning/deploy/version/auto-update helpers for the VPS
  pane (also bundled for Node ops tests).
- **`line-diff.ts`** — LCS row diff for the staged-changes preview: caps the DP
  matrix at 4,000,000 cells (beyond that, detail lines are dropped rather than
  freezing the UI), returns at most 60 detail lines but full add/del counts.

### The `serializeConfig` invariant

Every structured edit funnels through one function, now defined in
`config-core.ts` and re-exported by `config-ops.ts`:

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
of re-formatting the whole file. Both staging paths use it —
`ConfigPane.stageDoc` and `ConfigDraftService.save` — and the residual diff
noise is limited to hand-tightened lines being normalised.

## Dialog family

Two kinds of dialogs exist, and they follow different rules.

**Edit/create dialogs** (rule-set ③, group ④, node-create ⑤, rule-set-create,
group-create, rule-regroup, save-progress) never write back themselves. They
take a base `ConfigDoc` input, clone, apply pure-function edits, and emit a
**new document** through `docChange` (rule-set-create may read
`/rule-set/index` to pick existing bucket tags, but the write path is still the
host's staging chain). The host decides the staging chain:

- flow page (③④⑤ column「＋」buttons and edit cards) → `ConfigDraftService.stage`
  → the cross-tab pending bar →「保存并重启」;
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
  Both are mounted once in `app.html` (`<app-confirm-dialog />` and
  `<app-toast />`) and driven only by their services.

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
nodes table + create dialog, group board, rule ordering, **TUN private-network
exclusion panel** (`tun-exclude-panel.ts` — accumulate checks locally, one
「应用到暂存」, never per-click emits because each emit would flip the page into
review view), **DNS takeover panel** (status → pre-flight via
`dns-inbound.ts`; if the missing dns-in inbound can be added safely it does
check/backup/restart first, then flips dnsmasq upstream to `127.0.0.1#5335`
with automatic rollback if resolution dies), raw JSON (Monaco), embedded SSH
terminal (`SshConsole` with a fixed target), and credentials.

Key semantics to preserve when changing this page:

- `pending` is purely `raw !== original`; every structured panel bases its edits
  on the document parsed from the current `raw` text (stable across staging)
  and hands a fresh `ConfigDoc` to `stageDoc`, which serialises it against
  `original` so repeated drags never drift into a full reformat.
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
  matches the new default. Restart would be downtime for a field that only
  matters at next boot.

## Rule editor main tab

The 🧩 规则编辑 tab (`rule-editor.ts`) edits the NAS rule buckets, not the
router: the file tree is the live `/rule-set/index` listing (only buckets with
a `.json` source are shown via `hasJsonSource`; `.srs`-only compile artifacts
are hidden), names must match `^(rs-[a-z0-9-]+|bard-domains)$`, and Monaco
(language json, strict diagnostics, no comments) is the editor. Publishing
posts to `/publish`; the server validates, compiles `.srs`, writes both files
back to the bucket, and the routers pull the remote rule-set on their ~60 s
cycle with zero restart. The bucket switch confirms discarding unpublished
edits; create/rename/delete confirm through the same confirm dialog. Cross-bucket
tooling is server-backed: `GET /rule-set/search` (case/regex options, line/col
matches per file) and `/rule-set/duplicates` (exact + covered-by-wider reports,
with unsaved editor drafts POSTed for live checking) — both are mirrored
client-side by `rule-editor-model.ts` for draft-highlighting.

## The three fleet-wide tabs

- **⤓ 版本管理** (`version-pane.ts` + `VersionService`): two columns — routers
  (arch/libc/version/disk/backup from `/router/versions`) and the version
  library (cached packages + upstream releases). Deploy = upload → verify →
  gzip backup → atomic replace → check → restart → health, auto-rollback on
  failure; download and delete are single-click toggles on the release rows.
- **⇄ 共享编辑** (`shared-panel.ts`): the shared pool as a full page. ① Shared
  nodes — drag a node from any router's tree into the pool; drag a pool entry
  back onto a **same-named node row** to overwrite that router's config (near-
  same server/port nodes ask first; never creates nodes). ② Shared rules —
  drag a **group name** (with its whole rule_set set) into the pool, then
  「套用到本路由」 unifies only rule_set refs (outbounds/inner nodes stay
  per-router), with a preview/batch per-router apply orchestrated by
  `RuleApplyBatchService`. ③ Subscription authoring — compose client configs
  from selected pool nodes/groups/rules with the `subscribe-*` models, preview
  the vertical graph, and save/remove via `SubscribeService`. Pool state lives
  server-side via `PoolApiService` → `/pool`.
- **🛰 远程 VPS** (`vps-pane.ts` + `vps-model.ts`): ledger form → probe →
  preview (dry-run script) → deploy masque server → auto-write the generated
  masque-client endpoint into the shared pool; plus inbound/endpoint editors,
  per-host version management with live progress (`/vps/version/progress`,
  real bytes + `STAGE=` markers), auto-update policy, update logs, and an
  embedded SSH terminal. Status chips jump back to the pool via the `openPool`
  output, which the shell handles with `openSharedPool()`.

## Build & deployment facts

- Build command is `npx ng build --base-href=/edit/` (deploy script step 1);
  production config sets `outputHashing: "all"`, so the output is a set of
  hashed files (`main-<HASH>.js` …). The deploy replaces the whole remote
  directory (backup → wipe → extract) because overwriting only `index.html`
  would break hashed asset references.
- The deploy ships the page to `/usr/local/share/vault-edit/edit/` on the admin
  host and vendors Monaco **0.57.0** from `npm pack` `min/vs` into
  `/usr/local/share/vault-edit/static/monaco/vs` (skipped when the remote
  `VERSION` file already matches). `monaco-editor.ts` loads the AMD loader from
  `/static/monaco/vs/loader.js` at runtime — fully offline, no npm monaco and
  no CDN. Post-deploy checks: `/health` 200, `/login` 200, unauthenticated
  `/edit/` 302, `/publish` without key 401, and (when `VAULT_KEY` is supplied)
  `/edit/` 200, `/static/monaco/vs/loader.js` 200, `/rule-set/rs-tg.json` 200,
  and the `main-*.js` asset referenced by the page 200.
- `models.ts` constants are load-bearing across the boundary:
  `CONSOLE_VERSION` (footer, manually bumped per release), `PAGE_ORIGINS`
  must equal the Go service's `allowOrigins` in `service/config.go` and the
  routers' clash_api CORS whitelist, and `LAT_LOW/LAT_MID` (400/800 ms) are the
  single latency threshold pair consumed by `util.latClass` and `flow-model`.
  Change them in one place, never inline.
- Browser deps are minimal: Angular + rxjs + `@xterm/xterm` +
  `@xterm/addon-fit` (the SSH console). Monaco is vendored, not bundled.

## Dedup convergence points

A recurring refactor theme (architecture doc §3.3) is that shared helpers live
in dedicated modules and components consume them, rather than re-implementing
per component:

| Before | Now |
|---|---|
| byte formatting duplicated in overview / backend-pane / vault.service | `util.fmtBytes` (single B/K/M/G scheme) + `fmtRate`/`fmtMib` |
| latency classing + thresholds duplicated in two components | `util.latClass/latText` + `models.LAT_LOW/LAT_MID` |
| hand-written concurrency pool in two places | `util.runPool` (concurrency 6 for 全部测速) |
| diff algorithm embedded in config-pane | `line-diff.ts` |
| form validation/assembly embedded in config-pane | `node-form.ts` (`buildNode` returns ok/error; the component only displays) |
| rule reorder only as raw JSON edits | `config-ops.moveRule` + ↑↓ panels; new refs get `ruleInsertPoint`/`previewRuleSetRef` |
| selector `default` edits as whole-file JSON surgery | `group-default.ts` text transform + `/router/config/write` |
| DNS-takeover pre-flight logic in the component | `dns-inbound.ts` (`addDnsInbound` returns plan or reason) |

**Convention for new features:** extend `util.ts`, `line-diff.ts`,
`node-form.ts` and the `config-*` pure modules instead of adding a private copy
inside a component. Component files should shrink to state wiring + rendering;
if a new helper is needed by two components, it belongs in a pure module (which
also makes it reachable by the ops tests below).

## Focused tests

`npm run test:ops` (`test/run-ops-tests.mjs`) esbuild-bundles **eleven** modules
(`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, `subscribe-compose-model.ts`) to ESM, then runs the
current `test/ops/*.mjs` list: fingerprint, pool-nodes/rules/override,
rule-applied, group-apply, detach, format-casing, cond-merge, string-rule-set,
tun-exclude, vps-model, rule-editor-model, dns-inbound, group-default,
backends-model, flow-device, rule-defs, subscribe, subscribe-compose.
Fixture-dependent cases (`cond-merge`, `string-rule-set`) skip without
`test/ops/fixtures/router-32.json`; fixtures contain real node secrets →
**never commit** (gitignored; sanitized FAKE- placeholders kept as defense in
depth). There are no component-level unit tests; the acceptance loop for UI
behaviour is a real-browser pass through gate → read → edit → stage → check →
apply → revert after deployment, plus `scripts/mock_clash.mjs` for
data-shape-heavy pages like the connections browser without a real router (see
[Verification](../testing/verification.md)).

## Related pages

- [Auth and CORS](../concepts/auth-and-cors.md) — how `PAGE_ORIGINS`,
  `X-Vault-Key` and clash secrets gate the console's calls.
- [Console Data Flow](../workflows/console-data-flow.md) — end-to-end data
  paths behind the pages described here.
- [Router Config Apply](../workflows/router-config-apply.md) — the server-side
  orchestration that `/router/apply` triggers.
- [Remote VPS Management](../concepts/remote-vps.md) — behind the 🛰 tab.
- [Rule-Set Buckets](../concepts/rule-set-buckets.md) — the NAS buckets the
  🧩 tab edits.
- [Persistence (SQLite)](../concepts/persistence-sqlite.md) — where pool and
  subscription state lives server-side.
- [Verification](../testing/verification.md) — test and acceptance procedures.
