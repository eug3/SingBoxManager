---
type: workflow
title: Router Config Apply Flow
description: The router configuration write channel — server-side SSH orchestration of read, check, backup, atomic replace, restart, health gate and rollback for /router/apply, the no-restart /router/config/write variant, DNS takeover, the companion read endpoints, the pitfalls encoded in the scripts, and the console's staging chain.
tags: [router-apply, ssh, optimistic-lock, rollback, orchestration, dns-takeover]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-52ccdf5cb207acab40fa1708
    resource: repo://service/equivalence_test.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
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
  - id: openwiki-source-3fd6b4d6fe8a8bf0e5774f47
    resource: repo://service/rules_summary_test.go
  - id: openwiki-source-4de9d5159c4c459ecd5ae4f8
    resource: repo://service/rules_summary.go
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
  - id: openwiki-source-6ca66ad6a256a03806f9f087
    resource: repo://web/console/src/app/rule-apply-batch.service.ts
  - id: openwiki-source-8d61837777fc6cc4f2bbb4a6
    resource: repo://web/console/src/app/rule-simulator.ts
  - id: openwiki-source-2b9a0518ac512166e86721f6
    resource: repo://web/console/src/app/tun-exclude-panel.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Router Config Apply Flow

sing-box exposes no reload or write-config API (the Clash `PUT /configs` is a
no-op, and the 1.15 `services{type:"api"}` endpoint is read-only runtime
observation), so "change the config" always means *replace the file and restart
the process*. All of that runs from the 99 admin host over SSH: the candidate is
uploaded to `/tmp`, and an inline `sh -s` script performs check → backup →
atomic replace → restart → health gate → rollback. **Routers need nothing
pre-installed** — only stock binaries and paths, all overridable by env
(`ROUTER_CONFIG`, `ROUTER_SINGBOX`, `ROUTER_INIT`, `ROUTER_CLASH_PORT`).

```mermaid
sequenceDiagram
    participant BR as browser console
    participant HTTP as router_http.go
    participant SSH as router_ssh.go
    participant RT as router
    BR->>HTTP: POST /router/apply host config expectSha
    HTTP->>HTTP: requireRouter picks the router then validates the key
    HTTP->>SSH: remoteApplyConfig
    SSH->>RT: sha256sum config.json
    SSH->>SSH: compare expectSha then compare candidate sha
    SSH->>RT: upload candidate to /tmp/vault-apply-ns.json
    SSH->>RT: sh -s with the inline apply script
    RT-->>SSH: CHECK_FAILED or APPLIED or UNHEALTHY_ROLLBACK then ROLLBACK_OK
    SSH-->>HTTP: applyResult or marker error
    HTTP-->>BR: 200 changed flag or 409 STALE or 422 check or 502 ssh rollback
```

*Request path of `POST /router/apply`: a single SSH session carries the inline
script that checks, backs up, replaces, restarts and rolls back.*

## Entry points and the shared request gate

Every `/router/*` handler runs the same two-step gate in
[`service/router_http.go`](../../service/router_http.go): `requireRouter` calls
`pickRouter(host)` first and `routerAuth` second. The order is load-bearing —
the `400` body `未配置路由凭据（host …）` is the literal trigger the console's
connection gate matches on (see the staging chain below), so a missing router
credential must not be pre-empted by a `401`.

`routerAuth` accepts either 99's `VAULT_KEY` or any key the target router's
clash API accepts (the key is probed with `GET http://<host>:<ROUTER_CLASH_PORT>/version`
using `Authorization: Bearer`). Endpoints that are not scoped to a single router
(the credentials list and `/public/rules/preview|apply`) call `routerAuth` with
an empty host, which tries every configured router; credentials set/delete pass
the request's host. Keys come from `X-Vault-Key` (with `X-Router-Key` as a
legacy fallback). Full key model:
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

Body parsing differs per handler: `apply`, `check`, `config/write` and the DNS
endpoints use strict `readJSON` (`400` on a malformed body), while
`/router/restart` uses `readJSONLenient` because its body may be omitted (only
`host` is required).

## `POST /router/apply` — the restart pipeline

`remoteApplyConfig` in [`service/router_ssh.go`](../../service/router_ssh.go) is
the whole pipeline:

1. **Read the current sha** — `sha256sum <config> | cut -d' ' -f1` (20 s timeout).
2. **Optimistic lock** — when `expectSha` is non-empty and differs from the
   current sha, the call fails with `STALE …`; the handler maps that to **409**.
   An empty `expectSha` skips the comparison (the lock is opt-in).
