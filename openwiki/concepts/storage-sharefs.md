---
type: concept
title: Rule Storage (ShareFS)
description: The pluggable ShareFS storage layer behind rule buckets — the Go SMB2, SFTP and local-directory backends, their atomic write and retry semantics, the hot-swappable ShareConfig persisted in the SQLite kv table, the :9098 read-only file port, the public-URL rewrite that feeds routers, and how the subscription directory derives from the same share config.
tags: [sharefs, smb, sftp, local-dir, atomic-write, hot-swap, files-port, health-probe]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-0d495793d27d341f2eed2ca7
    resource: repo://web/console/src/app/share-config.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Rule Storage (ShareFS)

Everything that reads or writes a rule bucket (`.json` + `.srs`) goes through a
single `ShareFS` value held in `service/sharecfg.go`. The backend is chosen at
runtime by `ShareConfig.Mode` (`smb` | `sftp` | `local`) and can be replaced
without restarting the service: the console saves a config, the service
persists it to SQLite, builds a new backend and swaps the global reference.
The same config also drives the read-only file port, the public-URL rewrite
written into router configs, and the derived subscription directory.

## The ShareFS contract (service/share.go)

`ShareFS` is deliberately minimal — paths are relative to the configured share
subdirectory:

| Method | Contract |
|---|---|
| `ReadFile(name)` | returns content **plus** `os.FileInfo` so HTTP handlers can emit `Last-Modified` |
| `WriteFile(name, data)` | **must be atomic** (temp name, then rename) so routers never pull a half-written file |
| `Stat` / `List` / `Remove` | single-entry metadata, full subdirectory listing, delete |
| `EnsureDir()` | create the backend directory (used for the separate subscription directory before first write; no-op if it exists) |
| `Describe()` | human-readable backend string used in logs, `/health`, `/share/health` and the console status dot |
| `Close()` | release any reused session/connection (no-op for the local backend) |

Three implementations, selected in `shareFSFromConfig` (any mode other than
`local`/`sftp` falls through to SMB):

| Mode | Implementation | Mechanics |
|---|---|---|
| `smb` (default) | `smbShare` — pure Go `cloudsoda/go-smb2`, no kernel cifs mount | one in-process session + mounted share, NTLM initiator built from the configured user/pass/domain (empty = guest) |
| `sftp` | `sftpShare` — pure Go `pkg/sftp` + `golang.org/x/crypto/ssh` | one SSH client + sftp client; private-key auth preferred, password auth added when present, error if neither |
| `local` | `localShare` — plain `os.*` on a directory | no session concept; `Close` is a no-op |

### Atomic writes and path containment

All three backends write to `<target>.tmp-sbm` and then rename the temp file
onto the target — including `localShare`, so no backend can expose a partially
written bucket (`service/share.go`). `sftpShare.WriteFile` tries
`PosixRename` first (true atomic overwrite) and only falls back to
remove-then-`Rename` when the server rejects it; in that fallback the old file
is deleted before the new rename, so a failing rename leaves the target gone —
a slightly weaker guarantee than SMB and local.

`/publish` writes `.json` and `.srs` as two sequential atomic writes
(`service/publish.go`); the pair is not transactional, but neither file is ever
observed half-written.

Name containment is enforced at the HTTP layer by whitelist regexes —
`rsFileRe = ^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$` for bucket files
(`service/config.go`), `bucketRe` for bucket creation, and `validSubscribeName`
for subscriptions. `smbShare.rel` additionally normalizes backslashes and
cleans `../` segments before joining the subdirectory; `localShare.path` and
`sftpShare.rel` just `path.Join` the configured directory with the name, so
handler-level validation is the real containment boundary.

### Session reuse, serialization and self-healing

`smbShare` and `sftpShare` share the same skeleton:

- **Lazy connect** — `ensure()` reuses the cached session, otherwise dials; a
  failed mount / handshake closes the half-built connection so nothing leaks.
- **`with(fn)` wrapper** — every operation runs under the backend mutex
  (serialized, because neither session type is concurrency-safe) and makes **up
  to two attempts**; each attempt drops the connection and retries, which is
  what lets the service survive a NAS reboot or session timeout.
- **`drop()`** — unmount + logoff (SMB) or close sftp + SSH (SFTP); the next call
  reconnects.
- SMB dials with a 15s per-attempt context timeout; SFTP uses a 10s SSH dial
  timeout and `ssh.InsecureIgnoreHostKey()` (host key verification is not
  performed).

