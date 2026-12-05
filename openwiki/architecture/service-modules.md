---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service — the full HTTP route table with implementing file per endpoint, shared httpx helpers, env/runtime config, startup order and warn-not-exit degradation, the three persistence-backed UI stores, and the subscribe, geoip-refresh, pool/ping, vps reality and auto-update endpoint families.
tags: [go, vault-edit, routes, httpx, degradation, module-map]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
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
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-3c480229ae6e0a8240c347fd
    resource: repo://service/pool_ping.go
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
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-b7180a6903f73e01aa3cc656
    resource: repo://service/vps_reality.go
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Go Service (vault-edit) Module Map

The service is one Go package (`package main`, module `singboxmanager/vault-edit`,
Go 1.27.4). Every handler lives in that package and is spread across files;
`main.go` owns the `http.ServeMux` registration and the process lifecycle.
The maintained route table is the header comment in `main.go`, but the
`mux.HandleFunc` registrations in `main()` are the behavioral ground truth:
several newer endpoints (for example `POST /pool/ping`,
`POST /vps/reality/keypair`, `POST /vps/client`, `GET|POST /client-icons`) are
registered in code but absent from that comment. All routes sit behind
`loginGate` (with the static `loginPublic` paths and the public read-only
subscribe path as exceptions; see [Auth, Secrets & CORS](../concepts/auth-and-cors.md));
the notes below describe the *additional* per-group auth.

## Route table (endpoint → implementing file)

Registrations are transcribed from `main()`; the header comment is the
intended index but lags behind for a few endpoints (ping, reality, client-icons,
vps client family).

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | self-check payload; file-port address, DB/share/router readiness |
| `GET /login`, `POST /login`, `GET\|POST /logout` | login.go | single-password gate, 7-day session cookie |
| `GET /` → 302 `/edit/` | main.go | root redirect |
| `GET /edit/`, `/static/`, `GET /rule-set/<bucket>.{json,srs}`, `DELETE /rule-set/` | files.go | SPA fallback / Monaco / read-only bucket source / delete |
| `GET /rule-set/index`, `/rule-set/search`, `POST /rule-set/create`, `/rule-set/rename` | buckets.go | live share listing, keyword/regex search, bucket lifecycle |
| `GET/POST /rule-set/duplicates` | buckets_dedup.go | exact + covered-rule detection; POST accepts unsaved drafts |
| `POST /rule-set/geoip-refresh` | geoip.go | official GeoIP `.db` → `rs-cn-ip` / `rs-hk-ip` buckets |
| `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/`, `GET /subscribe/<name>.json` | subscribe.go | subscription ledger; last path is public read-only (CORS `*`) |
| `GET /share/health` | share_health.go | deeper file-channel + public-URL probe |
| `GET\|POST /share/config`, `POST /share/probe`, `POST /share/import` | sharecfg.go | storage hot config, candidate probe, legacy import |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | rewrite `type=remote` rule_set URLs |
| `GET /db/info` | main.go | table counts + recent publishes |
| `POST /publish` | publish.go | validate → compile `.srs` → atomic `.json`+`.srs` pair write |
| `GET /router/config`, `POST /router/check`, `POST /router/apply`, `POST /router/restart` | router_http.go | router config read + restart-bearing write channel |
| `GET /router/rules` | rules_summary.go | route/rules structural summary |
| `GET /router/clients` | router_clients.go | LAN client roster (IP→MAC) |
| `GET /router/apistatus` | router_apistatus.go | sing-box gRPC API runtime data via SSH CLI |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic replace, **no restart** |
| `POST /router/dns/status\|takeover\|release` | router_dns.go | dnsmasq upstream → sing-box local DNS |
| `GET\|POST\|DELETE /router/credentials` | router_store.go | SSH creds CRUD (SQLite `routers` table) |
| `GET /router/versions*`, `POST /router/versions/download\|deploy\|remove` | version.go / version_cache.go | sing-box release mgmt for routers, musl-aware |
| `GET /vps/list`, `POST /vps/save\|preview\|probe\|deploy`, `DELETE /vps` | vps_http.go / vps.go | VPS ledger + masque one-click deploy |
| `POST /vps/client`, `/vps/clients`, `/vps/sync` | vps_client.go | client-node extraction; shared-pool ↔ VPS sync |
| `POST /vps/inbound/upsert`, `/vps/inbound/delete` | vps_inbound.go | mutate inbounds/endpoints (backup + check + health + auto-restore) |
| `POST /vps/reality/keypair` | vps_reality.go | X25519 keypair / derive-public-key + short_id validation for REALITY |
| `GET /vps/versions/available`, `POST /vps/version/probe\|upgrade\|rollback` | vps_version.go | remote sing-box version management |
| `GET /vps/version/logs`, `/vps/version/progress` | vps_version.go / vps_progress.go | update history + live upgrade progress |
| `GET\|POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy\|run` | vps_version.go | global auto-update scheduler + per-host policy |
| `GET /ssh/targets`, `POST /ssh/open\|input\|resize\|close`, `GET /ssh/stream` | ssh_console.go | browser terminal; SSE output, registered targets only |
| `GET\|POST /backends` | backends.go | console backend tab names + APIs (never keys) |
| `GET\|POST /pool`, `POST /pool/ping` | pool.go / pool_ping.go | shared pool persistence; server-side TCP latency probe |
| `GET\|POST /client-icons` | client_icons.go | flow-view device icon overrides (SQLite kv) |
| fallback 404 + OPTIONS | main.go | preflight handled everywhere |

