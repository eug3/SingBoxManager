---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service — the authoritative HTTP route table with implementing file per endpoint, the shared httpx.go handler conventions, env configuration and whitelists, startup order with warn-not-exit degradation, the server-persisted console stores, and the read-only file port.
tags: [go, vault-edit, routes, httpx, degradation, module-map]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Go Service (vault-edit) Module Map

One binary, one Go package (`main`, Go 1.27.4 — `service/go.mod`), two
listeners: the admin port (`LISTEN`, `:9099`) behind a site-wide login
gate, and the read-only file port (`FILES_LISTEN`, `:9098`) for public
bucket/subscription reads.

The header comment in `main.go` (lines 7–73) is a maintained index of
the routes and their implementing files, but it lags the code in
places: `POST /pool/ping`, `GET|POST /client-icons`,
`POST /vps/client|clients|sync`, `POST /vps/inbound/*`,
`POST /vps/reality/keypair` and `GET /vps/version/progress` are
registered in `main()` without being listed there. **The
`mux.HandleFunc` registrations in `main()` (lines 121–269) are the
behavioral ground truth**, and the tables below are rebuilt from them.

## Request chain and listeners

```mermaid
flowchart TD
    C["browser or script"] --> A["admin port 9099"]
    C --> F["file port 9098"]
    A --> G{"subscribePublicGate: GET or HEAD of /subscribe name.json"}
    G -->|yes| M[mux]
    G -->|no| L{"loginGate: session cookie or X-Vault-Key or loginPublic path"}
    L -->|pass| M
    L -->|browser navigation| R["302 to /login"]
    L -->|API call| E["401 JSON"]
    M --> H["handler plus per-group auth"]
    F --> FM["filesMux: GET and HEAD only, rule-set and subscribe plus health"]
```

*The two listeners and the wrapper chain in front of the admin mux
(`main.go`, `subscribe.go`, `login.go`, `files_server.go`).*

Every admin-port request passes `subscribePublicGate` → `loginGate`:
a valid session cookie or a correct `X-Vault-Key` passes, as do the
`loginPublic` paths (`/login`, `/health`, `/favicon.ico`, `/logout`).
The single data-path exemption is `GET|HEAD /subscribe/<name>.json`.
The per-endpoint notes below describe the *additional* auth each group
applies; the full credential model is in
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

## Route table (endpoint → implementing file)

### Health, session, console shell

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | degraded-state payload: `dbOK`/`dbError`, `shareReady`/`shareError`/`shareFiles`, `routersReady`, `files` (file-port addr), `shareMode`, `page`, `static`; login-exempt, which is why deploy/check scripts can assert on it |
| `GET /login`, `POST /login` | login.go | single-password gate, HMAC cookie (default 7 days) |
| `GET|POST /logout` | login.go | clears the cookie |
| `GET /{$}` | main.go | 302 → `/edit/` |
| `GET /edit/` | files.go | Angular SPA with `index.html` fallback, `no-store` |
| `GET /static/` | files.go | Monaco and other local assets, `safeJoin` + 24 h cache |
| `/` fallback | main.go | answers OPTIONS preflight, else 404 JSON |

### Rule buckets

| Endpoint | File | Notes |
|---|---|---|
| `GET /rule-set/index` | buckets.go | live directory listing (name + json/srs size/time) |
| `GET /rule-set/search` | buckets.go | server-side keyword/regex search across `.json` buckets; `sessionOrKeyAuth` |
| `GET|POST /rule-set/duplicates` | buckets_dedup.go | exact-duplicate + wider-rule-covered detection; POST accepts unsaved drafts; `sessionOrKeyAuth` |
| `POST /rule-set/create`, `POST /rule-set/rename` | buckets.go | `bucketWriteAuth`; `.json` + `.srs` moved together; 409 on collision |
| `GET /rule-set/<bucket>.{json,srs}` | files.go (`serveRuleSet`) | `rsFileRe` whitelist, `no-store`, shared `writeRuleSetData` |
| `DELETE /rule-set/<bucket>.json` | files.go | `bucketWriteAuth`; deletes the `.json` + `.srs` pair, per-file errors collected |
| `POST /rule-set/geoip-refresh` | geoip.go | pinned SagerNet `geoip*.db` → `sing-box geoip export` → `parseRules`/`compileRuleSet` → pair write to `rs-cn-ip` / `rs-hk-ip`; auth same as `/publish`; publishes only, never touches router config |

