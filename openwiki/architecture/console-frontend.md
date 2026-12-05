---
type: architecture
title: Angular Console Architecture
description: How the Angular 22 management console (web/console) is structured — a layered shell/per-router panel/root-provided services/pure-function modules/dialog family, five main tabs, the shared panel's three sub-tabs including the ③ subscribe composer, the config-ops and flow-model barrel refactor, dedup conventions, build/deploy facts and focused tests.
tags: [angular, console, frontend, signals, zoneless, standalone, subscribe, architecture]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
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
  - id: openwiki-source-58d3a5fc5eed6b923fa47191
    resource: repo://web/console/src/app/flow-graph.ts
  - id: openwiki-source-9e99f7ae5fd0dcafd2ee526f
    resource: repo://web/console/src/app/flow-model.ts
  - id: openwiki-source-e2fb2d36e216167977c188e5
    resource: repo://web/console/src/app/flow-static.ts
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
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-23639f1fd696c550e9ebfb5d
    resource: repo://web/console/src/app/shared-subscribe-model.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-74d94c712b7724e5155a1289
    resource: repo://web/console/src/app/subscribe-graph-model.ts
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
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Angular Console Architecture

The console lives in `web/console/` and is one of the three independently
releasable units (see [System Overview](overview.md)). It is an Angular 22
application built with **standalone components + signals + zoneless change
detection**, and it deliberately wires **no Angular Router**: `app.config.ts`
provides only global error listeners and fetch-backed HttpClient, and
`main.ts` boots the standalone `App`. The main tabs and per-backend sub-tabs are
plain signal switches (`docs/architecture.md` §3).

The code is organised in layers, and the layering rule is strict:

| Layer | Files | Responsibility |
|---|---|---|
| Root shell | `app.ts` / `app.html` | Top bar (storage status dot + ⚙ gear + ⏻ logout), trust-origin banner, five main tabs, footer |
| Per-router panel | `backend-pane.ts` / `.html` + child components | One instance per backend tab; owns the 7 sub-tabs and their clash_api interactions |
| Service layer | `*.service.ts` (all `providedIn: 'root'`) | HTTP boundaries, shared polling, cross-tab state |
| Pure functions | `config-ops.ts` (+ `config-core`/`config-tun`/`config-tag-normalize`/`config-regroup`/`config-pool-ops`), `flow-model.ts` (+ `flow-types`/`flow-static`/`flow-graph`/`flow-layout`), `connections-model.ts`, `node-form.ts`, `share-link.ts`, `line-diff.ts`, `group-board-model.ts`, `rule-model.ts`, `rule-editor-model.ts`, `backends-model.ts`, `dns-inbound.ts`, `group-default.ts`, `vps-model.ts`, `shared-subscribe-model.ts`, `subscribe-compose-model.ts`, `subscribe-graph-model.ts`, `util.ts` | No Angular/component state; all structured logic |
| Dialog family | `*-dialog.ts`, `confirm-dialog.ts`, `toast.ts`, `save-progress.ts` | Edit modals that only emit new documents; global confirm/toast replacing native dialogs |

Two of the pure modules are now **thin barrel re-exports**: `config-ops.ts` only
re-exports `config-core` (base structure, node/group/rule accessors,
`serializeConfig`, `validateDoc`, `pruneOrphanGroups`), `config-tun` (TUN exclude
presets and transforms), `config-tag-normalize` (`normalizeOutboundTags`),
`config-regroup` (`applyRegroupRows` and condition merging) and `config-pool-ops`
(shared-rule group ref read/write, `ruleSetDefs`/`ensureRuleSetDefs`).
`flow-model.ts` only re-exports `flow-types` (constants/types/keys),
`flow-static` (`buildStatic`), `flow-graph` (`buildFlow`/`stepActivity`) and
`flow-layout` (`buildLayout` geometry). Callers still import from `config-ops`
and `flow-model`, so the split is internal; when adding logic, extend the
responsible submodule, not the barrel.

