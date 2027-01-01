---
type: operations
title: Deployment & Release Units
description: The three independently releasable units (Go service, Angular console + Monaco, public homepage), what each deploy script actually builds, uploads and asserts, the env vars and state files they touch, the docker-compose alternative, and the OpenWrt router installer defaults.
tags: [deployment, release-units, systemd, docker, router-onboarding]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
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
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Deployment & Release Units

Code reaches production through three independently releasable units — the Go
service, the Angular console (plus the vendored Monaco editor), and the public
homepage on the NAS — each with its own script. Rule-bucket *content* is not
part of any release unit: it is runtime data published through the service
itself. Two deployment paths exist: the bare-metal scripts (what production
uses) and a single-image `docker compose` alternative that is **not verified in
production**.

Hostnames below are placeholders (`console.lan` = admin host, `nas.lan` = NAS,
`router-a.lan` = router, `rules.example.com` = public rule prefix). The scripts
themselves hardcode the real SSH target and probe URLs rather than reading them
from env.

## The three release units

| Unit | Script | Inputs | Target on `console.lan` | Post-conditions (script asserts) |
|---|---|---|---|---|
| Go service | `scripts/deploy_service.sh` | `ROUTER_PW`, `VAULT_KEY` | `/usr/local/bin/vault-edit`, `/etc/systemd/system/vault-edit.service`, `/etc/vault-edit.env` (0600) → `systemctl restart` | `/health` 200, `/login` 200, unauthenticated `/edit/` 302, `/edit/` 200 + Monaco loader 200 + `/rule-set/rs-tg.json` 200 (all with `X-Vault-Key`), `/publish` without key 401 |
| Console | `scripts/deploy_console.sh` | `ROUTER_PW` (`VAULT_KEY` optional) | `/usr/local/share/vault-edit/edit/` (whole-directory replace), `/usr/local/share/vault-edit/static/monaco/vs/` | `/health` 200, `/login` 200, unauthenticated `/edit/` 302, `/publish` 401; with `VAULT_KEY`: `/edit/` 200, Monaco loader 200, `/rule-set/json` 200, `main-*.js` referenced by live `index.html` 200 — otherwise unauthenticated Monaco loader 302 |
| Public homepage | `scripts/deploy_web.sh` | `NAS_DST` (optional) | `<NAS rule share>/index.html` via a mounted SMB share | homepage URL returns 200 (probed once; nginx holds a ~1 min handle cache) |

```mermaid
flowchart TD
  SRC["repo: service/ + web/console + web/index.html"] --> SVC["scripts/deploy_service.sh"]
  SRC --> CON["scripts/deploy_console.sh"]
  SRC --> WEB["scripts/deploy_web.sh"]
  SVC --> BIN["/usr/local/bin/vault-edit + vault-edit.service + /etc/vault-edit.env 0600"]
  BIN --> RESTART["systemctl restart vault-edit"]
  CON --> EDITDIR["PAGE_DIR whole-dir replace (edit.bak-ts)"]
  CON --> MONACO["STATIC_DIR/monaco/vs + VERSION"]
  WEB --> HOME["NAS index.html (nginx ~1min cache)"]
  RESTART --> ASSERT["HTTP assertions on console.lan:9099"]
  EDITDIR --> ASSERT
  ASSERT --> CHECK["scripts/check.sh full-chain audit"]
```

The diagram shows which artifact each script writes and which post-deploy
assertions gate it. No script runs the repository's test suites: the only gate
is a successful compile/build (`go build`, `ng build`), and the deploy scripts
themselves do not invoke `go test ./...` or `npm run test:ops`.

## Backend: `scripts/deploy_service.sh`

1. **Preflight** — requires `ROUTER_PW` and `VAULT_KEY`, plus `sshpass` and a
   `go` toolchain locally.
2. **Build** — cross-compiles `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build
   -trimpath -ldflags "-s -w"` in `service/`.
3. **Env file** — writes `/etc/vault-edit.env` containing `VAULT_KEY` and only a
   whitelist of optional variables passed through from the caller's environment:
   `SHARE_MODE`, `SMB_ADDR`, `SMB_SHARE`, `SMB_PATH`, `SMB_USER`, `SMB_PASS`,
   `SFTP_ADDR`, `SFTP_PATH`, `PUBLIC_BASE`. Everything else (`LOGIN_FILE`,
   `DB_FILE`, `ROUTERS_FILE`, `SFTP_USER`, `SFTP_PASS`, `SINGBOX_CACHE`, …) is
   **not** forwarded and must be edited on the host or injected some other way.
