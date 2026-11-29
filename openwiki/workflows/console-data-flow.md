---
type: workflow
title: Console Data Flow
description: How the Angular console gets and moves data — backend registry in localStorage, browser-direct clash_api (REST plus WS), live-stat single-poller fan-out, connection snapshot diffing, overview chart windows, the flow view's five-source merge, and mode/node writes.
tags: [data-flow, clash-api, websocket, polling, connections, flow-view]
---

# Console Data Flow

## Backend registry (backends.service.ts)

Persisted in localStorage (`clashBackends`, `vaultKey`); in-memory
drafts carry a ✎ marker and vanish on refresh. Keys resolve per backend
first, falling back to the global key (`keyFor`). Editing a key/api
triggers auto-reload downstream.

## Read paths and cadences

**Browser-direct clash_api** (ClashService): REST `/version /proxies
/connections /rules /configs` with Bearer; WebSockets `/traffic /memory
/connections /logs` with `?token=` (sing-box reads only the query
param).

**LiveStatService is the only `/connections` poller** (see the console
architecture page for the refcount/min-interval chain). Consumers:
backend-pane header, connections page (via ConnTracker), flow view.

| Page | Sources | Cadence |
|---|---|---|
| overview | ws traffic/memory/connections + REST configs | 1 s samples → 2 s cells, 1/5/10-min windows, localStorage hist cache per router |
| connections | LiveStat snapshots | 2 s (min-interval chain) |
| flow view | static config 30 s + connections 1.5 s + clients roster 30 s + delay probes 5 s + byte activity | merged |

```mermaid
flowchart TD
    CFG["static config 30s"] --> FL["flow band model six columns"]
    CONN["connections 1.5s via LiveStatService"] --> FL
    CL["clients DHCP ARP roster 30s"] --> FL
    DL["delay probes 5s"] --> FL
    ACT["byte growth activity"] --> FL
    FL --> BANDS["pc router rule group node cloud"]
```

*Five sources merge into the six-column band model; DIRECT/block rules
short-circuit from ③ straight to the cloud column.*

## Connection diffing (connections-model.ts)

`ConnTracker.apply` diffs adjacent snapshots: vanished ids become
"closed" rows (kept up to 500), rates come from byte deltas over wall
time, idle from the last byte growth. Search is per-word regex (words
AND, fields OR, invalid regex degrades to literal). Grouping/sort/
columns persist in localStorage.

## Write paths from the UI

| Action | Call | Constraint |
|---|---|---|
| switch Selector member | `PUT /proxies/<group>` | Selector only — URLTest returns 400 |
| change mode | `PATCH /configs {mode}` | sing-box's **only** writable runtime field |
| delay probe | `GET /proxies/<name>/delay` | 3 s timeout, gstatic 204 |
| kill connections | `DELETE /connections/<id>` / `?id=` / all | confirm-gated |

Config *structure* writes are the separate staged pipeline documented in
[Router Config Apply Flow](router-config-apply.md).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the components and services behind these paths.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why the browser can talk to routers directly.
- [Router Config Apply Flow](router-config-apply.md) — the write side.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what the rules column shows.
