---
type: architecture
title: System Overview & Topology
description: The whole system on one page — the three independently-releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology (admin host 9099/9098, NAS rule buckets, sing-box routers), the read vs write channels, and the repo-to-runtime mapping.
tags: [topology, release-units, write-channels, boundary, overview]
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

*Two write channels, one read channel. The browser talks to both the
admin host (management) and the routers' clash_api (live stats); the
NAS feeds routers automatically.*

## The two write channels — deliberately separate

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS **rule buckets** (.json+.srs) | routers pull within ~60 s, **zero downtime** | VAULT_KEY only (or same-origin page) |
| `POST /router/apply` | whole **config.json** via SSH | backup→check→replace→restart→health→rollback, ~1–2 s outage | VAULT_KEY or that router's clash secret |
| `POST /router/config/write` | config.json, **no restart** | backup→check→replace→report; caller decides runtime effect (e.g. selector default + immediate `PUT /proxies`) | same as apply |

A third, narrower write channel exists for "next-restart-only" fields
(selector `default`): restarting sing-box for those is pure downtime.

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
+ zashboard; `/edit/` must 404 publicly. The console and `/router/*`,
`/publish` stay on the internal :9099 behind the single-password
login gate (cookies for browsers, `X-Vault-Key` for scripts); :9098
exists solely so bucket files can be exposed without exposing the
console. Placeholder hostnames throughout (`console.lan`, `nas.lan`,
`router-a.lan`, `rules.example.com`); the repo contains no secrets.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints and files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what lives on the NAS.
- [Remote VPS Management](../concepts/remote-vps.md) — the fourth runtime surface.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
