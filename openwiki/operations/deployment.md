---
type: operations
title: Deployment & Release Units
description: How code reaches the three runtime locations — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative, and router onboarding.
tags: [deployment, systemd, docker, release-units, monaco, onboarding]
---

# Deployment & Release Units

## The three units and their scripts

| Unit | Script | Target | Post-conditions (script asserts) |
|---|---|---|---|
| Go service | `deploy_service.sh` | `/usr/local/bin/vault-edit` + systemd unit + `/etc/vault-edit.env` | `/health` 200, `/edit/` 200, `/static/` (404 pre-console is fine), `/rule-set/index` 200, `/publish` without key 401 |
| Angular console | `deploy_console.sh` | `/usr/local/share/vault-edit/edit/` + Monaco `min/vs` → `static/monaco/vs` | `/edit/` 200, hashed entry js 200, `/static/monaco/vs/loader.js` 200, `/publish` 401 |
| Public homepage | `deploy_web.sh` | NAS `WebEdit/index.html` | homepage 200 (nginx ~1 min cache may lag) |

Usage: `ROUTER_PW='<admin sudo pw>' [VAULT_KEY='<clash secret>'] scripts/deploy_*.sh`.
Secrets only via env → `/etc/vault-edit.env` 0600 (or gitignored `.env`);
nothing sensitive in repo or wiki. deploy_service backs up the old binary
(`vault-edit.bak-<ts>`); deploy_console backs up the whole page dir
(`edit.bak-<ts>`, timestamp is admin-host timezone — don't misread it as
"very old") and **never restarts the Go service**.

## Deployment gotchas that affect scripts

- **macOS**: `LC_ALL=C LANG=C` prefix before `deploy_console.sh` — under
  UTF-8 locales bash 3.2 swallows a byte of the full-width `）` next to
  `$MONACO_VERSION` into the variable name, `set -u` aborts (before
  upload, so production is safe).
- **Monaco** `min/vs` laid once per VERSION (skipped when the remote
  VERSION file matches); needs the full tree including json worker.
- Angular output is hashed multi-file with `--base-href=/edit/` — the
  deploy replaces the whole remote dir (backup → wipe → extract) because
  overwriting only `index.html` breaks hashed asset references.
- Single scp + single ssh per deploy (repeated sshpass handshakes get
  cut).

## Docker path (alternative, not yet production-proven)

`docker compose up -d --build` builds sbm/vault-edit with sing-box +
Monaco inside; ports 9099 (internal) / 9098 (publicly proxyable); volume
`vault-data` for SQLite. `.env` needs `VAULT_KEY` and — because the
container runs non-root with read-only `/etc` — **`LOGIN_FILE`,
`DB_FILE`, `ROUTERS_FILE` must point into `/var/lib/vault-edit/`** or
every restart logs everyone out and the password resets to default.
`SINGBOX_VERSION` build arg must be ≤ router-side versions (`.srs`
format compatibility; musl static build inside the Alpine image).

## Router onboarding

`scripts/install_openwrt_singbox.sh` pushes sing-box + procd init script
+ config with matching paths (`/opt/sing-box`, `/etc/init.d/sing-box`,
`/etc/sing-box/config.json`) so `/router/*` can manage it immediately.
New routers join by (1) pointing remote rule-set URLs at the same
buckets, (2) adding the exact page origins to
`access_control_allow_origin` (+ `access_control_allow_private_network`),
(3) `sing-box check` + restart, (4) registering SSH credentials via
`/router/credentials` (host must be in the `ROUTER_HOSTS` whitelist).
musl variant is mandatory on OpenWrt/GL.iNet — the default glibc package
fails with "not found".

## Related pages

- [System Overview & Topology](../architecture/overview.md) — what lands where.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the post-deploy assertions.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the env/whitelist coupling.
- [Testing & Verification](../testing/verification.md) — what to run before shipping.
