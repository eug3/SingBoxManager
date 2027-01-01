---
type: concept
title: Auth, Secrets & CORS Model
description: The two-layer authorization model — a whole-mux login gate (HMAC session cookie or X-Vault-Key) plus a per-endpoint helper that decides what a request may do — along with where each credential lives, the /router/* clash-key probe, the exact-origin CORS contract, and the public read-only surfaces.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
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
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-a6dfad58139bf5e5f5085013
    resource: repo://service/login_test.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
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
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Auth, Secrets & CORS Model

Authorization on the admin port (`:9099`) is deliberately **two-layered**. The outer
layer is a single-password **login gate** that wraps the entire mux; the inner layer is a
**per-handler helper** (`bucketWriteAuth`, `routerAuth` / `requireRouter`, `sessionOrKeyAuth`,
or an inline check) that decides what the now-known caller is allowed to do. A request must
clear both. Everything else in this page — where secrets live, how router keys are probed,
which origins are allowed — hangs off that split.

## Where each credential lives

| Credential | Lives in | Who can see it |
|---|---|---|
| `VAULT_KEY` (`/publish`, script channel, login bypass) | admin host `/etc/vault-edit.env` (0600, `root:root`), injected via systemd `EnvironmentFile`; never in the repo or binary | only the service process |
| Per-router clash secret | browser `localStorage` + that router's `config.json` | page user |
| Router SSH credentials | service-side SQLite `routers` table (dir 0700, db + `-wal`/`-shm` 0600) | never echoed to any UI |
| Remote VPS SSH credentials | service-side SQLite `vps` table | never echoed to any UI |
| Login password | `/etc/vault-edit/login.json` (0600, dir 0700; `LOGIN_FILE` overrides) | HMAC-signed cookie only; never logged |
| Shared backend list | SQLite `kv` via `GET/POST /backends` | **keys stripped** — only name + API are synced; clash secrets stay in the browser |

`VAULT_KEY` is read with `os.Getenv` and has no default; its absence is the service's only
fatal startup error. Every other init failure (SQLite unavailable, storage unreachable,
files listener bind failure) logs a warning and the service keeps running degraded.

The console keeps the backend list and the global clash key in `localStorage` under
`clashBackends` and `vaultKey`; `keyFor(b)` prefers the backend's own key and falls back to
the global key, and draft backends live only in memory so they vanish on refresh.

## The login gate

`main.go` serves `Handler: subscribePublicGate(mux)`, which wraps `loginGate(mux)` and lets
exactly one extra path through (below). `loginGate` passes a request when **any** of these
hold:

- the path is public: `/login`, `/logout`, `/health`, `/favicon.ico`;
- the request carries a valid `sbm_session` cookie;
- the request carries `X-Vault-Key` exactly equal to `VAULT_KEY` (constant-time compare) —
  this is what keeps scripts, `check.sh` and the publish chain working without a login.

Otherwise the response splits on `loginWantsHTML`: browser navigations (GET/HEAD on `/`,
trailing-slash paths, `.html`, `/static/`, `.js`/`.css`, or `Accept: text/html`) get a
`302` to `/login`; APIs get `preflight` (204 for `OPTIONS`) or a `401` JSON body.

Cookie format: `sbm_session = v1.<expiry-unix>.<HMAC-SHA256(sessionSecret, "<expiry>|<sha256Hex(password)>")>`,
`HttpOnly`, `SameSite=Lax`, `Max-Age` = `sessionDays` (default 7), `Secure` when the request
arrived over TLS or `X-Forwarded-Proto: https`. Because the password hash is inside the MAC,
**changing the password invalidates every outstanding cookie immediately**; there is no
server-side revocation list, so `/logout` only clears the browser's copy. `sessionSecret` is
generated on first run and persisted, so sessions survive restarts.

Password handling invariants:

- the password is never written to a log — the startup line only says whether the default or
  a custom password is in use;
- a missing `login.json` is created (0600) with the built-in default password, which the
  operator is expected to replace (the docs say so explicitly; the value is not repeated here);
- a file that exists but cannot be read, fails to parse, or has an empty `password` makes the
  service **fail closed**: it keeps running with a random, unpersisted, unlogged password, so
  page login always fails while `/health` and `X-Vault-Key` scripts still work;
- a failed `POST /login` sleeps 300 ms, logs only the source address, and answers 401
  (JSON when `X-Requested-With: fetch`, otherwise the rendered login page).

## The /router/* key rule: "能访问 clash_api 就是有密钥"

`routerKeyValid(host, key)` is the core predicate:

1. empty key → reject;
2. key equal to `VAULT_KEY` → accept unconditionally;
3. empty host → reject;
4. otherwise probe `GET http://<host>:<ROUTER_CLASH_PORT>/version` (default port 9090) with
   `Authorization: Bearer <key>` through a shared 5-second-timeout client, drain at most 4 KiB
   of body, and accept **only** on HTTP 200.

Any construction error, transport error or non-200 fails closed. The key itself is read from
`X-Vault-Key`, falling back to the legacy `X-Router-Key` header.

`routerAuth(w, r, host)` wraps that: if `host` is empty it first tries `routerKeyValid("")`
(which only succeeds for `VAULT_KEY`) and then retries against every host in the credential
store, so a key accepted by **any** registered router passes host-independent endpoints. On
failure it answers `401` with a message naming both accepted key kinds. This is why the
console only ever has to ask for the clash key the user already needs for direct clash_api
access: `RouterService.headers(b)` sends `X-Vault-Key = vaultKey(b)` = that backend's key.

**Handler ordering is load-bearing.** `requireRouter` calls `pickRouter(rawHost)` *before*
`routerAuth`, so a missing credential yields `400` with the text `未配置路由凭据…` rather than
`401`. The console's connection gate matches on that string (together with `Permission denied`
and other SSH-failure wording) to decide whether to pop the credential dialog, so the order
must not be swapped.

## Which helper guards which endpoint group

Re-checked against the current mux; the groups are not interchangeable.

| Surface | Guard | Accepts |
|---|---|---|
| `POST /publish`, `POST /rule-set/geoip-refresh` | inline: `publishAllowedOrigin(r)` **or** `vaultKeyEqual(X-Vault-Key)` | same-origin console (`Origin`, else `Referer`, in `allowOrigins`) or `X-Vault-Key == VAULT_KEY`. A router clash secret is **not** recognized here. |
| `POST /rule-set/create`, `POST /rule-set/rename`, `DELETE /rule-set/<bucket>.json`, `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/<name>`, `POST /pool/ping` | `bucketWriteAuth` = `publishAllowedOrigin(r)` **or** `routerAuth(w, r, "")` | same-origin console, `VAULT_KEY`, or any registered router's clash secret |
| Host-scoped `/router/*`: `config`, `rules`, `rules/simulate`, `clients`, `apistatus`, `restart`, `check`, `apply`, `config/write`, `versions/deploy`, `dns/*`, `credentials` POST/DELETE | `requireRouter` = `pickRouter` then `routerAuth(host)` | `VAULT_KEY` or that host's clash secret |
| Host-independent ops: `GET /router/credentials`, `/router/versions`, `/router/versions/available`, `/router/versions/download`, `/router/versions/remove`, `POST /share/config`, `POST /share/probe`, `POST /share/import`, `GET /public/rules/preview`, `POST /public/rules/apply` | `routerAuth(w, r, "")` | `VAULT_KEY` or any registered router's clash secret |
| `/vps/*`, `/ssh/*`, `GET/POST /pool`, `/backends`, `/client-icons`, `GET/POST /rule-set/duplicates` | `sessionOrKeyAuth` | login session cookie or `X-Vault-Key == VAULT_KEY` — a clash secret is **not** accepted |
| No per-handler check (login gate only): `/share/health`, `GET /share/config`, `/rule-set/index`, `/rule-set/search`, `/rule-set/<bucket>.{json,srs}`, `/db/info`, `/edit/`, `/static/` | login gate | session cookie or `X-Vault-Key` |
| Unauthenticated by design: `GET /health`, `GET/POST /login`, `GET/POST /logout`, `/favicon.ico`, `GET/HEAD /subscribe/<name>.json` | none | anyone |

Two consequences worth keeping in mind when adding endpoints: a new write route belongs to
`bucketWriteAuth` if the console page should drive it without any key, and to
`sessionOrKeyAuth` if it should also work from a logged-in browser but not from a router
secret. Note the existing asymmetry — `/pool` uses `sessionOrKeyAuth` while its sibling
`/pool/ping` uses `bucketWriteAuth`.

## Router SSH credential store

Credentials live in the SQLite `routers` table (`/etc/vault-edit/sbm.db`, `DB_FILE` overrides;
WAL, `busy_timeout=5000`, single connection). The parent directory is forced to 0700 and the
database plus both sidecar files (`-wal`, `-shm`) are forced to 0600 — the sidecars matter
because SQLite copies the directory's permissions at creation time.

The legacy `routers.json` (`ROUTERS_FILE`) is read **once**, at first boot, and only when the
`routers` table is empty; after that the database is authoritative and the file is neither
read nor written (it is still echoed by `/health` and by the credentials list for
orientation). `user`/`port` default to `root`/`22` on read.

`POST /router/credentials` accepts a host only if it is in `ROUTER_HOSTS` (comma-separated,
default two routers) — this is what stops the service from becoming an arbitrary SSH jump
host. The whitelist check runs *before* `routerAuth`, so an unauthenticated caller can still
distinguish "host not allowed" (400) from "key wrong" (401). `GET /router/credentials`
returns host, name, user, port and a `configured` boolean only; a successful `POST` answers
with host and user only. No interface echoes a password, and the SSH console resolves targets
only from this table plus the VPS ledger (`findSshTarget`), so it cannot be pointed at an
arbitrary host either.

## CORS contract

Two independent CORS surfaces exist and they do **not** share a code path:

**The Go service** (`setCors` / `preflight`): `Access-Control-Allow-Origin` is echoed only
for an exact string match against `allowOrigins`; every response — allowed origin or not —
carries `Access-Control-Allow-Headers: Content-Type,X-Vault-Key,X-Router-Key`,
`Access-Control-Allow-Methods: GET,POST,DELETE,OPTIONS` and `Cache-Control: no-store`.
`OPTIONS` is answered with `204` by `preflight`, which every handler calls first (the login
gate calls it too, so an unauthenticated preflight is not answered with 401) and which the
fallback 404 handler also runs. Non-allowlisted origins simply get no ACAO header, and the
browser blocks the call.

**The routers**: the console's browser talks to each router's clash_api directly, so every
router's `access_control_allow_origin` must list the exact page origins, together with
`access_control_allow_private_network: true`. The three lists that must stay in sync are
`PAGE_ORIGINS` in `web/console/src/app/models.ts`, `allowOrigins` in `service/config.go`, and
each router's `config.json`. Origins must be exact `scheme://host:port` strings — CIDR ranges
are silently ineffective — and a missing origin surfaces to the user as `Failed to fetch`
with no ACAO. `scripts/check.sh` asserts on every run that both console origins get an ACAO
header from each router (and reports the legacy dashboard origin as informational only).

`allowOrigins` is a compile-time constant, not an environment variable: serving the console
from a different origin means editing `service/config.go` and rebuilding the binary, as
`.env.example` states. Adding an origin on the router side means a per-router
backup → `sing-box check` → replace → restart cycle.

The console mirrors the whitelist in the UI: when `location.origin` is not in `PAGE_ORIGINS`
the app shell shows a banner telling the user to re-enter through a trusted origin, since the
routers would block the direct calls anyway.

## Public read-only surfaces

Three boundaries are intentionally anonymous:

- **`GET/HEAD /subscribe/<name>.json` on the admin port.** `subscribePublicGate` bypasses
  `loginGate` for exactly this path (valid subscribe name + `.json`, GET/HEAD only) so phones
  and routers can pull a subscription without a console session; `serveSubscribe` adds
  `Access-Control-Allow-Origin: *`. Everything else under `/subscribe/` — list, save, delete —
  stays gated and uses `bucketWriteAuth`.
- **The read-only file listener `:9098` (`FILES_LISTEN`).** It has no auth surface by
  construction: only `GET/HEAD /rule-set/<bucket>.{json,srs}` and
  `GET/HEAD /subscribe/<name>.json` (name-whitelisted, `Access-Control-Allow-Origin: *`), plus
  a minimal `GET /health`; other methods get 405 with an `Allow` header, and a hard 404
  fallback means `/edit`, `/router/*` and `/publish` can never appear there. It is the only
  listener meant to be reverse-proxied outward.
- **The public web origin.** Only the desensitized homepage, `rule-set/` files, subscribe files
  and zashboard are served; public `/edit/` must be 404, and `scripts/check.sh` asserts that
  (public `/edit/` → 404, `/` → 200, sample bucket `.srs` → 200) on every health run.

## Browser-to-router transport

Clash credentials travel differently per transport: REST calls send
`Authorization: Bearer keyFor(backend)`, while the WebSocket endpoints (`/traffic`, `/memory`,
`/connections`, `/logs`) put the key in the `?token=` query parameter because sing-box reads
nothing else for WebSocket upgrades.

## Rotation and its blast radius

The clash secret is the same value in several stores at once: each router's
`experimental.clash_api.secret`, the sing-box `services[api]` secret (documented as
"轮换时两处一起改"), and the admin host's `VAULT_KEY` in `/etc/vault-edit.env`. The runbook's
rotation order is: change each router's `clash_api.secret` → change `/etc/vault-edit.env` →
restart `vault-edit` → restart sing-box on each router → re-enter the keys in the page (the
browser stores are the only place the page keeps them). The README repeats the advice to keep
the admin host env and the router configs in sync whenever rotating.

Rotation was still an open item at handoff because an older key value had already entered a
public repository's commit history through the deleted early Python service, so the current
values must be treated as burned.

## Tests and checks that pin this model

- `service/login_test.go` — the four `loadLogin` paths, "password never appears in a log",
  fail-closed on broken/empty/unreadable config, 0600 file creation, and the form vs fetch
  `POST /login` responses.
- `service/service_test.go` — the default two-router `ROUTER_HOSTS` whitelist, its parsing, and
  that `pickRouter` reports `未配置路由凭据` (the console gate's trigger word).
- `service/db_perm_test.go` — 0700 directory and 0600 db/`-wal`/`-shm` after a real write.
- `service/ssh_console_test.go` — 401 without auth on every `/ssh/*` handler, unknown targets
  rejected, session cap, base64 validation.
- `service/backends_test.go`, `service/pool_test.go`, `service/vps_*_test.go` — the
  `sessionOrKeyAuth` handlers reject anonymous callers.
- `scripts/check.sh` — the login gate (302 for pages, 401 for APIs), the public boundary, and
  router CORS per page origin.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — `httpx.go`, `login.go`,
  `router_http.go`, `router_store.go`.
- [Console Frontend](../architecture/console-frontend.md) — `PAGE_ORIGINS`, `BackendsService`,
  `ClashService`.
- [Persistence & SQLite](persistence-sqlite.md) — the `routers` / `vps` tables and their file
  permissions.
- [Remote VPS Management](remote-vps.md) — the `/vps/*` `sessionOrKeyAuth` surface.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path.
- [Deployment & Release Units](../operations/deployment.md) — env handling and the env file.
