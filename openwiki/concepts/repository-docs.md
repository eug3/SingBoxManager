---
type: Reference
title: Repository Documentation Map
description: Inventory of the in-repo documentation set (README, docs/runbook, docs/deploy, docs/architecture, the docs/plan-*.md design notes, HANDOFF.md, AGENTS.md), the trust order to apply when a document disagrees with the code, the concrete places where each document has drifted, and a table mapping every primary source to the wiki page that digests it.
tags: [documentation, reference, runbook, deploy, architecture, design-notes, handoff, staleness]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-cb4536838891e8399c77c0b3
    resource: repo://docs/plan-connections-browser.md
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
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-0cc8640d99f36113ad9bdd03
    resource: repo://web/console/test/run-ops-tests.mjs
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Repository Documentation Map

This repository ships its own documentation set: `README.md` at the root, three
long-lived documents under `docs/` (`runbook.md`, `deploy.md`, `architecture.md`),
nine design notes (`docs/plan-*.md`), a dated session handoff (`HANDOFF.md`), and
an agent brief (`AGENTS.md`). The wiki digests them into cross-linked pages, but
for operational detail (bucket inventory, backup names, step-by-step deployment)
they remain the primary sources — and the wiki pages link back to them.

## Trust order

Read the documents in this order of authority:

1. **Source and tests** — `service/` and `web/console/` plus their tests. The
   plan documents say this outright ("本文是设计口径，实现以代码为准"), and
   `AGENTS.md` instructs agents to treat source and tests as authoritative and a
   brief's unknowns as verification gaps rather than requirements.
2. **`docs/runbook.md` / `docs/deploy.md`** — accurate where they cover, but both
   are snapshots: the runbook's coverage effectively stops around 2026-11-28.
3. **`docs/architecture.md`** — a 2026-11-21 snapshot whose module maps predate
   most of the current service and console code.
4. **`docs/plan-*.md`** — design rationale and history, explicitly subordinate to
   the code; several are fully implemented, two are superseded rounds.
5. **`HANDOFF.md`** — a dated (2026-11-21 evening) session snapshot. Useful for
   the state of the fleet on that date and for the open decisions it lists; not a
   description of the current tree.

## The documentation set

