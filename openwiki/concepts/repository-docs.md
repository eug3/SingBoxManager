---
type: Reference
title: Repository Docs & Plans Index
description: Map of the in-repo documentation the wiki distills — README, docs/runbook.md, docs/deploy.md, docs/architecture.md, the dated docs/plan-*.md design notes, HANDOFF.md and AGENTS.md — with each doc's role and authority level, links to the wiki pages that own each topic, and the statements current code contradicts.
tags: [documentation, reference, index, runbook, deploy, architecture, planning, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-4292855b97e5634df0530120
    resource: repo://docs/plan-flow-anim.md
  - id: openwiki-source-c5847f326b4e221fedebc01d
    resource: repo://docs/plan-flow-v2.md
  - id: openwiki-source-401b58bdbf1d1086456aa7e2
    resource: repo://docs/plan-group-board.md
  - id: openwiki-source-ed09ee3847c33366066f7eeb
    resource: repo://docs/plan-rule-simulator.md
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
  - id: openwiki-source-70bcf52fee5e1ab6a3ee438a
    resource: repo://image/README/1795328056666.png
  - id: openwiki-source-30c38d417fcdd5ff37a0f4e8
    resource: repo://image/README/1796181174088.png
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-b63f2d6ad4ad17740164e02d
    resource: repo://service/go.mod
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-6a27ef6371d6ae32320bbe1d
    resource: repo://service/rules_sim_match.go
  - id: openwiki-source-2627a7f9073b53d260da034e
    resource: repo://service/rules_simulate.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
  - id: openwiki-source-7c35c8cfbbbe0cbb170e3000
    resource: repo://web/console/src/app/config-ops.ts
  - id: openwiki-source-9e99f7ae5fd0dcafd2ee526f
    resource: repo://web/console/src/app/flow-model.ts
  - id: openwiki-source-4cd4c62b54d8e3ebb4ee0fb3
    resource: repo://web/console/src/app/subscribe-compose-model.ts
  - id: openwiki-source-d3de2067eaa51118446e0a63
    resource: repo://web/console/test/ops/subscribe-compose.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Repository Docs & Plans Index

This repository ships its own documentation set under `docs/` plus two root
metadata files. The wiki digests them, but they remain the **primary sources**
for operational detail (deployment steps, bucket inventory, rollback names, the
exact console feature tour). This page maps each document to its role and
authority level, points at the wiki page that owns each topic, and flags the
statements that current code now contradicts.

## Conventions shared by the docs

- **Placeholder addressing.** `README.md`, `docs/runbook.md` and `docs/deploy.md`
  each open with the same rule: every hostname, IP and domain in them is an
  example placeholder (`console.lan`, `nas.lan`, `router-a.lan`,
  `rules.example.com`), and real topology lives in internal ops files that never
  enter the repository.
- **The code is the final authority.** `AGENTS.md` states that source code and
  tests are authoritative and that the generated `openwiki/` index is optional
  just-in-time context (`openwiki/quickstart.md` is the fallback entry when
  retrieval tools are unavailable; generated pages should not be hand-edited).
  The `docs/plan-*.md` files are **dated design notes written in Chinese**:
  they record intent, judgment calls and acceptance evidence at a point in time;
  where they disagree with `service/` or `web/console/`, the code wins.
- **Honored unevenly.** The placeholder rule is not a description of the whole
  tree. Real internal addresses and the public domain survive in `HANDOFF.md`,
  in several `docs/plan-*.md` files, in `.env.example`, and in code defaults —
  `PUBLIC_BASE` and `SUBSCRIBE_BASE` fall back to a real domain in
  `service/sharecfg.go` and `service/subscribe.go`. Treat the rule as a rule for
  *new* prose, not as an invariant.

## The documentation set

| Document | Role | Authority and currency |
|---|---|---|
| `README.md` | Project overview: what the system is, the ASCII architecture diagram, the component table (`service/`, `web/console/`, `web/edit/` marked retired, `web/index.html`, `scripts/`, `Dockerfile`), the "single write channel" rationale, key addresses, quick deploy, security posture, troubleshooting table, directory map. | Entry doc. Current on structure; explicitly marks the single-file console as retired and the container path as not production-validated. |
| `docs/runbook.md` (355 lines) | **The fleet operations manual** — the document `HANDOFF.md` tells every successor to read first. §1 architecture, addresses and the console feature tour; §2 the bucket inventory in route-matching order with per-bucket outbound and rule count; §3 the standard edit→publish→verify flow and the per-script release steps; §4.5–§4.10 per-feature notes (API service, config channel, login gate, version management, the 2026-11-28 audit behavior changes, TUN private-network exclude panel); §5 the numbered pitfall list; §6 credential pointers; §7 pending decisions; §8 rollback naming. | Highest authority among prose docs for operational behavior. §1's console tour has fallen behind the console (shown below). |
| `docs/deploy.md` (393 lines) | From-zero deployment and upgrade: §0 role/topology table; §1 prerequisites; §2 one-time admin-host init plus the full env-var table; §3/§4/§5 the three release units; §6 routing-side config including §6.6 storage-mode selection (SMB/SFTP/local); §7 verification; §8 upgrade; §9 rollback matrix; §10 FAQ/pitfalls; §11 container deployment; plus build-budget and `npm run test:ops` notes. | Authoritative for setup steps. Prerequisites match the tree (`go` ≥ 1.27 — `service/go.mod` pins 1.27.4; node ≥ 24; `sshpass`). §11 states plainly that the container path is not production-validated. |
| `docs/architecture.md` (278 lines) | Code architecture after the 2026-11-21 refactor: the three independently releasable units, the two write channels and why the router-config channel is orchestrated on the admin host, the storage abstraction, the SQLite backend, public-rule rewriting, credential layering, the console component/service/pure-function inventory with the connections and flow sub-pages, the scripts table and the verification bar. | Dated 2026-11-21. Its console section (§3) has been kept current; the Go module map (§2) and two storage/security details have drifted (shown below). |
| `docs/plan-rules.md` (638 lines) | The largest document. Begins as the design rationale for the **two write channels** (restart-free bucket publish vs restart-bearing config apply), then grows into a running log of console rule editing and the shared pool: rule selector and ordering, the draggable rule order table, rule split/merge, formatting of outbound tags, shared node/rule pools, and applied-state drift checks — through 2026-11-30. | Design history; per-section acceptance is recorded inline. Implementation matches the latest sections. |
| `docs/plan-connections-browser.md` (131 lines) | The zashboard-parity connections browser spec: active/closed/all tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect. | Implemented 2026-11-23 (doc carries its own rollout log). |
| `docs/plan-flow-v2.md` (153 lines) | Flow-graph v2 spec — six columns (PCs → router → rule sets → group → node → internet), structure parsed from `config.json` and live traffic overlaid — followed by its own iteration log (v3, v4, v5 Sankey bands, v6 merging column ③ by outbound) and the two 2026-11-21 bucket-cleanup rounds. | The six-column description is the *initial* spec; §10–§12 supersede parts of the layout. |
| `docs/plan-flow-anim.md` (168 lines) | Originally the v1 five-column animation note; a header line points to the `## v2 重做` section appended at the end. | First half is history; the v2 half duplicates `plan-flow-v2.md`. |
| `docs/plan-flow-edit.md` (153 lines) | The flow-graph editing interaction, still extended through 2026-11-25 (column-header `＋` create dialogs, config-page simplifications, ③ as per-bucket tiles). | Active log; implemented. |
| `docs/plan-group-board.md` (52 lines) | The group board (drag nodes between groups), including the two integration refinements made when landing it. | Implemented 2026-11-21. |
| `docs/plan-vps-masque.md` (217 lines) | Remote-VPS management: the satellite tab, one-click masque server deploy from the version cache, the SQLite `vps` ledger, client-endpoint → shared-pool flow, the risk table, and §12 (2026-11-30) the VLESS + REALITY inbound panel with its 443-reassignment phase. | Implemented across `service/vps*.go` + `web/console/src/app/vps-*.ts`. |
| `docs/plan-subscribe.md` (77 lines) | **Newly indexed:** the subscription composer — shared-pool nodes rendered into a full sing-box *client* config, stored as `<name>.json` in a `subscribe/` directory derived from the share config, published at a guessable-by-design public URL, with name validation, template handling and generation self-checks. | Dated 2026-12-01; core matches code, but the console has since grown beyond what the doc describes. |
| `docs/plan-rule-simulator.md` (65 lines) | **Newly indexed:** the rule hit simulator — usage, evaluation semantics (real DNS resolution, TUN exclusion tri-state, joint domain+IP matching, multi-IP aggregation, non-terminal actions, unmodelled connection conditions), implementation locations, and the 2026-12-15 live acceptance run. | Dated 2026-12-15 and **accurate against current code**. |
| `HANDOFF.md` (53 lines) | Dated session handoff (2026-11-21 evening): the live fleet state at that date, the repo↔runtime mapping, pending decisions, environment cheat-sheet. | A snapshot. It ages; prefer the runbook and the wiki for durable facts. |
| `AGENTS.md` (16 lines) | The agent brief, including the machine-written `OPENWIKI` block: retrieval-first, source and tests authoritative, do not hand-edit generated pages. | Machine-owned block; contains no project facts of its own. |
| `image/README/1796181174088.png` | The only image `README.md` embeds — a screenshot of the sanitized public landing page. | Documentation asset only. `image/README/` also holds `1795328056666.png`, which nothing in the working tree references. |

## Design notes (`docs/plan-*.md`) in date order

All of these are Chinese-language design notes; each records its own acceptance
evidence inline rather than in a separate changelog.

| Date | Doc | Subject | Status against code |
|---|---|---|---|
| 2026-11-21 | `plan-group-board.md` | Drag nodes between groups | Implemented |
| 2026-11-21 | `plan-flow-v2.md` | Flow graph v2 + v3–v6 iterations + bucket merges | Implemented; layout changed by its own later sections |
| 2026-11-21 | `plan-flow-anim.md` | Flow v1 animation, with a v2 rewrite appended | v1 half is history |
| 2026-11-21 → 11-25 | `plan-flow-edit.md` | Flow editing and column-header create dialogs | Implemented |
| 2026-11-21 → 11-30 | `plan-rules.md` | Two write channels, then rule editing + shared pools | Implemented |
| 2026-11-23 | `plan-connections-browser.md` | Connections browser | Implemented |
| 2026-11-29 → 11-30 | `plan-vps-masque.md` | VPS masque deploy, ledger, REALITY panel | Implemented |
| 2026-12-01 | `plan-subscribe.md` | Subscription composer | Implemented; console has outgrown the doc |
| 2026-12-15 | `plan-rule-simulator.md` | Rule hit simulator | Matches code |

### Added since the previous wiki pass

- **`docs/plan-rule-simulator.md`** — documents the semantics behind
  `POST /router/rules/simulate`: DNS resolution performed over SSH against the
  router's own resolver, per-IP TUN exclusion (`tun=excluded|unknown|included`),
  joint domain+IP evaluation of `route.rules` with non-terminal actions skipped,
  multi-IP aggregation (`split`), and the `uncertain`/`blockers` treatment of
  conditions the matcher cannot model. Route registration, the SSH `nslookup`
  call and the unit-test suite in the doc all match the tree.
- **`docs/plan-subscribe.md`** — documents the subscription composer's plumbing:
  the sibling `<share dir>/subscribe/` directory derived by
  `subscribeShareConfig` (overridable via `SUBSCRIBE_SUBDIR` /
  `SUBSCRIBE_STORE_PATH`), the `SUBSCRIBE_BASE` public URL, lazy migration of
  legacy subscriptions out of the rule-set directory, name validation excluding
  bucket names and system files, and the `/subscribe/*` API surface, mirrored on
  the read-only file port.
- **Connections / flow / group-board plans** (`plan-connections-browser.md`,
  `plan-flow-v2.md`, `plan-flow-anim.md`, `plan-flow-edit.md`,
  `plan-group-board.md`) were already indexed; their summaries are tightened here
  because each has since accumulated dated iteration sections, and because
  `plan-flow-anim.md` now carries a v2 rewrite that overlaps `plan-flow-v2.md`.

## Where the docs have drifted from the code

- **Router SSH credentials.** `docs/architecture.md` §2.6 still locates them in
  `/etc/vault-edit/routers.json` (which also contradicts its own §2.4); the code
  makes the SQLite `routers` table the store and keeps `routers.json` only as a
  one-time import source, with hosts constrained by the `ROUTER_HOSTS` whitelist.
- **Read-only file port contents.** `docs/architecture.md` describes the `:9098`
  listener as mounting only `/rule-set/` and `/health`; `files_server.go` now also
  serves `/subscribe/<name>.json` (GET/HEAD only, `Access-Control-Allow-Origin: *`).
- **Go module map.** `docs/architecture.md` §2 is a 2026-11-21 snapshot and omits
  roughly half the current package: `login.go`, `router_dns.go`,
  `router_config_write.go`, `router_apistatus.go`, `ssh_console.go`,
  `subscribe.go`, `pool.go`/`pool_ping.go`/`pool_vps.go`, `backends.go`,
  `buckets_dedup.go`, `client_icons.go`, `geoip.go`, `version*.go`, `vps*.go`.
  The route-table header comment in `service/main.go` is the current endpoint map
  and should be preferred over the doc's list.
- **Console module inventory.** `docs/architecture.md` §3 describes
  `config-ops.ts` and `flow-model.ts` as monolithic pure-function modules; both
  are now re-export barrels (`config-core` / `config-tun` /
  `config-tag-normalize` / `config-regroup` / `config-pool-ops`, and
  `flow-types` / `flow-static` / `flow-graph` / `flow-layout`). The §3 inventory
  also predates the VPS, version-manager, in-browser SSH terminal and
  subscription panes (`vps-pane.ts`, `version-pane.ts`, `ssh-console.ts`,
  `shared-subscribe-model.ts`, `subscribe-*.ts`).
- **Runbook console tour.** `docs/runbook.md` §1 still lists five backend
  sub-tabs and describes the rules sub-tab as a read-only `GET /rules` view. The
  console now has seven sub-tabs (概览 / 分组与节点 / 连接 / 流向 / 日志 / 规则 /
  配置), and the rules sub-tab is a draggable order table with the hit simulator
  on top; `GET /rules` survives only as a collapsed runtime cross-check.
- **HANDOFF repo↔runtime table.** `HANDOFF.md` says
  `web/edit/index.html` is deployed to the admin host by `scripts/deploy_service.sh`.
  The single-file console is retired, and `deploy_service.sh` now ships only the
  binary, the systemd unit and the env file — pages come from
  `scripts/deploy_console.sh`.
- **HANDOFF counts and pending list.** Its rule counts (183/185 → 35/37), the
  "23 buckets + bard" framing and its to-do list are a 2026-11-21 snapshot; the
  bucket merges recorded in `plan-flow-v2.md` and the rewritten `runbook.md` §7
  (key rotation with its actual leak path, commit `0853993`) supersede them.
- **Subscription regression notes.** `plan-subscribe.md` cites only
  `test/ops/subscribe.mjs`; the tree now also carries
  `subscribe-compose-model.ts`, `subscribe-graph.ts` and
  `test/ops/subscribe-compose.mjs`, so the doc's coverage note is narrower than
  the feature.
- **Duplicate flow specs.** `plan-flow-anim.md`'s appended v2 section repeats
  `plan-flow-v2.md`; when the two disagree, treat `plan-flow-v2.md` (with its
  later iteration sections) as the spec.
- **Everything else checks out.** `plan-rule-simulator.md` matches the registered
  route, the SSH `nslookup` path and its test file; the `deploy.md` container
  section and the "container path is not production-validated" caveat in
  `README.md` agree; `go.mod` matches the documented Go floor.

## Which wiki page digests what

The wiki rewrites these documents into durable, cross-linked pages; use this
table to jump from a primary doc to its wiki treatment (or back):

| Primary source | Wiki page(s) |
|---|---|
| `README.md` | [Quickstart & Task Routing](../quickstart.md), [System Overview & Topology](../architecture/overview.md) |
| `docs/runbook.md` §1 (topology, addresses) | [System Overview & Topology](../architecture/overview.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §3 (publish → verify, per-script release steps) | [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md), [Deployment & Release Units](../operations/deployment.md) |
| `docs/runbook.md` §4.6 (config channel), §4.8 (version management) | [Workflow: Router Config Apply](../workflows/router-config-apply.md) |
| `docs/runbook.md` §4.7 (login gate), §4.9 (audit behavior changes) | [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/runbook.md` §5 pitfalls, §7 pending, §8 rollback names | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` (incl. §6.6 storage modes, §11 containers) | [Deployment & Release Units](../operations/deployment.md), [Rule Storage (ShareFS)](storage-sharefs.md) |
| `docs/architecture.md` §1–§2 | [Go Service (vault-edit) Module Map](../architecture/service-modules.md), [System Overview & Topology](../architecture/overview.md) |
| `docs/architecture.md` §2.4 (SQLite), §2.6 (credential layering) | [SQLite Persistence](persistence-sqlite.md), [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/architecture.md` §2.5 (public rule rewriting) | [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) |
| `docs/architecture.md` §3, `plan-connections-browser.md`, `plan-flow-*.md`, `plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-rules.md` | [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md), [Workflow: Router Config Apply](../workflows/router-config-apply.md), [Angular Console Architecture](../architecture/console-frontend.md) |
| `docs/plan-rule-simulator.md` | [Go Service Module Map](../architecture/service-modules.md), [Angular Console Architecture](../architecture/console-frontend.md), [Testing & Verification](../testing/verification.md) |
| `docs/plan-subscribe.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Rule Storage (ShareFS)](storage-sharefs.md), [Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-vps-masque.md` | [Remote VPS Management](remote-vps.md) |
| `HANDOFF.md` pending items | [Auth, Secrets & CORS Model](auth-and-cors.md) (key rotation), [Rule-Set Bucket Model](rule-set-buckets.md) (source exposure), [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| Verification rules across `docs/architecture.md` §5, `docs/plan-*.md` acceptance sections | [Testing & Verification](../testing/verification.md) |

## Related pages

- [Quickstart & Task Routing](../quickstart.md) — the entry page this wiki is navigated from
- [System Overview & Topology](../architecture/overview.md) — the system the docs describe
- [Go Service (vault-edit) Module Map](../architecture/service-modules.md) — the current endpoint and file map
- [Deployment & Release Units](../operations/deployment.md) — the deploy procedures in executable form
- [Testing & Verification](../testing/verification.md) — what can be proven without the fleet
