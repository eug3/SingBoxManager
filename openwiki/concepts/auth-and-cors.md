---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model (VAULT_KEY, per-backend clash secrets, router SSH credentials, login gate) — the dual /router/* auth scheme validated against router /version, sessionOrKeyAuth for /vps /ssh /pool /backends, exact-origin CORS requirements, and the public/private boundary.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
---

# Auth, Secrets & CORS Model

## The credential layers and where each lives

| Credential | Lives in | Who can see it |
|---|---|---|
| `VAULT_KEY` (`/publish`, script channel, login bypass) | admin host `/etc/vault-edit.env` (0600) | only the service process |
| clash secret (per router) | browser localStorage + router config | page user |
| Router/VPS SSH credentials | server-side SQLite (`routers` / `vps` tables; 0600 dir + 0600 db + 0600 wal/shm) | never echoed to UI; page clears after submit; SSH console keeps them server-side only |
| Login password | `/etc/vault-edit/login.json` (0600, fail-closed if broken) | HMAC-signed cookie only; never logged |
| Shared pool / backend list | SQLite kv via `/pool`, `/backends` | **keys stripped** — backends sync stores names+APIs only, clash secrets stay in localStorage |

## The /router/* auth rule: "能访问 clash_api 就是有密钥"

The server validates the presented key (X-Vault-Key or X-Router-Key)
against **the router's own `/version`** — 200 means allowed.
`VAULT_KEY` also works unconditionally; a key accepted by **any**
registered router passes host-less endpoints (e.g. credentials list).
The frontend sends `X-Vault-Key = that backend's clash key`
(`router.service.ts headers()`), so users only ever handle the key
they already need for direct clash_api access. `/publish` still
requires VAULT_KEY or a page-same-origin request (Origin/Referer in
allowOrigins).

## sessionOrKeyAuth — the cookie-or-key gate for everything else

`httpx.go sessionOrKeyAuth` accepts a valid login session **or** a
correct `X-Vault-Key`. It guards the newer interactive families:
`/vps/*`, `/ssh/*`, `/pool`, `/backends`, `/client-icons`,
`/rule-set/search`, `/rule-set/duplicates`. Scripts that don't log in
simply send the vault key, as they always have.

## The CORS contract

Browsers hit routers' clash_api **directly**, so each router's
`access_control_allow_origin` must list the exact page origins —
`models.ts PAGE_ORIGINS` ↔ `service/config.go allowOrigins` ↔ router
config, all three in sync. Origins must be exact `scheme://host:port`
(never CIDR); the shell shows a trust banner when `location.origin`
isn't whitelisted. WebSocket auth uses `?token=` query (sing-box
reads nothing else).

## Login gate (login.go, 2026-11-28)

Single-password front door wrapped around the whole mux
(`Handler: loginGate(mux)`): exempt paths are `/login`, `/health`,
`/logout`, favicon — plus any request carrying a correct
`X-Vault-Key` (so scripts and the publish chain are unaffected), plus
valid session cookies. Unauthenticated requests split by
`loginWantsHTML`: browser navigation → 302 to `/login`; APIs → 401
JSON. Cookie `sbm_session = v1.<exp>.<HMAC(exp|pw-hash)>`, HttpOnly,
SameSite=Lax (Secure when TLS/x-forwarded-proto says https), 7 days;
changing the password invalidates all sessions; failed logins get a
300 ms delay and never log the password. Broken config file →
fail-closed (random unlogged password), service keeps running
degraded. The server has no logout-token revocation list — the
cookie's HMAC binding to the password hash is the invalidation
mechanism.

## Security invariants

- No secrets in repo or wiki (placeholders only);
- public surface is read-only (homepage + rule-set + zashboard;
  `/edit/` 404 publicly);
- `/router/credentials`, `/vps/*`, `/ssh/*` never echo passwords —
  the SSH console (SSE + POST) keeps passwords server-side and only
  connects to **registered** targets (routers + ledger VPS), so it
  can't become an open jump host;
- console backend sync (`/backends`) strips key fields by
  construction (`toRemoteBackends`);
- rotation requires syncing env + all router configs (open item —
  the historical key reached a public repo's history via the deleted
  early Python service, commit `0853993`);
- ROUTER_HOSTS / VPS ledger whitelist prevents the service becoming
  an open SSH jump host.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — router_http.go/router_store.go.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path.
- [Deployment & Release Units](../operations/deployment.md) — env handling.
- [Remote VPS Management](remote-vps.md) — the /vps/* auth surface.
