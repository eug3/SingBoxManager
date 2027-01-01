---
type: workflow
title: Subscription Composition & Publishing Flow
description: End-to-end subscription authoring in the console's third shared-editor tab — a client config template plus dragged shared-pool nodes and rule groups compose into a sing-box client config, rule_set definitions are preserved for any referencing region and pruned when unused, pre-startup self-validation catches fatal reference breakage, and saving writes <name>.json to the NAS subscribe directory with a public read-only URL.
tags: [subscription, compose, sing-box, rule-sets, shared-pool, validation, nas]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-46efbab75eb20bd10c40b603
    resource: repo://service/sharecfg_test.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-053c03d1f4d28007c3a3204d
    resource: repo://service/subscribe_test.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-8a3a1b7ae2012f55b79730f9
    resource: repo://web/console/src/app/config-pool-ops.ts
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-23639f1fd696c550e9ebfb5d
    resource: repo://web/console/src/app/shared-subscribe-model.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-74d94c712b7724e5155a1289
    resource: repo://web/console/src/app/subscribe-graph-model.ts
  - id: openwiki-source-e05801308a9d4a91acfbbdd2
    resource: repo://web/console/src/app/subscribe-graph.ts
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
  - id: openwiki-source-61cf31c0cb7d3f217f0bff09
    resource: repo://web/console/test/ops/subscribe.mjs
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Subscription Composition & Publishing Flow

**③ 订阅制作** in `SharedPanel` (`web/console/src/app/shared-panel.ts` and
`shared-panel.html`) turns a sing-box *client* config template plus entries from the
[Shared Node Pool](../concepts/shared-node-pool.md) into a standalone remote
subscription. Unlike [Publish Rule Bucket Flow](publish-rule-bucket.md) (which
compiles `.json` → `.srs` rule sources) and [Router Config Apply Flow](router-config-apply.md)
(which pushes `config.json` to a router and restarts it), subscription publishing
writes one complete client config as `<名字>.json` into a NAS directory served by a
public static URL; client devices pull it on their own schedule. The generated file
is a **static snapshot** — changing the pool or template requires regenerating and
overwriting the same subscription name.

```mermaid
sequenceDiagram
    participant POOL as SharedPoolService / VaultService
    participant UI as SharedPanel (subscribe tab)
    participant MODEL as subscribe-compose-model.ts
    participant HTTP as SubscribeService
    participant SVC as 99 Go service (subscribe.go)
    participant FS as ShareFS NAS subscribe dir
    participant CLIENT as sing-box client device

    POOL->>UI: pool nodes, pool rules, bucket list
    UI->>UI: template text or EMPTY_TEMPLATE
    UI->>MODEL: composeSubscribeConfig(template, draft, ruleBase)
    MODEL-->>UI: config + warnings
    UI->>MODEL: validateSubscribeConfig(config)
    MODEL-->>UI: fatal errors + warnings
    UI->>UI: graph preview or Monaco JSON (subJson)
    UI->>HTTP: POST /subscribe/save {name, config, overwrite}
    HTTP->>SVC: same-origin bucketWriteAuth
    SVC->>SVC: validSubscribeName + normalizeSubscribeConfig
    SVC->>FS: WriteFile <name>.json (2-space indent)
    FS-->>SVC: ok
    SVC-->>UI: {ok, name, size, url}
    CLIENT->>FS: GET /subscribe/<name>.json via public URL
```

*Authoring is browser-side composition and self-validation; the Go service only
validates the name and the minimal `outbounds` shape before writing the file.*

## Authoring state and drag/drop semantics

The left column of the subscribe section has three sources:

- **Shared nodes** — `subLeftNodes` filters `poolNodes()` to `kind === 'outbound'`;
  `subSkippedEndpoints` reports how many `endpoint` entries (such as `masque-client`)
  were skipped because endpoints cannot be used as subscription outbounds.
- **Shared rules** — `subLeftRules` maps `pool.rules()` to `{ group, refs }`.
- **Rule-set buckets** — `subLeftBuckets` is the live NAS bucket list from
  `VaultService` (`/rule-set/index`).

The right-side canvas holds a `ComposeDraft` (`{ nodes, groups }`) in `subDraft`:
`nodes` is a tag-keyed registry of leaf outbound definitions, and `groups` holds
`{ tag, type: 'selector' | 'urltest', members, ruleSets }`. `ComposeDraft` is
manipulated only by pure functions in `subscribe-compose-model.ts`:

