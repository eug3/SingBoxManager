---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction behind rule buckets and subscriptions — smb/sftp/local backends with session reuse and atomic temp-name+rename writes, the SQLite-backed hot-swappable runtime config, the subscribe directory derived from the bucket path, the List() liveness probe, and the separate read-only :9098 file port.
tags: [sharefs, smb, sftp, atomic-write, hot-swap, files-port, subscribe-directory]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-b79fbbd921df689b4bbdc82f
    resource: repo://docker-compose.yml
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-115b2dad781e2a2c5b5a980d
    resource: repo://docs/architecture.md
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-42e7242eec3028093142a638
    resource: repo://service/buckets.go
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
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-46efbab75eb20bd10c40b603
    resource: repo://service/sharecfg_test.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Rule Storage (ShareFS)

Every rule-bucket read and write in vault-edit — bucket source `.json`, compiled
`.srs`, and subscription `<name>.json` — goes through one interface,
`ShareFS` (`service/share.go`). The interface exists so the service never needs
a kernel CIFS mount on the management host: the default backend is a pure-Go
SMB2 client talking straight to the NAS on `:445`, with SFTP and plain local
directory backends as alternatives. Which backend is active is runtime state
(`service/sharecfg.go`), persisted in SQLite and hot-swapped without restarting
the process.

## The ShareFS contract (service/share.go)

```go
type ShareFS interface {
	ReadFile(name string) (data []byte, info os.FileInfo, err error)
	WriteFile(name string, data []byte) error
	Stat(name string) (os.FileInfo, error)
	List() ([]os.FileInfo, error)
	Remove(name string) error
	EnsureDir() error
	Describe() string
	Close() error
}
```

Paths are always relative to the configured share subdirectory. Four invariants
carry the rest of the system:

- **`ReadFile` returns content *and* `os.FileInfo`** so HTTP handlers can emit
  `Last-Modified` alongside the body (`writeRuleSetData` in `service/files.go`,
  shared by both listeners).
- **`WriteFile` must be atomic** — write a sibling temp name (`<path>.tmp-sbm`)
  then rename — so a router pulling a rule-set never sees a half-written file.
  `POST /publish` writes `.json` and `.srs` as two independent atomic writes.
- **`List` returns every entry of the share subdirectory**; it is the liveness
  primitive for the whole storage channel (see below).
- **`Describe` returns a human-readable backend description** (`local:<dir>`,
  `smb://addr/share/subdir (user=…)`, `sftp://addr/dir (user=…)`) used in the
  startup log, in `GET /health`'s `share` field, and as the `mode` field of
  health probes.

`EnsureDir` creates the backend directory (used for the derived subscribe
directory before its first write; a no-op when it already exists) and `Close`
releases a reused session — both were added for the subscribe directory and for
closing superseded backends on a hot swap.

| Mode | Implementation | Transport | Notes |
|---|---|---|---|
| `smb` (default) | `smbShare` — `cloudsoda/go-smb2` | SMB2 direct to `host:445` | pure Go, **no kernel mount**; the NAS share is `sec=none`, so guest works with zero credentials and `SMB_USER/PASS/DOMAIN` are optional. `rel()` cleans `..` so a name can never escape the subdirectory. |
| `sftp` | `sftpShare` — `pkg/sftp` + `x/crypto/ssh` | SSH/SFTP | for a NAS that exposes SSH but not SMB; the configured path is an absolute directory on the NAS. |
| `local` | `localShare` | local directory | equivalent to the legacy cifs-mount deployment; also what the container image ships by default. |

**Session resilience.** `smbShare` and `sftpShare` share a skeleton: a mutex
(`mu`) serializes every operation because the underlying session is not
concurrency-safe, `ensure()` lazily dials on first use, `drop()` discards a
suspect connection, and `with(fn)` runs the operation up to **two** attempts,
dropping the session between them. A NAS reboot or network blip therefore
self-heals on the next call. Each SMB attempt gets its own 15s context timeout;
the SMB dialer logs off a session whose share mount failed. `sftpShare.ensure()`
prefers the `SFTP_KEY` private key, layers `SFTP_PASS` if present, errors out
when neither is configured, and dials with a 10s timeout and
`ssh.InsecureIgnoreHostKey()`.

**Atomicity differs subtly per backend.** `localShare` and `smbShare` write the
temp name and rename, removing the temp file if the rename fails.
`sftpShare` first tries `PosixRename` (true atomic overwrite); only when the
server rejects it does it fall back to `Remove(target)` followed by `Rename` —
on that fallback path a failed rename leaves the previous file already deleted.
So SFTP atomicity is strictly weaker than SMB/local on servers without POSIX
rename.

## Runtime storage config (service/sharecfg.go)

