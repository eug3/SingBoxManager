---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service vault-edit — its authoritative HTTP route table with implementing file per endpoint, shared httpx helpers, env-driven configuration, startup order and warn-not-exit degradation, and the persistence-backed UI stores.
tags: [go, vault-edit, routes, httpx, degradation, module-map]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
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
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Go Service (vault-edit) Module Map

`vault-edit` is one Go package (`package main`, module `singboxmanager/vault-edit`,
Go 1.27.4 in `service/go.mod`). Every handler lives in that same package, spread
across files; `main.go` registers them all on a single `http.ServeMux` and is the
single entrypoint. The header comment in `main.go` is the maintained human-facing
route table, but the `mux.HandleFunc` calls in `main()` are behavioral ground truth
when comment and code disagree — for example `GET /router/apistatus` is listed in
the header and registered in code, while other endpoints such as
`/vps/reality/keypair`, `/vps/sync`, `/pool/ping` and `/client-icons` are registered
in code but absent from the header comment. Route patterns with method prefixes
(`"GET /health"`, `"POST /publish"`, etc.) use Go 1.22+ method-aware matching.

All routes go through the global login gate (see
[Auth, Secrets & CORS](../concepts/auth-and-cors.md)): `main()` wraps the mux in
`subscribePublicGate`, which opens exactly one anonymous hole — `GET/HEAD
/subscribe/<name>.json` (client-side rule subscriptions) — and otherwise delegates
to `loginGate`. The gate admits a valid session cookie or `X-Vault-Key`; HTML
navigation to unauthenticated pages is redirected to `/login`, API calls get a 401
JSON error. The per-group notes below describe the *additional* authorization each
handler applies on top of that gate.

## Route table (endpoint → implementing file)

