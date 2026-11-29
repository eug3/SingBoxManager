---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface — /health and /share/health payloads, scripts/check.sh link-by-link assertions, router-side backup naming and rollback procedures, and the top recurring failure modes with their fixes.
tags: [health, check-sh, rollback, backups, failure-modes, observability]
---

# Health Checks & Rollback

## The two probes everything trusts

**`GET /health`** (main.go): share mode/readiness, page/static dirs,
files port, dbOK/dbError, routers file readiness, share file count —
the degraded-startup report. Exempt from the login gate.

**`GET /share/health`** (share_health.go): two probes — file channel
(mode/files/sample size/ms) + public URL (status/bytes/ms). The console
top-bar status dot (30 s cycle, click to re-probe) and check.sh both
consume it. Login-gated (401 without session/key).

## check.sh sections

1. Console dual entries + login gate: unauth `/edit/` → 302, `/login`
   200, API without key → 401, Monaco loader unauth → 302,
   `/share/health` unauth → 401; with `LOGIN_PW`: login POST → 302,
   page 200, entry `main-*.js` 200, logout round-trip, plus the full
   `/share/health` JSON verdict.
2. Public boundary: public `/edit/` **must 404**, homepage and three
   sample buckets 200.
3. Both routers' clash_api `/version` with key + the exact page origins
   returning ACAO (legacy origin reported informationally).
4. (Via §1's login session) the bucket channel verdict from
   `/share/health`.

Run: `LOGIN_PW=… VAULT_KEY=… scripts/check.sh`; exit 0 = all green,
each line states what the expected value is.

## Backup naming conventions

| What | Name | Made by |
|---|---|---|
| Router config before apply | `config.json.bak-<ts>-before-apply` (on the router) | apply script, automatic |
| Router config before manual edits | `bak-<date>-before-<topic>` | convention (before-cors, before-99origin, before-api…) |
| Console page dir | `edit.bak-<ts>` on admin host | deploy_console.sh |
| Go binary | `vault-edit.bak-<ts>` | deploy_service.sh |
| sing-box binary | `sing-box.prev.gz` (gzip — overlay space is tight) | version deploy |

Rollback = restore the backup + restart (config: cp back + init.d
restart; binary: cp/.gz-decompress + restart; console: cp -a the dir,
no restart).

## Top failure modes → fixes

| Symptom | Cause → fix |
|---|---|
| Console backend 401 | missing backend key → fill clash key (global or per-backend) |
| `Failed to fetch` / no ACAO | router CORS whitelist lacks the **exact** origin (never CIDR) → add origin, check + restart |
| `/edit/` white screen, `main-*.js` 404 | partial upload → whole-dir replace (deploy_console.sh handles) |
| Monaco missing | `static/monaco/vs` absent or incomplete (needs worker tree) |
| Rules not taking effect | hash unchanged (touch ≠ change) / within 60 s window / NAS write failed → check router log `update rule-set <bucket>` |
| `/publish` 503 | share down → self-heal retry, or rewire via ⚙ dialog |
| Login always fails after restart | `login.json` unreadable → fail-closed mode; fix file, restart (scripts with X-Vault-Key unaffected) |
| EasyTier peers ok but unreachable | socat `udp → tcp4` poisoning → `dest_proto=udp4`, kill socat forks, restart EasyTier (runbook pitfall 12) |
| sing-box silently dead | OOM-killed, procd won't respawn after crash loop → `ubus call service list` exit_code 137, restart, capture `logread -f` live (64K logd ring) |

Post-apply re-check ritual: clash `/version` 200, api port reachable,
egress probe 204.

## Related pages

- [Router Config Apply Flow](../workflows/router-config-apply.md) — where the backups come from.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the status dot's data.
- [Deployment & Release Units](deployment.md) — deploy-time assertions.
- [Testing & Verification](../testing/verification.md) — pre-deploy gates.
