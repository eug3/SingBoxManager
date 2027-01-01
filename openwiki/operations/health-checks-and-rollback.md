---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface — /health, /db/info, /share/health and the :9098 files-port health payloads, scripts/check.sh assertion tiers, code-level backup/output-marker/health-gate rollback on router and VPS surfaces, and the runbook's diagnostic order.
tags: [health-checks, rollback, check-script, failure-modes, backups]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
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
  - id: openwiki-source-a18a7a98027f85b1de55d372
    resource: repo://service/vps_inbound_test.go
  - id: openwiki-source-df00b043ed1e05c92e299ac4
    resource: repo://service/vps_inbound.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Health Checks & Rollback

Health probes and rollback are deliberately split by surface. The admin host's
`:9099` service exposes a self-reporting `/health` and a `/db/info` ledger; the
console top-bar status dot uses the separate `/share/health` storage/public-URL
probe; a read-only `:9098` listener has its own minimal `/health`. Rollback is
implemented per surface as *backup file + remote check + health gate + automatic
restore on failed health*, with output markers that tell the operator exactly
which stage failed. Rule-bucket content is runtime data on the NAS, so rule
rollback means re-publishing old content rather than restoring a repo file.

## Health payloads and their auth boundaries

| Endpoint | Auth | What it reports |
|---|---|---|
| `GET /health` (`:9099`) | login-exempt | Always HTTP 200 with `ok: true` and live self-check fields |
| `GET /db/info` (`:9099`) | login-exempt (read-only, no passwords) | SQLite file, row counts for `kv`, `routers`, `vps`, `vps_update_log`, `publish_log`, `apply_log`, `lastPublish`/`lastApply`, plus `publishes` (five most recent) |
| `GET /share/health` (`:9099`) | login gate (session cookie or `X-Vault-Key`) | File channel + public HTTP URL probe; console top-bar status dot |
| `GET /health` (`:9098` files port) | none (separate server) | `ok = ShareFS.List() success`, `role: "files"`, `files` count, optional `error` |

`GET /health` on the main service always returns HTTP 200 with `ok: true` and
reports the live state rather than failing: `share` (backend description) and
`shareMode`, `page` and `static` directories, `files` (the file listener's
listen address), `db`, `dbOK`/`dbError` from a live `SELECT 1`, `routers` (legacy
routers.json path) and `routersReady` (`routersFromDB()` succeeds with at least
one row), and `shareReady`/`shareFiles`/`shareError` from a freshly computed
`ShareFS.List()`. `routers.json` is now only a one-time migration source and a path echo; live SSH
credentials live in the SQLite `routers` table. Because `VAULT_KEY` is the only
fatal startup condition, SQLite, storage-share, and files-port init failures only
log warnings and leave the service serving with `/health` exposing the degraded
state; `vault-edit.service` (`Restart=always`, `RestartSec=3`) is the
process-level backstop. The Docker `HEALTHCHECK` hits `GET /health` on
`127.0.0.1:9099` every 30s, so this degradation-reporting endpoint is also the
container liveness surface.

The login gate exempts `/login`, `/logout`, `/health`, `/favicon.ico`, and
`GET|HEAD /subscribe/<name>.json` (the last via `subscribePublicGate`), plus any
request carrying a correct `X-Vault-Key`. Unauthenticated page-like GETs get a
302 to `/login`; API calls get 401 `未登录`. Thus `/health` works without
credentials, while `/share/health` and router reads from scripts need the header
or a session cookie. If `login.json` is unreadable, malformed, or has an empty
password, `loadLogin()` is fail-closed: it generates a random, unpersisted
password so page login always fails, while `/health` and `X-Vault-Key` script and
publish chains keep working.

`GET /share/health` calls `probeShare` on the current storage config and sets
`ok = file.OK && http.OK`:

1. **File channel** — `ShareFS.List()` (bucket count) plus `Stat(sample)`,
   where `sample` defaults to `rs-tg.srs`; records size, RFC3339 `mtime`, detail,
   and elapsed ms.
2. **Public URL** — `GET ${PUBLIC_BASE}/rule-set/<sample>?probe=<UnixNano>` with
   `Cache-Control: no-cache`, an 8s-timeout `healthClient`, and a 1MB body cap;
   `ok` only when status is 200 and the body is non-empty, recording `Last-Modified`.

