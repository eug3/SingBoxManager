---
type: workflow
title: Subscription Composition Flow
description: End-to-end ③ 订阅制作 flow — shared-pool nodes onto a canvas, template and merge, compose a sing-box client config, validateSubscribeConfig startup self-check, then save into the NAS subscribe directory for anonymous public pull; includes applyPoolToDraft, built-in DIRECT, missing-node marking, and the preview graph.
tags: [workflow, subscription, sing-box, shared-pool, canvas, rule-set, public-read]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-cb0d0751c3d354edf012528c
    resource: repo://docs/plan-subscribe.md
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-053c03d1f4d28007c3a3204d
    resource: repo://service/subscribe_test.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-8a3a1b7ae2012f55b79730f9
    resource: repo://web/console/src/app/config-pool-ops.ts
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-74d94c712b7724e5155a1289
    resource: repo://web/console/src/app/subscribe-graph-model.ts
  - id: openwiki-source-e05801308a9d4a91acfbbdd2
    resource: repo://web/console/src/app/subscribe-graph.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Subscription Composition Flow

**③ 订阅制作** ("subscription composition") is the third sub-tab of the console's
「共享编辑」page. It turns nodes picked from the [shared node pool](../concepts/pool-vps-single-source.md)
into a complete, ready-to-run **sing-box client config**, saves that config as
`<name>.json` in a dedicated directory on the NAS, and publishes a public read-only
URL that a phone, laptop, or router can use as a remote subscription. The design
spec is `docs/plan-subscribe.md` (went live 2026-12-01).

The defining invariant is that **the shared pool is the node source**: node definitions
in a composed subscription come from the pool, not from a frozen copy. When editing
a saved subscription, node definitions are refreshed from the pool by tag; pool-missing
tags survive only as group members and are drawn red on the canvas. A subscription is
still a **static snapshot** — changing a pooled node or the template requires
regenerating and overwriting the same name; clients pick up the new content on their
own pull cycle.

Related reading: [Console Data Flow](console-data-flow.md) for where the pool and
rule buckets come from, [Rule Set Buckets](../concepts/rule-set-buckets.md) for the
`rule_set` bucket semantics, [Storage / ShareFS](../concepts/storage-sharefs.md) for
the NAS directory derivation, and [Auth & CORS](../concepts/auth-and-cors.md) for the
public-read boundary.

## End-to-end flow

```mermaid
flowchart TD
    UI["Shared panel tab ③ — canvas draft"]
    POOL["Shared pool nodes and rules"]
    TPL["Template — built-in or pasted client config"]
    UI --> COMPOSE["composeSubscribeConfig — template base plus nodes and groups"]
    POOL --> UI
    TPL --> COMPOSE
    COMPOSE --> VALIDATE["validateSubscribeConfig self-check"]
    VALIDATE --> ERR{"Fatal errors?"}
    ERR -->|"yes"| FIX["Red preview — fix before saving"]
    FIX --> UI
    ERR -->|"no"| WARN["Warnings — usable with side effects"]
    WARN --> SAVE["POST /subscribe/save — bucketWriteAuth"]
    SAVE --> FS["Write name.json into NAS subscribe dir"]
    FS --> PULL["Anonymous GET /subscribe/name.json"]
    PULL --> CLIENT["Phone or router sing-box client"]
```

*Figure: compose → self-check → save with write auth → anonymous public pull. Fatal
validation errors keep the flow on the canvas; warnings pass through to a usable
subscription.*

## The canvas draft model

The right-hand canvas is a pure state object, `ComposeDraft`
(`web/console/src/app/subscribe-compose-model.ts`), with two lists:

- **Nodes** (`ComposeNode`) — leaf outbounds dragged in from the left 「共享节点」list
  (or added with ＋). Each carries a `tag`, a `kind` of `outbound` or `endpoint`, and a
  full node definition. Only `outbound` pooled nodes can be dragged onto the canvas.
