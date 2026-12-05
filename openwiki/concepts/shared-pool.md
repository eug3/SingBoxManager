---
type: concept
title: Shared Node & Rule Pool Model
description: The cross-system shared pool — node identity and server grouping, the VPS-ledger projection that makes managed nodes read-only, rule-set ref apply/detach with definition sync and drift detection, and server-side TCP latency probing.
tags: [shared-pool, rule-sets, vps-ledger, node-fingerprint, drift-detection, latency-probe]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-3c480229ae6e0a8240c347fd
    resource: repo://service/pool_ping.go
  - id: openwiki-source-b9fb757b245cad585a4992ea
    resource: repo://service/pool_test.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-8a3a1b7ae2012f55b79730f9
    resource: repo://web/console/src/app/config-pool-ops.ts
  - id: openwiki-source-2dd5c4a8e085069e4ca29145
    resource: repo://web/console/src/app/rule-apply-batch-dialog.ts
  - id: openwiki-source-6ca66ad6a256a03806f9f087
    resource: repo://web/console/src/app/rule-apply-batch.service.ts
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-63ee07fe4089d83184693ecf
    resource: repo://web/console/src/app/shared-pool-model.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Shared Node & Rule Pool Model

The shared pool is the console's cross-backend warehouse of reusable
configuration elements. It has two halves: a **node pool** (complete
outbound/endpoint objects that can be dragged onto routers or composed into
subscriptions) and a **rule pool** (a group name mapped to one set of `rule_set`
references). The server persists both as one JSON record in the SQLite `kv`
table under key `shared_pool_v2`; `GET /pool` reads it and `POST /pool` writes
it in full, both behind `sessionOrKeyAuth`. A third endpoint, `POST /pool/ping`,
measures node latency from the server without touching storage. The frontend
counterpart is `SharedPoolService`, backed by pure helpers in
`shared-pool-model.ts` and `config-pool-ops.ts`.

## The single-source invariant

