---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS interface behind every rule-bucket and subscription read/write — smb/sftp/local backends, atomic tmp+rename writes, lazy sessions with retry, SQLite-backed hot-swappable config, the separate read-only :9098 file port, and the sibling subscribe directory.
tags: [sharefs, smb, sftp, atomic-write, hot-swap, files-port, subscribe]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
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
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Rule Storage (ShareFS)

`ShareFS` (`service/share.go`) is the minimal file interface every
rule-bucket read/write in vault-edit goes through. All paths passed to
it are relative to the configured share subdirectory (or absolute for
SFTP/local, whose config already encodes the directory). Its methods:

- `ReadFile(name) ([]byte, os.FileInfo, error)` — content plus `FileInfo`,
  so HTTP handlers can emit `Last-Modified`;
- `WriteFile(name, data) error` — **must be atomic** (temp name then
  rename), so routers pulling every ~60 s never fetch a half-written
  `.srs`;
- `Stat`, `List`, `Remove` — per-file info, directory listing (used by
  the availability probes and `/rule-set/index`), deletion;
- `EnsureDir()` — make the backend directory exist if absent (used by
  the subscription backend before its first write);
- `Describe()` — human-readable backend description shown in startup
  logs, `GET /health`'s `share` field, and the health probes;
- `Close()` — release any pooled connection (used on hot-swap).

`List()` is the channel's liveness primitive: the `:9098` file port's
`/health` ok flag, the main `/health`'s `shareReady/shareFiles/shareError`
fields, `/share/health`'s file section, `/rule-set/index` (503 on
failure) and `POST /publish`'s availability gate all decide from one
`List()` call. `GET /share/health` and `POST /share/probe` additionally
`Stat` the sample document for size/mtime.

## Backends (chosen by config `mode`)

`shareFSFromConfig` builds one of three interchangeable backends; empty
or unknown mode falls through to SMB.

| Mode | Implementation | Notes |
|---|---|---|
| `smb` (default) | `cloudsoda/go-smb2`, direct NAS `:445` | pure Go, **no kernel cifs mount**; guest (`sec=none`) works with zero credentials, `SMB_USER/PASS/DOMAIN` optional |
| `sftp` | `pkg/sftp` + `x/crypto/ssh` | pure Go; for NAS hosts that only expose SSH; `SFTP_KEY` private key preferred, `SFTP_PASS` optional (error if neither), 10 s dial with `InsecureIgnoreHostKey` |
| `local` | local directory | plain `os.*`, equivalent to the legacy cifs-mount usage |

**Atomicity.** `localShare` and `smbShare` both write a `<name>.tmp-sbm`
file then rename it into place (removing the temp on rename failure).
`sftpShare` first tries `PosixRename` for an atomic overwrite and, if
the server rejects it, falls back to removing the target then renaming
— still avoiding half-written files, but with a slightly weaker
guarantee because a failed fallback rename leaves the old file deleted.
These writes are what `POST /publish` relies on when it emits a `.json`
+ `.srs` pair.

**SMB session resilience.** `smbShare` keeps one session in-process,
serializes every operation under a mutex (SMB sessions are not
concurrency-safe), and self-heals: each operation runs at most two
attempts with a fresh 15 s timeout; any connect/operation failure
drops the connection (`Umount` + `Logoff`) before retrying, so a NAS
reboot or network blip recovers on the next call. `sftpShare` mirrors
this ensure/drop/with skeleton with two attempts. Backends connect
lazily, and `smbShare.rel` cleans bucket names from an anchored root so
`../` cannot escape the configured `SMB_PATH`.

## Hot-swappable runtime config (`sharecfg.go`)

`ShareConfig` (mode, SMB/SFTP/Local params, `PublicBase`, `FilesListen`,
`Sample`) is persisted as the `shareConfig` key in the SQLite `kv` table
— see [SQLite Persistence](persistence-sqlite.md). When the key is
missing or unparseable, `defaultShareConfig()` rebuilds it from env
(`SHARE_MODE`, `SMB_*`, `SFTP_*`, `SHARE_LOCAL_DIR`, `PUBLIC_BASE`,
`FILES_LISTEN`, `HEALTH_SAMPLE`), so env-only legacy deployments keep
working. The legacy `/etc/vault-edit/share.json` (path overridable via
`SHARE_CONFIG`) is only a one-time migration source: it is imported on
first startup when the kv row is absent, and the DB is authoritative
afterwards.

`applyShareConfig` is the shared install point at startup and on save:
it normalizes and stores the config under `shareCfgMu`, builds the new
backend and atomically replaces the global `shareFS` reference under
`shareFSMu`, then closes the old backend and invalidates the cached
subscribe backend. Because backends connect lazily, no restart is
needed and in-flight operations finish on the old object.

Four storage endpoints live on `:9099`:

- `GET /share/config` — `publicMasked` output: passwords never echoed,
  only `passSet` booleans (plus `file: dbFile()`).
- `POST /share/config` — `routerAuth`; `keepStoredPasswords` makes a
  blank password keep the stored value; saves to SQLite, hot-swaps
  ShareFS, hot-restarts the file listener, and returns an immediate
  `List` probe (`fileOK`/`files`/`fileError`). `keepStoredPasswords` is
  shared with `/share/probe` so a masked round-trip cannot wipe NAS
  credentials.
