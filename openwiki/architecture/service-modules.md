---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service — the full HTTP route table with implementing file per endpoint, the shared httpx.go helper contract, env-driven configuration, startup order, and the deliberate warn-not-exit degradation philosophy.
tags: [go, vault-edit, routes, httpx, degradation, module-map]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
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
  - id: openwiki-source-b63f2d6ad4ad17740164e02d
    resource: repo://service/go.mod
  - id: openwiki-source-4531c2d811b3a940d3784d73
    resource: repo://service/httpx_test.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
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
  - id: openwiki-source-b57b6bd0d88f358d5a3f8db1
    resource: repo://web/console/src/app/util.ts
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Go Service (vault-edit) Module Map

Single package `main`, Go 1.27.4 (`service/go.mod`). Every route is
registered with `http.ServeMux` inside `main()`. The header comment at
the top of `main.go` is the maintained endpoint index, but it drifts:
the `mux.HandleFunc` calls are the behavioral ground truth.

## Middleware chain and gate

The server handler is `subscribePublicGate(mux)`, which wraps
`loginGate(mux)` and punches exactly one hole: `GET|HEAD
/subscribe/<valid-name>.json` is served without a session, because
clients pull subscriptions anonymously. Everything else — including
`/subscribe/list`, `/subscribe/save` and `DELETE /subscribe/<name>` —
goes through the login gate.

`loginGate` itself lets a request past when:

- the path is in `loginPublic` (`/login`, `/health`, `/favicon.ico`,
  `/logout`), or
- a valid session cookie (`sbm_session`) is present, or
- `X-Vault-Key` equals `VAULT_KEY` (constant-time compare in
  `vaultKeyEqual`).

Unauthenticated browser navigations get a 302 to `/login`; API calls
get `401 {"error": ...}`. See
[Auth, Secrets & CORS](../concepts/auth-and-cors.md) for the cookie
signing details. The per-endpoint notes below describe the
*additional* auth each group applies on top of the gate.

Two write-auth helpers are layered on top of the gate:

- `bucketWriteAuth` (buckets.go) — accepts a console-page
  `Origin`/`Referer` on the `allowOrigins` whitelist **or** anything
  `routerAuth(w, r, "")` accepts. Used by bucket create/rename/delete
  and by `/subscribe/save` and `DELETE /subscribe/<name>`.
- `routerAuth` (router_http.go) — accepts `VAULT_KEY` or a secret the
  target router's `clash_api` endorses.

