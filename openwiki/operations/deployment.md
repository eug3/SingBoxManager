---
type: operations
title: Deployment & Release Units
description: How the four independent release units ship — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular + Monaco static replace, no service restart), deploy_web.sh (public homepage to NAS), and rule buckets published through the console — plus the docker-compose alternative, router onboarding, and the console-driven VPS path.
tags: [deployment, release-units, systemd, docker, router-onboarding]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Deployment & Release Units

There are three deployable release units (Go service, Angular console,
public homepage) plus one piece of **runtime data that is never
deployed from the repo**: rule-bucket contents. Router configuration
is configuration, not a build artifact. Only the Go service unit
restarts a service; see [docs/deploy.md](../../docs/deploy.md) §0,
§3–§5 and §8.

```mermaid
flowchart TD
    SVC["Go service: scripts/deploy_service.sh"] -->|cross-compile, one scp, sudo install, restart| HOST["admin host: /usr/local/bin/vault-edit + systemd"]
    CON["Angular console: scripts/deploy_console.sh"] -->|ng build, whole-directory replace| PAGE["pageDir on admin host: static files"]
    WEB["Public homepage: scripts/deploy_web.sh"] -->|single file copy| NAS["NAS: WebEdit/index.html"]
    PUB["Rule buckets: console Publish or scripts/publish.sh"] -->|POST /publish validates and compiles| NASB["NAS rule-set bucket files"]
    CON -.->|no service restart| HOST
    HOST -.->|serves PAGE directly| PAGE
```

*The three scripts target different destinations; only `deploy_service.sh`
touches systemd, and rule buckets are published as data rather than shipped
as repository artifacts.*

## The four release paths

| Path | Entrypoint | Target | Post-conditions asserted |
|---|---|---|---|
| Go service | `scripts/deploy_service.sh` (needs `ROUTER_PW`, `VAULT_KEY`) | cross-compile linux/amd64 → `/usr/local/bin/vault-edit` + unit + `/etc/vault-edit.env` (0600) → systemd restart | `/health` 200, `/login` 200, unauthenticated `/edit/` → 302, plus key-gated page/bucket checks when `VAULT_KEY` is set |
| Console | `scripts/deploy_console.sh` (needs `ROUTER_PW`; `VAULT_KEY` optional) | `ng build --base-href=/edit/` → whole-directory replace of `PAGE_DIR` (backup first); Monaco `min/vs` vendored per `VERSION` | `/login` 200, unauthenticated `/edit/` → 302, `/publish` no key → 401; with `VAULT_KEY`: `/edit/`, loader, sample bucket and hashed `main-*.js` all 200 (**no service restart**) |
| Public homepage | `scripts/deploy_web.sh` | `web/index.html` → NAS | homepage response code printed (nginx ~1 min cache) |
| Rule buckets | console "Save and Publish" (`POST /publish`) or `scripts/publish.sh` | validates JSON + sing-box compile, writes NAS buckets | none via deploy scripts; routes pull within ~60 s |

### Go service (`deploy_service.sh`)

The script cross-compiles in `service/` with
`GOOS=linux GOARCH=amd64 CGO_ENABLED=0`, stages the binary, unit, generated
env and a 0600 sudo-password file, and uploads them in **one** `scp`
(consecutive sshpass handshakes get throttled). A remote `sudo -S` install
backs up the old binary as `vault-edit.bak-<ts>`, installs the unit and the
0600 root-owned env, runs `systemctl daemon-reload && systemctl restart
vault-edit`, then asserts health. `sshpass` and `go` are required locally
([deploy_service.sh](../../scripts/deploy_service.sh)). The systemd unit
itself injects the env via `EnvironmentFile=/etc/vault-edit.env` and uses
`Restart=always` ([vault-edit.service](../../service/vault-edit.service)).