### Subscriptions (`subscribe.go`)

| Endpoint | File | Notes |
|---|---|---|
| `GET /subscribe/list` | subscribe.go | list names/sizes/times plus public URLs; `bucketWriteAuth` |
| `POST /subscribe/save` | subscribe.go | write `<name>.json` (`overwrite` gate, 409 if exists); `bucketWriteAuth` |
| `DELETE /subscribe/<name>` | subscribe.go | delete `<name>.json`; `bucketWriteAuth` |
| `GET|HEAD /subscribe/<name>.json` | subscribe.go (`serveSubscribe`) | the only login-exempt data path; `CORS *`; `writeRuleSetData` headers |

### Storage config and public base

| Endpoint | File | Notes |
|---|---|---|
| `GET /share/health` | share_health.go | file-channel + public-URL probe (`probeShare`) |
| `GET /share/config` | sharecfg.go | read current config, passwords masked as `passSet` |
| `POST /share/config` | sharecfg.go | `routerAuth(w,r,"")`; persist + hot-swap `ShareFS` + hot-restart file listener |
| `POST /share/probe` | sharecfg.go | `routerAuth(w,r,"")`; try a candidate config without saving |
| `POST /share/import` | sharecfg.go | `routerAuth(w,r,"")`; copy buckets into the local directory |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | `routerAuth(w,r,"")`; rewrite `type=remote` `rule_set[].url` |

### Database info and publish

| Endpoint | File | Notes |
|---|---|---|
| `GET /db/info` | main.go | table row counts + 5 most recent publishes; no handler-level auth |
| `POST /publish` (registered as `/publish`, all methods) | publish.go | same-origin page **or** `X-Vault-Key`; validate → compile → pair write |

### Router read channel

| Endpoint | File | Notes |
|---|---|---|
| `GET /router/config` | router_http.go | full `config.json` + sha256 for optimistic locking |
| `GET /router/rules` | rules_summary.go | rule structure summary |
| `POST /router/rules/simulate` | rules_simulate.go (+ `rules_sim_match.go`) | read-only domain/IP hit simulation; prefers the console's unsaved draft config |
| `GET /router/clients` | router_clients.go | LAN client roster (IP → MAC) |
| `GET /router/apistatus` | router_apistatus.go | sing-box gRPC API runtime data; degrades to HTTP 200 + `err` |

### Router write channel

| Endpoint | File | Notes |
|---|---|---|
| `POST /router/check`, `POST /router/apply`, `POST /router/restart` | router_http.go | restart-bearing path; `requireRouter` = `pickRouter` then `routerAuth` |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic replace, **no restart** |
| `POST /router/dns/status|takeover|release` | router_dns.go | dnsmasq upstream → sing-box local DNS |
| `GET /router/versions`, `GET /router/versions/available`, `POST /router/versions/download|deploy|remove` | version.go (+ `version_cache.go`) | sing-box release mgmt, musl-aware |
| `GET|POST|DELETE /router/credentials` | router_store.go | SSH creds CRUD in the `routers` table; never echoes passwords |

### Remote VPS

