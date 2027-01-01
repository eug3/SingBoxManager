---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager — what it is, how to run/build/test locally, and a routing map from common tasks to the wiki pages that cover them.
tags: [quickstart, local-dev, task-routing, orientation]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-9cd3e2193960dabaa46e9f59
    resource: repo://scripts/deploy_web.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-e539162a35441b00cb09ea86
    resource: repo://web/console/src/app/app.html
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Quickstart & Task Routing

**What this is:** a multi-router sing-box management system. Domain/IP
routing rules are hosted as remote rule-set buckets on a NAS (routers pull
them within ~60 s, zero restart), while editing, publishing, node switching,
version management, shared pools, subscription composition, rule-hit
simulation, remote VPS (masque) deployment, browser SSH terminals and traffic
monitoring live in an Angular console served by the Go service `vault-edit`
(`service/main.go`) on an internal admin host (`:9099`, with a separate
read-only file listener on `:9098`). The repo is source + deploy tooling only;
the runtime lives on the admin host, NAS, routers, and the managed VPS fleet.

**Repo-wide invariant:** no secrets, placeholder hostnames only
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`); real
topology/credentials live in internal ops files.

## Local dev loop

```bash
# Go service — pre-deploy gates (docs/architecture.md §5): gofmt -l . empty,
# go vet ./... and go test ./... all green
cd service && go vet ./... && go test ./...

# Console (package.json scripts: start / build / test / test:ops)
cd web/console
npx ng build --base-href=/edit/   # same build line scripts/deploy_console.sh runs
npm run test:ops                  # esbuild-bundled pure-function regression, plain Node

# Acceptance against a fake clash_api: mock serves the built console AND a
# mock sing-box API on 127.0.0.1:8080 by default
node ../../scripts/mock_clash.mjs
```

Deploy (from the repo root; see [Deployment & Release Units](operations/deployment.md)):
`scripts/deploy_service.sh` (Go binary + systemd), `scripts/deploy_console.sh`
(Angular statics — no service restart), `scripts/deploy_web.sh` (public
homepage to NAS), then `VAULT_KEY=... scripts/check.sh` for the full-link
health audit. `scripts/publish.sh` publishes one bucket from the CLI.

## Task → page routing

Every page in this wiki is reachable below.

| Task | Start here |
|---|---|
| Understand the system at a glance | [System Overview & Topology](architecture/overview.md) |
| Change a rule bucket (edit/publish, search, dedup, GeoIP) | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) + [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Change the router config flow | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Simulate a domain/IP rule hit (TUN exclusions, ordered `route.rules`) | [Rule Hit Simulation Flow](workflows/rule-hit-simulation.md) |
| Compose a client subscription (pool nodes → NAS `subscribe/`) | [Subscription Composition & Publishing Flow](workflows/subscription-compose.md) |
| Work on the shared node/rule pool (incl. `vps:<host>` ledger projection) | [Shared Node Pool Model](concepts/shared-node-pool.md) |
| Change console UI | [Angular Console Architecture](architecture/console-frontend.md) + [Console Data Flow](workflows/console-data-flow.md) |
| Add a browser SSH terminal target / change dial policy | [SSH Console & Dial Policy](concepts/ssh-console-sessions.md) |
| sing-box version lifecycle (router deploy, VPS upgrade/rollback, auto-update) | [sing-box Version Management](concepts/version-management.md) |
| Re-wire storage / rewrite public rule URLs | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) + [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Touch the Go service | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Work on VPS / masque management | [Remote VPS Management](concepts/remote-vps.md) |
| Credentials / CORS questions | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Persistence details | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Deploy / release | [Deployment & Release Units](operations/deployment.md) |
| Debug an outage / rollback | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Verify before deploy | [Testing & Verification](testing/verification.md) |
| Map repo docs (README, runbook, deploy, design briefs) | [Repository Docs Map](concepts/repository-docs.md) |

## Repository layout (fast index)

- `service/` — single-package Go service (`vault-edit`); the route table in
  `main.go`'s header comment is the authoritative endpoint map (publish,
  rule-set, subscribe, router, vps, pool, share, ssh, version).
- `web/console/` — Angular 22 console (standalone + signals + zoneless, no
  Angular Router; tab switching via signals). Main tabs: per-backend panes ·
  ＋ add backend · 🧩 rule editor · ⇄ shared edit (① shared node pool,
  ② shared rule pool, ③ subscription compose) · 🛰 remote VPS · ⤓ version
  manager. The SSH terminal (`ssh-console.ts`, xterm.js) is opened per target
  from the backend/VPS panes.
- `scripts/` — deploy (`deploy_service.sh` / `deploy_console.sh` /
  `deploy_web.sh`), `check.sh` health audit, `publish.sh` CLI publisher,
  `mock_clash.mjs`, `install_openwrt_singbox.sh`.
- `docs/` — `architecture.md`, `runbook.md`, `deploy.md` (the deep
  operational sources this wiki distills).
