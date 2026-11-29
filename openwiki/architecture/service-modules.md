---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service — the full HTTP route table with implementing file per endpoint, shared helpers in httpx.go, env-driven configuration, startup order, and the deliberate degradation philosophy (warn-not-exit except VAULT_KEY).
tags: [go, vault-edit, route-table, httpx, env-config, startup, degradation]
---

# Go Service (vault-edit) Module Map

Single Go package (`service/`, module `singboxmanager/vault-edit`, Go
1.27.4): one binary serving the console, the bucket channel, the router
SSH channel, the version manager, the VPS ledger, and the browser SSH
console. `main.go`'s header comment is the **authoritative route table**
— new endpoints are added there.

## Route table (endpoint → implementing file)

| Endpoint | File |
|---|---|
| `GET /health`, `/`, `/db/info` | main.go |
| `GET/POST /login`, `GET\|POST /logout` | login.go |
| `GET /edit/`, `/static/`, `/rule-set/<bucket>` read, `DELETE /rule-set/` | files.go |
| `GET /rule-set/index`, `POST /rule-set/create\|rename` | buckets.go |
| `POST /publish` | publish.go |
| `GET /share/health`; `GET\|POST /share/config`, `POST /share/probe\|import` | share_health.go / sharecfg.go |
| `GET\|POST /public/rules/preview\|apply` | public_rules.go |
| `GET /router/config\|rules\|clients\|apistatus`, `POST /router/check\|apply\|restart` | router_http.go / rules_summary.go / router_clients.go / router_apistatus.go |
| `GET\|POST /router/versions…` (list/available/download/deploy/remove) | version.go |
| `GET\|POST\|DELETE /router/credentials` | router_store.go |
| `GET /vps/list`, `POST /vps/save\|preview\|probe\|deploy`, `DELETE /vps` | vps_http.go / vps.go |
| `GET /ssh/targets\|stream`, `POST /ssh/open\|input\|resize\|close` | ssh_console.go |
| read-only file port :9098 (only `/rule-set/*` + `/health`) | files_server.go |

## httpx.go conventions every handler reuses

`writeJSON` (explicit Content-Length for script assertions) ·
`fail` (`{"error": …}` shape the frontend's `errMsg()` parses) ·
`preflight` (CORS + OPTIONS in one call) · `safeJoin` (containment via
Clean-absorb + prefix check) · `readJSON`/`readJSONLenient` (16 MB body
cap everywhere — one oversized-body DoS path fixed by audit; lenient
variant for endpoints where the body is optional). `setCors` answers
ACAO only for the exact `allowOrigins` list and always sets no-store.

## config.go — the single source of env vars and whitelists

`LISTEN` (:9099) · `PAGE_DIR` / `STATIC_DIR` · `SINGBOX` (compiler) ·
`VAULT_KEY` (**required — the only fatal miss**) · `SHARE_*`/`SMB_*`/
`SFTP_*` storage seeds · bucket regex `^(rs-[a-z0-9-]+|bard-domains)$`
· `ruleKeys` (domain/domain_suffix/domain_keyword/ip_cidr) ·
`allowOrigins` (compile-time constant, must match the frontend's
PAGE_ORIGINS). Later files add their own envs on the same `env()`
helper: `DB_FILE`, `ROUTER_HOSTS`, `ROUTER_CONFIG/_SINGBOX/_INIT`,
`LOGIN_FILE`, `SINGBOX_CACHE/_MIRRORS/_GH_TOKEN` — full matrix with
defaults in docs/deploy.md §2.

## Startup order & degradation philosophy (main.main)

1. `VAULT_KEY` missing → **fatal** (the only exit).
2. SQLite open + migrate — warn only, service runs degraded (`/health` `dbOK`).
3. Login config — fail-closed semantics inside login.go, service continues.
4. Hot-install storage config, start the :9098 files port — warn only.
5. First share probe — warn only; `/publish` will 503 until it recovers.
6. Mount routes, listen on :9099 behind the login gate.

The HTTP server deliberately has **no WriteTimeout**: apply and version
deploy are legitimately long synchronous requests; ReadHeaderTimeout +
IdleTimeout bound the slowloris surface instead.

## Related pages

- [System Overview & Topology](overview.md) — where this binary sits.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the auth columns above.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — router_ssh/router_http in action.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — publish.go in action.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
