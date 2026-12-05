---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction (share.go) — smb/sftp/local backends, the atomic tmp+rename write contract, session reuse and retry, hot-swappable runtime config (sharecfg.go) with its derived subscribe directory, and the separate read-only file port.
tags: [sharefs, smb, sftp, atomic-write, hot-swap, files-port, subscribe]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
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
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Rule Storage (ShareFS)

Everything the service reads or writes about rule buckets and
subscriptions goes through one Go interface. Storage is a
runtime-mutable document, not a build-time decision: the mode can be
switched from the console without restarting, and the read-only file
surface lives on its own port.

## Interface contract (`service/share.go`)

`ShareFS` is the minimal file interface the rest of the service codes
against; all paths are relative to the configured backend directory or
share subdirectory:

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

Three invariants are documented on the interface itself and enforced by
every implementation:

- `ReadFile` returns content **plus** `os.FileInfo`, which
  `writeRuleSetData` turns into the `Last-Modified` header. `Stat`
  failing is treated as an error so the caller retries.
- `WriteFile` **must be atomic** (write a temp name, then rename) so a
  router pulling every ~60 s never reads a half-written `.srs`.
- `List` returns all entries of the share subdirectory; `Describe`
  returns a human-readable backend description used in startup logs,
  `GET /health`'s `share` field, and health probes. `EnsureDir` is a
  no-op-if-exists call made before the first subscribe write.

`shareFSFromConfig` builds one of three interchangeable backends from
the config mode; an empty or unknown mode falls through to SMB:

| Mode | Implementation | Notes |
|---|---|---|
| `smb` (default) | `cloudsoda/go-smb2`, direct NAS `:445` | pure Go, **no kernel cifs mount**; guest (`sec=none`) works with zero credentials, `SMB_USER/PASS/DOMAIN` optional |
| `sftp` | `pkg/sftp` + `x/crypto/ssh` | pure Go; for NAS hosts that only expose SSH |
| `local` | `os.*` on a local directory | equivalent to the legacy cifs-mount usage |

### Session reuse, retry, and the write guarantees

`smbShare` and `sftpShare` share the same `ensure`/`drop`/`with`
skeleton: one connection is kept in-process, every operation is
serialized under a mutex (SMB sessions are not concurrency-safe), and
each operation runs **at most two attempts** with an independent
timeout per attempt (15 s for SMB, a 10 s dial for SFTP). Any ensure or
operation failure drops the connection (`Umount`+`Logoff` for SMB,
`Close` for SFTP) before retrying, so a NAS reboot or network blip
self-heals on the next call with no process restart.

All three `WriteFile` implementations are tmp+rename, but the strength
of the guarantee differs slightly:

- `localShare` and `smbShare` write `<name>.tmp-sbm` then rename over
  the target; a failed rename removes the temp file, leaving the old
  file intact.
- `sftpShare` first tries `PosixRename` (atomic overwrite); when the
  server lacks that extension it falls back to **remove-then-`Rename`**,
  because plain SFTP rename does not overwrite. That fallback still
  prevents half-written files but deletes the old target before the
  rename, a slightly weaker guarantee than SMB.

`smbShare.rel` also contains bucket names inside the share
subdirectory: backslashes become slashes and the name is cleaned from
an anchored root, so `../` traversal lands at most on the subdirectory
root and cannot escape the configured `SMB_PATH`.

## Config is a runtime-mutable document (`service/sharecfg.go`)

`ShareConfig` (mode, SMB/SFTP/Local params, `PublicBase`, `FilesListen`,
`Sample`) is persisted as the `shareConfig` key in the SQLite `kv`
table. `loadShareConfig` falls back to `defaultShareConfig()` — which
rebuilds the document from env (`SHARE_MODE`, `SMB_*`, `SFTP_*`,
`SHARE_LOCAL_DIR`, `PUBLIC_BASE`, `FILES_LISTEN`, `HEALTH_SAMPLE`) —
whenever the key is missing or unparseable, so env-only legacy
deployments keep working with no database row. The legacy
`/etc/vault-edit/share.json` (path overridable via `SHARE_CONFIG`) is
only a one-time migration source: `migrateFromFiles` imports it into
the `kv` table on first startup only when no `shareConfig` row exists,
leaving the old file in place; the database is authoritative after
that.

`applyShareConfig` is the single install point for both startup and
config save. It normalizes and stores the config under `shareCfgMu`,
constructs the new backend, and atomically swaps the global `shareFS`
reference under `shareFSMu`, closing the old object; it then drops the
cached subscribe backend so it is rebuilt lazily on next use. Because
every backend connects lazily, in-flight operations finish on the old
object and no restart is needed.

```mermaid
flowchart TD
    CFG["ShareConfig document"] --> LOAD["loadShareConfig - kv shareConfig or env defaults"]
    LOAD --> APPLY["applyShareConfig - normalize and store under shareCfgMu"]
    APPLY --> FS["shareFSFromConfig - build smb sftp or local backend"]
    FS --> SWAP["atomically swap global shareFS under shareFSMu and close old"]
    SWAP --> SUB["drop cached subscribeFS for lazy rebuild"]
    SWAP --> PORT["filesSrv.apply filesListen - hot restart read-only port"]
```

*How a stored config document becomes the live backend graph on
startup or on every `POST /share/config` save.*

### Endpoints on `:9099`

- `GET /share/config` — `publicMasked` output; passwords reduced to
  `passSet` booleans and never echoed. The handler adds no auth of its
  own, but sits behind `:9099`'s site-wide `loginGate`, which admits a
  session cookie or a correct `X-Vault-Key` header.
