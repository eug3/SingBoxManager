---
type: concept
title: Shared Node Pool Model
description: The shared node/rule pool is the single read and distribution surface for outbound nodes and shared rule sets — its entry kinds, the builtin DIRECT entry, the read-only vps:<host> projection of the remote VPS ledger, and the single-source-of-truth invariant that keeps managed nodes out of the pool's KV row.
tags: [shared-pool, sing-box, outbounds, rule-sets, single-source-of-truth, console, sqlite-kv]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-65256253ce904011fd84420e
    resource: repo://service/pool_ping_test.go
  - id: openwiki-source-3c480229ae6e0a8240c347fd
    resource: repo://service/pool_ping.go
  - id: openwiki-source-b9fb757b245cad585a4992ea
    resource: repo://service/pool_test.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-5e2d2d4d96b4d776688555fa
    resource: repo://web/console/src/app/config-pane.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-63ee07fe4089d83184693ecf
    resource: repo://web/console/src/app/shared-pool-model.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-78eb7164c33c99d64b795e6c
    resource: repo://web/console/src/app/vps-model.ts
  - id: openwiki-source-93dc995e11dcecd7e1055292
    resource: repo://web/console/test/ops/pool-nodes.mjs
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Shared Node Pool Model

The shared pool is a cross-router repository of reusable configuration elements:
node entries (sing-box outbounds and endpoints) and rule entries (a group name plus
the set of `rule_set` references it routes through). It is deliberately *the* single
read and distribution surface — the console's ⇄ shared editor, the router-side
overwrite flow, the subscription composer and the remote-VPS panel all read the same
list rather than each keeping their own copy of a node.

The pool has exactly three entry origins:

| Origin | Stored in | Writable | Notes |
| --- | --- | --- | --- |
| Manual entries | kv `shared_pool_v2` | yes | added by hand, by JSON import, or dragged out of a router |
| Builtin `DIRECT` | kv `shared_pool_v2` | seeded, not deletable | see [Builtin DIRECT](#builtin-direct) |
| Managed VPS nodes | **not stored in the pool** | no (read-only) | projected at read time from the `vps` ledger as `vps:<host>` |

That split is the core invariant of the page: the ledger's `node_json` is
authoritative for managed nodes, the pool never persists a copy of them, and any
legacy copy found in the kv row is dropped when the pool is read.

## Entry shapes

On the server (`service/pool.go`), one kv key holds a `sharedPoolRecord`
(`version`, `nodes`, `rules`, `updatedAt`):

- `sharedPoolNode` — `id`, `sourceApi`, `sourceName`, `vpsHost`, `tag`, `kind`,
  `node` (kept as `json.RawMessage`), `addedAt`. Because `node` is carried as raw
  JSON and only checked to be a JSON object, every field of the outbound —
  `private_key`, `tls`, `transport`, `server_port`, `endpoints` blocks — survives a
  round trip byte for byte; the API never re-marshals a normalized struct.
- `sharedPoolRule` — `id`, `group`, `refs`, `applied`, `appliedAt`, `originName`,
  `addedAt`.
- `sharedPoolRecord.updatedAt` is an RFC3339 string written by `saveSharedPool` and
  surfaced to the console as `lastSyncedAt`.

The console mirrors these as `PoolNode` / `PoolRules` in
`web/console/src/app/shared-pool-model.ts` (plus the ping and import shapes), and
re-exports them through `SharedPoolService`.

### Node entries: the outbound/endpoint split

`kind` is `outbound` or `endpoint` and records which top-level array of a sing-box
config the entry belongs to, so an entry can be imported into another router without
losing its placement:

- `SharedPoolService.importInto` pushes the cloned node into `doc.root.endpoints`
  when `kind === 'endpoint'` and into `doc.root.outbounds` otherwise, renaming the tag
  on collision (`uniqueTagFor`).
- The server's validator defaults `kind` to `outbound` and only accepts the literal
  `endpoint` as the alternative.
- The ledger projection derives the kind from the node type: a type beginning with
  `masque` becomes an `endpoint`, everything else an `outbound`.
- JSON import (`normalizePoolImport`) infers `endpoint` for `*-client` types and
  keeps `endpoints` members of a router config as endpoints.

Endpoints are intentionally *not* offered as subscription exits: the subscription
editor's left column lists only `kind === 'outbound'` entries and reports how many
endpoints were skipped.

### Rule entries: group name to rule-set set

A rule entry is keyed by group name (the outbound tag), not by source, so one group
name has exactly one entry; re-adding the same group replaces its `refs` and puts it
back to "not applied". `refs` are trimmed, de-duplicated and must be non-empty. The
server collapses duplicate `group` values to the last one during normalization, which
matches the client's own de-duplication.

`applied` / `appliedAt` record whether this ref set has been pushed to every router.
They are advisory: the panel recomputes the truth from live configs via
`groupStatus` / `driftedRouters` / `unknownRouters` / `isAppliedEverywhere`, where
"same" means set equality of the router's rule-set refs for that outbound and routers
whose config could not be read are reported as unknown rather than drifted. Editing
refs (`updateRuleRefs`) clears `applied` unless the set is unchanged. Actually pushing
a rule entry onto a router is `applyGroupRefs` in `config-pool-ops.ts`, which only
works when the target router already has an outbound with the same name.

## Persistence and the `/pool` contract

`shared_pool_v2` is a single kv row (see
[SQLite Persistence](../concepts/persistence-sqlite.md) for the `kv` table and the
`poolKVGet`/`poolKVSet` test seam).

- `GET /pool` — returns `ok`, `saved`, `version`, `nodes`, `rules`, `updatedAt` and a
  `projected` count. `saved=false` means the server has no record yet; the console
  then treats local `localStorage` data (`sbm.sharedPool.v2` / `v1`) as legacy state
  to migrate up. Malformed or empty kv content also yields `saved=false`.
- `POST /pool` — a full replacement, not a merge: the body's `nodes`/`rules` are
  stripped of projections, normalized, stamped with `version: 2` and `updatedAt`, and
  written whole. Validation failures answer `400`, storage failures `500`.
- Normalization assigns `n-<ms>-<i>` / `r-<ms>-<i>` ids when missing or (for nodes)
  duplicated, defaults `addedAt`, and trims `tag`/`group`/`refs`.
- Saving an empty pool is allowed and still returns `saved=true`; that is deliberate,
  because a user who clears the pool must not have legacy local data re-migrated on
  the next fetch.

On the console, `PoolApiService` implements the `PoolRemoteTransport`
(`fetch()` / `save()`) with the vault headers, and `App` attaches it at startup and
calls `syncFromServer()`. `SharedPoolService` tracks `syncState`
(`local` / `loading` / `saving` / `synced` / `error`). When a push fails it writes the
state back to `localStorage` as a fallback so a refresh does not lose data, and
`retrySync()` re-pushes (or re-fetches when nothing is pending). A successful server
read clears the legacy local keys — the server row wins.

## Single source of truth: the VPS ledger projection

`service/pool_vps.go` exists because managed node information used to live twice: in
`vps.node_json` (written at deploy/probe) and as a copy inside the pool, so editing
one side left the other stale and the generated subscription disagreed with the
server's actual config. The rule set now is:

1. **The `vps` ledger is the only storage for managed nodes.** Its `node_json` is the
   authoritative value (see [Remote VPS](remote-vps.md)).
2. **The pool is still the only read/dispatch entry point**, but it projects ledger
   rows instead of storing them. `GET /pool` calls `loadVpsList()` and then
   `mergeVpsProjection`. A ledger row is projected only when `node_json` is non-empty,
   parses as an object and yields both `tag` and `server`; otherwise it is skipped
   (a never-deployed row has no node info). The projection sets
   `id = "vps:" + host`, `sourceApi = "vps:" + host`, `sourceName` from the ledger
   name, `vpsHost = host`, `kind = endpoint` for `masque*` types, and keeps the raw
   `node_json` as the payload. For masque primary nodes the tag is normalized with
   `normalizeMasquePrimaryTag` and the payload's `tag` is rewritten to match, so a
   dirty historical tag cannot push the real variant aside.
3. **Read-time merge drops legacy copies.** `mergeVpsProjection` emits projections
   first, then keeps kv entries except those that (a) carry the `vps:` id prefix, (b)
   match a projection on case-insensitive `vpsHost` + `tag`, or (c) share a `tag` and
   a `server` with a projection — the last rule catches copies that lost their
   `vpsHost` field. A manual entry on the same host with a *different* protocol (for
   example a hand-added `anytls` variant of a managed host) is not a duplicate and is
   kept.
4. **Saves strip projections.** `POST /pool` runs `stripVpsProjection` before
   normalization, so an entry with the `vps:` prefix is never written back. The
   console also refuses to edit or delete them: `isVpsProjected(id)` hides the edit and
   delete buttons and renders a "ledger" badge instead of the "manual" one.
5. If reading the ledger fails, `GET /pool` logs the error and returns the pool data
   alone rather than failing the whole request.

The consequence is an end-to-end identity: console pool, generated subscription and
the server's live config all derive from one row. Editing the ledger (for instance
changing `server_port`) changes what the pool returns; no second copy can shadow it.

