---
type: concept
title: SSH Console & Dial Policy
description: The browser SSH terminal (registered-target restriction, SSE output plus POST input, session limits and janitor, server-only credentials) and the shared IPv4-first SSH dial layer used by all router and VPS orchestration.
tags: [ssh, terminal, sse, dial-policy, ipv4-first, session-limits, security-boundary]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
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
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-dfc7648143a7802b655f8909
    resource: repo://web/console/src/app/config-pane.html
  - id: openwiki-source-b26464859280e36eaf3165fd
    resource: repo://web/console/src/app/ssh-console.ts
  - id: openwiki-source-cbf67b5cdc45c66e43288d9d
    resource: repo://web/console/src/app/ssh-cred-dialog.ts
  - id: openwiki-source-6a53599e1faa23efbffb39d0
    resource: repo://web/console/src/app/ssh.service.ts
  - id: openwiki-source-1c8120829143f9b98633b688
    resource: repo://web/console/src/app/vps-pane.html
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# SSH Console & Dial Policy

Two distinct things share this topic, and they only touch at one function:

- the **browser terminal** in `service/ssh_console.go` — a PTY session over
  SSH exposed to the console SPA through `/ssh/*`, and
- the **shared dial/exec layer** in `service/router_ssh.go` — `sshDial`,
  `sshExec*`, `sshUploadFileProgress`, used by every router and VPS
  orchestration path in the service.

`sshDial` is the seam: the console's `openSshSession` calls it to get a
client + session, exactly like `sshExecStreamHooks` does for scripted
commands. That means the console inherits the dial policy (IPv4-first,
password-only, retry-on-connect) and any orchestration change to
`router_ssh.go` changes the terminal too — see
[Router Config Apply Flow](../workflows/router-config-apply.md) for the
orchestration side.

## Security boundary: registered targets only

The console is **not** a generic SSH client. `/ssh/targets` is built by
`sshTargets()` from exactly two sources: the `routers` credential table
(`router:<host>`) and the `vps` ledger (`vps:<host>`). `POST /ssh/open`
takes a target *id*, and `findSshTarget` resolves it by walking that same
list; anything else — `router:8.8.8.8`, `vps:evil.example.com`, an empty
id — is rejected with `400 未知目标` **before any SSH connection is
attempted**.

That restriction is the whole point of the endpoint: without it, the admin
host (99) would be a public SSH jump box reachable through the console's
own authenticated surface. The write side closes the same door from the
other end — `POST /router/credentials` only accepts hosts on the
`ROUTER_HOSTS` whitelist (default `192.168.31.32,172.16.8.1`), so the
router half of the target list cannot be widened through the API.

Every `/ssh/*` handler calls `sessionOrKeyAuth` (login cookie or
`X-Vault-Key == VAULT_KEY`); the POST handlers call `preflight` first. The
key nuance is the output stream: `EventSource` cannot set request headers,
so `GET /ssh/stream` is authenticated by the login cookie only, while
`SshService` sends `X-Vault-Key` on every POST. See
[Auth, Secrets & CORS](auth-and-cors.md) for the gate itself.

| Endpoint | Behaviour |
|---|---|
| `GET /ssh/targets` | `{targets:[{id,kind,name,host,user,port}]}` — display fields only, never a password |
| `POST /ssh/open` | `{target,cols,rows}` → `{id,target}`; 400 unknown target, 502 dial/PTY/limit failure |
| `GET /ssh/stream?id=` | SSE output stream, base64 chunks |
| `POST /ssh/input` | `{id,data(base64)}`; bad base64 → 400 before touching the remote |
| `POST /ssh/resize` | `{id,cols,rows}` → `sess.WindowChange`; bounds 1..1000 × 1..500 |
| `POST /ssh/close` | `{id}` → drop and close the session (idempotent) |

## Transport: SSE out, POST in

Output is `text/event-stream`; input, resize and close are ordinary POSTs.
No WebSocket dependency: the service is plain HTTP and the console is
same-origin, so `EventSource` carries the login cookie for free — putting
a key in a query string would land it in the access log.

PTY bytes are arbitrary binary and SSE `data:` lines cannot contain raw
newlines, so each chunk is `base64`-encoded server-side and decoded into
`Uint8Array` before `xterm.write` on the client. The stream emits a
`: ping` comment every 15 s, and terminates with `event: end` when the
session closes or its `done` channel fires. Keystrokes take the opposite
path: `xterm.onData` → UTF-8 → base64 → `POST /ssh/input`, and the
component keeps a `pending` queue that flushes **one request at a time**
so fast typing cannot be reordered by concurrent requests.

