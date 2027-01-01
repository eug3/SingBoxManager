---
type: concept
title: Rule Storage (ShareFS)
description: The pluggable storage layer behind rule buckets and subscriptions — the ShareFS interface with smb/sftp/local backends, atomic temp+rename writes and session self-heal, the runtime-mutable ShareConfig in SQLite, mode-dependent rule-set and subscribe directory derivation, probeShare health reporting, and the separate read-only file port.
tags: [sharefs, smb, sftp, local-storage, atomic-write, hot-swap, files-port, subscribe-directory]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-5f5b95b3d6a215fa02ceb945
    resource: repo://.env.example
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
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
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
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Rule Storage (ShareFS)

Every rule-bucket read/write and every subscription-file write in vault-edit goes
through one small interface, `ShareFS` (`service/share.go`). Nothing above it
knows whether bytes land on a NAS over SMB2, over SFTP, or in a local directory:
the backend is built from a `ShareConfig` document that is persisted in SQLite
and can be hot-swapped from the console without restarting the service. Two
directories are derived from that one config — the rule-set (bucket) directory
and its *sibling* subscribe directory — and they are served over two separate
HTTP ports (`:9099` console/API, `:9098` read-only files).

## The ShareFS contract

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

All names are relative to the configured share subdirectory. The invariants that
callers depend on:

- `ReadFile` returns content **and** `os.FileInfo`, because the HTTP handlers
  emit `Last-Modified` from that `FileInfo` (see
  [Rule-Set Bucket Model](rule-set-buckets.md) for the endpoint set).
- `WriteFile` **must be atomic** — temp name `<target>.tmp-sbm`, then rename — so
  a router polling every ~60 s never pulls a half-written `.srs`.
- `List()` returns every entry of the directory; it doubles as the storage
  liveness check (see "Liveness: one `List()` call" below).
- `EnsureDir()` creates the backend directory (used for the subscribe directory
  before its first write; a no-op when it already exists).
- `Describe()` returns a human-readable backend string used in the startup log,
  `GET /health`'s `share` field, `GET /rule-set/index`'s `dir` field, and the
  `file.mode` of every health probe.
- `Close()` releases a reused session; `applyShareConfig` calls it on the
  replaced backend and `POST /share/probe` calls it on the throwaway candidate.

## Backends

`shareFSFromConfig` (`service/sharecfg.go`) builds exactly one of three
implementations from `ShareConfig.Mode`; an empty or unknown mode falls through
to SMB.

| Mode | Implementation | Notes |
|---|---|---|
| `smb` (default) | `smbShare` — `github.com/cloudsoda/go-smb2` | Pure-Go SMB2 client straight to the NAS on `:445`, **no kernel cifs mount**; guest (`sec=none`) works with zero credentials, `SMB_USER` / `SMB_PASS` / `SMB_DOMAIN` are optional |
| `sftp` | `sftpShare` — `github.com/pkg/sftp` + `golang.org/x/crypto/ssh` | For NAS hosts that only expose SSH; `SFTP_KEY` private key is preferred, `SFTP_PASS` is optional, neither configured is an error |
| `local` | `localShare` — plain `os.*` | Bytes live in a local directory (equivalent to the legacy cifs-mount usage) |

### Atomic writes in all three backends

| Backend | Temp+rename path | Failure semantics |
|---|---|---|
| `localShare` | `os.WriteFile(p+".tmp-sbm")` then `os.Rename` | Temp file removed if the rename fails |
| `smbShare` | `fs.WriteFile(p+".tmp-sbm")` then `fs.Rename` | Temp file removed if the rename fails |
| `sftpShare` | `c.Create(tmp)` → write → close → `c.PosixRename(tmp, p)` | If `PosixRename` is unsupported, it falls back to `Remove(p)` + `Rename(tmp, p)` — atomicity still prevents half-written files, but a failed fallback rename leaves the old target already deleted, a slightly weaker guarantee than SMB/local |

`smbShare.rel` additionally contains bucket names inside the share subdirectory:
backslashes are normalized to slashes and the name is cleaned from an anchored
root, so `../` traversal can land at most on the subdirectory root.

### Session reuse and self-heal

`smbShare` and `sftpShare` share the same skeleton: `ensure` (lazy dial, reuse if
already connected), `drop` (umount/logoff or close both client and SSH conn), and
`with` (hold a mutex, run at most **two attempts**, drop the connection on any
`ensure` or operation failure so the next attempt reconnects). SMB sessions are
not concurrency-safe, so every operation is serialized under `mu`.

