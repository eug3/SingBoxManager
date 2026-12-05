---
type: Reference
title: Repository Docs and Metadata Map
description: What each primary document in the repository covers and how it maps to the wiki — README.md, docs/runbook.md (fleet operations authority), docs/deploy.md (from-zero and container deployment), docs/architecture.md (module map), the docs/plan-*.md design-rationale notes, HANDOFF.md (dated session snapshot) and AGENTS.md (agent brief).
tags: [documentation, reference, runbook, deploy, architecture, planning, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-24c3be5503e98f0dbde9e90e
    resource: repo://docs/plan-rules.md
  - id: openwiki-source-cb0d0751c3d354edf012528c
    resource: repo://docs/plan-subscribe.md
  - id: openwiki-source-168edd8b164f842d284267c4
    resource: repo://docs/plan-vps-masque.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Repository Docs and Metadata Map

This repository ships its own documentation set under `docs/` plus two root
metadata files. The wiki digests them, but the repository documents remain the
**primary sources** for operational detail (bucket inventory, historical
backups, step-by-step deployment). Two conventions apply to all of them:

- **Placeholder hostnames only** — every hostname, IP and domain in the docs is
  an example (`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`);
  real addresses and credentials live only in internal ops documents that never
  enter the repo.
- **Plans are rationale, code is authoritative** — each `docs/plan-*.md` file
  records the design intent and user-confirmed semantics behind a feature; where
  a plan and the implementation disagree, the Go service and Angular console
  win.

## The documentation set

Sizes below are the current files; line counts drift as the docs are edited, so
treat them as orientation rather than a contract.

| Document | Size | What it covers |
|---|---|---|
| `README.md` | 193 lines (~19 kB) | Project overview: the multi-router sing-box split-rule hosting system plus internal console, the architecture diagram, the component table (`service/`, `web/console/`, `web/index.html`, `scripts/`, Docker), the "write channel is unique" rationale, the placeholder-address table, quick-deploy commands, the daily-operations tour (login gate, rule editing, node switching, overview/connections/flow/logs, config apply, DNS takeover, shared pools, remote VPS, version management), the security posture, and a troubleshooting table. |
| `docs/runbook.md` | 355 lines (~36 kB) | **The fleet operations manual** — the document `HANDOFF.md` tells every successor to read first. §1 architecture, console layout and the feature tour; §2 the live bucket inventory in route-evaluation order (23 buckets, `005 rs-node` … `175 rs-gdirect-2`, with per-bucket outbound and rule count); §3 the standard edit→publish→verify flow and per-script release steps; §4 the per-feature config notes (4.5 API service, 4.6 router config apply + credential reuse, 4.7 login gate, 4.8 sing-box version management with musl/libc pitfalls, 4.9 the 2026-11-28 audit behavior changes, 4.10 TUN private-network exclude panel); §5 the numbered pitfall list (pure-IP rules invisible to domain-only testing, NAS nginx ~1 min file-handle cache, socat `dest_proto` must be `udp4`, procd/OOM silent death, sshpass handshake quirks, …); §6 credential pointers; §7 pending decisions (key rotation with the actual leak path commit `0853993`); §8 rollback naming. |
| `docs/deploy.md` | 393 lines (~22 kB) | From-zero deployment and upgrade: §0 role/topology table; §1 prerequisites (`go` ≥ 1.27 per `service/go.mod` (1.27.4), node ≥ 24, `sshpass`); §2 one-time admin-host initialization and the full env-var table; §6.6 storage backend selection (SMB/SFTP/local); §9 rollback matrix; §10 FAQ/pitfalls; §11 container deployment (docker compose build args `SINGBOX_VERSION`/`GH_PROXY`/`MONACO_VERSION`, non-root `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` must point into the `vault-data` volume); plus the `npm run test:ops` runner description. |
| `docs/architecture.md` | 276 lines (~21 kB) | Code architecture after the 2026-11-21 refactor: the three independently releasable units, the per-file module map (mirroring `service/main.go`'s route table), the two write channels, credential layering, the console's component/service/pure-module inventory, and the front-end state flows for connections, flow view and config editing. |
| `docs/plan-rules.md` | 638 lines (~55 kB) | Design rationale for the **two write channels** — bucket content via restart-free `POST /publish` vs `config.json` structure via restart-bearing `POST /router/apply` — plus the rule-order work: ↑↓ reordering, domain-before-IP insertion points, the draggable rule-order table, shared-pool drag/drop refinements, and rule_set definition maintenance on rename/apply. |
| `docs/plan-connections-browser.md` | 131 lines (~13 kB) | The zashboard-style connections browser spec (active/closed/all tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect) with the mock/fleet acceptance notes; implemented 2026-11-23. |
| `docs/plan-flow-v2.md` | 153 lines (~13 kB) | Flow-graph v2 spec: six columns (PCs by `sourceIP` → router → rule-sets annotated `group[bucket]` → group → node → internet), structure parsed from `config.json` first with live traffic overlaid; also records the second-round bucket-merge outcome (`rs-direct-2` removed, `rs-direct-3` trimmed). |
| `docs/plan-flow-anim.md`, `docs/plan-flow-edit.md` | 168 / 153 lines | Earlier flow-graph planning rounds (v1 five-column animation and the ③/④ editing interaction with the global pending bar), superseded in part by v2. |
| `docs/plan-group-board.md` | 52 lines (~3 kB) | The group board (drag nodes between groups); implemented 2026-11-21, including the two integration refinements (base = current text `workDoc()`, panel outside the edit branch so drags can repeat without revert). |
| `docs/plan-subscribe.md` | 77 lines (~6 kB) | The subscription-authoring spec (2026-12-01): compose a sing-box **client** config from selected shared-pool nodes, edit an existing subscription back into a draft, self-check the generated config, store it in the sibling `WebEdit/subscribe/` directory, and expose a public read-only `<name>.json` URL; documents the `/subscribe/*` endpoints, the name rules and lazy migration of legacy files. |
| `docs/plan-vps-masque.md` | 217 lines (~14 kB) | The remote-VPS management spec (2026-11-29): the 🛰 tab, one-click masque server deploy from 99's version cache, the SQLite `vps` ledger, the client-endpoint → shared-pool flow, and the risk/port table (self-signed MITM, password storage, Caddy/REALITY 8443 dance, no uninstall on ledger delete). Implemented across `vps*.go` + `vps-pane.ts`. |
| `HANDOFF.md` | 53 lines (~6 kB) | **Dated session handoff** (2026-11-21 evening): the live-fleet state at that date (rule remote-ization, console rehost, EasyTier incident root cause), the repo↔runtime mapping, and pending decisions (key rotation deferred, socat `udp4` rule, rule-set source exposure question). A snapshot — it ages, and the fleet has moved since; prefer the wiki + runbook for durable facts. |
| `AGENTS.md` | 16 lines (~1.5 kB) | The agent brief: this wiki is optional just-in-time context with retrieval preferred; `openwiki/quickstart.md` is the fallback entry when retrieval tools are unavailable; source and tests are authoritative, and generated pages should be refreshed through the documented maintenance process rather than hand-edited. |

## Which wiki page digests what

The wiki rewrites these documents' content into durable, cross-linked pages;
use this table to jump from a primary doc to its wiki treatment (or back):

| Primary source | Wiki page(s) |
|---|---|
| `README.md` (overview, components, security) | [System Overview & Topology](../architecture/overview.md), [Quickstart & Task Routing](../quickstart.md) |
| `docs/runbook.md` §1 (topology, console tour) | [System Overview & Topology](../architecture/overview.md), [Angular Console Architecture](../architecture/console-frontend.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §4.5–4.6, §4.9 (config channel, API service, audit changes) | [Router Config Apply Flow](../workflows/router-config-apply.md) |
| `docs/runbook.md` §4.7 (login gate), §6 (credentials) | [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/runbook.md` §4.8 (version management) | [Router Config Apply Flow](../workflows/router-config-apply.md), [Remote VPS Management](remote-vps.md) |
| `docs/runbook.md` §4.10 (TUN exclude panel) | [Router Config Apply Flow](../workflows/router-config-apply.md), [Angular Console Architecture](../architecture/console-frontend.md) |
| `docs/runbook.md` §5 pitfalls, §7 pending items, §8 backups | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` (incl. §11 containers) | [Deployment & Release Units](../operations/deployment.md) |
| `docs/architecture.md` | [Go Service (vault-edit) Module Map](../architecture/service-modules.md), [System Overview & Topology](../architecture/overview.md), [Angular Console Architecture](../architecture/console-frontend.md) |
| `docs/plan-rules.md` (two channels, rule ordering) | [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md), [Router Config Apply Flow](../workflows/router-config-apply.md), [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/plan-connections-browser.md`, `docs/plan-flow-*.md`, `docs/plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-subscribe.md` | [Angular Console Architecture](../architecture/console-frontend.md) (③ subscription authoring), [Go Service (vault-edit) Module Map](../architecture/service-modules.md) (`/subscribe/*` rows), [Auth, Secrets & CORS Model](auth-and-cors.md) (the public read-only hole) |
| `docs/plan-vps-masque.md` | [Remote VPS Management](remote-vps.md), [Deployment & Release Units](../operations/deployment.md) |
| `HANDOFF.md` pending items | [Deployment & Release Units](../operations/deployment.md) (key rules), [Health Checks & Rollback](../operations/health-checks-and-rollback.md), the concept pages' invariants |
| `AGENTS.md` | [Quickstart & Task Routing](../quickstart.md) — the retrieval fallback entry |

The shared-node/rule-pool and subscription-authoring material is currently
digested inside [Angular Console Architecture](../architecture/console-frontend.md),
[Console Data Flow](../workflows/console-data-flow.md),
[Go Service (vault-edit) Module Map](../architecture/service-modules.md) and
[SQLite Persistence](persistence-sqlite.md); dedicated pool and
subscribe-compose pages are referenced from the module map but do not exist yet,
so follow the sections above until they land.

Earlier wiki versions flagged a `docs/deploy.md §11` citation mismatch from the
`Dockerfile`/`docker-compose.yml` headers; that section now exists (container
deployment), so the citation is valid again.

## Related pages

- [Quickstart & Task Routing](../quickstart.md) — the entry page this wiki is navigated from
- [System Overview & Topology](../architecture/overview.md) — the system the docs describe
- [Deployment & Release Units](../operations/deployment.md) — the deploy procedures in executable form
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the operational safety net
- [Testing & Verification](../testing/verification.md) — what can be proven without the fleet
