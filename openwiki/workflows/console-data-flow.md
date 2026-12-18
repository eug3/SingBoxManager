---
type: workflow
title: Console Data Flow
description: How the Angular console obtains and moves data — backend registry synced names-only to the server, browser-direct clash_api REST and WebSocket, a single LiveStatService connection poller fanned out to panes, connection snapshot diffing, the flow view's multi-source merge, shared-pool persistence with read-only VPS ledger projections, and the runtime and config UI write paths.
tags: [data-flow, clash-api, polling, websockets, connections, shared-pool, vps, subscriptions]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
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
  - id: openwiki-source-5124bd96361aa99b1c10fb78
    resource: repo://web/console/src/app/group-default.ts
  - id: openwiki-source-585adc977f44b0fe991c4981
    resource: repo://web/console/src/app/live-stat.service.ts
  - id: openwiki-source-7d1827db90878806fce7f665
    resource: repo://web/console/src/app/overview.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
  - id: openwiki-source-a8de0b344ee1b94debd82756
    resource: repo://web/console/src/app/rule-order.ts
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Console Data Flow

The console has two distinct network paths. Runtime data and most writes
go **browser-direct** to each router's clash_api on port 9090; the
central service (`:9099`, "the 99 backend") is used only for persisted
UI state, server-side orchestration (/router, /vps, /ssh, /share) and
public file reads. Keeping that split straight explains both the CORS
requirements and which secret is sent where (see
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md)).

## Backend registry (backends.service.ts)

The router list and the global secret live in browser localStorage
under `clashBackends` / `vaultKey`; a per-backend key falls back to the
global key (`keyFor`), and unsaved drafts are memory-only (✎ marker,
lost on refresh). Two default routers are seeded when storage is empty
or corrupt. Saving or removing a backend changes its api/key and
triggers auto-reload in every pane that watches the current backend.

**Invariant: keys stay in the browser; only names and URLs go to the
server.** On startup `syncFromServer` reads `GET /backends`;
`mergeRemoteBackends` treats the server's order and names as truth,
re-attaches this browser's locally stored keys by normalized API URL,
and keeps unsaved drafts at the tail. `pushToServer` / `saveAsync` /
`removeAsync` strip every key with `toRemoteBackends` before
`POST /backends`. The service stores the list in the kv row
`ui_backends` and mirrors new names into `routers.name`, so SSH,
version, DNS and other server-side views see renames immediately.
Keys never leave the browser and are not part of any `/backends`
payload.

## Data sources and cadences

- **clash_api REST** (browser-direct): `/version` `/proxies`
  `/connections` `/rules` `/configs`; **WebSocket**: `/traffic`
  `/memory` `/connections` `/logs`, token passed as `?token=` because
  sing-box only reads the query parameter, while REST auth is
  `Authorization: Bearer`. The router's CORS allow-list must include
  the console origin (`http://192.168.31.99:9099` /
  `http://10.1.1.99:9099`).
- **LiveStatService is the single `/connections` poller for the whole
  app** (details below). `backend-pane` (header stats), `connections`
  (list/diff) and `flow-anim` each *subscribe*; `rule-order` reads the
  same snapshot passively via a computed and never polls on its own.
- **Overview windows**: 1/5/10 min (2 s per bucket, 300 cells at 10
  min) from 1 s WebSocket samples; four series + view preferences are
  cached per-router in localStorage and restored on return (cache
  older than 10 min is dropped); editable bandwidth sets a fixed
  full-scale, default 1000 Mib/s.
- **Flow view five-source merge**: static config (30 s) + connections
  (1.5 s) + client roster (30 s) + delays (5 s) + byte-activity. The ①
  column's device icons are inferred live, with manual overrides
  persisted via `GET/POST /client-icons` (SQLite kv `client_icons_v1`,
  max 2000 entries, values pc/phone/tablet/router) so they survive
  refreshes and browsers.

### LiveStat single-poller fan-out