- `smbShare.with` gives each attempt its own **15 s** context timeout; a failed
  `sess.Mount` logs the session off before returning, and `drop` calls `Umount` +
  `Logoff`.
- `sftpShare.ensure` dials with a **10 s** `ssh.ClientConfig.Timeout` and
  `ssh.InsecureIgnoreHostKey()` (the NAS host key is not pinned); a failed
  `sftp.NewClient` closes the SSH connection first.

Net effect: a NAS reboot or network blip recovers on the next call with no
process restart, and `/publish` fails closed with 503 while the share is
genuinely down (see [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md)).

## Runtime config: ShareConfig (sharecfg.go)

`ShareConfig` is the whole storage document edited in the console's gear dialog:

```go
type ShareConfig struct {
	Mode        string      `json:"mode"`        // smb | sftp | local
	SMB         SMBConfig   `json:"smb"`         // addr, share, path, user, pass, domain
	SFTP        SFTPConfig  `json:"sftp"`        // addr, user, pass, key, path
	Local       LocalConfig `json:"local"`       // dir
	PublicBase  string      `json:"publicBase"`  // public read-only entry point
	FilesListen string      `json:"filesListen"` // read-only file port; empty = disabled
	Sample      string      `json:"sample"`      // sample bucket used by health probes
}
```

- **Persistence.** Saved as JSON under the `shareConfig` key of the SQLite `kv`
  table (`service/db.go`). `loadShareConfig` reads it, and if the row is missing
  **or unparseable** falls back to `defaultShareConfig()`, which rebuilds the
  document from env (`SHARE_MODE`, `SMB_ADDR`/`SMB_SHARE`/`SMB_PATH`/`SMB_USER`/
  `SMB_PASS`/`SMB_DOMAIN`, `SFTP_ADDR`/`SFTP_USER`/`SFTP_PASS`/`SFTP_KEY`/
  `SFTP_PATH`, `SHARE_LOCAL_DIR` (falling back to `SHARE_DIR`), `PUBLIC_BASE`,
  `FILES_LISTEN`, `HEALTH_SAMPLE`). Env-only legacy deployments therefore keep
  working with no database row.
- **One-time migration.** The old `/etc/vault-edit/share.json` (path overridable
  via `SHARE_CONFIG`) is imported into the `kv` table by `migrateFromFiles` only
  when no `shareConfig` row exists; after that the database is authoritative.
- **Normalization.** `normalizeShareConfig` lowercases `Mode`, fills every blank
  field from the env defaults (so a half-filled form cannot silently point
  somewhere else), and runs `PublicBase` through `normalizePublicBase`.
- **Secrets.** `publicMasked` reduces both passwords to `passSet` booleans and is
  the only shape ever echoed. `keepStoredPasswords` is the matching write-side
  contract: a blank SMB/SFTP password means "reuse the stored value", shared by
  `POST /share/config` and `POST /share/probe`.

### Hot apply

`applyShareConfig` is the single install point for both startup
(`main.go` calls it with `loadShareConfig()`) and `POST /share/config`:

1. normalize and store the config under `shareCfgMu`;
2. build the new backend with `shareFSFromConfig` and swap the global `shareFS`
   reference under `shareFSMu`;
3. **close the replaced backend** (`oldFS.Close()`);
4. invalidate the cached subscribe backend (`subscribeFS = nil`, desc cleared)
   and close it too, so the next subscription access re-derives the directory
   from the new config.

No service restart is involved: because the backends connect lazily, the new
object is live immediately, in-flight operations finish on the old object, and
dropping it is an explicit `Close` rather than a leak.

```mermaid
sequenceDiagram
    participant Console as Console gear dialog
    participant Svc as vault-edit service
    participant DB as SQLite kv
    participant NewFS as New ShareFS backend
    participant Files as filesListener

    Console->>Svc: POST /share/config
    Svc->>Svc: normalizeShareConfig + keepStoredPasswords
    Svc->>DB: kvSet shareConfig
    Svc->>NewFS: shareFSFromConfig then swap global shareFS
    Svc->>NewFS: Close replaced backend
    Svc->>Files: apply filesListen
    Files-->>Svc: bound, or error logged only
    Svc->>NewFS: List probe
    Svc-->>Console: fileOK with files count, or fileError
```