3. **No-op detection** — if the candidate's sha equals the current sha, the
   response is `{changed:false}` with a `NO_CHANGE` log and **no restart**.
4. **Upload** the candidate to `/tmp/vault-apply-<ns>.json` with `umask 077`.
5. **Inline script** (`sh -s`, 180 s timeout) runs the five steps below.
6. **Marker-word verdict** — outcome is decided by scanning the script output,
   not by exit code, and `CHECK_FAILED` / `ROLLBACK_OK` are tested **before**
   `APPLIED` because they are failures that also print success-looking text.

```mermaid
flowchart TD
    A["upload candidate to tmp file"] --> B["sing-box check on router"]
    B -->|fail| C["CHECK_FAILED exit 13 maps to HTTP 422"]
    B -->|pass| D["backup config.json to bak-ts-before-apply"]
    D -->|fail| E["BACKUP_FAILED exit 14 maps to HTTP 502"]
    D --> F["cp then chmod 644 then mv atomic replace"]
    F -->|fail| G["INSTALL_FAILED exit 15 maps to HTTP 502"]
    F --> H["init restart then health gate new pid and 9090 listening"]
    H -->|healthy| I["APPLIED exit 0 maps to HTTP 200 changed true"]
    H -->|unhealthy| J["UNHEALTHY_ROLLBACK restore backup and restart"]
    J -->|healthy again| K["ROLLBACK_OK exit 16 maps to HTTP 502"]
    J -->|still unhealthy| L["ROLLBACK_FAILED exit 16 maps to HTTP 502"]
```

*The inline `applyScript` decision tree: markers decide the outcome, and the
unhealthy branch restores the backup before restarting again.*

| Marker | Script exit | Handler result |
|---|---|---|
| `CHECK_FAILED` | 13 | `422` (`sing-box check 未通过`) |
| `BACKUP_FAILED` / `INSTALL_FAILED` | 14 / 15 | `502` |
| `APPLIED` (+ `sha=`, `downtime_s=`) | 0 | `200` `{ok, changed:true, log, ms}` |
| `UNHEALTHY_ROLLBACK` + `ROLLBACK_OK` | 16 | `502` (`已自动回滚`) |
| `UNHEALTHY_ROLLBACK` + `ROLLBACK_FAILED` | 16 | `502` with the full output |

Success and restart calls are recorded in SQLite `apply_log` through
`logApplyWrap` (host, changed, sha-from, sha-to, backup extracted from the
`BACKUP=` line, ms) — see [SQLite Persistence](../concepts/persistence-sqlite.md).
The backup name on the router is `config.json.bak-<ts>-before-apply`; the
convention across all layers is catalogued in
[Health Checks & Rollback](../operations/health-checks-and-rollback.md).

## `POST /router/config/write` — the no-restart channel

Some fields only take effect at next boot; the canonical case is a selector
group's `default`. Restarting sing-box for them is pure downtime, so
[`service/router_config_write.go`](../../service/router_config_write.go) runs a
reduced pipeline with the same lock semantics:

server-side `expectSha` compare (same `STALE` → 409, same `NO_CHANGE`) →
`sing-box check` **in Go** via `remoteCheckConfig` (upload, check, delete; → 422
on failure) → upload to `/tmp/vault-write-<ns>.json` → backup
`config.json.bak-<ts>-before-write` → `cp -p` + `chmod 644` + `mv` → re-read the
written sha and fail with `SHA_MISMATCH` if it differs → `WRITTEN`.

**No restart, no health gate.** The response carries a `note` reminding the
caller that runtime has not moved, and — unlike `apply` and `restart` — this
path writes no `apply_log` row (it only logs to stdout). The caller is
responsible for runtime catch-up: the flow view's 「设置为默认」 (`defaultPick` in
`flow-anim.ts`) follows the write with a clash `PUT /proxies/<group>` so the
running selector matches the new default immediately, and reports the two
outcomes separately (write succeeded / runtime switch failed). Read-side
cadences are in [Console Data Flow](console-data-flow.md).

## The SSH transport layer

[`service/router_ssh.go`](../../service/router_ssh.go) is the shared transport
for every router write and read.

- **Dial preference: IPv4 first, IPv6 fallback.** `sshDialPreferIPv4` dials
  `tcp4` and only falls back to `tcp6` when the IPv4 attempt fails for a
  non-auth reason. Motivation (recorded in the code, 2026-12-23): 99's IPv6
  default route goes through the sing-box TUN, so a VPS hostname's IPv6 address
  can be blackholed by an outbound without IPv6 — TCP connects then resets,
  while IPv4 bypasses the TUN. When the error is already an auth error
  (`Permission denied` / `unable to authenticate`, matched by `isSSHAuthError`)
  the function returns immediately instead of retrying the same password on the
  other family. Both failure reasons are preserved in the returned error.
