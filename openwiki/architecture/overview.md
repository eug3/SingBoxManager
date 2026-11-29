---
type: architecture
title: System Overview & Topology
description: The whole system on one page — the three independently-releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology (admin host :9099/:9098, NAS rule buckets, sing-box routers), the read vs write channels, and the repo-file ↔ runtime-location mapping.
tags: [topology, overview, release-units, write-channels, boundary]
---

# System Overview & Topology

SingBoxManager manages multiple sing-box routers: all domain/IP split
rules live as remote rule-set buckets on a NAS; routers pull them every
60 s (zero restart); editing, publishing, node switching, and traffic/
connection/log monitoring concentrate in a console on one admin host;
the public internet sees only a desensitized read-only homepage.

```mermaid
flowchart TD
    BR["browser console page"] -->|clash_api REST and WS direct 9090| RA["router A sing-box"]
    BR --> RB["router B sing-box"]
    BR -->|"/publish /router/* /rule-set/* :9099"| VE["admin host vault-edit Go"]
    BR -->|public read-only homepage| NAS["NAS rule buckets index.html srs"]
    VE -->|"SMB2 445 or sftp or local"| NAS
    VE -->|"SSH orchestration apply check restart"| RA
    VE --> RB
    NAS -->|"remote rule-set 60s pull"| RA
    NAS --> RB
    VE -->|"sing-box rule-set compile"| SB["local sing-box binary"]
```

*Browser → admin host (console :9099 + read-only files :9098) → NAS
buckets → routers; the browser bypasses the admin host for live clash_api
telemetry, which is why router-side CORS must whitelist the page origins.*

## Three independently-releasable units

| Unit | Runtime location | Deploy | Restart impact |
|---|---|---|---|
| Go service `vault-edit` | admin host `/usr/local/bin/vault-edit` (systemd) | `scripts/deploy_service.sh` | systemd restart, milliseconds, routers unaffected |
| Angular console | admin host `/usr/local/share/vault-edit/edit/` | `scripts/deploy_console.sh` | none — pure static replace |
| Public homepage | NAS `WebEdit/index.html` | `scripts/deploy_web.sh` | none (NAS nginx ~1 min cache) |

## Two write channels, never mixed

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | **rule buckets** (.json+.srs) on NAS | routers pull ≤60 s — **zero outage** | `VAULT_KEY` (or same-origin page) |
| `POST /router/apply` | a router's **whole config.json** via SSH | backup→check→replace→restart→health→rollback, ~1–2 s outage | `VAULT_KEY` **or** that router's clash secret |

The split exists because rule content (frequent, safe) and config
structure (rare, risky) need different blast radii — see
[Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) and
[Router Config Apply Flow](../workflows/router-config-apply.md).

## Boundary invariant

The public entry serves only the desensitized homepage, `rule-set/*`, and
zashboard; **`/edit/` must 404 publicly**. Internal: console+API :9099
(behind the login gate), read-only files :9098 (`/rule-set/*` + `/health`
only) so "files outside, console inside" can be reverse-proxied
separately.

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go, single package) | `/usr/local/bin/vault-edit` | deploy_service.sh |
| `web/console/` (Angular 22) | `/usr/local/share/vault-edit/edit/` | deploy_console.sh |
| `web/index.html` | NAS `WebEdit/index.html` | deploy_web.sh |
| bucket json/srs | NAS (runtime data, **not in repo**) | console publish / publish.sh |

Router side (no repo artifacts): sing-box at `/opt/sing-box`,
config at `/etc/sing-box/config.json`, init at `/etc/init.d/sing-box` —
installed by `scripts/install_openwrt_singbox.sh` with exactly these
paths so `/router/*` can manage it.

## Repo-wide invariant

This repo contains no secrets and uses placeholder hostnames
(`console.lan`, `nas.lan`, `router-a.lan`, `rules.example.com`); real
topology and credentials live only in internal ops files (NAS credentials
dir), never in commits.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — the route table behind :9099.
- [Angular Console Architecture](console-frontend.md) — the console unit.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the boundary mechanics.
- [Deployment & Release Units](../operations/deployment.md) — the shipping mechanics.
