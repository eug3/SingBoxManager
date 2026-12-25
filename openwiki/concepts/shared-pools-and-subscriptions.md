---
type: concept
title: Shared Pools & Subscription Model
description: The shared node pool, shared rule pool and client-subscription data model — the VPS-ledger single source of truth for managed nodes, the kv-persisted hand-made pool, pool ping, subscription file naming and storage, the compose-time rule_set/outbound invariants that keep sing-box clients bootable, and the validateSubscribeConfig preflight.
tags: [shared-pool, subscriptions, sing-box, single-source-of-truth, invariants, console]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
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
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-053c03d1f4d28007c3a3204d
    resource: repo://service/subscribe_test.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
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
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Shared Pools & Subscription Model

The console's `⇄ 共享编辑` tab is built on three artifacts with three
different owners. Keeping them straight is the whole design:

| Fact | Owner (single source) | Where it lives |
|---|---|---|
| A managed VPS node's configuration | VPS ledger (`vps.node_json`, see [Remote VPS](remote-vps.md)) | SQLite `vps` table |
| A hand-made / imported pool node, and every shared rule group | Shared pool KV | SQLite `kv` key `shared_pool_v2` |
| A composed sing-box client config | NAS file `WebEdit/subscribe/<name>.json` | sibling of the rule-set bucket directory |

The pool is the only read/write entry point the console uses, but it is
**not** a second store for managed nodes: it *projects* ledger rows on
read and *strips* them on write. Subscriptions are derived snapshots of
the pool plus a template; they are regenerated and re-saved rather than
kept in sync automatically.

## Single source of truth for managed nodes

`service/pool_vps.go` states the contract in its header comment and
enforces it in three functions:

- `vpsRecordToPoolNode` turns one `vps` row into a pool entry with
  `id = "vps:" + host`, `sourceApi = "vps:" + host`, `vpsHost = host`,
  `sourceName = rec.Name`, and the ledger's `node_json` verbatim as the
  node payload. Rows whose `node_json` is empty, unparseable, or missing
  `tag`/`server` are skipped (a ledger row that was never deployed has no
  node). A `masque*` node is reported with `kind = "endpoint"` instead of
  `"outbound"`, and its tag is passed through `normalizeMasquePrimaryTag`
  so legacy tags such as `ali-anytls` collapse to `ali-masque` (otherwise
  the real AnyTLS node would be pushed to `ali-anytls-2`); when the tag is
  rewritten the node payload is rewritten too.
- `mergeVpsProjection` (used by `GET /pool`) puts projections **first**,
  then the kv entries, dropping kv entries that are duplicates of a
  projection: any entry with a `vps:` id, any entry whose
  `(vpsHost, tag)` pair matches a projection (case-insensitive), and any
  entry whose `tag` matches a projection's tag *and* whose `server` equals
  the projection's `server` (older copies that lost the `vpsHost` field).
  Entries for the same host but a *different* tag — e.g. a hand-added
  `anytls` variant of a masque host — are kept. The returned count of
  projections is reported as `projected` in the response.
- `stripVpsProjection` (used by `POST /pool`) drops every `vps:` entry
  before the snapshot is validated and saved, so a projection can never
  be written back as a second copy.

```mermaid
flowchart TD
  LEDGER["vps ledger row node_json"] --> PROJ["vpsRecordToPoolNode: id vps:host, read-only"]
  KV["kv shared_pool_v2: hand-made nodes only"] --> MERGE["mergeVpsProjection"]
  PROJ --> MERGE
  MERGE --> GET["GET /pool response plus projected count"]
  GET --> CONSOLE["console SharedPoolService"]
  CONSOLE -->|"POST /pool full snapshot"| STRIP["stripVpsProjection"]
  STRIP --> NORM["normalizeSharedPool"]
  NORM --> KV
```

The consequence, covered by `TestPoolFollowsVpsRecord`, is that changing
the ledger's port changes what the pool returns with no migration step —
there is no second copy to go stale. `GET /pool` degrades gracefully: if
`loadVpsList` fails it logs and returns the kv entries alone (no
projections, `projected` = 0).

