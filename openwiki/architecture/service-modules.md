---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service — the full HTTP route table with implementing file per endpoint, shared helpers in httpx.go, env-driven configuration, startup order, and the deliberate degradation philosophy (warn-not-exit except VAULT_KEY).
tags: [go, vault-edit, routes, httpx, degradation, module-map]
---

# Go Service (vault-edit) Module Map

Single package `main`, Go 1.27.4 (`service/go.mod`). The authoritative
endpoint map is the header comment in `main.go` — new endpoints are
added there. All handlers sit behind `loginGate` (see
[Auth, Secrets & CORS](../concepts/auth-and-cors.md)); the per-endpoint
notes below describe the *additional* auth each group applies.

## Route table (endpoint → implementing file)

| Endpoint | File | Notes |
|---|---|---|
| `GET /health` | main.go | self-check payload for check.sh; login-exempt |
| `GET/POST /login`, `GET/POST /logout` | login.go | single-password gate, 7-day HMAC cookie |
| `GET /edit/`, `/static/`, `/rule-set/<bucket>` | files.go | SPA fallback / Monaco / read-only bucket source |
| `GET /rule-set/index` | buckets.go | live NAS directory listing (name + json/srs size/time) |
| `GET /rule-set/search` | buckets.go | keyword/regex search across all `.json` buckets (server-side, cached reads) |
| `GET/POST /rule-set/duplicates` | buckets_dedup.go | exact-duplicate + wider-rule-covered detection across buckets; POST accepts unsaved editor drafts |
| `POST /rule-set/create`, `POST /rule-set/rename`, `DELETE` | buckets.go / files.go | bucket lifecycle, .json+.srs moved together |
| `GET /share/health`, `/share/config`, `POST probe|import` | share_health.go / sharecfg.go | storage hot config |
| `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go | rewrite rule_set urls |
| `GET /db/info` | main.go | table counts + recent publishes |
| `POST /publish` | publish.go | validate → compile .srs → write pair |
| `GET /router/config`, `/router/rules`, `/router/clients`, `/router/apistatus` | router_http.go / rules_summary.go / router_clients.go / router_apistatus.go | read channel |
| `POST /router/check`, `/router/apply`, `/router/restart` | router_http.go | the restart-bearing write channel |
| `POST /router/config/write` | router_config_write.go | check + backup + atomic replace, **no restart** (e.g. selector `default`) |
| `POST /router/dns/status|takeover|release` | router_dns.go | DNS takeover: dnsmasq upstream → sing-box local DNS |
| `GET/POST/DELETE /router/credentials` | router_store.go | SSH creds CRUD (SQLite `routers` table) |
| `GET /router/versions*` (list/available/download/deploy/remove) | version.go | sing-box release mgmt for routers, musl-aware |
| `GET /vps/list`, `POST save|preview|probe|deploy` | vps_http.go / vps.go | VPS ledger + masque one-click deploy |
| `POST /vps/client`, `/vps/clients`, `/vps/sync` | vps_client.go | client-node extraction from the VPS ↔ shared-pool sync |
| `POST /vps/inbound/upsert`, `/vps/inbound/delete` | vps_inbound.go | mutate inbounds/endpoints on a deployed VPS (backup + check + health + auto-restore) |
| `GET /vps/versions/available`, `POST /vps/version/probe|upgrade|rollback` | vps_version.go | remote sing-box version mgmt |
| `GET /vps/version/logs`, `/vps/version/progress` | vps_version.go / vps_progress.go | update history + live upgrade progress (real bytes, not fake bars) |
| `GET/POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy|run` | vps_version.go | global auto-update scheduler config + per-host policy |
| `GET /ssh/targets`, `POST open|input|resize|close`, `GET /ssh/stream` | ssh_console.go | browser terminal; SSE output, registered targets only |
| `GET/POST /backends` | backends.go | console backend tab names+APIs persisted server-side (never keys) |
| `GET/POST /pool` | pool.go | shared node/rule pool persistence (SQLite kv `shared_pool_v2`) |
| `GET/POST /client-icons` | client_icons.go | flow-view device icon overrides (SQLite kv) |
| fallback 404 + OPTIONS | main.go | preflight handled everywhere |

A second listener (`files_server.go`, default `:9098`) mounts only
`/rule-set/*` + `/health` for public read-only exposure.

## httpx.go conventions every handler reuses

`writeJSON` (explicit Content-Length), `fail` (`{"error": ...}` —
frontend errMsg contract), `setCors`/`preflight` (whitelist-only
ACAO), `safeJoin` (containment against traversal), `readJSON` /
`readJSONLenient` (16 MB body cap; lenient variant avoids
double-write on optional bodies), `sessionOrKeyAuth` (login cookie or
`X-Vault-Key` — the auth used by `/vps/*`, `/ssh/*`, `/pool`,
`/backends`, `/client-icons`, bucket search/dedup), `sha256Hex`,
`trunc`, `parseIntPrefix`.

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
4. SSH janitor goroutine + **VPS auto-update scheduler** (`vpsAutoUpdateLoop`);
5. storage config hot-apply; file listener → warn;
6. probe share once → warn;
7. mount routes, listen (ReadTimeout 2 min, **no WriteTimeout** —
   apply/versions-deploy are long sync requests; IdleTimeout 120 s).

Everything else runs degraded and surfaces through `/health` and
`/share/health`.

## The three persistence-backed UI stores

Three console features persist on the admin host instead of browser
localStorage, all via the kv table or a dedicated table:

| Feature | Endpoint | Storage |
|---|---|---|
| Backend tab list (names + API URLs, **never keys**) | `/backends` | kv `ui_backends`; each save also syncs `routers.name` |
| Shared node/rule pool (cross-router) | `/pool` | kv `shared_pool_v2` (frontend migrates legacy localStorage on first fetch) |
| Flow-view device icon overrides | `/client-icons` | kv `client_icons_v1` (max 2000 entries) |

## Related pages

- [System Overview & Topology](overview.md) — where this runs.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the auth checks referenced above.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go details.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the orchestration.
- [Remote VPS Management](../concepts/remote-vps.md) — the /vps/* family in depth.
