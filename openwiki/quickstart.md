---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager — what it is, how to run/build/test locally (Go, Angular console, ops tests, mock clash), and a routing map from common tasks to every wiki page.
tags: [quickstart, local-dev, task-routing, orientation]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Quickstart & Task Routing

**What this is:** a multi-router sing-box management system. Domain/IP routing
rules are hosted as remote rule-set buckets on a NAS (routers pull within ~60 s,
zero restart); editing, publishing, node switching, shared node/rule pools,
client subscriptions, remote VPS (masque) deployment, sing-box version
management and traffic monitoring live in an **Angular 22 console**
(`web/console/`) served by a **Go service** (`vault-edit`, `service/`) on an
internal admin host. The repo is source + deploy tooling only; the runtime lives
on the admin host, the NAS, the routers and the managed VPS fleet.

**Repo-wide invariant:** no secrets, placeholder hostnames only
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`); real
topology/credentials live in internal ops files.

New here? Read [System Overview & Topology](architecture/overview.md) next — it
is the one page that puts the release units, listeners and write channels
together.

## Local dev loop

```bash
# Go service (single package, pure-function unit tests; no CI runs these)
cd service && go vet ./... && go test ./...
# deploy gate: `gofmt -l .` prints nothing

# Angular console
cd web/console
npm run test:ops                 # framework-free model/helper regression (esbuild → Node)
npx ng build --base-href=/edit/  # production build deployed by scripts/deploy_console.sh

# Front-end acceptance without any router: fake clash_api + static host
cd web/console && npx ng build --configuration development --base-href=/
node ../../scripts/mock_clash.mjs   # 127.0.0.1:8080, backend api = http://127.0.0.1:8080
```

There are no `*.spec.ts` component tests; console logic worth testing is
extracted into Angular-free modules that `npm run test:ops` bundles and runs.
Deploy (never from the dev loop): `scripts/deploy_service.sh` (Go, restarts
service), `scripts/deploy_console.sh` (static replace, **no** service restart),
`scripts/deploy_web.sh` (public homepage). Details and the pre-deploy checklist
are in [Testing & Verification](testing/verification.md).

## Task → page routing

| Task | Start here |
|---|---|
| Understand the system at a glance | [System Overview & Topology](architecture/overview.md) |
| Change a rule bucket (edit / publish) | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) + [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Ask "what would this domain/IP hit?" | [Rule Hit Simulation](concepts/rule-hit-simulation.md) |
| Change the router config flow (apply / restart / DNS takeover) | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Change console UI | [Angular Console Architecture](architecture/console-frontend.md) + [Console Data Flow & Live Monitoring](workflows/console-data-flow.md) |
| Re-wire storage or the public rule URL | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) + [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Touch the Go service (routes, handlers, env) | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Shared nodes / rule groups across routers | [Shared Node & Rule Pool](concepts/shared-node-pool.md) |
| Compose / publish a client subscription | [Subscription Composition & Publishing](workflows/subscription-publish.md) |
| Work on VPS / masque management | [Remote VPS Management](concepts/remote-vps.md) |
| Put a new sing-box version on routers | [Router sing-box Version Management](workflows/router-version-management.md) |
| SSH scripts, host-key policy, browser terminal | [SSH Access & Browser Terminal](concepts/ssh-access-and-terminal.md) |
| Deploy / release | [Deployment & Release Units](operations/deployment.md) |
| Debug an outage or roll back | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Credentials / login gate / CORS questions | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Persistence details (SQLite tables, kv keys) | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Verify before deploy | [Testing & Verification](testing/verification.md) |
| Find an in-repo design doc or runbook | [Repository Docs & Plans Index](concepts/repository-docs.md) |

## Repository layout (fast index)

- `service/` — single-package Go service (`vault-edit`, Go 1.27, no CGO);
  the route table in `main.go`'s header comment is the authoritative endpoint
  map. Mounts `/edit/`, `/static/`, `/rule-set/*`, `/publish`, `/router/*`,
  `/vps/*`, `/ssh/*`, `/pool`, `/subscribe/*`, `/share/*`, `/public/rules/*`.
- `web/console/` — Angular 22 console (standalone + signals + zoneless, no
  Angular Router; tabs are signals). Main tabs: one per backend, then
  rule editor, shared editing (node pool / rule pool / subscription), remote
  VPS and version manager. Ops regression lives in `web/console/test/ops/`.
- `web/edit/index.html` — the previous single-file console, **retired**: kept as
  a rollback reference only and deployed by no script.
- `web/index.html` — public read-only homepage (redacted: bucket cards only).
- `scripts/` — `deploy_service.sh` / `deploy_console.sh` / `deploy_web.sh`,
  `check.sh` link audit, `publish.sh` CLI publisher, `mock_clash.mjs`,
  `install_openwrt_singbox.sh`.
- `docs/`, `README.md`, `HANDOFF.md`, `AGENTS.md` — the deep operational
  sources this wiki distills; see
  [Repository Docs & Plans Index](concepts/repository-docs.md).
- `Dockerfile` / `docker-compose.yml` — whole-image alternative to the bare-metal
  deploy (not the production path).
