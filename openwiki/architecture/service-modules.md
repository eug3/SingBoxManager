---
type: architecture
title: Go Service (vault-edit) Module Map
description: Module map of the single-package Go service vault-edit — the authoritative HTTP route table with the implementing file per endpoint, the shared httpx.go handler conventions, env-driven configuration and whitelists in config.go, the main() startup order with its warn-not-exit degradation philosophy, and the separate read-only file listener on :9098.
tags: [vault-edit, go, architecture, http-routing, module-map, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Go Service (vault-edit) Module Map

`vault-edit` is the Go binary behind the admin host's two listeners. It is a
**single Go package** (`package main`, module `singboxmanager/vault-edit` in
`service/go.mod`): every endpoint implementation lives in the same package, and
`main.go`'s header comment is the maintained route table that names the file
implementing each endpoint. The service has three jobs — rule-bucket publishing
to the NAS, the internal admin console and its `/router/*` configuration
channel, and a deliberately separate read-only file port. The system-level
picture (topology, write channels, exposure rules) is in
[System Overview](overview.md); this page is the code-level map.

## Package layout

| File | Responsibility |
|---|---|
| `main.go` | entrypoint, startup order, route registrations, `GET /health`, `GET /db/info`, root redirect, fallback 404 |
| `config.go` | env-driven static configuration and all whitelists (bucket names, rule keys, page origins) |
| `httpx.go` | shared HTTP helpers every handler reuses: `writeJSON`, `fail`, `setCors`, `preflight`, `safeJoin`, `sha256Hex`, `errText`, `trunc` |
| `files.go` | `/edit/` SPA, `/static/` assets, read-only `GET /rule-set/<bucket>.{json,srs}`, `DELETE /rule-set/<bucket>.json` |
| `buckets.go` | `GET /rule-set/index`, `POST /rule-set/create`, `POST /rule-set/rename` |
| `files_server.go` | the separate read-only file listener (default `:9098`): only `/rule-set/*` and `/health` |
| `publish.go` | `POST /publish`: validate → compile `.srs` → write the pair to the share |
| `share.go` | `ShareFS` abstraction: pure-Go SMB2 (default), SFTP, and local-directory backends |
| `sharecfg.go` | runtime storage config (SQLite kv) + `GET/POST /share/config`, `POST /share/probe`, `POST /share/import`, hot swap |
| `share_health.go` | `GET /share/health`: file-channel + public-URL probe (console top-bar status dot) |
| `db.go` | SQLite (`modernc.org/sqlite`, no CGO): `kv` / `routers` / `publish_log` / `apply_log` + one-time JSON migration |
| `router_store.go` | router SSH credentials (SQLite `routers`) + `GET/POST/DELETE /router/credentials`, `ROUTER_HOSTS` whitelist |
| `router_ssh.go` | SSH channel (3-attempt backoff, dual buffering) + remote orchestration: read/check/apply/restart/health/rollback |
| `router_http.go` | `/router/*` auth (`VAULT_KEY` or clash secret) + config/restart/check/apply endpoints |
| `router_clients.go` | `GET /router/clients`: DHCP leases + ARP → IP→MAC/hostname roster |
| `router_apistatus.go` | `GET /router/apistatus`: sing-box gRPC API via the router's own `sing-box api` CLI over SSH |
| `public_rules.go` | `GET /public/rules/preview`, `POST /public/rules/apply`: rewrite remote rule-set URLs through the apply channel |
| `rules_summary.go` | `GET /router/rules`: structured rule_set/rules summary (pure `summarizeRules` + tests) |
| `service_test.go`, `equivalence_test.go`, `rules_summary_test.go` | pure-function unit tests (`go test ./...`) |

`share.go`, `db.go`, `router_ssh.go` and `rules_summary.go` hold no routes of
their own; they are the engines behind the endpoints listed above. Details on
their internals live in [Storage: ShareFS](../concepts/storage-sharefs.md),
[Persistence: SQLite](../concepts/persistence-sqlite.md) and
[Workflow: Router Config Apply](../workflows/router-config-apply.md).

## Route table (`:9099`)

The authoritative map, reproduced from `main.go`'s header comment
(`service/main.go:7-45`), which states the convention directly: implementations
are spread across the same package and each row names its file.

| Method | Endpoint | Purpose | Implementing file |
|---|---|---|---|
| GET | `/health` | health & config self-check (degradation report) | `main.go` |
| GET | `/` | 302 → `/edit/` | `main.go` |
| GET | `/edit/` | Angular console (SPA, fallback to `index.html`) | `files.go` |
| GET | `/static/` | Monaco and other local static assets | `files.go` |
| GET | `/rule-set/index` | bucket list (name + size/mtime) — public read | `buckets.go` |
| POST | `/rule-set/create` | create empty bucket (writes only `.json`) — key | `buckets.go` |
| POST | `/rule-set/rename` | rename bucket (moves `.json` + `.srs`) — key | `buckets.go` |
| GET | `/rule-set/<bucket>.{json,srs}` | read-only NAS bucket source (what routers pull) — public read | `files.go` |
| DELETE | `/rule-set/<bucket>.json` | delete bucket (`.json` + `.srs`) — key | `files.go` |
| GET | `/share/health` | file channel + public-URL probe — no auth, no secrets | `share_health.go` |
| GET/POST | `/share/config` | storage config read (masked) / write (hot-apply) | `sharecfg.go` |
| POST | `/share/probe` | try a candidate config without persisting | `sharecfg.go` |
| POST | `/share/import` | copy current share buckets to the local directory | `sharecfg.go` |
| GET | `/public/rules/preview` | preview remote rule-set URL rewrite | `public_rules.go` |
| POST | `/public/rules/apply` | write rewritten URLs via the apply channel | `public_rules.go` |
| GET | `/db/info` | SQLite table counts + 5 most recent publishes — open, read-only | `main.go` |
| POST | `/publish` | validate + compile + write bucket pair to NAS | `publish.go` |
| GET | `/router/config` | read the router's `config.json` (+ sha256) | `router_http.go` |
| GET | `/router/rules` | structural rule summary | `rules_summary.go` |
| GET | `/router/clients` | LAN client roster (IP→MAC) | `router_clients.go` |
| GET | `/router/apistatus` | sing-box API (gRPC) runtime status | `router_apistatus.go` |
| POST | `/router/check` | run `sing-box check` on the router | `router_http.go` |
| POST | `/router/apply` | backup → replace → restart → health → rollback | `router_http.go` |
| POST | `/router/restart` | restart sing-box only | `router_http.go` |
| GET/POST/DELETE | `/router/credentials` | router SSH credential management | `router_store.go` |

Two registration details the comment does not spell out: unknown paths hit a
catch-all 404 handler that also answers CORS preflight
(`service/main.go:149-152`), and `GET /router/apistatus` is registered in code
(`service/main.go:140`, implemented in `router_apistatus.go`) but is **not yet
listed in the header comment** — so `mux.HandleFunc` registrations remain the
behavioral ground truth when comment and code disagree. The maintenance
convention is that new endpoints are registered in `main()` **and** added to the
route-table comment, keeping the header authoritative (that is exactly what
`docs/architecture.md` documents: "main.go — entrypoint + route table + /health,
each endpoint's implementing file marked in the route-table comment").

## Conventions every handler reuses (`httpx.go`)

Every handler in the service follows the same skeleton, which is why
`httpx.go` is tiny but everywhere:

- **`preflight(w, r)` first.** Sets CORS headers via `setCors` —
  `Access-Control-Allow-Origin` only for origins in the `allowOrigins`
  whitelist, plus fixed `Access-Control-Allow-Headers: Content-Type,X-Vault-Key`
  and methods, and `Cache-Control: no-store` — and answers `OPTIONS` with 204,
  returning `true` so the handler can just return (`service/httpx.go:34-58`).
- **`writeJSON` / `fail` for every response.** Uniform JSON with an explicit
  `Content-Length` (so scripts can assert), errors always shaped
  `{"error": "..."}`; the console's `errMsg()` parses exactly that structure
  (`web/console/src/app/util.ts:55`).
- **`safeJoin(base, rel)` as the path-containment primitive.** It normalizes
  `rel` with `filepath.Clean("/"+rel)` (collapsing every `..` onto the root) and
  then prefix-checks, so `../` attacks can at worst land on `base` itself —
  the invariant is "result never escapes base", tested in `service_test.go`.
  Used by `servePage` and `serveStatic`.
- Small helpers with one job each: `sha256Hex` (optimistic locks / change
  detection), `errText` (nil-safe error text for `/health`), `trunc` (keep the
  tail of long compiler output — the last 400 bytes are the useful part).

A typical request therefore flows like this (shown for the heaviest endpoint,
`POST /router/apply`):

```mermaid
sequenceDiagram
    participant B as Browser or script
    participant H as handler in router_http.go
    participant AUTH as routerAuth and pickRouter
    participant SSH as router_ssh.go orchestration
    participant DB as db.go SQLite
    B->>H: POST /router/apply with host, config, expectSha
    H->>H: preflight sets CORS, answers OPTIONS
    H->>AUTH: pickRouter then routerAuth
    AUTH->>AUTH: VAULT_KEY or probe clash_api /version
    AUTH-->>H: 401 fail body on bad key
    H->>SSH: remoteApplyConfig with expectSha
    SSH->>SSH: check, backup, atomic replace, restart, health, rollback
    SSH-->>H: applyResult or STALE or check failure
    H->>DB: logApplyWrap leaves apply_log trail
    H-->>B: writeJSON 200 or fail 409 422 502
```

*Every endpoint composes the same primitives: preflight → (auth) → work →
writeJSON/fail.*

Two ordering conventions matter enough to be load-bearing:

- `/router/*` handlers call `pickRouter` **before** authenticating, because the
  "未配置路由凭据" 400 text is a trigger keyword of the console's connection
  gate (`service/router_http.go:13-14`, `service/router_store.go:101-122`).
- Bucket write endpoints share one auth helper, `bucketWriteAuth`
  (`service/buckets.go:61-66`): same-origin console requests pass, everyone
  else needs a valid key — the same standard as `/publish`.

## Configuration: `config.go` and friends

`config.go` is the single source of **static** env-driven configuration and of
**every whitelist** in the service (`service/config.go:12-41`):

- Core vars via the `env(key, def)` helper: `LISTEN` (default `:9099` — bind
  LAN only), `PAGE_DIR` (console build), `STATIC_DIR` (Monaco), `SINGBOX`
  (local `sing-box` used to compile `.srs`), and `VAULT_KEY` read with
  `os.Getenv` — **no default, intentionally**: an empty value is the one fatal
  startup condition. The legacy `SHARE_DIR` default (`/mnt/hdd/WebEdit/rule-set`)
  survives only in the startup log line (`service/main.go:157`).
- `allowOrigins` — the exact page origins the console may be served from
  (`http://192.168.31.99:9099` LAN and `http://10.1.1.99:9099` EasyTier),
  kept consistent with the routers' clash_api CORS whitelist; see
  [Auth, Secrets and CORS Model](../concepts/auth-and-cors.md).
- `bucketRe` = `^(rs-[a-z0-9-]+|bard-domains)$` and `rsFileRe` (the same name
  plus `.json`/`.srs`) — the bucket-name whitelist that stops arbitrary path
  writes to the NAS; enforced by `/publish`, create, rename, serve and delete.
- `ruleKeys` = `{domain, domain_suffix, domain_keyword, ip_cidr}` — `/publish`
  accepts **pure rule buckets only**; whole-`config.json` edits go through
  `/router/*` instead.

Storage settings are runtime-mutable rather than static, so their env defaults
live in `sharecfg.go`'s `defaultShareConfig()` (read through the same `env`
helper): `SHARE_MODE` (`smb` default, `sftp`, `local`), `SMB_ADDR` /
`SMB_SHARE` / `SMB_PATH` / `SMB_USER` / `SMB_PASS` / `SMB_DOMAIN`,
`SFTP_ADDR` / `SFTP_USER` / `SFTP_PASS` / `SFTP_KEY` / `SFTP_PATH`,
`SHARE_LOCAL_DIR`, `PUBLIC_BASE`, `FILES_LISTEN`, `HEALTH_SAMPLE`
(`service/sharecfg.go:80-106`). Precedence: a `shareConfig` row in the SQLite
`kv` table wins; with no row (or unparseable JSON) the env defaults apply, so
env-only deployments keep working. `POST /share/config` persists and then calls
`applyShareConfig`, which atomically swaps the global `ShareFS` — old backends
are lazily connected, so dropping the reference is enough; no restart.

The remaining env vars are read next to the feature that owns them:

| Variable | Default | Read in | Purpose |
|---|---|---|---|
| `LISTEN` | `:9099` | `config.go` | main listener (internal networks only) |
| `VAULT_KEY` | — (required) | `config.go` | publish key; also accepted by `/router/*` |
| `PAGE_DIR` / `STATIC_DIR` | `/usr/local/share/vault-edit/{edit,static}` | `config.go` | console SPA / Monaco assets |
| `SINGBOX` | `/usr/local/bin/sing-box` | `config.go` | compiles `.srs` for `/publish` |
| `SHARE_DIR` | `/mnt/hdd/WebEdit/rule-set` | `config.go` | legacy local dir (log line only) |
| `FILES_LISTEN` | `:9098` | `files_server.go` | read-only file port |
| `SHARE_MODE`, `SMB_*`, `SFTP_*`, `SHARE_LOCAL_DIR`, `PUBLIC_BASE`, `HEALTH_SAMPLE` | see `defaultShareConfig` | `sharecfg.go` | storage backend defaults (runtime-mutable) |
| `SHARE_CONFIG` | `/etc/vault-edit/share.json` | `sharecfg.go` | old config file — one-time migration source |
| `DB_FILE` | `/etc/vault-edit/sbm.db` | `db.go` | SQLite file |
| `ROUTERS_FILE` | `/etc/vault-edit/routers.json` | `router_store.go` | old credentials file — migration source + path echo |
| `ROUTER_HOSTS` | `192.168.31.32,172.16.8.1` | `router_store.go` | hosts allowed to hold SSH credentials |
| `ROUTER_CLASH_PORT` | `9090` | `router_http.go` | clash_api port used to validate keys |
| `ROUTER_CONFIG` / `ROUTER_SINGBOX` / `ROUTER_INIT` | `/etc/sing-box/config.json` / `/opt/sing-box/sing-box` / `/etc/init.d/sing-box` | `router_ssh.go` | paths on the routers |

## Startup order and the degradation philosophy

`main()` (`service/main.go:51-159`) runs a fixed sequence:

1. **Verify `VAULT_KEY`** — `log.Fatal` if unset. This is the *only* fatal
   startup error.
2. **Open SQLite** (`dbHealthy`) — create schema, run the one-time JSON
   migration. Failure logs a warning; the service continues.
3. **Install storage config** — `applyShareConfig(loadShareConfig())`: read the
   `kv` row or env defaults and hot-swap the `ShareFS`.
4. **Start the read-only file listener** — `filesSrv.apply(FilesListen)`.
   Bind failure logs a warning; the main port is unaffected.
5. **Pre-probe the bucket share** (`currentShareFS().List()`) — SMB's first
   connect is slow, so probe at startup without blocking; failure logs a
   warning and is later surfaced as 503 from `/publish`.
6. **Register the route table** on the `:9099` mux and `ListenAndServe`.

```mermaid
flowchart TD
    START["main()"] --> KEY{"VAULT_KEY set?"}
    KEY -->|"no"| FATAL["log.Fatal - service refuses to start"]
    KEY -->|"yes"| DB["dbHealthy: open SQLite, schema, one-time migration"]
    DB --> CFG["applyShareConfig loadShareConfig: kv row or env defaults"]
    CFG --> FILES["filesSrv.apply FilesListen default :9098"]
    FILES --> PROBE["currentShareFS List: pre-probe bucket share"]
    PROBE --> MUX["register route table on :9099 mux"]
    MUX --> SERVE["ListenAndServe LISTEN default :9099"]
    DB -.-> W1
    FILES -.-> W2
    PROBE -.-> W3
    W1["warn - health reports dbOK false"]
    W2["warn - main service unaffected"]
    W3["warn - publish returns 503"]
```

*Startup order in `main()`: one fatal check, then three warn-and-continue
initializations before the main listener binds.*

The philosophy behind steps 2–5 is explicit in the code comment: **warn, don't
exit** ("除 VAULT_KEY 缺失外，其余初始化失败都只告警不退出"). A degraded
service is still usable and — crucially — observable: `GET /health` reports
`dbOK`/`dbError`, `shareReady`/`shareError`, `routersReady`, the file-port
address and the share description, while `GET /share/health` runs the deeper
file-channel + public-URL probe (`service/main.go:80-90`,
`service/share_health.go:109-118`). The deployment and health scripts consume
exactly these surfaces: `deploy_service.sh` asserts `/health` → 200 and
keyless `/publish` → 401, and `scripts/check.sh` reads `/health` and
`/share/health` on every run. When the share is down, `/publish` probes
`ShareFS.List()` first and returns **503** rather than writing half a bucket
(`service/publish.go:127-185`).

## The two listeners: `:9099` vs `:9098`

`files_server.go` runs a **second, deliberately minimal** HTTP server on
`FILES_LISTEN` (default `:9098`) next to the main service. Its `filesMux`
mounts exactly three things — `GET /health` (ok + file count), and
`GET/HEAD /rule-set/<bucket>.{json,srs}` — and 404s everything else, so
`/edit`, `/router/*` and `/publish` can never leak on that port
(`service/files_server.go:64-83`). It has no auth surface and no directory
listing (names must match `rsFileRe`), answers read-only rule fetches with
`Access-Control-Allow-Origin: *`, and reports errors as plain text
(`service/files_server.go:43-62`). The rationale, from the file's own header:
files must be servable outward while the console and control endpoints must
not follow — so an external reverse proxy should expose **only** `:9098` and
never `:9099` (the exposure matrix is in [System Overview](overview.md)).

Both listeners share `writeRuleSetData` (`service/files.go:19-39`) so bucket
bytes, headers (`no-store`, `Last-Modified`, explicit `Content-Length`, HEAD
support) are identical on either port. The file listener is hot-restarted when
storage config is saved: `filesSrv.apply` is a no-op when the address is
unchanged, otherwise it gracefully shuts the old server (3 s) and rebinds; a
bind failure returns an error that callers only log
(`service/files_server.go:86-120`, `service/sharecfg.go:272-280`).

## Auth layering per endpoint group

| Endpoint group | Who gets in | Enforced in |
|---|---|---|
| `GET /rule-set/index`, `GET /rule-set/<bucket>`, `/share/health`, `/share/config` (GET), `/db/info` | public / same-origin; read-only and secret-free | handlers return masked or read-only data |
| `/publish` | console same-origin (Origin/Referer in `allowOrigins`) **or** `X-Vault-Key: <VAULT_KEY>` | `publish.go:103-146` |
| `/rule-set/create`, `/rename`, `DELETE /rule-set/<bucket>.json` | `bucketWriteAuth`: same standard as `/publish` | `buckets.go:61-66` |
| `/router/*`, `/share/config` (POST), `/share/probe`, `/share/import` | `routerAuth`: `VAULT_KEY` **or** a secret the target router's clash_api accepts — validated by `GET /version` with `Bearer` (5 s client, `ROUTER_CLASH_PORT`); host-agnostic endpoints accept a key any configured router endorses | `router_http.go:31-88` |
| `/public/rules/*` | `routerAuth(w, r, "")` | `public_rules.go` |

Clash secrets are deliberately **not** accepted on `/publish` — bucket edits
are about NAS files, not router APIs. Credentials themselves never sit in this
decision path: SSH passwords live only in the SQLite `routers` table, are
restricted to the `ROUTER_HOSTS` whitelist (so the service can't become an
arbitrary SSH jump host), and no endpoint ever echoes them back. The full
secret-layering story is in [Auth, Secrets and CORS Model](../concepts/auth-and-cors.md).

## What the bigger modules do (one paragraph each)

- **`publish.go`** — the zero-downtime write channel: validate the bucket name
  and the four-key rule schema (`parseRules`, also accepts content as a JSON
  string for CLI callers), compile `.srs` with the local `sing-box` in a temp
  dir (compile failure ⇒ nothing touches the NAS), then write
  `<bucket>.json` + `<bucket>.srs` as a pair through the atomic temp+rename
  `ShareFS` write, and leave a `publish_log` trail. Routers converge within
  ~60 s via their remote rule-set pull
  ([Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md)).
- **`router_http.go` + `router_ssh.go`** — the ~1–2 s write channel. The HTTP
  layer owns auth and error-code mapping (409 `STALE` on `expectSha` mismatch,
  422 on failed `sing-box check`, 502 for SSH/restart/rollback failures); the
  SSH layer uploads the candidate to `/tmp` and runs an inline script —
  check → backup (`config.json.bak-<ts>-before-apply`) → atomic replace →
  restart → health (which requires **both** a new sing-box pid **and** `:9090`
  listening) → automatic rollback — using only stock router binaries, so
  routers need no pre-installed scripts
  ([Workflow: Router Config Apply](../workflows/router-config-apply.md)).
- **`public_rules.go`** — rewrites `type=remote` `rule_set` URLs to a new
  public base (`normalizePublicBase` guarantees a trailing-slash path,
  defaulting bare hosts to `/rule-set/`), previews per-router change counts,
  and applies through the same `remoteApplyConfig` channel using the
  just-read sha as `expectSha`; one router failing doesn't block the others.
- **`db.go`** — lazily-opened singleton (`sync.Once`) SQLite with the pure-Go
  `modernc.org/sqlite` driver: four tables (`kv`, `routers`, `publish_log`,
  `apply_log`), WAL, single connection, file 0600. Legacy `share.json` /
  `routers.json` are imported once when the target table is empty;
  `logPublish`/`logApply` are best-effort and never block a publish or apply.
  [Persistence: SQLite](../concepts/persistence-sqlite.md) has the schema.
- **`share.go` / `sharecfg.go`** — `ShareFS` (read/stat/list/write/remove/
  describe) with three interchangeable backends; SMB and SFTP sessions are
  reused under a mutex and self-heal by dropping and retrying once; every
  write is temp-name + rename so a router never pulls a half-written bucket.
  [Storage: ShareFS](../concepts/storage-sharefs.md) has the backends.
- **`rules_summary.go` / `router_clients.go` / `router_apistatus.go`** — the
  read-only enrichments: a structural summary that marks remote rule sets
  `contentRestartFree` and every route rule `structural`; the DHCP+ARP client
  roster (`parseClients` is a pure function); and sing-box gRPC API status
  fetched by running five `sing-box api` subcommands in a single SSH session,
  degrading to `200` + `err` when the API service is off.

## Tests that matter

`go test ./...` covers the pure functions where mistakes would be expensive,
with no network:

- `service_test.go` — `parseRules` schema errors, `safeJoin` containment, the
  bucket/filename whitelists, `cleanLine`/`trunc` output shaping, and the
  `ROUTER_HOSTS` default plus the `pickRouter` "未配置路由凭据" gate keyword.
- `equivalence_test.go` — `parseClients` lease/ARP merge, `normalizePublicBase`,
  `rewriteRuleSetURLs` (including bad JSON), `keepStoredPasswords` masking, and
  the remote script markers — including the assertion that the apply script
  embeds the double health condition (`"$pid" != "$old"` **and** `:9090 `).
- `rules_summary_test.go` — counts and the restart-free/structural
  classification of `summarizeRules`.

## Deployment shape

`service/vault-edit.service` is the systemd unit: it injects
`/etc/vault-edit.env` via `EnvironmentFile`, starts
`/usr/local/bin/vault-edit`, and sets `Restart=always`.
`scripts/deploy_service.sh` cross-compiles
`linux/amd64` with `CGO_ENABLED=0` (possible because both the SQLite driver
and the SMB/SFTP stacks are pure Go), ships binary + unit + 0600 env file in
one scp, installs with a timestamped binary backup, restarts the unit, and
asserts the health matrix: `/health` 200, `/edit/` 200, Monaco loader 200,
bucket `.json` 200, keyless `/publish` 401. Console and homepage releases are
separate scripts and never restart this service (the release-unit table in
[System Overview](overview.md) maps all three).

## Related pages

- [System Overview](overview.md) — topology, write channels, exposure matrix
- [Angular Console Architecture](console-frontend.md) — the SPA served by `/edit/`
- [Auth, Secrets and CORS Model](../concepts/auth-and-cors.md) — the credential layers behind the auth table
- [Storage: ShareFS](../concepts/storage-sharefs.md) — the `smb`/`sftp`/`local` backends behind `currentShareFS()`
- [Persistence: SQLite](../concepts/persistence-sqlite.md) — the four tables owned by `db.go`
- [Workflow: Publish a Rule Bucket](../workflows/publish-rule-bucket.md) — end-to-end `/publish`
- [Workflow: Router Config Apply](../workflows/router-config-apply.md) — end-to-end `/router/apply`