## The pool KV record

`service/pool.go` owns the `shared_pool_v2` key. A record is
`{version, nodes, rules, updatedAt}` with `version` always written as `2`;
`loadSharedPool` reports `saved = false` when the key is missing, empty,
or unparseable, and normalizes nil arrays to `[]`. `saveSharedPool` always
writes `updatedAt` via `nowStr()`. Saving an empty pool is legal and still
yields `saved = true` — the flag means "the server has a record", which is
what stops the console from re-uploading legacy localStorage data after
the user deliberately cleared the pool.

`normalizeSharedPool` is the save-time validator and sanitizer:

- **Nodes** need a non-empty `tag` and a `node` that parses as a JSON
  object; the payload is stored as `json.RawMessage` so keys, secrets
  (`private_key`), and numeric forms survive untouched. `kind` is coerced
  to `outbound` unless it is exactly `endpoint`. An empty or duplicate `id`
  is regenerated as `n-<ms>-<i>`, and `addedAt` defaults to now.
- **Rules** need a non-empty `group` and at least one `refs` entry after
  trimming and de-duplicating. An empty `id` becomes `r-<ms>-<i>`. Two
  entries with the same `group` collapse to the **last** one, kept at the
  position of the first.
- Any violation is a 400 with a message naming the offending index/tag.

`TestPoolHandlers_SQLiteRoundTripAndValidation` pins the round trip
(including the nested secret), the empty-pool save, and the four 400
shapes; `TestVpsRecordToPoolNode` / `TestMergeVpsProjection` /
`TestStripVpsProjection` pin the projection rules.

## HTTP surface and auth

| Route | Handler | Auth |
|---|---|---|
| `GET /pool` | `handlePoolGet` | `sessionOrKeyAuth` — session cookie or `X-Vault-Key` |
| `POST /pool` | `handlePoolSave` | `sessionOrKeyAuth` |
| `POST /pool/ping` | `handlePoolPing` | `bucketWriteAuth` — page origin, vault key, or router secret |
| `GET /subscribe/list` | `handleSubscribeList` | `bucketWriteAuth` |
| `POST /subscribe/save` | `handleSubscribeSave` | `bucketWriteAuth` |
| `DELETE /subscribe/<name>` | `handleSubscribeDelete` | `bucketWriteAuth` |
| `GET\|HEAD /subscribe/<name>.json` | `serveSubscribe` | public (login-gate exception) |

Note the asymmetry: the pool read/write routes do **not** accept a bare
same-origin page, so `PoolApiService` sends `X-Vault-Key` on both calls,
while the ping and subscribe routes are reachable same-origin. See
[Auth & CORS](auth-and-cors.md) for the gates themselves.

`POST /pool` returns the saved record (`saved: true`); a validation
failure is 400 and a KV write failure is 500. `GET /pool` returns
`{ok, saved, version, nodes, rules, updatedAt, projected}`.

## Built-in DIRECT node

`direct` outbounds are rejected by `SharedPoolService.addNode` (only real
nodes may be shared; `selector` / `urltest` / `direct` / `block` are
refused), yet DIRECT is a legitimate group member. So the pool seeds it
explicitly: `ensureBuiltinNodes` adds
`{id: 'builtin:direct', sourceApi: 'builtin', tag: 'DIRECT', kind: 'outbound', node: {type: 'direct', tag: 'DIRECT'}}`
whenever no `DIRECT`/`direct` entry exists. The panel calls it once after
`syncFromServer()`, so a deleted built-in reappears on the next sync. Its
id is listed in `builtinNodeIds` and `isBuiltinNode(id)` removes its delete
button (it stays editable); `isVpsProjected(id)` removes both edit and
delete for ledger projections. The row badge distinguishes the three
origins: `内建` / `台账` (ledger) / `手工` (hand-made). Unlike `vps:`
entries, the built-in *is* persisted in the pool KV.

## Pool ping

