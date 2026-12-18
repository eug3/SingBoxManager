---
type: workflow
title: Router Config Apply Flow
description: How a router's config.json change reaches the device — the console staging chain, /router/check, the /router/apply SSH pipeline (expectSha optimistic lock, backup, atomic replace, restart, health gate, failure rollback), the no-restart /router/config/write channel for next-boot-only fields, DNS takeover, and the companion endpoints.
tags: [router-apply, ssh, optimistic-lock, rollback, orchestration, dns-takeover]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-fb9d4ad04e455743f1d9290e
    resource: repo://service/router_apistatus.go
  - id: openwiki-source-d80f1bd5562c8ddfd95e2987
    resource: repo://service/router_config_write.go
  - id: openwiki-source-7294fcfed33658b64ef7deae
    resource: repo://service/router_dns.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-623c03abf57a8c4c0d33a8f6
    resource: repo://web/console/src/app/clash.service.ts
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
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Router Config Apply Flow

Every config write is orchestrated on the admin host ("99"): the browser
never talks to the router's SSH or filesystem directly. The console stages a
full `config.json` text, then calls one of two server-side channels — the
restarting **apply** pipeline or the no-restart **config/write** pipeline —
over the `/router/*` API. DNS takeover is a separate, related channel that
rewrites the router's dnsmasq configuration.

```mermaid
sequenceDiagram
    participant BR as Browser console
    participant RH as router_http.go
    participant RS as router_ssh.go
    participant RT as Router
    BR->>RH: POST /router/apply with expectSha
    RH->>RH: pickRouter then routerAuth
    RH->>RS: remoteApplyConfig
    RS->>RT: sha256sum config and compare expectSha
    RS->>RT: upload candidate to /tmp
    RS->>RT: run inline script check backup replace restart health
    RT-->>RS: APPLIED or CHECK_FAILED or UNHEALTHY_ROLLBACK
    RS-->>RH: applyResult changed and log
    RH-->>BR: 200 or 409 or 422 or 502
```

*Figure: the `/router/apply` request path — browser → HTTP handler → SSH
orchestration → router, with the optimistic-lock check and marker-based
outcome.*

The pipeline is synchronous from the caller's perspective: the handler does
not respond until backup, check, replace, restart, health check, and any
rollback have all finished on the device.

## Why orchestration lives server-side

sing-box has no reload/write-config API — the Clash API's `PUT /configs` is a
no-op, and the 1.15 `services{type:"api"}` service is a read-only gRPC runtime
observer. So "change config → take effect" means **replace the file and
restart the process**. All of it runs from 99 over SSH: upload the candidate
to `/tmp`, then execute an inline `sh -s` script from stdin. Routers need **no
pre-installed scripts** — only stock paths and binaries are used
(`/opt/sing-box/sing-box`, `/etc/init.d/sing-box`, `netstat`, `sha256sum`,
`cp`/`mv`). Those paths are overridable with `ROUTER_CONFIG`,
`ROUTER_SINGBOX`, and `ROUTER_INIT`; the health-check port uses
`ROUTER_CLASH_PORT` (default 9090) ([router_ssh.go](../../service/router_ssh.go)).

## HTTP layer, auth, and error contract

All `/router/*` endpoints share the same front door in
[router_http.go](../../service/router_http.go). `preflight` handles CORS and
OPTIONS; `requireRouter` then calls `pickRouter` **before** `routerAuth`.
That order is deliberate: the "未配置路由凭据" (no router credentials
configured) 400 text is the trigger the console's connection gate watches
for, so it must win over an auth failure.

A request key is accepted if it is either 99's `VAULT_KEY` **or** a secret the
target router's Clash API accepts — verified by probing
`GET http://<host>:<ROUTER_CLASH_PORT>/version` with `Authorization: Bearer
<key>` and requiring a 200. `X-Vault-Key` takes precedence over the legacy
`X-Router-Key` header. Credentials themselves live in SQLite (`routers`
table), are never echoed by any endpoint, and hosts must match the
`ROUTER_HOSTS` allowlist (default two LAN routers). Legacy `routers.json` is a
one-time migration source only. See [router_store.go](../../service/router_store.go).

The apply/config-write handlers map failures by substring of the error text:

