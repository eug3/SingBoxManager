---
type: concept
title: Shared Node & Rule Pool Model
description: The cross-backend shared pool — kv shared_pool_v2, node fingerprints, the three console sections, VPS-ledger projection with id vps:<host>, server-side ping, built-in DIRECT, and per-router applied rules — and its single-source-of-truth invariant.
tags: [shared-pool, nodes, rules, subscription, vps, fingerprint, console]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-3c480229ae6e0a8240c347fd
    resource: repo://service/pool_ping.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
  - id: openwiki-source-6ca66ad6a256a03806f9f087
    resource: repo://web/console/src/app/rule-apply-batch.service.ts
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-63ee07fe4089d83184693ecf
    resource: repo://web/console/src/app/shared-pool-model.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Shared Node & Rule Pool Model

The shared pool is the console's cross-backend warehouse of reusable configuration
elements: **nodes** (a full outbound/endpoint object), **rule groups** (a group
tag plus its whole set of `rule_set` refs), and the **subscription drafts** built
from them. It is reached from the ⚖ shared-pool tab (`shared-panel.ts`) and
backed by the 99 Go service's SQLite `kv` table under the single key
`shared_pool_v2`. The server side is `pool.go`, `pool_ping.go`, and
`pool_vps.go`; the console side is `shared-pool.service.ts` (state + sync),
`shared-pool-model.ts` (pure functions), `pool-api.service.ts` (HTTP),
and `shared-panel.ts` (UI). Routes are registered in `main.go` and gated by
`sessionOrKeyAuth` (login cookie or `X-Vault-Key`); `/pool/ping` uses the
stricter `bucketWriteAuth` (same-origin or key).

The defining invariant is **one source of truth per kind of data**:
the VPS ledger is authoritative for managed nodes; `/pool` only *projects*
those nodes into the read view with id `vps:<host>` (managed, read-only);
legacy/duplicate KV copies are dropped; and `/pool` save excludes the
projections. Hand-added nodes and rule groups live only in pool KV.

## Data model

A `sharedPoolRecord` is `{ version: 2, nodes, rules, updatedAt }` stored as one
JSON blob in `kv["shared_pool_v2"]`. Nodes carry `id`, `sourceApi`, `sourceName`,
`vpsHost`, `tag`, `kind` (`outbound` or `endpoint`), the full node object as
`json.RawMessage`, and `addedAt` — the raw message preserves every nested field
(keys, TLS, transport, special numbers) verbatim. Rules carry `id`, `group`
(an outbound tag), `refs` (rule_set names), `applied` / `appliedAt`, `originName`,
and `addedAt`. `loadSharedPool` fills in defaults (version 2, empty arrays) for
a missing or corrupt row; `saveSharedPool` marshals and upserts the whole record
via `kvSet`. A `saved=false` response means the server has no record yet and the
console should migrate its old localStorage.

```mermaid
erDiagram
    KV {
        text key PK
        text value
        text updated_at
    }
    POOLRECORD {
        int version
        json nodes
        json rules
        text updated_at
    }
    POOLNODE {
        text id PK
        text sourceApi
        text vpsHost
        text tag
        text kind
        json node
        int addedAt
    }
    POOLRULE {
        text id PK
        text group
        json refs
        bool applied
        int appliedAt
        int addedAt
    }
    VPS {
        text host PK
        text name
        text nodeJson
    }
    KV ||--|| POOLRECORD : "shared_pool_v2 value"
    POOLRECORD ||--o{ POOLNODE : "nodes"
    POOLRECORD ||--o{ POOLRULE : "rules"
    VPS ||--o| POOLNODE : "projects read-only vps host"
```

*The record is one KV blob; managed pool nodes are projections of VPS ledger rows,
not stored copies (the relationship is conceptual — no SQL foreign keys).*

## Single source of truth: the VPS ledger projection

This is the most important behavior of the pool and the reason `pool_vps.go`
exists. Managed node info used to live in two places — the ledger's `node_json`
and a separate pool copy — which let the pool/subscription disagree with the
server's real config. The model is now a **one-way projection**:

