---
type: architecture
title: System Overview & Topology
description: Whole-system orientation — the three release units, the admin host's 9099 management and 9098 read-only listeners, NAS rule buckets and subscribe dir, router clash_api, and the write channels plus the public read surface for rules and subscriptions.
tags: [topology, release-units, write-channels, read-surface, boundary, overview]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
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
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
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
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-0e9061c0550ceeed2cb5e23b
    resource: repo://web/index.html
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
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
    AD -->|publish compile and write| NAS["NAS WebEdit rule-set json and srs plus subscribe json"]
    AD -->|router apply via SSH| RA
    NAS -->|remote rule-set 60s pull| RA
    PUB["public tunnel CDN read-only"] --> NAS
    NAS -->|public homepage rule-set and subscribe| PUB
```

*Two write channels plus a config-write variant; the read surfaces are the
NAS static site (homepage, rule-set, subscribe) and the browser's direct
clash_api connection to each router.*

## The two write channels — deliberately separate

| Channel | Writes | Effect | Auth |
|---|---|---|---|
| `POST /publish` | NAS **rule buckets** (.json+.srs) | routers pull within ~60 s, **zero downtime** | same-origin console page or `X-Vault-Key` = `VAULT_KEY` |
| `POST /router/apply` | whole **config.json** via SSH | backup→check→replace→restart→health→rollback, ~1–2 s outage | `VAULT_KEY` or that router's clash secret |
| `POST /router/config/write` | config.json, **no restart** | backup→check→replace→report; caller decides runtime effect (e.g. selector default + immediate `PUT /proxies`) | same as apply |

A third, narrower write channel exists for "next-restart-only" fields
(selector `default`): restarting sing-box for those is pure downtime. Both
bucket publishing and config writing are also reachable from scripts:
`scripts/publish.sh` posts to `/publish` with `X-Vault-Key`; check.sh uses the
same header for its authenticated probes.

`POST /publish` validates the rule structure, compiles the `.srs` with the
admin host's local `sing-box` in a temp directory **before** writing anything
to the NAS, then writes `<bucket>.json` and `<bucket>.srs` as a pair via the
ShareFS temp-name-then-rename contract, so a compilation failure never leaves
a partial bucket. Its guards are the bucket-name whitelist
`^(rs-[a-z0-9-]+|bard-domains)$`, a four-key rule schema (`domain`,
`domain_suffix`, `domain_keyword`, `ip_cidr`), and dual-track authentication:
requests whose `Origin` or `Referer` matches the console's allow-listed page
origins are authorized without a key, while non-browser callers must present
`X-Vault-Key` equal to `VAULT_KEY`; clash secrets are not accepted here.
`POST /router/apply` is orchestrated entirely server-side over SSH — no
router-side pre-installed scripts — because sing-box has no config reload API
(the Clash API `PUT /configs` is a no-op and the 1.15 services API is gRPC
runtime observation). `applyScript` runs `sing-box check`, backs up
`config.json.bak-<ts>-before-apply`, atomically replaces the config, restarts,
and health-checks requiring **both** a new sing-box pid and port :9090
listening; on unhealthy it restores the backup and restarts again
(`UNHEALTHY_ROLLBACK`). An `expectSha` mismatch yields 409 STALE and an
unchanged candidate returns `changed=false` without restarting. The same
orchestration backs `/router/check`, `/router/restart`, the public-entry URL
rewrite `/public/rules/apply` (which derives `expectSha` from the just-read
config), and the sing-box version deploy `/router/versions/deploy`.

`/router/*` accepts either the admin host's `VAULT_KEY` or any secret the
target router's clash_api accepts: `routerKeyValid` probes
`http://<host>:9090/version` with the presented key as a Bearer token and
passes on HTTP 200, so the console only needs the clash secret it already
uses for direct monitoring. sing-box binary upgrades are likewise pushed from
the admin host rather than the routers: `/router/versions/deploy` pushes a
release cached on the admin host (official tar.gz downloaded through the
`SINGBOX_MIRRORS` mirror prefixes into `SINGBOX_CACHE`, default
`/var/lib/vault-edit/singbox`) after validating the router's architecture and
libc variant via a live probe — musl routers (OpenWrt/GL.iNet) reject the
glibc default package — and a disk pre-check (HTTP 507 when free space cannot
hold binary + ~40% for the compressed backup + 8 MB margin). The remote script
verifies the new binary runs and reports the expected version, gzips the old
binary to `.prev.gz`, atomically renames the new one over the running path,
re-checks the existing config, restarts, reuses the dual-condition health
check, and rolls back from `.prev.gz` on failure.

## Listeners and the public read surface

The service exposes two listeners with sharply different exposure:

- **:9099 (`LISTEN`)** — the management listener; internal-only. The console
  (`/edit/`, `/static/`), `/publish`, `/router/*`, `/vps/*`, `/ssh/*` and the
  bucket-management endpoints live here. Since 2026-11-28 it is wrapped by a
  single-password login gate: browser-navigation requests without a valid
  session cookie or a correct `X-Vault-Key` header are redirected to `/login`,
  API calls get 401. `/login`, `/logout`, `/health` and favicon are public, so
  publish scripts, the console's own API calls, and check.sh keep working via
  `X-Vault-Key`. Sessions are an `sbm_session` cookie whose HMAC-SHA256
  signature covers expiry plus the password hash (so changing the password
  invalidates all sessions), HttpOnly/SameSite=Lax with a 7-day lifetime. The
  password lives in `/etc/vault-edit/login.json` (0600, `LOGIN_FILE`-overridable,
  auto-created with a default password on first start).
- **:9098 (`FILES_LISTEN`)** — a separate read-only `http.Server` with **no
  login gate**: an unauthenticated surface that mounts only `/rule-set/*`
  (bucket `.json`/`.srs`), `/subscribe/*` (subscription `.json`) and a minimal
  `/health`. `/edit`, `/router/*` and `/publish` return 404 here, so an
  external reverse proxy can expose 9098 while 9099 stays internal-only. The
  port is hot-restarted from the storage config (`filesListen`, default
  `:9098`) without restarting the service.

The public entry (reverse tunnel/CDN back to the NAS static site) serves only
the desensitized homepage, rule-set bucket files, subscription files and
zashboard; the console directory was removed from the public share, so public
`/edit/` must return 404 — check.sh asserts public `/edit/` 404, public `/`
200 and a sample `.srs` 200 on every health run, and the homepage renders only
built-in bucket cards (name, count, size, time) without fetching any manifest
or exposing outbound mappings. Subscriptions are the newest addition to this
read surface: client sing-box configs are stored as `<name>.json` in the NAS
`WebEdit/subscribe` dir (a sibling of `rule-set/`) and served read-only with
CORS `*` both from the :9098 file listener and from the main :9099 listener,
where `subscribePublicGate` opens exactly one login-gate exception for a
`GET`/`HEAD` request to a `/subscribe/` path naming a valid subscription JSON
file, so clients can pull a subscription without a console session. All other subscribe paths (`/subscribe/list`,
`/subscribe/save`, delete) remain behind the login gate.

Monitoring traffic bypasses the admin host: the browser connects directly to
each router's clash_api on :9090 (REST + WebSocket), so every router must
whitelist the exact page origins (`dash.lan:888`, `console.lan:9099`,
`console-vpn.lan:9099`) in `access_control_allow_origin` — CIDR ranges are not
accepted. Bucket source reads from the console are instead same-origin via
the admin host and need no CORS. The one monitoring-adjacent path that does
pass through the admin host is `GET /router/apistatus`, which runs the router's
own `sing-box api` CLI over SSH because browsers cannot speak gRPC-over-h2c.

## Storage, convergence and failure posture

Bucket storage is abstracted behind the `ShareFS` interface with three
interchangeable backends selected by `SHARE_MODE`: pure-Go SMB2 direct to the
NAS on port 445 (default, no kernel cifs mount), SFTP, or a local directory.
`WriteFile` is atomic (temp name then rename). Routers consume compiled
buckets as `type=remote`, `format=binary`, `update_interval=1m` rule-sets, so
publishing converges everywhere within ~60 s and adding a router means
pointing it at the same bucket URLs. Startup degrades rather than crashes: a
missing `VAULT_KEY` is the only fatal error; SQLite, bucket-share or file-port
initialization failures log warnings and the service keeps running, exposing
health via `GET /health` and `GET /share/health` (file channel plus public-URL
probe, also the console top-bar status dot's data source) for check.sh to
consume.

## Repo ↔ runtime mapping

| Repo path | Lands at | Shipped by |
|---|---|---|
| `service/` (Go) | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` | `deploy_service.sh` (cross-compile linux/amd64) |
| `web/console/` (Angular) | `/usr/local/share/vault-edit/edit/` (+ Monaco under `/static/`) | `deploy_console.sh` |
| `web/index.html` | NAS `WebEdit/index.html` | `deploy_web.sh` |
| bucket json/srs | NAS `WebEdit/rule-set/` — runtime data, not in repo | via console or `scripts/publish.sh` |
| subscription json | NAS `WebEdit/subscribe/` — runtime data, not in repo | via console subscribe maker |
| router install | `/opt/sing-box`, `/etc/init.d/sing-box`, `/etc/sing-box/config.json` | `scripts/install_openwrt_singbox.sh` (paths match `/router/*` defaults) |
| VPS sing-box | `/opt/sing-box-masque/`, `/etc/sing-box-masque/` (defaults; per-host layout overridable) | pushed from 99's version cache by `/vps/deploy` + `/vps/version/upgrade` |

A docker-compose alternative builds the whole stack (Go + Angular +
Monaco + sing-box compiler) into one image — unverified in
production; see [Deployment](../operations/deployment.md).

## The boundary invariant

The public entry serves **only** the desensitized homepage + rule-set +
subscribe files + zashboard; `/edit/` must 404 publicly. The console and
`/router/*`, `/publish` stay on the internal :9099 behind the single-password
login gate (cookies for browsers, `X-Vault-Key` for scripts); :9098 exists so
bucket and subscription files can be exposed read-only without exposing the
console. Placeholder hostnames throughout (`console.lan`, `nas.lan`,
`router-a.lan`, `rules.example.com`); the repo contains no secrets.

## Related pages

- [Go Service (vault-edit) Module Map](service-modules.md) — endpoints and files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the credential layers.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what lives on the NAS.
- [Remote VPS Management](../concepts/remote-vps.md) — the fourth runtime surface.
- [Deployment & Release Units](../operations/deployment.md) — how each unit ships.