| Condition | HTTP status |
|---|---|
| missing/empty config, missing credentials | 400 |
| bad key | 401 |
| `expectSha` mismatch (`STALE`) | 409 |
| `sing-box check` failed | 422 |
| SSH / restart / rollback failure | 502 |

Success returns `{ok, changed, host, log, ms}`; `changed=false` means the
content matched the on-device file and no restart happened.

## The restarting apply pipeline (`/router/apply`)

`remoteApplyConfig` in [router_ssh.go](../../service/router_ssh.go) runs these
steps in order:

1. **Optimistic lock.** `remoteConfigSha` runs `sha256sum <config> | cut -d' '
   -f1` on the router. If the caller supplied a non-empty `expectSha` and it
   differs from the current sha, the write is rejected as `STALE` (→ 409) —
   this prevents a stale console tab from overwriting someone else's change.
2. **No-op short-circuit.** If `sha256Hex(candidate) == current sha`, return
   `changed=false` with `NO_CHANGE`; no upload, no restart.
3. **Upload + inline script.** The candidate is written to
   `/tmp/vault-apply-<nano>.json` (umask 077), then `applyScript` is piped to
   `sh -s` with a 180-second timeout.

The inline `applyScript` embeds the health-check helper and, in order:
`sing-box check -c $TMP` → backup to `<config>.bak-<ts>-before-apply` →
atomic replace via `cp -p` + `chmod 644` + `mv` → `init restart` → health
gate. On an unhealthy restart it copies the backup back, restarts again, and
reports `ROLLBACK_OK` or `ROLLBACK_FAILED`. Exit codes are 13 (check),
14 (backup), 15 (replace), 16 (unhealthy), 0 (success), but the Go caller
judges by **output markers**, because a single run can emit several:

- `CHECK_FAILED`, `BACKUP_FAILED`, `INSTALL_FAILED`, `BACKUP=<path>`,
  `APPLIED`, `UNHEALTHY_ROLLBACK`, `ROLLBACK_OK`, `ROLLBACK_FAILED`.
- The check order matters: `CHECK_FAILED` and `ROLLBACK_OK` are failures and
  are tested **before** `APPLIED` (a script can print a rollback marker and
  still have matched a naive `APPLIED` search).

`/router/check` is the read-only cousin: it uploads the candidate, runs
`sing-box check -c` on the device (same binary version, more reliable than
simulating on 99), deletes the temp file, and always returns HTTP 200 with
`ok`/`output` — the check result, not the status code, is the verdict.
`/router/restart` uses a reduced script (restart + health gate only, no file
change) and logs a `RESTART` entry. For both apply and check, stdout and
stderr are captured separately and merged afterward (see pitfalls below).

Every successful apply, restart, and public-rules apply writes an `apply_log`
row (host, changed, before/after sha, backup path, duration) via
`logApplyWrap` in [db.go](../../service/db.go); the logging is best-effort
and only emits a log line on failure.

## The no-restart write channel (`/router/config/write`)

Some fields only matter at next boot — the canonical case is a selector
group's `default`. Restarting sing-box for them is pure downtime, so
[router_config_write.go](../../service/router_config_write.go) runs a reduced
pipeline in `remoteWriteConfigNoRestart`:

1. Read current sha and compare `expectSha` (`STALE` → 409).
2. `newSha == current` → `changed=false`, `NO_CHANGE`.
3. `remoteCheckConfig` on the router (upload to `/tmp/vault-check-<nano>.json`,
   `sing-box check -c`, delete temp).
4. `writeScript` backs up to `<config>.bak-<ts>-before-write`, replaces with
   `cp -p` + `chmod 644` + `mv`, then re-runs `sha256sum` and verifies it
   equals `candidate_sha` (`SHA_MISMATCH` → exit 33).

**No restart, no health gate.** The response carries a `note` telling the
caller the field takes effect next boot and that runtime must be switched
separately. The console's "设置为默认" (set as default) flow in
[flow-anim.ts](../../web/console/src/app/flow-anim.ts) is the reference
pattern: `setGroupDefault` edits `outbounds[tag].default`, `writeConfig`
persists it with `expectSha`, then `clash.select` issues `PUT
/proxies/<group>` to make the running selector match immediately — a failed
runtime switch does not undo the persisted default. See
[Console Data Flow](console-data-flow.md).

