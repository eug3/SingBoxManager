---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model — a global single-password login gate with a session cookie and a public /subscribe exception, per-handler helpers (sessionOrKeyAuth, bucketWriteAuth, routerAuth/requireRouter, the /publish origin-or-key rule), the /router/* dual key probe, exact-origin CORS on both the service and each router, the read-only files listener, and which secrets may live in the browser (localStorage) versus SQLite and the host env file.
tags: [auth, secrets, cors, credentials, login-gate, boundary, security]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-2541a020161330e859517d60
    resource: repo://service/backends_test.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Auth, Secrets & CORS Model

There are two different authentication problems in this system, and they are solved
by two different mechanisms:

1. **Who may use the admin service on `:9099`** — a global single-password login gate
   (`sbm_session` cookie) plus a shared `VAULT_KEY` header for scripts, with exactly
   one public path exception (`/subscribe/<name>.json`).
2. **Who may talk to a router's `clash_api`** — the browser calls `:9090` directly, so
   the secret is a per-router clash secret the page already holds, and the only control
   is the router's own exact-origin CORS whitelist.

Everything below is verified against the Go handlers, not against README prose; some
docs lag the code (for example `/publish` now accepts a same-origin console request
without a key).

## Credential layers and where each lives

| Credential | Stored in | Reachable from the UI? |
|---|---|---|
| `VAULT_KEY` (`/publish`, `/router/*`, script channel, login bypass) | admin host `/etc/vault-edit.env` (mode `0600`, installed `root:root`, injected by systemd `EnvironmentFile`); read with `os.Getenv`, no default | never echoed |
| Login password + `sessionSecret` | `/etc/vault-edit/login.json` (`LOGIN_FILE` overrides; file `0600`, dir `0700`) | password never returned or logged |
| Per-router clash secret | browser `localStorage` (`vaultKey` global + `key` per backend) and each router's `config.json` (`experimental.clash_api.secret`; `services[api].secret` carries the same value) | page user only, never synced to the server |
| Router SSH credentials | SQLite `routers` table in `/etc/vault-edit/sbm.db` (dir `0700`, db + `-wal` + `-shm` `0600`, WAL) | never echoed (list returns `configured` boolean only) |
| Remote VPS ledger credentials | SQLite `vps` table (`DB_FILE` overrides the path) | never echoed |
| SMB/SFTP storage passwords | SQLite `kv` row `shareConfig` | masked as `passSet` in every response; blank stored-password fields on save keep the old value (`keepStoredPasswords`) |
| Backend list, shared pool, client icons | SQLite `kv` (`ui_backends`, …) | **no keys** by construction |

No real secrets belong in the repository or in this wiki — describe environment
variable *names* and placeholder hostnames (`console.lan`, `router-a.lan`), never values.

`VAULT_KEY` being unset is the service's only fatal startup error; every other
initialization failure only logs a warning so `/health` can report a degraded service.

## The global login gate on `:9099`

`main.go` serves `Handler: subscribePublicGate(mux)`, which wraps `loginGate(mux)`.
A request therefore passes two layers before it ever reaches a handler:

```mermaid
flowchart TD
    A["request to :9099"] --> B{"subscribePublicGate: GET or HEAD on /subscribe/NAME.json"}
    B -->|yes| H["handler"]
    B -->|no| C{"loginGate: loginPublic path, or valid sbm_session cookie, or correct X-Vault-Key"}
    C -->|yes| H
    C -->|no| D{"loginWantsHTML"}
    D -->|yes| E["302 to /login"]
    D -->|no| F{"OPTIONS"}
    F -->|yes| G["204 preflight, no ACAO for unknown origins"]
    F -->|no| I["401 JSON, not logged in"]
```

*Caption: request admission on the admin listener, from `subscribePublicGate` through `loginGate` to the per-handler auth helpers.*

- `loginPublic` exempts exactly `/login`, `/logout`, `/health`, `/favicon.ico`.
- `loginWantsHTML` splits the rejection into a page redirect (GET/HEAD targeting `/`,
  a directory-ish path, `.html`, `/static/`, `.js`, `.css`, or `Accept: text/html`) and a
  JSON `401` for everything else — `scripts/check.sh` pins both halves (unauthenticated
  `/edit/` → 302, unauthenticated `/router/config` and `/share/health` → 401).
- `preflight` runs before the `401`, so a CORS preflight from an unauthenticated page is
  answered `204` instead of being blocked with a JSON error.

### The one gate exception: public subscribe reads

`subscribePublicGate` (`subscribe.go`) is a deliberate, minimal hole in the login gate:
`GET`/`HEAD` on `/subscribe/<valid name>.json` reaches `serveSubscribe` without a cookie,
because phones and routers pull subscription files with no browser session. The path must
match `subscribePublicPath` exactly — `/subscribe/list`, `POST /subscribe/save` and
`DELETE /subscribe/<name>` all still go through `loginGate`.

### Session cookie

`sbm_session = v1.<expiryUnix>.<hex HMAC-SHA256>`, where the MAC is keyed by
`currentLogin.SessionSecret` over `"<expiry>|<sha256Hex(password)>"`. `sessionValid`
checks the version tag, parses the expiry, rejects expired values, and re-derives the
MAC for a constant-time compare. Because the password hash is inside the MAC, changing
the login password invalidates every outstanding cookie at once.

`setSessionCookie` sets `HttpOnly`, `SameSite=Lax`, `Path=/`, `MaxAge` from
`sessionDays` (default 7), and `Secure` when the request arrived over TLS or with
`X-Forwarded-Proto: https`. There is **no** server-side revocation list: `/logout`
only expires the cookie in the browser, so a stolen cookie stays valid until its expiry
or until the password changes.

### Fail-closed login configuration

`loadLogin` runs once at startup:

| Situation | Behaviour |
|---|---|
| file missing (first boot) | creates it `0600` with a compiled-in default password and a random `sessionSecret`; logs only "using the default password" |
| unreadable, malformed JSON, or empty `password` | **fail-closed**: a random, never-persisted, never-logged password plus random `sessionSecret`; page login is impossible, but the service keeps serving `/health` and every `X-Vault-Key` script path |
| only `sessionSecret`/`sessionDays` missing | filled with defaults and written back (otherwise every restart would log everyone out) |

The password is never printed on any path; a failed `POST /login` sleeps 300 ms and logs
only the source address. `login_test.go` pins all of these, including that the log text
never contains the configured or default password.

## The per-handler auth helpers

`loginGate` already decides who reaches a handler, but handlers still carry their own
explicit helper. That is defense in depth *and* the contract enforced by unit tests that
call handlers directly, bypassing the gate (`TestBackendsAuthRequired`,
`TestSshEndpointsRequireAuth`, `TestPoolAuthRequired`, `TestHandleRuleSetDuplicates_AuthAndDraftOverlay`,
`TestVpsClientsRequiresAuth`).

| Helper | Accepts | Guards |
|---|---|---|
| `sessionOrKeyAuth` (`httpx.go`) | correct `X-Vault-Key` **or** a valid session cookie; else `401` | `/vps/*`, `/ssh/*` (targets, open, stream, input, resize, close), `/pool` + `/pool/ping`, `/backends`, `/client-icons`, `/rule-set/duplicates` |
| `routerAuth(w, r, host)` (`router_http.go`) | `VAULT_KEY`, or a key the given host's `clash_api` accepts | `/router/*` handlers |
| `routerAuth(w, r, "")` | `VAULT_KEY`, or a key **any** configured router accepts | host-independent endpoints: `/router/credentials` list and delete, `/share/config` set, `/share/probe`, `/share/import`, the `/public/rules/*` preview and apply pair, `/router/versions/download` and `/router/versions/remove` |
| `requireRouter(w, r, host)` | `pickRouter` then `routerAuth(w, r, host)` | every host-scoped `/router/*` handler (`/router/config`, `/router/check`, `/router/apply`, `/router/restart`, `/router/config/write`, `/router/dns/*`, `/router/versions/deploy`, `/router/clients`, `/router/apistatus`, `/router/rules*`) |
| `bucketWriteAuth(w, r)` (`buckets.go`) | same-origin console request **or** `routerAuth(w, r, "")` | `/rule-set/create`, `/rule-set/rename`, `DELETE /rule-set/<bucket>.json`, the `/subscribe/*` list, save and delete endpoints, `/pool/ping` |
| the publish rule (`publishAllowedOrigin(r) \|\| vaultKeyEqual(...)`, inline) | `Origin`/`Referer` in `allowOrigins`, **or** `X-Vault-Key` exactly equal to `VAULT_KEY` | `/publish`, `/rule-set/geoip-refresh` |

A handful of read-only handlers intentionally carry **no** helper and rely on the global
login gate alone: `GET /rule-set/index`, `GET /rule-set/<bucket>.{json,srs}`,
`GET /rule-set/search`, `GET /share/health`, `GET /share/config`, `GET /db/info`. Their
"open" comments mean *the same bar as the rest of the admin UI*, not *anonymous from the
internet* — the gate is the only thing standing in front of them.

**Rule for new endpoints:** pick one of the helpers above (or, for read-only data, rely
deliberately on `loginGate` and say so in a comment) instead of writing a new key check.
An ad-hoc check silently changes which credential sets are accepted and escapes the
direct-handler tests.

## The `/router/*` dual key: "can reach clash_api means you have the key"

The user-facing decision is that the key a user already needs for `clash_api` is the key
the service accepts, so nobody has to be issued a second secret.

- `routerKeyFrom` reads `X-Vault-Key`, falling back to the legacy header `X-Router-Key`.
- `routerKeyValid(host, key)` fails closed: empty key → false; `vaultKeyEqual(key)` →
  true; empty host without a `VAULT_KEY` match → false; otherwise it issues
  `GET http://<host>:<ROUTER_CLASH_PORT>/version` (default `9090`) with
  `Authorization: Bearer <key>` through the shared 5-second-timeout `clashProbeClient`
  and passes only on HTTP `200`.
- `routerAuth(w, r, "")` retries the probe against every host in `loadRouters()` and
  answers `401 密钥不正确（既不是 99 的 VAULT_KEY，也不被路由 clash_api 接受）` —
  a message that names both accepted key kinds.
- The probe target is never arbitrary: in `requireRouter` the host already came out of
  `pickRouter` (so it exists in the `routers` table), and in `POST /router/credentials`
  it has already passed the `ROUTER_HOSTS` whitelist.

`requireRouter` is the only place the ordering is visible, and the ordering is
load-bearing: **`pickRouter` runs before `routerAuth`**. A missing host or a host with no
stored credential produces `400 未配置路由凭据…`, and that string is one of the trigger
keywords of the console's connection gate (`config-pane.ts` matches
`未配置路由凭据|bad key|401|ssh|Permission denied|超时|失败`), which is what pops the
credential/connection dialog and auto-retries. Authenticating first would turn that
actionable dialog into a bare 401.

`POST /router/credentials` has the same shape for a different reason: the `ROUTER_HOSTS`
whitelist check happens *before* `routerAuth`, so a non-whitelisted host is rejected with
`400` without the service probing anything.

On the client side, `RouterService.headers(b)` delegates to
`BackendsService.vaultHeaders(b)`, which sends `X-Vault-Key = vaultKey(b) = keyFor(b)` —
the backend's own clash key if set, otherwise the global key. `/router/*` therefore works
with the exact secret the browser already uses against `:9090`.

## `/publish`, bucket writes, and the origin-or-key rule

`publishAllowedOrigin(r)` looks at `Origin` first and falls back to the `Referer`'s
`scheme://host`; both are compared with `originAllowed` (exact match against
`allowOrigins`). A request with neither header is a script and must present
`X-Vault-Key == VAULT_KEY`.

Consequences worth remembering:

- A console page from a whitelisted origin publishes with **no** key at all; the rule
  editor UI tells the user exactly that when it maps the 401.
- Router clash secrets are *not* accepted on this channel — `/publish` only compares
  against `VAULT_KEY`. Rule files are not a router-side resource.
- `/rule-set/geoip-refresh` copy-pastes the same two conditions, so the pair should be
  kept in sync if either changes.

Bucket writes go through `bucketWriteAuth`, which is the same-origin rule *or*
`routerAuth(w, r, "")` — a script may use either `VAULT_KEY` or a router clash secret
there, unlike `/publish`.

## The CORS contract

### Service side (`httpx.go`)

`setCors`:

- echoes `Access-Control-Allow-Origin: <origin>` only when `originAllowed(origin)` is
  true (exact string match against `allowOrigins`; non-matching origins get no ACAO and
  the browser blocks them);
- always sets `Access-Control-Allow-Headers: Content-Type,X-Vault-Key,X-Router-Key` and
  `Access-Control-Allow-Methods: GET,POST,DELETE,OPTIONS`;
- always sets `Cache-Control: no-store` (console responses are never cached);
- does **not** set `Vary: Origin` or `Access-Control-Allow-Credentials`.

`preflight(w, r)` calls `setCors` and answers `OPTIONS` with `204`. Nearly every handler
starts with `if preflight(w, r) { return }`, and the mux's fallback `404` handler does
too, so a preflight against an unknown path still receives the CORS headers.

### Compile-time origin list

`allowOrigins` in `service/config.go` is a hard-coded slice (the two console entry
origins), not an environment variable. Serving the console from a different origin means
editing that slice and rebuilding the Go binary — `.env.example` says so explicitly. Three
places must agree: `web/console/src/app/models.ts` `PAGE_ORIGINS`, `service/config.go`
`allowOrigins`, and each router's `config.json`.

### Router side (the real constraint)

Because the page talks to `clash_api` directly, each router's
`access_control_allow_origin` must contain the exact `scheme://host:port` strings of every
console entry point (plus `access_control_allow_private_network: true`, because the page
crosses into a private network). Origins must be exact — writing a CIDR block does
nothing — and adding one is a per-router
`cp` backup → edit → `sing-box check` → `/etc/init.d/sing-box restart` cycle.
`docs/runbook.md` §4.5 notes the optional `services[api]` service needs the same whitelist
because it shares the router's secret.

The console mirrors the whitelist instead of discovering it: `app.ts` computes
`originOk = PAGE_ORIGINS.includes(location.origin)` and `app.html` renders a banner when
the page was opened from an untrusted origin, because the direct router calls would be
blocked anyway.

`scripts/check.sh` is the standing regression test: it needs no credentials for the
gate assertions, and with `VAULT_KEY` set it loops over both routers and both console
origins asserting that an `OPTIONS` preflight gets an `Access-Control-Allow-Origin` header
back (a legacy origin is reported as an information item only).

## The read-only files listener (`:9098`)

`files_server.go` runs a second, deliberately minimal mux on `FILES_LISTEN` (default
`:9098`), hot-restarted whenever `filesListen` in the storage config changes. It is the
only listener meant to be reverse-proxied to the public internet.

- `GET /health` — tiny JSON (`ok`, `role: "files"`, file count).
- `GET|HEAD /rule-set/<bucket>.{json,srs}` — bucket files matching `rsFileRe`
  (`rs-[a-z0-9-]+` or `bard-domains`), `Access-Control-Allow-Origin: *`.
- `GET|HEAD /subscribe/<name>.json` — subscription files, name validated by
  `validSubscribeName`, `Access-Control-Allow-Origin: *`.
- Anything else — plain-text `404`. Non-GET/HEAD methods get `405` with `Allow: GET, HEAD`.

There is no login gate, no cookie, no key, and no directory browsing on this port: no
write endpoint exists, and `/edit`, `/router/*` and `/publish` cannot be reached there at
all. `Access-Control-Allow-Origin: *` is safe because every response is a read of a
whitelisted file.

The public boundary invariant extends past this listener: the public entry serves only the
desensitized homepage, rule-set files and zashboard, and the admin console on the public
entry must return `404`. `scripts/check.sh` asserts that on every run (`public /edit/` →
404, `public /` → 200, sample buckets → 200).

## Browser-side key handling: localStorage vs SQLite

`BackendsService` is the single owner of client-side credentials:

- **localStorage keys:** `clashBackends` (array of `{name, api, key}`) and `vaultKey`
  (global clash key). Bad JSON is sanitized on load and an empty list falls back to two
  default placeholders.
- **`keyFor(b)`** returns the backend's own key, falling back to the global key.
  `vaultKey(b?)` and `vaultHeaders(b?, extra?)` build `X-Vault-Key` from it for
  `/router`, `/vps`, `/ssh`, `/share`, `/version` and `/publish`.
- **Draft backends are memory-only:** `addDraft` creates an entry with `draft: true` and
  `persist()` filters drafts out, so an unsaved backend disappears on refresh.
- **Names and API URLs sync to the server; keys never do.** `toRemoteBackends` strips the
  `key` field, `POST /backends` stores `{name, api}` pairs in the SQLite `kv` row
  `ui_backends`, and `mergeRemoteBackends` re-attaches local keys by normalized API URL.
  The server side also copies each backend's display name into `routers.name` for the
  matching host, so server-side views (SSH targets, version management, DNS takeover) pick
  up renames.
- The console talks to a router's `clash_api` with `Authorization: Bearer keyFor(b)` for
  REST, and with `?token=keyFor(b)` for the WebSocket endpoints (`/traffic`, `/memory`,
  `/connections`, `/logs`) because sing-box only reads the query parameter on upgrade.

So the deliberate split is: **secrets stay in the browser's localStorage (or the admin
host's env file, or the routers' own configs); the server-side SQLite holds only names,
URLs, and credentials it needs to open SSH sessions.** Anything that would put a clash
secret into SQLite or into a `/backends` payload is a regression.

## Rotation and known history

Rotating the clash secret is a multi-store operation; the runbook's order is

1. each router's `experimental.clash_api.secret` (and the `services[api]` secret — the
   two are documented as rotating together), then restart sing-box per router;
2. `VAULT_KEY` in `/etc/vault-edit.env` on the admin host, then
   `systemctl restart vault-edit`;
3. re-enter the key in every browser (localStorage is per-browser, so each operator
   updates their own copy).

Changing the login password is separate and only touches `login.json` (plus a restart),
which invalidates all session cookies.

Rotation is still an open item: an older key value entered a public repository's commit
history through the deleted early Python service (`docs/runbook.md` §7 records the leak
path and how to check for it with `git log -S`), and the audit notes that node
passwords/UUIDs never entered history. Fixture files under `web/console/test/ops/fixtures`
that once held real credentials are git-ignored and were scrubbed to placeholders.

## Focused tests

- `service/login_test.go` — the four `loadLogin` paths (missing file, custom password,
  malformed JSON, empty password, unreadable file), that no password ever reaches the log,
  that `sessionSecret` is written back, and both `POST /login` response shapes
  (302 redirect for form posts, `200`/`400`/`401` JSON for fetch).
- `service/service_test.go` — default two-host `ROUTER_HOSTS` whitelist and its
  comma-parsing; that `pickRouter` on a missing store still says `未配置路由凭据`.
- `service/backends_test.go` — `/backends` requires auth when called directly, and the
  `ui_backends` KV row plus `routers.name` sync.
- `service/ssh_console_test.go` — every `/ssh/*` endpoint 401s without auth, and a
  whitelisted-key request for an unregistered target is rejected with `未知目标` before any
  SSH dial.
- `service/pool_test.go`, `service/buckets_dedup_test.go`, `service/vps_clients_test.go`,
  `service/vps_inbound_test.go` — the same "no auth ⇒ 401" assertion for the other
  `sessionOrKeyAuth` families.
- `service/db_perm_test.go` — the SQLite file and its sidecars stay private (`0600`).

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — where `router_http.go`, `router_store.go`, `login.go` sit.
- [Persistence: SQLite](../concepts/persistence-sqlite.md) — the `routers` / `vps` / `kv` tables and the one-time JSON migration.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path behind `requireRouter`.
- [Remote VPS Management](remote-vps.md) — the `/vps/*` auth surface.
- [Deployment & Release Units](../operations/deployment.md) — env handling and the `:9098` public entry.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — what `scripts/check.sh` asserts.
- [SSH Access & Terminal](ssh-access-and-terminal.md) — registered-target boundary and session limits.
