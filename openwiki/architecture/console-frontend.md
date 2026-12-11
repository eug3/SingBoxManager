---
type: architecture
title: Angular Console Architecture
description: How the Angular 22 management console (web/console) is structured — standalone components with signals and zoneless change detection, a five-main-tab shell (backends, rule editor, version manager, shared pool, remote VPS), the root-provided Injectable service layer, pure-function modules (several now split into barrels), the dialog family, the config/subscribe staging flows, and the dedup conventions that keep components thin.
tags: [angular, console, frontend, signals, zoneless, standalone, architecture]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
  - id: openwiki-source-5b377460a58c9db5071b9a1e
    resource: repo://web/console/src/app/toast.service.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
  - id: openwiki-source-6928a9389ac2764f4acb65a2
    resource: repo://web/console/src/main.ts
  - id: openwiki-source-cc8239c7aeec1c27aa5add57
    resource: repo://web/console/test/ops/fixtures/README.md
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Angular Console Architecture

The console lives in `web/console/` and is one of the three independently
releasable units (see [System Overview](overview.md)). It is an Angular 22
application built with **standalone components + signals + zoneless change
detection**, and it deliberately wires **no Angular Router**: `app.config.ts`
provides only browser error listeners and fetch-backed `HttpClient`, and the
main tabs and per-backend sub-tabs are plain signal switches
(`docs/architecture.md` §3, `app.config.ts`).

The code base is organised in four layers, and the layering rule is strict:

| Layer | Files | Responsibility |
|---|---|---|
| Root shell | `app.ts` / `app.html` | Top bar (storage status dot + ⚙ gear + ⏻ logout), trust-origin banner, main tabs, footer |
| Per-router panel | `backend-pane.ts` / `.html` + child components | One instance per backend tab; owns the 7 sub-tabs and hosts their child components / dialogs |
| Service layer | `*.service.ts` (all `providedIn: 'root'`) | HTTP boundaries, shared polling, cross-tab state |
| Pure functions | `config-ops.ts` (barrel), `connections-model.ts`, `flow-model.ts` (barrel), `node-form.ts`, `share-link.ts`, `line-diff.ts`, `group-board-model.ts`, `rule-model.ts`, `rule-editor-model.ts`, `backends-model.ts`, `dns-inbound.ts`, `group-default.ts`, `vps-model.ts`, `shared-subscribe-model.ts`, `subscribe-compose-model.ts`, `subscribe-graph-model.ts`, `util.ts` | No Angular, no component state, unit-testable |
| Dialog family | `*-dialog.ts`, `confirm-dialog.ts`, `toast.ts`, `save-progress.ts` | Edit modals that only emit new documents; global confirm/toast replacing native dialogs |

Two large pure libraries are **barrels** that re-export implementation files:
`config-ops.ts` → `config-core.ts` (parse/serialize/accessors/nodes/rules/validate),
`config-tun.ts`, `config-tag-normalize.ts`, `config-regroup.ts`,
`config-pool-ops.ts`; `flow-model.ts` → `flow-types.ts`, `flow-static.ts`,
`flow-graph.ts`, `flow-layout.ts`. Consumers import from the barrel; the ops
test runner also bundles the barrel as a single ESM module.

```mermaid
flowchart TD
    App["app.ts root shell: status dot, main tabs, footer"] --> BP["backend-pane.ts per-router panel"]
    App --> RE["rule-editor.ts rule editor main tab"]
    App --> VP["version-pane.ts version manager tab"]
    App --> SP["shared-panel.ts shared pool and subscribe tab"]
    App --> VPS["vps-pane.ts remote VPS tab"]
    BP --> SUB["child sub-pages: overview, groups, connections, flow, logs, rules, config"]
    BP --> DIA["dialog family: rule-set, group, node-create, regroup, ssh-cred, save-progress"]
    BP --> SVC
    RE --> SVC
    VP --> SVC
    SP --> SVC
    VPS --> SVC
    DIA --> SVC
    SVC["service layer: backends, clash, vault, router, config-draft, live-stat, share-health, pool-api, ssh, version, vps, subscribe, confirm, toast, shared-pool — all providedIn root"] --> PURE["pure-function modules: config-ops barrel, connections-model, flow-model barrel, line-diff, node-form, rule-model, rule-editor-model, shared-subscribe-model, subscribe-compose-model, subscribe-graph-model, group-default, dns-inbound, backends-model, vps-model, util"]
    SVC --> NET["HTTP: clash_api REST plus WebSocket, and 99 endpoints router, publish, share, vps, ssh, pool, subscribe"]
    DIA --> PURE
```