- **Connection retries, never command retries.** `sshDial` retries the dial up
  to 3 times with 400/800/1200 ms backoff (dropbear drops handshakes under
  bursts), creates the session once after a successful dial, and fails instantly
  on auth errors. `sshExec*` does **not** retry: the remote scripts
  deliberately use non-zero exit codes to signal
  results and are not idempotent (they delete temp files, replace binaries), and
  re-running a failed `/router/check` once masked the real JSON error behind
  `open …: no such file`.
- **Separate stdout/stderr buffers.** `x/crypto/ssh` silently drops output when
  `Stdout` and `Stderr` share a writer, so output goes into two locked
  `syncBuffer`s and is merged stdout-first afterwards (with a newline fixup so
  lines do not run together). The lock exists because the timeout branch returns
  while the `sess.Run` goroutine may still be writing.
- **Overall timeout = SIGKILL.** On timeout the session is sent `ssh.SIGKILL`, a
  short grace period lets the goroutine flush, and the partial output is
  returned alongside the timeout error. Per-call budgets: read config 30 s, sha
  20 s, upload 30 s, check 90 s, apply 180 s, restart 120 s, DNS 90 s.
- **Health gate.** `healthSnippet()` is embedded verbatim in `applyScript`,
  `restartScript` and the version deploy script: it captures the current
  `sing-box run` pid, restarts, then polls once per second for up to 60 s until
  **both** a different pid exists **and** `:<ROUTER_CLASH_PORT>` (default 9090)
  is listening.
- **Uploads.** `remoteUpload` is `umask 077; cat > <path>`; large binaries use
  the streaming `sshUploadFile` / `sshUploadFileProgress` so the file is never
  read into memory.

The HTTP server is deliberately built without a `WriteTimeout` (in
[`service/main.go`](../../service/main.go)) because `apply` and
`/router/versions/deploy` are synchronous long requests; `ReadTimeout` is 2
minutes so the full config body can be received.

## Pitfalls encoded in the code

| Pitfall | What the code does instead |
|---|---|
| Shared stdout/stderr writer drops output | Two locked buffers, merged after |
| Port-only health check fooled by lingering sockets | New pid **and** `:9090` listening, up to 60 s |
| Retrying commands masks real errors and re-runs side effects | Only the dial retries; commands never do |
| Wrong password retried / tried on the other address family | `Permission denied` / `unable to authenticate` fails at once |
| OpenWrt/GL.iNet busybox has no `install` | `cp -p` + `chmod 644` + `mv` in both write scripts |
| Config text leaking into shell | Candidate content travels as a `/tmp` file or stdin; only server-generated hex/number values are interpolated; paths and shas are single-quoted via `shq` |
| Marker words containing each other | `CHECK_FAILED` / `ROLLBACK_OK` checked before `APPLIED` |
| SSH upload silently truncated | Deploy re-reads remote size and fails if it does not match; `config/write` re-reads the written sha |
| stdin script plus a large file confuses dropbear | Version deploy writes the script to `/tmp` and runs `sh <path>` instead of `sh -s` |

## Companion endpoints

