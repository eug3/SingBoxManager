---
type: workflow
title: Console Data Flow
description: How the Angular console moves data — backend registry synced with the server, browser-direct clash_api REST/WebSocket calls, the single LiveStatService poller and its fan-out, connection snapshot diffing, overview chart windows, the flow view's multi-source merge, and runtime and config write paths, with pool/subscribe/simulation delegated to their own pages.
tags: [data-flow, clash-api, polling, websockets, connections, console]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-2541a020161330e859517d60
    resource: repo://service/backends_test.go
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-7d0334dd05bd55fb75417ba5
    resource: repo://service/client_icons_test.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-2c165278eeb3d2f159ad83ff
    resource: repo://service/router_config_write_test.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
  - id: openwiki-source-6536b78230930716231c6404
    resource: repo://web/console/src/app/backends-model.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-623c03abf57a8c4c0d33a8f6
    resource: repo://web/console/src/app/clash.service.ts
  - id: openwiki-source-661204de31f49a448950d3d0
    resource: repo://web/console/src/app/config-draft.service.ts
  - id: openwiki-source-a0db583273f1bec691e201fe
    resource: repo://web/console/src/app/connections-model.ts
  - id: openwiki-source-40f8024d06541d41fba152a4
    resource: repo://web/console/src/app/connections.ts
  - id: openwiki-source-428d375333727799a23380fe
    resource: repo://web/console/src/app/flow-anim.ts
  - id: openwiki-source-3f5169172349204e51b3382b
    resource: repo://web/console/src/app/flow-types.ts
  - id: openwiki-source-5124bd96361aa99b1c10fb78
    resource: repo://web/console/src/app/group-default.ts
  - id: openwiki-source-585adc977f44b0fe991c4981
    resource: repo://web/console/src/app/live-stat.service.ts
  - id: openwiki-source-7d1827db90878806fce7f665
    resource: repo://web/console/src/app/overview.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-a8de0b344ee1b94debd82756
    resource: repo://web/console/src/app/rule-order.ts
  - id: openwiki-source-8d61837777fc6cc4f2bbb4a6
    resource: repo://web/console/src/app/rule-simulator.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Console Data Flow

The console has two network boundaries. **Browser-direct `clash_api`** calls go
from the browser to each router's `:9090` (REST with `Authorization: Bearer`,
WebSocket with `?token=`) and need the router's CORS whitelist to include the
console origin. **Same-origin `/...` calls** go to the 99 admin service (`:9099`),
authenticated by the login cookie or `X-Vault-Key` from
`BackendsService.vaultHeaders()`. The service owns SSH orchestration, SQLite
persistence and file storage; the browser owns the clash secrets and view state.
See [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) for the auth split.

## Backend registry (`backends.service.ts`)

`BackendsService` seeds two default routers when `clashBackends` is empty or
unparseable, cleans invalid entries on load, and stores the global key in
`vaultKey`. `keyFor(b)` prefers a backend's own key and falls back to the global
key; `vaultHeaders(b)` turns that key into `X-Vault-Key` for every same-origin
service. `addDraft()` appends a memory-only `draft: true` entry (✎ tab marker,
lost on refresh), while `persist()` never writes drafts. Changes to the backend
address or effective key re-trigger each pane's load effects.

Names and API URLs are also persisted server-side via `GET/POST /backends`
(SQLite `kv` key `ui_backends`, keyed by host -> `routers.name` so SSH/version/DNS
views see renames):

- `App` calls `syncFromServer()` at startup. `mergeRemoteBackends` takes the
  server's order and names as truth, re-attaches this browser's locally stored
  key by normalized API URL, and keeps unsaved drafts at the tail. An epoch
  guard (`pushEpoch`) discards a fetch that raced with a local save/remove.
- `saveAsync` / `removeAsync` persist locally first, then `pushToServer` sends
  `toRemoteBackends` (drafts and invalid URLs dropped, **keys stripped**). Keys
  never leave the browser; a failed push reports `synced: false` without losing
  the local edit.

```mermaid
flowchart LR
    LS["localStorage clashBackends + vaultKey"] --> BS["BackendsService"]
    BS -->|"GET/POST /backends names and APIs only"| S99["99 service: kv ui_backends and routers.name"]
    BS -->|"keyFor and vaultHeaders"| CS["ClashService browser direct"]
    BS -->|"vaultHeaders"| RS["RouterService, PoolApiService and peers"]
    CS -->|"REST Bearer + WS query token"| RT["router clash_api :9090"]
    RS -->|"same-origin /router and /pool"| S99
```

