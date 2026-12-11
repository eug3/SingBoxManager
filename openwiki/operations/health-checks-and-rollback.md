---
type: operations
title: Health Checks & Rollback
description: Observability and recovery surface — the /health and /share/health payloads, check.sh's assertion sections, the router apply-to-rollback lifecycle, backup naming conventions, and the top recurring failure modes with their fixes.
tags: [health-checks, rollback, check-script, failure-modes, backups]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Health Checks & Rollback

This page covers how the system reports its own health and how each changed
artifact is rolled back. The two questions are tightly linked: a degraded
component is deliberately kept serving and surfaced through `/health` rather
than crashing, so the health payloads and the check scripts are the operator's
primary signal that a deploy or a config apply actually landed. All addresses
below are placeholders (`console.lan` for the admin host, `router-a.lan` /
`router-b.lan` for routers, `rules.example.com` for the public read-only
entry); real hosts and credentials live only in internal operations material.

## The health payloads

### `GET /health` on the admin host (`:9099`)

Registered directly in `main.go`, this handler always answers HTTP 200 with a
single JSON object built from live probes — it is a *report*, not a gate. The
payload includes: `ok: true` and `lang: "go"`; the share backend description
(`share`) and mode (`shareMode`); the page and static directories (`page` /
`static`, from `PAGE_DIR` / `STATIC_DIR`); the files-port listen address
(`files`); the SQLite path plus a live `SELECT 1` result (`db` / `dbOK` /
`dbError`); the legacy routers file path plus a DB-backed readiness flag
(`routers` / `routersReady`); and a freshly computed `ShareFS.List()` result
(`shareReady` / `shareFiles` / `shareError`). Deploy scripts and `check.sh`
assert only the status code and print the body; the individual flags are what
an operator reads to find *which* subsystem is degraded. `dbHealthy` is the
`SELECT 1` probe behind `dbOK`.

### `GET /share/health` and `POST /share/probe`

