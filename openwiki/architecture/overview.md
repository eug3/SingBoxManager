---
type: architecture
title: System Overview & Topology
description: The whole system on one page — the three independently-releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology (admin host 9099/9098, NAS rule buckets, sing-box routers), the read vs write channels, and the repo-to-runtime mapping.
tags: [topology, release-units, write-channels, boundary, overview]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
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

```mermaid
flowchart TD
    BR["browser LAN or virtual net"] --> AD["admin host vault-edit 9099 console and 9098 read-only files"]
    BR -->|direct clash_api 9090| RA["routers sing-box"]
    AD -->|publish compile and write| NAS["NAS rule-set buckets json and srs"]
    AD -->|router apply via SSH| RA
    NAS -->|remote rule-set 60s pull| RA
    PUB["public tunnel CDN read-only"] --> NAS
```

*Topology: two write channels converge on NAS buckets and router configs;
the read channel fans out to routers and the public edge.*

Two write channels, one read channel. The browser talks to both the
admin host (management) and the routers' clash_api (live stats); the
NAS feeds routers automatically.

## The two write channels — deliberately separate

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS **rule buckets** (.json+.srs) | routers pull within ~60 s, **zero downtime**; compile happens in a temp dir before any NAS write, files written pair-wise via temp-name-then-rename | whitelisted page Origin/Referer, or `X-Vault-Key` = VAULT_KEY; bucket name and four rule keys are whitelisted |
| `POST /router/apply` | whole **config.json** via SSH | backup→check→replace→restart→health→rollback, ~1–2 s outage; `expectSha` optimistic lock (409 STALE), unchanged config returns `changed=false` without restart | VAULT_KEY or that router's clash secret |
| `POST /router/config/write` | config.json, **no restart** | backup→check→replace→report; caller decides runtime effect (e.g. selector default + immediate `PUT /proxies`) | same as apply |

A third, narrower write channel exists for "next-restart-only" fields
(selector `default`): restarting sing-box for those is pure downtime.

`/router/*` config changes are orchestrated entirely on the admin host
over SSH with inline scripts (`sh -s`); **no router-side scripts are
pre-installed**. The health check requires *both* a new sing-box pid
and port :9090 listening, so a lingering socket cannot fake success.
The same orchestration backs `/router/check`, `/router/restart`, the
public-entry URL rewrite `POST /public/rules/apply`, and the sing-box
binary deploy `POST /router/versions/deploy`. Binary upgrades run
from the admin host too: a cached official release (glibc, `musl`,
or `glibc` variant) is validated against a live architecture/libc
probe — musl routers (OpenWrt/GL.iNet) reject the glibc default — and
a disk pre-check (HTTP 507 if free space cannot hold binary + ~40%
compressed backup + 8 MB margin), then remotely verified, gzip-
backed-up, atomically renamed, config-checked, restarted and health-
checked with automatic rollback.

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` | `deploy_service.sh` (cross-compile linux/amd64) |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` (+ Monaco under `/static/`) | `deploy_console.sh` |
| `web/index.html` | NAS `WebEdit/index.html` | `deploy_web.sh` |
| bucket json/srs | NAS `WebEdit/rule-set/` — runtime data, not in repo | via console or `scripts/publish.sh` |
| router install | `/opt/sing-box`, `/etc/init.d/sing-box`, `/etc/sing-box/config.json` | `scripts/install_openwrt_singbox.sh` (paths match `/router/*` defaults) |
| VPS sing-box | `/opt/sing-box-masque/`, `/etc/sing-box-masque/` (defaults; per-host layout overridable) | pushed from 99's version cache by `/vps/deploy` + `/vps/version/upgrade` |

A docker-compose alternative builds the whole stack (Go + Angular +
Monaco + sing-box compiler) into one image — unverified in
production; see [Deployment](../operations/deployment.md).

## The boundary invariant

The public entry serves **only** the desensitized homepage + rule-set
+ subscription files + zashboard; `/edit/` must 404 publicly. The
homepage renders built-in bucket cards (name, count, size, time) and
fetches no manifest and no outbound mappings. `scripts/check.sh`
asserts public `/edit/` 404, public `/` 200 and sample `.srs` 200 on
every health run. The console and `/router/*`, `/publish` stay on the
internal :9099 behind a single-password login gate: browser
navigation without a valid session cookie is redirected to `/login`,
API calls get 401, while `/login`, `/logout`, `/health` and `/favicon.ico`
are public and `X-Vault-Key` requests pass through for scripts. The
session cookie `sbm_session` is HttpOnly/SameSite=Lax with a 7-day
lifetime; its HMAC-SHA256 signature covers expiry plus the password
hash, so changing the password (stored in `/etc/vault-edit/login.json`,
0600, `LOGIN_FILE`-overridable, auto-created with a default on first
start) invalidates all sessions. :9098 is a *separate* http.Server
with no login gate — an unauthenticated read-only surface mounting
only `/rule-set/`, `/subscribe/` and `/health`, with `/edit`,
`/router/*` and `/publish` returning 404. Placeholder hostnames
throughout (`console.lan`, `nas.lan`, `router-a.lan`,
`rules.example.com`); the repo contains no secrets.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints and files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what lives on the NAS.
- [Remote VPS Management](../concepts/remote-vps.md) — the fourth runtime surface.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