`POST /pool/ping` (`service/pool_ping.go`) measures a raw TCP connect
from the admin host, because the browser cannot open raw TCP and the
admin host's connectivity is the closest proxy for the routers':

- body `{targets: [{id, server, port}]}`, `port` accepted as number or
  string; response `{ok, results: {<id>: {ok, ms, error?}}}`;
- empty `targets` → 400, more than `poolPingMaxTargets` (200) → 400
  (anti-port-scan), entries without an `id` are skipped;
- each target gets one TCP handshake including DNS, `poolPingTimeout`
  = 2.5 s, at most `poolPingConcurrency` (12) in flight;
- a sub-millisecond success is reported as `ms = 1` so "0" never reads as
  "not measured"; failures carry `error` (timeouts are normalized to
  `"timeout"`, invalid ports to `端口不合法`, empty server to
  `服务器地址为空`);
- UDP-only protocols (masque/quic) will usually fail the TCP handshake
  and come back as errors — the console renders those as "not measurable".

The endpoint is read-only: it touches no config and writes no storage.
The dial function is the injectable `poolPingDial`, which is what
`pool_ping_test.go` substitutes.

## Console pool model

`shared-pool.service.ts` holds the reactive state (`nodes`, `rules`,
`syncState`, `syncError`, `lastSyncedAt`) and is deliberately free of
Angular `inject()` so Node tests can instantiate it directly; the
transport is attached by `App` at startup (`pool.attachRemote(poolApi)`).

Sync semantics worth knowing before changing it:

- `syncFromServer` loads from localStorage first (`sbm.sharedPool.v2`,
  falling back to `v1`) and records whether that legacy data was
  non-empty. When the server answers `saved = false` *and* local data
  exists, it pushes that data up once (the one-time localStorage
  migration); when the server has a record, the server wins and the
  local keys are cleared.
- Saves go through a serialized `queuePush` loop with a dirty flag, so
  rapid edits coalesce into one in-flight request plus one trailing
  request. `mutationEpoch` lets an in-flight `GET` result be discarded if
  the user edited meanwhile.
- A failed push sets `pushPendingRetry` and writes the current state back
  to localStorage as a crash-safe fallback; `retrySync` re-pushes in that
  case and re-fetches otherwise.
- `syncState` is one of `local | loading | saving | synced | error`.

`shared-pool-model.ts` holds the pure rules:

- `nodeFingerprint` = `kind + stable JSON of the node minus tag`. Nodes
  whose fingerprint is already in the pool are marked "shared" in the
  router tree and cannot be dragged in again (`isShared`).
- `nodeIdentity` / `looksLikeSameNode` compare `kind + type + server +
  server_port` and require all four to be non-empty, so DIRECT, groups and
  blank fields are never mistaken for "the same node". The panel uses this
  to offer an overwrite of a *differently named* node only after
  confirmation.
