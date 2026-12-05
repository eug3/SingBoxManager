---
type: workflow
title: Console Data Flow
description: How the Angular console gets and moves data — the backend registry dual-persisted with the server while keys stay in the browser, browser-direct clash_api (REST + WebSocket), the single connection poller whose snapshots fan out to every consumer, connection snapshot diffing, the overview chart windows, the flow view's five-source merge into the six-column bands, the shared pool's server persistence with the VPS-ledger projection, and the runtime/config write paths.
tags: [data-flow, clash-api, polling, websockets, connections, shared-pool]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-2541a020161330e859517d60
    resource: repo://service/backends_test.go
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-7d0334dd05bd55fb75417ba5
    resource: repo://service/client_icons_test.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-2c165278eeb3d2f159ad83ff
    resource: repo://service/router_config_write_test.go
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
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-ce139177b87c4edc539511ad
    resource: repo://web/console/test/ops/backends-model.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Console Data Flow

## Backend registry (backends.service.ts)

The backend list and the global clash secret live in browser localStorage
under `clashBackends` and `vaultKey`. Each backend's own key wins, and an
empty per-backend key falls back to the global one via `keyFor(b)` (also
used by `ClashService`, `RouterService` and friends). Draft backends
(`addDraft`, flagged `draft:true`) are memory-only — marked with a ✎ in the
tab bar and lost on refresh because `persist()` filters them out. When
storage is empty or unparsable, `load()` seeds the two default routers
(`DEFAULT_BACKENDS`: 甲 · 主干 / 乙 · 侧翼). Saving a valid http(s)
name/api/key bumps `pushEpoch`, updates the list and persists locally;
`saveAsync`/`removeAsync` then push to the server. A key/api change is what
the pane effects watch to trigger an automatic reload.

Since the 2026-11-29 change the **names and API URLs are also persisted
server-side** (`GET/POST /backends`, SQLite kv `ui_backends`; keys are
never sent). On startup `App` calls `syncFromServer()`, and
`mergeRemoteBackends` treats the server's order and names as truth,
re-attaching this browser's locally stored keys by normalized API URL
(`normalizeBackendApi` trims and strips trailing slashes), and keeping
unsaved drafts at the tail. Saves push the key-stripped list back
(`toRemoteBackends` drops drafts, invalid addresses, and the `key` field),
and the server's `saveUiBackends` mirrors each new name into
`routers.name` by host so the SSH/version/DNS views see renames
immediately. `normalizeUiBackends` on the server trims, requires
`http://`/`https://`, and de-duplicates by normalized API. `syncFromServer`
guards against a concurrent local edit with the same `pushEpoch` check.

## Data sources and cadences

- **clash_api REST** (browser-direct, `ClashService`): `/version`,
  `/proxies`, `/connections`, `/rules`, `/configs`; plus the write/probe
  calls `PUT /proxies/{group}`, `GET /proxies/{name}/delay`,
  `DELETE /connections[/{id}]`, `PATCH /configs`. REST auth is
  `Authorization: Bearer <key>`.
- **clash_api WebSocket**: `/traffic`, `/memory`, `/connections`, `/logs`,
  built by `wsUrl`/`logsUrl` with the key passed as `?token=` (sing-box only
  reads the query param, not a header).
- **LiveStatService is the ONLY `/connections` poller.** It keeps a
  subscribe/unsubscribe refcount table; multiple consumers on the same
  backend share one polling chain whose effective interval is the minimum of
  all subscribers (header stat bar 2 s, connections 2 s, flow 1.5 s). Each
  successful pull writes a `LiveSnapshot` tagged with `api` and `at`
  (`Date.now()`) into the `snap` signal; consumers filter by `api` and
  de-dup by `at`. A `busy` guard skips overlapping pulls, hidden tabs skip
  polling, and returning to the foreground triggers an immediate catch-up
  tick. The last unsubscribe clears `snap` so no stale backend data lingers.
  Consumers today: `backend-pane` (header stat bar), `connections`,
  `flow-anim`, and `rule-order` (rule hit counts).
- **Overview windows**: three charts (rate ↓/↑ mirrored, connection count,
  memory) sampled from the `/traffic`, `/memory`, `/connections` WebSockets
  at ~1 s, bucketed 2 s per cell with selectable 1/5/10-minute windows
  (10 min = 300 cells); a `sbmHist:<host>` localStorage cache (written every
  2 s, discarded wholesale when older than the 10-minute buffer) restores
  the curves across tab switches; the rate full-scale bandwidth (Mib/s) is
  editable and persisted.
- **Flow view five-source merge**: static config (30 s), live connections
  (1.5 s, via `LiveStatService`), the LAN client roster (30 s), node delays
  from `/proxies` history (5 s), and per-connection byte activity. The ①
  column's device icons are inferred live from the roster, with manual
  overrides persisted via `GET/POST /client-icons` (SQLite kv, key
  `client_icons_v1`, capped at 2000 entries, values limited to
  pc/phone/tablet/router) so they survive refreshes and browsers; the
  browser mirrors them under `sbm.clientIcons.v1` and re-uploads local
  overrides when the server has none saved.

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
block rules short-circuit straight to the cloud column (no group/node
entries), and each connection becomes one sample path plus, when its
bytes grew, an animated particle.*

