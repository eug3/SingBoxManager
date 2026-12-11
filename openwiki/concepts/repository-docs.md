---
type: concept
title: Repository Docs and Metadata Map
description: Map the repository's docs/ set and root metadata files to the wiki pages that digest them, with the placeholder-hostname and code-is-authoritative conventions that govern how to read them.
tags: [documentation, reference, conventions, runbook, deploy, architecture, planning]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-b79fbbd921df689b4bbdc82f
    resource: repo://docker-compose.yml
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
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Repository Docs and Metadata Map

The repository ships its own documentation under `docs/` plus two root
metadata files, `README.md` and `HANDOFF.md`. The wiki digests them into
durable, cross-linked pages, but they remain the **primary sources** for
operational detail (bucket inventory, historical backups, step-by-step
deployment commands). Three reading conventions apply throughout:

1. **Placeholder hostnames only.** Every hostname, IP and domain in the
   committed docs is an example placeholder — `console.lan` (admin host),
   `nas.lan` (NAS), `router-a.lan` / `router-b.lan` (routers),
   `dash.lan:888` (dashboard), `rules.example.com` (public read-only
   entry). Real addresses live in internal ops files that never enter the
   repository. The most explicit statements are in
   [README.md](../../README.md), [docs/deploy.md](../../docs/deploy.md),
   [docs/runbook.md](../../docs/runbook.md) and
   [docs/architecture.md](../../docs/architecture.md); `AGENTS.md` and
   `HANDOFF.md` reinforce the rule.
2. **No secrets in the repo or the wiki.** Keys and passwords travel via
   environment variables into `0600` files on the admin host; the wiki
   never reproduces them. `HANDOFF.md` is the one document that quotes
   concrete operational addresses and a credential-file path in prose —
   treat those as the dated, real-fleet snapshot they are, not as values
   to copy into a page (and not as an exception to the placeholder rule).
3. **Code and tests are authoritative.** The `docs/plan-*.md` files record
   design rationale and accepted user decisions, not executable truth;
   several describe features that were later revised or superseded. When
   a doc and the source disagree, the source wins. `HANDOFF.md` is a
   dated session snapshot that ages; prefer the wiki and the runbook for
   durable facts.

## The documentation set

