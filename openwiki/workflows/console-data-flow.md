---
type: workflow
title: Console Data Flow
description: How the Angular console gets and moves data — backend registry in localStorage, browser-direct clash_api (REST + WS), live-stat single-poller fan-out, connection snapshot diffing, overview chart windows, the flow view's five-source merge, and mode/node writes.
tags: [clash-api, websocket, polling, connections, flow-view, localStorage]
---

# Console Data Flow

## Backend registry (backends.service.ts)

Backends + global key persist in localStorage (`clashBackends`,
`vaultKey`). Drafts (✎ marker) are memory-only — lost on refresh until
saved with a valid http(s) address. Per-backend key wins, empty falls
back to the global key (`keyFor`). Key/api changes trigger auto-reload.
Default roster: two placeholder routers.

## Data sources & cadences

**clash_api (browser → router :9090, direct):** REST
(`/version /proxies /connections /rules /configs`) with
`Authorization: Bearer`; WebSockets (`/traffic /memory /connections
/logs`) with **`?token=` query** — sing-box accepts nothing else on WS.

**LiveStatService is the ONLY /connections poller** (see
[Angular Console Architecture](../architecture/console-frontend.md)):
refcounted subscribe, min-interval chain, `api` filtering + `at`
de-duplication, hidden-tab skip. Consumers: backend-pane header,
connections page (2 s), flow-anim (1.5 s).

**Overview** (overview.ts): ws /traffic + /memory + /connections sampled
1 s, bucketed per 2 s, windows 1/5/10 min; rate chart's full scale from
a user-editable bandwidth (default 1000 Mib/s, localStorage); hist cache
isolated per router host; mode via `/configs` GET + PATCH.

**Flow view** (flow-anim.ts + flow-model.ts) merges **five sources**:

```mermaid
flowchart TD
    CFG["static config 30s"] --> FM["buildFlow six-column band model"]
    CONN["connections 1.5s via LiveStat"] --> FM
    CLI["router clients 30s MAC merge"] --> FM
    DEL["delay probes 5s"] --> FM
    ACT["byte activity from snapshots"] --> FM
    FM --> PC["col1 pc by MAC"] --> RT["col2 router"] --> RU["col3 rule sets"] --> GR["col4 groups"] --> ND["col5 member rows"] --> CL["col6 cloud"]
```

*Static topology (30 s) + live connections (1.5 s) + clients roster (30 s)
+ delays (5 s) + byte activity merge into the pc → router → rule →
group → node → cloud band model. Column captions in prose: ① source
hosts, ② the router, ③ rule-set tiles, ④ selector/urltest groups, ⑤ one
row per (group, member) pair, ⑥ the internet.*

③ tiles come only from `route.rules` references (defining a rule_set
without referencing it shows nothing — the create dialog writes both).

## Connections diff model (connections-model.ts)

`ConnTracker.apply` diffs adjacent snapshots: vanished ids → closed
(kept up to 500), rates from byte deltas, idle from last byte growth.
Search: space-separated regex terms (AND) across fields (OR), invalid
regex degrades to literal, `<mark>` highlights; quick-hide default
`direct|dns-out` with hidden-count display. Sort/group/columns persist
in localStorage. Kill: single / filtered / all (confirm wording flags
"all" when no filter).

## Write paths from the UI

- Selector switch: `PUT /proxies/<group>` — **Selector only** (URLTest
  returns 400; UI greys it out).
- Mode: `PATCH /configs` — sing-box's only writable runtime field.
- Delay probes: `GET /proxies/<name>/delay` (3 s timeout, gstatic 204).
- Kill connections: `DELETE /connections/<id>` or `/connections`.

Config/bucket writes don't go through clash_api at all — they are the
99-side channels ([Router Config Apply](router-config-apply.md),
[Publish Rule Bucket](publish-rule-bucket.md)).

## Related pages

- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why exact origins matter.
- [Angular Console Architecture](../architecture/console-frontend.md) — the component wiring.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what ③ tiles reference.