## Route table (endpoint → implementing file)

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | self-check payload; login-exempt |
| `GET/POST /login`, `GET/POST /logout` | login.go | single-password gate, 7-day HMAC cookie |
| `GET /` | main.go | 302 → `/edit/` |
| `GET /edit/`, `GET /static/` | files.go | SPA fallback / Monaco assets, both via `safeJoin` |
| `GET /rule-set/<bucket>.{json,srs}` | files.go | read-only bucket source from the ShareFS backend |
| `DELETE /rule-set/<bucket>.json` | files.go | deletes the `.json` + `.srs` pair; `bucketWriteAuth` |
| `GET /rule-set/index` | buckets.go | live NAS directory listing (name + json/srs size/time) |
| `GET /rule-set/search` | buckets.go | keyword/regex search across all `.json` buckets (server-side, cached reads) |
| `GET/POST /rule-set/duplicates` | buckets_dedup.go | exact-duplicate + wider-rule-covered detection; POST accepts unsaved editor drafts |
| `POST /rule-set/create`, `POST /rule-set/rename` | buckets.go | bucket lifecycle, `.json`+`.srs` moved together |
| `POST /rule-set/geoip-refresh` | geoip.go | download geoip `.db` → `sing-box geoip export` → publish `rs-cn-ip` / `rs-hk-ip` via the publish pipeline |
| `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/<name>` | subscribe.go | subscription store in a sibling directory of the bucket dir |
| `GET /subscribe/<name>.json` | subscribe.go | public read-only, `CORS: *`; the only login-gate exemption |
| `GET /share/health` | share_health.go | file channel + public-URL probe; no extra auth |
| `GET /share/config` | sharecfg.go | masked config read; no extra auth |
| `POST /share/config`, `POST /share/probe`, `POST /share/import` | sharecfg.go | hot storage config; `routerAuth(w, r, "")` |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | rewrite `rule_set` URLs; `routerAuth(w, r, "")` |
| `GET /db/info` | main.go | table counts + recent publishes; no extra auth |
| `/publish` (any method) | publish.go | validate → compile `.srs` → write pair; own auth (see below) |
| `GET /router/config` | router_http.go | read channel; `requireRouter` |
| `GET /router/rules` | rules_summary.go | rule-structure summary |
| `POST /router/rules/simulate` | rules_simulate.go | domain/IP rule-hit simulation; `requireRouter` |
| `GET /router/clients` | router_clients.go | LAN client roster (IP→MAC) |
| `GET /router/apistatus` | router_apistatus.go | sing-box gRPC API runtime data via `sing-box api` CLI over SSH |
| `POST /router/check`, `/router/apply`, `/router/restart` | router_http.go | the restart-bearing write channel |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic replace, **no restart** (e.g. selector `default`) |
| `GET /router/versions`, `/available`, `POST /download|deploy|remove` | version.go (+ version_cache.go) | sing-box release mgmt for routers, musl-aware |
| `GET/POST/DELETE /router/credentials` | router_store.go | SSH creds CRUD (SQLite `routers` table) |
| `POST /router/dns/status|takeover|release` | router_dns.go | DNS takeover: dnsmasq upstream → sing-box local DNS |
| `GET /vps/list`, `POST /vps/save|preview|probe|deploy`, `DELETE /vps` | vps_http.go | VPS ledger + masque one-click deploy |
| `POST /vps/client`, `/vps/clients`, `/vps/sync` | vps_client.go | client-node extraction from the VPS ↔ shared-pool sync |
| `POST /vps/inbound/upsert`, `/vps/inbound/delete` | vps_inbound.go | mutate inbounds/endpoints on a deployed VPS (backup + check + health + auto-restore) |
| `POST /vps/reality/keypair` | vps_reality.go | generate Reality keypairs |
| `GET /vps/versions/available`, `POST /vps/version/probe|upgrade|rollback` | vps_version.go | remote sing-box version mgmt |
| `GET /vps/version/logs` | vps_version.go | upgrade/rollback history |
| `GET /vps/version/progress` | vps_progress.go | live upgrade progress (real bytes, not fake bars) |
| `GET/POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy|run` | vps_version.go | global auto-update scheduler config + per-host policy |
| `GET /ssh/targets`, `POST /ssh/open|input|resize|close`, `GET /ssh/stream` | ssh_console.go | browser terminal; SSE output, registered targets only |
| `GET/POST /backends` | backends.go | console backend tab names+APIs persisted server-side (never keys) |
| `GET/POST /pool` | pool.go | shared node/rule pool persistence (SQLite kv `shared_pool_v2`) |
| `POST /pool/ping` | pool_ping.go | server-side TCP connect latency for pool nodes |
| `GET/POST /client-icons` | client_icons.go | flow-view device icon overrides (SQLite kv) |
| fallback `404` + `OPTIONS` | main.go | preflight handled everywhere; unknown paths get `{"error":"not found"}` |

### Where the header comment and the mux disagree

The route table comment in `main.go` is missing several routes that are
registered in `main()`: `GET/POST /client-icons`, `POST /pool/ping`,
`POST /vps/client`, `POST /vps/clients`, `POST /vps/sync`,
`POST /vps/inbound/upsert`, `POST /vps/inbound/delete`,
`POST /vps/reality/keypair` and `GET /vps/version/progress`. (`GET
/router/apistatus`, `POST /router/rules/simulate`,
`POST /rule-set/geoip-refresh` and the `/subscribe/*` family *are* in
the comment.) When the two disagree, trust the `mux.HandleFunc`
registrations.

### Second listener: the read-only file port

`files_server.go` runs a separate, deliberately minimal `http.ServeMux`
on `filesListen` (from storage config; env default `FILES_LISTEN=:9098`):

- `GET/HEAD /rule-set/<bucket>.{json,srs}` — name whitelisted by
  `rsFileRe`, `CORS: *`, plain-text `http.Error` responses;
- `GET/HEAD /subscribe/<name>.json` — same naming rules as the main
  service, `CORS: *`;
- `GET /health` — minimal `{ok, role:"files", files}`;
- everything else → plain-text 404.

There is no write surface and no auth on that port, so an external
reverse proxy should expose only `:9098` and never `:9099`.