- `GET /pool` (`handlePoolGet`) loads the KV record and `loadVpsList`, then calls
  `mergeVpsProjection`. Each ledger record with a parseable `node_json`
  (`tag` + `server` present) becomes a pool entry via `vpsRecordToPoolNode`:
  id `vps:<host>`, `sourceApi: "vps:<host>"`, `vpsHost` set, `kind=endpoint` for
  a `masque*` type and `outbound` otherwise. Entries without a deployed node are
  skipped. The response includes `projected` (the count).
- `mergeVpsProjection` **drops legacy/duplicate KV copies**: any stored entry
  whose id already starts with `vps:`, any entry with the same (lowercased)
  `vpsHost` + tag as a projection, and any entry with the same tag + server even
  when `vpsHost` was lost. Entries for the same host but a different tag (e.g. a
  manually added anytls variant) are kept. Projections are placed before the
  retained manual/built-in entries.
- `POST /pool` (`handlePoolSave`) calls `stripVpsProjection` before
  `normalizeSharedPool`, so a `vps:` entry can never be written back into KV —
  doing so would recreate a stale second copy.
- The front end mirrors this: `isVpsProjected(id)` marks `vps:` entries read-only,
  and `upsertVpsClient` / `pullFromVps` only trigger a `syncFromServer` instead
  of storing a local copy.

The consequence is closed-loop freshness: changing a port or SNI in the ledger
immediately changes what `/pool` returns, and the console, the subscription built
from the pool, and the server config all agree. `TestPoolFollowsVpsRecord`
asserts exactly this (443 → 8443 follows the ledger); `TestMergeVpsProjection` and
`TestStripVpsProjection` cover the dedup and strip rules. `vpsRecordToPoolNode`
also normalizes a historic masque primary tag via `normalizeMasquePrimaryTag`
(e.g. `ali-anytls` → `ali-masque`) in both the tag and the node JSON, so a real
anytls node is not squeezed to `ali-anytls-2`.

## Validation, normalization, and outbound dedup

`normalizeSharedPool` is the gate on every save:

- Nodes: tag must be non-empty; `node` must be a non-empty JSON object;
  `kind` defaults to `outbound` and is `endpoint` only when explicitly given.
  A missing or duplicate id is regenerated (`n-<ms>-<i>`); `addedAt` defaults
  to now.
- Rules: group must be non-empty; refs are trimmed and de-duplicated, and a
  rule with no refs is rejected. Rules are keyed by **group** — a later rule
  with the same group name replaces the earlier one (outbound-tag dedup, so a
  group has exactly one rule entry in the pool), retaining its position.
  Invalid input returns HTTP 400; storage failures return 500.

On the console side, `addNode` treats the same `sourceApi` + tag as one node
(overwrite), rejects groups/built-ins (`selector`, `urltest`, `direct`, `block`),
and `addRuleGroup` likewise keeps one entry per group name and resets it to
"未应用" on re-add. `fingerprints()` and the `nodeFingerprint` pure function
(strip `tag`, stable-JSON the rest, prefix with `kind`) mark a router node as
already shared so it cannot be added twice; `nodeIdentity` / `looksLikeSameNode`
(kind + type + server + server_port, all non-empty) recognize a renamed-but-same
node for the confirm-before-overwrite path. `groupPoolNodesByServer` groups the
pool view by normalized server so different protocols on one host sit together.

## Built-in DIRECT and outbound tag dedup

DIRECT is a legal outbound (direct connection) but `addNode` refuses `direct`,
so it is **seeded separately**: `SharedPoolService.builtinNodeIds` contains
`builtin:direct`, and `ensureBuiltinNodes()` inserts a fixed entry
(id `builtin:direct`, tag `DIRECT`, node `{type:"direct",tag:"DIRECT"}`) if none
with tag `DIRECT` and type `direct` exists. The console calls
`syncFromServer().then(() => ensureBuiltinNodes())` on init (`shared-panel.ts`),
so if a user deletes it the next sync restores it; the UI does not offer delete
for built-in ids. This lets a user drag DIRECT into a group as an outbound the
same way as any shared node.

