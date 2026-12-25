---
type: architecture
title: System Overview & Topology
description: The whole system on one page — the three independently-releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology (admin host 9099/9098, NAS rule-set and subscribe directories, sing-box routers, managed VPS fleet), the read vs write channels, and the repo-to-runtime mapping.
tags: [topology, release-units, write-channels, boundary, overview]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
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
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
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
  - id: openwiki-source-7294fcfed33658b64ef7deae
    resource: repo://service/router_dns.go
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
  - id: openwiki-source-35d9ce065858a2846175a2e7
    resource: repo://service/ssh_console.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-0e9061c0550ceeed2cb5e23b
    resource: repo://web/index.html
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# System Overview & Topology

A multi-router sing-box rule-set vault plus an internal admin console. Domain/IP
split rules live as remote rule-set buckets on a NAS; editing a bucket makes every
router pick it up within ~60 s **without a restart**. Anything that changes a
router's `config.json` or binary goes over SSH from the admin host and costs a
short outage. The public entry only ever serves read-only, desensitized content.

Hostnames below are placeholders (`console.lan`, `nas.lan`, `router-a.lan`,
`rules.example.com`); the repo contains no secrets and no real addresses.

## Three independently releasable units

| Unit | Location | Release script | Restart impact |
|---|---|---|---|
| Go service `vault-edit` | admin host `/usr/local/bin/vault-edit` (systemd unit `vault-edit.service`, env from `/etc/vault-edit.env`) | `scripts/deploy_service.sh` (cross-compiles linux/amd64) | service restart (ms, routers untouched) |
| Angular console | admin host `/usr/local/share/vault-edit/edit/` (+ Monaco under `/usr/local/share/vault-edit/static/monaco/vs`) | `scripts/deploy_console.sh` | none (static replace) |
| Public homepage | NAS `WebEdit/index.html` | `scripts/deploy_web.sh` | none (NAS nginx ~1 min file-handle cache) |

`web/edit/` is the retired single-file console, kept for rollback reference only and
not deployed. See [console-frontend](console-frontend.md) and
[service-modules](service-modules.md) for each unit in depth.

## Runtime topology

```mermaid
flowchart TD
    BR["browser on LAN or virtual net"] --> ADM["admin host vault-edit :9099 behind login gate"]
    BR -->|"direct clash_api :9090"| RT["sing-box routers"]
    ADM -->|"validate compile write bucket pair"| NAS["NAS rule-set and subscribe dirs"]
    ADM -->|"SSH apply restart version deploy"| RT
    ADM -->|"SSH deploy and upgrade"| VPS["managed VPS fleet"]
    NAS -->|"remote rule-set pull every 60s"| RT
    CL["client devices"] -->|"anonymous GET subscription json"| NAS
    PUB["public read-only entry via tunnel or CDN"] --> NAS
    RT -->|"masque-client outbound"| VPS
```

*Caption: runtime topology — browser talks to the admin host and directly to each router's clash_api, the admin host writes the NAS and orchestrates routers and VPS over SSH, and the NAS feeds routers and subscription clients.*

- **Admin host** — the only machine that has both the `sing-box` binary (needed to
  compile `.srs`) and a route to the NAS share, so the console, `/publish` and all
  orchestration live there. It listens on an internal address only.
- **NAS** — holds `WebEdit/index.html`, `WebEdit/rule-set/*.json|*.srs` (bucket
  pairs) and a sibling `WebEdit/subscribe/*.json` (client subscription configs),
  all served statically by the NAS web server.
- **Routers** — sing-box gateways pulling `type=remote` rule-sets from the NAS
  (`update_interval=1m`, `cache_file` fallback). The browser talks to their
  `clash_api` directly, so each router's `access_control_allow_origin` must list the
  exact console page origins.
- **VPS fleet** — remote hosts running a sing-box masque server deployed from the
  admin host's sing-box version cache; the generated masque-client endpoint feeds
  the shared node pool. See [Remote VPS Management](../concepts/remote-vps.md).
