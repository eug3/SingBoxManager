---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channels — draft staging in the console, /router/check, /router/apply SSH orchestration (backup → sing-box check → atomic replace → restart → health → failure rollback) with expectSha optimistic locking, the no-restart /router/config/write variant, and the companion endpoints.
tags: [router-apply, ssh, optimistic-lock, rollback, orchestration]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-2c165278eeb3d2f159ad83ff
    resource: repo://service/router_config_write_test.go
  - id: openwiki-source-d80f1bd5562c8ddfd95e2987
    resource: repo://service/router_config_write.go
  - id: openwiki-source-3a22aed83a34fe48a2dc6c34
    resource: repo://service/router_dns_test.go
  - id: openwiki-source-7294fcfed33658b64ef7deae
    resource: repo://service/router_dns.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-647f47328683d31423a2faf9
    resource: repo://web/console/src/app/config-core.ts
  - id: openwiki-source-661204de31f49a448950d3d0
    resource: repo://web/console/src/app/config-draft.service.ts
  - id: openwiki-source-5e2d2d4d96b4d776688555fa
    resource: repo://web/console/src/app/config-pane.ts
  - id: openwiki-source-9d88e2c3a70e4fb126e6ddff
    resource: repo://web/console/src/app/dns-inbound.ts
  - id: openwiki-source-428d375333727799a23380fe
    resource: repo://web/console/src/app/flow-anim.ts
  - id: openwiki-source-5124bd96361aa99b1c10fb78
    resource: repo://web/console/src/app/group-default.ts
  - id: openwiki-source-6ca66ad6a256a03806f9f087
    resource: repo://web/console/src/app/rule-apply-batch.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Router Config Apply Flow

## Apply sequence (restart-bearing)

```mermaid
sequenceDiagram
    participant BR as browser console
    participant SR as router_http.go
    participant RS as router_ssh.go
    participant RT as router
    BR->>SR: POST router apply with expectSha
    SR->>SR: requireRouter = pickRouter then key check
    SR->>RS: remoteApplyConfig
    RS->>RT: sha256sum current config compare expectSha
    RS->>RT: upload candidate to /tmp
    RS->>RT: sh -s inline script check backup replace restart health
    RT-->>RS: APPLIED or CHECK_FAILED or UNHEALTHY_ROLLBACK
    RS-->>SR: applyResult or error marker
    SR-->>BR: 200 or 409 or 422 or 502
```

*The restart-bearing `/router/apply` path: shared sha gate, SSH upload, inline-script outcome markers.*

Optimistic lock on sha mismatch (409 STALE); the output-marker words decide the outcome and are checked **before** APPLIED — `CHECK_FAILED` / `ROLLBACK_OK` are both failures. HTTP maps STALE → 409, check failure → 422, SSH/restart/rollback failure → 502; success returns `changed` and `log`, with `changed=false` meaning content was unchanged and no restart happened.

## Distinct write-channel states

```mermaid
stateDiagram-v2
    [*] --> ReadSha: POST with expectSha
    ReadSha --> STALE: expectSha mismatch
    ReadSha --> NO_CHANGE: candidate equals current
    ReadSha --> CheckApply: structure change
    ReadSha --> CheckWrite: next-boot field only
    CheckApply --> BackupApply
    BackupApply --> ReplaceApply
    ReplaceApply --> RestartApply
    RestartApply --> HealthApply
    HealthApply --> APPLIED: new pid and port up
    HealthApply --> ROLLBACK: unhealthy
    CheckWrite --> BackupWrite
    BackupWrite --> ReplaceWrite
    ReplaceWrite --> WRITTEN: sha verified
    APPLIED --> [*]: 200 changed true
    ROLLBACK --> [*]: 502 auto rollback
    WRITTEN --> [*]: 200 no restart
    STALE --> [*]: 409
    NO_CHANGE --> [*]: 200 changed false
```

*After the shared sha gate a change routes to one of two channels — restart-bearing apply or no-restart write — each with its own terminal states.*

## Why orchestration lives server-side

sing-box has no reload/write-config API (Clash `PUT /configs` is a no-op; the 1.15 services api is gRPC read-only), so config changes = file replace + restart. All of it runs over SSH from the admin host (upload to `/tmp`, inline `sh -s` script) — **routers need no pre-installed scripts** (only stock paths/binaries, overridable via `ROUTER_CONFIG` / `ROUTER_SINGBOX` / `ROUTER_INIT`). The apply script backs up to `config.json.bak-<ts>-before-apply`; if the restart is unhealthy it restores the backup and restarts again.

## Gate, errors, and audit trail