`ShareConfig` is the complete, runtime-editable document:

| Field | Meaning |
|---|---|
| `mode` | `smb` \| `sftp` \| `local` |
| `smb` | `addr`, `share`, `path`, `user`, `pass`, `domain` |
| `sftp` | `addr`, `user`, `pass`, `key` (private-key path), `path` |
| `local` | `dir` |
| `publicBase` | public read-only base URL, normalized to end in `/` (e.g. `https://rules.example.com/rule-set/`) |
| `filesListen` | listen address of the read-only file port, e.g. `:9098` |
| `sample` | sample bucket file used by the health probe (default `rs-tg.srs`) |

It is persisted as the single `shareConfig` row of the SQLite `kv` table
(`service/db.go`). Resolution order on startup is: kv row → legacy
`/etc/vault-edit/share.json` (path overridable via `SHARE_CONFIG`), imported
once by `migrateFromFiles` when the kv row is absent → `defaultShareConfig()`
built from environment variables. An unparseable row also falls back to the env
defaults, so env-only legacy deployments keep working with no database row.
`normalizeShareConfig` then fills every empty field from those defaults and
lowercases the mode, so a partially-filled console form cannot produce a
half-configured backend.

Two more helpers keep the shape sane across the API: `keepStoredPasswords`
treats a blank password in an incoming config as "keep the stored one" (the
console never receives passwords back, so it cannot echo them), and
`publicMasked` builds the `GET /share/config` payload with `passSet` booleans
in place of the SMB/SFTP passwords plus the resolved `file` (database path).

Environment defaults (used only when no kv row exists):

| Env | Default |
|---|---|
| `SHARE_MODE` | `smb` |
| `SMB_ADDR` / `SMB_SHARE` / `SMB_PATH` | `192.168.31.8:445` / `HddShare` / `WebEdit/rule-set` |
| `SMB_USER` / `SMB_PASS` / `SMB_DOMAIN` | empty (guest) |
| `SFTP_ADDR` / `SFTP_USER` / `SFTP_PASS` / `SFTP_KEY` | empty |
| `SFTP_PATH` | `/volume1/WebEdit/rule-set` |
| `SHARE_LOCAL_DIR` (falls back to `SHARE_DIR`) | `/usr/local/share/vault-edit/rule-set` |
| `PUBLIC_BASE` | `https://router.guaishoudejia.com/rule-set/` |
| `FILES_LISTEN` | `:9098` |
| `HEALTH_SAMPLE` | `rs-tg.srs` |

## Hot swap: `applyShareConfig`

`applyShareConfig` is the single install point, called once at startup with
`loadShareConfig()` and again by every successful `POST /share/config`. Under
`shareCfgMu` it stores the normalized config; it then builds the new backend via
`shareFSFromConfig`, swaps the global `shareFS` reference under `shareFSMu`,
closes the superseded backend (`Close()`), and drops the cached subscribe
backend so the next subscription operation rebuilds it from the new connection
parameters. Reads go through `currentShareCfg()` / `currentShareFS()` under
their own RWMutexes, so an in-flight request finishes against the object it
already grabbed while new requests see the new one — **no restart, ever**.

```mermaid
sequenceDiagram
    participant UI as Console
    participant API as POST /share/config
    participant CFG as sharecfg.go
    participant FS as ShareFS
    participant FSrv as filesSrv
    UI->>API: config with blank passwords
    API->>CFG: keepStoredPasswords and normalize
    API->>CFG: saveShareConfig to kv
    API->>CFG: applyShareConfig
    CFG->>FS: build new backend and swap reference
    CFG->>FS: Close old backend and reset subscribe cache
    API->>FSrv: apply filesListen
    API->>FS: List as immediate fileOK probe
    API-->>UI: fileOK files or fileError
```

*The save path: persist, swap the backend, hot-restart the file listener, then return an immediate `List()` probe.*

## The derived subscribe directory

Subscription files deliberately do not live among the rule buckets, so a
router's rule-set source is never mixed with client configs. The directory is
**derived** from the rule-set share path rather than configured separately:
`subscribeShareConfig` copies the active `ShareConfig` verbatim (same
connection parameters, same mode) and rewrites only the path, via `siblingPath`,
which replaces the last path segment with the subscribe directory name
(`SUBSCRIBE_SUBDIR`, default `subscribe`):

| Mode | Rule-set path | Derived subscribe path |
|---|---|---|
| `smb` | `WebEdit/rule-set` | `WebEdit/subscribe` |
| `sftp` | `/volume1/WebEdit/rule-set` | `/volume1/WebEdit/subscribe` |
| `local` | `/usr/local/share/vault-edit/rule-set` | `/usr/local/share/vault-edit/subscribe` |

