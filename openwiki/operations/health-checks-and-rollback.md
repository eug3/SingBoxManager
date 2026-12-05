---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface for vault-edit — what /health and /share/health really report, the four sections of scripts/check.sh, router-side backup naming and automatic/manual rollback, login-gate status codes, and the recurring failure modes with actionable fixes.
tags: [health-checks, rollback, check-script, failure-modes, backups]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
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
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-3da045c229aaf31a4932ac48
    resource: repo://service/vault-edit.service
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Health Checks & Rollback

vault-edit has two distinct health surfaces and a layered recovery model. `GET /health`
is a **self-check** that always answers 200 and reports the state of each local
subsystem; `GET /share/health` is a **data-path probe** that tests the rule bucket
file channel plus the public read URL. Neither says anything about router
sing-box config. Router changes, by contrast, use an SSH-orchestrated
backup → check → replace → restart → health → auto-rollback pipeline, and console,
binary, and bucket rollbacks are file-level restores.

## What the two health endpoints actually expose

### `GET /health` (main service, :9099 — login-exempt)

The handler writes HTTP 200 unconditionally with a single JSON object; the `ok:true`
field means "the endpoint answered", **not** "all subsystems healthy". Each
subsystem has its own boolean/error fields, so a degraded service is still
reachable and reports its own problems ([main.go:120-130](../../service/main.go#L120-L130)):

| Field | Meaning |
|---|---|
| `share`, `shareMode` | current storage backend description and mode (`smb`/`sftp`/`local`) |
| `page`, `static` | resolved `PAGE_DIR` / `STATIC_DIR` paths |
| `files` | current listen address of the read-only files port (empty = disabled) |
| `db`, `dbOK`, `dbError` | SQLite path plus a **live `SELECT 1`** result |
| `routers`, `routersReady` | legacy `routers.json` path plus `routersFromDB()` success and non-empty table |
| `shareReady`, `shareFiles`, `shareError` | a **fresh `ShareFS.List()`** each call: success, bucket count, error text |

`dbOK` comes from `dbHealthy()` (open + `SELECT 1`), `routersReady` from the SQLite
credentials table, and `routers` is only the *path* string — the old JSON file is
now just a one-time migration source and a display path
([db.go:676-687](../../service/db.go#L676-L687), [db.go:217-240](../../service/db.go#L217-L240), [router_store.go:43-48](../../service/router_store.go#L43-L48)).
Startup deliberately degrades rather than exits: a missing `VAULT_KEY` is the only
fatal condition, while SQLite, share, and files-port failures only log warnings —
`systemd` (`Restart=always`, `RestartSec=3`) is the process-level backstop
([main.go:83-118](../../service/main.go#L83-L118), [vault-edit.service:5-10](../../service/vault-edit.service#L5-L10)). The same `/health` is the container `HEALTHCHECK` target every 30s
([Dockerfile:91-92](../../Dockerfile#L91-L92)).

### `GET /share/health` (:9099 — login-exempt, console status dot's data source)

`probeShare` runs two independent probes and sets `ok = file.OK && http.OK`
([share_health.go:20-118](../../service/share_health.go#L20-L118)):

1. **File channel** — `ShareFS.List()` for bucket count, then `Stat(sample)` for
   size and mtime; `sample` defaults to `rs-tg.srs`. Reports `mode`, `files`,
   `sample`, `size`, `mtime`, `ms`, and `error`.
2. **Public URL** — `GET ${PUBLIC_BASE}/rule-set/<sample>` with a nanosecond
   `?probe=` cache-buster, `Cache-Control: no-cache`, an 8-second client, and a
   1 MB body cap. `OK` requires status 200 **and** a non-empty body; records
   `Last-Modified` as `mtime`, plus `status`, `size`, `ms`, `error`. An invalid
   `PUBLIC_BASE` is reported as an error rather than panicking.

The response also carries `public`, `page`, and (added by the handler) `mode` and
`localDir`. It is independent of router sing-box config
([share_health.go:120-124](../../service/share_health.go#L120-L124)). The console polls
it every 30s and computes the top-bar status dot from `file.ok` and `http.ok`
([share-health.service.ts:80-93](../../web/console/src/app/share-health.service.ts#L80-L93), [app.ts:110-130](../../web/console/src/app/app.ts#L110-L130)).

`POST /share/probe` reuses `probeShare` to test a **candidate** config without
persisting it (the gear's Test button), returning the same shape plus `mode`;
empty password fields inherit stored values through `keepStoredPasswords`
([sharecfg.go:393-410](../../service/sharecfg.go#L393-L410), [sharecfg.go:305-316](../../service/sharecfg.go#L305-L316)).

### The read-only files port (:9098)

An independent HTTP listener (address from `filesListen`, default `:9098`, hot-
restarted on config save) exposes only `GET/HEAD /rule-set/<bucket>`,
`GET/HEAD /subscribe/<name>.json`, and a minimal `GET /health`
(`ok = List success`, `role: files`, file count). Everything else 404s, so
`/edit`, `/router/*`, and `/publish` cannot leak there. It runs outside the login
gate on its own server, with CORS `*` for the read-only rule and subscription
files ([files_server.go:38-118](../../service/files_server.go#L38-L118), [files_server.go:120-161](../../service/files_server.go#L120-L161)). Only this port should ever be reverse-proxied outward
([README.md:130](../../README.md#L130)).

## Login-gate status codes: 302 vs 401

`loginGate` whitelists `/login`, `/logout`, `/health`, `/favicon.ico`, plus any
request with a correct `X-Vault-Key` header (and the public read-only subscription
path via `subscribePublicGate`). For everything else, `loginWantsHTML` decides the
response: browser-navigation-shaped GET/HEAD (paths ending in `/`, `.html`, `.js`,
`.css`, under `/static/`, or with `Accept: text/html`) get a **302** to `/login`;
JSON/API calls get **401** with body `未登录：…`
([login.go:147-201](../../service/login.go#L147-L201), [subscribe.go:444-456](../../service/subscribe.go#L444-L456), [main.go:274-282](../../service/main.go#L274-L282)).

Consequences for scripts: `check.sh` must not expect `200` for unauthenticated page
or asset probes; `/health` works with no credentials, but `/share/health`,
`/rule-set` reads, `/db/info`, `/router/*` and other probes need
`-H "X-Vault-Key: $KEY"` or a session cookie. `/publish` still returns `401 bad key`
without its key (a distinct body from the gate's `未登录`). The login gate was added
2026-11-28, so older docs that show unauthenticated `/edit/ 200` are stale
([docs/runbook.md:178-192](../../docs/runbook.md#L178-L192)).

```mermaid
flowchart TD
    A["Request to :9099"] --> B{"Public path or valid X-Vault-Key or session?"}
    B -- yes --> C["handler"]
    B -- no --> D{"loginWantsHTML? (GET or HEAD, page or static shape)"}
    D -- yes --> E["302 redirect to /login"]
    D -- no --> F["401 JSON 未登录"]
    C --> G{"which endpoint?"}
    G -- "/health" --> H["200 self-check, always"]
    G -- "/share/health" --> I["200 file channel + public URL probe"]
    G -- "/publish no key" --> J["401 bad key"]
    G -- "/router/*" --> K["200 or 401/409/422/502"]
```

*Login-gate decision and health outcomes on the main :9099 service; the :9098 files port has no gate.*

## `scripts/check.sh` — four assertion sections

`check.sh` is a link-by-link smoke test. `ok <label> <actual> <expected>` prints a
✓/✗ per line and accumulates a failure count; exit code is 0 only when all checks
pass ([scripts/check.sh:17-21](../../scripts/check.sh#L17-L21),
[scripts/check.sh:98-101](../../scripts/check.sh#L98-L101)). It has four sections:

1. **Console on :9099 — login gate split and logged-in round-trip.** Prints
   `/health`; asserts unauthenticated `/edit/` on both the LAN and virtual-LAN
   origins → **302** (not 200), `/login` → 200 with `text/html`, an API and
   `/publish` without a key → **401**, and — reflecting the `loginWantsHTML` split —
   Monaco loader → **302** while `/share/health` → **401**. With `LOGIN_PW`, it posts
   login → 302, verifies logged-in `/edit/`, the hashed `main-*.js` entry re-fetched
   from the served HTML, Monaco loader, and `/share/health` all 200, dumps the
   `/share/health` file/http structure, and exercises logout. The logout assertion
   uses `-c "$JAR"` as well as `-b "$JAR"`: `/logout` clears the session via
   `Set-Cookie(Max-Age=0)`, so without writing the jar back the next step would
   still carry the old cookie (a false negative)
   ([scripts/check.sh:23-72](../../scripts/check.sh#L23-L72)).
2. **Public boundary.** Public `/edit/` must 404, homepage `/` 200, and three
   sample buckets `rs-tg`, `rs-media`, `bard-domains` `.srs` 200
   ([scripts/check.sh:74-80](../../scripts/check.sh#L74-L80)).
3. **Both routers' clash_api + CORS.** Skipped when `VAULT_KEY` is unset. With a
   key, each router's `/version` must return 200 (`Authorization: Bearer $KEY`),
   and an `OPTIONS` preflight for each of the two exact page origins must produce at
   least one `access-control-allow-origin` header; a legacy `:888` origin is an
   informational line only. (`/proxies` is exercised by the browser/console, not by
   this script — see the `/proxies` auth check in the deploy verification below.)
   ([scripts/check.sh:82-96](../../scripts/check.sh#L82-L96)).
4. **Bucket channel.** Parsed from `/share/health` into a file-channel line and a
   public-URL line (inside the `LOGIN_PW` block), using the session cookie
   ([scripts/check.sh:52-66](../../scripts/check.sh#L52-L66)). `deploy_web.sh` adds an
   informational NAS `:888` bucket check; there is no separate dev-machine NAS-mount
   assertion in `check.sh`.

`VAULT_KEY="$VAULT_KEY" scripts/check.sh` is the documented "all green" gate;
`LOGIN_PW=…` additionally verifies the logged-in path
([README.md:93-99](../../README.md#L93-L99)).

### Post-deploy assertions in the deploy scripts

Both deploy scripts end with `chk` status-code blocks (any failure exits non-zero):

- **deploy_service.sh** asserts `/health` 200, `/login` 200, unauthenticated
  `/edit/` 302, then with `X-Vault-Key`: `/edit/` 200, Monaco loader 200, sample
  `rs-tg.json` 200, and `/publish` without key 401
  ([scripts/deploy_service.sh:73-88](../../scripts/deploy_service.sh#L73-L88)).
- **deploy_console.sh** asserts `/health` 200, `/login` 200, unauthenticated
  `/edit/` 302, `/publish` without key 401; with `VAULT_KEY` it additionally asserts
  `/edit/`, loader, and sample JSON 200 plus the hashed `main-*.js` referenced by
  the served page; without it, the loader must be 302
  ([scripts/deploy_console.sh:105-124](../../scripts/deploy_console.sh#L105-L124)).

## Where backups live and how they are named

| What | Where | Name / rollback |
|---|---|---|
| Router config — apply | router `/etc/sing-box/` | `config.json.bak-<ts>-before-apply`; on failed health apply restores it and restarts automatically ([router_ssh.go:272-303](../../service/router_ssh.go#L272-L303)) |
| Router config — write-only | router `/etc/sing-box/` | `config.json.bak-<ts>-before-write` (no restart, no health check) ([router_config_write.go:30-46](../../service/router_config_write.go#L30-L46)) |
| Router config — manual CORS/origin captures | router `/etc/sing-box/` | `bak-<date>-before-cors`, `-before-99origin`, `config.json.bak-<datetime>-before-easytier-origin`, `-before-api` (services api enable), `bak-<date>-before-bulk-remotes` ([docs/runbook.md:100](../../docs/runbook.md#L100), [docs/runbook.md:130-138](../../docs/runbook.md#L130-L138)) |
| SOCAT config | router `/etc/config/` | `socat.bak-<date>-before-udpfix`; restore + `/etc/init.d/socat restart` ([docs/runbook.md:355](../../docs/runbook.md#L355)) |
| dnsmasq config — DNS takeover | router `/root/` | `dhcp.bak-<ts>` with path marker `/root/.sbm-dhcp-backup`; no-answer self-check auto-restores, release restores whole file ([router_dns.go:14-32](../../service/router_dns.go#L14-L32), [router_dns.go:78-122](../../service/router_dns.go#L78-L122)) |
| Console build | admin host | `edit.bak-<ts>` (whole directory); rollback `cp -a …/. edit/`, static only, no restart ([scripts/deploy_console.sh:62-77](../../scripts/deploy_console.sh#L62-L77)) |
| Monaco static | admin host | `vs.bak-<ts>`, upload gated by `static/monaco/VERSION`; on rollback sync `VERSION` too or the next deploy skips re-upload ([scripts/deploy_console.sh:52-60](../../scripts/deploy_console.sh#L52-L60), [scripts/deploy_console.sh:76-83](../../scripts/deploy_console.sh#L76-L83)) |
| Go binary | admin host | `vault-edit.bak-<ts>` per deploy; rollback copy back + `systemctl restart vault-edit` ([scripts/deploy_service.sh:44-57](../../scripts/deploy_service.sh#L44-L57)) |
| sing-box binary — router/VPS | router / VPS | `sing-box.prev.gz` (gzip — the router overlay has only ~145 MB free); router deploy checks config *before* replacing, and restores from `.prev.gz` on unhealthy restart ([version.go:215-267](../../service/version.go#L215-L267)) |
| VPS config | VPS | `config.json.bak-<ts>` next to the binary ([vps.go:317-320](../../service/vps.go#L317-L320)) |
| Rule buckets | NAS | no automatic snapshot — re-publish old content or restore a NAS/Git copy (below) |

Timestamps are taken on the machine that creates them: router-side names use the
router clock, while console/binary backups use the **admin host clock (EDT, 12h
behind the dev machine)** — do not judge their age by local time
([docs/runbook.md:88-92](../../docs/runbook.md#L88-L92)).

## Router apply/restart rollback flow

`POST /router/apply` is orchestrated entirely from the admin host over SSH; the
router needs no preinstalled script. `remoteApplyConfig` first compares `expectSha`
(mismatch → `409 STALE`) and returns `changed:false` for identical content (no
restart). Otherwise it uploads the candidate to `/tmp` and runs an inline script:
`sing-box check` → backup → atomic replace → restart → dual-condition health check
([router_ssh.go:306-337](../../service/router_ssh.go#L306-L337), [router_http.go:161-195](../../service/router_http.go#L161-L195)).

The health snippet requires **both** a NEW `sing-box run` pid **and** port `:9090`
listening, polled for up to 60s — a leftover socket from the old process must not
pass. `TestRemoteScripts` pins this dual condition and all script marker words
([router_ssh.go:186-203](../../service/router_ssh.go#L186-L203), [equivalence_test.go:149-172](../../service/equivalence_test.go#L149-L172)). Script exit codes: 13 check failed, 14 backup failed
(aborts before touching the live config), 15 install failed, 16 unhealthy after
rollback. Markers `CHECK_FAILED / BACKUP_FAILED / BACKUP=<path> / APPLIED /
UNHEALTHY_ROLLBACK / ROLLBACK_OK / ROLLBACK_FAILED` drive the result, which the HTTP
layer maps to 200 / 409 / 422 / 502
([router_ssh.go:256-303](../../service/router_ssh.go#L256-L303)). Only dial/session
failures are retried — command failures are returned verbatim on the first run so
real `BACKUP_FAILED`/`ROLLBACK_FAILED` errors are not masked by a third-run
"no such file" ([router_ssh.go:82-96](../../service/router_ssh.go#L82-L96), [docs/runbook.md:245-250](../../docs/runbook.md#L245-L250)).
`POST /router/restart` reuses the same health snippet without writing config and
has **no automatic rollback**, emitting `RESTARTED` + `downtime_s` or
`RESTART_UNHEALTHY` (exit 17)
([router_ssh.go:340-375](../../service/router_ssh.go#L340-L375)).

`logApplyWrap` records apply results — including `BACKUP=<path>` — into the SQLite
`apply_log`; `GET /db/info` reports table counts plus the five most recent publishes
so an operator can verify a change actually landed
([db.go:584-604](../../service/db.go#L584-L604), [main.go:173-184](../../service/main.go#L173-L184)).

Router config and bucket rollbacks are distinct: routers converge within ~60s of a
publish with **no restart**, but bucket `.json`/`.srs` files are runtime NAS data,
not repository content, so there is no server-side automatic snapshot. Roll back a
bucket by re-publishing the old content (console editor or
`VAULT_KEY=… scripts/publish.sh <bucket> <old.json>`) or by restoring a NAS/Git
copy. The publish pipeline is fail-closed: `compileRuleSet` compiles the `.srs` in
a local temp dir first and only writes the `.json`/`.srs` pair to the share on
success ([publish.go:76-96](../../service/publish.go#L76-L96), [publish.go:120-155](../../service/publish.go#L120-L155)).

## Recurring failure modes and fixes

| Symptom | Cause & actionable fix |
|---|---|
| Backend page shows 401 at the bottom | The backend key is neither its own nor a usable global key — `keyFor` falls back to the global key when the per-backend key is empty. Enter the clash_api secret in the backend's own config or the config tab's connection gate. Distinguish it from the login gate's `未登录` 401 and `/publish`'s `bad key` 401 by response body ([README.md:138](../../README.md#L138), [backends.service.ts:76-86](../../web/console/src/app/backends.service.ts#L76-L86)). |
| `Failed to fetch` / no ACAO | Every router's `access_control_allow_origin` must contain the **exact** page origin (`scheme://host:port`), never a CIDR; server-side probes still return 200, so the break is browser-only. Changing the entry IP/port means updating every router's whitelist. Verify with `check.sh` section 3 preflight counts ([README.md:139](../../README.md#L139), [docs/runbook.md:16-18](../../docs/runbook.md#L16-L18)). |
| `/edit/` white screen, `main-*.js` 404 | Angular output is multiple content-hashed files; overwriting only `index.html` breaks it. Replace the whole directory (`deploy_console.sh` backs up, clears, re-extracts); the Go side falls back to `index.html` for unmatched `/edit/` paths, so the missing piece is the hashed asset on disk ([README.md:141](../../README.md#L141), [files.go:54-72](../../service/files.go#L54-L72)). |
| Monaco editor not rendering | `<STATIC_DIR>/monaco/vs` is missing or incomplete (only `editor.main.js`, no `language/json/json.worker.js`). `deploy_console.sh` lays down full `min/vs` (VERSION-gated, no CDN); verify `/static/monaco/vs/loader.js` 200 and sync `VERSION` on rollback ([README.md:142](../../README.md#L142), [scripts/deploy_console.sh:34-41](../../scripts/deploy_console.sh#L34-L41)). |
| Published rules not taking effect | Three causes — bucket content unchanged (routers decide by hash, so touch alone does nothing), the 60s pull window has not elapsed, or the NAS write failed; NAS nginx also has a 0–60s file-handle cache that may serve old bytes. Verify via `/db/info` `publish_log` (bytes+sha), `/share/health`, router log `updated rule-set <bucket>`, and the zashboard connection table `rule=rule_set=<bucket>` ([README.md:144](../../README.md#L144), [docs/runbook.md:292-296](../../docs/runbook.md#L292-L296)). |
| Virtual-LAN (EasyTier-like) peers normal but ping fails | A router Socat forward with `dest_proto=tcp4` on a UDP rule twists UDP handshakes into TCP and forks a socat child per inbound packet (1000+ processes): admin control plane alive, data plane dead. Fix: `uci set socat.<id>.dest_proto='udp4' && uci commit socat`, then `killall -9 socat` and restart socat, then `systemctl restart easytier` on the admin host; treat "admin cannot reach router" during this as a virtual-LAN incident, not a topology fact ([README.md:143](../../README.md#L143), [docs/runbook.md:303-308](../../docs/runbook.md#L303-L308)). |
| DNS suddenly poisoned on LAN devices | dnsmasq upstream leaks past TUN once its resolver IP is in TUN `route_exclude_address`, so queries go out plaintext and get poisoned. Check `POST /router/dns/status` verdict (`poisoned`/`nodata`), and consider takeover (`noresolv=1`, server `127.0.0.1#5335`), which self-checks and auto-rolls back on no answer ([router_dns.go:1-19](../../service/router_dns.go#L1-L19), [README.md:120](../../README.md#L120)). |
| sing-box silently dead | Kernel OOM kill plus expired procd respawn: instance sits at `running:false` with `exit_code:137` and the router quietly runs unsplit. Diagnose with `ubus call service list` and `logread | grep -i "Out of memory\|crash loop"`; the main router's `logd` ring is only 64K (~20s), so capture `logread -f` at incident time, then restart from the console ([docs/runbook.md:324-326](../../docs/runbook.md#L324-L326)). |

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts behind the backups.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the health payloads.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the 60s pull semantics.
- [Remote VPS Management](../concepts/remote-vps.md) — VPS-side backups and auto-rollback.
