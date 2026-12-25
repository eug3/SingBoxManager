---
type: concept
title: Browser SSH Terminal Channel
description: The browser SSH console — an SSE-output plus POST-input terminal whose connectable targets are limited to registered routers and VPS ledger hosts, with server-side credential handling, session caps and idle/lifetime reaping, an IPv4-first SSH dial preference, and an xterm-based console component.
tags: [ssh, terminal, sse, xterm, security-boundary, session-lifecycle, ipv4-fallback]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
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
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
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
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Browser SSH Terminal Channel

The console tab can open a real interactive PTY shell on any registered router
or managed VPS straight from the browser. The server side lives in
[`service/ssh_console.go`](../../service/ssh_console.go) (sessions, HTTP
handlers, janitor) and reuses the SSH transport in
[`service/router_ssh.go`](../../service/router_ssh.go) (`sshDial`,
`sshDialPreferIPv4`, `isSSHAuthError`). The browser side is
[`web/console/src/app/ssh-console.ts`](../../web/console/src/app/ssh-console.ts)
(xterm component) plus
[`web/console/src/app/ssh.service.ts`](../../web/console/src/app/ssh.service.ts)
(HTTP client).

## Transport: SSE out, POST in

Output is delivered over a Server-Sent Events stream (`GET /ssh/stream?id=…`);
keystrokes, window resizes and closes are ordinary JSON POSTs. WebSocket is
deliberately avoided: the service is plain HTTP, and `EventSource` carries the
login cookie automatically, so no key has to be smuggled into a query string
(where it would end up in access logs).

Because SSE `data:` frames cannot contain raw newlines, every PTY chunk is
base64-encoded on the wire and decoded into `Uint8Array` before being written to
xterm; the browser symmetrically base64-encodes UTF-8 key data on the way in.
`X-Accel-Buffering: no` disables proxy buffering, a `: ping` comment is emitted
every 15 s to keep the stream alive, and session end is signalled as
`event: end` with `data: closed`.

## Security boundary

This surface turns the admin host into an SSH client, so the code pins three
invariants:

1. **Only registered hosts are connectable.** `sshTargets()` builds the list at
   request time from the `routers` credential table and the VPS ledger, with IDs
   `router:<host>` and `vps:<host>`. `findSshTarget()` is the only accepted way
   to resolve a target, and `POST /ssh/open` answers `400 未知目标` for anything
   else — before any TCP connection is attempted. Router entries are themselves
   write-gated by the `ROUTER_HOSTS` allowlist in
   [`service/router_store.go`](../../service/router_store.go); VPS entries come
   from the ledger documented in [Remote VPS Management](remote-vps.md).
   Both lookups swallow their errors, so an unreadable ledger or credential
   table silently yields a shorter (possibly empty) target list rather than a
   `5xx`.
2. **Passwords never reach the browser.** `sshTarget` carries only
   `id/kind/name/host/user/port`; `targetCred()` resolves the password from the
   `routers` table or the `vps` ledger at open time, server-side. A VPS target
   with an empty stored password is rejected with a pointer to the
   credential panel (the check is on a non-empty password, not on the
   `sshVerified` flag). The related credential dialog
   ([`web/console/src/app/ssh-cred-dialog.ts`](../../web/console/src/app/ssh-cred-dialog.ts))
   is the same idea in the write direction: it posts user/password/port once,
   never echoes the password back, and clears it from page memory on submit.
3. **Sessions are capped and reaped.** At most 8 concurrent sessions, a 15-minute
   idle timeout and an 8-hour absolute lifetime, plus explicit close.

Every `/ssh/*` handler also calls `sessionOrKeyAuth()` (login session cookie or
correct `X-Vault-Key`) and fails with `401` otherwise; the whole mux sits behind
the site-wide login gate as well. See
[Auth, Sessions and CORS](auth-and-cors.md) for the shared primitives. The
console's POSTs attach `X-Vault-Key` through `BackendsService.vaultHeaders()`,
while the `EventSource` stream authenticates with the login cookie.

A session ID (16 hex characters from `randomToken(8)`) is the only handle: any
authenticated caller that presents it can attach to the stream or write input.
That is acceptable only because the service has a single administrative
identity — there is no per-user ownership check on `getSshSession()`.

## Request flow