Reconstructed from the header comment in `main.go` and the actual `mux.HandleFunc`
registrations in `main()`; `main.go` itself owns the inline handlers (`/health`,
`/`, `/db/info`) and the catch-all 404/OPTIONS.

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | self-check payload for check/deploy scripts; login-exempt at the gate but reports degraded state |
| `GET /login`, `POST /login`, `GET|POST /logout` | login.go | single-password gate, 7-day HMAC cookie |
| `GET /` | main.go | 302 → `/edit/` (`GET /{$}`) |
| `GET /edit/`, `GET /static/` | files.go | Angular SPA fallback (noindex/no-store) / local Monaco assets (24h cache) |
| `GET /rule-set/index`, `GET /rule-set/search` | buckets.go | live bucket listing and server-side keyword/regex search across `.json` buckets |
| `GET\|POST /rule-set/duplicates` | buckets_dedup.go | exact-duplicate + coverage detection; POST accepts unsaved editor drafts |
| `POST /rule-set/create`, `POST /rule-set/rename` | buckets.go | bucket lifecycle; `.json`+`.srs` moved together; `bucketWriteAuth` |
| `GET /rule-set/<bucket>.{json,srs}` | files.go | read-only bucket source (`rsFileRe` whitelist); also served on the public port |
| `DELETE /rule-set/<bucket>.json` | files.go | deletes `.json`+`.srs`; `bucketWriteAuth` |
| `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/<name>` | subscribe.go | subscription registry (name/size/time/public URL); writes via `bucketWriteAuth` |
| `GET /subscribe/<name>.json` | subscribe.go | public read-only subscription; the one gate exception (`subscribePublicGate`) |
| `GET /share/health` | share_health.go | file-channel + public-URL probe (`probeShare`) for the top-bar status dot |
| `GET\|POST /share/config` | sharecfg.go | read (masked) / save-and-hot-apply storage config; writes require `routerAuth(w,r,"")` |
| `POST /share/probe`, `POST /share/import` | sharecfg.go | candidate-config dry-run probe; copy buckets to local dir |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | rewrite `type=remote` rule_set URLs; apply via per-router config channel |
| `GET /db/info` | main.go | table counts + recent publishes (`dbStats` + `recentPublishes`) |
| `POST /publish` (registered as `/publish`, all methods) | publish.go | validate → compile `.srs` → write `.json`+`.srs` pair |
| `POST /rule-set/geoip-refresh` | geoip.go | fetch official GeoIP `.db`, export via sing-box, publish `rs-cn-ip`/`rs-hk-ip` |
| `GET /router/config` | router_http.go | read full `config.json` + sha256 |
| `GET /router/rules` | rules_summary.go | rule-structure summary for the config editor |
| `GET /router/clients` | router_clients.go | LAN client roster (IP→MAC) |
| `GET /router/apistatus` | router_apistatus.go | sing-box gRPC API runtime status via SSH CLI |
| `POST /router/check`, `POST /router/apply`, `POST /router/restart` | router_http.go | router-side check; backup/replace/restart/health/rollback; restart-only |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic write, **no restart** (e.g. selector `default`) |
| `POST /router/dns/status\|takeover\|release` | router_dns.go | DNS takeover: dnsmasq upstream → sing-box local DNS |
| `GET\|POST\|DELETE /router/credentials` | router_store.go | SSH creds CRUD (SQLite `routers` table; `ROUTER_HOSTS` whitelist) |
| `GET /router/versions`, `/router/versions/available`, `POST /router/versions/download\|deploy\|remove` | version.go | sing-box release cache + router deploy, musl-aware |
| `GET /vps/list`, `POST /vps/save\|preview\|probe\|deploy` | vps_http.go | VPS ledger + masque one-click deploy |
| `DELETE /vps?host=` | vps_http.go | delete ledger row only (does not uninstall remote) |
| `POST /vps/client`, `POST /vps/clients` | vps_client.go | client-node extraction from a deployed VPS |
| `POST /vps/sync` | vps_client.go | sync shared-pool node edits back to the VPS ledger (optional remote apply) |
| `POST /vps/inbound/upsert`, `POST /vps/inbound/delete` | vps_inbound.go | mutate inbounds/endpoints on a deployed VPS (backup + check + health + auto-restore) |
| `POST /vps/reality/keypair` | vps_reality.go | generate a REALITY keypair (or derive public key from a private key) |
| `GET /vps/versions/available`, `POST /vps/version/probe\|upgrade\|rollback` | vps_version.go | remote sing-box version management |
| `GET /vps/version/logs`, `GET /vps/version/progress` | vps_version.go / vps_progress.go | update history + live upgrade progress |
| `GET\|POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy\|run` | vps_version.go | global auto-update scheduler config + per-host policy |
| `GET /ssh/targets`, `POST /ssh/open\|input\|resize\|close`, `GET /ssh/stream` | ssh_console.go | browser terminal; SSE output, registered targets only |
| `GET\|POST /backends` | backends.go | console backend tab names+API URLs persisted server-side (never keys) |
| `GET\|POST /pool` | pool.go | shared node/rule pool persistence (SQLite kv `shared_pool_v2`) |
| `POST /pool/ping` | pool_ping.go | server-side TCP latency probe of pooled nodes (≤200 targets, 12 concurrent) |
| `GET\|POST /client-icons` | client_icons.go | flow-view device icon overrides (SQLite kv `client_icons_v1`) |
| fallback 404 + OPTIONS | main.go | unmatched routes return `{"error":"not found"}`; `preflight` answers OPTIONS 204 |

Group-level authorization (all on top of the login gate):

