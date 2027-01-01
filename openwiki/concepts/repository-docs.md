---
type: Reference
title: Repository Docs Map
description: What each source-of-truth document in the repo owns — README, docs/architecture.md, docs/runbook.md, docs/deploy.md, the docs/plan-*.md design briefs, HANDOFF.md and AGENTS.md — which briefs correspond to shipped code, where the docs have drifted from source, and how the generated wiki relates to them.
tags: [documentation, reference, runbook, deploy, architecture, planning, openwiki]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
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
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-b63f2d6ad4ad17740164e02d
    resource: repo://service/go.mod
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-8789110d4dc3da7c8b11ce90
    resource: repo://service/rules_sim_match_test.go
  - id: openwiki-source-6a27ef6371d6ae32320bbe1d
    resource: repo://service/rules_sim_match.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-40f8024d06541d41fba152a4
    resource: repo://web/console/src/app/connections.ts
  - id: openwiki-source-428d375333727799a23380fe
    resource: repo://web/console/src/app/flow-anim.ts
  - id: openwiki-source-b5260589fdc7ebaf732635aa
    resource: repo://web/console/src/app/group-board.ts
  - id: openwiki-source-8d61837777fc6cc4f2bbb4a6
    resource: repo://web/console/src/app/rule-simulator.ts
  - id: openwiki-source-61cf31c0cb7d3f217f0bff09
    resource: repo://web/console/test/ops/subscribe.mjs
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Repository Docs Map

The repository ships its own documentation set under `docs/` plus three root
metadata files (`README.md`, `HANDOFF.md`, `AGENTS.md`). This wiki digests them
into cross-linked English pages, but the repo docs remain the **primary sources**
for operational detail: bucket inventory, historical backups, step-by-step
deployment, and the per-feature design history. The repo docs themselves are
written in Chinese.

Two conventions are stated by the docs and matter when reading them:

- **The code is authoritative.** The plan documents say so explicitly ("本文是设计
  口径，实现以代码为准"), and `AGENTS.md` tells agents to treat source and tests as
  authoritative, with a brief's unknowns treated as verification gaps rather than
  requirements.
- **Placeholders by intent, not by enforcement.** `README.md`, `docs/runbook.md`
  and `docs/deploy.md` each open with a note that every hostname/IP/domain is an
  example placeholder (`console.lan`, `nas.lan`, `router-a.lan`,
  `rules.example.com`) and that real topology lives in internal ops files. That
  rule is **leaky in practice**: real LAN addresses appear in `HANDOFF.md`,
  `docs/runbook.md` §5/§7 and the `docs/deploy.md` env-var defaults, and real
  public hostnames appear in `docs/plan-vps-masque.md`,
  `docs/plan-subscribe.md` and the `plan-*` acceptance logs. What *is* enforced is
  the no-secrets rule: credentials never enter the repo, and the real-router test
  fixtures are gitignored and sanitized to `FAKE-…` placeholders.

## The documentation set

| Document | Shape | What it owns |
|---|---|---|
| `README.md` | 194 lines | Project overview: what the system is (multi-router sing-box rule hosting + internal console), the ASCII architecture diagram (NAS bucket dir now also showing `subscribe/`), the component table, the "write channel is unique" rationale, placeholder key addresses, the quick-deploy + container one-liner, the daily-operations tour (rule editor, hit simulator, pools, VPS, versions), the security stance, a troubleshooting table, and a directory listing that is the most complete module inventory outside `service/main.go`. |
| `docs/runbook.md` | 355 lines | **The fleet operations manual** — the document `HANDOFF.md` tells every successor to read first. §1 architecture, addresses and the console feature tour; §2 the live bucket inventory in route-evaluation order with per-bucket outbound/rule counts and the shadow-bucket semantics; §3 the standard edit→publish→verify flow and per-unit release steps; §4.5–§4.10 per-feature config-channel notes (API service, router config channel + credential reuse, login gate, version management with musl/libc pitfalls, the 2026-11-28 audit behavior changes, TUN private-network exclude panel); §5 the numbered pitfall list (IP-only rules invisible to domain-only testing, NAS nginx ~1 min file-handle cache, socat `dest_proto` must be `udp4`, procd/OOM silent death, `sshpass` handshake quirks, macOS `LC_ALL=C` in `deploy_console.sh`, …); §6 credential pointers; §7 pending decisions (key rotation with the real leak path, commit `0853993`); §8 rollback naming. |
| `docs/deploy.md` | 393 lines | From-zero deployment and upgrade: §0 roles/topology; §1 prerequisites (`go` ≥ 1.27 — `service/go.mod` pins 1.27.4 — node ≥ 24, `sshpass`); §2 one-time admin-host initialization and the full env-var table; §3–§5 the three release units; §6 router-side config (CORS whitelist, config channel, §6.6 storage mode); §7 verification; §8 upgrade; §9 rollback matrix; §10 FAQ; §11 container deployment (`SINGBOX_VERSION`/`GH_PROXY`/`MONACO_VERSION` build args, Alpine/musl, and the warning that the non-root `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` must point into the `vault-data` volume — the live host uses bare metal, containers are unverified in production); plus the `npm run test:ops` runner description. |
| `docs/architecture.md` | 278 lines | Code architecture after the 2026-11-21 refactor: the three independently releasable units, a per-file Go module map, the two write channels and why config orchestration lives in `router_ssh.go`, ShareFS storage modes, the SQLite tables, credential layering, the Angular file map, the console state flows (connections, flow graph, config draft), the dedup-convergence table, the scripts table, and the verification bar. |
| `docs/plan-rules.md` | 638 lines | The longest brief, and a running log rather than a single feature spec: the two write channels and their user-confirmed semantics (§0–§1), the rules selector (§2), rule ordering and insert points (§4), the drag-order rules table (§5), the three shapes a save can take (§6), rule split/merge (§7), outbound tag normalization (§8), and §11.1–§11.21 on the shared node pool / shared rule pool (apply-to-all-routers batching, startup drift detection, `rule_set` definition maintenance, drag semantics). |
| `docs/plan-connections-browser.md` | ~131 lines | The zashboard-parity connections browser spec (active/closed/all tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect) plus its rollout record and the route-A observations found during live verification. |
| `docs/plan-flow-v2.md`, `docs/plan-flow-anim.md`, `docs/plan-flow-edit.md` | ~153 / ~160 / ~150 lines | The flow graph: v2's six columns (PCs by `sourceIP` → router → rule-sets per bucket → group → node → internet, structure from `config.json`, live traffic overlaid); the two older files keep the v1 and editing rounds and append their implementation logs (column-header "＋" creation dialogs, one-bucket-per-tile ③, config-pane simplification). |
| `docs/plan-group-board.md` | 52 lines | The group board (drag nodes between groups), including the two integration refinements. |
| `docs/plan-vps-masque.md` | 217 lines | Remote VPS management: the 🛰 tab, one-click masque server deploy from the admin host's version cache, the SQLite `vps` ledger, shared-pool integration, safety rails, the risk table, §12 the VLESS + REALITY inbound panel, and §12.1 Phase 2 (443 handed to REALITY with Caddy demoted to a loopback fallback and ACME forced to HTTP-01). |
| `docs/plan-rule-simulator.md` | 65 lines | The rules-tab hit simulator: real DNS resolution over SSH (`nslookup <domain> 127.0.0.1`, the router's actual dnsmasq → sing-box chain), per-IP TUN exclusion (`route_exclude_address`, `route_exclude_address_set`, `route_address` whitelist), joint domain + resolved-IP evaluation of `route.rules`, aggregation into `hit`/`final`/`uncertain`/`tun-excluded`/`split`/`unresolved`, `blockers` vs `ignored` for connection-only conditions, and the live acceptance samples (`chatgpt.com` → #15 OPENAI, `example.com` → #24 IP_DIRECT via `rs-cf-ip`, `www.bilibili.com` → `split`). |
| `docs/plan-subscribe.md` | 77 lines | Subscription generation: shared node pool → a full sing-box *client* config written as `WebEdit/subscribe/<name>.json` (a sibling of the bucket directory, derived by `sharecfg.go`'s `subscribeShareConfig`, overridable via `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH`), the public read-only URL from `SUBSCRIBE_BASE`, the name rule `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$` minus bucket and system names, lazy migration of legacy files, the `/subscribe/*` endpoint set, and the security boundary that the public URL is protected only by an unguessable name. |
| `HANDOFF.md` | 53 lines | **Dated session handoff** (2026-11-21 evening): live-fleet state at that date, the repo↔runtime mapping (file → deploy target → deploy command), pending decisions (key rotation deferred, socat `udp4`, rule-set source exposure), environment cheat sheet. A snapshot — see "Docs that have drifted" below. |
| `AGENTS.md` | 16 lines | The agent brief inside `<!-- OPENWIKI:START -->` markers: how to use (and not use) this wiki, and the rule that generated wiki pages must not be hand-edited. |

## Shipped briefs vs. plans still in flight

Every `docs/plan-*.md` brief in the tree currently has matching code; none is
still in flight. Checked by looking for the corresponding implementation and its
tests rather than by reading the brief's own claims:

| Brief | Shipped evidence |
|---|---|
| `plan-rules.md` | `/publish` (`service/publish.go`) and `/router/apply` (`service/router_http.go`); `web/console/src/app/rule-order.ts`, `rule-selector.ts`, `rule-regroup-dialog.ts`, `shared-panel.ts`. |
| `plan-connections-browser.md` | `connections.ts` / `connections-model.ts`; `scripts/mock_clash.mjs` acceptance mode. |
| `plan-flow-v2.md`, `plan-flow-anim.md`, `plan-flow-edit.md` | `flow-anim.ts`, `flow-graph.ts`, `flow-layout.ts`, `rule-set-create-dialog.ts`, `group-dialog.ts`, `node-create-dialog.ts`. |
| `plan-group-board.md` | `group-board.ts` / `group-board-model.ts`. |
| `plan-vps-masque.md` | `service/vps*.go` (`vps_http.go`, `vps_client.go`, `vps_version.go`, `vps_inbound.go`, `vps_reality.go` + tests) and `web/console/src/app/vps-pane.ts` / `vps-model.ts`. |
| `plan-subscribe.md` (2026-12-01) | `service/subscribe.go` + `subscribe_test.go`; routes `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/<name>`, public `GET /subscribe/<name>.json` in `service/main.go`'s route table; `sharecfg.go`'s `subscribeShareConfig`; `shared-subscribe-model.ts`; `test/ops/subscribe.mjs`, `subscribe-compose.mjs`. |
| `plan-rule-simulator.md` (2026-12-15) | `service/rules_sim_match.go` + `rules_simulate.go` + `rules_sim_match_test.go`; route `POST /router/rules/simulate`; `web/console/src/app/rule-simulator.ts`. |

## AGENTS.md and the generated wiki

`AGENTS.md` frames `openwiki/` as **optional just-in-time context, not required
startup reading**:

- Do not enumerate, preload or search wikis at task start; use retrieval when the
  user asks, when unfamiliar architecture materially affects the task, or when
  source inspection leaves an uncertainty. Stop once the question is grounded.
- With retrieval tools available, use `openwiki_search` then `openwiki_read` for
  complete sections (and `openwiki_list_workspaces` / `openwiki_list_wikis` when
  workspace membership itself must be discovered). If the retrieval tools are
  unavailable, read `openwiki/quickstart.md` and follow its links.
- **Do not hand-edit generated OpenWiki pages** unless explicitly asked; prefer
  updating source and docs and letting OpenWiki regenerate. Refresh generated
  pages through the repository's documented maintenance process and check its
  configuration and completed runs before relying on automatic updates.

That maintenance process is the `OpenWiki Update` GitHub Actions workflow
(`.github/workflows/openwiki-update.yml`): it runs `openwiki code --update` on a
daily `0 21 * * *` cron (05:00 Beijing) and on `workflow_dispatch`, deletes any
stale `openwiki/.run.json` first (a crashed run otherwise blocks the next one),
and opens a PR on branch `openwiki/update` touching `openwiki/`, `AGENTS.md` and
the workflow file itself. A failing or interrupted run deliberately still opens
the PR with only the pages it managed to complete — which is why the wiki can
lag the source tree (the committed `openwiki/.last-update.json` records an
`interrupted` run) and why `AGENTS.md` says to verify completed runs.

## Docs that have drifted

The prose docs are updated by hand and trail the code in a few specific places;
source and tests win:

- `docs/architecture.md`'s Go module map is **partial**: it omits modules that
  exist in `service/` — `subscribe.go`, `login.go`, `vps*.go`, `version*.go`,
  `ssh_console.go`, `pool.go`, `backends.go`, `geoip.go`, `buckets_dedup.go`,
  `router_dns.go`, `router_apistatus.go`, `router_config_write.go`. The route
  table header comment in `service/main.go` is the most complete endpoint map,
  and `README.md`'s directory listing the most complete file inventory.
- `docs/deploy.md`'s `npm run test:ops` section still describes two bundled pure
  modules and 58/89 assertions; `web/console/test/run-ops-tests.mjs` now bundles
  eleven modules and runs twenty `test/ops/*.mjs` files, and
  `docs/plan-subscribe.md` already cites 479 assertions.
- `HANDOFF.md` is frozen at 2026-11-21: it still says that round's changes were
  uncommitted and predates the subscribe (2026-12-01) and rule-simulator
  (2026-12-15) work entirely. Its durable parts — the repo↔runtime mapping and
  the pending key-rotation decision — are still valid; prefer the wiki and
  `docs/runbook.md` for anything else.
- An earlier wiki revision flagged a `docs/deploy.md §11` citation mismatch
  against the `Dockerfile`/`docker-compose.yml` headers; §11 now exists
  (container deployment), so that citation is valid.

## Which wiki page digests what

| Primary source | Wiki page(s) |
|---|---|
| `docs/runbook.md` §1 (topology, addresses) | [System Overview & Topology](../architecture/overview.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §4.6 (config channel), §4.8 (version mgmt) | [Router Config Apply](../workflows/router-config-apply.md) |
| `docs/runbook.md` §4.7 (login gate) | [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/runbook.md` §5 pitfalls, §8 backups | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` (incl. §11 containers) | [Deployment Operations](../operations/deployment.md) |
| `docs/architecture.md` | [Go Service Module Map](../architecture/service-modules.md), [System Overview](../architecture/overview.md) |
| `docs/plan-rules.md` (two channels, shared pools) | [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md), [Workflow: Router Config Apply](../workflows/router-config-apply.md) |
| `docs/plan-connections-browser.md`, `plan-flow-*.md`, `plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Workflow: Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-vps-masque.md` | [Remote VPS Management](remote-vps.md) |
| `docs/plan-rule-simulator.md` | [Angular Console Architecture](../architecture/console-frontend.md) (rule simulation), [Go Service Module Map](../architecture/service-modules.md) |
| `docs/plan-subscribe.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Go Service Module Map](../architecture/service-modules.md), [Rule Storage (ShareFS)](storage-sharefs.md) |
| `docs/runbook.md` §4.9, `HANDOFF.md` pending items | the concept pages' invariants and [Deployment Operations](../operations/deployment.md) |

## Related pages

- [Quickstart & Task Routing](../quickstart.md) — the entry page this wiki is navigated from, and the `AGENTS.md` fallback when retrieval tools are unavailable
- [System Overview & Topology](../architecture/overview.md) — the system the docs describe
- [Deployment Operations](../operations/deployment.md) — the deploy procedures in executable form
- [Testing & Verification](../testing/verification.md) — what can be proven without the fleet
