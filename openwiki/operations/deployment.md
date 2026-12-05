---
type: operations
title: Deployment & Release Units
description: How code reaches the three runtime locations — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco, no service restart), deploy_web.sh (public homepage to NAS) — plus the container alternative, the post-deploy gate in check.sh, router onboarding, and the state files the service owns.
tags: [deployment, release-units, systemd, docker, router-onboarding]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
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
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Deployment & Release Units

## The three release units

There are exactly three units that can be released independently; the router side is configuration, not a build artifact.

| Unit | Script | Target | Post-conditions the script asserts |
|---|---|---|---|
| Go service | `deploy_service.sh` (needs `ROUTER_PW`, `VAULT_KEY`) | cross-compile linux/amd64 → `/usr/local/bin/vault-edit` + unit + `/etc/vault-edit.env` (0600) → `systemctl restart` | `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, `/edit/` with key 200, Monaco loader with key 200, `/rule-set/rs-tg.json` 200, `/publish` without key → 401 (any mismatch → non-zero exit) |
| Console | `deploy_console.sh` (needs `ROUTER_PW`; `VAULT_KEY` optional) | `ng build --base-href=/edit/` → whole-directory replace of pageDir (backup first), Monaco `min/vs` vendored per `VERSION` | always `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, `/publish` without key 401; with `VAULT_KEY` also `/edit/` 200, Monaco loader 200, the `main-*.js` scraped from the live `index.html` 200, `/rule-set/rs-tg.json` 200; without it the unauthenticated loader must be 302. **No service restart** |
| Public homepage | `deploy_web.sh` | `web/index.html` → NAS `<规则共享目录>/index.html` | a single `curl` of the homepage printing its status code — nothing is asserted, so allow 1–2 min for the NAS nginx handle cache |

The two deploy scripts are deliberately disjoint: the service script only ships the backend and no longer uploads pages, so running it for a frontend-only change just restarts the service for nothing. Rule-bucket *content* is in neither script — it is runtime data on the NAS, published through the console's 「保存并发布」 (`POST /publish`) or `scripts/publish.sh` (which validates the JSON locally, then POSTs `{"bucket","content"}` with `X-Vault-Key`; the bucket name is whitelisted client-side to match the server's `bucketRe`).

```mermaid
flowchart TD
  Dev["developer machine"] -->|"deploy_service.sh"| Svc["cross compile linux amd64"]
  Svc -->|"one scp"| Adm["admin host 99"]
  Adm -->|"install then systemctl restart"| Bin["/usr/local/bin/vault-edit"]
  Adm --> Env["/etc/vault-edit.env 0600"]
  Dev -->|"deploy_console.sh"| Build["ng build plus Monaco min vs"]
  Build -->|"tar upload, no restart"| Page["/usr/local/share/vault-edit/edit"]
  Dev -->|"deploy_web.sh"| Nas["NAS index.html"]
  Console["console POST /publish or publish.sh"] -->|"compile srs, write pair"| Nas
  Nas -->|"routers pull every 60s"| Routers["sing-box on each router"]
```
The release paths: the two admin-host units, the NAS homepage, and the publish channel that fills the buckets the routers pull.

macOS gotcha: prefix `LC_ALL=C LANG=C` before `deploy_console.sh` —
bash 3.2 + UTF-8 locales abort the script at step 2 (before upload),
with `MONACO_VERSION…: unbound variable`; agent/cron environments that
inject `LANG=C.UTF-8` trigger it every time. Backup timestamps are in the
admin host's timezone (EDT), so don't misread an older backup as newer.

## State files the service owns on the admin host

| File / dir | Purpose |
|---|---|
| `/etc/vault-edit.env` (0600) | `VAULT_KEY` injection via systemd `EnvironmentFile` |
| `/etc/vault-edit/login.json` (0600, dir 0700) | login-gate password + session secret; auto-created with the default password on first start (`LOGIN_FILE` overrides) |
| `/etc/vault-edit/sbm.db` (+ `-wal`/`-shm`, 0600) | SQLite: kv, routers, vps, publish_log, apply_log, vps_update_log (`DB_FILE` overrides) |
| `/var/lib/vault-edit/singbox/<ver>/` (0700) | sing-box release cache for router/VPS deploys (`SINGBOX_CACHE`), with `*.meta.json` (sha256, source mirror) |

Two permissions details are load-bearing rather than cosmetic. The SQLite directory is forced to 0700 and the main db plus its `-wal`/`-shm` sidecars to 0600, because the sidecars copy the permissions that existed when they were created — an earlier 0755 directory left `sbm.db-wal` world-readable with the last written router password in it (`service/db_perm_test.go` pins this). The sing-box cache directory is created 0700 and each `<arch>.meta.json` 0600, since the cache holds downloaded packages and their provenance.

`/etc/vault-edit/routers.json` and `/etc/vault-edit/share.json` still exist as env-overridable paths (`ROUTERS_FILE`, `SHARE_CONFIG`) but are **first-start migration sources only**: once the db is populated, credentials and storage config are read from SQLite and the old files are left untouched for rollback.

## Startup and login-gate semantics that shape deploy triage