- `/router/*`, `/public/rules/*`, `/share/config|probe|import` use `routerAuth`: a
  request passes with the service's `VAULT_KEY` or with a secret the target
  router's clash_api accepts. `routerKeyValid` probes the router's `GET /version`
  with a Bearer token against `ROUTER_CLASH_PORT` (default `9090`, 5s client); with
  an empty host, `routerAuth(w,r,"")` accepts a key endorsed by *any* configured
  router. `/router/*` handlers call `pickRouter` **before** authenticating because
  the `未配置路由凭据` 400 text is a console connection-gate trigger keyword.
  Router credentials can only be stored for hosts in the `ROUTER_HOSTS` whitelist
  (defaults `192.168.31.32` and `172.16.8.1`), so the service cannot become an
  arbitrary SSH jump host.
- `/publish` and `/rule-set/geoip-refresh` use a deliberately lighter rule: a
  same-origin console request (Origin or Referer in `allowOrigins`) passes without
  a key; scripts must send `X-Vault-Key` equal to `VAULT_KEY`. Router clash secrets
  are never accepted here.
- Bucket writes (`/rule-set/create|rename`, `DELETE /rule-set/<bucket>.json`),
  `/subscribe/*` writes and `/pool/ping` use `bucketWriteAuth` (same-origin console
  or a valid router/VAULT key). The persistence-backed UI stores (`/backends`,
  `/pool`, `/client-icons`) and `/vps/*` + `/ssh/*` use `sessionOrKeyAuth` (login
  cookie or `X-Vault-Key`).

### Second listener (read-only file port)

`files_server.go` runs a separate, deliberately minimal listener (`FILES_LISTEN`,
default `:9098`) that mounts only `GET/HEAD /rule-set/<bucket>.{json,srs}`,
`GET/HEAD /subscribe/<name>.json` and `GET /health`; every other path is a plain
404, so `/edit`, `/router/*` and `/publish` can never leak there. Bucket/subscribe
names are whitelisted (`rsFileRe` / `validSubscribeName`), CORS is open (`*`), and
errors are plain text. Both listeners share `writeRuleSetData`, so bucket bytes and
headers (no-store, Last-Modified, explicit Content-Length, HEAD handling) are
identical on either port. `filesSrv.apply` hot-restarts this listener when storage
config is saved: a no-op if the address is unchanged, otherwise a 3-second graceful
shutdown and rebind, with bind failures only logged. Operationally, expose only
`:9098` to the public reverse proxy, never `:9099`.

## httpx.go conventions every handler reuses

`writeJSON` (JSON with explicit `Content-Type` and `Content-Length`), `fail`
(`{"error": ...}` — the frontend `errMsg()` contract in `web/console/src/app/util.ts`),
`setCors`/`preflight` (ACAO only for `allowOrigins`, fixed Allow-Headers/Methods,
`no-store`, OPTIONS → 204), `safeJoin` (containment via `Clean("/"+rel)` plus a
prefix check; the "result never escapes base" invariant is pinned by
`service_test.go`), `readJSON` / `readJSONLenient` (both capped by
`jsonBodyMax = 16 << 20`, i.e. 16 MB; the lenient variant avoids double-writing a
400 on optional bodies), `sessionOrKeyAuth` (login cookie or `X-Vault-Key`),
`sha256Hex`, `trunc` (keep the tail of long output) and `parseIntPrefix` (`"94 MB"`
→ 94). `readJSON` centralizes the body cap that was once applied to only two
handlers — an unbounded body could otherwise exhaust the 99's memory.

## Config — env vars and whitelists

`config.go` is the single source of the service's static env configuration and
whitelists: `LISTEN` (default `:9099`), `PAGE_DIR`, `STATIC_DIR` and `SINGBOX`
have production defaults; `VAULT_KEY` is read with no default (empty is fatal at
startup); `allowOrigins` holds exactly the two console origins
(`http://192.168.31.99:9099` and `http://10.1.1.99:9099`); `bucketRe` enforces
`^(rs-[a-z0-9-]+|bard-domains)$` and `rsFileRe` adds `.json`/`.srs`; `ruleKeys`
restricts `/publish` to the `domain`/`domain_suffix`/`domain_keyword`/`ip_cidr`
buckets. Router-side paths (`ROUTER_CONFIG/SINGBOX/INIT/CLASH_PORT`,
`ROUTER_HOSTS`) and the version-cache settings live in their owning files
(`router_ssh.go`, `router_store.go`, `version_cache.go`).