`SUBSCRIBE_STORE_PATH` overrides the whole directory instead (interpreted per
mode: local dir, SFTP path, or share-relative SMB path). `currentSubscribeFS()`
builds a `ShareFS` from that derived config, caches it behind a descriptor string
of mode plus all path fields, rebuilds only when the descriptor changes, calls
`EnsureDir()` on creation so the NAS directory appears on first use, and closes
the previous instance. Because `applyShareConfig` clears that cache, switching
backends moves the subscribe directory along with the buckets.

Two consequences worth remembering: changing the *rule-set* path moves the
subscription files too (they are siblings, not independent), and legacy
subscriptions that still sit in the bucket directory are migrated lazily —
`ensureLegacySubscriptionsMigrated` runs before `GET /subscribe/list` and copies
files whose stem is a valid subscribe name and whose body parses as a sing-box
config (an `outbounds` array) into the derived directory, then deletes them from
the bucket directory, remembering success per config descriptor.

The public URL of a subscription is *not* `publicBase` — `subscribeBase()` reads
`SUBSCRIBE_BASE` (default `https://router.guaishoudejia.com/subscribe/`), so the
two public prefixes are configured independently.

## Liveness: one `List()` call decides

`ShareFS.List()` is the shared availability primitive; every consumer decides
purely from one call:

| Consumer | Behaviour |
|---|---|
| `GET /health` (main) | `shareReady` = List success, plus `shareFiles` count and `shareError` |
| `GET /health` (`:9098`) | `ok` = List success, plus `files` count and `error` |
| `GET /rule-set/index` | 503 `存储通道不可用` when List fails; also filters entries by `rsFileRe` |
| `POST /publish` | 503 gate before compiling and writing |
| `POST /share/config` | post-save List probe returned as `fileOK` / `files` / `fileError` |
| `POST /share/import` | 502 when the source share cannot be listed |
| startup (`main`) | warns (does not exit) and notes that publishes will 503 |

`GET /share/health` is the exception that layers more on top: `probeShare` calls
`List()` *and* `Stat(sample)` for the file half.

## Health probe: `probeShare`

`probeShare(fs, publicBase, sample)` is shared by `GET /share/health` (current
config) and `POST /share/probe` (candidate config, never persisted), which is
why both return the same `{ok, file, http, public, page}` shape.

- **file half** — `Describe()` as `mode`, `List()` for the file count, and
  `Stat(sample)` (default `rs-tg.srs`) for size and mtime; any error becomes
  `file.error` and `file.ok` stays false.
- **http half** — `GET <publicBase><sample>?probe=<unix-nanos>` with
  `Cache-Control: no-cache` through a dedicated 8s client (`healthClient`), body
  read through a 1MB `LimitReader`; `http.ok` requires status 200 *and* a
  non-empty body, and `Last-Modified` is echoed back. A malformed `publicBase`
  (it is user-editable and stored in SQLite) is reported as an error instead of
  panicking; an empty base yields `公网地址未配置`.

`ok` is true only when **both** halves pass. The probe is about the file channel
and the public read path only — it says nothing about router sing-box
configuration. `scripts/check.sh` parses this endpoint (behind a login session)
and fails the run when either half is red.

## Storage endpoints on the console port (:9099)

| Route | Auth | Behaviour |
|---|---|---|
| `GET /share/config` | none in the handler; behind the site-wide `loginGate` | `publicMasked` config — passwords reduced to `passSet` booleans, never echoed |
| `POST /share/config` | `routerAuth` | applies `keepStoredPasswords`, saves to SQLite, `applyShareConfig`, `filesSrv.apply(filesListen)`, then returns the immediate List probe (`fileOK`/`files`/`fileError`) plus the masked config and `mode` |
| `POST /share/probe` | `routerAuth` | builds a throwaway backend via `shareFSFromConfig`, `defer Close()`, runs `probeShare`, adds `mode`; nothing is saved |
| `POST /share/import` | `routerAuth` | copies every `rsFileRe`-matching file from the current share into `cfg.Local.Dir` (preparation for switching to `local`): 502 on read failure, 500 on write failure, **no partial rollback** — files already copied stay copied |
| `GET /share/health` | none in the handler; behind `loginGate` | `probeShare` on the live config plus `mode` and `localDir` |

The listener-restart failure is logged and ignored, so a bad `filesListen` never
takes the main service down.

## The read-only file port (`service/files_server.go`)

`:9098` is a second, deliberately minimal HTTP listener whose only job is to
serve files outward while the console stays inward. Its mux mounts:

- `GET`/`HEAD /rule-set/<bucket>.{json,srs}` — `rsFileRe` whitelist, read via
  `currentShareFS()`, `Access-Control-Allow-Origin: *`, response bytes built by
  the same `writeRuleSetData` as the main listener;