```mermaid
flowchart TD
    App["app.ts root shell: status dot, five main tabs, footer"] --> BP["backend-pane.ts per-router panel"]
    App --> RE["rule-editor.ts rule editor main tab"]
    App --> VP["version-pane.ts version manager tab"]
    App --> SP["shared-panel.ts shared pool tab"]
    App --> VPS["vps-pane.ts remote VPS tab"]
    BP --> SUB["sub-tabs: overview, groups, connections, flow, logs, rules, config"]
    BP --> DIA["dialog family: rule-set, group, node-create, regroup, ssh-cred, save-progress"]
    SP --> SEC["sections: 1 nodes, 2 rules, 3 subscribe composer"]
    BP --> SVC
    RE --> SVC
    VP --> SVC
    SP --> SVC
    VPS --> SVC
    DIA --> SVC
    SVC["service layer: backends, clash, vault, router, config-draft, live-stat, share-health, subscribe, shared-pool, pool-api, ssh, version, vps, confirm, toast — all providedIn root"] --> PURE["pure-function modules: config-ops barrels, flow-model barrels, connections-model, shared-subscribe-model, subscribe-compose-model, subscribe-graph-model, line-diff, node-form, rule-model, group-default, dns-inbound, vps-model, util"]
    SVC --> NET["HTTP: clash_api REST + WebSocket, 99 router publish share subscribe vps ssh pool endpoints"]
    DIA --> PURE
```

*Layer map of the console: components depend on root services, services own the
HTTP boundaries, and all structured logic lives in pure-function modules.*

## Root shell (`app.ts`)

`App` is the fixed 100dvh shell; scrolling only happens inside panels. It owns:

- **Main tab state** in the `active` signal: `'b<n>'` selects the n-th backend
  panel, `'edit'` the rule editor, `'ver'` the sing-box version manager,
  `'pool'` the shared-pool panel, `'vps'` the remote-VPS panel. The
  `activeIndex` computed parses `/^b(\d+)$/` and clamps to the backend list, so
  a removed backend falls back cleanly (first backend, or `edit` when none).
- **Per-backend sub-tab memory**: the private `panes` signal maps backend →
  `PaneTab` (keyed by `backend.api`, drafts by index); `BackendPane` receives it
  as `initialTab` and reports changes back via the `tabChange` output, so
  switching away and back does not reset to the overview page.
- **Cross-tab focus handoff**: the shared pool's VPS status chips call
  `openVpsHost({host, tab})`, which switches to the VPS tab with a focus host +
  tab + sequence number; the VPS pane can send the user back with
  `openSharedPool()`.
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
  backend list changes.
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
日志 logs · 规则 rules · 配置 config.

Per-tab side effects:

- **logs** — the `LogsPane` child owns the log WebSocket (`?token=` query auth,
  sing-box accepts nothing else); `enterTab` itself only lazy-loads the runtime
  `/rules` table on first entry to the rules tab. `LogsPane` opens the socket
  on mount, keeps the last 300 lines, auto-scrolls only while pinned to the
  bottom, and closes the socket on destroy (leaving the tab or switching
  backend).
- **overview / connections / flow / config** — data acquisition belongs to the
  child components, which start on mount and clean up on destroy. The header's
  one live-stat subscription is re-created when backend/key changes and torn
  down on destroy.

The pane also hosts the **global pending-save bar**: edits made by the flow-page
dialogs (and rule-order rows) are staged in `ConfigDraftService` and stay visible
across sub-tabs until「保存并重启」. `runSave()` drives the `SaveProgressDialog`
(estimated step timing over one blocking apply call, failure classified to the
failing step with an actionable hint via `classifySaveError`), and a
missing-credential outcome flips to `needCreds`, opens `SshCredDialog`, and
auto-retries the save after credentials are stored.

## Service layer (Injectable, all `providedIn: 'root'`)