| Document | What it covers |
|---|---|
| [README.md](../../README.md) | Project overview: what the system is (multi-router sing-box split-rule hosting plus an internal console), the architecture diagram, the component table (`service/`, `web/console/`, `web/index.html`, `scripts/`), the "write channel is unique" rationale, key placeholder addresses, quick deploy, daily operations, security posture and a troubleshooting table. Links onward to `docs/architecture.md`, `docs/deploy.md`, `docs/runbook.md`, `docs/plan-*.md` and `HANDOFF.md`. |
| [docs/runbook.md](../../docs/runbook.md) | **The fleet operations manual** — the document `HANDOFF.md` tells every successor to read first. §1 architecture, console layout and feature tour (overview, groups/nodes, connections, flow, logs, rules, rule editor); §2 the live bucket inventory in route-evaluation order (including shadow buckets that must stay in place); §3 the edit→publish→verify flow and per-script release steps; §4 per-feature config notes (4.5 API service, 4.6 router config apply and credential reuse, 4.7 login gate, 4.8 sing-box version management with musl/libc pitfalls, 4.9 the 2026-11-28 audit's behavior changes, 4.10 TUN private-network exclude panel); §5 the numbered pitfall list (pure-IP rules invisible to domain-only testing, NAS nginx ~1 min file-handle cache, socat `dest_proto` must be `udp4`, procd/OOM silent death, sshpass handshake quirks, …); §6 credential pointers; §7 pending decisions (key rotation and its actual leak path, commit `0853993`); §8 rollback naming. |
| [docs/deploy.md](../../docs/deploy.md) | From-zero deployment and upgrade: §0 role/topology table; §1 prerequisites (Go ≥ 1.27 per `service/go.mod` (1.27.4), Node ≥ 24, `sshpass`); §2 one-time admin-host initialization and the full env-var table; §3–§5 the three release units (Go service, Angular console, public homepage); §6 router-side config (CORS origins, API service, router config channel, storage modes); §7 verification; §8 upgrade matrix; §9 rollback; §10 FAQ/pitfalls; §11 container deployment (docker compose build args `SINGBOX_VERSION` / `GH_PROXY` / `MONACO_VERSION`, non-root `LOGIN_FILE` / `DB_FILE` / `ROUTERS_FILE` must point into the `vault-data` volume); plus the build budget and `npm run test:ops` runner description. |
| [docs/architecture.md](../../docs/architecture.md) | Code architecture after the 2026-11-21 refactor: the three independently releasable units, the per-file Go module map (mirroring `service/main.go`'s route table), the two write channels and why router config is orchestrated from the admin host, the ShareFS storage abstraction and SQLite backend, credential layering, and the front-end state flow (connections, flow, config). |
| `docs/plan-rules.md` | Design rationale for the **two write channels** — bucket content via restart-free `POST /publish` vs `config.json` structure via restart-bearing `POST /router/apply` — including the user-confirmed semantics both channels implement. |
| `docs/plan-connections-browser.md` | The zashboard-style connections browser spec (active/closed/all tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect); implemented 2026-11-23. |
| `docs/plan-flow-v2.md` | Flow-graph v2 spec: six columns (PCs by `sourceIP` → router → rule-sets annotated `group[bucket]` → group → node → internet), structure parsed from `config.json` first with live traffic overlaid. |
| `docs/plan-flow-anim.md`, `docs/plan-flow-edit.md` | Earlier flow-graph planning rounds (v1 animation and the editing interaction); partially superseded by v2 and by the current flow page. |
| `docs/plan-group-board.md` | The group board (drag nodes between groups); implemented 2026-11-21, including the two integration refinements (base = current text `workDoc()`, panel outside the edit branch so drags can repeat without revert). |
| `docs/plan-vps-masque.md` | The remote-VPS management spec (2026-11-29): the 🛰 tab, one-click masque server deploy from the admin host's version cache, the SQLite `vps` ledger, the client-endpoint → shared-pool flow, and the risk table (self-signed MITM, password storage, no uninstall on ledger delete). Implemented across `vps*.go` and `vps-pane.ts`. |
| `docs/plan-subscribe.md` | The subscription-maker spec (2026-12-01): the ③ 订阅制作 tab, generating client configs from shared-pool nodes, editing existing subscriptions, `validateSubscribeConfig` self-checks, storage in the sibling `subscribe/` directory with legacy migration, name rules, and public URL assembly. |
| [HANDOFF.md](../../HANDOFF.md) | **Dated session handoff**, last updated 2026-11-28: chronicles the live-fleet state and decisions (rule remote-ization, console rehost, Angular console rewrite, EasyTier/socat root cause, CORS origin additions, login gate and 2026-11-28 audit changes, pending key rotation). It is a snapshot — it ages, and the fleet has moved since; prefer the wiki + runbook for durable facts. |
| [AGENTS.md](../../AGENTS.md) | The agent brief: the generated `openwiki/` index is optional just-in-time context with retrieval preferred; `openwiki/quickstart.md` is the fallback entry when retrieval tools are unavailable; source code and tests are authoritative; use the narrowest quiet validation that proves changed behavior. |

## Which wiki page digests what

The wiki rewrites these documents' content into durable pages; use this
table to jump from a primary doc to its wiki treatment (or back). Paths
are links to the pages in this wiki.

| Primary source | Wiki page(s) |
|---|---|
| `docs/runbook.md` §1 (topology, addresses) | [System Overview and Topology](../architecture/overview.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §4.6 (config channel), §4.8 (version mgmt) | [Router Config Apply](../workflows/router-config-apply.md) |
| `docs/runbook.md` §4.7 (login gate) | [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/runbook.md` §4.4/§6, `docs/architecture.md` §2.4 (SQLite) | [SQLite Persistence](persistence-sqlite.md) |
| `docs/runbook.md` §5 pitfalls, §8 backups | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` (incl. §11 containers) | [Deployment Operations](../operations/deployment.md) |
| `docs/architecture.md` | [Go Service Module Map](../architecture/service-modules.md), [System Overview](../architecture/overview.md) |
| `docs/plan-rules.md` (two channels), `docs/architecture.md` §2.1 | [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md), [Router Config Apply](../workflows/router-config-apply.md) |
| `docs/plan-connections-browser.md`, `plan-flow-*.md`, `plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-vps-masque.md` | [Remote VPS Management](remote-vps.md) |
| `docs/plan-subscribe.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Console Data Flow](../workflows/console-data-flow.md) (shared-pool tab) |
| `docs/architecture.md` §2.3, `docs/deploy.md` §6.6 | [Rule Storage (ShareFS)](storage-sharefs.md), [Storage Rewire & Public Rules](../workflows/storage-rewire-public-rules.md) |
| `HANDOFF.md` pending items | [Deployment Operations](../operations/deployment.md) (key rotation), the concept pages' invariants |

Earlier wiki versions flagged a `docs/deploy.md §11` citation mismatch
from the `Dockerfile` / `docker-compose.yml` headers; that section now
exists (container deployment), so the citation is valid again.

## Related pages

- [Quickstart & Task Routing](../quickstart.md) — the entry page this wiki is navigated from
- [System Overview and Topology](../architecture/overview.md) — the system the docs describe
- [Deployment Operations](../operations/deployment.md) — the deploy procedures in executable form
- [Verification & Test Inventory](../testing/verification.md) — what can be proven without the fleet
