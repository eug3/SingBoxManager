---
type: concept
title: Shared Node & Rule Pool
description: The cross-router pool of reusable nodes and rule groups — its kv record shape, the VPS-ledger projection that keeps managed nodes single-sourced, the builtin DIRECT entry, fingerprint/dedup and pool-to-router overwrite semantics, server-side TCP ping, and the rule pool with its per-router batch apply/detach planner.
tags: [shared-pool, single-source, vps-ledger, projection, rule-pool, batch-apply, ping, dedup]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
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
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-5e2d2d4d96b4d776688555fa
    resource: repo://web/console/src/app/config-pane.ts
  - id: openwiki-source-8a3a1b7ae2012f55b79730f9
    resource: repo://web/console/src/app/config-pool-ops.ts
  - id: openwiki-source-e846431d67b1556b1590e60a
    resource: repo://web/console/src/app/node-create-dialog.ts
  - id: openwiki-source-508f3ffbe7900900410675ab
    resource: repo://web/console/src/app/pool-api.service.ts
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
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Shared Node & Rule Pool

The shared pool is the console's cross-router library of reusable configuration:
a list of **nodes** (complete outbound objects, dragged onto any router) and a
list of **rule groups** (a group name / outbound tag mapped to the whole set of
`rule_set` references it uses). It is stored as one JSON record in the SQLite
`kv` table (`shared_pool_v2`), served by `GET|POST /pool`, pinged by
`POST /pool/ping`, and consumed by the console's shared panel
(`web/console/src/app/shared-panel.ts`) and by node import in the node-create
dialog. See [Persistence (SQLite)](persistence-sqlite.md) for the kv mechanism
itself and [Console Frontend](../architecture/console-frontend.md) for where the
pool sits in the UI.

## The single-source invariant

A managed node's authoritative definition lives in the **VPS ledger**
(`vps_rec.node_json`; see [Remote VPS](remote-vps.md)). The pool is the single
*read and delivery* entry point, but it **does not persist a second copy** of
managed nodes:

- On `GET /pool` the handlers load the kv record and then project every
  projectable VPS ledger record into a pool entry with id `vps:<host>`
  (read-only, `kind` derived from the node type). The projected count is
  returned alongside the merged list.
- On `POST /pool` every `vps:`-prefixed entry is stripped **before**
  validation and persistence, so a derived projection can never be written back
  as a duplicate.
- Manual nodes added in the console (including other protocols on the same
  server) stay in the pool kv record and are unaffected.

```mermaid
sequenceDiagram
    participant SP as SharedPoolService
    participant PH as pool handlers
    participant KV as kv shared_pool_v2
    participant VL as VPS ledger
    SP->>PH: GET /pool
    PH->>KV: loadSharedPool
    PH->>VL: loadVpsList
    PH-->>SP: nodes with vps host projections plus rules
    SP->>SP: ensureBuiltinNodes adds the builtin DIRECT entry
    SP->>PH: POST /pool with full nodes and rules
    PH->>PH: stripVpsProjection then normalizeSharedPool
    PH->>KV: saveSharedPool
```

*Read/save cycle of the pool: ledger projections are materialized on read and discarded before the write, so the ledger stays the only stored copy of managed nodes.* (`service/pool.go`, `service/pool_vps.go`, `web/console/src/app/shared-pool.service.ts`)

Why this matters: with two stored copies, editing one side leaves the other
stale, and the pool (which feeds subscription composition and node drag-in)
silently disagrees with what the router actually runs. The closed-loop test
`TestPoolFollowsVpsRecord` asserts exactly this — changing `server_port` in the
ledger changes the pool read result.

### Projection rules

`vpsRecordToPoolNode` skips a ledger record when `node_json` is empty,
unparseable, or lacks a `tag` or `server` (a not-yet-deployed record has no
node). It sets `ID = "vps:" + trimmed host`, `SourceAPI = "vps:" + host`,
`SourceName` = the VPS name, `VpsHost` = host, and `Kind = endpoint` for
`masque*` types otherwise `outbound`. For `masque*` records it also normalizes
a historically corrupted primary tag (`<base>-anytls`, `<base>-ss`, `<base>-2`, …)
back to `<base>-masque` (via `normalizeMasquePrimaryTag`) in both the entry tag
and the embedded node JSON, so a real AnyTLS node on the same server keeps its
own name.

