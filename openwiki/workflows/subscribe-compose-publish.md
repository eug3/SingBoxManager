---
type: workflow
title: Compose & Publish a Client Subscription
description: End-to-end flow from the shared pool to a public sing-box client subscription — canvas and graph composition in the console, template import and new-subscription reset, refreshing a draft's node definitions from the pool when editing, the validateSubscribeConfig gate, POST /subscribe/save failure semantics, list and delete, and the no-login public read path on the NAS site, :9099 and :9098.
tags: [subscriptions, sing-box, console, workflow, compose, public-read]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-46efbab75eb20bd10c40b603
    resource: repo://service/sharecfg_test.go
  - id: openwiki-source-053c03d1f4d28007c3a3204d
    resource: repo://service/subscribe_test.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
  - id: openwiki-source-23639f1fd696c550e9ebfb5d
    resource: repo://web/console/src/app/shared-subscribe-model.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-e05801308a9d4a91acfbbdd2
    resource: repo://web/console/src/app/subscribe-graph.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
  - id: openwiki-source-61cf31c0cb7d3f217f0bff09
    resource: repo://web/console/test/ops/subscribe.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Compose & Publish a Client Subscription

A subscription is a complete sing-box **client** config, composed in the browser from
the shared node/rule pools plus a template, then stored by the Go service as
`<name>.json` in the NAS `subscribe` directory (a sibling of the rule-set bucket
directory) and served to phones and routers over a public read-only URL. Two halves
have different owners: the console (`subscribe-compose-model.ts`, `subscribe-graph-model.ts`,
`shared-panel.ts`) owns composition and the draft; `service/subscribe.go` owns naming,
normalization, storage and the public read.

The data model, the compose invariants and the `rule_set`/outbound rules are covered in
[Shared Pools & Subscription Model](../concepts/shared-pools-and-subscriptions.md); this
page is the operating flow: what the operator does, what the UI reports, and what each
failure means.

## Flow at a glance

```mermaid
flowchart TD
  POOL["shared pool: nodes plus rule groups"] --> RAIL["compose rail: 共享节点 / 共享规则 / 规则集"]
  TPL["template: builtin EMPTY_TEMPLATE or imported JSON"] --> COMPOSE
  RAIL -->|"drop on a group card"| DRAFT["draft: node registry plus groups"]
  DRAFT --> COMPOSE["composeSubscribeConfig with ruleBase fallback"]
  COMPOSE -->|"no rule_set prefix and no ruleBase"| REFUSE["compose refused, reason shown in subErr"]
  COMPOSE --> PREVIEW["preview: graph or Monaco JSON"]
  PREVIEW --> CHECK["validateSubscribeConfig"]
  CHECK -->|"errors"| BANNER["red fatal banner, advisory only"]
  PREVIEW --> SAVE["saveSubscription pre-checks: name, JSON parse, outbounds array"]
  SAVE --> POST["POST /subscribe/save"]
  POST -->|"400 bad name or config"| E400["subErr shows server message"]
  POST -->|"409 exists and overwrite false"| E409["subErr shows 订阅已存在"]
  POST -->|"502 write failed"| E502["subErr shows 写入失败"]
  POST -->|"200 ok name size url"| FILE["NAS subscribe dir: name.json"]
  FILE --> PUBLIC["public read: NAS site, :9099, :9098"]
```

Caption: the compose-and-publish path from pool to public URL, including the three
places where the flow stops.

## Entry point and the compose rail

The flow starts on the console's `⇄ 共享编辑` tab, third section
(`section() === 'subscribe'`). Switching into it lazily loads the subscription list and
the rule-set bucket list, and — when the canvas has no groups yet — seeds groups from the
current template (`applyTemplateGroups(true)`), so the panel never opens on a blank
canvas.

The left rail has three drag sources:

| Rail section | Source | Drop target |
|---|---|---|
| 共享节点 | `poolNodes()` filtered to `kind === 'outbound'` | a group card (or `＋` / 全部加入 into the active group) |
| 共享规则 | `pool.rules()` — `{group, refs}` | canvas (creates or merges a group) or a group card (merges `refs`) |
| 规则集 | `GET /rule-set/index` buckets | a group card (adds one `rule_set` tag to that group) |

`endpoint`-kind pool entries (masque-client and friends) cannot become client outbounds,
so they are excluded from the rail and only counted in a hint (`subSkippedEndpoints`).
The panel reports "`N` 个 endpoint 不能当出站，未列出" instead of silently dropping them.

Drop semantics are enforced by the model, not the template:

- A **node** or a **bucket** dropped on the canvas background is refused with an
  explanatory error ("节点 … 请拖到某个分组卡上" / "规则集 … 请拖到某个分组卡上"), because
  nodes exist only as group exits.
- A **rule group** dropped on the canvas calls `addRule`: it creates a `selector` group
  named after the pool group with those `refs`, or merges `refs` into an existing group
  of the same tag. Dropping the same rule on a group card merges into that group instead.
- A **node** dropped on a group card goes through `addNodeToGroup`: the node definition is
  registered once in `draft.nodes` (a shared registry keyed by tag) and its tag is added
  to that group's members, so one node can be an exit of several groups while being
  written into the config only once.
