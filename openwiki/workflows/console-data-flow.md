---
type: workflow
title: Console Data Flow
description: How the Angular console gets and moves data — backend registry synced with the server, browser-direct clash_api (REST + WS), live-stat single-poller fan-out, connection snapshot diffing, overview chart windows, the flow view's five-source merge, the shared pool's server persistence with read-only VPS ledger projections, subscription composition with pool-refreshed node definitions and client-side rule_set validation, and mode/node/default writes.
tags: [data-flow, clash-api, polling, websockets, connections, shared-pool, subscriptions]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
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
  - id: openwiki-source-58d3a5fc5eed6b923fa47191
    resource: repo://web/console/src/app/flow-graph.ts
  - id: openwiki-source-3f5169172349204e51b3382b
    resource: repo://web/console/src/app/flow-types.ts
  - id: openwiki-source-585adc977f44b0fe991c4981
    resource: repo://web/console/src/app/live-stat.service.ts
  - id: openwiki-source-7d1827db90878806fce7f665
    resource: repo://web/console/src/app/overview.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Console Data Flow

## Backend registry (backends.service.ts)

localStorage keys `clashBackends` / `vaultKey`; per-backend key
falls back to the global key (`keyFor`); drafts are memory-only
(✎ marker, lost on refresh); key/api changes trigger auto-reload.
Default two routers are seeded when storage is empty/broken. Since
2026-11-29 the **names and API URLs are also persisted server-side**
(`GET/POST /backends`, SQLite kv `ui_backends`): on startup
`mergeRemoteBackends` takes server order/names as truth, re-attaches
this browser's locally stored keys by normalized API URL, and keeps
unsaved drafts at the tail; saves push the key-stripped list back
(`toRemoteBackends`) and the server mirrors new names into
`routers.name` so SSH/version/DNS views see renames instantly.
Keys never leave the browser.

## Data sources and cadences

- **clash_api REST** (browser-direct): `/version` `/proxies`
  `/connections` `/rules` `/configs`; **WebSocket**: `/traffic`
  `/memory` `/connections` `/logs` with `?token=` (sing-box only
  reads the query param); REST auth is `Authorization: Bearer`.
- **live-stat.service is the ONLY /connections poller**:
  subscribe/unsubscribe refcount, per-backend snapshots tagged `api`
  + `at` (consumers filter and de-dup by `at`), min-interval chain
  (header 2 s, connections 2 s, flow 1.5 s), hidden-tab skip with
  catch-up on return.
- **Overview windows**: 1/5/10 min (2 s per bucket, 300 cells at
  10 min), ws samples; hist cache per-router in localStorage;
  editable bandwidth full-scale.
- **Flow view five-source merge**: static config (30 s) +
  connections (1.5 s) + clients roster (30 s) + delays (5 s) +
  byte-activity. The ① column's device icons are inferred live, with
  manual overrides persisted via `GET/POST /client-icons` (SQLite kv,
  max 2000 entries) so they survive refreshes and browsers.

```mermaid
flowchart TD
    CFG["static config every 30s via /router/config"] --> FM
    CONN["connections every 1.5s via LiveStatService"] --> FM
    CLI["clients roster every 30s via /router/clients"] --> FM
    DEL["delays every 5s via /proxies history"] --> FM
    CONN --> ACT["byte activity from connection deltas"]
    ACT --> FM
    ICON["client-icon overrides via GET and POST /client-icons"] --> FM
    FM["flow view six-column band model"] --> SIX["pc router rule group node cloud"]
    SIX --> SHORT["DIRECT and block short-circuit straight to cloud"]
```

*Five inputs (static topology, connections, clients, delays, byte-activity
derived from connection deltas) plus persisted client-icon overrides rebuild
the six-column band model; DIRECT and block rules skip the group/node columns.*

## Connections diff model

`ConnTracker.apply` diffs adjacent snapshots into 活跃/已关闭 (keep
500)/全部 tiers, computes rates from byte deltas and idle from last
byte growth; search is per-word regex with literal fallback;
grouping/sort/columns persist in localStorage.

## The shared pool's persistence flow

`SharedPoolService` is storage-agnostic: it persists to browser
localStorage until a `PoolRemoteTransport` is attached, then
`PoolApiService` (`GET/POST /pool`) makes the 99 SQLite kv
(`shared_pool_v2`) authoritative. The root `App` attaches and syncs that
transport at startup, and the shared panel syncs again on entry. On the
first server fetch with `saved=false`, legacy local-only state is pushed
up (one-time migration). Saves are dirty-debounced with an epoch guard so
stale responses can't overwrite newer state; on a remote write failure
the state is written back to localStorage as a fallback, and `syncState`
(local/loading/saving/synced/error) drives the UI badge.

The server treats the **remote VPS ledger as the single source of truth**
for managed nodes: on `/pool` reads it projects each ledger record into a
read-only pool entry with id `vps:<host>` and drops any stale persisted
copy, and those projections are not written back on save. Accordingly
`isVpsProjected` hides the edit/delete controls for these entries in the
pool UI — the node definition changes in the ledger, not in the pool.
Built-in entries such as `DIRECT` (`builtin:direct`) are likewise not
deletable.

## Subscription composition (shared-panel)

The third shared-panel section composes a client config from the shared
pool (outbound nodes + rule groups) and rule-set buckets. A template
supplies the route/DNS/inbounds skeleton; `composeSubscribeConfig` merges
the canvas draft and writes a full config through `SubscribeService`
(`POST /subscribe/save`, `GET /subscribe/<name>.json`, `DELETE /subscribe/<name>`),
and `validateSubscribeConfig` runs client-side before save.

When editing an existing subscription, `draftFromConfig` rebuilds the
canvas, keeping only nodes present in the pool; then `applyPoolToDraft`
**refreshes each node definition from the pool** (reporting `refreshed`
and `missing` counts) so editing and re-saving cannot reintroduce stale
node values. `validateSubscribeConfig` walks the generated config and
flags broken references that would make sing-box fail at startup —
rule_set used without a matching `route.rule_set` definition, DNS
server/final/detour tags that don't exist, and route final/outbound or
group-member tags that don't resolve. Errors are shown on the canvas before
saving; template-local rule_set definitions and built-in outbounds
(DIRECT/REJECT/DNS) are exempt.

## Write paths from the UI

- Selector switch `PUT /proxies` (**Selector only**; URLTest returns
  400) — runtime only, gone on restart.
- **「设置为默认」**: `group-default.ts setGroupDefault` writes the
  selector's `default` via `POST /router/config/write` (check +
  backup + replace, **no restart**), then an immediate
  `PUT /proxies` so the runtime matches — "切过去 + 下次启动保持"
  in one gesture; a failed runtime switch doesn't roll back the
  written default, it's reported distinctly.
- `PATCH /configs` mode (the only writable runtime field), delay
  probes, connection kill single/filtered/all.
- Structured config edits go through the staging chain instead — see
  [Router Config Apply Flow](router-config-apply.md).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the service layer.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why direct calls need CORS.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the tiles on ③.
- [Remote VPS Management](../concepts/remote-vps.md) — where the pool's endpoint entries come from.