```mermaid
sequenceDiagram
    participant T as xterm in SshConsole
    participant S as SshService
    participant H as ssh_console.go
    participant R as router or VPS
    T->>S: open target cols rows
    S->>H: POST /ssh/open
    H->>H: findSshTarget then targetCred
    H->>R: sshDial plus RequestPty plus Shell
    H-->>S: session id
    S->>H: GET /ssh/stream id via EventSource
    H-->>T: SSE base64 chunks
    T->>S: key data queued and serialized
    S->>H: POST /ssh/input base64
    H->>R: stdin.Write
    R-->>H: shell exits
    H-->>T: event end
```

*Session open → stream → input → end, with the id-based session map in the
middle.*

## Session lifecycle, limits and the janitor

Sessions live in an in-memory map guarded by `sshSessMu`; there is no
persistence and no shutdown hook, so a service restart drops every open
terminal (the browser sees the stream end/error).

- **Hard cap 8 sessions** (`sshMaxSessions`), checked *before* dialling so
  a full house cannot be used to open more SSH connections, and re-checked
  under the lock after the PTY is up (the loser is closed and the request
  fails).
- **Idle timeout 15 min** (`sshIdleTimeout`) and **max lifetime 8 h**
  (`sshMaxLife`). `sshJanitor` wakes every minute and drops anything past
  either bound. It is started as a goroutine in `main()` next to the VPS
  auto-update loop.
- `touch()` is called on **output chunk delivery, input write and
  resize**, so "idle" means *no traffic in either direction*, not "no
  keystrokes": a shell that keeps printing stays alive without input.
- `dropSshSession` deletes from the map and closes the session;
  `sshSession.Close` is guarded by `closeOnce` and closes `done` → stdin →
  session → client in that order (stdin first so the remote shell exits).
  It is idempotent — tested, because both the read loop, the `Wait`
  goroutine, the janitor and `/ssh/close` can reach it.
- Session ids are `randomToken(8)` → 16 hex chars, and are the only handle
  `/ssh/stream|input|resize|close` accept.
- When the browser's SSE connection drops, the server does **not** tear
  the session down (`r.Context().Done()` just returns) so a client could
  re-attach with the same id; the janitor reaps it if nobody does. The
  bundled console takes the simpler path — it closes the `EventSource`,
  marks the pane as errored, and requires a fresh connect.
- Output flows through a 256-chunk buffered channel filled by the PTY read
  loop; a slow consumer blocks that loop, which is the intended terminal
  backpressure.

## Credentials never leave the server

`sshTarget` has no password field, and `/ssh/targets` only ever emits
`id/kind/name/host/user/port`. When a session is opened, `targetCred`
re-reads the secret server-side: `getVps(host)` → `vpsCred` for `vps:*`,
the `routers` table row for `router:*`. Two guards follow:

- a target whose credentials have disappeared fails with "找不到 … 的 SSH
  凭据" instead of dialling;
- a `vps:*` target with an empty password is refused outright (the ledger
  row is an unverified placeholder), pointing the operator at the
  "连接与 masque 部署" tab.

The console-side credential dialog (`web/console/src/app/ssh-cred-dialog.ts`)
follows the same rule from the UI end: the password field is
`type=password` and never re-displayed — an existing row pre-fills only
user and port — the value is cleared from page memory the moment
`setCredentials` resolves, and it is cleared again on cancel. See
[Remote VPS](remote-vps.md) for the ledger's write-only password masking.

## The shared dial layer (`service/router_ssh.go`)

### IPv4-first with IPv6 fallback

`sshDialPreferIPv4(addr, cfg, dial)` takes the dial function as a
parameter (that is what makes the policy unit-testable without a network)
and enforces a fixed order: `tcp4` first, `tcp6` only if `tcp4` failed for
a non-auth reason. Rationale recorded in the file: on 99 the IPv6 default
route goes through the router's sing-box TUN, and a VPS domain's IPv6 can
be handed to an outbound that does not support it — TCP connects and is
immediately RST, so IPv6-only updates were flaky while IPv4 was stable.

Two invariants ride along:

- **auth errors short-circuit.** `isSSHAuthError` matches `Permission
  denied` / `unable to authenticate`; if `tcp4` reaches the auth stage the
  error is returned as-is — the same password is not replayed over IPv6,
  which would just burn a login attempt and hide the real cause.
- when both families fail, the error keeps both reasons
  (`IPv4: …；IPv6: …`) rather than the last one.

### Retry policy: connect yes, command no