| Action | Function | Rule |
| --- | --- | --- |
| Drop a node on a group card | `addNodeToGroup` | Registers the node once by tag, then adds it to that group's `members`; dropping on the bare canvas instead shows an error telling the user to drop onto a group. |
| Drop a shared rule on the canvas | `addRule` | Creates a group named after `rule.group` with its `refs` as `ruleSets`; dropping the same rule on an existing group card merges and de-duplicates `ruleSets`. |
| Drop a single bucket on a group card | `addRuleSet` | Adds the bucket to that group's `ruleSets` (de-duplicated). |
| Manual group | `addGroup` / `setGroupType` | Adds a `selector` or `urltest` group; tag must be unique against groups and nodes. |
| Remove member / group | `removeMember` / `removeGroup` / `removeNode` | Cleans up `members` and runs `pruneUnusedNodes`, which drops node definitions no longer referenced by any group. |
| `＋` / `全部加入` buttons | `addPoolNodeById` / `addAllSubNodes` / `applySubRule` / `addAllSubRules` | Apply the same model functions to the selected group (`subActiveGroup`, set by clicking a group card title). |

`addMember` requires a member that is already a draft node or another group, forbids
self-membership, and rejects duplicates; builtin outbounds (`DIRECT` / `REJECT`) are
recognized later during composition as legitimate members.

### Template base

`subTemplate` is a localStorage-persisted text (`sbm-subscribe-template`). Empty
text means `EMPTY_TEMPLATE` from `shared-subscribe-model.ts`: a ready-to-run client
config with TUN (`auto_route`, `strict_route`, `route_exclude_address` for private
and loopback ranges), mixed inbound on `127.0.0.1:7890`, local UDP DNS servers,
`🚀 节点选择` selector with `DIRECT`, `DIRECT`, `REJECT`, `sniff` → `hijack-dns` →
`ip_is_private: DIRECT` route rules, and `experimental.cache_file`. A custom template
is parsed by `templateFromJson`, which requires an object root with a non-empty
`outbounds` array; `importSubTemplate` offers to clear the canvas or just merge
missing groups. On every template change (`onSubTemplateInput`),
`applyTemplateGroups(true)` calls `mergeTemplateGroups` to create groups from the
template's `selector`/`urltest` outbounds and their `route.rules` `rule_set` refs
without overwriting same-named groups already on the canvas; group members that
match a shared-pool node are added as draft nodes, while unmatched members remain
as red "missing" chips. `useSubscriptionAsTemplate`, `usePreviewAsTemplate`, and
`newSubscription` are the other template entry points.

The legacy `buildSubscribeConfig` in `shared-subscribe-model.ts` (template deep-clone
→ delete real node outbounds → append selected pool nodes with `-2/-3` tag suffixes →
rewrite group members → warn on missing route outbounds) is retained and tested by
`test/ops/subscribe.mjs`, but the live editor composes through `subscribe-compose-model.ts`.

## Composition invariants (`composeSubscribeConfig`)

`composeSubscribeConfig(template, draft, fallbackBase)` clones the template (so
`log`, `inbounds`, `dns`, `experimental`, and non-`rule_set` route rules survive) and
rebuilds `outbounds` and `route.rules` under these invariants:

1. **Nodes exist only through groups.** The draft's node registry is filtered to
   tags appearing in at least one `group.members` and emitted once, so one node
   referenced by several groups yields exactly one `outbounds` definition. Unreferenced
   nodes are ignored with a warning; drafts cannot create standalone outbounds.
2. **Groups and members are closed.** `knownMembers` is the union of draft node tags,
   group tags, and the template's builtin `direct`/`block`/`dns` tags. A member with
   no definition (for example a pool-absent node from an edited subscription) is
   dropped from `group.outbounds` with a warning rather than emitted as a dangling
   tag that would break client startup. Each non-empty `group.ruleSets` becomes one
   `{ rule_set: [...g.ruleSets], outbound: g.tag }` route rule.
3. **Builtin outbounds are deduped by tag.** Template `direct`/`block`/`dns` entries
   are collected as `builtin`, and any builtin whose `tag` was already emitted by
   `nodeOut` or `groupOut` is skipped. The seeded pool `DIRECT` dragged into a group
   and the template's own `DIRECT` therefore produce a single `outbounds` entry
   that the group still references.
4. **Template rules are kept unless they are `rule_set` routing or dead.** Rules
   carrying `rule_set` are replaced by group-generated rules; remaining template
   rules are kept when they have an `action` or an `outbound` present in the final
   `tags` set, and discarded with a warning otherwise. `route.final` is kept if it
   resolves to an emitted tag, else falls back to the first draft group or `DIRECT`.
