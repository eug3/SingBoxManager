---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channel — draft staging in the console, /router/check, then /router/apply SSH orchestration (backup, sing-box check, atomic replace, restart, health verdict, failure rollback) with expectSha optimistic locking, plus companion endpoints.
tags: [router-apply, ssh-orchestration, optimistic-lock, rollback, sing-box, config-channel]
---

# Router Config Apply Flow

## Why orchestration lives server-side

sing-box has **no reload/write-config API** (Clash `PUT /configs` is a
no-op; the 1.15 `services{type:"api"}` is gRPC read-only). Config
changes are therefore *file replace + restart*, orchestrated entirely
on the admin host by `router_ssh.go`: SSH-upload the candidate to the
router's `/tmp`, execute an inline `sh -s` script. Routers need no
pre-installed scripts — only stock commands (`/opt/sing-box/sing-box`,
`/etc/init.d/sing-box`, `netstat`, `sha256sum`, `cp/mv`; paths
overridable via `ROUTER_CONFIG/ROUTER_SINGBOX/ROUTER_INIT`).

```mermaid
sequenceDiagram
    participant B as Browser (console)
    participant VE as vault-edit /router/apply
    participant SS as router_ssh.go SSH channel
    participant R as Router
    B->>VE: POST apply (config, expectSha)
    VE->>R: sha256sum config.json
    VE->>VE: 409 STALE if expectSha mismatch, NO_CHANGE if equal
    VE->>SS: upload /tmp/vault-apply-*.json (umask 077)
    SS->>R: sh -s inline script
    R->>R: sing-box check -c TMP (exit 13 on fail)
    R->>R: cp backup config.json.bak-ts-before-apply (exit 14)
    R->>R: cp TMP cfg.tmp chmod 644 mv (exit 15)
    R->>R: init.d restart then health (new pid AND 9090 listening)
    R-->>SS: APPLIED or UNHEALTHY_ROLLBACK (restore backup + restart)
    SS-->>VE: markers + downtime_s
    VE-->>B: changed, log, ms
```

*The apply script's exit codes (13 check / 14 backup / 15 install / 16
unhealthy-after-rollback) are secondary; result classification reads
output marker words first, in fixed order (CHECK_FAILED and ROLLBACK_OK
before APPLIED).*

## Hard-won pitfalls encoded in code

- `x/crypto/ssh` stdout/stderr must not share one buffer (silent loss)
  — dual locked buffers, merged afterwards.
- Health = **new pid AND :9090 listening**; port alone is fooled by
  lingering sockets of the old process.
- `sshDial` retries only connect failures (3-attempt backoff for
  dropbear burst-limit); **no retry after a command ran** — remote
  scripts are non-idempotent and use exit codes as results, and
  re-running masked real errors behind "no such file".
- Candidate upload uses `umask 077`; timeouts SIGKILL then collect
  partial output with a grace period.

## Frontend staging chain

`ConfigDraftService`: `load` → `originalText/originalSha/baseDoc`;
dialogs `stage(doc)`; `save` = credential pre-check (`needCreds` →
SshCredDialog → auto-retry) → `serializeConfig` (preserve original
indent/line endings) → `apply(expectSha)` → re-read base (3 retries
degrade to a warn, never a false "save failed"). The config page's own
pipeline gates on credentials, reviews a diff, runs
`/router/check` (real `sing-box check` on the router), then applies.
409/STALE forces a re-read; `apply_log` records host/changed/shas/
backup/ms.

## Companion endpoints

| Endpoint | Purpose |
|---|---|
| `GET /router/config` | read + sha (optimistic-lock base) |
| `POST /router/check` | run check on candidate without persisting |
| `POST /router/restart` | restart-only + health |
| `GET /router/rules` | structured rule summary (rules_summary.go) |
| `GET /router/clients` | DHCP leases + ARP merge → IP→MAC/name (router_clients.go) |
| `GET /router/apistatus` | gRPC via `sing-box api` CLI over SSH; degrade-to-empty (router_apistatus.go) |
| `/router/credentials` GET/POST/DELETE | SSH credential management, `ROUTER_HOSTS` whitelist |
| `POST /public/rules/apply` | rewrite rule_set URLs through this same channel ([Storage Rewire](storage-rewire-public-rules.md)) |
| `POST /router/versions/deploy` | sing-box binary upgrades with gz backup + auto-rollback (version.go) |

## Related pages

- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the dual-key gate in front of all this.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — routers table + apply_log.
- [Console Data Flow](console-data-flow.md) — the client side.
- [Go Service (vault-edit) Module Map](../architecture/service-modules.md) — file-level map.