## Connections diff model

`Connections` subscribes to `LiveStatService` and feeds each new snapshot
(once, keyed by `at`) to `ConnTracker.apply` in
[connections-model.ts](../../web/console/src/app/connections-model.ts).
The tracker diffs adjacent snapshots into 活跃 / 已关闭 / 全部 tiers, keeping
at most 500 closed rows (`CLOSED_LIMIT`); it computes per-connection rates
from byte deltas over the inter-snapshot interval (floored at 0.2 s to avoid
spikes on jitter) and idle time from the last byte growth. Rows carry
precomputed search fields. Search is per-word regex (space = AND, invalid
regex falls back to a literal escaped match); grouping, sort, column
order/visibility, quick-hide regex, and chain direction persist in
localStorage per console. Pausing (`auto=false`) only stops applying new
snapshots — the shared poller and the header stat bar keep running.

## The shared pool's persistence flow

`SharedPoolService` is storage-agnostic and DI-free (so Node ops tests can
`new SharedPoolService()`). It starts on browser localStorage
(`sbm.sharedPool.v2`, legacy `.v1`) and switches to the 99 backend once
`App` calls `attachRemote(PoolApiService)`; `PoolApiService`
(`GET/POST /pool`) then makes the SQLite kv `shared_pool_v2` authoritative.
On the first server fetch, if the server has no saved record
(`saved=false`) but this browser has legacy local data, that state is
pushed up once (one-time migration) and the local copy is cleared. Every
mutation bumps `mutationEpoch` and goes through `queuePush`, which is
dirty-debounced and epoch-guarded so a stale in-flight response cannot
overwrite newer edits; a failed push writes a local fallback and sets
`pushPendingRetry` for `retrySync()`. `syncState`
(local/loading/saving/synced/error) drives the UI badge.

**VPS-ledger projection.** Managed nodes have a single authoritative home —
the VPS ledger's `node_json`. `GET /pool` projects each ledger record into
a read-only pool entry whose id is `vps:<host>` (`mergeVpsProjection`,
returned with a `projected` count), and `POST /pool` runs
`stripVpsProjection` before normalization so those projections can never be
persisted back into the pool KV. The console, the subscription composer and
the server's actual config therefore read the same value; see
[Shared Node & Rule Pool Model](../concepts/shared-pool.md) and
[Remote VPS Management](../concepts/remote-vps.md).

## Write paths from the UI

- **Selector switch** — `PUT /proxies/{group}` (`ClashService.select`),
  **Selector only**; sing-box returns 400 for URLTest. Runtime-only, gone on
  restart.
- **「设置为默认」** — `group-default.ts setGroupDefault` is a pure transform
  that sets the selector outbound's `default` to the member (rejecting
  non-selector groups, missing members, and bad JSON, and preserving key
  order). `FlowAnim.defaultPick` reads the config, applies the transform,
  writes it with `POST /router/config/write` (server-side check + backup +
  atomic replace, **no restart**), then issues an immediate `PUT /proxies` so
  the runtime matches — "switch now + persist for next boot" in one gesture.
  A failed runtime switch does **not** roll back the written default; it is
  reported distinctly.
- **Mode** — `PATCH /configs` (`ClashService.setMode`) is the only writable
  runtime field sing-box exposes.
- **Probes / kills** — single-node delay via `GET /proxies/{name}/delay`;
  connection kill single (`DELETE /connections/{id}`), filtered, or all
  (`DELETE /connections`).
- **Structured config edits** (③ rule-set / ④ group dialogs, rule order,
  config pane) go through the staging chain instead — `ConfigDraftService`
  stages an in-memory draft and `save()` runs the credential pre-check →
  `serializeConfig` → `router.apply` (backup → check → replace → restart →
  health → rollback with `expectSha` optimistic locking). See
  [Router Config Apply Flow](router-config-apply.md).

## Focused tests

- `service/backends_test.go` — `normalizeUiBackends`, `backendHostOf`, auth
  gating, and an isolated-SQLite round trip for `ui_backends`.
- `service/client_icons_test.go` — the `/client-icons` handlers and value
  normalization.
- `service/pool_test.go` / `pool_vps_test.go` — pool round trip with
  `poolKVGet/poolKVSet` injection, and the ledger projection / merge /
  strip closed loop.
- `service/router_config_write_test.go` — the no-restart write script
  (backup before atomic mv, sha recheck, and the absence of any restart).
- `web/console/test/ops/backends-model.mjs`,
  `group-default.mjs`, `flow-device.mjs` — the pure merge/transform/device
  logic bundled by `npm run test:ops` (see
  [Angular Console Architecture](../architecture/console-frontend.md)).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the
  service layer these flows run on.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why direct
  clash_api calls need CORS and how the keys gate them.
- [Router Config Apply Flow](router-config-apply.md) — the staging chain and
  server-side orchestration behind structured edits.
- [Shared Node & Rule Pool Model](../concepts/shared-pool.md) — pool identity,
  the VPS projection, and rule apply/drift.
- [Remote VPS Management](../concepts/remote-vps.md) — where the pool's
  `vps:` endpoint entries originate.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the tiles on ③.