Both listeners answer bucket and subscription bytes through the shared
`writeRuleSetData` helper (`files.go`), so `Content-Type`,
`Cache-Control: no-store`, `Last-Modified`, explicit `Content-Length`
and `HEAD` behaviour are byte-identical on either port.
`filesSrv.apply(addr)` hot-restarts the listener when storage config is
saved: a no-op if the address is unchanged, otherwise a 3-second
graceful shutdown followed by a rebind; a bind failure is only logged.

## httpx.go — the shared helper contract

Every handler is built from the same small set of helpers:

- `writeJSON(w, code, v)` — marshals, sets `Content-Type:
  application/json; charset=utf-8`, sets an **explicit
  `Content-Length`** (so scripts can assert on it), then writes.
- `fail(w, code, msg)` — always shapes errors as `{"error": msg}`,
  which the console's `errMsg()` parses. Do not invent another error
  shape.
- `setCors(h, origin)` / `preflight(w, r)` — `Access-Control-Allow-Origin`
  is echoed **only** for origins in `allowOrigins`; the fixed
  `Access-Control-Allow-Headers` (`Content-Type,X-Vault-Key,X-Router-Key`),
  `Access-Control-Allow-Methods` and `Cache-Control: no-store` are set
  unconditionally. `preflight` answers `OPTIONS` with 204 and returns
  `true` so the handler can bail out immediately.
- `safeJoin(base, rel)` — containment guarantee: `Clean("/"+rel)` first,
  then a prefix check; the invariant "the result never escapes base" is
  unit-tested in `service_test.go`.
- `readJSON(w, r, v)` / `readJSONLenient(w, r, v)` — both decode
  through `io.LimitReader` with a 16 MB cap (`jsonBodyMax`). The strict
  variant writes `400 {"error":"bad body"}` and returns `false`; the
  lenient variant writes **nothing** so handlers with optional bodies
  (e.g. `/router/restart`) can produce a more specific error without
  double-writing the response.
- `sessionOrKeyAuth(w, r)` — session cookie or `X-Vault-Key`; used by
  `/vps/*`, `/ssh/*`, `/pool*`, `/backends`, `/client-icons` and the
  dedup endpoint.
- `vaultKeyEqual`, `sha256Hex`, `sha256BytesHex`, `trunc`, `truncOut`,
  `parseIntPrefix`, `randomToken`, `errText`, `errSuffix`.

## Config (config.go) — static env vars and whitelists

`config.go` reads everything from the environment (systemd injects
`/etc/vault-edit.env`; no secret is compiled in):

| Var | Default | Note |
|---|---|---|
| `LISTEN` | `:9099` | main listener, LAN only |
| `PAGE_DIR` | `/usr/local/share/vault-edit/edit` | Angular console build |
| `STATIC_DIR` | `/usr/local/share/vault-edit/static` | Monaco and other assets |
| `SINGBOX` | `/usr/local/bin/sing-box` | local binary used to compile `.srs` |
| `VAULT_KEY` | *(none)* | empty ⇒ fatal at startup |

Whitelists living in the same file:

- `allowOrigins` — exactly the two console origins
  (`http://192.168.31.99:9099`, `http://10.1.1.99:9099`); must stay in
  sync with the frontend's `PAGE_ORIGINS`.
- `bucketRe` = `^(rs-[a-z0-9-]+|bard-domains)$`; `rsFileRe` is the same
  alternation with a `\.(json|srs)$` suffix.
- `ruleKeys` — `/publish` accepts only `domain`, `domain_suffix`,
  `domain_keyword`, `ip_cidr`; full route rules go through the config
  tab.

`FILES_LISTEN` is *not* in `config.go`: it is read by
`defaultFilesListen()` in `files_server.go` and becomes the default
value of the runtime-mutable `filesListen` storage field. Router-side
paths (`ROUTER_CONFIG/SINGBOX/INIT/CLASH_PORT`) and version-cache vars
live in their owning files (`router_ssh.go`, `version_cache.go`).

## Startup order and the degradation philosophy

`main()` (`service/main.go`) runs in this order:

1. `VAULT_KEY` empty → `log.Fatal`. **This is the only fatal path.**
2. `dbHealthy()` — opens SQLite, creates tables, runs the one-time
   legacy `share.json` / `routers.json` import; failure is a warning.
