---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager — what it is, how to run/build/test locally, and a routing map from common tasks to the wiki pages that cover them.
tags: [quickstart, local-dev, task-routing, orientation]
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
| Change the router config flow | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Change console UI | [Angular Console Architecture](architecture/console-frontend.md) + [Console Data Flow](workflows/console-data-flow.md) |
| Re-wire storage | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) + [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Touch the Go service | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Work on VPS / masque management | [Remote VPS Management](concepts/remote-vps.md) |
| Deploy / release | [Deployment & Release Units](operations/deployment.md) |
| Debug an outage | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Credentials / CORS questions | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Persistence details | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Verify before deploy | [Testing & Verification](testing/verification.md) |

## Repository layout (fast index)

- `service/` — single-package Go service (`vault-edit`); route table
  in `main.go`'s header comment is the authoritative endpoint map.
- `web/console/` — Angular 22 console (standalone + signals +
  zoneless, no Angular Router; tab switching via signals). Main tabs:
  backends · 🧩 rule editor · ⤓ version manager · ⇄ shared pool · 🛰 remote VPS.
- `scripts/` — deploy (service/console/web), `check.sh` health
  audit, `publish.sh` CLI publisher, `mock_clash.mjs`, router
  installer.
- `docs/` — architecture.md, runbook.md, deploy.md (the deep
  operational sources this wiki distills).
