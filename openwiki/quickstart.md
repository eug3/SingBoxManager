---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager plus a task-to-page routing map across the whole wiki — what the system is, how to run and verify the local dev loop, and which page to open for a given task (including GeoIP refresh, VPS/pool single-source and subscription composition).
tags: [quickstart, local-dev, task-routing, orientation, map]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-5958346e6a57dc55dcde8091
    resource: repo://web/console/src/app/shared-panel.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Quickstart & Task Routing

**What this is:** a multi-router sing-box management system. Domain/IP
routing rules are hosted as remote rule-set buckets on a NAS (routers pull
within ~60 s, zero restart), while editing, publishing, node switching,
version management, shared pools, a remote VPS (masque) fleet and traffic
monitoring live in an Angular console served by a Go service (`vault-edit`)
on an internal admin host. The repo is source and deploy tooling only; the
runtime lives on the admin host, NAS, routers and the managed VPS fleet.
See [System Overview & Topology](architecture/overview.md) for the topology.

**Repo-wide invariant:** no secrets; placeholder hostnames only
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`). Real
topology and credentials live in internal ops files, never in the repo or
wiki. Source code and tests are authoritative when docs and code disagree.

## Local dev loop

```bash
# Go service
cd service && go test ./...   # deploy gates: gofmt -l . empty, go vet clean

# Console
cd web/console
npx ng build --base-href=/edit/
npm run test:ops              # pure-function regression (esbuild bundle)
node ../../scripts/mock_clash.mjs   # fake clash_api + serves build at 127.0.0.1:8080
```

See [Testing & Verification](testing/verification.md) for the full gate
set, fixture policy and the post-deploy `scripts/check.sh` audit.

## Task → page routing

Every wiki page in this plan is reachable from this table; generated index
pages provide folder navigation and are intentionally not linked here.
Start at the leftmost relevant row and follow the "also" link for depth.

| Task | Start here | Also |
|---|---|---|
| Understand the system / topology / release units | [System Overview & Topology](architecture/overview.md) | [Deployment & Release Units](operations/deployment.md) |
| Change console UI (tabs, panels, services, dialogs) | [Angular Console Architecture](architecture/console-frontend.md) | [Console Data Flow](workflows/console-data-flow.md) |
| Touch the Go service (routes, httpx, env, startup) | [Go Service (vault-edit) Module Map](architecture/service-modules.md) | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Edit / publish a rule bucket (incl. search, dedup, shadow buckets) | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) | [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Refresh GeoIP source buckets (`POST /rule-set/geoip-refresh`, cn/hk → `rs-*-ip`) | [Publish Rule Bucket Flow — GeoIP](workflows/publish-rule-bucket.md) | [Rule-Set Bucket Model — GeoIP source buckets](concepts/rule-set-buckets.md) |
| Change router config flow (check/apply, expectSha, DNS takeover, no-restart write) | [Router Config Apply Flow](workflows/router-config-apply.md) | [Angular Console Architecture](architecture/console-frontend.md) |
| Change how the console gets/moves data (backends, clash_api, polling, connections, flow) | [Console Data Flow](workflows/console-data-flow.md) | [Angular Console Architecture](architecture/console-frontend.md) |
| Work on the shared node/rule pool — server-backed **single source** with read-only VPS projections | [Console Data Flow — shared pool](workflows/console-data-flow.md) | [Remote VPS Management](concepts/remote-vps.md) |
| Compose a subscription (shared pool + rule buckets → client config) | [Console Data Flow — subscription composition](workflows/console-data-flow.md) | [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Work on VPS / masque management (ledger, deploy, client nodes, version/auto-update) | [Remote VPS Management](concepts/remote-vps.md) | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Re-wire storage / change NAS or public rule entry | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) | [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Persistence / SQLite schema (kv, routers, vps, publish/apply logs) | [SQLite Persistence](concepts/persistence-sqlite.md) | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Credentials / CORS / login gate questions | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) | [Deployment & Release Units](operations/deployment.md) |
| Deploy / release a unit | [Deployment & Release Units](operations/deployment.md) | [Testing & Verification](testing/verification.md) |
| Debug an outage / health payloads / rollback | [Health Checks & Rollback](operations/health-checks-and-rollback.md) | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) |
| Verify before deploy (Go suites, console ops runner, mock clash, check.sh) | [Testing & Verification](testing/verification.md) | [Deployment & Release Units](operations/deployment.md) |
| Find which `docs/` file or root metadata a topic comes from | [Repository Docs and Metadata Map](concepts/repository-docs.md) | [System Overview & Topology](architecture/overview.md) |

## Repository layout (fast index)

- `service/` — single-package Go service (`vault-edit`); the route table in
  `main.go`'s header comment is the maintained endpoint map, but the
  `mux.HandleFunc` registrations in `main()` are the behavioral ground truth.
- `web/console/` — Angular 22 console (standalone + signals + zoneless, no
  Angular Router; tab switching via signals). Main tabs: backends · 🧩 rule
  editor · ⤓ version manager · ⇄ shared pool (incl. subscription composer) ·
  🛰 remote VPS.
- `scripts/` — deploy (service/console/web), `check.sh` health audit,
  `publish.sh` CLI publisher, `mock_clash.mjs`, router installer.
- `docs/` — architecture.md, runbook.md, deploy.md (the deep operational
  sources this wiki distills) plus `plan-*.md` design notes. See
  [Repository Docs and Metadata Map](concepts/repository-docs.md).

## Init entry

This page is the required initialization entry point. Read it first, then
follow the task table above or the AGENTS.md OpenWiki guidance (use retrieval
tools when the task needs deeper context; otherwise read this quickstart and
follow its links). Do not delete this page.
