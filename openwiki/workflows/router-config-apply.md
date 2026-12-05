---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channels — draft staging in the console, /router/check, /router/apply SSH orchestration (sing-box check → backup → atomic replace → restart → health → failure rollback) with expectSha optimistic locking, the no-restart /router/config/write variant, and the companion endpoints.
tags: [router-apply, ssh, optimistic-lock, rollback, orchestration]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-fb9d4ad04e455743f1d9290e
    resource: repo://service/router_apistatus.go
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
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-661204de31f49a448950d3d0
    resource: repo://web/console/src/app/config-draft.service.ts
  - id: openwiki-source-9d88e2c3a70e4fb126e6ddff
    resource: repo://web/console/src/app/dns-inbound.ts
  - id: openwiki-source-428d375333727799a23380fe
    resource: repo://web/console/src/app/flow-anim.ts
  - id: openwiki-source-5124bd96361aa99b1c10fb78
    resource: repo://web/console/src/app/group-default.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Router Config Apply Flow

```mermaid
sequenceDiagram
    participant BR as browser console
    participant SR as router_http.go
    participant RS as router_ssh.go
    participant RT as router
    BR->>SR: POST router apply with expectSha
    SR->>RS: pickRouter then auth then remoteApplyConfig
    RS->>RT: read sha256 and compare expectSha
    RS->>RT: upload candidate to tmp
    RS->>RT: inline script check backup replace restart health
    RT-->>RS: APPLIED or CHECK_FAILED or UNHEALTHY_ROLLBACK
    RS-->>SR: applyResult
    SR-->>BR: 200 or 409 or 422 or 502
```

*Browser → HTTP handler → SSH orchestration → router for /router/apply, with the status codes returned to the console.*

*Optimistic lock on sha mismatch (409 STALE); output-marker words
decide the outcome (checked before APPLIED — CHECK_FAILED/
ROLLBACK_OK are failures).*

## Why orchestration lives server-side

sing-box has no reload/write-config API (Clash `PUT /configs` is a
no-op; the 1.15 services api is gRPC read-only), so config changes =
file replace + restart. All of it runs over SSH from the admin host
(upload to `/tmp`, inline `sh -s` script) — **routers need no
pre-installed scripts** (only stock paths/binaries, env-overridable).

## The no-restart write channel (`router_config_write.go`)

Some fields only matter at next boot — the canonical case is a
selector group's `default`. Restarting sing-box for them is pure
downtime, so `POST /router/config/write` runs a reduced pipeline:
server-side sha compare (same `expectSha`/`NO_CHANGE` semantics) →
`sing-box check` on the router → backup `config.json.bak-<ts>-before-write`
→ cp+chmod+mv atomic replace (`install` doesn't exist on
OpenWrt/GL.iNet busybox) → verify written sha. **No restart, no
health gate.** The caller decides how runtime catches up: the flow
page's「设置为默认」follows the write with clash `PUT /proxies` so
runtime matches the new default immediately (see
[Console Data Flow](console-data-flow.md)).

## Hard-won pitfalls encoded in the code

- `x/crypto/ssh` stdout/stderr must **not** share one buffer
  (silently drops output) → locked double buffers, merged after;
- health = **new pid AND :9090 listening** (port alone is fooled by
  lingering sockets); up to 60 s wait;
- dial retries (3× backoff) cover dropbear handshake flakiness, but
  **commands never retry** — non-zero exit codes carry meaning
  (the old retry masked real errors behind "no such file");
- `Permission denied` fails immediately (wrong password, no retry);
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
`/public/rules/preview|apply` (rewrite rule_set urls through the same
channel).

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
  probe with verdict (`ok`/`poisoned`/`nodata`), and the backup-marker
  file `/root/.sbm-dhcp-backup`.
- `POST /router/dns/takeover` — backup `/etc/config/dhcp` to
  `/root/dhcp.bak-<ts>` (path recorded in the marker), set
  `noresolv=1` + `server=127.0.0.1#5335` via uci, restart dnsmasq,
  **self-probe immediately and auto-rollback if DNS stops answering**.
  The console pre-flights this with `dns-inbound.ts`: if sing-box has
  no DNS inbound it offers to add one first (check/backup/restart),
  and refuses cleanly when the dns section has no upstream (would
  loop).
- `POST /router/dns/release` — restore prefers the **whole backup
  file** over guessing the old values; falls back to `noresolv=0`
  only without a backup.

## Frontend staging chain

`ConfigDraftService`: load → originalText/sha → dialogs `stage` →
save = credential pre-check → `serializeConfig` (preserves original
indent/line-endings) → apply → re-read base (re-read failure degrades
to warn, never a false "save failed"). The config-pane gate (SSH creds
→ read → stage → validate → apply) and the rollback convention
(`config.json.bak-<ts>-before-apply` / `-before-write` on the router)
close the loop. Shared-rule batch apply reuses this per-router,
skip-when-unchanged.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the three router_* files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the key check.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — apply_log.
- [Console Data Flow](console-data-flow.md) — the read-side cadences and the default-pick write.