Because connects are lazy, constructing a backend never fails — a dead share
only shows up on the next operation.

## Runtime storage config (service/sharecfg.go)

```go
type ShareConfig struct {
    Mode        string      // smb | sftp | local
    SMB         SMBConfig   // addr, share, path, user, pass, domain
    SFTP        SFTPConfig  // addr, user, pass, key, path
    Local       LocalConfig // dir
    PublicBase  string      // public read entry point, e.g. https://host/rule-set/
    FilesListen string      // read-only file port listen address, empty = disabled
    Sample      string      // sample document used by the health probe
}
```

- **Persistence** — the whole document is JSON-encoded into the SQLite `kv`
  table under the key `shareConfig` (`saveShareConfig` / `loadShareConfig`).
- **Fallback** — `loadShareConfig` returns `defaultShareConfig()` when the key
  is missing or unparseable, and `defaultShareConfig()` builds the document from
  environment variables, so env-only legacy deployments keep working with no
  database row. Env names: `SHARE_MODE`, `SMB_ADDR`, `SMB_SHARE`, `SMB_PATH`,
  `SMB_USER`, `SMB_PASS`, `SMB_DOMAIN`, `SFTP_ADDR`, `SFTP_USER`, `SFTP_PASS`,
  `SFTP_KEY`, `SFTP_PATH`, `SHARE_LOCAL_DIR` (legacy alias `SHARE_DIR`),
  `PUBLIC_BASE`, `FILES_LISTEN`, `HEALTH_SAMPLE`. Defaults baked into
  `defaultShareConfig` are `mode=smb`, the legacy NAS SMB parameters,
  `filesListen=:9098` and `sample=rs-tg.srs`.
- **One-time migration** — `migrateFromFiles` (`service/db.go`) imports the old
  `SHARE_CONFIG` JSON file into `kv` only when no `shareConfig` row exists yet.
- **Normalization** — `normalizeShareConfig` fills empty fields from the env
  defaults, lowercases `Mode`, and normalizes `PublicBase`; missing page input
  can therefore never yield an empty mode or path.

### Hot-swap lifecycle

`applyShareConfig` is the single install point for both startup and config
save:

1. normalize and store the config under `shareCfgMu`;
2. build the new backend with `shareFSFromConfig`;
3. swap the global `shareFS` reference under `shareFSMu`;
4. `Close()` the previous backend **after** the swap (this waits on the
   backend's own mutex, so an in-flight operation on the old object completes
   first, and no new caller can pick it up);
5. drop the cached subscription backend (`subscribeFS` / `subscribeFSDesc`) and
   close it — it is rebuilt from the new config on next use.

No restart is involved. Because initialization is lazy, a save with an
unreachable share still succeeds; the failure appears in the save response
(`fileOK=false` / `fileError`) and in `/share/health`.

```mermaid
sequenceDiagram
    participant Console
    participant Handlers as ShareConfigHandlers
    participant Kv as SQLiteKv
    participant Registry as ShareFSRegistry
    participant Files as FilesListener
    participant Backend as NewBackend
    Console->>Handlers: POST /share/config
    Handlers->>Handlers: keepStoredPasswords and normalize
    Handlers->>Kv: save shareConfig
    Handlers->>Registry: applyShareConfig swaps global and closes old
    Handlers->>Files: apply FilesListen hot restart
    Handlers->>Backend: List probe
    Handlers-->>Console: fileOK files or fileError
```

Caption: the save path from the console gear dialog through persistence, backend
swap, file-listener restart and the immediate availability probe.

### Startup and degraded modes

`main` (`service/main.go`) checks `VAULT_KEY` (fatal if missing) and then treats
every other initialization failure as a warning: SQLite open/migration,
`applyShareConfig(loadShareConfig())`, `filesSrv.apply(FilesListen)`, and a
first `List()` probe whose failure logs "publish will return 503". The service
boots and stays usable with a broken database or share — the damage is
surfaced by `GET /health` (`share`, `shareMode`, `shareReady`, `shareFiles`,
`shareError`, `files`, `dbOK`) and by `GET /share/health`.

## Storage endpoints on the main port

All routes are registered in `service/main.go`; the whole site sits behind
`loginGate`, which requires a session cookie or a valid `X-Vault-Key` header
except for `/login`, `/health`, `/favicon.ico`, `/logout` and the anonymous
`GET|HEAD /subscribe/<name>.json` read path.

