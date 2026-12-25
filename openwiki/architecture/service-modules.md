---
type: architecture
title: Go Service (vault-edit) Module Map
description: Endpoint-to-file map of the single-package Go service, regenerated from the mux registrations in main.go — the two listeners and their gates, the shared httpx handler conventions, config.go as the source of env vars and whitelists, and the warn-not-exit startup order.
tags: [go, vault-edit, routes, httpx, degradation, module-map]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Go Service (vault-edit) Module Map

One package `main`, Go 1.27.4 (`service/go.mod`), compiled into a single
static binary (`CGO_ENABLED=0` — SQLite, SMB2 and SFTP are all pure Go).
Every HTTP entry point is registered inside `main()`; the handler
bodies live in the sibling files of the same package.

The route table in the header comment of `main.go` is the maintained
human index, but it has fallen behind the code: `POST /vps/client`,
`/vps/clients`, `/vps/sync`, `POST /vps/inbound/upsert`,
`POST /vps/inbound/delete`, `/vps/reality/keypair`,
`GET /vps/version/progress`, `POST /pool/ping` and
`GET/POST /client-icons` are registered without a comment entry.
The `mux.HandleFunc` calls in `main()` are the behavioral ground truth;
the table below is regenerated from them.

## Route table (endpoint → implementing file)

Boundary-level notes only — behavior lives on the linked concept and
workflow pages. Rows marked *(inline)* are closures written directly in
`main.go`.

| Endpoint (as registered) | File | Boundary |
|---|---|---|
| `GET /health` | main.go *(inline)* | self-check payload for scripts and the console; login-exempt |
| `GET /login`, `POST /login`, `GET/POST /logout` | login.go | single-password gate, HMAC cookie session |
| `GET /{$}` | main.go *(inline)* | 302 → `/edit/` |
| `GET /edit/` | files.go (`servePage`) | Angular SPA, unknown paths fall back to `index.html` |
| `GET /static/` | files.go (`serveStatic`) | Monaco and other local assets, `safeJoin`-contained, 24 h cache |
| `GET /rule-set/index` | buckets.go | live bucket listing from the share (name + json/srs size/time) |
| `GET /rule-set/search` | buckets.go | keyword/regex search across the `.json` buckets |
| `GET/POST /rule-set/duplicates` | buckets_dedup.go | exact-duplicate and wider-rule coverage detection; POST accepts editor drafts |
| `POST /rule-set/create`, `POST /rule-set/rename` | buckets.go | bucket lifecycle, `.json` + `.srs` moved together |
| `GET /rule-set/` | files.go (`serveRuleSet`) | read-only bucket source, `rsFileRe` whitelist |
| `DELETE /rule-set/` | files.go (`handleRuleSetDelete`) | delete a bucket's `.json` + `.srs` pair |
| `POST /rule-set/geoip-refresh` | geoip.go | GeoIP `.db` → `rs-cn-ip` / `rs-hk-ip` through the publish pipeline |
| `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/` | subscribe.go | subscription files in the sibling `subscribe` directory |
| `GET /subscribe/` | subscribe.go (`serveSubscribe`) | public read-only subscription; the one login-gate exception |
| `GET /share/health` | share_health.go | file-channel + public-URL probe |
| `GET/POST /share/config`, `POST /share/probe`, `POST /share/import` | sharecfg.go | hot storage config (read, save+apply, test-without-save, copy-to-local) |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | rewrite `rule_set[].url` for `type=remote` entries |
| `GET /db/info` | main.go *(inline)* | table row counts + recent publishes |
| `/publish` (any method) | publish.go | validate → compile `.srs` → write the bucket pair |
| `GET /router/config` | router_http.go | read `config.json` plus its sha256 |
| `GET /router/rules` | rules_summary.go | rule/rule_set structure summary |
| `POST /router/rules/simulate` | rules_simulate.go (+ rules_sim_match.go) | rule-hit simulation, read-only, no router writes |
| `GET /router/clients` | router_clients.go | LAN roster merged from `dhcp.leases` + `/proc/net/arp` |
| `GET /router/apistatus` | router_apistatus.go | sing-box gRPC API runtime data via the `sing-box api` CLI |
| `POST /router/check`, `POST /router/apply`, `POST /router/restart` | router_http.go | the restart-bearing write channel |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic replace, **no restart** |
| `GET /router/versions`, `GET /router/versions/available`, `POST /router/versions/download`, `POST /router/versions/deploy`, `POST /router/versions/remove` | version.go | sing-box release cache on the admin host + push deploy |
| `GET/POST/DELETE /router/credentials` | router_store.go | router SSH credential CRUD (SQLite `routers` table) |
| `POST /router/dns/status`, `/router/dns/takeover`, `/router/dns/release` | router_dns.go | DNS takeover: dnsmasq upstream → sing-box local DNS |
| `GET /vps/list`, `POST /vps/save`, `DELETE /vps`, `POST /vps/preview`, `POST /vps/probe`, `POST /vps/deploy` | vps_http.go | VPS ledger + masque deploy |
| `POST /vps/client`, `POST /vps/clients`, `POST /vps/sync` | vps_client.go | client-node extraction and VPS ↔ shared-pool sync |
| `POST /vps/inbound/upsert`, `POST /vps/inbound/delete` | vps_inbound.go | mutate inbounds/endpoints on a deployed VPS (backup + check + health + auto-restore) |
| `POST /vps/reality/keypair` | vps_reality.go | X25519 keypair generation, local to the admin host |
| `GET /vps/versions/available`, `POST /vps/version/probe`, `POST /vps/version/upgrade`, `POST /vps/version/rollback`, `GET /vps/version/logs` | vps_version.go | remote sing-box version management + history |
| `GET /vps/version/progress` | vps_progress.go | live upgrade progress |
| `GET/POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy`, `POST /vps/autoupdate/run` | vps_version.go | global auto-update scheduler config + per-host policy |
| `GET /ssh/targets`, `POST /ssh/open`, `POST /ssh/input`, `POST /ssh/resize`, `POST /ssh/close`, `GET /ssh/stream` | ssh_console.go | browser terminal, SSE output, registered targets only |
| `GET/POST /backends` | backends.go | console backend tab names + API URLs (never keys) |
| `GET/POST /pool` | pool.go | shared node/rule pool persistence |
| `POST /pool/ping` | pool_ping.go | server-side TCP latency probe for pool nodes |
| `GET/POST /client-icons` | client_icons.go | flow-view device icon overrides |
| fallback `/` | main.go *(inline)* | preflight, then `404 {"error":"not found"}` |

