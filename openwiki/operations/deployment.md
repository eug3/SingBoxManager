---
type: operations
title: Deployment & Release Units
description: How code ships — deploy_service.sh (Go binary plus systemd and env), deploy_console.sh (Angular build plus Monaco, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative, router onboarding and admin-host state files, and post-deploy assertions. CI that regenerates this wiki is not a release unit.
tags: [deployment, release-units, systemd, docker, router-onboarding]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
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
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Deployment & Release Units

The release pipeline has exactly three independently deployable units: the Go
service, the Angular console, and the public homepage on NAS. Routers are
configuration targets, not build artifacts — see the
[System Overview & Topology](../architecture/overview.md) for the topology.
All hostnames and IPs below are documentation placeholders.

## The three release units

| Unit | Script | Target | Post-conditions the script asserts |
|---|---|---|---|
| Go service | `scripts/deploy_service.sh` (needs `ROUTER_PW`, `VAULT_KEY`) | cross-compile linux/amd64 → `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` (0600) → `systemctl restart` | `/health` 200, `/login` 200, unauthenticated `/edit/` 302, `/edit/` 200 with key, Monaco loader 200 with key, `/rule-set/<bucket>.json` 200 with key, `/publish` without key 401; any mismatch → nonzero exit |
| Console | `scripts/deploy_console.sh` (needs `ROUTER_PW`; optional `VAULT_KEY`) | `npx ng build --base-href=/edit/` → whole-directory replace of `PAGE_DIR` (backup first), Monaco `min/vs` vendored per `VERSION` | `/health` 200, `/login` 200, unauthenticated `/edit/` 302, `/publish` without key 401; with `VAULT_KEY`: `/edit/` 200, Monaco loader 200, `/rule-set/*.json` 200, `main-*.js` entry 200; **no service restart** |
| Public homepage | `scripts/deploy_web.sh` | `web/index.html` → NAS WebEdit directory | homepage status printed (nginx ~1 min file-handle cache) |

The service script no longer uploads pages — that is the console script's job.
Running `deploy_service.sh` for a frontend-only change just restarts the Go
service for nothing. Rule-bucket **content** is in neither script: it is
published through the console's "save and publish" (`POST /publish`) or the
`scripts/publish.sh` CLI, and is runtime data on the NAS, not a repo artifact.

## Go service release: `deploy_service.sh`

The pipeline is: cross-compile `GOOS=linux GOARCH=amd64 CGO_ENABLED=0` from
`service/` → one `scp` batch (binary, `service/vault-edit.service`, generated
env, install script, and a 0600 sudo-password file) → remote `sudo` install
(backup `vault-edit.bak-<ts>`, then install) → `systemctl daemon-reload` and
`systemctl restart vault-edit` → the assertion block below. One scp batch is
deliberate: repeated `sshpass` handshakes get throttled by sshd; the sudo
password is piped from a 0600 temp file into `sudo -S`, never placed in argv.
The systemd unit loads `EnvironmentFile=/etc/vault-edit.env` and restarts the
service with `Restart=always`.

`VAULT_KEY` reaches the process only through the environment: the script writes
it into `/etc/vault-edit.env` and installs it with `install -m 0600 -o root -g
root`. It never enters the repo or the binary (`.env` is gitignored;
`.env.example` keeps only variable names). The script does **not** manage the
login-password file `/etc/vault-edit/login.json` — the service creates it with
the default password on first start.

The post-deploy assertions (all through `curl` to `192.168.31.99:9099`) are:

- `/health` 200 and `/login` 200;
- `/edit/` returns 302 when unauthenticated, 200 with `X-Vault-Key`;
- `/static/monaco/vs/loader.js` 200 with key, `/rule-set/rs-tg.json` 200 with
  key (before the console is first deployed, the Monaco path can legitimately
  be 404);
- `/publish` without a key returns 401 — direct evidence that the publish
  auth gate is intact and `VAULT_KEY` was injected correctly.

A failed assertion sets `fail=1`, and the script exits nonzero after printing
"部署完成但检查有失败项". This is a focused deploy smoke test; the full
link-by-link health check is `scripts/check.sh` (see
[Health Checks & Rollback](health-checks-and-rollback.md)).

## Console release: `deploy_console.sh`

The script builds `npx ng build --base-href=/edit/` (running `npm ci` if
`node_modules` is absent), tars the whole `web/console/dist/console/browser`
output, and vendors the entire `min/vs` tree of `monaco-editor@0.57.0`
(`npm pack` cached under `/tmp/monaco-pack`). On the host, the remote install
script backs up the page directory to `edit.bak-<ts>`, clears it, unpacks the
new files, and `chmod -R a+rX`. Whole-directory replacement is mandatory:
Angular output is a hashed multi-file set, so overwriting only `index.html`
leaves `main-*.js` at 404 and a white screen.

Monaco is idempotent by a remote `static/monaco/VERSION` file: if it matches
the script's `MONACO_VERSION`, upload is skipped; otherwise `vs` is moved to
`vs.bak-<ts>` and the new tree is unpacked, and `VERSION` is rewritten. Changing
Monaco means changing `MONACO_VERSION` and re-running; the editor needs the
full `min/vs` (including `language/json/json.worker.js`), not just
`editor.main.js`.

**No Go service restart happens** — the console script never calls systemctl.
The Go `servePage` handler serves an existing regular file under `/edit/`
directly and otherwise falls back to `index.html` (SPA routing), with
`Cache-Control: no-store`; replacing the files on disk takes effect
immediately. The script's assertions mirror this: `/health` 200, `/login` 200,
unauthenticated `/edit/` 302, `/publish` without key 401, and, when a
`VAULT_KEY` is supplied, `/edit/` 200, Monaco loader 200, a sample
`/rule-set/*.json` 200, and the `main-*.js` entry scraped from the live
`index.html` returning 200. Without a key, the authenticated checks are
skipped and the loader must redirect (302) instead — use `VAULT_KEY=...` to
enable them.

macOS gotcha: prefix `LC_ALL=C LANG=C` before `deploy_console.sh`. The
system's bash 3.2 under a UTF-8 locale aborts at step 2 (`$MONACO_VERSION`
followed by a full-width parenthesis trips `set -u` as an unbound variable);
the abort happens before any upload, so production is untouched. A permanent
`${MONACO_VERSION}` fix is pending. Backup timestamps use the admin host's
timezone (historically EDT), which differs from the operator's local time.

