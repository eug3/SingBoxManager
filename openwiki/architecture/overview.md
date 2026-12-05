---
type: architecture
title: System Overview & Topology
description: The whole system on one page — the three independently-releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology (admin host 9099/9098, NAS rule buckets, sing-box routers, managed VPS), the read vs write channels, and the repo-to-runtime mapping.
tags: [topology, release-units, write-channels, boundary, overview]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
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
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-0e9061c0550ceeed2cb5e23b
    resource: repo://web/index.html
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# System Overview & Topology

This is a multi-router **sing-box** rule-distribution system. All domain/IP
sharding rules are hosted as ~23 remote rule-set buckets on a NAS; routers pull
them every ~60 s with **zero restart**. Editing, publishing, node switching and
traffic/connection/log monitoring are centralized in an internal **admin host**
console, while the public internet sees only a read-only page. The admin host is
the only machine that both has the `sing-box` compiler and can write the NAS, so
it owns every write path. (Details per unit live in
[console-frontend](console-frontend.md) and
[service-modules](service-modules.md).)

## The three independently-releasable units

| Unit | Location | Release script | Restart impact |
|---|---|---|---|
| Go service `vault-edit` | admin host `/usr/local/bin/vault-edit` (systemd) | `deploy_service.sh` | service restart (ms; routers untouched) |
| Angular console | admin host `/usr/local/share/vault-edit/edit/` | `deploy_console.sh` | none (static whole-directory replace) |
| Public homepage | NAS `WebEdit/index.html` | `deploy_web.sh` | none (NAS nginx ~1 min cache) |

Routers are **configuration, not a build artifact** — a new router joins by
pointing at the same bucket URLs. A `Dockerfile` + `docker-compose.yml` build the
same three units (Angular + Monaco + Go + a pinned musl `sing-box` compiler) into
one Alpine image as a **container alternative** to the bare-metal scripts; it is
explicitly not production-verified (see
[Deployment](../operations/deployment.md)).

```mermaid
flowchart TD
    BR["browser on LAN or virtual net"]
    BR -->|"management on 9099"| AD["admin host vault-edit 9099 console plus publish plus router"]
    BR -->|"direct clash_api 9090"| RA["routers sing-box"]
    AD -->|"1 publish compile then write"| NAS["NAS rule-set buckets json and srs"]
    AD -->|"2 router apply over SSH"| RA
    NAS -->|"3 remote rule-set 60s pull"| RA
    AD -->|"4 versions deploy over SSH"| RA
    PUB["public tunnel or CDN read-only"] --> NAS
    AD -->|"5 vps deploy over SSH"| VPS["managed VPS sing-box masque"]
```

*The runtime topology and the five data/control paths: the browser reaches both
the admin host (management) and the routers' clash_api (live stats); the NAS feeds
routers automatically; the admin host also pushes config/binary changes to routers
and VPS over SSH.*

## Read vs write channels

Two flows dominate: a **read channel** where the NAS feeds routers and the public
automatically, and **write channels** that all originate at the admin host.

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS **rule buckets** (.json+.srs) | routers pull within ~60 s, **zero downtime** | VAULT_KEY, or same-origin console page |
| `POST /router/apply` | whole **config.json** via SSH | backup→check→replace→restart→health→rollback, ~1–2 s outage | VAULT_KEY or that router's clash secret |
| `POST /router/config/write` | config.json, **no restart** | backup→check→replace→report WRITTEN; caller decides runtime effect | same as apply |
| `POST /router/versions/deploy` | router **sing-box binary** via SSH | verify→gzip-backup→replace→check→restart→health→rollback, ~1–3 s outage | VAULT_KEY or that router's clash secret |

`/router/config/write` is the narrow "next-boot-only" channel: fields such as a
selector's `default` take effect only on the next start, so the console writes the
file without restarting and then, if it wants an immediate switch, calls the
router's clash API `PUT /proxies` itself — restarting sing-box for such a field
would be pure downtime.

## Auth and the boundary invariant

The public entry serves **only** the desensitized homepage, rule-set bucket files
and zashboard; the console directory was removed from the public share, so public
`/edit/` must return 404. `scripts/check.sh` asserts this on every health run:
public `/edit/` → 404, public `/` → 200, and each sample bucket `.srs` → 200. The
homepage renders only built-in bucket cards (name, count, size, time) and never
fetches a manifest, so no outbound/node mappings leak.

Everything else stays on the internal `:9099`, which is wrapped by a
single-password login gate (see
[Auth, Secrets & CORS](../concepts/auth-and-cors.md)). The gate lets through
`/login`, `/logout`, `/health`, favicon, and any request carrying a correct
`X-Vault-Key` — so publish scripts and `check.sh` keep working headless. A
**second read-only listener on `:9098`** (`FILES_LISTEN`) mounts only
`/rule-set/*`, `/subscribe/*` and `/health` and 404s everything else; it has no
login gate and exists solely so bucket files can be exposed (via reverse proxy)
without exposing the console. Placeholder hostnames throughout
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`); the repo holds no
secrets — `VAULT_KEY` is injected via env and lands only in the admin host's
`0600` `/etc/vault-edit.env`.

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` (0600), keeping a `vault-edit.bak-<ts>` | `deploy_service.sh` (cross-compile linux/amd64) |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` via whole-directory replace (`edit.bak-<ts>`) + Monaco under `/usr/local/share/vault-edit/static/monaco/vs` | `deploy_console.sh` (no restart) |
| `web/index.html` | NAS `WebEdit/index.html` | `deploy_web.sh` |
| `web/edit/index.html` | retired, deployed nowhere (rollback reference only) | — |
| bucket .json/.srs | NAS `WebEdit/rule-set/` — runtime data, in no repo | console or `scripts/publish.sh` |
| router install | `/opt/sing-box`, `/etc/init.d/sing-box`, `/etc/sing-box/config.json` (defaults, env-overridable) | `scripts/install_openwrt_singbox.sh` |
| VPS sing-box | `/opt/sing-box-masque/`, `/etc/sing-box-masque/` (defaults; per-host layout overridable) | pushed from the admin host's version cache by `/vps/deploy` + `/vps/version/upgrade` |

The container image places the same pieces at the same paths (`/usr/local/bin`,
`/usr/local/share/vault-edit/edit`, `.../static/monaco/vs`) with a data volume for
`/var/lib/vault-edit`, so the runtime contract is identical either way.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints and files.
- [Console Frontend](console-frontend.md) — the Angular console in depth.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers and login gate.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what lives on the NAS.
- [Storage & ShareFS](../concepts/storage-sharefs.md) — the SMB/SFTP/local storage abstraction.
- [Remote VPS Management](../concepts/remote-vps.md) — the fourth runtime surface.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
