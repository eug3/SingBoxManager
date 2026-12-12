---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction and its smb/sftp/local backends — atomic temp+rename writes, lazy session reuse with retry, runtime-hot-swappable config persisted in SQLite, health probing, and the separate read-only file port.
tags: [sharefs, smb, sftp, atomic-write, hot-swap, files-port]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Rule Storage (ShareFS)

`ShareFS` (`service/share.go`) is the narrow file interface that sits behind every rule-bucket read and write in vault-edit. It lets the rest of the service ignore whether buckets live on a NAS over SMB2, on a NAS over SFTP, or in a plain local directory. The backend is chosen by runtime config (`mode`), can be hot-swapped from the console without a restart, and is exposed to routers through a deliberately minimal, read-only second HTTP port.

## Interface contract

The `ShareFS` interface is intentionally small (all paths are relative to the configured rule-set subdirectory):

- `ReadFile(name) (data, os.FileInfo, err)` — returns content plus file info so the HTTP layer can emit `Last-Modified`.
- `WriteFile(name, data) error` — **must be atomic** (write to a temp name, then `Rename`) so a router can never pull a half-written `.srs`.
- `Stat`, `List`, `Remove` — metadata, directory listing, deletion.
- `EnsureDir()` — create the backend directory on first use (used for the separate subscription directory); no-op if it exists.
- `Describe()` — a human-readable backend description used in startup logs, `GET /health`'s `share` field, and health probes.
- `Close()` — release the pooled connection/session.