`VAULT_KEY` missing is the service's only fatal startup condition (`log.Fatal` in `main`); SQLite, the rule-bucket share and the read-only file port all fail with a warning and the service keeps serving, so the triage order is always: key injection first, then `/health` and `/share/health`. This matters most in containers, where a non-root user cannot write `/etc` — the service starts fine but the login config cannot be persisted.

The login gate itself never aborts startup either: a missing `LOGIN_FILE` is created with the default password, while an unreadable/corrupt/empty-password file is **fail-closed** (a random password that is never written to disk, so page login always fails while `X-Vault-Key` scripts keep working). A valid `X-Vault-Key` bypasses the gate, which is why every deploy script can assert with the header instead of a session.

## Post-deploy gate: scripts/check.sh

Both deploy scripts assert only their own unit. `scripts/check.sh` is the whole-chain gate, and it is tiered by what you pass it:

- **Always** — console `/health` body; unauthenticated `/edit/` → 302 on both the LAN and EasyTier entries; `/login` 200 with `text/html`; `/router/config` without a key → 401; `/publish` without key → 401; unauthenticated Monaco loader → 302 and `/share/health` → 401 (the `loginWantsHTML` split); public `/edit/` → **404**, public `/` 200, and the three sample buckets `rs-tg`/`rs-media`/`bard-domains` `.srs` 200.
- **`LOGIN_PW=…`** — login POST → 302, then logged-in `/edit/` 200, the `main-*.js` from the page 200, Monaco loader 200, `/share/health` 200 plus a JSON structure dump of its `file` and `http` channels, and the logout round-trip (the `-c` jar write-back is required, otherwise the old cookie produces a false negative).
- **`VAULT_KEY=…`** — each router's clash_api `GET :9090/version` with the bearer key (printed as an informational code), and CORS preflight for the exact page origins (`http://192.168.31.99:9099`, `http://10.1.1.99:9099`) must return `Access-Control-Allow-Origin`; the legacy `http://192.168.31.8:888` origin is reported but not enforced.

Exit code is 0 only when nothing failed, and every line prints what it expected.

## Router onboarding

`scripts/install_openwrt_singbox.sh` pushes sing-box (musl variant —
OpenWrt/GL.iNet are musl, and `/opt` needs ≥60 MB free) + procd init
script + initial config with paths matching the `/router/*` defaults
(`/opt/sing-box/sing-box`, `/etc/init.d/sing-box`,
`/etc/sing-box/config.json`, the same constants `router_ssh.go` uses).
An existing config is never overwritten — the staged one lands as
`config.json.new` — and the old binary is kept as `sing-box.bak-<ts>`.
Its self-check asserts the process is alive, the version prints, `sing-box check`
passes, `:9090` is listening, and `/etc/rc.d/S99sing-box` exists (enabled at boot);
any failure exits non-zero.

New routers join by pointing remote rule-set URLs at the same buckets and adding
the exact page origins to `access_control_allow_origin` (plus
`access_control_allow_private_network: true`). Origins must be exact
`scheme://host:port` strings — a CIDR is silently ineffective. Note the
console's own allowed origins live in `service/config.go` `allowOrigins`,
not in the environment, so a non-default console address needs a rebuild.

## Docker alternative (docs/deploy.md §11)

`docker compose up -d --build` builds Go + Angular + Monaco + sing-box
compiler into one Alpine image (build context must be the repo root).
Build args (`SINGBOX_VERSION` default `1.14.4`, `GH_PROXY`, `MONACO_VERSION`,
`NODE_IMAGE`, `GO_IMAGE`) are overridden under `build.args`. `env_file: .env`
supplies `VAULT_KEY` (required) and storage selection; 9099 is the
admin/publish/router port (internal only) and 9098 the read-only rule source
(safe to reverse-proxy outward). `vault-data` holds the SQLite state at
`/var/lib/vault-edit`, and `./data/rule-set` is bind-mounted for `local`-mode
buckets; SMB/SFTP direct-to-NAS needs `extra_hosts`. Key constraints:
`SINGBOX_VERSION` ≤ router version (.srs compat); the runtime is musl, so the
image pulls the `-musl` sing-box build; the non-root `vault` user can't write
`/etc` — so `.env` must point `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` into the
`vault-data` volume (`/var/lib/vault-edit`), or logins reset on every restart.
**Not production-verified**; bare metal is what prod uses.

## VPS deployment path (no local script)

VPSes are deployed **from the console**, not from a repo script: the
service picks a sing-box package from the 99 cache by the VPS's
arch/libc, uploads over SSH, runs the server script, verifies, and
writes the resulting masque-client endpoint into the shared pool —
see [Remote VPS Management](../concepts/remote-vps.md).

## Secrets rule

`VAULT_KEY` only via env (`/etc/vault-edit.env` 0600 or `.env`,
gitignored); nothing sensitive in repo or wiki. Rotation requires
syncing env + all router configs (the historical key leak makes
rotation an open item — runbook §7).

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions above in depth.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
- [Remote VPS Management](../concepts/remote-vps.md) — the console-driven VPS path.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — what must never ship.