| Service | Owns | Notes |
|---|---|---|
| `BackendsService` | Backend list + global key | localStorage keys `clashBackends` / `vaultKey`; dual persistence with the server's `/backends` (names/APIs only); draft backends are memory-only; `keyFor(b)` = per-backend key, falling back to the global key |
| `ClashService` | clash_api client | Browser connects to the router's 9090 directly; REST uses `Authorization: Bearer`, WebSockets use `?token=` because sing-box only reads the query parameter |
| `VaultService` | Rule-bucket I/O | `GET /rule-set/index`, `GET /rule-set/search`, `GET/POST /rule-set/duplicates`, fetch `.json`, HEAD `.srs`, create/rename/delete, `POST /publish` with `X-Vault-Key`; `validate()` is the front-end pre-check mirroring the server's key whitelist |
| `RouterService` | `/router/*` client | `X-Vault-Key` header carries `keyFor(backend)`; `apply(config, expectSha)` optimistic-lock write; `writeConfig()` for the no-restart `/router/config/write`; `dnsStatus/dnsTakeover/dnsRelease` for DNS takeover; `clientIcons()/saveClientIcons()` for the flow-view overrides |
| `ConfigDraftService` | Flow-page config draft | `load` → `originalText/originalSha/baseDoc`; `stage(doc)`; `save` = credential pre-check → `serializeConfig` → `apply(expectSha)` → re-read base (3 retries degrade to a warn, never a false "save failed") |
| `LiveStatService` | Sole `/connections` poller | see below |
| `ShareHealthService` | `/share/health` + storage config client | periodic probe, `configGet/configSave/probeWith/importToLocal`, and the public-rules preview/apply used by the storage dialog |
| `SubscribeService` | `/subscribe/*` client | `list/content/save/remove` for saved subscriptions; same-origin requests (no vault header), writes client config to the storage bucket and returns a public URL |
| `SharedPoolService` | Cross-backend node/rule pool | `PoolRemoteTransport` abstraction; with `PoolApiService` attached it persists to the server's `/pool` (SQLite), migrating legacy localStorage on first fetch; seeds a built-in `DIRECT` node; `nodeFingerprint` = tag-stripped stable JSON |
| `VersionService` | `/router/versions/*` client | cached packages, upstream releases (mirrors), per-router deploy |
| `VpsService` | `/vps/*` client | ledger CRUD, preview/probe/deploy, client/clients/sync, inbound upsert/delete, version probe/upgrade/rollback/logs/progress, autoupdate config/policy/run |
| `SshService` | `/ssh/*` client | targets/open/input/resize/close; output via EventSource (SSE carries the login cookie) |
| `ConfirmService` | Confirm dialog state machine | `ask({...}) → Promise<boolean>`, queue-serialised |
| `ToastService` | Toast state machine | `show/ok/error`, auto-dismiss stack |

All services derive their `X-Vault-Key` from `BackendsService.vaultHeaders()` /
`keyFor(b)`: per-backend clash key first, global key as fallback. The router
99-side accepts either `VAULT_KEY` or the router's clash secret; the browser
talks to each router's clash_api directly with that same secret.

### LiveStatService: one poller, many consumers

Before this service existed, the header statistics only refreshed while the
connections page was open, and per-page pollers duplicated requests. Now:

- `subscribe(backend, ms?)` registers a consumer; consumers on the same backend
  share one polling chain whose interval is the **minimum** across subscribers
  (header bar 2 s, connections page 2 s, flow page 1.5 s). The first subscribe
  fires immediately.
- Each snapshot carries `api` (which backend) and `at` (sample timestamp);
  consumers filter by `api` and de-duplicate by `at`, so signal replay cannot
  double-process a sample.
- The last unsubscribe stops the timer and clears `snap`; fetches are skipped
  while `document.hidden` and a `visibilitychange` listener catches up
  immediately on return.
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
testable. `config-ops.ts` and `flow-model.ts` are the barrels described above;
the substantive logic lives in their submodules.

- **`config-ops` family** — the structured editor for the whole sing-box
  `config.json`: parse/serialize (`serializeConfig`), `outbounds`/`endpoints`/
  `route.rules`/`route.rule_set` accessors, `addNode/updateNode/deleteNode` with
  `deleteImpact` analysis, `addGroup`, `addRuleSet` + `addRuleSetRef(s)` with
  `previewRuleSetRef`/`ruleInsertPoint` (domain rules before IP buckets, new
  refs before the final fallback rule), `moveRule`, `applyRegroupRows` (the
  拆解与合并 regroup engine plus condition merging), `pruneOrphanGroups`
  (keeps at least one group), `normalizeOutboundTags` (uppercase group/builtin
  tags, lowercase server-node/endpoint tags, rewriting all references — bucket
  tags untouched), TUN helpers (`tunInbounds`, `tunExcludeAddresses`,
  `applyTunExcludes`, `TUN_EXCLUDE_PRESETS`, `normalizeAddressPrefixes`), and
  `validateDoc` (front-end pre-check; the authoritative gate remains
  `sing-box check` on the router). Write functions mutate the passed
  `ConfigDoc`, so callers clone first.
