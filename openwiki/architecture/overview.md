---
type: architecture
title: System Overview & Topology
description: The whole system on one page — the three independently-releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology (admin host 9099/9098, NAS rule buckets, sing-box routers), the read vs write channels, and the repo-file to runtime-location mapping.
tags: [topology, overview, release-units, write-channels, read-channels]
---

# System Overview & Topology

Three independently releasable units (docs/architecture.md §1):

| Unit | Runtime location | Release script | Restart impact |
|---|---|---|---|
| Go service `vault-edit` | admin host `/usr/local/bin/vault-edit` (systemd) | `deploy_service.sh` | brief service restart; routers unaffected |
| Angular console | admin host `/usr/local/share/vault-edit/edit/` | `deploy_console.sh` | none (static swap) |
| Public homepage | NAS `WebEdit/index.html` | `deploy_web.sh` | none (nginx ~1 min cache) |

```mermaid
flowchart TD
    B["browser LAN and VPN"] --> ADMIN
    B -->|clash_api direct 9090| R
    ADMIN["admin host vault-edit 9099 console API and 9098 read-only files"] -->|publish compile srs pair write| NAS
    NAS["NAS rule buckets json and srs"] -->|remote rule-set 60s pull zero restart| RA["router A sing-box"]
    NAS --> RB["router B sing-box"]
    ADMIN -->|SSH orchestration router apply| RA
    ADMIN --> RB
```

*Two write channels, one read channel: buckets flow NAS → routers
automatically; whole configs flow admin host → routers over SSH; the
browser reads runtime state straight from each router's clash_api.*

## The two write channels (never mixed)

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | rule **buckets** on the NAS (.json + .srs) | routers pull within ~60 s — **zero downtime** | `VAULT_KEY` (or same-origin page call) |
| `POST /router/apply` | a router's **whole config.json** | backup → check → atomic replace → restart → health → auto-rollback; ~1–2 s outage | `VAULT_KEY` or that router's clash secret |

Why publish lives only on the admin host: compiling `.srs` needs the
`sing-box` binary and writing needs NAS access — only the admin host
has both.

## Read channels

- **Buckets**: public homepage and routers fetch `.srs/.json` from the
  NAS (the admin host's :9098 read-only port can also serve them);
  the console itself reads `.json` sources same-origin via the admin
  host (no CORS involved).
- **Runtime state**: the browser hits each router's clash_api :9090
  directly — hence the [exact-origin CORS requirement](../concepts/auth-and-cors.md).

## Repo ↔ runtime mapping (HANDOFF.md)

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` | deploy_service.sh |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` | deploy_console.sh |
| `web/index.html` | NAS `WebEdit/index.html` | deploy_web.sh |
| bucket json/srs | NAS `WebEdit/rule-set/` | runtime data, **not in repo** — via console or `publish.sh` |

## Boundary invariant

The public entry serves only the desensitized homepage, rule-set files,
and zashboard. `/edit/` must 404 publicly (check.sh asserts it); the
console exists only on the admin host's :9099.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — the service internals.
- [Angular Console Architecture](console-frontend.md) — the console internals.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the trust boundaries.
- [Deployment & Release Units](../operations/deployment.md) — the scripts behind the table.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) and [Router Config Apply Flow](../workflows/router-config-apply.md) — the two write channels end to end.