## Public homepage release: `deploy_web.sh`

This is a single-file copy of `web/index.html` into the NAS WebEdit directory
(default `NAS_DST=/Volumes/HddShare/WebEdit`). It aborts if the mount point is
missing, then curls the homepage and prints its status. NAS nginx has about a
one-minute file-handle cache, so wait 1–2 minutes or probe repeatedly before
asserting the new content. The console is not on the public site: public
`/edit/` must stay 404.

## Post-deploy full check: `scripts/check.sh`

The deploy scripts' assertion blocks are smoke tests. `scripts/check.sh` is
the full health check; exit code is 0 only when every line is green, and each
line prints its expectation. It has four sections:

- **Console auth** — unauthenticated `/edit/` → 302 on both LAN and EasyTier
  entries, `/login` 200 with HTML content type, API without key → 401,
  `/publish` without key → 401, Monaco loader → 302, `/share/health` → 401.
  With `LOGIN_PW`, it logs in, checks page/assets/Monaco/`/share/health` 200,
  parses the `/share/health` JSON (file + http channels), and verifies the
  logout cycle.
- **Public boundary** — public `/edit/` 404, homepage 200, sample `.srs`
  buckets (`rs-tg`, `rs-media`, `bard-domains`) 200.
- **Routers** — `/version` with the key, and CORS preflight ACAO for the exact
  page origins (legacy `:888` shown as informational only).
- **Bucket channel** — `/share/health` file + http, which is also the console
  top-bar status-dot source.

## State files the service owns on the admin host