*Backend keys stay in the browser while names/APIs sync to the 99 service; both
`ClashService` and same-origin services consume `keyFor`.*

## Browser-direct clash_api (`clash.service.ts`)

`ClashService` strips trailing slashes from `b.api` and sends REST requests
directly to the router: `/version` (also the connectivity/key probe),
`/proxies`, `/connections`, `/rules`, `/configs` (read mode/mode-list), plus
`PUT /proxies/<group>` `{name}`, `PATCH /configs` `{mode}`,
`GET /proxies/<name>/delay?timeout=3000&url=http://www.gstatic.com/generate_204`,
`DELETE /connections/<id>` and `DELETE /connections`. `wsUrl` builds
`ws://<host><path>?token=<keyFor(b)>` because sing-box only reads the query
parameter; `logsUrl` adds `level`. WebSockets in use are `/traffic`, `/memory`,
`/connections` (overview), `/logs` (logs pane) and `/traffic` + `/memory`
(flow mini-charts). Because every call is browser-direct, an untrusted origin
fails at the router's CORS check rather than at the 99 service.

`RouterService` is the separate same-origin client for `/router/*` and
`/client-icons` config work: `X-Vault-Key`
uses `keyFor(b)` (or `vaultKey()`), and `host(b)` extracts the hostname from
`b.api` as the `host` query/body parameter. `ConfigDraftService` sits on top
of it as the global in-memory config draft: `load(backend)` caches
`originalText`, `originalSha` and `baseDoc`; dialogs `stage(doc)`; `save`
pre-checks SSH credentials, calls `serializeConfig` (preserving original
indentation/line endings) and `router.apply(expectSha)`, then re-reads the base
with 3 retries that degrade to `warn` rather than a false "save failed". The
config-pane has its own staging/review flow; see
[Router Config Apply Flow](router-config-apply.md).

## The single live-stat poller and its fan-out

`LiveStatService` is the **only** `/connections` REST poller in the console.
`subscribe(backend, intervalMs = 2000)` registers a consumer in a `subs` map
and returns an unsubscribe function; all consumers share one `setTimeout` chain
whose interval is the **minimum** across subscribers, polling the backend of
the most recent subscriber. Subscribe fires an immediate `tick()`, `refresh()`
forces one (connections "refresh" button), and `busy` prevents overlapping
fetches while still rescheduling. Each `LiveSnapshot` carries `api`, `at`
(`Date.now()`), `conns`, `count`, `down` and `up`; consumers filter by `api`
and de-duplicate by `at` so signal replay cannot double-process a snapshot.
`epoch` discards responses that raced with a subscribe/unsubscribe, a 401
becomes `'密钥未填或错误（401）'`, and the last unsubscribe clears `snap`.
While `document.hidden` fetches are skipped; `visibilitychange` triggers an
immediate catch-up on return.

Rechecked subscription cadences and consumers:

| Consumer | Requested interval | What it reads |
|---|---|---|
| `backend-pane.ts` header bar | 2 s (default) | `count`, `down`, `up` filtered by `api` |
| `connections.ts` list | 2 s (default) | `conns`/`at` -> `ConnTracker` |
| `flow-anim.ts` animation | 1.5 s (`SAMPLE_MS`) | `conns`/`at` -> `buildFlow` + `stepActivity` |
| `rule-order.ts` hit column | no subscription | reads `live.snap()` directly when the rules tab is rendered |

```mermaid
flowchart TD
    L["LiveStatService: sole /connections poller, min-interval chain, hidden-tab skip"] --> H["backend-pane header counts, 2s"]
    L --> C["connections.ts: ConnTracker.apply, 2s"]
    L --> F["flow-anim.ts: buildFlow and stepActivity, 1.5s"]
    L --> R["rule-order.ts: countRuleHits from snap"]
```

*One shared snapshot signal feeds the header bar, connection diffing, flow
activity and rule hit counts; the header/connections/flow subscriptions determine
the effective 1.5 s cadence.*

## Connections snapshot diffing (`connections.ts`, `connections-model.ts`)

