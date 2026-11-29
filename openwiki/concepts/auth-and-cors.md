---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model (VAULT_KEY, per-backend clash secrets, router SSH credentials, login gate) — the dual /router/* auth scheme validated against router /version, exact-origin CORS requirements, and the public/private boundary.
tags: [auth, secrets, cors, credentials, login-gate, boundary]
---

# Auth, Secrets & CORS Model

## The credential layers and where each lives

| Credential | Lives in | Who can see it |
|---|---|---|
| `VAULT_KEY` (`/publish`, script channel, login bypass) | admin host `/etc/vault-edit.env` (0600) | only the service process |
| clash secret (per router) | browser localStorage + router config | page user |
| Router SSH credentials | server-side SQLite `routers` table (0600 dir + 0600 db + 0600 wal/shm) | never echoed to UI; page clears after submit |
| Login password | `/etc/vault-edit/login.json` (0600, fail-closed if broken) | HMAC-signed cookie only; never logged |

## The /router/* auth rule: "能访问 clash_api 就是有密钥"

The server validates the presented key (X-Vault-Key or X-Router-Key)
against **the router's own `/version`** — 200 means allowed.
`VAULT_KEY` also works unconditionally. The frontend sends
`X-Vault-Key = that backend's clash key` (`router.service.ts
headers()`), so users only ever handle the key they already need for
direct clash_api access. `/publish` still requires VAULT_KEY or a
page-same-origin request (Origin/Referer in allowOrigins).

## The CORS contract

Browsers hit routers' clash_api **directly**, so each router's
`access_control_allow_origin` must list the exact page origins —
`models.ts PAGE_ORIGINS` ↔ `service/config.go allowOrigins` ↔ router
config, all three in sync. Origins must be exact `scheme://host:port`
(never CIDR); the shell shows a trust banner when `location.origin`
isn't whitelisted. WebSocket auth uses `?token=` query (sing-box
reads nothing else).

## Login gate (login.go, 2026-11-28)

Single-password front door over everything except `/login`, `/health`,
`/logout`, favicon — and any request carrying a correct
`X-Vault-Key` (so scripts and the publish chain are unaffected).
Cookie `sbm_session = v1.<exp>.<HMAC(exp|pw-hash)>`, HttpOnly,
SameSite=Lax, 7 days; changing the password invalidates all sessions.
Broken config file → fail-closed (random unlogged password), service
keeps running degraded.

## Security invariants

- No secrets in repo or wiki (placeholders only);
- public surface is read-only (homepage + rule-set + zashboard;
  `/edit/` 404 publicly);
- `/router/credentials` and VPS endpoints never echo passwords;
- rotation requires syncing env + all router configs (open item —
  the historical key reached a public repo's history);
- ROUTER_HOSTS / VPS targets whitelist prevents the service becoming
  an open SSH jump host.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — router_http.go/router_store.go.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path.
- [Deployment & Release Units](../operations/deployment.md) — env handling.