Note that `/router/config/write` does **not** write an `apply_log` row (only
the restarting channels call `logApplyWrap`).

## SSH transport invariants and hard-won pitfalls

The SSH layer in [router_ssh.go](../../service/router_ssh.go) encodes several
lessons learned in production:

- **Dial vs. command retries.** `sshDial` retries only connection/session
  setup, three times with 400/800/1200 ms backoff, to absorb dropbear's
  handshake flakiness under rapid connections. `Permission denied` /
  `unable to authenticate` fails immediately (that is a wrong password).
  Executed **commands are never retried**: the remote scripts use non-zero
  exits and output markers as real results and often delete temp files or
  replace binaries, so a replay would only yield "no such file" and could
  have non-idempotent side effects (the old retry masked a bad-JSON check
  error behind a third-run "open …: no such file").
- **Separate stdout/stderr buffers.** `x/crypto/ssh` silently drops output
  when stdout and stderr share one writer, so each gets a mutex-guarded
  `syncBuffer`, merged afterward with stdout first. Locking is required
  because a timed-out `sess.Run` goroutine may still write while the result
  is snapshotted (`-race` would otherwise flag it).
- **Health = new pid AND port listening.** The helper requires a fresh
  `sing-box run` pid **and** the clash port listening, polling once per second
  for up to 60 seconds. Port alone is fooled by the old process's lingering
  socket.
- **Overall timeout.** `sshExecStreamHooks` runs `sess.Run` in a goroutine
  behind a `select`; on timeout it sends SIGKILL, briefly drains residual
  output, and returns the partial output plus a timeout error.
- **busybox has no `install`.** OpenWrt/GL.iNet firmware reports
  `install: not found`, so both `applyScript` and `writeScript` use
  `cp -p` + `chmod 644` + `mv` for the atomic replace.
- **Shell safety.** Remote paths and sha values are single-quoted through
  `shq`; the candidate config body itself goes through a `/tmp` file, never
  interpolated into the script text. SSH credentials stay server-side and
  never reach the browser.

## Companion endpoints

Registered in [main.go](../../service/main.go):

- `GET /router/config` — full config text plus `sha256` (the optimistic-lock
  baseline) and size; read via SSH `cat`.
- `POST /router/check`, `POST /router/apply`, `POST /router/restart`,
  `POST /router/config/write` — the write/validate channels above.
- `GET /router/rules` — structured rule summary (read-only).
- `GET /router/clients` — LAN client roster merging DHCP leases with the ARP
  table into IP → MAC/name.
- `GET /router/apistatus` — runtime stats (uptime, goroutines, in/out
  connections, selected group members) obtained by running the `sing-box
  api` CLI over SSH against the gRPC service, since the browser cannot parse
  protobuf. Failures degrade to empty values plus a reason.
- `POST /router/dns/status|takeover|release` — DNS takeover (below).
- `GET|POST|DELETE /router/credentials` — SSH credential CRUD (no password
  echoed; host constrained to `ROUTER_HOSTS`).
- `GET /router/versions*` and `POST /router/versions/{download,deploy,remove}`
  — download cache on 99, musl-aware deploy to the router.
- `GET /public/rules/preview`, `POST /public/rules/apply` — rewrite remote
  `route.rule_set` URLs to a new public base and re-apply each affected
  router through `remoteApplyConfig` (same backup → check → replace →
  restart → health → rollback path, with `confirm=true` required).

## DNS takeover (`router_dns.go`)

**Why it exists.** LAN DNS queries are firewall-REDIRECTed into the router's
dnsmasq. If dnsmasq's upstream is the ISP's plaintext resolver, queries leak
past the TUN whenever that resolver's IP lands in `route_exclude_address`,
and DNS poisoning returns (e.g. `www.google.com` resolving to a Facebook
address). The fix does not depend on TUN at all: point dnsmasq's upstream at
`127.0.0.1#5335`, sing-box's local DNS inbound, so resolution never leaves
the box ([router_dns.go](../../service/router_dns.go)).