| Endpoint | File | Notes |
|---|---|---|
| `GET /vps/list`, `POST /vps/save|preview|probe|deploy`, `DELETE /vps` | vps_http.go | ledger + masque one-click deploy; `sessionOrKeyAuth` |
| `POST /vps/client`, `POST /vps/clients`, `POST /vps/sync` | vps_client.go | client-node extraction and the VPS ↔ shared-pool sync; `sessionOrKeyAuth` |
| `POST /vps/inbound/upsert`, `POST /vps/inbound/delete` | vps_inbound.go | mutate inbounds/endpoints on a deployed VPS (backup + check + health + auto-restore); `sessionOrKeyAuth` |
| `POST /vps/reality/keypair` | vps_reality.go | X25519 keypair for VLESS+REALITY, generated on the admin host; `sessionOrKeyAuth` |
| `GET /vps/versions/available`, `POST /vps/version/probe|upgrade|rollback`, `GET /vps/version/logs` | vps_version.go | remote sing-box version management; `sessionOrKeyAuth` |
| `GET /vps/version/progress` | vps_progress.go | live upgrade progress; `sessionOrKeyAuth` |
| `GET|POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy|run` | vps_version.go | scheduler config + per-host policy + sweep; `sessionOrKeyAuth` |

### SSH console, console stores, pool

| Endpoint | File | Notes |
|---|---|---|
| `GET /ssh/targets`, `POST /ssh/open|input|resize|close`, `GET /ssh/stream` | ssh_console.go | browser terminal (SSE out + POST in); `sessionOrKeyAuth`; targets limited to `routers` + `vps` rows |
| `GET|POST /backends` | backends.go | console backend tab names + API URLs in kv; `sessionOrKeyAuth` |
| `GET|POST /pool` | pool.go (+ `pool_vps.go`) | shared node/rule pool in kv; `sessionOrKeyAuth` |
| `POST /pool/ping` | pool_ping.go | server-side TCP latency probe for pool nodes; `bucketWriteAuth` |
| `GET|POST /client-icons` | client_icons.go | flow-view device icon overrides in kv; `sessionOrKeyAuth` |

Deep-subsystem behavior (simulation, subscriptions, VPS, SSH,
router versions) is documented on the pages linked at the end; this
page only pins the module boundaries and auth shape.

## `bucketWriteAuth` — the bucket-write composite auth

Bucket create/rename/delete, all three subscription writes and
`POST /pool/ping` use `bucketWriteAuth` (`buckets.go`): a console
same-origin request (Origin/Referer in `allowOrigins`, same rule as
`/publish`) passes, otherwise `routerAuth(w, r, "")` is required —
i.e. `VAULT_KEY` or a secret any configured router's `clash_api`
endorses. Router clash secrets are therefore accepted for these
writes, but never for `/publish` itself.

## httpx.go conventions every handler reuses