## The two listeners and their gates

```mermaid
flowchart TD
    REQ["request to :9099"] --> GATE["subscribePublicGate"]
    GATE -->|"GET/HEAD /subscribe/name.json"| MUX["ServeMux handlers"]
    GATE -->|"everything else"| LOGIN["loginGate"]
    LOGIN -->|"loginPublic path, valid session or X-Vault-Key"| MUX
    LOGIN -->|"unauthenticated browser navigation"| REDIR["302 to /login"]
    LOGIN -->|"unauthenticated API call"| U401["401 JSON error"]
    FILE["request to :9098"] --> FMUX["filesMux"]
    FMUX -->|"/rule-set/ or /subscribe/ or /health"| READ["read-only GET and HEAD"]
    FMUX -->|"any other path"| F404["404 plain text"]
```

*Request path on both listeners: the admin mux sits behind the login gate
(with one public read exception), the file mux serves only read-only paths.*

- **`:9099` (`LISTEN`)** — the whole console and API. `Handler` is
  `subscribePublicGate(mux)`: it passes `GET`/`HEAD` on
  `/subscribe/<valid-name>.json` straight through and hands everything
  else to `loginGate`. The gate itself exempts `/login`, `/health`,
  `/logout` and `/favicon.ico`, plus any request carrying a valid
  session cookie or the correct `X-Vault-Key`; unauthenticated browser
  navigation gets a 302 to `/login`, unauthenticated API calls get a 401
  JSON body. See [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).
- **`:9098` (`FILES_LISTEN`, or `filesListen` in the stored share config,
  default `:9098`)** — `filesMux` mounts only `GET/HEAD /rule-set/<bucket>.{json,srs}`
  (name checked against `rsFileRe`), `GET/HEAD /subscribe/<name>.json`,
  and `GET /health`; everything else is a plain-text 404, so `/edit/`,
  `/router/*` and `/publish` can never leak on this port. Errors are
  plain text and reads answer `Access-Control-Allow-Origin: *` — there is
  no write surface, no auth surface and no directory listing. Only this
  port should ever be reverse-proxied; see
  [Rule Storage (ShareFS)](../concepts/storage-sharefs.md).

