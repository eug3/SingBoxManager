---
type: operations
title: Deployment & Release Units
description: How code reaches the three runtime locations — deploy_service.sh (Go binary plus systemd plus env), deploy_console.sh (Angular build plus Monaco, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative, and router onboarding.
tags: [deployment, release-units, deploy-scripts, docker-compose, router-onboarding]
---

# Deployment & Release Units

| Unit | Script | Target | Post-conditions asserted |
|---|---|---|---|
| Go service | `deploy_service.sh` | `/usr/local/bin/vault-edit` + systemd + `/etc/vault-edit.env` | /health 200, /edit/ 200, /static/ 200, bucket json 200, /rule-set/index 200, publish without key 401 |
| Angular console | `deploy_console.sh` | `/usr/local/share/vault-edit/edit/` (+ Monaco to `/static/monaco/vs`) | /edit/ 200, loader.js 200, hashed entry js 200, /publish 401 without key |
| Public homepage | `deploy_web.sh` | NAS `WebEdit/index.html` | homepage 200 (nginx ~1 min cache) |

Console deploys **never restart the Go service**; service deploys never
ship pages. Output hashing (`outputHashing: "all"`) means the deploy
must replace the whole remote directory (backup → wipe → extract) —
overwriting only index.html breaks hashed asset references.

## Operational gotchas that affect deploys

- **macOS**: prefix `LC_ALL=C LANG=C` before `deploy_console.sh`, or it
  aborts in a UTF-8 locale before upload (bash 3.2 + `set -u` quirk;
  runbook pit 17).
- Monaco `min/vs` is vendored once per `MONACO_VERSION` (remote VERSION
  file short-circuits re-upload; cache in /tmp).
- Scripts deliberately use **one scp + one ssh** — repeated handshakes
  trip sshd/dropbear limits.
- Secrets rule: `VAULT_KEY` only via env (`/etc/vault-edit.env` 0600 or
  gitignored `.env`); nothing sensitive in repo or wiki.

## Router onboarding

`scripts/install_openwrt_singbox.sh` pushes sing-box (musl variant) +
procd init script + config from the dev machine with paths matching the
management defaults (`/opt/sing-box`, `/etc/init.d/sing-box`,
`/etc/sing-box/config.json`), so `/router/*` can manage it immediately.
A new router then joins by pointing its remote rule-set URLs at the
same buckets and adding the exact page origins to
`access_control_allow_origin`. The console's version manager can also
upgrade sing-box on enrolled routers — see the dedicated page.

## Docker alternative (deploy.md §11)

`docker compose up -d --build` builds one image (Angular console +
Monaco + Go service + sing-box compiler), ports 9099/9098, `vault-data`
volume for SQLite. Production runs bare-metal; the container path is
unvalidated in prod. Known container quirks: non-root `vault` user →
point `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` into the mounted volume or
logins reset every restart; `SINGBOX_VERSION` must be ≤ router-side
(srs format evolves forward); Alpine needs the musl sing-box build.

## sing-box version management

The console's 「⤓ 版本管理」 tab (version-pane + version.go) handles
binary upgrades: 99 downloads official releases (mirror prefixes
`SINGBOX_MIRRORS`, github unreachable directly), caches per
version+arch (`SINGBOX_CACHE`), then per-router deploys upload → verify
runs and version matches → **gzip** backup (`.prev.gz`; a router had
only 145 MB free) → atomic `mv` (never `cat >` a running binary —
Text file busy) → check config with the new binary → restart → health.
Libc mismatch is enforced server-side: OpenWrt/GL.iNet need **musl**,
glibc builds fail with not-found. Failures auto-rollback from the gz.

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and targets.
- [Health Checks & Rollback](health-checks-and-rollback.md) — post-deploy assertions and recovery.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — env/rotation rules.
- [Testing & Verification](../testing/verification.md) — what to run before deploying.