`Connections` replaces its `rows` with `ConnTracker.apply(s.conns, s.at)` on
each new `at` (skipping snapshot application while `auto` is off; `refresh()`
bypasses that gate once). `ConnTracker` computes per-byte rates from the
difference between adjacent snapshots with a 0.2 s minimum `dt` to suppress
polling-jitter spikes, refreshes `moveAt` whenever download or upload grows
(idle = time since last byte growth), and turns vanished active ids into closed
rows with rates frozen at 0. Closed rows are capped at `CLOSED_LIMIT = 500`
(most recent `lastSeen` kept). Switching backend or effective key resets the
tracker and re-subscribes so old rows cannot leak across routers. Search uses
space-separated per-word regexes (case-insensitive AND, invalid regex falls
back to an escaped literal); view prefs (tab, columns, sort, filters, grouping,
pause) persist in localStorage. A 1 s `now` tick drives age/idle/rate decay;
single, filtered (concurrency 6) and all connection kills call
`DELETE /connections/<id>` / `DELETE /connections`, animate the killed rows out,
and re-pull — the all-kill toast explicitly reports immediate device reconnects.

## Overview chart windows (`overview.ts`)

Overview opens three `/traffic`, `/memory`, `/connections` WebSockets
(`clash.wsUrl`) and appends one sample per message into 1 s ring buffers of
`MAX_POINTS = 600` (10 minutes); bad messages are ignored per socket and
`onerror` surfaces a banner. `bucketize()` averages 2 s buckets into a fixed
right-aligned array of `windowMin * 60 / 2` cells (1/5/10 min -> 30/150/300
cells, nulls on the left), and `rateSeries`, `connSeries`, `memSeries` render
line or mirrored bar charts. `sbmHist:<host>` in localStorage caches the four
buffers plus window/chart mode every 2 s and on destroy; caches older than
10 minutes are discarded. Bandwidth full-scale is editable in Mib/s
(`rateBandwidthMib`, default 1000, clamped 1..1,000,000) for fixed scaling or
auto peak scaling. `GET /configs` seeds mode/mode-list, `GET /proxies` polls
groups/delays every 5 s (manual `testAll` uses concurrency 6 and protects fresh
manual results from stale `history`), and `GET /router/apistatus` polls every
30 s with silent degradation when the router's API service is disabled.

## Flow view multi-source merge (`flow-anim.ts`, `flow-model.ts`)

The six-column band view (① pc -> ② router -> ③ rule sets -> ④ groups ->
⑤ node rows -> ⑥ internet) merges four periodic sources plus byte activity into
`buildFlow`:

| Source | Cadence | Endpoint / owner |
|---|---|---|
| Static config skeleton | 30 s (`CFG_MS`) | `RouterService.config(b)` -> `buildStatic()` (③④⑤) |
| Live connections + byte activity | 1.5 s (`SAMPLE_MS`) | `LiveStatService` -> `buildFlow` + `stepActivity` (`IDLE_MS = 4000`) |
| LAN clients roster | 30 s (`CLIENTS_MS`) | `RouterService.clients(b)` -> IP -> MAC/name for ① |
| Node delays and group runtime | 5 s (`PROXIES_MS`) | `ClashService.proxies(b)` -> last `history[].delay`, Selector/URLTest, current member |
| Mini-chart traffic/memory (companion) | WebSocket, 3 s reconnect (`MINI_RETRY_MS`) | `/traffic` + `/memory` via `clash.wsUrl`, 60-point buffers |

Plus `/version` (best-effort subtitle) and the client-icon override map. All
interval timers skip when `document.hidden`, and `reset(b)` clears state,
restarts loops/sockets and re-subscribes when `b.api` or `globalKey()` changes.
`buildFlow` produces nodes/edges and per-connection paths; `stepActivity` keeps
edges/nodes lit for 4 s after the last byte growth; `markActive` attaches
active styling; `buildLayout` computes SVG geometry. Only connections with
growing bytes (or first appearance) spawn a particle (1.8 s travel,
`MAX_PARTICLES = 180`, long-lived connections re-emit every `REEMIT_MS = 2600`,
seen-ids expire after `SEEN_TTL_MS = 120_000`); `requestAnimationFrame` only
advances particles.

① device icons are inferred from hostname/MAC/IP/router-host membership by
`resolveClientDeviceType` (`flow-types.ts`), with manual overrides keyed by MAC
or IP. On mount `loadClientIcons()` reads `GET /client-icons` (SQLite `kv`
`client_icons_v1`, max 2000 entries), uploads local `sbm.clientIcons.v1` cache
only when the server has no saved map, and `setPcDeviceIcon()` writes both
localStorage and `POST /client-icons`; server-save errors are reported as a
toast while keeping the local view change.

