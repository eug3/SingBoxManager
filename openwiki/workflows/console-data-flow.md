---
type: workflow
title: Console Data Flow
description: How the Angular console obtains and sends data — the localStorage-plus-server backend registry, the two request channels (browser-direct clash_api vs 99 backend API), the single /connections poller with its cadences, the connection snapshot diff model, the flow view's merged sources, and the write paths back into sing-box and the backend.
tags: [data-flow, clash-api, polling, websockets, connections]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-2541a020161330e859517d60
    resource: repo://service/backends_test.go
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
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
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
  - id: openwiki-source-ce139177b87c4edc539511ad
    resource: repo://web/console/test/ops/backends-model.mjs
  - id: openwiki-source-ccd7d0840471dc7fb9de1250
    resource: repo://web/console/test/ops/flow-device.mjs
  - id: openwiki-source-6884df54825721af70dd9b19
    resource: repo://web/console/test/ops/group-default.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Console Data Flow

The console has two request channels and they never mix:

| Channel | Base URL | Auth | Examples |
| --- | --- | --- | --- |
| **clash_api** (browser-direct) | the backend's own `api` (`http://host:9090`) | `Authorization: Bearer <keyFor(b)>` | `/version` `/proxies` `/connections` `/rules` `/configs`, delay probes, `PUT /proxies`, `DELETE /connections`, WebSockets |
| **99 backend** (same origin) | relative paths on the console's own origin | `X-Vault-Key: <vaultKey()>` | `/backends` `/router/*` `/client-icons` `/pool` `/share/*` |

`BackendsService.keyFor(b)` resolves the clash secret per backend (its own key, falling back
to the global key), and `vaultKey(b)` falls back to the global key and then to the first
backend's key when called without a backend. Both channels therefore depend on the same
browser-held secret — which is why the router-side CORS allowlist and the shared key matter
(see [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md)). The `/router/*` endpoints
take a `host` parameter derived from the backend's `api` hostname (`RouterService.host`),
so one backend entry addresses exactly one router.

WebSocket URLs are assembled by `ClashService.wsUrl` as `ws://<host><path>?token=<key>`
(the `token` query parameter is the only form sing-box accepts). The scheme is hardcoded to
`ws://`, so an `https://` backend URL will not work for the WebSocket-based views.

## Backend registry

`BackendsService` keeps two localStorage keys — `clashBackends` (name/api/key list) and
`vaultKey` (global secret) — plus in-memory **drafts**: `addDraft()` appends a `draft: true`
entry that is never persisted, so an unsaved backend disappears on refresh (the UI marks it
with ✎). `load()` sanitizes broken rows and falls back to two seeded default routers
(`192.168.31.32:9090`, `172.16.8.1:9090`) when storage is empty or unusable.

Names and API URLs are **also persisted server-side** (`GET/POST /backends`, SQLite kv
`ui_backends`, no secrets):

- On startup `App` calls `syncFromServer()`. A response with `saved: false` means the server
  has no record yet, so the local list stays authoritative. Otherwise
  `mergeRemoteBackends` (in `backends-model.ts`) takes the server's order and names as truth,
  re-attaches this browser's locally stored keys by normalized API URL
  (`normalizeBackendApi` trims whitespace and trailing slashes), and appends local drafts at
  the tail. Invalid/duplicate remote entries are dropped.
- A `pushEpoch` counter guards the merge: if the user saved or removed a backend while the
  GET was in flight, the merge is discarded instead of clobbering the newer local state.
- Saves go through `saveAsync` / `removeAsync`: persist locally first, then push
  `toRemoteBackends(...)` (drafts and invalid addresses filtered, `key` stripped) to
  `POST /backends`. A failed push leaves the local edit in place and is reported separately
  (`{ ok: true, synced: false, error }`).
- The server mirrors each pushed name into `routers.name` for the matching host, so SSH,
  version and DNS views see renames immediately.

Secrets never leave the browser: the key fields are stripped before any push, and the server
schema (`uiBackend`) has only `name` and `api`.

## Live data: one /connections poller

`LiveStatService` is the only component in the console that polls clash_api `/connections`.
Views subscribe instead of polling:

- `subscribe(backend, intervalMs = 2000)` registers a consumer and returns an unsubscribe
  function; the first sample is fetched immediately rather than after one interval.
- The chain's interval is the **minimum** over all live subscriptions, so the header stats bar
  (2 s, `backend-pane`), the connections page (2 s) and the flow view (1.5 s,
  `SAMPLE_MS`) share a single request stream.
- The polled backend is the **most recent** subscription (`[...subs.values()].at(-1)`); each
  consumer therefore filters snapshots by `snap.api === backend().api` before using them, and
  re-subscribes when its backend or key changes (key fingerprint `api|keyFor(b)`).
