---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channels — console draft staging, /router/check, /router/apply SSH orchestration (backup, sing-box check, atomic replace, restart, health gate, automatic rollback) with expectSha optimistic locking, the no-restart /router/config/write variant, DNS takeover, and the companion router endpoints.
tags: [router-apply, ssh, optimistic-lock, rollback, orchestration]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-fb9d4ad04e455743f1d9290e
    resource: repo://service/router_apistatus.go
  - id: openwiki-source-7cbcb2b976c30ab3fe432aa4
    resource: repo://service/router_clients.go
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
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Router Config Apply Flow

sing-box has no reload or write-config API — the Clash `PUT /configs` is a
no-op and the 1.15 `services{type:"api"}` is a read-only gRPC observer. So a
config change is always a *file replace plus restart*, and the whole pipeline
is orchestrated server-side on the admin host ("99") over SSH: upload the
candidate to `/tmp`, run an inline `sh -s` script, and report an outcome. The
router needs **no pre-installed scripts**, only stock paths and binaries;
`ROUTER_CONFIG`, `ROUTER_SINGBOX`, `ROUTER_INIT`, `ROUTER_CLASH_PORT` and
`ROUTER_HOSTS` can override the defaults ([router_ssh.go](../../service/router_ssh.go),
[main.go](../../service/main.go#L190-L232)).

```mermaid
sequenceDiagram
    participant BR as Browser console
    participant HTTP as router_http.go
    participant SSH as router_ssh.go
    participant RT as Router
    BR->>HTTP: POST /router/apply with config and expectSha
    HTTP->>HTTP: requireRouter then routerAuth
    HTTP->>SSH: remoteApplyConfig
    SSH->>RT: sha256sum config and compare expectSha
    alt expectSha mismatch
        SSH-->>HTTP: STALE
        HTTP-->>BR: 409 STALE
    else candidate sha equals current
        SSH-->>HTTP: NO_CHANGE changed false
        HTTP-->>BR: 200 no restart
    else content changed
        SSH->>RT: upload candidate to tmp
        SSH->>RT: sh -s check backup atomic replace restart health
        alt check failed
            RT-->>SSH: CHECK_FAILED
            HTTP-->>BR: 422
        else unhealthy after restart
            RT-->>SSH: UNHEALTHY_ROLLBACK then ROLLBACK_OK
            HTTP-->>BR: 502
        else healthy new pid and 9090 listening
            RT-->>SSH: APPLIED and backup path
            HTTP-->>BR: 200 changed true
        end
    end
```

*The apply flow: optimistic lock first, then a server-orchestrated check /
backup / replace / restart / health sequence with automatic rollback; the HTTP
status is chosen from the remote output markers.*

## The apply pipeline in `router_ssh.go`

`remoteApplyConfig` ([router_ssh.go:317](../../service/router_ssh.go#L317-L356))
runs these steps in order:

1. **Compare `expectSha`** against the router's live `sha256sum` of
   `config.json`. A non-empty `expectSha` that differs returns `STALE`
   → HTTP **409**. If the candidate sha already equals the current sha, it
   returns `changed=false` with `NO_CHANGE` and **skips the restart entirely**.
2. **Upload** the candidate to `/tmp/vault-apply-<nanos>.json` under `umask 077`.
3. **Run `applyScript`** via `sh -s` from stdin with a 180 s overall timeout. The
   embedded script: `sing-box check -c <tmp>` → `cp -p config.json config.json.bak-<ts>-before-apply`
   → `cp -p` + `chmod 644` + `mv` atomic replace → `INIT restart` → health wait.
   On an unhealthy restart it restores the backup, restarts again and reports
   `ROLLBACK_OK` / `ROLLBACK_FAILED`.
4. **Classify the result by output markers, in this fixed precedence**:
   `CHECK_FAILED`, then `ROLLBACK_OK`, then `APPLIED`, then the SSH error, then a
   generic failure. `CHECK_FAILED` and `ROLLBACK_OK` are both failures and must
   be tested *before* `APPLIED`; the script's numeric exit codes (13 check,
   14 backup, 15 install, 16 unhealthy) are only a fallback. Success echoes
   `APPLIED`, `sha=<newSha>` and `downtime_s`.

`handleRouterApply` maps these errors to HTTP codes
([router_http.go:163](../../service/router_http.go#L163-L212)):
**400** bad body / empty config / missing credentials, **401** bad key,
**409** `STALE`, **422** `check 未通过`, **502** SSH / restart / rollback
failures. Successful applies write a best-effort `apply_log` row via
`logApplyWrap`, which extracts the `BACKUP=` path for forensics
([db.go:585](../../service/db.go#L585-L594)).

### The SSH primitives and their invariants

- **Dial retries, never command retries.** `sshDial` retries only the TCP
  connect + session setup (3 attempts, 400/800/1200 ms) to absorb dropbear
  handshake flakiness ([router_ssh.go:52](../../service/router_ssh.go#L52-L86)).
  `Permission denied` / `unable to authenticate` fails immediately — that is a
  wrong password, not a transient error. Once a command *runs* it is never
  retried: many remote scripts use non-zero exits to carry meaning and delete
  temp files or replace binaries, so a rerun yields "no such file" and can have
  non-idempotent side effects. A `/router/check` on bad JSON was observed to
  return the third attempt's misleading error because of an old retry loop.
- **Separate stdout/stderr buffers.** `sshExecStreamHooks` gives stdout and
  stderr distinct locked `syncBuffer`s and merges them manually afterward;
  `x/crypto/ssh` silently drops output if the two share one writer, and the
  locks are needed because an `sess.Run` goroutine may still write after a
  timeout ([router_ssh.go:111](../../service/router_ssh.go#L111-L160)). On overall
  timeout it sends `SIGKILL` and returns the partial output plus the error.
- **Health requires a new pid AND a listening port.** `healthSnippet` polls up
  to 60 seconds, once per second; `sbg_pid` must differ from the pre-restart pid
  *and* `netstat -lnt` must show the clash port listening. Port alone is fooled
  by a lingering socket from the old process
  ([router_ssh.go:211](../../service/router_ssh.go#L211-L227)).
- **No `install` on busybox.** OpenWrt / GL.iNet firmware lacks `install`, so
  both apply and write scripts use `cp -p` + `chmod 644` + `mv` for the atomic
  replace ([router_ssh.go:273](../../service/router_ssh.go#L273-L315)).
- **Config is checked on the router itself**, with the same binary version, via
  `sing-box check -c <tmp>`; the temp file is deleted immediately afterward
  ([router_ssh.go:251](../../service/router_ssh.go#L251-L259)).

`POST /router/restart` reuses the same `healthSnippet` through `restartScript`;
it never edits config, emits `RESTARTED` / `RESTART_UNHEALTHY`, and returns 502
on failure ([router_ssh.go:358](../../service/router_ssh.go#L358-L390)).
`POST /router/check` runs `sing-box check` without writing anything and always
answers 200 with `{ok, output}` — check pass/fail is reported in the payload,
not the status code ([router_http.go:143](../../service/router_http.go#L143-L160)).

## The no-restart write channel (`router_config_write.go`)

Some fields matter only at next boot — canonically a selector outbound's
`default`. Restarting sing-box for those is pure downtime. `POST /router/config/write`
runs a reduced pipeline: the **same** `expectSha` / `NO_CHANGE` compare, a
sing-box check *before* writing, backup to `config.json.bak-<ts>-before-write`,
`cp -p` + `chmod 644` + `mv` atomic replace, and a post-write `sha256sum`
recheck that emits `SHA_MISMATCH` on divergence — but **no restart and no
health gate** ([router_config_write.go:33](../../service/router_config_write.go#L33-L85)).
Its error mapping matches apply (409 `STALE`, 422 check, 502 other), and the
response carries a `note` telling the caller the runtime must be switched
separately ([router_config_write.go:87](../../service/router_config_write.go#L87-L125)).

The "设置为默认" flow uses exactly this split: `setGroupDefault` writes the
member into `outbounds[tag].default` as a pure text transform that preserves key
order ([group-default.ts:40](../../web/console/src/app/group-default.ts#L40-L69));
`FlowAnim.defaultPick` reads the config, writes the transformed text with
`router.writeConfig(..., cfg.sha256)`, then issues a Clash `PUT /proxies` so the
runtime matches immediately — "switch now + persist for next boot" in one
gesture. A failed runtime switch is reported distinctly and does **not** roll
back the already-written default ([flow-anim.ts:1166](../../web/console/src/app/flow-anim.ts#L1166-L1234)).

## DNS takeover (`router_dns.go`)

LAN DNS queries are firewall-REDIRECTed into dnsmasq; if dnsmasq's upstream is
the ISP's plaintext resolver, queries leak past the TUN whenever that resolver
is in `route_exclude_address`, and poisoning returns. The takeover does not
depend on the TUN at all: it points dnsmasq's upstream at `127.0.0.1#5335`,
sing-box's local DNS inbound, so resolution never leaves the box
([router_dns.go:1](../../service/router_dns.go#L1-L27)).

- **`POST /router/dns/status`** is read-only: UCI + effective dnsmasq lines,
  whether sing-box listens on 5335, the `dport 53` redirect count, a live
  `nslookup www.google.com` through dnsmasq, and the backup marker
  `/root/.sbm-dhcp-backup`. The parsed verdict classifies the probe addresses
  against Google ranges as `ok` / `poisoned` / `nodata`; `takenOver` is true only
  when `noresolv=1` and the upstream contains `127.0.0.1#5335`
  ([router_dns.go:56](../../service/router_dns.go#L56-L76),
  [router_dns.go:135](../../service/router_dns.go#L135-L155)).
- **`POST /router/dns/takeover`** first refuses if sing-box is not providing DNS
  on 5335 (would cut off the whole LAN's resolution). It backs up
  `/etc/config/dhcp` to `/root/dhcp.bak-<ts>`, records the path in the marker,
  sets `noresolv=1` and `server=127.0.0.1#5335` via `uci`, commits, restarts
  dnsmasq, then self-probes. If DNS stops answering it runs the release script
  immediately (automatic rollback) and returns 502
  ([router_dns.go:78](../../service/router_dns.go#L78-L99),
  [router_dns.go:274](../../service/router_dns.go#L274-L330)).
- **`POST /router/dns/release`** restores the **whole backup file** when the
  marker points at one, and only falls back to guessing `noresolv=0` with no
  servers when no backup exists
  ([router_dns.go:101](../../service/router_dns.go#L101-L118)).

The console pre-flights takeover with `dns-inbound.ts`: `addDnsInbound` inserts
a `direct`/`udp` DNS inbound on 5335 (tag de-duplicated), but refuses when
`dns.servers` is empty because sing-box would fall back to the system resolver
— dnsmasq itself — forming a loop ([dns-inbound.ts:82](../../web/console/src/app/dns-inbound.ts#L82-L125)).
`ConfigPane.dnsTakeover` uses `takeoverBlock` to distinguish already-taken-over,
missing-inbound (offers fix-and-takeover: apply inbound via `/router/apply`, wait,
then take over), and normal cases ([config-pane.ts:670](../../web/console/src/app/config-pane.ts#L670-L772)).
A failed post-takeover status refresh is a warning, not a failure.

## Console staging chain

Two consoles stage edits before calling the same server channel:

- **Config page** (`ConfigPane`): a connection gate (clash key / SSH creds)
  → read, recording `original` + `sha` → structured or Monaco edits staged into
  `raw` → `pending` is simply `raw !== original` → `stageDoc` re-serializes via
  `serializeConfig` (preserving the original indent and line endings) → local
  JSON/`validateDoc` pre-check plus router-side `/router/check` → `apply()` posts
  `raw` with `sha` as `expectSha`, then re-reads the base
  ([config-pane.ts:497](../../web/console/src/app/config-pane.ts#L497-L535),
  [config-core.ts:47](../../web/console/src/app/config-core.ts#L47-L56)). A 409
  means someone else changed the base and the user must re-read.
- **Flow page** (`ConfigDraftService`): rule-set / group dialogs clone the
  current draft (else `baseDoc`) and call `stage(doc)`; `save()` does a
  credentials pre-check (`needCreds`), serializes against `originalText`, and
  calls `router.apply` with `originalSha` ([config-draft.service.ts:98](../../web/console/src/app/config-draft.service.ts#L98-L136)).
  After a successful save it retries the re-read up to three times; persistent
  re-read failure is degraded to a `warn` because the apply already succeeded —
  it must never be reported as a false "save failed"
  ([config-draft.service.ts:138](../../web/console/src/app/config-draft.service.ts#L138-L148)).
  The draft lives only in memory; cancel or reload discards it.

Shared-rule batch apply reuses this per router: read → transform → `/router/check`
→ `/router/apply`, skipping the restart when the server reports `changed=false`
([rule-apply-batch.service.ts:270](../../web/console/src/app/rule-apply-batch.service.ts#L270-L319)).

## Companion endpoints

All `/router/*` handlers call `requireRouter` — `pickRouter` first (so the
"未配置路由凭据" 400 string stays intact as the console's gate trigger), then
`routerAuth`, which accepts either the 99 `VAULT_KEY` or the router's Clash
secret (verified by a 200 from the router's `/version`)
([router_http.go:30](../../service/router_http.go#L30-L86),
[router_store.go:74](../../service/router_store.go#L74-L88)). Credentials live in
SQLite, are constrained to the `ROUTER_HOSTS` allowlist, and are never echoed
back ([router_store.go:91](../../service/router_store.go#L91-L160)).

| Endpoint | Purpose |
|---|---|
| `GET /router/config` | full `config.json` + size + `sha256` optimistic-lock base; 502 on SSH read failure |
| `POST /router/check` | sing-box check on the router, no write; pass/fail in `{ok, output}` |
| `POST /router/apply` | full orchestration with `expectSha`; 409 / 422 / 502 semantics above |
| `POST /router/config/write` | check + backup + atomic replace, **no restart** |
| `POST /router/restart` | restart only, wait for health; 502 on failure |
| `GET /router/rules` | structured route summary; remote rule-sets marked restart-free, `rules[]` structural ([rules_summary.go:36](../../service/rules_summary.go#L36-L108)) |
| `GET /router/clients` | LAN `IP → MAC/name` from DHCP leases + ARP, degrade-to-partial ([router_clients.go:17](../../service/router_clients.go#L17-L68)) |
| `GET /router/apistatus` | `sing-box api` gRPC CLI over SSH in one session; failure degrades to empty `err` with 200 ([router_apistatus.go:119](../../service/router_apistatus.go#L119-L151)) |
| `POST /router/dns/status\|takeover\|release` | DNS takeover family above |
| `GET\|POST\|DELETE /router/credentials` | SSH credential CRUD, password never returned |
| `GET /router/versions/*` | download cache → arch/libc-aware deploy (musl routers need the musl static binary) |
| `GET /public/rules/preview`, `POST /public/rules/apply` | rewrite `route.rule_set[].url` to a new public base; apply reuses `/router/apply` with the freshly-read sha and logs to `apply_log` ([public_rules.go:143](../../service/public_rules.go#L143-L186)) |

`/router/apply` and `/router/versions/deploy` are synchronous long requests, so
the HTTP server deliberately sets no `WriteTimeout` (only `ReadHeaderTimeout`
and a 2-minute `ReadTimeout`) to avoid cutting off a legitimate apply mid-flight
([main.go:262](../../service/main.go#L262-L282)).

## Focused tests

- `service/equivalence_test.go` — `applyScript` / `restartScript` markers and the
  embedded new-pid + 9090 health condition.
- `service/router_config_write_test.go` — write script backs up before atomic
  `mv`, rechecks sha, and contains **no** restart and no `install -m`.
- `service/router_dns_test.go` — probe classification (`ok` / `poisoned` /
  `nodata`), status parsing, and the takeover/release script key steps.
- `web/console/test/ops/dns-inbound.mjs` and `group-default.mjs` — pure inbound
  add and selector-default transforms, including the no-upstream loop refusal.

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — the
  console staging pipeline and service layer.
- [Go Service Module Map](../architecture/service-modules.md) — the router_* files.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the key check.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — `apply_log`.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) —
  router-side backup naming and manual rollback.
- [Console Data Flow](console-data-flow.md) — read cadences and the default-pick write.