With the login gate in place, the post-deploy checks are:
`/health` 200, `/login` 200, unauthenticated `/edit/` → 302 (redirect to
login), then — **always sent with `X-Vault-Key: $VAULT_KEY`** —
`/edit/` 200, `/static/monaco/vs/loader.js` 200 and
`/rule-set/rs-tg.json` 200, plus `/publish` without a key → 401. Any
mismatch sets a failure flag and the script exits non-zero
([deploy_service.sh](../../scripts/deploy_service.sh)). The old
assertions "`/edit/` 200 without a key" and "Monaco loader 404 before the
first console deploy" no longer hold: key-gated checks bypass the login
gate, and the login gate redirects anonymous page/static requests.

### Console (`deploy_console.sh`)

`cd web/console && npx ng build --base-href=/edit/` produces hashed,
multi-file output; the remote install script backs up the whole `PAGE_DIR`
as `edit.bak-<ts>`, clears it, unpacks the archive and `chmod -R a+rX` it.
Overwriting only `index.html` would leave the hashed `main-*.js` files
404ing. No service restart is needed: Go's `servePage` serves a regular
file if present and otherwise falls back to `index.html`, with
`Cache-Control: no-store`, so a disk swap takes effect immediately
([deploy_console.sh](../../scripts/deploy_console.sh),
[files.go](../../service/files.go)).

Monaco uses `/usr/local/share/vault-edit/static/monaco/VERSION` as an
idempotency gate: if it already matches the script's `MONACO_VERSION`
(0.57.0), the upload is skipped; otherwise the full npm
`monaco-editor` `min/vs` tree is packed and installed. The editor needs the
whole tree (including workers such as `language/json/json.worker.js`),
not just `editor.main.js`. Changing Monaco means editing `MONACO_VERSION`
and re-running. Validation checks `/health`, `/login`, anonymous `/edit/`
→ 302 and `/publish` → 401; when `VAULT_KEY` is supplied it additionally
checks key-authenticated `/edit/`, the Monaco loader, the sample bucket,
and the `main-*.js` entry extracted from the live `index.html`
([deploy_console.sh](../../scripts/deploy_console.sh)).

