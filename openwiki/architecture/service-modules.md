---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service — the full HTTP route table with implementing file per endpoint, shared helpers in httpx.go, env-driven configuration, startup order, and the deliberate degradation philosophy (warn-not-exit except VAULT_KEY).
tags: [go, vault-edit, routes, httpx, env-config, degradation]
---

# Go Service (vault-edit) Module Map

Single package, one binary, Go 1.27 (deps: modernc.org/sqlite no-CGO,
cloudsoda/go-smb2, pkg/sftp, x/crypto/ssh). Listen `:9099` (console+API,
internal only) + `:9098` (read-only files, `files_server.go`).

## Route table (main.go header comment is authoritative)

| Group | Endpoints | File |
|---|---|---|
| health/meta | `GET /health`, `GET /db/info`, `GET /` → 302 `/edit/` | main.go |
| login gate | `GET/POST /login`, `GET|POST /logout` | login.go |
| static | `GET /edit/` (SPA fallback), `GET /static/` (Monaco), `GET/HEAD /rule-set/<bucket>`, `DELETE /rule-set/<bucket>.json` | files.go |
| buckets | `GET /rule-set/index`, `POST /rule-set/create`, `POST /rule-set/rename` | buckets.go |
| storage | `GET /share/health`, `GET|POST /share/config`, `POST /share/probe`, `POST /share/import` | share_health.go, sharecfg.go |
| publish | `POST /publish` | publish.go |
| router config | `GET /router/config`, `GET /router/rules`, `GET /router/clients`, `GET /router/apistatus`, `POST /router/check|apply|restart` | router_http.go, rules_summary.go, router_clients.go, router_apistatus.go, router_ssh.go |
| versions | `GET /router/versions(/available)`, `POST /router/versions/download|deploy|remove` | version.go |
| credentials | `GET|POST|DELETE /router/credentials` | router_store.go |
| public rules | `GET /public/rules/preview`, `POST /public/rules/apply` | public_rules.go |
| VPS | `GET /vps/list`, `POST /vps/save|preview|probe|deploy`, `DELETE /vps` | vps_http.go, vps.go |
| SSH console | `GET /ssh/targets|stream`, `POST /ssh/open|input|resize|close` | ssh_console.go |

## config.go — env vars and whitelists, single source

`LISTEN` (:9099), `PAGE_DIR`/`STATIC_DIR`, `SHARE_*`/`SMB_*`/`SFTP_*`
(storage), `VAULT_KEY` (**only fatal-at-startup var**), bucket regex
`^(rs-[a-z0-9-]+|bard-domains)$`, `ruleKeys` = the four publish keys
(domain/domain_suffix/domain_keyword/ip_cidr), `allowOrigins` (hardcoded
— matches frontend `PAGE_ORIGINS`; NOT an env var, changing it requires a
rebuild). All secrets env-only, never source/binary.

## Startup order & degradation philosophy

VAULT_KEY check → SQLite open+migrate → login config load → sshJanitor →
applyShareConfig → files port → first share probe → mux + listen.
**Only missing VAULT_KEY is fatal.** SQLite/share/file-port/login-config
failures log a warning and the service runs degraded: publish returns 503
when the share is down, `/health` and `/share/health` expose exactly what
is broken (see [Health Checks & Rollback](../operations/health-checks-and-rollback.md)).

## httpx.go — conventions every handler reuses

`writeJSON` (explicit Content-Length for script asserts), `fail`
(`{"error": msg}` shape), `preflight` (CORS + OPTIONS 204 in one call),
`safeJoin` (containment-joined path traversal defense), `readJSON`
(16 MB body cap on **every** JSON body — the old bare decoders let one
fat request eat the host's memory), `readJSONLenient` (no double-write
when body is optional), `sha256Hex`, `trunc` (tail-of-error extraction).
New endpoints get added to main.go's route-table comment.

## Timeout philosophy

ReadHeaderTimeout 15 s, ReadTimeout 2 min (apply uploads whole configs),
IdleTimeout 120 s — **no WriteTimeout**: `/router/apply` and version
deploys are synchronous multi-minute SSH orchestrations a blanket write
timeout would kill mid-flight.

## Related pages

- [SQLite Persistence](../concepts/persistence-sqlite.md) — db.go under everything.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the gate layer.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — router_ssh.go in depth.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — publish.go in depth.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — share.go/sharecfg.go/files_server.go.