- Snapshots are `{ api, at, conns, count, down, up }` where `at` is the sample timestamp;
  consumers de-duplicate on `at` so Angular signal replays never re-diff the same sample.
- `document.hidden` skips the fetch; a `visibilitychange` listener catches up immediately on
  return, and `refresh()` (the manual refresh buttons) forces a sample through the gate.
- An `epoch` counter bumped on every subscribe/unsubscribe drops responses that arrive after
  the subscription set changed, so a backend switch cannot write the old router's data.
- A `busy` flag skips overlapping ticks without breaking the chain (the next one is always
  re-scheduled). Errors land in `err`, with 401 given its own wording, and clear on the next
  success. When the last subscriber leaves, polling stops and `snap` is cleared.

The same snapshot is also read (without subscribing) by the rule-order table for hit
statistics and by the header stats bar, always guarded by the `api` match.

### Other pollers and streams

| Source | Cadence | Notes |
| --- | --- | --- |
| Overview `/traffic` `/memory` `/connections` WebSockets | push (≈1 s) | one socket per path, opened per backend, closed on backend change/destroy |
| Overview group delay list (`/proxies`) | 5 s | manual "test all" uses concurrency 6 |
| Overview `/router/apistatus` | 30 s | uptime, goroutines, per-direction connection counts |
| Overview history flush to localStorage | 2 s + on destroy | key `sbmHist:<hostname>` |
| Flow view static config (`/router/config`) | 30 s | `CFG_MS` |
| Flow view client roster (`/router/clients`) | 30 s | `CLIENTS_MS`, silent failure |
| Flow view node delays + group runtime (`/proxies`) | 5 s | `PROXIES_MS` |
| Flow view mini charts `/traffic` `/memory` WS | push, 3 s reconnect | 60-point buffers |
| Connections page age/idle clock | 1 s | local `now` tick only, no network |
| Storage health probe | 30 s | `ShareHealthService.start(30000)`, skipped when hidden |
| Logs `/logs` WS | push | one socket, reopened on level change, closed when the tab is left |

The overview keeps 600 raw 1-second samples (10 minutes) and aggregates them into 2-second
buckets that are right-aligned in a fixed-length array: 1/5/10-minute windows are 30/150/300
cells. The cached history is discarded entirely if older than 600 s, and the bandwidth
full-scale value (`rateBandwidthMib`, default 1000 Mib/s) plus the fixed-vs-auto scale toggle
persist across sessions.

## Connections diff model

`ConnTracker.apply(list, now)` in `connections-model.ts` turns each new snapshot into the
full row set the connections page renders:

- Rows still present keep their accumulated state; speed is `(current bytes − previous bytes)`
  divided by the elapsed time, with a 0.2 s floor on the interval so polling jitter cannot
  produce spikes. Connections seen for the first time start at zero speed.
- Any byte growth refreshes `moveAt`, which is what the idle column reads; `ageSec`/`idleSec`
  freeze for closed rows at their last-seen timestamp.
- A previously active connection that is missing from the snapshot becomes `closed` and is
  kept in the 活跃/已关闭/全部 tiers, capped at `CLOSED_LIMIT = 500` by most-recent-seen.
- `reset()` drops the baseline — triggered whenever the backend address or key changes, so
  rows from one router are never diffed against another's.
- Search compiles each whitespace-separated word as an `i`-flagged regex and silently falls
  back to a literal escaped match when the token is not valid regex.
- Tab, columns, sort, scope, hide-filters, auto-refresh, grouping and chain settings persist
  in localStorage (`connTab`, `connColumns`, `connSort`, …). The auto-refresh toggle ("pause")
  only gates *applying* new snapshots; polling continues for the header stats bar, and the
  manual refresh path (`pullNow`) bypasses the gate once.

## Flow view: five sources into six columns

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

*Five data sources merge into the six-column band model; connections whose `chains` list is
empty (direct/block hits) skip the group and node columns and go straight to the cloud.*

`buildFlow` is the single merge point, and `rebuild()` in `flow-anim.ts` is the only way the
view re-renders, so every source feeds the same call. Details that matter:

- Static structure comes from the router's `config.json` via the 99 backend
  (`GET /router/config`), degraded to "live only" when the read fails.
- Byte activity is derived from the connection samples: `stepActivity` tracks per-connection
  byte totals and holds an edge or node "active" for `IDLE_MS = 4000` after the last growth.
- The ① column groups clients by MAC when the roster has one (else by source IP). Device
  icons are inferred live from the roster entry and overridden by the persisted
  `deviceOverrides` map — localStorage `sbm.clientIcons.v1` first, then `GET/POST
  /client-icons` (SQLite kv `client_icons_v1`, capped at 2000 entries) so manual choices
  survive refreshes and browsers. If the server has no saved map yet, the local map is pushed
  up on first load.