Managed nodes have exactly one authoritative home: the **VPS ledger** (the
`vps` table's `node_json`, written by deploy/probe). `/pool` is the single
read/delivery surface, but it does **not** store a second copy of a managed
node. On read, each ledger record is projected into a read-only pool entry whose
id is `vps:<host>`; on write, every `vps:`-prefixed entry is stripped before
normalization so it can never be persisted back into the pool KV. The console,
the subscription composer, and the server's actual configuration therefore all
see the same value, and editing the ledger immediately changes what the pool
reports. Manual pool entries (including other protocols on the same server) and
built-in entries continue to live in the pool KV and are unaffected.

```mermaid
flowchart TD
    LEDGER["SQLite vps ledger - authoritative node_json"] --> PROJECT["vpsRecordToPoolNode"]
    PROJECT --> MERGE["mergeVpsProjection"]
    KV["Pool KV shared_pool_v2 - manual and builtin entries"] --> MERGE
    MERGE --> GET["GET /pool - nodes plus projected count"]
    GET --> SAVE["POST /pool - stripVpsProjection before normalize"]
    SAVE --> KV
```

*The ledger is projected on read and its projections are dropped on write, so
managed nodes never acquire a second copy in the pool KV.*

### Projection and de-duplication (`pool_vps.go`)

`vpsRecordToPoolNode` skips records with empty, malformed, or tag/server-less
`node_json` (an undeployed ledger row has no node info). For `masque` types it
normalizes a historically corrupted primary tag such as `ali-anytls` back to
`ali-masque` so a genuine AnyTLS client keeps its original name, and it sets
`kind = endpoint`. The projected entry carries `SourceAPI = "vps:<host>"`,
`VpsHost`, the ledger `Name`, the tag, and the original node JSON.

`mergeVpsProjection(kvNodes, vpsList)` puts projections first, then keeps the
KV entries that survive three de-duplication rules:

- any id already starting with `vps:` is discarded (a stale projection must not
  become a second copy);
- a KV entry with the same lowercased `vpsHost` **and** the same tag as a
  projection is discarded (old historical copy);
- a KV entry whose tag matches a projection's tag and whose JSON `server`
  matches that projection's server (case-insensitive) is discarded even if its
  `vpsHost` field was lost.

Everything else is kept — notably a manually added variant on the same server
under a different tag. The function returns `(merged, projected)`, and the
`projected` count is included in the `GET /pool` response. The UI surfaces the
managed state per entry with a 「台账」 badge and hides edit/delete controls on
those entries (see `shared-panel.html`).

`GET /pool` loads the ledger via `loadVpsList()`; if that fails it logs the error
and returns the pool KV data alone rather than failing the request. `POST /pool`
runs `stripVpsProjection` before `normalizeSharedPool`, then saves the cleaned
record, so a client that echoes projected entries back still cannot persist them.

## Node identity, grouping, and badges

Node identity is tag-independent, because the same node may be renamed on a
router:

- `nodeFingerprint(node, kind)` is `kind + '|' + stableJson(node with tag
  removed)` — a sorted-key JSON string. `SharedPoolService.fingerprints()` and
  the panel's `isShared()` use it to mark router rows whose configuration is
  already in the pool and block a duplicate drag.
- `nodeIdentity` / `looksLikeSameNode` compare `kind + type + server +
  server_port` (lowercased, trimmed), deliberately ignoring tag. All three
  fields must be non-empty, otherwise `DIRECT`, groups, and empty fields would
  false-positive. The panel uses this for the "same server and port but renamed"
  drop mode, which asks for confirmation before overwriting.
- `replaceSameNameNode` overwrites a target in place with the pool object's full
  JSON while keeping the target's tag and position; it accepts a different tag
  only with explicit `allowDifferentTag`, refuses kind mismatches, and never
  adds a node or touches group/rule references.
- `groupPoolNodesByServer` groups by lowercased `node.server` (different
  protocols on one server share a group, ordered by first appearance) and puts
  server-less entries into a trailing "未写服务器" group.

The pool shows three provenance badges. **台账 / managed** entries are the
`vps:` projections above and are read-only. **手工 / manual** entries have no
ledger row and are fully editable. **内建 / built-in** entries use fixed ids;
`builtinNodeIds = { 'builtin:direct' }`, and `ensureBuiltinNodes()` seeds a
`DIRECT` outbound after the first server sync so it can be dragged into any
group as a legal exit. Built-in entries are not deletable and are re-seeded on
the next sync if removed.

## Persistence, validation, and import

`normalizeSharedPool` validates every node (non-empty tag; `node` must be a JSON
object kept as `json.RawMessage` so keys and unusual numbers survive verbatim;
missing/duplicate ids get generated) and every rule (non-empty group; at least
one de-duplicated `rule_set` ref; duplicate groups collapse to the last entry).
`loadSharedPool` returns `saved=false` when the key is absent or unparsable —
the signal `SharedPoolService.syncFromServer()` uses to migrate legacy
localStorage data up once. Empty saves are valid and keep `saved=true`, so a
user who deliberately clears the pool is not migrated back.

`SharedPoolService` is storage-agnostic and DI-free for Node tests: it starts
with localStorage (`sbm.sharedPool.v2`, legacy `.v1`) and switches to the 99
backend once `attachRemote(PoolApiService)` is called at app startup. Saves are
dirty-debounced with a `mutationEpoch` guard so a stale in-flight response
cannot overwrite newer edits; a failed push writes a local fallback and sets
`pushPendingRetry` for `retrySync()`. `exportJson()` emits `{version:2,nodes,
rules}`; `importJson()` accepts the pool's own export, a router `config.json`
(`outbounds`/`endpoints`, skipping group and built-in types), a bare node object,
or an array mixing these, de-duplicating by `kind:tag` with later entries winning.

## Rule pool: apply, detach, and definition sync

A rule-pool entry is `{group, refs, applied, appliedAt, originName}` — one set
of `rule_set` references per outbound tag. Adding or re-adding a group is
source-agnostic (one row per group) and resets `applied` to false; editing refs
resets `applied` too unless the set is unchanged.

`config-pool-ops.ts` provides the pure document transformations:

- `applyGroupRefs(doc, group, refs)` only unifies the **refs** for that group
  name. If rules with `rule_set` and `outbound === group` already exist, the
  first one keeps its position and receives the de-duplicated ref set while the
  rest are merged away; if none exist but a same-named outbound does, a new
  `{rule_set, outbound: group}` rule is inserted after the last rule-set block;
  if there is no same-named outbound it returns `ok:false` with a reason. Rules
  with `port`/`ip_cidr` or other matchers, the outbound definition, and group
  members are never touched. `detachGroupRefs` removes only those rules whose
  ref set equals the target set.
- `ensureRuleSetDefs` adds missing `route.rule_set` definitions as
  `{type:"remote", format:"binary", url:"<prefix><tag>.srs",
  update_interval:"1m"}`, inferring the prefix from existing remote URLs; with
  no inferable prefix it fails rather than guessing. `staleRuleSetDefs`
  identifies definitions whose remote bucket no longer exists in NAS. Unused
  stale definitions are pruned by `pruneRuleSetDefs`; a stale definition that
  is still referenced is **blocking**, because sing-box pre-downloads every
  definition and would fail to start. `dropBrokenRuleSetRefs` is only invoked
  when the user explicitly opts into "ignore broken refs", stripping those tags
  from rules and deleting rules left empty (`retagRuleSetDefs` handles the
  related rename case).

`RuleApplyBatchService.syncDefs` composes those helpers. `loadBucketNames()` is
cached for one batch and returns `null` on failure, which takes the conservative
path (add definitions, but skip stale-definition pruning/blocking).

### Batch apply flow

`plan(group, refs, backends, mode, opts)` is a read-only dry run: it fetches each
router's config, clones it, applies `applyGroupRefs` (or `detachGroupRefs`), runs
`syncDefs` on the clone, and classifies each step as `pending`, `skipped`
(already identical, or no matching outbound), or `fail` (definitions cannot be
synced / blocking stale refs). `run(plan)` executes only the `pending` steps one
router at a time: read config → apply refs → sync definitions → `router.check`
→ `router.apply` (server-side backup → replace → restart → health check →
rollback on failure). A failure on one router does not stop the others, and `run`
supports cancellation. Steps that were already identical are skipped so routers
are not needlessly restarted; `ApplyPlan`/`BatchStep` carry `unchanged` and
`detail` to distinguish "already consistent" from "not applicable". The dialog
(`rule-apply-batch-dialog.ts`) drives `planning → confirm → running → done`, and
`shared-panel.onBatchFinished()` re-reads every router and clears the pool's
`applied` flag after a successful detach.

```mermaid
flowchart TD
    PLAN["plan: read each router config and clone it"] --> APPLYREFS["applyGroupRefs or detachGroupRefs plus syncDefs"]
    APPLYREFS --> MATCH{"already at target state?"}
    MATCH -->|"yes"| SKIP["skipped unchanged - no restart"]
    MATCH -->|"no"| BLOCK{"blocking stale definitions?"}
    BLOCK -->|"yes"| FAIL["fail with explicit reason"]
    BLOCK -->|"no"| CONFIRM["confirm dialog shows the plan"]
    CONFIRM --> RUN["run per router: read, mutate, sing-box check, apply"]
    RUN --> OUTCOME["backup, replace, restart, health check, rollback on failure"]
```

*The batch previews every router, then applies only the pending ones, each
through the full check-and-apply chain.*

## Cross-router drift detection

"Applied" is derived from actual router state, not just the pool's flag.
`routerGroupRefs(doc, group)` collects the union of `rule_set` refs for rules
whose outbound is that group and reports whether a same-named outbound exists
(outbounds, endpoints, plus `direct`/`block`/`dns`). `groupStatus` compares that
set with the pool's refs per router using set equality (`sameRefSet`, order
insensitive) and yields `missing`, `extra`, and `same`. Routers without the
group name are excluded — they do not use the group, so they are not "unapplied".

