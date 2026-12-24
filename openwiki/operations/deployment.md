---
type: operations
title: Deployment & Release Units
description: How code reaches each runtime location — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco vendoring, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative and its volume/env constraints, router onboarding, and the state files the service owns on the admin host.
tags: [deployment, release-units, systemd, docker, router-onboarding]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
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
  - id: openwiki-source-e539162a35441b00cb09ea86
    resource: repo://web/console/src/app/app.html
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Deployment & Release Units

Three independently shippable units exist: the Go service, the Angular console
plus Monaco, and the public homepage. Rule-bucket content is **not** one of
them — it is runtime data on the NAS.

```mermaid
flowchart LR
  SRC["repo working copy"] --> SVC["scripts/deploy_service.sh"]
  SRC --> CON["scripts/deploy_console.sh"]
  SRC --> WEB["scripts/deploy_web.sh"]
  SVC -->|"scp batch + sudo install + systemd restart"| BIN["/usr/local/bin/vault-edit and /etc/vault-edit.env"]
  CON -->|"page dir tarball + Monaco min/vs"| PAGE["/usr/local/share/vault-edit/edit and static/monaco/vs"]
  WEB -->|"cp index.html"| NAS["NAS WebEdit/index.html"]
  PAGE -.->|"served from disk per request, no restart"| BIN
```

*Which script writes which runtime path, and whether it restarts the service.*

## The three release units

| Unit | Script | Target | Post-conditions the script asserts |
|---|---|---|---|
| Go service | `scripts/deploy_service.sh` (needs `ROUTER_PW`, `VAULT_KEY`; `go` + `sshpass` on the dev machine) | `GOOS=linux GOARCH=amd64 CGO_ENABLED=0` build → one scp batch (binary, unit, `vault-edit.env`, 0600 sudo-password file, install script) → root install backs up `/usr/local/bin/vault-edit.bak-<ts>`, creates empty `edit/` + `static/` dirs, installs `/etc/vault-edit.env` (0600, `root:root`) and `vault-edit.service`, `systemctl daemon-reload && restart` | `/health` 200 · `/login` 200 · unauthenticated `/edit/` 302 · `/edit/` with `X-Vault-Key` 200 · `/static/monaco/vs/loader.js` with key 200 · `/rule-set/rs-tg.json` with key 200 · `/publish` without key 401 |
| Console | `scripts/deploy_console.sh` (needs `ROUTER_PW`; `npm`, `tar`, `sshpass`) | `npm ci` if needed → `npx ng build --base-href=/edit/` → tar `web/console/dist/console/browser` → Monaco `min/vs` vendored from `npm pack monaco-editor@$MONACO_VERSION` → root install replaces the page directory and (when needed) `static/monaco/vs` | always: `/health` 200, `/login` 200, unauthenticated `/edit/` 302, `/publish` without key 401; only when `VAULT_KEY` is exported: `/edit/` 200, Monaco loader 200, `/rule-set/rs-tg.json` 200, and the `main-*.js` scraped from the live `/edit/` HTML → 200 (otherwise the unauthenticated Monaco loader must be 302). **No service restart.** |
| Public homepage | `scripts/deploy_web.sh` (needs the NAS SMB mount at `NAS_DST`, default `/Volumes/HddShare/WebEdit`) | `cp web/index.html` → NAS | probes `http://192.168.31.8:888/?<ts>`; nginx holds file handles for ~1 min, so a stale page right after the copy is expected |

Both deploy scripts abort non-zero if any assertion fails, and both print the
`/health` JSON at the end. The `/publish` 401 is the direct evidence that the
publish channel's auth is intact and `VAULT_KEY` reached the service.

Failure details that bite:

- The service script asserts Monaco loader **200**, so on a fresh host (or
  before `deploy_console.sh` has ever run) it returns 404 and the script exits
  non-zero even though the backend is healthy. `docs/deploy.md` calls that 404
  normal; re-run the assertions after the console is deployed.
- The console script derives one assertion from the artifact itself: it greps
  `main-[A-Z0-9]*\.js` out of the served `/edit/` and requires that asset to be
  200 — a half-replaced build fails here.
- Backup timestamps (`edit.bak-<ts>`, `vs.bak-<ts>`, `vault-edit.bak-<ts>`,
  `sing-box.bak-<ts>`) come from the admin host's own `date` (historically EDT),
  so don't misread them as old when picking a rollback point.

## Whole-directory replacement, Monaco vendoring, and why no restart is needed

The Angular build is a set of content-hashed files. `deploy_console.sh` therefore
never overlays files: it `cp -a`s the current page dir to `edit.bak-<ts>`, empties
`/usr/local/share/vault-edit/edit`, untars, and `chmod -R a+rX`. Overwriting only
`index.html` would leave the freshly referenced `main-*.js` at 404.