- Every fetch re-checks `backend().api` after the `await`, so a late response from a previous
  router cannot repaint the current one.

## The shared pool's persistence flow

`SharedPoolService` is deliberately storage-agnostic (no Angular `inject()`, so Node tests can
`new` it): it writes to localStorage until `attachRemote(PoolApiService)` is called at app
startup, after which `GET/POST /pool` and the SQLite kv `shared_pool_v2` are authoritative.
The first fetch migrates legacy local-only state up once; saves coalesce through a dirty loop
guarded by a mutation epoch, and `syncState` (`local`/`loading`/`saving`/`synced`/`error`)
drives the UI badge, with a local fallback write when a push fails. See
[Shared Pools and Subscriptions](../concepts/shared-pools-and-subscriptions.md) for the model
itself.

## Write paths from the UI

- **Selector switch** — `PUT /proxies/<group>` with `{ name }`. Selector groups only;
  URLTest groups return 400 from sing-box. Runtime only, lost on restart. The flow view
  updates its group runtime optimistically and then re-reads `/proxies`.
- **「设置为默认」 (set as default)** — `group-default.ts setGroupDefault` edits the
  selector's `default` in the config text (rejecting non-selectors, missing members, and
  no-op writes), then `POST /router/config/write` writes it with the current sha as
  `expectSha` (check + backup + replace, **no restart**), followed immediately by
  `PUT /proxies` so the running engine matches. This deliberately avoids
  `POST /router/apply` because a restart would drop traffic for seconds. If the runtime
  switch fails, the written default is **not** rolled back — the message distinguishes the
  two outcomes.
- **Mode switch** — `PATCH /configs` with `{ mode }`, the only runtime field sing-box
  accepts; confirmed in the UI before sending.
- **Delay probes** — `GET /proxies/<name>/delay?timeout=3000&url=http://www.gstatic.com/generate_204`.
  Bulk "test all" runs through `runPool` at concurrency 6; results are kept in component
  state and also surface through the `/proxies` `history` tail.
- **Connection kills** — single `DELETE /connections/<id>`; "disconnect all"
  `DELETE /connections` after confirmation, followed by an explicit re-poll so the toast can
  report how many *new* connections the LAN devices immediately re-created; filtered kill
  loops single deletes over the matched active rows at concurrency 6.
- **Backend list** — `POST /backends` (see above).
- **Device icons / pool / credentials** — `POST /client-icons`, `POST /pool`,
  `POST|DELETE /router/credentials`.
- **Structured config edits** (nodes, groups, rule sets, TUN excludes, JSON) never go through
  the runtime endpoints: they stage a draft and apply it with `POST /router/apply` and an
  `expectSha` optimistic lock (409 on stale). The flow-view dialogs do this through
  `ConfigDraftService`, which first pre-checks SSH credentials via `GET /router/credentials`
  and sets `needCreds` when the host has none (or when the error text matches `CRED_ERR`),
  retries the post-save re-read three times and downgrades a persistent re-read failure to a
  non-fatal `warn`. The full staging chain is described in
  [Router Config Apply Flow](router-config-apply.md).

## Consistency invariants worth preserving

- One `/connections` poller; a new polling site must subscribe to `LiveStatService` rather
  than call `ClashService.connections` itself.
- Every snapshot consumer filters on `api` and de-duplicates on `at`.
- Local edits to the backend list are guarded by `pushEpoch`, and the server list is only
  merged when `saved` is true.
- Secrets stay in localStorage; any new server-persisted payload must strip them.
- Config writes carry the sha they were derived from, and the "write without restart" path is
  only for fields that take effect on the next start (selector `default`).

## Tests that cover this flow

- `service/backends_test.go` — normalization/validation of the pushed list, 401 without auth
  on `GET`/`POST /backends`, and the `ui_backends` kv → `routers.name` sync in an isolated
  SQLite database.
- `web/console/test/run-ops-tests.mjs` bundles the pure modules with esbuild and runs
  `test/ops/*.mjs`; `backends-model.mjs` pins the merge rules (remote rename wins, local key
  survives via normalized API, drafts survive, `toRemoteBackends` strips keys and drafts),
  `group-default.mjs` pins the selector-default transformation and its rejection cases, and
  `flow-device.mjs` pins the device-icon inference/override resolution.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the service layer these flows run through.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why the browser talks to 9090 directly and what that requires.
- [Router Config Apply Flow](router-config-apply.md) — the staged save chain behind `POST /router/apply`.
- [Shared Pools and Subscriptions](../concepts/shared-pools-and-subscriptions.md) — the pool model persisted through `/pool`.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the tiles on column ③ of the flow view.
- [Remote VPS Management](../concepts/remote-vps.md) — where the pool's endpoint entries come from.