Every `/router/*` write accepts either the 99's `VAULT_KEY` **or** a key the target router's clash_api accepts (a `GET /version` returning 200). `requireRouter` deliberately runs `pickRouter` before auth so the "未配置路由凭据" 400 remains the console's connection-gate trigger. Credentials live in SQLite and are never echoed. Successful applies are recorded in `apply_log` via `logApplyWrap`, which extracts the backup path from the log and stores `changed`, `sha_from` (= expectSha), `sha_to`, and elapsed `ms`. The HTTP server intentionally sets **no WriteTimeout**, because `/router/apply` and the version deploy are synchronous long requests.

## The no-restart write channel (`router_config_write.go`)

Some fields only matter at next boot — the canonical case is a selector group's `default`. Restarting sing-box for them is pure downtime, so `POST /router/config/write` runs a reduced pipeline:
server-side sha compare (same `expectSha`/`NO_CHANGE` semantics) →
`sing-box check` on the router → backup `config.json.bak-<ts>-before-write`
→ cp+chmod+mv atomic replace → verify written sha. **No restart, no
health gate.** The caller decides how runtime catches up: the flow
page's「设置为默认」follows the write with clash `PUT /proxies` so
runtime matches the new default immediately (see
[Console Data Flow](console-data-flow.md)).

## Hard-won pitfalls encoded in the code

- `x/crypto/ssh` stdout/stderr must **not** share one buffer
  (silently drops output) → locked double buffers, merged after;
- dial retries (3× backoff) cover dropbear handshake flakiness, but
  **commands never retry** — non-zero exit codes carry meaning
  (the old retry masked real errors behind "no such file");
- `Permission denied` fails immediately (wrong password, no retry);
- health = **new pid AND :9090 listening** (port alone is fooled by
  lingering sockets); up to 60 s wait;
- busybox has no `install` — writes use `cp -p` + `chmod 644` + `mv`
  (both apply and config/write scripts).

## Companion endpoints

`/router/config` (read + sha), `/router/check` (real sing-box check
on the router), `/router/restart`, `/router/config/write` (no-restart
variant above), `/router/rules` (structured summary), `/router/clients`
(DHCP+ARP merge), `/router/apistatus` (gRPC via sing-box api CLI over
SSH, degrade-to-empty), `/router/dns/status|takeover|release` (DNS
takeover below), `/router/credentials` (SSH creds CRUD),
`/router/versions/*` (download cache → musl-aware deploy),
`/public/rules/preview|apply` (rewrite remote `rule_set` urls through
the same apply channel, using a freshly-read `expectSha`; batch rule
apply skips unchanged routers).

## DNS takeover (`router_dns.go`)

Why it exists: LAN DNS queries are firewall-REDIRECTed into dnsmasq;
if its upstream is the ISP's plaintext resolver, queries leak past
the TUN whenever the resolver IP lands in `route_exclude_address`,
and poisoning returns. The fix doesn't depend on TUN at all: point
dnsmasq's upstream at `127.0.0.1#5335`, sing-box's local DNS inbound,
so resolution never leaves the box.

- `POST /router/dns/status` — read-only inventory: effective
  no-resolv/server lines, whether sing-box listens on 5335, firewall
  `dport 53` redirect count, a live `nslookup www.google.com`
  probe with verdict (`ok`/`poisoned`/`nodata`, by Google IP ranges),
  and the backup-marker file `/root/.sbm-dhcp-backup`.
- `POST /router/dns/takeover` — backup `/etc/config/dhcp` to
  `/root/dhcp.bak-<ts>` (path recorded in the marker), set
  `noresolv=1` + `server=127.0.0.1#5335` via uci, restart dnsmasq,
  **self-probe immediately and auto-rollback if DNS stops answering**.
  The handler also refuses up front if sing-box is not listening on
  5335, since takeover would otherwise cut off all name resolution.
  The console pre-flights this with `dns-inbound.ts`: if sing-box has
  no DNS inbound it offers to add one first (check/backup/restart),
  and refuses cleanly when the dns section has no upstream (would
  loop dnsmasq → sing-box → dnsmasq).
- `POST /router/dns/release` — restore prefers the **whole backup
  file** over guessing the old values; falls back to `noresolv=0`
  only without a backup.

## Frontend staging chain

`ConfigDraftService`: load → originalText/sha → dialogs `stage` →
save = credential pre-check →
`serializeConfig` (preserves original indent/line-endings) → apply
→ re-read base (re-read failure after a successful apply degrades
to warn, never a false "save failed"). The config-pane connection
gate opens on credential/key/SSH failures (creds are collected once
and stored server-side); the draft chain and the rollback convention
(`config.json.bak-<ts>-before-apply` / `-before-write` on the router)
close the loop. Shared-rule batch apply reuses this per-router,
skip-when-unchanged. Focused regressions cover the write script's
no-restart/backup ordering, the DNS status parser and probe verdict
classification, and the takeover/release script key steps.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the three router_* files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the key check.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — apply_log.
- [Console Data Flow](console-data-flow.md) — the read-side cadences and the default-pick write.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the restart/rollback gate.
