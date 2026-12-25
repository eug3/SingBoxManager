---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface — what /health, /share/health and the :9098 files-port /health report, the assertion categories of scripts/check.sh, the backup naming conventions across layers, the rollback entry points for each layer, and the recurring failure modes with their diagnosis.
tags: [health-checks, rollback, check-script, failure-modes, backups]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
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
  - id: openwiki-source-a6dfad58139bf5e5f5085013
    resource: repo://service/login_test.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Health Checks & Rollback

The service answers three health endpoints, `scripts/check.sh` asserts the
link-by-link state of the whole chain, and every write path leaves a
timestamped backup beside the thing it replaced. This page is the map of that
surface: what is reported, what is asserted, where the backups are, how to roll
back each layer, and how to read the failures that recur.

## Health endpoints

### `GET /health` — main port, login-exempt

Always answers HTTP 200 with a single JSON payload. It never fails the request
because a dependency is broken; it reports *which* dependency is broken, so
deploy scripts assert only the status code and `check.sh` prints the body.

| Field | Meaning |
|---|---|
| `ok`, `lang` | liveness marker (`true`, `go`) |
| `share`, `shareMode` | storage backend description (`ShareFS.Describe()`) and mode (`smb` / `sftp` / `local`) |
| `page`, `static` | `PAGE_DIR` and `STATIC_DIR` |
| `files` | the read-only files-port listen address currently applied (empty when disabled) |
| `db`, `dbOK`, `dbError` | SQLite path plus a live `SELECT 1` result and its error text |
| `routers`, `routersReady` | router credential store path, and whether the SQLite `routers` table yields at least one row without error (credentials moved from the legacy `routers.json` into SQLite; the file path is still echoed) |
| `shareReady`, `shareFiles`, `shareError` | a freshly computed `ShareFS.List()` result: reachable or not, bucket file count, error text |

### `GET /share/health` — storage + public read path

`probeShare` runs two probes and sets `ok` only when both pass; the response
carries `ok`, `file`, `http`, `public`, `page`, plus `mode` and `localDir`.

1. **File channel** — `ShareFS.List()` for the bucket count, then
   `ShareFS.Stat(sample)` for size and mtime. `sample` defaults to `rs-tg.srs`.
2. **Public URL** — `GET <publicBase>/rule-set/<sample>` with a nanosecond
   cache-busting query and `Cache-Control: no-cache`, using an 8 s-timeout
   client and a 1 MB body cap; `ok` requires status 200 and a non-empty body,
   and `Last-Modified` is recorded. An unparseable `publicBase` is reported as
   an error rather than crashing the handler.

It is deliberately **independent of router sing-box configuration** — it checks
the write/read path to the buckets, nothing else. The console's top-bar status
dot polls it every 30 s (and re-probes on click); it is a gated endpoint, so
unauthenticated callers get 401 and scripts must send `X-Vault-Key` or a
session cookie.

### `POST /share/probe` — candidate config dry run