*Layer map of the console: components depend on root services, services own the HTTP
boundaries, and all structured logic lives in pure-function modules.*

## Root shell (`app.ts`)

`App` is the fixed 100dvh shell; scrolling only happens inside panels. It owns:

- **Main tab state** in the `active` signal: `'b<n>'` selects the n-th backend
  panel, `'edit'` the rule editor, `'ver'` the sing-box version manager,
  `'pool'` the shared-pool panel, `'vps'` the remote-VPS panel. The
  `activeIndex` computed parses `/^b(\d+)$/` and clamps to the backend list, so
  a removed backend falls back cleanly (first backend, or `edit` when none);
  an `effect` enforces the same clamp when a server sync shortens the list.
- **Per-backend sub-tab memory**: the private `panes` signal maps backend →
  `PaneTab` (keyed by `backend.api`, drafts keyed by `draft:<i>`); `BackendPane`
  receives it as `initialTab` and reports changes back via the `tabChange`
  output, so switching away and back does not reset to the overview page.
- **Cross-tab focus handoff**: the shared pool's VPS chips call
  `openVpsHost({host, tab})`, which switches to the VPS tab with a focus host +
  tab + sequence number; the VPS pane can send the user back to the pool with
  `openSharedPool()`.
- **Storage status dot**: `ShareHealthService.start()` probes `/share/health`
  every 30 s (skipping while `document.hidden`); the dot summarises the
  file-channel (SMB/SFTP/local) and public-URL checks, clicking it re-probes
  immediately, and the ⚙ gear opens `ShareConfigDialog` (re-probe on `changed`
  close). The ⏻ button logs out via `location.href = '/logout'`.
- **Origin trust banner**: `originOk` compares `location.origin` against
  `PAGE_ORIGINS` from `models.ts`; on mismatch the shell shows a banner telling
  the user to enter through a whitelisted origin, because the routers' clash_api
  CORS whitelist will block the requests anyway (see
  [Auth and CORS](../concepts/auth-and-cors.md)).
- **Footer**: console version (`CONSOLE_VERSION`, manually bumped per release)
  plus the sing-box version, probed via `ClashService.version()` for the first
  valid backend whenever the effective backend or its key changes (de-duplicated
  by `api|key`).
- **Backend list dual persistence**: `BackendsService` seeds two default
  routers when localStorage is empty, keeps drafts memory-only, and syncs
  names+APIs to the server via `GET/POST /backends`
  (`backends-model.ts mergeRemoteBackends/toRemoteBackends` — server order and
  names win, per-API clash keys stay local, drafts stay in memory).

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
snapshot (filtered by snapshot `api` so a backend switch cannot mix data),
401 / load-error banners, and the ⚙ backend config form (`linkedSignal` fields
for name/api/key).

The seven sub-tabs (`PaneTab`) are:
概览 overview · 分组与节点 groups · 连接 connections · 流向 flow ·
日志 logs · 规则 rules · 配置 config.