| Document | Weight | What it covers | Status |
|---|---|---|---|
| `README.md` | ~20 kB | Front door: what the system is, the ASCII architecture diagram, the component table, the "write channel is unique" rationale, multi-router extension, quick deploy (bare metal + `docker compose`), the daily-operations feature tour (rule editor, rule-hit simulator, nodes/groups, overview/connections/flow/logs, config tab, DNS takeover, shared pools, remote VPS, version management, extra backends), the security posture, a troubleshooting table, and the directory tree. | The most current prose overview in the repo; omissions and one auth imprecision noted below. |
| `docs/runbook.md` | 355 lines | **The fleet operations manual** — the doc `HANDOFF.md` tells every successor to read first. §1 architecture, console layout and feature tour; §2 the live bucket inventory in route-evaluation order (23 buckets, `005 rs-node` … `175 rs-gdirect-2`, per-bucket outbound and rule count) plus the shadow-bucket ordering model; §3 the standard edit→publish→verify flow and per-script release steps; §4 per-feature notes (4.5 gRPC api service on `:9092`, 4.6 router config channel, 4.7 login gate, 4.8 sing-box version management with the musl/libc pitfalls, 4.9 the 2026-11-28 audit behavior changes, 4.10 TUN private-network exclude panel); §5 the numbered pitfall list (pure-IP rules invisible to domain-only testing, NAS nginx ~1 min handle cache, socat `dest_proto` must be `udp4`, procd/OOM silent death, `sshpass` handshake quirks, macOS bash 3.2 + UTF-8 in `deploy_console.sh`, …); §6 credential pointers; §7 pending decisions (key rotation with the actual leak path, commit `0853993`); §8 rollback naming. | Authoritative for fleet ops, but ends around 2026-11-28: no shared pools, DNS takeover, subscriptions, VPS ledger, or rule simulator. |
| `docs/deploy.md` | 393 lines | From-zero deployment and upgrade: §0 role/topology table; §1 prerequisites (`go` ≥ 1.27 per `service/go.mod` 1.27.4, node ≥ 24, `sshpass`); §2 one-time admin-host initialization and the full env-var table (listeners, login, storage, DB, router paths, sing-box mirrors/cache); §3/§4/§5 the three release units; §6 router-side configuration (remote rule-set URLs, CORS origins, api service, config channel, §6.6 storage mode selection); §7 verification; §8 upgrade matrix; §9 rollback matrix; §10 FAQ; §11 container deployment (compose build args `SINGBOX_VERSION`/`GH_PROXY`/`MONACO_VERSION`, Alpine/musl sing-box, `vault-data` volume, and the non-root caveat that `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` must be pointed into the volume). Also documents the console pure-function runner (`npm run test:ops`). | Accurate on the deploy pipeline and containers; §6.5 and the ops-test counts have drifted (below). |
| `docs/architecture.md` | 278 lines | Code architecture after the 2026-11-21 refactor: the three independently releasable units, the Go module map, the two write channels, why config orchestration lives server-side, the `ShareFS` storage abstraction, the SQLite tables, the public-rule rewrite channel, credential layering, the Angular console's module/service/pure-function breakdown, the connections browser, the flow view, the config-tab state flow, the dedup table from that refactor, the script table, and the verification bar. | Stale: it never mentions the login gate, VPS management, subscriptions, version management, DNS takeover, or the bucket search/dedup/GeoIP modules (all added after that date). |
| `docs/plan-rules.md` | 638 lines | Design rationale for the **two write channels** — bucket content via restart-free `POST /publish` vs `config.json` structure via restart-bearing `POST /router/apply` — including the user-confirmed semantics both channels implement. | Implemented; still the best explanation of why the channels are split. |
| `docs/plan-connections-browser.md` | 131 lines | The zashboard-style connections browser spec (active/closed/all tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect) plus an explicit "not doing" list. | Implemented 2026-11-23. |
| `docs/plan-flow-v2.md` | 153 lines | Flow-graph v2 spec: six columns (PCs by `sourceIP` → router → rule-sets annotated `group[bucket]` → group → node → internet), structure parsed from `config.json` first with live traffic overlaid. | Implemented; current flow-view contract. |
| `docs/plan-flow-anim.md`, `docs/plan-flow-edit.md` | 168 / 153 lines | Earlier flow-graph rounds: v1's five-column animated graph, and the click-to-edit interaction (rule-set / group dialogs + the global pending-changes bar). | History. `plan-flow-anim.md` itself carries a header saying v2 replaced the five columns. |
| `docs/plan-group-board.md` | 52 lines | The group board (drag nodes between groups), including the two integration refinements: base = current text `workDoc()`, panel outside the edit branch so drags can repeat without revert. | Implemented 2026-11-21. |
| `docs/plan-vps-masque.md` | 217 lines | Remote-VPS management spec (2026-11-29): the 🛰 tab, one-click masque server deploy from the admin host's version cache, the SQLite `vps` ledger, the client-endpoint → shared-pool flow, and the risk table (self-signed MITM, password storage, no uninstall on ledger delete). | Implemented across `vps*.go` + `vps-pane.ts`; §1 still tabulates the hand-built fleet with real IPs. |
| `docs/plan-subscribe.md` | 77 lines | Subscription composition (2026-12-01): shared pool → full client config, the sibling `subscribe/` directory under the share root, name rules, the public `/subscribe/<name>.json` exemption from the login gate, the pure-function generation rules, and known limits (no endpoints, static snapshots, guessable-name risk). | Implemented in `subscribe.go` + `shared-subscribe-model.ts`. |
| `docs/plan-rule-simulator.md` | 65 lines | Rule-hit simulator (2026-12-15): real DNS resolution via `nslookup` on the router, per-IP TUN exclusion (three-state), joint domain+IP evaluation of `route.rules`, multi-IP split aggregation, three-valued logic for unmodeled connection conditions, and the list of unmodeled conditions (ports, protocol, source, inbound). | Implemented in `rules_sim_match.go` + `rules_simulate.go` + `rule-simulator.ts`; the most detailed statement of simulator semantics. |
| `HANDOFF.md` | 53 lines | Dated session handoff (2026-11-21 evening): the live-fleet state at that date (rule remote-ization, console rehost, EasyTier incident root cause), the repo↔runtime mapping, pending decisions, and an environment cheat sheet. | Snapshot — the fleet and the tree have both moved on. |
| `AGENTS.md` | 16 lines | Agent brief inside an `OPENWIKI:START/END` block: the wiki is optional just-in-time context, retrieval first, `openwiki/quickstart.md` as the fallback when retrieval tools are unavailable, source and tests authoritative, and do not hand-edit generated pages. | Machine-managed: the OpenWiki workflow stages `AGENTS.md` alongside `openwiki/`. |

