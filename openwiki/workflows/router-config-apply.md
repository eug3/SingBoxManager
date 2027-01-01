---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channels — draft staging in the console, /router/check, /router/apply SSH orchestration (backup → sing-box check → atomic replace → restart → health → rollback) with expectSha optimistic locking, the no-restart /router/config/write variant, DNS takeover, and the companion read endpoints.
tags: [router-apply, ssh, optimistic-lock, rollback, orchestration]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-fb9d4ad04e455743f1d9290e
    resource: repo://service/router_apistatus.go
  - id: openwiki-source-7cbcb2b976c30ab3fe432aa4
    resource: repo://service/router_clients.go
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
  - id: openwiki-source-a28d1d37f769424b4eb8eca6
    resource: repo://service/router_ssh_dial_test.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-2627a7f9073b53d260da034e
    resource: repo://service/rules_simulate.go
  - id: openwiki-source-4de9d5159c4c459ecd5ae4f8
    resource: repo://service/rules_summary.go
  - id: openwiki-source-11d2716aab8959b99e620d19
    resource: repo://service/service_test.go
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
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
  - id: openwiki-source-a0807abbb1c65ee180bb55f8
    resource: repo://web/console/src/app/save-progress.ts
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Router Config Apply Flow

```mermaid
sequenceDiagram
    participant BR as browser console
    participant RH as router_http.go
    participant RS as router_ssh.go
    participant RT as router
    BR->>RH: POST /router/apply with expectSha
    RH->>RH: requireRouter pickRouter then routerAuth
    RH->>RS: remoteApplyConfig
    RS->>RT: read config sha256 and compare expectSha
    RS->>RT: upload candidate to tmp
    RS->>RT: inline sh -s script check backup replace restart health
    RT-->>RS: APPLIED or CHECK_FAILED or UNHEALTHY_ROLLBACK
    RS-->>RH: applyResult
    RH-->>BR: 200 or 409 or 422 or 502
```

*The apply request sequence; optimistic lock on sha mismatch yields 409 STALE,
and output-marker words decide the outcome (checked before APPLIED —
CHECK_FAILED / ROLLBACK_OK are failures).*

## Why orchestration lives server-side

sing-box has no reload/write-config API (Clash `PUT /configs` is a no-op;
the 1.15 `services{type:"api"}` is gRPC read-only), so config changes =
file replace + restart. All of it runs over SSH from the admin host (99)
— candidate upload to `/tmp` and an inline `sh -s` script from stdin —
so **routers need no pre-installed scripts**, only stock paths/binaries:
`/etc/sing-box/config.json`, `/opt/sing-box/sing-box`, `/etc/init.d/sing-box`,
overridable via `ROUTER_CONFIG`, `ROUTER_SINGBOX`, `ROUTER_INIT`.

All `/router/*` handlers call `preflight` (CORS/OPTIONS), then `requireRouter`:
`pickRouter` looks up SSH credentials in SQLite (`routers` table, default
user `root` / port 22; legacy `routers.json` is a one-time migration source),
then `routerAuth` accepts either `VAULT_KEY` (constant-time compared) or a
clash secret accepted by the target router's `/version` endpoint (X-Vault-Key
takes precedence over X-Router-Key). Order matters: `pickRouter` must run
before auth so the `未配置路由凭据` 400 remains the console's connection-gate
trigger. Credential writes (`POST /router/credentials`) are restricted to the
`ROUTER_HOSTS` whitelist and never echo passwords. See
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) and
[SSH Console Sessions](../concepts/ssh-console-sessions.md).

## `/router/apply`: optimistic-locked apply pipeline

`POST /router/apply {"host","config","expectSha"}` goes through
`remoteApplyConfig`:

1. `remoteConfigSha` reads `sha256sum` of the live config; a non-empty
   `expectSha` that differs fails with `STALE` → HTTP 409 so a concurrent
   editor cannot be overwritten. Equal candidate and live sha returns
   `changed=false` (`NO_CHANGE`, no restart).
2. `remoteUpload` streams the candidate to `/tmp/vault-apply-<ns>.json` with
   `umask 077`.
3. `applyScript(tmp, newSha)` runs via `sh -s` (180 s timeout) and emits
   `CHECK_FAILED` (13), `BACKUP_FAILED` (14), `INSTALL_FAILED` (15), or
   `UNHEALTHY_ROLLBACK` / `ROLLBACK_OK` / `ROLLBACK_FAILED` (16):
   - `sing-box check -c "$TMP"` on the router's own binary;
   - backup to `<config>.bak-<ts>-before-apply`;
   - atomic replace `cp -p "$TMP" "$CFG.tmp" && chmod 644 "$CFG.tmp" && mv "$CFG.tmp" "$CFG"`;
   - `"$INIT" restart`, then `health "$OLD"` (up to 60 s);
   - on unhealthy, restore the backup, restart, and check health again.
