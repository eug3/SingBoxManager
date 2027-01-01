---
type: architecture
title: System Overview & Topology
description: Whole-system view — the three independently-releasable units, the runtime topology (admin host on 9099 with its login gate plus the separate read-only 9098 listener, NAS rule-set and subscribe dirs, sing-box routers, the managed VPS fleet), every write surface with its own auth, and the repo-to-runtime mapping.
tags: [topology, release-units, write-channels, boundary, overview]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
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
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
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
  - id: openwiki-source-d80f1bd5562c8ddfd95e2987
    resource: repo://service/router_config_write.go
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
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-0e9061c0550ceeed2cb5e23b
    resource: repo://web/index.html
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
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

Routers and VPS machines are **configuration, never build artifacts**: they are
driven remotely by the service over SSH, so they never appear in a release.

## Runtime topology

```mermaid
flowchart LR
    subgraph ADMIN["admin host console.lan"]
      M9099["vault-edit :9099 login gate plus management mux"]
      M9098["read-only file listener :9098 no login gate"]
    end

    subgraph NASBOX["NAS nas.lan WebEdit share"]
      HOME["index.html desensitized homepage"]
      RS["rule-set buckets json and srs"]
      SUB["subscribe client configs"]
    end

    BR["browser LAN or virtual net"]
    PUB["public tunnel or CDN read-only"]
    RT["sing-box routers"]
    VPS["managed VPS fleet"]
    NET["internet"]

    BR --> M9099
    BR -->|"direct clash_api 9090"| RT
    PUB --> HOME
    PUB --> RS
    PUB --> SUB
    M9099 -->|"publish compile and write"| RS
    M9099 -->|"subscribe save"| SUB
    M9099 -->|"SSH apply config and deploy binary"| RT
    M9099 -->|"SSH deploy and upgrade"| VPS
    M9098 --> RS
    M9098 --> SUB
    RS -->|"remote rule-set pull every 60s"| RT
    RT -->|"egress"| NET
    VPS -->|"egress"| NET
```

*One admin host orchestrates three write targets; routers and clients only ever
read from the NAS share.*

- The browser talks to **two** places: the admin host for management, and each
  router's `clash_api` (`:9090`) directly for live stats — which is why every
  router must whitelist the exact console page origins in
  `access_control_allow_origin` (see [Auth, Secrets & CORS](../concepts/auth-and-cors.md)).
- Bucket source reads (`/rule-set/<bucket>.json`) are served **same-origin** by
  the admin host, which proxies them off the NAS through its `ShareFS`
  abstraction (SMB2 / SFTP / local), so the console needs no CORS for them.
- The `:9098` listener exists only so bucket and subscription files can be
  reverse-proxied externally while `:9099` stays internal-only.

## The write surfaces

All writes are orchestrated from the admin host, because it is the only place
that holds the `sing-box` compiler, the NAS credentials and the router/VPS SSH
credentials. Each surface has its own target, blast radius and auth helper.

```mermaid
flowchart TD
    UI["console or script"] -->|"POST /publish"| P["publish.go validate compile write"]
    UI -->|"POST /subscribe/save"| S["subscribe.go write name.json"]
    UI -->|"POST /router/apply"| A["router_ssh.go applyScript restart and health"]
    UI -->|"POST /router/config/write"| W["router_config_write.go no restart"]
    UI -->|"POST /router/versions/deploy"| V["version.go deploy binary"]
    UI -->|"POST /vps/deploy and version upgrade"| VP["vps scripts over SSH"]
    P --> RS["NAS rule-set dir"]
    S --> SUB["NAS subscribe dir"]
    A --> RT["router config.json and sing-box"]
    W --> RT
    V --> RT
    VP --> VPS["VPS sing-box and systemd"]
```

*Six write surfaces over three targets: two NAS data channels, three router
channels, one VPS channel family.*

| Channel | Target | Effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS `rule-set/<bucket>.json` + `.srs` | compiled pair written back; routers pull within ~60 s, **zero downtime** | `publishAllowedOrigin` (whitelisted console `Origin`/`Referer`) or `X-Vault-Key` == `VAULT_KEY`; bucket-name whitelist (`rs-*` or `bard-domains`) plus the four-key rule schema |
| `POST /subscribe/save`, `DELETE /subscribe/<name>` | NAS `subscribe/<name>.json` | client config becomes publicly fetchable at `<SUBSCRIBE_BASE><name>.json`; routers unaffected | `bucketWriteAuth` — same-origin page, or `VAULT_KEY`, or any configured router's clash secret; name whitelist `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`, bucket-name collisions rejected, `outbounds` required, `overwrite=false` → 409 |
| `POST /router/apply` | whole router `config.json` via SSH | check → backup → atomic replace → restart → health → rollback, ~1–2 s outage; `expectSha` mismatch → 409 `STALE`, unchanged candidate → `changed=false` | `routerAuth` — `VAULT_KEY` or the target router's `clash_api` secret |
| `POST /router/config/write` | router `config.json`, **no restart** | check → backup → atomic replace → report; caller decides runtime effect (e.g. selector `default` plus an immediate `PUT /proxies`) | same as apply |
| `POST /router/versions/deploy` | router `sing-box` binary | verify version, gzip `.prev.gz` backup, atomic rename, config check, restart, health, auto-rollback | same as apply |
| `POST /vps/deploy`, `/vps/version/*`, `/vps/inbound/*`, `/vps/sync` | VPS binary, config and systemd unit | admin host uploads a cached package and runs a script over SSH; no persistent agent or cron on the VPS | `sessionOrKeyAuth` — login cookie or `X-Vault-Key` |

