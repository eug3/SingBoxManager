---
type: operations
title: Health Checks & Rollback
description: The observability and recovery surface — the :9099 /health and /share/health payloads, the :9098 read-only files port, scripts/check.sh link assertions including the login gate, backup naming conventions, router/binary/bucket rollback procedures, and recurring failure modes.
tags: [health-checks, rollback, check-script, failure-modes, backups]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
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
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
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
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Health Checks & Rollback

Three distinct health surfaces exist, and confusing them is the root of most
misdiagnosis:

| Surface | Endpoint | Gate | What it proves |
|---|---|---|---|
| Main self-check | `GET /health` on the admin port :9099 | login-exempt | process is up and its dependencies (DB, share, files port, router credentials) are readable |
| Storage/public probe | `GET /share/health` on :9099 | behind the login gate (or `X-Vault-Key`) | the file channel to shared buckets and the public read URL both work |
| Read-only files port | `GET /health` on :9098 | none (separate server) | the outward-facing files listener can list the share |

`scripts/check.sh` is the link-by-link integration check; `deploy_service.sh`
and `deploy_console.sh` each end with a smaller post-deploy assertion block.
The Dockerfile also declares a container liveness probe against `/health`
(`HEALTHCHECK` every 30 s, 5 s timeout, 3 retries at `127.0.0.1:9099`).

## What `GET /health` reports

The main handler (`service/main.go`) always answers HTTP 200 with a single JSON
object built from *live* calls, not cached flags. The payload contains:

- `ok: true`, `lang: "go"`;
- `share` / `shareMode` — the current ShareFS description and mode;
- `page` / `static` — the `PAGE_DIR` / `STATIC_DIR` directories;
- `files` — the files-listener's current listen address (`filesSrv.current()`);
- `db`, `dbOK`, `dbError` — the SQLite path plus a real `dbHealthy()` result
  (`db()` open followed by `SELECT 1`);
- `routers`, `routersReady` — the legacy `routers.json` path plus whether
  `routersFromDB()` returned at least one credential (credentials now live in
  SQLite; the old file is only migration history);
- `shareReady`, `shareFiles`, `shareError` — a fresh `currentShareFS().List()`.

Because every value is computed per request, a degraded service still reports
the truth instead of exiting. Startup deliberately degrades: a missing
`VAULT_KEY` is the only fatal initialization condition; SQLite, storage-share,
and files-port failures only log warnings and the service keeps serving with
the problem visible in `/health`. `vault-edit.service` (`Restart=always`,
`RestartSec=3`) is the process-level backstop.

## What `GET /share/health` reports

`service/share_health.go` defines `probeShare(fs, publicBase, sample)`, shared
by two endpoints:

- `GET /share/health` — probes the *current* configuration; the handler also
  adds `mode` and `localDir`. The handler itself has no key check, but it sits
  behind the login gate, so browsers need a session and scripts need
  `X-Vault-Key`.
- `POST /share/probe` — probes a *candidate* configuration from the console
  gear's Test button; it never persists, and empty password fields inherit the
  stored values through `keepStoredPasswords`. It returns the same shape plus
  `mode`.

`ok` is the conjunction of two independent probes:

1. **File channel** — `ShareFS.List()` yields the bucket count, then
   `Stat(sample)` (default `rs-tg.srs`) yields size and RFC3339 mtime. Failure
   populates `error`; success populates `detail`, `files`, `sample`, `size`,
   `mtime`, and elapsed `ms`.
2. **Public URL** — `GET normalizePublicBase(publicBase) + sample` with a
   nanosecond `?probe=` cache-buster and `Cache-Control: no-cache`, an 8-second
   client (`healthClient`), and a 1 MB body cap. `ok` requires HTTP 200 and a
   non-empty body; `Last-Modified` is recorded as `mtime`. An invalid
   `publicBase` is reported as `error` rather than panicking — `publicBase` can
   be persisted through `/share/config`, so this path is explicitly tested.

The response also carries `public` (the normalized base) and `page`. It is
independent of router sing-box configuration. In the console,
`ShareHealthService.probe()` fetches `/share/health` every 30 s (skipped when
the document is hidden), and `App` exposes it as the top-bar status dot and its
hover detail.

## The read-only files port (:9098)

`service/files_server.go` runs a second, independent `http.Server` with a
deliberately minimal mux: `GET /health` (`ok`, `role: "files"`, `files` count),
`GET /rule-set/<bucket>.{json,srs}`, and `GET /subscribe/<name>.json`. Every
other path 404s — `/edit`, `/router/*`, and `/publish` cannot leak there. Both
file routes accept only GET/HEAD, validate names against a whitelist regex, set
CORS `*`, and use the same `writeRuleSetData` response builder as the main
service. The listen address comes from `filesListen` (default `FILES_LISTEN=:9098`)
and is hot-restarted when `/share/config` is saved; a bind failure is logged
but does not stop the main service. Only this port should ever be
reverse-proxied outward.