`driftedRouters` keeps only routers that were read successfully, have the group,
and differ; `unknownRouters` are those whose config could not be read and must be
reported separately ("没核对到"), never mislabelled as drift from a transient
network failure. `isAppliedEverywhere` requires every used router to match. The
panel's `ruleStatus()` computed feeds `groupStatus` with each backend's cached
config; `refreshAllDocs(true)` clears that cache first so a post-apply recheck
does not report stale "unapplied/drift" state. The `drift` computed lists only
rules marked applied whose routers have actually diverged.

## Server-side latency probing

`POST /pool/ping` is the measurement path: the browser cannot open a raw TCP
socket, while the 99 host's connectivity to the airports/self-hosted machines
closely matches the post-delivery route. The handler uses `bucketWriteAuth`
(same-origin console or vault key), accepts `{targets:[{id,server,port}]}`, and
returns `{ok:true, results:{<id>:{ok,ms,error?}}}`. Each target performs one
`net.DialTimeout("tcp", ...)` including DNS, with a **2.5 s** timeout
(`poolPingTimeout`), a semaphore capping concurrency at **12**
(`poolPingConcurrency`), and a hard cap of **200 targets** per request
(`poolPingMaxTargets`); empty or oversized target lists return 400. Port values
may be numbers or strings and are validated to 1–65535. Timeouts are reported as
`"timeout"`, other failures use the dial error text (the UI treats any error as
"不可测"); successes are clamped to at least 1 ms. The operation is read-only —
no config or storage is changed. The console's `runPing()` builds targets from a
node's `server`/`server_port`, updates `poolPings` keyed by pool id, and colors
results (<200 ms green, <500 ms yellow, otherwise red). UDP-only protocols such
as masque/quic commonly fail the TCP handshake and are expected to show as
unmeasurable.

## Tests worth knowing

- `service/pool_test.go` — isolated SQLite via `poolKVGet/poolKVSet` injection:
  auth, initial `saved=false`, full round trip preserving nested keys, empty
  save, and 400 validation cases.
- `service/pool_vps_test.go` — projection (including masque tag normalization
  and skip cases), merge de-duplication and ordering, `stripVpsProjection`, and
  a closed-loop test that a ledger port change is reflected in pool reads.
- `service/pool_ping_test.go` — `pingHostPort` address validation, result shapes
  (42 ms, sub-millisecond → 1 ms, timeout, refusal, bad port), and rejection of
  empty/oversized/unauthenticated requests with `poolPingDial` stubbed.
- `web/console/test/ops/pool-nodes.mjs`, `pool-override.mjs`, `pool-rules.mjs` —
  service add/dedup/import, same-name and near-name override, and ref-union /
  apply / detach behavior.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — services and pure modules.
- [Go Service Module Map](../architecture/service-modules.md) — the `/pool` route table.
- [SQLite Persistence](persistence-sqlite.md) — the `kv` and `vps` tables.
- [Remote VPS Management](remote-vps.md) — where managed node entries originate.
- [Console Data Flow](../workflows/console-data-flow.md) — server persistence and migration in context.
- [Rule-Set Bucket Model](rule-set-buckets.md) — the buckets behind `rule_set` refs and definitions.