`LiveStatService.subscribe(backend, ms?)` registers a consumer and
returns an unsubscribe function. All consumers of one backend share a
single polling chain whose interval is the **minimum** of the
subscribers' intervals (header 2 s, connections 2 s, flow 1.5 s). Each
tick writes one `LiveSnapshot` into the `snap` signal, tagged with the
backend `api` and a `at` sample time; consumers filter by `api` and
de-dup by `at`, so replaying a signal never reprocesses the same
sample. The last unsubscribe stops the timer and clears the snapshot.
While the tab is hidden no fetch happens; a `visibilitychange` handler
triggers an immediate catch-up on return. A generation counter
(`epoch`) discards responses that arrive after a backend/key change,
and a `busy` flag prevents overlapping requests. Failures set `err`
(401 gets the "密钥未填或错误" wording), cleared on the next success.

```mermaid
flowchart TD
    POLL["LiveStatService: sole /connections poller"] --> SNAP["snap signal with api and at"]
    SNAP --> HEAD["backend-pane header stats"]
    SNAP --> CONNS["connections list and diff"]
    SNAP --> FLOW["flow-anim six-column bands"]
    SNAP --> RULE["rule-order hit counts, read only"]
    HEAD -. "subscribe" .-> POLL
    CONNS -. "subscribe" .-> POLL
    FLOW -. "subscribe at 1.5s" .-> POLL
```

*One shared poller publishes timestamped snapshots; three panes
subscribe and rule-order reads the same snapshot passively.*

## Connections diff model

`Connections` does not poll. It applies each new shared snapshot to
`ConnTracker.apply`, which diffs adjacent snapshots and returns all
rows: connections still present are 活跃, connections that disappeared
are marked closed (rate zeroed, idle frozen), and the closed tier keeps
at most 500 rows (oldest dropped). Rates come from cumulative byte
deltas over the gap with a 0.2 s floor (poll jitter cannot create a
spike); idle grows from the last byte increase (`moveAt`). First
sightings start at rate 0. Backend or key changes reset the tracker,
clear rows and re-subscribe. Search compiles each space-separated word
as a case-insensitive regex and falls back to an escaped literal when
the expression is invalid; quick-hide uses the same parser (default
`direct|dns-out`). Tab, columns, sort, group, hide regex and other
view preferences persist in localStorage. Single, filtered (concurrent
6, silent per-connection failures) and kill-all actions go through
`clash.kill` / `clash.killAll`; the UI explains that devices immediately
reconnect after a kill.

## Flow view merge

`flow-model.ts` is the single export barrel for `flow-types`,
`flow-static`, `flow-graph` and `flow-layout`. Static config
(`/router/config`) supplies the ③ rule tiles, ④ groups and ⑤
group/member rows; the client roster (`/router/clients`) labels ①
devices by MAC/hostname; `/proxies` history supplies node delays and
group runtime state; WebSocket `/traffic` and `/memory` drive the
mini-charts; and the shared connection snapshot supplies counts,
edges, particles and byte-activity. When a connection has no chain,
`buildFlow` short-circuits it from ③ rule straight to ⑥ cloud,
skipping ④/⑤. A failed config read degrades to "realtime only".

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

## The shared pool's persistence flow

`SharedPoolService` is storage-agnostic and deliberately DI-free so it
can be unit-tested with `new SharedPoolService()`. It persists to
browser localStorage (`sbm.sharedPool.v2`, with a v1 fallback) until
the root `App` attaches `PoolApiService` as a `PoolRemoteTransport`;
then `GET/POST /pool` makes the central service's SQLite kv row
`shared_pool_v2` authoritative. On the first successful server fetch,
legacy local-only state is pushed up once and the localStorage copy is
cleared (a deliberately emptied server pool is not re-migrated). Saves
are dirty-debounced with a mutation `epoch` guard so a stale response
cannot overwrite newer state; a failed push writes a local fallback
copy and retries. `syncState`
(`local`/`loading`/`saving`/`synced`/`error`) drives the UI badge.

