---
type: Reference
title: Quickstart & Task Routing
description: One-screen orientation — what SingBoxManager is, how to run/build/test locally, and a routing map from common tasks (change a rule bucket, change router config flow, change console UI, re-wire storage, deploy) to the wiki pages that cover them.
tags: [quickstart, task-routing, local-dev, orientation]
---

# Quickstart & Task Routing

**SingBoxManager** is a multi-router sing-box rule hosting system: rule
buckets live on a NAS (routers pull remote rule-sets every ~60 s, zero
restart); a Go service `vault-edit` on an internal admin host serves
the Angular management console, publishes buckets, and manages router
configs over SSH. The public internet only ever sees a desensitized
homepage plus read-only rule files — `/edit/` must 404 there.

**Repo-wide invariant**: this repo contains no secrets and uses
placeholder hostnames (`console.lan`, `nas.lan`, `router-a.lan`,
`rules.example.com`); real topology/credentials live only in internal
ops files.

## Local dev loop

```bash
cd service        && go test ./...          # Go suites
cd web/console    && npx ng build --base-href=/edit/   # console build
cd web/console    && npm run test:ops       # pure-function regressions
node scripts/mock_clash.mjs                 # fake clash_api + page at 127.0.0.1:8080
```

## Task → page map

| Task | Read |
|---|---|
| Understand the system in 5 minutes | [System Overview & Topology](architecture/overview.md) |
| Change a rule bucket / publish rules | [Publish Rule Bucket Flow](workflows/publish-rule-bucket.md) · [Rule-Set Bucket Model](concepts/rule-set-buckets.md) |
| Change how router configs are applied | [Router Config Apply Flow](workflows/router-config-apply.md) |
| Understand the console UI structure | [Angular Console Architecture](architecture/console-frontend.md) |
| Trace what data goes where | [Console Data Flow](workflows/console-data-flow.md) |
| Move NAS / public rule entry | [Storage Rewire & Public Rules](workflows/storage-rewire-public-rules.md) · [Rule Storage (ShareFS)](concepts/storage-sharefs.md) |
| Deploy / release something | [Deployment & Release Units](operations/deployment.md) |
| Debug a broken link / roll back | [Health Checks & Rollback](operations/health-checks-and-rollback.md) |
| Add a service endpoint | [Go Service (vault-edit) Module Map](architecture/service-modules.md) |
| Understand keys / CORS / login | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) |
| Know where state is stored | [SQLite Persistence](concepts/persistence-sqlite.md) |
| Verify before shipping | [Testing & Verification](testing/verification.md) |
| Upgrade sing-box on routers | [Deployment & Release Units](operations/deployment.md) §version-management |
| Manage remote VPS nodes / browser SSH console | [Go Service (vault-edit) Module Map](architecture/service-modules.md) (vps_http / ssh_console) |
