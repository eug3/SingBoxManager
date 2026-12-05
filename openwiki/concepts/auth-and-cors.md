---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model (VAULT_KEY, per-backend clash secrets, router/VPS SSH credentials, login gate), the dual /router/* key scheme validated against router /version, sessionOrKeyAuth for the interactive families, exact-origin CORS, and the public/private boundary.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-b27df2eac3af604872f077f6
    resource: repo://service/buckets_dedup.go
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-35d9ce065858a2846175a2e7
    resource: repo://service/ssh_console.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-e539162a35441b00cb09ea86
    resource: repo://web/console/src/app/app.html
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-623c03abf57a8c4c0d33a8f6
    resource: repo://web/console/src/app/clash.service.ts
  - id: openwiki-source-5e2d2d4d96b4d776688555fa
    resource: repo://web/console/src/app/config-pane.ts
  - id: openwiki-source-a4eb7af806e5bfcc9337c1f0
    resource: repo://web/console/src/app/models.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Auth, Secrets & CORS Model

Authentication here is deliberately layered: there is no single "admin token". Which credential works depends on *who is calling* (browser page, script, login session) and *what is being called* (the Go service on :9099, a router's clash_api on :9090, or the read-only file port on :9098). This page records those layers, the key-checking rules, the CORS invariant that ties them together, and the public/private boundary.

## The credential layers and where each lives

| Credential | Lives in | Who can see it |
|---|---|---|
| `VAULT_KEY` (`/publish` script channel, login bypass, key fallback) | admin host `/etc/vault-edit.env` (0600, loaded via the systemd `EnvironmentFile`), read with `os.Getenv` and never written to the repo or binary | only the service process and whoever holds the env file |
| clash secret (per router) | browser `localStorage` (`vaultKey` + `clashBackends`) and each router's `config.json` (`clash_api.secret`, shared with the gRPC API secret) | the page user; sent directly to clash_api |
| Router/VPS SSH credentials | server-side SQLite `/etc/vault-edit/sbm.db` (0700 dir, 0600 db + wal/shm, WAL) | never echoed to any UI; the SSH console keeps them server-side |
| Login password | `/etc/vault-edit/login.json` (0600; `LOGIN_FILE` override), fail-closed on broken config | only an HMAC-signed cookie; the password itself is never logged |
| Shared pool / backend names | SQLite via `/pool`, `/backends` | keys are stripped on sync (`toRemoteBackends`); clash secrets stay only in `localStorage` |

`VAULT_KEY` has no default: its absence is the **only** fatal startup error; every other initialization failure is a warning and the service runs degraded (`service/config.go` `vaultKey = os.Getenv("VAULT_KEY")`, `main`'s `log.Fatal` guard). `scripts/deploy_service.sh` stages it into `/etc/vault-edit.env` as 0600 root:root, and `vault-edit.service` loads it with `EnvironmentFile=/etc/vault-edit.env`. Its documented value equals the routers' clash_api secret — one value deliberately shared across the admin host and every router.

On the browser side, `BackendsService` owns the key state: `clashBackends` holds the backend list and `vaultKey` the global key in `localStorage`; `keyFor(b)` prefers the backend's own `key` and falls back to the global key; draft backends live only in memory and disappear on refresh. `vaultHeaders(b)` renders that key into `X-Vault-Key` for every service call (`/router`, `/vps`, `/ssh`, `/share`, `/version`, `/publish`), so the same key is reused across channels. Backend names/addresses are synced server-side but keys are stripped, so `localStorage` remains the only browser store of secrets.

The :9099 mux is wrapped in a login gate; the read-only file port :9098 (`FILES_LISTEN`, hot-restarted from share config) has no auth surface by design — only GET/HEAD on whitelisted bucket/subscription files, `Access-Control-Allow-Origin: *`, and a hard 404 fallback that keeps `/edit`, `/router/*`, `/publish` and `/health`-with-details off that listener. It is the only listener meant to be reverse-proxied outward.

## The /router/* key check: "能访问 clash_api 就是有密钥"

The declared policy is that *being able to access a router's clash_api counts as holding the key*. Two kinds of key are accepted, and both are validated against live router state rather than a local copy:

- a request key equal to `VAULT_KEY` is accepted outright (constant-time compare via `vaultKeyEqual`);
- otherwise the service probes `GET http://<host>:<ROUTER_CLASH_PORT>/version` with `Authorization: Bearer <key>` through a shared 5-second-timeout client and accepts only on HTTP 200. This is an actual authentication against the router's own clash_api, so revoking a secret on the router takes effect immediately for that host.

`routerKeyValid` fails closed: an empty key, an empty host without a `VAULT_KEY` match, a request-construction/transport failure, or any non-200 probe all reject. For host-independent endpoints (credentials list, share config, public-rule rewrite) `routerAuth` is called with an empty host, in which case the key passes if **any** configured router's clash_api accepts it; on failure the endpoint returns 401 with a message naming both accepted key kinds (neither the 99's `VAULT_KEY` nor a router secret). The request key comes from `X-Vault-Key`, with `X-Router-Key` as a legacy-compatible fallback (`routerKeyFrom`).

Handler ordering is load-bearing: `/router/*` handlers call `pickRouter` (resolving credentials) *before* `routerAuth`. The 400 text `未配置路由凭据` ("no router credentials configured") is a trigger keyword of the console's connection gate (`config-pane.ts` also matches `Permission denied` / SSH-failure wording to decide whether to show the password field); changing that order or wording breaks the UX.

The console never asks users for a second, service-only key here: `RouterService.headers(b)` sends `X-Vault-Key = vaultKey(b)`, i.e. the backend's clash key, the same value `ClashService` uses for direct clash_api calls. `POST /router/credentials` additionally constrains `host` to the `ROUTER_HOSTS` whitelist (comma-separated, default `192.168.31.32,172.16.8.1`) so the service cannot become an arbitrary SSH jump host; unit tests pin the default two-router whitelist and its parsing. Credential responses never include the password: the list returns host/name/user/port plus a `configured` boolean, and a successful set returns only host and user.

```mermaid
flowchart TD
    A["/router/* request with X-Vault-Key or X-Router-Key"] --> B["preflight handles CORS OPTIONS"]
    B --> C["pickRouter resolves host credentials"]
    C -->|"missing credentials"| D["400 未配置路由凭据"]
    C -->|"resolved"| E["routerAuth: routerKeyValid"]
    E -->|"key equals VAULT_KEY"| F["authorized"]
    E -->|"else, host given"| G["GET router /version with Bearer key"]
    G -->|"HTTP 200"| F
    G -->|"failure or non-200"| H["401 bad key"]
    E -->|"host empty, any router accepts key"| F
    E -->|"reject"| H
    F --> I["router config / check / apply / restart"]
```

*The /router/* authorization path: credential resolution precedes key validation, which accepts either VAULT_KEY or a live clash_api `/version` probe.*

## sessionOrKeyAuth — the cookie-or-key gate for everything else

`sessionOrKeyAuth` in `httpx.go` accepts a valid login session cookie **or** a correct `X-Vault-Key`, and answers 401 `未登录或密钥不正确` otherwise. It guards the newer interactive families: `/vps/*` (ledger, masque deploy, sing-box version/autoupdate), `/ssh/*` (browser SSH console), `/pool`, `/backends`, `/client-icons`, and bucket search/dedup (`/rule-set/search`, `/rule-set/duplicates`). Scripts that don't log in simply send the vault key.

`POST /publish` has its own rule: same-origin console requests are admitted by an `Origin` (or fallback `Referer`) matching `allowOrigins` with **no key**, while every other caller must present `X-Vault-Key` exactly equal to `VAULT_KEY`; router clash secrets are not specially recognized there. Bucket write helpers (`bucketWriteAuth` for create/rename/delete) follow a broader rule: same-origin passes without a key, otherwise the full `/router/*` key check applies (VAULT_KEY or an accepted router secret).

```mermaid
flowchart TD
    Q["Incoming :9099 request"] --> L{"subscribePublicGate public subscribe?"}
    L -->|"yes"| OK["allowed without login"]
    L -->|"no"| G{"loginGate: public path, valid session, or X-Vault-Key?"}
    G -->|"no, page navigation"| R["302 to /login"]
    G -->|"no, API call"| U["401 JSON"]
    G -->|"yes"| M{"route handler"}
    M -->|"/publish"| P["same-origin Origin/Referer or VAULT_KEY"]
    M -->|"/router/*"| RT["VAULT_KEY or live clash_api key"]
    M -->|"/vps /ssh /pool /backends /client-icons /search /dedup"| S["sessionOrKeyAuth: session or X-Vault-Key"]
```

*Gate layering on :9099: the login wrapper admits public paths, sessions, and vault-key requests; individual handlers then apply their own key rules.*

## Login gate (login.go)

A single-password front door wraps the whole mux (`Handler` is `subscribePublicGate(mux)`, whose inner layer is `loginGate(mux)`):

- **Exempt paths:** `/login`, `/health`, `/logout`, `/favicon.ico`; plus requests carrying a correct `X-Vault-Key` (scripts and the publish chain are unaffected), plus valid session cookies. The outermost `subscribePublicGate` also lets GET/HEAD `/subscribe/<name>.json` through without login, since subscriptions are public read-only resources.
- **302 vs 401 split:** `loginWantsHTML` classifies GET/HEAD requests for `/`, trailing-slash paths, `.html`, `/static/`, `.js`, `.css`, or an `Accept: text/html` header as browser navigation → **302 to `/login`**; everything else (API calls) → **401 JSON**.
- **Cookie:** `sbm_session = v1.<expiry>.<HMAC-SHA256(expiry|sha256(password))>`, `HttpOnly`, `SameSite=Lax`, `Secure` when TLS or `X-Forwarded-Proto: https`, default 7 days. Because the password hash is part of the MAC, changing the login password invalidates all existing sessions immediately; there is no server-side revocation list. `/logout` clears the cookie client-side.
- **Fail-closed:** a broken `login.json` (unreadable, parse failure, empty password) selects a random, unlogged, non-persisted password so page login always fails while the service keeps running — `/health` and vault-key script/publish paths stay usable. A missing file is created with the default password (logged as "default password", never the value itself).
- **Password secrecy:** the password is never written to logs; failed attempts get a 300 ms delay and log only the source address. The login form posts via fetch, so the password never enters the URL.

`scripts/check.sh` pins the gate semantics: unauthenticated `/edit/` and Monaco assets → 302, API calls and `/publish` → 401, and with `LOGIN_PW` set it verifies login → 200 and logout → 302.

## The CORS contract

Because the browser hits each router's clash_api **directly** on :9090, every router's `access_control_allow_origin` must list the exact page origins. Three places must stay in sync: `models.ts` `PAGE_ORIGINS`, `service/config.go` `allowOrigins`, and each router's `access_control_allow_origin` (with `access_control_allow_private_network: true`). At the time of writing all three list `http://192.168.31.99:9099` (LAN) and `http://10.1.1.99:9099` (EasyTier).

- Origins must be exact `scheme://host:port` strings; a CIDR/range is ineffective. Adding an origin on the service requires editing `service/config.go` and rebuilding the binary (documented in `.env.example`), while adding one on routers requires a per-router backup → `sing-box check` → replace → restart cycle (`docs/deploy.md`). A missing origin surfaces to the user as `Failed to fetch` with no ACAO header.
- `setCors` echoes `Access-Control-Allow-Origin` only for an exact match in `allowOrigins`, sets `Access-Control-Allow-Headers: Content-Type,X-Vault-Key,X-Router-Key`, `Access-Control-Allow-Methods: GET,POST,DELETE,OPTIONS`, and `Cache-Control: no-store`; `preflight` answers `OPTIONS` with 204 (including on the fallback 404 handler), so handlers simply return when it says so.
- The shell mirrors the whitelist: when `location.origin` is not in `PAGE_ORIGINS`, `app.html` shows a banner urging the user to re-enter through a trusted origin, because routers' CORS would block direct calls anyway.
- Transport split for browser→router auth: REST calls carry `Authorization: Bearer <keyFor(backend)>`, while WebSocket endpoints (`/traffic`, `/memory`, `/connections`, `/logs`) put the key in the `?token=` query parameter because sing-box reads only the query parameter on WebSocket upgrades.
- `scripts/check.sh` asserts, for each router, that `/version` answers 200 with the vault key and that every page origin receives an ACAO header on an `OPTIONS` preflight (a legacy origin is reported as an informational item). The script's comments still name the older origins `http://192.168.31.8:888`, `http://console.lan:9099` and `http://console-vpn.lan:9099` alongside `dash.lan:888`, so live config and the health script are not perfectly aligned.

## Public/private boundary and rotation

- The public entry serves only the desensitized homepage, rule-set files and zashboard; public `/edit/` must return 404. `scripts/check.sh` asserts public `/edit/` 404, homepage 200 and sample bucket `.srs` 200 on every health run. The :9098 file port offers read-only rule/subscription files with `ACAO: *`, while the admin mux (:9099) and router config APIs stay internal.
- The SSH console (SSE + POST) keeps passwords server-side and connects only to registered targets (routers + ledger VPS), so it cannot become an open jump host; `ROUTER_HOSTS` and the VPS ledger are the whitelists.
- No secrets in the repo or wiki — placeholders only. Rotating the clash secret must move several stores together: each router's `clash_api.secret` and the sing-box `services[api]` secret share one value (documented as 轮换时两处一起改), the admin host's `VAULT_KEY` in `/etc/vault-edit.env` plus a service restart, and every browser's stored keys. Rotation is still an open item: an older key value already reached a public repository's history via a deleted early service (commit `0853993`), so current values live only in router configs and the admin env file.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — router_http.go / router_store.go implementation map.
- [Console Frontend Architecture](../architecture/console-frontend.md) — how services read the keys.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path.
- [Deployment & Release Units](../operations/deployment.md) — env handling and CORS setup.
- [Remote VPS Management](remote-vps.md) — the `/vps/*` auth surface.
- [Storage & ShareFS](storage-sharefs.md) — the :9098 file port and share config.