5. **`rule_set` definitions are kept for every referencing region and pruned when
   unused.** `referenced` is the union of all `draft.groups[].ruleSets` and
   `collectRuleSetRefs(base['dns'] ?? {})` — a recursive walk over the template's
   DNS section that finds `rule_set` keys in `dns.rules` (for example `geosite-cn`).
   Definitions for those tags are ensured via `ensureRuleSetDefs`, which derives
   `<prefix><tag>.srs` from the most common remote URL prefix
   (`inferRuleSetPrefix`); if the template has no remote prefix (as with
   `EMPTY_TEMPLATE`), composition instead uses `fallbackBase` — the `ruleBase` from
   `/subscribe/list` — to synthesize
   `{ type: 'remote', tag, format: 'binary', url: base_url + tag + '.srs', update_interval: '1m' }`.
   With neither a prefix nor `fallbackBase`, composition fails with a reason instead
   of emitting broken definitions. Every definition in `route.rule_set` whose tag is
   not in `referenced` is removed by `pruneRuleSetDefs`.

The two failure modes this prevents are both fatal at sing-box startup: an
undefined referenced tag produces `rule-set not found`, while an *unreferenced*
remote definition is still pre-downloaded and produces `FATAL initial rule-set` on
404 (for example after a bucket was deleted). Keeping DNS-region references is a
real incident fix: pruning only by group refs used to delete `geosite-cn` and break
`initialize dns router: dns rule[2]: rule-set not found: geosite-cn`.

```mermaid
flowchart TD
    TPL["template clone: log, inbounds, dns, experimental"] --> GRP["groups from draft"]
    POOL["draft.nodes reachable from group.members"] --> OUT["outbounds = nodes + groups + deduped builtins"]
    GRP --> REFS["referenced = group ruleSets union collectRuleSetRefs(dns)"]
    REFS --> ENS["ensureRuleSetDefs via inferred prefix or ruleBase fallback"]
    ENS --> PRUNE["pruneRuleSetDefs of unreferenced tags"]
    PRUNE --> VAL["validateSubscribeConfig"]
    OUT --> VAL
    TPL --> VAL
    VAL --> OK["subPreviewObj + subJson + graph preview"]
```

*Composition unions group and DNS `rule_set` references, prunes everything else, and
feeds the result into pre-startup self-validation.*

## Pre-startup self-validation

`refreshSubPreview()` separates "can be generated" from "can start": after a
successful `composeSubscribeConfig`, it calls `validateSubscribeConfig(r.config)` and
stores `v.errors` in `subErrors` and `v.warnings` in `subWarnings`. `subErrors` are
rendered as a red fatal panel below the preview with the headline "生成结果有 N 处会
导致客户端启动失败（保存前请先修）". The checks cover the reference chains that
sing-box rejects at startup:

- any `rule_set` reference in `route.rules` **or** `dns` (recursively) without a
  matching `route.rule_set` definition (`rule-set not found`);
- `dns.rules[].server` and `dns.final` pointing at an unknown DNS server tag;
- `dns.servers[].detour` pointing at a missing outbound;
- `route.final`, `route.rules[].outbound` (including nested `rules`), and group
  `outbounds` members pointing at missing outbound tags.

`errors` are fatal; warnings include composition warnings (dropped dead members,
unreferenced nodes, empty groups) plus a light reminder when the config has no
`rule_set` definitions at all. Note that `saveSubscription` itself only checks the
name, JSON syntax, and presence of an `outbounds` array; `validateSubscribeConfig`
is a pre-save UI gate rather than a server-side check, so a hand-edited Monaco JSON
can bypass the fatal panel.

## Editing a saved subscription and pool refresh

`SubscribeService.content(name)` fetches `/subscribe/<name>.json` (same-origin public
read path). `loadSubscriptionForEdit(item)` uses that config as the template text so
`route`, `dns`, `inbounds`, and non-`rule_set` rules are preserved verbatim, and
reconstructs the canvas with `draftFromConfig(cfg, { poolNodeTags })`:

- `selector`/`urltest` outbounds become groups with their `outbounds` as `members`
  and the `rule_set` refs from `route.rules` whose `outbound` targets that group
  (including one level of nested logical rules) as `ruleSets`.
