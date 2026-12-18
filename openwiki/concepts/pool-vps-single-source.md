---
type: concept
title: Shared Pool & VPS Ledger Single Source
description: The invariant that a managed node's authority is the VPS ledger's node_json, while /pool projects read-only vps:<host> entries at read time and strips them on save so console, subscriptions and deployed server agree.
tags: [shared-pool, vps, single-source, projection, subscription, masque]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-b9fb757b245cad585a4992ea
    resource: repo://service/pool_test.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-93dc995e11dcecd7e1055292
    resource: repo://web/console/test/ops/pool-nodes.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Shared Pool & VPS Ledger Single Source

A managed node's configuration has exactly one authoritative home: the
`node_json` field of a row in the VPS ledger (`vps` table). The shared
node pool is the single read/delivery entry point for routers and
subscriptions, but it **does not keep a second copy** of managed nodes.
At `GET /pool`, each ledger record is projected into a read-only pool
entry whose id is `vps:<host>`; at `POST /pool` those projections are
stripped before anything is written to the pool's `kv` row
(`shared_pool_v2`). Hand-added nodes (including other protocols on the
same server) and shared rule groups still live in the pool `kv`.

This is an ownership boundary, not just a UI detail: it makes the
console view of the pool, the subscription composer, and the config
actually running on the VPS all read the same values. See
[SQLite Persistence](persistence-sqlite.md) for where `node_json` and
`shared_pool_v2` physically live, and
[Remote VPS Management](remote-vps.md) for how `node_json` is written
on deploy.

```mermaid
flowchart TD
    LEDGER["VPS ledger row: vps.node_json"] -->|"deploy or sync writes authoritative node"| PROJECT["vpsRecordToPoolNode projection"]
    PROJECT -->|"id vps:host, read-only"| MERGE["mergeVpsProjection"]
    KV["pool kv shared_pool_v2: hand-added nodes and rules"] --> MERGE
    MERGE --> GET["GET /pool: nodes plus projected count"]
    GET --> CONSOLE["console shared panel: ledger badge, no edit or delete"]
    GET --> SUB["subscription composer and router configs"]
    POST["POST /pool"] -->|"stripVpsProjection drops vps: entries"| KV
```

*The ledger is the single source: it is projected into the pool at read
time, POST writes only hand-added data back, and every consumer reads
the same merged view.*

## The concrete failure this fixes

Before the single-source change, a managed node was stored in **two**
places: the VPS ledger's `node_json` (written by deploy/probe) and a
separate copy in the shared pool `kv`. The two drifted independently —
"change one place, the other still holds the old value" — so the
subscription built from the pool no longer matched the server's real
config. The regression fixture is the **ali-anytls port drift**: the
masque primary node for host `ali.onino.xyz` had been hand-renamed to
`ali-anytls`, and after the ledger's `server_port` moved from `443` to
`8443` the stale pool copy still advertised the old port. On top of
that, the wrong tag pushed the *real* AnyTLS node into `ali-anytls-2`.
The projection now (a) reads the authoritative port straight from
`node_json` at every `GET /pool`, and (b) normalizes the masque primary
tag so the real protocol node reclaims its name. The whole problem is
documented in the header comment of `service/pool_vps.go` and locked
down by `TestPoolFollowsVpsRecord` and the tag-normalization tests in
`service/pool_vps_test.go` and `service/vps_clients_test.go`.

## Ownership and the single source

- **`vps.node_json`** is the only persisted copy of a managed node's
  config. A successful deploy generates the masque-client endpoint and
  writes it into the ledger (`service/vps_http.go`); client read/sync
  paths rewrite the same field (`service/vps_client.go`).
- **The shared pool** is the only read/delivery surface (console,
  node-create dialog, subscription composer, "apply to all routers"),
  but projections are derived at read time and never persisted. The
  code comment calls a projection `managed=true, read-only`; there is
  no separate `managed` JSON field — the read-only marker is the
  `vps:` id prefix (recognized by `isVpsProjection`) plus the
  `projected` count injected into the response.
- **Hand-added pool nodes** and shared rule groups remain in `kv`. The
  merge keeps a manual entry for the same server under a different tag
  (e.g. an `ali-anytls` variant) because it is a distinct node, not a
  stale copy.

## Read path: projection at `GET /pool`

`handlePoolGet` in `service/pool.go` does the following:

1. `loadSharedPool()` reads the `shared_pool_v2` record (empty record
   with `saved=false` when the key is absent).
2. `loadVpsList()` reads every ledger row. If this fails, the handler
   logs the error and falls back to returning the pool's own nodes.
3. `mergeVpsProjection(rec.Nodes, vpsList)` builds the merged node list
   and a `projected` count.
4. The response carries `nodes`, `rules`, `saved`, `version`,
   `updatedAt`, and the injected `projected` number.

`vpsRecordToPoolNode` (`service/pool_vps.go`) constructs each
projection:

- id = `vpsPoolID(host)` = the `vps:` prefix plus the trimmed host;
  `sourceApi` is `vps:<host>`, `vpsHost` is the host, `sourceName` is
  the ledger row's name;
- `kind` is `endpoint` for `masque*` types, otherwise `outbound`;
- records with empty, malformed, or tag/server-less `node_json` are
  skipped (an un-deployed ledger row carries no node info), so they
  never produce phantom pool entries.

`mergeVpsProjection` dedups stale `kv` copies against the projections
using two keys, always favoring the ledger:

- **host + tag** — a leftover copy with the same `(host, tag)` is
  dropped (case-insensitive host);
- **tag + server** — a copy that lost its `vpsHost` field is still
  caught when its node JSON has the same tag and server as a
  projection.

Any entry whose id already starts with `vps:` is dropped outright
(historical projections should not survive in `kv`). The built-in node
and same-server/different-protocol manual entries pass through, and
the result is `projections` first followed by the kept `kv` nodes.

