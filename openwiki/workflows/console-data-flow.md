---
type: workflow
title: Console Data Flow & Live Monitoring
description: How the Angular console moves live monitoring data — browser-direct clash_api REST and WebSocket access, the single LiveStatService /connections poller and its snapshot fan-out, the overview charts, connections browser and flow animation cadences and persisted state, the dual-persisted backend registry, device-icon overrides, and UI write paths.
tags: [data-flow, clash-api, polling, websockets, connections, live-monitoring, flow-graph]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-2541a020161330e859517d60
    resource: repo://service/backends_test.go
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-7d0334dd05bd55fb75417ba5
    resource: repo://service/client_icons_test.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
  - id: openwiki-source-b9fb757b245cad585a4992ea
    resource: repo://service/pool_test.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-d80f1bd5562c8ddfd95e2987
    resource: repo://service/router_config_write.go
  - id: openwiki-source-beb002dd68f9990a3fd679b2
    resource: repo://web/console/src/app/area-chart.ts
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
  - id: openwiki-source-6536b78230930716231c6404
    resource: repo://web/console/src/app/backends-model.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-623c03abf57a8c4c0d33a8f6
    resource: repo://web/console/src/app/clash.service.ts
  - id: openwiki-source-a0db583273f1bec691e201fe
    resource: repo://web/console/src/app/connections-model.ts
  - id: openwiki-source-40f8024d06541d41fba152a4
    resource: repo://web/console/src/app/connections.ts
  - id: openwiki-source-428d375333727799a23380fe
    resource: repo://web/console/src/app/flow-anim.ts
  - id: openwiki-source-58d3a5fc5eed6b923fa47191
    resource: repo://web/console/src/app/flow-graph.ts
  - id: openwiki-source-757149cf8abeb22568bd781b
    resource: repo://web/console/src/app/flow-layout.ts
  - id: openwiki-source-e2fb2d36e216167977c188e5
    resource: repo://web/console/src/app/flow-static.ts
  - id: openwiki-source-3f5169172349204e51b3382b
    resource: repo://web/console/src/app/flow-types.ts
  - id: openwiki-source-5124bd96361aa99b1c10fb78
    resource: repo://web/console/src/app/group-default.ts
  - id: openwiki-source-585adc977f44b0fe991c4981
    resource: repo://web/console/src/app/live-stat.service.ts
  - id: openwiki-source-3ae04f96af71c1fbb5e095ef
    resource: repo://web/console/src/app/logs-pane.ts
  - id: openwiki-source-7d1827db90878806fce7f665
    resource: repo://web/console/src/app/overview.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-a8de0b344ee1b94debd82756
    resource: repo://web/console/src/app/rule-order.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-ce139177b87c4edc539511ad
    resource: repo://web/console/test/ops/backends-model.mjs
  - id: openwiki-source-ccd7d0840471dc7fb9de1250
    resource: repo://web/console/test/ops/flow-device.mjs
  - id: openwiki-source-6884df54825721af70dd9b19
    resource: repo://web/console/test/ops/group-default.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Console Data Flow & Live Monitoring

The console is a pure browser client: it calls each router's `clash_api`
directly (REST + WebSocket) using a key held only in browser storage, and calls
the 99 admin service for server-side state such as the backend registry, config
reads/writes, the LAN client roster, the shared pool, and device-icon
overrides. This page traces those paths, the one shared connection poller, and
the three live monitoring surfaces — **overview charts**, the **connections
browser**, and the **flow animation** — including their cadences, merge sources
and persisted state.

## Data sources and cadences

| Source | Transport / endpoint | Cadence | Main consumers |
|---|---|---|---|
| Backend registry | `localStorage` `clashBackends` / `vaultKey`; `GET/POST /backends` (`X-Vault-Key`, SQLite kv `ui_backends`) | startup, save/remove | `BackendsService`; server order/names are authoritative, keys stay local |
| `clash_api` REST (browser direct) | `/version`, `/proxies`, `/connections`, `/rules`, `/configs`; `Authorization: Bearer <keyFor(backend)>` | per consumer (see below) | `ClashService` |
| `clash_api` WebSocket (browser direct) | `/traffic`, `/memory`, `/connections`, `/logs?level=...`; token in `?token=` | engine-pushed | Overview (3 sockets), Flow mini-charts (2 sockets), Logs pane (1 socket) |
| 99 admin reads | `/router/config`, `/router/clients`, `/router/apistatus`, `/client-icons` | 30 s / 30 s / 30 s / once at mount | Flow animation, Overview |
| 99 persistence writes | `/backends`, `/pool`, `/client-icons`, `/router/config/write` | startup or user action | Backend registry, shared pool, device icons, "set as default" |