```mermaid
flowchart TD
    KV["kv shared_pool_v2: manual and builtin entries"] --> MERGE
    LEDGER["vps table node_json (authoritative)"] --> PROJ["vpsRecordToPoolNode: id vps:host"]
    PROJ --> MERGE["mergeVpsProjection"]
    MERGE --> GET["GET /pool: projections first, then kept kv entries"]
    GET --> CONSOLE["console SharedPoolService"]
    CONSOLE --> POST["POST /pool"]
    POST --> STRIP["stripVpsProjection"]
    STRIP --> NORM["normalizeSharedPool"]
    NORM --> KV
```

Read path projects the ledger and drops legacy copies; the save path strips projections before writing kv.

The console's `upsertVpsClient` is the corresponding write-side behaviour: it no
longer inserts a copy into the pool, it triggers a re-sync and reports the projected
`vps:<host>` id. The VPS panel distinguishes "synced" from "drifted" by comparing
extracted client nodes against pool entries with `matchClientInPool` (fingerprint
match first, then `vpsHost` / `sourceApi`).

## Builtin DIRECT

`addNode` deliberately rejects `selector`, `urltest`, `direct` and `block` — the pool
only accepts real nodes. `DIRECT` is nevertheless a legitimate group member, so it is
seeded as its own entry:

```
{ id: 'builtin:direct', sourceApi: 'builtin', sourceName: '内置出站',
  tag: 'DIRECT', kind: 'outbound', node: { type: 'direct', tag: 'DIRECT' } }
```

- **Seeding** happens in the pool panel: `ngOnInit` runs
  `pool.syncFromServer().then(() => pool.ensureBuiltinNodes())`, so it is seeded only
  after the server row has been read.
