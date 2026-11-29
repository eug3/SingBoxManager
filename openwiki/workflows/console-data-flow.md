---
type: workflow
title: Workflow: Console Data Flow
description: How data and keys move through the Angular console at runtime — the BackendsService key resolver feeding both browser-direct clash_api calls (REST Bearer and WebSocket token) and the X-Vault-Key header to vault-edit; the shared-polling LiveStatService; the config draft staging pipeline; and the bucket editor's same-origin read/write loop.
tags: [workflow, console, angular, data-flow, clash-api, websocket, signals, localstorage]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Workflow: Console Data Flow

The Angular console (`web/console/`) is the single UI over **two data planes**:
each router's `clash_api` (`:9090`, reached **directly from the browser**,
CORS-gated) and the admin host's `vault-edit` (`:9099`, same-origin). This
page follows the runtime movement of data and keys through the console's
services — the static architecture is in
[Angular Console Architecture](../architecture/console-frontend.md), the
credential semantics in
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

## One key resolver, two consumers

Everything starts in `BackendsService`: the backend list (`clashBackends`) and
global key (`vaultKey`) live in localStorage; `keyFor(b)` returns a backend's
own key when set, else the global key. Every HTTP client resolves keys through
it, and the UI never asks for a second secret:

| Service | Destination | Auth form |
|---|---|---|
| `ClashService` | router clash_api `:9090` (direct) | REST: `Authorization: Bearer <keyFor>`; WebSocket: `?token=<keyFor>` (sing-box only accepts the query form for WS) |
| `RouterService` | admin host `/router/*`, `/publish` etc. | `X-Vault-Key: <keyFor>` — the server accepts it if it equals `VAULT_KEY` **or** the router's clash_api accepts it |
| `VaultService` | admin host `/rule-set/*`, `/publish` | `X-Vault-Key` on writes; reads are public same-origin |

```mermaid
flowchart TD
    LS["localStorage vaultKey and clashBackends"]
    BS["BackendsService keyFor"]
    LS --> BS
    subgraph DIRECT["Browser direct plane"]
        CS["ClashService"]
        OV["overview 1s sampling"]
        CB["connections browser"]
        FL["flow-anim mini charts"]
        LG["logs WebSocket"]
    end
    subgraph SAME["Same-origin plane 9099"]
        RS["RouterService router config check apply"]
        VS["VaultService rule-set read and publish"]
        SH["ShareHealthService 30s probe"]
        LDS["ConfigDraftService staged config"]
    end
    BS --> CS
    BS --> RS
    CS --> OV
    CS --> CB
    CS --> FL
    CS --> LG
    RS --> LDS
    VS --> CB2["rule editor tab"]
    SH --> APP["app shell status dot"]
```

*The console's two planes: the browser talks to routers directly over
CORS-whitelisted clash_api, and to the admin host same-origin; both pull their
key from the one `keyFor` resolver.*

## clash_api plane: sampling, sharing, and WebSockets

- **One poller for connections.** `LiveStatService` is the single `/connections`
  poller for the whole console: consumers (`backend-pane` header stats,
  `connections` list, `flow-anim` graph) subscribe per backend; one polling
  chain is shared and the interval is the **minimum** across subscribers
  (connections 2 s, flow graph 1.5 s). Each snapshot carries `{api, at,
  conns, count, down, up}`; consumers dedupe by the `at` timestamp because
  signal replay can deliver the same snapshot twice. When the last subscriber
  leaves, polling stops and the snapshot is cleared so a stale backend's
  numbers never linger. Hidden-tab ticks are skipped; returning to the
  foreground triggers an immediate catch-up pull.
- **Overview curves** sample `/traffic`, `/memory`, `/connections` via
  WebSocket at 1 s, aggregate into 2 s buckets, and keep a per-router history
  in localStorage (`sbmHist:<host>`, written every 2 s; entries older than
  10 minutes are discarded on load). Mode switching is the **only** runtime
  write sing-box supports: `PATCH /configs {mode}` after an in-page confirm.