`mergeVpsProjection` then merges projections ahead of the kv entries and drops
three kinds of stale duplicates:

1. any kv entry whose id already starts with `vps:` (legacy stored projections);
2. a kv entry with a `vpsHost` matching a projected `(host, tag)` pair — the
   ledger wins;
3. a kv entry whose `tag` and `server` match a projected entry — legacy copies
   that lost their `vpsHost` field.

Entries that merely share the server but differ in tag/type (for example a
manually added `anytls` variant next to the projected masque node) are kept.

## Pool record and persistence

The stored record (`sharedPoolRecord`) is `{version: 2, nodes, rules, updatedAt}`
under the kv key `shared_pool_v2`. A node entry is
`{id, sourceApi, sourceName, vpsHost?, tag, kind, node, addedAt}` where `node`
is kept as raw JSON so secrets, TLS blocks and unusual numbers survive
byte-for-byte; a rule entry is
`{id, group, refs, applied?, appliedAt?, originName?, addedAt}`.

`normalizeSharedPool` is the server-side gate on every save:

- every node needs a non-empty `tag` and a `node` value that parses as a JSON
  **object** (arrays/scalars are rejected);
- `kind` is coerced to `endpoint` only for the literal value `endpoint`,
  otherwise `outbound`;
- missing or duplicate node ids are regenerated as `n-<ms>-<i>`;
- every rule needs a non-empty `group` and at least one non-blank, de-duplicated
  `refs` entry; duplicate groups inside one request collapse to the last one;
  missing ids become `r-<ms>-<i>`;
- violations return HTTP 400 with a message naming the offending entry.

`POST /pool` is a **full-state replace**, not a per-item API: the client always
sends the whole node and rule list. `GET /pool` reports `saved: false` when the
kv has no readable record, which the console treats as "server has no pool yet"
— it flushes any legacy `localStorage` (`sbm.sharedPool.v2` / `v1`) data up once
via `syncFromServer()`. Because the save path always writes a record, saving an
empty pool still keeps `saved: true` (asserted in `TestPoolHandlers_SQLiteRoundTripAndValidation`)
so a user who deliberately cleared the pool is not re-seeded from stale browser
data. Both `/pool` handlers require session cookie or `X-Vault-Key`
(`sessionOrKeyAuth`).

### Client-side sync model

`SharedPoolService` is storage-agnostic: it exposes `attachRemote(transport)`
(`PoolApiService` implements it against `/pool`, attached in `app.ts`) and is
constructed without Angular DI so Node tests can instantiate it directly. Edits
bump a mutation epoch and schedule a `queuePush()` loop that coalesces rapid
mutations into serialized full-state `POST /pool` calls; a fetch that is
in-flight while a mutation happens discards its result rather than clobbering
local edits. When a push fails the state goes to `error`, pending changes are
written to `localStorage` so a refresh does not lose them, and `retrySync()`
replays the push (or re-fetches when nothing is dirty).

## Builtin DIRECT entry

`direct`/`block`/`selector`/`urltest` are refused by `addNode`, so the pool
seeds a builtin DIRECT entry itself: `ensureBuiltinNodes()` inserts
`{id: 'builtin:direct', sourceApi: 'builtin', tag: 'DIRECT', kind: 'outbound',
node: {type: 'direct', tag: 'DIRECT'}}` if no DIRECT outbound is present. The
shared panel calls it right after the first successful `syncFromServer()`, so
the entry reappears if someone removed it. It carries a fixed id
(`builtinNodeIds`), is labelled 内建 in the UI, and is the only way a user can
drag a direct outbound into a selector group as an exit. The UI hides delete for
it; the projection entries get the same treatment via `isVpsProjected()` (label
台账, edit and delete buttons suppressed).

## Identity, fingerprint and same-server grouping

Three related but distinct notions live in `shared-pool-model.ts`, and they must
not be conflated:

