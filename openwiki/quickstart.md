---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager — what it is, how to run/build/test locally, and a routing map from common tasks to the wiki pages that cover them.
tags: [quickstart, local-dev, task-routing, orientation]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Quickstart & Task Routing

**What this is:** a multi-router sing-box management system —
domain/IP routing rules are hosted as remote rule-set buckets on a
NAS (routers pull within ~60 s, zero restart), while editing,
publishing, node switching, version management, shared pools, remote
VPS (masque) deployment and traffic monitoring live in an Angular
console served by a Go service (`vault-edit`) on an internal admin
host. The repo is source + deploy tooling only; the runtime lives on
the admin host, NAS, routers, and the managed VPS fleet.

**Repo-wide invariant:** no secrets, placeholder hostnames only
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`);
real topology/credentials live in internal ops files.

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

## Task → page routing

| Task | Start here |
|---|---|
| Understand the system at a glance | [System Overview & Topology](architecture/overview.md) |
| Change a rule bucket (edit/publish) | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) + [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Compose / publish a client subscription | [Compose & Publish a Client Subscription](workflows/subscribe-compose.md) |
| Change the router config flow | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Change console UI | [Angular Console Architecture](architecture/console-frontend.md) + [Console Data Flow](workflows/console-data-flow.md) |
| Work on the shared node/rule pool (grouping, drift, latency, VPS projection) | [Shared Node & Rule Pool Model](concepts/shared-pool.md) |
| Re-wire storage | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) + [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Touch the Go service | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Work on VPS / masque management | [Remote VPS Management](concepts/remote-vps.md) |
| Deploy / release | [Deployment & Release Units](operations/deployment.md) |
| Debug an outage | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Credentials / CORS questions | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Persistence details | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Verify before deploy | [Testing & Verification](testing/verification.md) |
| Find which repository doc covers a topic | [Repository Docs and Metadata Map](concepts/repository-docs.md) |

## Repository layout (orientation only)

Three units release independently: the Go service `service/`
(`vault-edit`, single-package) serves the API plus the static console;
`web/console/` is the Angular 22 management console (standalone +
signals + zoneless, tab switching via signals rather than Angular
Router); `web/index.html` is the public read-only homepage. `scripts/`
holds deploy/health/publish tooling (the deploy gate is
`scripts/check.sh`), and `docs/` holds the deep operational sources
this wiki distills. For the actual file/module breakdown, follow the
hierarchy pages above: [System Overview & Topology](architecture/overview.md),
[Go Service (vault-edit) Module Map](architecture/service-modules.md),
[Angular Console Architecture](architecture/console-frontend.md), and
[Repository Docs and Metadata Map](concepts/repository-docs.md).
