---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface — /health and /share/health payloads, scripts/check.sh link-by-link assertions, router-side backup naming and rollback procedures, and the top recurring failure modes with their fixes.
tags: [health-checks, rollback, check-sh, failure-modes, backups, observability]
---

# Health Checks & Rollback

## The two health endpoints

**`/health`** (main.go) self-checks: share mode/readiness, page/static
dirs, files-port address, `dbOK`/`dbError`, routers file presence,
share file count/error. Degraded services answer 200 with the problem
fields set — the warn-not-exit philosophy made visible.

**`/share/health`** (share_health.go) probes the two things the storage
layer owns: the file channel (List + Stat a sample — mode/files/sample
size/ms) and the public URL (GET with cache-buster, ≤1 MB read —
status/bytes/ms). Consumers: the console's top-bar status dot (30 s
cycle) and check.sh's bucket section.

## check.sh's four sections

1. **Console dual entries + login gate** — unauthenticated /edit/ must
   302 to /login, /login 200, API without key 401, /publish without key
   401, Monaco/static gated; with `LOGIN_PW`: login → page 200 →
   find+fetch hashed `main-*.js` → loader.js/share/health 200 → logout
   round-trip.
2. **Public boundary** — public `/edit/` **404**, homepage 200, sample
   buckets (`rs-tg/rs-media/bard-domains`) 200.
3. **Routers (with `VAULT_KEY`)** — /version 200 per router, ACAO
   present for both page origins, absent for unknown; legacy origin
   reported informationally.
4. **Bucket channel** — via the logged-in /share/health payload parsed
   and asserted in-shell.

## Failure modes → fixes (README + runbook)

| Symptom | Cause / fix |
|---|---|
| 401 in a backend page | missing key — fill backend or global key |
| `Failed to fetch` / no ACAO | router CORS whitelist lacks the **exact** origin (never CIDR); page moved → update all routers |
| `/edit/` blank, `main-*.js` 404 | partial upload — replace the whole directory (hashed output) |
| Monaco missing | `/static/monaco/vs` not vendored (needs full min/vs incl. workers) |
| rules not taking effect | hash-unchanged (touch ≠ change) / inside the 60 s window / NAS write failed — check router log `update rule-set` |
| EasyTier peers ok but unreachable | Socat `udp→tcp4` misconfig poisoning the data plane → `dest_proto=udp4`, clear socat processes, restart |
| sing-box silently down | OOM kill + procd respawn exhausted — `ubus call service list` shows exit_code 137; grab `logread -f` immediately (main router's logd keeps ~64 K) |

## Backup & rollback conventions

| What | Backup | Restore |
|---|---|---|
| router config | `config.json.bak-<ts>-before-apply` (automatic in apply) | `cp` back + `/etc/init.d/sing-box restart` |
| sing-box binary | `sing-box.prev.gz` (gzip — overlay space) | `gzip -dc` → chmod → `mv` → restart, or redeploy old version from page |
| console assets | `edit.bak-<ts>` on the admin host (**admin-host timezone** — don't misread as ancient) | `cp -a edit.bak-<ts>/. edit/` |
| Go binary | `vault-edit.bak-<ts>` per deploy | `cp` back + systemctl restart |
| rule buckets | re-publish old content, or restore NAS files | republish |

`apply_log` rows (host/changed/shas/backup/ms) are the forensics source
when reconstructing what happened.

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts that make these backups.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the health probe internals.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the automatic backup/rollback channel.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
