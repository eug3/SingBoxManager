---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager — what it is, how to run/build/test locally, and a routing map from common tasks to the wiki pages that cover them across the architecture, concepts, workflows, operations and testing hierarchy.
tags: [quickstart, local-dev, task-routing, orientation]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Quickstart & Task Routing

**What this is:** a multi-router sing-box management system — domain/IP
routing rules are hosted as remote rule-set buckets on a NAS (routers pull
within ~60 s, zero restart), while editing, publishing, node switching,
version management, shared pools, remote VPS (masque) deployment,
**subscription composition** and traffic monitoring live in an Angular
console served by a Go service (`vault-edit`) on an internal admin host.
The repo is source + deploy tooling only; the runtime lives on the admin
host, NAS, routers, and the managed VPS fleet. The `vault-edit` service owns
the `/rule-set/*` (including `/rule-set/geoip-refresh`), `/publish`,
`/router/*`, `/vps/*`, `/pool`, `/subscribe/*` and `/ssh/*` HTTP surface; static pages are served from the
same binary, and a separate read-only listener serves publicly shared files.

**Repo-wide invariant:** no secrets in the repo/wiki, placeholder hostnames only
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`); real topology
and credentials live in internal ops files. Hostnames in this wiki are examples,
not live addresses.

## Local dev loop

```bash
# Go service (single package; use the module in service/)
cd service && go test ./...   # offline unit/handler tests (httptest, temp dirs)

# Console
cd web/console
npx ng build --base-href=/edit/
npm run test:ops              # pure-function regression (esbuild bundle → Node assertions)
node ../../scripts/mock_clash.mjs   # fake clash_api + serves build at 127.0.0.1:8080
```

`npm run test:ops` esbuild-bundles the pure modules under `src/app/` and runs
the `test/ops/*.mjs` assertion files; tests that need a real-router fixture are
skipped when the fixture is absent. `mock_clash.mjs` hosts the console build
from `web/console/dist/console/browser` on port 8080 (override with `MOCK_PORT`),
so you can accept the connection/flow views without a router. For the live,
post-deploy link check use `scripts/check.sh` (optionally with `LOGIN_PW` and
`VAULT_KEY`). See [Testing & Verification](testing/verification.md) for the full
gate set and coverage map.

## Task → page routing

| Task | Start here |
|---|---|
| Understand the system at a glance | [System Overview & Topology](architecture/overview.md) |
| Change a rule bucket (edit/publish) | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) + [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Refresh the GeoIP CN/HK buckets (`rs-cn-ip` / `rs-hk-ip`) | [GeoIP Bucket Refresh](concepts/geoip-bucket-refresh.md) |
| Build or edit a client subscription (③ 订阅制作) | [Subscription Composition Flow](workflows/subscription-composition.md) |
| Understand pool/VPS node ownership or `vps:<host>` entries | [Shared Pool & VPS Ledger Single Source](concepts/pool-vps-single-source.md) |
| Change the router config flow | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Change console UI | [Angular Console Architecture](architecture/console-frontend.md) + [Console Data Flow](workflows/console-data-flow.md) |
| Re-wire storage | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) + [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Touch the Go service | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Work on VPS / masque management | [Remote VPS Management](concepts/remote-vps.md) |
| Deploy / release | [Deployment & Release Units](operations/deployment.md) |
| Debug an outage | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Credentials / CORS / public-subscribe read | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Persistence details | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Locate a repo doc or metadata file | [Repository Docs and Metadata Map](concepts/repository-docs.md) |
| Verify before deploy | [Testing & Verification](testing/verification.md) |

## Repository layout (fast index)

- `service/` — single-package Go service (`vault-edit`); route table in
  `main.go`'s header comment is the authoritative endpoint map.
- `web/console/` — Angular 22 console (standalone + signals + zoneless, no
  Angular Router; tab switching via signals). Main tabs: backends · 🧩 rule
  editor · ⤓ version manager · ⇄ shared pool · 🛰 remote VPS; the shared pool
  hosts ① shared nodes, ② shared rules, and ③ subscription composition.
- `scripts/` — deploy (service/console/web), `check.sh` health audit,
  `publish.sh` CLI publisher, `mock_clash.mjs`, router installer.
- `docs/` — architecture.md, runbook.md, deploy.md (the deep operational
  sources this wiki distills) plus the `plan-*.md` design notes.

Source and tests are authoritative; the durable `docs/` lag the newest
features. For a task, follow the routing row above into the relevant domain
page rather than searching file-by-file.
