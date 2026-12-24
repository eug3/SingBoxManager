---
type: concept
title: SSH Access & Browser Terminal
description: The single SSH layer the admin service uses for every remote action — stored router and VPS credentials, an IPv4-first dial policy with fail-fast auth errors, non-retrying command execution with single-quote shell escaping and busybox constraints, and the browser terminal that streams PTY output over SSE and takes input over POST behind a registered-target allowlist.
tags: [ssh, browser-terminal, sse, security-boundary, busybox, dial-policy]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-2c165278eeb3d2f159ad83ff
    resource: repo://service/router_config_write_test.go
  - id: openwiki-source-d80f1bd5562c8ddfd95e2987
    resource: repo://service/router_config_write.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-a28d1d37f769424b4eb8eca6
    resource: repo://service/router_ssh_dial_test.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-b7409febac993a0063f19be7
    resource: repo://service/ssh_console_test.go
  - id: openwiki-source-35d9ce065858a2846175a2e7
    resource: repo://service/ssh_console.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-b26464859280e36eaf3165fd
    resource: repo://web/console/src/app/ssh-console.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
  - id: openwiki-source-6a53599e1faa23efbffb39d0
    resource: repo://web/console/src/app/ssh.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# SSH Access & Browser Terminal

Everything the admin host does remotely goes through one SSH layer, and it has two
faces. The first is a small client library in `service/router_ssh.go` (`sshDial`,
`sshExec`, `sshExecStream`, `sshUploadFile`) on which every remote action is built:
router config read/check/apply/restart, the no-restart write channel, router binary
deploy, DHCP/ARP and DNS inventory, rule-hit simulation, and the whole VPS surface.
The second is the browser terminal in `service/ssh_console.go`, which opens a real
PTY on the same registered machines and bridges it to the SPA over SSE + POST.

Routers are OpenWrt / GL.iNet boxes running busybox and stock `dropbear`, so the
service never assumes a pre-installed helper script on the far side: it uploads a
candidate file to `/tmp` and runs an inline POSIX shell script using only commands
the firmware already ships. VPS targets are ordinary systemd Linux hosts, which is
why some VPS-only scripts may use GNU tooling (see the busybox note below) while
router scripts may not.

Related: [Auth & CORS](auth-and-cors.md) for the two authentication gates used here,
[Persistence (SQLite)](persistence-sqlite.md) for the credential tables,
[Remote VPS Management](remote-vps.md) for the VPS ledger that is the second source
of terminal targets, and [Router Config Apply Flow](../workflows/router-config-apply.md)
for the apply pipeline these primitives carry.

## Credentials and targets

One struct, `routerCred {Name, User, Password, Port}`, holds credentials for both
kinds of host; `vpsCred()` in `service/vps_http.go` converts a VPS ledger row into it.
Both tables live in SQLite (see [Persistence (SQLite)](persistence-sqlite.md)), and
the legacy `/etc/vault-edit/routers.json` file (path overridable with `ROUTERS_FILE`)
is only an import source for a one-time migration at first start — `loadRoutersFile`
is the only reader left, and it still defaults `user` to `root` and `port` to 22.

`service/router_store.go` owns the router credential CRUD surface:

| Route | Behaviour |
| --- | --- |
| `GET /router/credentials` | Rows as `host` / `name` / `user` / `port` / `configured` (a non-empty password), plus the `ROUTER_HOSTS` allow list and the resolved remote paths. Never returns a password. |
| `POST /router/credentials` | Upsert. `host` must be in the `ROUTER_HOSTS` comma-separated allow list (default: the two LAN routers), `user` and `password` must be non-empty, `port` defaults to 22, `name` defaults to `host`. Response carries `host` and `user` only. |
| `DELETE /router/credentials?host=` | 404 when the credential table is empty or the host is not configured; otherwise deletes the row. |