`BackendPane.setTab()` records the choice, emits it back to `App`, and runs
`enterTab()`, which lazy-loads the runtime `GET /rules` table on first entry
into the rules tab. The remaining sub-pages are child components that own
their own data acquisition and teardown: `LogsPane` opens the log WebSocket
only while mounted (`ClashService.logsUrl` builds a `?token=` URL because
sing-box reads the token only from the query string; a 300-line ring buffer,
auto-scroll only while pinned to bottom, disconnect on `ngOnDestroy`);
`OverviewPane`, `Connections`, `FlowAnim` and `ConfigPane` start on mount.
`BackendPane` itself subscribes to `LiveStatService` for the header counts and
re-subscribes when the backend or key changes, calling `draft.load(b)` so a
stale flow-page draft cannot follow the user to a different router.

The pane also hosts the **global pending-save bar**: edits made by the flow-page
dialogs are staged in `ConfigDraftService` and stay visible across sub-tabs
until「保存并重启」. `saveDraft()` runs `validateDoc` and a
`ConfirmService.ask` (danger confirm when issues exist), then `runSave()`
drives the `SaveProgressDialog` with estimated step timing over the single
blocking apply call, classifies failures onto the failing step with an
actionable hint (`classifySaveError`), and a missing-credential outcome flips
to `needCreds`, opens `SshCredDialog`, and auto-retries the save via
`onCredSaved()` once credentials are stored.

## Service layer (Injectable, all `providedIn: 'root'`)