- `POST /share/probe` — `routerAuth`; runs `probeShare` against a
  candidate config built by `shareFSFromConfig` **without persisting**
  (the gear dialog's "test" button).
- `POST /share/import` — `routerAuth`; copies `rsFileRe`-matching bucket
  files from the current share into `cfg.Local.Dir` as preparation for
  switching to local mode (502 on read failure, 500 on write failure,
  no partial rollback).

`GET /share/health` and `GET /share/config` have no handler-level auth
(read-only, secret-free) but sit behind `:9099`'s site-wide `loginGate`,
which admits a session cookie or a correct `X-Vault-Key` header. The
writes require `routerAuth`. `POST /share/config`, `/probe` and `/import`
reach that gate with an `X-Vault-Key` header from the console.

`probeShare` is shared by `GET /share/health` (current config) and
`POST /share/probe` (candidate): `Describe` as mode, `List` for file
count, `Stat` of the sample (default `rs-tg.srs`) for size/mtime, plus a
`GET {PUBLIC_BASE}/rule-set/<sample>` with a nanosecond cache-busting
parameter through a dedicated 8 s client, body capped at 1 MB; `ok`
requires both channels and status 200 with a non-empty body. It is
unrelated to router sing-box config; `scripts/check.sh` consumes
`/share/health`.

## The sibling subscribe directory

Subscription JSON files (`<name>.json`) are deliberately **not** stored
in the rule bucket directory — they would mix with the sources routers
pull. `subscribeShareConfig` derives the subscribe directory from the
current share config as a **sibling of the rule-set directory**, by
replacing the last path segment with `subscribe` (default via
`SUBSCRIBE_SUBDIR`):

- SMB `WebEdit/rule-set` → `WebEdit/subscribe`
- SFTP `/volume1/WebEdit/rule-set` → `/volume1/WebEdit/subscribe`
- local `/usr/local/share/vault-edit/rule-set` → `/usr/local/share/vault-edit/subscribe`

`SUBSCRIBE_STORE_PATH` overrides the directory wholesale. Connection
parameters are otherwise reused verbatim. `currentSubscribeFS()` caches
one backend keyed by a connection-parameter descriptor and calls
`EnsureDir()` on first use, so the directory is created automatically
if missing; `applyShareConfig` drops that cache on every hot-swap.
Subscribe names use their own whitelist and must not collide with
bucket names. The directory is **exposed read-only on the files port**
at `GET /subscribe/<name>.json` (see below), alongside an anonymous
read path on the main port.

## The port split ("files outward, console inward")

`:9099` (console + `/edit`, `/router/*`, `/publish`, all config APIs)
stays internal; `:9098` (`files_server.go`, address from
`FILES_LISTEN` / config `filesListen`) is a deliberately minimal
listener mounting only:

- `GET/HEAD /rule-set/<bucket>.{json,srs}` — `rsFileRe` whitelist,
  `Access-Control-Allow-Origin: *`, plain-text errors, no directory
  listing;
- `GET/HEAD /subscribe/<name>.json` — read-only subscriptions with the
  same name whitelist and open CORS;
- `GET /health` — `{ok: List() succeeded, role: files, files: n}`;
- everything else → 404, never `/edit`, `/router` or `/publish`.

Both ports serve bucket bytes through the same `writeRuleSetData`
helper (Content-Type by extension, `Cache-Control: no-store`,
`Last-Modified` from `ShareFS.ReadFile`'s `FileInfo`, explicit
`Content-Length`, HEAD support), so routers get byte-identical
responses from either surface. External reverse proxies expose only
:9098 while :9099 remains internal — never expose 9099. `filesSrv.apply`
hot-restarts the read-only listener on config save: unchanged address
with a live server is a no-op; otherwise the old listener is shut down
within 3 s and the new one bound; an empty address disables the port,
and a bind failure is only logged (the main service is unaffected).
It runs at startup with `cfg.FilesListen` and on every `POST
/share/config`.

## Defaults and operations

The container image ships `SHARE_MODE=local` with
`SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set` (the
`./data/rule-set` bind mount) and the SQLite DB under
`/var/lib/vault-edit` (see `.env.example` and `Dockerfile`); bare-metal
defaults are `SHARE_MODE=smb` against a placeholder NAS `SMB_ADDR`
(host `:445`), share `HddShare`, subpath `WebEdit/rule-set`. Either way
the mode is hot-switchable from the
console gear dialog after startup. `PUBLIC_BASE` defaults to a
placeholder public read prefix and is normalized to end in
`/rule-set/`. Readiness is visible at `GET /health` and
`GET /share/health`; a broken share makes `POST /publish` return 503
while existing router pulls continue until their next fetch fails.
See [Health Checks & Rollback](../operations/health-checks-and-rollback.md).

## Console wiring

`ShareHealthService` polls `GET /share/health` every 30 s as the
top-bar status-dot source (click re-probes immediately). The gear
dialog loads the masked config, probes candidates, imports to local,
and saves — all with an `X-Vault-Key` header — then triggers an
immediate re-probe when it closes with `changed=true`. Focused tests
pin the sibling-directory derivation and overrides (`TestSubscribeShareConfigSibling`,
`TestSubscribeShareConfigOverrides`, `TestSiblingPath`), the
`keepStoredPasswords` masked round-trip (`TestKeepStoredPasswords`),
and the legacy subscribe migration.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap sequence.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [SQLite Persistence](persistence-sqlite.md) — where the config lives.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is probed.