| Endpoint | Handler | What it does |
|---|---|---|
| `GET /router/config` | `router_http.go` | Reads the whole `config.json` plus `size` and `sha256` (the optimistic-lock base). `502` on SSH read failure |
| `GET /router/rules` | `rules_summary.go` | Structural summary of the `route` section: `ruleSet[]` (tag/type/url/path/format) and `routeRules[]` (index/action/outbound/rule_set refs/other). Marks `contentRestartFree=true` only for `type=remote` sets (edited via `/publish`, hot-reloaded) and `structural=true` on every route rule; long inline arrays are reduced to count + 3 samples |
| `POST /router/rules/simulate` | `rules_simulate.go` | Rule-hit simulation over the same config text (draft-first) — see [Rule-Hit Simulation Model](../concepts/rule-hit-simulation.md) |
| `POST /router/check` | `router_http.go` | Runs the router's own `sing-box check` on a candidate (temp file deleted right after). Always `200`, with `ok` carrying pass/fail |
| `POST /router/restart` | `router_http.go` | Restart + health gate only (`RESTARTED` / `RESTART_UNHEALTHY`); logged to `apply_log` |
| `GET /router/clients` | `router_clients.go` | LAN roster by merging `/tmp/dhcp.leases` and `/proc/net/arp` into IP→{ip,mac,name}; all-zero MACs dropped, ARP only fills MACs, hostname `*` treated as unnamed. One readable file is enough; both failing is `502` |
| `GET /router/apistatus` | `router_apistatus.go` | gRPC API-service status (default 9092) read via the router's own `sing-box api` CLI in **one** SSH session, sections split by `###1..###4` sentinels: state, uptime, memory, goroutines, in/out connections, rates, version, mode, group/node counts and current selector members. Degrades to `200` + `err` when the service is absent |
| `GET\|POST\|DELETE /router/credentials` | `router_store.go` | SSH credential CRUD in SQLite `routers`; hosts must be in the `ROUTER_HOSTS` allowlist (default two routers) so the service cannot become a generic SSH jump host; passwords are never echoed |
| `/router/versions/*` | `version.go` | Cache sing-box archives on 99, then deploy: arch probe, libc precheck (musl routers must take the musl static build), free-disk precheck (`507`), streaming upload to `<bin>.new`, size verification, `deployScript` (verify new binary runs and matches the requested version, check the existing config with it, gzip-backup to `<bin>.prev.gz`, atomic `mv`, restart + health gate, restore on failure) |
| `GET /public/rules/preview`, `POST /public/rules/apply` | `public_rules.go` | Rewrites `type=remote` rule-set URLs to a new public base and pushes through the **same** `remoteApplyConfig` channel per router, with `expectSha` taken from the just-read config; `apply` requires `confirm:true`, and one router failing does not stop the others |

`GET /router/rules` is the structural sibling of the simulator: it tells the
console which rule edits are restart-free (remote bucket content → `/publish`)
and which are structural (any `route.rules` entry, any local/inline rule-set
content → this apply flow). The simulator itself evaluates hits against the
config text the console sends, not against the summary — see
[Rule-Hit Simulation Model](../concepts/rule-hit-simulation.md).

## DNS takeover (`router_dns.go`)

**Why it exists.** LAN DNS queries are firewall-REDIRECTed into dnsmasq. If
dnsmasq's upstream is the ISP's plaintext resolver, queries leave in the clear
and get poisoned whenever the resolver IP lands in the TUN's
`route_exclude_address` — the hijack that used to save them disappears. The fix
does not depend on the TUN at all: point dnsmasq at `127.0.0.1#5335`,
sing-box's local DNS inbound, so resolution never leaves the box. (Rule matching
and TUN exclusion for the resolver addresses are covered in
[Rule-Hit Simulation Model](../concepts/rule-hit-simulation.md).)

- `POST /router/dns/status` — read-only inventory collected by one script:
  `uci show dhcp` `noresolv`/`server` lines, the effective
  `/var/etc/dnsmasq.conf.*` `no-resolv`/`server=`/`resolv-file` lines, whether
  something listens on `:5335`, the count of `iptables -t nat` `dport 53`
  redirects, a live `nslookup www.google.com 127.0.0.1` probe classified against
  the Google ranges into `ok` / `poisoned` / `nodata`, the backup path from
  `/root/.sbm-dhcp-backup`, and `takenOver` (`noresolv=1` **and** an upstream
  containing `127.0.0.1#5335`).
- `POST /router/dns/takeover` — **server-side precheck**: if the status shows no
  sing-box listener on 5335, the request is refused with `400` and the status
  attached (pointing dnsmasq at a dead port would break resolution for the whole
  LAN). Then: back up `/etc/config/dhcp` to `/root/dhcp.bak-<ts>` and record the
  path in `/root/.sbm-dhcp-backup` — the backup is only (re)created when the
  marker is missing or points at a missing file, so repeated takeovers never
  overwrite the original snapshot — set `noresolv=1`, delete the old `server`
  list, add `127.0.0.1#5335`, `uci commit dhcp`, restart (or reload) dnsmasq,
  sleep 2, then self-probe. **If the probe returns no address the server
  immediately runs the release script and answers `502`** (`已自动回滚`), so a
  broken takeover cannot leave the LAN without DNS.
- `POST /router/dns/release` — restores the **whole backup file** over
  `/etc/config/dhcp` and deletes the marker; only when no usable backup exists
  does it fall back to `noresolv=0` + clearing the server list. Both paths
  restart dnsmasq and re-probe, returning the refreshed status.