- **`connections-model.ts`** — `ConnTracker.apply` diffs adjacent snapshots
  into rate/idle/closed rows (rate = byte delta over interval with a 0.2 s
  floor, idle = time since last byte growth, vanished ids become closed rows
  capped at `CLOSED_LIMIT` 500), regex search (space-separated AND terms,
  field OR, invalid regex degrades to literal), sort/group/column definitions.
- **`flow-model` family** — the six-column flow engine (`FLOW_COLS` pc →
  router → rule → group → node → cloud): `buildStatic` parses config into
  tiles/groups/node rows, `buildFlow` merges live connections, `stepActivity`
  advances activity state, and `buildLayout` computes SVG geometry — separate
  pure functions.
- **`group-board-model.ts`** — `readBoard` / `moveMember` for the drag board;
  never mutates the input doc, clones via `structuredClone` first.
- **`rule-model.ts`** — `readRuleModel` / `filterRouteRules`: read-only
  summaries of `route.rule_set` and `route.rules` (restart semantics: remote
  bucket content changes are restart-free, structural rule edits are not).
- **`rule-editor-model.ts`** — rule-editor tab state: multi-tab open/close/
  rename ordering, in-browser `searchBucketText` (mirrors the server's
  line/col semantics) merged with unsaved drafts, highlight segmentation,
  and the duplicate-report types consumed from `/rule-set/duplicates`.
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
- **`backends-model.ts`** — `mergeRemoteBackends` / `toRemoteBackends` for the
  server-synced backend list (keys stripped, drafts preserved).
- **`shared-subscribe-model.ts`** — subscription pure model: name validation
  (`SUB_NAME_RE`), the built-in default client template (`EMPTY_TEMPLATE`),
  `templateFromJson`, `randomSubscribeName`. It replaces template node members
  with selected pool nodes and rewrites selector/urltest memberships.
- **`subscribe-compose-model.ts`** — `ComposeDraft` (nodes + groups) and the
  composer logic: `addGroup/addNodeToGroup/addRule/addRuleSet`,
  `mergeTemplateGroups`, `draftFromConfig`, `applyPoolToDraft`,
  `composeSubscribeConfig`, `validateSubscribeConfig`. Composition keeps the
  template base (log/inbounds/dns/experimental/non-rule_set rules/built-in
  outbounds) and fills/prunes rule_set definitions so the client does not fail
  with a 404 on startup.
- **`subscribe-graph-model.ts`** — `buildSubscribeGraph` for the vertical
  three-layer preview (computer → shared rules → shared nodes), reusing the
  flow visual language.
- **`line-diff.ts`** — LCS row diff for the staged-changes preview: caps the DP
  matrix at 4,000,000 cells (beyond that, detail lines are dropped rather than
  freezing the UI), returns at most 60 detail lines but full add/del counts.

### The `serializeConfig` invariant

Every structured edit funnels through one function (now defined in
`config-core.ts` and re-exported by `config-ops.ts`):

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
`ConfigPane.stageDoc` (formerly `enterReview`) and `ConfigDraftService.save` —
and the residual diff noise is limited to hand-tightened lines being
normalised.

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
  on `origDoc` (parsed from the last-read original, stable across staging) and
  hands a fresh `ConfigDoc` to `stageDoc`, so repeated drags never drift.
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
strict JSON diagnostics, no comments) is the editor. Publishing posts to
`/publish`; the server validates, compiles `.srs`, writes both files back to
the bucket, and the routers pull the remote rule-set on their ~60 s cycle with
zero restart. The bucket switch confirms discarding unpublished edits;
create/rename/delete confirm through the same confirm dialog. Cross-bucket
tooling is server-backed: `GET /rule-set/search` (case/regex options, line/col
matches per file) and `/rule-set/duplicates` (exact + covered-by-wider reports,
with unsaved editor drafts POSTed for live checking) — both are pure-function
mirrored client-side by `rule-editor-model.ts` for draft-highlighting.

## The fleet-wide tabs

- **⤓ 版本管理** (`version-pane.ts`): two columns — routers (arch/libc/version/
  disk/backup from `/router/versions`) and the version library (cached packages
  + upstream releases). Deploy = upload → verify → gzip backup → atomic
  replace → check → restart → health, auto-rollback on failure; download and
  delete are single-click toggles on the release rows.