| Service | Owns | Notes |
|---|---|---|
| `BackendsService` | Backend list + global key | localStorage keys `clashBackends` / `vaultKey`; dual persistence with the server's `/backends` (names/APIs only); draft backends are memory-only; `keyFor(b)` = per-backend key falling back to the global key; `vaultHeaders()` supplies `X-Vault-Key` to every 99-side client |
| `ClashService` | clash_api client | Browser connects to the router's 9090 directly; REST uses `Authorization: Bearer`, WebSockets use `?token=` because sing-box only reads the query parameter; also owns `select`, `delay`, `kill/killAll`, `configs/setMode`, `logsUrl` |
| `VaultService` | Rule-bucket I/O | `GET /rule-set/index`, `GET /rule-set/search`, `GET/POST /rule-set/duplicates`, create/rename/delete, fetch `.json`, HEAD `.srs`, `POST /publish` with `X-Vault-Key`, `POST /rule-set/geoip-refresh`; `validate()` is the front-end pre-check mirroring the server's four-key whitelist (`domain`, `domain_suffix`, `domain_keyword`, `ip_cidr`) |
| `RouterService` | `/router/*` client | `X-Vault-Key` header carries `keyFor(backend)`; `apply(config, expectSha)` optimistic-lock write (server accepts `VAULT_KEY` or the router's clash secret); `writeConfig()` for the no-restart `/router/config/write`; `check`, `credentials`, `clients`, `clientIcons()/saveClientIcons()` for flow-view icon overrides; `dnsStatus/dnsTakeover/dnsRelease` for DNS takeover |
| `ConfigDraftService` | Flow-page config draft | `load` → `originalText/originalSha/baseDoc`; `stage(doc)`; `save` = credential pre-check → `serializeConfig` → `apply(expectSha)` → re-read base (3 retries degrade to a warn, never a false "save failed") |
| `LiveStatService` | Sole `/connections` poller | see below |
| `ShareHealthService` | `/share/health` + storage config client | 30 s periodic probe, `configGet/configSave/probeWith/importToLocal`, and the public-rules preview/apply used by the storage dialog |
| `SharedPoolService` | Cross-backend node/rule pool | `PoolRemoteTransport` abstraction; with `PoolApiService` attached it persists to the server's `/pool` (SQLite), migrating legacy localStorage on first fetch; `nodeFingerprint` = tag-stripped stable JSON |
| `VersionService` | `/router/versions/*` client | cached packages, upstream releases (mirrors), per-router deploy |
| `VpsService` | `/vps/*` client | ledger CRUD, preview/probe/deploy, client/clients/sync, inbound upsert/delete, version probe/upgrade/rollback/logs/progress, autoupdate config/policy/run |
| `SshService` | `/ssh/*` client | targets/open/input/resize/close; output via EventSource (SSE carries the login cookie) |
| `SubscribeService` | `/subscribe/*` client | list / fetch `*.json` / save (create or overwrite) / delete of generated subscription configs |
| `ConfirmService` | Confirm dialog state machine | `ask({...}) → Promise<boolean>`, queue-serialised |
| `ToastService` | Toast state machine | `show/ok/error`, auto-dismiss stack |

### LiveStatService: one poller, many consumers

Before this service existed, the header statistics only refreshed while the
connections page was open, and per-page pollers duplicated requests. Now:

- `subscribe(backend, ms?)` registers a consumer; consumers on the same backend
  share one polling chain whose interval is the **minimum** across subscribers
  (header bar 2 s, connections page 2 s, flow page 1.5 s).
- Each snapshot carries `api` (which backend) and `at` (sample timestamp);
  consumers filter by `api` and de-duplicate by `at`, so signal replay cannot
  double-process a sample. An `epoch` counter discards in-flight responses when
  subscribers change.
- The last unsubscribe stops the timer and clears `snap`; while
  `document.hidden` the fetch is skipped and a `visibilitychange` listener
  catches up immediately on return.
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

- **`config-ops.ts` (barrel)** — the structured editor for the whole sing-box
  `config.json`. `config-core.ts` holds `parseConfig`/`serializeConfig`,
  `outbounds`/`endpoints`/`routeRules`/`routeRuleSets` accessors,
  `addNode/updateNode/deleteNode` with `deleteImpact` analysis, `addGroup`,
  `addRuleSet` + `addRuleSetRef(s)` with `previewRuleSetRef`/`ruleInsertPoint`
  (domain rules before IP buckets, new refs before the final fallback rule),
  `moveRule`, `pruneOrphanGroups` (keeps at least one group), and `validateDoc`
  (front-end pre-check; the authoritative gate remains `sing-box check` on the
  router). `config-pool-ops.ts` adds group↔rule_set ref apply/detach and
  rule-set definition helpers (`applyGroupRefs`, `detachGroupRefs`,
  `ensureRuleSetDefs`, `pruneRuleSetDefs`, `retagRuleSetDefs`);
  `config-regroup.ts` holds the 拆解与合并 engine (`ruleSetGroups`,
  `condRuleRows`, `mergeCondData`, `applyRegroupRows`);
  `config-tag-normalize.ts` owns `normalizeOutboundTags` (selector/urltest and
  built-in outbound tags uppercased, node/endpoint tags lowercased, all
  references rewritten, bucket tags untouched); `config-tun.ts` owns TUN
  exclude helpers and presets.
- **`connections-model.ts`** — `ConnTracker.apply` diffs adjacent snapshots
  into rate/idle/closed rows (closed connections kept up to `CLOSED_LIMIT`
  500); regex search (space-separated AND terms, field OR, invalid regex
  degrades to literal), filters, sort/group/column definitions.
- **`flow-model.ts` (barrel)** — the six-column flow engine
  (`flow-types`, `flow-static` buildStatic, `flow-graph` buildFlow,
  `flow-layout` layout/activity stepping).
- **`group-board-model.ts`** — `readBoard` / `moveMember` for the drag board;
  never mutates the input doc, clones via `structuredClone` first.
- **`rule-model.ts`** — `readRuleModel` / `filterRouteRules`: read-only
  summaries of `route.rule_set` and `route.rules` plus rule-hit stats
  (restart semantics: remote bucket content changes are restart-free,
  structural rule edits are not).
- **`rule-editor-model.ts`** — rule-editor tab state: multi-tab open/close/
  rename ordering, in-browser `searchBucketText` (mirrors the server's
  line/col semantics) merged with unsaved drafts, highlight segmentation,
  duplicate-report types and JSON rule-entry removal consumed from
  `/rule-set/duplicates`.
- **`node-form.ts`** — flat form model; `buildNode` validates per protocol and
  assembles the outbound object, returning `ok/error`; `formFromNode` flattens
  an existing outbound back into the form.
- **`share-link.ts`** — `parseShareLinks`: ss/vmess/vless/trojan/hysteria2/socks
  URIs (batch, base64 URL-safe tolerant) → outbound objects.
- **`group-default.ts`** — `setGroupDefault(configText, group, member)` writes
  a selector's `default` as a key-order-preserving text transform — the
  "设置为默认" action behind `/router/config/write`.
- **`dns-inbound.ts`** — `addDnsInbound(configText)`: pre-flight for DNS
  takeover; detects whether sing-box already serves DNS on 127.0.0.1:5335
  (`direct`/`udp` inbound) and produces the inbound-add plan or the reason it
  must not proceed (e.g. dns section without upstream would loop).
- **`backends-model.ts`** — `mergeRemoteBackends` / `toRemoteBackends` for the
  server-synced backend list (keys stripped, drafts preserved).
- **`line-diff.ts`** — LCS row diff for the staged-changes preview: caps the DP
  matrix at 4,000,000 cells (beyond that, detail lines and counts are dropped
  rather than freezing the UI), returns at most 60 detail lines but full
  add/del counts.
- **`shared-subscribe-model.ts` / `subscribe-compose-model.ts` /
  `subscribe-graph-model.ts`** — the 订阅制作 page: pure name/template validation
  and graph layout, draft composition from shared nodes/rules, and the
  three-layer subscribe graph (see below).

### The `serializeConfig` invariant

Every structured edit funnels through one function:

```ts
export function serializeConfig(doc: ConfigDoc, like: string): string {
  const crlf = like.includes('\r\n');
  const indent = detectIndent(like); // probe: width of line 2's leading spaces, default 2
  let out = JSON.stringify(doc.root, null, indent);
  if (crlf) out = out.replace(/\n/g, '\r\n');
  return out + (like.endsWith('\n') ? (crlf ? '\r\n' : '\n') : '');
}
```

`serializeConfig(doc, originalText)` (implemented in `config-core.ts`, exported
by the `config-ops.ts` barrel) re-serialises the edited document using the
**original file's indentation width, CRLF/LF line endings and trailing
newline**. This is the key invariant for structured edits: a dialog that only
adds one group member produces a diff containing exactly that change, instead
of re-formatting the whole file. Both staging paths use it — `stageDoc()` in
`ConfigPane` and `ConfigDraftService.save` — and the residual diff noise is
limited to hand-tightened lines being normalised.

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
- config page → `ConfigPane.stageDoc` → serialize against the original text +
  lineDiff preview →「应用并重启」.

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
    NOKEY["no global clash key"] --> GATE["connection gate: key and SSH credentials, stored then cleared from page memory"]
    NOKEY --> RELOAD
    GATE --> RELOAD["reload: GET /router/config, keep original text and sha256 as optimistic-lock base"]
    RELOAD --> EDIT["structured edits via config-ops dialogs, or Monaco hand edit"]
    EDIT --> PEND{"raw text differs from original"}
    PEND -->|no| IDLE["no pending banner"]
    PEND -->|yes| REV["stageDoc: serializeConfig with original indent and line endings, yellow banner plus lineDiff preview"]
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

- `pending` is purely `raw !== original && raw !== ''`; every structured panel
  bases its edits on `doc()` (parsed from `raw()`, which was seeded from the
  last-read original) and hands a fresh `ConfigDoc` to `stageDoc()`, so
  repeated drags never drift.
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
a `.json` source are shown; `.srs`-only compile artifacts are hidden), names
must match `^(rs-[a-z0-9-]+|bard-domains)$`, and Monaco (language json,
strict JSON diagnostics, no comments) is the editor. `VaultService.validate()`
mirrors the server's four allowed rule keys before publishing. Publishing posts
to `/publish`; the server validates, compiles `.srs`, writes both files back to
the bucket, and the routers pull the remote rule-set on their ~60 s cycle with
zero restart. The bucket switch confirms discarding unpublished edits;
create/rename/delete confirm through the same confirm dialog. Cross-bucket
tooling is server-backed: `GET /rule-set/search` (case/regex options, line/col
matches per file) and `/rule-set/duplicates` (exact + covered-by-wider reports,
with unsaved editor drafts POSTed for live checking) — both mirrored
client-side by `rule-editor-model.ts` for draft highlighting.

