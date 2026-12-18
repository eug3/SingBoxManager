---
type: concept
title: Auth, Secrets & CORS Model
description: Credential layers and the gate chain on :9099 — loginGate with the single anonymous /subscribe/<name>.json exception (subscribePublicGate), /router/* dual clash-secret auth, sessionOrKeyAuth, origin-scoped /publish, exact-origin CORS, and the read-only public boundary.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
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
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Auth, Secrets & CORS Model

This page describes who holds each secret, which gate protects each endpoint family,
and where the public/private boundary sits. All hosts and addresses shown here are
placeholders; **no real secret belongs in the repo or this wiki**.

## Credential layers and where each lives

| Credential | Stored in | Who can see it |
|---|---|---|
| `VAULT_KEY` (admin key for `/publish`, scripts, login bypass) | admin host `/etc/vault-edit.env` (0600), injected via systemd `EnvironmentFile`; service reads it with `os.Getenv` and no default | service process only; never in the repo or binary |
| clash secret (one per router) | browser `localStorage` (`clashBackends` list + `vaultKey` global) and each router's `config.json` | the page user, who already needs it for direct clash_api access |
| router / VPS SSH passwords | service-side SQLite (`sbm.db`; 0700 dir, 0600 db + `-wal`/`-shm`, WAL) | never echoed to any UI; kept server-side only |
| login password | `/etc/vault-edit/login.json` (0600, fail-closed if broken) | HMAC-signed cookie only; never written to logs |
| shared backend list + display names | SQLite `kv` via `/backends` | names and API URLs only — clash keys are stripped on sync (`toRemoteBackends`) |

`VAULT_KEY` is the only fatal startup requirement: if it is unset the Go service
exits; other initialization failures only log a warning and leave the service
running in a degraded, health-reporting state. The legacy `routers.json` and
`share.json` files are imported once on first boot when the corresponding
SQLite table is empty; afterward the database is authoritative (the old files
are kept for rollback but their contents are no longer read or written).

## The gate chain on :9099

Auth is layered from an outer gate inward. A `:9099` request first passes the
login gate (with one narrow public exception), then the family-specific check.

```mermaid
flowchart TD
    REQ["Request to :9099"] --> SG{"GET or HEAD on /subscribe/name.json?"}
    SG -->|Yes| PUB["serveSubscribe - public, any origin"]
    SG -->|No| LG{"loginGate passes? public path, valid sbm_session, or X-Vault-Key"}
    LG -->|No, HTML navigation| R302["302 to /login"]
    LG -->|No, API call| R401["401 JSON"]
    LG -->|Yes| FAM{"Endpoint family"}
    FAM -->|"/router/*"| RA["routerAuth - VAULT_KEY or router clash version probe"]
    FAM -->|"/vps /ssh /pool /backends /client-icons"| SK["sessionOrKeyAuth - session or X-Vault-Key"]
    FAM -->|"/publish, bucket writes"| ORIG["Origin or Referer in allowOrigins, else VAULT_KEY"]
    FAM -->|"read-only rule-set endpoints"| OPEN["outer login gate only"]
```

*Outer-to-inner auth decision on :9099; the anonymous subscription read is the single login-gate exception.*

### Login gate and its one exception

The whole mux is wrapped by `subscribePublicGate`, which delegates to `loginGate`.
`loginGate` passes only public paths (`/login`, `/logout`, `/health`, `/favicon.ico`),
a valid `sbm_session` cookie, or a request carrying a correct `X-Vault-Key`
(so scripts and the publish chain are unaffected). Unauthenticated browser
navigations get a 302 to `/login`; API calls get a 401 JSON body.

The **single public-read exception** is `GET|HEAD /subscribe/<合法订阅名>.json`:
`subscribePublicGate` lets phone/router sing-box clients pull a subscription
anonymously, because they have no console session. Everything else under
`/subscribe/` — the list, save, and delete handlers — still goes through
`loginGate`. The path must be exactly one legal name plus `.json`, which keeps
it from becoming a directory listing.

The session cookie is `sbm_session = v1.<expiry>.<HMAC-SHA256(expiry|password-hash)>`,
HttpOnly, `SameSite=Lax`, `Secure` when TLS or `X-Forwarded-Proto: https` says so,
default 7 days. Because the password hash is part of the MAC, changing the login
password invalidates all existing sessions immediately; there is no revocation
list. Failed logins carry a 300 ms delay and are never logged with the password.
If `login.json` is unreadable, malformed, or has an empty password, `loadLogin`
fails **closed**: it installs a random, unlogged password so page login always
fails, while `/health` and key-carrying script/publish calls keep working.

### `/router/*`: "able to reach clash_api means you have the key"

The request key is read from `X-Vault-Key`, with `X-Router-Key` as a
legacy-compatible fallback. `routerKeyValid` accepts the key outright when it
equals `VAULT_KEY`; otherwise it probes `GET http://<host>:<ROUTER_CLASH_PORT>/version`
with `Authorization: Bearer <key>` through a shared 5-second-timeout client and
passes only on HTTP 200. An empty key, an empty host without a `VAULT_KEY` match,
and any probe failure all fail closed.

For host-independent endpoints (credentials list, share config, public-rule
rewrite, version listing) `routerAuth` is called with an empty host: the key is
accepted if any configured router's clash_api accepts it. On failure that layer
answers 401 with a message naming both accepted key kinds (`VAULT_KEY` or a
router clash secret).

Handler ordering is load-bearing: `requireRouter` resolves credentials with
`pickRouter` **before** calling `routerAuth`, because the 400 text
`未配置路由凭据` is a trigger keyword of the console's connection gate (which
also matches `Permission denied` / SSH-failure wording). Reversing the order
would break that gate.

The console's `RouterService` sends every `/router/*` call with `X-Vault-Key`
set to `keyFor(backend)` — the same clash key the browser already uses for
direct clash_api access. `keyFor` prefers the backend's own key and falls back
to the global key.

### `sessionOrKeyAuth`: cookie-or-key for interactive families

`sessionOrKeyAuth` accepts a valid login session **or** a correct `X-Vault-Key`
and guards the interactive families `/vps/*`, `/ssh/*`, `/pool`, `/backends`,
`/client-icons`, and `/rule-set/duplicates`. Scripts that do not log in simply
send the vault key. Read-only endpoints such as `/rule-set/search` carry no
family-level auth call and rely on the outer login gate alone.

### `/publish` and bucket writes: same-origin or key

`POST /publish` authorizes same-origin console requests by matching `Origin`
(falling back to `Referer`) against the `allowOrigins` whitelist with no key
required; every other caller must present `X-Vault-Key` exactly equal to
`VAULT_KEY` (`vaultKeyEqual`, constant-time, false if either side is empty).
Router clash secrets are not specially recognized on this channel. Bucket
create/rename/delete share the same "same-origin or full key" rule through
`bucketWriteAuth`.

## The CORS contract

Browsers hit routers' clash_api (`:9090`) **directly**, so each router's
`experimental.clash_api.access_control_allow_origin` must list the exact page
origins, with `access_control_allow_private_network: true`. Three lists must
stay in sync:

- `models.ts` `PAGE_ORIGINS` (shell trust banner),
- `service/config.go` `allowOrigins` (`/publish` origin check and service `setCors`),
- each router's clash_api `access_control_allow_origin`.

`allowOrigins` is a compile-time constant, not an environment variable: serving
the console from a non-default origin means editing `config.go` and rebuilding
the binary (as `.env.example` documents). Adding an origin on routers requires
a backup → `sing-box check` → replace → restart cycle per router. Origins must
be exact `scheme://host:port` strings — CIDR ranges are ineffective; a missing
origin surfaces to the user as `Failed to fetch` with no ACAO. The shell shows
a trust banner when `location.origin` is not in `PAGE_ORIGINS`, and
`scripts/check.sh` asserts that every page origin receives an ACAO header from
each router.

On the service side, `setCors` echoes `Access-Control-Allow-Origin` only for an
exact `allowOrigins` match, always exposes `Content-Type`, `X-Vault-Key`,
`X-Router-Key`, marks console responses `no-store`, and answers `OPTIONS` with
204 through `preflight` (including on the fallback 404 handler). Browser-to-router
auth is split by transport: REST calls carry `Authorization: Bearer keyFor(backend)`,
while WebSocket endpoints (`/traffic`, `/memory`, `/connections`, `/logs`) put
the key in the `?token=` query parameter because sing-box only reads the query
parameter for WebSocket upgrades.

## Public/private boundary

The public entry serves only the desensitized homepage, rule-set files,
subscription files, and zashboard — **not** the console. Public `/edit/` must
return 404, and `scripts/check.sh` asserts that (public `/edit/` 404, homepage
200, sample bucket `.srs` 200) on each health run.

The separate read-only file listener (`FILES_LISTEN`, default `:9098`) has no
auth surface by construction: only `GET`/`HEAD` on bucket files matching the
name whitelist and on legal subscription files, `Access-Control-Allow-Origin: *`
for reads, and a hard 404 fallback so `/edit`, `/router/*`, and `/publish` can
never appear there. It is the listener meant to be reverse-proxied outward.
This is distinct from the `:9099` subscription exception above: `:9099` serves
one anonymous subscription path, while `:9098` serves all read-only rule-set
and subscription files with an open CORS header.

## Security invariants and rotation

- No secrets in the repo or wiki; all hosts are placeholders.
- SSH credentials are never echoed back: `/router/credentials` returns only
  host, name, user, port, and a `configured` boolean; the SSH console connects
  only to registered targets (routers + ledger VPS) and keeps passwords
  server-side, so the service cannot become an open jump host. `ROUTER_HOSTS`
  and the VPS ledger whitelist enforce this at the host boundary.
- Console backend sync strips key fields by construction (`toRemoteBackends`);
  drafts are memory-only and vanish on refresh.
- Rotating the clash secret moves several stores together: each router's
  `clash_api.secret` and the sing-box `services[api]` secret share one value
  (documented as "轮换时两处一起改"), the admin host's `VAULT_KEY` in
  `/etc/vault-edit.env` plus a service restart, and every browser's stored key.
  Rotation was explicitly deferred at handoff because an older key had already
  entered a public repository's commit history; current values live only in the
  router configs and the admin host's env file.

## Focused tests

- `service/router_store.go` host whitelist and credential resolution
  (`TestRouterHostsDefault`, `TestPickRouterMissingFile`) pin the two-router
  default, comma parsing, and the `未配置路由凭据` trigger text.
- `service/login_test.go` pins the four `loadLogin` paths: default creation,
  custom password, and two fail-closed cases — always asserting the password
  never appears in logs.
- `service/db_perm_test.go` verifies 0700 dir and 0600 db/wal/shm permissions.
- `service/httpx_test.go` pins the 16 MB JSON-body limit on both `readJSON`
  and `readJSONLenient`.
- `scripts/check.sh` is the end-to-end health check for the login gate, public
  boundary, and router CORS preflights.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — router_http.go / router_store.go ownership.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path.
- [Console Data Flow](../workflows/console-data-flow.md) — how the browser uses these keys.
- [Deployment & Release Units](../operations/deployment.md) — env handling and origin sync.
- [Remote VPS Management](remote-vps.md) — the `/vps/*` auth surface.
- [Quickstart](../quickstart.md) — first login and key setup.