## The login gate, the subscription exception, and CORS

The main mux is wrapped as `subscribePublicGate(mux)`, which delegates to
`loginGate` (`service/login.go`). `loginGate` passes through `loginPublic`
paths (`/login`, `/logout`, `/health`, `/favicon.ico`) and any request carrying
a correct `X-Vault-Key`. Otherwise:

- page-like GET/HEAD requests (paths ending `/`, `.html`, `.js`, `.css`, or
  under `/static/`, plus anything with an `Accept: text/html` header) get a
  302 to `/login`;
- JSON/API requests get a 401 with body `未登录：请先在页面登录（一周内免登录）`.

`subscribePublicGate` opens exactly one additional hole: `GET`/`HEAD` on a
valid `/subscribe/<name>.json`, so phone/router sing-box clients can pull
subscriptions anonymously. `/subscribe/list`, `/subscribe/save`, and deletes
remain gated. A broken `login.json` (unreadable, bad JSON, or empty password)
is fail-closed — a random non-persisted password makes page login impossible,
but `/health` and `X-Vault-Key` script/publish paths keep working.

Distinct 401 bodies are a useful discriminator: the login gate returns
`未登录…`, `/publish` with a bad key returns `bad key`, and a browser-side
clash_api failure is a different layer entirely (see the failure table).
Clash API is reached directly from the browser, so every router's
`access_control_allow_origin` must list the **exact** page origin; CIDR ranges
are not accepted, and a server-side probe still returns 200 even when the
browser is blocked.

## `scripts/check.sh` — link-by-link assertions

`scripts/check.sh` takes no required arguments; `LOGIN_PW` enables the
post-login assertions and `VAULT_KEY` enables the router checks. Each printed
line carries its expectation, and a `FAIL` counter makes the script exit
non-zero if any assertion is wrong.

1. **Admin console, dual entry + login gate (always run).** Prints `/health`,
   then asserts: unauthenticated `/edit/` → 302 from both the LAN and the
   virtual-LAN entry origins; `/login` → 200 with `text/html`; an API call
   without a key → 401; `/publish` without a key → 401; unauthenticated Monaco
   loader (`/static/monaco/vs/loader.js`) → 302; unauthenticated
   `/share/health` → 401. The 302-vs-401 split is exactly the
   `loginWantsHTML` design.
2. **Post-login block (`LOGIN_PW` set).** Login POST → 302; logged-in `/edit/`,
   the hashed `main-*.js` asset scraped from the page, Monaco loader, and
   `/share/health` all → 200; the `/share/health` JSON is parsed into a
   file-channel line and a public-URL line, and exits 1 unless both `ok` flags
   are true; logout → 302 and post-logout `/edit/` → 302. The cookie jar is
   re-written with `-c` on logout — without it the next request still carries
   the old cookie and the logout assertion is a false negative.
3. **Public boundary.** Public `/edit/` must 404, public `/` must 200, and
   `rs-tg.srs`, `rs-media.srs`, `bard-domains.srs` must each return 200. This
   is the invariant that the console build was removed from the public share;
   only :9098 may be exposed outward.
4. **Routers' clash_api + CORS (`VAULT_KEY` set).** For each of the two routers,
   `/version` with a Bearer token must return 200, and OPTIONS preflights for
   the two exact page origins must each return at least one
   `access-control-allow-origin` header. The legacy `:888` origin is reported
   as informational only.

Note what the script does **not** cover: it does not fetch a public
`/subscribe/<name>.json`, and it does not call `/rule-set/geoip-refresh`. Those
are separate surfaces — subscription anonymous read is a gate exception you
verify directly, and GeoIP refresh republishes `rs-cn-ip` / `rs-hk-ip` through
the same fail-closed publish chain as ordinary buckets (no router config is
changed and the new buckets are not auto-referenced), so bucket rollback
applies to them identically.

## Post-deploy assertions in the deploy scripts

Both deploy scripts end with `curl` status checks; any mismatch sets `fail=1`
and exits non-zero even though the deploy itself completed:

- `deploy_service.sh`: `/health` 200, `/login` 200, unauthenticated `/edit/`
  302, `/edit/` 200 with key, Monaco loader 200 with key, sample bucket JSON
  200 with key, `/publish` no-key 401, then prints the `/health` body.
- `deploy_console.sh`: the same first four, then Monaco loader / sample JSON /
  hashed `main-*.js` asset 200 when `VAULT_KEY` is set (or an unauthenticated
  Monaco loader 302 when it is not).

