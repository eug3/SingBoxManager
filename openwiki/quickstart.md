---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager — what it is, how to run and verify it locally, the current console tabs, and a task-to-page routing map across the whole wiki (architecture, concepts, workflows, operations, testing).
tags: [quickstart, local-dev, task-routing, orientation]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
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
  - id: openwiki-source-e539162a35441b00cb09ea86
    resource: repo://web/console/src/app/app.html
  - id: openwiki-source-5344843bee17f31f62566992
    resource: repo://web/console/src/app/shared-panel.html
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Quickstart & Task Routing

Start here. This is the wiki's entry point: a short orientation to the system,
the local dev loop, and a routing table from a task to the page that covers it.
Follow the links into the four major domains —
[architecture](architecture/overview.md), [concepts](concepts/rule-set-buckets.md),
[workflows](workflows/publish-rule-bucket.md),
[operations](operations/deployment.md) and
[testing](testing/verification.md).

## What this is

SingBoxManager is a multi-router **sing-box** split-rule management system with
three independently releasable units:

- **Rules on NAS** — domain/IP routing rules are hosted as remote rule-set
  buckets; routers pull them on a ~60 s interval with **zero restart**.
- **Angular console** — an internal admin UI for editing/publishing buckets,
  monitoring traffic and connections, editing router config, managing a
  cross-backend shared pool and subscriptions, deploying remote VPS (masque),
  and managing sing-box versions.
- **Go service (`vault-edit`)** — serves the console and the management API on
  the internal admin host, owns the write channels and SQLite state, and runs a
  separate read-only file port for the public rule/subscribe surfaces.

The repository is source + deploy tooling only. The runtime lives on the admin
host, the NAS, the routers, and the managed VPS fleet. This repo holds **no
secrets**: every hostname in docs and examples is a placeholder
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`); real topology
and credentials live in internal ops files that never enter the repo.

For the full topology and the write/read channels, see
[System Overview & Topology](architecture/overview.md).

## Console tabs you will see

The console is a single root shell with signal-switched tabs (no Angular
Router). From `web/console/src/app/app.html` and `shared-panel.html`:

| Tab | What it opens |
|---|---|
| per-backend tabs (`＋ 添加后端`) | One backend panel: 概览 / 分组 / 连接 / 流向 / 日志 / 规则 / 配置 |
| `🧩 规则编辑` | Rule-bucket editor (file tree + Monaco, validate/publish) |
| `⇄ 共享编辑` | Shared panel with three sub-tabs: **① 共享节点池 · ② 共享规则池 · ③ 订阅制作** |
| `🛰 远程 VPS` | VPS ledger, masque deploy, version upgrade/rollback, SSH terminal |
| `⤓ 版本管理` | sing-box version download cache and deploy to managed routers |

The ③ subscribe sub-tab is where client subscriptions are composed from
shared-pool nodes plus a template; see
[Publish Subscription Flow](workflows/publish-subscription.md) and
[Shared Node & Rule Pool Model](concepts/shared-pool.md).

## Local dev loop

Commands are aligned with `web/console/package.json` (`build`, `test:ops`) and
the deploy/test scripts. No secrets belong here — keep only placeholder
hostnames and throwaway keys.

```bash
# Go service (single package; gates: gofmt -l . empty, go vet ./... clean)
cd service && go test ./...

# Console — scripts mirror package.json
cd web/console
npx ng build --base-href=/edit/       # deploy_console.sh uses this base-href
npm run test:ops                      # node test/run-ops-tests.mjs (pure functions)
cd ../..

# Optional: fake clash_api that also serves the ng build at 127.0.0.1:8080
node scripts/mock_clash.mjs
```

The mock server accepts a throwaway backend key and lets you exercise the
console end-to-end without a router; full verification gates are in
[Testing & Verification](testing/verification.md). Deployment scripts
(`deploy_service.sh`, `deploy_console.sh`, `deploy_web.sh`) live in `scripts/`
and are covered in [Deployment & Release Units](operations/deployment.md).

## Task → page routing

| Task | Start here |
|---|---|
| Understand the system / topology / write vs read channels | [System Overview & Topology](architecture/overview.md) |
| Which route does what; where is an endpoint implemented | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Understand console structure, services, dialogs, build/deploy | [Angular Console Architecture](architecture/console-frontend.md) |
| How the console fetches/moves data (backends, LiveStat, flows, writes) | [Console Data Flow](workflows/console-data-flow.md) |
| Edit and publish a rule bucket | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) + [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| GeoIP `.db` → bucket refresh; search/duplicates tooling | [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Compose and publish a client subscription (③ subscribe tab) | [Publish Subscription Flow](workflows/publish-subscription.md) + [Shared Node & Rule Pool Model](concepts/shared-pool.md) |
| Work with the shared pool (nodes / rules / applied state) | [Shared Node & Rule Pool Model](concepts/shared-pool.md) |
| Change router config; check/apply, no-restart write, DNS takeover | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Re-wire NAS/rule entry; public rule rewrite across routers | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) + [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Storage backends (smb/sftp/local), atomic writes, read-only port | [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| VPS / masque management, versions, auto-update, REALITY | [Remote VPS Management](concepts/remote-vps.md) |
| Credentials, CORS, login gate, public/private boundary | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| SQLite schema, WAL, migration, audit logs | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Find which primary doc covers what (README, runbook, plan docs) | [Repository Docs and Metadata Map](concepts/repository-docs.md) |
| Deploy / release a unit; router onboarding | [Deployment & Release Units](operations/deployment.md) |
| Debug an outage; health payloads, backups, rollback | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Verify before deploy; Go suites, ops runner, mock server | [Testing & Verification](testing/verification.md) |

## Repository layout (fast index)

- `service/` — single-package Go service (`vault-edit`). The route table in
  `main.go`'s header comment is the authoritative endpoint map;
  `GET /health` reports self-check state.
- `web/console/` — Angular 22 console (standalone + signals + zoneless, no
  Angular Router; tab switching via signals). Root shell in
  `src/app/app.{ts,html}`; shared panel in `src/app/shared-panel.{ts,html}`.
- `scripts/` — deploy (`deploy_service.sh`, `deploy_console.sh`,
  `deploy_web.sh`), `check.sh` health audit, `publish.sh` CLI publisher,
  `mock_clash.mjs`, router installer.
- `docs/` — `architecture.md`, `runbook.md`, `deploy.md` and `plan-*.md`
  design notes (the deep operational sources this wiki distills). See
  [Repository Docs and Metadata Map](concepts/repository-docs.md).
