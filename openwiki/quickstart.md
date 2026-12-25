---
type: quickstart
title: Quickstart & Task Routing
description: One-screen orientation for SingBoxManager — what the system is, the local build/test loop for the Go service and Angular console, and a task-routing table that points at every page in the wiki.
tags: [quickstart, local-dev, task-routing, orientation]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-9f46f771d057f13b09a3ff9f
    resource: repo://web/console/package.json
  - id: openwiki-source-e539162a35441b00cb09ea86
    resource: repo://web/console/src/app/app.html
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Quickstart & Task Routing

**What this is:** a multi-router sing-box management system. Domain/IP
routing rules are hosted as remote rule-set buckets on a NAS (routers
pull within ~60 s, zero restart), while rule editing/publishing, node
switching, rule-hit simulation, shared node/rule pools, client
subscriptions, browser SSH, sing-box version management, remote VPS
(masque) deployment and traffic monitoring live in an Angular console
served by a Go service (`vault-edit`) on an internal admin host.

The repository is **source + deploy tooling only**. The runtime lives on
the admin host, the NAS, the managed routers and the VPS fleet; rule
bucket JSON/SRS sources and subscription files are runtime data on the
NAS and are deliberately not checked in.

**Repo-wide invariant:** no secrets, placeholder hostnames only
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`). Real
topology and credentials stay in internal ops files, and every wiki page
follows the same rule.

## Local dev loop

```bash
# Go service (deploy gates: gofmt -l . empty, go vet ./..., go test ./...)
cd service && gofmt -l . && go vet ./... && go test ./...

# Console build + type check (base-href must match the served path)
cd web/console
npx ng build --base-href=/edit/
npx tsc --noEmit -p tsconfig.app.json
npm run test:ops              # pure-function regression (esbuild bundle → test/ops/*.mjs)

# No-router UI acceptance: fake clash_api + static host on 127.0.0.1:8080
npx ng build --configuration development --base-href=/
node ../../scripts/mock_clash.mjs        # MOCK_PORT / MOCK_CONNS override port and connection count
```

Running the Go service locally: `VAULT_KEY` is mandatory (the process
`log.Fatal`s without it), and everything else degrades to a warning. For
a laptop run point `LISTEN`, `PAGE_DIR` (the `web/console` build output),
`STATIC_DIR`, `SINGBOX`, `DB_FILE`, `LOGIN_FILE` and `ROUTERS_FILE` at
local paths, and set `SHARE_MODE=local` with `SHARE_LOCAL_DIR` so no NAS
is needed. `/health` then reports which subsystems are ready.

There are no console component unit tests (`ng test` has nothing to run):
component behaviour is covered by the ops runner for the pure modules and
by a real-browser pass after deploy — see
[Testing & Verification](testing/verification.md).

Deploys are `ROUTER_PW=… scripts/deploy_service.sh` (Go binary + systemd,
restart required), `ROUTER_PW=… scripts/deploy_console.sh` (Angular
output + Monaco, **no restart**), `scripts/deploy_web.sh` (public
homepage) and `VAULT_KEY=… scripts/check.sh` (full-link audit) — see
[Deployment & Release Units](operations/deployment.md).

## Task → page routing

| I'm trying to… | Start here |
|---|---|
| Understand the system at a glance | [System Overview & Topology](architecture/overview.md) |
| Find which Go file owns an endpoint | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Change console UI, tabs, services or dialogs | [Angular Console Architecture](architecture/console-frontend.md) + [Console Data Flow](workflows/console-data-flow.md) |
| Change a rule bucket (edit, publish, ordering, dedup, search) | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) + [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Answer "which rule would this domain/IP hit?" | [Rule-Hit Simulation Model](concepts/rule-hit-simulation.md) |
| Change router config write/apply, restart or DNS takeover | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Share nodes/rules across routers, or compose a client subscription | [Shared Pools & Subscription Model](concepts/shared-pools-and-subscriptions.md) + [Compose & Publish a Client Subscription](workflows/subscribe-compose-publish.md) |
| Re-wire storage (SMB/SFTP/local) or the public read entry | [Storage Rewire & Public Rules Flow](workflows/storage-rewire-public-rules.md) + [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Work on VPS / masque management | [Remote VPS Management](concepts/remote-vps.md) |
| Upgrade or roll back sing-box (routers, VPS, auto-update) | [Sing-box Version Cache & Router Upgrade/Rollback](workflows/singbox-version-upgrade.md) |
| Give an operator a shell without leaving the browser | [Browser SSH Terminal Channel](concepts/ssh-terminal.md) |
| Sort out credentials, the login gate or CORS | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Look at persisted state / SQLite tables | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Deploy or release any unit | [Deployment & Release Units](operations/deployment.md) |
| Debug an outage, or roll something back | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Verify before deploying | [Testing & Verification](testing/verification.md) |
| Read the in-repo (Chinese) source docs | [Repository Documentation Map](concepts/repository-docs.md) |

## Repository layout (fast index)

- `service/` — single-package Go service (`vault-edit`, Go 1.27). The
  route table in `main.go`'s header comment is the authoritative endpoint
  map; `config.go` lists the env vars and the bucket-name whitelist.
- `web/console/` — Angular 22 console (standalone + signals + zoneless,
  no Angular Router; tab switching via signals). Main tabs: backends ·
  `🧩 规则编辑` · `⇄ 共享编辑` (shared pools / subscribe composer) ·
  `🛰 远程 VPS` · `⤓ 版本管理`. A backend pane has sub-tabs 概览 / 分组与节点 /
  连接 / 流向 / 日志 / 规则 (rule-hit simulator lives here) / 配置 (config
  editor, DNS takeover, router SSH). Pure modules are in `src/app/`,
  regression assertions in `test/ops/`.
- `web/index.html` — public read-only homepage (redacted).
  `web/edit/index.html` — retired single-file console, kept as a
  rollback reference only; no deploy script ships it.
- `scripts/` — `deploy_service.sh`, `deploy_console.sh`, `deploy_web.sh`,
  `check.sh` (health audit), `publish.sh` (CLI bucket publisher),
  `mock_clash.mjs` (fake clash_api + static host), `install_openwrt_singbox.sh`.
- `docs/` — `architecture.md`, `runbook.md`, `deploy.md` and
  `plan-*.md` design notes: the deep Chinese sources this wiki distills.
- `Dockerfile` / `docker-compose.yml` / `.env.example` — container
  alternative to the bare-metal deploy (one image with Angular + Monaco +
  Go service + sing-box).