- **Public entry** — a tunnel/CDN that reverse-proxies the NAS directory; it also
  exposes `zashboard` for browser-side monitoring.

## Route surfaces

The route table is defined in one place, `service/main.go`, with each handler
implemented in its own file.

### Main listener — `:9099` (`LISTEN`)

Everything is mounted here, behind the login gate:

| Surface | Endpoints (representative) |
|---|---|
| Health and session | `GET /health`, `GET\|POST /login`, `GET\|POST /logout`, `GET /` → 302 `/edit/` |
| Console static | `GET /edit/`, `GET /static/` |
| Rule-set buckets (NAS read + bucket lifecycle) | `GET /rule-set/index`, `GET /rule-set/search`, `GET\|POST /rule-set/duplicates`, `POST /rule-set/create`, `POST /rule-set/rename`, `GET /rule-set/<bucket>.{json,srs}`, `DELETE /rule-set/<bucket>.json`, `POST /rule-set/geoip-refresh` |
| Publish | `/publish` |
| Subscriptions | `GET /subscribe/list`, `POST /subscribe/save`, `DELETE /subscribe/<name>`, `GET /subscribe/<name>.json` (public) |
| Storage channel | `GET /share/health`, `GET\|POST /share/config`, `POST /share/probe`, `POST /share/import` |
| Public-entry rewrite | `GET /public/rules/preview`, `POST /public/rules/apply` |
| State and diagnostics | `GET /db/info` |
| Router config channel | `GET /router/config`, `GET /router/rules`, `POST /router/rules/simulate`, `GET /router/clients`, `GET /router/apistatus`, `GET\|POST\|DELETE /router/credentials`, `POST /router/check`, `POST /router/apply`, `POST /router/config/write`, `POST /router/restart`, `POST /router/dns/status\|takeover\|release` |
| Router binary versions | `GET /router/versions`, `GET /router/versions/available`, `POST /router/versions/download\|deploy\|remove` |
| Remote VPS fleet | `GET /vps/list`, `POST /vps/save\|preview\|probe\|deploy\|client\|clients\|sync`, `POST /vps/inbound/upsert\|delete`, `POST /vps/reality/keypair`, `DELETE /vps`, `GET /vps/versions/available`, `POST /vps/version/probe\|upgrade\|rollback`, `GET /vps/version/logs\|progress`, `GET\|POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy\|run` |
| Browser SSH console | `GET /ssh/targets`, `POST /ssh/open\|input\|resize\|close`, `GET /ssh/stream` (SSE) |
| Console state | `GET\|POST /backends`, `GET\|POST /pool`, `POST /pool/ping`, `GET\|POST /client-icons` |
| Catch-all | anything else → JSON 404 (also answers CORS preflight) |

### Read-only file listener — `:9098` (`FILES_LISTEN`)

A second, deliberately minimal `http.Server` (`service/files_server.go`) with no
login gate, no write endpoints, no directory browsing, and `Access-Control-Allow-Origin: *`
on file responses. It mounts exactly three things and returns plain-text 404 for
everything else — `/edit`, `/router/*`, `/publish` included:

| Endpoint | Behaviour |
|---|---|
| `GET\|HEAD /rule-set/<bucket>.{json,srs}` | Bucket files, name checked against the bucket regex |
| `GET\|HEAD /subscribe/<name>.json` | Subscription files, name checked against the subscription-name rules |
| `GET /health` | Minimal `{ok, role:"files", files}` |

The listen address comes from the runtime storage config (`filesListen`, env
default `FILES_LISTEN=:9098`); saving the storage config hot-restarts just this
listener (3 s graceful shutdown, then rebind) without restarting the service, and an
empty value disables it. This is what lets an external reverse proxy publish bucket
and subscription files while `:9099` stays internal-only.

### Server-level invariants

- **No `WriteTimeout` on `:9099`** — `/router/apply` and `/router/versions/deploy`
  are synchronous multi-step SSH operations that legitimately run for tens of
  seconds to minutes; a blanket write timeout would cut real deployments in half.
  `ReadHeaderTimeout` is 15 s, `ReadTimeout` 2 min (apply uploads the whole config),
  `IdleTimeout` 120 s.
