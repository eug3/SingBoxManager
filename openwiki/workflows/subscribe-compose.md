---
type: workflow
title: Compose & Publish a Client Subscription
description: The ③ Subscription Authoring path — compose a sing-box client config from a template plus shared-pool nodes and groups, ensure and prune rule_set definitions, validate before saving, and publish <name>.json into a sibling subscribe directory with a public read-only URL.
tags: [subscribe, sing-box, compose, rule-sets, shared-pool, nas-share]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-cb0d0751c3d354edf012528c
    resource: repo://docs/plan-subscribe.md
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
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
  - id: openwiki-source-8a3a1b7ae2012f55b79730f9
    resource: repo://web/console/src/app/config-pool-ops.ts
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-23639f1fd696c550e9ebfb5d
    resource: repo://web/console/src/app/shared-subscribe-model.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Compose & Publish a Client Subscription

"Subscription Authoring" (③ 订阅制作 in the console's Shared Editor page) turns
reusable elements from the [shared pool](../concepts/shared-pool.md) into a
complete sing-box **client** config and stores it under a chosen name so a phone
or router can pull it as a remote subscription. This page follows the whole
path: the drag canvas and draft model, the pure compose function, the pre-save
self-check, and the server-side write + public read. The node side of the pool
is itself a projection of the VPS ledger, so a saved subscription is always
refreshed against the current pool before it is edited again.

The model of a rule bucket is in [Rule-Set Bucket Model](../concepts/rule-set-buckets.md),
the write target and its backends in [Rule Storage (ShareFS)](../concepts/storage-sharefs.md),
and the console's component/service layout in
[Angular Console Architecture](../architecture/console-frontend.md).

```mermaid
sequenceDiagram
    participant UI as Shared Panel canvas
    participant CM as compose model
    participant SVC as SubscribeService
    participant GO as Go service 9099
    participant FS as ShareFS subscribe dir
    participant CLIENT as sing-box client
    UI->>CM: composeSubscribeConfig template and draft
    CM->>CM: emit node defs referenced by groups
    CM->>CM: ensure and prune rule_set definitions
    CM-->>UI: config and warnings
    UI->>CM: validateSubscribeConfig
    CM-->>UI: errors and warnings
    UI->>SVC: save name config overwrite
    SVC->>GO: POST /subscribe/save
    GO->>GO: name whitelist and two-space normalize
    GO->>FS: WriteFile name.json
    FS-->>GO: size
    GO-->>SVC: ok and public URL
    SVC-->>UI: public URL
    CLIENT->>GO: GET /subscribe/name.json anonymous
    GO-->>CLIENT: config bytes
```

*Canvas compose → pre-save validation → authenticated save → ShareFS write →
anonymous client pull. The saved file is a static snapshot; the client pulls on
its own schedule.*

## The canvas draft (`ComposeDraft`)

`SharedPanel` owns the state: `subDraft` is a `ComposeDraft = { nodes, groups }`,
with `subJson` holding the Monaco JSON text that is the **final artifact** at
save time, while the graph keeps being drawn from the draft
([shared-panel.ts:715-760](../../web/console/src/app/shared-panel.ts#L715-L760),
[shared-panel.ts:1026-1060](../../web/console/src/app/shared-panel.ts#L1026-L1060)).
Dragging a pool node onto a group card calls `addNodeToGroup`: the node
definition is stored once in `draft.nodes` (a registry) and its tag is appended
to the group's `members`, so one node can belong to several groups while its
definition is emitted only once
([subscribe-compose-model.ts:88-115](../../web/console/src/app/subscribe-compose-model.ts#L88-L115)).
Dragging a shared rule creates a group carrying a set of `rule_set` refs
(`addRule`), and dragging a single bucket adds it to a group (`addRuleSet`)
([subscribe-compose-model.ts:127-169](../../web/console/src/app/subscribe-compose-model.ts#L127-L169)).

Only `kind === 'outbound'` pool entries appear in the left node list; `endpoint`
entries such as `masque-client` are counted and skipped because they cannot be
turned directly into an outbound
([shared-panel.ts:751-754](../../web/console/src/app/shared-panel.ts#L751-L754)).
`poolNodes()` is the sorted `SharedPoolService.nodesList()`, i.e. the same pool
the rest of the console uses.

## The compose pipeline (`composeSubscribeConfig`)

`composeSubscribeConfig(template, draft, fallbackBase?)` is a pure function
([subscribe-compose-model.ts:423-507](../../web/console/src/app/subscribe-compose-model.ts#L423-L507)).
It deep-clones the template, so nothing in the template is mutated, then
rebuilds only `outbounds` and `route`:

1. **Template base.** Everything else in the template — `log`, `inbounds`,
   `dns`, `experimental`, and the built-in outbounds (`direct` / `block` /
   `dns`) plus non-`rule_set` route rules — is kept as-is. When no template text
   is supplied the console uses `EMPTY_TEMPLATE`, a runnable base with TUN and
   mixed inbounds, local DNS, `DIRECT` / `REJECT`, sniff/DNS-hijack/private-IP
   rules and a cache file
   ([shared-subscribe-model.ts:35-84](../../web/console/src/app/shared-subscribe-model.ts#L35-L84)).
2. **Nodes.** A node definition is emitted only if at least one group lists its
   tag in `members`; the same node shared by two groups is emitted once.
3. **Groups.** Each draft group becomes a `selector` / `urltest` outbound.
   Members with no matching draft node, group, or template built-in tag are
   **dropped from `outbounds` with a warning**, because a member tag with no
   definition would make the client fail at startup. Built-in tags are valid
   members and are de-duplicated against pool nodes with the same tag.
4. **Route.** Template `rule_set` rules are replaced by one
   `{ rule_set, outbound: group }` rule per draft group that has refs; other
   template rules survive only when their outbound still exists or they are a
   pure action. `route.final` falls back to the first group (or `DIRECT`).

### Keeping every referenced rule_set definition

`rule_set` definitions live in `route.rule_set`. Compose builds the set of
*referenced* tags as the union of all group `ruleSets` and
`collectRuleSetRefs(base['dns'])`
([subscribe-compose-model.ts:45-70](../../web/console/src/app/subscribe-compose-model.ts#L45-L70),
[subscribe-compose-model.ts:473-497](../../web/console/src/app/subscribe-compose-model.ts#L473-L497)).
`collectRuleSetRefs` walks the whole object for `rule_set` keys, so references
outside `route.rules` — notably `dns.rules[].rule_set` — are included. This
union is then reconciled:

- `ensureRuleSetDefs` adds a definition for any referenced tag that has none.
  It infers the remote prefix from existing definitions; when the template has
  no remote prefix, `fallbackBase` (the `ruleBase` returned by
  `/subscribe/list`) is used to synthesize
  `{ type: 'remote', format: 'binary', url: <base><tag>.srs, update_interval: '1m' }`
  ([config-pool-ops.ts:184-228](../../web/console/src/app/config-pool-ops.ts#L184-L228)).
  If neither source is available, compose returns `ok: false` with a reason.
- `pruneRuleSetDefs` removes definitions that are in neither set
  ([config-pool-ops.ts:232-244](../../web/console/src/app/config-pool-ops.ts#L232-L244)).

An unreferenced remote definition would 404 at client startup; a referenced tag
with no definition would fail with `rule-set not found`. Keeping the union in
both directions avoids both failures. The regression test covers the real
incident where a `dns.rules` reference to `geosite-cn` was pruned and the client
reported `initialize dns router: dns rule[2]: rule-set not found: geosite-cn`
([subscribe-compose.mjs:301-340](../../web/console/test/ops/subscribe-compose.mjs#L301-L340)).

## Pre-save self-check (`validateSubscribeConfig`)

"Generated" is not the same as "will start". On every preview refresh the
console runs `validateSubscribeConfig` on the composed config and puts its
fatal messages in `subErrors`, shown in red under the preview
([shared-panel.ts:989-1017](../../web/console/src/app/shared-panel.ts#L989-L1017)).
It reports links that sing-box rejects at startup
([subscribe-compose-model.ts:220-296](../../web/console/src/app/subscribe-compose-model.ts#L220-L296)):

- any `rule_set` reference without a matching `route.rule_set` definition,
  walked through `route.rules` **and** `dns`;
- `dns.rules[].server` and `dns.final` pointing at a missing DNS server tag, and
  `dns.servers[].detour` pointing at a missing outbound;
- `route.final` / `route.rules[].outbound` and group members pointing at a
  missing outbound tag.

`errors` mean startup will fail; `warnings` are advisory (for example, a
template with no rule_set definitions). The server does not run this check —
its own gate is the `outbounds` requirement below — so the console warning is
the practical pre-save gate the operator must clear. Saving itself just parses
`subJson`, checks it is an object with a non-empty `outbounds` array, and posts
it
([shared-panel.ts:1026-1060](../../web/console/src/app/shared-panel.ts#L1026-L1060)).

## Single-source refresh when editing

Managed nodes have one authoritative home: the VPS ledger's `node_json`.
`GET /pool` projects each ledger record into a read-only entry with id
`vps:<host>` and merges those projections with manually added pool entries; a
`POST /pool` strips the projections so no second copy is persisted
([pool_vps.go:1-24](../../service/pool_vps.go#L1-L24),
[pool.go:200-230](../../service/pool.go#L200-L230)). The composer is therefore
reading the same pool the server and the rest of the console see.

When an already-saved subscription is loaded for editing, its file contains a
**snapshot** of node definitions from when it was saved. `draftFromConfig`
reverse-maps the config into a draft — `selector`/`urltest` outbounds become
groups, their `outbounds` lists become members, `route.rules` with outbound set
to a group supply that group's `rule_set` refs, and only nodes referenced by a
group are kept
([subscribe-compose-model.ts:345-420](../../web/console/src/app/subscribe-compose-model.ts#L345-L420)).
If `poolNodeTags` is supplied, a node absent from the current pool is not
materialized as a canvas node; it stays in `members` and produces a "mark red"
warning. Then `applyPoolToDraft(draft, poolNodes)` replaces each draft node's
definition by the current pool entry with the **same tag** and returns
`{ refreshed, missing }`
([subscribe-compose-model.ts:184-210](../../web/console/src/app/subscribe-compose-model.ts#L184-L210),
[shared-panel.ts:1150-1179](../../web/console/src/app/shared-panel.ts#L1150-L1179)):

- a tag found in the pool gets the pool's current definition, so editing and
  re-saving cannot silently restore an old node payload;
- a tag missing from the pool is removed from `draft.nodes` but **kept in the
  group members**. Because compose only emits nodes that have a definition,
  such a tag is never written back into the subscription; the canvas and the
  vertical graph mark it red (`subMissingNodes` / `subMissingBuckets`) until the
  user drags in a replacement
  ([shared-panel.ts:1078-1116](../../web/console/src/app/shared-panel.ts#L1078-L1116)).

Changing the template follows the same principle: `mergeTemplateGroups` adds
groups the template defines but the canvas lacks, without overwriting groups
the user already edited, and auto-adds a draft node when a template member
matches a pool node
([subscribe-compose-model.ts:298-343](../../web/console/src/app/subscribe-compose-model.ts#L298-L343)).

## Server side: storage, names, and migration

The `:9099` service registers four subscription routes
([main.go:155-159](../../service/main.go#L155-L159),
[subscribe.go:1-25](../../service/subscribe.go#L1-L25)):

| Method | Path | Auth | Result |
|---|---|---|---|
| GET | `/subscribe/list` | `bucketWriteAuth` | `{ ok, base, ruleBase, items:[{name,size,time,url}] }` |
| POST | `/subscribe/save` | `bucketWriteAuth` | `{ ok, name, size, url }`, or 400 / 409 / 502 |
| DELETE | `/subscribe/<name>` | `bucketWriteAuth` | deletes `<name>.json`, or 400 / 404 / 502 |
| GET/HEAD | `/subscribe/<name>.json` | public | read-only config bytes |

`bucketWriteAuth` accepts a same-origin console request or a key
([buckets.go:65-72](../../service/buckets.go#L65-L72)).
`POST /subscribe/save` takes `{ name, config, overwrite }`, validates the name
and config, returns **409** if the file exists without `overwrite`, and **502**
on a write failure
([subscribe.go:338-380](../../service/subscribe.go#L338-L380)).

**Name rules.** `validSubscribeName` requires
`^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$` (3–64 chars, alphanumeric first). It also
rejects rule-bucket names `rs-*` / `bard-domains` case-insensitively — a
collision would clobber a rule source routers are pulling — and the reserved
system name `manifest`, which is neither listable nor overwritable
([subscribe.go:50-83](../../service/subscribe.go#L50-L83)). The console generates
a random 16-character lowercase/digit name by default; since the public URL is
unguarded, that randomness is the only protection for a config that contains
node credentials
([shared-subscribe-model.ts:114-122](../../web/console/src/app/shared-subscribe-model.ts#L114-L122)).

**File convention.** `normalizeSubscribeConfig` accepts the config as an object
or as a JSON-string-wrapped object, requires a non-empty `outbounds` array
(error text `配置缺少 outbounds`), and formats with `json.Indent` using two
spaces plus a trailing newline. `json.Indent` only rearranges indentation, so
key order, numbers, and escapes from the submitted text are preserved
([subscribe.go:110-178](../../service/subscribe.go#L110-L178)). This matches the
formatting used by `/publish` and `/router/apply`.

**Derived directory.** Subscriptions are stored in a sibling of the rule-set
directory, never mixed with `.srs` sources: `subscribeShareConfig` replaces the
last path segment with `SUBSCRIBE_SUBDIR` (default `subscribe`), while
`SUBSCRIBE_STORE_PATH` overrides the path outright
([sharecfg.go:181-240](../../service/sharecfg.go#L181-L240)). `currentSubscribeFS`
caches the backend by its derived descriptor, calls `EnsureDir` on first use so
a missing directory is created, and is invalidated when the share config is
hot-swapped
([sharecfg.go:242-273](../../service/sharecfg.go#L242-L273),
[sharecfg.go:296-305](../../service/sharecfg.go#L296-L305)).

**Legacy migration.** Before an older install switched to the separate
directory, subscriptions lived in `WebEdit/rule-set/`. `ensureLegacySubscriptionsMigrated`
runs `migrateLegacySubscriptions` lazily once per share-config descriptor before
listing: a `.json` file with a valid subscribe name whose content has an
`outbounds` array is written to the subscribe directory and then removed from
the rule directory; if the new directory already has that name, the old copy is
deleted and the new one wins. Rule buckets, `manifest.json`, non-`.json` files
and non-config JSON are untouched, and the operation is idempotent
([subscribe.go:184-278](../../service/subscribe.go#L184-L278)).

## Public read-only URL

`GET /subscribe/list` returns two distinct prefixes: `base` is the subscription
URL prefix (`SUBSCRIBE_BASE`, default
`https://router.guaishoudejia.com/subscribe/`) and `ruleBase` is the rule-set
public prefix used to build `rule_set` definition URLs. Synthesized `.srs` URLs
must use `ruleBase`; using `base` would make clients 404 when fetching rule sets
([subscribe.go:315-336](../../service/subscribe.go#L315-L336),
[subscribe.service.ts:43-49](../../web/console/src/app/subscribe.service.ts#L43-L49)).
The final client URL is `<base><name>.json`, returned by `/subscribe/save` and
by each list item
([subscribe.go:88-106](../../service/subscribe.go#L88-L106)).

The read path is deliberately the one hole in the site-wide login gate:
`subscribePublicGate` lets only `GET|HEAD /subscribe/<valid-name>.json` through
anonymously and delegates everything else — including list, save, delete, and
any extra path segment — to `loginGate`
([subscribe.go:436-456](../../service/subscribe.go#L436-L456),
[main.go:274-280](../../service/main.go#L274-L280)). The handler requires the
path to be exactly `<name>.json` with a valid name, so it cannot be used as a
directory browser
([subscribe.go:410-434](../../service/subscribe.go#L410-L434)). The separate
read-only file port (`FILES_LISTEN`, default `:9098`) mounts the same
`GET|HEAD /subscribe/` route with the same whitelist
([files_server.go:67-106](../../service/files_server.go#L67-L106)). Both use
`writeRuleSetData`, giving JSON content type, `Cache-Control: no-store`,
`Last-Modified`, `Content-Length`, and an empty body for `HEAD`; both set
`Access-Control-Allow-Origin: *`
([files.go:19-40](../../service/files.go#L19-L40)). The NAS static site also
serves the directory directly, so no extra tunnel rule is needed for the public
URL.

A subscription is a **static snapshot**: editing the pool or the template does
not change an already saved file. Regenerate and overwrite the same name to
update it, and let each client pull on its own timer
([subscribe-compose.mjs](../../web/console/test/ops/subscribe-compose.mjs)).

## Tests that matter

- `service/subscribe_test.go` — name whitelist and reserved names, object /
  string-wrapped config normalization, rejection of missing or empty
  `outbounds`, base normalization, list filtering, and legacy migration with
  "new wins" and idempotence
  ([subscribe_test.go:1-301](../../service/subscribe_test.go#L1-L301)).
- `web/console/test/ops/subscribe-compose.mjs` — draft operations, group/node
  de-duplication, template base replacement, rule_set ensure/prune (including
  the `dns.rules` reference case), `validateSubscribeConfig` broken links,
  `draftFromConfig` round-trip, `mergeTemplateGroups`, built-in members, and
  `applyPoolToDraft` refresh/missing behavior
  ([subscribe-compose.mjs:1-387](../../web/console/test/ops/subscribe-compose.mjs#L1-L387)).
- `service/sharecfg_test.go` — subscribe directory derivation and base
  defaults; `test/ops/subscribe.mjs` covers the HTTP-facing model.

## Related pages

- [Shared Node & Rule Pool Model](../concepts/shared-pool.md) — where the
  nodes and rule groups come from, and the VPS-ledger projection.
- [Remote VPS Management](../concepts/remote-vps.md) — the ledger that owns
  managed node definitions.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a `rule_set`
  bucket is and how `ruleBase` URLs are published.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the write target
  and its atomic write contract.
- [Console Data Flow](console-data-flow.md) — how the console loads and caches
  backend data behind this page.