| Concept | Function | Ignores tag? | Use |
| --- | --- | --- | --- |
| Config fingerprint | `nodeFingerprint(node, kind)` | yes — strips `tag`, then stable key-sorted JSON with a `kind|` prefix | "this exact config is already in the pool": the shared badge in the config pane, and blocking a second drag-in |
| Identity | `nodeIdentity(node, kind)` | yes — `kind|type|server|server_port`, case/space-normalized | recognizing a renamed node (pool `ali` vs router `ali.vmess`) |
| Same-node guess | `looksLikeSameNode(a, b)` | tag may differ; requires all four identity parts non-empty | the `like` drop mode that asks before overwriting a renamed row |

Fingerprint stability is a behavioural invariant: because `tag` is stripped and
keys are sorted, a node copied between routers under a different tag or a
re-ordered JSON still matches. The all-four-parts requirement in
`looksLikeSameNode` exists so that DIRECT, group outbounds and objects with
empty fields are never confused for one another.

`groupPoolNodesByServer` groups pool nodes by lower-cased `server` for display
(so all protocols on one VPS form one row group, keeping pool order, with
server-less entries collected into a trailing group), and each group carries the
de-duplicated protocol list. The panel renders that grouping; it is purely a
view concern.

## Pool → router overwrite semantics

Dragging a pool entry onto a router row never creates a node and never rewrites
groups or rule references. `replaceSameNameNode` is the single implementation:

- exact same `tag` and same `kind` → `same` drop mode, applied directly;
- different tag but same identity (`type`, `server`, `server_port`) → `like`
  drop mode, gated behind an explicit confirmation dialog;
- anything else (including a kind mismatch, e.g. pool endpoint vs router
  outbound) → refused, with `noDropReason` explaining why.

When it applies, the target outbound/endpoint is replaced in place by a clone of
the pool node whose `tag` is forced to the **target row's** tag; ordering,
`outbounds`/`endpoints` placement and every other field are preserved. The
result is staged into the shared config draft (`ConfigDraftService.stage`) and
reported as "已覆盖 … → 点上面的「保存并重启」写回路由", so the actual router
write still goes through the normal apply channel described in
[Router Config Apply Flow](../workflows/router-config-apply.md). Because the
draft is global, a drop onto a different router while a dirty draft exists is
refused with an explanatory note.