*The `POST /share/config` hot-apply path: persist, swap and close, restart the
read-only listener, then return an immediate `List` probe result.*

## Mode-dependent directory derivation

Two directories come out of the same `ShareConfig`, and only the connection
parameters are shared — the paths differ per mode.

**Rule-set (bucket) directory** is the configured path itself:
`SMB.Path` (share-relative, e.g. `WebEdit/rule-set`), `SFTP.Path` (absolute, e.g.
`/volume1/WebEdit/rule-set`) or `Local.Dir` (e.g.
`/usr/local/share/vault-edit/rule-set`).

**Subscribe directory** is derived by `subscribeShareConfig`, which replaces the
**last path segment** of the rule-set path with the subscribe subdirectory name
(`siblingPath`), so subscriptions are siblings of the buckets rather than mixed
into them:

| Mode | Rule-set dir | Derived subscribe dir |
|---|---|---|
| `smb` | `WebEdit/rule-set` | `WebEdit/subscribe` |
| `sftp` | `/volume1/WebEdit/rule-set` | `/volume1/WebEdit/subscribe` |
| `local` | `/usr/local/share/vault-edit/rule-set` | `/usr/local/share/vault-edit/subscribe` |

Trailing slashes are trimmed before the split, and a path with no slash (e.g.
`rule-set`) yields just the subscribe name.

Environment variables that steer this:

| Variable | Effect |
|---|---|
| `SUBSCRIBE_BASE` | Public URL prefix for subscription files; normalized to end with `/`, empty falls back to the default `https://rules.example.com/subscribe/`. Kept separate from `PublicBase` (the bucket prefix) so the two URL families are never confused. |
| `SUBSCRIBE_SUBDIR` | Name of the sibling subdirectory (default `subscribe`); leading/trailing slashes are trimmed and an empty value falls back to `subscribe`. A nested value such as `cfg/subs` replaces the whole last segment (`WebEdit/rule-set` → `WebEdit/cfg/subs`). |
| `SUBSCRIBE_STORE_PATH` | Overrides derivation entirely: the whole subscribe path is taken verbatim — for `smb` it is the share-relative subdir (leading `/` trimmed), for `sftp` and `local` it is the absolute path. |

`currentSubscribeFS()` builds and caches the subscribe backend. It recomputes the
derived config on every call and compares a descriptor string
(`mode|localDir|sftpPath|smbAddr|smbShare|smbPath`); only when it changes does it
rebuild the backend, call `EnsureDir()` (so a NAS without a subscribe directory
gets one on first use), and close the previous one. `applyShareConfig` clears
this cache, so a storage rewire moves both directories in one step.

Because subscriptions used to live inside the bucket directory, `subscribe.go`
carries a one-time, idempotent `migrateLegacySubscriptions` that copies
subscribe-looking `.json` files from the bucket directory into the subscribe
directory (skipping existing names, buckets, and non-JSON files) before listing.

## HTTP surface on :9099

| Endpoint | Auth | Behaviour |
|---|---|---|
| `GET /share/health` | none at handler level, but inside `loginGate` | `probeShare` against the current config plus `mode` and `localDir` |
| `GET /share/config` | none at handler level, but inside `loginGate` | `publicMasked(currentShareCfg())` — passwords only as `passSet`, never echoed |
| `POST /share/config` | `routerAuth` | `keepStoredPasswords` → save to SQLite → `applyShareConfig` → `filesSrv.apply(filesListen)` (error only logged) → immediate `List` probe returned as `fileOK` / `files` / `fileError` |
| `POST /share/probe` | `routerAuth` | builds a candidate backend with `shareFSFromConfig` (after the same `keepStoredPasswords` merge), runs `probeShare`, closes it — **nothing is persisted** |
| `POST /share/import` | `routerAuth` | copies every `rsFileRe`-matching bucket file from the current share into `cfg.Local.Dir` (creating it first) as preparation for switching to `local`; directories and non-matching files count as `skipped`; read failures return 502, write failures 500, with **no partial rollback** — files already copied stay |