Reuses the same `probeShare` function against a *candidate* storage
configuration without persisting it (the console gear dialog's "test" button).
The response has the same shape as `/share/health` plus `mode`. Empty password
fields inherit the stored values via `keepStoredPasswords`, so testing an edit
that leaves a password blank does not silently test an empty password.

### Files port `GET /health` — the separate read-only listener

The read-only files listener (default `:9098`, from the storage config's
`filesListen`) mounts exactly: `GET`/`HEAD /rule-set/<bucket>.{json,srs}`,
`GET`/`HEAD /subscribe/<name>.json`, and a minimal `GET /health` that returns
`ok` (list succeeded), `role: "files"` and the file count. Everything else
answers 404, so `/edit/`, `/router/*`, `/publish` and the login gate do not
exist on that port at all. It runs on its own `http.Server` (its own read
timeouts), outside the login gate, and is hot-restarted when `filesListen`
changes — no full service restart.

## Startup degradation and the login gate

Only one startup condition is fatal: `VAULT_KEY` unset. SQLite open failure, an
unreachable storage backend and a files-port bind failure all log a warning and
the service keeps serving; the degraded state is what `/health` exposes, and
the systemd unit (`Restart=always`, `RestartSec=3`) is the process-level
backstop.

The single-password login gate wraps the whole main-port mux (the only
exception being the public subscription read path). It admits `/login`,
`/logout`, `/health`, `/favicon.ico`, any request carrying a correct
`X-Vault-Key`, and any request with a valid session cookie; `GET`/`HEAD
/subscribe/<name>.json` is forwarded to the mux without the gate. Denied
requests are split by `loginWantsHTML`: page- and static-like GETs get a 302 to
`/login`, everything else (JSON APIs) gets a 401 with the body
`未登录：请先在页面登录（一周内免登录）`. So `/health` works with no
credentials, while `/share/health`, `/rule-set/*` reads and `/router/*` from
scripts need `X-Vault-Key` (or a session).

`login.json` fails closed: unreadable, unparseable or empty-password config
gives the process a random, never-persisted password, so page login always
fails while `/health` and the `X-Vault-Key` script/publish paths keep working.
The password is never written to the log.

## What `scripts/check.sh` asserts

The script prints three sections and asserts in four groups. Every line prints
its own expectation; each failure increments a counter and the process exits
non-zero when anything failed. Hosts, origins and the public base are script
constants (placeholders here); secrets come only from the environment.

1. **Console gate and logged-in resources** — the always-on block makes
   unauthenticated assertions: page-like GETs on both console entry origins
   must 302 to `/login`, `/login` must be 200 and `text/html`, an API call with
   no key must 401, `POST /publish` with no key must 401, and behind the gate
   the Monaco loader must 302 and `/share/health` must 401 (pages redirect,
   APIs answer 401 — the `loginWantsHTML` split). With `LOGIN_PW` set it adds:
   login POST 302, `/edit/` 200, the hashed `main-*.js` entry referenced by
   `/edit/` 200, Monaco loader 200, `/share/health` 200, then the logout cycle
   (302, then `/edit/` back to 302). The cookie jar must be written back on the
   logout request (`-c`) or the logout assertion is a false negative.
2. **Public boundary** — the public `/edit/` must 404, the public homepage must
   200, and three sample bucket `.srs` URLs must 200.
3. **Router clash_api and CORS** — skipped unless `VAULT_KEY` is set. Per
   router: `/version` must 200 with a bearer token, and an `OPTIONS` preflight
   for each exact console page origin must return an
   `access-control-allow-origin` header. A legacy dashboard origin is reported
   informationally (still present in the router whitelists, no longer a console
   entry).
4. **Bucket channel** — inside the `LOGIN_PW` block, the script parses the
   `/share/health` JSON and prints one file-channel line (mode, ok/error, file
   count, sample size, ms) and one public-URL line (url, ok/error, status,
   bytes, ms); it fails when the JSON is malformed, when `file`/`http` keys are
   missing, or when either part is not ok.

`check.sh` does not assert `/health` itself — the deploy scripts do (see
[Deployment & Release Units](deployment.md)). Its public-boundary invariant is
that the console directory is not reachable from the public side: public
`/edit/` is 404 (the dashboard entry on the NAS is 404 too) while the
desensitized homepage and the buckets stay 200; only the `:9098` files port may
be reverse-proxied outward.

## Backup naming conventions

| What | Where | Naming |
|---|---|---|
| Router config (apply flow) | router | `config.json.bak-<ts>-before-apply` |
| Router config (no-restart write) | router | `config.json.bak-<ts>-before-write` |
| Router config (one-off changes) | router | `bak-<date>-before-cors`, `-before-99origin`, `-before-easytier-origin`, `-before-bulk-remotes`; `config.json.bak-<ts>-before-api` for enabling the gRPC api service |
| sing-box binary | router / VPS | `<bin>.prev.gz` (gzip, to fit the small overlay) |
| dnsmasq config | router | `/root/dhcp.bak-<ts>`, with the path recorded in the marker `/root/.sbm-dhcp-backup` |
| Console build dir | admin host | `edit.bak-<ts>` (timestamp is the **admin-host** timezone) |
| Monaco static | admin host | `vs.bak-<ts>` next to `vs`, plus the `VERSION` marker file |
| Go binary | admin host | `vault-edit.bak-<ts>` per deploy; `vault-edit.bak-login-<ts>` around login-gate work |
| Rule buckets | NAS | no server-side snapshot — re-publish old content or restore the files |

The naming is mechanical: `<target>.bak-<YYYYMMDD-HHMMSS>-<reason>` on the
router, `<dir>.bak-<ts>` on the admin host, `.prev.gz` for binaries.

## Rollback entry points

| Layer | Automatic | Manual |
|---|---|---|
| Router config | `/router/apply` restores the backup and restarts when the health gate fails (`UNHEALTHY_ROLLBACK` → `ROLLBACK_OK` / `ROLLBACK_FAILED`) | `cp` the `config.json.bak-<ts>-before-*` back, then `/etc/init.d/sing-box restart` |
| Router sing-box binary | `/router/versions/deploy` restores `.prev.gz` and restarts when the new binary is unhealthy; `ROLLBACK_RESTORE_FAILED` (script exit 39) means the restore itself failed and the unhealthy new binary is on disk — log in to the router | `gzip -dc <bin>.prev.gz > <bin>.rb`, `chmod 755`, `mv` over the binary, restart; or redeploy an older cached version |
| VPS sing-box | upgrade auto-restores `.prev.gz` | `POST /vps/version/rollback` |
| Console page | — | `cp -a /usr/local/share/vault-edit/edit.bak-<ts>/.` back into `edit/`; static, no service restart |
| Monaco | — | move `vs.bak-<ts>` back to `vs` and sync the `VERSION` file |
| Go service | — | copy `vault-edit.bak-<ts>` over `/usr/local/bin/vault-edit`, then `systemctl restart vault-edit` |
| Rule buckets | publish is fail-closed: the `.srs` is compiled in a local temp dir first and the `.json`/`.srs` pair is written only on success (temp name + rename), so a failed publish never leaves a half bucket | re-publish the old content (console editor, or `VAULT_KEY=… scripts/publish.sh <bucket> <old.json>`), or restore the files from a NAS backup/Git copy and re-publish; routers converge within ~60 s with no restart |
| DNS takeover | `/router/dns/takeover` self-probes and rolls back when DNS stops answering | `POST /router/dns/release` restores the whole backed-up `dhcp` file; manual `cp` of `/root/dhcp.bak-<ts>` |

Restoring a router config or a binary always requires a sing-box restart; the
console and Monaco layers are static files and need none.

## Top recurring failure modes

| Symptom | Cause and diagnosis |
|---|---|
| 401 at the bottom of a backend tab | That backend's key is neither its own nor a usable global key (an empty per-backend key falls back to the global key). Enter the `clash_api` secret in the backend's config or the top-bar publish-key field. Distinguish by response body text: the login gate says `未登录…`, `/publish` says `bad key`. |
| `Failed to fetch` / no ACAO | Each router's `access_control_allow_origin` must contain the **exact** page origin (`protocol://host:port`); CIDR ranges are not accepted. Server-side probes still return 200, so the block only shows up in the browser. Changing the console entry (IP or port) means updating every router's whitelist. Verify with `check.sh`'s preflight counts. |
| `/edit/` white screen, `main-*.js` 404 | Angular output is several content-hashed files, so overwriting only `index.html` breaks the page. Deploys must replace the whole directory (`deploy_console.sh` backs up, clears, re-extracts); the Go side falls back to `index.html` for unmatched `/edit/` paths, so the missing piece is the hashed asset on disk. |
| Monaco editor does not render | `<STATIC_DIR>/monaco/vs` is missing or incomplete — it needs the full `min/vs` (including `language/json/json.worker.js`), not just `editor.main.js`. `deploy_console.sh` lays down the full tree, `VERSION`-gated and CDN-free. Verify `/static/monaco/vs/loader.js` returns 200, and sync the `VERSION` file when rolling Monaco back. |
| 302 to `/login` and the password is rejected | `login.json` is unreadable, unparseable, or has an empty `password` → the service fails closed with a random non-persisted password. The tell is that `/health` and `X-Vault-Key` script paths still work and the log carries a warning. Fix the file, then `systemctl restart vault-edit`. |
| Published rules not taking effect | Three causes: bucket content unchanged (routers decide by content hash, so touching or re-publishing identical content does nothing), the 60 s pull window has not elapsed, or the NAS write failed. NAS nginx also caches file handles for 0–60 s and may serve old bytes after a publish. Verify via `/db/info` (`publish_log` with bytes and sha), `/share/health`, the router log line `updated rule-set <bucket>`, and the connection table showing `rule=rule_set=<bucket>`. |
| Version deploy rejected for libc mismatch | OpenWrt / GL.iNet are musl; the default upstream package is glibc-linked with `libcronet.so` and shows up as "not found" on the router. `probeRouterVersion` detects musl vs glibc from the router's loader files, and the deploy handler refuses the wrong variant (and an arch mismatch, and insufficient free space with 507) before uploading. Do not force a glibc package. |
| Virtual LAN peers look fine but ping fails | A socat port-forward on a router with `dest_proto=tcp4` on a UDP rule twists UDP handshakes into TCP and forks a socat child per inbound UDP packet, leaving the admin host's control plane alive and its data plane dead. Fix with `uci set socat.<id>.dest_proto='udp4' && uci commit socat`, then `killall -9 socat` and restart socat, then restart the virtual-LAN service on the admin host. Treat "admin host cannot reach a router" during such an outage as a virtual-LAN incident, not a topology fact. |
| DNS suddenly poisoned on LAN devices | dnsmasq's upstream leaks past the TUN when its resolver IP is TUN-excluded. Check the `/router/dns/status` verdict, then consider takeover (dnsmasq upstream → `127.0.0.1#5335`, with automatic rollback if DNS stops answering). |
| sing-box silently dead on a router | Kernel OOM kill plus an expired procd respawn window (`exit_code:137`). The router's `logd` ring is only 64 K and overwrites in seconds — capture `logread` at the moment of failure. |

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts that leave these backups and assert after deploying.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the login gate, `X-Vault-Key`, and the origin whitelist.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the SSH orchestration whose health gate triggers the router rollback.
- [Publish Rule Bucket](../workflows/publish-rule-bucket.md) — the fail-closed publish pipeline and the 60 s convergence.
- [Storage & ShareFS](../concepts/storage-sharefs.md) — the backends `/share/health` probes.
- [Remote VPS Management](../concepts/remote-vps.md) — VPS-side `.prev.gz` backups, upgrade and rollback.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — why content hashes gate router reloads.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