## Console persistence flow

`SharedPoolService` is deliberately DI-free so it can be unit-instantiated. It
starts from localStorage (`sbm.sharedPool.v2`, legacy `.v1`), then
`PoolApiService` is attached at app startup (`app.ts`, `attachRemote`) and
`GET/POST /pool` becomes authoritative. `PoolApiService.fetch/save` add the
vault headers and `Cache-Control: no-cache`.

- On `syncFromServer`, if `resp.saved` is true the server wins: state is
  replaced, legacy localStorage cleared, `syncState` set to `synced`.
  If `saved=false` and local legacy data exists, `queuePush` uploads it once.
- Mutations bump `mutationEpoch` (a stale in-flight fetch is discarded) and
  trigger `queuePush`, which loops while dirty, snapshots `{version:2,nodes,rules}`,
  and posts it. A failed push writes a local fallback and marks
  `pushPendingRetry`, surfaced through `syncState` (`local`/`loading`/`saving`/
  `synced`/`error`); `retrySync` re-pushes or re-fetches. An empty save is a
  valid `saved=true` state, so a cleared pool does not re-migrate old data.

```mermaid
flowchart TD
    UI["SharedPanel three sections"] --> SVC["SharedPoolService signals"]
    SVC --> API["PoolApiService GET POST /pool"]
    API --> SRV["Go handlePoolGet handlePoolSave"]
    SRV --> KV["SQLite kv shared_pool_v2"]
    SRV -->|"GET projects ledger"| MERGE["mergeVpsProjection"]
    LEDGER["SQLite vps ledger nodeJson"] --> MERGE
    MERGE -->|"id vps host read-only"| SVC
    SVC -->|"POST strips projections"| KV
    PING["POST /pool/ping"] --> TCP["server-side TCP dial"]
```

*Reads merge ledger projections into the KV view; saves strip them back out —
the ledger stays the only store for managed nodes.*

## Server-side ping (test latency)

`POST /pool/ping` measures one TCP handshake from the 99 host to each node's
server — browsers cannot open raw TCP and the 99's connectivity to the
airports/self-hosted machines best matches real routing. It is a read-only
operation: no config change, no storage write. Each `target` is
`{id, server, port}`; `pingHostPort` accepts number/string/`json.Number` ports
and rejects invalid ports (≤0 or >65535) or an empty server. Results are keyed by
id: `{ok, ms, error}`; `net.Error` timeouts become `timeout`, other failures
carry the raw error, and a sub-millisecond success is clamped to `ms=1` so it
does not look unmeasured.

Limits are deliberate anti-abuse / security properties: **2.5 s** timeout per
dial (`poolPingTimeout`, including DNS), **12** concurrent connections
(`poolPingConcurrency`, a buffered channel semaphore), and at most **200**
targets per request (`poolPingMaxTargets`; over the limit or empty → 400,
no key → 401). `poolPingDial` is an injected hook so tests never touch the
network. UDP-only protocols (masque/quic) usually fail the TCP handshake and
are shown as "不可测" by the front end. `TestPingHostPort`, `TestPoolPingResults`,
and `TestPoolPingRejects` cover address parsing, concurrent result shapes, and
limits. The console fires `/pool/ping` from `runPing` for a single node, a
server group, or all nodes, coloring results green <200 ms / yellow <500 ms /
red otherwise (`shared-panel.ts`).

## Per-router rule apply and the "applied" model

A shared rule group is a *desired* set of rule_set refs for a group tag; whether
it is actually applied is computed **per router**, not stored as one global
flag. `routerGroupRefs` collects the union of `rule_set` refs on rules whose
`outbound` equals the group, and treats a router as having the group if any
outbound/endpoint tag matches (plus built-in `direct`/`block`/`dns`).
`groupStatus` compares those refs with the pool `refs` as sets (`sameRefSet`,
order-insensitive) for every router; a router without the group is not counted
as pending, and a router whose config could not be read is "unknown" rather
than "drifted" (`driftedRouters` vs `unknownRouters`).
`isAppliedEverywhere` returns true only when every router that has the group
(or is unknown) is consistent. The shared panel's `ruleStatus` computed feeds
badges and the drift warning.

