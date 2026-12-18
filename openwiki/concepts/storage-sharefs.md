---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction (share.go) — smb/sftp/local backends, the tmp+rename atomic-write invariant, lazy session reuse and retry, runtime hot-swappable config (sharecfg.go), the subscribe sibling directory, and the separate read-only :9098 port serving /rule-set/, /subscribe/ and /health.
tags: [sharefs, smb, sftp, atomic-write, hot-swap, files-port, subscribe-dir]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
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
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-1dcfcc9f1217d7f3ce72c4b5
    resource: repo://web/console/src/app/backends.service.ts
  - id: openwiki-source-0d495793d27d341f2eed2ca7
    resource: repo://web/console/src/app/share-config.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Rule Storage (ShareFS)

`service/share.go` defines one small interface — `ShareFS` — and everything that
touches rule buckets (publish, rename, delete, list, search, dedup, GeoIP refresh,
the file port, health probes) goes through it. Nothing else in the service knows
whether the bytes live on a NAS over SMB2, over SFTP, or on the local disk.

## Interface contract

| Method | Contract |
|---|---|
| `ReadFile(name)` | returns content **and** `os.FileInfo`, so HTTP handlers can emit `Last-Modified` |
| `WriteFile(name, data)` | **must be atomic** — temp name then rename, so routers never pull a half-written `.srs` |
| `Stat(name)` | single-file info (size / mtime) used by the health sample check |
| `List()` | every entry of the share subdirectory — the liveness primitive and the file-count source |
| `Remove(name)` | deletes one file; a missing file returns the underlying error for the caller to collect |
| `EnsureDir()` | creates the backend directory before the first write (used by the subscribe sibling dir); no-op if present |
| `Describe()` | human-readable backend string (`smb://…`, `sftp://…`, `local:<dir>`) used in startup logs, `GET /health`'s `share` field and probe results |
| `Close()` | releases the reused session; called when a config swap retires a backend |

Paths are always relative to the configured subdirectory, and `smbShare.rel`
normalizes backslashes and cleans the name from an anchored root, so `../`
cannot escape the configured `SMB_PATH`.

## Backends

| Mode | Implementation | Notes |
|---|---|---|
| `smb` (code default) | `cloudsoda/go-smb2`, direct NAS :445 | pure Go, **no kernel cifs mount**; guest (`sec=none`) works with zero credentials, `SMB_USER/PASS/DOMAIN` optional |
| `sftp` | `pkg/sftp` + `x/crypto/ssh` | pure Go; for NAS hosts that only expose SSH (`SFTP_ADDR/USER/PASS/KEY/PATH`) |
| `local` | local directory | the container default; equivalent to the legacy mount usage |

`smbShare` and `sftpShare` share the same skeleton: one lazily established
session held in-process, every operation serialized under a mutex (SMB sessions
are not concurrency-safe), and `with(fn)` running **at most two attempts** — any
dial/mount or operation failure drops the connection (`Umount`+`Logoff`, or
closing the sftp client + SSH conn) and retries once, so a NAS reboot or idle
timeout self-heals on the next call without a process restart. Each SMB attempt
gets its own 15s dial/mount timeout; SFTP dials with a 10s timeout and
`ssh.InsecureIgnoreHostKey()`. SFTP auth prefers the `SFTP_KEY` private key, may
add `SFTP_PASS`, and errors out when neither is configured (no anonymous dial).
Mount/handshake failures close the already-established transport, so a failed
`ensure()` leaks nothing.

### Atomic writes

All three implementations use the same `<target>.tmp-sbm` temp name and rename
into place, cleaning up the temp file when the rename fails — local mode is no
longer a plain overwrite exception. `sftpShare` is the only backend that needs a
two-step strategy: it tries `PosixRename` first (true atomic overwrite) and only
if the server lacks the POSIX rename extension does it fall back to
remove-target + `Rename`, which briefly leaves the bucket missing when the second
step fails. SMB and local rename overwrite atomically.

## Hot-swappable runtime config (`sharecfg.go`)