`ReadFile` returning `os.FileInfo` is what lets both HTTP surfaces produce byte-identical responses via the shared `writeRuleSetData` helper (Content-Type by extension, `Cache-Control: no-store`, `Last-Modified` from the FileInfo's ModTime, explicit Content-Length, HEAD support).

## Backends selected by `shareFSFromConfig`

`shareFSFromConfig` (`service/sharecfg.go`) normalizes the config, then builds one of three interchangeable backends. Empty or unknown mode falls through to SMB, which is the default.

| Mode | Implementation | Transport and credentials |
|---|---|---|
| `smb` (default) | `cloudsoda/go-smb2` | Pure-Go SMB2 direct to the NAS on `:445`, **no kernel cifs mount**; guest (`sec=none`) works with zero credentials, `SMB_USER/PASS/DOMAIN` optional. |
| `sftp` | `pkg/sftp` + `x/crypto/ssh` | Pure Go, for NAS hosts that only expose SSH; private key (`SFTP_KEY`) preferred, password (`SFTP_PASS`) optional — error if neither is configured. |
| `local` | `localShare` | Plain `os.*` on a local directory, equivalent to the legacy cifs-mount usage. |

### Atomic writes are universal

All three backends implement `WriteFile` as a write to `<name>.tmp-sbm` followed by a rename to `<name>`, cleaning up the temp file on failure. `sftpShare` first tries `PosixRename` (atomic overwrite) and, on servers that lack it, falls back to removing the existing target before `Rename` — a slightly weaker guarantee (a failed rename can leave the old file deleted) but still preventing a half-written file from being served. This atomicity is what `POST /publish`, bucket create/rename, and subscription saves rely on.

### Session resilience (smb and sftp)

`smbShare` keeps one SMB session in-process and serializes every operation under a mutex (SMB sessions are not concurrency-safe). Each operation runs at most two attempts, each with its own 15s timeout; any dial/ensure or operation failure drops the connection (`Umount` + `Logoff`) before retrying, so NAS reboots and network blips self-heal on the next call. `sftpShare` mirrors this ensure/drop/with skeleton with a 10s dial timeout and `InsecureIgnoreHostKey`; its two attempts are mutex-serialized too. Connections are established lazily on first operation, not at construction. `Close` actively drops the pooled connection.

`smbShare.rel` contains bucket names inside `SMB_PATH`: backslashes are normalized to slashes and the name is cleaned from an anchored root, so `../` traversal lands at most on the subdirectory root and cannot escape the configured path. `sftpShare.rel` and `localShare.path` join the name onto the configured directory with `path.Join`.

```mermaid
flowchart TD
    A["WriteFile name data"] --> B["write name.tmp-sbm"]
    B --> C{"backend"}
    C -->|local or smb| D["Rename tmp to name"]
    C -->|sftp| E{"PosixRename supported"}
    E -->|yes| F["PosixRename tmp to name"]
    E -->|no| G["Remove target then Rename"]
    D --> H["atomic replace, routers never see a partial file"]
    F --> H
    G --> H
```
Atomic write path shared by all three backends; SFTP has a weaker rename fallback.

## Runtime configuration and hot-swap

`ShareConfig` (`service/sharecfg.go`) is the full editable shape: `mode`, SMB/SFTP/Local parameter groups, `PublicBase`, `FilesListen`, and `Sample`. It is persisted as the `shareConfig` key in the SQLite `kv` table. `loadShareConfig` reads that row; if it is missing or unparseable, `defaultShareConfig()` rebuilds it from env (`SHARE_MODE`, `SMB_*`, `SFTP_*`, `SHARE_LOCAL_DIR`/`SHARE_DIR`, `PUBLIC_BASE`, `FILES_LISTEN`, `HEALTH_SAMPLE`), so env-only legacy deployments keep working without a database row. The legacy `/etc/vault-edit/share.json` (path overridable via `SHARE_CONFIG`) is only a one-time migration source: `migrateFromFiles` imports it on first startup when the kv table has no `shareConfig` row, and the database is authoritative afterwards.

`normalizeShareConfig` fills default values and normalizes `PublicBase`, so a partially filled console form cannot break behavior. `applyShareConfig` is the shared install point for both startup and config save: it normalizes and stores the config under `shareCfgMu`, constructs the new backend, and atomically replaces the global `shareFS` reference under `shareFSMu`. Because all three backends connect lazily, swapping references needs no connection setup on save; the old backend (and the cached subscription backend) is explicitly `Close()`d after replacement. In-flight HTTP operations that already captured the old reference finish on it; subsequent operations use the new one.

```mermaid
sequenceDiagram
    participant UI as Console gear dialog
    participant API as POST /share/config
    participant DB as SQLite kv
    participant SW as applyShareConfig
    participant FILE as filesSrv.apply
    UI->>API: config payload, X-Vault-Key
    API->>DB: saveShareConfig shareConfig
    API->>SW: normalize store swap global shareFS close old
    API->>FILE: hot-restart read-only listener if addr changed
    API->>API: List probe as fileOK files fileError
    API-->>UI: saved config masked plus probe
```
Save path: persist, hot-swap the backend, hot-restart the file listener, and return an immediate probe.

### Storage endpoints on the internal port

Four endpoints live on `:9099` (`service/sharecfg.go`):

- `GET /share/config` — returns `publicMasked` output: passwords are replaced with `passSet` booleans and never echoed. Handler-level open (read-only, secret-free) but behind the site-wide `loginGate`.
- `POST /share/config` (`routerAuth`) — `keepStoredPasswords` treats a blank password field as "keep the stored value" (so a masked round-trip cannot wipe credentials), saves to SQLite, hot-swaps `ShareFS`, hot-restarts the file listener, and returns an immediate `List` probe as `fileOK`/`files`/`fileError`.
- `POST /share/probe` (`routerAuth`) — builds a candidate backend with `shareFSFromConfig` and runs `probeShare` against it **without persisting** (the console "Test" button).
- `POST /share/import` (`routerAuth`) — copies `rsFileRe`-matching bucket files from the current share into `Local.Dir` as preparation for switching to local mode (502 on read failure, 500 on write failure, no partial rollback).

`keepStoredPasswords` is the shared masking contract for both save and probe (`TestKeepStoredPasswords` pins both directions).

## Health probing

`probeShare` (`service/share_health.go`) is the shared health function behind both `GET /share/health` (current config) and `POST /share/probe` (candidate config). It checks two independent channels and reports `ok` only when both pass:

1. **File channel** — `Describe()` as `mode`, `List()` for the file count, and `Stat()` of the sample bucket (default `rs-tg.srs`) for size and mtime.
2. **Public read path** — a `GET` of `${PUBLIC_BASE}/rule-set/<sample>` with a nanosecond cache-busting `?probe=` parameter through a dedicated 8s client (`healthClient`), body capped at 1MB; `ok` requires status 200 and a non-empty body. An invalid `PUBLIC_BASE` is reported as an error rather than panicking.

This is unrelated to router sing-box configuration; `scripts/check.sh` consumes `/share/health` to assert both the file channel and the public URL during deployment checks.

Separately, `ShareFS.List()` is the single liveness primitive for the storage channel: the `:9098` file port's `/health` `ok` flag, the main `GET /health` `shareReady`/`shareFiles`/`shareError` fields, `GET /rule-set/index` (503 on failure), and `POST /publish`'s availability gate (503 `share 不可用` before compiling/writing) all decide from one `List()` call. `POST /publish` fails closed so a broken share never produces a half-published or wrong bucket.

`GET /share/health` and `GET /share/config` have no handler-level auth (read-only and secret-free, deliberately at the same level so the top-bar dot and gear never 401), but both sit behind `:9099`'s site-wide `loginGate`, which admits requests with a session cookie or a correct `X-Vault-Key` header. The `:9098` file port is entirely outside that gate.

## The port split — files outward, console inward

`files_server.go` runs a second, deliberately minimal HTTP listener (default `:9098`, from `FILES_LISTEN` env or config `filesListen`). It mounts only:

- `GET /rule-set/<bucket>.{json,srs}` — read-only bucket bytes, `rsFileRe` whitelist, `Access-Control-Allow-Origin: *`, plain-text errors.
- `GET /subscribe/<name>.json` — read-only subscription files via the same `validSubscribeName` check, also CORS-open.
- `GET /health` — `ok = List()` success, plus a file count and `role: files`.
- Everything else → 404, so `/edit`, `/router/*`, and `/publish` are never exposed here.

Both ports serve bucket bytes through the same `writeRuleSetData` helper, so routers get byte-identical responses from either surface. External reverse proxies expose only `:9098`, while `:9099` (console + API) stays internal — never expose 9099.

`filesSrv.apply(addr)` hot-restarts this listener without restarting the service: an unchanged address with a live server is a no-op; otherwise the old listener is gracefully shut down within 3s and the new address bound. An empty `addr` disables the port, and a bind failure returns an error that callers only log, leaving the main service unaffected. It is invoked at startup with `cfg.FilesListen` and on every `POST /share/config` save. Startup order in `main()` is: validate `VAULT_KEY` → open SQLite → `applyShareConfig(loadShareConfig())` → `filesSrv.apply(...)` → a one-time `List()` probe → mount the main mux. Initialization failures other than a missing `VAULT_KEY` only warn, so the service stays up with problems visible through the health endpoints.

### Subscription directory

Subscription files (`<name>.json`) are deliberately kept out of the rule-set directory. `subscribeShareConfig` derives a sibling directory from the current share config (last path segment replaced by `subscribe`, overridable via `SUBSCRIBE_SUBDIR` or `SUBSCRIBE_STORE_PATH`), reusing the same connection parameters. `currentSubscribeFS()` caches that backend, recreating it only when the connection-relevant fields change, and calls `EnsureDir()` on first use. `applyShareConfig` invalidates this cache on every config swap so subscriptions follow the new backend.

## Console integration

`ShareHealthService` (`web/console/src/app/share-health.service.ts`) is the console-side wiring: it polls `GET /share/health` every 30 seconds as the top-bar status-dot source (clicking the dot re-probes immediately), and the share-config gear dialog loads the masked config, probes candidates, imports to local, and saves — all with an `X-Vault-Key` header via `BackendsService.vaultHeaders()` — then triggers an immediate re-probe when the dialog closes with `changed=true`.

## Deployment defaults

The container image (`Dockerfile`, `docker-compose.yml`) ships `SHARE_MODE=local` with `SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set` (the `./data/rule-set` bind mount) and the DB under the `/var/lib/vault-edit` volume; it binds both `:9099` and `:9098`. Bare-metal / `.env.example` defaults are `SHARE_MODE=smb` against `SMB_ADDR 192.168.31.8:445`, share `HddShare`, subpath `WebEdit/rule-set` (commented examples in `.env.example`). Either way the mode is hot-switchable from the console after startup. Storage passwords are never echoed to the wiki or the config-read API — only configured/`passSet` flags.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap sequence.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [SQLite Persistence](persistence-sqlite.md) — where the config lives.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is probed.