- **Groups** (`ComposeGroup`) — `selector` or `urltest` outbounds, created manually or by
  dragging a shared rule / a rule-set bucket. A group's `members` are its outbounds
  (node tags or other group tags); its `ruleSets` are the buckets routed into it.

A node's definition is stored once in the draft's node registry but can be referenced
by many groups. **Nodes exist only through groups**: `pruneUnusedNodes` removes a node
definition as soon as no group lists it as a member. `addMember` requires the member to
already be a draft node or group, prohibits self-containment, and de-duplicates;
`addNodeToGroup` performs the "drag node onto group card" operation by registering the
node first, then adding the member.

The angular controller (`SharedPanel` in `web/console/src/app/shared-panel.ts`) owns the
`subDraft` signal. Every drag/drop or edit mutates the draft and calls
`refreshSubPreview()`, which recomputes the config, the warning/error lists, and the
JSON text together — there is no separate "generate" step needed to keep the preview
fresh (`buildSubPreview()` is a re-run with user-visible error clearing).

## Composing the client config

`composeSubscribeConfig(template, draft, fallbackBase?)`
(`web/console/src/app/subscribe-compose-model.ts`) is a pure function that merges the
template base with the draft:

1. **Validate and clone.** The template must be an object with an `outbounds` array;
   it is deep-cloned, never mutated. Template `log`, `inbounds`, `dns`, `experimental`,
   and non-`rule_set` route rules are preserved as the base.
2. **Classify built-ins.** Outbounds of type `direct`, `block`, or `dns` are treated as
   built-in special outbounds (not nodes).
3. **Emit nodes.** Only draft nodes referenced by at least one group are written to
   `outbounds`; a node shared by two groups still appears once.
4. **Emit groups.** Each group becomes a `selector`/`urltest` outbound whose members are
   filtered to tags that actually exist (draft nodes, other groups, or template
   built-ins). Missing members are dropped with a warning so the config stays startable.
