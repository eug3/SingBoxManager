---
type: workflow
title: Publish Subscription Flow
description: How the console's subscribe composer turns shared-pool nodes plus a client template into a sing-box config, self-checks startability, saves it via POST /subscribe/save into the NAS sibling subscribe directory, and exposes a public read-only URL — plus the edit-existing flow, rule-set retention and base rules, and the endpoint limitation.
tags: [subscribe, workflow, shared-pool, client-config, rule-sets, storage, public-url]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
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
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Publish Subscription Flow

A *subscription* is a complete sing-box **client** config stored as
`<name>.json` in a NAS directory and fetched by phones/desktops as a remote
subscribe URL. It is authored on the console's 「共享编辑」 third tab (③ 订阅制作),
composed purely from the [shared pool](../concepts/shared-pool.md) plus a template,
and published through the [ShareFS](../concepts/storage-sharefs.md) channel. The
write path is authenticated; the read URL is public.

```mermaid
sequenceDiagram
    participant UI as SharedPanel subscribe tab
    participant CP as composeSubscribeConfig
    participant SV as SubscribeService
    participant API as Go service 9099
    participant FS as ShareFS subscribe dir
    participant NAS as NAS static site
    participant CL as client sing-box
    UI->>CP: compose template plus draft
    CP->>CP: keep rule_set refs synth from ruleBase
    CP->>CP: validateSubscribeConfig checks refs
    CP-->>UI: config with errors and warnings
    UI->>SV: save name config overwrite
    SV->>API: POST /subscribe/save
    API->>API: bucketWriteAuth name outbounds check
    API->>FS: write name.json
    API-->>UI: ok and public url
    CL->>NAS: GET public name.json periodically
    NAS-->>CL: client config snapshot
```

*Compose and self-check in the browser, then POST to the Go service which writes
`<name>.json`; clients pull the file from the NAS static site on their own cycle.*
The Go service (`:9099`) and the separate read-only file port (`:9098`) also serve
the same file at `GET|HEAD /subscribe/<name>.json` with CORS `*`, `no-store` and
`Last-Modified`.

## Composition: template plus shared nodes via pure functions

The console composes through `composeSubscribeConfig(template, draft, ruleBase)`
in `subscribe-compose-model.ts`; `shared-panel.ts` imports it (not the older flat
`buildSubscribeConfig` from `shared-subscribe-model.ts`, which is exercised by the
`subscribe.mjs` ops test but is not on the canvas path). The draft is a
`ComposeDraft` of `nodes` (leaf outbounds dragged from the shared pool) and
`groups` (`selector`/`urltest` whose `in` chips are rule_set buckets and whose
members are node/other-group tags). Composition is a pure function: it clones the
template and never mutates it.

- Only nodes referenced by at least one group are emitted; one node shared by two
  groups appears once. Group members are filtered to tags that actually exist
  (draft node, another group, or a built-in `direct`/`block`/`dns` outbound);
  missing members are dropped with a warning so the client does not fail to
  start. Built-in outbounds are de-duplicated by tag against pool nodes.
- Template base sections (`log`, `inbounds`, `dns`, `experimental`, non-rule_set
  route rules) are preserved; the composer takes over outbounds and rule_set
  routing. `route.rule_set` entries and `route.rules` are rebuilt from the draft's
  groups; `route.final` falls back to the first group, then `DIRECT`.
- The template is a full client config cached locally under
  `sbm-subscribe-template`. Empty text uses the built-in `EMPTY_TEMPLATE` in
  `shared-subscribe-model.ts` — a runnable scaffold (TUN inbound with private/
  loopback/CGNAT exclusion, mixed `127.0.0.1:7890`, local DNS, `🚀 节点选择`
  selector, `DIRECT`/`REJECT`, sniff/DNS-hijack/private rules, cache file), not an
  empty shell.

## Rule-set retention rule and the two bases

Rule-set definitions are kept by the union **group refs ∪ non-route refs**:
`collectRuleSetRefs` walks the whole template (notably `dns.rules`) in addition to
the groups' buckets, and definitions outside that union are pruned. This is a
startability invariant, not cosmetic — an unreferenced *remote* definition 404s
at startup, and a referenced-but-missing one fails with
`initialize dns router: rule-set not found: geosite-cn` (a real incident where
pruning only by group refs deleted a `dns.rules`-referenced set).