- `GET`/`HEAD /subscribe/<name>.json` — path must be exactly a valid subscribe
  name plus `.json` (`validSubscribeName`), read via `currentSubscribeFS()`,
  also CORS-open, because client devices fetch subscriptions anonymously;
- `GET /health` — `{ok: List() success, role: "files", files: n}`;
- everything else — plain-text 404, so `/edit`, `/router/*` and `/publish` are
  unreachable by construction.

Non-GET/HEAD on the two data routes returns 405 with an `Allow: GET, HEAD`
header, and all errors are plain-text `http.Error` rather than the console's JSON
envelope. There is no write path and no directory listing.

`filesSrv.apply(addr)` hot-restarts the listener without touching the process:
same address with a live server is a no-op, otherwise the old listener is shut
down with a 3s graceful timeout and the new address bound with
`ReadHeaderTimeout` 10s / `ReadTimeout` 30s / `IdleTimeout` 120s; a bind failure
returns an error that callers only log, and an empty address disables the port.
It is called at startup with `cfg.FilesListen` and again on every successful
`POST /share/config`. Note that `normalizeShareConfig` refills an empty
`filesListen` from `defaultFilesListen()` (`FILES_LISTEN`, default `:9098`), so a
blank value submitted from the console resets to the default port rather than
disabling the listener.

`current()` exposes the bound address, which `GET /health` reports as `files` —
that is how you confirm which port the read-only surface actually landed on.

**The port split.** The console/API listener (`LISTEN`, default `:9099`) carries
`/edit/`, `/router/*`, `/publish`, `/share/*` and is meant to stay internal; an
external reverse proxy should expose only `:9098` (and, for the NAS static site
path, the public rule/subscribe URLs). `docker-compose.yml` publishes both ports
for convenience but labels `:9099` as internal-only and `:9098` as the
reverse-proxyable rule source. The two listeners share no auth: `:9098` has none
by construction, `:9099` is wrapped in `loginGate`.

## Deployment defaults

| Context | Storage defaults |
|---|---|
| Container image | `SHARE_MODE=local`, `SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set` (the `./data/rule-set` bind mount), `FILES_LISTEN=:9098`, SQLite at `/var/lib/vault-edit/sbm.db` on the `vault-data` volume, `SHARE_CONFIG=/var/lib/vault-edit/share.json` |
| `.env.example` for compose | same local defaults, with the SMB and SFTP blocks present but commented out |
| Bare metal (`service/share.go` / `sharecfg.go` defaults) | `SHARE_MODE=smb` against `SMB_ADDR=192.168.31.8:445`, share `HddShare`, subpath `WebEdit/rule-set` |

Either way the mode is hot-switchable from the console after startup, and the
switch does not require a restart or a remount.

## Console wiring

`ShareHealthService` (`web/console/src/app/share-health.service.ts`) is the
client for all of it. `start()` polls `GET /share/health` every 30s (skipping
ticks while `document.hidden`) and feeds the top-bar status dot, whose text is
composed in `app.ts` as `存储 · <mode> ✓ n 文件 · HTTP <status>`; clicking the dot
re-probes immediately. The gear dialog (`share-config.ts`) loads the masked
config, probes candidates, imports to local, and saves — sending `X-Vault-Key`
via `vaultHeaders()` on every config call — and when it closes with
`changed=true`, `app.ts` triggers an immediate re-probe so the dot reflects the
new backend.

## Failure modes and change notes

- **`List()` is the only liveness signal** — a backend that can list but not
  read (or vice versa) shows green in `/health` while `probeShare` catches it.
- **SFTP fallback write** deletes before renaming when `PosixRename` is
  unsupported; prefer SMB or local if a lost-on-failure write matters.
- **`POST /share/import` is not transactional** — re-run it after fixing a
  mid-copy failure, since previously copied files are kept.
- **Subscribe directory follows the bucket path** — editing the SMB/SFTP/local
  path in the storage dialog relocates subscriptions; legacy files in the old
  bucket directory are migrated only when a valid sing-box config is recognised.
- **Blank passwords mean "keep"** on both save and probe, so switching backends
  never silently clears stored credentials.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap sequence end to end.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [Subscribe, Compose and Publish](../workflows/subscribe-compose-publish.md) — what gets written into the derived subscribe directory.
- [Shared Pools and Subscriptions](shared-pools-and-subscriptions.md) — subscription naming, URL prefix and lifecycle.
- [Rule-Set Bucket Model](rule-set-buckets.md) — the `rsFileRe` whitelist both listeners enforce.
- [SQLite Persistence](persistence-sqlite.md) — where `shareConfig` lives.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is probed and what `check.sh` asserts.