- **Only a missing `VAULT_KEY` is fatal** at startup. SQLite, the login config, the
  share channel and the file listener all degrade to warnings so the service stays
  up and `/health` reports the problem.

## Read vs write channels

*One read channel, several write channels — deliberately separated.*

| Channel | Writes | Effect | Guard |
|---|---|---|---|
| `POST /publish` (and `POST /rule-set/geoip-refresh`) | NAS **rule bucket pair** `.json` + `.srs` | routers pull within ~60 s, **zero downtime** | page origin whitelist, or `X-Vault-Key` = `VAULT_KEY` |
| `POST /rule-set/create\|rename`, `DELETE /rule-set/<bucket>.json`, `POST /subscribe/save`, `DELETE /subscribe/<name>` | individual NAS bucket/subscription files | next router pull / next client fetch | page origin, or `VAULT_KEY` **or** a router clash secret (`bucketWriteAuth`) |
| `POST /router/apply`, `POST /public/rules/apply` | whole **config.json** via SSH | check → backup → atomic replace → restart → health check → rollback, ~1–2 s outage | `VAULT_KEY` or that router's clash secret |
| `POST /router/config/write` | config.json, **no restart** | check → backup → atomic replace, then reports; caller decides runtime effect (e.g. selector `default` plus an immediate `PUT /proxies`) | same as apply |
| `POST /router/versions/deploy` | **sing-box binary** on the router | verify version → gzip backup → atomic rename → config check → restart → health check → rollback | same as apply |
| `POST /router/dns/takeover\|release` | router dnsmasq upstream (UCI) via SSH | backup `dhcp` → commit → restart dnsmasq → `nslookup` self-check → auto-rollback | same as apply |
| `POST /vps/*` deploy/upgrade | sing-box masque server on a VPS | upload binary → idempotent deploy script → read-back verification | session cookie or `X-Vault-Key` |
| `POST /ssh/open` and friends | whatever the operator types | interactive terminal to a registered router/VPS | session cookie or `X-Vault-Key` |

Two consequences worth internalizing:

- **Buckets are the cheap path.** `POST /publish` validates the rule structure,
  compiles the `.srs` with the admin host's local `sing-box` in a temp directory,
  and only then writes `<bucket>.json` and `<bucket>.srs` as a pair through the
  `ShareFS` temp-name-then-rename contract — a compilation failure never leaves a
  half-written bucket, and routers never pull a partial file. See
  [Rule-Set Bucket Model](../concepts/rule-set-buckets.md).
- **Config and binary changes are the expensive path.** sing-box has no reload API,
  so every config edit is orchestrated server-side over SSH with an inline script;
  nothing needs to be pre-installed on the router (only its existing
  `/opt/sing-box/sing-box`, `/etc/init.d/sing-box`, `netstat`, `sha256sum`, `cp/mv`,
  all path-overridable via `ROUTER_SINGBOX` / `ROUTER_INIT` / `ROUTER_CONFIG`).
  `apply` runs `sing-box check`, backs the old file up to
  `config.json.bak-<ts>-before-apply`, replaces it atomically, restarts and then
  requires **both** a new sing-box pid and `:9090` listening; an unhealthy result
  restores the backup and restarts again (`UNHEALTHY_ROLLBACK`). An `expectSha`
  mismatch returns 409 STALE and an unchanged candidate returns `changed=false`
  without restarting. See [Remote VPS Management](../concepts/remote-vps.md) for the
  VPS twin of this flow.

### Subscriptions: the anonymous read channel

A sing-box client config (with `outbounds`) is stored as `<name>.json` in a
subscribe directory that is a **sibling** of the bucket directory (never mixed with
rule-sets), and is fetched anonymously by phones and routers. Names are whitelisted
(3–64 chars, `[A-Za-z0-9][A-Za-z0-9_-]*`) and may not collide with bucket names or
reserved storage files. Both the main listener (`GET|HEAD /subscribe/<name>.json`,
the single exception to the login gate) and `:9098` serve it with `CORS *`.