Both listeners render bucket/subscription bytes through the same
`writeRuleSetData` (`files.go`), so Content-Type, `no-store`,
`Last-Modified`, explicit `Content-Length` and `HEAD` handling are
identical on either port. `filesSrv.apply(addr)` hot-restarts the file
listener (no-op when the address is unchanged, otherwise a 3 s graceful
shutdown then rebind; a bind failure is only logged).

## httpx.go — conventions every handler reuses

- `writeJSON` marshals, sets an explicit `Content-Length`, then writes
  status and body (explicit length keeps script assertions simple).
- `fail` always shapes errors as `{"error": ...}`; the console's
  `errMsg()` reads exactly that field.
- `setCors` returns `Access-Control-Allow-Origin` only for origins in
  `allowOrigins`, always adds the fixed `Allow-Headers`
  (`Content-Type,X-Vault-Key,X-Router-Key`), `Allow-Methods` and
  `Cache-Control: no-store`.
- `preflight` applies the CORS headers and answers `OPTIONS` with 204;
  handlers call it first and return when it reports the request was a
  preflight.
- `safeJoin` keeps path joins inside their base: `Clean("/"+rel)` collapses
  `..`, then a prefix check rejects anything that still escapes (the
  invariant "the result never escapes base" is unit-tested).
- `readJSON` / `readJSONLenient` enforce the 16 MB body cap; the lenient
  variant deliberately writes no response on failure so optional-body
  endpoints can produce their own error instead of double-writing.
- `sessionOrKeyAuth` is the cookie-or-`X-Vault-Key` gate used by the newer
  interactive families (`/vps/*`, `/ssh/*`, `/pool`, `/backends`,
  `/client-icons`, bucket search/dedup).
- `sha256Hex` / `sha256BytesHex` (optimistic locking, change detection),
  `vaultKeyEqual` (constant-time), `trunc`, `truncOut`, `parseIntPrefix`,
  `randomToken`, `errText`.

## config.go — the static env config and whitelists

`config.go` is the single source of the service's startup configuration
and its whitelists; everything else is read at point of use.

| Symbol | Value |
|---|---|
| `listen` | `LISTEN`, default `:9099` |
| `pageDir` / `staticDir` | `PAGE_DIR` / `STATIC_DIR`, production defaults under `/usr/local/share/vault-edit/` |
| `singBox` | `SINGBOX`, default `/usr/local/bin/sing-box` (compiles `.srs` on this host) |
| `vaultKey` | `VAULT_KEY`, **no default** — empty is fatal at startup |
| `allowOrigins` | exactly `http://192.168.31.99:9099` and `http://10.1.1.99:9099` |
| `bucketRe` | `^(rs-[a-z0-9-]+\|bard-domains)$` |
| `rsFileRe` | the same bucket regex plus a `.json` or `.srs` suffix |
| `ruleKeys` | `domain`, `domain_suffix`, `domain_keyword`, `ip_cidr` — the only keys `/publish` accepts |

Env vars owned by their own files: `FILES_LISTEN` (files_server.go),
`LOGIN_FILE` (login.go), `DB_FILE` / `SHARE_CONFIG` (db.go, sharecfg.go),
the storage defaults `SHARE_MODE`, `SMB_*`, `SFTP_*`, `SHARE_LOCAL_DIR`,
`PUBLIC_BASE`, `HEALTH_SAMPLE` (sharecfg.go), `SUBSCRIBE_*`
(subscribe.go), `ROUTER_CLASH_PORT` / `ROUTER_HOSTS` (router_http.go,
router_ssh.go) and the version-cache settings (version.go).

Storage settings are runtime-mutable with a clear precedence: a
`shareConfig` row in the SQLite `kv` table wins; with no row (or
unparseable JSON) the env defaults from `defaultShareConfig()` apply, so
env-only deployments keep working. `POST /share/config` persists the
config, immediately swaps the global `ShareFS` via `applyShareConfig`
(atomic reference swap that closes the old backend and drops the cached
subscription backend), and hot-restarts the file listener via
`filesSrv.apply`.

## Startup order and the degradation philosophy (main.go)

1. `VAULT_KEY` empty → `log.Fatal`. This is the only configuration-fatal
   exit.
2. SQLite open + schema + one-time legacy JSON migration → warn and
   continue.
3. `loadLogin()` reads `LOGIN_FILE` (creating it with the default password
   on first start); a broken or empty-password file is fail-closed (random
   unlogged password) but the process keeps running.
4. Background goroutines: `sshJanitor()` (reaps idle/expired SSH console
   sessions) and `vpsAutoUpdateLoop()` (the remote VPS sing-box
   auto-update scheduler).