- **Idempotent**: `ensureBuiltinNodes` returns immediately when any entry already has
  `tag === 'DIRECT'` and `node.type === 'direct'` (whether that is the builtin entry or
  a user's own DIRECT), so repeated calls never produce a second row.
- **Not deletable**: `isBuiltinNode` (a fixed set of `builtin:direct`) hides the delete
  button, and if the entry ever disappears the next sync re-seeds it.
- **Persisted normally**: it has no `vps:` prefix, so it round-trips through
  `POST /pool` like any manual entry.
- **Deduped when composing**: `composeSubscribeConfig` collects the template's builtin
  outbounds (`direct` / `block` / `dns`), treats their tags as known group members, and
  appends only those whose tag was not already emitted by draft nodes or groups. A
  pool `DIRECT` dragged into a group and the template's own `DIRECT` therefore produce
  exactly one outbound. When a saved subscription is read back into a draft,
  `draftFromConfig` skips `direct` / `block` / `dns` outbounds so the builtin never
  becomes a canvas node.

## Server-side latency probing

`POST /pool/ping` (`service/pool_ping.go`) measures TCP connect latency from the 99
host, because the browser cannot open raw TCP and the console's own host may not be
representative of the router's path. It is the one pool endpoint that uses
`bucketWriteAuth` rather than `sessionOrKeyAuth` (see
[Auth and CORS](auth-and-cors.md)).

- Request: `{"targets":[{"id":"<pool id>","server":"host","port":443}]}`; response:
  `{"ok":true,"results":{"<id>":{"ok":true,"ms":42}}}` with `error` instead of `ms`
  on failure.
- One TCP handshake per target including DNS resolution, 2.5 s timeout, at most 12
  concurrent dials, and at most 200 targets per request (more, or an empty list, is
  `400` — the cap exists to keep the endpoint from being usable as a scanner).
- Ports may arrive as number or string; out-of-range or non-numeric ports and an empty
  server are reported per-target as errors. Timeouts report the literal `timeout`;
  sub-millisecond successes are recorded as `1` ms so the UI never shows a misleading
  `0`.
- UDP-only protocols (`masque` / QUIC) usually fail the TCP handshake; the panel shows
  them as unmeasurable.
- Strictly read-only: no config or storage is touched. `poolPingDial` is the injection
  seam used by the tests.

The panel builds targets from `node.server` / `node.server_port` for a single node, a
whole server group, or the entire pool, and colours results by threshold
(<200 ms good, <500 ms mid, otherwise slow).

## How the console consumes the pool

- **Pool panel** (`shared-panel.ts` / `.html`) renders the flat list grouped by server
  (`groupPoolNodesByServer`, case-insensitive host, orphans last), filters by
  tag/type/server/vpsHost, and badges each row as builtin, ledger or manual plus
  `endpoint` when applicable. Rows are draggable onto a router's same-named node row
  to overwrite it (`replaceSameNameNode`, which refuses to change `kind`).
- **Duplicate detection** uses `fingerprints()` — `nodeFingerprint(node, kind)`, a
  stable key-sorted JSON of the node minus its tag — so the config pane can mark a
  router node as already shared and block re-dragging it.
- **Subscription composition** (`subscribe-compose-model.ts`): the left column is the
  pool (outbound nodes plus rule entries), drag targets are group cards, and the draft
  is a registry of nodes plus groups referencing them. `applyPoolToDraft` refreshes
  draft node definitions from the current pool so that editing the pool and then
  re-saving an old subscription does not write the stale snapshot back; pool-absent
  members are removed from the canvas nodes and flagged. `mergeTemplateGroups` fills
  missing group members from the pool by tag. See
  [Subscription Compose Workflow](../workflows/subscription-compose.md) and
  [Console Data Flow](../workflows/console-data-flow.md).
- **JSON import/export** round-trips the pool's own export shape, a router
  `config.json`, a bare outbound, or any mix of those; duplicates collapse by
  `kind:tag`, and non-node types (`selector`, `urltest`, `direct`, `block`, `dns`,
  `masquerade`) are skipped.

## Tests that pin this behaviour

- `service/pool_test.go` — auth is required on both handlers; a full SQLite round trip
  through an isolated temp database with `poolKVGet`/`poolKVSet` swapped in; nested
  secrets and `endpoints` payloads survive; refs are de-duplicated; saving an empty
  pool keeps `saved=true`; invalid payloads (missing tag, non-object `node`, blank
  group, empty refs) return `400`.
- `service/pool_vps_test.go` — projection fields and the masque tag normalization,
  non-projected rows (empty/broken/missing tag), the merge de-duplication matrix
  (legacy copies dropped, builtin `DIRECT` and same-host other-protocol entries kept),
  the save-side strip, and the end-to-end "pool follows the ledger" case.
- `service/pool_ping_test.go` — address assembly including IPv6, the result shape for
  ok / sub-millisecond / timeout / refused / bad port, the empty and over-limit
  rejections, and the auth requirement.
- `web/console/test/ops/pool-nodes.mjs` (with `pool-rules.mjs`, `pool-override.mjs`,
  `rule-applied.mjs`, `fingerprint.mjs`) — server sync, migration and retry, grouping
  by server, builtin seeding idempotence, import normalization, rule-pool semantics.

## Related pages

- [Service Modules](../architecture/service-modules.md) — where `pool.go`,
  `pool_vps.go` and `pool_ping.go` sit in the Go service.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `kv` table and the
  `shared_pool_v2` row.
- [Remote VPS](remote-vps.md) — the ledger whose `node_json` is authoritative.
- [Console Frontend](../architecture/console-frontend.md) — the panel and service
  layout that hosts the pool UI.
- [Console Data Flow](../workflows/console-data-flow.md) — startup sync and draft flow.
