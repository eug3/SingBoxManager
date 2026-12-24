---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channels end to end — console draft staging and serializeConfig, /router/check, the restart-bearing /router/apply SSH orchestration (lock → check → backup → atomic replace → restart → health → rollback) with expectSha optimistic locking, the no-restart /router/config/write variant, and the DNS takeover flow with its self-probe rollback.
tags: [router-apply, ssh, optimistic-lock, rollback, orchestration]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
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
  - id: openwiki-source-a28d1d37f769424b4eb8eca6
    resource: repo://service/router_ssh_dial_test.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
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
  - id: openwiki-source-6ca66ad6a256a03806f9f087
    resource: repo://web/console/src/app/rule-apply-batch.service.ts
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-a0807abbb1c65ee180bb55f8
    resource: repo://web/console/src/app/save-progress.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Router Config Apply Flow

Two write channels reach a router's `config.json`, both orchestrated from the 99
host over SSH: `POST /router/apply` (replace + restart + health gate + rollback)
and `POST /router/config/write` (replace only, for fields that matter at next
boot). `POST /router/dns/takeover` is their sibling: a different target file
(`/etc/config/dhcp`) with the same backup-then-verify-then-rollback shape.

```mermaid
sequenceDiagram
    participant UI as console
    participant HTTP as router_http.go
    participant SSH as router_ssh.go
    participant RT as router sing-box

    UI->>HTTP: POST /router/apply with host, config, expectSha
    HTTP->>HTTP: preflight, readJSON, requireRouter
    HTTP->>SSH: remoteApplyConfig
    SSH->>RT: sha256sum config.json
    RT-->>SSH: current sha
    alt expectSha set and differs from current
        SSH-->>HTTP: error STALE
        HTTP-->>UI: 409
    else candidate sha equals current
        SSH-->>HTTP: changed false NO_CHANGE
        HTTP-->>UI: 200, not restarted
    else candidate differs
        SSH->>RT: upload candidate to /tmp with umask 077
        SSH->>RT: sh -s with applyScript on stdin
        RT->>RT: sing-box check, backup, cp plus chmod plus mv replace
        RT->>RT: init restart, health waits for new pid and port 9090
        RT-->>SSH: CHECK_FAILED or APPLIED or UNHEALTHY_ROLLBACK plus ROLLBACK_OK
        SSH-->>HTTP: applyResult or marker-carrying error
        HTTP-->>UI: 200 or 422 or 502
    end
```

*The restart-bearing apply path: the optimistic lock and the NO_CHANGE short
circuit are decided in Go before any remote write, the rest runs inside one
inline shell script whose output markers decide the outcome.*

## Why the orchestration lives server-side

sing-box has no reload or write-config API (Clash `PUT /configs` is a no-op; the
1.15 `services` api is gRPC runtime observation), so "change the config" means
file replace plus restart. All of it runs from the admin host over SSH: the
candidate is uploaded to `/tmp`, then executed as an inline `sh -s` script.
**Routers need no pre-installed scripts** — only stock paths and binaries, all
overridable through `ROUTER_CONFIG`, `ROUTER_SINGBOX`, `ROUTER_INIT`, and
`ROUTER_CLASH_PORT` (defaults `/etc/sing-box/config.json`,
`/opt/sing-box/sing-box`, `/etc/init.d/sing-box`, `9090`).

Every host-scoped handler starts with `preflight` → `readJSON` →
`requireRouter`, and `requireRouter` deliberately runs `pickRouter` **before**
`routerAuth`: the 400 text "未配置路由凭据" is what triggers the console's
connection gate. Keys, CORS and the double-key rule live in
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

## `/router/apply` — the restart-bearing pipeline

`handleRouterApply` → `remoteApplyConfig`:

1. **Optimistic lock.** `remoteConfigSha` runs `sha256sum <config> | cut -d' ' -f1`
   over SSH and compares it with `expectSha`. An empty `expectSha` means "no
   check"; a mismatch returns an error whose text starts with `STALE` and maps to
   **409**. The lock is check-then-write: the digest is read in its own SSH
   command before the upload, so it narrows the concurrent-edit window rather
   than making the replace an atomic compare-and-swap.
2. **NO_CHANGE short circuit.** If the candidate's sha256 equals the current one
   the apply returns `changed=false` without uploading, restarting, or touching
   the router; the HTTP response is still 200.
3. **Upload.** The candidate goes to `/tmp/vault-apply-<nanos>.json` through
   `umask 077; cat > <path>` — temporary copies are not world-readable.
4. **Inline script.** `sshExec(..., "sh -s", applyScript(tmp, newSha), 180s)`
   streams the script as stdin. Only `tmp` and `newSha` are interpolated into
   the script text, and both are service-generated numeric/hex strings; the
   config body itself never enters the script.
5. **Remote steps** (`applyScript`): `sing-box check -c $TMP` (exit 13,
   `CHECK_FAILED`) → `cp -p` the live file to `config.json.bak-<ts>-before-apply`
   (exit 14, `BACKUP_FAILED`) → `cp -p $TMP $CFG.tmp && chmod 644 && mv` (exit
   15, `INSTALL_FAILED`) → `sbg_pid` snapshot, `$INIT restart`, then `health`
   (see the health gate below). Healthy prints `APPLIED` plus the new sha and
   `downtime_s`; unhealthy prints `UNHEALTHY_ROLLBACK`, restores the backup,
   restarts again, and prints `ROLLBACK_OK` or `ROLLBACK_FAILED` before exiting
   16.
6. **Outcome classification is by output marker, and the order is load-bearing.**
   The switch tests `CHECK_FAILED`, then `ROLLBACK_OK`, then `APPLIED`, then a
   non-nil SSH error, then the default. `ROLLBACK_OK` and `CHECK_FAILED` are both
   failures and must be tested before anything that could match success; the
   remote exit code is only the fallback.

