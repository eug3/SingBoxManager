---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module and HTTP route map of the single-package Go vault-edit service — full route table with implementing file, httpx conventions, env config, startup order and warn-not-exit degradation, the read-only file port, and the persistence-backed UI stores.
tags: [go, vault-edit, routes, httpx, degradation, module-map]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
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
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-661204de31f49a448950d3d0
    resource: repo://web/console/src/app/config-draft.service.ts
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Go Service (vault-edit) Module Map

Single `package main` (`service/go.mod`, Go 1.27.4): every HTTP endpoint
implementation lives in the same package, spread across files, and `main.go`
registers them all on one `http.ServeMux`. The maintained route table is the
header comment in `main.go` (`service/main.go#L7-L62`), but it lags code:
several post-baseline routes (`/client-icons`, `/pool/ping`,
`/vps/reality/keypair`, `/vps/version/progress`, and the
`/vps/client|clients|inbound|sync` group) are registered in `main()` yet absent
from the comment. The `mux.HandleFunc` registrations are therefore the
behavioral ground truth when the two disagree.

The whole mux is wrapped in `subscribePublicGate` (`subscribe.go`), which
applies `loginGate` to everything except public read-only
`GET|HEAD /subscribe/<name>.json` — the one anonymous hole for client pull
(see [Auth, Secrets & CORS](../concepts/auth-and-cors.md)). Each group below
lists the *additional* auth it applies on top of that gate.

## Route table (endpoint → implementing file)

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | self-check payload for check.sh; login-exempt gate still applies to other paths |
| `GET/POST /login`, `GET/POST /logout` | login.go | single-password gate, 7-day HMAC cookie |
| `GET /` → 302 `/edit/` | main.go | root redirect |
| `GET /edit/`, `GET /static/`, `GET /rule-set/<bucket>.{json,srs}`, `DELETE /rule-set/<bucket>.json` | files.go | SPA fallback / Monaco / read-only bucket source / bucket delete |
| `GET /rule-set/index`, `GET /rule-set/search` | buckets.go | live NAS listing, keyword/regex search (cached reads) |
| `GET/POST /rule-set/duplicates` | buckets_dedup.go | exact + covered-rule detection; POST accepts unsaved drafts |
| `POST /rule-set/create`, `POST /rule-set/rename` | buckets.go | bucket lifecycle, `.json`+`.srs` moved together |
| `POST /rule-set/geoip-refresh` | geoip.go | download sing-geoip `.db`, export + compile, publish `rs-cn-ip`/`rs-hk-ip` (cn/hk only) |
| `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/<name>` | subscribe.go | client config ledger, bucket-write auth |
| `GET /subscribe/<name>.json` | subscribe.go | public read-only (login-gate exception, CORS `*`) |
| `GET /share/health` | share_health.go | file-channel + public-URL probe (top-bar status dot) |
| `GET/POST /share/config`, `POST /share/probe`, `POST /share/import` | sharecfg.go | storage hot config, candidate test, copy-to-local |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | rewrite `type=remote` rule_set URLs to a public base |
| `GET /db/info` | main.go | table counts + recent publishes (read-only, open) |
| `POST /publish` | publish.go | validate → compile `.srs` → atomic `.json`+`.srs` write |
| `GET /router/config`, `/router/rules`, `/router/clients`, `/router/apistatus` | router_http.go / rules_summary.go / router_clients.go / router_apistatus.go | read channel (SSH + gRPC API) |
| `POST /router/check`, `/router/apply`, `/router/restart` | router_http.go | check / apply / restart (SSH) |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic replace, **no restart** (e.g. selector `default`) |
| `POST /router/dns/status\|takeover\|release` | router_dns.go | DNS takeover: dnsmasq upstream → sing-box local DNS |
| `GET/POST/DELETE /router/credentials` | router_store.go | SSH creds CRUD (SQLite `routers` table) |
| `GET /router/versions*` (list/available/download/deploy/remove) | version.go / version_cache.go | sing-box release mgmt for routers, musl-aware |
| `GET /vps/list`, `POST /vps/save\|preview\|probe\|deploy`, `DELETE /vps` | vps_http.go / vps.go | VPS ledger + masque one-click deploy |
| `POST /vps/client`, `/vps/clients`, `/vps/sync` | vps_client.go | client extraction and VPS ↔ shared-pool sync |
| `POST /vps/inbound/upsert`, `/vps/inbound/delete` | vps_inbound.go | mutate inbounds/endpoints on a deployed VPS (backup + check + health + auto-restore) |
| `POST /vps/reality/keypair` | vps_reality.go | generate a reality keypair for a VPS |
| `GET /vps/versions/available`, `POST /vps/version/probe\|upgrade\|rollback` | vps_version.go | remote sing-box version mgmt |
| `GET /vps/version/logs`, `GET /vps/version/progress` | vps_version.go / vps_progress.go | update history + live upgrade progress (real bytes/STAGE markers, no fake bars) |
| `GET/POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy\|run` | vps_version.go | global auto-update scheduler + per-host policy |
| `GET /ssh/targets`, `POST /ssh/open\|input\|resize\|close`, `GET /ssh/stream` | ssh_console.go | browser terminal; SSE output, registered targets only |
| `GET/POST /backends` | backends.go | console backend tab names+APIs persisted server-side (never keys) |
| `GET/POST /pool`, `POST /pool/ping` | pool.go / pool_ping.go | shared node/rule pool persistence + server-side TCP latency test |
| `GET/POST /client-icons` | client_icons.go | flow-view device icon overrides (SQLite kv) |
| fallback 404 + OPTIONS preflight | main.go | preflight handled everywhere via `preflight` |