A second, read-only listener (`files_server.go`, default `:9098`) mounts only
`GET/HEAD /rule-set/<bucket>.{json,srs}`, `GET/HEAD /subscribe/<name>.json` and
`GET /health`; everything else 404s. An external reverse proxy should expose
only `:9098`, never the admin port `:9099`. See
[Storage & ShareFS](../concepts/storage-sharefs.md).

## Request lifecycle and startup

```mermaid
flowchart TD
    A["main: VAULT_KEY set?"] -->|no| X["log.Fatal exit"]
    A -->|yes| B["dbHealthy: SQLite open + schema + one-time JSON migration"]
    B --> C["loadLogin, sshJanitor, vpsAutoUpdateLoop"]
    C --> D["applyShareConfig(loadShareConfig)"]
    D --> E["filesSrv.apply(FilesListen)"]
    E --> F["pre-probe currentShareFS.List"]
    F --> G["register mux routes"]
    G --> H["ListenAndServe on LISTEN with subscribePublicGate(loginGate(mux))"]
    B -.->|failure| W["log warning, continue degraded"]
    E -.->|failure| W
    F -.->|failure| W
```

*Startup is fatal only for a missing VAULT_KEY; every other init failure warns and continues.* The deferred state is exposed through `/health` and `/share/health`.

Startup order in `main()`: verify `VAULT_KEY` (the only fatal condition), open
SQLite via `dbHealthy()` (schema creation + one-time legacy `share.json` /
`routers.json` migration, warn-and-continue), `loadLogin()`, launch
`sshJanitor()` and the `vpsAutoUpdateLoop()` goroutines, `applyShareConfig(loadShareConfig())`,
start the `filesSrv` listener, pre-probe the share once, then register routes and
serve on `LISTEN`. The main `http.Server` sets `ReadHeaderTimeout` 15 s,
`ReadTimeout` 2 min and `IdleTimeout` 120 s but deliberately **no
WriteTimeout** — `/router/apply` and version deploys are long synchronous
requests. The handler is `subscribePublicGate(mux)`, which wraps `loginGate`
but lets the anonymous `GET|HEAD /subscribe/<name>.json` path through (beyond the
static `loginPublic` paths `/login`, `/health`, `/favicon.ico`, `/logout`).

Because only a missing `VAULT_KEY` exits, storage, file-port and DB failures
leave the service running degraded. `GET /health` reports `dbOK`/`dbError`,
`shareReady`/`shareError`, `routersReady`, the file-port address and the share
description; `GET /share/health` runs the deeper file-channel + public-URL
probe. `scripts/deploy_service.sh` and `scripts/check.sh` assert these endpoints
(and keyless `/publish` 401) to observe the degraded state.