`/subscribe/list` returns two distinct prefixes: `base` (the subscribe directory)
and `ruleBase` (the rule bucket public prefix, `currentShareCfg().PublicBase`).
Synthesized remote `rule_set` definitions **must use `ruleBase`** to build
`<ruleBase><tag>.srs`; using the subscribe base makes clients 404 on `.srs` pulls.
When the template already has a remote prefix, `ensureRuleSetDefs` infers it from
existing URLs; otherwise `composeSubscribeConfig` synthesizes definitions from
the passed `ruleBase` fallback.

## Startability self-check

`validateSubscribeConfig(cfg)` separates "can be generated" from "can start" and
runs immediately after composition (`refreshSubPreview` in `shared-panel.ts`).
Its `errors` are fatal (shown red below the preview, to be fixed before saving),
`warnings` are non-fatal. It checks:

- any `rule_set` referenced anywhere (`route.rules`, `dns`, nested rules) with no
  matching `route.rule_set` definition;
- `dns.rules[].server` and `dns.final` pointing at an unknown DNS server tag, and
  `dns.servers[].detour` pointing at a missing outbound;
- `route.final` and `route.rules[].outbound` pointing at a missing outbound;
- group members pointing at a missing outbound tag.

Saving does not gate on `subErrors` in the UI, but these are the exact broken
references that make the client fail at startup, so operators should resolve
them first.

## Storage, naming and the public URL

`<name>.json` lands in an independent directory **sibling to the rule bucket
directory** (`WebEdit/rule-set` → `WebEdit/subscribe`, SFTP/local analogous).
`subscribeShareConfig` derives it from the current share config, reusing the
connection parameters; `SUBSCRIBE_SUBDIR` (default `subscribe`) renames it and
`SUBSCRIBE_STORE_PATH` overrides it wholesale. `currentSubscribeFS()` calls
`EnsureDir()` on first use. Keeping subscriptions out of the bucket directory
means the rule-editor bucket list (filter `^(rs-.*|bard-domains)\.(json|srs)$`)
never shows them.

- **Name rules** (enforced server and client side): `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`
  (3–64 chars, alphanumeric start). Reserved names — rule-bucket names
  (`rs-*`/`bard-domains`, case-insensitive) and the storage system file
  `manifest` — cannot be listed or overwritten. `randomSubscribeName(16)` gives
  a lowercase-alphanumeric default.
- **Normalization**: `normalizeSubscribeConfig` accepts a JSON object or a
  JSON-encoded string, requires a non-empty `outbounds` array, and writes
  two-space indent + trailing newline via `json.Indent` — key order and number/
  escape spelling are preserved (same habit as `/publish` and `/router/apply`).
- **Public URL** = `SUBSCRIBE_BASE` (default
  `https://router.guaishoudejia.com/subscribe/`) + `<name>.json`. The directory is
  served directly by the NAS static site (public 200 with ETag/Last-Modified); no
  extra tunnel rule is needed.
- **Legacy migration**: before each listing, `ensureLegacySubscriptionsMigrated`
  runs `migrateLegacySubscriptions` once per share-config descriptor (guarded by
  a mutex). `.json` files in the rule directory whose stem is a valid subscribe
  name and whose content contains an `outbounds` array are moved to the subscribe
  directory (write new, then delete old); buckets, `manifest` and non-config JSON
  are left alone, a same-named file in the new directory wins, and the operation
  is idempotent.

### Security boundary

The read URL is **protected only by the random name — no authentication**. The
login gate wraps the whole main service but `subscribePublicGate` opens exactly
one exception: `GET|HEAD` on `/subscribe/<valid-name>.json` (the client has no
admin session). All other subscribe paths — `/subscribe/list`, `/subscribe/save`,
`DELETE /subscribe/<name>` — stay behind `bucketWriteAuth` (same-origin console
page or a key). Because the config contains node credentials, a guessed name is
readable by anyone: use a 16-char random name, never a guessable short word.

