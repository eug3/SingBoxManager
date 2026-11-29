---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model (VAULT_KEY, per-backend clash secrets, router SSH credentials, login sessions), the dual /router/* auth scheme validated against router /version, exact-origin CORS requirements, and the public/private boundary.
tags: [auth, cors, secrets, login-gate, vault-key, session]
---

# Auth, Secrets & CORS Model

## Credential layers

| Credential | Lives in | Who can read |
|---|---|---|
| `VAULT_KEY` | `/etc/vault-edit.env` (0600, systemd env) | service process only |
| clash secret (per router) | browser localStorage + router config | page user |
| router SSH user/password | SQLite `routers` table (0600 dir/file) | service only; never echoed |
| login password | `/etc/vault-edit/login.json` (0600) | service; never logged |

## /router/* auth rule — "能访问 clash_api 就是有密钥"

The presented key is valid if it equals `VAULT_KEY`, **or** the router's
own clash_api accepts it: the server calls
`http://<router>:9090/version` with `Authorization: Bearer <key>` —
200 passes (router_http.go `routerKeyValid`). So the console sends
`X-Vault-Key = that backend's clash key` (router.service.ts) and users
never manage a second credential. Handler order matters: pickRouter
**before** auth, because the "credentials not configured" 400 is a
frontend gate trigger.

`/publish` differs: page same-origin calls pass without a key
(Origin/Referer in `allowOrigins`); scripts use `X-Vault-Key`.
Bucket write ops share this dual scheme via `bucketWriteAuth`.

## The login gate (login.go, 2026-11-28)

Single-password, no username. Session cookie
`sbm_session = v1.<exp>.<HMAC-SHA256(exp|password-hash)>`, HttpOnly,
SameSite=Lax, 7 days; changing the password instantly invalidates old
cookies. Exemptions: `/login /logout /health /favicon.ico` and any
request with a correct `X-Vault-Key` (script/publish lanes unaffected).
**Fail-closed**: unreadable/broken/empty-password config → random
in-memory password (page login always fails, service stays up, logs
warn) — the old silent fallback to a public default was a real incident.
Passwords never hit logs (early versions printed the default on every
start — fixed).

## CORS contract

Browsers talk **directly** to each router's clash_api, so every router's
`access_control_allow_origin` must list the exact page origins. The
triangulation must stay consistent:

`models.ts PAGE_ORIGINS` ↔ `service/config.go allowOrigins` ↔ each
router's clash_api whitelist (currently the 99 LAN and EasyTier origins
plus the legacy dash origin on routers).

Origins are exact `scheme://host:port` — never CIDR. WebSocket auth uses
`?token=` query (sing-box reads only that). Changing a page origin
requires syncing all three places; a mismatch shows the trust-origin
banner in the console and browser-side blocks regardless of server
health (a classic false-negative trap: probes return 200, browser
doesn't).

## Security invariants

- No secrets in repo or wiki; rotation order: router secrets → env file
  → restart vault-edit → restart routers → refill page keys.
- Public surface is read-only desensitized homepage + buckets;
  `/edit/` must 404 publicly (check.sh asserts).
- Service listens internal-only (`LISTEN :9099` never 0.0.0.0 on public
  interfaces); the :9098 files port is the only co-exposable surface.
- History note: an old key leaked via a deleted Python file's git
  history — rotation is a standing runbook item.

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the boundary.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the gated channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the 401 failure mode.
- [Angular Console Architecture](../architecture/console-frontend.md) — PAGE_ORIGINS consumer.