| Endpoint | Auth | Behaviour |
|---|---|---|
| `GET /share/config` | login gate / vault key (no handler auth) | returns `publicMasked` — passwords are never echoed, only `passSet` booleans; also includes `publicBase`, `filesListen`, `sample` and the DB file path |
| `POST /share/config` | `routerAuth` | applies `keepStoredPasswords` (blank password = keep stored), normalizes, saves to `kv`, calls `applyShareConfig`, hot-restarts the file listener (failure only logged), then immediately `List()`s and returns `fileOK` with `files` or `fileError`, plus the masked config and `mode` |
| `POST /share/probe` | `routerAuth` | builds a throwaway backend from the candidate config with `shareFSFromConfig` (same `keepStoredPasswords` rule), runs `probeShare` and `Close`s it — nothing is persisted |
| `POST /share/import` | `routerAuth` | copies every `rsFileRe`-matching bucket file from the current share into `Local.Dir` as preparation for switching to `local`; directories and other files count as `skipped`; `MkdirAll` failure = 500, source `List`/`ReadFile` failure = 502, write failure = 500, and there is **no rollback** of already-copied files |
| `GET /share/health` | login gate / vault key (no handler auth) | `probeShare` on the live config plus `mode` and `localDir` |

In-flight safety: each handler reads `currentShareFS()` once (or per call), and
`applyShareConfig` closes the previous backend only after the reference swap,
so a concurrent publish or read completes against the old backend.

## Health probing (service/share_health.go)

`probeShare(fs, publicBase, sample)` is shared by `GET /share/health` (live
config) and `POST /share/probe` (candidate config) and answers one question:
is the storage channel usable end to end?

- **File channel** — `Describe()` becomes `file.mode`, `List()` gives
  `file.files`, `Stat(sample)` (default `rs-tg.srs`) gives size and mtime.
  `file.ok` requires the sample stat to succeed.
- **Public read path** — `GET <PUBLIC_BASE><sample>?probe=<unix-nano>` with a
  `Cache-Control: no-cache` header through a dedicated 8s client, body capped
  at 1MB; `http.ok` requires status 200 and a non-empty body. `publicBase` is
  normalized first; an empty `publicBase` records "public address not
  configured", and a URL that fails to parse is reported as an error instead of
  panicking.
- `ok` is `file.ok && http.ok`.

This probe is unrelated to router sing-box configuration. Consumers: the console
top-bar status dot, `scripts/check.sh` (which asserts both `file.ok` and
`http.ok` for the logged-in `/share/health` response), and any operator
curl-ing the endpoint.

## The read-only file port (service/files_server.go)

A second, deliberately minimal HTTP listener (`filesListener`) serves only:

- `GET|HEAD /rule-set/<bucket>.{json,srs}` — `rsFileRe` whitelist, plain-text
  404s, `Access-Control-Allow-Origin: *`;
- `GET|HEAD /subscribe/<name>.json` — same name validation as the main service,
  errors hidden behind a plain-text 404, CORS open;
- `GET /health` — `{ok, role:"files", files, error?}` where `ok` is the result
  of one `List()`;
- everything else — 404, so `/edit`, `/router/*` and `/publish` stay
  unreachable.

Non-GET/HEAD on the two file prefixes returns 405 with an `Allow` header. There
is no write endpoint, no auth surface and no directory browsing. Responses go
through the same `writeRuleSetData` helper as the main service (content type,
`no-store`, `Last-Modified`, explicit `Content-Length`, HEAD without body), so
both entry points are byte-identical. This is the implementation of "files
outward, console inward": an external reverse proxy can publish only this port
while the main port stays internal.

`filesSrv.apply(addr)` hot-restarts the listener without touching the main
service: same address with a running server is a no-op; otherwise the old
listener is gracefully shut down (3s budget) and the new address bound; an empty
address disables the port; a bind failure returns an error that callers only
log. It is invoked at startup with `cfg.FilesListen` and on every successful
`POST /share/config`.

## Public-URL rewrite that feeds routers (service/public_rules.go)

`PUBLIC_BASE` in the same `ShareConfig` is the prefix routers pull rule-sets
from, and it is what gets written into router configs when the entry point
changes.

- `normalizePublicBase` trims whitespace, appends a trailing `/`, and inserts
  `/rule-set/` when the URL carries no path — so both a bare domain and a full
  rule path are accepted (`""` stays empty).