`GET /share/config` and `GET /share/health` are deliberately handler-open
(read-only, secret-free) so the top-bar dot and the gear dialog never 401 for a
logged-in page, but both still sit behind the site-wide `loginGate` on `:9099`:
an unauthenticated request gets 401 JSON (asserted by `scripts/check.sh`). The
`:9098` file port is entirely outside that gate. See
[Auth and CORS](auth-and-cors.md) for the gate itself.

## probeShare: the health contract

`probeShare(fs, publicBase, sample)` in `service/share_health.go` is shared by
`GET /share/health` (current config) and `POST /share/probe` (candidate config)
and returns `{ok, file, http, public, page}`:

- **file part** — `Describe()` as `mode`, `List()` for the file count, then
  `Stat(sample)` (default `rs-tg.srs`) for size and RFC3339 mtime. `file.ok` is
  true only when both `List` and `Stat` succeed; the `Stat` failure is reported as
  `读样本失败`.
- **http part** — `GET <normalizedPublicBase><sample>` with a nanosecond
  `?probe=` cache-buster and `Cache-Control: no-cache`, through a dedicated 8 s
  `healthClient`; `normalizePublicBase` guarantees a trailing slash and appends
  `/rule-set/` when only a host was configured, which is why the default
  `PUBLIC_BASE` ending in `/rule-set/` yields `<base>rule-set/<sample>`. The body is capped at 1 MB and `http.ok` requires status 200
  **and** a non-empty body. `Last-Modified` is echoed back as `http.mtime`. An
  unparseable `publicBase` (it is user-supplied and persisted) is reported as an
  error instead of panicking — pinned by
  `TestProbeShareBadPublicBaseDoesNotPanic`. An empty `publicBase` yields
  `公网地址未配置`.
- **overall** — `ok = file.ok && http.ok`. The probe is about the storage channel
  and the public read path only; it is unrelated to router sing-box
  configuration. `scripts/check.sh` (with a login session) consumes the same
  payload and fails the run unless both parts are `ok`.

## Liveness: one `List()` call

`List()` is the liveness primitive for the storage channel. Every surface that
needs "is storage up" calls it:

- `:9098` `GET /health` → `ok` plus `files` count (and `role: "files"`);
- `GET /health` on `:9099` → `shareReady` / `shareFiles` / `shareError`, alongside
  `share` (the `Describe()` string) and `shareMode`;
- the `file` part of `GET /share/health` / `POST /share/probe` (which additionally
  needs `Stat` of the sample to be `ok`);
- `GET /rule-set/index` → 503 `存储通道不可用` when `List` fails;
- `GET /subscribe/list` → 503 when the subscribe directory cannot be listed;
- `POST /publish` → 503 `share 不可用` before compiling or writing anything;
- `POST /share/config` → the immediate post-save probe returned as `fileOK` /
  `files` / `fileError`;
- the startup pre-probe in `main()`, which logs either
  `规则桶存储就绪：<Describe()>（N 个文件）` or a warning that `/publish` will
  return 503.

## The separate read-only file port

`service/files_server.go` runs a second, deliberately minimal listener
(`filesSrv`, default `:9098` from `FILES_LISTEN`, overridable per config via
`filesListen`). Its mux mounts only:

| Route | Behaviour |
|---|---|
| `GET/HEAD /rule-set/<bucket>.{json,srs}` | `rsFileRe` whitelist (`^(rs-[a-z0-9-]+|bard-domains)\.(json\|srs)$`), read through `currentShareFS()`, `Access-Control-Allow-Origin: *`, plain-text 404s, other methods 405 with `Allow: GET, HEAD` |
| `GET/HEAD /subscribe/<name>.json` | Name must be exactly a valid subscribe name plus `.json` (via `validSubscribeName`); read through `currentSubscribeFS()`; same open CORS and plain-text 404s |
| `GET /health` | `ok` = `List()` success plus `files` count, `role: "files"`, `error` on failure |
| everything else | plain-text 404 — never `/edit`, `/router/*` or `/publish` |

Both surfaces share `writeRuleSetData` (`service/files.go`), so bucket and
subscription bytes are identical on `:9098` and `:9099`: `Content-Type` by
extension, `Cache-Control: no-store`, `Last-Modified` from the `FileInfo`,
explicit `Content-Length`, `HEAD` support. This is the "files outward, console
inward" split: an external reverse proxy can expose only `:9098`, while `:9099`
with the console, `/router/*` and `/publish` stays internal (the compose file
publishes both ports but documents `:9099` as internal-only).

