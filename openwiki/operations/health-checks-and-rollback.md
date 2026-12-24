---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface — what GET /health, GET /share/health and the read-only files port report, how the login gate splits 302 from 401, every assertion scripts/check.sh and the deploy scripts make, the backup/rollback naming conventions for router config, dnsmasq, console build, service binary, sing-box binaries and buckets, and the recurring failure modes with their root causes.
tags: [health-checks, rollback, check-script, failure-modes, backups]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Health Checks & Rollback

Two HTTP surfaces report health, one gate decides who may read them, and
one set of naming conventions decides how you get back to the previous
state. Everything below is derived from the running code, not from older
runbook habits.

| Surface | Listener | Access | Reports |
|---|---|---|---|
| `GET /health` | `:9099` main service | login-exempt | storage mode/readiness, dirs, files port, SQLite live check, router credential table, share `List()` |
| `GET /share/health` | `:9099` main service | login gate (session cookie or `X-Vault-Key`) | file channel + public URL, the console status dot's source |
| `GET /db/info` | `:9099` main service | login gate | SQLite table row counts + the five most recent publishes |
| `GET /health` | `:9098` files port | none (own HTTP server, no login gate) | file channel only (`ok`, `role`, `files`) |

## GET /health — the always-200 self-check

`GET /health` is registered on the main mux and writes HTTP 200
unconditionally, even when everything it checks is broken (`ok` is a
hard-coded `true`; the per-subsystem flags carry the truth). One JSON
payload, recomputed per request:

- `share` — `currentShareFS().Describe()` (e.g. the SMB/SFTP/local
  backend description) and `shareMode` — `currentShareCfg().Mode`;
- `page` / `static` — `PAGE_DIR` and `STATIC_DIR`;
- `files` — the address the read-only files listener is actually bound
  to (`filesSrv.current()`, empty string when disabled);
- `db` — the SQLite path, `dbOK` / `dbError` from a live
  open + `SELECT 1`;
- `routers` — the **legacy** `routers.json` path echo
  (`ROUTERS_FILE`); `routersReady` — whether the SQLite `routers`
  table is readable **and non-empty**. `routers.json` is only an import
  source now, so a missing/old file no longer makes `routersReady`
  false;
- `shareReady` / `shareFiles` / `shareError` — a fresh
  `ShareFS.List()` (this actually dials SMB on every hit).

Startup degrades instead of exiting: a missing `VAULT_KEY` is the single
fatal condition (`log.Fatal`), while SQLite, storage-share and
files-port init failures only log warnings and the service keeps
serving with `/health` exposing the degraded state. `vault-edit.service`
(`Restart=always`, `RestartSec=3`) is the process-level backstop, and
the Docker image's `HEALTHCHECK` hits the same endpoint every 30 s —
which is why `/health` must stay login-exempt and cheap-ish.

## GET /share/health and POST /share/probe

Both share one function, `probeShare(fs, publicBase, sample)`. The
payload is `{ok, file, http, public, page}`, and
`ok = file.OK && http.OK`:

- **file channel** — `List()` for the file count, then
  `Stat(sample, default "rs-tg.srs")` for size and mtime; on success it
  records mode, count, sample size and an `ms` timing;
- **public URL** — a GET of `${PUBLIC_BASE}/rule-set/<sample>` with a
  nanosecond cache-busting `?probe=` query, a dedicated 8 s client, a
  1 MB `io.LimitReader` body cap, `ok` only when the status is 200 and
  the body is non-empty, recording `Last-Modified`; an empty
  `PUBLIC_BASE` yields "public address not configured" and a malformed
  one yields an error field instead of a panic (pinned by
  `TestProbeShareBadPublicBaseDoesNotPanic`).

`probeShare` is deliberately independent of router sing-box config — it
answers "can I read the bucket directory, and can the world fetch a
bucket over HTTP", which is exactly what the console's top-bar status dot
shows (polled every 30 s, click to re-probe).