`ClashService` strips trailing slashes from the backend API URL. REST requests
carry `Authorization: Bearer` with `BackendsService.keyFor(backend)` (the
backend's own key, falling back to the global key); WebSocket URLs are built as
`ws://<host><path>?token=<keyFor(backend)>` because sing-box only accepts the
query parameter. Browser-direct calls require the page origin to be in the
router's CORS allowlist — see [Auth, Secrets & CORS](../concepts/auth-and-cors.md).

## Backend registry (`backends.service.ts`)

The registry has two persistence layers:

- **Browser:** the backend list is stored under `clashBackends` and the global
  key under `vaultKey` in `localStorage`. `load()` sanitizes bad entries,
  filters entries without an API URL, and seeds two default routers
  (`192.168.31.32:9090` and `172.16.8.1:9090`) when storage is empty or broken.
  Draft backends (`draft: true`) live only in memory and are marked `✎`; they
  disappear on refresh and are excluded from persistence.
- **Server:** names and API URLs are persisted through `GET/POST /backends`
  into SQLite kv `ui_backends`. On startup `syncFromServer()` reads the server
  list; `mergeRemoteBackends` keeps the server's names and order, re-attaches
  each browser's locally stored clash key by normalized API URL, and appends
  unsaved drafts at the tail. `pushToServer()` sends `toRemoteBackends`, which
  strips drafts, invalid URLs and **all keys** — the clash secret never leaves
  the browser. `POST /backends` validates http(s) APIs, deduplicates by API and
  mirrors each new display name into `routers.name` for the corresponding host,
  so SSH, version and DNS views see renames immediately.

`save()` / `remove()` update local state first; `saveAsync()` and `removeAsync()`
then push to the server and report whether the sync succeeded. A monotonically
increasing `pushEpoch` makes `syncFromServer()` discard a response that arrives
after a local edit started, preventing stale server order from overwriting a
newer local change. `keyFor()` is per-backend key first, global key second;
`vaultKey()` and `vaultHeaders()` provide the `X-Vault-Key` used by the 99
admin endpoints. The server-side normalization, auth gate and name mirroring
are covered by `service/backends_test.go`.

## The single connections poller (`LiveStatService`)

`LiveStatService` is the only **REST** `/connections` poller in the console. It
exists so the header stat bar, the connections browser and the flow animation
share one request chain instead of polling the same endpoint independently.
(Overview also receives `/connections` events, but over its own WebSocket stream
for the connection-count chart and totals; it does not use `LiveStatService`.)

```mermaid
flowchart LR
    LS["LiveStatService single REST /connections poller"]
    SNAP["snap signal: api, at, conns, count, down, up"]
    BP["backend-pane header stat bar (default 2000 ms)"]
    CN["Connections browser (default 2000 ms) plus ConnTracker"]
    FA["FlowAnim (1500 ms) plus buildFlow and stepActivity"]
    RO["RuleOrder hit counts (reads snap, no subscription)"]
    LS -->|"successful tick"| SNAP
    SNAP -->|"filter api equals backend"| BP
    SNAP -->|"filter api, skip at equals lastApplied, respect pause"| CN
    SNAP -->|"filter api, skip at equals lastApplied"| FA
    SNAP -->|"filter api, countRuleHits"| RO
    BP -.->|"subscribe 2000 ms"| LS
    CN -.->|"subscribe 2000 ms"| LS
    FA -.->|"subscribe 1500 ms"| LS
```

*Fan-out from the single `LiveStatService` poller: every consumer filters snapshots by backend API and de-duplicates by the sample timestamp (`at`), except the header stat bar which only projects the latest values.*

Mechanics worth knowing when diagnosing updates:

- **Subscription and min-interval chain:** `subscribe(backend, intervalMs)`
  refcounts one subscription entry, bumps the epoch, reschedules the single
  timer, and immediately fires a tick so consumers do not wait for the first
  interval. `schedule()` computes the next delay as the **minimum** of all
  active subscription intervals (header 2 s, connections 2 s, flow 1.5 s; the
  flow tab therefore makes the whole chain 1.5 s while mounted). Unsubscribing
  removes the entry, bumps the epoch, reschedules, and clears `snap` to `null`
  when the last subscriber leaves.
- **Backend selection assumption:** `tick()` polls the backend of the **most
  recently registered subscription**; all active subscriptions are expected to
  target the same backend. The shell renders only one backend panel at a time,
  which is what makes the shared chain valid.
- **Snapshot identity:** each success publishes
  `{api, at: Date.now(), conns, count, down, up}` where `down`/`up` are summed
  over the connection list. Consumers compare `s.api` to their own backend and
  skip a snapshot whose `at` equals their `lastApplied`, so Angular signal
  replay or multiple reads cannot apply the same sample twice. On first load
  `at` is 0 and every consumer accepts the first snapshot.
- **Overlap and error handling:** a `busy` guard skips a tick while a request is
  in flight and still reschedules (no broken chain). In-flight responses from
  an older subscription epoch are discarded. Errors set `err` (with a distinct
  message for HTTP 401) and the next success clears it. `refresh()` passes
  `force=true` and bypasses both the timer and the hidden-tab gate for an
  immediate manual pull; `backend-pane.refreshAll()` also calls it.
- **Hidden-tab behavior:** a normal tick is skipped while
  `document.visibilityState !== 'visible'`; `visibilitychange` calls `tick()`
  immediately when the tab becomes visible again, providing catch-up. The
  connections browser's 1 s clock and the flow animation's config/clients/delay
  timers also return early while hidden. Overview's chart WebSockets are not
  visibility-gated.

When changing the backend or the effective clash key, Connections (`api|keyFor`)
and Overview (`api|keyFor`) reset their trackers, close sockets and re-subscribe;
FlowAnim resets on `api|globalKey` and re-subscribes at 1.5 s.

## Monitoring surface 1: Overview charts (`overview.ts`, `area-chart.ts`)

Overview combines three `clash_api` WebSocket streams with REST snapshots:

- **WebSocket streams** (opened on backend change, closed on destroy):
  `/traffic` updates the current download/upload rates and appends one point to
  `downPts`/`upPts`; `/memory` updates `memInuse` and `memPts`; `/connections`
  updates the active count, totals (`downloadTotal` / `uploadTotal`) and
  `connPts`. Each series keeps a ring of the latest `MAX_POINTS = 600` samples
  (about 10 minutes at 1 s). A single malformed message is ignored; a socket
  error sets the error banner and there is no automatic reconnect — switching
  sub-tabs destroys and recreates the component.
- **Bucketed chart window:** raw 1 s samples are averaged into `BUCKET_SECONDS
  = 2` cells, right-aligned with leading `null` cells. Windows are 1 / 5 / 10
  minutes (default 10), giving 30 / 150 / 300 cells. `AreaChartComponent` draws
  line mode (3-point smoothing, Catmull-Rom curves, 0.6 px stroke) or bar mode
  (mirrored up/down for the rate chart).
- **Rate scale:** fixed full scale by default, using `bandwidth` in Mib/s
  (default 1000, editable, clamped 1–1,000,000, persisted in
  `localStorage` key `rateBandwidthMib`), or automatic scaling from the window
  peak. Editing the bandwidth switches back to fixed scale.
- **History cache:** every 2 s and on destroy/backend switch, the four series
  plus `win` and `mode` (line/bar) are written to `localStorage` under
  `sbmHist:<backend hostname>` (falling back to the raw API string). `loadHist`
  restores the cache only if it is younger than 600 s, so stale data is not
  presented as current.
- **REST side channels:** `GET /configs` loads the current mode and mode list;
  `GET /proxies` runs every 5 s for groups and node delays; `GET
  /router/apistatus` runs every 30 s for sing-box API uptime/goroutines/connections
  and degrades silently when the router has no API service. The mode selector
  sends `PATCH /configs` after a confirmation and is the only writable runtime
  field. "Test all" delays are measured concurrently at 6 and stored with a
  timestamp so stale `/proxies` history cannot overwrite a fresh manual result.

## Monitoring surface 2: Connections browser (`connections.ts`, `connections-model.ts`)

The connections browser consumes snapshots from `LiveStatService` and keeps all
diff state in `ConnTracker` (`connections-model.ts`):

- **Three views:** Active, Closed and All. `clash_api` returns only active
  connections, so Closed is derived locally by diffing adjacent snapshots: a
  connection present in the previous snapshot but absent now is marked closed
  with rates zeroed and age/idle frozen at its `lastSeen`. Closed rows are
  sorted by `lastSeen` and capped at `CLOSED_LIMIT = 500`; a connection id that
  reappears after being closed starts fresh with zero rates.
- **Rates and idle:** for a connection present in both snapshots, rates are
  byte deltas divided by elapsed time with a 0.2 s lower bound to avoid spike
  amplification; a positive byte delta refreshes `moveAt`, which drives idle
  time. `ageSec` counts to now while active and stops at `lastSeen` when closed;
  the table displays idle as `—` when under 60 s or when closed.
- **Search and filters:** whitespace-separated search terms are each compiled as
  case-insensitive regular expressions (AND across terms, OR across fields of a
  row); an invalid regex falls back to an escaped literal. The quick-hide regex
  (default `direct|dns-out`, toggle persisted) hides matching rows and reports a
  hidden count. Filters also cover source IP, network, outbound, minimum age,
  idle-only, grouping by eight fields, and sorting by any column (numeric
  columns by raw value, text with numeric-aware locale compare, stable by id).
- **Fetching and pause:** Connections subscribes at the default 2 s interval and
  applies a snapshot only when `s.api` matches the backend and `s.at` differs
  from `lastApplied`. With auto-refresh paused, polling continues for the header
  and other consumers; only snapshot application is frozen. The header refresh
  button or the browser's refresh calls `LiveStatService.refresh()` and applies
  the result synchronously. A 1 s local clock updates age/idle readouts.
- **Persisted view state:** tab, visible columns and order, sort, search scope,
  quick-hide regex and toggle, auto-refresh, group field, chain direction and
  full-chain toggle are persisted in `localStorage` (`connTab`,
  `connColumns`, `connSort`, `connScopeAll`, `connHideRe`, `connHideOn`,
  `connAuto`, `connGroupBy`, `connChainDir`, `connFullChain`). Closed rows and
  filter selections are in-memory only and reset when the backend/key changes.
- **Kill actions:** single kill, filtered batch (concurrency 6) and kill-all
  send `DELETE /connections/{id}` or `DELETE /connections`, animate affected
  rows for about 0.5 s and then re-pull; kill-all reports how many new
  connections appeared because LAN devices normally reconnect immediately.

## Monitoring surface 3: Flow animation (`flow-anim.ts`, `flow-*.ts`)

The flow view merges static topology and several live sources into a six-column
band model. It subscribes to `LiveStatService` at `SAMPLE_MS = 1500` and ignores
snapshots whose `api` does not match or whose `at` was already applied.

```mermaid
flowchart TD
    CFG["config.json via /router/config every 30 s"] --> STAT["buildStatic: rule tiles, groups, node rows"]
    CONN["LiveStatService snapshot every 1.5 s"] --> FLOW["buildFlow"]
    CLI["client roster /router/clients every 30 s"] --> FLOW
    DEL["delay history /proxies every 5 s"] --> FLOW
    ACT["stepActivity byte growth from adjacent snapshots"] --> FLOW
    ICON["device icon overrides local cache plus /client-icons"] --> FLOW
    STAT --> FLOW
    FLOW --> PC["pc: devices"]
    PC --> RT["router: one node"]
    RT --> RULE["rule: bucket or condition tiles"]
    RULE --> GRP["group: selector / urltest"]
    GRP --> NODE["node: one row per group member"]
    NODE --> CLOUD["cloud: internet"]
    RULE -.->|empty chains short-circuit| CLOUD
```

*Flow sources and columns: config defines the skeleton, live connections add counts and paths, and connections with no chain skip the group and node columns.*

### Merge sources and cadences

| Source | How and when |
|---|---|
| Static topology | `GET /router/config` (99 SSH read) every 30 s, parsed by `buildStatic`; failure falls back to `emptyStatic` and shows "real-time only" (`stat.ok = false`). `/version` supplies the router sub-label. |
| Connections | `LiveStatService` at 1.5 s; counts, paths, source devices, targets and rule hits. |
| Client roster | `GET /router/clients?host=` every 30 s -> `ip -> {mac, name}`; failure keeps the previous roster, and without a roster column ① groups by source IP. |
| Delays | `clash_api GET /proxies` every 5 s; last `history[].delay` per node and Selector/URLTest runtime `type`/`now`; failure keeps previous values. |
| Byte activity | Local only: `stepActivity` compares each connection's cumulative bytes with the previous snapshot. A new or growing connection marks every edge/node on its path active until `now + IDLE_MS` (4000 ms); structural edges never become active. |
| Device icon overrides | Loaded once at mount from `GET /client-icons`, mirrored to `localStorage` and updated on each manual choice; see below. |
| Mini-charts | Two separate WebSockets (`/traffic`, `/memory`) keep 60 one-second points (about 1 minute), reconnect 3 s after close, and are closed on reset/destroy. |

`FlowAnim.apply()` runs `buildFlow` once to obtain per-connection paths, calls
`stepActivity` to update active edges/nodes, then re-applies marks via
`markActive`. Only new or byte-growing connections emit a fish particle; long
connections re-emit at most every `REEMIT_MS = 2600`, particles live
`PARTICLE_MS = 1800` with at most 180 on screen, and seen connection ids are
forgotten after `SEEN_TTL_MS = 120000` without a sighting. Config, roster and
delay changes call `rebuild()` with the last connection sample so the diagram
updates immediately without waiting for the next poll.

### Six-column semantics and bands

`FLOW_COLS` is ordered `pc -> router -> rule -> group -> node -> cloud`:

| Column | Rendering and cap |
|---|---|
| `pc` (devices) | Connections grouped by `sourceIP`; when the roster has that IP the key becomes the client's MAC, merging multiple IPs per MAC. Capped at 8, count-sorted. Shows device icon, name/MAC/IP and connection count; an empty flow shows one placeholder "本机" node. |
| `router` | Exactly one node named after the backend hostname (fallback backend name, then `sing-box`), with engine version and total connection count. |
| `rule` | `buildStatic` aggregates `route.rules` and `route.final` by `outbound[ruleTag]`; a rule-set rule becomes one tile per `rule_set` bucket, other rules a condition tile. Static tiles show configured structure; dynamic tiles appear for rule labels absent from config (for example when config failed to load). Capped at 80 and banded by target group. |
| `group` | One card per selector/urltest group from config; badge reflects type/name; average delay comes from its member rows. An extra `-` band/card ("直连 / 拦截") is created when group-less rules or outbounds exist. Capped at 48. |
| `node` | One row per `(group, member)` pair, so a node in several groups appears in each; group members are marked nested and non-group outbounds referenced by rules appear under `-`. Static rows keep config order; dynamic rows are appended. Delay dot comes from `/proxies` history. Capped at 400, rows scroll inside the canvas. |
| `cloud` | Exactly one "互联网" node; count is all connections and the tooltip lists up to 12 targets derived from `host`, `sniffHost` or `destinationIP`. |

A band is one horizontal stripe per group (plus the direct/block stripe); bands
align rule tiles, group cards and member rows. Edges connect consecutive path
keys, with structural edges derived from config (rule tile -> group, group ->
node row) so the topology is visible even with zero live connections. A
connection whose `chains` is empty short-circuits from the rule column straight
to the cloud column. Hover highlights the node's edges and neighbors, emphasis
mode dims inactive paths, and the view offers 100% (scrollable) or fit-to-width
scaling, fullscreen, and click actions: rule/group cards emit edit events, node
tiles open a card with activate (`PUT /proxies`), set-default, and delay-test
actions, and an empty config still renders the live-only fallback.

### Device icons and overrides

Column ① derives a device type at render time:

- **Automatic inference:** hostname patterns are tested in the order PC,
  router, tablet, phone; if the hostname does not decide, an IP matching another
  managed backend's hostname is treated as a router, and a nameless LAN gateway
  `*.1` address is treated as a router; everything else defaults to `pc`. The
  tooltip reports the inferred type and reason.
- **Manual override precedence:** overrides are keyed by lowercase MAC or IP;
  resolution checks MAC first, then any IP, then falls back to inference. The
  tile card shows manual vs automatic status, the automatic type and reason, and
  lets the user pick `pc` / `phone` / `tablet` / `router` or restore automatic.
- **Persistence:** choices update the local cache `sbm.clientIcons.v1`
  immediately and are saved through `POST /client-icons` (99 SQLite kv
  `client_icons_v1`, auth via `X-Vault-Key` or session). `GET /client-icons`
  returns `{saved, items}`; the server normalizes keys/values to lowercase,
  drops blank/`auto` entries, rejects types other than the four supported ones,
  and caps the map at 2000 entries. On mount, if the server has saved entries
  they replace the local cache; if the server has no record (`saved: false`)
  and local overrides exist, the console pushes the local map up as a one-time
  migration. A failed save shows an error toast while the in-memory/local
  choice remains active.

`web/console/test/ops/flow-device.mjs` covers inference, override precedence
and the rendered icon/tint for these cases.

## Log stream (`logs-pane.ts`)

The logs sub-tab opens a single WebSocket to `/logs?level=<debug|info|warn|error>`
(token in the query string). It clears its buffer on connect, parses JSON
`{type, payload}` messages (falling back to plain text), keeps the last 300
lines in memory, and auto-scrolls only while the view is pinned to the bottom.
Pause stops appending without closing the socket; changing level or backend
reopens it; leaving the tab or destroying the component closes it. Log text is
not persisted.

## Live monitoring cadence and persisted state at a glance

| Surface | Polling / streaming cadence | Persisted state |
|---|---|---|
| Header stat bar (`backend-pane.ts`) | `LiveStatService` default 2 s subscription; projects `liveStat()` for count/down/up | none |
| Overview (`overview.ts`) | 3 WebSockets (engine ~1 s); `/proxies` 5 s; `/router/apistatus` 30 s; history save every 2 s | `sbmHist:<hostname>` (4 series, window, chart mode, timestamp); `rateBandwidthMib` |
| Connections (`connections.ts`) | `LiveStatService` default 2 s subscription; local clock 1 s; manual refresh/on-demand | 10 `conn*` view-preference keys; closed rows only in memory |
| Flow (`flow-anim.ts`) | `LiveStatService` 1.5 s; config 30 s; roster 30 s; delays 5 s; mini WebSockets with 3 s reconnect | device overrides in `sbm.clientIcons.v1` and server `client_icons_v1`; other view state in memory |
| Logs (`logs-pane.ts`) | one `/logs` WebSocket, level-switch reopen | none |

## Shared pool persistence flow

`SharedPoolService` is storage-agnostic: with no transport attached it writes
the pool to `localStorage` (`sbm.sharedPool.v2`, migrating from `v1`). The root
shell attaches `PoolApiService` (`GET/POST /pool`) at startup, making SQLite kv
`shared_pool_v2` authoritative. When the server reports `saved: false` and the
browser has legacy local data, the first sync pushes it up once; a mutation
epoch discards an in-flight fetch that would overwrite newer edits, and
`queuePush()` serializes/coalesces rapid saves with a dirty loop rather than
debouncing by time. A failed push writes a local fallback copy and sets
`retrySync()` eligibility; `syncState` (`local` / `loading` / `saving` /
`synced` / `error`) drives the panel badge. Full record shape, VPS projections
and rule-pool semantics live in [Shared Node & Rule Pool](../concepts/shared-node-pool.md).

## Write paths from the UI

| Action | Request / mechanism | Notes |
|---|---|---|
| Switch a selector member | `PUT /proxies/{group}` with `{name}` | Selector only; URLTest returns 400. Runtime only — lost on restart. Used by the groups tab and the flow node card. |
| Set as default (flow node card) | `setGroupDefault` writes `outbounds[tag].default` in the config text, then `POST /router/config/write`, then `PUT /proxies` | `writeConfig` rechecks `expectSha` (409 STALE), runs `sing-box check` (422 on failure), backs up and replaces the file without restarting. The follow-up `PUT /proxies` makes the runtime match immediately; if that switch fails the written default is kept and the message distinguishes the two outcomes. Serialization preserves key order and 2-space formatting. |
| Change mode | `PATCH /configs` `{mode}` | The only writable runtime config field; confirmed first. |
| Delay probe | `GET /proxies/{name}/delay?timeout=3000&url=http://www.gstatic.com/generate_204` | Single probe from overview/flow, or "test all" with concurrency 6. |
| Kill connections | `DELETE /connections/{id}` or `DELETE /connections` | Single, filtered batch (concurrency 6), or all; confirmed for batch/all. |
| Save backend list | `POST /backends` with key-stripped items | Server mirrors names to `routers.name`. |
| Save device icons | `POST /client-icons` with the override map | Server validates types and the 2000-entry cap. |
| Save shared pool | `POST /pool` with the full node/rule state | Coalesced push loop; see concept page. |
| Structured config edits | Staged draft -> check -> apply with `expectSha` | See [Router Config Apply Flow](router-config-apply.md). |

No live-monitoring surface writes router state except these explicit actions;
reading configs, connections, proxies, logs and rosters is side-effect free.

## Running without routers (`scripts/mock_clash.mjs`)

`scripts/mock_clash.mjs` starts a local fake `clash_api` and serves the built
console, so the connections browser and flow view can be exercised without a
router:

```bash
cd web/console && npx ng build --configuration development --base-href=/
node ../../scripts/mock_clash.mjs
# open http://127.0.0.1:8080/ ; backend address http://127.0.0.1:8080 ; any key
MOCK_PORT=8081 MOCK_CONNS=800 node scripts/mock_clash.mjs
```

It generates ~420 connections by default with sing-box 1.15 shapes, including
natural churn (12% short-lived), zombies that never grow bytes (8%), and
growing/stuck/killed dynamics; it serves REST `/version`, `/proxies`, `/rules`,
`/configs`, `/connections` (GET/DELETE), `/connections/{id}` (DELETE),
`/proxies/{tag}` (PUT) and `/proxies/{name}/delay`, plus admin fixtures for
`/router/config`, `/router/clients`, `/client-icons`, `/backends`, `/pool`,
`/share/health` and config-write/apply flows. It has no WebSocket upgrade
handler, so `/traffic`, `/memory`, `/connections` WS streams and `/logs` are
not available against the mock: overview curves, flow mini-charts and the log
pane need a real sing-box engine, while the connections browser, flow topology,
device icons and backend/pool persistence work fully. Env switches such as
`MOCK_PORT`, `MOCK_CONNS`, `MOCK_DIST`, `MOCK_DEBUG`, `MOCK_CHECK_FAIL`,
`MOCK_CONFIG_FAIL`, `MOCK_APPLY` and VPS flags control the fixtures.

## Focused verification

- `web/console/test/ops/` (run with `npm run test:ops` in `web/console`) bundles
  pure modules and checks `backends-model.mjs` (merge key preservation, draft
  retention, key stripping), `group-default.mjs` (set-default transform and
  rejection cases), `flow-device.mjs` (device inference, override precedence,
  icon/tint layout) and `shared-pool.service.ts` behaviors (pool nodes/rules
  sync).
- Go tests `service/backends_test.go`, `service/client_icons_test.go` and
  `service/pool_test.go` cover the `/backends`, `/client-icons` and `/pool`
  handlers, auth gates, normalization and `routers.name` mirroring.
- `scripts/mock_clash.mjs` is the acceptance fixture for the connections browser
  and flow data; see [Testing & Verification](../testing/verification.md).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — component and service layer map.
- [Auth, Secrets & CORS](../concepts/auth-and-cors.md) — why browser-direct calls need CORS and how keys flow.
- [Shared Node & Rule Pool](../concepts/shared-node-pool.md) — pool record, VPS projection, ping and batch apply.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the buckets shown on flow column ③.
- [Router Config Apply Flow](router-config-apply.md) — the staged config write/restart chain.
- [Testing & Verification](../testing/verification.md) — test suites and the mock acceptance mode.