4. **Upload** — binary, unit file, env file, the sudo password (0600 temp file)
   and an install script go up in a single `scp`; multiple consecutive SSH
   handshakes get dropped, so each SSH/SCP call is retried up to 4 times.
5. **Install** — remote script backs up the previous binary to
   `/usr/local/bin/vault-edit.bak-<ts>`, installs the new one 0755, creates
   `PAGE_DIR` and `STATIC_DIR`, installs the unit and the 0600 root-owned env
   file, then `systemctl daemon-reload` + `systemctl restart vault-edit`. The
   sudo password is fed via `sudo -S < 0600file`, never on argv.
6. **Assertions** — the seven HTTP checks in the table above; any mismatch sets a
   failure flag and the script exits non-zero after printing the `/health` body.

The unit (`service/vault-edit.service`) only does
`EnvironmentFile=/etc/vault-edit.env`, `ExecStart=/usr/local/bin/vault-edit`,
`Restart=always`, `RestartSec=3`, ordered after `network-online.target` and
`remote-fs.target`.

**First-deploy ordering gotcha:** `docs/deploy.md` §3 shows a `✓ /static/monaco
→ 200` line annotated "404 before the frontend is deployed for the first time is
normal", but the script has no such exemption — it requires Monaco loader 200
(with key). On a blank host, deploy the console (or at least the Monaco files)
before or accept a failing backend run.

## Frontend: `scripts/deploy_console.sh`

1. **Build** — `npm ci` if `node_modules` is missing, then
   `npx ng build --base-href=/edit/` in `web/console`; the script aborts if
   `dist/console/browser/index.html` is missing. No console-side test suite is
   run as a gate.
2. **Monaco vendoring** — `MONACO_VERSION="0.57.0"` is pinned in the script. It
   `npm pack`s `monaco-editor@<ver>` (cached in `/tmp/monaco-pack`), extracts
   `package/min/vs` into `/tmp/monaco-vendor-<ver>/vs`, and compares against the
   remote `STATIC_DIR/monaco/VERSION`: if equal the Monaco upload is skipped,
   otherwise the whole `vs` tree is uploaded and any existing `vs` is moved to
   `vs.bak-<ts>`.
3. **Install** — the page tarball is unpacked into `PAGE_DIR` after
   `cp -a` backing the old directory up to `edit.bak-<ts>`; the directory is
   emptied first and `chmod -R a+rX`'d afterwards. A partial overwrite of
   `index.html` alone would 404 the content-hashed bundles, so the replacement is
   whole-directory.
4. **No service restart** — the Go side serves `/edit/` from disk: `servePage`
   returns an existing regular file, otherwise falls back to `index.html`, with
   `Cache-Control: no-store` and `X-Robots-Tag: noindex`. Swapping files on disk
   takes effect immediately.
5. **Assertions** — always: `/health` 200, `/login` 200, unauthenticated
   `/edit/` 302, `/publish` without key 401. Only when `VAULT_KEY` is exported
   does it add `/edit/` 200, Monaco loader 200, `/rule-set/rs-tg.json` 200 and
   the `main-*.js` asset scraped from the live `/edit/` HTML; without
   `VAULT_KEY` it instead asserts the unauthenticated Monaco loader returns 302
   and prints a notice that the authenticated checks were skipped.

**macOS gotcha:** prefix `LC_ALL=C LANG=C` before running it. Line 31 embeds
`$MONACO_VERSION` directly against a full-width `）` while `set -u` is active;
bash 3.2 under a UTF-8 locale swallows the byte into the variable name and
aborts with "unbound variable" — before any upload, so production is untouched.
The durable fix (`${MONACO_VERSION}`) is still pending. Backup timestamps are in
the admin host's timezone.

## Public homepage: `scripts/deploy_web.sh`

Copies `web/index.html` to `$NAS_DST` (default `/Volumes/HddShare/WebEdit`),
i.e. a NAS share mounted on the developer machine — no SSH, no build, no auth
gate. It aborts if the mount point is missing and then probes the public URL
with a cache-busting query string, warning that NAS nginx caches file handles for
about a minute, so a stale 200 is expected right after a deploy.

## What no deploy script ships: rule buckets

Bucket content (`rule-set/*.json` + compiled `.srs`) is runtime data on the NAS,
not a repository artifact. It is produced by the console's "save and publish"
(`POST /publish`, key-authenticated) or by `scripts/publish.sh <bucket> <file>`,
which validates JSON locally, enforces the bucket-name whitelist, sends the
content with `X-Vault-Key` and lets the service compile it with sing-box. The
Go service and the console are therefore mutually exclusive units:
`deploy_service.sh` no longer uploads pages at all, so running it for a
frontend-only change just restarts the service for nothing.

