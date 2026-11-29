---
type: operations
title: Deployment & Release Units
description: How code reaches the three runtime locations — deploy_service.sh (Go binary + systemd + env), deploy_console.sh (Angular build + Monaco, no service restart), deploy_web.sh (public homepage to NAS), the docker-compose alternative, and router onboarding.
tags: [deployment, release-units, systemd, docker, router-onboarding]
---

# Deployment & Release Units

## The three release units

| Unit | Script | Target | Post-conditions (script asserts) |
|---|---|---|---|
| Go service | `deploy_service.sh` (needs `ROUTER_PW`, `VAULT_KEY`) | cross-compile linux/amd64 → `/usr/local/bin/vault-edit` + unit + `/etc/vault-edit.env` (0600) → systemd restart | `/health` 200, `/edit/` 200, `/rule-set/*.json` 200, `/publish` no key → 401 |
| Console | `deploy_console.sh` (needs `ROUTER_PW`) | `ng build --base-href=/edit/` → whole-directory replace of pageDir (backup first), Monaco `min/vs` vendored per `VERSION` | `/edit/` 200, entry js 200, Monaco loader 200; **no service restart** |
| Public homepage | `deploy_web.sh` | `web/index.html` → NAS | homepage 200 (nginx ~1 min cache) |

macOS gotcha: prefix `LC_ALL=C LANG=C` before `deploy_console.sh` —
bash 3.2 + UTF-8 locales abort the script (before upload; a
`${MONACO_VERSION}` fix is pending). Backup timestamps are in the
admin host's timezone.

## Router onboarding

`scripts/install_openwrt_singbox.sh` pushes sing-box (musl variant —
OpenWrt/GL.iNet are musl) + procd init script + initial config with
paths matching `/router/*` defaults (`/opt/sing-box`,
`/etc/init.d/sing-box`, `/etc/sing-box/config.json`). New routers
join by pointing remote rule-set URLs at the same buckets and adding
the exact page origins to `access_control_allow_origin` (plus
`access_control_allow_private_network: true`).

## Docker alternative (docs/deploy.md §11)

`docker compose up -d --build` builds Go + Angular + Monaco + sing-box
compiler into one Alpine image. Key constraints: `SINGBOX_VERSION` ≤
router version (.srs compat); non-root user can't write `/etc` — so
`.env` must point `LOGIN_FILE`/`DB_FILE`/`ROUTERS_FILE` into the
`vault-data` volume, or logins reset on every restart. **Not
production-verified**; bare metal is what prod uses.

## Secrets rule

`VAULT_KEY` only via env (`/etc/vault-edit.env` 0600 or `.env`,
gitignored); nothing sensitive in repo or wiki. Rotation requires
syncing env + all router configs (the historical key leak makes
rotation an open item — runbook §7).

## Related pages

- [System Overview & Topology](../architecture/overview.md) — the units and mapping.
- [Health Checks & Rollback](health-checks-and-rollback.md) — the assertions above in depth.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — what must never ship.