Why the router channel exists at all: `sing-box` has no reload or config-write
API (the Clash API `PUT /configs` is an empty implementation; 1.15's
`services{type:"api"}` is gRPC runtime observation only), so a config change
means *replace the file and restart*. All of that orchestration is inline shell
piped over SSH from the admin host — routers need no pre-installed scripts. The
narrow `POST /router/config/write` channel exists for "next-restart-only" fields
such as a selector's `default`, where restarting for a single field would be
pure downtime.

Two credential layers stay strictly separate: the **clash secret** is a router
admin key (used for `/router/*` auth and for the browser's direct `clash_api`
calls), while the **router SSH credential** lives only in the admin host's
SQLite `routers` table and is never echoed to any UI. `VAULT_KEY` is the admin
host's own key, injected only through `/etc/vault-edit.env`.

## Read paths and the public boundary

- **Routers → NAS**: remote rule-sets are pulled on their own schedule
  (`update_interval` 1m), so publishing converges everywhere within ~60 s with
  no restart. See [Rule-Set Bucket Model](../concepts/rule-set-buckets.md).
- **Clients → NAS**: `GET /subscribe/<name>.json` is the one path exempt from
  the login gate, because phones and routers fetch subscriptions anonymously.
- **Public entry**: the tunnel/CDN in front of the NAS share serves only the
  desensitized homepage, `rule-set/*.json|*.srs`, `subscribe/*.json` and
  zashboard. The console directory was removed from the public share, so public
  `/edit/` must return 404; `scripts/check.sh` asserts public `/edit/` 404,
  public `/` 200 and sample `.srs` 200 on every health run. The homepage renders
  only built-in bucket cards (name, count, size, time) and never fetches a
  manifest or exposes outbound mappings.

The internal boundary is enforced by two listeners plus one gate:

| Surface | What it serves | Gate |
|---|---|---|
| `:9099` (`LISTEN`) | console, `/publish`, `/subscribe/*`, `/router/*`, `/vps/*`, `/ssh/*`, `/health` | `subscribePublicGate` → `loginGate`: session cookie or `X-Vault-Key`; browser navigations redirect to `/login`, APIs get 401; only `GET`/`HEAD /subscribe/<name>.json` bypasses |
| `:9098` (`FILES_LISTEN`) | `GET`/`HEAD /rule-set/*`, `GET`/`HEAD /subscribe/*`, `GET /health`; everything else 404 | none — a separate `http.Server` with no login gate, CORS `*`, read-only |
| public entry | homepage, `rule-set/*`, `subscribe/*`, zashboard | tunnel/CDN credentials; no console |

Placeholder hostnames throughout (`console.lan`, `nas.lan`, `router-a.lan`,
`rules.example.com`); the repo contains no secrets.

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` | `deploy_service.sh` (cross-compile linux/amd64) |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` (+ Monaco under `/static/`) | `deploy_console.sh` |
| `web/index.html` | NAS `WebEdit/index.html` | `deploy_web.sh` |
| bucket json/srs | NAS `WebEdit/rule-set/` — runtime data, not in repo | via console or `scripts/publish.sh` |
| subscribe json | NAS `WebEdit/subscribe/` — runtime data, sibling of the rule-set dir | `POST /subscribe/save` |
| router install | `/opt/sing-box`, `/etc/init.d/sing-box`, `/etc/sing-box/config.json` | `scripts/install_openwrt_singbox.sh` (paths match `/router/*` defaults) |
| VPS sing-box | `/opt/sing-box-masque/`, `/etc/sing-box-masque/` (defaults; per-host layout overridable) | pushed from the admin host's version cache by `/vps/deploy` + `/vps/version/upgrade` |

A docker-compose alternative builds the whole stack (Go + Angular +
Monaco + sing-box compiler) into one image — unverified in
production; see [Deployment](../operations/deployment.md).

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints and files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers and the login gate.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what lives on the NAS.
- [Remote VPS Management](../concepts/remote-vps.md) — the VPS fleet and its deploy/upgrade path.
- [Shared Node Pool](../concepts/shared-node-pool.md) — cross-router node and rule pools.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