## httpx.go conventions every handler reuses

`writeJSON` (JSON with explicit `Content-Length`), `fail` (`{"error": ...}` —
the contract the console's `errMsg()` parses), `setCors`/`preflight` (ACAO only
for `allowOrigins`, fixed Allow-Headers/Methods, `no-store`, OPTIONS → 204),
`safeJoin` (path containment via `Clean("/"+rel)` plus a prefix check; the
"result never escapes base" invariant is unit-tested), `readJSON` /
`readJSONLenient` (16 MB body cap; the lenient variant writes no response on
parse failure so optional bodies don't double-write), `sessionOrKeyAuth`
(login cookie or `X-Vault-Key`), `vaultKeyEqual` (constant-time compare), plus
`sha256Hex`, `trunc` and `parseIntPrefix`.

Auth is layered per group (see [Auth, Secrets & CORS](../concepts/auth-and-cors.md)):
`/publish` accepts a console-same-origin `Origin`/`Referer` or `X-Vault-Key`
but never a router clash secret; `/router/*` accepts either `VAULT_KEY` or a
secret the target router's clash_api endorses (validated by `GET /version` with
a Bearer token against `ROUTER_CLASH_PORT`, default 9090, 5 s client), with
`routerAuth(w, r, "")` accepting a key any configured router endorses. Bucket
writes, `/vps/*`, `/ssh/*` and the three UI stores use the shared
`sessionOrKeyAuth`/`bucketWriteAuth` helpers.

## Config — static env and runtime-mutable storage

Static config is centralized in `config.go`: `LISTEN` (`:9099`),
`PAGE_DIR`, `STATIC_DIR`, `SINGBOX`, required
`VAULT_KEY` (no default, empty = fatal), `allowOrigins` (the two console
origins `http://192.168.31.99:9099` and `http://10.1.1.99:9099`), bucket
regexes `bucketRe` / `rsFileRe` (`^(rs-[a-z0-9-]+|bard-domains)$`, with
`.json`/`.srs` for files), and `ruleKeys` (`domain`/`domain_suffix`/
`domain_keyword`/`ip_cidr`). `FILES_LISTEN` (`:9098`) is read by
`files_server.go`'s `defaultFilesListen()`. Router-side paths (`ROUTER_CONFIG`,
`ROUTER_SINGBOX`, `ROUTER_INIT`, `ROUTER_CLASH_PORT`) and the version-cache
vars live in their owning files. `.env.example` documents the container-visible
subset; `LOGIN_FILE` defaults to the writable `/var/lib/vault-edit/login.json`
in containers.

Storage settings are runtime-mutable: `loadShareConfig()` reads the
`shareConfig` row from SQLite `kv`, falling back to `defaultShareConfig()` env
defaults (`SHARE_MODE` smb|sftp|local, `SMB_*`/`SFTP_*`, `SHARE_LOCAL_DIR`,
`PUBLIC_BASE`, `FILES_LISTEN`, `HEALTH_SAMPLE`). `applyShareConfig()` atomically
swaps the global `ShareFS` reference (and invalidates the derived subscribe
FS); `POST /share/config` persists, hot-swaps and hot-restarts `filesSrv.apply`
(no-op if the address is unchanged, otherwise 3 s graceful shutdown then
rebind; bind failures are only logged). Both listeners serve bucket bytes via
`writeRuleSetData` so headers (`no-store`, `Last-Modified`, explicit
`Content-Length`, HEAD-without-body) are identical.

## Persistence and the publish/apply boundaries

`db.go` lazily opens a `sync.Once` SQLite singleton with the pure-Go
`modernc.org/sqlite` driver (no CGO, cross-compilable), WAL journal, one
connection and 0600 file/0700 directory permissions. Schema covers `kv`,
`routers`, `vps`, `publish_log`, `apply_log` and `vps_update_log`; legacy JSON
is imported once when tables are empty, and `logPublish`/`logApply` are
best-effort (failures never block a publish or apply). See
[SQLite Persistence](../concepts/persistence-sqlite.md).