`sshDial` builds the config (`ssh.Password` only, `InsecureIgnoreHostKey`
because the targets are LAN boxes and VPS with no stable host key, 8 s
timeout) and retries **the dial plus session creation** up to 3 times
with 400/800/1200 ms backoff, to ride out dropbear's occasional handshake
failure under rapid reconnects. Auth errors return immediately.

`sshExec` and friends deliberately do **not** retry the command. Remote
scripts in this service express outcomes through non-zero exit codes
(check failed, rollback failed, unhealthy), and many delete temp files or
swap binaries; a second run neither returns the real output nor is safe.
The observed failure mode is explicit in the comment: `/router/check` on
bad JSON used to report the *third* attempt's `open …: no such file`,
fully masking the real parse error. So: unreachable → retried in
`sshDial`; command ran → first output and the error verbatim.

### Streaming, timeouts and the buffer pitfall

`sshExecStreamHooks` is the single implementation under `sshExec`,
`sshExecOnLine`, `sshExecStream` and `sshUploadFileProgress`:

- **stdout and stderr must not share a writer.** `x/crypto/ssh` silently
  drops output in that configuration, so two `syncBuffer`s (mutex-guarded
  `bytes.Buffer`s) are filled separately and merged afterwards — stdout
  first, stderr appended with a newline separator if stdout did not end in
  one. The mutex is not decoration: after a timeout the `sess.Run`
  goroutine may still be writing while the caller already reads.
- `sess.Run` runs in a goroutine under a `select` with the caller's
  timeout. On expiry the remote gets `SIGKILL`, the code waits up to
  500 ms for residual output, then returns the partial output plus a
  `超时（…）` error.
- An optional `onLine` hook receives stdout line by line (used by the VPS
  version progress tracker); non-zero exits surface as `*ssh.ExitError`
  with the output intact so callers can read the exit code.
- `sshUploadFileProgress` streams a local file to the remote with
  `umask <mode>; cat > <shq(path)>` and an optional byte/throughput
  callback — no whole-file buffering, which is how multi-megabyte
  sing-box binaries reach a VPS. `shq` single-quote-escapes every remote
  path.

### Who calls it

Beyond the console, the same layer carries the router read/write channels
(config read, `sing-box check`, apply, restart, DNS takeover, clients,
apistatus, rules simulate, router version deploy) and the VPS channels
(probe, deploy, inbound upsert/delete, client inventory, version
probe/upgrade/rollback). Two extension points matter when adding a new
orchestration step: `sshExecOnLine` for progress lines and
`sshUploadFileProgress` for large payloads.

## Console frontend

`SshConsole` (`web/console/src/app/ssh-console.ts`) wraps `xterm` with the
`FitAddon` and a `ResizeObserver`. It is embedded where the target is
already known — `config-pane.html` passes `[target]="'router:' + host()"`
and `vps-pane.html` passes `[target]="'vps:' + cur.host"` — via the
`target` input, which hides the dropdown and auto-connects once the
target list loads; `kind` filters the dropdown (`all` / `router` / `vps`)
and `height` shrinks the panel when embedded. A fixed target that is not
in `/ssh/targets` produces a clear "服务端没有登记 … 这个目标" error instead
of a doomed connect. `SshService` (`ssh.service.ts`) is the thin HTTP
client; both POSTs and the target list go through `vaultHeaders`.

## Tests

- `service/ssh_console_test.go` (no real SSH connection): unknown target
  ids rejected by `findSshTarget`, 16-char random hex session ids, 401
  without auth on `open/targets/input/resize/close`, `POST /ssh/open`
  returning 400 for an unregistered host with a valid key, malformed
  base64 input rejected before any write, the 8-session cap refusing
  `openSshSession` with an "上限" error, and `sshActiveCount` /
  `dropSshSession` idempotence.
- `service/router_ssh_dial_test.go`: the five `sshDialPreferIPv4` cases
  (IPv4 success skips IPv6, fallback on connect failure, no family switch
  on auth error, IPv6 auth error returned as-is, both-failure message
  format) plus `isSSHAuthError` positives and negatives.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the
  `/ssh/*` route rows and `sshJanitor` in the startup order.
- [Auth, Secrets & CORS](auth-and-cors.md) — `sessionOrKeyAuth` and why
  `/ssh/*` rejects clash secrets.
- [Remote VPS](remote-vps.md) — the `vps:<host>` targets and the
  write-only password ledger they read from.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the
  other consumer of `sshExec` and the pitfalls it encodes.
- [Angular Console Architecture](../architecture/console-frontend.md) —
  `SshService` and the panes that embed the terminal.
- [Verification and Tests](../testing/verification.md) — where the SSH
  suites sit in the test inventory.