## Router apply / restart / rollback

`/router/apply` is orchestrated entirely from the admin host over SSH; nothing
needs to be preinstalled on the router. `expectSha` is an optimistic lock: a
mismatch returns 409 `STALE`, and identical content returns `changed=false`
(`NO_CHANGE`, no restart). Otherwise the candidate is uploaded to `/tmp`,
checked with the router's own `sing-box check`, backed up, atomically replaced,
restarted, and health-checked. The remote health snippet requires a **new sing-box
pid AND port 9090 listening**, polled up to 60 seconds — a leftover socket from
the old process must not pass (`TestRemoteScripts` pins both conditions and every
script marker word).

```mermaid
flowchart TD
    A["POST /router/apply"] --> B{"expectSha matches current?"}
    B -->|no| C["409 STALE"]
    B -->|yes| D{"sha unchanged?"}
    D -->|yes| E["NO_CHANGE, no restart"]
    D -->|no| F["upload candidate to /tmp"]
    F --> G["remote sing-box check"]
    G -->|fail| H["422 CHECK_FAILED, nothing written"]
    G -->|pass| I["backup config.json.bak-ts-before-apply"]
    I -->|fail| J["exit 14 BACKUP_FAILED, live config untouched"]
    I -->|ok| K["atomic replace then restart"]
    K --> L{"health: new pid and port 9090 listening within 60s?"}
    L -->|yes| M["APPLIED, log apply_log"]
    L -->|no| N["restore backup, restart again"]
    N --> R{"health ok?"}
    R -->|yes| P["ROLLBACK_OK, mapped to 502"]
    R -->|no| Q["ROLLBACK_FAILED, mapped to 502"]
```

*The apply lifecycle: check and backup precede any write; an unhealthy restart
restores the just-taken backup and reports the rollback outcome honestly.*

`/router/restart` reuses the same health snippet without writing config:
success emits `RESTARTED` plus `downtime_s`; failure emits
`RESTART_UNHEALTHY` with exit code 17 and has **no** automatic rollback because
no config was changed. `/router/config/write` is a third channel: check →
backup (`-before-write`) → atomic replace, deliberately without restart or
health check for fields that only take effect on next start. Apply and restart
results are recorded in SQLite `apply_log` (including the `BACKUP=<path>` from
the script output), and `GET /db/info` exposes table row counts plus the five
most recent publishes.

A separate version-deploy channel (`version.go`) upgrades the router binary:
it verifies the new binary and runs `check -c` **before** replacing anything,
compresses the old binary to `sing-box.prev.gz`, atomically renames the new one
in, and restores from `.prev.gz` on an unhealthy restart — reporting
`ROLLBACK_RESTORE_FAILED` distinctly if the restore itself fails.

## Backup naming conventions

