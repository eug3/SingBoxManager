---
type: architecture
title: Go Service (vault-edit) Module Map
description: Navigation map of the single-package Go service — the authoritative HTTP route table with the implementing file per endpoint (including the new /rule-set/geoip-refresh and /subscribe/* family), httpx.go conventions, env configuration, two listeners, startup order, and warn-not-exit degradation.
tags: [go, vault-edit, routes, httpx, degradation, module-map, subscribe, geoip]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-52ccdf5cb207acab40fa1708
    resource: repo://service/equivalence_test.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-b63f2d6ad4ad17740164e02d
    resource: repo://service/go.mod
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-3c480229ae6e0a8240c347fd
    resource: repo://service/pool_ping.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-fb9d4ad04e455743f1d9290e
    resource: repo://service/router_apistatus.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-4de9d5159c4c459ecd5ae4f8
    resource: repo://service/rules_summary.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Go Service (vault-edit) Module Map

Single package `main`, module `singboxmanager/vault-edit`, Go 1.27.4
(`service/go.mod`). The **maintained endpoint map is the header comment in
`service/main.go`** (lines 7–72); it names the implementing file for every
first-class route, including the newer `POST /rule-set/geoip-refresh` and
the `/subscribe/*` family. A handful of registered helper routes
(`POST /pool/ping`, `GET/POST /client-icons`, several `/vps/*` actions)
are absent from that comment, so the `mux.HandleFunc` registrations in
`main()` remain the behavioral ground truth whenever the two disagree.

Everything is wrapped in the login gate with one deliberate exception:
`GET|HEAD /subscribe/<name>.json` is opened anonymously by
`subscribePublicGate`, the outermost handler. The per-endpoint notes below
describe the *additional* auth each group applies; see
[Auth, Secrets & CORS](../concepts/auth-and-cors.md). No key or password
value is stored in this page.

## Route table (endpoint → implementing file)

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | login-exempt degraded-state self-check (db/share/routers/file port) |
| `GET /login`, `POST /login`, `GET|POST /logout` | login.go | single-password gate, 7-day HMAC cookie |
| `GET /{$}` → 302 `/edit/` | main.go | root redirect |
| `GET /edit/`, `GET /static/` | files.go | SPA fallback / Monaco local assets |
| `GET /rule-set/index`, `GET /rule-set/search` | buckets.go | live listing / keyword-regex search |
| `GET/POST /rule-set/duplicates` | buckets_dedup.go | duplicate + covered-rule detection; POST accepts drafts |
| `POST /rule-set/create`, `POST /rule-set/rename` | buckets.go | bucket lifecycle; `bucketWriteAuth` |
| `GET /rule-set/<bucket>.{json,srs}`, `DELETE /rule-set/<bucket>.json` | files.go | read-only bucket source / delete pair; `rsFileRe` whitelist |
| `POST /rule-set/geoip-refresh` | geoip.go | **new** — pinned `sing-geoip` `.db` → `rs-cn-ip`/`rs-hk-ip` buckets, same auth as `/publish`; see [GeoIP Bucket Refresh](../concepts/geoip-bucket-refresh.md) |
| `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/<name>` | subscribe.go | **new** — client config CRUD; `bucketWriteAuth` (same-origin or key) |
| `GET /subscribe/<name>.json` | subscribe.go | **new** — public read-only, CORS `*`, the sole login-gate exception |
| `GET /share/health` | share_health.go | deeper file-channel + public-URL probe; open |
| `GET/POST /share/config`, `POST /share/probe`, `POST /share/import` | sharecfg.go | storage hot-config; writes need key/router auth |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | rewrite `route.rule_set[].url` to public base |
| `GET /db/info` | main.go | table counts + 5 recent publishes; open |
| `POST /publish` | publish.go | validate → compile `.srs` → atomic pair write |
| `GET /router/config`, `/router/rules`, `/router/clients`, `/router/apistatus` | router_http.go / rules_summary.go / router_clients.go / router_apistatus.go | read channel; `VAULT_KEY` or router clash secret |
| `POST /router/check`, `/router/apply`, `/router/restart` | router_http.go | restart-bearing write channel |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic replace, **no restart** |
| `POST /router/dns/status|takeover|release` | router_dns.go | dnsmasq upstream → sing-box local DNS |
| `GET/POST/DELETE /router/credentials` | router_store.go | SSH creds CRUD (SQLite `routers` table) |
| `GET /router/versions*` (list/available/download/deploy/remove) | version.go | router sing-box release mgmt, musl-aware |
| `GET /vps/list`, `POST /vps/save|preview|probe|deploy`, `DELETE /vps` | vps_http.go / vps.go | VPS ledger + masque one-click deploy |
| `POST /vps/client`, `/vps/clients`, `/vps/sync` | vps_client.go | client-node extraction; pool ↔ ledger sync |
| `POST /vps/inbound/upsert`, `/vps/inbound/delete`, `/vps/reality/keypair` | vps_inbound.go / vps_reality.go | mutate inbounds/endpoints with backup + check + health + rollback |
| `GET /vps/versions/available`, `POST /vps/version/probe|upgrade|rollback` | vps_version.go | remote sing-box version mgmt |
| `GET /vps/version/logs`, `GET /vps/version/progress` | vps_version.go / vps_progress.go | update history + live upgrade progress |
| `GET/POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy|run` | vps_version.go | global scheduler + per-host policy |
| `GET /ssh/targets`, `POST /ssh/open|input|resize|close`, `GET /ssh/stream` | ssh_console.go | browser terminal; SSE output, registered targets only |
| `GET/POST /backends` | backends.go | console backend tab names+APIs (never keys) |
| `GET/POST /pool`, `POST /pool/ping` | pool.go / pool_ping.go | shared node/rule pool persistence + server-side TCP latency probe |
| `GET/POST /client-icons` | client_icons.go | flow-view device icon overrides |
| fallback 404 + `OPTIONS` | main.go | preflight handled everywhere |

### Projected `/pool` entries

`/pool` has one **read-only projection** beyond its stored KV entries: a
VPS ledger record with a usable `node_json` is projected into a node with
id `vps:<host>` and `managed=true` by `pool_vps.go`. The ledger is the
single source of truth; `GET /pool` merges the projection in via
`mergeVpsProjection` and de-duplicates stale copies, while `POST /pool`
strips `vps:`-prefixed entries before saving so no second copy is
persisted. See [Remote VPS Management](../concepts/remote-vps.md) for the
ledger side.

### The read-only file listener

A second listener (`files_server.go`, default `:9098`, from
`FILES_LISTEN` / storage `filesListen`) mounts **only**
`GET|HEAD /rule-set/<bucket>.{json,srs}`,
`GET|HEAD /subscribe/<name>.json`, and `GET /health`; everything else is
404, so `/edit`, `/router/*`, `/publish` and the `/subscribe` *write*
routes never leak there. Buckets and subscriptions are name-whitelisted
(`rsFileRe` / `validSubscribeName`), errors are plain text, CORS is `*`,
and there is no auth surface. The listener is hot-restarted by
`filesSrv.apply()` when storage config is saved — no-op if the address is
unchanged, otherwise a 3-second graceful shutdown and rebind, with bind
failures only logged. Both the main and file listeners serve bucket and
subscription bodies through `writeRuleSetData`, so bytes and headers
(JSON vs octet-stream, `no-store`, `Last-Modified`, explicit
`Content-Length`, bodyless `HEAD`) are identical on either port. An
external reverse proxy should expose only `:9098` for public reads, never
`:9099`.

## httpx.go conventions every handler reuses

`writeJSON` (explicit `Content-Length`), `fail` (`{"error": ...}` — the
frontend `errMsg()` contract), `setCors`/`preflight` (ACAO only for the
`allowOrigins` whitelist, fixed Allow-Headers/Methods, `no-store`,
`OPTIONS` → 204), `safeJoin` (containment via `Clean("/"+rel)` plus a
prefix check, unit-tested), `readJSON` / `readJSONLenient` and
`decodeJSONLimited` (16 MB body cap; lenient variant avoids double-writes
on optional bodies), `vaultKeyEqual` (constant-time), `sessionOrKeyAuth`
(login cookie or `X-Vault-Key` — the gate for `/vps/*`, `/ssh/*`, `/pool`,
`/pool/ping`, `/backends`, `/client-icons`, bucket search/dedup), plus
`sha256Hex`, `trunc`, `parseIntPrefix`.

## Config — what lives where

`config.go` centralizes the core static config and whitelists: `LISTEN`
(`:9099`), `PAGE_DIR`, `STATIC_DIR`, `SINGBOX` (production defaults),
`VAULT_KEY` (no default — empty is fatal at startup), `allowOrigins`
(exactly the two console page origins, which must match frontend
`PAGE_ORIGINS`), `bucketRe` / `rsFileRe`, and `ruleKeys`
(domain/domain_suffix/domain_keyword/ip_cidr for `/publish`). **No key or
password is embedded in source or binary.**

The remaining env defaults live in their owning files, not `config.go`:
`FILES_LISTEN` (files_server.go), `SHARE_MODE`/`SMB_*`/`SFTP_*`/
`SHARE_LOCAL_DIR`/`PUBLIC_BASE`/`HEALTH_SAMPLE` (sharecfg.go),
`SUBSCRIBE_BASE`/`SUBSCRIBE_SUBDIR`/`SUBSCRIBE_STORE_PATH`
(subscribe.go + sharecfg.go), `DB_FILE` (db.go),
`ROUTER_CLASH_PORT` (router_http.go), and `SINGBOX_MIRRORS`
(version_cache.go).

Storage settings are runtime-mutable: a `shareConfig` row in the SQLite
`kv` table wins, otherwise `defaultShareConfig()` env defaults apply. The
subscription directory is derived from the active ShareFS config (the
sibling of the rule-set directory, `SUBSCRIBE_SUBDIR` = `subscribe`), so
`currentSubscribeFS()` follows a config hot-swap. See
[Storage (ShareFS)](../concepts/storage-sharefs.md) and
[SQLite Persistence](../concepts/persistence-sqlite.md).

## Startup order & degradation philosophy (main.go)

1. `VAULT_KEY` missing → **fatal** (the only fatal init path);
2. SQLite open + one-time legacy JSON migration → warn-and-continue;
3. login config load (`loadLogin`, fail-closed on a broken file);
4. SSH janitor goroutine + VPS auto-update scheduler (`vpsAutoUpdateLoop`);
5. storage config hot-apply (`applyShareConfig(loadShareConfig())`);
6. file listener start (`filesSrv.apply`) → warn;
7. one-time bucket-share pre-probe → warn (a failed publish returns 503);
8. mount routes, listen with `subscribePublicGate(mux)` —
   `ReadHeaderTimeout` 15 s, `ReadTimeout` 2 min, **no `WriteTimeout`**
   (apply/deploy are long synchronous requests), `IdleTimeout` 120 s.

Everything else runs degraded and surfaces through `GET /health`
(db/share/routers/file-port state) and the deeper `GET /share/health`
(file channel + public URL), which deployment and check scripts use to
observe a warn-not-exit service.

## Where each auth model applies

- `VAULT_KEY` — required at startup; accepted by `/publish`,
  `/rule-set/geoip-refresh`, `/router/*`, `/share/config`, and the
  `sessionOrKeyAuth` families. Scripts send it as `X-Vault-Key`.
- Router clash secret — accepted only on `/router/*` (validated against
  that router's `/version`), never on `/publish`.
- Login cookie / `sessionOrKeyAuth` — `/vps/*`, `/ssh/*`, `/pool`,
  `/backends`, `/client-icons`, bucket search/dedup, and the subscribe
  *write* routes (`bucketWriteAuth` adds the same-origin console path).
- Anonymous — only `/health` and `GET /subscribe/<name>.json`.

## The three persistence-backed UI stores

Three console features persist on the admin host instead of browser
localStorage, all via the `kv` table or a dedicated table:

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `/backends` | kv `ui_backends`; each save also syncs `routers.name` |
| Shared node/rule pool (cross-router, VPS projections) | `/pool`, `/pool/ping` | kv `shared_pool_v2` (frontend migrates legacy localStorage on first fetch); VPS nodes are read-only ledger projections |
| Flow-view device icon overrides | `/client-icons` | kv `client_icons_v1` (max 2000 entries) |

## Focused tests

`service/*_test.go` pins the pure logic where mistakes are expensive:
rule parsing, `safeJoin` containment, bucket/file and subscribe-name
whitelists, `ROUTER_HOSTS` parsing, the `pickRouter` gate keyword,
`geoip_test.go` (country map, pinned URL, result shape),
`subscribe_test.go` (name validation, config normalization, public URL,
listing filter), `pool_vps_test.go` / `pool_ping_test.go` (projection
merge/strip and latency probe), password masking, and the apply script's
double health condition (new pid **and** `:9090` listening).

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Console Frontend Module Map](console-frontend.md) — the client side.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the auth checks referenced above.
- [GeoIP Bucket Refresh](../concepts/geoip-bucket-refresh.md) — the `/rule-set/geoip-refresh` pipeline in depth.
- [Subscription Composition](../workflows/subscription-composition.md) — how `/subscribe/*` configs are composed and consumed.
- [Remote VPS Management](../concepts/remote-vps.md) — the `/vps/*` family and `/pool` VPS projection.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
- [Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swappable bucket/subscription backend.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the orchestration.