`ShareConfig` (mode, SMB/SFTP/Local params, `PublicBase`, `FilesListen`,
`Sample`) is a runtime-mutable document persisted as the `shareConfig` key in the
SQLite `kv` table. `loadShareConfig()` falls back to `defaultShareConfig()` when
the row is missing **or** unparseable, so env-only legacy deployments keep
working without a database row: `SHARE_MODE`, `SMB_*`, `SFTP_*`,
`SHARE_LOCAL_DIR` (then `SHARE_DIR`), `PUBLIC_BASE`, `FILES_LISTEN`,
`HEALTH_SAMPLE`. The legacy `/etc/vault-edit/share.json` (`SHARE_CONFIG`) is only
a one-time migration source imported by `migrateFromFiles()` when no kv row
exists yet.

`applyShareConfig()` is the single install point used both at startup and on
every save: it normalizes and stores the config under `shareCfgMu`, builds the
new backend via `shareFSFromConfig()`, swaps the global `shareFS` reference under
`shareFSMu`, then **explicitly `Close()`s the retired backend** and drops the
cached subscribe backend so it is rebuilt from the new config on next use.
Because sessions are lazy, swapping is cheap and requires **no restart**;
in-flight operations simply finish on the object they already captured.

```mermaid
sequenceDiagram
    participant DLG as share-config dialog
    participant CFG as sharecfg handler
    participant KV as SQLite kv shareConfig
    participant FS as global shareFS
    participant LSN as filesListener on 9098

    DLG->>CFG: POST /share/config with X-Vault-Key
    CFG->>CFG: normalize plus keepStoredPasswords
    CFG->>KV: saveShareConfig
    CFG->>FS: applyShareConfig swaps backend and closes old
    CFG->>LSN: filesSrv.apply with filesListen
    CFG->>FS: List probe under the new backend
    CFG-->>DLG: saved config plus fileOK or fileError
```

### Storage endpoints on :9099

- `GET /share/config` — returns `publicMasked()`: passwords are reduced to
  `passSet` booleans and **never echoed** (the SFTP private-key *path* is shown,
  its contents are not); it also carries the active db file path. No
  handler-level auth, deliberately the same level as `/share/health` so the
  top-bar dot and gear never 401 — both still sit behind the site-wide
  `loginGate` (session cookie or a correct `X-Vault-Key`).
- `POST /share/config` (`routerAuth`) — `keepStoredPasswords` first (blank
  password = keep the stored value, which is what makes a masked round-trip save
  unable to wipe NAS credentials; `TestKeepStoredPasswords` pins both
  directions), then persist → hot-swap → hot-restart the file listener → return
  an immediate `List()` result as `fileOK`/`files`/`fileError`.
- `POST /share/probe` (`routerAuth`) — builds a candidate backend with
  `shareFSFromConfig()` and runs `probeShare()` against it **without persisting**,
  closing it afterwards; same payload shape as `/share/health` plus `mode`.
- `POST /share/import` (`routerAuth`) — copies files matching `rsFileRe` from the
  current share into `cfg.Local.Dir` as preparation for switching to local mode.
  Directories and non-bucket names are counted as `skipped`; a read failure
  returns 502 and a write failure 500 **with no partial rollback** (already
  copied files stay, re-running overwrites them).

## Health probing (`share_health.go`)

`probeShare(fs, publicBase, sample)` is the single function behind
`GET /share/health` (current config) and `POST /share/probe` (candidate config).
It checks two independent channels and returns `ok` only when **both** pass:

1. **File channel** — `Describe()` as `mode`, `List()` for the file count, and
   `Stat(sample)` (default `rs-tg.srs`, configurable via `HEALTH_SAMPLE` / the
   `sample` field) for size + mtime, with elapsed ms.
2. **Public read path** — `GET <PUBLIC_BASE><sample>` with a nanosecond
   `?probe=` cache buster through a dedicated 8s `healthClient` (separate from
   the clash probe client), body capped at 1 MB; `ok` requires status 200 **and**
   a non-empty body. An empty base reports "public address not configured";
   an `http.NewRequest` failure is recorded as an error instead of panicking
   (a regression pinned by `TestProbeShareBadPublicBaseDoesNotPanic`, since
   `publicBase` is attacker/operator-supplied through `/share/config`).

`List()` is also the whole system's storage liveness primitive: the :9098
`/health` `ok` flag, `GET /health`'s `shareReady`/`shareFiles`/`shareError`, the
file section of `/share/health`, the `fileOK` field of a config save,
`GET /rule-set/index` (503 on failure) and `POST /publish`'s availability gate
(503 before anything is compiled or written) all decide from one `List()` call.
The probe is unrelated to router sing-box configuration — `scripts/check.sh`
dumps its `file` + `http` parts as the "bucket channel" section.