- **⇄ 共享编辑** (`shared-panel.ts`): the shared pool as a full page with three
  sub-tabs; see the next section.
- **🛰 远程 VPS** (`vps-pane.ts` + `vps-model.ts`): ledger form → probe →
  preview (dry-run script) → deploy masque server → auto-write the generated
  masque-client endpoint into the shared pool; plus inbound/endpoint editors,
  per-host version management with live progress (`/vps/version/progress`,
  real bytes + `STAGE=` markers), auto-update policy, update logs, and an
  embedded SSH terminal. Status chips jump back to the pool via
  `openPool` output.

## Shared panel: three sub-tabs (nodes / rules / subscribe)

`SharedPanel` (`shared-panel.ts` / `.html`) has a `section` signal with three
values: ① `nodes`, ② `rules`, ③ `subscribe`. `onSectionChange` lazily loads
each section's data: rules load the bucket list once, subscribe loads the saved
subscription list and buckets, and first entry to subscribe applies the current
template's groups to an empty canvas. Each of the first two sub-tabs keeps its
own "current router" selection (`nodeBackend` / `ruleBackend`); the pool itself
is global, stored server-side via `PoolApiService` → `/pool`.

- **① Shared nodes** — drag a node from any router's tree into the pool; drag
  a pool entry back onto a **same-named node row** to overwrite that router's
  config (near-same server/port nodes ask first; never creates nodes). A
  built-in `DIRECT` outbound is seeded into the pool
  (`SharedPoolService.ensureBuiltinNodes`, id `builtin:direct`) because
  `addNode` validation rejects `direct`/`block` — it is a legitimate direct
  exit users can drag into groups, and it is non-deletable.
- **② Shared rules** — drag a **group name** (with its whole rule_set set) into
  the pool, then 「套用到本路由」 unifies only rule_set refs (outbounds/inner
  nodes stay per-router), with a preview/batch per-router apply orchestrated by
  `rule-apply-batch.service.ts`.
- **③ 订阅制作 (subscribe composer)** — compose a sing-box client config from
  shared nodes/rules and save it to the storage bucket as a subscription that
  clients fetch over a public URL. The left column has three drag sources:
  shared nodes (outbounds only; endpoints are listed as skipped), shared rule
  groups, and rule-set buckets (`/rule-set/index`). The right column is a
  canvas of `ComposeDraft` groups (selector/urltest) whose `in` chips are
  rule_set buckets and `out` chips are member nodes; a preview toggles between
  a vertical three-layer `SubscribeGraph` and Monaco JSON. `composeSubscribeConfig`
  merges the template base with the draft, ensuring referenced rule_set
  definitions exist and pruning unreferenced ones; `validateSubscribeConfig`
  reports broken references that would prevent the client from starting
  before saving. `SubscribeService.save` posts `/subscribe/save` (same-origin;
  no vault header), and the 已有订阅 list supports copy/open/edit (reload a
  saved config into the canvas with pool nodes refreshed), delete, and reuse.

### Template flows and the built-in default

The template is a full sing-box client config used as the composition base;
the text is locally cached under `sbm-subscribe-template`. When empty, the
built-in `EMPTY_TEMPLATE` from `shared-subscribe-model.ts` is used: it is a
runnable scaffold, not an empty shell — TUN inbound (auto_route/strict_route)
with private/loopback/link-local/CGNAT addresses excluded from
`route_exclude_address` plus an `ip_is_private → DIRECT` fallback, a mixed
inbound on `127.0.0.1:7890`, local DNS servers with an AAAA reject rule, a
`🚀 节点选择` selector whose default is `DIRECT`, built-in `DIRECT` and `REJECT`
outbounds, sniff/DNS-hijack/private-route rules, and `experimental.cache_file`.
The `🚀 节点选择` group is applied to the canvas on first entry so it never
looks empty.

- **Import / clear-and-import**: 「导入 JSON」 reads a template file and
  `templateFromJson` validates it. If the canvas already has groups, a confirm
  asks「清空并导入」versus「不清空，只补分组」; clearing resets the draft before
  `applyTemplateGroups` adds the template's groups (members that match shared
  nodes become node definitions, unmatched members/buckets turn up red).
  Pasting text into the template textarea or switching the dropdown also
  re-applies the template's groups automatically.
