---
type: workflow
title: Console Data Flow
description: How the Angular console gets and moves data — backend registry synced with the server, browser-direct clash_api (REST + WS), live-stat single-poller fan-out, connection snapshot diffing, overview chart windows, the flow view's five-source merge, the shared pool's server persistence, and mode/node/default writes.
tags: [data-flow, clash-api, polling, websockets, connections]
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
    CFG["static config 30s"] --> FM["flow view six-column band model"]
    CONN["connections 1.5s via LiveStatService"] --> FM
    CLI["clients roster 30s"] --> FM
    DEL["delay probes 5s"] --> FM
    ACT["byte activity"] --> FM
    ICON["client-icons overrides"] --> FM
    FM --> SIX["pc router rule group node cloud"]
```

*Five data sources merge into the six-column band model; DIRECT and
block rules short-circuit straight to the cloud column.*

## Connections diff model

`ConnTracker.apply` diffs adjacent snapshots into 活跃/已关闭 (keep
500)/全部 tiers, computes rates from byte deltas and idle from last
byte growth; search is per-word regex with literal fallback;
grouping/sort/columns persist in localStorage.

## The shared pool's persistence flow

`SharedPoolService` is storage-agnostic: it persists to browser
localStorage until a `PoolRemoteTransport` is attached, then
`PoolApiService` (`GET/POST /pool`) makes the 99 SQLite kv
(`shared_pool_v2`) authoritative. On the first server fetch, legacy
local-only state is pushed up (one-time migration). Saves are
dirty-debounced with an epoch guard so stale responses can't
overwrite newer state; `syncState` (local/loading/saving/synced/error)
drives the UI badge.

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
