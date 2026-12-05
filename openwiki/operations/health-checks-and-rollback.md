---
type: operations
title: Health Checks & Rollback
description: Observability and recovery surface for vault-edit — the /health and /share/health payloads, check.sh link-by-link assertions, router-side backup naming and automatic rollback, and the recurring failure modes with their fixes.
tags: [health-checks, rollback, check-script, failure-modes, backups]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-d1eead8d200b68e1165d8f17
    resource: repo://HANDOFF.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-54f0f24d497c432d5f97e0d1
    resource: repo://scripts/deploy_console.sh
  - id: openwiki-source-4e54b73bf1fabf40beea3ee3
    resource: repo://scripts/deploy_service.sh
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-52ccdf5cb207acab40fa1708
    resource: repo://service/equivalence_test.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-7294fcfed33658b64ef7deae
    resource: repo://service/router_dns.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Health Checks & Rollback

This page covers how the running system reports its own health and how each
layer is rolled back. Health is exposed at two HTTP surfaces on the admin host
plus a minimal one on the files port, and is exercised by `scripts/check.sh` and
by the post-deploy assertions in the deploy scripts. Recovery differs by layer:
router configs and sing-box binaries are backed up and automatically restored
on failed health checks, console builds and the Go binary are restored from
timestamped copies, and rule buckets are recovered by re-publishing.

## What the health endpoints expose

There are three distinct health endpoints, each with a different scope and
authentication story.

- **`GET /health` on the main service (`:9099`)** is a live self-check that
  always answers HTTP 200 with a single JSON object. It reports share backend
  description (`share`) and mode (`shareMode`), the page and static directories
  (`page`/`static`), the files-port listen address (`files`), the SQLite path
  plus live `SELECT 1` result (`db`/`dbOK`/`dbError`), the legacy `routers.json`
  path plus an `os.Stat`/directory presence result derived from `routersFromDB`
  (`routers`/`routersReady`), and a freshly computed `ShareFS.List()` result
  (`shareReady`/`shareFiles`/`shareError`). `ok` is hard-coded true — the point
  is to expose the state of each subsystem for `check.sh` and the deploy scripts,
  not to gate on it. It is login-exempt. (`service/main.go#L120-L132`,
  `service/db.go#L335-L345`, `service/router_store.go#L44-L48`,
  `service/config.go#L20-L27`)
- **`GET /share/health` (`:9099`)** is the storage/public-read probe described
  below. It is also login-exempt (a read-only probe containing no secrets), but
  it is gated by the login gate's API branch when a request arrives without a
  key or session — see the auth section.
- **`GET /health` on the independent files port (default `:9098`)** is minimal:
  `ok = (ShareFS.List() succeeds)`, `role: "files"`, and a file count; it carries
  an `error` string on failure. It lives on a separate HTTP server outside the
  login gate. (`service/files_server.go#L94-L106`)

Startup is deliberately fail-open except for one condition. `main()` calls
`log.Fatal` only when `VAULT_KEY` is unset; SQLite, storage-share and files-port
initialization failures only emit warnings, and the service keeps serving with
the degraded state visible in `/health`. The systemd unit is the process-level
backstop (`Restart=always`, `RestartSec=3`). (`service/main.go#L84-L113`,
`service/vault-edit.service#L7-L10`)

### /share/health — the storage and public-URL probe

`GET /share/health` and `POST /share/probe` share one implementation,
`probeShare(fs, publicBase, sample)`. It sets `ok = file-channel OK AND
public-URL OK` and returns `{ok, file, http, public, page}`; the health handler
adds `mode` and `localDir`. The file-channel half runs `ShareFS.List()` for a
bucket count and `ShareFS.Stat(sample)` (default `rs-tg.srs`) for size and
modification time. The public half issues `GET ${PUBLIC_BASE}/rule-set/<sample>`
with a nanosecond `?probe=` cache-buster and a `Cache-Control: no-cache` header,
using a dedicated 8-second-timeout client; it reads at most 1 MB, and counts OK
only on HTTP 200 with a non-empty body, recording `Last-Modified`. An invalid
`publicBase` is caught as an error rather than panicking. This probe is entirely
independent of router sing-box config — it checks only the file channel and the
public HTTP read link. (`service/share_health.go#L20-L118`)