| What | Where | Naming |
|---|---|---|
| Router config (apply) | router `/etc/sing-box/` | `config.json.bak-<ts>-before-apply` |
| Router config (no-restart write) | router | `config.json.bak-<ts>-before-write` |
| Router config (API service enable) | router | `config.json.bak-<ts>-before-api` |
| Router config (manual) | router `/etc/sing-box/` | `bak-<date>-before-bulk-remotes`, `-before-cors`, `-before-99origin`, `config.json.bak-<datetime>-before-easytier-origin` |
| DHCP / DNS takeover | router `/root/` | `dhcp.bak-<ts>` plus marker `/root/.sbm-dhcp-backup`; restore from the file, not from guessed values |
| Socat UDP fix | router | `/etc/config/socat.bak-<date>-before-udpfix` |
| Console build | admin host | `edit.bak-<ts>` (timestamp in the **admin host's** timezone) |
| Monaco | admin host | `static/monaco/vs.bak-<ts>`; sync the `VERSION` file on rollback or the next deploy skips re-upload |
| Go binary | admin host | `vault-edit.bak-<ts>` per deploy; login-gate rollbacks use `vault-edit.bak-login-<ts>` |
| sing-box binary | router / VPS | `sing-box.prev.gz` (gzip; router overlay has ~145 MB free); VPS keeps `.prev.gz` next to the binary |
| Rule buckets | NAS | no automatic snapshot — re-publish old content or restore a NAS/Git copy |

## Recovery procedures

- **Router config:** `cp -p /etc/sing-box/config.json.bak-<ts>-before-* /etc/sing-box/config.json && /etc/init.d/sing-box restart` (prefer the cause-suffixed backup that matches the change).
- **Console page:** `cp -a /usr/local/share/vault-edit/edit.bak-<ts>/. /usr/local/share/vault-edit/edit/` — pure static files, no service restart. Keep the last three backups.
- **Go service:** `cp /usr/local/bin/vault-edit.bak-<ts> /usr/local/bin/vault-edit && systemctl restart vault-edit`.
- **sing-box binary:** `gzip -dc /opt/sing-box/sing-box.prev.gz > /opt/sing-box/sing-box.rb && chmod 755 … && mv … sing-box`, then restart; or redeploy an older cached version.
- **Rule buckets:** re-publish the old JSON through the console editor or
  `VAULT_KEY=… scripts/publish.sh <bucket> <old.json>`. `/publish` is fail-closed
  — it compiles `.srs` in a local temp directory and writes the `.json`/`.srs`
  pair to the share only on success, so a failed compile cannot leave a
  half-written bucket. Routers converge within ~60 s with no restart.
- **DNS takeover:** `/router/dns/release` restores the whole `dhcp.bak-<ts>`
  file; takeover itself auto-rolls back when the post-change `nslookup` probe
  returns no answer.

## Recurring failure modes

| Symptom | Cause & fix |
|---|---|
| Backend page 401 (no ACAO-free content) | the backend key is neither its own nor a usable global key — `keyFor` falls back to the global key when the per-backend key is empty; enter the clash_api secret in the backend config or the config tab's connection gate. Distinct from the login gate's `未登录` and `/publish`'s `bad key`. |
| `Failed to fetch` / no ACAO | a router's `access_control_allow_origin` lacks the **exact** page origin (protocol://host:port); CIDR ranges are rejected, server probes still return 200, and changing the page entry requires updating every router's whitelist. Verify with the check.sh preflight counts. |
| `/edit/` white screen, `main-*.js` 404 | Angular emits multiple content-hashed files; overwriting only `index.html` breaks the page. Replace the whole directory (`deploy_console.sh` backs up then clears and re-extracts); `servePage` falls back to `index.html` for unmatched paths, so the missing piece is the hashed asset on disk. |
| Monaco editor not rendering | `<STATIC_DIR>/monaco/vs` is missing or incomplete (needs `language/json/json.worker.js`, not just `editor.main.js`); `deploy_console.sh` lays down the full `min/vs` gated by `VERSION`. Verify the loader returns 200. |
| Login failure after a password change | `login.json` is unreadable / bad JSON / empty password → fail-closed; fix the file and `systemctl restart vault-edit`. `/health` and `X-Vault-Key` paths stay usable meanwhile. |
| Published rules not taking effect | bucket content unchanged (routers decide by hash, so `touch` alone is a no-op), the 60 s pull window has not elapsed, or the NAS write failed; NAS nginx also has a 0–60 s file-handle cache. Verify with `/db/info` publish bytes+sha, `/share/health`, router log `updated rule-set <bucket>`, and the zashboard `rule=rule_set=<bucket>` column. |
| Virtual-LAN peer table normal but ping fails | a Socat forward with `dest_proto=tcp4` on a UDP rule twists UDP handshakes into TCP and forks a child per inbound UDP packet (1000+ observed); set `dest_proto='udp4'`, clear socat processes, restart socat, then restart easytier on the admin host. Treat admin-host-cannot-reach-router during such an outage as a virtual-LAN incident, not a topology fact. |
| DNS suddenly poisoned on LAN devices | dnsmasq upstream leaks past TUN when its resolver IP is TUN-excluded; check the `/router/dns/status` verdict and consider takeover (upstream → `127.0.0.1#5335`). |
| sing-box silently dead | kernel OOM kill plus an expired procd respawn window (`exit_code:137`); `logread` is a 64K ring (~20 s) — capture with `logread -f` at incident time. |

## Focused verification

`TestRemoteScripts` pins the apply/restart markers and the dual health
condition; `TestKeepStoredPasswords` covers the blank-password inheritance
used by `/share/probe`; `TestProbeShareBadPublicBaseDoesNotPanic` covers the
invalid-public-base path. Run `cd service && go vet ./... && go test ./...`
before deploy; `scripts/check.sh` is the post-deploy integration gate.
See [Testing & Verification](../testing/verification.md) for the full suite.

## Related pages

- [Deployment & Release Units](deployment.md) — the scripts behind the backups.
- [Testing & Verification](../testing/verification.md) — the gates before you need rollback.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the gate chain and exact-origin rules.
- [Storage & ShareFS](../concepts/storage-sharefs.md) — the file channel `/share/health` probes.
- [GeoIP Bucket Refresh](../concepts/geoip-bucket-refresh.md) — the `rs-cn-ip` / `rs-hk-ip` publish path.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — the 60 s pull semantics.
- [Remote VPS Management](../concepts/remote-vps.md) — VPS-side `.prev.gz` backups and auto-rollback.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the health payloads.