## HTTP surface

| Method | Path | Auth | Behavior |
|---|---|---|---|
| GET | `/subscribe/list` | same-origin or key | `{ok, base, ruleBase, items:[{name,size,time,url}]}`; triggers legacy migration |
| POST | `/subscribe/save` | same-origin or key | `{name, config, overwrite}` → `<name>.json`; 400 bad name/config (missing `outbounds` → "配置缺少 outbounds"), 409 duplicate without `overwrite`, 502 write failure |
| DELETE | `/subscribe/<name>` | same-origin or key | 400 bad name, 404 missing, 502 remove failure |
| GET/HEAD | `/subscribe/<name>.json` | **public** | read-only file; CORS `*`, no-store, Last-Modified; exact path only (extra segment or missing suffix → 404) |

The `:9098` file port mounts the same read-only GET/HEAD route (same
no-store/CORS/Last-Modified headers).

## Editing an existing subscription

Each row in the 已有订阅 list has an "编辑" action backed by
`loadSubscriptionForEdit`:

1. `SubscribeService.content(name)` reads `GET /subscribe/<name>.json` (the public
   read path, same-origin) and the config becomes the template verbatim — route,
   dns, inbounds and non-rule_set rules are preserved; only outbounds and
   rule_set routing are reconstituted.
2. `draftFromConfig` reverses the config into a canvas: `selector`/`urltest`
   outbounds → groups, their `outbounds` → members, `route.rules` `rule_set` →
   group `in` sets (including one level of nested logic rules), and other
   outbounds → node definitions (only those referenced by a group).
3. `applyPoolToDraft` refreshes each node definition from the shared pool (the
   pool is the single source of truth for node info); nodes absent from the pool
   are dropped from definitions but kept as members so the canvas marks them red
   and composition will not write the stale snapshot back.
4. The main button becomes "保存修改（覆盖）" and `subSaveOverwrite` forces
   `overwrite=true` when editing that same name; "改为新建" (`newSubscription`)
   clears editor state and returns to the built-in template and empty canvas.

A saved subscription is a **static snapshot**: changing shared nodes or the
template requires regenerating and overwriting the same name; clients pick up the
new content on their own fetch cycle. A saved config can also be reused as the
template for new subscriptions ("设为模板") via the same read path.

## Known limitation: endpoints are excluded

Only `outbound` pool nodes can become subscription outbounds. Pool entries whose
`kind` is `endpoint` (e.g. `masque-client`, projected from the VPS ledger as
`endpoint`) cannot be serialized as an outbound, so the console's left drag
source filters to `kind === 'outbound'` and reports the skipped count with
"endpoint 不能当出站，未列出". A group member that is an endpoint has no
definition and is treated as missing.

## Focused tests

- `service/subscribe_test.go` — name whitelist and reserved names, config
  normalization (object/string/map forms and reject cases), `SUBSCRIBE_BASE`
  normalization, list filtering and legacy migration (with a `localShare` temp
  dir, no NAS). `service/sharecfg_test.go` covers subscribe-dir derivation.
- `web/console/test/ops/subscribe.mjs` — name validation, random names, template
  parsing, true-node detection, tag replacement/collision, group rewrite,
  warnings, and the vertical graph model.
- `web/console/test/ops/subscribe-compose.mjs` — group merge/inverse, missing
  members, built-in members, the `dns.rules`-referenced `geosite-cn` retention
  case, and `validateSubscribeConfig` fatal errors.
- Whole-suite checks: `cd service && go build ./... && go test ./...`;
  `cd web/console && npm run test:ops`.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — where the subscribe composer sits in the console.
- [Shared Node & Rule Pool Model](../concepts/shared-pool.md) — the pool, including VPS-ledger projection and node kinds.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — `bucketWriteAuth`, the login gate and its anonymous subscribe exception.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what buckets/rule_set definitions are and how routers pull them.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the write channel and the sibling subscribe directory.
- [Testing & Verification](../testing/verification.md) — how the Go and ops suites are run.
- [Publish Rule Bucket Flow](publish-rule-bucket.md) — the sibling publish path for rule buckets.