## Env vars each unit requires

| Variable | Needed by | Default in the service | Notes |
|---|---|---|---|
| `VAULT_KEY` | `deploy_service.sh` (required), `deploy_console.sh`/`check.sh` (optional, unlocks authenticated checks) | none — **required at startup** | `/publish` and `/router/*` key; also the routers' clash_api secret |
| `ROUTER_PW` | `deploy_service.sh`, `deploy_console.sh` | — | sudo password on the admin host, written to a 0600 temp file |
| `LISTEN` / `FILES_LISTEN` | service | `:9099` / `:9098` | console+publish+router channel / read-only file port |
| `PAGE_DIR` / `STATIC_DIR` | service | `/usr/local/share/vault-edit/edit` / `.../static` | written by both deploy scripts |
| `LOGIN_FILE` | service | `/etc/vault-edit/login.json` | login gate; created with the default password on first start |
| `DB_FILE` / `ROUTERS_FILE` / `SHARE_CONFIG` | service | `/etc/vault-edit/sbm.db` / `routers.json` / `share.json` | SQLite state + one-shot migration sources |
| `SHARE_MODE` + `SMB_*` / `SFTP_*` / `SHARE_LOCAL_DIR` | service | `smb` with NAS defaults | forwarded by `deploy_service.sh` only for `SHARE_MODE`, `SMB_ADDR/SHARE/PATH/USER/PASS`, `SFTP_ADDR/SFTP_PATH` |
| `PUBLIC_BASE`, `HEALTH_SAMPLE` | service | public rule prefix / `rs-tg.srs` | used by `/share/health` |
| `SINGBOX`, `SINGBOX_CACHE`, `SINGBOX_MIRRORS`, `SINGBOX_GH_TOKEN` | service | `/usr/local/bin/sing-box`, `/var/lib/vault-edit/singbox`, mirror list | `.srs` compilation and version cache |
| `ROUTER_CONFIG`, `ROUTER_SINGBOX`, `ROUTER_INIT`, `ROUTER_CLASH_PORT`, `ROUTER_HOSTS` | service | OpenWrt/GL.iNet layout, port 9090 | router SSH orchestration |
| `NAS_DST` | `deploy_web.sh` | `/Volumes/HddShare/WebEdit` | local mount point |
| `ROUTER`, `ROUTER_USER`, `ROUTER_PW`, `PORT`, `SINGBOX_VERSION`, `CONFIG_JSON`, `RULES_BASE`, `GH_PROXY` | `install_openwrt_singbox.sh` | root, 22, 1.14.4, placeholder rule prefix | router onboarding |

The console page origins (`allowOrigins`) are **not** env vars — they are
hardcoded in `service/config.go`, so changing the console's host or port means
rebuilding the service. Full default table: `docs/deploy.md` §2.

## State files the service owns on the admin host

| File / dir | Purpose |
|---|---|
| `/etc/vault-edit.env` (0600) | `VAULT_KEY` injection via systemd `EnvironmentFile` |
| `/etc/vault-edit/login.json` (0600, dir 0700) | login-gate password + session secret; auto-created with the default password on first start (`LOGIN_FILE` overrides). A corrupt file makes the service **fail-closed** (random password) without exiting |
| `/etc/vault-edit/sbm.db` (+ `-wal`/`-shm`, 0600) | SQLite: kv, routers, publish_log, apply_log, vps, vps_update_log (`DB_FILE` overrides) |
| `/var/lib/vault-edit/singbox/<ver>/` (0700) | sing-box release cache for router/VPS deploys (`SINGBOX_CACHE`), with `*.meta.json` (sha256, source mirror) |

## Router onboarding: `scripts/install_openwrt_singbox.sh`

Pushes sing-box to an OpenWrt/GL.iNet router from the dev machine (nothing needs
to be pre-installed on the router). Inputs: `ROUTER` (required), optional
`ROUTER_PW` (empty → key auth), `ROUTER_USER` (root), `PORT` (22),
`SINGBOX_VERSION` (1.14.4), `CONFIG_JSON`, `RULES_BASE`
(`https://rules.example.com/rule-set/`), `GH_PROXY`.

Gates before touching the router: architecture must map to `amd64`, `arm64` or
`armv7`; a non-OpenWrt OS only warns (the init script is procd); `/opt` must have
≥ 60000 KB free; the downloaded `-musl` tarball must pass `tar tzf` or the cache
is deleted and the script exits.