## The three fleet-wide tabs

- **⤓ 版本管理** (`version-pane.ts`): two columns — routers (arch/libc/version/
  disk/backup from `/router/versions`) and the version library (cached packages
  + upstream releases). Deploy = upload → verify → gzip backup → atomic
  replace → check → restart → health, auto-rollback on failure; download and
  delete are single-click toggles on the release rows.
- **⇄ 共享编辑** (`shared-panel.ts`): three sections — nodes, rules and
  **订阅制作**. ① Shared nodes — drag a node from any router's tree into the
  pool; drag a pool entry back onto a **same-named node row** to overwrite that
  router's config (near-same server/port nodes ask first; never creates nodes).
  ② Shared rules — drag a **group name** (with its whole rule_set set) into the
  pool, then 「套用到本路由」 unifies only rule_set refs (outbounds/inner nodes
  stay per-router), with a preview/batch per-router apply orchestrated by
  `rule-apply-batch.service.ts`. Pool state lives server-side via
  `PoolApiService` → `/pool`. ③ 订阅制作 composes a client config from shared
  nodes/rules (see below).
- **🛰 远程 VPS** (`vps-pane.ts` + `vps-model.ts`): ledger form → probe →
  preview (dry-run script) → deploy masque server → auto-write the generated
  masque-client endpoint into the shared pool; plus inbound/endpoint editors,
  per-host version management with live progress (`/vps/version/progress`,
  real bytes + `STAGE=` markers), auto-update policy, update logs, and an
  embedded SSH terminal. Status chips jump back to the pool via
  `openVps` output.

