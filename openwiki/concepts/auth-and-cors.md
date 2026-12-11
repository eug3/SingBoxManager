---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model (VAULT_KEY, per-backend clash secrets, router SSH credentials, login gate) — the dual /router/* auth scheme validated against router /version, sessionOrKeyAuth for /vps /ssh /pool /backends, exact-origin CORS three-way sync, and the public/private boundary.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
  - id: openwiki-source-6536b78230930716231c6404
    resource: repo://web/console/src/app/backends-model.ts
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
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Auth, Secrets & CORS Model

The service on `:9099` is the only authenticated admin surface. It carries four
distinct credential families, and which gate applies depends on the endpoint
family. Separately, the browser talks to each router's clash_api on `:9090`
**directly**, which is why CORS origin lists must be kept identical in three
places. Never put real secret values in the repo or the wiki — placeholders only.

## Authorization decision flow

```mermaid
flowchart TD
    REQ["Request to admin mux :9099"] --> WRAP{"subscribePublicGate"}
    WRAP -->|"GET or HEAD on public subscribe JSON"| PUBREAD["Anonymous public read"]
    WRAP --> LG["loginGate"]
    LG --> CHECK{"public path, valid sbm_session, or X-Vault-Key equals VAULT_KEY"}
    CHECK -->|yes| FAM{"endpoint family"}
    CHECK -->|"no, browser navigation"| R302["302 redirect to /login"]
    CHECK -->|"no, API call"| R401["401 JSON"]
    FAM -->|"/publish"| PUB{"Origin or Referer in allowOrigins"}
    PUB -->|yes| ALLOW["handler runs"]
    PUB -->|no| PV{"X-Vault-Key equals VAULT_KEY"}
    PV -->|yes| ALLOW
    PV -->|no| R401
    FAM -->|"/router/*"| RT{"VAULT_KEY or router /version probe accepts key"}
    RT -->|yes| ALLOW
    RT -->|no| R401
    FAM -->|"/vps /ssh /pool /backends and others"| SO{"session or X-Vault-Key"}
    SO -->|yes| ALLOW
    SO -->|no| R401
```

*The outer gate admits exactly one anonymous read path; everything else must pass
the login gate before endpoint-specific auth is applied.*

## The credential layers and where each lives

| Credential | Lives in | Who can see it |
|---|---|---|
| `VAULT_KEY` (`/publish`, script channel, login bypass) | admin host `/etc/vault-edit.env` (0600, loaded via systemd `EnvironmentFile`) | only the service process; never in repo or binary |
| Clash secret (per router) | browser `localStorage` + each router's `config.json` | page user |
| Router/VPS SSH credentials | server-side SQLite `routers` / `vps` tables (0700 dir, 0600 db + wal/shm) | never echoed to UI; SSH console keeps them server-side only |
| Login password | `/etc/vault-edit/login.json` (0600, fail-closed if broken) | HMAC-signed cookie only; never logged |
| Shared pool / backend list | SQLite kv via `/pool`, `/backends` | **keys stripped** — backends sync stores names+APIs only, clash secrets stay in localStorage |

`VAULT_KEY` is read with `os.Getenv` with no default or fallback; its absence is
the service's only fatal startup error (every other init failure is a logged
warning and the service keeps running). The deploy script stages it into
`/etc/vault-edit.env` at 0600 root:root.

In the browser, `BackendsService` persists the backend list under `clashBackends`
and the global key under `vaultKey`. `keyFor(b)` prefers the backend's own key
and falls back to the global key; the same value feeds both the direct clash_api
client and the admin-API key header. Draft backends are memory-only and vanish
on refresh; `toRemoteBackends` strips key fields before syncing names/APIs to
the service, so server-side persistence never holds clash secrets.

Router SSH credentials are authoritative in SQLite. The legacy `routers.json`
is imported **once**, only when the `routers` table is empty at first boot;
afterwards the database is authoritative and the old file is neither read nor
written (it is kept only for rollback and for path echo in `/health` and the
credentials list).

## The /router/* auth rule: "能访问 clash_api 就是有密钥"

The request key is read from `X-Vault-Key`, with `X-Router-Key` as a
legacy-compatible fallback. `routerKeyValid` then:

- accepts the key outright if it equals `VAULT_KEY` (constant-time compare);
- otherwise probes `GET http://<host>:<ROUTER_CLASH_PORT>/version` (default
  `9090`) with `Authorization: Bearer <key>` through a shared client with a
  5-second timeout and passes **only on HTTP 200**;
- fails closed for an empty key, an empty host without a `VAULT_KEY` match, and
  any request-construction or network error.

Host-independent endpoints (credentials list, share config set/probe/import,
public-rule rewrite, version cache operations, bucket writes) call `routerAuth`
with an empty host: the key is accepted if **any** configured router's
clash_api accepts it. On failure the endpoint answers 401 with a message naming
both accepted key kinds ("既不是 99 的 VAULT_KEY，也不被路由 clash_api 接受").

The console's `RouterService` builds every `/router/*` header via
`backends.vaultHeaders(b)`, i.e. `X-Vault-Key = keyFor(backend)` — the same clash
key the browser already needs for direct clash_api access. Users therefore only
ever handle one secret.

**Handler ordering is load-bearing:** `requireRouter` calls `pickRouter`
(resolve SSH credentials) *before* `routerAuth`. The 400 text `未配置路由凭据`
from `pickRouter` is a trigger keyword of the console's connection gate (which
also matches `Permission denied` / SSH-failure / timeout wording). Reversing the
order would hide that signal and break the gate.

## sessionOrKeyAuth — the cookie-or-key gate for everything else

`httpx.go sessionOrKeyAuth` accepts a valid login session **or** a correct
`X-Vault-Key`. It guards the interactive management families: `/vps/*`,
`/ssh/*`, `/pool`, `/backends`, `/client-icons`, and `/rule-set/duplicates`.
Scripts that don't log in simply send the vault key, as they always have.

`/publish` is a related but distinct channel: it authorizes a same-origin
console request by matching `Origin` (falling back to `Referer`) against
`allowOrigins` with no key required, while every other caller must present
`X-Vault-Key` exactly equal to `VAULT_KEY`. Router clash secrets are **not**
specially recognized there. Bucket write operations share one helper
(`bucketWriteAuth`): same-origin passes without a key, everyone else falls back
to the full `/router/*` key check.

## Login gate (login.go)

A single-password front door wraps the whole mux. The server handler is
`subscribePublicGate(mux)`, which adds exactly one anonymous hole — `GET`/`HEAD`
on a public `/subscribe/<name>.json` — and otherwise delegates to `loginGate`.
Exempt paths are `/login`, `/health`, `/logout`, `/favicon.ico`; plus any
request carrying a correct `X-Vault-Key` (so scripts and the publish chain are
unaffected), plus valid session cookies. Unauthenticated requests split by
`loginWantsHTML`: browser navigations get a 302 to `/login`, APIs get a 401 JSON
body.

Cookie `sbm_session = v1.<expiry>.<HMAC-SHA256(expiry|password-hash)>`, HttpOnly,
SameSite=Lax (Secure when TLS or `X-Forwarded-Proto: https` indicates HTTPS),
default 7 days; the password hash is part of the MAC, so changing the login
password invalidates all existing sessions immediately. Failed logins get a
300 ms delay, are logged by source address only, and never log the password.
There is no server-side logout-token revocation list — the cookie's HMAC
binding to the password hash is the invalidation mechanism. A broken config
file (parse failure, empty password, unreadable file) triggers **fail-closed**:
a random, unlogged password, so page login always fails while `/health` and
key-bearing scripts keep working and the process stays up.

## The CORS contract

Browsers hit routers' clash_api **directly**, so each router's
`access_control_allow_origin` must list the exact page origins —
`models.ts PAGE_ORIGINS` ↔ `service/config.go allowOrigins` ↔ router config, all
three kept in sync. Origins must be exact `scheme://host:port` strings (never a
CIDR range; `10.x.x.0/24` is ineffective); a missing origin surfaces to the user
as `Failed to fetch` with no ACAO. `access_control_allow_private_network: true`
must accompany the whitelist. The console mirrors this in the UI: when
`location.origin` is not in `PAGE_ORIGINS`, the app shell shows a banner telling
the user to re-enter through a trusted origin, because the routers' CORS would
block the direct calls anyway.

On the Go side, `setCors` echoes `Access-Control-Allow-Origin` only for exact
`allowOrigins` matches, always exposes `Content-Type,X-Vault-Key,X-Router-Key`
to preflights, and marks responses `no-store`. `preflight` answers `OPTIONS`
with 204 (also on the fallback 404 handler). `allowOrigins` is a compile-time
constant: serving the console from a non-default origin means editing
`service/config.go` and rebuilding, whereas adding an origin on routers means a
backup → `sing-box check` → replace → restart cycle **per router**.
`scripts/check.sh` asserts every page origin gets an ACAO from each router on
every health run.

Browser-to-router authentication is split by transport: REST calls carry
`Authorization: Bearer keyFor(backend)`, while WebSocket endpoints
(`/traffic`, `/memory`, `/connections`, `/logs`) put the key in the `?token=`
query parameter, because sing-box reads only the query parameter for WebSocket
upgrades.

## Public boundary and the read-only file listener

The public entry serves only the desensitized homepage, rule-set files,
subscribe files and zashboard; public `/edit/` must return 404. The separate
read-only listener on `:9098` (`FILES_LISTEN`) has no auth surface by
construction: `filesMux` exposes only `GET`/`HEAD` on name-whitelisted bucket
files and subscribe JSON plus `/health`, sets `Access-Control-Allow-Origin: *`
for reads, and has a hard 404 fallback so `/edit`, `/router/*` and `/publish`
can never appear there. It is the only listener meant to be reverse-proxied
outward. `scripts/check.sh` asserts on every health run that public `/edit/` is
404 while the homepage and a sample bucket `.srs` return 200.

## Security invariants

- No secrets in repo or wiki (placeholders only);
- public surface is read-only (homepage + rule-set + subscribe + zashboard;
  `/edit/` 404 publicly);
- `/router/credentials`, `/vps/*`, `/ssh/*` never echo passwords — the SSH
  console (SSE + POST) keeps passwords server-side and only connects to
  **registered** targets (routers + ledger VPS), so it can't become an open jump
  host;
- `ROUTER_HOSTS` (comma-separated env, default two routers) gates
  `POST /router/credentials`, and unit tests pin both the default whitelist and
  its parsing; the VPS ledger similarly restricts SSH targets;
- console backend sync (`/backends`) strips key fields by construction
  (`toRemoteBackends`), and the connection gate writes the clash key and any
  typed SSH password only when submitted, clearing the password from page memory
  immediately and never persisting it in the browser;
- rotation requires moving several stores together: each router's
  `clash_api.secret` and the sing-box `services[api]` secret share one value
  (轮换时两处一起改), the admin host's `VAULT_KEY` in `/etc/vault-edit.env` plus a
  service restart, and every browser's stored keys. Rotation was deferred at
  handoff time because an older key value had already entered a public
  repository's commit history.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — router_http.go/router_store.go.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path.
- [Deployment & Release Units](../operations/deployment.md) — env handling.
- [Remote VPS Management](remote-vps.md) — the /vps/* auth surface.