| File / dir | Purpose |
|---|---|
| `/etc/vault-edit.env` (0600) | `VAULT_KEY` injection via systemd `EnvironmentFile` |
| `/etc/vault-edit/login.json` (0600, dir 0700) | login-gate password + session secret; auto-created with the default password on first start (`LOGIN_FILE` overrides); a corrupt/unreadable file fails closed rather than reverting to the default password |
| `/etc/vault-edit/sbm.db` (+ `-wal`/`-shm`, 0600, dir 0700) | SQLite: `kv`, `routers`, `publish_log`, `apply_log`, `vps`, `vps_update_log` (`DB_FILE` overrides) |
| `/etc/vault-edit/routers.json`, `/etc/vault-edit/share.json` | legacy one-time migration sources for router SSH credentials and storage config; once in SQLite, only read on first import (`ROUTERS_FILE` / `SHARE_CONFIG` override the paths) |
| `/var/lib/vault-edit/singbox/<ver>/` (0700) | sing-box release cache for router/VPS deploys (`SINGBOX_CACHE`), with `*.meta.json` (sha256, source mirror) |

`VAULT_KEY` missing is the only fatal startup condition (`log.Fatal` in
`main`). SQLite, share, and file-port initialization failures only log a
warning — the service stays up in a degraded mode and surfaces the problem
through `/health` and `/share/health`. That sets the troubleshooting order:
first verify key injection, then read the health endpoints.

## Docker alternative (docs/deploy.md §11)

`docker compose up -d --build` builds Go + Angular + Monaco + the sing-box
compiler into one Alpine image (`sbm/vault-edit`). The compose file publishes
`9099:9099` (console + publish + router channels, internal only) and
`9098:9098` (read-only rules, safe to reverse-proxy), sources `VAULT_KEY` and
`SHARE_MODE` from the gitignored `.env`, and puts SQLite, login config,
`routers.json`, `share.json` and the sing-box cache in the `vault-data` volume
at `/var/lib/vault-edit`; `./data/rule-set` is a bind mount for local-mode
buckets. SMB/SFTP direct-to-NAS setups can add `extra_hosts` entries (the file
contains a placeholder, not real hosts).

Key constraints: `SINGBOX_VERSION` must be ≤ the routers' version for `.srs`
compatibility; the image runs as non-root `vault`, so `.env` must point
`LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` into the writable volume (the image's
defaults already do) or logins reset on every restart. **Not
production-verified**; bare metal (the scripts above) is what production uses.

## Router onboarding

`scripts/install_openwrt_singbox.sh` pushes the musl sing-box variant
(OpenWrt/GL.iNet are musl) plus a procd init script and an initial config to
paths matching the `/router/*` defaults (`/opt/sing-box`, `/etc/init.d/sing-box`,
`/etc/sing-box/config.json`); it self-checks process, `sing-box check`, `:9090`
listening, and autostart. New routers join by pointing remote rule-set URLs at
the same buckets (`type: remote`, `format: binary`, `update_interval: 1m`) and
adding the **exact** page origins to `access_control_allow_origin` (plus
`access_control_allow_private_network: true`) — CIDR origins do not work.
Config changes follow backup → `sing-box check` → restart (roughly 1–2 s of
interruption). See the [Health Checks & Rollback](health-checks-and-rollback.md)
page for backup naming and recovery.

## VPS deployment path (no local script)

VPSes are deployed **from the console**, not from a repo script: the service
picks a sing-box package from the cache by the VPS's arch/libc, uploads over
SSH, runs the server script, verifies, and writes the resulting masque-client
endpoint into the shared pool — see
[Remote VPS Management](../concepts/remote-vps.md).

## Secrets rule

`VAULT_KEY` lives only in the environment (`/etc/vault-edit.env` 0600 on bare
metal, `.env` for containers, both gitignored); nothing sensitive goes into
the repo or this wiki. Rotation requires syncing the env file and all router
clash secrets (the historical key leak makes rotation an open item — runbook
§7). For the full auth and CORS model, see
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

## OpenWiki CI is not a release unit

`.github/workflows/openwiki-update.yml` regenerates this wiki: it runs
`openwiki code --update --print` on a schedule (21:00 UTC) or manual dispatch
and opens a PR on `openwiki/update`. It stages only `openwiki/`, `AGENTS.md`,
itself, and optionally `CLAUDE.md` — never deploy artifacts. It is CI tooling
for documentation, unrelated to the three release units above.

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions above in depth.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
- [Remote VPS Management](../concepts/remote-vps.md) — the console-driven VPS path.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — what must never ship.