Monaco is vendored, not loaded from a CDN: the script packs
`monaco-editor@$MONACO_VERSION` (hard-coded `MONACO_VERSION="0.57.0"` near the
top of the script), keeps the tarball in `/tmp/monaco-pack` and the extracted
`vs` tree in `/tmp/monaco-vendor-<version>`, and skips the upload entirely when
`/usr/local/share/vault-edit/static/monaco/VERSION` already matches — in that
case the old `vs` is left alone. When it does upload, the previous tree is moved
to `vs.bak-<ts>` and `VERSION` is rewritten; bumping Monaco is therefore "edit
`MONACO_VERSION`, re-run the script". Only the full `min/vs` tree is usable
(the JSON language workers live inside it).

No restart is required because the Go side serves these directories per request:
`/edit/` returns the requested regular file when it exists and otherwise falls
back to `index.html`, with `Cache-Control: no-store` and an `X-Robots-Tag:
noindex` header; `/static/` serves files under `STATIC_DIR` (24 h cache). Swapping
the files on disk takes effect on the next request.

macOS gotcha: run the console script under the C locale —
`LC_ALL=C LANG=C ROUTER_PW='…' scripts/deploy_console.sh`. Line 31 of the script
interpolates `$MONACO_VERSION` immediately before a full-width `）`, and with
`set -u` the system `/bin/bash` 3.2 in a UTF-8 locale swallows the first byte of
that character into the variable name, aborting with `MONACO_VERSION…: unbound
variable`. The abort happens before any upload, so production is untouched; the
durable fix (`${MONACO_VERSION}`) is still pending (runbook pitfall 17).

## Ownership split, and where bucket content comes from

- `deploy_service.sh` ships the backend only and **no longer uploads any page**
  (the page belongs to `deploy_console.sh`). The legacy single-file page
  `web/edit/index.html` is kept as a rollback reference and is **not deployed**
  anywhere; running the service script after a front-end-only change buys
  nothing but a service restart.
- The service restart is the only disruptive step in this pair: the systemd
  restart re-reads `/etc/vault-edit.env` and drops whatever the process was
  holding in memory.