**Projection from the VPS ledger.** Managed nodes have exactly one
authoritative home: a ledger row's `node_json` (written by deploy and
client sync). The pool is the single read/delivery surface but does
not persist a second copy. `GET /pool` runs `mergeVpsProjection`,
which projects each usable ledger record into a read-only pool entry
with id `vps:<host>` (`kind` `endpoint` for masque types, `outbound`
otherwise), drops stale kv copies matching by host+tag or tag+server
(the ledger wins), and reports a `projected` count. A failed
`loadVpsList` is logged and the handler falls back to pool-local data
instead of failing the whole pool. `POST /pool` strips every `vps:`
projection (`stripVpsProjection`) before normalizing and saving, so
the merged view the console posts back never becomes a second stored
copy. Hand-added nodes (including other protocols on the same server)
and shared rule groups still live in kv. In the console,
`isVpsProjected` (a `vps:` prefix test) shows a 台账 badge and hides
edit/delete; `upsertVpsClient` now only triggers a re-sync rather than
writing a node locally. This is why the console, the subscription
composer and the config actually running on the VPS agree. See
[Shared Pool & VPS Ledger Single Source](../concepts/pool-vps-single-source.md),
[Remote VPS Management](../concepts/remote-vps.md) and
[SQLite Persistence](../concepts/persistence-sqlite.md).

**Built-in DIRECT node.** The pool also always offers a legal "no
server" exit. `ensureBuiltinNodes` seeds a single entry with id
`builtin:direct`, tag `DIRECT` and node `{ type: 'direct', tag:
'DIRECT' }` only when none exists, so repeated calls never duplicate
it and a user-supplied DIRECT is respected. `addNode` rejects
`direct`/`block`/`selector`/`urltest`, so this entry cannot arrive
through the normal share path; `SharedPanel.ngOnInit` calls
`syncFromServer().then(() => ensureBuiltinNodes())` to restore a
removed built-in on next load. `isBuiltinNode` hides its delete
control. The UI therefore distinguishes three origins: 台账 (projected,
read-only), 内建 (built-in) and 手工 (hand-added, editable).

The same pool feeds client subscriptions: when editing a saved
subscription, `applyPoolToDraft` replaces each node definition with
the pool's current version, and tags missing from the pool stay only
as group members and are marked red. See
[Subscription Composition Flow](subscription-composition.md).

## Write paths from the UI

- Selector switch `PUT /proxies` (**Selector only**; URLTest returns
  400) — runtime only, gone on restart.
- **「设置为默认」**: `group-default.ts setGroupDefault` writes the
  selector's `default` via `POST /router/config/write` (check + backup
  + replace, **no restart**), then an immediate `PUT /proxies` so the
  runtime matches — "切过去 + 下次启动保持" in one gesture. A failed
  runtime switch does not roll back the written default; it is
  reported distinctly.
- `PATCH /configs` mode (the only writable runtime field), delay
  probes (`/proxies/<name>/delay`), connection kill single/filtered/all,
  client-icon overrides and manual device-icon selection.
- Structured config edits go through the staging chain instead — see
  [Router Config Apply Flow](router-config-apply.md).

## Focused tests

- `service/pool_test.go` — auth required on `GET/POST /pool`, SQLite
  round-trip preserving full node JSON, rule normalization, empty-pool
  save and 400 on malformed payloads.
- `service/pool_vps_test.go` — projection shape and masque tag
  normalization, host+tag and tag+server dedup, projection stripping,
  and the anti-drift case where a ledger port change flows through to
  the merged node.
- `service/backends_test.go` — backend normalization, host parsing,
  auth and the `ui_backends` → `routers.name` sync.
- `service/client_icons_test.go` — normalization (valid types, caps)
  and the `GET/POST /client-icons` handlers.
- `web/console/test/ops/pool-nodes.mjs` and `subscribe-compose.mjs` —
  localStorage migration and debounced push, `upsertVpsClient` no
  longer writing into the pool, idempotent DIRECT seeding, and
  pool-to-draft node refresh.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the service layer.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why direct calls need CORS.
- [Shared Pool & VPS Ledger Single Source](../concepts/pool-vps-single-source.md) — the read-only projection and ownership boundary.
- [Remote VPS Management](../concepts/remote-vps.md) — where the pool's endpoint entries come from.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the tiles on ③.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — where the pool, backend list and icon map live.
- [Router Config Apply Flow](router-config-apply.md) — the staging/write chain.
- [Subscription Composition Flow](subscription-composition.md) — how the pool becomes public client subscriptions.
