---
type: Reference
title: Repository Docs and Metadata Map
description: What each primary document in this repository covers and how it relates to the wiki — docs/runbook.md (fleet ops authority), docs/deploy.md (from-zero deployment), docs/architecture.md (module map), the docs/plan-*.md design-history notes, HANDOFF.md (dated session snapshot) and AGENTS.md (agent brief) — with a table mapping each to the wiki page that digests it.
tags: [documentation, reference, runbook, deploy, architecture, planning, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Repository Docs and Metadata Map

This repository ships its own documentation set under `docs/` plus two root
metadata files. The wiki digests them, but they remain the **primary sources**
for operational detail (bucket inventory, historical backups, step-by-step
deployment). Two conventions apply to all of them: **every hostname, IP and
domain is an example placeholder** (`console.lan`, `nas.lan`, `router-a.lan`,
`rules.example.com`), real addresses and credentials live only in internal ops
documents that never enter the repo; and the plan documents state explicitly
that they are design rationale — **the code is authoritative**.

## The documentation set

| Document | Lines | What it covers |
|---|---|---|
| `README.md` | ~155 | Project overview: what the system is (multi-router sing-box split-rule hosting + internal console), the architecture diagram, component table (`service/`, `web/console/`, `web/index.html`, `scripts/`), the "write channel is unique" rationale, and the multi-router extension claim (a new router only points at the same bucket URLs). |
| `docs/runbook.md` | 280 | **The fleet operations manual** — the document `HANDOFF.md` tells every successor to read first. §1 architecture and console layout; §2 the live bucket inventory in route-evaluation order (23 buckets, `005 rs-node` … `bard-domains`, with per-bucket outbound and rule count); §3 the standard edit→publish→verify flow; §4/§8 per-machine historical backup lists; §5 the numbered pitfall list (pure-IP rules invisible to domain-only testing, NAS nginx ~1 min file-handle cache, socat `dest_proto` must be `udp4`, …); §7 the pending-decision backlog. |
| `docs/deploy.md` | 393 | From-zero deployment and upgrade: §0 role/topology table; §1 prerequisites (`go` ≥ 1.27 per `service/go.mod`, node ≥ 24, `sshpass`); §2 one-time admin-host initialization and the full env-var table; §6.6 storage backend selection (SMB/SFTP/local); upgrade matrix and rollback points. |
| `docs/architecture.md` | 276 | Code architecture after the 2026-11-21 refactor: the three independently releasable units, the per-file module map (mirroring `service/main.go`'s route table), the two write channels, credential layering, and the front-end state flow. |
| `docs/plan-rules.md` | 585 | Design rationale for the **two write channels** — bucket content via restart-free `POST /publish` vs `config.json` structure via restart-bearing `POST /router/apply` — including the user-confirmed semantics both channels implement. |
| `docs/plan-connections-browser.md` | 131 | The zashboard-style connections browser spec (active/closed/all tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect); implemented 2026-11-23. |
| `docs/plan-flow-v2.md` | 153 | Flow-graph v2 spec: six columns (PCs by `sourceIP` → router → rule-sets annotated `group[bucket]` → group → node → internet), structure parsed from `config.json` first with live traffic overlaid. |
| `docs/plan-flow-anim.md`, `docs/plan-flow-edit.md` | — | Earlier flow-graph planning rounds (v1 and the editing interaction), superseded in part by v2. |
| `docs/plan-group-board.md` | 52 | The group board (drag nodes between groups); implemented 2026-11-21, including the two integration refinements (base = current text `workDoc()`, panel outside the edit branch so drags can repeat without revert). |
| `HANDOFF.md` | 53 | **Dated session handoff** (2026-11-21 evening): the live-fleet state at that date (rule remote-ization, console rehost, EasyTier incident root cause), the repo↔runtime mapping, and pending decisions (key rotation deferred, socat `udp4` rule, rule-set source exposure question). A snapshot — it ages, and the fleet has moved since; prefer the wiki + runbook for durable facts. |
| `AGENTS.md` | 16 | The agent brief: this wiki is optional just-in-time context with retrieval preferred; `openwiki/quickstart.md` is the fallback entry when retrieval tools are unavailable; source and tests are authoritative. |

## Which wiki page digests what

The wiki rewrites these documents' content into durable, cross-linked pages;
use this table to jump from a primary doc to its wiki treatment (or back):

| Primary source | Wiki page(s) |
|---|---|
| `docs/runbook.md` §1 (topology, addresses) | [System Overview and Topology](../architecture/overview.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §5 pitfalls, §4/§8 backups | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` | [Deployment Operations](../operations/deployment.md) |
| `docs/architecture.md` | [Go Service Module Map](../architecture/service-modules.md), [System Overview](../architecture/overview.md) |
| `docs/plan-rules.md` (two channels) | [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md), [Workflow: Router Config Apply](../workflows/router-config-apply.md) |
| `docs/plan-connections-browser.md`, `plan-flow-*.md`, `plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Workflow: Console Data Flow](../workflows/console-data-flow.md) |
| `HANDOFF.md` pending items | [Deployment Operations](../operations/deployment.md) §9 (key rules), the concept pages' invariants |

One documented inconsistency to keep in mind: the `Dockerfile` and
`docker-compose.yml` header comments cite `docs/deploy.md §11`, which does not
exist in the current `docs/deploy.md` — the container path is instead fully
described in [Deployment Operations](../operations/deployment.md) §6 and the
two files themselves.

## Related pages

- [Quickstart & Wiki Map](../quickstart.md) — the entry page this wiki is navigated from
- [System Overview and Topology](../architecture/overview.md) — the system the docs describe
- [Deployment Operations](../operations/deployment.md) — the deploy procedures in executable form
- [Verification & Test Inventory](../testing/verification.md) — what can be proven without the fleet