- `direct`/`block`/`dns` outbounds are skipped (builtins, not canvas nodes), and
  only group-referenced node definitions are lifted into `draft.nodes`; unreferenced
  outbounds produce a warning instead of being silently dropped.
- With `poolNodeTags` supplied, a node tag absent from the shared pool is **not**
  made a draft node; it stays in `group.members` as a "missing member" with a warning
  to drag a replacement from the left.

`applyPoolToDraft(draft, poolNodes)` then replaces every draft node definition with
the current pool version by tag (returning `refreshed`), and removes draft node
definitions whose tag is no longer in the pool (returning `missing`) while leaving
group `members` intact. This enforces the shared pool as the single source of truth
for node definitions: editing the pool and re-saving an old subscription cannot
write the stale snapshot back. Pool-outside members are flagged red in the canvas
(`subMissingNodes`, with template builtins exempt) and in the graph, and are
excluded from the emitted `outbounds` by composition's `knownMembers` filter — they
are kept in the draft for replacement, never written into the subscription.
`subMissingBuckets` likewise flags group `ruleSets` that have no corresponding NAS
bucket (except `local` rule_set definitions declared in the template).

`subEditing` marks edit mode, forces overwrite on save (`subSaveOverwrite`), and is
exited by `exitSubEditing()` ("改为新建").

## Graph and JSON preview

`subView` switches between **图形** and **JSON**:

- **Graph** (`SubscribeGraph` / `subscribe-graph-model.ts`) is a vertical three-layer
  SVG: ① "订阅使用者" device, ② group cards each containing one small tile per
  `rule_set` bucket, and ③ that group's outbound node tiles below its card.
  `buildSubscribeGraph` takes `subGraphRules` / `subGraphNodes` / `subGraphSelected`
  / `subGraphMembers` from the draft and overlays `subPreviewObj` (the composed
  config) to mark which groups and nodes are actually in the subscription; it also
  expands nested groups (`groupLeaves`, depth ≤ 3) and collects `extraBuckets` from
  template route rules. `SubscribeGraph.lay` renders missing buckets red, missing
  group members red with a "缺" badge, nested group members with "组", and template
  builtins with "内"; tooltips distinguish "已写进订阅" from "订阅里没有".
- **JSON** uses `MonacoEditorComponent`; `onSubJsonChange` updates `subJson` and
  `subPreview`, which are the **final artifact** sent on save. The graph continues
  to be drawn from the draft/composed preview object. `buildSubPreview()`
  regenerates the composed JSON, `copySubPreview()` copies the preview text, and
  `usePreviewAsTemplate()` promotes the current JSON into the template base.

## Saving and public delivery

`saveSubscription(overwrite)` validates `subName` with `validateSubscribeName` (3–64
characters, `[A-Za-z0-9][A-Za-z0-9_-]{2,63}`, trimmed; rejects `rs-*` and
`bard-domains` case-insensitively), parses `subJson()`, requires an object with an
`outbounds` array, and calls `SubscribeService.save({ name, config, overwrite })` →
`POST /subscribe/save`.

On the Go side (`service/subscribe.go`, registered in `service/main.go`), the
contract is:

| Method | Path | Auth | Behaviour |
| --- | --- | --- | --- |
| `GET` | `/subscribe/list` | `bucketWriteAuth` | Runs lazy legacy migration, lists valid `<name>.json` sorted by name, returns `{ok, base, ruleBase, items:[{name,size,time,url}]}`. |
| `POST` | `/subscribe/save` | `bucketWriteAuth` | `{name, config, overwrite}`; `config` may be an object or a JSON-string-wrapped object; writes `<name>.json`, returns `{ok, name, size, url}`. |
| `DELETE` | `/subscribe/<name>` | `bucketWriteAuth` | Removes `<name>.json` (404 if absent); clients already using the URL will fail to pull. |
| `GET`/`HEAD` | `/subscribe/<name>.json` | **public** | Anonymous read-only with CORS `*`, `Content-Type: application/json`, `Cache-Control: no-store`, `Last-Modified`, `Content-Length`; HEAD returns no body. |

- `bucketWriteAuth` (`service/buckets.go`) accepts the same-origin console or a
  vault/router key, matching bucket publishing.
- `validSubscribeName` applies `subscribeNameRe` plus case-insensitive
  `subscribeReservedRe` (the bucket regex) and the `manifest` system-file name, so
  a subscription can never collide with a rule source or storage infrastructure.
  `listSubscribeFiles` uses the same whitelist to exclude buckets, `manifest.json`,
  non-`.json` files, bad names, and directories.