## The two-port split

```mermaid
flowchart LR
    subgraph P98["9098 read-only file port"]
      RS["GET or HEAD /rule-set bucket"]
      SB["GET or HEAD /subscribe name json"]
      HL["GET /health"]
      NX["every other path 404"]
    end
    subgraph P99["9099 console and API"]
      PUB["publish, /rule-set writes, /router/*, /edit"]
      SHR["/share/health, /share/config, /share/probe, /share/import"]
    end
    NAS["ShareFS rule-bucket backend"]
    SUB["ShareFS subscribe sibling backend"]
    RS --> NAS
    HL --> NAS
    PUB --> NAS
    SHR --> NAS
    SB --> SUB
```

`files_server.go` runs a second, deliberately minimal listener (default `:9098`,
from `FILES_LISTEN` / the config's `filesListen`) mounting **only**
`GET/HEAD /rule-set/<bucket>.{json,srs}` (whitelisted by `rsFileRe`, CORS
`Access-Control-Allow-Origin: *`, errors as plain text with no internals),
`GET/HEAD /subscribe/<name>.json` (exact single-segment name validated by
`validSubscribeName`, read from the subscribe backend), and `GET /health`
(`ok` = `List()` success, with `role: "files"` and the file count) — every other
path 404s, so `/edit`, `/router/*` and `/publish` are unreachable there. This is
"files outward, console inward": a reverse proxy exposes only 9098 while 9099
stays internal. Both surfaces emit bucket bytes through the same
`writeRuleSetData` helper, so responses are byte-identical.

`filesSrv.apply(addr)` hot-restarts that listener without touching the main
service: an unchanged address with a live server is a no-op, otherwise the old
listener gets a 3s graceful `Shutdown` before the new address is bound; an empty
`addr` disables the port entirely; a bind failure returns an error that callers
only log, leaving the console running. It is invoked at startup with
`cfg.FilesListen` and again on every `POST /share/config`.

## Subscribe sibling directory

The same config also derives the **subscribe** backend: `subscribeShareConfig()`
replaces the last path segment with `subscribe` (`WebEdit/rule-set` →
`WebEdit/subscribe`, absolute SFTP and local dirs likewise), overridable by
`SUBSCRIBE_SUBDIR` (rename) or `SUBSCRIBE_STORE_PATH` (whole path).
`currentSubscribeFS()` caches the derived backend by a connection descriptor and
calls `EnsureDir()` on first use, so subscription files never mix with the rule
buckets the routers are pulling, and re-pointing the storage config retires both
backends together.

## Console wiring

`ShareHealthService` is the hot-config path: `App`'s constructor calls
`start()` (30s poll of `GET /share/health`, skipped while the tab is hidden), the
`health` signal drives the top-bar status dot text/tooltip, clicking the dot
re-probes immediately, and the gear dialog loads the masked config, probes
candidates, imports to local and saves — every config call carrying an
`X-Vault-Key` header from `BackendsService.vaultHeaders()` except the plain
`/share/health` poll. A save emits `changed: true`, and `App` re-probes as soon
as the dialog closes.

## Defaults by deployment

`.env.example` and the image default to container storage — `SHARE_MODE=local`
with `SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set` (bound to
`./data/rule-set`) and the database inside the `/var/lib/vault-edit` volume,
`LISTEN=:9099` + `FILES_LISTEN=:9098` exposed. The in-binary defaults are the
bare-metal NAS wiring — `SHARE_MODE=smb` against `SMB_ADDR=192.168.31.8:445`,
share `HddShare`, subpath `WebEdit/rule-set`, and
`PUBLIC_BASE=https://router.guaishoudejia.com/rule-set/`. Either way the mode,
paths, public base and file port are hot-switchable from the console after
startup, and startup only warns (never exits) when the share is unreachable —
the service runs degraded and `GET /health` plus `/share/health` advertise it.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap sequence.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [SQLite Persistence](persistence-sqlite.md) — where the config lives.
- [Rule-Set Bucket Model](rule-set-buckets.md) — what the buckets themselves are.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is probed.
