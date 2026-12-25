---
type: operations
title: Deployment & Release Units
description: How each independently releasable unit ships — deploy_service.sh (Go binary + systemd unit + env file, restarts), deploy_console.sh (Angular build + Monaco, whole-directory swap, no restart), deploy_web.sh (public homepage to the NAS), the scripts/check.sh post-deploy gate, the admin-host state the service owns (env file, login.json, SQLite, sing-box version cache), router onboarding, the docker-compose alternative, the console-driven VPS path, and the no-secrets-in-repo rule.
tags: [deployment, release-units, systemd, docker, router-onboarding]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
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
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Deployment & Release Units

There are exactly three independently releasable units: the Go service, the Angular console, and the public homepage on the NAS. Router-side sing-box configuration is a configuration item, not a release unit, and rule-set bucket *content* is runtime data on the NAS that is published through the service (`POST /publish` from the console, or `scripts/publish.sh`) — never by a deploy script.

`docs/deploy.md` is the authoritative manual (topology, full env table, upgrade/rollback tables, containers); `docs/runbook.md` §3 is the day-to-day version. Hostnames, IPs and credentials below are placeholders (`<admin-host>`, `<nas>`, `<bucket>`).

## The three release units

| Unit | Script | Ships | Post-deploy checks (service and console scripts exit non-zero on any mismatch) |
|---|---|---|---|
| Go service | `deploy_service.sh` (needs `ROUTER_PW`, `VAULT_KEY`) | cross-compiled linux/amd64 binary, systemd unit, `/etc/vault-edit.env` (0600); **restarts** the service | `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, keyed `/edit/` 200, keyed Monaco loader 200, keyed `/rule-set/<bucket>.json` 200, `/publish` without key → 401 |
| Console | `deploy_console.sh` (needs `ROUTER_PW`) | `ng build --base-href=/edit/` output, whole-directory swap of `PAGE_DIR`, Monaco `min/vs` when its `VERSION` stamp changed; **no restart** | login-gate trio + `/publish` 401; with `VAULT_KEY`: keyed `/edit/` 200, loader 200, `/rule-set/<bucket>.json` 200, the `main-*.js` referenced by the served `index.html` → 200; without it: unauthenticated loader → 302 |
| Public homepage | `deploy_web.sh` | `web/index.html` → NAS share (`NAS_DST` overrides) | prints the homepage status code (no hard assert); NAS nginx keeps file handles ~1 min, so allow 1–2 min before judging |

### `deploy_service.sh` — backend (restarts the service)

1. Cross-compiles `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w"` in `service/`.
2. Stages the binary, `service/vault-edit.service`, a generated `vault-edit.env` (`VAULT_KEY` plus any exported `SHARE_MODE` / `SMB_*` / `SFTP_*` / `PUBLIC_BASE`), and a 0600 file holding the sudo password.
3. Uploads **everything in one `scp`** and installs in **one `ssh`** — repeated `sshpass` handshakes get cut by `sshd`; every remote call is wrapped in a 4-attempt retry. The sudo password is fed to `sudo -S` from that 0600 temp file on stdin and removed afterwards; it never appears in `argv`.
4. Remote install backs up the current binary to `/usr/local/bin/vault-edit.bak-<ts>`, installs `/usr/local/bin/vault-edit` (0755), creates the page/static dirs under `/usr/local/share/vault-edit`, installs the unit to `/etc/systemd/system/vault-edit.service` and the env file to `/etc/vault-edit.env` (0600, root:root), then `systemctl daemon-reload && systemctl restart vault-edit`.
5. Asserts `/health` 200, `/login` 200, unauthenticated `/edit/` → 302 (the login gate), keyed `/edit/` 200, keyed `/static/monaco/vs/loader.js` 200 (a **404 before the console has ever been deployed** is expected), keyed `/rule-set/<bucket>.json` 200, and `/publish` with no key → 401.

The `/publish` 401 is the direct evidence that the publish channel's authentication is intact and that `VAULT_KEY` reached the env file; the keyed 200s prove the login gate still lets the script channel through (`X-Vault-Key` is a login-gate bypass). The script no longer uploads pages, so running it for a front-end-only change restarts the service for nothing.

### `deploy_console.sh` — Angular console + Monaco (no restart)

`MONACO_VERSION` is pinned in the script; a missing `node_modules` triggers `npm ci`; the build is `npx ng build --base-href=/edit/` and must produce `index.html`. Monaco's `min/vs` is extracted from `npm pack monaco-editor@<MONACO_VERSION>` (pack cached in `/tmp/monaco-pack`, unpacked to `/tmp/monaco-vendor-<version>`) and uploaded only when the remote `<STATIC_DIR>/monaco/VERSION` differs — the first deploy therefore needs npm registry access, later runs are local-only.

