---
type: workflow
title: Console Data Flow
description: How the Angular console gets and moves data — backend registry in localStorage, browser-direct clash_api (REST + WS), live-stat single-poller fan-out, connection snapshot diffing, overview chart windows, the flow view's five-source merge, and mode/node writes.
tags: [data-flow, clash-api, polling, websockets, connections]
---

# Console Data Flow

## Backend registry (backends.service.ts)

localStorage keys `clashBackends` / `vaultKey`; per-backend key
falls back to the global key (`keyFor`); drafts are memory-only
(✎ marker, lost on refresh); key/api changes trigger auto-reload.
Default two routers are seeded when storage is empty/broken.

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
  byte-activity.

```mermaid
flowchart TD
    CFG["static config 30s"] --> FM["flow view six-column band model"]
    CONN["connections 1.5s via LiveStatService"] --> FM
    CLI["clients roster 30s"] --> FM
    DEL["delay probes 5s"] --> FM
    ACT["byte activity"] --> FM
    FM --> SIX["pc router rule group node cloud"]
```

*Five data sources merge into the six-column band model; DIRECT and
block rules short-circuit straight to the cloud column.*

## Connections diff model

`ConnTracker.apply` diffs adjacent snapshots into 活跃/已关闭 (keep
500)/全部 tiers, computes rates from byte deltas and idle from last
byte growth; search is per-word regex with literal fallback;
grouping/sort/columns persist in localStorage.

## Write paths from the UI

Selector switch `PUT /proxies` (**Selector only**; URLTest returns
400), `PATCH /configs` mode (the only writable runtime field), delay
probes, connection kill single/filtered/all. Structured config edits
go through the staging chain instead — see
[Router Config Apply Flow](router-config-apply.md).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the service layer.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why direct calls need CORS.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the tiles on ③.