## Auth boundary at a glance

| Surface | Requirement |
|---|---|
| Everything on `:9099` | session cookie `sbm_session` (7 days) or `X-Vault-Key`; unauthenticated page navigations get 302 `/login`, API calls get 401 |
| Always public on `:9099` | `/login`, `/logout`, `/health`, `/favicon.ico`, and `GET\|HEAD /subscribe/<valid-name>.json` |
| `POST /publish`, `POST /rule-set/geoip-refresh` | whitelisted page `Origin`/`Referer`, or `X-Vault-Key` = `VAULT_KEY` — a clash secret is **not** accepted here |
| `/router/*` | `VAULT_KEY`, or any secret the target router's `clash_api` accepts (server probes `http://<host>:9090/version` with the key as Bearer and passes on 200) |
| `/vps/*`, `/ssh/*`, `/pool`, `/backends`, `/client-icons` | `sessionOrKeyAuth` — session cookie or `X-Vault-Key` |
| `:9098` | nothing; read-only, no gate |

Details of the login gate, the cookie signature, credential storage and the CORS
model are on [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` (0600) | `scripts/deploy_service.sh` |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` + Monaco under `/usr/local/share/vault-edit/static/` | `scripts/deploy_console.sh` |
| `web/index.html` | NAS `WebEdit/index.html` | `scripts/deploy_web.sh` |
| bucket `.json`/`.srs` | NAS `WebEdit/rule-set/` — runtime data, not in repo | console, `scripts/publish.sh`, or `POST /rule-set/geoip-refresh` |
| subscription `<name>.json` | NAS `WebEdit/subscribe/` — runtime data, not in repo | console subscription builder (`POST /subscribe/save`) |
| router install | `/opt/sing-box/sing-box`, `/etc/init.d/sing-box`, `/etc/sing-box/config.json` | `scripts/install_openwrt_singbox.sh` (paths match the `/router/*` defaults) |
| VPS sing-box | `/opt/sing-box-masque/sing-box`, `/etc/sing-box-masque/`, systemd unit `sing-box-masque` (defaults, per-host overridable) | pushed from the admin host's version cache by `POST /vps/deploy` and `/vps/version/upgrade` |
| runtime state (not in repo) | `/etc/vault-edit/login.json`, `/etc/vault-edit/sbm.db` (SQLite: `kv`, `routers`, `vps`, `publish_log`, `apply_log`), `SINGBOX_CACHE` default `/var/lib/vault-edit/singbox` | created/migrated by the service at first start |

A `Dockerfile` + `docker-compose.yml` alternative builds the whole stack (Go service
+ Angular console + Monaco + sing-box compiler) into one Alpine image exposing 9099
and 9098; it is unverified in production. See
[Deployment & Release Units](../operations/deployment.md).

## The boundary invariant

The public entry serves **only** the desensitized homepage, rule-set bucket files,
subscription files and zashboard; `/edit/` must 404 publicly (the console directory
was removed from the public share, and `scripts/check.sh` asserts public `/edit/` 404,
public `/` 200 and sample `.srs` 200 on every health run). The homepage renders only
built-in bucket cards — name, rule count, size, timestamp — without fetching any
manifest and without exposing outbounds or topology.

The console, `/router/*`, `/vps/*`, `/ssh/*`, `/publish` stay on the internal
`:9099` behind the single-password login gate (cookie for browsers, `X-Vault-Key`
for scripts and the publish chain). `:9098` exists solely so bucket and subscription
files can be exposed without exposing the console. Interactive SSH is restricted to
already-registered routers and VPS entries — never an arbitrary host — with bounded
session count and idle/lifetime timeouts.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints, files, state.
- [Console Frontend](console-frontend.md) — the Angular admin console.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what lives on the NAS.
- [Remote VPS Management](../concepts/remote-vps.md) — the fourth runtime surface.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