Remote install backs `PAGE_DIR` up to `edit.bak-<ts>`, empties it, unpacks the tar and `chmod -R a+rX`; for Monaco it moves the old `vs` to `vs.bak-<ts>`, unpacks and stamps `VERSION`. **The Go service is not restarted**: `servePage` serves any existing regular file under `/edit/` and otherwise falls back to `index.html` (both `no-store` + `noindex`), so swapping the directory on disk takes effect immediately. Replacing only `index.html` would break the content-hashed `main-*.js` assets.

Assertions: `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, `/publish` without key → 401; then, **only if `VAULT_KEY` is exported**, keyed `/edit/` 200, keyed loader 200, keyed `/rule-set/<bucket>.json` 200, and the `main-*.js` entry scraped from the served `index.html` → 200. Without `VAULT_KEY` it asserts the unauthenticated loader → 302 instead and skips the authenticated checks.

### `deploy_web.sh` — public homepage

Copies `web/index.html` to the NAS rule share (`NAS_DST` overrides the default mount path) and aborts if the share is not mounted. The probe uses a cache-busting query, but NAS nginx holds file handles for about a minute, so re-probe after 1–2 minutes before treating a stale page as a failure. The console is never published to the NAS: the public directory holds only the sanitised homepage, `rule-set/` and the dashboard, and `<public>/edit/` must stay 404.

### macOS gotcha

`deploy_console.sh` aborts on macOS's `/bin/bash` 3.2 under a UTF-8 locale: with `set -u`, the full-width parenthesis in `（$MONACO_VERSION）` on line 31 makes bash 3.2 swallow the paren's first byte into the variable name (`unbound variable`). Prefix `LC_ALL=C LANG=C`. It fails before the upload step, so the live host is untouched; the permanent fix (writing `${MONACO_VERSION}`) is a pending one-liner in a release-chain script. Backup timestamps (`edit.bak-<ts>`, `vault-edit.bak-<ts>`) are in the **admin host's** timezone, not the operator's.

## Post-deploy gate: `scripts/check.sh`

`scripts/check.sh` is the whole-link check to run after any deploy. It is credential-optional — no env vars = basic gate; `LOGIN_PW=` adds the login-flow assertions; `VAULT_KEY=` adds the router clash_api/CORS assertions — and exits non-zero when any line is ✗. Its four sections:

1. **Console + login gate** — unauthenticated `/edit/` → 302 on both console entries, `/login` 200 with an HTML content type, API without key → 401, `/publish` without key → 401, unauthenticated Monaco loader → 302, unauthenticated `/share/health` → 401 (pages redirect, APIs answer 401 — the `loginWantsHTML` split). With `LOGIN_PW`: login POST → 302, logged-in `/edit/` 200, the referenced `main-*.js` 200, loader 200, `/share/health` 200 whose JSON must have both `file` and `http` green, then `/logout` → 302 and the page gated again.
2. **Public boundary** — `<public>/edit/` must 404, `<public>/` 200, and three sample buckets `*.srs` 200.
3. **Both routers' clash_api** — `/version` with the bearer key, and CORS preflight for the two console origins must return `Access-Control-Allow-Origin` (the legacy dashboard origin is reported as information only).
4. **Bucket channel** — the `/share/health` file + public-URL detail.

Payload shapes and the rollback tables live in [Health Checks & Rollback](health-checks-and-rollback.md).

## State files the service owns on the admin host

| File / dir | Purpose |
|---|---|
| `/etc/vault-edit.env` (0600, root:root) | `VAULT_KEY` plus optional storage/route vars, injected via the unit's `EnvironmentFile=` |
| `/etc/vault-edit/login.json` (0600, dir 0700; `LOGIN_FILE`) | single-password login gate: password, session secret, session days. Created on first start with the default password; unreadable / unparsable / empty password ⇒ **fail-closed** (random non-persisted password, page login impossible) while `/health` and the `X-Vault-Key` script channel keep working |
| `/etc/vault-edit/sbm.db` + `-wal`/`-shm` (0600, dir 0700; `DB_FILE`) | SQLite state: `kv`, `routers`, `publish_log`, `apply_log`, `vps`, `vps_update_log`. Legacy `routers.json` / `share.json` are import-once migration sources |
| `/var/lib/vault-edit/singbox/` (0700; `SINGBOX_CACHE`) | sing-box release cache for router/VPS deploys: `<version>/<upstream tarball>` plus `<arch>[-<variant>].meta.json` (sha256, source mirror, size, timestamp; 0600) |
| `<PAGE_DIR>` = `/usr/local/share/vault-edit/edit`, `<STATIC_DIR>` = `/usr/local/share/vault-edit/static` | console artifacts and Monaco; written by the deploy scripts, read by the service |

The unit itself (`service/vault-edit.service`) runs `ExecStart=/usr/local/bin/vault-edit` with `EnvironmentFile=/etc/vault-edit.env`, `Restart=always`, `RestartSec=3` — so the env file is only read at process start, and changing `VAULT_KEY` or any other env var requires a restart.

Version-cache env vars the service expects: `SINGBOX_CACHE` (default `/var/lib/vault-edit/singbox`), `SINGBOX_MIRRORS` (comma-separated download-mirror prefixes tried in order; a trailing empty entry is the direct-download fallback and must not be dropped on networks where github.com times out) and the optional `SINGBOX_GH_TOKEN`, which only raises the GitHub tag-list rate limit (the list is cached in memory for 10 minutes). Rollout of a cached binary to routers and VPSes is the [sing-box Version Upgrade](../workflows/singbox-version-upgrade.md) workflow.

## Router onboarding

`scripts/install_openwrt_singbox.sh` bootstraps a fresh OpenWrt/GL.iNet router from the dev machine (nothing needs to be pre-installed on the router): it probes arch / OpenWrt / free space on `/opt` (needs ≥ 60 MB), downloads the **musl** sing-box package (OpenWrt is musl; the default glibc build will not run) with an optional `GH_PROXY` mirror, and installs the layout the service's `/router/*` defaults expect — binary `/opt/sing-box/sing-box`, procd init script `/etc/init.d/sing-box`, config `/etc/sing-box/config.json`. An existing binary is kept as `sing-box.bak-<ts>`. `SINGBOX_VERSION` defaults to 1.14.4 and must stay ≤ the router-side version (`.srs` format compatibility); `RULES_BASE` defaults to `https://rules.example.com/rule-set/` for the built-in template.

A router added later joins the fleet by pointing its `route.rule_set[]` remote URLs at the same buckets and adding the exact console origins to `access_control_allow_origin` (plus `access_control_allow_private_network: true`) — exact `scheme://host:port`, never a CIDR. The full CORS model is in [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

## Docker alternative (`docs/deploy.md` §11)

`docker compose up -d --build` builds one Alpine image from the repository root containing the Go service, the Angular console, Monaco and a sing-box compiler (`SINGBOX_VERSION`, `GH_PROXY`, `MONACO_VERSION`, `NODE_IMAGE`, `GO_IMAGE` are build args). `env_file: .env` supplies `VAULT_KEY` (required; `.env` is gitignored, `data/` too) plus any storage selection; ports are `9099` (console + `/publish` + `/router/*`, internal only) and `9098` (read-only rule source, the one to reverse-proxy); `vault-data` is mounted at `/var/lib/vault-edit` for SQLite/`routers.json`/`share.json`/login config, and `./data/rule-set` bind-mounts the `local`-mode bucket directory; `extra_hosts` is where a direct SMB/SFTP route to the NAS goes.

Two container-only constraints: the image runs as the non-root user `vault`, so `/etc` is not writable — `LOGIN_FILE` (and `DB_FILE` / `ROUTERS_FILE`) must point into the `vault-data` volume, otherwise the service still starts but `loadLogin()` cannot persist and every restart drops all logged-in browsers while the password stays the default; and the runtime is musl, so the image pulls the `-musl` sing-box build. `HEALTHCHECK` probes `/health` every 30 s (that path is login-exempt). **The admin host in production uses the bare-metal path above; the container path is not production-verified** — prove it on a test host first.

## VPS deployment path (no local script)

VPSes are deployed **from the console**, not from a repository script: the service probes the host, picks a sing-box package from the admin-host version cache by the VPS's arch/libc, uploads it over SSH, runs the server script, verifies the result, and records the generated `masque-client` endpoint in the VPS ledger entry (`nodeJson`). The shared node pool then projects ledger entries read-only as `vps:<host>` items, so the ledger stays the single source of truth for managed nodes. See [Remote VPS Management](../concepts/remote-vps.md) and [Persistence & SQLite](../concepts/persistence-sqlite.md).

## Secrets rule

`VAULT_KEY` travels only through the environment: the 0600 `/etc/vault-edit.env` on the admin host, or a gitignored `.env` for containers — never in the repository, the binary, `argv`, or this wiki. `scripts/publish.sh` follows the same rule (`VAULT_KEY` from env only, bucket name restricted to the `rs-*` / `bard-domains` whitelist, local JSON syntax pre-check, body assembled in a temp file so the content never lands on the command line). Rotation is not just an env edit: it is routers' `clash_api.secret` → `/etc/vault-edit.env` → restart `vault-edit` → restart each router's sing-box → re-enter the key in the console. Rotation is still an open item because an old key reached a public repository's commit history (runbook §7); the practical rule is that nothing sensitive is ever committed.

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units, hosts and their mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions and backups in depth.
- [sing-box Version Upgrade](../workflows/singbox-version-upgrade.md) — the version cache and binary rollout.
- [Testing & Verification](../testing/verification.md) — the gates before a deploy.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the login gate, `X-Vault-Key`, router CORS.
- [Persistence & SQLite](../concepts/persistence-sqlite.md) — `DB_FILE`, tables and migrations.
- [Remote VPS Management](../concepts/remote-vps.md) — the console-driven VPS path.
- [Publish a Rule Bucket](../workflows/publish-rule-bucket.md) — the release channel for bucket content.
