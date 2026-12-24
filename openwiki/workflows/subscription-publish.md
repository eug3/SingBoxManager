---
type: workflow
title: Subscription Composition & Publishing
description: The full client-subscription chain — picking shared-pool nodes and rule buckets onto the draft canvas, composing a sing-box client config over a template with its composition invariants, the advisory pre-save validation gate that separates "composes" from "starts", POST /subscribe/save into the derived subscribe directory, and public read-only serving on the main listener and the :9098 file listener.
tags: [subscribe, sing-box, composition, validation, storage, public-url, workflow]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-cb0d0751c3d354edf012528c
    resource: repo://docs/plan-subscribe.md
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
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
  - id: openwiki-source-7a10121223a3778818a3b8cc
    resource: repo://web/console/src/app/subscribe.service.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
  - id: openwiki-source-61cf31c0cb7d3f217f0bff09
    resource: repo://web/console/test/ops/subscribe.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Subscription Composition & Publishing

The console's **③ 订阅制作** tab turns material that already lives in the admin
service — shared-pool nodes, shared rule groups, and rule buckets on the NAS —
into a complete sing-box *client* configuration, saves it under a chosen (usually
random) name as `<name>.json`, and hands out a public read-only URL that phones
and routers attach to as a remote subscription. The upload target is a NAS
directory **sibling** to the rule-bucket directory, never the bucket directory
itself, and the read path is the one path in the whole service that is exempt
from the login gate.

Related background: node identity and endpoint kinds live in
[Shared Node Pool](../concepts/shared-node-pool.md), bucket naming/semantics in
[Rule Set Buckets](../concepts/rule-set-buckets.md), the storage abstraction and
directory derivation in [Storage & ShareFS](../concepts/storage-sharefs.md), and
the auth/CORS model in [Auth & CORS](../concepts/auth-and-cors.md).

Two layers have to be kept apart when reading this page: the **composition and
validation models are pure client-side functions** (no Angular, no storage), so
the resulting bytes are exactly what the user sees in the JSON view; the
**server only checks the name and that `outbounds` is a non-empty array**. It
never parses references, never compiles, and never starts the config.

## Save-and-serve sequence

```mermaid
sequenceDiagram
    participant UI as Console shared-panel
    participant CM as compose plus validate models
    participant API as subscribe.go on main listener
    participant ST as subscribe dir on ShareFS
    participant PUB as public read routes
    participant CL as sing-box client
    CM->>UI: composeSubscribeConfig then validateSubscribeConfig
    UI->>API: POST /subscribe/save with name config overwrite
    API->>API: bucketWriteAuth then validSubscribeName
    API->>API: normalizeSubscribeConfig requires outbounds
    API->>ST: Stat for 409 then WriteFile name.json
    API-->>UI: ok name size url
    UI->>API: GET /subscribe/list
    API->>ST: ensureLegacySubscriptionsMigrated then List
    API-->>UI: base ruleBase items
    CL->>PUB: GET /subscribe/name.json
    PUB->>ST: ReadFile name.json
    PUB-->>CL: 200 JSON with CORS star and no-store
```

*Composition and validation happen before the request; the server's own gates are the name whitelist and the presence of `outbounds`; clients later pull the same file anonymously from either listener.*

## 1. Inputs: pool nodes, rule groups, buckets, template

The left rail of the tab is built from three live sources:

- **Shared node pool** — only entries with `kind === 'outbound'` are drag
  sources (`subLeftNodes`); `endpoint` entries (for example a `masque-client`
  that lives in the router's `endpoints` array) cannot become outbounds and are
  counted into a caption, "N 个 endpoint 不能当出站，未列出".
- **Shared rule pool** — each `{group, refs}` entry becomes a canvas group with
  its `rule_set` refs; dragging it onto an existing same-named group merges the
  refs instead of duplicating the group.
- **Rule buckets** — the live `GET /rule-set/index` listing, so a single bucket
  can be dragged onto a group card (`addRuleSet`).

The **template** is the base document everything else is layered onto. When
nothing is pasted, the built-in `EMPTY_TEMPLATE` is used: TUN inbound with
`auto_route`/`strict_route` and private-range `route_exclude_address`, a `mixed`
127.0.0.1:7890 inbound, two UDP DNS servers plus `final`, a
`🚀 节点选择` selector defaulting to `DIRECT`, `DIRECT`/`REJECT` outbounds,
sniff / `hijack-dns` / `ip_is_private → DIRECT` route rules, and
`experimental.cache_file`. A user template is supplied by paste, by JSON import
(`templateFromJson`), by "use this saved subscription as template", or by "use
the current preview as template"; its text is persisted in `localStorage` under
`sbm-subscribe-template`, so it survives reloads.

> `docs/plan-subscribe.md` is the original design note and predates the canvas
> model: it describes `buildSubscribeConfig` as the generator and a much smaller
> built-in template. The implementation in
> `web/console/src/app/subscribe-compose-model.ts` is authoritative for the
> current ③ tab.

## 2. Draft canvas model

`subscribe-compose-model.ts` is the pure draft logic. A `ComposeDraft` is just
`nodes[]` (leaf outbounds keyed by tag) plus `groups[]` (tag, `selector` or
`urltest`, `members[]`, `ruleSets[]`):

- A node tag is unique in the draft and may not collide with a group tag; a
  group may not contain itself; a member must already exist as a draft node or
  as another group. Violations are rejected with a reason rather than repaired.
- Node *definitions* are stored once in the draft registry and may be referenced
  by several groups; the composed config still emits the outbound once.
- A node only exists while some group references it: `removeMember` and
  `removeGroup` prune definitions that no group points at, and composition emits
  only referenced nodes, so stale nodes cannot leak into the config.
- `mergeTemplateGroups` adds only groups the draft does not already have (an
  existing same-named group keeps the user's edits), turns members that match
  pool tags into real node definitions, and leaves unmatched members in place so
  the canvas can render them as missing.

`subscribe-graph-model.ts` drives the vertical three-layer preview (rule groups
→ buckets, then pool nodes): without a composed config it simply mirrors the
pool and the draft members; with one it overlays `inConfig` flags and draws only
the group→node links that actually survived composition.

## 3. Composition invariants (`composeSubscribeConfig`)

`composeSubscribeConfig(template, draft, fallbackBase?)` is the function the tab
calls on every edit. Its invariants, in order:

1. **The template is deep-copied** (JSON round trip) and never mutated, so
   re-composing after a canvas change always starts from the pristine base.
2. **Template real nodes and groups are replaced.** The emitted `outbounds` are:
   draft nodes referenced by a group, then draft groups, then the template's
   built-in outbounds (`direct` / `block` / `dns`) that were not already emitted
   — so a pool `DIRECT` and the template's own `DIRECT` never both appear.
3. **Group members are filtered to tags that exist** (draft nodes, other groups,
   template built-ins). Unknown members are dropped with a warning instead of
   being written, because a dangling member tag is a startup failure on the
   client. `selector`/`urltest` type and member order are preserved.
4. **`route.rules` is rebuilt.** Template rules that carry a `rule_set` are
   dropped (groups own rule-set routing); rules without `rule_set` survive when
   their `outbound` still exists or when they are pure actions (`sniff`,
   `hijack-dns`); each group with rule sets contributes
   `{rule_set: [...], outbound: <group>}`. `route.final` is kept if its tag
   still exists, otherwise it falls back to the first group, then `DIRECT`.
5. **`rule_set` definitions are kept exactly when referenced.** The referenced
   set is the union of group `ruleSets` and everything `collectRuleSetRefs`
   finds under a `rule_set` key in the template's `dns` section. Missing
   definitions are added and definitions outside the referenced set are pruned.
   Both directions matter on the client: a referenced-but-undefined tag fails
   with `rule-set not found` at startup (the real-world regression was a template
   `dns.rules` entry for `geosite-cn` being pruned), and sing-box pre-downloads
   every declared definition even when unused, so a stale URL is a fatal 404.

### The rule-set URL prefix invariant

Definitions that must be synthesized get their URL prefix from
`inferRuleSetPrefix` (the most common `https://…/` prefix among the template's
existing remote definitions). When the template has no remote definitions at all
— true of the built-in `EMPTY_TEMPLATE` — the console passes
`fallbackBase = ruleBase`, and each bucket becomes
`{type: "remote", tag, format: "binary", url: ruleBase + tag + ".srs", update_interval: "1m"}`.
With neither an inferable prefix nor a fallback base, composition **fails** and
returns `ok: false` with a reason instead of writing broken definitions.

`ruleBase` is the **rule-bucket public prefix** (`ShareConfig.PublicBase`), which
`GET /subscribe/list` returns next to the subscribe prefix `base`. The two must
not be crossed: the synthesized URLs point at `.srs` files that only exist under
the bucket public base, so using the subscribe prefix would make every client
404 while initializing rule-sets. The console therefore stores them in two
separate signals (`subBase` / `subRuleBase`) and only ever hands `subRuleBase`
to composition.

## 4. The pool→config function (`buildSubscribeConfig`)

`shared-subscribe-model.ts` keeps the earlier, draft-less composition path and
the shared helpers the panel imports (`SUB_NAME_RE`, `RULE_BUCKET_RE`,
`randomSubscribeName`, `validateSubscribeName`, `templateFromJson`,
`EMPTY_TEMPLATE`). `buildSubscribeConfig(template, nodes, opts?)` validates the
template (object, non-empty `outbounds`), deep-copies it, drops every "real node"
outbound while keeping `selector` / `urltest` / `direct` / `block` / `dns`,
appends the selected pool nodes cloned with **tag collisions suffixed `-2`,
`-3`…** (`uniqueTag`, with an optional `tagSuffix`), returns the final tags as
`nodeTags`, then remaps every group's members through the old→new tag map while
leaving references to tags that were *kept* from the template alone (so a pool
node named `DIRECT` cannot hijack the group's built-in `DIRECT`). Members are
deduplicated in order, filtered to tags that exist, and a group left empty falls
back to `DIRECT` with a warning; `route.rules` outbounds that no longer exist
produce one warning listing at most five tags. An empty node selection still
returns a usable config with a warning.

The live tab does not call it — it composes through `composeSubscribeConfig`
over the draft, where a duplicate tag is **rejected at add time** instead of
being renamed. The function stays exported and is what
`web/console/test/ops/subscribe.mjs` exercises.

## 5. The validation gate: "composes" ≠ "starts"

`validateSubscribeConfig(config)` runs on every preview refresh, right after
composition. It separates what composes cleanly from what sing-box would refuse
at startup, and returns `errors` (fatal at startup) plus `warnings`:

| Check | Failure message class |
|---|---|
| Any `rule_set` reference in `route.rules` or `dns` without a definition | "rule-set not found" at route or DNS init |
| `dns.servers[].detour` naming a non-existent outbound | broken DNS detour |
| `dns.rules[].server` / `dns.final` naming a non-existent DNS server tag | broken DNS server reference |
| `route.final` or any `route.rules[].outbound` (including nested `rules`) naming a non-existent outbound | rule silently unroutable / fatal |
| A group member tag absent from `outbounds` | fatal outbound reference |

The only warning it emits is "the template declares no rule_set definitions at
all". Errors are rendered as a red block above the preview — "生成结果有 N 处会
导致客户端启动失败（保存前请先修）" — and warnings are appended to the compose
warnings list. The canvas pre-flags two more classes before composition even
runs: members with no matching node/group/built-in outbound
(`subMissingNodes`), and group rule sets with no corresponding bucket in the
storage listing (`subMissingBuckets`, skipped for `local` definitions the
template declares itself).

**This gate is advisory.** `saveSubscription` re-checks only the name, that the
JSON view parses, and that `outbounds` is an array; the server checks only the
name whitelist and a non-empty `outbounds` array. Unlike `/publish`, nothing on
the server side compiles or smoke-starts the client config (see
[Publish Rule Bucket Flow](publish-rule-bucket.md) for the channel that does
run sing-box locally). A config with dangling references can therefore be saved
and served, and the client discovers it by failing to start.

## 6. Naming rules and reserved names

The name is simultaneously the stored file stem (`<name>.json`), the URL
segment, and the only access control on the public read path.

- **Shape**: `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$` — 3 to 64 characters, first
  character alphanumeric, then alphanumerics, `_` and `-`. The regex exists
  twice with identical text: `SUB_NAME_RE` in the console and `subscribeNameRe`
  on the server. Pure file name, so no `/`, no `.`, no subdirectories.
- **Reserved against rule buckets**: names matching `^(rs-[a-z0-9-]+|bard-domains)$`
  are rejected case-insensitively on both sides (the server derives its pattern
  from `bucketRe`), because a same-named subscribe file would collide with a rule
  source the router is pulling.
- **Reserved storage system files**: the server additionally rejects `manifest`
  (case-insensitive) via `subscribeReservedNames`. The panel's
  `validateSubscribeName` does *not* know this list, so `manifest` passes the
  client pre-check and surfaces as a 400 from the save call.
- **Random names**: `randomSubscribeName(len = 16)` draws from `[a-z0-9]`
  (length clamped to 3–64). Because the public URL has no authentication, the
  name is the only secret; the docs recommend a long random name over a guessable
  word.
- **Listing filters**: `listSubscribeFiles` only surfaces files whose stem passes
  `validSubscribeName`, so bucket files and `manifest.json` can never appear in
  the subscription list even if physically present in the subscribe directory;
  symmetrically, `/rule-set/index` only matches `rsFileRe` on the bucket store.

## 7. Where the file lands

`subscribeShareConfig` clones the active share config and rewrites the **last
path segment** to the subscribe subdirectory (`siblingPath`), keeping the mode,
credentials and connection parameters identical:

| Mode | Bucket directory | Subscribe directory |
|---|---|---|
| `smb` | `WebEdit/rule-set` | `WebEdit/subscribe` |
| `sftp` | `/volume1/WebEdit/rule-set` | `/volume1/WebEdit/subscribe` |
| `local` | `/usr/local/share/vault-edit/rule-set` | `/usr/local/share/vault-edit/subscribe` |

`SUBSCRIBE_SUBDIR` renames the last segment (default `subscribe`) and
`SUBSCRIBE_STORE_PATH` overrides the whole path, interpreted per mode. Both are
read from the **process environment**, not from the persisted `ShareConfig`, so
the console's storage settings page cannot change them — while mode, paths and
credentials are hot-reconfigurable. `currentSubscribeFS()` caches the derived
backend keyed by its description and calls `EnsureDir()` on (re)build, so the
subscribe directory is created on first use; `applyShareConfig` drops that cache
whenever storage is rewired, so subscriptions follow a hot storage switch.

Bytes are normalized by `normalizeSubscribeConfig`: `config` may be an object or
a JSON-encoded string; numbers and escapes are preserved verbatim (the handler
decodes into `json.RawMessage`), output is the same document re-indented with
two spaces plus a trailing newline — the same formatting convention as
`/publish` and `/router/apply`.

## 8. Legacy files and lazy migration

Subscriptions used to live in the bucket directory itself. Before every
listing, `ensureLegacySubscriptionsMigrated` runs `migrateLegacySubscriptions`
(guarded by a mutex and memoized on the current share-config description, so a
failed run is retried and a storage rewire re-arms it):

- Only `.json` entries in the bucket directory are considered; the stem must
  pass `validSubscribeName`, which automatically excludes `rs-*`,
  `bard-domains`, `manifest` and junk names (counted as `skipped`).
- If the subscribe directory already has the same file name, the **new copy
  wins**: the stale bucket-directory copy is deleted and counted as moved, never
  overwritten in the other direction.
- Otherwise the file is read, must contain an `outbounds` array (so non-config
  JSON such as a rule document is left alone), written to the subscribe
  directory, and then removed from the bucket directory.
- It is idempotent: a second pass moves nothing.

## 9. HTTP surface

| Method and path | Auth | Behaviour |
|---|---|---|
| `GET /subscribe/list` | `bucketWriteAuth` | Runs the lazy migration, then lists `<name>.json` entries sorted by name; returns `{ok, base, ruleBase, items:[{name,size,time,url}]}` |
| `POST /subscribe/save` | `bucketWriteAuth` | `{name, config, overwrite}`; 400 for a bad name or bad/missing `outbounds`, 409 when the file exists and `overwrite` is false, 502 on storage write failure; returns `{ok, name, size, url}` |
| `DELETE /subscribe/<name>` | `bucketWriteAuth` | Bare name (no `.json`); 400 invalid, 404 absent, 502 on failure |
| `GET`/`HEAD /subscribe/<name>.json` | **public** (login-gate exemption, `Access-Control-Allow-Origin: *`) | Exact `<valid name>.json` only, otherwise 404 |
| `GET`/`HEAD /subscribe/<name>.json` on the file listener | **public**, CORS `*` | Same file and bytes, plain-text 404s, `GET`/`HEAD` only |

`bucketWriteAuth` accepts the console's same-origin request or a key, the same
rule bucket writes use. On the main listener the entire mux is wrapped in
`subscribePublicGate(loginGate(mux))`: **only** `GET`/`HEAD` on a path that is
exactly `/subscribe/<valid name>.json` skips the login gate; `list`, `save` and
`delete` stay behind it.

Both read routes go through `currentSubscribeFS()` and `writeRuleSetData`, so
they emit byte-identical responses: `Content-Type: application/json; charset=utf-8`,
`Cache-Control: no-store`, `Last-Modified` when the store reports a mtime,
explicit `Content-Length`, and no body for `HEAD`. The separate file listener
(default `:9098`, `filesListen` in the storage config, hot restarted on save)
mounts only `/rule-set/`, `/subscribe/` and `/health` — never the console or the
router/publish endpoints — and returns plain-text errors so internal details are
not leaked.

The default `SUBSCRIBE_BASE` points at the NAS static site's subscribe directory,
which serves the same files without the service in the path; the service's own
routes are the alternate entry point. The prefix is normalized to always end in
`/`, and the returned URL is `<base><name>.json` — for example
`https://rules.example.com/subscribe/abc123def456ghi7.json`. Rule-set URLs inside
the config, by contrast, use `ruleBase`, for example
`https://rules.example.com/rule-set/rs-cn.srs`.

## 10. Editing an existing subscription

`loadSubscriptionForEdit` fetches the file through the public route
(`GET /subscribe/<name>.json`), then takes that config as the new template (so
`log`, `inbounds`, `dns`, `experimental` and non-rule_set route rules survive
verbatim) and reverse-maps it into a draft with `draftFromConfig`: selector and
urltest outbounds become groups, their `outbounds` become members, and
`route.rules` entries (including nested logical `rules`, to a bounded depth)
that target a group supply that group's `ruleSets`. Node definitions are only created for
outbounds referenced by some group; `direct`/`block`/`dns` and orphan outbounds
are ignored with a warning.

Because the saved file holds a *snapshot* of node definitions,
`applyPoolToDraft` then refreshes every draft node from the current shared pool —
so "change the pool, reopen the subscription, save" writes the new node
definitions instead of resurrecting old ones — and drops pool-unknown tags from
the draft node registry so they stay in the member list, render as missing, and
are excluded from composition. While a name is being edited the primary button
becomes an overwrite, and `subSaveOverwrite` forces `overwrite: true` when the
edited name is unchanged. The JSON view is authoritative for saving: the request
body is `JSON.parse(subJson())`, not a re-serialization of the composed object.

## 11. Tests that pin this behaviour

- `service/subscribe_test.go` — name whitelist (valid, too short, `.json`
  suffix, path separators, non-ASCII), reserved bucket names case-insensitively,
  the `manifest` reservation, config normalization from object / JSON string /
  map plus every rejection case, `SUBSCRIBE_BASE` normalization, list filtering
  and ordering on a temp local store, and both migration cases (legacy move,
  new-wins, non-config skip, idempotence).
- `service/sharecfg_test.go` — the sibling-path derivation for all three
  backends, `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides, `siblingPath`
  edge cases, and that the default base no longer points at `/rule-set/`.
- `web/console/test/ops/subscribe.mjs` — name validation, template parsing,
  `buildSubscribeConfig` replacement/suffix/remap/fallback/warning behaviour, the
  built-in template's contents, and the graph model with and without a preview
  config.
- `web/console/test/ops/subscribe-compose.mjs` — draft operations, composition
  (including that `dns.rules` rule sets keep their definitions), the
  no-prefix-without-fallback rejection, `fallbackBase` synthesis, round trips
  through `draftFromConfig`, missing-member handling, pool refresh, and every
  `validateSubscribeConfig` error class.

Run with `cd service && go test ./...` and
`cd web/console && npm run test:ops`.

## 12. Boundaries and failure modes

- **Static snapshot.** A subscription is bytes on disk; changing pool nodes or
  rules means re-composing and re-saving under the same name. Clients pick up the
  new content on their own pull interval.
- **Endpoints are not outbounds.** Pool entries of kind `endpoint` never enter a
  subscription.
- **No authentication on the public URL.** Anyone who knows or guesses the name
  reads the config, including node credentials. Choose long random names.
- **No server-side config validation.** Reference errors are caught only by the
  advisory client-side gate; a saved config with dangling tags fails on the
  client, not at save time.
- **Composition can refuse.** A template with no remote rule_set definitions and
  no `ruleBase` available yields `ok: false`; the preview stays empty and the
  panel reports the composition failure.
- **`manifest` is server-only reserved.** The panel's pre-check accepts it and
  the save call answers 400.