`POST /share/probe` uses the same function with a *candidate* configuration so
the console gear's "Test" button can try a config without persisting it;
`keepStoredPasswords` inherits stored passwords when the submitted password
fields are empty. (`service/sharecfg.go#L389-L415`, `service/sharecfg.go#L325-L338`)

The console top-bar status dot is driven by this payload: `ShareHealthService`
fetches `/share/health`, polls every 30 seconds (skipping when the tab is
hidden), and exposes a `health` signal; `App.statusText`/`statusTitle` render the
SMB/SFTP/local mode, file count, and HTTP status, and clicking the dot calls
`probe()` again. (`web/console/src/app/share-health.service.ts#L70-L95`,
`web/console/src/app/share-health.service.ts#L170-L190`,
`web/console/src/app/app.ts#L128-L150`)

```mermaid
flowchart TD
    A["App.start calls ShareHealthService.start"] --> B["GET /share/health every 30s"]
    B --> C["probeShare with current ShareFS and PUBLIC_BASE"]
    C --> D["File channel: List then Stat rs-tg.srs"]
    C --> E["Public channel: GET PUBLIC_BASE/rule-set/rs-tg.srs probe query"]
    D --> F["ok = file.OK AND http.OK"]
    E --> F
    F --> G["health signal updates console status dot"]
```

*Figure: How a `/share/health` probe becomes the console status dot.*

## Authentication around the health endpoints

The login gate is `loginGate` wrapping the whole main mux. It passes through
requests that are public (`/login`, `/logout`, `/health`, `/favicon.ico`), carry
a valid session cookie, or carry a correct `X-Vault-Key`. For everything else,
the `loginWantsHTML` split decides the response: browser-like GET/HEAD requests
for pages, `/static/`, `.js`/`.css`/`.html`, or `Accept: text/html` are
302-redirected to `/login`; other requests get a 401 JSON `未登录`. Thus
`/health` works without credentials and the files port is unaffected, while
`/share/health` and `/rule-set` reads from scripts need a session cookie or the
`X-Vault-Key` header. (`service/login.go#L144-L201`,
`service/main.go#L277-L284`)

Distinct 401 bodies disambiguate failures during triage: the login gate answers
`未登录`, `/publish` answers `bad key` when neither an allowed origin nor a
valid `X-Vault-Key` is present, and a backend page's 401 comes from a missing
clash key rather than either of these. (`service/login.go#L196-L201`,
`service/publish.go#L116-L124`)

## `scripts/check.sh` — link-by-link assertions

`check.sh` prints an expectation on every line, increments a failure counter on
each mismatch, and exits 0 only when all assertions pass. It needs no secrets
for its base run; `LOGIN_PW` adds login-gated assertions and `VAULT_KEY` adds the
router clash-api/CORS checks. It covers four sections. (`scripts/check.sh#L1-L17`,
`scripts/check.sh#L100-L101`)

1. **Admin console on `:9099`, dual entry + login gate.** It prints `/health`,
   then asserts unauthenticated `/edit/` → 302 on both the LAN
   (`192.168.31.99:9099`) and virtual-LAN (`10.1.1.99:9099`) entries, `/login`
   → 200 with `text/html`, a key-less API (`/router/config`) → 401, `/publish`
   without key → 401, the Monaco loader → 302, and `/share/health` → 401. With
   `LOGIN_PW` set it performs the login POST → 302, then with the cookie jar
   asserts `/edit/` 200, extracts the hashed `main-*.js` from the page and
   re-fetches it 200, checks the Monaco loader and `/share/health` 200, parses
   the `/share/health` JSON into a file-channel line and a public-URL line, and
   finishes with a logout cycle (`-c "$JAR"` is required so the `Max-Age=0`
   cookie is written back and the post-logout `/edit/` 302 is not a false
   negative). (`scripts/check.sh#L19-L75`)
