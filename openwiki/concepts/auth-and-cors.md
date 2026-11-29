---
type: concept
title: Auth, Secrets & CORS Model
description: The layered credential model (VAULT_KEY, per-backend clash secrets, router SSH credentials), the dual /router/* auth scheme validated against router /version, exact-origin CORS requirements, and the public/private boundary.
tags: [auth, secrets, cors, login-gate, credentials, security]
---

# Auth, Secrets & CORS Model

## Three credential layers

| Credential | Lives at | Visible to |
|---|---|---|
| `VAULT_KEY` (publish auth) | admin host `/etc/vault-edit.env` (0600) | service process only |
| clash secret (router management key) | browser localStorage + router config.json | page user |
| router SSH user/password | **SQLite `routers` table** (`/etc/vault-edit/sbm.db`, 0600 dir, WAL sidecars also 0600) | service process only; never echoed back, cleared from page memory after submit |

On top sits the **single-password login gate** (login.go, 2026-11-28):
cookie `sbm_session = v1.<expiry>.<HMAC-SHA256(exp|password-hash)>`,
HttpOnly SameSite=Lax, default 7 days. Changing the password
immediately invalidates all cookies (hash is in the HMAC). Config
`/etc/vault-edit/login.json` (0600); if unreadable/empty the service is
**fail-closed** — a random unlogged password makes page login fail but
service continue; `/health` and `X-Vault-Key` script traffic still work.
The password is never printed to logs. Passthroughs: `/login`,
`/logout`, `/health`, favicon, and any request with the correct
`X-Vault-Key` (scripts, publish chain, console API calls).

## The `/router/*` dual-key rule

User-settled principle: **whoever can reach clash_api has the key**.
The server validates the presented key by calling the target router's
`/version` with it — 200 passes. `VAULT_KEY` also works directly.
The frontend sends `X-Vault-Key: keyFor(backend)` (router.service.ts).
`/publish` remains stricter: only `VAULT_KEY` (or a same-origin page
call — Origin/Referer against `allowOrigins`, so bucket writes never
require the clash key).

## The CORS contract

Browsers hit routers' clash_api directly, so each router's
`access_control_allow_origin` must list the **exact page origins** —
`PAGE_ORIGINS` in console `models.ts` ↔ `allowOrigins` in
service/config.go ↔ router config must stay identical. Origins are
exact `scheme://host:port`, never CIDR. WebSocket auth uses `?token=`
(sing-box reads only the query param). On mismatch the console shows a
trust banner; the browser blocks the calls regardless of server probes
being green (classic misdiagnosis — runbook pit 9).

## Security invariants

- No secrets in repo, wiki, or binary; login failures don't leak the
  password to logs.
- Public surface is read-only: homepage + rule-set + zashboard;
  `/edit/` must 404 publicly (check.sh asserts).
- `/router/*` SSH orchestration only targets hosts in `ROUTER_HOSTS`;
  the browser SSH console only opens sessions to **enrolled** machines
  (routers + VPS ledger) — never an arbitrary jump host.
- Key rotation must sync: router configs → admin env → restart
  vault-edit → restart routers → re-fill page keys. Rotation is
  **pending**: an old key leaked via a deleted Python file's git
  history (runbook §7).

## Related pages

- [Go Service (vault-edit) Module Map](../architecture/service-modules.md) — where the gates live.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the auth consumer.
- [SQLite Persistence](persistence-sqlite.md) — credential storage details.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how check.sh verifies all of this.