- **`POST /router/dns/status`** — read-only inventory: effective `no-resolv`
  / `server=` lines, whether sing-box listens on 5335, firewall `dport 53`
  redirect count, a live `nslookup www.google.com 127.0.0.1` probe classified
  as `ok` / `poisoned` / `nodata` (by comparing answers to known Google IP
  ranges), and the backup-marker file `/root/.sbm-dhcp-backup`.
  `TakenOver` is true only when `noresolv=1` and a server contains
  `127.0.0.1#5335`.
- **`POST /router/dns/takeover`** — first refuses if the preflight status
  shows no sing-box on port 5335 (adding the upstream would cut off all
  resolution). Otherwise backs up `/etc/config/dhcp` to
  `/root/dhcp.bak-<ts>` (path recorded in the marker), sets `noresolv=1` and
  `server=127.0.0.1#5335` via uci, commits, restarts dnsmasq, then
  **self-probes and auto-rolls back** via the release script if DNS stops
  answering (`DNS_TAKEOVER_NO_ANSWER` → 502).
- **`POST /router/dns/release`** — restores the **whole backup file** rather
  than guessing prior values; falls back to `noresolv=0` only when no backup
  exists.

The console pre-flights takeover with
[dns-inbound.ts](../../web/console/src/app/dns-inbound.ts): `takeoverBlock`
reports `taken` / `no-inbound`, and `addDnsInbound` offers to add a
`direct`/`udp` inbound on 5335 first (write via apply → check/backup/restart),
but refuses when the `dns` section has no `servers` upstream, because that
would form a `dnsmasq → sing-box → dnsmasq` loop. The panel drives this in
[config-pane.ts](../../web/console/src/app/config-pane.ts).

## Frontend staging chain

Two related console paths stage changes before any write:

- **Config pane** ([config-pane.ts](../../web/console/src/app/config-pane.ts)):
  connection gate (Clash key + SSH credentials) → read (record original
  text and `sha`) → edit in the read-only node table or Monaco → stage
  (`raw` diverges from `original`, yellow banner + line diff) → validate
  (local `validateDoc` plus router `sing-box check`) → "应用并重启" with
  `expectSha` → re-read. `pending` is a text comparison, so even a manual
  Monaco edit participates. Backups land on the router as
  `config.json.bak-<ts>-before-apply` (or `-before-write`).
- **Flow-diagram drafts** ([config-draft.service.ts](../../web/console/src/app/config-draft.service.ts)):
  `load` captures `originalText`/`originalSha`/`baseDoc`; dialogs call
  `stage`; `save` does a credentials pre-check (`needCreds` opens the
  credential dialog), then `serializeConfig` re-emits JSON with the original
  indentation and CRLF/LF style (from [config-core.ts](../../web/console/src/app/config-core.ts),
  re-exported through `config-ops.ts`), calls apply with `expectSha`, clears
  the draft, and re-reads the base. A post-save re-read failure is retried
  three times and then **degraded from `error` to `warn`**, never reported as
  a false "save failed", since apply already succeeded and passed the health
  gate. Drafts are memory-only and are scoped to one router by `backend`.

Shared-rule batch apply
([rule-apply-batch.service.ts](../../web/console/src/app/rule-apply-batch.service.ts))
reuses this per-router chain (read → apply refs → check → apply), skipping
routers whose computed config is unchanged (`changed=false`, no restart).

## Focused tests

- `router_config_write_test.go` asserts `writeScript` backs up before install,
  uses `cp -p`/`mv`, re-checks sha, emits `WRITTEN`/`BACKUP=`, contains **no**
  restart, avoids `install -m`, and single-quotes path and sha.
- `router_dns_test.go` covers `classifyGoogleProbe` (real Google ranges vs.
  observed poisoned Facebook IPs vs. `nodata`), `parseDnsStatus` (UCI,
  effective file, listener, redirects, probe, backup marker, `TakenOver`),
  `uciValue`, and required script steps (backup before edit, `$(...)` not
  `$((...))`, `Address:`-based probe parsing).

## Related pages

- [Console Frontend](../architecture/console-frontend.md) and
  [Go Service Module Map](../architecture/service-modules.md) — where the
  router_* files and console services sit.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the key check.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — credential and
  `apply_log` storage.
- [Console Data Flow](console-data-flow.md) — read-side cadences and the
  default-pick write.