```mermaid
sequenceDiagram
    participant BR as console SshConsole
    participant API as ssh_console.go
    participant D as sshDial
    participant H as registered host
    BR->>API: GET ssh targets with X-Vault-Key
    API-->>BR: targets with no passwords
    BR->>API: POST ssh open target cols rows
    API->>API: findSshTarget and session cap check
    API->>D: dial with stored credential
    D->>H: tcp4 first then tcp6 fallback
    H-->>D: SSH session with xterm-256color PTY
    API-->>BR: session id
    BR->>API: GET ssh stream id via EventSource
    loop while attached
        H-->>API: PTY output chunks
        API-->>BR: SSE data frames base64 encoded
    end
    BR->>API: POST ssh input base64 keys
    API->>H: write to stdin pipe
    BR->>API: POST ssh close id
    API->>H: close stdin then session then client
```

*One interactive session: allowlist lookup, dial, PTY, SSE output, POST input
and close.*

## HTTP surface

| Endpoint | Handler | Notes |
| --- | --- | --- |
| `GET /ssh/targets` | `handleSshTargets` | `{ok, targets}` — routers sorted by host, then VPS ledger rows |
| `POST /ssh/open` | `handleSshOpen` | body `{target, cols, rows}` → `{ok, id, target}`; `400` unknown target, `502` dial/PTY failure |
| `GET /ssh/stream?id=` | `handleSshStream` | SSE, base64 frames; `404` when the session is gone |
| `POST /ssh/input` | `handleSshInput` | `{id, data}` with base64 data; `400` bad base64, `404` unknown session, `502` write failure (drops the session) |
| `POST /ssh/resize` | `handleSshResize` | `{id, cols, rows}`; `400` when cols/rows are outside 1–1000 / 1–500 |
| `POST /ssh/close` | `handleSshClose` | idempotent; unknown ids still return `{ok:true}` |

All of them call `preflight()` for CORS first, then `sessionOrKeyAuth()`; the
SSE handler is the exception that skips `preflight()` because it is a plain
`GET` stream. Route registration is in [`service/main.go`](../../service/main.go).

## Session lifecycle

```mermaid
stateDiagram-v2
    [*] --> Dialing: POST ssh open
    Dialing --> Rejected: unknown target or cap reached
    Dialing --> Open: PTY and shell started
    Open --> Open: input, resize or output chunk touches lastActive
    Open --> Closed: POST ssh close or remote shell exit
    Open --> Reaped: idle 15 min or lifetime 8 h
    Closed --> [*]
    Reaped --> [*]
    Rejected --> [*]
```

*Session states from open to close, including janitor reaping.*

- `openSshSession()` clamps the requested geometry (default 100×30, max
  1000×500), refuses early when 8 sessions already exist, then re-checks the cap
  under `sshSessMu` after the dial so two racing opens cannot exceed it.
- The PTY is requested as `xterm-256color` with `ECHO`, 14400 input/output speed
  modes, then `StdinPipe`, `StdoutPipe` and `Shell()`; any failure closes the
  session and client before returning.
- A reader goroutine copies PTY output in 4096-byte reads into `s.out`, a
  buffered channel of 256 chunks. A slow or detached consumer therefore applies
  backpressure to the remote shell — intended terminal behaviour, and the reason
  a detached session stalls once its buffer fills.
- `sess.Wait()` in a second goroutine, plus a read error, both call
  `dropSshSession()`; `Close()` is guarded by `sync.Once` so double drops are
  safe. `stdin` is closed before `sess` and `client` so the remote shell exits
  cleanly.
- `sshJanitor()` ticks once per minute and reaps sessions whose `idleFor()`
  exceeds 15 minutes or whose `createdAt` is older than 8 hours. It is started
  as a goroutine from `main()`. `lastActive` is touched by input, by resize, and
  by an output chunk *delivered to an attached SSE stream* — so a shell sitting
  at a prompt with no output, or a detached session, is reclaimed after 15
  minutes regardless of what the remote shell is doing.
- When the browser disconnects, `handleSshStream` returns on
  `r.Context().Done()` **without** closing the session — the stream can be
  reattached by id, and the janitor is the backstop if it is not.
- `sshActiveCount()` exposes the live session count for diagnostics; it is not
  currently wired into `/health`.

## Dial preference and transport