`filesSrv.apply(addr)` hot-restarts the listener without restarting the service:

- same address with a live server → no-op;
- otherwise the old server is `Shutdown` with a 3 s context, then the new address
  is bound;
- an empty `addr` disables the port (and logs it);
- a bind failure returns an error that callers (`main()`, `handleShareConfigSet`)
  only log — the main service keeps running, and `GET /health`'s `files` field
  reports the address that is actually bound (`filesListener.current()`).

It is invoked once at startup with `currentShareCfg().FilesListen` and again on
every `POST /share/config` save. The listener uses
`ReadHeaderTimeout: 10s`, `ReadTimeout: 30s`, `IdleTimeout: 120s`.

## Console wiring

`ShareHealthService` (`web/console/src/app/share-health.service.ts`) is the only
client of this surface:

- `start()` polls `GET /share/health` every 30 s (skipping while the document is
  hidden) and is called from `App`'s constructor; `probe()` is the manual
  re-probe behind clicking the top-bar status dot. The dot's text is derived from
  `file.mode`/`file.ok`/`file.files` and `http.status`.
- `configGet` / `configSave` / `probeWith` / `importToLocal` wrap the four
  `/share/*` endpoints and send the `X-Vault-Key` header (`vaultHeaders()`).
- The gear dialog (`share-config.ts`) loads the masked config, probes candidates,
  imports into the local directory and saves; when it closes with
  `changed=true`, `App.onShareCfgClosed` triggers an immediate `probe()`.

## Deployment defaults

- **Container image** (`Dockerfile`): `SHARE_MODE=local` with
  `SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set` (the compose bind mount
  `./data/rule-set`), `FILES_LISTEN=:9098`, `LISTEN=:9099`, SQLite at
  `/var/lib/vault-edit/sbm.db` on the `vault-data` volume. `docker-compose.yml`
  publishes `9099` and `9098` and mounts both volumes.
- **Bare metal / env-only** (`defaultShareConfig`): `SHARE_MODE=smb` against
  `SMB_ADDR` (a LAN NAS address, e.g. `nas.example.lan:445`), share `HddShare`,
  subpath `WebEdit/rule-set`, `SFTP_PATH=/volume1/WebEdit/rule-set`,
  `PUBLIC_BASE` ending in `/rule-set/` (e.g. `https://rules.example.com/rule-set/`),
  `HEALTH_SAMPLE=rs-tg.srs`.

Either way the mode is hot-switchable from the console after startup; the
sequence is documented in
[Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md).

## Failure modes to remember

- **Share down** → `/publish` 503, `/rule-set/index` 503, `shareReady=false`,
  `:9098/health` `ok=false`, status dot red; existing router pulls keep hitting
  the NAS until their own fetch fails.
- **Bad `filesListen`** → bind error logged, main service unaffected, `files`
  field in `/health` shows the old/empty address.
- **SFTP fallback rename failure** → target already removed; the bucket can be
  missing until the next successful write.
- **`POST /share/import` interruption** → 502/500 with files already copied left
  in place; rerun it (it overwrites by name) before switching to `local`.
- **Unparseable `shareConfig` row** → silently replaced by env defaults, which is
  the documented fallback but also means a corrupted row looks like "no config".

## Tests that pin this behaviour

- `service/sharecfg_test.go` — sibling derivation per mode (including trailing
  slashes), `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides, `siblingPath`
  edge cases (no slash, empty), and that the default subscribe prefix no longer
  points at `/rule-set/`.
- `service/equivalence_test.go` — `TestKeepStoredPasswords` (blank keeps the
  stored value, non-blank replaces it) and
  `TestProbeShareBadPublicBaseDoesNotPanic`.
- `scripts/check.sh` — asserts `/share/health` is 401 unauthenticated, 200 with a
  session, and that the JSON carries `file` and `http` with both `ok`.
- `service/subscribe_test.go` — subscription name validation (including bucket
  name collisions), config normalization, the public URL prefix, and list
  filtering against a `localShare` in a temp directory.

## Related pages

- [Rule-Set Bucket Model](rule-set-buckets.md) — what the `.json`/`.srs` pairs are.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap sequence and URL rewrite.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [SQLite Persistence](persistence-sqlite.md) — where `shareConfig` lives.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload.
- [Auth and CORS](auth-and-cors.md) — the `loginGate` around `/share/*`.
