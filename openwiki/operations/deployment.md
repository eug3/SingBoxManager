---
type: operations
title: Deployment & Release Units
description: How code reaches the three runtime locations — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative, router onboarding, and the console-driven VPS path.
tags: [deployment, release-units, systemd, docker, router-onboarding]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-ea70eb6c045047448e446296
    resource: repo://.gitignore
  - id: openwiki-source-b79fbbd921df689b4bbdc82f
    resource: repo://docker-compose.yml
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-9cd3e2193960dabaa46e9f59
    resource: repo://scripts/deploy_web.sh
  - id: openwiki-source-2643ea749617b574f9a3d376
    resource: repo://scripts/install_openwrt_singbox.sh
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Deployment & Release Units

Three files leave the repo through three independent release units; rule
buckets are a fourth, *data* path that no deploy script touches. Only the Go
service unit restarts a process.

```mermaid
flowchart TD
    DEV["developer machine go node npm sshpass"] --> SVC["deploy_service.sh"]
    DEV --> CON["deploy_console.sh"]
    DEV --> WEB["deploy_web.sh"]
    SVC -->|"cross compile plus systemd restart"| ADMIN["admin host 9099 console and publish"]
    CON -->|"Angular build plus Monaco static replace no restart"| ADMIN
    WEB -->|"single index.html copy"| NAS["NAS public read site"]
    ADMIN -->|"publish rule buckets"| NAS
    ADMIN -->|"SSH check apply upgrade"| RTR["routers and VPS"]
    NAS -->|"remote rule-set 60s pull"| RTR
    CHECK["check.sh post-deploy assertions"] --> ADMIN
    CHECK --> NAS
    CHECK --> RTR
```

*The three code release units, the runtime they land on, and the assertions that verify them.*

## The three release units

| Unit | Script | Target | Post-conditions (script asserts) |
|---|---|---|---|
| Go service | `deploy_service.sh` (needs `ROUTER_PW`, `VAULT_KEY`) | cross-compile linux/amd64 → `/usr/local/bin/vault-edit` + unit + `/etc/vault-edit.env` (0600) → systemd restart | `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, keyed `/edit/` and Monaco loader and sample rule-set JSON 200, `/publish` no key → 401 |
| Console | `deploy_console.sh` (needs `ROUTER_PW`; `VAULT_KEY` enables the keyed checks) | `ng build --base-href=/edit/` → whole-directory replace of the page dir (backup first), Monaco `min/vs` vendored per `VERSION` | `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, `/publish` no key → 401; with `VAULT_KEY`: keyed `/edit/`, Monaco loader, rule-set JSON and the live `main-*.js` entry 200; **no service restart** |
| Public homepage | `deploy_web.sh` | `web/index.html` → NAS | homepage 200 (nginx ~1 min cache) |

The console and service scripts are mutually exclusive in scope: the service
script no longer uploads pages, so running it for a front-end-only change just
restarts the service for nothing. Bucket contents are not a build artifact at
all — they are NAS runtime data published via the console's 「保存并发布」
(`POST /publish`) or `scripts/publish.sh`, and routes pick them up within ~60 s.

macOS gotcha: prefix `LC_ALL=C LANG=C` before `deploy_console.sh` —
bash 3.2 + UTF-8 locales abort the script at step 2 (before upload; a
`${MONACO_VERSION}` fix is pending). Backup timestamps use the admin
host's timezone.

## Post-deploy assertions, aligned with check.sh