Installed layout matches the service's `/router/*` defaults, so the router is
immediately manageable from the console: binary `/opt/sing-box/sing-box`
(previous one kept as `sing-box.bak-<ts>`), procd init `/etc/init.d/sing-box`
(`respawn`, `START=99`), config `/etc/sing-box/config.json` (0600) — installed
only when absent; on upgrade the existing config is preserved and the new one
lands at `config.json.new`. `kmod-tun` is attempted but only warns on failure.

Post-checks: `sing-box run` process alive, `sing-box version` runs,
`sing-box check` passes, `:9090` listening, `/etc/rc.d/S99sing-box` enabled. The
fallback config template wires `clash_api` on `0.0.0.0:9090` with a
`CHANGE_ME_CLASH_SECRET` placeholder, `access_control_allow_origin` with
placeholder page origins and `access_control_allow_private_network: true`, plus
two remote binary rule-sets under `RULES_BASE`. New routers join the fleet by
pointing remote rule-set URLs at the same buckets and adding the exact page
origins (`protocol://host:port`) to `access_control_allow_origin`.

## Container alternative (`Dockerfile` + `docker-compose.yml`)

`docker compose up -d --build` (build context = repo root) produces one Alpine
image containing the Go binary, the Angular console, Monaco `min/vs` and a
sing-box compiler binary. Build args: `SINGBOX_VERSION` (default 1.14.4, must be
≤ the router-side version for `.srs` compatibility), `GH_PROXY`,
`MONACO_VERSION` (0.57.0), `NODE_IMAGE`, `GO_IMAGE`. The sing-box download is the
`-musl` variant because the runtime is musl and the default glibc build fails
with "no such file or directory".

Image defaults mirror the bare-metal layout, relocated onto volumes: `LISTEN`
`:9099`, `FILES_LISTEN` `:9098`, `PAGE_DIR`, `STATIC_DIR`, `SINGBOX`, and
`DB_FILE`/`ROUTERS_FILE`/`LOGIN_FILE`/`SINGBOX_CACHE`/`SHARE_CONFIG` all under
`/var/lib/vault-edit`, with `SHARE_MODE=local` and
`SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set`. It runs as non-root user
`vault`, declares both directories as volumes, exposes 9099/9098, and has a
`HEALTHCHECK` hitting `127.0.0.1:9099/health` every 30s.

`docker-compose.yml` loads `.env` via `env_file` (`VAULT_KEY` required; `.env` is
gitignored), publishes `9099:9099` (console/publish/router channel, internal
only) and `9098:9098` (read-only rule source, safe to reverse-proxy), mounts the
`vault-data` volume plus a `./data/rule-set` bind mount for local mode, and
carries a placeholder `extra_hosts` entry for direct SMB/SFTP access to the NAS.

The non-root constraint matters operationally: `/etc` is not writable inside the
container, so `.env` must point `LOGIN_FILE`, `DB_FILE` and `ROUTERS_FILE` into
`/var/lib/vault-edit`; otherwise the service still starts but `loadLogin()` falls
back to an in-memory default password and a random session secret — every
container restart logs all browsers out and the password stays at the default.
**The container path is not production-verified**; the admin host runs the
bare-metal scripts.

## VPS deployment path (no local script)

VPSes are deployed **from the console**, not from a repo script: the service
picks a sing-box package from the admin host's cache by the VPS's arch/libc,
uploads over SSH, runs the server script, verifies, and writes the resulting
masque-client endpoint into the shared pool — see
[Remote VPS Management](../concepts/remote-vps.md).

## Failure triage order

`VAULT_KEY` is the only fatal *initialization* condition: `main` calls
`log.Fatal` when it is empty (a `ListenAndServe` error is the other fatal path).
SQLite open/migration, the read-only file port, the startup share probe and
login-config load all only log warnings, so a sick service still answers
`/health` and `/share/health` — which is why the triage order is: check the key
was injected into `/etc/vault-edit.env`, then read `/health` and
`/share/health` (and run `scripts/check.sh`) rather than assuming the process
failed to start.

## Secrets rule

`VAULT_KEY` only via env (`/etc/vault-edit.env` 0600 or `.env`, gitignored);
nothing sensitive in repo or wiki. Rotation requires syncing the env file plus
all router configs (the historical key leak makes rotation an open item —
runbook §7).

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions above and `check.sh` in depth.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
- [Remote VPS Management](../concepts/remote-vps.md) — the console-driven VPS path.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — what must never ship.
- [Storage Backends & ShareFS](../concepts/storage-sharefs.md) — the `SHARE_MODE` settings the env file forwards.