Storage settings are runtime-mutable, with a clear precedence: a `shareConfig`
row in the SQLite `kv` table wins; with no row (or unparseable JSON) the env
defaults from `defaultShareConfig()` apply (`SHARE_MODE` smb|sftp|local,
`SMB_*`/`SFTP_*`, `SHARE_LOCAL_DIR`, `PUBLIC_BASE`, `FILES_LISTEN`,
`HEALTH_SAMPLE`), so env-only deployments keep working. `POST /share/config`
persists the config and immediately hot-swaps the global `ShareFS` via
`applyShareConfig` — an atomic reference swap under a mutex, with the old backend
closed (backends are lazily connected, so dropping the reference suffices) — and
also hot-restarts the file listener via `filesSrv.apply`. Passwords are never
echoed: `GET /share/config` returns only `passSet` flags, and blank password
fields on save mean "keep the stored value".

## Startup order & degradation philosophy (main.go)

1. **Missing `VAULT_KEY` → fatal** (the only fatal condition);
2. open SQLite (lazy `sync.Once`) + create tables + one-time legacy JSON migration
   → warn-and-continue;
3. `loadLogin()` (read `/etc/vault-edit/login.json`, create with the default
   password if absent);
4. `go sshJanitor()` (reap idle/expired SSH sessions) and
   **`go vpsAutoUpdateLoop()`** (background VPS auto-update scheduler);
5. `applyShareConfig(loadShareConfig())`, then start the file listener via
   `filesSrv.apply` → warn on failure;
6. one `currentShareFS().List()` pre-probe → warn on failure (SMB's first connect
   is slow but must not block startup);
7. register routes and `ListenAndServe` on the main port.

Everything except a missing `VAULT_KEY` only logs a warning and the service runs
degraded. The main `http.Server` sets `ReadHeaderTimeout` 15s, `ReadTimeout` 2min
and `IdleTimeout` 120s but deliberately **no `WriteTimeout`** — `/router/apply`
and `/router/versions/deploy` are synchronous long requests (backup → replace →
restart → health check, tens of seconds to minutes) that a blanket write timeout
would cut off mid-deploy. The degraded state surfaces through `GET /health`
(`dbOK`/`dbError`, `shareReady`/`shareError`, `routersReady`, file-port address,
share description, etc.) and the deeper `GET /share/health` (file channel plus
public-URL probe). Scripts such as `scripts/deploy_service.sh` and
`scripts/check.sh` use these endpoints, along with the login gate and CORS
assertions, to observe problems on a warn-not-exit service.

## Persistence & key data flows

`db.go` lazily opens a `sync.Once` SQLite singleton via the pure-Go
`modernc.org/sqlite` driver (no CGO, cross-compilable). It uses WAL journal mode,
a single connection (`SetMaxOpenConns(1)`), and secures the directory (0700) and
the database plus its `-wal`/`-shm` sidecars (0600) because credentials are stored
in cleartext. Tables: `kv`, `routers`, `vps` (plus `vps_update_log`),
`publish_log`, `apply_log`. On first start with empty tables it one-time imports
legacy `share.json` and `routers.json`, leaving the old files for rollback.
`logPublish`/`logApply` are best-effort — a logging failure never blocks a publish
or apply. See [SQLite Persistence](../concepts/persistence-sqlite.md).

- **Publish** (`publish.go`): `POST /publish` probes `ShareFS.List()` (503 if the
  bucket share is unavailable), validates the bucket name and the four-key rule
  schema (`parseRules` also accepts `content` as a JSON string for CLI callers),
  compiles `.srs` with the local sing-box in a temp directory (a compile failure
  writes nothing to the NAS), then writes `<bucket>.json` and `<bucket>.srs` as a
  pair using the ShareFS atomic temp-name+rename write and leaves a `publish_log`
  trail. Routers converge within ~60 s via their remote rule-set pull.