`deploy_service.sh` (after the systemd restart) fails the deploy if any check
mismatches: `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, then
`/edit/`, `/static/monaco/vs/loader.js` and a sample `/rule-set/*.json` each
200 with `X-Vault-Key`, and `/publish` without a key → 401. That last 401 is
the direct evidence the publish channel's auth is intact and `VAULT_KEY` was
injected correctly.

`deploy_console.sh` always checks `/health` 200, `/login` 200, unauthenticated
`/edit/` → 302 and `/publish` without key → 401. With `VAULT_KEY` set it also
checks keyed `/edit/` 200, Monaco loader 200, a sample rule-set JSON 200, and
that the `main-*.js` entry scraped from the **live** `index.html` returns 200.
Without a key it instead checks that the Monaco loader redirects to login
(302) and skips the keyed checks. The whole page directory must be replaced
because the hashed `main-*.js` will 404 if only `index.html` is overwritten;
the Go side serves an existing `/edit/` file directly and otherwise falls back
to `index.html` (`servePage`, `no-store`), so a disk swap takes effect without
a restart.

`scripts/check.sh` is the full link-by-link health run after a release and
exits 0 only when everything is green. It covers:

- **Console on both entries** (LAN and virtual-net): unauthenticated `/edit/`
  → 302, `/login` 200 + HTML, API without key → 401, `/publish` without key →
  401, unauthenticated Monaco loader → 302 and `/share/health` → 401 (pages
  redirect, APIs answer 401 — the `loginWantsHTML` split). With `LOGIN_PW` it
  adds the login round-trip: POST → 302, logged-in `/edit/` with its
  `main-*.js` asset, Monaco and `/share/health` all 200, the file+http channel
  JSON dump, logout with a `-c` cookie-jar round-trip, and post-logout `/edit/`
  → 302.
- **Public boundary**: public `/edit/` must 404, homepage `/` 200, sample
  `.srs` buckets 200.
- **Both routers' clash_api**: `/version` with the bearer key and CORS
  preflight from the two console origins, each returning ACAO; the legacy
  `:888` origin is informational only.
- **Bucket channel**: `/share/health` file + public URL probes all green —
  also the data source for the console's top-bar status dot.

See [Health Checks & Rollback](health-checks-and-rollback.md) for the payloads
and the rollback side of each assertion.

## Monaco idempotence gate

`deploy_console.sh` reads `/usr/local/share/vault-edit/static/monaco/VERSION`
on the host; if it equals the script's `MONACO_VERSION` (`0.57.0`) the Monaco
upload is skipped, so each version is laid once. The editor needs the whole
npm `monaco-editor` `min/vs` tree (including `language/json/json.worker.js`);
shipping only `editor.main.js` yields a blank editor. To change Monaco,
edit `MONACO_VERSION` in the script and re-run — no service restart.

## State files the service owns on the admin host

| File / dir | Purpose |
|---|---|
| `/etc/vault-edit.env` (0600) | `VAULT_KEY` injection via systemd `EnvironmentFile` |
| `/etc/vault-edit/login.json` (0600, dir 0700) | single-password login gate + session secret; auto-created with the default password on first start (`LOGIN_FILE` overrides). A broken file fails closed — page login is refused, script channels keep working |
| `/etc/vault-edit/sbm.db` (+ `-wal`/`-shm`, 0600) | SQLite: kv, routers, publish_log, apply_log, vps, vps_update_log (`DB_FILE` overrides) |
| `/var/lib/vault-edit/singbox/<ver>/` (0700) | sing-box release cache for router/VPS deploys (`SINGBOX_CACHE`), with `*.meta.json` (sha256, source mirror) |

Startup posture: `VAULT_KEY` absent is the only fatal condition (`log.Fatal`);
SQLite, bucket-share and file-port initialization failures log warnings and
the service keeps running, with problems surfaced through `/health` and
`/share/health` for check.sh. Deployment triage therefore starts with key
injection, then the health endpoints.

## Router onboarding

`scripts/install_openwrt_singbox.sh` pushes sing-box (musl variant —
OpenWrt/GL.iNet are musl; `/opt` needs ≥60 MB) + a procd init script + an
initial config with paths matching the `/router/*` defaults (`/opt/sing-box`,
`/etc/init.d/sing-box`, `/etc/sing-box/config.json`). An existing config is
kept and the new one staged as `config.json.new`; the old binary is backed up
as `sing-box.bak-<ts>`. Post-install self-check asserts a live process,
executable version, `sing-box check` pass, `:9090` listening and
`/etc/rc.d/S99sing-box` enabled.

New routers join by configuration, not code: point `route.rule_set[]` at the
same remote bucket URLs (`type: remote`, `format: binary`, `update_interval:
1m`) and add the exact page origins to `access_control_allow_origin` plus
`access_control_allow_private_network: true` — a CIDR range is not accepted.
The standard edit is backup → `sing-box check` → `/etc/init.d/sing-box
restart` (a ~1–2 s outage).

## Docker alternative (docs/deploy.md §11)

`docker compose up -d --build` builds Go + Angular + Monaco + the sing-box
compiler into one Alpine image (`sbm/vault-edit`). `env_file .env` supplies
`VAULT_KEY` (required; `.env` is gitignored) and the storage choice; `9099`
is the management/publish/router listener (internal only) and `9098` the
read-only rule source (reverse-proxyable). State (SQLite, login and router
files) lives in the `vault-data` volume at `/var/lib/vault-edit`, and
`./data/rule-set` is bind-mounted for `local` mode; SMB/SFTP-direct NAS setups
add `extra_hosts`.

Two constraints: `SINGBOX_VERSION` must be ≤ the router version (`.srs`
compat), and the non-root `vault` user cannot write `/etc` — so `.env` must
point `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` into the writable volume or
logins reset on every restart. **Not production-verified**; bare metal is what
prod uses.

## VPS deployment path (no local script)

VPSes are deployed **from the console**, not from a repo script: the service
picks a sing-box package from the cache by the VPS's arch/libc, uploads over
SSH, runs the server script, verifies, and writes the resulting masque-client
endpoint into the shared pool — see [Remote VPS Management](../concepts/remote-vps.md).

## Secrets rule

`VAULT_KEY` only via env (`/etc/vault-edit.env` 0600 or `.env`,
gitignored); nothing sensitive in repo or wiki. Rotation requires syncing
env + all router configs (the historical key leak makes rotation an open item
— runbook §7).

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions above in depth.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
- [Remote VPS Management](../concepts/remote-vps.md) — the console-driven VPS path.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — what must never ship.