## Where the docs have drifted from the code

Check these before quoting a document as fact; the corresponding wiki page is the
maintained statement.

- **`docs/architecture.md` module maps.** Its Go list names 19 of the 41 non-test
  files now in `service/`; missing are `login.go`, `subscribe.go`,
  `version.go`/`version_cache.go`, `vps*.go`, `ssh_console.go`,
  `buckets_dedup.go`, `geoip.go`, `backends.go`, `pool*.go`,
  `router_apistatus.go`, `router_config_write.go`, `router_dns.go` and
  `client_icons.go`. Its Angular listing similarly predates the subscription,
  VPS, version, rule-simulator, SSH-console and TUN-panel modules. Use
  [Go Service Module Map](../architecture/service-modules.md) and
  [Angular Console Architecture](../architecture/console-frontend.md) instead.
- **Where router SSH credentials live.** `architecture.md` §2.6, `runbook.md`
  §4.6 (the "两套凭据要分清" bullet) and `deploy.md` §6.5 all say
  `/etc/vault-edit/routers.json`. The code keeps them in the SQLite `routers`
  table; `routers.json` is only a first-boot migration source — which the same
  runbook section and `deploy.md` §2's env table state correctly. So the
  hand-written `routers.json` recipe in `deploy.md` §6.5 is legacy.
- **`/publish` authorization.** `README.md`'s security section, `architecture.md`
  §2.1 and `runbook.md` §4.6 describe `/publish` as accepting only
  `X-Vault-Key`. `publish.go` also accepts a same-origin console call (Origin or
  Referer in the console whitelist) because the page is already behind the login
  gate; script callers still need the key. See
  [Auth, Secrets & CORS Model](auth-and-cors.md).
- **Test counts.** `deploy.md`'s `npm run test:ops` section still says 58
  assertions (89 with router fixtures) and `runbook.md` §4.9 records the
  audit-day bar of 27 Go cases / 183 assertions. The ops runner now bundles 11
  pure modules and executes 20 case files. The maintained inventory is
  [Testing & Verification](../testing/verification.md).
- **`HANDOFF.md`'s repo↔runtime table.** It says `web/edit/index.html` is
  deployed to the admin host by `scripts/deploy_service.sh`. That single-file
  console is retired, and `deploy_service.sh` no longer uploads any page
  (`runbook.md` §3 says so explicitly); pages ship with `deploy_console.sh`.
- **"Placeholders only" is a convention, not a guarantee.** `README.md`,
  `runbook.md` and `deploy.md` each declare that hostnames, IPs and domains are
  example placeholders, yet `HANDOFF.md`, `deploy.md`'s env defaults
  (`SMB_ADDR`, `ROUTER_HOSTS`, `PUBLIC_BASE`), `plan-vps-masque.md` §1's server
  table and `runbook.md` §4.7's sample `login.json` all carry concrete
  addresses, the real public domain, or the default login password (which
  matches `loginDefaultPW` in `login.go`). Do not treat a document as sanitized
  just because it carries the placeholder header.