2. **Public boundary.** Public `/edit/` must be 404, the desensitized homepage
   `/` must be 200, and three sample buckets (`rs-tg.srs`, `rs-media.srs`,
   `bard-domains.srs`) must be 200. (`scripts/check.sh#L77-L85`)
3. **Router clash-api and CORS.** Skipped entirely when `VAULT_KEY` is unset.
   For each router it checks `/version` 200 with `Authorization: Bearer $KEY`,
   then sends an `OPTIONS` preflight with `Origin` set to each of the two exact
   page origins and counts `access-control-allow-origin` response headers (at
   least one each). A legacy `:888` origin is reported as an informational item
   only. (`scripts/check.sh#L87-L98`)
4. **Bucket channel.** Under a logged-in session, the `/share/health` JSON is
   parsed into file-channel and public-URL result lines; the section fails if
   either half is not OK. (`scripts/check.sh#L52-L63`)

The public-boundary invariant behind section 2 is that the console directory
was removed from the public NAS share: public `/edit/` is 404 (also on the
legacy `:888` entry) while the desensitized homepage and rule-set buckets stay
200; only the `:9098` files port may be reverse-proxied outward. (`README.md#L108-L110`,
`HANDOFF.md#L13-L13`)

## Post-deploy assertions

Both deploy scripts end with curl status-code assertion blocks that exit
non-zero on any failure, so a deployment is not reported successful unless the
probes are green.

- `deploy_service.sh` asserts `/health` 200, `/login` 200, unauthenticated
  `/edit/` 302, `/edit/` 200 with `X-Vault-Key`, the Monaco loader 200 with key,
  a sample `rs-tg.json` 200 with key, and `/publish` without key 401; it then
  prints the `/health` payload. (`scripts/deploy_service.sh#L66-L86`)
- `deploy_console.sh` asserts `/health` 200, `/login` 200, unauthenticated
  `/edit/` 302, `/publish` without key 401, then — when `VAULT_KEY` is set —
  `/edit/`, the Monaco loader, `rs-tg.json`, and the hashed `main-*.js` entry all
  200 with key; without a key it checks the Monaco loader is 302 and skips the
  authenticated checks. (`scripts/deploy_console.sh#L99-L121`)

## Router-side backup naming and rollback

```mermaid
flowchart TD
    A["POST /router/apply with config and expectSha"] --> B{"expectSha matches current?"}
    B -- no --> C["409 STALE"]
    B -- yes --> D{"new sha equals current?"}
    D -- yes --> E["NO_CHANGE, changed=false, no restart"]
    D -- no --> F["upload candidate to /tmp, run sing-box check"]
    F -- check fails --> G["422 CHECK_FAILED, exit 13"]
    F -- passes --> H["backup config.json.bak-ts-before-apply, exit 14 on failure"]
    H --> I["atomic replace with mv, restart sing-box"]
    I --> J{"new pid and :9090 listening within 60s?"}
    J -- yes --> K["APPLIED, exit 0"]
    J -- no --> L["restore backup, restart again"]
    L --> M["ROLLBACK_OK or ROLLBACK_FAILED, exit 16 mapped to 502"]
```

*Figure: The `/router/apply` orchestration and its automatic rollback path.*