- Rule-bucket content never appears in a deploy script. It is NAS runtime data
  published from the console ("保存并发布" → `POST /publish`) or from the CLI
  `VAULT_KEY=… scripts/publish.sh <bucket> <file.json>`, which validates the JSON
  locally, enforces the bucket-name whitelist (`rs-…` or `bard-domains`, matching
  the server's `bucketRe`), and posts to
  `$CONSOLE` (default `http://192.168.31.99:9099/publish`). Routers pick changes
  up by themselves on their 60 s remote rule-set interval.

## State files the service owns on the admin host

| File / dir | Purpose | Override |
|---|---|---|
| `/etc/vault-edit.env` (0600, `root:root`) | `VAULT_KEY` and storage settings, injected by systemd `EnvironmentFile=` | — (written by `deploy_service.sh`) |
| `/etc/vault-edit/login.json` (0600; dir 0700) | login-gate password, session secret and session days; auto-created with the default password on first start | `LOGIN_FILE` |
| `/etc/vault-edit/sbm.db` (+ `-wal`/`-shm`, all 0600; dir 0700) | SQLite: `kv`, `routers`, `vps`, `publish_log`, `apply_log`, `vps_update_log` | `DB_FILE` |
| `/etc/vault-edit/routers.json` (0600) | router SSH credentials — one-shot migration source into SQLite, then never read again | `ROUTERS_FILE` |
| `/etc/vault-edit/share.json` | legacy storage config — same one-shot migration | `SHARE_CONFIG` |
| `/var/lib/vault-edit/singbox/<version>/` (0700) | cached sing-box release tarballs plus `<arch>[-variant].meta.json` (sha256, download source) for router and VPS deploys | `SINGBOX_CACHE` |

Deployment constraint: `deploy_service.sh` **regenerates** `/etc/vault-edit.env`
from a fixed list (`VAULT_KEY`, then only the non-empty ones of `SHARE_MODE`,
`SMB_ADDR`, `SMB_SHARE`, `SMB_PATH`, `SMB_USER`, `SMB_PASS`, `SFTP_ADDR`,
`SFTP_PATH`, `PUBLIC_BASE`) and installs it over the old file. Any variable added
by hand to that file (`LOGIN_FILE`, `DB_FILE`, `ROUTERS_FILE`, `ROUTER_HOSTS`,
`SINGBOX_*`, `FILES_LISTEN`, …) is silently dropped by the next service deploy.

Only a missing `VAULT_KEY` is a fatal startup condition (`log.Fatal`). Everything
else — SQLite, the rule-bucket share, the extra file listener — logs a warning
and keeps running, surfacing its state through `/health` and `/share/health`;
login config problems fail closed (random unpersisted password) rather than
exiting. That ordering drives triage: check secret injection first, then the
health endpoints.

## Router onboarding

`scripts/install_openwrt_singbox.sh` prepares a router with nothing preinstalled.
Driven from the dev machine (`ROUTER` required; optional `ROUTER_PW` for password
auth, `ROUTER_USER`, `PORT`, `SINGBOX_VERSION`, `CONFIG_JSON`, `RULES_BASE`,
`GH_PROXY`), it probes the CPU architecture (`x86_64`→amd64, `aarch64`→arm64,
`armv7l`→armv7; anything else aborts), warns if the box is not OpenWrt-family
(the init script is procd), refuses to continue below 60 MB free on `/opt`, and
backs up an existing install to `sing-box.bak-<ts>` (config untouched). It
downloads the **musl** variant (OpenWrt/GL.iNet are musl; the default official
package is glibc-linked) into `.temp/`, then pushes:

- `/opt/sing-box/sing-box` — the binary,
- `/etc/init.d/sing-box` — procd init script,
- `/etc/sing-box/config.json` — supplied config or a minimal built-in template.

Those paths match the `/router/*` defaults (`ROUTER_SINGBOX`, `ROUTER_INIT`,
`ROUTER_CONFIG`), so a freshly installed router is immediately manageable from
the console. Additional routers join by pointing their remote rule-set URLs at
the same buckets and adding the exact page origins (`scheme://host:port`) to
`access_control_allow_origin` together with
`access_control_allow_private_network: true` — see
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

## Docker alternative

`docker compose up -d --build` (from the repo root) is the alternative to the two
bare-metal scripts. `env_file: .env` supplies `VAULT_KEY` (required; `.env` and
`data/` are gitignored) plus storage/directory choices. Published ports are
`9099:9099` (console + `/publish` + `/router/*`, internal only) and `9098:9098`
(read-only rule-set source, the one safe to reverse-proxy). State lives in the
`vault-data` volume at `/var/lib/vault-edit` (SQLite, `routers.json`,
`share.json`, `login.json`); `./data/rule-set` is bind-mounted for `local`
storage mode and can be dropped when using SMB/SFTP; `extra_hosts` exists for
reaching the NAS directly in smb/sftp mode.

Container constraints that bite:

- The image runs as the non-root user `vault`, so `/etc` is not writable. The
  Dockerfile `ENV` already relocates `LOGIN_FILE`, `DB_FILE`, `ROUTERS_FILE`,
  `SHARE_CONFIG` and `SINGBOX_CACHE` into `/var/lib/vault-edit` (the volume), and
  `.env.example` restates `LOGIN_FILE` as the one to watch. If a path is left
  outside a writable volume the service still starts, but `loadLogin()` cannot
  persist the file and falls back to an in-memory default password with a random
  session secret — every container restart logs all browsers out and the password
  stays default.
- Build args matter for `.srs` compatibility: `SINGBOX_VERSION` (default
  `1.14.4`) must be **≤ the router-side version**; `GH_PROXY` prefixes the
  sing-box download; `MONACO_VERSION`, `NODE_IMAGE`, `GO_IMAGE` also exist.
- The runtime base is Alpine (musl), hence the `-musl` sing-box download.
- A `HEALTHCHECK` hits `/health` every 30 s; there is no systemd.
- **Not production-verified** — the 99 host runs the bare-metal pair from the
  scripts above.

## VPS deployment path (no local script)

VPSes are deployed **from the console**, not from a repo script: the service
picks a sing-box package from the version cache by the VPS's arch/libc, uploads
over SSH, runs the server script, verifies, and writes the resulting
masque-client endpoint into the shared pool — see
[Remote VPS Management](../concepts/remote-vps.md).

## Post-deploy full-chain check

`scripts/check.sh` is the post-release sweep (exit 0 all green, 1 otherwise, each
line printing its expected value). With no credentials it asserts: both console
entries (LAN and the virtual-LAN address) answer unauthenticated `/edit/` with
302, `/login` is 200 and `text/html`, `/router/config` without a key is 401,
`/publish` without a key is 401, the unauthenticated Monaco loader is 302 and
unauthenticated `/share/health` is 401; publicly, `/edit/` must be **404**, `/`
200 and the three sample buckets (`rs-tg`, `rs-media`, `bard-domains`) `.srs` 200.

Two optional knobs widen it:

- `LOGIN_PW=…` performs a real login (POST → 302) and then requires `/edit/` 200,
  the referenced `main-*.js` 200, Monaco loader 200, `/share/health` 200 with a
  JSON check that both the file channel and the public URL are ok, `/logout` 302
  and `/edit/` back to 302. The same `/share/health` payload drives the console's
  top-bar status dot, which the console polls every 30 s.
- `VAULT_KEY=…` checks both routers: `/version` with a Bearer key, and a CORS
  preflight returning `Access-Control-Allow-Origin` for the two page origins. The
  legacy `http://192.168.31.8:888` origin is only reported as information (it
  stays in the router whitelist but the Go service no longer serves it).

Details of the assertion matrix live in
[Health Checks & Rollback](health-checks-and-rollback.md).

## Secrets rule

`VAULT_KEY` only via env (`/etc/vault-edit.env` 0600, or the gitignored `.env`);
nothing sensitive in the repo or the wiki. Rotating it requires syncing the env
file and every router's `clash_api` secret — the historical key leak makes
rotation an open item (runbook §7).

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions above in depth.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
- [Storage & ShareFS](../concepts/storage-sharefs.md) — the SMB/SFTP/local backends behind the buckets.
- [Remote VPS Management](../concepts/remote-vps.md) — the console-driven VPS path.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — what must never ship.
