---
type: workflow
title: Console Data Flow
description: How the Angular console acquires and moves data — backend registry synced with the server, direct clash_api REST and WebSocket calls, a single LiveStat poller with fan-out, connection snapshot diffing, overview chart windows, the flow view's multi-source merge, pool persistence, and runtime/config write paths.
tags: [data-flow, clash-api, polling, websockets, connections]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-d80f1bd5562c8ddfd95e2987
    resource: repo://service/router_config_write.go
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
  - id: openwiki-source-a0db583273f1bec691e201fe
    resource: repo://web/console/src/app/connections-model.ts
  - id: openwiki-source-40f8024d06541d41fba152a4
    resource: repo://web/console/src/app/connections.ts
  - id: openwiki-source-428d375333727799a23380fe
    resource: repo://web/console/src/app/flow-anim.ts
  - id: openwiki-source-e2fb2d36e216167977c188e5
    resource: repo://web/console/src/app/flow-static.ts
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
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Console Data Flow

This page follows data from its sources into the console's views and back out through
writes. The console is a browser Angular app served by the 99 backend: some state is
read **browser-direct** from each router's clash_api, some is **proxied** through the
99 backend's own endpoints, and a few pieces are **dual-written** to browser
localStorage and server SQLite. See
[Angular Console Architecture](../architecture/console-frontend.md) for the service
layer and [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) for why direct
calls need CORS and how authentication differs per hop.

## Backend registry (`backends.service.ts`)

The registry of routers ("backends") is owned by `BackendsService`.

- Browser state lives in localStorage under `clashBackends` (list) and `vaultKey`
  (global secret). Per-backend key resolution is `keyFor`: a backend's own key wins,
  otherwise the global key is used; `vaultKey`/`vaultHeaders` supply `X-Vault-Key`
  to the 99 backend's `/router` / `/vps` / `/ssh` / `/share` / `/version` /
  `/publish` endpoints.
- `load()` cleans malformed entries and seeds two default routers (甲 · 主干 /
  乙 · 侧翼) when storage is empty or broken. `addDraft()` creates an in-memory
  draft (✎ marker) that is lost on refresh; `persist()` never writes drafts to disk.
  Editing a backend's key or API URL triggers auto-reload in the consumers.
- **Names and API URLs are also persisted server-side.** On startup the root
  component calls `syncFromServer()` (`GET /backends`); `mergeRemoteBackends` treats
  server order and names as truth, re-attaches this browser's localStorage keys by
  normalized API URL, and keeps unsaved drafts at the tail. Saves call
  `pushToServer()` (`POST /backends` via `toRemoteBackends`, key-stripped). The 99
  backend stores the list under SQLite kv `ui_backends` and mirrors each new name
  into `routers.name`, so SSH/version/DNS server-side views see renames immediately.
  **Secrets never leave the browser** — `/backends` carries only name and URL.
  An epoch counter (`pushEpoch`) makes an in-flight fetch abort if a local save
  happened meanwhile.

## Data sources and cadences

There are two distinct transport paths. **clash_api** is called directly by the
browser against each router's port 9090:
`version`, `proxies`, `connections`, `configs`, `rules`, plus per-connection
DELETE, `PUT /proxies` switching, `PATCH /configs` mode, and delay probes. REST
auth is `Authorization: Bearer <key>`; WebSocket endpoints
(`/traffic`, `/memory`, `/connections`, `/logs`) pass the token in `?token=`
(sing-box only reads the query parameter). The router's CORS whitelist must
include the console's origin. **99 backend endpoints** (same-origin, authenticated
by session cookie or `X-Vault-Key`) serve `/backends`, `/pool`, `/client-icons`,
`/router/clients`, `/router/config`, `/router/config/write`, `/subscribe/*`, and
others.