```mermaid
flowchart TD
    CFG["static config 30s"] --> FM["flow view six-column band model"]
    CONN["connections 1.5s via LiveStatService"] --> FM
    CLI["clients roster 30s"] --> FM
    DEL["delay probes 5s"] --> FM
    ACT["byte activity from connections"] --> FM
    ICON["client-icons overrides"] --> FM
    FM --> SIX["pc router rule group node cloud"]
```

*Four periodic sources plus byte activity and device-icon overrides merge into
the six-column band model; DIRECT and block rules short-circuit straight to the
cloud column.*

## Write paths from the UI

- **Selector switch**: `ClashService.select` -> `PUT /proxies/<group>`
  `{name: member}` from the groups tab or flow pick card; only `Selector` groups
  accept it (`URLTest` returns 400). Runtime-only, lost on restart; the caller
  optimistically updates `now` and re-reads `/proxies`.
- **「设置为默认」**: `group-default.ts setGroupDefault` parses the config text
  and sets `outbounds[tag].default = member` for a `selector` group whose member
  list contains it (JSON.parse/stringify with 2-space indent preserves key
  order). `FlowAnim.defaultPick()` reads `GET /router/config`, calls
  `POST /router/config/write` with `expectSha = cfg.sha256` (server-side check
  + backup + atomic replace, **no restart**), then immediately calls
  `PUT /proxies` so runtime matches — "切过去 + 下次启动保持" in one gesture. A
  failed runtime switch does not roll back the written default and is reported
  distinctly. See [Router Config Apply Flow](router-config-apply.md).
- **Mode, delay, kill**: `PATCH /configs` `{mode}` (the only writable runtime
  field, confirmed via `ConfirmService`), `GET /proxies/<name>/delay`, and
  `DELETE /connections/<id>` / `DELETE /connections`.
- **Structured config edits** go through `ConfigDraftService` /
  `ConfigPane` staging and `POST /router/apply` (check, backup, replace,
  restart, health, rollback) rather than direct clash_api writes.

Server-backed data paths are deliberately separate from this browser-direct
read/write loop; follow their dedicated pages for their rules:

- [Shared Node Pool](../concepts/shared-node-pool.md) —
  `SharedPoolService` is storage-agnostic (DI-free for Node tests) and starts
  with browser localStorage; `App` attaches `PoolApiService`
  (`GET/POST /pool`, `X-Vault-Key`, SQLite `kv` `shared_pool_v2`) so the server
  becomes authoritative. On the first fetch with `saved: false`, legacy
  local-only data is pushed up once. Saves are dirty-queued with a
  `mutationEpoch` guard so stale sync responses cannot overwrite newer state;
  failed pushes write a local fallback and set `syncState`
  (`local`/`loading`/`saving`/`synced`/`error`) for the UI badge.
- [Subscription Compose](subscription-compose.md) — `SubscribeService` uses
  same-origin `GET /subscribe/list`, `POST /subscribe/save`,
  `DELETE /subscribe/<name>` and reads the public `/subscribe/<name>.json`
  (exempt from the login gate) to distribute composed client configs.
- [Rule Hit Simulation](rule-hit-simulation.md) — `RuleSimulator` posts the
  current (draft-preferred) config document plus a domain/IP target to
  `POST /router/rules/simulate`; nothing is written or restarted, and stale
  results are marked when the document changes.

## Focused tests

- `npm run test:ops` (`web/console/test/run-ops-tests.mjs`) esbuild-bundles
  Angular-free entries and runs `test/ops/*.mjs` in plain Node; relevant suites
  are `backends-model`, `group-default`, `flow-device`, `pool-nodes`,
  `pool-rules`, `pool-override` and `subscribe`.
- Go tests cover the server side of these flows: `service/backends_test.go`
  (normalization, host parsing, auth, `ui_backends` / `routers.name` sync),
  `service/client_icons_test.go` (normalization and 2000-entry cap),
  `service/router_config_write_test.go` (backup-before-install, sha verify,
  no restart, no busybox `install`), and `service/pool_test.go` / `service/subscribe_test.go`.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the service layer.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why direct calls need CORS.
- [Router Config Apply Flow](router-config-apply.md) — apply and no-restart write channels.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the tiles on ③.
- [Remote VPS Management](../concepts/remote-vps.md) — where the pool's endpoint entries come from.