`writeJSON` (explicit `Content-Length`), `fail` (`{"error": ...}` —
the frontend `errMsg()` contract), `setCors`/`preflight` (ACAO only
for `allowOrigins`, fixed allow-headers `Content-Type,X-Vault-Key,X-Router-Key`
and methods, `no-store`; OPTIONS → 204), `safeJoin` (containment via
`Clean("/"+rel)` + prefix check), `readJSON` / `readJSONLenient`
(16 MB `jsonBodyMax` cap; the lenient variant writes nothing so
optional-body endpoints like `/router/restart` don't double-write),
`sessionOrKeyAuth`, `vaultKeyEqual` (constant time),
`sha256Hex`/`sha256BytesHex`, `trunc`/`truncOut`, `parseIntPrefix`,
`errText`/`errSuffix`. `httpx_test.go` pins the body cap for both
readers and `service_test.go` pins the `safeJoin` containment
invariant.

The admin `http.Server` sets `ReadHeaderTimeout: 15s`,
`ReadTimeout: 2m`, `IdleTimeout: 120s` and deliberately **no
`WriteTimeout`**: `/router/apply` and `/router/versions/deploy` are
synchronous multi-minute requests that a blanket write timeout would
sever mid-deploy.

## Config: `config.go` and the env vars owned by other files

`config.go` is the single source of the process-wide defaults and the
whitelists: `LISTEN` (`:9099`), `PAGE_DIR`, `STATIC_DIR`, `SINGBOX`
(`/usr/local/bin/sing-box`), `VAULT_KEY` (read with **no default**;
empty = fatal at startup), `allowOrigins` (exactly the two console
page origins, to be kept in sync with the frontend `PAGE_ORIGINS`),
`bucketRe` = `^(rs-[a-z0-9-]+|bard-domains)$`, `rsFileRe` adding the
`.json`/`.srs` suffix, and `ruleKeys` restricting `/publish` to
`domain`, `domain_suffix`, `domain_keyword`, `ip_cidr`.

Other env vars live with the file that owns them:

| Env vars | Owning file |
|---|---|
| `FILES_LISTEN` (`:9098`) | `files_server.go` (`defaultFilesListen`) |
| `SHARE_MODE`, `SMB_*`, `SFTP_*`, `SHARE_LOCAL_DIR`/`SHARE_DIR`, `PUBLIC_BASE`, `HEALTH_SAMPLE`, `SHARE_CONFIG` | `sharecfg.go` (`defaultShareConfig`) |
| `SUBSCRIBE_BASE`, `SUBSCRIBE_SUBDIR`, `SUBSCRIBE_STORE_PATH` | `subscribe.go` / `sharecfg.go` |
| `DB_FILE` (`/etc/vault-edit/sbm.db`) | `db.go` |
| `LOGIN_FILE` (`/etc/vault-edit/login.json`) | `login.go` |
| `ROUTER_CLASH_PORT` (`9090`), `ROUTER_CONFIG`, `ROUTER_SINGBOX`, `ROUTER_INIT` | `router_http.go` / `router_ssh.go` |
| `ROUTER_HOSTS`, `ROUTERS_FILE` | `router_store.go` |
| `SINGBOX_CACHE`, `SINGBOX_MIRRORS`, `SINGBOX_GH_TOKEN` | `version_cache.go` |

Storage settings are runtime-mutable with a fixed precedence: a
`shareConfig` row in the SQLite `kv` table wins; with no row (or
unparseable JSON) the env defaults from `defaultShareConfig()` apply,
so env-only deployments keep working. `normalizeShareConfig` fills
blank fields from those defaults, and a blank password on save means
"keep the stored one".

`POST /share/config` persists the config and immediately hot-swaps
the global `ShareFS` via `applyShareConfig` (atomic reference swap,
old backend closed; the subscription backend cache is dropped and
rebuilt on next use), then hot-restarts the file listener through
`filesSrv.apply`.

## The second listener: read-only file port (`files_server.go`)

`filesMux` mounts only:

| Path | Behaviour |
|---|---|
| `GET|HEAD /rule-set/<bucket>.{json,srs}` | `rsFileRe` whitelist, read through `currentShareFS()`, `CORS *`, plain-text errors, other methods 405 |
| `GET|HEAD /subscribe/<name>.json` | `validSubscribeName` whitelist, read through `currentSubscribeFS()`, `CORS *` |
| `GET /health` | `{ok, role:"files", files}` (+ `error` on share failure) |
| anything else | plain-text 404, so `/edit`, `/router/*` and `/publish` can never leak on this port |

Both listeners answer through `writeRuleSetData`, so bytes and headers
(`no-store`, `Last-Modified`, explicit `Content-Length`, HEAD without
body) are identical on either port. `filesSrv.apply` is a no-op when
the address is unchanged; otherwise it shuts the old listener down
with a 3-second grace period and rebinds, and bind failures are only
logged (returned as an error for the caller to log). Because the
management surface is on `:9099` only, a reverse proxy should expose
the file port, never the admin port.

## Subscriptions — the one anonymous data path

Subscriptions are client sing-box configs stored as `<name>.json` in a
directory *sibling* to the bucket directory (derived from the current
storage config by `subscribeShareConfig`: SMB `WebEdit/rule-set` →
`WebEdit/subscribe`, same rewrite for SFTP and local; `SUBSCRIBE_SUBDIR`
renames it, `SUBSCRIBE_STORE_PATH` overrides it outright). Names must
match `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`, must not collide
(case-insensitively) with a bucket name or the reserved `manifest`, and
the config must carry `outbounds`. Writes go through `bucketWriteAuth`;
reads through `serveSubscribe` are anonymous and `CORS *`
(`GET|HEAD /subscribe/<name>.json` is the only path `subscribePublicGate`
forwards around `loginGate`), and the file port serves the same path
under the same rules. Legacy subscriptions were migrated lazily out of
the bucket directory the first time `/subscribe/list` runs per storage
configuration.

## Startup order & degradation philosophy (`main()`)

1. **`VAULT_KEY` empty → `log.Fatal`** — the only fatal exit in the
   process;
2. `dbHealthy()` opens the lazy `sync.Once` SQLite singleton (create
   schema, chmod, one-time import of legacy `share.json` /
   `routers.json`) — failure logs `SQLite 不可用` and the service
   continues;
3. `loadLogin()` reads `/etc/vault-edit/login.json` (created with the
   default password on first start); an unreadable/broken/empty config
   is **fail-closed** (random unlogged password, page login
   impossible) but does **not** exit — `/health` and the
   `X-Vault-Key` script/publish chain keep working;
4. goroutines `sshJanitor()` (terminal session reaping) and
   `vpsAutoUpdateLoop()` (remote VPS sing-box auto-update scheduler);
5. `applyShareConfig(loadShareConfig())` hot-installs the bucket
   backend;
6. `filesSrv.apply(currentShareCfg().FilesListen)` starts the read-only
   file port — a failure is a warning only;
7. one pre-flight `currentShareFS().List()` probe — a failure is a
   warning only, and `/publish` will return 503 until storage recovers;
8. build the mux, register routes, wrap it in
   `subscribePublicGate(loginGate(mux))`, and listen with the timeouts
   above.

Only the missing `VAULT_KEY` exits. Everything else runs degraded and
surfaces through `GET /health` (dbOK/dbError, shareReady/shareError,
routersReady, `files` listener address, `share` description) and
`GET /share/health` (the deeper file-channel + public-URL probe), which
is how scripts such as `deploy_service.sh` and `check.sh` observe
problems on a warn-not-exit service.

## The server-persisted console stores

Console state that must survive a browser change lives on the admin
host instead of localStorage:

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `/backends` | kv `ui_backends`; each save also syncs `routers.name` for matching hosts |
| Shared node/rule pool (cross-router) | `/pool` | kv `shared_pool_v2` (frontend migrates legacy localStorage on first fetch); managed VPS nodes are projected read-only as `vps:<host>` entries from the VPS ledger and stripped again on save, so the ledger stays the single source of truth |
| Flow-view device icon overrides | `/client-icons` | kv `client_icons_v1` (allowed values `pc`/`phone`/`tablet`/`router`, `auto` drops the entry, max 2000 entries) |
| Storage config (bucket backend, public base, file port) | `/share/config` | kv `shareConfig` (see above) |

`POST /pool/ping` complements the pool: it measures TCP connect latency
from the admin host for up to 200 targets (12 concurrent, 2.5 s
timeout), is read-only, and never touches storage or config.

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential checks referenced above.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — `db.go`, the six tables and the kv keys.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what the bucket endpoints write.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the backend behind `currentShareFS()`.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the `/publish` and geoip-refresh chain.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the restart-bearing write path.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — `/share/config` hot swap and URL rewrite.
- [Remote VPS Management](../concepts/remote-vps.md) — the `/vps/*` family in depth.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how `/health` and `/share/health` are asserted.
- [Deployment & Release Units](../operations/deployment.md) — the unit, env file and deploy assertions.
