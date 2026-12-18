---
type: architecture
title: System Overview & Topology
description: Whole-system topology — the three independently releasable units (Go vault-edit, Angular console, public NAS homepage), the admin host's :9099 management and :9098 read-only listeners, NAS rule-set and subscribe buckets, the browser-direct vs NAS-pull read channels and the SSH write channels, the public subscription exception to the login gate, and the repo-to-runtime mapping.
tags: [topology, release-units, write-channels, read-channels, boundary, single-source, overview]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-9cd3e2193960dabaa46e9f59
    resource: repo://scripts/deploy_web.sh
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-fb9d4ad04e455743f1d9290e
    resource: repo://service/router_apistatus.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-0e9061c0550ceeed2cb5e23b
    resource: repo://web/index.html
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# System Overview & Topology

Three independently-releasable units (see
[console-frontend](console-frontend.md) and
[service-modules](service-modules.md) for each in depth):

| Unit | Location | Release script | Restart impact |
|---|---|---|---|
| Go service `vault-edit` | admin host `/usr/local/bin/vault-edit` (systemd) | `deploy_service.sh` | service restart (ms, routers untouched) |
| Angular console | admin host `/usr/local/share/vault-edit/edit/` | `deploy_console.sh` | none (static replace) |
| Public homepage | NAS `WebEdit/index.html` | `deploy_web.sh` | none (NAS nginx ~1 min cache) |

Routers and VPS machines are **configuration targets, never build artifacts**:
they receive configs and binaries pushed from the admin host, so they are
not part of any release unit.

```mermaid
flowchart TD
    BR["browser LAN or virtual net"] -->|"console login and management"| AD["admin host vault-edit 9099"]
    BR -->|"direct clash_api 9090"| RA["routers sing-box"]
    AD -->|"publish compile and write"| NAS["NAS rule-set buckets json and srs"]
    AD -->|"router apply via SSH"| RA
    NAS -->|"remote rule-set 60s pull"| RA
    PUB["public tunnel CDN read-only"] -->|"9098 or NAS nginx"| NAS
    CLI["client apps and subscriber routers"] -->|"subscribe json public read"| NAS
```

*Two admin-host write paths, two read paths, and one public read-only entry:
the browser reaches management through the admin host and live stats
directly from routers, while routers and public clients read files from the
NAS.*

## The two write channels — deliberately separate

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS **rule buckets** (.json+.srs) | routers pull within ~60 s, **zero downtime** | `X-Vault-Key` = `VAULT_KEY`, or same-origin console page |
| `POST /router/apply` | whole **config.json** via SSH | backup→check→replace→restart→health→rollback, ~1–2 s outage | `VAULT_KEY` or that router's clash secret |
| `POST /router/config/write` | config.json, **no restart** | backup→check→replace→report; caller decides runtime effect (e.g. selector default + immediate `PUT /proxies`) | same as apply |

A fourth, narrower write path exists for "next-restart-only" fields
(selector `default`): restarting sing-box for those is pure downtime, so
`POST /router/config/write` stages the change without a restart. The
`POST /public/rules/apply` and `POST /router/versions/deploy` paths reuse the
same SSH orchestration for, respectively, URL rewrites and binary upgrades.

`POST /publish` compiles the `.srs` with the admin host's local `sing-box`
into a temp directory and only then writes `<bucket>.json` and
`<bucket>.srs` as a pair through the ShareFS temp-name-then-rename contract.
A compilation failure therefore leaves no partial bucket on the NAS. It
accepts only pure rule buckets (`domain`, `domain_suffix`, `domain_keyword`,
`ip_cidr`) under the bucket whitelist `^(rs-[a-z0-9-]+|bard-domains)$`;
full `config.json` structure is edited through the `/router/*` channel.

`/router/*` accepts either the admin host's `VAULT_KEY` or any secret the
target router's `clash_api` accepts — `routerKeyValid` probes
`http://<host>:9090/version` with the presented key as a Bearer token and
passes on HTTP 200. Clash secrets are **not** accepted on `/publish`. The
router config channel exists at all because sing-box has no reload or
config-write API, so a config change means file replacement plus restart;
all orchestration runs on the admin host over SSH and the router needs no
pre-installed scripts. See
[Auth, Secrets & CORS](../concepts/auth-and-cors.md) and
[Router Config Apply Flow](../workflows/router-config-apply.md).

