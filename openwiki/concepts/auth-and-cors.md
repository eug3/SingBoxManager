---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model (VAULT_KEY, per-backend clash secrets, router/VPS SSH credentials, login password), the request gate chain and login cookie, the dual /router/* auth probed against each router's own /version, sessionOrKeyAuth for the other management endpoints, the public read exemptions, and the exact-origin CORS contract.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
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
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-a6dfad58139bf5e5f5085013
    resource: repo://service/login_test.go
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
  - id: openwiki-source-b7409febac993a0063f19be7
    resource: repo://service/ssh_console_test.go
  - id: openwiki-source-35d9ce065858a2846175a2e7
    resource: repo://service/ssh_console.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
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
  - id: openwiki-source-661204de31f49a448950d3d0
    resource: repo://web/console/src/app/config-draft.service.ts
  - id: openwiki-source-5e2d2d4d96b4d776688555fa
    resource: repo://web/console/src/app/config-pane.ts
  - id: openwiki-source-a4eb7af806e5bfcc9337c1f0
    resource: repo://web/console/src/app/models.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Auth, Secrets & CORS Model

Access control is layered by *who owns the credential*: the admin host owns
`VAULT_KEY` and the login password, the browser owns each router's clash
secret, and the service owns router/VPS SSH credentials. Every HTTP surface
then picks one of four gates — the site-wide login gate, `sessionOrKeyAuth`,
`routerAuth`/`requireRouter`, or the same-origin `publishAllowedOrigin` check —
and the browser-facing CORS whitelist is a hard-coded, exact-origin list that
must stay in sync with each router's `config.json`.

## Credential layers and where each lives

| Credential | Lives in | Who can see it |
|---|---|---|
| `VAULT_KEY` (script channel, login bypass, `/publish`, `/router/*`) | admin host `/etc/vault-edit.env` (0600), injected by systemd `EnvironmentFile`; container: `.env` / `env_file` | only the service process; the binary refuses to start when it is empty |
| per-router clash secret | browser `localStorage` (`clashBackends` per-backend key, `vaultKey` global fallback) **and** each router's `config.json` (`experimental.clash_api.secret`) | the page user |
| Router SSH credentials | SQLite `routers` table in `/etc/vault-edit/sbm.db` (dir 0700, db + `-wal` + `-shm` 0600, WAL) | only the service; APIs never echo the password |
| Remote VPS credentials | SQLite `vps` table in the same database | only the service; SSH console keeps them server-side |
| Login password + session secret | `/etc/vault-edit/login.json` (0600, dir 0700; `LOGIN_FILE` overrides) | the service only; never logged |
| Shared pool / backend list | SQLite `kv` (`shared_pool_v2`, `ui_backends`) | keys stripped — `/backends` sync carries names + APIs only, clash secrets stay in `localStorage` |

Details that matter when changing any of these:

- `VAULT_KEY` is read once at process start (`config.go`); `main` calls
  `log.Fatal` if it is empty, so a misconfigured host does not run in a
  degraded "no auth" state. Everything else (SQLite, storage, login file)
  fails soft with a warning.
- Router credentials moved to SQLite. `routers.json` is read **only** as a
  one-shot first-boot migration source when the `routers` table is empty
  (`migrateFromFiles`); afterwards the database is authoritative and the old
  file is neither read nor written. `ROUTERS_FILE` now only feeds the
  migration import and the path echoed by `/health` and the credentials list.
- The console persists `clashBackends` (list of name/api/key) and `vaultKey`
  in `localStorage`; `keyFor(b)` prefers the backend's own key and falls back
  to the global key; draft backends are memory-only and vanish on refresh.
  `vaultKey(b?)` / `vaultHeaders(b?)` then reuse that same key as
  `X-Vault-Key` for `/router`, `/vps`, `/ssh`, `/share`, `/backends`, `/pool`
  and `/publish`.

## The request gate chain

`main.go` installs `subscribePublicGate(mux)` as the server `Handler`.
`subscribePublicGate` wraps `loginGate(mux)` and punches exactly one hole: a
`GET`/`HEAD` request whose path is `/subscribe/<valid-subscribe-name>.json`
goes straight to the mux, bypassing the login gate. Everything else — including
`/subscribe/list`, `/subscribe/save` and `DELETE /subscribe/<name>` — reaches
`loginGate`.

```mermaid
flowchart TD
    Req["Request on the main listener"] --> Sub{"GET or HEAD and path matches /subscribe/name.json"}
    Sub -- yes --> Mux["mux dispatch"]
    Sub -- no --> Gate{"loginPublic path, or valid sbm_session cookie, or X-Vault-Key equals VAULT_KEY"}
    Gate -- yes --> Mux
    Gate -- no --> Html{"loginWantsHTML"}
    Html -- yes --> Redir["302 to /login"]
    Html -- no --> Pf{"preflight OPTIONS"}
    Pf -- yes --> NoContent["204 with CORS headers"]
    Pf -- no --> Unauth["401 JSON not logged in"]
```

The outer gate is what keeps most handlers small: `/rule-set/index`,
`/rule-set/search`, `/share/health`, `/db/info`, `/edit/`, `/static/` and the
router-reading endpoints rely on the gate alone. The login gate's own
allow-list is `loginPublic`: `/login`, `/logout`, `/health`, `/favicon.ico`;
plus any request carrying `X-Vault-Key` equal to `VAULT_KEY` (constant-time
compare, empty key never matches) and any request with a valid `sbm_session`
cookie. Unauthenticated browser navigations get a 302 to `/login`; everything
else runs `preflight` (so cross-origin preflights still get 204) and then a 401
JSON body.

### The session cookie

`sbm_session = v1.<expiryUnix>.<hex HMAC-SHA256>`. The HMAC key is the
`sessionSecret` stored in `login.json`; the signed message is
`<expiry>|<sha256Hex(password)>`. Because the password hash is part of the MAC,
changing the login password invalidates every outstanding cookie immediately —
there is no server-side revocation list, and `/logout` only clears the cookie.
The cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, `MaxAge = sessionDays*86400`
(default 7 days), and `Secure` when the request is TLS or carries
`X-Forwarded-Proto: https`.

`loadLogin` runs once at startup and has three failure postures:

| Situation | Behaviour |
|---|---|
| `login.json` missing (first boot) | created at 0600 with the built-in default password and a random session secret; the log says "default password" but never prints it |
| unreadable, unparsable JSON, or empty `password` | **fail-closed**: a random 32-byte password + random session secret kept only in memory. Page login is impossible, the service stays up, and `/health` plus the `X-Vault-Key` channel keep working |
| `sessionSecret` / `sessionDays` missing | filled with defaults and written back (these are not security decisions) |

Login submission is `POST /login` with a form body only (never `GET`, so the
password cannot land in a URL or access log). A wrong password sleeps 300 ms,
logs only the source address, and answers 401; `X-Requested-With: fetch` makes
the handler reply with JSON instead of re-rendering the login page.

## `/router/*`: dual auth validated against the router itself

The rule is "being able to reach `clash_api` *is* holding the key". The request
key is read from `X-Vault-Key`, falling back to the legacy `X-Router-Key`.

```mermaid
flowchart TD
    Start["routerAuth host key"] --> Empty{"key empty"}
    Empty -- yes --> Fail["401 key rejected"]
    Empty -- no --> Vault{"key equals VAULT_KEY"}
    Vault -- yes --> Pass["authorized"]
    Vault -- no --> HostEmpty{"host empty"}
    HostEmpty -- no --> Probe["GET router /version with Bearer key, 5s timeout"]
    HostEmpty -- yes --> EachHost["probe every host from loadRouters"]
    EachHost --> Probe
    Probe --> Code{"HTTP 200"}
    Code -- yes --> Pass
    Code -- no --> Fail
```

- `routerKeyValid` fails closed on an empty key, on an empty host that did not
  match `VAULT_KEY`, and on any request-construction, transport or non-200
  outcome. The probe port comes from `ROUTER_CLASH_PORT` (default 9090) and the
  client is a shared 5-second-timeout `http.Client`.
- `routerAuth(w, r, host)` tries the given host first. When `host == ""` and
  the key was not `VAULT_KEY`, it iterates every host from `loadRouters()` and
  accepts the key if **any** configured router's `clash_api` accepts it. The
  failure answer is a 401 whose message names both accepted key kinds
  (`密钥不正确（既不是 99 的 VAULT_KEY，也不被路由 clash_api 接受）`).
- Host-independent endpoints call `routerAuth(w, r, "")`: the credentials
  list, the storage write endpoints (`POST /share/config`, `/share/probe`,
  `/share/import` — the masked `GET /share/config` is open like
  `/share/health`), the public-rules preview/apply pair, the version-cache
  endpoints (list, available, download, remove — deploy is per-host), and
  `bucketWriteAuth` (rule-set create/rename/delete, subscribe list/save/delete,
  `/pool/ping`) after its same-origin check.
- Per-host endpoints go through `requireRouter`, which resolves credentials
  with `pickRouter` **before** calling `routerAuth`. That ordering is
  load-bearing: the 400 text `未配置路由凭据` produced by `pickRouter` is a
  trigger keyword of the console's connection gate (`config-pane.ts`,
  `config-draft.service.ts`), which also matches `Permission denied`, `ssh`,
  `bad key` and 401 wording to decide whether to prompt for SSH credentials.
  Reordering the two checks would turn "this router has no credentials yet"
  into a 401 and break that gate.
- On the console side `RouterService.headers()` is
  `backends.vaultHeaders(b)`, i.e. `X-Vault-Key = keyFor(backend)` — the same
  clash secret the browser already uses for direct `clash_api` access. Users
  therefore never type a second key.

## `/publish` and rule-bucket writes

`POST /publish` authorizes with `publishAllowedOrigin(r)`: it matches the
`Origin` header exactly against `allowOrigins`, and if `Origin` is absent it
parses `Referer` down to `scheme://host` and matches that. A same-origin
console request needs no key at all. Every other caller must present
`X-Vault-Key` exactly equal to `VAULT_KEY`; router clash secrets are **not**
specially recognized on this channel.

`bucketWriteAuth` (rule-set create/rename/delete, subscribe list/save/delete,
`/pool/ping`) layers the same two options: same-origin page request, or
`routerAuth(w, r, "")` so a script may use either `VAULT_KEY` or any router's
clash secret.

## `sessionOrKeyAuth`: cookie-or-key for the interactive families

`sessionOrKeyAuth` accepts a valid `sbm_session` **or** `X-Vault-Key` equal to
`VAULT_KEY`, otherwise it writes 401 `未登录或密钥不正确`. It guards the newer
interactive families:

`/vps/*`, `/ssh/*`, `/pool`, `/backends`, `/client-icons`,
`/rule-set/duplicates` (GET and POST).

Notes for callers:

- The console sends `X-Vault-Key` with the value of `vaultKey()`; when no clash
  key is configured the header is empty, `hasVaultKeyHeader` fails, and the
  request is authenticated by the login cookie instead. That is the normal
  browser path.
- `/ssh/stream` is consumed through `EventSource`, which cannot set headers, so
  the SSE stream can only authenticate with the cookie. All six `/ssh/*`
  endpoints are covered by `TestSshEndpointsRequireAuth`, and the per-family
  handlers have analogous "requires auth" tests (`/backends`, `/pool`,
  `/vps/*`, `/vps/version/*`, `/vps/inbound/*`).

## The CORS contract

`setCors` echoes `Access-Control-Allow-Origin` **only** for an exact match
against `allowOrigins`; for any other origin it simply omits the header and
lets the browser block the response. Independently of the origin it always
sets:

- `Access-Control-Allow-Headers: Content-Type,X-Vault-Key,X-Router-Key`
- `Access-Control-Allow-Methods: GET,POST,DELETE,OPTIONS`
- `Cache-Control: no-store`

`preflight(w, r)` applies `setCors` and answers `OPTIONS` with 204; every
handler calls it first, including the fallback 404 handler and the login gate,
so preflights never fall through to an auth error.

`allowOrigins` is a compile-time constant in `service/config.go`, mirrored by
`PAGE_ORIGINS` in the console's `models.ts`. Serving the console from a
different origin means editing the Go slice and rebuilding the binary —
`.env.example` says so explicitly. Adding an origin on the router side is a
per-router backup → `sing-box check` → replace → restart cycle (each router's
`access_control_allow_origin` must list the same exact strings, usually with
`access_control_allow_private_network: true`).

Operational facts:

- Origins must be exact `scheme://host:port` strings; CIDR ranges are
  ineffective. A missing origin surfaces to the user as `Failed to fetch` with
  no ACAO — the README's most common troubleshooting row.
- `scripts/check.sh` continuously asserts the contract: for both page origins
  it sends `OPTIONS /version` with an `Origin` header to every router and fails
  the run if no `Access-Control-Allow-Origin` comes back. A legacy origin that
  the Go service no longer accepts is reported as an informational line only.
- The console mirrors the whitelist in the UI: `originOk` is
  `PAGE_ORIGINS.includes(location.origin)`, and the app shell shows a banner
  telling the user to re-enter through a trusted origin, because the routers'
  CORS would block the direct calls anyway.
- Browser-to-router authentication is split by transport: REST calls carry
  `Authorization: Bearer keyFor(backend)`, while WebSocket endpoints
  (`/traffic`, `/memory`, `/connections`, `/logs`) put the key in the
  `?token=` query parameter because sing-box only reads the query parameter for
  WebSocket upgrades.
- Public reads deliberately opt out of the whitelist: rule-set files and
  subscribe files are served with `Access-Control-Allow-Origin: *` on both the
  main listener and the read-only file listener.

## The public read boundary

Two listeners, two very different exposure profiles:

| Listener | Surface | Auth |
|---|---|---|
| main `:9099` (`LISTEN`) | full mux: management console, `/router/*`, `/publish`, plus `/subscribe/<name>.json` | login gate, with the `/subscribe/<name>.json` exemption |
| files `:9098` (`FILES_LISTEN`, hot-restarted from the storage config's `filesListen`) | `GET`/`HEAD /rule-set/<bucket>.{json,srs}`, `GET`/`HEAD /subscribe/<name>.json`, `GET /health`; anything else hard-404s | none by construction |

The file listener has no auth surface at all: it only allows `GET`/`HEAD` on
whitelist-matched bucket and subscribe names, answers `Access-Control-Allow-Origin: *`,
and ends in a catch-all 404, so `/edit`, `/router/*` and `/publish` can never
appear there. It is the only listener meant to be reverse-proxied outward.

The public entry point (NAS static site) serves the desensitized homepage,
rule-set files, subscribe files and zashboard. Public `/edit/` must return 404,
and `scripts/check.sh` asserts exactly that on every health run (public
`/edit/` 404, homepage 200, sample bucket `.srs` 200).

## Rotation and operational notes

- Rotating the clash secret moves several stores together: each router's
  `experimental.clash_api.secret` and the sing-box `services[api].secret` share
  the same value (documented as 轮换时两处一起改), the admin host's `VAULT_KEY`
  in `/etc/vault-edit.env` plus a `systemctl restart vault-edit`, and every
  browser's stored keys. The runbook's order is: router secrets → admin env →
  restart vault-edit → restart sing-box on the routers → re-enter the key in
  the page.
- Rotation is still an open item: an old key reached a public repository's
  history through the deleted early Python service (commit `0853993`), so the
  runbook tracks it as a TODO.
- `ROUTER_HOSTS` (comma-separated, default two routers) is the whitelist that
  `POST /router/credentials` enforces, preventing the service from becoming an
  arbitrary SSH jump host; unit tests pin both the default two-host list and the
  parsing behaviour.
- The SSH console only connects to **registered** targets (routers from the
  `routers` table plus ledger VPS from the `vps` table), caps concurrent
  sessions at 8, and reaps sessions after 15 minutes idle / 8 hours total.
- No secrets belong in the repo or this wiki — placeholders only.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — where `router_http.go`, `router_store.go` and `login.go` sit.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authenticated write path behind `/router/apply`.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the `/publish` chain and its same-origin shortcut.
- [SQLite Persistence](persistence-sqlite.md) — the `routers` / `vps` tables and the legacy-file migration.
- [Remote VPS Management](remote-vps.md) — the `/vps/*` surface and its credentials.
- [Rule Storage (ShareFS)](storage-sharefs.md) — the file listener and bucket whitelist.
- [Deployment & Release Units](../operations/deployment.md) — env handling, `login.json`, and the container caveats.