4. `remoteApplyConfig` classifies by **output markers before exit code**:
   `CHECK_FAILED` → 422 (`check 未通过`), `ROLLBACK_OK` → 502
   (`已自动回滚`), `APPLIED` → success (`changed=true`), otherwise 502.
   `ROLLBACK_OK` / `CHECK_FAILED` are tested before `APPLIED` because those
   failure markers must win over any success marker in combined output.

Successful apply and `/router/restart` call `logApplyWrap`, recording host,
changed flag, sha from/to, `BACKUP=` path and duration in SQLite `apply_log`
(best-effort). The HTTP server deliberately sets no `WriteTimeout` because
this synchronous apply can take tens of seconds to minutes; `ReadTimeout` is
2 minutes to accept the whole config body (16 MB cap on JSON bodies).
See [Health Checks & Rollback](../operations/health-checks-and-rollback.md).

## The no-restart write channel (`router_config_write.go`)

Some fields only matter at next boot — the canonical case is a selector
group's `default`. Restarting sing-box for them is pure downtime, so
`POST /router/config/write {"host","config","expectSha"}` runs a reduced
pipeline: server-side sha compare (same `expectSha`/`NO_CHANGE` semantics) →
`sing-box check` on the router → backup `config.json.bak-<ts>-before-write`
→ `cp -p` + `chmod 644` + `mv` atomic replace (`install` doesn't exist on
OpenWrt/GL.iNet busybox) → verify written sha against `newSha`
(`SHA_MISMATCH`, exit 33; missing tmp 30, backup failure 31, write failure 32)
→ `WRITTEN` with `BACKUP=`/`SHA=`. **No restart, no health gate.** The 200
response includes a `note` that runtime must be switched separately; its
error mapping mirrors apply (409 STALE, 422 check, 502 other).

The caller decides how runtime catches up: the flow view's「设置为默认」uses
`group-default.ts setGroupDefault` (selector-only; rejects URLTest/other groups
and members not in the group), calls
`/router/config/write` with the sha from `/router/config`, and then calls
clash `PUT /proxies` so runtime matches the new default immediately. A failed
runtime switch is reported distinctly and does not undo the written default;
「激活」only calls `PUT /proxies` and reverts to the configured default on
restart. See [Console Data Flow](console-data-flow.md).

## Hard-won pitfalls encoded in the code

- `x/crypto/ssh` stdout/stderr must **not** share one buffer
  (silently drops output) → locked `syncBuffer` double buffers, merged after
  (stdout first, stderr appended); `lineHookWriter` and timeout snapshots are
  lock-protected too;
- health = **new pid AND `:9090` listening** (`ROUTER_CLASH_PORT`
  overridable), checked once per second for up to 60 s (port alone is fooled
  by lingering sockets);
- dial prefers IPv4 and falls back to IPv6 (IPv6 can be RST through the TUN),
  with 3× backoff retries (400/800/1200 ms) covering dropbear handshake
  flakiness, but **commands never retry** — non-zero exit codes carry meaning
  (the old retry masked real check errors behind "no such file");
- `Permission denied` / `unable to authenticate` fails immediately (wrong
  password, no retry, no address-family switch);
- busybox has no `install` — writes use `cp -p` + `chmod 644` + `mv`
  (both apply and config/write scripts);
- remote command timeout sends `SIGKILL` and returns already-received output
  plus a timeout error; `cleanLine` condenses remote output to at most 6 lines.

## Companion endpoints

Registered in `main.go`; all use `requireRouter` except `/public/rules/*`
which uses `routerAuth(w, r, "")` across all configured routers:

- `GET /router/config` — full config text + `sha256` (optimistic-lock base).
- `POST /router/check` — real `sing-box check` on the router (uploads to
  `/tmp/vault-check-<ns>.json`, deletes it, always HTTP 200 with `ok`/`output`).
- `POST /router/restart` — restart + health gate only (`RESTARTED` /
  `RESTART_UNHEALTHY`, exit 17), lenient body parsing.
- `POST /router/config/write` — no-restart variant above.
- `GET /router/rules` — structured `route.rule_set` / `route.rules` summary
  from `rules_summary.go`, marking remote rule-set content as
  `contentRestartFree=true` (published to NAS, hot-reloaded) and all route
  rules as `structural=true` (requires `/router/apply`).