- `normalizeSubscribeConfig` requires a JSON object with a non-empty `outbounds`
  array (error text `配置缺少 outbounds`) and reindents with `json.Indent` to two
  spaces plus a trailing newline, preserving key order, numbers, and escaping.
  Status codes: `400` for bad name/config, `409` when the file exists without
  `overwrite`, `502` for ShareFS write failures.
- `subscribePublicGate` (`main.go` wraps the mux with it) opens **only** GET/HEAD on
  the exact `/subscribe/<valid name>.json` path; all other paths including
  `/subscribe/list`, `/subscribe/save`, and deletion stay behind `loginGate`.
  `serveSubscribe` and `handleFilesSubscribe` (`service/files_server.go`, default
  `:9098`) both enforce the name whitelist on the exact path and return 404
  otherwise, so there is no directory browsing and no write surface on the file port.
- `currentSubscribeFS()` (`service/sharecfg.go`) derives a separate subscribe
  directory alongside the rule-set directory from the current ShareConfig:
  SMB `WebEdit/rule-set` → `WebEdit/subscribe`, SFTP `/volume1/WebEdit/rule-set` →
  `/volume1/WebEdit/subscribe`, and local `.../rule-set` → `.../subscribe`
  (`siblingPath`). `SUBSCRIBE_SUBDIR` (default `subscribe`) renames the sibling and
  `SUBSCRIBE_STORE_PATH` overrides it outright; the backend is cached by descriptor
  and `EnsureDir()` creates the directory on first use. See
  [Rule Storage (ShareFS)](../concepts/storage-sharefs.md).
- The public prefix is `subscribeBase()` from `SUBSCRIBE_BASE`, default
  `https://router.guaishoudejia.com/subscribe/`, normalized to end in one `/`, plus
  `<name>.json`. `/subscribe/list` returns both `base` (subscribe prefix) and
  `ruleBase` (rule-set public prefix); synthesized `rule_set` URLs must use
  `ruleBase`, not `base`.
- `ensureLegacySubscriptionsMigrated()` runs once per share-config descriptor before
  listing: `migrateLegacySubscriptions` moves `.json` files from the old rule-set
  directory whose stem is a valid subscription name and whose content has an
  `outbounds` array, writing the new file first and then deleting the old copy;
  buckets, `manifest.json`, non-config JSON, and non-`.json` files are untouched,
  and a pre-existing file in the new directory wins. The operation is idempotent.

Because `SUBSCRIBE_BASE` is public and the read path is anonymous, the subscription
name is the only secret — `randomSubscribeName(16)` is recommended over guessable
words, as the config contains node credentials.

## Focused tests

- `web/console/test/ops/subscribe-compose.mjs` — composition invariants (builtin
  `DIRECT` emitted once, group/member dedup, template non-`rule_set` rule retention,
  `route.final` fallback, `fallbackBase` synthesis, failure without a prefix),
  `rule_set` definition union with `dns.rules` and pruning of truly unused defs,
  `validateSubscribeConfig` fatal errors for missing definitions and DNS/route/detour
  breakage, `draftFromConfig` ↔ `composeSubscribeConfig` round-trip, and
  `applyPoolToDraft` / pool-absent member flagging.
- `web/console/test/ops/subscribe.mjs` — `validateSubscribeName`, `templateFromJson`,
  and the legacy `buildSubscribeConfig` template replacement and warning behaviour.
- `service/subscribe_test.go` — name and reserved-name validation, config
  normalization (object, JSON string, map, invalid/missing `outbounds`),
  `SUBSCRIBE_BASE` normalization, list filtering, and legacy migration including
  idempotence and non-config skip.
- `service/sharecfg_test.go` — sibling directory derivation for SMB/SFTP/local,
  `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides, and the default public base
  not pointing at `/rule-set/`.

## Related pages

- [Shared Node Pool Model](../concepts/shared-node-pool.md) — pool entries, builtin
  `DIRECT` seeding, ledger projection, and single-source-of-truth rules.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — bucket naming, `.srs`
  compilation, and `rule_set` reference bookkeeping.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — NAS share backends and
  the sibling subscribe directory.
- [Publish Rule Bucket Flow](publish-rule-bucket.md) — the separate compile-and-publish
  path for rule buckets.
- [Console Data Flow](console-data-flow.md) — same-origin `/...` vs browser-direct
  `clash_api` boundaries and where `SubscribeService` sits.
- [Console Frontend](../architecture/console-frontend.md) — Angular panel and service layout.