- `replaceSameNameNode` is the write-back path: it replaces the target
  outbound/endpoint in place (keeping the target's tag and position),
  refuses tag mismatches unless `allowDifferentTag`, refuses cross-kind
  overwrites (outbound ↔ endpoint), and never adds or removes nodes.
- `groupPoolNodesByServer` groups by lowercased `server`, preserving first
  appearance order and collecting distinct protocols; entries without a
  server go to a trailing orphan group.
- `importInto` / `uniqueTagFor` append a pool node to a router config,
  suffixing `<source>-<tag>` (then `-2`, `-3`…) on collision, and put
  `endpoint` items back into `endpoints`.
- `normalizePoolImport` accepts four shapes — the pool's own export, a
  router `config.json`, a bare outbound object, or any array mix — skips
  `direct/block/dns/selector/urltest/masquerade`, and de-duplicates by
  `kind:tag` with last-wins.

## Shared rule pool

A rule-pool entry is `{group, refs[]}`: a group name (an outbound tag such
as `🚀 节点选择`) plus the full set of `rule_set` tags that group routes
on. There is exactly one entry per group; re-adding a group replaces its
`refs` and resets it to "not applied" (`addRuleGroup`), and
`updateRuleRefs` keeps the applied flag only when the ref *set* is
unchanged (`sameRefSet` compares sorted arrays).

The stored `applied` / `appliedAt` fields are bookkeeping (they drive list
ordering and the applied/pending counters, and are cleared when a rule's
refs change or when a detach batch succeeds). The **verdict** shown in the
UI is computed live from every router's config instead:

- `routerGroupRefs(doc, group)` collects the union of `rule_set` refs on
  `route.rules` whose `outbound` is that group, and treats `direct`,
  `block` and `dns` as always-existing outbounds.
- `groupStatus` marks a router `same` only when it has the outbound *and*
  its ref set equals the pool's; unreadable configs become `err` entries.
- `driftedRouters` = readable + has outbound + not same; `unknownRouters` =
  unreadable. Unreadable routers are deliberately excluded from drift so a
  network hiccup is not reported as rule divergence.
- `isAppliedEverywhere` requires at least one router to use the group and
  every such router (including unreadable ones) to be `same`, so an
  unknown router blocks the "applied" badge.

Applying or detaching a rule across routers runs through the batch dialog
and the shared config draft, not through the pool KV — see
[Router Config Apply](../workflows/router-config-apply.md).

## Subscription files

`service/subscribe.go` stores each composed client config as
`<name>.json` in a **sibling** of the rule-set bucket directory
(`sharecfg.go subscribeShareConfig`): SMB `WebEdit/rule-set` →
`WebEdit/subscribe`, SFTP `/volume1/WebEdit/rule-set` →
`/volume1/WebEdit/subscribe`, local likewise; `SUBSCRIBE_SUBDIR` renames
the leaf, `SUBSCRIBE_STORE_PATH` overrides the whole path. The directory
is created on first use (`ShareFS.EnsureDir`), and the FS handle is cached
and rebuilt when the derived description changes.

**Naming and reserved names.** `subscribeNameRe` is
`^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$` (3–64 chars, starts alphanumeric, no
dots or slashes — so a name can never escape the directory or be confused
with a suffix). Two further classes are refused, case-insensitively: any
rule-bucket name (`^(rs-[a-z0-9-]+|bard-domains)$`, reused from
`bucketRe` so `RS-TG` also counts) and `manifest`, which is NAS-site
infrastructure rather than a subscription. `validSubscribeName` is the
single gate used by save, delete, the public read path, the listing
filter and the legacy migrator.

**Formatting.** `normalizeSubscribeConfig` accepts a JSON object, a JSON
string wrapping one, or a Go value; it requires a JSON object with a
non-empty `outbounds` array (otherwise the 400 message is
`配置缺少 outbounds`) and re-emits the text with two-space indent plus a
trailing newline. `json.Indent` only re-indents, so key order, number
spelling (`1e3`) and escapes survive exactly — the same convention as
rule buckets and router config write-back.

**Public URL.** `subscribeBase()` reads `SUBSCRIBE_BASE` (default
`https://router.guaishoudejia.com/subscribe/`), trims and normalizes the
trailing slash, and `subscribeURL(name)` appends `<name>.json`.
`GET /subscribe/list` returns both `base` and `ruleBase` (the rule-set
public prefix from the storage config): `rule_set` definition URLs must be
built from `ruleBase`, never from `base`, or clients would 404 on `.srs`.

**Lifecycle.** `POST /subscribe/save` returns 400 on a bad name or config,
409 when the file exists and `overwrite` is false, 502 when the write
fails. `DELETE /subscribe/<name>` 404s on a missing file.
`GET|HEAD /subscribe/<name>.json` requires the path to be exactly a valid
name plus `.json`, answers `Access-Control-Allow-Origin: *`, and is the
only login-gate exception (`subscribePublicGate` passes GET/HEAD through
and hands everything else to `loginGate`); the same read route is also
mounted on the read-only file listener. The listing
(`listSubscribeFiles`) recomputes from the directory each call, keeps only
valid `<name>.json` files, and sorts by name — rule buckets, `manifest`
and non-`.json` files can never appear.

**Legacy migration.** Subscriptions saved before the directory split sat
inside the rule-set directory. `ensureLegacySubscriptionsMigrated` lazily
runs `migrateLegacySubscriptions` before each listing (once per storage
description): a `.json` whose stem is a valid subscribe name *and* whose
content parses as an object with an `outbounds` array is copied to the
subscribe directory and then removed from the rule-set directory; if the
new directory already has that name, the old copy is simply deleted
(newer wins). Rule buckets, `manifest.json`, non-`.json` files and
non-config JSON are left untouched. The routine is idempotent.

## Compose invariants (what keeps a client bootable)

A subscription is composed by `composeSubscribeConfig(template, draft,
fallbackBase)` in `subscribe-compose-model.ts`. The draft is a
`{nodes, groups}` registry: nodes are leaves, groups are
`selector`/`urltest` with a member list and a `rule_set` list. Only
`outbound`-kind pool entries are offered in the compose rail — `endpoint`
entries (masque-client and friends) cannot become client outbounds and are
counted in a hint instead (`subSkippedEndpoints`). The compose step exists
to guarantee the produced config cannot fail sing-box initialization, and
each invariant below corresponds to a real failure:

```mermaid
flowchart TD
  TPL["template config"] --> COMPOSE["composeSubscribeConfig"]
  DRAFT["draft: nodes plus groups"] --> COMPOSE
  COMPOSE --> OB["outbounds: referenced nodes, groups, template builtins deduped by tag"]
  COMPOSE --> RS["rule_set defs: group refs union dns refs, unreferenced pruned"]
  COMPOSE --> RT["route.rules: template non-rule_set rules plus one rule per group"]
  OB --> VAL["validateSubscribeConfig"]
  RS --> VAL
  RT --> VAL
  VAL -->|"errors"| BAN["fatal banner shown before saving"]
  VAL -->|"clean"| SAVE["POST /subscribe/save"]
  SAVE --> FILE["NAS subscribe dir name.json"]
```

1. **Nodes exist only through groups.** `composeSubscribeConfig` emits a
   node definition only if its tag appears in some group's member list
   (`usedTags`), so one node shared by two groups is written once, and
   `removeMember` / `removeGroup` prune a node from the registry as soon
   as nothing references it (`pruneUnusedNodes`).
2. **Group members must resolve.** Members are filtered against
   `draft node tags ∪ group tags ∪ template builtin tags` (DIRECT, REJECT,
   dns…); unresolvable members are dropped from `outbounds` with a
   warning rather than left dangling, which would abort startup.
3. **Outbounds are de-duplicated by tag.** The template's built-in
   outbounds are emitted only when no node or group already claimed that
   tag (`emitted`), so the pool's `DIRECT` and the template's `DIRECT`
   appear exactly once. `addNode` / `addGroup` / `addRule` refuse a node
   tag that collides with a group tag (and vice versa), so node and group
   tag spaces stay disjoint by construction.
4. **`rule_set` definitions are retained by reference, not by kind.**
   Referenced tags are the union of every group's `ruleSets` **and**
   `collectRuleSetRefs(template.dns)` — a deep scan of the template's
   `dns` subtree. Everything else is pruned by `pruneRuleSetDefs`,
   because an unreferenced remote definition 404s at startup. The dns half
   is not theoretical: pruning only by group deleted `geosite-cn` and
   sing-box died with `initialize dns router: rule-set not found`.
   Missing definitions are synthesized as
   `{type:"remote", tag, format:"binary", url: <prefix><tag>.srs, update_interval:"1m"}`,
   where the prefix comes from `inferRuleSetPrefix(template)` (most common
   remote URL directory); if the template has no remote definitions at all
   the compose falls back to `fallbackBase` — the `ruleBase` returned by
   `GET /subscribe/list` — and if that is absent too the compose **fails**
   with a reason instead of emitting a broken config.
5. **Route rules are rebuilt, not copied.** Template rules that reference a
   `rule_set` are dropped (group rules take over); template rules without
   a `rule_set` are kept when they have no `outbound`, when their
   `outbound` still exists, or when they carry an `action` (sniff, hijack
   …); otherwise they are dropped with a warning. One
   `{rule_set: [...], outbound: <group>}` rule is appended per group that
   has refs. `route.final` keeps the template value when that tag still
   exists, else falls back to the first group tag, else `DIRECT`.

`EMPTY_TEMPLATE` in `shared-subscribe-model.ts` is the default base: TUN
(auto_route + strict_route, private ranges excluded via
`route_exclude_address`) plus a `mixed` 127.0.0.1:7890 inbound, local DNS
servers, `🚀 节点选择` selector → DIRECT, DIRECT, REJECT, sniff +
hijack-dns + `ip_is_private` rules, and `experimental.cache_file`.

## `validateSubscribeConfig` preflight

Composing successfully is not the same as starting successfully, so
`validateSubscribeConfig(cfg)` runs on every recompose and returns
`{ok, errors, warnings}`. It reports fatal (`errors`) findings for:

1. a `rule_set` referenced anywhere in `route.rules` or `dns` with no
   definition in `route.rule_set` — "client will report rule-set not
   found";
2. `dns.servers[].detour` naming a non-existent outbound,
   `dns.rules[].server` or `dns.final` naming a non-existent DNS server
   tag;
3. `route.final` or any `route.rules[].outbound` (including nested
   `rules`) naming a non-existent outbound;
4. any group member (`outbounds[].outbounds[]`) naming a non-existent
   outbound.

Warnings are advisory (e.g. a template with no `rule_set` definitions at
all).

In the panel, `refreshSubPreview` composes, writes the JSON view, then
runs the validator; `subErrors` is rendered as a red banner
"✗ … 会导致客户端启动失败（保存前请先修）" directly above the save
buttons. The banner is advisory in the UI — `saveSubscription` itself
checks the name, that the JSON parses, and that `outbounds` is an array,
then posts; the server repeats the `outbounds` check and the name check
independently.

## Editing an existing subscription

`draftFromConfig(cfg, {poolNodeTags})` is the inverse of compose:
`selector`/`urltest` outbounds become groups, their `outbounds` list
becomes members, and refs on `route.rules` whose `outbound` is the group
(nested `rules` walked up to two levels deep) become the group's
`ruleSets`.
Non-group, non-`direct`/`block`/`dns` outbounds become nodes **only if
some group references them**; anything else is reported as a warning. When
`poolNodeTags` is supplied, a node not in the shared pool is *not* turned
into a draft node — it stays in the member list so the canvas can render
it red as "missing" instead of silently writing a stale snapshot back.

`applyPoolToDraft(draft, poolNodes)` then refreshes every draft node from
the pool by tag (same tag, pool payload wins) and removes the ones the
pool no longer has, returning them as `missing`. This is the rule that
makes "edit the pool, then re-save the subscription" propagate the new
node values instead of resurrecting the old ones.
`mergeTemplateGroups` is the forward direction — switching templates adds
the template's groups (and any member that matches a pool node) without
overwriting groups the user already edited.

Composition of a subscription from the pool is the first half of the
publish story; the end-to-end flow is
[Subscribe, Compose and Publish](../workflows/subscribe-compose-publish.md).

## Related pages

- [SQLite Persistence](persistence-sqlite.md) — the `kv` / `vps` tables behind the pool and the ledger.
- [Remote VPS](remote-vps.md) — the owner of managed node configuration.
- [Rule-Set Bucket Model](rule-set-buckets.md) — the sibling directory's contents and name whitelist.
- [Rule Storage (ShareFS)](storage-sharefs.md) — how the subscribe directory is reached over SMB/SFTP/local.
- [Angular Console Architecture](../architecture/console-frontend.md) — where the pool and compose code sits.
- [Router Config Apply](../workflows/router-config-apply.md) — how rule-pool entries are pushed onto routers.