- **LiveStatService is the only `/connections` REST poller in the app.**
  Consumers call `subscribe(backend, intervalMs?)` and get an unsubscribe function.
  All subscribers to a backend share one timer chain, whose interval is the
  **minimum** of the requested intervals: header stats (`backend-pane`) and
  connections list 2 s, flow view 1.5 s. Each poll writes a `LiveSnapshot`
  tagged with `api` (so switching backends cannot cross data) and `at` (so
  re-delivered signals are de-duped), alongside `conns`, `count`, `down`, `up`;
  `busy` and epoch guards prevent overlapping/stale fetches. A hidden tab skips
  polling and catches up immediately on `visibilitychange`; the last unsubscribe
  stops the timer and clears the snapshot. 401 failures get a dedicated
  "key missing or wrong" message. `refresh()` forces an immediate poll (the
  connections page's refresh button).
- **Overview windows** use WebSocket samples at 1 s, bucketed into 2 s cells
  (1/5/10 minute windows → up to 300 cells), right-aligned with empty cells on
  the left. Four series (down/up rate, connection count, memory) plus view
  preferences are cached in localStorage per router host (`sbmHist:<host>`),
  written every 2 s and restored on return; caches older than 10 minutes are
  discarded. Bandwidth full-scale is editable (Mib/s, persisted) or auto-scaled
  to the window peak. `/configs` supplies mode and mode-list; `/proxies` supplies
  groups and latencies (5 s poll) and "test all" probes nodes with concurrency 6.
  A separate 30 s `RouterService.apiStatus()` call enriches the card with
  sing-box API runtime stats and silently degrades if unavailable.
- **Flow view (`flow-anim.ts`) merges several sources** into the six-column band
  model (device, router, rule group, node, delay, cloud): static topology from
  `GET /router/config` (`buildStatic`, 30 s), connection snapshots from
  LiveStatService (1.5 s), a LAN client roster from `GET /router/clients`
  (IP → MAC/name, 30 s), node delays and group runtime state from
  `clash_api /proxies` (5 s), plus byte-driven activity computed from each
  snapshot via `stepActivity`/`markActive`. Each loader checks the backend and
  epoch after its `await`, so a stale response is discarded. The ① column's
  device icons are inferred at runtime from the roster; manual overrides are
  persisted via `GET/POST /client-icons` (SQLite kv `client_icons_v1`, max 2000
  entries, values limited to `pc`/`phone`/`tablet`/`router`/`auto`) so they
  survive refreshes and browsers. If the server has no saved map, local
  overrides are uploaded on load; `auto` deletes an entry.
- **Rule-order hit counts** in `rule-order.ts` read the same LiveStat snapshot
  (filtered by `api`) rather than polling `/rules`. `GET /rules` is a read-only
  runtime mirror and is deliberately not used for the editable ordering table,
  which reads the config/draft instead.

```mermaid
flowchart TD
    CFG["static config GET /router/config 30s"] --> FM["flow view six-column band model"]
    CONN["connections REST via LiveStatService 1.5s"] --> FM
    CLI["LAN clients GET /router/clients 30s"] --> FM
    DEL["node delays GET /proxies 5s"] --> FM
    ACT["byte activity from snapshots"] --> FM
    ICON["client icon overrides GET POST /client-icons"] --> FM
    FM --> SIX["device router rule group node delay cloud"]
```

*Connections, static config, LAN clients, node delays and byte activity merge into
the six-column flow model; client icon overrides decorate column ①.*

## Connection snapshot diffing (`connections-model.ts` / `connections.ts`)

`ConnTracker.apply` diffs adjacent snapshots into three tiers — 活跃 / 已关闭 /
全部. Because clash_api returns only active connections, "closed" rows are inferred
when an id disappears from a snapshot. Rates are byte deltas divided by the
interval (with a 0.2 s floor to avoid spikes), idle time is measured from the last
byte growth, and closed connections freeze their age/idle/rate at last-seen time.
At most 500 closed rows are kept (`CLOSED_LIMIT`), newest first. The connections
component replaces its whole row set per snapshot and de-dupes on `at`; pausing
auto-refresh stops *applying* snapshots (the shared header and flow view keep
their data) while "refresh" and backend switches force one through.

Search compiles each space-separated token as an independent case-insensitive
regex, AND-ed across tokens and OR-ed across the scoped fields, with a literal
fallback for invalid regexes. Quick-hide uses a default `direct|dns-out` regex
and reports its own hit count. Sorting is numeric on raw values for numeric
columns; grouping (src/rule/outbound/chains/net/type/host/process), visible
columns, scope, sort, hide, tab and chain direction all persist in localStorage.

## The shared pool's persistence flow

`SharedPoolService` is storage-agnostic and deliberately free of Angular DI so
it can be unit-tested with `new SharedPoolService()`. It keeps `nodes` and `rules`
signals and writes to browser localStorage (`sbm.sharedPool.v2`, with v1 fallback)
until a `PoolRemoteTransport` is attached. The root component attaches
`PoolApiService` and calls `syncFromServer()` at startup; from then on the server
side (`GET/POST /pool`, SQLite kv `shared_pool_v2`) is authoritative. On the first
fetch where the server has no record, a one-time migration pushes local-only
legacy state up. Saves are dirty-debounced with a mutation/push epoch guard so a
stale response cannot overwrite newer state; a failed push writes a local
fallback and sets `syncState` to `error` for manual retry. `syncState`
(`local`/`loading`/`saving`/`synced`/`error`) drives the shared panel's status
badge. The same-origin server also projects managed VPS entries into the pool read
path but strips them from saves so the VPS ledger stays the single copy. Pool
semantics (node dedup, rule-set-only sharing, drift detection) belong to the
[Shared Pool concept](../concepts/shared-pool.md) and are not duplicated here.

## Write paths from the UI

- Selector switch `PUT /proxies` is **runtime only** — it is lost on restart;
  sing-box accepts only `Selector` groups (URLTest returns 400). The flow view's
  "激活" uses this, optimistically updating group state then reloading delays.
- **「设置为默认」** (`flow-anim.ts` `defaultPick` + `group-default.ts
  setGroupDefault`) is a two-part gesture. It reads config, sets
  `outbounds[tag].default` while preserving JSON key order, validates with
  sing-box check, writes via `POST /router/config/write` (backup + atomic
  replace, **no restart** — see [Router Config Apply Flow](router-config-apply.md)),
  then immediately does a `PUT /proxies` so runtime matches. A failed runtime
  switch does **not** roll back the persisted default and is reported distinctly.
- `PATCH /configs` mode (the only writable runtime config field, requires
  confirmation), single-node delay probes, and connection kills — single
  (`DELETE /connections/<id>`), filtered (concurrent per-id kills with
  confirmation and a "no filters = disconnect all" warning), and all
  (`DELETE /connections`, with a post-kill poll explaining device reconnects).
- Manual device-icon changes go through `POST /client-icons` as above.

Structured config edits take the staging/apply chain instead — see
[Router Config Apply Flow](router-config-apply.md).

## The shared panel's three subscribe tabs

The shared editing panel (`shared-panel.ts` / `shared-panel.html`) is not limited
to the two pool sub-pages: it exposes **three** sub-tabs, each with its own source
selection and data path.

1. **① 共享节点池** — drag router nodes into the pool; pool entries drag back
   onto same-name node rows (same-server near-matches require confirmation;
   no new nodes are created).
2. **② 共享规则池** — drag a router's group name (with its whole rule_set set)
   into the pool; "apply to this router" unifies only rule_set references,
   leaving outbound/node choices per router. Backing store is the shared pool
   above.
3. **③ 订阅制作** — composes a client config from shared nodes/rules on a canvas
   (graph or Monaco JSON preview), then `SubscribeService` saves it through
   same-origin `/subscribe/save`, lists it via `/subscribe/list`, reads content
   from the public read-only `/subscribe/<name>.json`, and deletes via
   `DELETE /subscribe/<name>`. Entering this tab lazily loads the subscription
   list and rule buckets and seeds an empty canvas from the current template.
   Saved subscriptions live in the storage share, not in SQLite. See
   [Publish Subscription Workflow](publish-subscription.md) and
   [Rule-Set Bucket Model](../concepts/rule-set-buckets.md).

## Focused tests

- Go: `service/backends_test.go` (normalization/de-dup of backend lists),
  `service/pool_test.go` (pool kv normalization and API handlers),
  `service/client_icons_test.go` (authentication, value validation, 2000-entry
  cap), `service/router_config_write_test.go` (check/backup/write, no restart).
- Frontend pure logic lives in `connections-model.ts`, `group-default.ts`,
  `flow-model.ts` and `shared-pool-model.ts` (no DOM/Angular DI) so it is
  unit-testable in Node; see [Verification](../testing/verification.md) for the
  harness.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the service layer.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why direct calls need CORS.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the tiles on ③.
- [Shared Pool](../concepts/shared-pool.md) — pool data model and persistence details.
- [Remote VPS Management](../concepts/remote-vps.md) — where the pool's endpoint entries come from.
- [Router Config Apply Flow](router-config-apply.md) — the staging chain for config edits.
- [Publish Subscription Workflow](publish-subscription.md) — the subscription save path.