A second listener (`files_server.go`, default `:9098`) mounts only
`GET/HEAD /rule-set/<bucket>.{json,srs}`, `GET/HEAD /subscribe/<name>.json` and
`GET /health`; everything else 404s, so `/edit`, `/router/*` and `/publish` can
never leak there.

## httpx.go conventions every handler reuses

`writeJSON` (JSON with explicit `Content-Length`), `fail`
(`{"error": ...}`, the shape the console's `errMsg()` parses),
`originAllowed` / `setCors` (ACAO only for `allowOrigins`, fixed
Allow-Headers/Methods, `no-store`), `preflight` (answers `OPTIONS` with 204 and
signals the handler to return), `safeJoin` (containment via `Clean("/"+rel)`
plus a prefix check — the "result never escapes base" invariant is unit-tested
in `service_test.go`), `sessionOrKeyAuth` (login cookie or `X-Vault-Key` — used
by `/vps/*`, `/ssh/*`, `/pool`, `/client-icons`, bucket search/dedup),
`vaultKeyEqual` (constant-time compare), `sha256Hex`, `trunc`, `truncOut`,
`parseIntPrefix`, and `readJSON` / `readJSONLenient` (16 MB body cap; the lenient
variant avoids double-writing an error when the body is optional).

## Config (config.go) — single source of static env vars and whitelists

`LISTEN` (`:9099`), `FILES_LISTEN` (`:9098`), `PAGE_DIR`, `STATIC_DIR`, `SINGBOX`
have production defaults; `VAULT_KEY` is read with no default (empty = fatal at
startup). `allowOrigins` holds exactly the two console page origins
(`http://192.168.31.99:9099`, `http://10.1.1.99:9099`); `bucketRe` enforces
`^(rs-[a-z0-9-]+|bard-domains)$` (with `rsFileRe` adding `.json`/`.srs`), and
`ruleKeys` restricts `/publish` to `domain`/`domain_suffix`/`domain_keyword`/
`ip_cidr`. Router-side paths (`ROUTER_CONFIG/SINGBOX/INIT/CLASH_PORT`) and the
version-cache/auto-update settings live in their owning files
(router_ssh.go, version.go, vps_version.go); storage settings are runtime-mutable
in `sharecfg.go`.

## Startup order & degradation philosophy (main.go)

`main()` runs a fixed sequence. Only a missing `VAULT_KEY` is fatal; every other
initialization failure logs a warning and the service keeps running degraded,
with the problems exposed through `/health` and `/share/health`.

```mermaid
flowchart TD
    A["main"] --> B{"VAULT_KEY set?"}
    B -- no --> C["log.Fatal, exit"]
    B -- yes --> D["dbHealthy: open SQLite and migrate legacy JSON"]
    D --> E["loadLogin"]
    E --> F["go sshJanitor and go vpsAutoUpdateLoop"]
    F --> G["applyShareConfig of loadShareConfig"]
    G --> H["filesSrv.apply on FILES_LISTEN"]
    H --> I["probe ShareFS.List once"]
    I --> J["register routes on the mux"]
    J --> K["ListenAndServe on LISTEN"]
    D -. failure .-> W["warn, continue degraded"]
    H -. failure .-> W
    I -. failure .-> W
    W --> J
```

*Startup sequence: only the VAULT_KEY check aborts; DB, file-port and share
failures degrade but still reach ListenAndServe.*

Concretely: `GET /health` reports `dbOK`/`dbError`, `shareReady`/`shareError`,
`routersReady`, the file-port address and share description; `GET /share/health`
runs the deeper file-channel plus public-URL probe. These are what
`deploy_service.sh` and `check.sh` use to observe a warn-not-exit service.

The main `http.Server` sets `ReadHeaderTimeout` 15 s, `ReadTimeout` 2 min and
`IdleTimeout` 120 s, but deliberately **no WriteTimeout** — `/router/apply` and
`/router/versions/deploy` are long synchronous requests that a write deadline
would cut off mid-deploy.

## Persistence-backed UI stores

Three console features persist on the admin host instead of browser
localStorage, all via the SQLite `kv` table (see
[SQLite Persistence](../concepts/persistence-sqlite.md)):

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `/backends` | kv `ui_backends`; each save also syncs `routers.name` |
| Shared node/rule pool (cross-router) | `/pool`, `/pool/ping` | kv `shared_pool_v2` (frontend migrates legacy localStorage on first fetch) |
| Flow-view device icon overrides | `/client-icons` | kv `client_icons_v1` (max 2000 entries) |

`pool_vps.go` makes the VPS ledger the single source of truth for managed
nodes: `GET /pool` projects each deployed VPS `node_json` into a read-only
`vps:<host>` pool entry, drops stale duplicates, and `POST /pool` strips those
projections before writing so no second copy is persisted. `/pool/ping` is a
read-only server-side TCP latency probe (2.5 s timeout, max 12 concurrent
dials, max 200 targets per request) so ordering reflects the admin host's
reachability.

## Auth boundaries worth knowing

- `/publish` and `/rule-set/geoip-refresh` use the lightest rule: a same-origin
  console `Origin`/`Referer` passes without a key, scripts need `X-Vault-Key`,
  and router clash secrets are not accepted on this channel.
- `/router/*` accepts either `VAULT_KEY` or a secret the target router's
  `clash_api` accepts, checked server-side by `GET /version` with a Bearer token
  against `ROUTER_CLASH_PORT` (default 9090, 5 s client); `routerAuth(w, r, "")`
  accepts a key that *any* configured router endorses for host-agnostic
  endpoints.
- Handlers call `pickRouter` **before** authenticating because the
  `未配置路由凭据` 400 text is a console connection-gate trigger keyword; a test
  in `service_test.go` pins it (the console matches it in
  `config-draft.service.ts`).
- `POST /share/config` persists the config and immediately hot-swaps the global
  `ShareFS` via `applyShareConfig` (atomic reference swap under a mutex) and
  hot-restarts the file listener via `filesSrv.apply`.
- `db.go` opens a lazy `sync.Once` SQLite singleton (pure-Go `modernc.org/sqlite`,
  no CGO): `kv`, `routers`, `vps`, `vps_update_log`, `publish_log`, `apply_log`,
  WAL, single connection, file 0600; audit writes (`logPublish`/`logApply`) are
  best-effort so logging never blocks a publish or apply.

## Deployment & tests

Deployment: the systemd unit injects `/etc/vault-edit.env` (`EnvironmentFile`)
and runs `/usr/local/bin/vault-edit` with `Restart=always`;
`deploy_service.sh` cross-compiles `linux/amd64` with `CGO_ENABLED=0`, ships
binary+unit+0600 env in one `scp`, then asserts `/health`, `/login`, `/edit/`,
Monaco loader, bucket `.json` and keyless `/publish` 401. No credentials are
echoed or stored in the wiki or binary.

Focused pure-function tests (`cd service && go test ./...`) cover the expensive
mistakes: `parseRules` schema errors (including the JSON-string CLI form),
`safeJoin` containment, bucket/file whitelists, `ROUTER_HOSTS` parsing, the
`pickRouter` gate keyword, client/public-base rewriting, password masking, pool
and client-icon normalization, and the apply script's double health condition
(new pid **and** `:9090` listening).

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the auth checks referenced above.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the orchestration.
- [Remote VPS Management](../concepts/remote-vps.md) — the `/vps/*` family in depth.