`POST /router/apply` is orchestrated entirely from the admin host over SSH; the
router needs no preinstalled scripts, only its existing `sing-box`, `init.d`,
`netstat`, `sha256sum`, and `cp`/`mv` (paths overridable via `ROUTER_CONFIG`,
`ROUTER_SINGBOX`, `ROUTER_INIT`). An `expectSha` mismatch returns 409 STALE,
identical content returns `changed=false` (NO_CHANGE, no restart), and otherwise
the host uploads a candidate to `/tmp`, runs remote `sing-box check` (failure =
exit 13 CHECK_FAILED → HTTP 422), backs up to `config.json.bak-<ts>-before-apply`
(backup failure = exit 14, aborting before the live config is touched),
atomically replaces via `mv`, restarts, and on failed health restores the backup
and restarts again (UNHEALTHY_ROLLBACK / ROLLBACK_OK / ROLLBACK_FAILED, exit 16 →
HTTP 502). (`service/router_ssh.go#L262-L290`, `service/router_ssh.go#L294-L348`,
`service/router_http.go#L153-L192`)

The remote health check used by both apply and restart is a dual condition: the
sing-box `run` process must have a **new pid** and port `:9090` (overridable via
`ROUTER_CLASH_PORT`) must be listening, polled up to 60 seconds once per second —
a leftover socket from the old process must not pass. `TestRemoteScripts` pins
both halves of this condition and all the marker words of the apply/restart
scripts. `sshExec` retries only connection setup, not the command itself, so a
nonzero exit (check failure, rollback failure, unhealthy) returns its real
first-run output rather than a misleading "no such file" from a retry.
(`service/router_ssh.go#L174-L191`, `service/equivalence_test.go#L150-L172`,
`docs/runbook.md#L243-L249`)

`/router/*` accepts either the host's `VAULT_KEY` or a secret the target
router's clash_api accepts (verified by a `GET /version` 200); `/publish`
accepts only `VAULT_KEY` or an allowed console Origin/Referer.
(`service/router_http.go#L25-L58`, `service/publish.go#L106-L124`)

### Backup naming conventions

| What | Where | Naming / rollback |
|---|---|---|
| Router config (apply) | router `/etc/sing-box/` | `config.json.bak-<ts>-before-apply`; restore with `cp` + `/etc/init.d/sing-box restart` |
| Router config (no-restart write) | router | `config.json.bak-<ts>-before-write` |
| API service enable | router | `config.json.bak-<ts>-before-api` (timestamps on each router) |
| Older manual router edits | router | `bak-<date>-before-cors`, `-before-99origin`, `-before-easytier-origin`, `before-bulk-remotes` |
| Console build | admin host | `edit.bak-<ts>` from `deploy_console.sh` (whole directory; `<ts>` is admin-host timezone); restore with `cp -a …/. /usr/local/share/vault-edit/edit/` — no restart |
| Monaco | admin host | `vs.bak-<ts>` next to `static/monaco/vs`; restore and re-sync the `VERSION` file |
| Go binary | admin host | `vault-edit.bak-<ts>` per `deploy_service.sh`; restore + `systemctl restart vault-edit` |
| sing-box binary | router / VPS | `sing-box.prev.gz` (gzip — overlay has ~145 MB free); restore with `gzip -dc … > …rb && mv … sing-box` then restart |
| dnsmasq config | router | `/root/dhcp.bak-<ts>` with marker `/root/.sbm-dhcp-backup` (DNS takeover) |
| Rule buckets | NAS | re-publish old content or restore `.json` from a NAS backup/Git copy and re-publish |

(`docs/runbook.md#L91-L95`, `docs/runbook.md#L127-L138`,
`docs/runbook.md#L346-L355`, `docs/deploy.md#L334-L342`,
`service/router_ssh.go#L303-L307`, `service/router_dns.go#L16-L16`)

### Rule bucket rollback

Rule buckets have no server-side automatic snapshot: bucket `.json`/`.srs`
files are runtime data on the NAS, not in the repository. Rule rollback means
re-publishing the old content (console editor, or `VAULT_KEY=… scripts/publish.sh
<bucket> <old.json>`) or restoring a NAS backup/Git copy and re-publishing. The
publish pipeline is fail-closed: `compileRuleSet` compiles into a local temp
directory with a 2-minute timeout and returns bytes only on success, and
`handlePublish` writes the `.json`/`.srs` pair to the share only after a
successful compile, using temp-name-then-rename writes so routers never see a
half-written bucket. Routers converge within ~60 seconds with no restart.
(`scripts/publish.sh#L1-L12`, `service/publish.go#L74-L103`,
`service/publish.go#L130-L180`, `docs/deploy.md#L287-L296`)