- Adding a node from the rail (`＋` or 共享节点's 全部加入) requires an **active group** —
  clicking a group card's title selects it (`subActiveGroup`); without one the panel tells
  the operator to pick a group first. 共享规则's 全部加入 needs no active group: it applies
  every pool rule with `addRule`, creating or merging groups as it goes.
- `removeMember` / `removeGroup` prune node definitions that no group references any more
  (`pruneUnusedNodes`), which keeps the draft registry in step with "nodes exist only
  through groups".

The draft is `{nodes, groups}` (`ComposeDraft`): `nodes` is the registry, `groups` carry
`type` (`selector`/`urltest`), `members` and `ruleSets`. Group and node tag spaces are
kept disjoint (`addGroup`, `addRule`, `addNodeToGroup` all refuse a collision).

## Template handling

`subTemplate` holds the template text; it is seeded from `localStorage`
(`sbm-subscribe-template`) so a pasted template survives a reload. An empty string means
"use the built-in template" — `subTemplateObj()` returns a clone of `EMPTY_TEMPLATE`
(TUN + mixed inbound, local DNS, `🚀 节点选择` → `DIRECT`, `DIRECT`, `REJECT`, sniff /
hijack-dns / `ip_is_private` rules, `experimental.cache_file`).

Three ways to change the template, all funneling into `onSubTemplateInput`:

1. **Paste** into the collapsible template box — the text is persisted to
   `localStorage` and `applyTemplateGroups(true)` runs immediately.
2. **导入 JSON** — reads the file, validates it with `templateFromJson` (must be a JSON
   object with a non-empty `outbounds` array), then asks whether to clear the canvas:
   *清空并导入* resets the draft and keeps only the new template's groups, *不清空，只补分组*
   keeps existing groups and their edits. A toast reports how many groups were added.
3. **设为模板** (on an existing subscription row, or 设为模板 on the preview) — an
   existing config or the current preview becomes the template text, which is then
   merged into the canvas.

`applyTemplateGroups` is the merge step (`mergeTemplateGroups`): for every
`selector`/`urltest` outbound in the template it adds a group the canvas does not already
have, and for each member that matches a pool node it registers that node definition.
Groups already on the canvas are **not** overwritten — the operator's edits win. Members
that match nothing are kept in the member list on purpose (see below). The 按模板补分组
button runs the same merge on demand and is enabled only when a custom template is loaded.

`＋ 新建` (`newSubscription`) is the reset: it clears `subEditing`, the name, the saved
URL, errors and warnings, clears the template text **and** the `localStorage` key, resets
the draft to `emptyDraft()`, switches the preview back to graph view, then seeds the
builtin template's groups and recomposes. The effect is "builtin default template + empty
canvas, ready for a new name".

> Side effect worth knowing: loading an existing subscription for editing also overwrites
> the persisted template with that subscription's config, so the next `＋ 新建` starts from
> the last edited subscription unless the template is reset.

## Compose and the validation gate

Every draft mutation ends in `refreshSubPreview()`:

1. Resolve the template (builtin clone or parsed text). A parse failure clears the
   preview, warnings and errors and leaves the operator's error message from the import
   path.
2. Call `composeSubscribeConfig(template, draft, subRuleBase() || undefined)`.
3. On success write `JSON.stringify(config, null, 2)` into the Monaco buffer
   (`subJson`/`subPreview`) — this text is the final artifact that gets saved — then run
   `validateSubscribeConfig(config)` and put its `errors` in `subErrors`, appending its
   `warnings` to `subWarnings`.

`subRuleBase` is the `ruleBase` field of `GET /subscribe/list` (the rule-set public
prefix from the storage config). It is the fallback prefix for templates that carry no
remote `rule_set` definitions of their own — the builtin `EMPTY_TEMPLATE` is exactly such
a template. Without it (for example before the list call has returned) composing a
prefix-less template that references buckets **fails** with a reason instead of emitting
definitions whose URLs would 404; the failure surfaces as "组合失败：检查模板与分组" from
重新生成.

`validateSubscribeConfig` is the "can generate ≠ can start" gate. It reports fatal
`errors` for a referenced-but-undefined `rule_set`, a `dns.servers[].detour` /
`dns.rules[].server` / `dns.final` pointing at a non-existent tag, a `route.final` or
`route.rules[].outbound` (nested `rules` included) pointing at a non-existent outbound,
and a group member that is not an outbound. The panel renders these in a red banner
"✗ 生成结果有 N 处会导致客户端启动失败（保存前请先修）" directly above the save buttons.

**The banner is advisory.** `saveSubscription` checks only the name, that the Monaco text
parses as JSON, and that `outbounds` is an array; it never consults `subErrors`. The
server repeats the name and `outbounds` checks independently. The gate exists to catch
broken configs before they reach a client, not to make saving impossible.

## Saving

`saveSubscription(overwrite)` runs the client-side pre-checks in this order and stops at
the first failure:

1. **Name** — `validateSubscribeName` (client): `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$` and not
   a rule-bucket name (`rs-*` / `bard-domains`, case-insensitive). The client check does
   **not** know about the server's `manifest` reservation, so that name passes here and is
   rejected by the server with 400.
2. **JSON** — `JSON.parse(subJson() || '{}')`; a parse error becomes
   "JSON 不合法：…".
3. **Shape** — the parsed value must be an object with an `outbounds` array, else
   "配置缺少 outbounds：先拖节点/分组或生成预览".

Then it posts `{name, config, overwrite}` to `POST /subscribe/save`.

### The overwrite flag

`subSaveOverwrite(overwrite)` returns `overwrite || (subEditing() && subEditing() === name)`.
The UI wires this to two buttons:

- the primary button passes `true` only when the name still equals the subscription being
  edited (it reads 保存修改（覆盖） in that state, 保存为订阅 otherwise);
- a second 覆盖同名 button always passes `true` and is hidden while the primary already
  overwrites.

Consequence: editing a subscription and changing the name field turns the primary button
into a *create*, which will 409 if that name already exists — press 覆盖同名 to overwrite
it instead. Saving while in edit mode keeps `subEditing` set to the returned name, so
subsequent saves keep overwriting the same file.

### Server-side failure semantics

`handleSubscribeSave` (auth: `bucketWriteAuth` — page origin, `X-Vault-Key` or router
secret; body decoded with the 16 MB `decodeJSONLimited` cap) validates in this order:

| Condition | Status | Message |
|---|---|---|
| malformed or oversized body | 400 | `bad body: …` |
| name fails the whitelist | 400 | `订阅名不合法：…（3-64 位，以字母或数字开头，只能含字母/数字/_/-）` |
| name collides with a rule bucket (`bucketRe`, case-insensitive) | 400 | `订阅名不能与规则桶重名：…` |
| name is `manifest` (case-insensitive) | 400 | `订阅名与存储里的系统文件重名：…` |
| config is missing, empty, not an object, or has no non-empty `outbounds` array | 400 | `配置缺少 outbounds` (or `配置必须是 JSON 对象：…` / `配置不是合法 JSON：…`) |
| file exists and `overwrite` is false | 409 | `订阅已存在：<name>` |
| `ShareFS.WriteFile` fails | 502 | `写入失败：…` |

Name and config are validated **before** the existence probe, so a bad config on an
existing name returns 400, not 409. The existence probe is a `Stat` before `WriteFile`,
not an exclusive create — two concurrent saves can still race, the loser silently
overwriting.

Success returns `{ok, name, size, url}` where `url = subscribeBase() + <name>.json`. The
console stores that URL (`subUrl`), sets `subEditing`, toasts 已创建 / 已覆盖, and reloads
the list.

**Stored bytes.** `normalizeSubscribeConfig` accepts the config as an object, as a JSON
string wrapping one, or as a Go value; it requires a JSON object with a non-empty
`outbounds` array and re-emits it with two-space indent and a trailing newline.
`json.Indent` only re-indents, so key order, number spelling (`1e3`) and escapes are
preserved exactly — the same convention as rule buckets and router config write-back.

## Editing an existing subscription

The 编辑 button on a list row runs `loadSubscriptionForEdit`:

1. Read the file back through the public read route (`GET /subscribe/<name>.json` — the
   same path a client uses, so no extra server API is needed).
2. Reject the content with "「name」内容不是合法配置（缺 outbounds）" if it is not an object
   with an `outbounds` array.
3. `draftFromConfig(cfg, {poolNodeTags: subPoolNodeTags()})` — invert the config into a
   draft: `selector`/`urltest` outbounds become groups, their `outbounds` list becomes
   members, refs on `route.rules` whose `outbound` is the group become the group's
   `ruleSets`; other non-`direct`/`block`/`dns` outbounds become nodes only when a group
   references them.
4. `applyPoolToDraft(draft, poolNodes())` — replace each draft node's payload with the
   pool's current one by tag.
5. Use the config itself as the template (route / dns / inbounds / non-`rule_set` rules
   are carried over verbatim), set `subEditing` and `subName` to the subscription name,
   select the first group, switch to graph view, and recompose.

### Why node definitions are re-read from the pool

A subscription file is a **snapshot**: its node definitions are whatever the pool held at
save time, and the file is the only place those bytes live. If editing reused the file's
own definitions, the sequence "edit a node in the pool → open the subscription → save"
would write the stale copy back over the newer pool value, silently reverting the pool
edit for that subscription. So the pool is treated as the single source for node
payloads: `draftFromConfig` refuses to turn a pool-absent node into a draft node
(`poolNodeTags`), and `applyPoolToDraft` overwrites every remaining draft node with the
pool's version (same tag, pool payload wins), returning how many were refreshed and which
tags the pool no longer has.

### What the UI reports for nodes missing from the pool

A member whose tag the pool does not know is **kept in the group's member list** but not
registered as a node definition, which makes the gap visible everywhere instead of
quietly usable:

- **Toast on load** — `已载入订阅「name」，节点定义已按共享池刷新 N 个；池里没有：a、b，改完点「保存修改」覆盖它`
  (the two clauses appear only when they are non-empty).
- **Canvas chips** — the member chip renders red (`.miss`) with the tooltip
  "节点 `X` 不在共享节点池里（红色）：从左侧拖一个共享节点替换".
- **Canvas header bar** — `subMissingNodes` counts them and shows `缺节点 N`; the bar's
  hint says red means "in the template, not in the pool / storage".
- **Preview graph** — `buildSubscribeGraph` / `SubscribeGraph` draws a red tile badged
  `缺` for the member, with the tooltip "…但共享节点池里没有这个节点（红色）"; nested group
  members render as `组` and template builtins (DIRECT / REJECT / dns) as `内`, so neither
  is mistaken for a missing node.
- **Warnings** — `draftFromConfig` pushes "节点 `X` 不在共享节点池里，画布上标红：请从左侧拖一个共享节点替代它"
  into `subWarnings` (rendered as ⚠ lines under the preview).
- **At compose time** — an unresolved member is dropped from the group's `outbounds` and
  reported as "分组 `G` 的成员 `X` 没有对应节点/分组，已从 outbounds 移除（画布上是红色的）",
  so a saved config never contains a dangling member even if the operator ignores the red
  marks.

`subMissingBuckets` applies the same idea to rule sets: a group `rule_set` tag that has no
bucket in `GET /rule-set/index` is red on the canvas and in the graph, except `local`
definitions taken from the template, which need no storage file.

## Listing and deleting

`GET /subscribe/list` (auth: `bucketWriteAuth`) lazily runs the legacy migration
(`ensureLegacySubscriptionsMigrated`, once per storage description), then lists the
subscribe directory and keeps only `<valid name>.json` files, sorted by name, with
`{name, size, time (RFC3339 UTC), url}` per item. The response also carries `base` (the
subscribe public prefix) and `ruleBase` (the rule-set public prefix) so the console never
has to compose URLs itself. An unreachable storage backend yields 503 with
`存储通道不可用：…`.

The list panel shows name, size, timestamp and public URL per row, with 复制 / 打开 /
编辑 / 设为模板 / 填入名字 / 删除.

`DELETE /subscribe/<name>` (auth: `bucketWriteAuth`) returns 400 for an invalid name, 404
`订阅不存在：…` when the file is missing, 502 `删除失败：…` when the removal fails, and
`{ok, name}` on success. The console asks for confirmation first, warning that clients
already using the URL will start failing to fetch, and clears `subUrl` if it pointed at
the deleted item.

## The public read path

A client fetches the subscription with no session at all. Three surfaces serve the same
file; only the middle one passes through the Go service's login gate.

| Surface | URL | Auth | Notes |
|---|---|---|---|
| NAS static site | `<SUBSCRIBE_BASE><name>.json`, default `https://router.guaishoudejia.com/subscribe/<name>.json` | none | the NAS serves the subscribe directory directly; `SUBSCRIBE_BASE` is a separate prefix from the rule-set base, and must not be reused to build `.srs` URLs |
| main service `:9099` | `GET`/`HEAD /subscribe/<name>.json` | login-gate exception | `subscribePublicGate` passes GET/HEAD on exactly this path straight to the mux; everything else — including `/subscribe/list`, `/subscribe/save` and `DELETE /subscribe/<name>` — still goes through `loginGate` |
| read-only files port `:9098` (`FILES_LISTEN`) | `GET`/`HEAD /subscribe/<name>.json` | none by construction | `handleFilesSubscribe`; other methods get 405 with `Allow: GET, HEAD`; errors are plain-text 404s that do not leak the underlying error |

```mermaid
flowchart LR
  FILE["NAS subscribe dir name.json"] --> NAS["NAS static site: SUBSCRIBE_BASE plus name.json"]
  FILE --> M["main service :9099 GET or HEAD /subscribe/name.json"]
  FILE --> F[":9098 files port GET or HEAD /subscribe/name.json"]
  M --> GATE["subscribePublicGate: only this path skips loginGate"]
```

Caption: one stored file, three independent read surfaces.

Path handling is strict on both Go surfaces: the remainder after `/subscribe/` must end in
`.json`, and the stem must pass `validSubscribeName`, so multi-segment paths, other
suffixes, rule-bucket names and `manifest` all 404 (`not found`). The name whitelist has
no dots and no slashes, which is what makes directory traversal and directory browsing
impossible without a separate guard. Successful reads set `Access-Control-Allow-Origin: *`
and reuse `writeRuleSetData` for the rest: JSON content type, `Cache-Control: no-store`,
`Last-Modified` from the file mtime, explicit `Content-Length`, and no body for HEAD.

**Security consequence.** Because the read path is anonymous by design, the file name is
the only thing standing between the config (which contains node credentials) and the
internet. That is why the panel's 🎲 随机 generates 16 characters of `[a-z0-9]` and why
guessing-resistant names are the documented expectation — there is no token, expiry or
per-subscription credential.

## Where the logic lives

| Concern | File | Notes |
|---|---|---|
| Draft mutations, compose, inverse, validation | `web/console/src/app/subscribe-compose-model.ts` | pure functions, no Angular |
| Name regex, `EMPTY_TEMPLATE`, template parsing | `web/console/src/app/shared-subscribe-model.ts` | the panel imports only `EMPTY_TEMPLATE`, `randomSubscribeName`, `templateFromJson`, `validateSubscribeName`; `buildSubscribeConfig` in the same file is exercised only by `test/ops/subscribe.mjs`, not by the panel |
| Panel state, drag/drop, save/edit | `web/console/src/app/shared-panel.ts` | `section() === 'subscribe'` |
| Vertical three-layer preview graph | `web/console/src/app/subscribe-graph-model.ts`, `subscribe-graph.ts` | rules/buckets above, group exits below, missing tiles in red |
| HTTP client | `web/console/src/app/subscribe.service.ts` | same-origin, no vault header needed |
| Naming, normalization, storage, public read | `service/subscribe.go` | see the failure table above |
| Subscribe directory derivation | `service/sharecfg.go` | `subscribeShareConfig` / `currentSubscribeFS` |
| `:9098` read-only listener | `service/files_server.go` | `handleFilesSubscribe` |

## Focused tests

- `service/subscribe_test.go` — `TestValidSubscribeName` (whitelist plus rule-bucket and
  `manifest` refusals, case-insensitive), `TestNormalizeSubscribeConfigObject/String/Rejects`
  (object, JSON-string and map inputs; missing/empty/non-array `outbounds`; the
  `配置缺少 outbounds` message), `TestSubscribeBase` (prefix normalization),
  `TestListSubscribeFiles` (filters rule buckets, non-`.json`, bad names and directories;
  sorts by name), `TestMigrateLegacySubscriptions*`.
- `service/sharecfg_test.go` — `TestSubscribeShareConfigSibling` / `...Overrides`,
  `TestSiblingPath`, `TestDefaultSubscribeBaseNotRuleSet`.
- `web/console/test/ops/subscribe-compose.mjs` — drag-in and de-duplication, node-in-group
  registry behaviour, compose output, `rule_set` retention (including the `dns`-referenced
  case), `validateSubscribeConfig` findings, `draftFromConfig` round trip,
  `mergeTemplateGroups`, and the pool-refresh behaviour of editing.
- `web/console/test/ops/subscribe.mjs` — `SUB_NAME_RE`, `validateSubscribeName`,
  `randomSubscribeName`, `templateFromJson`, and the legacy `buildSubscribeConfig`.
- Run them with `cd service && go test ./...` and `cd web/console && npm run test:ops`
  (the ops runner bundles `subscribe-compose-model.ts` and `subscribe-graph-model.ts`
  before executing the `.mjs` cases).

## Related pages

- [Shared Pools & Subscription Model](../concepts/shared-pools-and-subscriptions.md) — the pool, the naming/storage model, the compose invariants and the `validateSubscribeConfig` contract.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — how the sibling subscribe directory is reached over SMB/SFTP/local and how the hot-swappable storage config rebuilds the handle.
- [Auth & CORS](../concepts/auth-and-cors.md) — `bucketWriteAuth`, `loginGate` and the login-gate exception this flow relies on.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the sibling directory and the bucket whitelist that subscriptions must not collide with.
- [Console Data Flow](console-data-flow.md) — how the shared panel's other sections sync the pool and apply rule changes to routers.