`GET /share/health` (handled by `handleShareHealth`) and `POST /share/probe`
(the gear's "Test" button) both call the shared `probeShare` function. It sets
`ok = file-channel OK AND public-URL OK` from two independent probes:

1. **File channel** — `ShareFS.List()` for the bucket count, then
   `ShareFS.Stat(sample)` (default `rs-tg.srs`) for size and mtime.
2. **Public URL** — `GET ${PUBLIC_BASE}/rule-set/<sample>` with a nanosecond
   cache-busting query, an 8-second-timeout client (`healthClient`), and a
   1 MB body cap; `ok` requires HTTP 200 and a non-empty body, and
   `Last-Modified` is recorded as `mtime`.

This is independent of router sing-box config and is the data source for the
console top-bar status dot: `ShareHealthService` polls `/share/health` every
30 s and exposes a `health` signal that `app.ts` renders into the dot and its
hover detail. `/share/health` adds `mode` and `localDir` to the probe shape;
`/share/probe` takes a candidate config, applies `keepStoredPasswords` so empty
password fields inherit stored values, builds a temporary ShareFS, and returns
the same shape plus `mode` **without persisting anything**. `probeShare` also
guards an invalid `PUBLIC_BASE` (a `http.NewRequest` failure is reported as an
error rather than panicking the status dot).

### The read-only files port (`:9098`)

A separate `http.Server` (`filesSrv` / `filesMux`) serves only GET/HEAD
`/rule-set/<bucket>` and `/subscribe/<name>.json`, plus a minimal `/health`
whose `ok` is `ShareFS.List()` success with `role: "files"` and a file count.
Everything else 404s, so `/edit`, `/router/*`, and `/publish` cannot leak
through this listener. It runs outside the login gate on its own address
(`FILES_LISTEN`, default `:9098`) and hot-restarts when storage config is saved
— no full service restart. This is the only listener meant to be
reverse-proxied outward.

### Startup degradation and process backstop

`main()` treats a missing `VAULT_KEY` as the single fatal startup condition.
SQLite, storage-share, and files-port initialization failures only log a
warning; the service keeps serving and exposes the degraded state through
`/health`. The systemd unit supplies the process-level backstop
(`Restart=always`, `RestartSec=3`), and the Docker image adds a `HEALTHCHECK`
that hits `GET /health` on `127.0.0.1:9099` every 30 s (5 s timeout, 3 retries).
The practical consequence: "the process is up" is not evidence of health —
read the flags.

### Auth surface relevant to checks

The `:9099` login gate allows `/login`, `/logout`, `/health`, `favicon`, and
any request carrying a correct `X-Vault-Key`. Unauthenticated page-like GETs
are 302-redirected to `/login`; unauthenticated API calls get 401 with body
`未登录`. `/publish` rejects without a valid key with body `bad key`. So
`/health` works with no credentials, but `/share/health`, `/rule-set` reads,
and the other script probes need `X-Vault-Key` (or a session cookie). The
`loginWantsHTML` split is exactly what makes `check.sh` assert 302 for
page/static GETs and 401 for JSON APIs.

## `scripts/check.sh`: link-by-link assertions

`check.sh` prints each check with its expectation and exits non-zero if any
line fails. It has four sections:

1. **Console on `:9099` (login gate)** — prints `/health`; asserts both entry
   origins' `/edit/` redirect to `/login` (302, not 200), `/login` is 200 and
   `text/html`, a keyless `/router/config` is 401, and `/publish` without a key
   is 401. It also asserts the Monaco loader and `/share/health` are blocked
   unauthenticated (302 and 401 respectively — the `loginWantsHTML` split).
   With `LOGIN_PW` set, it logs in with a cookie jar, checks `/edit/`, the
   hashed `main-*.js` asset, Monaco loader, and `/share/health` all return 200,
   dumps the `/share/health` file+http structure, and completes a login/logout
   round-trip (the `-c` jar write-back is required for the logout assertion).
2. **Public boundary** — public `/edit/` must 404, the desensitized homepage
   must be 200, and three sample `.srs` buckets (`rs-tg`, `rs-media`,
   `bard-domains`) must be 200.
3. **Both routers' clash_api + CORS** — with `VAULT_KEY` set, a keyed
   `/version` must be 200 on each router, and an `OPTIONS` preflight must
   return at least one `access-control-allow-origin` for the two exact page
   origins; the legacy `:888` origin is an informational line only. This
   section is skipped entirely when `VAULT_KEY` is unset.
4. **Bucket channel** — parses the logged-in `/share/health` JSON into a
   file-channel line and a public-URL line and requires both `ok` flags.

Both deploy scripts end with their own assertion blocks (any failure exits
non-zero). `deploy_service.sh` asserts `/health` 200, `/login` 200, unauthenticated
`/edit/` 302, authenticated `/edit/`, Monaco loader, and sample bucket JSON
200, and `/publish` no-key 401. `deploy_console.sh` asserts the same plus the
hashed `main-*.js` entry 200, and gates the authenticated checks on `VAULT_KEY`
being present (otherwise it only checks the unauthenticated 302 paths).

## Router config apply: health and automatic rollback

`POST /router/apply` is orchestrated entirely from the admin host over SSH; the
router needs no preinstalled scripts. The control flow, including the health
gate and rollback, is:

```mermaid
flowchart TD
    A["POST /router/apply with expectSha"] --> B{"expectSha matches current sha"}
    B -- no --> C["409 STALE"]
    B -- yes --> D{"candidate sha equals current"}
    D -- yes --> E["changed=false NO_CHANGE no restart"]
    D -- no --> F["upload candidate to /tmp"]
    F --> G{"sing-box check passes"}
    G -- no --> H["exit 13 CHECK_FAILED maps to 422"]
    G -- yes --> I{"backup config.json succeeded"}
    I -- no --> J["exit 14 BACKUP_FAILED abort"]
    I -- yes --> K["atomic replace then restart"]
    K --> L{"health new pid and port 9090 listening within 60s"}
    L -- yes --> M["APPLIED changed=true"]
    L -- no --> N["restore backup then restart"]
    N --> O{"healthy after restore"}
    O -- yes --> P["ROLLBACK_OK maps to 502"]
    O -- no --> Q["ROLLBACK_FAILED maps to 502"]
```

*Router apply: optimistic-lock check, fail-closed validation, and automatic
restore on failed health.*

The remote health condition is deliberately strict: `health()` polls for up to
60 seconds and requires **both** a NEW sing-box `run` pid **and** port `:9090`
listening, because a leftover socket from the old process must not pass.
`TestRemoteScripts` pins this dual condition and all script marker words. An
unhealthy apply triggers `UNHEALTHY_ROLLBACK` → restore the backup → restart →
`ROLLBACK_OK` / `ROLLBACK_FAILED`. `POST /router/restart` reuses the same
health snippet without writing config: success emits `RESTARTED` plus
`downtime_s`; failure emits `RESTART_UNHEALTHY` (exit 17) and needs manual
recovery, since no config was written to roll back to. Apply and restart
results are recorded in the SQLite `apply_log` table including the
`BACKUP=<path>` line from the remote script; `GET /db/info` exposes table row
counts plus the five most recent publishes, so an operator can confirm a
publish or apply actually landed.

Version deployment of the sing-box binary follows the same philosophy:
check the new binary against the existing config **before** replacing
anything, gzip-backup the old binary as `sing-box.prev.gz` (the router overlay
has only ~145 MB free), atomically `mv` it into place, restart, and auto-restore
on failure. Rollback failures are reported explicitly (`ROLLBACK_RESTORE_FAILED`,
HTTP 500) rather than claiming success.

## Backup naming conventions and rollback paths

| What | Where | Naming / rollback |
|---|---|---|
| Router config (apply flow) | router `/etc/sing-box/` | `config.json.bak-<ts>-before-apply`; auto-restored on failed health |
| Router config (manual) | router `/etc/sing-box/` | `bak-<date>-before-bulk-remotes`, `-before-cors`, `-before-99origin`, `config.json.bak-<datetime>-before-easytier-origin`, `-before-api`; restore then `/etc/init.d/sing-box restart` |
| Socat config | router | `/etc/config/socat.bak-<date>-before-udpfix` |
| Console build | admin host | `edit.bak-<ts>`; rollback = `cp -a` back, no service restart |
| Monaco | admin host | `vs.bak-<ts>`; sync the `VERSION` file on rollback or the next deploy skips re-upload |
| Go binary | admin host | `vault-edit.bak-<ts>` per deploy; copy back + `systemctl restart` |
| sing-box binary | router / VPS | `sing-box.prev.gz` (gzip); `gzip -dc` restore + restart |
| Rule buckets | NAS | no automatic snapshot — re-publish old content or restore files, then re-publish |

Backup timestamps reflect the clock of the machine that created them: console
artifacts use the admin host's own timezone (EDT, 12 hours behind the dev
machine), so do not judge backup age by local time. The general rule is
restore backup + restart (router) or directory copy (console, no restart).