The console dials through the same `sshDial()` used by every router and VPS
orchestration call (see
[Router Config Apply Flow](../workflows/router-config-apply.md) and
[Service Modules](../architecture/service-modules.md)), so it inherits that
layer's behaviour:

- **IPv4 first, IPv6 fallback.** `sshDialPreferIPv4()` tries `tcp4` and only
  falls back to `tcp6` if the IPv4 attempt fails for a non-authentication
  reason. The rationale recorded in the code: on the admin host IPv6 egress can
  be captured by a sing-box TUN whose route to a VPS name is blackholed, giving
  a TCP connect followed by an immediate RST, while IPv4 bypasses that TUN.
- **Auth errors short-circuit.** `isSSHAuthError()` matches
  `Permission denied` / `unable to authenticate`; such an error returns
  immediately from the address-family fallback *and* from the retry loop, so a
  wrong password is never retried against the other family or again.
- **3 dial attempts with backoff** (400 / 800 / 1200 ms) cover flaky dropbear
  handshakes. When both families fail the error keeps both causes
  (`IPv4: …；IPv6: …`).
- `ssh.ClientConfig` uses password auth, an 8-second handshake timeout and
  `ssh.InsecureIgnoreHostKey()` — the targets are internal devices without
  stable host keys. This is a deliberate trade-off, not an oversight: anything
  that can MITM the admin host's path to a router can capture the stored
  password.
- Commands are never retried (`sshExec` runs once, and its callers interpret
  non-zero exit codes and marker words); only dialing is. The console bypasses
  `sshExec` entirely — it needs a persistent PTY shell, not one-shot commands.

`sshDialPreferIPv4()` and `isSSHAuthError()` are covered by table-driven tests in
[`service/router_ssh_dial_test.go`](../../service/router_ssh_dial_test.go):
dial order per scenario, no IPv6 attempt on auth failure, original error
propagation, and the combined dual-stack message.

## Console component

`SshConsole` (selector `app-ssh-console`) wraps `@xterm/xterm` with `FitAddon`:

- A `ResizeObserver` on the terminal host refits on container or tab-size
  changes; `term.onResize` forwards new geometry to `POST /ssh/resize` while a
  session is open.
- `term.onData` pushes base64 payloads into a FIFO queue drained by a single
  in-flight `POST /ssh/input` loop, so fast typing cannot reorder keystrokes
  into concurrent requests.
- Status is a signal state machine (`idle` → `connecting` → `open` → `closed` /
  `error`) shown in the header; a monotonically increasing `connectSeq` discards
  late `open` responses from a superseded connect attempt (and closes the
  server-side session it produced).
- Inputs: `target` pins a fixed target and auto-connects (no dropdown),
  `kind` filters to `router` / `vps` / `all`, `height` shrinks the panel when
  embedded. `config-pane.html` mounts it as `[target]="'router:' + host()"`
  and `vps-pane.html` as `[target]="'vps:' + cur.host"`.
- On `EventSource` error the component closes the stream and reports the
  disconnect without calling `/ssh/close`, so the server-side session survives
  until the janitor reaps it; the explicit 断开 button does call `/ssh/close`.
- `ngOnDestroy` disconnects, disconnects the observer and disposes the terminal,
  and every async callback checks a `destroyed` flag before touching signals.

## Tests and failure modes worth knowing

[`service/ssh_console_test.go`](../../service/ssh_console_test.go) pins the
boundary without opening real SSH connections: unregistered IDs (including
empty, `router:8.8.8.8`, `vps:evil.example.com`, `garbage`) are rejected;
all five JSON handlers return `401` without credentials; an unknown target with
a valid key returns `400` and never dials; non-base64 input is rejected with
`400` before any write; the 8-session cap refuses `open` before dialing;
`newSessID()` is 16 hex characters and unique; `dropSshSession()` is idempotent
and closes `done`.

Common failure surfaces: `502` from `POST /ssh/open` means no session was
created — the 8-session cap was reached, no credential is stored for the host,
the dial failed, or the PTY / pipe / `Shell()` setup failed (each has its own
message); `404 会话不存在或已超时` means the session was closed, reaped, or the
server restarted; `event: end` with no user action means the remote shell
exited or the janitor reclaimed the session; and a silent terminal with a live
SSE stream usually means the remote shell is blocked on a full output buffer or
the session was detached and never reattached.