### masque primary-tag normalization

`normalizeMasquePrimaryTag` (`service/vps_client.go`) rewrites a legacy
masque primary tag such as `ali-anytls` (or `ali-anytls-2`) to
`ali-masque`, based on the ledger row's `name`/`host`. During projection,
`vpsRecordToPoolNode` applies it for `masque*` types and writes the
corrected tag back into the projected node JSON, so the console and
subscriptions see the canonical name while a genuine AnyTLS node can
use `ali-anytls`. The same helper is used by the ledger client-entry
and endpoint-extraction paths.

## Write path: stripping projections on `POST /pool`

`handlePoolSave` runs `stripVpsProjection(req.Nodes)` before
`normalizeSharedPool` and `saveSharedPool`. `stripVpsProjection`
removes every entry recognized by `isVpsProjection` (the `vps:` id
prefix). As a result the merged, read-only view the console POSTs back
never becomes a second stored copy in `kv`; only genuinely hand-added
nodes and rule groups are normalized (tag required, node must be a
JSON object, refs de-duplicated by group) and persisted. Saving an
empty pool is allowed and keeps `saved=true` so a deliberately cleared
pool is not re-migrated from old browser storage.

## The built-in DIRECT node

The pool always offers a `DIRECT` outbound so users can drag a legal
"no server" exit into a selector group. It is distinct from the VPS
projections:

- `ensureBuiltinNodes` (`SharedPoolService`) seeds a single entry with
  id `builtin:direct`, `sourceApi: 'builtin'`, tag `DIRECT`, node
  `{ type: 'direct', tag: 'DIRECT' }`, but only when no `DIRECT` direct
  node already exists — so repeated calls never create a duplicate and
  a user-supplied `DIRECT` is respected.
- `addNode` deliberately rejects `direct`, `block`, `selector` and
  `urltest` nodes, so the built-in cannot be added through the normal
  "share a node" path; it is planted separately.
- `isBuiltinNode` marks it in the UI, which hides the delete control.
  The console calls `syncFromServer().then(() => ensureBuiltinNodes())`
  on `ngOnInit`, so a removed built-in is restored on the next load.

## Frontend transport and the read-only UI

`PoolApiService` implements `PoolRemoteTransport` with `GET /pool`
(fetch) and `POST /pool` (save), including vault/backend auth headers;
`SharedPoolService` stays DI-free and keeps a localStorage fallback
until `attachRemote` binds this transport. The two handlers require a
login cookie or `X-Vault-Key` (see [Console Data Flow](../workflows/console-data-flow.md)
and [Angular Console Architecture](../architecture/console-frontend.md)).

After the single-source change, `upsertVpsClient` no longer writes a
node into the local pool: it validates the host/tag, calls
`syncFromServer()` to refresh the projection, and returns the
`vps:<host>` id. Deploy/sync success in `vps-pane.ts` therefore shows
"synced" wording rather than adding a duplicate. In the shared panel,
`isVpsProjected(id)` (a `vps:` prefix test) drives a **台账** (ledger)
badge and suppresses the edit and delete buttons, while projected rows
still allow ping, drag-to-router, and VPS association controls. The UI
distinguishes three origins: **台账** (projected, read-only), **内建**
(built-in), and **手工** (hand-added, editable).

## Invariants and failure semantics

- **No second copy of a managed node** — projections are computed at
  read time and stripped at write time; only `node_json` persists them.
- **Ledger wins on conflict** — stale `kv` copies matching host+tag or
  tag+server are discarded in favor of the projection.
- **Read-only by construction** — editing the pool cannot change a
  managed node; the change must go through the VPS ledger (deploy or
  client sync), after which the next `GET /pool` reflects it.
- **Graceful ledger failure** — a failed `loadVpsList` is logged and the
  handler returns pool-local data instead of erroring the whole pool.
- **Stable identities** — `vps:<host>` for projections,
  `builtin:direct` for the built-in; both are excluded from manual
  persistence paths.

## Focused tests

- `service/pool_vps_test.go` — `TestVpsRecordToPoolNode` (projection
  shape, masque tag normalization, skip bad records),
  `TestMergeVpsProjection` (host+tag and tag+server dedup, built-in and
  manual entries kept), `TestStripVpsProjection`, and
  `TestPoolFollowsVpsRecord` (changing ledger port 443 → 8443 changes
  the merged node's port — the anti-drift closed loop).
- `service/pool_test.go` — auth required on both handlers, SQLite
  round-trip with full node JSON (nested keys preserved), rule
  normalization, empty-pool save, and 400 on malformed payloads.
- `service/vps_clients_test.go` — `normalizeMasquePrimaryTag` cases
  including the `ali-anytls` legacy shape.
- `web/console/test/ops/pool-nodes.mjs` — `upsertVpsClient` no longer
  writes into the pool, built-in DIRECT seeding is idempotent and
  `addNode` still rejects `direct`, plus localStorage migration and
  debounced-push behavior.
- `web/console/test/ops/pool-override.mjs` — same-name and near-name
  node replacement used when a projected/dragged node is applied to a
  router config.

## Related pages

- [SQLite Persistence](persistence-sqlite.md) — `shared_pool_v2` and the
  `vps` table, and the managed-node ownership boundary.
- [Remote VPS Management](remote-vps.md) — where `node_json` comes from
  and the `/vps/client|clients|sync` paths.
- [Go Service Module Map](../architecture/service-modules.md) — the
  `/pool` route rows.
- [Console Data Flow](../workflows/console-data-flow.md) — the pool's
  server persistence and migration flow.
- [Subscription Composition](../workflows/subscription-composition.md) —
  how the shared pool feeds generated router subscriptions.