### Subscribe composer: draft, template and red-block consistency

The 订阅制作 section of `shared-panel.ts` keeps a `subDraft` of nodes and
groups plus a `subTemplate` (empty text = the built-in minimal `EMPTY_TEMPLATE`,
otherwise JSON parsed by `shared-subscribe-model.templateFromJson`). Pure logic
lives in `subscribe-compose-model.ts`: `addNode`/`addNodeToGroup`/`addRule`/
`addMember` manage the draft, `composeSubscribeConfig(template, draft, base)`
merges the template's log/inbounds/dns/non-rule_set rules with the draft's
nodes, groups and rule_set routes (ensuring definitions and pruning unreferenced
ones, including refs found in `dns.rules` by `collectRuleSetRefs`), and
`draftFromConfig` reverses a saved config into a canvas draft.

Editing a saved subscription deliberately re-syncs node definitions from the
shared pool: `loadSubscriptionForEdit()` calls `draftFromConfig(cfg, {
poolNodeTags })` and then `applyPoolToDraft(draft, poolNodes)`. The latter
replaces each canvas node with the pool's current definition; tags absent from
the pool are **dropped from the node definitions** but kept as group members so
the canvas shows them red ("missing") and composition never writes stale nodes
back. Built-in `DIRECT`/`REJECT`/`dns` outbounds from the template are legal
members: `composeSubscribeConfig` filters built-ins by type, allows their tags
as members, de-duplicates by tag against pool-provided nodes, and falls back to
`DIRECT` for `route.final` when no group exists.