- `rewriteRuleSetURLs(configText, newBase)` rewrites only `type=remote`
  entries in `route.rule_set`: the filename keeps the old URL's last segment
  (buckets do not move), falling back to `<tag>.srs`; unchanged URLs are
  skipped and counted out; `local`/`inline` entries are untouched; output is
  2-space indented with a trailing newline.
- `GET /public/rules/preview?base=` (`routerAuth`) reports per-router change
  counts plus up to three old→new samples; `base` defaults to the current
  `ShareConfig.PublicBase`.
- `POST /public/rules/apply` (`routerAuth`, requires `confirm:true`, optional
  `hosts`) applies the rewrite through the standard router apply channel
  (`remoteApplyConfig` with the just-read SHA as `expectSha`, so a concurrent
  edit aborts) and records the outcome in `apply_log`; one router failing does
  not block the others.

So a storage rewire has two halves: the file side (`/share/config`, hot swap)
and the URL side (public rules apply). [Storage Rewire & Public Rules
Flow](../workflows/storage-rewire-public-rules.md) covers the operator sequence.

## Subscription directory derived from the same config

Subscriptions are `<name>.json` sing-box client configs that must not live in
the rule-bucket directory, so the service derives a sibling directory from the
live `ShareConfig` instead of adding a second storage config:

- `subscribeShareConfig(c)` keeps all connection parameters and replaces only
  the path field of the active mode: `siblingPath` swaps the last path segment
  for `subscribeSubdir()` (`SUBSCRIBE_SUBDIR`, default `subscribe`), e.g.
  SMB `WebEdit/rule-set` → `WebEdit/subscribe`, SFTP
  `/volume1/WebEdit/rule-set` → `/volume1/WebEdit/subscribe`, local
  `/usr/local/share/vault-edit/rule-set` →
  `/usr/local/share/vault-edit/subscribe`.
- `SUBSCRIBE_STORE_PATH` overrides the entire derived path (interpreted per
  mode: local dir, SFTP absolute path, SMB path with leading `/` trimmed).
- `currentSubscribeFS()` builds the backend from that derived config, calls
  `EnsureDir()` once so a missing `subscribe` directory is created (an error is
  left for later reads/writes to report), and caches it keyed by
  `mode|localDir|sftpPath|smbAddr|smbShare|smbPath`; the cache is cleared by
  `applyShareConfig` so a storage change propagates automatically.
- Legacy subscriptions that were stored in the rule-bucket directory are moved
  over lazily by `ensureLegacySubscriptionsMigrated` / `migrateLegacySubscriptions`,
  which only moves `.json` files whose name passes `validSubscribeName` and whose
  content has an `outbounds` array.
- The public prefix is separate from `PUBLIC_BASE`: `SUBSCRIBE_BASE` (default
  ends in `/subscribe/`), reported by `GET /subscribe/list` alongside the
  current `ruleBase`.

## Container vs bare-metal defaults

- **Image** (`Dockerfile`) sets `SHARE_MODE=local`,
  `SHARE_LOCAL_DIR=/usr/local/share/vault-edit/rule-set`,
  `FILES_LISTEN=:9098` and `SHARE_CONFIG=/var/lib/vault-edit/share.json`; the
  `docker-compose.yml` service mounts `./data/rule-set` onto that local
  directory and `vault-data` onto `/var/lib/vault-edit` for the SQLite database.
  `.env.example` ships the same local-mode pair and leaves the SMB/SFTP
  variables commented out.
- **Bare metal / env-only** with nothing set falls back to
  `defaultShareConfig()`: mode `smb` against the legacy NAS SMB defaults.
- Either way the mode is hot-switchable from the console after startup, and
  switching to `local` after a remote share is normally preceded by
  `POST /share/import`.

## Focused tests

- `service/sharecfg_test.go` — sibling subscription directory per mode,
  `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides, `siblingPath` edge
  cases, and the default subscription prefix not pointing at `/rule-set/`.
- `service/equivalence_test.go` — `TestKeepStoredPasswords` (blank password
  keeps the stored value), `TestProbeShareBadPublicBaseDoesNotPanic`.
- `service/subscribe_test.go`, `service/buckets_search_test.go`,
  `service/buckets_dedup_test.go` — handler-level tests that inject
  `localShare{dir: t.TempDir()}` as `shareFS`, exercising `List`/`ReadFile`
  without touching a NAS.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the operator sequence around this layer.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [Rule-Set Bucket Model](rule-set-buckets.md) — naming rules and the `.json`/`.srs` pair.
- [SQLite Persistence](persistence-sqlite.md) — where `shareConfig` lives.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is probed and what consumes it.