3. `loadLogin()` — reads `/etc/vault-edit/login.json` (created with the
   default password on first start). A present-but-broken file
   (unparseable, or empty password) **fails closed**: a random
   never-persisted password is used, so page login always fails while
   `/health` and the `X-Vault-Key` script/publish path keep working.
4. Background goroutines: `sshJanitor()` (SSH console session reaping)
   and `vpsAutoUpdateLoop()` (remote sing-box auto-update scheduler).
5. `applyShareConfig(loadShareConfig())` — storage config from the
   SQLite `kv` row `shareConfig`, falling back to env defaults
   (`SHARE_MODE` smb|sftp|local, `SMB_*`, `SFTP_*`, `SHARE_LOCAL_DIR`,
   `PUBLIC_BASE`, `FILES_LISTEN`, `HEALTH_SAMPLE`).
6. `filesSrv.apply(currentShareCfg().FilesListen)` — a bind failure is
   only logged.
7. One probe of `currentShareFS().List()` — a failure is only logged
   (the publish path later answers 503).
8. Register all routes and `ListenAndServe`.

Because only step 1 exits, a degraded process is normal: `/health`
exposes `dbOK`/`dbError`, `shareReady`/`shareError`, `routersReady`,
the file-port address and the share description, and
`GET /share/health` runs the deeper file-channel + public-URL probe
(`probeShare`, which also backs `POST /share/probe`). Scripts such as
`deploy_service.sh` and `check.sh` observe problems there rather than
from the process exit code.

The HTTP server sets `ReadHeaderTimeout` 15 s, `ReadTimeout` 2 min and
`IdleTimeout` 120 s, and deliberately sets **no `WriteTimeout`**:
`/router/apply` and `/router/versions/deploy` are long synchronous
requests (backup → replace → restart → health check, tens of seconds to
minutes) and a blanket write timeout would cut a legitimate deploy in
half.

## Hot-config and hot-restart semantics

- `POST /share/config` persists the config and immediately hot-swaps
  the global `ShareFS` through `applyShareConfig` (atomic reference
  swap; the old backend is closed, the subscribe backend cache is
  dropped so it rebuilds lazily), then hot-restarts the file listener
  via `filesSrv.apply` and returns a fresh probe result in the same
  response. Password fields left blank keep the stored value
  (`keepStoredPasswords`).
- `POST /share/probe` runs the same `probeShare` against a candidate
  config without persisting it.

## The three persistence-backed UI stores

Three console features persist on the admin host instead of browser
localStorage:

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `/backends` | kv `ui_backends`; each save also syncs `routers.name` |
| Shared node/rule pool (cross-router) | `/pool` | kv `shared_pool_v2` (frontend migrates legacy localStorage on first fetch) |
| Flow-view device icon overrides | `/client-icons` | kv `client_icons_v1` (max 2000 entries) |

## Focused tests worth knowing

`service/service_test.go` pins the pure-function contracts that other
code depends on: `parseRules` (including the JSON-string form and every
error string), the `safeJoin` containment property, the bucket/file
whitelists, `cleanLine`, `trunc`, the `ROUTER_HOSTS` default whitelist,
and the "未配置路由凭据" error text that the console's connection gate
keys on. `service/httpx_test.go` pins the 16 MB body cap on both
`readJSON` and `readJSONLenient` plus the no-double-write guarantee.
Other suites cover storage config (`sharecfg_test.go`), subscriptions
(`subscribe_test.go`), the SSH console (`ssh_console_test.go`), SQLite
file permissions (`db_perm_test.go`) and the rule-hit simulation
engine (`rules_sim_match_test.go`).

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Console Frontend](console-frontend.md) — the SPA these endpoints serve.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the login gate and `allowOrigins`.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
- [Storage & ShareFS](../concepts/storage-sharefs.md) — the backends behind `/share/*`.
- [Rule-Set Buckets](../concepts/rule-set-buckets.md) — bucket naming and lifecycle.
- [Publish a Rule Bucket](../workflows/publish-rule-bucket.md) — the `/publish` pipeline.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the `/router/*` orchestration.
- [Storage Rewire & Public Rules](../workflows/storage-rewire-public-rules.md) — `/public/rules/*`.
- [Remote VPS Management](../concepts/remote-vps.md) — the `/vps/*` family in depth.
