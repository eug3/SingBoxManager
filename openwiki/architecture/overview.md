---
type: architecture
title: System Overview & Topology
description: The whole system on one page — the three independently-releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology (admin host 9099/9098, NAS rule-set buckets and subscribe directory, sing-box routers, managed VPS fleet), the three write channels, and the public read channel with its boundary invariant.
tags: [topology, release-units, write-channels, boundary, overview]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-0e9061c0550ceeed2cb5e23b
    resource: repo://web/index.html
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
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

The legacy single-file console `web/edit/index.html` is **retired**: it
stays in the repo only as a rollback reference and is deployed by no
script. The console that ships is the Angular build under
`web/console/` (base-href `/edit/`, Monaco vendored under `/static/`).

```mermaid
flowchart TD
    subgraph ADMIN["admin host"]
        A9["vault-edit :9099 console and management API"]
        A8["vault-edit :9098 read-only files"]
    end
    BR["browser on LAN or virtual net"] --> A9
    BR -->|"direct clash_api 9090"| RT["sing-box routers"]
    A9 -->|"publish compile and write"| NAS["NAS WebEdit static site"]
    A9 -->|"SSH apply and version deploy"| RT
    A9 -->|"SSH deploy and upgrade"| VPS["managed VPS fleet"]
    A8 -->|"ShareFS read"| NAS
    NAS -->|"remote rule-set pull about 60s"| RT
    NAS -->|"subscribe pull"| CLI["client sing-box devices"]
    PUB["public tunnel or CDN read-only"] --> NAS
    PROXY["optional external reverse proxy"] --> A8
```

*Runtime topology: two admin-host listeners, the NAS static site, the router pull loop, and the VPS fleet.*

The browser talks to both the admin host (management) and the routers'
clash_api (live stats); the NAS feeds both routers and subscription
clients automatically.

## The three write channels — deliberately separate

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS **rule buckets** (.json+.srs) | routers pull within ~60 s, **zero downtime** | VAULT_KEY or same-origin page |
| `POST /router/apply` | whole **config.json** via SSH | backup→check→replace→restart→health→rollback, ~1–2 s outage | VAULT_KEY or that router's clash secret |
| `POST /router/config/write` | config.json, **no restart** | check→backup→replace→report; caller decides runtime effect (e.g. selector `default` + immediate `PUT /proxies`) | same as apply |

The third, narrower write channel exists for "next-restart-only" fields
(selector `default`): restarting sing-box for those is pure downtime.
All three are mounted only on the `:9099` management listener; the
`:9098` file listener has no write endpoints.

## Listener exposure (grounded in `service/main.go`)

| Path family | `:9099` main listener | `:9098` read-only files listener |
|---|---|---|
| `/health` | GET, login-exempt self-check | GET, minimal (ok + file count) |
| `/login`, `/logout` | public login gate endpoints | 404 |
| `/edit/`, `/static/` | Angular console + Monaco (behind login gate) | 404 |
| `/rule-set/...` | index/search/duplicates/create/rename/delete plus GET/HEAD reads | GET/HEAD `<bucket>.{json,srs}` only |
| `/subscribe/...` | list/save/delete behind login gate; GET/HEAD `<name>.json` public | GET/HEAD `<name>.json` only |
| `/publish`, `/router/*`, `/vps/*`, `/ssh/*`, `/pool`, `/backends`, `/share/*`, `/public/rules/*`, `/db/info` | mounted | 404 |

`:9098` (`FILES_LISTEN`, default `:9098`) is a separate `http.Server`
with no login gate; its port comes from the runtime storage config
(`filesListen`) and is hot-restarted when that config is saved. It
exists solely so bucket and subscription files can be exposed without
exposing the console.

## The public read channel and boundary invariant

The NAS static site serves the desensitized homepage
(`WebEdit/index.html`), the rule-set bucket files
(`WebEdit/rule-set/*.json|*.srs`) and public subscription files
(`WebEdit/subscribe/<name>.json`). Routers pull the bucket `.srs`
files on their ~60 s remote rule-set interval; subscription clients
pull their `<name>.json` directly. On the admin host the same two
public surfaces are also exposed read-only as
`GET/HEAD /rule-set/<bucket>.{json,srs}` and
`GET/HEAD /subscribe/<name>.json` on **both** listeners — on `:9099`
the subscribe read path is the single exception to the login gate
(`subscribePublicGate`), while on `:9098` there is no gate at all.

**Boundary invariant:** the public entry serves **only** the
desensitized homepage + rule-set + subscription files + zashboard;
`/edit/` must 404 publicly (scripts/check.sh asserts public `/edit/`
404, public `/` 200 and sample `.srs` 200 on every run). The console,
`/publish` and `/router/*` stay on the internal `:9099` behind the
single-password login gate (cookies for browsers, `X-Vault-Key` for
scripts); `:9098` exists so files can be exposed without exposing the
console. Placeholder hostnames throughout (`console.lan`, `nas.lan`,
`router-a.lan`, `rules.example.com`); the repo contains no secrets.

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` | `deploy_service.sh` (cross-compile linux/amd64) |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` (+ Monaco under `/static/`) | `deploy_console.sh` |
| `web/index.html` | NAS `WebEdit/index.html` | `deploy_web.sh` |
| bucket json/srs | NAS `WebEdit/rule-set/` — runtime data, not in repo | via console or `scripts/publish.sh` |
| subscription json | NAS `WebEdit/subscribe/` — sibling of `rule-set/`, derived from the same share config and not in repo | via `POST /subscribe/save` |
| `web/edit/index.html` | nowhere — retired legacy console | not deployed |
| router install | `/opt/sing-box`, `/etc/init.d/sing-box`, `/etc/sing-box/config.json` | `scripts/install_openwrt_singbox.sh` (paths match `/router/*` defaults) |
| VPS sing-box | `/opt/sing-box-masque/`, `/etc/sing-box-masque/` (defaults; per-host layout overridable) | pushed from the admin-host version cache by `/vps/deploy` + `/vps/version/upgrade` |

Subscription names are validated against a whitelist (3–64 chars,
letters/digits/`_`/`-`) and may not collide with rule-bucket names or
the storage `manifest` file; the public URL prefix comes from
`SUBSCRIBE_BASE` (placeholder: `https://rules.example.com/subscribe/`).
Writes use the same bucket write auth as rule buckets.

A docker-compose alternative builds the whole stack (Go + Angular +
Monaco + sing-box compiler) into one image — unverified in
production; see [Deployment](../operations/deployment.md).

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints and files.
- [Angular Console Architecture](console-frontend.md) — the frontend unit.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what lives on the NAS.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the zero-downtime write path.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the restart-bearing write path.
- [Remote VPS Management](../concepts/remote-vps.md) — the fourth runtime surface.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