- **Logs** open a WebSocket only while the logs sub-page is active
  (`backend-pane.ts`), reconnecting when the level changes; the token goes in
  the query string because sing-box ignores WS authorization headers.
- **Selector switching** (`PUT /proxies/<group>`) is the other runtime write;
  sing-box rejects it for URLTest groups (auto-selected), which the UI renders
  read-only.

## Same-origin plane: read, stage, apply

**Router config editing** is a three-service pipeline
([Workflow: Router Config Apply](router-config-apply.md) documents the server
side):

1. `ConfigDraftService.load()` pulls `/router/config` and splits the result
   into `originalText` (formatting baseline), `originalSha` (optimistic-lock
   base for `expectSha`) and `baseDoc` (parsed structure the dialogs clone
   from). A JSON parse failure disables the dialogs but not the flow rendering.
2. Dialogs (flow-graph rule-set/group editors) clone the current draft — or
   `baseDoc` when none exists — and hand the new `ConfigDoc` to `stage()`;
   `dirty` drives the cross-tab pending banner. Drafts are **memory-only**;
   refresh discards them, deliberately separate from the config pane's own
   staging.
3. `save()` pre-checks SSH credentials (`/router/credentials`; missing →
   `needCreds`, the page pops the credential form instead of a doomed apply),
   serializes with the original's indent and line endings
   (`serializeConfig`), and calls `apply` with `expectSha`. On success the
   draft is cleared and the base re-read; if that re-read fails transiently,
   three retries degrade it to a **warning** ("已写回，刷新失败") rather than a
   false failure — apply already returned and the router-side health check
   passed.

**Rule bucket editing** (`rule-editor.ts` + `VaultService`) is a simpler loop:
`/rule-set/index` lists buckets live from the NAS directory (only buckets with
a `.json` source appear), the editor fetches `<bucket>.json` with
`Cache-Control: no-cache`, pre-validates with `validate()` (a **wider** key
whitelist than the server's four-key check — instant feedback only), and
publishes via `/publish`; the baseline signal tracks "clean" so switching
buckets with unpublished edits confirms first
([Workflow: Publish a Rule Bucket](publish-rule-bucket.md)).

**Storage health** (`ShareHealthService`) probes `/share/health` on start and
every 30 s as the top-bar status dot; clicking the dot re-probes, and saving
the storage gear triggers an immediate re-probe. The payload covers only the
file channel and the public URL — never router state.

## Error-text contracts across the boundary

The console matches on specific server phrases — rewording them on the Go side
silently breaks UI automation:

| Server text | Console reaction |
|---|---|
| `未配置路由凭据` (400 from `pickRouter`) | connection gate pops the SSH credential form |
| `凭据` / `Permission denied` / `ssh` in an apply error | `needCreds` → credential dialog with retry |
| `STALE` (409 on apply) | forced re-read of the config base |
| 401 from clash_api | "密钥未填或错误（401）" in `LiveStatService.err` |

## Persistence map (what lives where)

| Store | Owner | Content |
|---|---|---|
| localStorage `vaultKey`, `clashBackends` | `BackendsService` | global key, backend list (drafts filtered before every write) |
| localStorage `sbmHist:<host>`, `rateBandwidthMib`, `conn*` keys | overview / connections | per-router chart history, rate scale, connection-browser prefs |
| localStorage `vaultBucket`, `sbm.sharedPool.v2` | rule editor / shared pool | last bucket, pooled nodes and rule refs |
| Memory only | `ConfigDraftService`, config-pane `pending` | staged config drafts — never persisted |
| Admin host SQLite | `routers`, `kv` tables | SSH credentials, storage config (browser never sees passwords) |

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — components, signals, localStorage contracts
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why the same key works on both planes
- [Workflow: Router Config Apply](router-config-apply.md) — the server side of the staging pipeline
- [Workflow: Publish a Rule Bucket](publish-rule-bucket.md) — the rule editor's write path
- [Go Service Module Map](../architecture/service-modules.md) — the endpoints these services call
