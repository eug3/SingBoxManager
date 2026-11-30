---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface — /health and /share/health payloads, scripts/check.sh link-by-link assertions, router-side backup naming and rollback procedures, and the top recurring failure modes with their fixes.
tags: [health-checks, rollback, check-script, failure-modes, backups]
---

# Health Checks & Rollback

## What /health and /share/health expose

`/health` (login-exempt): share mode/readiness, page/static dirs,
files port, `dbOK`, routers file presence — check.sh and deploy
scripts assert on it. `/share/health`: file channel (mode/files/
sample size/ms) + public URL (status/bytes/ms) — the console status
dot's source. New storage code must keep both accurate.

## check.sh's four sections

1. **Console dual entries + auth** — unauthenticated `/edit/` → 302
   to `/login`, `/login` 200 + HTML content-type, API without key →
   401, `/publish` without key → 401, unauthenticated Monaco loader →
   302 and `/share/health` → 401 (pages redirect, APIs answer 401 —
   the `loginWantsHTML` split); with `LOGIN_PW`: login POST → 302,
   logged-in page/`main-*.js` asset/Monaco/`/share/health` 200, the
   `/share/health` JSON structure dump (file + http channels), logout
   cycle (`-c` jar round-trip is required for the logout assertion);
2. **Public boundary** — public `/edit/` must 404, homepage 200,
   sample buckets (`rs-tg`, `rs-media`, `bard-domains`) 200;
3. **Both routers' clash_api** — `/version` with key, the exact CORS
   origins (plus legacy `:888` origin informational check);
4. **Bucket channel** — via `/share/health` file+http parts.
Exit code 0 only when all green; each line prints its expectation.

## Backup naming conventions

| What | Where | Naming |
|---|---|---|
| Router configs | on the router | `config.json.bak-<ts>-before-apply` (apply flow), `-before-write` (no-restart write), `-before-api` (services api enable); older manual: `bak-<date>-before-cors` etc.; DNS takeover: `/root/dhcp.bak-<ts>` + marker `/root/.sbm-dhcp-backup` |
| Console build | admin host | `edit.bak-<ts>` (timestamp is **admin-host timezone**) |
| Go binary | admin host | `vault-edit.bak-<ts>` per deploy |
| sing-box binary | router | `sing-box.prev.gz` (gzip — overlay has ~145 MB free); VPS: `.prev.gz` next to the binary |
| dnsmasq config | router | `/root/dhcp.bak-<ts>` (DNS takeover) |
| Buckets | NAS | re-publish old content, or restore files |

Rollback = restore backup + restart (router) or directory copy
(console, no restart). The shared rules-timeline: rule rollbacks =
re-publish old content or restore NAS files.

## Top recurring failure modes

| Symptom | Cause & fix |
|---|---|
| 401 on backend pages | missing key — fill per-backend or global |
| `Failed to fetch` / no ACAO | router CORS whitelist lacks the **exact** origin (never CIDR) |
| `/edit/` white screen, `main-*.js` 404 | partial upload — hashed assets need whole-directory replace |
| Monaco missing | `STATIC_DIR`/monaco `min/vs` not laid (needs workers, not just editor.main.js) |
| Rules not taking effect | hash unchanged (touch ≠ change), inside the 60 s window, or NAS write failure — check router log `update rule-set <bucket>` |
| Virtual-net down, peers look fine | EasyTier data plane poisoned by Socat `udp→tcp4` misconfig — fix `dest_proto=udp4`, clear socat procs, restart easytier |
| DNS suddenly poisoned on LAN devices | dnsmasq upstream leaks past TUN when its resolver IP is TUN-excluded — check `/router/dns/status` verdict, consider takeover (dnsmasq → `127.0.0.1#5335`) |
| sing-box silently dead | OOM kill + procd respawn window expired (`exit_code:137`) — `logread` (64K ring, capture fast) |

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts behind the backups.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the health payloads.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the 60 s pull semantics.
- [Remote VPS Management](../concepts/remote-vps.md) — VPS-side backups and auto-rollback.
