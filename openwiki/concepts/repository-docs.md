---
type: Reference
title: Repository Docs and Metadata Map
description: What each primary document in this repository covers and which wiki page digests it — docs/runbook.md (fleet ops manual), docs/deploy.md (from-zero deployment including containers), docs/architecture.md (module map), the docs/plan-*.md design-history notes including plan-subscribe.md, HANDOFF.md (dated session snapshot), AGENTS.md (agent brief) and the OpenWiki CI workflow — plus the placeholder-hostname and code-is-authoritative conventions that govern all of them.
tags: [documentation, reference, runbook, deploy, architecture, planning, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-8037e2358a2c4f9b2c722a11
    resource: repo://AGENTS.md
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-4292855b97e5634df0530120
    resource: repo://docs/plan-flow-anim.md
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
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Repository Docs and Metadata Map

The repository ships its own documentation set under `docs/` plus root
metadata files. The wiki digests them, but they remain the **primary sources**
for operational detail (bucket inventory, historical backups, step-by-step
deployment). Three conventions govern every one of them:

- **Hostnames, IPs and domains are example placeholders.** `README.md`,
  `docs/runbook.md` and `docs/deploy.md` each open with an explicit
  placeholder banner (`console.lan`, `nas.lan`, `router-a.lan`,
  `dash.lan:888`, `rules.example.com`), and real topology/credentials live
  only in internal ops documents that never enter the repo. The placeholder
  convention is newest, not universal: `HANDOFF.md` is fully un-redacted
  (real admin-host and router addresses, the credentials-file UNC path),
  `docs/plan-vps-masque.md` names real VPS hosts, and `docs/deploy.md` §2
  documents env-var **defaults** that contain literal real values
  (`ROUTER_HOSTS`, `SMB_ADDR`, `PUBLIC_BASE`) — and `service/config.go`,
  `service/sharecfg.go` and `scripts/check.sh` carry those same literals in
  code. Treat a literal address found in a doc as a signal to check code
  defaults rather than as fleet truth, and never copy one into new prose.
- **Source and tests are authoritative, plan docs are rationale.**
  `AGENTS.md` states it for the whole repo ("Treat source code and tests as
  authoritative"); `docs/plan-rules.md` is the only doc that states it for
  itself ("design … implementation follows the code"). A `docs/plan-*.md`
  file records why a feature was shaped the way it was — its acceptance
  numbers and file lists are dated, and the code wins.
- **The durable docs lag the newest features.** `docs/runbook.md`,
  `docs/deploy.md` and `docs/architecture.md` still describe the
  2026-11-21 module layout: neither of them mentions the subscription
  endpoints, and GeoIP bucket refresh appears nowhere in `docs/` except as
  the still-open runbook §7 todo "turn `cn.srs` / `geoip-hk.srs` into remote
  rule-sets with periodic updates". For those two features the plan doc and
  the code are the only repo-side sources.

## The documentation set

| Document | Size | What it covers |
|---|---|---|
| `README.md` | 193 lines | Project overview: what the system is (multi-router sing-box split-rule hosting + internal console), the architecture diagram with the endpoint strip (`/edit/`, `/static/`, `/rule-set/*`, `/publish`, `/router/* /vps/* /pool /subscribe/* /ssh/*`), the component table (`service/`, `web/console/`, `web/index.html`, `scripts/`, `Dockerfile`), key placeholder addresses, the quick deploy loop, the security stance (public surface = homepage + rule-set + **subscription files** + zashboard; `:9098` serves no management routes), a troubleshooting table, the directory tree, and the "new routers only point at the same bucket URLs" extension claim. |
| `docs/runbook.md` | 355 lines | **The fleet operations manual** — `HANDOFF.md` tells every successor to read it first. §1 architecture, console layout and the full feature tour; §2 the live bucket inventory in route-evaluation order (`005 rs-node` … `175 rs-gdirect-2`, with per-bucket outbound and rule count) plus the shadow-bucket semantics; §3 the standard edit→publish→verify flow and per-script release steps; §4 router config conventions, 4.5 API service, 4.6 router config apply + SSH credential reuse, 4.7 login gate, 4.8 sing-box version management with musl/disk pitfalls, 4.9 the 2026-11-28 audit behavior changes, 4.10 the TUN private-network exclude panel; §5 the numbered pitfall list (pure-IP rules invisible to domain-only testing, NAS nginx ~1 min file-handle cache, socat `dest_proto` must be `udp4`, procd/OOM silent death, sshpass handshake quirks, …); §6 credential pointers; §7 pending decisions (key rotation, with the actual leak path commit `0853993`, and the GeoIP remote/todo line); §8 rollback naming. |
| `docs/deploy.md` | 393 lines | From-zero deployment and upgrade: §0 role/topology table; §1 prerequisites (`go` ≥ 1.27 — `service/go.mod` pins `go 1.27.4`, node ≥ 24, `sshpass`); §2 one-time admin-host initialization and the full env-var table (verified against `config.go`, `router_ssh.go`, `version.go`, `sharecfg.go`, `login.go`); §3–§5 the three release units; §6 router-side configuration incl. 6.6 storage backend selection (SMB/SFTP/local); §9 rollback matrix; §10 FAQ/pitfalls; §11 container deployment (build args `SINGBOX_VERSION`/`GH_PROXY`/`MONACO_VERSION`, non-root `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` must point into the `vault-data` volume); then the build budget and the `npm run test:ops` runner. |
| `docs/architecture.md` | 276 lines | Code architecture as of the 2026-11-21 refactor: the three independently releasable units, a per-file Go module map, §2.1 the two write channels, 2.3 pure-Go SMB2 storage, 2.4 SQLite backend, 2.6 credential layering, §3 the console file map with the connections/flow/config sub-pages, §3.3 the dedup convergence table, §4 scripts, §5 verification gates. It does **not** list `vps*.go`, `subscribe.go`, `geoip.go` or `pool*.go` — `service/main.go`'s route-table comment is the current endpoint inventory. |
| `docs/plan-rules.md` | 638 lines | The largest design-history note: the two write channels (bucket content via restart-free `POST /publish` vs `config.json` structure via restart-bearing `POST /router/apply`), rule ordering/insertion points, the draggable rule table, the three save outcomes, rule split/merge, tag normalization — and §11 the full shared-edit history (shared node pool, shared rule pool, apply-to-all orchestration, drift checks, drag-conflict rules). Explicitly labelled design rationale whose implementation follows the code. |
| `docs/plan-subscribe.md` | 77 lines | The **subscription composer** spec (went live 2026-12-01, console sub-tab ③): shared-pool nodes → a complete client sing-box config, saved under a sibling NAS directory (`WebEdit/subscribe/`, derived by `subscribeShareConfig`) and pulled anonymously by phone/laptop clients; the `/subscribe/list|save|<name>` endpoint table with the public-read row for `GET/HEAD /subscribe/<name>.json`; name rules and reserved names; the lazy migration out of the rule-set directory; the `validateSubscribeConfig` self-check; and known limits (endpoints are not converted to outbounds, subscriptions are static snapshots, the public URL is protected only by an unguessable name). |
| `docs/plan-vps-masque.md` | 217 lines | The remote-VPS management spec (2026-11-29): the 🛰 tab, one-click masque server deploy using the admin host's version cache, the SQLite `vps` ledger, the client-endpoint → shared-pool flow, the phased plan and risk table (self-signed MITM, password storage, no uninstall on ledger delete); §12 adds the VLESS + REALITY inbound panel and the "give 443 to REALITY" phase with live acceptance records. |
| `docs/plan-connections-browser.md` | 131 lines | The zashboard-style connections browser spec (three tiers, regex search, filters, sorting, grouping, column sets, detail drawer, batch disconnect), implemented and acceptance-tested 2026-11-23, plus an appendix recording what the live routers actually exposed at that time. |
| `docs/plan-flow-v2.md` | 153 lines | Flow-graph v2 and its later iterations: the six columns (PCs by `sourceIP` → router → rule-sets annotated `group[bucket]` → group → node → internet), structure parsed from `config.json` first with live traffic overlaid, plus the bucket-merge rounds that shaped the runbook §2 inventory. |
| `docs/plan-flow-anim.md`, `docs/plan-flow-edit.md` | 168 / 153 lines | Earlier flow-graph rounds. `plan-flow-anim.md` opens by marking its "five columns" body as a v1 record superseded by v2; `plan-flow-edit.md` covers the ③/④ card editing dialogs, the global pending-save bar, and the 2026-11-25 column-header "＋" create dialogs. |
| `docs/plan-group-board.md` | 52 lines | The group board (drag nodes between groups), implemented 2026-11-21, including the two integration refinements (base = current text `workDoc()`, panel outside the edit branch so drags can repeat without revert). |
| `HANDOFF.md` | 53 lines | **Dated session handoff** (2026-11-21 evening): the live-fleet state at that date (rule remote-ization, console rehost, the EasyTier/socat root cause), a repo↔runtime mapping table with real addresses, pending decisions, and an environment cheat sheet. It predates the login gate, version management, shared pool, VPS, subscription and GeoIP features — a snapshot that has aged; prefer the wiki + runbook for durable facts. |
| `AGENTS.md` | 16 lines | The agent brief in an OpenWiki-managed block: this wiki is optional just-in-time context (retrieve only when needed), `openwiki/quickstart.md` is the fallback entry when retrieval tools are unavailable, **source code and tests are authoritative**, and generated pages should be refreshed through the documented maintenance process rather than hand-edited. |
| `.github/workflows/openwiki-update.yml` | 106 lines | The CI job that regenerates this wiki: nightly schedule (`0 21 * * *` UTC) plus manual dispatch, full-history checkout so updates can diff against the last documented commit, pinned `openwiki@0.9.0` with `mermaid`/`jsdom` for diagram validation, stale `openwiki/.run.json` cleanup, 350-minute budget with `OPENWIKI_PAGE_CONCURRENCY=4`, and a `openwiki/update` PR staging only `openwiki/`, `AGENTS.md` and the workflow itself (`CLAUDE.md` only when present — this repo has none). CI tooling, **not** a release unit. |

## Which wiki page digests what

The wiki rewrites these documents into durable, cross-linked pages; use this
table to jump from a primary doc to its wiki treatment (or back).

| Primary source | Wiki page(s) |
|---|---|
| `README.md` (overview, topology, component table) | [System Overview & Topology](../architecture/overview.md), [Quickstart & Task Routing](../quickstart.md) |
| `docs/runbook.md` §1 (topology, console layout, CORS origins) | [System Overview and Topology](../architecture/overview.md) |
| `docs/runbook.md` §2 (bucket inventory, ordering, shadow buckets) | [Rule-Set Bucket Model](rule-set-buckets.md) |
| `docs/runbook.md` §4.6 (config channel), §4.8 (version mgmt) | [Router Config Apply Flow](../workflows/router-config-apply.md), [Deployment & Release Units](../operations/deployment.md) |
| `docs/runbook.md` §4.7 (login gate) | [Auth, Secrets & CORS Model](auth-and-cors.md) |
| `docs/runbook.md` §4.10 (TUN private-network exclude) | [Router Config Apply Flow](../workflows/router-config-apply.md), [Angular Console Architecture](../architecture/console-frontend.md) |
| `docs/runbook.md` §5 pitfalls, §8 backups | [Health Checks & Rollback](../operations/health-checks-and-rollback.md) |
| `docs/deploy.md` (incl. §11 containers) | [Deployment Operations](../operations/deployment.md) |
| `docs/deploy.md` (build budget, `npm run test:ops`) | [Verification & Test Inventory](../testing/verification.md) |
| `docs/architecture.md` | [Go Service Module Map](../architecture/service-modules.md), [Angular Console Architecture](../architecture/console-frontend.md), [System Overview](../architecture/overview.md) |
| `docs/plan-rules.md` (two write channels) | [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md), [Workflow: Router Config Apply](../workflows/router-config-apply.md) |
| `docs/plan-rules.md` §11 (shared node/rule pool) | [Shared Pool & VPS Ledger Single Source](pool-vps-single-source.md), [Remote VPS Management](remote-vps.md) |
| `docs/plan-subscribe.md` | [Subscription Composition Flow](../workflows/subscription-composition.md), [Rule Storage (ShareFS)](storage-sharefs.md) |
| `docs/plan-connections-browser.md`, `plan-flow-*.md`, `plan-group-board.md` | [Angular Console Architecture](../architecture/console-frontend.md), [Workflow: Console Data Flow](../workflows/console-data-flow.md) |
| `docs/plan-vps-masque.md` | [Remote VPS Management](remote-vps.md), [Shared Pool & VPS Ledger Single Source](pool-vps-single-source.md) |
| `HANDOFF.md` pending items | [Deployment Operations](../operations/deployment.md) (key rules), the concept pages' invariants |
| `AGENTS.md`, `.github/workflows/openwiki-update.yml` | this page (docs/maintenance map) |

## Where the docs stop and the code takes over

Two recent subsystems have no durable doc treatment at all, so the wiki page
is the only prose for them and the code is the only authority:

- **GeoIP bucket refresh** — one-click `POST /rule-set/geoip-refresh`
  producing the `rs-cn-ip` / `rs-hk-ip` buckets from pinned official
  `sing-geoip` databases. Nothing in `docs/` describes it; the runbook only
  carries the older todo. See [GeoIP Bucket Refresh](geoip-bucket-refresh.md).
- **Shared pool ↔ VPS ledger single source** — the "managed nodes live only
  in the ledger and are projected into the pool at read time" ownership
  boundary is stated in the `service/pool_vps.go` file header, not in any
  `docs/` file. See
  [Shared Pool & VPS Ledger Single Source](pool-vps-single-source.md).
- **Subscription composition** is documented in
  [docs/plan-subscribe.md](../../docs/plan-subscribe.md), and that file is
  also the source `README.md`'s "相关文档" list points at; its endpoint table
  and the `:9098` public-read route match `service/subscribe.go` and
  `service/files_server.go`. See
  [Subscription Composition Flow](../workflows/subscription-composition.md).

## Keeping the docs and this map in step

`.github/workflows/openwiki-update.yml` regenerates `openwiki/` nightly and
stages `openwiki/`, `AGENTS.md` and itself into an `openwiki/update` pull
request; a failed run still ships the pages completed before the failure so
the next run has a baseline. `AGENTS.md` asks that generated pages not be
hand-edited: change the docs or code and let the workflow regenerate.
Consequently, when a `docs/` file is added, renamed or rewritten, this page's
two tables are the place that drift becomes visible — the `docs/` set is
small enough (11 files) that a doc added without a row here is a review miss,
not an accident.

## Related pages

- [Quickstart & Task Routing](../quickstart.md) — the entry page this wiki is navigated from
- [System Overview and Topology](../architecture/overview.md) — the system the docs describe
- [Deployment Operations](../operations/deployment.md) — the deploy procedures in executable form
- [Verification & Test Inventory](../testing/verification.md) — what can be proven without the fleet