- `POST /share/config` (`routerAuth`) — applies `keepStoredPasswords`
  (blank password means keep the stored value), saves to SQLite,
  hot-swaps ShareFS, hot-restarts the file listener, and returns an
  immediate `List` probe as `fileOK`/`files`/`fileError`.
- `POST /share/probe` (`routerAuth`) — runs `probeShare` against a
  candidate config built by `shareFSFromConfig` without persisting
  (the console "test" button).
- `POST /share/import` (`routerAuth`) — copies `rsFileRe`-matching
  bucket files from the current share into `cfg.Local.Dir` as
  preparation for switching to local mode; 502 on read failure, 500 on
  write failure, no partial rollback (already-copied files stay).

`keepStoredPasswords` is the shared masking contract behind both the
save and the probe: an empty SMB/SFTP password means "reuse the stored
value", which is what lets a masked round-trip save avoid wiping NAS
credentials. `TestKeepStoredPasswords` pins both directions.

### The derived subscribe directory

Subscription files deliberately do **not** live in the rule-bucket
directory, so routers pulling `rule-set` never see them. Instead
`subscribeShareConfig` derives a **sibling** directory from the current
share config by replacing the last path segment with `subscribe`
(`SUBSCRIBE_SUBDIR`, default `subscribe`; `SUBSCRIBE_STORE_PATH`
overrides the whole path), reusing all connection parameters:

```
SMB   WebEdit/rule-set              -> WebEdit/subscribe
SFTP  /volume1/WebEdit/rule-set     -> /volume1/WebEdit/subscribe
local /usr/local/share/vault-edit/rule-set -> /usr/local/share/vault-edit/subscribe
```

`currentSubscribeFS` caches that derived backend and rebuilds it only
when the connection parameters change, calling `EnsureDir` on first use
so a missing NAS `subscribe` directory is created automatically.
`applyShareConfig` invalidates the cache whenever the share config is
replaced.

## Health and liveness (`service/share_health.go`)

`probeShare` is the single health function behind both `GET
/share/health` (current config) and `POST /share/probe` (candidate
config). It checks two channels and reports `ok` only when both pass:

1. **File channel** — `Describe` as the mode, `List` for the file
   count, `Stat` of the sample bucket (default `rs-tg.srs`) for size
   and mtime.
2. **Public read path** — `GET PUBLIC_BASE/<sample>` with a
   nanosecond cache-busting `probe` query parameter, through a
   dedicated 8 s client, body capped at 1 MB; `ok` requires status 200
   and a non-empty body.

This is unrelated to router sing-box configuration.
`ShareFS.List()` is the shared liveness primitive across the storage
surface: the `:9098` file port's `/health` `ok` flag, the main
`/health`'s `shareReady`/`shareFiles`/`shareError` fields,
`/share/health`'s file section, `GET /rule-set/index` (503 on
failure), and `POST /publish`'s availability gate all decide from a
single `List()` call. `POST /publish` fails closed on storage — after
validation but before compiling and writing it probes
`currentShareFS().List()` and returns **503 "share 不可用"** when the
share is unreachable, so a broken NAS never produces a half-published
bucket. `scripts/check.sh` consumes `/share/health` as its storage
assertion (401 unauthenticated, then the file/http structure and
`ok`).

## The port split (`service/files_server.go`)

`:9099` (console + API) stays internal; `:9098` is a second,
deliberately minimal listener mounted from `filesMux`:

- `GET|HEAD /rule-set/<bucket>.{json,srs}` — `rsFileRe` whitelist,
  `Access-Control-Allow-Origin: *`, plain-text errors.
- `GET|HEAD /subscribe/<name>.json` — validated subscribe name,
  anonymous read.
- `GET /health` — `ok` = `List` success plus file count.
- everything else — 404, so `/edit`, `/router/*`, and `/publish` are
  never reachable on the public port.

Both surfaces serve bucket bytes through the same `writeRuleSetData`
helper (Content-Type by extension, `Cache-Control: no-store`,
`Last-Modified` from the `FileInfo` `ReadFile` returns, explicit
`Content-Length`, HEAD support), so routers pull byte-identical
responses from either port.

`filesSrv.apply(addr)` hot-restarts this listener without restarting
the service: an unchanged address with a live server is a no-op;
otherwise the old listener is gracefully shut down within 3 s and the
new address bound; an empty `addr` disables the port; a bind failure
returns an error that callers only log, leaving the main service
unaffected. It runs at startup with `cfg.FilesListen` and on every
`POST /share/config` save.

## Console wiring

`ShareHealthService` polls `GET /share/health` every 30 s as the
top-bar status-dot source (clicking the dot re-probes immediately).
The gear dialog loads the masked config, probes candidates, imports to
local, and saves — all with an `X-Vault-Key` header — then triggers an
immediate re-probe when it closes with `changed=true`.

## Deployment defaults

The container image ships `SHARE_MODE=local` with
`SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set` (the
`./data/rule-set` bind mount) and the DB under the `/var/lib/vault-edit`
volume; bare-metal defaults are `SHARE_MODE=smb` against
`SMB_ADDR 192.168.31.8:445`, share `HddShare`, subpath
`WebEdit/rule-set`. Either way the mode is hot-switchable from the
console after startup.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap sequence.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [Rule-Set Bucket Model](rule-set-buckets.md) — what the files contain.
- [SQLite Persistence](persistence-sqlite.md) — where the config lives.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is probed.