`refreshSubPreview()` runs `composeSubscribeConfig` and then
`validateSubscribeConfig` on the generated object, surfacing startup-fatal
reference breaks (undefined rule_set, missing dns server/detour, dangling
`route.final`/`outbound`/group member) as `subErrors`. The same red-block set
that the canvas uses is computed from the draft: `subMissingNodes` treats a
member as missing only when it is neither a canvas node, a group, nor a
**template built-in tag** (`templateBuiltinTags`), and `subMissingBuckets`
treats a rule_set as missing only when the bucket is absent from storage and
the template definition is not `local`. Template import (`importSubTemplate`)
offers "clear canvas" vs "just add missing groups" (`mergeTemplateGroups`);
「新建」resets draft/template to the built-in minimal template and lays its
groups onto the canvas;「恢复内置最小模板」resets just the template. All of
these paths re-run `refreshSubPreview()`, so preview text, error list and red
blocks stay consistent. The JSON view is the final artifact: `onSubJsonChange`
saves the Monaco text verbatim, and `saveSubscription` POSTs it through
`SubscribeService` (create or overwrite).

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
  at runtime — fully offline, no npm monaco and no CDN. Post-deploy checks:
  `/health` 200, unauthenticated `/edit/` 302, `/publish` without key 401;
  with `VAULT_KEY` set, `/edit/` 200, `/static/monaco/vs/loader.js` 200, a
  `/rule-set/*.json` read 200, and the hashed entry `main-*.js` from the served
  index 200.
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
| byte formatting duplicated in overview / backend-pane / vault.service | `util.fmtBytes` (single B/K/M/G scheme), `fmtRate`/`fmtMib` |
| latency classing + thresholds duplicated in two components | `util.latClass/latText` + `models.LAT_LOW/LAT_MID`; `ageText/ageClass` for duration |
| hand-written concurrency pool in two places | `util.runPool` (concurrency 6) |
| diff algorithm embedded in config-pane (~638 lines) | `line-diff.ts` |
| form validation/assembly embedded in config-pane | `node-form.ts` (`buildNode` returns ok/error; the component only displays) |
| rule reorder only as raw JSON edits | `config-ops.moveRule` + ↑↓ panels; new refs get `ruleInsertPoint`/`previewRuleSetRef` |
| selector `default` edits as whole-file JSON surgery | `group-default.ts` text transform + `/router/config/write` |
| DNS-takeover pre-flight logic in the component | `dns-inbound.ts` (`addDnsInbound` returns plan or reason) |
| structured config logic in one huge module | `config-ops.ts` split into five focused pure modules behind one barrel |

**Convention for new features:** extend `util.ts`, `line-diff.ts`,
`node-form.ts`, the `config-ops.ts` implementation modules or the subscribe
model modules instead of adding a private copy inside a component. Component
files should shrink to state wiring + rendering; if a new helper is needed by
two components, it belongs in a pure module (which also makes it reachable by
the ops tests below).

## Focused tests

`npm run test:ops` (`test/run-ops-tests.mjs`) esbuild-bundles **11 pure modules**
(`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, `subscribe-compose-model.ts`) to ESM, then runs
**20 test files** in `test/ops/*.mjs` (fingerprint, pool-nodes/rules/override,
rule-applied, group-apply, detach, format-casing, cond-merge, string-rule-set,
tun-exclude, vps-model, rule-editor-model, dns-inbound, group-default,
backends-model, flow-device, rule-defs, subscribe, subscribe-compose).
Fixture-dependent cases (`cond-merge`, `string-rule-set`) skip without
`test/ops/fixtures/router-32.json`; fixtures contain real node secrets →
**never commit** (gitignored; see `test/ops/fixtures/README.md`). There are no
component-level unit tests; the acceptance loop for UI behaviour is a
real-browser pass through gate → read → edit → stage → check → apply → revert
after deployment, plus `scripts/mock_clash.mjs` for data-shape-heavy pages like
the connections browser without a real router
(see [Verification](../testing/verification.md)).

## Related pages

- [Auth and CORS](../concepts/auth-and-cors.md) — how `PAGE_ORIGINS`,
  `X-Vault-Key` and clash secrets gate the console's calls.
- [Console Data Flow](../workflows/console-data-flow.md) — end-to-end data
  paths behind the pages described here.
- [Router Config Apply](../workflows/router-config-apply.md) — the server-side
  orchestration that `/router/apply` triggers.
- [Remote VPS Management](../concepts/remote-vps.md) — behind the 🛰 tab.
- [Verification](../testing/verification.md) — test and acceptance procedures.
