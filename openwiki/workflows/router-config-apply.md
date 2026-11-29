---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channel — draft staging in the console, /router/check, /router/apply SSH orchestration (backup, sing-box check, atomic replace, restart, health verdict, failure rollback) with expectSha optimistic locking, plus companion endpoints.
tags: [apply, ssh-orchestration, optimistic-lock, rollback, health-check, restart]
---

# Router Config Apply Flow

Why server-side orchestration exists: sing-box has **no reload or
config-write API** (Clash `PUT /configs` is a no-op; the 1.15
`services{type:"api"}` is gRPC read-only). Changing config = file replace
+ restart. Everything is orchestrated on the admin host via SSH; routers
need **zero pre-installed scripts** — only stock binaries:
`/opt/sing-box/sing-box`, `/etc/init.d/sing-box`, netstat, sha256sum,
cp/mv (paths overridable via `ROUTER_CONFIG`/`ROUTER_SINGBOX`/`ROUTER_INIT`).

```mermaid
sequenceDiagram
    participant BR as browser console
    participant VE as vault-edit router_ssh.go
    participant RT as router sshd and sing-box

    BR->>VE: POST /router/apply config expectSha
    VE->>RT: sha256sum config.json
    VE->>VE: expectSha mismatch means 409 STALE
    VE->>VE: same sha means NO_CHANGE skip restart
    VE->>RT: upload candidate to /tmp umask 077
    VE->>RT: sh -s inline apply script
    RT->>RT: sing-box check candidate
    RT->>RT: cp backup config.json.bak-ts-before-apply
    RT->>RT: cp tmp to config.tmp chmod mv atomic replace
    RT->>RT: init.d restart
    RT->>RT: health new pid and 9090 listening
    RT-->>VE: APPLIED or UNHEALTHY_ROLLBACK
    VE-->>BR: changed log downtime_s or 422 or 502
```

*The apply script's exit codes: 13 check failed, 14 backup failed,
15 replace failed, 16 unhealthy (rollback attempted), 0 success.
Marker words in output (CHECK_FAILED / APPLIED / ROLLBACK_OK /
ROLLBACK_FAILED) decide the result — exit code is fallback only,
and CHECK_FAILED/ROLLBACK_OK are tested **before** APPLIED.*

## Hard-won pitfalls encoded in the code

- `x/crypto/ssh` Stdout/Stderr **must not share one buffer** (silently
  drops output) → separate locked `syncBuffer`s, merged after.
- Health = **new pid AND :9090 listening** — port alone is fooled by
  lingering sockets of the old process (observed in production); the
  `health()` snippet polls up to 60 s.
- **Commands never retry** — only dial/session failures do (3 attempts,
  400/800/1200 ms backoff for dropbear's anti-burst handshake failures;
  Permission denied never retried). Retrying non-idempotent remote
  scripts once masked real errors with "no such file" from the third
  run. Non-zero exit *is* a result protocol.
- Timeout sends SIGKILL, waits ≤500 ms for residual output, returns
  partial output + timeout error.

## Optimistic locking

`GET /router/config` returns text + sha256; the console keeps it as
`expectSha`. Apply flow: mismatch → **409 STALE** (someone else applied;
user must re-read); identical content → `NO_CHANGE` (no restart).
Every apply/restart lands in `apply_log` with backup path.

## Companion endpoints

- `POST /router/check` — upload candidate, `sing-box check`, delete temp;
  200 with ok/output either way.
- `POST /router/restart` — restart script + health verdict
  (RESTART_UNHEALTHY → exit 17).
- `GET /router/rules` — structured summary (pure functions, unit-tested).
- `GET /router/clients` — DHCP leases + /proc/net/arp → IP→MAC/name
  (leases first; ARP fills MAC only; zero-MAC dropped).
- `GET /router/apistatus` — runs router's own `sing-box api` CLI over SSH
  (browser can't speak gRPC); all read-only; any failure degrades to
  empty + reason, frontend hides the card.
- `GET/POST /public/rules/preview|apply` — rewrite
  `route.rule_set[].url` across routers through the same apply channel.

## Frontend staging chain

`ConfigDraftService`: load → originalText/originalSha/baseDoc → dialogs
stage new docs → save = credential pre-check → `serializeConfig(draft,
originalText)` (preserves original indent/line endings for minimal diff)
→ apply(expectSha) → re-read base. Re-read failures after a successful
apply degrade to a warning — never a false "save failed". The config
sub-page runs the same pipeline plus explicit check and diff review;
missing credentials flip to the SSH dialog and auto-retry. Batch apply
(`rule-apply-batch.service.ts`) runs read→patch→apply per router without
the staging layer, skipping already-consistent routers.

## Related pages

- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the /router/* gate.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — apply_log.
- [Console Data Flow](console-data-flow.md) — how the console reaches this channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — recovery procedures.