- **Router apply** (`router_http.go` + `router_ssh.go`): maps remote failures to
  HTTP codes — 409 `STALE` on `expectSha` mismatch, 422 when the router-side
  sing-box check fails, 502 for SSH/restart/rollback failures. The inline apply
  script checks, backs up `config.json`, atomically replaces it, restarts and
  judges health by requiring **both** a new sing-box pid and `ROUTER_CLASH_PORT`
  (default `:9090`) listening (a leftover socket must not fool it), auto-restoring
  the backup and restarting on failure.
- **Public-rules rewrite** (`public_rules.go`): rewrites only `type=remote`
  rule_set URLs to a normalized public base (`normalizePublicBase` defaults bare
  hosts to `/rule-set/` with a trailing slash), previews per-router change
  counts, and applies per router through `remoteApplyConfig` using the just-read
  config sha as `expectSha`; one router failing does not block the others.
- **API status** (`router_apistatus.go`): `GET /router/apistatus` runs five
  `sing-box api` subcommands (status/version/mode/outbounds/group list) in a
  single SSH session against the router's gRPC API service, and degrades to HTTP
  200 with an `err` field when the API service is unavailable, so the console
  hides the card instead of failing.
- **GeoIP refresh** (`geoip.go`): `POST /rule-set/geoip-refresh` downloads the
  pinned SagerNet GeoIP `.db` files, exports rules via `sing-box geoip export`,
  reuses `parseRules`/`compileRuleSet` and publishes `rs-cn-ip`/`rs-hk-ip` in a
  temp-then-write pair; new buckets are published only, never auto-referenced.
- **Router rules summary** (`rules_summary.go`): `GET /router/rules` marks remote
  rule sets `contentRestartFree=true` (content hot-pulled from NAS via `/publish`)
  while local/inline rule sets and every route rule are marked structural
  (changing them requires a config apply and restart).

## The three persistence-backed UI stores

Three console features persist on the admin host instead of browser localStorage,
all through the SQLite `kv` table:

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `/backends` | kv `ui_backends`; each save also syncs `routers.name` |
| Shared node/rule pool (cross-router) | `/pool` | kv `shared_pool_v2` (frontend migrates legacy localStorage on first fetch; managed VPS nodes are projected read-only from the `vps` ledger, not stored twice) |
| Flow-view device icon overrides | `/client-icons` | kv `client_icons_v1` (max 2000 entries) |

## Deployment & tests

`service/vault-edit.service` injects `/etc/vault-edit.env` (`EnvironmentFile`) and
runs `/usr/local/bin/vault-edit` with `Restart=always`. `scripts/deploy_service.sh`
cross-compiles `linux/amd64` with `CGO_ENABLED=0` (possible because the SQLite and
SMB/SFTP stacks are pure Go), ships binary + unit + a 0600 env file in one `scp`,
and asserts `/health` 200, `/edit/` 302 unauthenticated / 200 with key, the Monaco
loader 200, a bucket `.json` 200 and keyless `/publish` 401.
`go test ./...` in `service/` covers the pure functions where mistakes are
expensive: `parseRules` schema errors, `safeJoin` containment, bucket/file
whitelists, `ROUTER_HOSTS` parsing, the `pickRouter` gate keyword, remote script
markers (including the double health condition in the apply script), and the
config/secret-masking and public-base rewriting helpers.

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the auth checks referenced above.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the orchestration.
- [Remote VPS Management](../concepts/remote-vps.md) — the `/vps/*` family in depth.
- [Shared Node & Rule Pool](../concepts/shared-pool.md) — the `/pool` family.
- [Storage & ShareFS](../concepts/storage-sharefs.md) — smb/sftp/local backends.
