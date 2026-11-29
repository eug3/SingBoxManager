---
type: Playbook
title: Quickstart & Wiki Map
description: Entry page for this wiki — what SingBoxManager is in three sentences, the page map by role (architecture, concepts, workflows, operations, testing), and the fastest routes for the most common questions (how publishing works, how a config edit reaches a router, where secrets live, how to deploy or roll back).
tags: [quickstart, wiki-map, navigation, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Quickstart & Wiki Map

SingBoxManager is the source repository for the **split-routing rule sets of
several sing-box routers** plus the internal admin console that edits and
publishes them. All domain/IP rules live as ~23 remote rule-set "buckets" on a
NAS; publishing a bucket reaches every router within 60 seconds with **no
restart**, while structural config changes go through an SSH apply channel
that backs up, checks, replaces, restarts and auto-rolls-back. The repository
ships a Go service (`service/` → `vault-edit`), an Angular 22 console
(`web/console/`), and the public read-only homepage (`web/index.html`); the
live rule files are runtime data on the NAS, never in the repo.

## Page map by role

| Directory | Pages | Read when you need |
|---|---|---|
| `architecture/` | [System Overview and Topology](architecture/overview.md), [Go Service Module Map](architecture/service-modules.md), [Angular Console Architecture](architecture/console-frontend.md) | the big picture, the `vault-edit` route table, the console's components and signals |
| `concepts/` | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md), [Rule-Set Bucket Model](concepts/rule-set-buckets.md), [Storage: ShareFS](concepts/storage-sharefs.md), [Persistence: SQLite](concepts/persistence-sqlite.md), [Repository Docs and Metadata Map](concepts/repository-docs.md) | the durable models behind the flows: credentials/CORS, buckets and ordering, SMB/SFTP/local storage with atomic writes, the SQLite tables, the repo's own docs |
| `workflows/` | [Publish a Rule Bucket](workflows/publish-rule-bucket.md), [Router Config Apply](workflows/router-config-apply.md), [Storage Rewire (Public Rules)](workflows/storage-rewire-public-rules.md), [Console Data Flow](workflows/console-data-flow.md) | one write/read path followed end-to-end with failure semantics |
| `operations/` | [Deployment Operations](operations/deployment.md), [Health Checks & Rollback](operations/health-checks-and-rollback.md) | how code reaches the three runtime locations, and how to verify and roll back |
| `testing/` | [Verification & Test Inventory](testing/verification.md) | what `go test` / `npm run test:ops` / `mock_clash` / `check.sh` prove, and what only a real-browser pass proves |

## Fastest routes to common questions

| Question | Route |
|---|---|
| How does a rule edit reach the routers without a restart? | [Publish a Rule Bucket](workflows/publish-rule-bucket.md) → buckets pull every ~60 s by content hash |
| How does a config.json edit reach a router? | [Router Config Apply](workflows/router-config-apply.md) — backup → `sing-box check` → replace → restart → health → rollback |
| Where do keys and credentials live? | [Auth, Secrets & CORS Model](concepts/auth-and-cors.md) — env-only `VAULT_KEY`, SQLite-side SSH credentials, browser-side clash secrets, login gate on `:9099` |
| Which listener may face the internet? | [System Overview](architecture/overview.md) — only `:9098` and the NAS entry; public `/edit/` must 404 |
| How do I deploy X? | [Deployment Operations](operations/deployment.md) — three units, three scripts, docker alternative, router onboarding |
| Something broke — how do I check and roll back? | [Health Checks & Rollback](operations/health-checks-and-rollback.md) → `scripts/check.sh`, backup naming, per-layer rollback |
| What can tests prove without the fleet? | [Verification & Test Inventory](testing/verification.md) |
| Where is the fleet's ops manual? | [Repository Docs and Metadata Map](concepts/repository-docs.md) — `docs/runbook.md` is the primary ops source |

## Conventions every page assumes

- Hostnames, IPs and domains in the wiki are **example placeholders**
  (`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`); real
  addresses and all secrets live only in internal ops documents, never in this
  repository.
- Bucket `.json`/`.srs` sources are **runtime data on the NAS**, not
  repository content; the repo owns pages and service code only.
- sing-box has **no reload API**: the two write channels (publish vs apply)
  exist because of that constraint, and every page touching writes refers back
  to it.
- Source code and tests are authoritative; the wiki digests them and the
  `docs/plan-*.md` design notes are rationale, not specification.

## Related pages

- [System Overview and Topology](architecture/overview.md) — start here for the big picture
- [Repository Docs and Metadata Map](concepts/repository-docs.md) — the repo's own primary docs
- [Deployment Operations](operations/deployment.md) — the first hands-on page for operators