**macOS gotcha:** prefix `LC_ALL=C LANG=C` before the script — the bundled
bash 3.2 in a UTF-8 locale aborts at step 2 before any upload (the backup
timestamps use the admin host's timezone). See the runbook's page/service
release notes ([runbook.md](../../docs/runbook.md) §3).

### Public homepage (`deploy_web.sh`)

A single-file copy `web/index.html` → `NAS_DST/index.html` (default
`/Volumes/HddShare/WebEdit`), aborting if the mount is absent, then a
`curl` of the homepage reports the status code. NAS nginx holds file
handles for about a minute, so a just-deployed page may briefly be stale;
wait 1–2 minutes or probe repeatedly. The management console is **not**
public — `https://rules.example.com/edit/` must return 404
([deploy_web.sh](../../scripts/deploy_web.sh)).

### Roles are disjoint

`deploy_service.sh` ships only the backend and does not upload pages, so
running it for a frontend-only change needlessly restarts the service.
Rule-bucket content is not in any deploy script: it is published through
the console "Save and Publish" (`POST /publish`) or
`scripts/publish.sh` CLI (which validates JSON locally, sends bucket +
content with `X-Vault-Key`, and relies on server-side structure checks and
sing-box compilation before writing the NAS)
([publish.sh](../../scripts/publish.sh),
[runbook.md](../../docs/runbook.md) §3).

## State files the service owns on the admin host

| File / dir | Purpose |
|---|---|
| `/etc/vault-edit.env` (0600) | `VAULT_KEY` injection via systemd `EnvironmentFile`; also optional share-mode and NAS settings |
| `/etc/vault-edit/login.json` (0600, dir 0700) | login-gate password + session secret; auto-created with the default password on first start (`LOGIN_FILE` overrides). A corrupt/empty config is **fail-closed**: random non-persisted password, page login refused, but `/health` and key-driven publish still work |
| `/etc/vault-edit/sbm.db` (+ `-wal`/`-shm`, 0600) | SQLite: kv, routers, publish/apply logs, vps, vps_update_log (`DB_FILE` overrides); legacy `share.json`/`routers.json` are one-time migration sources |
| `/var/lib/vault-edit/singbox/<ver>/` (0700) | sing-box release cache for router/VPS deploys (`SINGBOX_CACHE`), with `*.meta.json` (sha256, source mirror) |

`VAULT_KEY` is the only fatal startup condition: missing key triggers
`log.Fatal`. SQLite, share and files-port initialization failures only log
warnings — the service stays up in a degraded state and surfaces problems
through `/health` and `/share/health`, which the health checks assert on
([main.go](../../service/main.go),
[login.go](../../service/login.go)).

## Router onboarding

`scripts/install_openwrt_singbox.sh` pushes sing-box (musl variant —
OpenWrt/GL.iNet are musl) plus a procd init script and an initial config
using the same paths as the `/router/*` defaults (`/opt/sing-box`,
`/etc/init.d/sing-box`, `/etc/sing-box/config.json`; an existing config is
preserved, a new one staged as `config.json.new`). Its self-test asserts
process alive, executable version, `sing-box check`, `:9090` listening and
`/etc/rc.d/S99sing-box` enabled
([install_openwrt_singbox.sh](../../scripts/install_openwrt_singbox.sh)).
New routers join at the configuration level: point `route.rule_set[]`
(`type: remote`, `format: binary`) at the same bucket URLs and add the
**exact** page origins (`protocol://host:port`, never a CIDR) to
`access_control_allow_origin` plus
`access_control_allow_private_network: true`. The standard config-change
action is backup → `sing-box check` → `/etc/init.d/sing-box restart`
([deploy.md](../../docs/deploy.md) §6).

## Docker alternative

`docker compose up -d --build` builds a single Alpine image containing
Go + Angular + Monaco + the sing-box compiler; it is an alternative to
the bare-metal scripts and is **not production-verified** (production uses
bare metal). Key constraints:

- `SINGBOX_VERSION` must be ≤ the router version (the `.srs` binary format
  is only downward-compatible; a newer compiler may produce files the
  router cannot load); `${GH_PROXY}` and `MONACO_VERSION` are build args.
- The container runs as non-root `vault`, which cannot write `/etc` — so
  `.env` must point `LOGIN_FILE`, `DB_FILE` and `ROUTERS_FILE` into the
  `vault-data` volume under `/var/lib/vault-edit`, or logins reset (new
  session secret, all browsers dropped, password back to default) on every
  restart. `.env` is gitignored; `.env.example` holds only variable names
  ([.env.example](../../.env.example),
  [.gitignore](../../.gitignore)).
- Ports: `9099` (console + `/publish` + router/VPS channels, internal only)
  and `9098` (read-only rule-set source, safe to reverse-proxy).
- State (SQLite, routers/login config) lives in the `vault-data` volume;
  `./data/rule-set` is bind-mounted for `local` share mode, and SMB/SFTP
  direct-to-NAS can add `extra_hosts` entries. The image `HEALTHCHECK`
  polls `/health` every 30 s
  ([docker-compose.yml](../../docker-compose.yml),
  [Dockerfile](../../Dockerfile)).

## VPS deployment path (no local script)

VPSes are deployed **from the console**, not from a repo script: the
service probes the VPS, picks a sing-box package from the on-host cache by
arch/libc, uploads it over SSH, runs the server script, verifies, and
writes the resulting masque-client endpoint into the shared pool — see
[Remote VPS Management](../concepts/remote-vps.md) and
[vps_http.go](../../service/vps_http.go).

## Secrets rule

`VAULT_KEY` travels only via env (`/etc/vault-edit.env` 0600 on bare metal,
or gitignored `.env` for containers); it is never in the repo, the binary
or the wiki. The login gate likewise never logs the password and the
router/VPS passwords are stored only in the 0600 state files / SQLite
ledger. Router hostnames and IPs shown here are placeholders.

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions above in depth.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
- [Remote VPS Management](../concepts/remote-vps.md) — the console-driven VPS path.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — what must never ship.