5. **De-duplicate by tag.** Built-in outbounds whose tag was already emitted (for
   example a pooled `DIRECT` and the template's own `DIRECT`) are skipped — **DIRECT is
   emitted exactly once** while groups keep referencing it.
6. **Synthesize / prune `rule_set` definitions.** See the invariants below.
7. **Route rules and final.** Template rules that carry a `rule_set` are dropped (the
   composer owns `rule_set` routing); non-`rule_set` template rules are kept only when
   their outbound exists or they are pure `action` rules. Groups with buckets contribute
   `{ rule_set: [...], outbound: group }` rules. `route.final` is kept if it points at a
   live tag, otherwise it falls back to the first group (then `DIRECT` in the minimal
   template).

`ComposeResult` carries the config plus warnings; `ok: false` with a `reason` is used
when the template has no inferable remote `rule_set` prefix and no `fallbackBase` is
given (definitions cannot be synthesized).

### `rule_set` definition invariants and the self-check pipeline

The most important real-world pitfalls are all **dangling references**, and they are
handled in two layers:

- **Definition retention during compose.** The retained `rule_set` definitions are the
  union of (a) buckets referenced by groups and (b) `rule_set` references collected
  from *outside* `route` — notably `dns.rules` (`collectRuleSetRefs(base.dns)`). Every
  other definition is pruned. This is deliberately "group references ∪ non-route
  references": an earlier version pruned by groups alone and removed the template's
  `geosite-cn` definition, producing the client error
  `initialize dns router: dns rule[2]: rule-set not found: geosite-cn`. Definitions are
  created as `{ type:"remote", format:"binary", url: prefix + tag + ".srs", update_interval:"1m" }`
  using the template's inferred remote prefix (`inferRuleSetPrefix`); when the template
  has no such prefix (e.g. `EMPTY_TEMPLATE`), `fallbackBase` — the rule-set public URL
  prefix returned as `ruleBase` by `/subscribe/list` — is used. Using the *subscribe*
  base here instead would make clients fetch `.srs` from the wrong directory and 404.
- **Startup self-check after compose.** `validateSubscribeConfig(config)` runs inside
  `refreshSubPreview` and returns `{ ok, errors, warnings }`. **Errors mean the client
  will fail at startup** (shown in red under the preview and meant to be fixed before
  saving); **warnings mean the config is usable but may have side effects**. Errors
  cover: a `rule_set` referenced anywhere in `route.rules` or `dns` but not defined
  (`rule-set not found`), `dns.rules[].server` / `dns.final` pointing at a nonexistent
  DNS server tag, `dns.server.detour` pointing at a nonexistent outbound, `route.final`
  / `route.rules[].outbound` pointing at a nonexistent outbound, and group members that
  do not resolve to any outbound. A lightweight warning is emitted when the template has
  no `rule_set` definitions at all.

A separate model, `buildSubscribeConfig` in `shared-subscribe-model.ts`, implements an
older "selected nodes" generation style (delete template real nodes, append selected
nodes with `-2/-3` tag de-duplication, rewrite selector/urltest members, warn on dangling
route outbounds). The UI composes through `composeSubscribeConfig`; the older model is
exercised by `web/console/test/ops/subscribe.mjs` and remains a reusable pure helper.

## Editing a saved subscription: pool as the node source

「已有订阅」rows offer **Edit**. `SubscribeService.content(name)` reads the public
config text via `GET /subscribe/<name>.json` and the controller reverses it into a draft:

1. `draftFromConfig(cfg, { poolNodeTags })` maps `selector`/`urltest` outbounds back to
   groups (members = the outbound's `outbounds`), maps `route.rules` whose outbound is a
   group (including one level of nested logic rules) back to the group's `ruleSets`, and
   recovers non-`direct`/`block`/`dns` outbounds as nodes **only if referenced by a
   group and present in the pool**. Unreferenced outbounds, pool-absent nodes, and
   members without definitions produce warnings instead of being silently dropped.
2. `applyPoolToDraft(draft, poolNodes)` refreshes every canvas node definition from the
   current pool **by tag**. Tags present in the pool are replaced with the pool's
   definition (`refreshed` count); tags absent from the pool are removed from the node
   list but **kept in group members** (`missing` list) so the preview graph marks them
   red and composition strips them from the emitted config. Groups themselves are
   untouched. Without this step, editing a subscription after changing the pool would
   write the stale snapshot back.
3. The saved config itself becomes the template (so `route`, `dns`, `inbounds`, and
   non-`rule_set` rules are preserved verbatim), and the compose step only re-takes
   outbounds and `rule_set` routing. The primary button becomes 「保存修改（覆盖）」;
   「改为新建」 exits edit mode. `subSaveOverwrite` forces overwrite when the name still
   equals the subscription being edited.

The built-in `DIRECT` is seeded into the pool once by `SharedPoolService.ensureBuiltinNodes()`
(id `builtin:direct`, tag `DIRECT`, type `direct`) after the server pool sync, so it can
be dragged onto a group like any other node; `composeSubscribeConfig` then de-duplicates
it against the template's own built-in `DIRECT`. `useSubscriptionAsTemplate` and
`usePreviewAsTemplate` provide the "set another saved config / the current preview as my
template" workflow, with `mergeTemplateGroups` adding groups present in the template but
missing from the canvas (preserving existing groups' user edits).

## The preview graph

`SubscribeGraph` / `buildSubscribeGraph` (`subscribe-graph*.ts`) render a vertical
three-layer picture using the same visual language as the flow tab: ① the subscription
user's device, ③ shared rules as `rule_set` bucket tiles grouped into rule-group cards,
and ⑤ shared nodes as protocol-tinted tiles, with edges from groups to their leaf nodes.
The graph's data source is the **draft plus the pool**, not the whole pool: `selectedIds`
comes from draft nodes and group members from draft groups, and a generated `config` is
optionally overlaid to highlight "written into the subscription" state.

Missing elements are coloured deliberately: a bucket absent from storage is a red tile,
a group member with no pooled node definition is a red "missing" tile (not a real
outbound), a member that is itself a group is a "group" tile, and a template built-in
(`direct`/`block`/`dns`) is a grey "built-in" tile. `extraBuckets` surfaces template
`rule_set` buckets not registered in the shared rule pool.

## Templates

With no template text the composer uses `EMPTY_TEMPLATE` from
`shared-subscribe-model.ts`: a functional minimal client — TUN (`auto_route`,
`strict_route`, plus private/link-local route exclusions and `ip_is_private → DIRECT`),
`mixed` inbound on `127.0.0.1:7890`, local DNS servers with AAAA rejection, a
`🚀 节点选择` selector plus `DIRECT`/`REJECT` outbounds, sniff/DNS-hijack/internal-direct
route rules, and `experimental.cache_file`. A user can paste or import a full client
config (e.g. a local `singbox.json`) as the template; template text is stored under
localStorage key `sbm-subscribe-template` so it survives reloads. Importing a template
asks whether to clear the canvas or just add missing groups. A generated name is a
16-character lowercase alphanumeric string from `randomSubscribeName`.

## Server side: storage, endpoints, names, migration

The Go service (`:9099`, `service/subscribe.go` + `service/sharecfg.go`) owns storage:

- **Directory.** Subscriptions live in a sibling of the rule-bucket directory — SMB
  `WebEdit/rule-set` → `WebEdit/subscribe`, with SFTP/local analogous — derived by
  `subscribeShareConfig`, cached as a `ShareFS` backend by `currentSubscribeFS()` and
  auto-created via `EnsureDir()` on first use. They are **not** mixed with rule buckets.
- **Format.** `normalizeSubscribeConfig` requires a JSON object with a non-empty
  `outbounds` array (otherwise `400 "配置缺少 outbounds"`) and re-emits it with
  two-space indentation and a trailing newline via `json.Indent`, preserving key order
  and numeric/escaping form.
- **Names.** `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$` (3–64 chars, starting alphanumeric);
  reserved names exclude rule buckets (`rs-*` / `bard-domains`, case-insensitive) and
  the storage system file `manifest`. Names are pure file stems, so no path traversal or
  `.json`/`.srs` confusion is possible.

| Method | Path | Auth | Result |
|---|---|---|---|
| GET | `/subscribe/list` | `bucketWriteAuth` (same-origin or key) | `{ok, base, ruleBase, items:[{name,size,time,url}]}`; triggers lazy migration |
| POST | `/subscribe/save` | `bucketWriteAuth` | `{name, config, overwrite}`; `400` invalid name/config, `409` name exists without `overwrite`, `502` write failure |
| DELETE | `/subscribe/<name>` | `bucketWriteAuth` | `400` invalid name, `404` missing, `502` delete failure |
| GET/HEAD | `/subscribe/<name>.json` | **anonymous** | public read-only config, CORS `*`, `no-store`, `Last-Modified` |

`base` is the subscription public prefix (`…/subscribe/`); `ruleBase` is the rule-set
public prefix (`…/rule-set/`) used to compose `rule_set` definition URLs — they must not
be confused. The list computes items directly from the directory each call (sorted by
name), so adds/deletes show up without a separate index.

**Lazy legacy migration.** `migrateLegacySubscriptions` runs at most once per effective
subscribe-directory configuration, before `/subscribe/list`. It moves `.json` files from
the rule-bucket directory whose stem is a valid subscribe name *and* whose content has
an `outbounds` array, writing the new location first and then deleting the old file;
when the new directory already has the name, the old copy is deleted and new content
wins. Rule buckets, `manifest.json`, and non-config JSON are left alone. The operation
is idempotent.

## Public pull and the auth boundary

`GET|HEAD /subscribe/<name>.json` is the **one anonymous, CORS-`*` exception** to the
site-wide login gate. Client sing-box instances have no console session, so
`subscribePublicGate(mux)` (the outermost handler in `service/main.go`) passes this exact
path through to `serveSubscribe` and delegates everything else to `loginGate`. The path
must be precisely one valid `<name>.json` segment (extra segments or a missing suffix
404, preventing directory browsing); the response reuses `writeRuleSetData` for JSON
content type, `no-store`, `Last-Modified`, and bodyless HEAD.

The standalone read-only file port (`:9098` by default, `service/files_server.go`)
mounts the same `GET/HEAD /subscribe/` route with the same name validation and CORS
policy, alongside `/rule-set/` and `/health`; it has no write or management routes. In
deployment the NAS static site also serves the `subscribe/` directory directly, so the
published URL works without an extra tunnel. **No secret is required to read a
subscription**: the name is the only protection and the config contains node
credentials, so use an unguessable random name — never a guessable short word.

## Configuration reference

| Variable | Meaning |
|---|---|
| `SUBSCRIBE_BASE` | public URL prefix for subscriptions; default `https://router.guaishoudejia.com/subscribe/` |
| `SUBSCRIBE_SUBDIR` | subscribe subdirectory name, default `subscribe`, sibling to the rule-bucket directory |
| `SUBSCRIBE_STORE_PATH` | overrides the subscribe directory path outright (relative to the share mode / absolute / local dir) |
| `FILES_LISTEN` | read-only file port, default `:9098` |

Changing the share configuration hot-swaps both the rule and subscribe `ShareFS`
backends and invalidates the cached subscribe backend; the migration guard key includes
the directory description, so a new destination re-runs migration once.

## Focused tests

- `service/subscribe_test.go` — name whitelist and reserved names, config normalization
  (object / JSON-string / map, and rejection cases), `SUBSCRIBE_BASE` prefix, list
  filtering and public URL construction, and legacy migration (idempotence, new-wins
  on duplicates, non-config JSON skipped) using `localShare` + temp dirs with no NAS.
- `web/console/test/ops/subscribe-compose.mjs` — draft operations (add/dedup/remove,
  node-in-multiple-groups, `pruneUnusedNodes`), config composition (template base,
  member filtering, `fallbackBase` rule-set synthesis, the `geosite-cn` DNS-retention
  regression), `draftFromConfig` round trips, `mergeTemplateGroups`, built-in `DIRECT`
  de-duplication, `applyPoolToDraft` refresh/missing behaviour, and `validateSubscribeConfig`
  error cases.
- `service/sharecfg_test.go` — subscribe directory derivation and env overrides;
  `web/console/test/ops/subscribe.mjs` covers the older `buildSubscribeConfig` helper.

## Boundaries and operations

- **Only `outbounds` are composed.** Pool `endpoint` entries (e.g. `masque-client`)
  cannot become an outbound directly; the UI reports 「不参与订阅生成」and excludes them
  from the left list.
- **Subscriptions are static snapshots.** Editing pooled nodes or the template requires
  regenerating and overwriting the same name; clients refresh on their own pull cycle.
  Deleting a subscription makes existing client URLs fail to pull.
- **Compose errors are fatal, warnings are not.** Red self-check errors should be fixed
  before saving; warnings describe usable configs with side effects (e.g. an empty group,
  a member without a node, or no `rule_set` definitions at all).

## Related pages

- [Console Data Flow](console-data-flow.md) — pool persistence and where nodes/rules originate
- [Shared Pool & VPS Ledger Single Source](../concepts/pool-vps-single-source.md) — pool as single node source
- [Rule Set Buckets](../concepts/rule-set-buckets.md) — bucket semantics and the 60 s pull
- [Rule Storage / ShareFS](../concepts/storage-sharefs.md) — NAS directory derivation and `:9098`
- [Auth & CORS Model](../concepts/auth-and-cors.md) — the public-read login-gate exception
- [Deployment](../operations/deployment.md) — public surface and static site
