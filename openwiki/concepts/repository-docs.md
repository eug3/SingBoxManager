---
type: Reference
title: Repository Docs and Metadata Map
description: What each primary document in this repository covers and how it relates to the wiki — docs/runbook.md (fleet ops authority), docs/deploy.md (from-zero deployment including containers), docs/architecture.md (module map), the docs/plan-*.md design-history notes (including plan-subscribe.md and its link to the subscription workflow), HANDOFF.md (dated session snapshot) and AGENTS.md (agent brief) — with a table mapping each to the wiki page that digests it.
tags: [documentation, reference, runbook, deploy, architecture, planning, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-24c3be5503e98f0dbde9e90e
    resource: repo://docs/plan-rules.md
  - id: openwiki-source-cb0d0751c3d354edf012528c
    resource: repo://docs/plan-subscribe.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-23639f1fd696c550e9ebfb5d
    resource: repo://web/console/src/app/shared-subscribe-model.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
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

| Document | Size | What it covers |
|---|---|---|
| `README.md` | ~13 kB | Project overview: what the system is (multi-router sing-box split-rule hosting + internal console), the architecture diagram, component table (`service/`, `web/console/`, `web/index.html`, `scripts/`), the "write channel is unique" rationale, and the multi-router extension claim (a new router only points at the same bucket URLs). |
| `docs/runbook.md` | 355 lines | **The fleet operations manual** — the document `HANDOFF.md` tells every successor to read first. §1 architecture, console layout and the full feature tour (overview charts, connections, flow view, rule editor); §2 the live bucket inventory in route-evaluation order (23 buckets, `005 rs-node` … `bard-domains`, with per-bucket outbound and rule count); §3 the standard edit→publish→verify flow and per-script release steps; §4 the per-feature config channel notes (4.5 API service, 4.6 router config apply + credential reuse, 4.7 login gate, 4.8 sing-box version management with musl/libc pitfalls, 4.9 the 2026-11-28 audit behavior changes, 4.10 TUN private-network exclude panel); §5 the numbered pitfall list (pure-IP rules invisible to domain-only testing, NAS nginx ~1 min file-handle cache, socat `dest_proto` must be `udp4`, procd/OOM silent death, sshpass handshake quirks, …); §6 credential pointers; §7 pending decisions (key rotation with the actual leak path commit `0853993`); §8 rollback naming. |
| `docs/deploy.md` | 393 lines | From-zero deployment and upgrade: §0 role/topology table; §1 prerequisites (`go` ≥ 1.27 per `service/go.mod` (1.27.4), node ≥ 24, `sshpass`); §2 one-time admin-host initialization and the full env-var table; §6.6 storage backend selection (SMB/SFTP/local); §9 rollback matrix; §10 FAQ/pitfalls; §11 container deployment (docker compose build args `SINGBOX_VERSION`/`GH_PROXY`/`MONACO_VERSION`, non-root `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` must point into the `vault-data` volume); plus the `npm run test:ops` runner description. |
| `docs/architecture.md` | 276 lines | Code architecture after the 2026-11-21 refactor: the three independently releasable units, the per-file module map (mirroring `service/main.go`'s route table), the two write channels, credential layering, and the front-end state flow. |
| `docs/plan-rules.md` | 638 lines | Design rationale for the **two write channels** — bucket content via restart-free `POST /publish` vs `config.json` structure via restart-bearing `POST /router/apply` — including the user-confirmed semantics both channels implement. |
| `docs/plan-connections-browser.md` | ~131 lines | The zashboard-style connections browser spec (active/closed/all tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect); implemented 2026-11-23. |
| `docs/plan-flow-v2.md` | ~153 lines | Flow-graph v2 spec: six columns (PCs by `sourceIP` → router → rule-sets annotated `group[bucket]` → group → node → internet), structure parsed from `config.json` first with live traffic overlaid. |
| `docs/plan-flow-anim.md`, `docs/plan-flow-edit.md` | — | Earlier flow-graph planning rounds (v1 and the editing interaction), superseded in part by v2. |
| `docs/plan-group-board.md` | ~52 lines | The group board (drag nodes between groups); implemented 2026-11-21, including the two integration refinements (base = current text `workDoc()`, panel outside the edit branch so drags can repeat without revert). |
| `docs/plan-vps-masque.md` | 217 lines | The remote-VPS management spec (opened 2026-11-29, with later appended sections): the 🛰 tab, one-click masque server deploy from 99's version cache, the SQLite `vps` ledger, the client-endpoint → shared-pool flow, and the risk table (self-signed MITM, password storage, no uninstall on ledger delete). Later sections (e.g. §12 VLESS + REALITY, 2026-11-30) extend the original spec; implemented across `vps*.go` + `vps-pane.ts`. |
| `docs/plan-subscribe.md` | 77 lines | The subscription-maker spec (2026-12-01): the ③ subscribe sub-tab of 共享编辑, generating a full sing-box **client** config from selected shared-pool nodes into a sibling `WebEdit/subscribe/` dir with a public read-only URL. Details the `draftFromConfig` edit path, `validateSubscribeConfig` self-checks (rule_set/dns/route link integrity, "defined = group ∪ non-route references" retention), the `/subscribe/*` endpoints, the `shared-subscribe-model.ts` generation rules, legacy-file migration, name whitelist, and the static-snapshot/security caveats. Implemented in `service/subscribe.go` + `web/console/src/app/shared-subscribe-model.ts`. |
| `HANDOFF.md` | 53 lines | **Dated session handoff** (2026-11-21 evening): the live-fleet state at that date (rule remote-ization, console rehost, EasyTier incident root cause), the repo↔runtime mapping, and pending decisions (key rotation deferred, socat `udp4` rule, rule-set source exposure question). A snapshot — it ages, and the fleet has moved since; prefer the wiki + runbook for durable facts. |
| `AGENTS.md` | 16 lines | The agent brief: this wiki is optional just-in-time context with retrieval preferred; `openwiki/quickstart.md` is the fallback entry when retrieval tools are unavailable; source and tests are authoritative. |

## Which wiki page digests what

The wiki rewrites these documents' content into durable, cross-linked pages;
use this table to jump from a primary doc to its wiki treatment (or back):

| Primary source | Wiki page(s) |
|---|---|
| `docs/runbook.md` §1 (topology, addresses) | [System Overview and Topology](../architecture/overview.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §4.6 (config channel), §4.8 (version mgmt) | [Router Config Apply](../workflows/router-config-apply.md) |
| `docs/runbook.md` §4.7 (login gate) | [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/runbook.md` §5 pitfalls, §8 backups | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` (incl. §11 containers) | [Deployment Operations](../operations/deployment.md) |
| `docs/architecture.md` | [Go Service Module Map](../architecture/service-modules.md), [System Overview](../architecture/overview.md) |
| `docs/plan-rules.md` (two channels) | [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md), [Workflow: Router Config Apply](../workflows/router-config-apply.md) |
| `docs/plan-connections-browser.md`, `plan-flow-*.md`, `plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Workflow: Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-vps-masque.md` (incl. §12 REALITY) | [Remote VPS Management](remote-vps.md) |
| `docs/plan-subscribe.md` (subscription maker) | [Publish Subscription Flow](../workflows/publish-subscription.md), [Angular Console Architecture](../architecture/console-frontend.md) (③ subscribe tab) |
| `HANDOFF.md` pending items | [Deployment Operations](../operations/deployment.md) (key rules), the concept pages' invariants |

### The plan docs and the subscription workflow

The subscription maker is the newest feature to get a `docs/plan-*.md`
design note, and it is a good illustration of how these notes relate to
the wiki and to the code. `docs/plan-subscribe.md` records the *why* and
the agreed semantics — why subscriptions live in a sibling `subscribe/`
directory rather than among the rule buckets, why rule_set definitions
are retained as "group-referenced ∪ non-route-referenced" (so a template's
`dns.rules` such as `geosite-cn` is not mistakenly pruned), why the rule
bucket list is name-filtered so subscription files never appear as rule
buckets, and why the public URL is protected only by a random name. The
[Publish Subscription Flow](../workflows/publish-subscription.md) turns
that rationale into the durable end-to-end treatment, while the actual
behavior is defined by `service/subscribe.go` and the console's pure-function
modules (`shared-subscribe-model.ts` for template/generation,
`subscribe-compose-model.ts` for `draftFromConfig` and
`validateSubscribeConfig` — the split postdates the note). As with every plan doc,
when the note and the code disagree, **the code wins**: the note is a
dated design record, not a specification to implement from. This is the
same relationship the older plan docs have — `docs/plan-rules.md` to the
two write-channel workflows, `docs/plan-vps-masque.md` to remote VPS
management — only the subject is the ③ subscribe tab.

Earlier wiki versions flagged a `docs/deploy.md §11` citation mismatch from the
`Dockerfile`/`docker-compose.yml` headers; that section now exists (container
deployment), so the citation is valid again.

## Related pages

- [Quickstart & Task Routing](../quickstart.md) — the entry page this wiki is navigated from
- [System Overview and Topology](../architecture/overview.md) — the system the docs describe
- [Deployment Operations](../operations/deployment.md) — the deploy procedures in executable form
- [Verification & Test Inventory](../testing/verification.md) — what can be proven without the fleet
- [Publish Subscription Flow](../workflows/publish-subscription.md) — the workflow digested from `docs/plan-subscribe.md`