HTTP mapping for apply: 400 for a bad body / empty `config` / missing credentials,
401 for a bad key, **409** for `STALE`, **422** for "sing-box check 未通过",
**502** for every SSH, restart, or rollback-class failure. Success returns
`{ok, changed, host, log, ms}` and appends an `apply_log` row through
`logApplyWrap` (`sha_from` = caller's `expectSha`, `sha_to` = sha256 of the
applied text, `backup` scraped from the script's `BACKUP=` line); a NO_CHANGE
apply still writes a row with `changed=false`. See
[SQLite Persistence](../concepts/persistence-sqlite.md).

## The no-restart write channel (`router_config_write.go`)

Some fields only matter at next boot — the canonical case is a selector group's
`default`. Restarting sing-box for them is pure downtime, so
`POST /router/config/write` runs a reduced pipeline: the same `expectSha` /
`NO_CHANGE` semantics, then `sing-box check` **from Go** (the check happens
before the upload, so the inline script has no check step), backup
`config.json.bak-<ts>-before-write`, the same `cp -p` + `chmod 644` + `mv`
replace, and finally a `sha256sum` re-read that reports `SHA_MISMATCH` when the
written bytes do not match. Success prints `WRITTEN`, `BACKUP=<path>`, and
`SHA=<got>`. **No restart, no health gate.** Errors map the same way (STALE 409,
check 422, otherwise 502); the response adds `backup`, `sha`, and a `note`
stating that sing-box was not restarted. Unlike apply, this channel writes no
`apply_log` row.

The caller owns how the runtime catches up. The canonical caller is the flow
page's 「设置为默认」 (`flow-anim.ts defaultPick`): read the config, run
`setGroupDefault` from `group-default.ts` (pure text transform — only a
`selector` group has `default`, and an already-matching default is reported as
`changed=false` so nothing is written), `writeConfig` with the read `sha256`,
then a clash `PUT /proxies` to move the runtime immediately. A failed runtime
switch is reported distinctly and does **not** undo the written default. See
[Console Data Flow](console-data-flow.md).

## The health gate and the encoded pitfalls

- **Health = new pid AND `:9090` listening.** `healthSnippet()` defines
  `sbg_pid` (`ps w | grep '[s]ing-box run' | awk '{print $1}' | head -1`) and
  `health(old)`, which polls once a second for up to 60 attempts and succeeds
  only when the pid is non-empty, differs from the pre-restart pid, and
  `netstat -lnt` shows the clash port listening. A port alone is fooled by the
  old process's lingering socket; a pid alone does not mean the API is up. The
  same snippet is embedded by `applyScript` and `restartScript`.
- **`x/crypto/ssh` stdout and stderr must not share a writer** — it silently
  drops output. `sshExecStreamHooks` collects into two locked `syncBuffer`s
  (also because the timeout branch leaves `sess.Run` writing concurrently) and
  merges stdout first, then stderr, inserting a newline if needed.
- **Timeouts kill the remote command.** `sess.Run` runs in a goroutine while a
  `select` waits on the deadline; on expiry the session gets `SIGKILL`, up to
  500 ms is allowed for trailing output, and the collected output is returned
  with the timeout error.
- **Dial retries cover connection setup only.** `sshDial` makes up to 3 attempts
  with 400/800/1200 ms backoff, covering dropbear's flaky handshakes under
  repeated connections. **Commands never retry**: the remote scripts use
  non-zero exit codes to carry meaning, and a re-run both loses the real output
  (only "no such file" survives) and can repeat non-idempotent side effects —
  `/router/check` on bad JSON was observed reporting the third attempt's missing
  file instead of the parse error.
- **IPv4 first, IPv6 second.** `sshDialPreferIPv4` dials `tcp4`, falling back to
  `tcp6` only on non-auth failures: 99's IPv6 default route traverses the
  sing-box TUN and a VPS domain's IPv6 can be reset right after the TCP accept.
  Auth errors ("Permission denied", "unable to authenticate") return
  immediately and are not retried with the same password over IPv6. Dual-stack
  failure keeps both reasons.
- **busybox has no `install`.** OpenWrt/GL.iNet firmware lacks it, so both
  `applyScript` and `writeScript` install with `cp -p` + `chmod 644` + `mv`.

## Companion endpoints

| Route | Behaviour |
|---|---|
| `GET /router/config` | Whole `config.json` plus the `sha256` used as the lock basis; 502 on SSH read failure |
| `POST /router/check` | Real `sing-box check` on the router (upload to `/tmp`, run, delete); always 200, verdict in `ok` / `output` |
| `POST /router/restart` | `restartScript` only: restart → health; `RESTARTED` or `RESTART_UNHEALTHY` (exit 17); 120 s; logged as `apply_log` with `changed=false` |
| `POST /router/config/write` | The no-restart variant above |
| `GET /router/rules` | Structured summary of `route.rule_set` / `route.rules`, flagging which entries are restart-free (remote buckets) and which are structural |
| `POST /router/rules/simulate` | Rule-hit simulation against a supplied config; never writes — see [Rule Hit Simulation](../concepts/rule-hit-simulation.md) |
| `GET /router/clients`, `GET /router/apistatus` | DHCP+ARP name inventory; gRPC status via the sing-box api CLI over SSH, degrading to empty |
| `POST /router/dns/status\|takeover\|release` | DNS takeover below |
| `/router/credentials` GET/POST/DELETE | SSH credential CRUD in the SQLite `routers` table; `ROUTER_HOSTS` whitelist gate (default `192.168.31.32,172.16.8.1`), passwords never echoed, the old `routers.json` is only a first-boot migration source |
| `/router/versions/*` | 99-side download cache and musl-aware deploy (streamed `sshUploadFileProgress`) |
| `/public/rules/preview\|apply` | Rewrites remote `rule_set` URLs to a new public base per router, reusing `remoteApplyConfig` — see [Rewire Public Rules](storage-rewire-public-rules.md) |

## DNS takeover (`router_dns.go`)

**Why it exists.** LAN DNS queries are firewall-REDIRECTed into dnsmasq; when
dnsmasq's upstream is the ISP's plaintext resolver, queries leak past the TUN as
soon as that resolver IP lands in `route_exclude_address` (for example excluding
`2400:3200::/32`), and poisoning returns. The fix does not depend on the TUN at
all: point dnsmasq's upstream at `127.0.0.1#5335`, sing-box's local DNS inbound,
so resolution never leaves the box.

- **`POST /router/dns/status`** — read-only inventory in one tagged script:
  `uci` `noresolv`/`server` lines, the effective
  `/var/etc/dnsmasq.conf.*` lines, whether something listens on `:5335`
  (`singboxDns`), the count of firewall `dport 53` redirects, a live
  `nslookup www.google.com 127.0.0.1` probe, and the backup marker
  `/root/.sbm-dhcp-backup`. `classifyGoogleProbe` maps the answers to a verdict:
  `ok` (any address inside `googleRanges`), `poisoned` (addresses, none of them
  Google — observed answers are Facebook/Twitter ranges), `nodata` (no
  addresses). `takenOver` means `noresolv=1` **and** an upstream containing
  `127.0.0.1#5335`.
- **`POST /router/dns/takeover`** — the handler first re-reads status and
  refuses with 400 when `singboxDns` is false (message carries the status object,
  so the console can render it), because pointing dnsmasq at a dead port breaks
  resolution for the whole LAN; a failed status read does not block. The script
  then writes a backup to `/root/dhcp.bak-<ts>` once (path recorded in the
  marker, re-used if the marker and file still exist), sets
  `dhcp.@dnsmasq[0].noresolv='1'` and a single `server='127.0.0.1#5335'` via
  uci, commits, restarts dnsmasq (falling back to reload), sleeps 2 s, and
  self-probes with `nslookup`. `DNS_TAKEOVER_DONE` means answers came back;
  anything else triggers `dnsReleaseScript` immediately and a 502 whose error is
  "接管后 DNS 无应答，已自动回滚" (or a rollback-failed variant asking for manual
  intervention). On success the handler refreshes the status; a refresh failure
  only attaches a `warning`.
- **`POST /router/dns/release`** — restore prefers the **whole backup file** over
  guessing old values (`cp -a "$BK" /etc/config/dhcp`, marker removed); only if
  the marker survives without a usable backup does it fall back to
  `noresolv='0'` plus deleting the server list. Success requires the
  `DNS_RELEASE_DONE` marker, otherwise 502. Neither DNS endpoint writes
  `apply_log`.
- **Console pre-flight (`dns-inbound.ts`).** `takeoverBlock` classifies the
  status as `taken` (nothing to do), `no-inbound`, or clear.
  `addDnsInbound` is a pure text transform that appends
  `{type: 'direct', tag: 'dns-in', listen: '127.0.0.1', listen_port: 5335}`
  (deduplicating the tag), and refuses two cases that would break the LAN:
  non-JSON config, and a `dns` section with no `servers` — there sing-box would
  fall back to the system resolver, which *is* dnsmasq, creating a loop.
  `config-pane.ts` then applies that plan through `/router/apply` with the
  `sha256` from its own fresh `/router/config` read, waits ~2.5 s, re-checks
  `singboxDns`, and only then calls takeover; if `added` is false it shows the
  reason and writes nothing.

## Frontend staging chain

The console side is two cooperating pieces — the component inventory and the
`serializeConfig` formatting invariant belong to
[Angular Console Architecture](../architecture/console-frontend.md); this is the
control flow that ends in `/router/apply`.

- **`ConfigDraftService`** (flow-page dialogs ③/④) holds `originalText`,
  `originalSha`, `baseDoc` and a single in-memory `draft` (`dirty` drives the
  cross-tab pending bar). `load` clears the draft and re-reads the base; dialogs
  call `stage(doc)`; `save` runs a credential pre-check against
  `/router/credentials` (missing or `configured:false` → `needCreds` and no
  apply), then `serializeConfig(doc, originalText)` and
  `router.apply(backend, text, originalSha)`. On success it clears the draft and
  `refreshAfterSave` re-reads the base, retrying 3 times and **downgrading a
  re-read failure to `warn`** — a successful apply must never be reported as a
  failed save. `CRED_ERR` (credentials / `Permission denied` / `ssh`) sets
  `needCreds` on the error path too, since credentials may have gone stale.
- **`ConfigPane`** (`config-pane.ts`) is the config page gate: connect (clash key
  + SSH credentials) → read (records the sha) → stage (Monaco, rule selector,
  group board, node dialogs, TUN excludes all funnel into `enterReview`) →
  validate (`/router/check` plus a local `validateDoc`) → apply. `apply()`
  blocks outright on a JSON syntax error, asks for confirmation when structural
  issues exist, passes `sha` as `expectSha`, then reloads and prepends the apply
  summary to the log because the reload overwrites it.
- **`SaveProgressDialog`** (`save-progress.ts`, driven by `backend-pane.ts`)
  renders the five steps read → upload/backup → check → restart → health. Since
  the backend apply is one blocking SSH call, step advance is time-estimated and
  the real result wins at the end. `classifySaveError` picks the failure title,
  step, hint, and footer from the error text: network (status 0 — outcome is
  unknown, check the router), `STALE`, `sing-box check 未通过`, rollback
  (`自动回滚`/`ROLLBACK_OK`), credential, upload, default. Only genuinely rolled
  back failures claim rollback.
- **Batch callers** reuse the same per-router chain without a client-side skip:
  `rule-apply-batch.service.ts` and `rule-editor.ts` read, transform,
  `serializeConfig`, pre-check with `/router/check`, then apply with the read
  `sha256`, reporting the server's `changed=false` as "内容未变，未重启".

Rollback forensics relies on the router-side copies the scripts leave behind:
`config.json.bak-<ts>-before-apply` and `config.json.bak-<ts>-before-write`
(plus `/root/dhcp.bak-<ts>` for DNS), with the apply backup path additionally
persisted in `apply_log`.

## Focused tests

- `router_config_write_test.go` pins the no-restart contract: the write script
  must back up before installing, install with `mv`, re-verify `sha256sum`,
  emit `WRITTEN` and `BACKUP=`, and must **not** contain `restart`, `REBOOT`,
  `STARTED`, or `install -m` (the OpenWrt regression).
- `router_ssh_dial_test.go` pins `sshDialPreferIPv4` ordering, the no-fallback on
  auth errors, and the both-families failure message, plus `isSSHAuthError`.
- `router_dns_test.go` pins `classifyGoogleProbe`, `parseDnsStatus` on poisoned
  and taken-over captures, `uciValue`, and the required backup/set/probe markers
  of the three DNS scripts (including the "backup before uci set" ordering and
  the nslookup parsing rules).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the staging components and `serializeConfig`.
- [Console Data Flow](console-data-flow.md) — read cadences and the 「设置为默认」 write.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the operational view of the rollback markers.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the double-key rule behind `requireRouter`.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — `apply_log` and the `routers` credential table.
- [Go Service Module Map](../architecture/service-modules.md) — the three `router_*` files in context.
- [SSH Access & Terminal](../concepts/ssh-access-and-terminal.md) — the interactive console that shares this SSH transport.
- [Rewire Public Rules](storage-rewire-public-rules.md) — the batch rewrite that reuses `remoteApplyConfig`.