`/publish` validates the bucket name and four-key rule schema (`parseRules`
also accepts content as a JSON string for CLI callers), compiles `.srs` with
the local `sing-box` in a temp directory (compile failure touches no storage),
then writes `<bucket>.json` + `<bucket>.srs` through the atomic temp-name +
rename `ShareFS` write and leaves a `publish_log` trail; routers converge in
~60 s via their remote rule-set pull. `POST /router/apply` runs check → backup
→ atomic replace → restart → health (health requires **both** a new sing-box
pid and `ROUTER_CLASH_PORT` listening, so a leftover socket cannot fool it),
auto-restoring on failure, and maps errors to 409 STALE / 422 check-failed /
502 SSH-restart-rollback.

## The three persistence-backed UI stores

Three console features persist server-side instead of browser localStorage:

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `/backends` | kv `ui_backends`; each save also syncs `routers.name` |
| Shared node/rule pool (cross-router) | `/pool`, `/pool/ping` | kv `shared_pool_v2`; frontend migrates legacy localStorage on first fetch |
| Flow-view device icon overrides | `/client-icons` | kv `client_icons_v1` (max 2000 entries) |

See [SQLite Persistence](../concepts/persistence-sqlite.md) for the kv table.

## Newer endpoint families

- **Subscribe** (`subscribe.go`): client sing-box configs are stored as
  `<name>.json` in a `subscribe/` directory derived as a sibling of the bucket
  directory (overridable via `SUBSCRIBE_*` env). Names are whitelisted and must
  not collide with rule buckets; writes use `bucketWriteAuth`, and the public
  `GET /subscribe/<name>.json` is the only subscribe path exempt from the
  login gate (CORS `*`). Both listeners serve it via `writeRuleSetData`.
- **GeoIP refresh** (`geoip.go`): `POST /rule-set/geoip-refresh` downloads a
  pinned SagerNet `sing-geoip` release, exports `.db` via `sing-box geoip
  export`, reuses `parseRules`/`compileRuleSet`, and writes `rs-cn-ip` /
  `rs-hk-ip` as a pair. Only `cn`/`hk` are accepted; buckets are published but
  never auto-referenced, and auth matches `/publish`.
- **Pool ping** (`pool_ping.go`): `POST /pool/ping` times one TCP handshake per
  target from the 99 host (2.5 s timeout, concurrency 12, max 200 targets),
  returning per-id `ms`/`error`. It is read-only and uses `bucketWriteAuth`;
  UDP-only nodes (masque/quic) typically report "not measurable".
- **VPS REALITY** (`vps_reality.go`): `POST /vps/reality/keypair` generates
  X25519 keypairs (base64url, no padding) locally or derives a public key from
  a supplied private key, plus short_id validation shared with inbound/client
  generation (`sessionOrKeyAuth`). Keys are generated on the 99 host.
- **VPS version / auto-update** (`vps_version.go`, `vps_progress.go`): remote
  probe/upgrade/rollback, update history and live progress, plus a global
  scheduler (`vpsAutoUpdateLoop`) and per-host policy driving rolling updates.

The `/vps/*` family is detailed in [Remote VPS Management](../concepts/remote-vps.md);
router orchestration in [Router Config Apply Flow](../workflows/router-config-apply.md).

## Focused tests

`cd service && go test ./...` pins the expensive-to-break invariants:
`parseRules` schema errors (including the JSON-string form), `safeJoin`
containment, bucket/file and `ROUTER_HOSTS` whitelists, the "未配置路由凭据"
gate keyword, `readJSON` body caps and lenient no-double-write behavior, the
apply script's double health condition, plus dedicated suites for subscribe,
GeoIP, pool ping, REALITY, client icons, backends and public-base rewriting.

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the auth checks referenced above.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
- [Storage & ShareFS](../concepts/storage-sharefs.md) — the storage backends and file port.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the orchestration.
- [Remote VPS Management](../concepts/remote-vps.md) — the /vps/* family in depth.