The response also includes `public` and `page`, and `handleShareHealth` adds
`mode` and `localDir`. It is independent of router sing-box config. The console
`ShareHealthService` polls it every 30s (skipping when the tab is hidden) as the
top-bar status dot's source. `POST /share/probe` reuses `probeShare` with a
candidate config (the gear's Test button) without persisting it, returning the
same shape plus `mode`; empty SMB/SFTP password fields inherit stored values via
`keepStoredPasswords`. `POST /share/config` validates via `routerAuth`, persists the config,
hot-applies the new share and file listener address without restarting the
service, and returns an immediate `fileOK`/`files` or `fileError` probe.

The separate `:9098` file listener (from storage config `filesListen`, default
`FILES_LISTEN=:9098`) is its own HTTP server outside the login gate. It serves
only `GET/HEAD /rule-set/<bucket>.{json,srs}` and
`GET/HEAD /subscribe/<name>.json` (both CORS `*`), plus the minimal `GET /health`;
everything else returns 404, so `/edit`, `/router/*`, and `/publish` cannot leak
through it. Only this port may be reverse-proxied outward.

## `scripts/check.sh`: four sections, three tiers

`scripts/check.sh` prints every expectation next to its observed status (`✓` /
`✗`), increments `FAIL` on any mismatch, and exits 0 only when all executed
assertions are green. It has **four sections**; `LOGIN_PW` and `VAULT_KEY`
independently add assertion tiers:

- `scripts/check.sh` — base tier (no password needed), 13 assertions.
- `LOGIN_PW=xxx scripts/check.sh` — adds the authenticated login-gate checks,
  10 more assertions (23 total).
- `VAULT_KEY=xxx scripts/check.sh` — adds the router clash-api and CORS checks
  for both routers, 10 more assertions (23 total for this tier; skipped when
  `VAULT_KEY` is unset).
- `LOGIN_PW=xxx VAULT_KEY=xxx scripts/check.sh` — full tier, 33 assertions.

The earlier recorded "basic 13 / full 23" bar corresponds to `LOGIN_PW` only;
`VAULT_KEY` independently adds a second 10-assertion tier.

**Section 1 — console at `192.168.31.99:9099` (login gate and dual entries):**
prints `/health` unconditionally (informational, no assertion), then asserts 8
unauthenticated checks: LAN `/edit/` → 302; EasyTier `/edit/` → 302; `/login` →
200; `/router/config?host=127.0.0.1` without key → 401; `/publish` without key →
401; `/login` content type `text/html`; `/static/monaco/vs/loader.js` → 302;
`/share/health` → 401. With `LOGIN_PW`, it adds 10 assertions: POST `/login`
(URL-encoded password) → 302 with a cookie jar; logged-in `/edit/` → 200;
the `main-[A-Z0-9]*.js` entry extracted from that HTML re-fetched → 200;
Monaco loader → 200; `/share/health` → 200; the `/share/health` JSON structure
parsed into file-channel and public-URL status lines (both `file.ok` and
`http.ok` must be true, otherwise one failure) — this is section 4's bucket
channel check; `/logout` with `-b "$JAR" -c "$JAR"` → 302 (the `-c` rewrite is
required for the `Max-Age=0` cookie clear); and post-logout `/edit/` → 302. Without `LOGIN_PW`, the script prints a hint to
pass it.

**Section 2 — public boundary:** `https://router.guaishoudejia.com/edit/` must
404, `/` must 200, and `rs-tg.srs`, `rs-media.srs`, `bard-domains.srs` must each
200. This enforces that the console directory was removed from the public NAS
share (the NAS `:888/edit/` entry is also 404) while the desensitized homepage
and rule-set buckets stay readable.

**Section 3 — both routers' clash-api and CORS (only with `VAULT_KEY`):** for
`192.168.31.32` and `172.16.8.1`, prints `GET :9090/version` with `Authorization:
Bearer $KEY` (not asserted), and asserts that `OPTIONS /version` with `Origin`
set to each of the two exact page origins (`http://192.168.31.99:9099`,
`http://10.1.1.99:9099`) returns at least one `access-control-allow-origin`
header (2 assertions per router = 4; 10 assertions in this section). The legacy `http://192.168.31.8:888`
origin is an informational line only (not asserted). Note that `check.sh` uses
`/version`, not `/proxies`.

**Section 4 — bucket channel:** there is no separate `ok` assertion block for
it; with `LOGIN_PW`, it is the parsed `/share/health` block printed inside
section 1 (one failure if the JSON is invalid, lacks `file`/`http`, or either
channel's `ok` is false). Without `LOGIN_PW`, the base tier does not probe
`/share/health` at all, and there is no dev-machine NAS mount check.

Deploy scripts have their own post-deploy assertion blocks and exit non-zero on
any failure: `deploy_service.sh` asserts `/health` 200, `/login` 200,
unauthenticated `/edit/` 302, `/edit/` 200 + Monaco loader 200 + `/rule-set/rs-tg.json`
200 (all with `X-Vault-Key`), and `/publish` without key 401; `deploy_console.sh`
asserts `/health` 200, `/login` 200, unauthenticated `/edit/` 302, `/publish`
401, and with `VAULT_KEY` also `/edit/` 200, Monaco loader 200,
`/rule-set/json` 200, and the `main-*.js` entry referenced by live `index.html`
200 (without `VAULT_KEY`, it asserts unauthenticated Monaco loader 302 instead).

## Rollback by surface: backups, markers, health gates

The unifying pattern is a remote POSIX shell script whose exit codes and stdout
markers are parsed by the Go HTTP layer. `sshExec` retries only connection
establishment (dial + session, up to 3 attempts, IPv4 preferred); a command that
actually ran is never retried, so its first output and real exit status are
preserved. That matters because these scripts remove temp files and replace
binaries; re-running them would mask the real error with `no such file`.

### Router `config.json` — `/router/apply`

`POST /router/apply` is orchestrated entirely from the admin host over SSH
(no preinstalled router scripts; uses `ROUTER_CONFIG`, `ROUTER_SINGBOX`,
`ROUTER_INIT` overrides). `handleRouterApply` maps `STALE` to 409 and
`check 未通过` to 422, with all other failures (including rollback) at 502. Authentication accepts `VAULT_KEY` or a secret the
target router's clash_api accepts via `GET /version`; `expectSha` is the
optimistic lock.

1. `remoteConfigSha` reads the current sha256. `expectSha` mismatch → `STALE`
   (HTTP 409); identical content → `NO_CHANGE` with `changed=false` and no
   restart.
2. Candidate is uploaded with `umask 077` to `/tmp/vault-apply-<UnixNano>.json`.
3. `applyScript` runs `sh -s` on the router:
   - `sing-box check -c "$TMP"` → on failure prints `CHECK_FAILED`, deletes the
     temp file, exits 13 (mapped to HTTP 422);
   - `BAK="$CFG.bak-$(date +%Y%m%d-%H%M%S)-before-apply"`, `cp -p "$CFG" "$BAK"`
     → on failure prints `BACKUP_FAILED`, deletes temp, exits 14 **before
     touching live config**;
   - `cp -p "$TMP" "$CFG.tmp" && chmod 644 "$CFG.tmp" && mv "$CFG.tmp" "$CFG"`
     → failure prints `INSTALL_FAILED`, exits 15; deletes temp and prints
     `BACKUP=<path>`;
   - records `OLD=$(sbg_pid)`, runs `"$INIT" restart`, then `health "$OLD"`.
4. `healthSnippet()` defines the dual health gate shared by apply and restart:
   `ps w | grep '[s]ing-box run'` must yield a **new** pid different from `OLD`
   **AND** `netstat -lnt` shows `:<ROUTER_CLASH_PORT default 9090> ` listening,
   polled once per second for up to 60 seconds. A leftover socket from the old
   process must not pass.
5. On health success: `APPLIED`, `sha=<newSha>`, `downtime_s=<n>`, exit 0.
   On failure: `UNHEALTHY_ROLLBACK`, `cp -p "$BAK" "$CFG"`, restart, and
   `health "$OLD"` again → `ROLLBACK_OK` or `ROLLBACK_FAILED`, exit 16.
   `remoteApplyConfig` checks output markers in order (`CHECK_FAILED` before
   `ROLLBACK_OK` before `APPLIED`) so a failed check or rollback is never
   mistaken for success; `logApplyWrap` records the `BACKUP=` path in SQLite
   `apply_log`.

`POST /router/restart` runs `restartScript()` with the same health snippet but
no config change (`RESTARTED` + `downtime_s`, or `RESTART_UNHEALTHY` exit 17,
HTTP 502 — no automatic rollback because nothing was written). Both apply and
restart log their result in SQLite `apply_log`.
`POST /router/config/write` (for next-boot-only fields like selector `default`)
runs `remoteCheckConfig` first, then `writeScript` with
`config.json.bak-<ts>-before-write`, `cp+chmod+mv`, and a `sha256sum` recheck
(`SHA_MISMATCH`, `WRITTEN`); it deliberately never restarts or health-checks
sing-box. `TestRemoteScripts` and `TestWriteScriptKeySteps` pin these markers
and the dual-condition health gate.

### Router and VPS sing-box binary upgrades

`POST /router/versions/deploy` (`deployScript` in `service/version.go`) uploads
a cached arch/libc-matched package to `<bin>.new`, verifies byte count after
upload, checks arch/libc and disk headroom (`new binary + 40% + 8MB`, 507 if
short), then runs the remote script:

- `<bin>.new version` must run and match the target (`VERIFY_FAILED` 33 /
  `VERSION_MISMATCH` 34); `<bin>.new check -c "$CFG"` against the **existing**
  config runs **before** replacing the old binary (`CONFIG_CHECK_FAILED` 37),
  so a config check failure needs no rollback and avoids an ENOSPC risk during
  restore;
- gzip-compresses the old binary to `$BIN.prev.gz` via `gzip -c ... > "$PREV.tmp"
  && mv "$PREV.tmp" "$PREV"` (`BACKUP_FAILED` 35) and atomically `mv`s `.new`
  into place (`INSTALL_FAILED` 36; `cat >` would fail with `Text file busy`);
- restarts and applies `health "$OLD"` (new pid + `:9090`, 60s); on failure
  prints `UNHEALTHY_ROLLBACK`, `restore()` decompresses `.prev.gz` into
  `$BIN.rb`, renames it into place, restarts and re-checks → `ROLLBACK_OK`
  (HTTP 502) or `ROLLBACK_FAILED` (HTTP 500), or `ROLLBACK_RESTORE_FAILED`
  (HTTP 500) if decompression/restore itself failed. Disk backup uses `.prev.gz`
  rather than a full copy because router overlay has ~145MB free.

Remote VPS upgrades use the same overall shape in `service/vps_version.go`, with
a systemd-flavored health gate: `vpsHealthSnippet()` requires `systemctl
is-active`, `SubState=running`, a **changed** `MainPID`, an `ActiveEnterTimestampMonotonic`
younger than 180s (stale-service guard), and the same pid still running after a
2s sleep (crash-loop guard), up to 15 iterations. `vpsUpgradeScript` verifies
version, `check -c` or `check -C` on the target config, backs up to
`$BIN.prev.gz` plus `$BIN.prev.ver`, installs via `mv`, restarts, and on failed
health prints `UNHEALTHY_ROLLBACK` and restores `.prev.gz` → `ROLLBACK_OK` /
`ROLLBACK_FAILED` / `ROLLBACK_RESTORE_FAILED` / `ROLLBACK_NO_BACKUP` (exit 38/39).
Explicit `POST /vps/version/rollback` uses `vpsRollbackScript`: decompress and
version-verify `.prev.gz`, `check` the config, save the current binary to
`$BIN.cur.tmp`, install, restart, health-gate → `ROLLED_BACK`; if unhealthy,
restore `$BIN.cur.tmp`, restart, and emit `ROLLBACK_REVERTED` or
`ROLLBACK_FAILED`. The HTTP layer maps `ROLLBACK_OK` to 502 and
`ROLLBACK_FAILED`/`ROLLBACK_RESTORE_FAILED` to 500, translating markers through
`vpsUpgradeFailReason` and recording each outcome in `vps_update_log` and
`LastUpdateStatus`. `TestVpsUpgradeAndRollbackScripts` and
`TestVpsUpgradeFailReasons` pin these stages and markers.

The 99-side `vpsAutoUpdateLoop` (started in `main`, default enabled with a 6h
interval, `runVpsAutoUpdateSweep`) drives upgrades for VPS rows with
`AutoUpdate` and verified SSH, selecting `prerelease` or `stable` per host via
`shouldAutoUpdate` — it only upgrades when `latest > current` and never
auto-downgrades, and every upgrade goes through the same backup/health/rollback
script. Manual rollback and auto-restore both reuse the `.prev.gz` backup.

### VPS config and inbound changes

VPS `config.json` writes (`vpsConfigSyncScript` in `service/vps_client.go`,
`vpsInboundApplyScript` in `service/vps_inbound.go`) and initial masque
deployment (`service/vps.go`) follow the backup-and-gate pattern
with `cp -a "$CFG" "$CFG.bak-$(date +%Y%m%d-%H%M%S)"`: base64-decode into
`$CFG.tmp`, `sing-box check -c`, `mv -f "$TMP" "$CFG"`, `systemctl restart`,
then a 2s `systemctl is-active` check. On restart failure or `NOT_ACTIVE`, they
restore `$BAK`, restart, and emit `RESTART_FAILED_RESTORED` (or restore
silently on `RESTART_FAILED`); `CHECK_FAILED` leaves the remote config untouched.
`vpsInboundApplyScript` can also create `sing-box-proxy.service` and emits
`APPLY_OK` or `APPLY_STOPPED_OK`; path/unit arguments are whitelist-validated
and `shq()`-quoted.

### Stored artifacts and backup naming

| What | Where | Naming / rollback |
|---|---|---|
| Router config (apply) | router `/etc/sing-box/` | `config.json.bak-<ts>-before-apply`; restored automatically on failed health |
| Router config (no-restart write) | router `/etc/sing-box/` | `config.json.bak-<ts>-before-write` |
| Router config (manual / API service) | router `/etc/sing-box/` | `bak-<date>-before-bulk-remotes`, `-before-cors`, `-before-99origin`, `config.json.bak-<datetime>-before-easytier-origin`, `-before-api`; restore then `/etc/init.d/sing-box restart` |
| Router DNS takeover | router `/root`, path in `/root/.sbm-dhcp-backup` | `/root/dhcp.bak-<ts>`; `dnsReleaseScript` restores the whole file or sets `noresolv=0`, and `/router/dns/takeover` auto-calls release when its `nslookup` probe returns no answer (`DNS_TAKEOVER_NO_ANSWER`, 502) |
| Router Socat fix | router `/etc/config/` | `/etc/config/socat.bak-<date>-before-udpfix` |
| Router / VPS sing-box binary | router / VPS | `$BIN.prev.gz` (+ `$BIN.prev.ver` on VPS); gzip restore via `$BIN.rb` and restart |
| Console build | admin host | `edit.bak-<ts>` — whole directory, `cp -a` back, **no service restart**; timestamp is in the admin host's own timezone (EDT, 12h behind local) |
| Monaco assets | admin host | `vs.bak-<ts>` under `STATIC_DIR/monaco/`; restore and sync `VERSION` or the next deploy will skip re-upload |
| Go binary | admin host | `/usr/local/bin/vault-edit.bak-<ts>`; copy back + `systemctl restart vault-edit` |
| Login-gate rollback | admin host | `install -m 0755 /usr/local/bin/vault-edit.bak-login-<ts> /usr/local/bin/vault-edit && systemctl restart vault-edit` |
| Rule buckets | NAS | No server-side automatic snapshot; re-publish old content or restore a NAS backup / Git copy and re-publish |

### Rule buckets and the publish chain

Bucket `.json`/`.srs` files are runtime data on the NAS, not in the repository,
so there is no server-side automatic snapshot for rule rollback. `POST /publish`
accepts `X-Vault-Key` or a whitelisted same-origin `Origin`/`Referer`, validates
the bucket name and rule structure, checks share reachability (503 if down),
compiles `.srs` in a local temp directory with a 2-minute timeout, then writes
the `.json` + `.srs` pair via `WriteFile` (temp name + `rename` so routers never
pull a half-written file). A compile failure never writes to the share.
`scripts/publish.sh` validates JSON syntax and bucket name before posting.
Rollback = re-publish the old content via the console editor or
`VAULT_KEY=… scripts/publish.sh <bucket> <old.json>`, or restore the files on
the NAS; routers converge within ~60s with no restart.

## Runbook diagnostic order

1. **Confirm the service and storage first** — `GET /health` (`ok`, `dbOK`,
   `routersReady`, `shareReady`), then `GET /db/info` (recent `publish_log` and
   `apply_log` with `BACKUP=` paths), then `/share/health` (file vs public URL).
   `VAULT_KEY=… scripts/check.sh`
   covers the whole chain; add `LOGIN_PW=…` to verify the login gate's
   authenticated path.
2. **Separate login-gate 401 from publish 401 and backend 401** — the body
   distinguishes them: `未登录` (login gate), `bad key` (`/publish`), and a
   missing per-backend/global clash secret in the console's backend page
   (`keyFor` falls back to the global key). A broken `login.json` fails closed
   with a random password; fix the file and restart `vault-edit`.
3. **Check the public boundary and browser-only CORS** — public `/edit/` must
  404 while `/` and `.srs` buckets stay 200; router
  `access_control_allow_origin` must contain the **exact** `protocol://host:port`
  origin (never a CIDR). Server-side probes still return 200, so `Failed to
  fetch` / no ACAO only manifests in the browser; verify with `check.sh`'s
  OPTIONS preflight counts.
4. **Check deployed static assets** — `/edit/` white screen with `main-*.js` 404
  means a partial upload (Angular emits multiple content-hashed files; replace
  the whole directory; Go's `servePage` falls back to `index.html`). Monaco
  needs the full `min/vs` including `language/json/json.worker.js` under
  `<STATIC_DIR>/monaco/vs`; verify `/static/monaco/vs/loader.js` returns 200.
5. **Check rule convergence** — bucket content unchanged (hash-based pull, so
  `touch` ≠ change), inside the 60s window, NAS write failure, or NAS nginx's
  0–60s file-handle cache. Verify with `/db/info` `publish_log` (bytes+sha),
  `/share/health`, router log `updated rule-set <bucket>`, and zashboard's
  connection table showing `rule=rule_set=<bucket>`.
6. **Check the virtual LAN before concluding a router is unreachable** — peer
  table normal but ping failing points to a Socat `udp → tcp4` misconfiguration
  twisting UDP handshakes into TCP and forking 1000+ socat processes; fix
  `dest_proto='udp4'`, clear socat processes, restart socat, then `systemctl
  restart easytier` on the admin host. Treat admin-host-cannot-reach-router
  during such an outage as a virtual-LAN incident, not a topology fact.
7. **Check DNS and silent process death** — for poisoned LAN DNS, inspect
  `/router/dns/status`'s verdict (TUN-excluded dnsmasq resolver leaks upstream)
  and consider DNS takeover; for a silently dead sing-box, look for OOM kill
  plus an expired procd respawn window (`exit_code:137` via `ubus call service
  list`), capturing `logread -f` immediately because the main router's `logd`
  ring is only 64K (~20 seconds).
8. **Use the marker/HTTP status to pick the recovery** — 409 `STALE` means
  refresh and re-apply; 422 `CHECK_FAILED` means fix the candidate config
  (nothing was written); `ROLLBACK_OK` (502) means the auto-restore succeeded
  while the new config/binary was unhealthy; `ROLLBACK_FAILED` /
  `ROLLBACK_RESTORE_FAILED` (500) require immediate manual login to the router
  or VPS using the named backup (`.bak-<ts>-before-apply`, `.prev.gz`, or the
  deploy-time `edit.bak-<ts>` / `vault-edit.bak-<ts>`).

Focused tests that pin the health/rollback contract: `TestRemoteScripts` (apply
and restart markers plus the new-pid + `:9090` dual condition),
`TestWriteScriptKeySteps` (backup before install, no restart),
`TestProbeShareBadPublicBaseDoesNotPanic` and `TestKeepStoredPasswords`,
`TestLoadLogin_*` (fail-closed, no password in logs),
`TestVpsUpgradeAndRollbackScripts` and `TestVpsUpgradeFailReasons`,
`TestDnsScriptsContainKeySteps`, and `TestVpsInboundApplyScriptSecurityAndMarkers`.

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts behind the backups.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
- [Storage ShareFS](../concepts/storage-sharefs.md) — the storage backends behind `/share/health`.
- [Version Management](../concepts/version-management.md) — sing-box binary upgrade and rollback flows.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the authed write path.