Applying is a deliberate gesture: `addRuleGroup` / `updateRuleRefs` create or
change refs in "未应用" state (a same-set ref edit preserves `applied`), leaving
routers untouched until the user opens the batch dialog. `RuleApplyBatchService`
plans then executes each router independently: read config → `applyGroupRefs`
→ sync `rule_set` definitions (add missing `<prefix><tag>.srs`, block on stale
still-referenced buckets) → `sing-box check` → apply (backup → replace → restart
→ health → rollback on failure). A router already in the target state is skipped
without a restart; one router's failure does not block the others. After the
batch, `onBatchFinished` re-audits all routers; a successful detach clears the
pool's `applied` flag. Node overrides follow a similar staged path:
`replaceSameNameNode` replaces a same-tag node in a `ConfigDraftService` draft
(the tag and position are preserved), staged for "保存并重启" rather than
written directly. See [Router Config Apply Flow](../workflows/router-config-apply.md)
for the apply chain.

## Sections and import/export

The UI has three independent sub-sections (`Section = 'nodes' | 'rules' |
'subscribe'`), each with its own current-router selection:

1. **Nodes** — drag a router node into the pool (`addNode`), edit JSON, drag a
   pool entry back onto a same-name (or confirmed near-name) node row, ping, and
   link/unlink to a VPS host (`linkNodeToVps` / `unlinkVpsHost`).
2. **Rules** — drag a group + its refs into the rule pool, edit refs, plan and
   apply/detach across routers.
3. **Subscribe** — compose a subscription config from pool nodes and rule
   groups on a `ComposeDraft` canvas, preview as a graph or Monaco JSON, validate
   references, and save via `SubscribeService` to a publicly readable file.
   `draftFromConfig` + `applyPoolToDraft` refresh stored node definitions from
   the pool when reloading a subscription so stale copies are not re-written.

`exportJson()` emits `{version:2,nodes,rules}`; `importJson()` and the pure
`normalizePoolImport` accept several shapes — the pool's own export, a router
`config.json` (`outbounds`/`endpoints`, skipping group/built-in types), a single
bare node object, or a mixed array — de-duplicating by kind + tag (last wins).

## Operations and failure notes

- Auth: `GET`/`POST /pool` require `sessionOrKeyAuth`; `/pool/ping` requires
  `bucketWriteAuth`. All handlers call `preflight` first. No secret values are
  stored in plain pool prose here; node JSON may legitimately contain keys and
  is preserved opaquely by `json.RawMessage`.
- Idempotency: repeated saves with identical content are harmless; an empty
  save persists `saved=true`; built-in DIRECT is re-seeded after sync.
- Storage failures, bad JSON, missing tag/group/refs, and oversized ping batches
  are the main failures. The console sets `syncState='error'` and offers manual
  retry with a localStorage fallback so a refresh does not lose edits.
- Extension points: new node kinds/extensions ride in the opaque node object;
  new settings reuse the `kv` bag; adding a rule target means implementing the
  per-router group status and batch plan, not touching storage.

## Focused tests

- `service/pool_test.go`: auth (401), SQLite round-trip with secret preservation
  and normalization, empty-pool persistence, and 400 validation.
- `service/pool_vps_test.go`: projection, historic masque tag normalization,
  merge/dedup ordering, strip, and ledger-follows (`TestPoolFollowsVpsRecord`).
- `service/pool_ping_test.go`: host/port parsing, result shapes, limits, 401.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — service layer and tab shell.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `kv` table and migration.
- [Remote VPS Management](../concepts/remote-vps.md) — the authoritative node ledger.
- [Console Data Flow](../workflows/console-data-flow.md) — where the pool fits in console data flow.
- [Publish Rule Bucket](../workflows/publish-rule-bucket.md) — the rule_set files the pool references.