5. `applyShareConfig(loadShareConfig())` installs the storage backend.
6. `filesSrv.apply(currentShareCfg().FilesListen)` binds the read-only file
   port; failure is logged only.
7. One pre-probe of the share (`currentShareFS().List()`); on failure the
   log warns that `/publish` will answer 503.
8. Build the mux, wrap it in `subscribePublicGate`, and serve with
   `ReadHeaderTimeout` 15 s, `ReadTimeout` 2 min, `IdleTimeout` 120 s and
   **no `WriteTimeout`** — `/router/apply` and the version deploy are
   synchronous requests that legitimately run for minutes. A
   `ListenAndServe` error is fatal.

Everything except steps 1 and 8 degrades and stays observable through
`GET /health` (`dbOK`/`dbError`, `shareReady`/`shareError`, `routersReady`,
`files`, `shareMode`, `page`, `static`) and `GET /share/health` (the deeper
file-channel plus public-URL probe). That is how `deploy_service.sh` and
`check.sh` detect problems on a warn-not-exit service; see
[Health Checks & Rollback](../operations/health-checks-and-rollback.md).

## Persistence-backed UI stores

Several console features persist on the admin host instead of browser
localStorage, all through the `kv` table (see
[SQLite Persistence](../concepts/persistence-sqlite.md)):

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `GET/POST /backends` | kv `ui_backends` |
| Shared node/rule pool (cross-router) | `GET/POST /pool` | kv `shared_pool_v2` |
| Flow-view device icon overrides | `GET/POST /client-icons` | kv `client_icons_v1` (max 2000 entries) |
| VPS auto-update scheduler config | `GET/POST /vps/autoupdate/config` | kv `vps_auto_update` |
| Storage config (see above) | `GET/POST /share/config` | kv `shareConfig` |

## Build and deployment touchpoints

- `service/vault-edit.service` injects `/etc/vault-edit.env` through
  `EnvironmentFile`, runs `/usr/local/bin/vault-edit` and restarts it on
  failure (`Restart=always`, `RestartSec=3`).
- `scripts/deploy_service.sh` cross-compiles `linux/amd64` with
  `CGO_ENABLED=0` (possible because the SQLite, SMB2 and SFTP stacks are
  pure Go), stages binary + unit + a 0600 env file in a single `scp`,
  installs and restarts, then asserts `/health` 200, `/login` 200,
  unauthenticated `/edit/` 302, `/edit/` with `X-Vault-Key` 200, the
  Monaco loader with the key 200, a bucket `.json` with the key 200, and
  keyless `/publish` 401.

See [Deployment & Release Units](../operations/deployment.md).

## Focused tests

`cd service && go test ./...` — the suites that guard this page's
invariants:

- `service_test.go` — `parseRules`, the `safeJoin` containment invariant,
  the `bucketRe`/`rsFileRe` whitelists, the router host whitelist, and the
  pinned "未配置路由凭据" error text.
- `httpx_test.go` — the 16 MB JSON body cap on both `readJSON` and
  `readJSONLenient`, and that successful or lenient paths never write a
  response.
- `db_perm_test.go` — DB directory 0700 and db/`-wal`/`-shm` 0600.
- `sharecfg_test.go` — the sibling `subscribe` directory derivation and the
  `SUBSCRIBE_*` overrides.
- `ssh_console_test.go` — registered-targets-only, random session ids, and
  auth required on every `/ssh/*` endpoint.
- per-family suites: `backends_test.go`, `pool_test.go`, `pool_ping_test.go`,
  `client_icons_test.go`, `subscribe_test.go`, `geoip_test.go`,
  `rules_summary_test.go`, `rules_sim_match_test.go`, `router_dns_test.go`,
  `router_config_write_test.go`, `router_ssh_dial_test.go`,
  `buckets_search_test.go`, `buckets_dedup_test.go`, `login_test.go`,
  `equivalence_test.go`, `vps_*_test.go`.

## Related pages

- [System Overview & Topology](overview.md) — where this service runs.
- [Console Frontend](console-frontend.md) — the SPA this service serves.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the gates and whitelists referenced above.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go, tables and migrations.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the storage backends behind the buckets.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what the bucket endpoints operate on.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the `/publish` pipeline.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the `/router/*` write channel.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — `/share/*` and `/public/rules/*`.
- [Remote VPS Management](../concepts/remote-vps.md) — the `/vps/*` family.
- [Deployment & Release Units](../operations/deployment.md) — how the binary ships.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how degraded state is observed.