## Rule buckets have no server-side snapshot

Bucket `.json` / `.srs` files are runtime data on the NAS, not in the
repository, so there is no one-command "undo" for a publish. Rule rollback
means re-publishing the old content (console editor, or
`VAULT_KEY=… scripts/publish.sh <bucket> <old.json>`) or restoring a NAS
backup / Git copy and re-publishing. The publish pipeline is fail-closed:
`compileRuleSet` compiles `.srs` into a local temp dir with a 2-minute timeout
and only then writes the `.json` + `.srs` pair to the share, so a compile or
share failure never leaves a half-published bucket. Routers converge within
about 60 s with no restart — the response even carries a `hint` to that
effect.

## Top recurring failure modes

| Symptom | Cause & fix |
|---|---|
| Backend page shows 401 at the bottom | The backend's key is neither its own nor a usable global key (`keyFor` falls back to the global key when the per-backend key is empty). Fill the `clash_api` secret in the backend's own config or the connection gate. Distinct from the login gate's 401 (body `未登录`) and `/publish`'s 401 (body `bad key`) by body text. |
| `Failed to fetch` / no ACAO | Each router's `access_control_allow_origin` must contain the **exact** page origin (`protocol://host:port`); CIDR ranges are not accepted. Server-side probes still return 200, so the block only shows in the browser. Changing the page entry requires updating every router's whitelist — verify with `check.sh` section 3 preflight counts. |
| `/edit/` white screen, `main-*.js` 404 | Angular build output is multiple content-hashed files, so overwriting only `index.html` breaks the page. Deploys must replace the whole directory (`deploy_console.sh` backs up then clears/re-extracts). Go's `servePage` falls back to `index.html` for unmatched paths, so the missing piece is the hashed asset on disk. |
| Monaco editor not rendering | The admin host's `<STATIC_DIR>/monaco/vs` is missing or incomplete (only `editor.main.js` without `language/json/json.worker.js`). `deploy_console.sh` lays down the full `min/vs` (VERSION-gated, no CDN dependency); verify `/static/monaco/vs/loader.js` returns 200 and sync `VERSION` when rolling Monaco back. |
| Page redirected to `/login` and the password is rejected | `login.json` is corrupt or `password` is empty → service fails closed (random, non-persisted password). Fix the file and `systemctl restart vault-edit`; `/health` and keyed script/publish paths keep working meanwhile. |
| Published rules not taking effect | Three causes: bucket content unchanged (routers decide by hash, so touching without recompiling does nothing), the 60 s pull window has not elapsed, or the NAS write failed. NAS nginx also has a 0–60 s file-handle cache that may serve old bytes. Verify via `/db/info` publish records, `/share/health`, the router log line `update rule-set <bucket>`, and zashboard showing `rule=rule_set=<bucket>`. |
| Virtual LAN (EasyTier-like) peer table normal but ping fails | A Socat port-forward with `dest_proto=tcp4` on a UDP rule twists UDP handshakes into TCP and forks a child process per inbound UDP packet (observed at 1000+ processes), leaving the control plane alive but the data plane dead. Fix with `uci set socat.<id>.dest_proto='udp4' && uci commit socat`, clear socat processes and restart socat, then `systemctl restart easytier`. Treat "admin host cannot reach router" during such an outage as a virtual-LAN incident, not a topology fact. |
| DNS suddenly poisoned on LAN devices | dnsmasq upstream leaks past the TUN when its resolver IP is TUN-excluded — check `/router/dns/status`, consider takeover (dnsmasq → `127.0.0.1#5335`). |
| sing-box silently dead | OOM kill (`exit_code:137`) plus an expired procd respawn window leaves the instance at `running:false`. Diagnose with `ubus call service list` and capture `logread -f` immediately — the main router's `logd` ring holds only 64 K (~20 s). |

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts behind the backups.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the health payloads' storage side.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the 60 s pull semantics.
- [Remote VPS Management](../concepts/remote-vps.md) — VPS-side backups and auto-rollback.
