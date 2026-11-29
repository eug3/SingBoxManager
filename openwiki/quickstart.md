---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation — what SingBoxManager is, how to run, build and test locally, and a routing map from common tasks (change a rule bucket, change router config flow, change console UI, re-wire storage, deploy) to the wiki pages that cover them.
tags: [quickstart, orientation, task-routing, local-dev, invariants]
---

# Quickstart & Task Routing

**SingBoxManager** manages DNS/IP split-routing rules for multiple sing-box
routers: all rules live as ~23 remote rule-set buckets on a NAS; routers pull
changes every 60 s with **zero restart**; a single-Go-binary admin service
(`vault-edit`, "99 host") hosts the Angular 22 console, validates/compiles/
publishes buckets, and orchestrates router config changes over SSH. The
public entry serves only the sanitized homepage, rule-set files and
zashboard — `/edit/` must 404 publicly.

**Repo-wide invariant**: this repo contains no secrets and uses placeholder
hostnames (`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`);
real topology and credentials live only in internal ops files. Never commit
fixtures with real node secrets, never log passwords.

## Local dev loop

```bash
# Go backend tests (service/)
cd service && go test ./... && go vet ./...

# Console ops regression + build (web/console/)
cd web/console && npm run test:ops
npx ng build --base-href=/edit/

# UI acceptance without routers: fake clash_api + served build
node scripts/mock_clash.mjs   # then add backend http://127.0.0.1:8080 in the console
```

Runtime layout for deploys and env vars: [Deployment & Release Units](operations/deployment.md).

## Task → page routing

| You want to… | Read |
|---|---|
| Understand the system in one screen | [System Overview & Topology](architecture/overview.md) |
| Find which Go file implements an endpoint | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Understand the Angular console's layers | [Angular Console Architecture](architecture/console-frontend.md) |
| Change a rule bucket / publish rules | [Rule-Set Bucket Model](concepts/rule-set-buckets.md) → [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) |
| Understand or change the router-config write path | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Trace how console pages fetch/move data | [Console Data Flow](workflows/console-data-flow.md) |
| Change storage backend / public rule entry | [Rule Storage (ShareFS)](concepts/storage-sharefs.md) → [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) |
| Work with credentials, CORS or the login gate | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Understand the SQLite schema / audit logs | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Deploy any of the three units (or via Docker) | [Deployment & Release Units](operations/deployment.md) |
| Diagnose a failure or roll back | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Verify a change before deploy | [Testing & Verification](testing/verification.md) |

## The two write channels (the central distinction)

| Channel | Writes | Takes effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS rule buckets (`.json`+`.srs`) | routers self-pull ≤60 s, zero downtime | same-origin page or `X-Vault-Key` |
| `POST /router/apply` | whole router `config.json` | backup → check → replace → restart (~1–2 s outage) → health → auto-rollback | `VAULT_KEY` or router-validated clash secret |

Everything else orbits these: the console's structure pages, the publish
compiler (temp-dir isolated), the SSH orchestration (no router-side scripts),
the audit tables, the health probes.

## Related pages

- [System Overview & Topology](architecture/overview.md) — start here for the big picture.
- [Angular Console Architecture](architecture/console-frontend.md) — the frontend layer map.
- [Go Service (vault-edit) Module Map](architecture/service-modules.md) — the backend layer map.
- [Deployment & Release Units](operations/deployment.md) — build & ship.
- [Testing & Verification](testing/verification.md) — the verification gates.