- **Coverage gaps, not errors.** The runbook predates shared pools, DNS
  takeover, subscriptions, the VPS ledger and the rule simulator; the README
  omits bucket search/duplicate detection, the GeoIP refresh endpoint and the
  flow-view client icons. For those, the plan notes, the code and this wiki are
  the only prose.

## Which wiki page digests what

| Primary source | Wiki page(s) |
|---|---|
| `docs/runbook.md` §1 (topology, addresses) | [System Overview & Topology](../architecture/overview.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering, shadow buckets) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §4.6 (config channel) | [Router Config Apply Flow](../workflows/router-config-apply.md) |
| `docs/runbook.md` §4.7 (login gate), §6 (credential pointers) | [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/runbook.md` §4.8 (version mgmt), §4.10 (TUN exclude) | [Angular Console Architecture](../architecture/console-frontend.md), [Router Config Apply Flow](../workflows/router-config-apply.md) |
| `docs/runbook.md` §5 pitfalls, §8 rollback naming | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/runbook.md` §4.9 (audit behavior changes) | [Testing & Verification](../testing/verification.md), [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` (deploy, upgrade, rollback, containers) | [Deployment & Release Units](../operations/deployment.md) |
| `docs/deploy.md` §6.6 (storage modes) | [Rule Storage (ShareFS)](storage-sharefs.md), [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) |
| `docs/architecture.md` | [Go Service Module Map](../architecture/service-modules.md), [Angular Console Architecture](../architecture/console-frontend.md), [System Overview & Topology](../architecture/overview.md) |
| `docs/plan-rules.md` (two channels) | [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md), [Router Config Apply Flow](../workflows/router-config-apply.md) |
| `docs/plan-connections-browser.md`, `plan-flow-v2.md`, `plan-flow-anim.md`, `plan-flow-edit.md`, `plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-rule-simulator.md` | [Go Service Module Map](../architecture/service-modules.md), [Angular Console Architecture](../architecture/console-frontend.md) |
| `docs/plan-subscribe.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Go Service Module Map](../architecture/service-modules.md) |
| `docs/plan-vps-masque.md` | [Remote VPS Management](remote-vps.md) |
| `HANDOFF.md` pending items | [Deployment & Release Units](../operations/deployment.md), the concept pages' invariants |
| `AGENTS.md` | [Quickstart & Task Routing](../quickstart.md) |

An earlier wiki version flagged a `docs/deploy.md` §11 citation mismatch against
the `Dockerfile`/`docker-compose.yml` headers; that section now exists (container
deployment) and matches both files, so the citation is valid.

## Refreshing this wiki

`AGENTS.md` tells agents to use the repository's documented maintenance process
rather than editing generated pages. That process is
`.github/workflows/openwiki-update.yml`: it runs nightly (21:00 UTC / 05:00
Beijing) and on `workflow_dispatch`, deletes a leftover `openwiki/.run.json` from
any crashed run, runs `openwiki code --update --print`, and opens a pull request
on branch `openwiki/update` that stages only `openwiki/`, `AGENTS.md` and the
workflow file itself — which is why `AGENTS.md` should not be hand-edited outside
that run. A failed run still opens a PR carrying whatever pages completed.

## Related pages

- [Quickstart & Task Routing](../quickstart.md) — the entry page this wiki is navigated from
- [System Overview & Topology](../architecture/overview.md) — the system the docs describe
- [Deployment & Release Units](../operations/deployment.md) — the deploy procedures in executable form
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the pitfalls and rollback names from the runbook
- [Testing & Verification](../testing/verification.md) — what can be proven without the fleet