## Manage many nodes from one source

The admin host is the single control point for several managed-node
families, all orchestrated from the same place and never from the nodes
themselves:

- **Routers** are added by pointing them at the same remote rule-set URLs;
  no repo change is needed. Config changes and sing-box binary upgrades are
  pushed from the admin host (versions cached there; musl routers reject
  the glibc default package, and a disk pre-check returns HTTP 507 when
  free space cannot hold the binary plus its compressed backup).
- **Remote VPS machines** share the SSH orchestration idiom: the admin host
  holds credentials and cached binaries, the VPS needs no pre-installed
  scripts, and a deployed masque-client endpoint is auto-written into the
  shared pool so routers can reference it. See
  [Remote VPS Management](../concepts/remote-vps.md).

The practical single-source boundary is: **edit and publish once on the
admin host, then let many nodes converge** — rules via the ~60 s NAS pull,
configs and binaries via admin-host SSH. The shared node/rule pool and VPS
ledger are persisted server-side in SQLite, not in browser-local state that
would fork the source of truth.

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` | `deploy_service.sh` (cross-compile linux/amd64) |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` (+ Monaco under `/static/`) | `deploy_console.sh` |
| `web/index.html` | NAS `WebEdit/index.html` | `deploy_web.sh` |
| bucket json/srs | NAS `WebEdit/rule-set/` — runtime data, not in repo | via console or `scripts/publish.sh` |
| `subscribe/*.json` | NAS `WebEdit/subscribe/` — runtime client configs, not in repo | via console `/subscribe/save` |
| router install | `/opt/sing-box`, `/etc/init.d/sing-box`, `/etc/sing-box/config.json` | `scripts/install_openwrt_singbox.sh` (paths match `/router/*` defaults) |
| VPS sing-box | `/opt/sing-box-masque/`, `/etc/sing-box-masque/` (defaults; per-host layout overridable) | pushed from 99's version cache by `/vps/deploy` + `/vps/version/upgrade` |

A docker-compose alternative builds the whole stack (Go + Angular +
Monaco + sing-box compiler) into one image — unverified in production;
see [Deployment](../operations/deployment.md).

## The boundary invariant and the public-read exception

The public entry serves **only** the desensitized homepage + rule-set
+ subscribe files + zashboard; `/edit/` must 404 publicly. `scripts/check.sh`
asserts public `/edit/` 404, public `/` 200 and sample `.srs` 200 on every
health run, and the homepage renders built-in bucket cards (name, count,
size, time) without fetching a manifest or exposing outbound mappings.

The management console, `/router/*` and `/publish` stay on the internal
:9099 listener (`LISTEN`) behind the single-password login gate — browser
sessions for people, `X-Vault-Key` for scripts. A correct `X-Vault-Key`
bypasses the gate so publish scripts and check.sh keep working.

Two deliberate read-only exceptions punch through that gate:

- **`GET|HEAD /subscribe/<name>.json` on :9099** is the one path the
  `subscribePublicGate` wrapper lets through unauthenticated — client apps
  need to fetch subscription files anonymously. Every other path on :9099
  goes through `loginGate`.
- **The :9098 listener (`FILES_LISTEN`)** is a separate, ungated
  `http.Server` whose mux mounts only `/rule-set/*`, `/subscribe/*.json`
  and `/health`; every other path returns 404, so `/edit`, `/router/*` and
  `/publish` are never reachable there. An external reverse proxy can
  expose 9098 while 9099 stays internal-only.

All hostnames throughout are placeholders (`console.lan`, `nas.lan`,
`router-a.lan`, `rules.example.com`); the repo contains no secrets.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints and files.
- [Angular Console Architecture](console-frontend.md) — the console release unit.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers.
- [Remote VPS Management](../concepts/remote-vps.md) — the managed-node surface.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