The other direction — adding a pool node as a **new** node — goes through
`importInto` (used by the node-create dialog's pool tab): it clones the full
outbound object (never the form, to avoid dropping TLS/transport/secret fields),
puts it back in `outbounds` or `endpoints` per `kind`, and names it with
`uniqueTagFor` (`<sourceName>-<tag>`, then `-2`, `-3`, … until unique).

## Ping (`POST /pool/ping`)

Latency is measured on the 99 host, not in the browser: browsers cannot open raw
TCP, and the admin host's reachability is closer to the router's real path than
the user's laptop. The contract:

- body `{targets: [{id, server, port}]}`, `port` accepted as number or string;
- one TCP handshake (DNS included) per target, timeout 2.5 s
  (`poolPingTimeout`), at most 12 concurrent dials (`poolPingConcurrency`);
- more than 200 targets or an empty list → HTTP 400 (`poolPingMaxTargets`);
- auth is `bucketWriteAuth` (session cookie or vault key) — the same write-class
  gate as the pool, see [Auth and CORS](auth-and-cors.md);
- response `{ok: true, results: {"<id>": {ok, ms, error?}}}`: failures carry a
  string reason (`create error text`, or the literal `timeout` for
  `net.Error.Timeout()`), and invalid input is reported per target as
  `端口不合法` / `服务器地址为空`;
- a sub-millisecond success is clamped to `1` ms so "0ms" is never mistaken for
  "not measured".

The endpoint is read-only: it writes no storage and changes no configuration.
UDP-only protocols (masque/quic) normally fail a TCP handshake, which the
console renders as "unmeasurable" rather than as an error state. Results are
displayed per node (green < 200 ms, amber < 500 ms, else red) with the age of
the measurement; a group or the whole pool can be pinged in one request.

## Rule pool

A rule-pool entry is `group → refs`: a group name (which must match an outbound
tag on the target router) plus the union of `rule_set` tags referenced by rules
whose `outbound` is that group. Unlike nodes, the rule pool is **not** keyed by
source — there is exactly one entry per group name, and re-adding a group
replaces its refs. Adding or changing refs puts the entry back into
`applied: false` (with `appliedAt` cleared), because routers have not caught up
yet; `setRuleApplied` toggles the flag, and a successful detach clears it.
`rulesList()` sorts unapplied entries first, then by group name.

### Cross-router "applied" status is computed, not trusted

The stored `applied` flag is bookkeeping; the displayed status is derived from
each router's live config through `shared-panel.ts`'s `ruleStatus` computed,
which maps every backend to `groupStatus(poolRefs, group, routers)`:

- `routerGroupRefs(doc, group)` computes `{hasOutbound, refs}` — `hasOutbound`
  is true when the group exists as an outbound/endpoint tag or as the builtin
  `direct`/`block`/`dns`;
- per router, `missing`/`extra` compare the pool's refs against the router's
  union of refs; `same` requires `hasOutbound` plus an empty missing and extra,
  i.e. set equality (`sameRefSet` — order does not matter);
- `driftedRouters` = readable routers that have the outbound but differ;
  `unknownRouters` = routers whose config could not be read (or has not been
  read yet); `isAppliedEverywhere` requires every router that has the outbound
  (or is unknown) to be `same`.

Routers without a same-named outbound are ignored entirely — they simply do not
use that group — and an unread configuration is reported as "没核对到" rather
than as drift, so a network hiccup never fabricates an inconsistency. The panel
caches per-router docs in `allDocs` and `refreshAllDocs(true)` forces real
re-reads after a batch so the freshly written config is not masked by the cache.

## Batch apply / detach planner

Unification across routers is done by `RuleApplyBatchService`, driven by
`rule-apply-batch-dialog.ts` in four phases: `planning` → `confirm` → `running`
→ `done`. The dialog is opened from the panel with `mode: 'apply'`
(`openBatch`) or `mode: 'detach'` (`openDetach`) and the target backends list.

```mermaid
flowchart TD
    A["plan(group, refs, backends, mode)"] --> B{"mode"}
    B -- detach --> B1["detachGroupRefs on a clone of each router doc"]
    B -- apply --> B2["applyGroupRefs then syncDefs"]
    B2 --> C["ensureRuleSetDefs then staleRuleSetDefs then pruneRuleSetDefs"]
    C --> D{"stale definition still referenced"}
    D -- yes --> E["step fail with reason, unless dropBroken removes those refs"]
    D -- no --> F{"any refs, rules or defs changed"}
    F -- none --> G["skipped, already consistent"]
    F -- some --> H["pending step shown in confirm phase"]
```

*Planning for one shared rule: the same pure functions are re-run during execution, so what the confirm table shows is what gets written.* (`web/console/src/app/rule-apply-batch.service.ts`, `web/console/src/app/config-pool-ops.ts`)

### The pure doc transforms (`config-pool-ops.ts`)

- **`applyGroupRefs(doc, group, refs)`** — only recognizes the same group name
  (exit definitions stay per-router). If the doc has rules with
  `outbound === group` and a `rule_set`, the first one gets the target refs and
  the rest are merged away (reported as `removedRules`); if it has none but the
  group exists as an outbound/endpoint/builtin tag, one
  `{rule_set: refs, outbound: group}` rule is inserted just after the last
  rule_set-bearing rule (and after any action/inbound rule) with the insertion
  index returned; if the group does not exist at all it refuses with a reason
  telling the user to create a same-named group first. Exception rules carrying
  `port`, `ip_cidr` and similar match conditions, the outbound itself and group
  members are never touched.
- **`detachGroupRefs(doc, group, refs)`** — removes only the rules for that
  group whose `rule_set` set is *exactly* the pool's refs (sorted join compare),
  so a customized variant on one router is left alone; returns the removal
  count.
- **`ensureRuleSetDefs(doc, refs)`** — sing-box pre-downloads every
  `route.rule_set` definition at startup, so a referenced-but-undefined tag is
  fatal (`rule-set not found`). Missing definitions are appended as
  `{type: 'remote', tag, format: 'binary', url: <prefix><tag>.srs,
  update_interval: '1m'}`, where the prefix is inferred from the most common
  existing remote URL directory; with no inferable prefix it fails with an
  actionable reason instead of guessing. See
  [Rule Set Buckets](rule-set-buckets.md) for the bucket side.
- **`staleRuleSetDefs` / `pruneRuleSetDefs`** — a definition whose URL bucket
  name (`.srs`/`.json` stripped) is no longer present on the NAS is stale
  (renamed or deleted bucket → 404 at startup). Unreferenced stale definitions
  are pruned; **referenced** stale definitions block the apply with a message
  naming them, because writing them would make the router fail to restart.
- **`dropBrokenRuleSetRefs`** — the opt-in escape hatch behind the dialog's
  "忽略失效引用" checkbox (`dropBroken`): it strips those tags from rule
  `rule_set` arrays and deletes rules left with no matcher other than
  `outbound`/`action`, then the definitions are pruned.

`syncDefs` composes these: ensure → fetch NAS bucket names once per batch (via
`vault.listBuckets()`, cached in the service) → classify stale → either prune or
block; if bucket names cannot be fetched at all it returns the ensure result
only and takes the conservative path (no pruning, no blocking).

### Execution model

`plan()` is read-only: it fetches each router's config, applies the transforms
to a **clone**, and classifies the step as `pending` (will change), `skipped`
already consistent (`unchanged: true`, so the router is not restarted for
nothing), `skipped` not applicable (no such outbound / nothing to detach /
config unreadable), or `fail` (a blocking stale definition or no inferable
prefix). `run()` then walks the pending steps one router at a time; each step is
a complete chain — read config → apply or detach → `sing-box check` →
`router.apply` — and because the 99 apply endpoint already performs
backup → replace → restart → health → rollback, a failure on one router is
reported on that row without aborting the others. `cancel()` marks the
remaining pending steps as skipped; the dialog forbids closing the mask while
running.

Two deliberate differences from the per-router editing path: the batch flow does
**not** stage into the shared draft (no "暂存 → 再点保存" step, the user confirms
the plan once), and it always forces a full re-read of every router's config
afterwards so the status column reflects reality. The actual write mechanics are
the router apply channel documented in
[Router Config Apply Flow](../workflows/router-config-apply.md); on a successful
detach the panel also clears the pool entry's `applied` flag.

## What the pool feeds

The pool is the source list for node drag-in/import and for rule-group
unification; subscription generation composes from the same pool but is
documented separately in [Subscription Publish](../workflows/subscription-publish.md)
and [Console Data Flow](../workflows/console-data-flow.md) — do not restate the
composition rules here.

## Focused tests

| Test | Guards |
| --- | --- |
| `service/pool_test.go` `TestPoolHandlers_SQLiteRoundTripAndValidation` | auth (401), `saved` false→true, empty-pool save stays saved, exact round-trip of secrets and `endpoints` nodes, trimming/dedup of refs and groups, 400 on the four invalid shapes |
| `service/pool_vps_test.go` `TestVpsRecordToPoolNode` | projection shape and `kind`, masque tag normalization in both entry and node JSON, skipping undeployed/broken/no-tag records |
| `service/pool_vps_test.go` `TestMergeVpsProjection` / `TestStripVpsProjection` | dedup rules (kept manual variant, dropped legacy projections and lost-`vpsHost` copies), projection order, strip-before-save |
| `service/pool_vps_test.go` `TestPoolFollowsVpsRecord` | the single-source loop: a ledger port change is visible in the pool read |
| `service/pool_ping_test.go` `TestPingHostPort` / `TestPoolPingResults` / `TestPoolPingRejects` | IPv6 joining, port parsing, 1 ms floor, `timeout` and refused errors, per-target invalid-input errors, empty/over-limit 400s, 401 without a key |