## Recurring failure modes

| Symptom | Cause and fix |
|---|---|
| Backend page 401 | The backend's key is neither its own nor a usable global key (`keyFor` prefers the backend key, falling back to the global key); enter the clash_api secret in the backend's own config or the connection gate. Distinct from the login gate's `未登录` and `/publish`'s `bad key` by response body. |
| `Failed to fetch` / no ACAO | A router's `access_control_allow_origin` must contain the exact page origin (`protocol://host:port`); CIDR ranges are not accepted. Server-side probes still return 200, so the block only shows in the browser. Changing the entry IP/port requires updating every router's whitelist; verify with check.sh section 3 preflight counts. |
| Page 302'd to `/login`, password rejected | `login.json` unreadable / bad JSON / empty password → service fails closed with a random unpersisted password; fix the file and `systemctl restart vault-edit`. `/health` and `X-Vault-Key` script calls keep working. |
| `/edit/` white screen, `main-*.js` 404 | Angular build output is multiple content-hashed files; overwriting only `index.html` breaks the page. Deployments must replace the whole directory (`deploy_console.sh` backs up then clears and re-extracts). The Go side falls back to `index.html` for unmatched `/edit/` paths, so the missing piece is the hashed asset on disk. |
| Monaco editor not rendering | The admin host's `<STATIC_DIR>/monaco/vs` is missing or incomplete (only `editor.main.js`, without `language/json/json.worker.js`). `deploy_console.sh` lays down the full `min/vs` (VERSION-gated, no CDN); verify `/static/monaco/vs/loader.js` returns 200 and sync `VERSION` when rolling Monaco back. |
| Published rules not taking effect | Three causes — bucket content unchanged (routers decide by hash, so touching without recompiling does nothing), the 60-second pull window has not elapsed, or the NAS write failed; additionally NAS nginx has a 0–60 s file-handle cache that may serve old bytes after publish. Verify via `/db/info` publish_log (bytes + sha), `/share/health`, router log `updated rule-set <bucket>`, and the zashboard connection table showing `rule=rule_set=<bucket>`. |
| Virtual-LAN peer table normal but ping fails | A Socat port-forward on a router with `dest_proto=tcp4` on a UDP rule twists UDP handshakes into TCP and forks a socat child per inbound UDP packet (1000+ observed), leaving the admin host's control plane alive but data plane dead. Fix: `uci set socat.<id>.dest_proto='udp4' && uci commit socat`, clear socat processes and restart socat, then `systemctl restart easytier` on the admin host. Treat "admin host cannot reach router" during such an outage as a virtual-LAN incident, not a topology fact. |
| DNS suddenly poisoned on LAN devices | dnsmasq upstream leaks past TUN when its resolver IP is TUN-excluded; check `/router/dns/status` verdict and consider takeover (dnsmasq → `127.0.0.1#5335`), which backs up `/etc/config/dhcp` first. |
| sing-box silently dead | OOM kill + procd respawn window expired (`exit_code:137`); `logread` ring is only 64K and is overwritten quickly — capture with `logread -f` at incident time. |
| Version deploy reports libc mismatch | OpenWrt/GL.iNet is musl; the console forces selection of a `-musl` package (glibc package with `libcronet.so` fails `not found`). |

(`README.md#L113-L121`, `docs/runbook.md#L197-L199`,
`docs/runbook.md#L207-L212`, `docs/deploy.md#L336-L345`)

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts behind the backups.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the health payloads.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the 60 s pull semantics.
- [Remote VPS Management](../concepts/remote-vps.md) — VPS-side backups and auto-rollback.
