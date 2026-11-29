---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service — the full HTTP route table with implementing file per endpoint, shared helpers in httpx.go, env-driven configuration, startup order, and the deliberate degradation philosophy (warn-not-exit except VAULT_KEY).
tags: [go, vault-edit, routes, httpx, degradation, module-map]
---

# Go Service (vault-edit) Module Map

Single package `main`, Go 1.27 (`service/go.mod`). The authoritative
endpoint map is the header comment in `main.go` — new endpoints are
added there.

## Route table (endpoint → implementing file)

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | self-check payload for check.sh |
| `GET/POST /login`, `/logout` | login.go | single-password gate, 7-day HMAC cookie |
| `GET /edit/`, `/static/`, `/rule-set/<bucket>` | files.go | SPA fallback / Monaco / read-only bucket source |
| `GET /rule-set/index`, `POST create|rename`, `DELETE` | buckets.go | bucket lifecycle, .json+.srs moved together |
| `GET /share/health`, `/share/config`, `POST probe|import` | share_health.go / sharecfg.go | storage hot config |
| `GET/POST /public/rules/preview|apply` | public_rules.go | rewrite rule_set urls |
| `GET /db/info` | main.go | table counts + recent publishes |
| `POST /publish` | publish.go | validate → compile .srs → write pair |
| `GET /router/config`, `/router/rules`, `/router/clients`, `/router/apistatus` | router_http.go / rules_summary.go / router_clients.go / router_apistatus.go | read channel |
| `POST /router/check|apply|restart`, `GET/POST/DELETE /router/credentials` | router_http.go / router_store.go | write channel + SSH creds |
| `GET /router/versions*` (list/available/download/deploy/remove) | version.go | sing-box release mgmt, musl-aware |
| `GET|POST|DELETE /vps/*` | vps_http.go / vps.go | VPS ledger + masque one-click deploy |
| `GET /ssh/targets`, `POST open|input|resize|close`, `GET /ssh/stream` | ssh_console.go | browser terminal, SSE output |
| fallback 404 + OPTIONS | main.go | preflight handled everywhere |

A second listener (`files_server.go`, default `:9098`) mounts only
`/rule-set/*` + `/health` for public read-only exposure.

## httpx.go conventions every handler reuses

`writeJSON` (explicit Content-Length), `fail` (`{"error": ...}` —
frontend errMsg contract), `setCors`/`preflight` (whitelist-only
ACAO), `safeJoin` (containment against traversal), `readJSON` /
`readJSONLenient` (16 MB body cap — pre-audit 11 handlers were bare
decoders; lenient variant avoids double-write on optional bodies),
`sha256Hex`, `trunc`.

## Config (config.go) — single source of env vars and whitelists

`LISTEN` (:9099), `FILES_LISTEN` (:9098), `PAGE_DIR`, `STATIC_DIR`,
`VAULT_KEY` (required), bucket regex `^(rs-[a-z0-9-]+|bard-domains)$`,
`ruleKeys` (domain/domain_suffix/domain_keyword/ip_cidr),
`allowOrigins` (must equal frontend `PAGE_ORIGINS`). Router-side
paths (`ROUTER_CONFIG/SINGBOX/INIT/CLASH_PORT`) and version-cache
vars live in their owning files (router_ssh.go, version.go).

## Startup order & degradation philosophy (main.go)

1. **VAULT_KEY missing → fatal** (the only fatal);
2. SQLite open + migrate → warn-and-continue;
3. login config load (fail-closed on broken file);
4. SSH janitor goroutine;
5. storage config hot-apply; file listener → warn;
6. probe share once → warn;
7. mount routes, listen (ReadTimeout 2 min, **no WriteTimeout** —
   apply/versions-deploy are long sync requests; IdleTimeout 120 s).

Everything else runs degraded and surfaces through `/health` and
`/share/health`.

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the auth checks referenced above.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the orchestration.