All three are gated by `routerAuth` (the admin `VAULT_KEY` or a secret the target
router's `clash_api` accepts). `requireRouter` on the `/router/*` action routes is
the composition used before any SSH work: `pickRouter` (strip a `host:port` suffix,
look the host up in the table, and return the `未配置路由凭据` error whose wording is
the console's "connect" gate trigger) followed by `routerAuth`. Because credentials
can only be written for allow-listed hosts, the stored set is bounded by
`ROUTER_HOSTS` even though SSH actions themselves look hosts up by table key.

The browser never receives a password in any of these shapes: the console only ever
sees host/user/port, and the password is re-read server-side per SSH request.

## Dial policy

`sshDial` builds a `ssh.ClientConfig` with password auth (`ssh.Password`) only, an
8 second dial timeout, and `HostKeyCallback: ssh.InsecureIgnoreHostKey()` because LAN
devices have no stable host key. It then loops over at most three total attempts, and
each attempt goes through `sshDialPreferIPv4`.

```mermaid
flowchart TD
    A["sshDial attempt n of 3"] --> B["dial tcp4 addr"]
    B -->|"ok"| OK["open session"]
    B -->|"auth error"| FAST["return immediately, no retry, no tcp6"]
    B -->|"other error"| C["dial tcp6 addr"]
    C -->|"ok"| OK
    C -->|"auth error"| FAST
    C -->|"other error"| D["combine both causes"]
    D -->|"n less than 3"| E["sleep 400 ms then 800 ms"]
    E --> A
    D -->|"n equals 3"| FAIL["return after 3 attempts"]
```

*Address-family fallback inside one attempt, with authentication failures treated as
final; only failed dials are retried.*

The reasoning encoded in the code:

- **IPv4 first.** On the admin host the IPv6 default route runs through the router's
  sing-box TUN, where a VPS domain's IPv6 address can land on an outbound that has no
  IPv6 support — TCP connects and is immediately reset. IPv4 does not traverse that
  TUN, so it is tried first and IPv6 is only a fallback.
- **Auth errors are final.** `isSSHAuthError` matches `Permission denied` and
  `unable to authenticate`. When the IPv4 attempt reaches the authentication stage,
  the error is returned as-is: no IPv6 attempt with the same password and no dial
  retry, which also avoids feeding the router's failed-login counter (bearDropper
  bans a source after a handful of failures) and avoids hammering dropbear, whose
  handshakes occasionally fail under rapid reconnects — the reason the *dial* retry
  exists at all.
- **Both causes survive.** When the two families fail for non-auth reasons the error
  text keeps both, `IPv4: … ；IPv6: …`, instead of reporting only the last one.

`service/router_ssh_dial_test.go` pins this order and semantics with a table test:
IPv4 success never touches IPv6, a refused IPv4 falls through to `tcp6`, an IPv4 auth
error stops at `tcp4` with the original error (`errors.Is`), an IPv6 auth error after a
refused IPv4 is returned unwrapped, both-fail keeps both causes, and `isSSHAuthError`
classifies handshake failures versus `EOF` / `i/o timeout` / connection reset.

## Command execution

`sshExec` runs one remote command over one freshly dialled session and returns the
combined `stdout` + `stderr` text. Layering is thin: `sshExec` → `sshExecOnLine`
(optional per-line stdout callback) → `sshExecStream` (any `io.Reader` as stdin) →
`sshExecStreamHooks`, which does the work:

- **Commands never retry.** Only dialling retries. Remote scripts in this codebase use
  non-zero exit codes and marker words to report results (check failed, rollback
  failed, unhealthy), and many of them delete temp files or replace a binary, so a
  rerun both loses the real output (the third run of a broken-config check only
  reports `no such file` for the already-deleted candidate) and may repeat
  non-idempotent side effects. Dial failure → retry; command ran → first output and
  the original error are returned as-is.
- **stdout and stderr cannot share a writer.** `x/crypto/ssh` silently drops output in
  that configuration, so each stream gets its own mutex-guarded `syncBuffer` (the
  mutex matters because the timeout branch returns while `sess.Run` may still be
  writing) and the two are merged afterwards: stdout first, stderr appended, with a
  newline inserted if stdout does not end in one.
- **Overall deadline, then SIGKILL.** `sess.Run` runs in a goroutine and a `select`
  races it against the timeout. On timeout the session is sent `ssh.SIGKILL`, the
  goroutine gets up to 500 ms to flush residual output, and the caller receives the
  partial output plus a timeout error — never a half-read buffer.
- **Non-zero exit is data.** A non-zero exit surfaces as `*ssh.ExitError` while the
  output still comes back, so callers can match their marker words and only fall back
  to the exit code.
- **Live progress.** The optional `onLine` hook (a `lineHookWriter` from
  `service/vps_progress.go`) plus `progressReader` feed the per-stage progress that
  VPS upgrade/rollback and binary deploys show in the console.
- `cleanLine` compresses multi-line remote output to at most six non-empty lines
  joined with ` | ` for logs and HTTP error bodies, so a raw shell dump never reaches
  an API response.

### Uploads

Two helpers share the same shape, `umask NNN; cat > '<path>'` with the bytes arriving
on stdin:

- `remoteUpload` (config writes) pins `umask 077` so a candidate config in `/tmp` is
  not readable by other users on the router.
- `sshUploadFileProgress` streams a local file through a progress reader so a
  multi-megabyte sing-box binary never has to be read into memory. Because uploads go
  through a shell pipe, the deploy paths re-check the remote file: `service/version.go`
  follows the upload with `ls -l` and `uploadBytesMatch` against the local size (a
  silent truncation happened once), and the VPS upgrade path does the same.

## Shell quoting, script dialect and busybox constraints

Two conventions keep generated remote scripts safe and portable:

- **`shq`** wraps any dynamic value in single quotes and rewrites `'` as `'\''`. Every
  path, hostname, SNI, domain and sha that reaches a remote script goes through it;
  generated hex/numeric temp names are the only values interpolated directly.
- **Scripts arrive as text, not as arguments.** Either piped via `sh -s` on stdin
  (apply, write and restart scripts) or written to `/tmp/vault-deploy-*.sh` and then
  executed (binary deploys), the latter both to keep the script readable after a
  failure and because "stdin script + large upload" interferes on some dropbear
  builds. `service/router_config_write_test.go` asserts the temp path and sha are
  single-quoted.

Remote-side path and port defaults are the OpenWrt / GL.iNet sing-box layout and are
all env-overridable: `ROUTER_CONFIG`, `ROUTER_SINGBOX`, `ROUTER_INIT`,
`ROUTER_CLASH_PORT` (see `docs/deploy.md`). The only commands the router scripts
assume are the ones already on the firmware: the sing-box binary and its init script,
`sha256sum`, `netstat -lnt`, `ps w`, `cp -p`, `chmod`, `mv`, `rm -f`, `date`, `sleep`,
`cut`, `sed`, `cat`, `nslookup`, plus the files `/tmp/dhcp.leases` and `/proc/net/arp`.
Health is judged by a new sing-box pid **and** the clash port listening, because a
lingering socket from a dying process can fool a port-only probe.

**busybox has no `install`.** `install -m` fails with `install: not found` on
OpenWrt / GL.iNet, so every router config write performs the atomic replace as
`cp -p "$TMP" "$CFG.tmp" && chmod 644 "$CFG.tmp" && mv "$CFG.tmp" "$CFG"`, after
copying the previous file to `config.json.bak-<timestamp>-<reason>`. The regression is
permanently pinned by `TestWriteScriptKeySteps` in
`service/router_config_write_test.go`, which fails if `install -m` appears in the
write script, if the backup is not taken before the install step, or if the script
grows a `restart`. The constraint is router-specific: `vpsDeployScript` in
`service/vps.go` targets a systemd Linux host and does use `install -m 0755`.

Outcome detection is by marker word rather than exit code, checked in safety-first
order: the switch order is explicitly load-bearing, so a failure marker can never be
shadowed by a success marker. `remoteApplyConfig` tests `CHECK_FAILED` and
`ROLLBACK_OK` before `APPLIED` — a rolled-back apply is a failure to the caller even
though the old config is healthy again — and the deploy paths in `service/version.go`
and `service/vps_version.go` order the most dangerous state
(`ROLLBACK_RESTORE_FAILED`) first.

## Browser terminal

The console embeds a real PTY terminal (`ssh-console.ts`, xterm.js plus the fit
addon) with **SSE for output and POST for input**. The transport choice is
deliberate: the service is plain HTTP, and `EventSource` sends the login cookie
automatically, so no separate token has to be embedded in a URL (which would end up
in access logs). Every `/ssh/*` route therefore sits behind `sessionOrKeyAuth`
(login session cookie or `X-Vault-Key`) — the same check used elsewhere, documented
in [Auth & CORS](auth-and-cors.md).

```mermaid
sequenceDiagram
    participant UI as console SshConsole
    participant API as ssh_console.go
    participant REG as routers and vps ledgers
    participant LIB as router_ssh.go dial
    participant TGT as registered target
    UI->>API: GET ssh targets
    API->>REG: read router and VPS rows
    REG-->>API: id kind name host user port
    API-->>UI: targets, never passwords
    UI->>API: POST ssh open with target id and size
    API->>API: findSshTarget on the allowlist
    API->>REG: targetCred lookup server side
    API->>LIB: sshDial host and stored credential
    LIB->>TGT: tcp4 then tcp6 fallback, PTY and shell
    TGT-->>LIB: interactive session
    API-->>UI: session id
    UI->>API: POST ssh input base64 keys
    API->>TGT: write bytes to the stdin pipe
    TGT-->>API: PTY output chunks
    API-->>UI: SSE data events base64 chunks and pings
    UI->>API: POST ssh resize on terminal resize
    UI->>API: POST ssh close
    API->>TGT: close stdin then session then client
```

*Session lifecycle from listing targets to closing the PTY; the janitor reaps the
same session if the browser goes away without closing.*

### Routes

| Route | Behaviour |
| --- | --- |
| `GET /ssh/targets` | `router:<host>` entries from the `routers` table (sorted by host) followed by `vps:<host>` entries from the VPS ledger. Each entry carries id, kind, name, host, user, port — no password. |
| `POST /ssh/open` | `{target, cols, rows}` → `{id, target}`. Unknown id → 400 before any dial; session cap reached, missing credential, or a VPS with no stored password → 502. |
| `GET /ssh/stream?id=` | The SSE output channel: base64 `data:` chunks, a `: ping` comment every 15 s, `event: end` when the session closes. |
| `POST /ssh/input` | `{id, data}` with base64 keystrokes. Invalid base64 → 400 before anything is written; empty payload is a no-op `ok`; a stdin write failure drops the session and returns 502. |
| `POST /ssh/resize` | `{id, cols, rows}` → `WindowChange`, with the same 1..1000 × 1..500 bounds as open. |
| `POST /ssh/close` | Idempotent teardown; always answers `{ok: true}`. |

### Session model

`openSshSession` clamps the terminal size (default 100×30, bounded 1..1000 columns and
1..500 rows), refuses to proceed when `sshMaxSessions` (8) sessions are already open,
resolves credentials via `targetCred`, refuses a VPS target with no stored password,
dials, requests an `xterm-256color` PTY with ECHO and 14400 baud modes, then starts
`Shell()`. The id is `randomToken(8)`, i.e. 16 hex characters. The session holds a
buffered `out` channel of 256 chunks; the PTY read loop pushes 4 KiB chunks into it
and a slow consumer blocks the read, which is the correct terminal backpressure.
Sessions are removed from the map when the remote shell exits or the stdout read
errors, and `sshSessMu` guards both the cap check and the insert (the cap is re-checked
inside the lock so two concurrent opens cannot both slip past it).

Reaping has three paths and no more: an explicit `POST /ssh/close`, remote shell
exit, and the janitor. `sshJanitor` is started from `main` and ticks once a minute,
dropping any session whose `idleFor()` exceeds `sshIdleTimeout` (15 minutes) or whose
age exceeds `sshMaxLife` (8 hours). `lastActive` is refreshed by output chunks,
keystrokes and resizes, not just by input. There is no shutdown sweep: the file header
says sessions are closed on process exit, but only the janitor and explicit closes are
implemented, so a service restart simply drops the sockets. `sshActiveCount()` exists
for a session counter but is not wired into `/health`.

`Close()` is a `closeOnce` that closes `done` first (which terminates any attached
SSE streams), then stdin so the remote shell exits, then the session, then the
client. `dropSshSession` deletes from the map before calling `Close()`, so a second
call is a no-op.

### Streaming details

`handleSshStream` requires an `http.Flusher`, writes `text/event-stream`, `no-cache`,
`keep-alive` and `X-Accel-Buffering: no`, immediately emits `: connected`, and then
selects over the chunk channel, a 15 second ping ticker, the session's `done` channel
and the request context. Base64 is used because SSE `data:` lines may not carry raw
newlines, and PTY output is full of them. When the browser disconnects the handler
returns **without closing the session** — reopening `/ssh/stream` with the same id
re-attaches, and the janitor eventually reaps an abandoned session.

On the client, `ssh-console.ts` translates xterm `onData` into base64 and queues it so
that keystrokes are flushed strictly in order (one POST at a time, dozens of bytes
each). `es.onerror` explicitly closes the `EventSource` rather than letting the browser
auto-reconnect, so a broken stream surfaces as "reconnect" to the user, and the `end`
event closes the stream and marks the session finished. `disconnect()` closes the SSE
connection and issues `/ssh/close`. The component accepts a fixed `target` input (the
router config pane passes `router:<host>`, the VPS pane passes `vps:<host>`) and
auto-connects, with a picker over `/ssh/targets` when no fixed target is given.

## Security boundary

- **Registered targets only.** `findSshTarget` scans `sshTargets()` and a miss is
  rejected with 400 before any dial, so neither the API nor the UI can name an
  arbitrary host. `service/ssh_console_test.go` asserts that the empty id,
  `router:` plus an unrelated address, `vps:` plus an unknown domain, `garbage` and a
  bare `router:` are all refused.
- **Passwords stay server-side.** `/ssh/targets` omits them, `/router/credentials`
  reports only a `configured` boolean, and `targetCred` re-reads the stored row per
  open. The credential dialog (`ssh-cred-dialog.ts`) submits the password once, clears
  it from page memory on success, and only pre-fills user/port (never the password,
  which is not echoed anywhere).
- **Authentication.** Every `/ssh/*` handler calls `sessionOrKeyAuth`;
  the test matrix asserts 401 for `open`, `targets`, `input`, `resize` and `close`
  without credentials.
- **Resource caps.** At most 8 concurrent sessions, enforced before dialling so a
  burst of opens cannot exhaust the admin host's connections; plus the 15 minute idle
  and 8 hour absolute limits.
- **Trust model.** Host keys are never verified (`ssh.InsecureIgnoreHostKey`) and only
  password authentication is used, so the perimeter is the LAN plus the credential
  tables — the admin host and its SQLite file are the security boundary, which is why
  the database files are kept `0600` (see
  [Persistence (SQLite)](persistence-sqlite.md)).

## What the tests cover

| Area | Test |
| --- | --- |
| Dial order, IPv6 fallback, auth fast-fail, combined error, auth-error classification | `TestSSHDialPreferIPv4`, `TestIsSSHAuthError` in `service/router_ssh_dial_test.go` |
| Target allowlist rejects unknown hosts without dialling | `TestFindSshTargetRejectsUnknown` |
| Session ids are 16 random hex chars | `TestNewSessIDIsRandomHex` |
| All `/ssh/*` handlers require auth | `TestSshEndpointsRequireAuth` |
| Unknown target is 400 even with a valid key | `TestSshOpenRejectsUnknownTargetWithKey` |
| Invalid base64 input is rejected before the remote write | `TestSshInputRejectsBadBase64` |
| Session cap rejects before dialling | `TestSshSessionLimit` |
| Active count tracks the map, drop is idempotent and closes `done` | `TestSshActiveCountTracksMap` |
| busybox: no `install -m`, backup before install, quoted paths/sha | `TestWriteScriptKeySteps` in `service/router_config_write_test.go` |