- `POST /router/rules/simulate` — read-only domain/IP rule-hit simulation
  using the console's draft config when supplied, otherwise the router's
  config; see [Rule Hit Simulation](rule-hit-simulation.md) for matcher
  semantics rather than re-describing the matcher here.
- `GET /router/clients` — `parseClients` merges `/tmp/dhcp.leases` (names +
  MACs) with `/proc/net/arp` (MAC backfill), tolerating either read failing.
- `GET /router/apistatus` — read-only gRPC runtime metrics via the router's
  `sing-box api` CLI over a single SSH session (5 commands separated by
  `###1`..`###4` sentinels), degrading to HTTP 200 with `err` rather than a
  request failure when the API service is unavailable.
- `GET|POST|DELETE /router/credentials` — SSH creds CRUD (SQLite, whitelist).
- `GET /router/versions/*` — download cache → musl-aware deploy.
- `GET /public/rules/preview|apply` — rewrite remote
  `route.rule_set[].url` entries through the same `remoteApplyConfig`
  channel (`confirm=true` required; `expectSha` from the fresh read).

## DNS takeover (`router_dns.go`)

Why it exists: LAN DNS queries are firewall-REDIRECTed into dnsmasq;
if its upstream is the ISP's plaintext resolver, queries leak past
the TUN whenever the resolver IP lands in `route_exclude_address`,
and poisoning returns. The fix doesn't depend on TUN at all: point
dnsmasq's upstream at `127.0.0.1#5335`, sing-box's local DNS inbound,
so resolution never leaves the box.

- `POST /router/dns/status` — read-only inventory: effective
  no-resolv/server lines, whether sing-box listens on 5335, firewall
  `dport 53` redirect count, a live `nslookup www.google.com` probe with
  verdict (`ok` = Google ranges, `poisoned` = other addresses, `nodata`),
  and the backup-marker file `/root/.sbm-dhcp-backup`.
- `POST /router/dns/takeover` — backup `/etc/config/dhcp` to
  `/root/dhcp.bak-<ts>` (path recorded in the marker), set
  `noresolv=1` + `server=127.0.0.1#5335` via uci, restart dnsmasq,
  **self-probe immediately and auto-rollback if DNS stops answering**
  (executes `dnsReleaseScript`). Mid-handler pre-check refuses takeover
  when 5335 is not serving DNS (400 with status). The console pre-flights
  this with `dns-inbound.ts`: if sing-box has no DNS inbound it offers to
  add one first (check/backup/restart via `/router/apply`), and refuses
  cleanly when the `dns` section has no upstream (would loop).
- `POST /router/dns/release` — restore prefers the **whole backup
  file** over guessing the old values; falls back to `noresolv=0`
  only without a backup, then restarts dnsmasq and probes.

## Frontend staging chain

`ConfigDraftService`: load → `originalText`/`originalSha` → dialogs `stage`
→ save = credential pre-check (`/router/credentials` → `needCreds`) →
`serializeConfig` (preserves original indent/line-endings) →
`router.apply` → re-read base (retries 3×; re-read failure degrades to
`warn`, never a false "save failed"). `BackendPane.runSave` wraps this in
`SaveProgressDialog` with time-estimated steps (the backend apply is a
single blocking SSH call) and `classifySaveError` maps `STALE`, `CHECK_FAILED`,
`ROLLBACK_OK`, credential errors, and network status 0 to distinct guidance.
The config-pane gate (SSH creds → read → stage → validate → apply) and the
rollback convention (`config.json.bak-<ts>-before-apply` / `-before-write`
on the router) close the loop. Shared-rule batch apply
(`RuleApplyBatchService`) reuses this per-router, skipping unchanged
routers so they don't restart; one router's failure does not block others.

## Focused tests

- `service/router_ssh_dial_test.go` — IPv4-first/IPv6-fallback order and
  immediate abort on auth errors.
- `service/router_config_write_test.go` — `writeScript` backup-before-install
  ordering, sha verification, `WRITTEN`, absence of `restart`, `shq` quoting,
  and no busybox `install -m`.
- `service/router_dns_test.go` — probe classification (`ok`/`poisoned`/
  `nodata`), `parseDnsStatus`, and key steps/ordering in the status, takeover
  and release scripts.
- `service/service_test.go` — default `ROUTER_HOSTS` whitelist and the
  `未配置路由凭据` message consumed by the console gate.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the router_* files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the key check.
- [SSH Console Sessions](../concepts/ssh-console-sessions.md) — shared SSH transport.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — `apply_log` and `routers`.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — backup conventions.
- [Console Data Flow](console-data-flow.md) — read-side cadences and the default-pick write.
- [Rule Hit Simulation](rule-hit-simulation.md) — the simulation companion endpoint.