`GET /share/health` adds `mode` and `localDir` for the console gear.
`POST /share/probe` reuses `probeShare` on a **candidate** config
without persisting it (the gear's Test button), returns the same shape
plus `mode`, and requires `routerAuth` on top of the login gate — i.e. an
`X-Vault-Key` equal to `VAULT_KEY` or accepted by a configured router's
`clash_api`, not merely a session cookie. Empty password fields in the
candidate inherit the stored values via `keepStoredPasswords`.

## The read-only files port (`:9098`)

`filesListen` (default `FILES_LISTEN=:9098`, persisted in the storage
config) runs its own `http.Server` with a deliberately tiny mux:

- `GET /health` → `{ok: err == nil, role: "files", files: N}` plus
  `error` when `List()` failed;
- `GET|HEAD /rule-set/<bucket>.{json,srs}` — whitelist-regex names,
  `Access-Control-Allow-Origin: *`, `no-store`, `Last-Modified`;
- `GET|HEAD /subscribe/<name>.json` — same treatment for subscription
  files (exact `<name>.json`, no extra path segments);
- everything else `404` in plain text.

That is the containment boundary: `/edit`, `/router/*` and `/publish`
cannot leak there, and because the listener builds its own server it
sits outside the login gate entirely. Saving `/share/config` hot-restarts
the listener (3 s graceful shutdown of the old one); a bind failure is
only logged and never stops the main service. Only this port is intended
to be reverse-proxied outward.

## The login gate, and what it does to probes

`subscribePublicGate` wraps `loginGate` around the main mux, so every
`:9099` route is gated except:

- `loginPublic`: `/login`, `/logout`, `/health`, `/favicon.ico`;
- any request carrying a correct `X-Vault-Key`;
- `GET|HEAD /subscribe/<valid-name>.json` — the single anonymous
  exemption, so clients can pull subscriptions.

For everything else, `loginWantsHTML` decides the reply: a `GET/HEAD`
whose path is `/` or ends in `/`, `.html`, `.js`, `.css`, or starts
with `/static/`, or whose `Accept` contains `text/html`, gets a 302 to
`/login`; anything else (after a CORS preflight pass) gets `401 未登录：…`.
Concretely: `/edit/`, the hashed `main-*.js`, `/static/monaco/vs/loader.js`
and `/login` are "pages" (302), while `/router/*`, `/share/health`,
`/db/info` and friends are "APIs" (401). So `/health` works from
anything, but script probes (`check.sh`, `publish.sh`, ad-hoc curls)
need `-H "X-Vault-Key: $KEY"` or a session cookie. `POST /publish`
without a key still answers 401, but its body is `bad key` — distinct
from the gate's `未登录：…`, which is how you tell "gate rejected" from
"key wrong" (and `/router/*` has its own 401 body, "密钥不正确…").

The gate fails closed: if `login.json` is unreadable, unparsable, or has
an empty `password`, `loadLogin` installs a random in-memory password,
so page login can never succeed (the log says so) while `/health` and
the `X-Vault-Key` channels keep working. Fix the file and
`systemctl restart vault-edit`. `loadLogin` never prints the password,
only whether the default is still in use.

## scripts/check.sh — link-by-link assertions

`scripts/check.sh` prints three sections and exits 0 only when every
assertion passed (each line prints the expected value). With neither
`LOGIN_PW` nor `VAULT_KEY` exported it is a 13-assertion pass: `VAULT_KEY`
adds four preflight assertions (and without it the router section prints
that it was skipped), `LOGIN_PW` adds the authenticated block below.

**Section 1 — console on `:9099` (login gate, unauthenticated).** It
prints `/health` (informational, not asserted) and then asserts:
unauthenticated `/edit/` on the LAN origin `http://192.168.31.99:9099`
and the virtual-LAN origin `http://10.1.1.99:9099` → 302; `/login` → 200
and `text/html`; `/router/config?host=127.0.0.1` without a key → 401;
`POST /publish` without a key → 401; unauthenticated
`/static/monaco/vs/loader.js` → 302; unauthenticated `/share/health` →
401. That last pair is the login-gate split in one place: **pages
redirect (302), APIs answer 401**.

With `LOGIN_PW=…` the same section additionally asserts the
authenticated path: `POST /login` → 302 with a cookie jar; logged-in
`/edit/` → 200; the `main-*.js` referenced by `index.html` re-fetched →
200 (failure if no reference is found); Monaco loader → 200;
`/share/health` → 200; then it parses that response and fails unless the
JSON has both `file` and `http` and **both** report ok, printing one
file-channel line (mode, file count, sample size, ms) and one public-URL
line (url, status, bytes, ms); finally `/logout` → 302 and post-logout
`/edit/` → 302. The logout assertion only works with `-c` writing the
cleared cookie back into the jar — without it the jar keeps the old
cookie and the check false-negatives.

**Section 2 — public boundary.** Public `https://router.guaishoudejia.com`
`/edit/` must be 404, `/` must be 200, and the three sample buckets
`rs-tg`, `rs-media`, `bard-domains` (`.srs`) must each be 200. The
invariant behind it: the console directory was removed from the public
NAS share, the public face is the desensitized homepage, rule-set
buckets, subscription files and zashboard — never the admin console.

**Section 3 — both routers' clash API and CORS.** Skipped when
`VAULT_KEY` is unset. For `192.168.31.32` and `172.16.8.1` it prints the
`/version` status code (with `Authorization: Bearer $KEY`; informational,
not asserted) and asserts that an `OPTIONS` preflight against
`http://<router>:9090/version` carries an
`Access-Control-Allow-Origin` for each **exact** page origin (LAN and
virtual-LAN). Membership of the legacy `http://192.168.31.8:888` origin
is printed as an information line only, since the Go service no longer
accepts that origin.

## Deploy scripts' post-deploy assertions

Both deploy scripts finish with `chk` blocks that print each expectation
and exit non-zero if any fails.

- `scripts/deploy_service.sh` asserts `/health` 200, `/login` 200,
  unauthenticated `/edit/` 302, then with `X-Vault-Key: $VAULT_KEY`
  `/edit/` 200, `/static/monaco/vs/loader.js` 200 and
  `/rule-set/rs-tg.json` 200, plus `POST /publish` without a key 401;
  it also echoes the `/health` body.
- `scripts/deploy_console.sh` asserts `/health` 200, `/login` 200,
  unauthenticated `/edit/` 302 and `/publish` without a key 401; when
  `VAULT_KEY` is exported it adds key-authenticated `/edit/` 200, Monaco
  loader 200, `/rule-set/rs-tg.json` 200 and the hashed `main-*.js`
  entry 200 (missing reference is a failure), otherwise it asserts the
  unauthenticated Monaco loader 302 and prints which checks were skipped.

## Backup and rollback naming

| What | Where | Backup name | Rollback |
|---|---|---|---|
| Router config, apply path | router `/etc/sing-box/` | `config.json.bak-<ts>-before-apply` (written before the atomic replace, after `sing-box check`) | automatic on failed health; manual `cp` back + `/etc/init.d/sing-box restart` |
| Router config, no-restart write | router `/etc/sing-box/` | `config.json.bak-<ts>-before-write` | `cp` back; no restart (runtime catches up separately) |
| Router config, manual edits | router `/etc/sing-box/` | cause-suffixed: `bak-<date>-before-bulk-remotes`, `-before-cors`, `-before-99origin`, `config.json.bak-<datetime>-before-easytier-origin`, `-before-api` | `cp` back + `/etc/init.d/sing-box restart` |
| Router dnsmasq (DNS takeover) | router `/root/` | `dhcp.bak-<ts>` of `/etc/config/dhcp`, path recorded in marker `/root/.sbm-dhcp-backup` | `POST /router/dns/release` restores the whole file via the marker (falls back to `noresolv=0`); takeover auto-rolls back when its `nslookup` self-check returns nothing |
| Socat config | router `/etc/config/` | `socat.bak-<date>-before-udpfix` | `cp` back + `/etc/init.d/socat restart` |
| Console build | admin host `/usr/local/share/vault-edit/edit.bak-<ts>` | timestamp is **admin-host timezone** (EDT, hours behind the dev machine) | `cp -a edit.bak-<ts>/. edit/`; no service restart |
| Monaco assets | admin host `/usr/local/share/vault-edit/static/monaco/vs.bak-<ts>` | version-gated by the sibling `VERSION` file | swap `vs.bak-<ts>` back **and** sync `VERSION`, or the next deploy silently skips the upload |
| Go service binary | admin host `/usr/local/bin/` | `vault-edit.bak-<ts>` per deploy (login-gate rollback point: `vault-edit.bak-login-<ts>`) | `install -m 0755` back + `systemctl restart vault-edit` |
| Router sing-box binary | router `/opt/sing-box/` | `sing-box.prev.gz` (`gzip -c` into `.tmp` then `mv`; gzip because the overlay has ~145 MB free) | deploy script auto-restores from `.prev.gz` and restarts on unhealthy/`ROLLBACK_OK`/`ROLLBACK_FAILED`; restore failure is reported as `ROLLBACK_RESTORE_FAILED` (exit 39); manual `gzip -dc … > sing-box.rb && chmod 755 && mv` + restart |
| VPS sing-box binary | VPS next to the binary | `<binPath>.prev.gz` plus `<binPath>.prev.ver` (old version label) | upgrade auto-restores and restarts; `POST /vps/version/rollback` decompresses `.prev.gz`, checks the config, keeps the replaced binary as `.cur.tmp` and restores it if health fails (`ROLLED_BACK` / `ROLLBACK_UNHEALTHY` / `ROLLBACK_FAILED`) |
| VPS config | VPS config dir | `config.json.bak-<ts>` before masque deploy, inbound upsert/delete, or client config sync | deploy restores the backup when the config write or `check` fails; config sync restores it when restart or `is-active` fails |
| Buckets and subscriptions | NAS share (`rule-set/`, `subscribe/`) | none — runtime data, not in the repo, no server-side snapshot | re-publish the old content (console editor or `VAULT_KEY=… scripts/publish.sh <bucket> <old.json>`) or restore the NAS files/Git copy and re-publish; routers converge in ~60 s with no restart |

```mermaid
flowchart TD
    A["candidate written: router config, router binary or VPS binary"] --> B{"pre-replace check passes?"}
    B -- no --> C["abort: CHECK_FAILED / CONFIG_CHECK_FAILED, live files untouched"]
    B -- yes --> D["backup written: bak-ts-before-apply or .prev.gz"]
    D -- "backup failed" --> E["abort before touching live state"]
    D --> F["atomic replace then restart"]
    F --> G{"health gate passes?"}
    G -- yes --> H["APPLIED / DEPLOYED / UPGRADED"]
    G -- no --> I["UNHEALTHY_ROLLBACK: restore backup and restart"]
    I --> J{"health gate passes again?"}
    J -- yes --> K["ROLLBACK_OK"]
    J -- no --> L["ROLLBACK_FAILED, manual recovery"]
```

*The health gate is fail-closed: any path that cannot prove the new
process is healthy ends in an automatic restore, and a restore that also
fails is reported as a failure rather than silently swallowed.*

Two health gates exist, and they are not the same test:

- **Router (sing-box)** — the new `sing-box run` pid must differ from
  the old one **and** the clash port (`ROUTER_CLASH_PORT`, default
  `:9090`) must be listening, polled up to 60 s; the port alone is
  fooled by a lingering socket from the exiting process. The same
  snippet is embedded in apply, restart and binary-deploy scripts;
  `TestRemoteScripts` pins the dual condition and every marker word.
  `POST /router/restart` uses the snippet without a config write, so a
  failure reports `RESTART_UNHEALTHY` (exit 17) and there is no
  rollback to perform.
- **VPS (systemd)** — `systemctl is-active` plus `SubState=running`, a
  changed `MainPID`, a non-stale service (<180 s since
  `ActiveEnterTimestampMonotonic`, which catches crash loops that keep
  restarting), and a 2 s stability re-check.

Rollback = restore the backup plus a restart on the routers and VPS;
on the admin host the console and Monaco are plain directory copies that
need no restart. Rule buckets are the exception: there is no server-side
snapshot, so "rollback" means re-publishing old content — the publish
pipeline compiles `.srs` before writing anything, then writes `.json`
and `.srs` (each via temp name + rename), so a compile failure never
lands a partial pair.

## Verifying that a change actually landed

- `GET /db/info` returns SQLite row counts plus the five most recent
  publishes (`publish_log`: bucket, json/srs bytes, sha) — the quickest
  proof that a publish reached the share;
- `apply_log` records every router apply/restart, including the
  `BACKUP=<path>` extracted from the remote script output;
- the router's own log line `updated rule-set <bucket>` and the
  zashboard connection column `rule=rule_set=<bucket>` prove the router
  pulled the new file;
- `GET /share/health` proves the file channel and the public URL both
  work right now;
- `GET /router/versions`, `GET /vps/version/logs` and the per-host
  backup flags carry the version-deploy history and whether a
  `.prev.gz` backup exists.

## Recurring failure modes

| Symptom | Root cause and fix |
|---|---|
| 401 on a backend page | the backend's key is neither its own nor a usable global key (`keyFor` falls back to the global key); enter the `clash_api` secret in the backend's own config or in the config tab's connection gate. Tell it apart from the gate's 401 (body `未登录…`), `/router/*`'s 401 (`密钥不正确…`) and `/publish`'s 401 (`bad key`) by the body text |
| `Failed to fetch` / no ACAO | a router's `access_control_allow_origin` lacks the **exact** page origin (`protocol://host:port`); CIDR ranges are not accepted, server-side probes still return 200 so it only shows in the browser, and changing the page entry requires updating every router. Verify with check.sh section 3 preflight counts |
| `/edit/` white screen, `main-*.js` 404 | only `index.html` was overwritten while Angular emits multiple content-hashed files; deploys must clear and re-extract the whole page directory. The Go side falls back to `index.html` for unmatched `/edit/` paths, so the missing piece is a hashed asset on disk |
| Monaco editor never renders | `<STATIC_DIR>/monaco/vs` is missing or incomplete (only `editor.main.js`, without `language/json/json.worker.js`); `deploy_console.sh` lays down the full `min/vs` gated by `VERSION`, no CDN. Check `/static/monaco/vs/loader.js` returns 200 and keep `VERSION` in sync when rolling Monaco back |
| Page 302s to `/login` and even the correct password is refused | `login.json` is unreadable, unparsable, or has an empty `password` → the gate is fail-closed with a random in-memory password; fix the file and `systemctl restart vault-edit`. `/health` and `X-Vault-Key` script calls keep working through this |
| CLI probes against `:9099` suddenly get 302 or 401 | the login gate: page/static GETs now 302 and JSON APIs 401. Add `-H "X-Vault-Key: $KEY"` or a session cookie (`check.sh` with `LOGIN_PW`); `/health` and the `:9098` files port are unaffected |
| Rules published but not taking effect | bucket content unchanged (routers decide by hash, so touching without recompiling does nothing), the 60 s pull window has not elapsed, or the NAS write failed; NAS nginx also has a 0–60 s file-handle cache that can serve old bytes. Check `/db/info` `publish_log`, `/share/health`, the router log `updated rule-set <bucket>`, and the zashboard connection table |
| Virtual LAN peers look fine but ping fails | a Socat forward on a router with `dest_proto=tcp4` on a UDP rule twists UDP handshakes into TCP and forks a socat child per inbound UDP packet (observed at 1000+ processes), leaving the control plane alive and the data plane dead: `uci set socat.<id>.dest_proto='udp4' && uci commit socat`, `killall -9 socat`, restart socat, then `systemctl restart easytier` on the admin host. Use `udp4` for any UDP forward, and read "admin host cannot reach router" during such an outage as a virtual-LAN incident, not a topology fact |
| LAN devices suddenly resolve poisoned answers | dnsmasq's upstream leaks past the TUN once its resolver IP is excluded from the TUN: check the `/router/dns/status` verdict (`ok` / `poisoned` / `nodata`) and consider takeover, which points dnsmasq at `127.0.0.1#5335`, refuses to run when sing-box is not listening on 5335, and rolls back if the self-check gets no answer |
| sing-box silently dead on a router | kernel OOM kill plus an expired procd respawn window (`exit_code:137`, `running:false`); restart from the console and capture `logread -f` immediately — the 64 K ring buffer holds only ~20 s of history |
| Version deploy rejected / `VERIFY_FAILED` on the router | the package's libc does not match: OpenWrt and GL.iNet are musl and need the `-musl` static build (the default glibc package also ships `libcronet.so`). The console enforces the detected arch + libc; pick the `-musl` variant |

Related background: [Auth & CORS](../concepts/auth-and-cors.md) for the
origin whitelist rules, [Storage & ShareFS](../concepts/storage-sharefs.md)
for what `List()`/`Stat()` really do, and
[Remote VPS Management](../concepts/remote-vps.md) for the VPS-side
backups and auto-rollback.

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts behind the backups.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the apply/rollback markers in full.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the health payloads and the public boundary.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the 60 s pull semantics and hash-based reload.
- [Remote VPS Management](../concepts/remote-vps.md) — VPS-side backups and auto-rollback.
