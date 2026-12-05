---
type: concept
title: Auth, Secrets & CORS Model
description: How the layered credentials work (VAULT_KEY, per-router clash secrets, SSH credentials, login session), the dual /router/* key check validated against router /version, sessionOrKeyAuth, exact-origin CORS, the login gate and its anonymous subscribe public-GET exception, and the public/private boundary.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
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
  - id: openwiki-source-23f39566114074bc2808195e
    resource: repo://service/backends.go
  - id: openwiki-source-b27df2eac3af604872f077f6
    resource: repo://service/buckets_dedup.go
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-fdac68865f8b2c87440edf54
    resource: repo://service/client_icons.go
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
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Auth, Secrets & CORS Model

The service (`vault-edit`, listening on the internal `:9099`) has no single auth scheme. It layers several credentials with different owners and storage, applies a different gate to each endpoint family, sits behind a site-wide login gate, and exposes a deliberately tiny anonymous public surface. Browsers also talk to each router's `clash_api` (`:9090`) directly, which adds an exact-origin CORS contract. Getting any of these wrong either locks out the console or opens an unintended write path.

## Credential layers and where each lives

| Credential | Lives in | Who can see it |
|---|---|---|
| `VAULT_KEY` (`/publish`, script channel, login bypass) | admin host `/etc/vault-edit.env` (0600, injected by systemd `EnvironmentFile`); read with `os.Getenv`, no default | only the service process; its documented value equals the routers' `clash_api` secret |
| clash secret (per router) | browser `localStorage` (`clashBackends` + `vaultKey`) **and** each router's `config.json` (`clash_api.secret`, mirrored by the `services[api]` secret) | page user |
| Router / VPS SSH credentials | service-side SQLite `routers` / `vps` tables (`/etc/vault-edit/sbm.db`, 0700 dir + 0600 db/wal/shm, WAL) | never echoed to any UI; SSH console keeps them server-side only |
| Login password | `/etc/vault-edit/login.json` (0600 file, 0700 dir; fail-closed if broken) | HMAC-signed cookie only; never logged |
| Backend list / shared pool | SQLite `kv` via `/backends`, `/pool` | synced names + APIs only — keys are stripped, clash secrets stay in `localStorage` |

`VAULT_KEY` is the only fatal startup check: if it is unset the service logs a fatal error and exits; every other initialization failure (SQLite, file service, share probe) only logs a warning and the service keeps running degraded. `scripts/deploy_service.sh` stages the key into `/etc/vault-edit.env` installed as 0600; it never enters the repo or the binary. The legacy `routers.json` is now only a first-boot migration source: when the SQLite `routers` table is empty the service imports it once, after which the database is authoritative and the old file is neither read nor written (it is only echoed as a path in `/health` and the credentials list).

## Request auth flow

```mermaid
flowchart TD
    REQ["Request to internal :9099"] --> PUB{"Anonymous GET or HEAD of a valid subscribe .json?"}
    PUB -- yes --> SUB["serveSubscribe, wildcard CORS"]
    PUB -- no --> GATE{"loginGate: valid session cookie or X-Vault-Key?"}
    GATE -- no --> DENY["302 to login for pages, else 401 JSON"]
    GATE -- yes --> MUX["Dispatch by path"]
    MUX --> PUB1["/publish: same-origin Origin or Referer, else VAULT_KEY"]
    MUX --> ROU["/router/*: VAULT_KEY or router clash secret"]
    MUX --> SES["/vps/* /ssh/* /pool /backends: session or X-Vault-Key"]
```

The request crosses the public-subscribe exception first, then the login gate, then a path-specific auth check.

## The `/router/*` auth rule: "access to clash_api means you have the key"

The server does **not** keep a separate router-admin password. `routerKeyFrom` reads `X-Vault-Key` first, falling back to `X-Router-Key` for legacy callers. `routerKeyValid(host, key)` then accepts the key if either:

- it equals `VAULT_KEY` (`vaultKeyEqual`, constant-time), or
- the router at `host` accepts it: a `GET http://<host>:<ROUTER_CLASH_PORT>/version` (default `:9090`) with `Authorization: Bearer <key>` returns 200, probed through a shared client with a 5-second timeout.

An empty key, an empty host without a `VAULT_KEY` match, and any request/probe failure all fail closed. For host-independent endpoints (credentials list, share config, public-rule rewrite, version download) `routerAuth` is called with an empty host, in which case any configured router accepting the key is enough; failure returns 401 with a message naming both accepted key kinds.

The console's `RouterService` sends every `/router/*` call with `X-Vault-Key` set to `keyFor(backend)` — the same clash key the browser already uses for direct `clash_api` access — so the user never handles a second secret. Handler ordering is load-bearing: `requireRouter` runs `pickRouter` **before** `routerAuth`, because the 400 text `未配置路由凭据` is one of the trigger keywords of the console's connection gate (alongside `bad key`, `401`, `ssh`, `Permission denied`, `超时`, `失败`); changing that order would break the connection page's prompting.

## `sessionOrKeyAuth` — the cookie-or-key gate for everything else

`sessionOrKeyAuth` in `httpx.go` accepts a valid login session **or** a correct `X-Vault-Key`, and is the gate for the newer interactive families: `/vps/*`, `/ssh/*`, `/pool`, `/backends`, `/client-icons` and `/rule-set/duplicates`. Other read endpoints such as `/rule-set/search` are still protected by the site-wide login gate, which also accepts a valid session or `X-Vault-Key`, so the effective rule for those is the same. Scripts that never log in simply send the vault key, as they always have.

## `/publish` and bucket writes

`/publish` is deliberately isolated from the router key scheme: it only manages who may change rule files on the share. `publishAllowedOrigin` accepts same-origin console requests when the `Origin` header (or, failing that, the parsed `Referer` scheme+host) is in `allowOrigins`, with no key required. Every other caller must present `X-Vault-Key` exactly equal to `VAULT_KEY`; router clash secrets are not specially recognized here. Bucket create/rename/delete and the `/subscribe/*` write operations share `bucketWriteAuth`: same-origin console requests pass, everyone else falls back to the full `/router/*` key check (`VAULT_KEY` or an accepted router secret).

## The CORS contract

Browsers hit each router's `clash_api` (`:9090`) **directly**, so every router's `experimental.clash_api.access_control_allow_origin` must list the exact page origins — `models.ts PAGE_ORIGINS` ↔ `service/config.go allowOrigins` ↔ each router's `config.json` (with `access_control_allow_private_network: true`), all three kept in sync. Origins must be exact `scheme://host:port` strings; CIDR ranges do not work. On the service side, `setCors` echoes `Access-Control-Allow-Origin` only for exact `allowOrigins` matches, always advertises `Content-Type,X-Vault-Key,X-Router-Key`, and marks responses `no-store`; `preflight` answers `OPTIONS` with 204 (also on the fallback 404 handler). `allowOrigins` is a compile-time constant, not an env var: serving the console from another origin means editing `service/config.go` and rebuilding the binary, while adding an origin on the routers means a backup → `sing-box check` → replace → restart cycle per router. The console mirrors the whitelist in the UI: when `location.origin` is not in `PAGE_ORIGINS` it shows a banner telling the user to re-enter through a trusted origin, because the routers' CORS would block direct calls anyway.

Authentication transport differs by protocol: REST calls carry `Authorization: Bearer keyFor(backend)`, while WebSocket endpoints (`/traffic`, `/memory`, `/connections`, `/logs`) put the key in the `?token=` query parameter because sing-box only reads the query parameter for WebSocket upgrades.

## Login gate and sessions

A single-password front door wraps the whole mux (`Handler: subscribePublicGate(mux)`, whose inner layer is `loginGate`). Requests pass without login only for the public paths `/login`, `/health`, `/favicon.ico`, `/logout`, for a valid session cookie, or for a correct `X-Vault-Key` header (so scripts and the publish chain are unaffected). Unauthenticated browser navigations get a 302 to `/login`; API calls get a 401 JSON body.

The config lives at `/etc/vault-edit/login.json` (`LOGIN_FILE` overrides it). On first start the file is created with a default password; a broken file (parse failure, empty password, unreadable) is **fail-closed** — a random, unlogged password is used, page login always fails, but the service keeps running and `/health` plus the `X-Vault-Key` script channel stay usable. The password is never written to logs; a failed login gets a 300 ms delay. The session cookie `sbm_session` is `v1.<expiry>.<HMAC-SHA256(expiry|password-hash)>` keyed by `sessionSecret`, HttpOnly, `SameSite=Lax`, `Secure` when TLS/`X-Forwarded-Proto` says https, default 7 days. Because the password hash is part of the MAC, changing the login password invalidates all existing sessions immediately; there is no server-side logout-token revocation list — `/logout` only clears the cookie client-side.

## Public/private boundary and the subscribe exception

The public entry serves only the desensitized homepage, rule-set files, subscriptions and zashboard; public `/edit/` is 404. The separate read-only file listener (`:9098` by default, `FILES_LISTEN`) has no auth surface by construction: it mounts only GET/HEAD on name-whitelisted bucket and subscription files with `Access-Control-Allow-Origin: *` for reads, and a hard 404 fallback so `/edit`, `/router/*` and `/publish` can never appear there — it is the only listener meant to be reverse-proxied outward.

The one exception on the authenticated `:9099` mux is **subscribePublicGate**: the entire mux is behind the login gate except anonymous `GET`/`HEAD` of `/subscribe/<valid-name>.json`. Client `sing-box` instances pulling a subscription have no console session, so `subscribePublicPath` opens exactly that one read-only path (strict name whitelist, `.json` suffix required), and `serveSubscribe` serves it with wildcard CORS. Everything else under `/subscribe/` — `/subscribe/list`, `/subscribe/save`, `/subscribe/<name>` delete — stays behind the login gate. SSH targets are likewise limited to registered routers and ledger VPS, so neither the SSH console nor `POST /router/credentials` (which requires the host to be in the comma-separated `ROUTER_HOSTS` whitelist) can turn the service into an open jump host.

## Security invariants and rotation

- No secrets in the repo or wiki; placeholder hostnames only.
- `/router/credentials`, `/vps/*`, `/ssh/*` never echo passwords; the SSH console (SSE + POST) keeps them server-side.
- Console backend sync (`/backends`) strips key fields by construction (`toRemoteBackends`); `mergeRemoteBackends` reattaches keys from local `localStorage` by API.
- The rotation budget is coupled: change each router's `clash_api.secret` (and its mirrored `services[api]` secret — "轮换时两处一起改"), the admin host's `VAULT_KEY` in `/etc/vault-edit.env` plus a service restart, and every browser's stored keys — the documented order is routers → admin env → restart service → restart router sing-box → re-enter keys in the page. Rotation remains an open item because an old key once reached a public repository's history.

## Focused checks

`scripts/check.sh` is the executable expression of these rules: it asserts unauthenticated `/edit/` and static assets → 302, APIs and `/publish` → 401, and (with `LOGIN_PW`) a login → `/edit/` → `/logout` round trip; it checks the public boundary (public `/edit/` 404, homepage 200, sample bucket `.srs` 200); and, with `VAULT_KEY`, it probes each router's `/version` and checks that every page origin receives an ACAO header on a CORS preflight. `service/service_test.go` pins the default two-router `ROUTER_HOSTS` whitelist and its parsing, and that a missing credentials file surfaces the `未配置路由凭据` trigger wording.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — router_http.go / router_store.go ownership.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authenticated write path.
- [Storage Rewire & Public Rules](../workflows/storage-rewire-public-rules.md) — host-independent `/router/*` endpoints.
- [Deployment & Release Units](../operations/deployment.md) — env handling.
- [Remote VPS Management](remote-vps.md) — the `/vps/*` auth surface.