- **Set-as-template**: 「设为模板」 on the preview uses the current composed
  JSON as the template; each row in 已有订阅 has 「设为模板」 to load a saved
  subscription's config as the template (`useSubscriptionAsTemplate`), and
  「编辑」 loads it into the canvas for overwrite-on-save
  (`loadSubscriptionForEdit`). 「新建」 clears draft and template back to the
  built-in default, and 「恢复内置默认模板」 resets just the template text.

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
  at runtime — fully offline, no npm monaco and no CDN. Post-deploy checks
  verify `/health` 200, `/login` 200, unauthenticated `/edit/` 302,
  `/publish` without key 401, and (with `VAULT_KEY`) `/edit/` 200,
  `/static/monaco/vs/loader.js` 200, a rule-set `.json` 200, and the hashed
  entry `main-*.js` referenced by `index.html` 200.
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
| byte formatting duplicated in overview / backend-pane / vault.service | `util.fmtBytes` (single B/K/M/G scheme) |
| latency classing + thresholds duplicated in two components | `util.latClass/latText` + `models.LAT_LOW/LAT_MID` |
| hand-written concurrency pool in two places | `util.runPool` (concurrency 6) |
| diff algorithm embedded in config-pane (~638 lines) | `line-diff.ts` |
| form validation/assembly embedded in config-pane | `node-form.ts` (`buildNode` returns ok/error; the component only displays) |
| rule reorder only as raw JSON edits | `config-ops.moveRule` + ↑↓ panels; new refs get `ruleInsertPoint`/`previewRuleSetRef` |
| selector `default` edits as whole-file JSON surgery | `group-default.ts` text transform + `/router/config/write` |
| DNS-takeover pre-flight logic in the component | `dns-inbound.ts` (`addDnsInbound` returns plan or reason) |

**Convention for new features:** extend `util.ts`, `line-diff.ts`,
`node-form.ts` and the `config-ops`/`flow-model` submodules instead of adding a
private copy inside a component. Component files should shrink to state wiring
+ rendering; if a new helper is needed by two components, it belongs in a pure
module (which also makes it reachable by the ops tests below).

## Focused tests

`npm run test:ops` (`test/run-ops-tests.mjs`) esbuild-bundles the pure modules
(`config-ops.ts`, `shared-pool.service.ts`, `vps-model.ts`,
`rule-editor-model.ts`, `dns-inbound.ts`, `group-default.ts`,
`backends-model.ts`, `flow-model.ts`, `shared-subscribe-model.ts`,
`subscribe-graph-model.ts`, `subscribe-compose-model.ts`) to ESM, then runs the
assertion modules in `test/ops/*.mjs` (fingerprint, pool-nodes/rules/override,
rule-applied, group-apply, detach, format-casing, cond-merge, string-rule-set,
tun-exclude, vps-model, rule-editor-model, dns-inbound, group-default,
backends-model, flow-device, rule-defs, subscribe, subscribe-compose).
Fixture-dependent cases (`cond-merge`, `string-rule-set`) skip without
`test/ops/fixtures/router-32.json`; fixtures contain real node secrets →
**never commit** (gitignored; see `test/ops/fixtures/README.md`).
There are no component-level unit tests; the acceptance loop for UI behaviour
is a real-browser pass through gate → read → edit → stage → check → apply →
revert after deployment, plus `scripts/mock_clash.mjs` for data-shape-heavy
pages like the connections browser without a real router
(see [Verification](../testing/verification.md)).

## Related pages

- [Auth and CORS](../concepts/auth-and-cors.md) — how `PAGE_ORIGINS`,
  `X-Vault-Key` and clash secrets gate the console's calls.
- [Console Data Flow](../workflows/console-data-flow.md) — end-to-end data
  paths behind the pages described here.
- [Router Config Apply](../workflows/router-config-apply.md) — the server-side
  orchestration that `/router/apply` triggers.
- [Publish Subscription](../workflows/publish-subscription.md) — how a saved
  subscription reaches clients.
- [Shared Pool](../concepts/shared-pool.md) — the pool behind the shared panel.
- [Remote VPS Management](../concepts/remote-vps.md) — behind the 🛰 tab.
- [Verification](../testing/verification.md) — test and acceptance procedures.