The console pre-flights all of this in
[`web/console/src/app/dns-inbound.ts`](../../web/console/src/app/dns-inbound.ts)
(pure functions, unit-testable): `hasDnsInbound` / `dnsInboundTag` look for a
`direct` (old name `dns-in`) or `udp` inbound on 5335; `addDnsInbound` plans
inserting `{"type":"direct","tag":"dns-in","listen":"127.0.0.1","listen_port":5335}`
with tag de-duplication, and **refuses** when `dns.servers` is empty — sing-box
would fall back to the system resolver, which *is* dnsmasq, closing a
`dnsmasq → sing-box → dnsmasq` loop. `takeoverBlock` decides between
"already taken over", "no DNS inbound (auto-repairable)" and "go ahead"; the
config pane's `runFixAndTakeover` applies the repaired config through
`/router/apply` with the read sha as `expectSha`, waits 2.5 s, re-reads the
status, and only then calls takeover.

## The console staging chain

Nothing in the console writes straight to the router: edits accumulate in memory
and are serialized back only on an explicit apply.

- **`ConfigDraftService`** (`config-draft.service.ts`) — `load` pulls
  `/router/config` into `originalText`, `originalSha` and a parsed `baseDoc`;
  dialogs `stage(doc)` a cloned document; `save` first checks
  `/router/credentials` and bails out with `needCreds` when the host has no
  stored SSH credential, then `serializeConfig(doc, originalText)` and
  `router.apply(backend, text, originalSha)`. `serializeConfig` in
  `config-core.ts` reuses the original's indent width, CRLF/LF line endings and
  trailing newline so the diff stays minimal. After a successful apply it
  re-reads the base; if the re-read fails three times it **degrades to a
  warning** (`配置已写回并重启成功，但刷新配置失败…`) rather than reporting a
  false save failure, because apply already returned a healthy restart.
- **`ConfigPane`** — the connection gate: a `400 未配置路由凭据`, `401`, or any
  SSH failure opens a login-style gate that asks for the clash key and/or the
  SSH password, auto-retries once when credentials are already stored, and
  silently retries transient network errors twice first. The edit pipeline is
  `pending = raw != original` → local JSON syntax check → structural precheck
  (`validateDoc` issues listed for confirmation) → `POST /router/check` on
  demand → `POST /router/apply` with the stored `sha` → reload the base and
  re-prepend the apply summary (reload overwrites the log). A diff view
  (`lineDiff`) gates the review step.
- **`TunExcludePanel`** — edits `inbounds[type=tun].route_exclude_address`. It
  accumulates checkboxes locally and only emits a document on 「应用到暂存」,
  because emitting per click would make the parent enter review and navigate
  away from the panel. These are TUN inbound parameters: per-router, and they
  need 「应用并重启」.
- **`RuleApplyBatchService`** — shared-rule batch apply. Each router runs the
  full chain independently (read → apply refs → `sing-box check` → apply), a
  router already at the target state is reported `unchanged` and skipped so it
  is not restarted for nothing, and one router failing does not block the rest
  (the 99-side rollback protects the failed one).

## Focused tests

- [`service/router_ssh_dial_test.go`](../../service/router_ssh_dial_test.go) —
  `TestSSHDialPreferIPv4` pins the `tcp4` → `tcp6` order, the auth-error
  short-circuit, and the both-reasons error text; `TestIsSSHAuthError` pins the
  two auth messages.
- `TestRemoteScripts` in `equivalence_test.go` — `applyScript` must carry every
  marker and the dual-condition health check; `restartScript` must carry
  `RESTARTED` / `RESTART_UNHEALTHY` / `downtime_s`.
- [`service/router_config_write_test.go`](../../service/router_config_write_test.go)
  — the write script must not contain any restart word, must back up before
  installing, must not use `install -m`, and must single-quote the temp path and
  sha.
- [`service/router_dns_test.go`](../../service/router_dns_test.go) —
  `classifyGoogleProbe`, `parseDnsStatus` for the poisoned and taken-over
  fixtures, `uciValue`, and script assertions (backup strictly before the uci
  writes, no `tail -n +2` nslookup parsing, no `$((` typo).
- [`service/rules_summary_test.go`](../../service/rules_summary_test.go) —
  `TestSummarizeRules` pins counts plus the `contentRestartFree` /
  `structural` classification.
- `TestCleanLine`, `TestPickRouterMissingFile`, `TestRouterHostsDefault` in
  `service_test.go`.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — where the
  `router_*` files sit.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the key model
  behind `requireRouter`.
- [Rule-Hit Simulation Model](../concepts/rule-hit-simulation.md) — the
  read-only simulator fed by the same config text.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) —
  backup naming and per-layer rollback entry points.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — `apply_log` and the
  `routers` credential table.
- [Console Data Flow](console-data-flow.md) — the read-side cadences and the
  default-pick write.
