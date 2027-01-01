---
type: workflow
title: Storage Rewire & Public Rules Flow
description: How the storage target is changed at runtime through probe, save, hot-apply and health checks — including the subscribe directory that follows the same config — and how the public-entry rule_set URL rewrite is previewed and applied through the router write channel.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite, subscribe-directory]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-52ccdf5cb207acab40fa1708
    resource: repo://service/equivalence_test.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-9b7556bf95d682f775bab106
    resource: repo://service/router_store.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-46efbab75eb20bd10c40b603
    resource: repo://service/sharecfg_test.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-0d495793d27d341f2eed2ca7
    resource: repo://web/console/src/app/share-config.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Storage Rewire & Public Rules Flow

Changing the public read-only entry point is a two-part operation: first re-point
the service's storage target (where `.json`/`.srs` buckets are written and which
public URL serves them), then rewrite the `route.rule_set[].url` entries on the
routers so they pull from the new entry. Both parts are driven from the console's
gear dialog (`ShareConfigDialog` in `share-config.ts`), but they are **separate
actions** — saving `/share/config` does not automatically rewrite router configs,
and applying `/public/rules/apply` does not change storage.

The storage layer itself is documented in
[Rule Storage (ShareFS)](../concepts/storage-sharefs.md); this page focuses on
the runtime rewire sequence and the URL rewrite.

## Storage rewire: test → persist → hot-apply → health

```mermaid
sequenceDiagram
    participant DLG as ShareConfigDialog
    participant SVC as vault-edit service
    participant DB as SQLite kv
    participant FS as ShareFS plus filesListener
    participant H as ShareHealthService

    DLG->>SVC: POST /share/probe with candidate config
    SVC->>SVC: keepStoredPasswords then shareFSFromConfig
    SVC->>FS: probeShare candidate backend, then Close
    SVC-->>DLG: same shape as /share/health
    DLG->>SVC: POST /share/config with final config
    SVC->>DB: kvSet shareConfig
    SVC->>FS: applyShareConfig swap global shareFS and close old backend
    SVC->>FS: invalidate subscribeFS cache and close old subscribe backend
    SVC->>FS: filesSrv.apply filesListen
    SVC->>FS: immediate List probe
    SVC-->>DLG: fileOK with files or fileError
    DLG->>H: closed changed=true triggers immediate probe
    H->>SVC: GET /share/health
```

*The storage rewire sequence. The probe builds a throwaway backend and never
persists; save persists to SQLite, hot-swaps the ShareFS reference, and restarts
the read-only file listener before returning an immediate `List` result.*

### Step 1 — probe a candidate without saving

`POST /share/probe` (`handleShareProbe`) accepts `{config}`, merges blank
SMB/SFTP passwords with the stored values via `keepStoredPasswords`, constructs a
**candidate** `ShareFS` with `shareFSFromConfig`, calls `probeShare(fs,
c.PublicBase, c.Sample)`, and closes the candidate backend. Nothing is written to
SQLite or to the global `shareFS`. The response is intentionally the same shape
as `GET /share/health` plus `mode`, so the dialog's Test button can show both
file-channel and public-URL results before committing.

### Step 2 — save and hot-apply

`POST /share/config` (`handleShareConfigSet`, guarded by `routerAuth`) performs
the actual rewire in this order:

1. `old := currentShareCfg()`, then `keepStoredPasswords(normalizeShareConfig(req.Config), old)` — blank password fields mean "reuse the stored secret", so the masked config echoed by `GET /share/config` can be edited and saved without re-entering passwords.
2. `saveShareConfig(c)` writes the JSON document to SQLite `kv` under `shareConfig`; a write failure returns 500 **before** any live state is changed.
3. `applyShareConfig(c)` hot-swaps the backend: it stores the normalized config under `shareCfgMu`, builds the new `ShareFS` with `shareFSFromConfig`, atomically replaces the global `shareFS` under `shareFSMu`, and closes the old backend. Startup calls the same function with `loadShareConfig()` (which falls back to env defaults when the row is absent or unparseable). No service restart is involved; in-flight operations finish on the old object.
4. `filesSrv.apply(c.FilesListen)` hot-restarts the separate read-only file listener (`:9098` by default) if the address changed: same address with a live server is a no-op, otherwise the old server is shut down with a 3 s context and the new address is bound. **A bind error is only logged** — it does not fail `POST /share/config` or affect the main service; `GET /health`'s `files` field reports the address actually bound.
5. An immediate `currentShareFS().List()` probe is returned as `fileOK` plus `files`, or `fileError`. The dialog shows `已保存并生效：… · N 个文件可用` when the file channel is reachable and `已保存，但连通性失败：…` otherwise, then emits `changed=true` so `App.onShareCfgClosed` triggers an immediate `ShareHealthService.probe()`.

**The subscribe directory follows the same config.** `subscribeShareConfig`
derives the subscription backend from the current `ShareConfig` by replacing the
last segment of the rule-set path with `SUBSCRIBE_SUBDIR` (default `subscribe`)
— `WebEdit/rule-set` → `WebEdit/subscribe`,
`/volume1/WebEdit/rule-set` → `/volume1/WebEdit/subscribe`,
`/usr/local/share/vault-edit/rule-set` → `/usr/local/share/vault-edit/subscribe`
— unless `SUBSCRIBE_STORE_PATH` overrides the path outright. Connection
parameters (mode, address, credentials) are identical. As part of
`applyShareConfig`, the cached `subscribeFS` and its descriptor are cleared and
the previous subscribe backend is closed; the next call to `currentSubscribeFS`
re-derives the sibling directory, calls `EnsureDir()` to create it if missing,
and caches the new backend. Subscriptions therefore move with the rewire without
a separate save. `service/sharecfg_test.go` pins this derivation per mode and
both environment overrides.

### Step 3 — health and rollback

`GET /share/health` (`handleShareHealth`) reports the current config via
`probeShare(currentShareFS(), cfg.PublicBase, cfg.Sample)` plus `mode` and
`localDir`. `probeShare` checks two channels and returns `{ok, file, http,
public, page}` with `ok = file.ok && http.ok`:

- **file channel** — `ShareFS.Describe()` as `mode`, `ShareFS.List()` for the
  bucket count, then `ShareFS.Stat(sample)` (default `rs-tg.srs`) for size and
  RFC3339 mtime. `file.ok` requires both calls to succeed.
- **public URL** — `GET <normalizedPublicBase><sample>?probe=<UnixNano>` with
  `Cache-Control: no-cache` via a dedicated 8 s `healthClient`, reading at most
  1 MB. `http.ok` requires HTTP 200 and a non-empty body; `Last-Modified` is
  echoed as `http.mtime`. An unparseable `publicBase` yields an error rather than
  a panic (`TestProbeShareBadPublicBaseDoesNotPanic`), and an empty one reports
  `公网地址未配置`.

`ShareHealthService` polls `/share/health` every 30 s (skipping when the tab is
hidden), and clicking the top-bar status dot calls `probe()` immediately. The
dot's text renders the file channel and HTTP status separately
(`存储 · <mode> ✓ <n> 文件 · HTTP <status>`). `scripts/check.sh` also consumes
this payload with a login session and fails unless both `file.ok` and `http.ok`.

For local mode, `POST /share/import` (`handleShareImport`) copies every
`rsFileRe`-matching bucket file from the current share into `cfg.Local.Dir`
before switching to `local`; directories and non-matching files are counted as
`skipped`. A read failure returns 502 and a write failure 500 with **no partial
rollback** — already copied files remain, so rerunning the import (which
overwrites by name) is safe.

**Rollback** for storage is re-pointing the `shareConfig` kv record back to the
prior configuration (or restoring the prior file target) and saving it again
through `POST /share/config`, which hot-swaps the backend and the derived
subscribe directory. There is no automatic rollback of a bad storage target:
`POST /share/config` succeeds even when `fileOK` is false, and a broken target
surfaces through `/share/health` and `/publish`.

### Non-fatal failures during the rewire

| Failure | Behaviour |
|---|---|
| `POST /share/probe` fails or returns `ok: false` | Non-fatal; nothing was persisted, so the dialog stays editable and the user can retry or cancel |
| `saveShareConfig` fails | Fatal for the save (500); `applyShareConfig` is not called, so live config is untouched |
| New share unreachable after save | `POST /share/config` still returns 200 with `fileOK: false` / `fileError`; hot-swap has already occurred; `/publish` fails closed with 503 (`share 不可用`) and `/share/health` goes red |
| `filesSrv.apply` bind error | Logged only; main service keeps running, and `/health` reports the `files` address actually bound |
| Subscribe `EnsureDir()` error | Ignored at cache-build time; deferred to the next subscribe read/write, which reports the underlying error (`GET /subscribe/list` → 503) |
| `POST /share/import` interrupted | 502/500, already copied files stay; rerun before switching to `local` |

## public_rules.go — rewriting the rule_set URLs

Two routers' `config.json` files carry `route.rule_set` entries with
`type=remote` whose `url` embeds the public entry point. When that entry
changes:

- `GET /public/rules/preview?base=` — read-only per-router affected counts plus
  up to three `old→new` samples. `base` defaults to the current
  `currentShareCfg().PublicBase` when omitted; missing `base` yields 400.
- `POST /public/rules/apply {base, hosts?, confirm:true}` — requires
  `confirm=true` (400 otherwise), targets all configured routers unless `hosts`
  filters them, and rewrites `route.rule_set[].url` through the same
  `remoteApplyConfig` channel as [Router Config Apply Flow](router-config-apply.md).

Both endpoints run `preflight` then `routerAuth(w, r, "")` — `VAULT_KEY` or a
clash secret accepted by any configured router — and load credentials from
SQLite via `loadRouters()`.

### Rewrite rules

`normalizePublicBase(base)` trims whitespace and guarantees a trailing `/`,
appending `/rule-set/` when the path is empty or `/` (so legacy bare-host values
still work). `rewriteRuleSetURLs(configText, newBase)` parses the config as JSON,
then, for every `route.rule_set[]` item with `type == "remote"`:

1. It keeps the filename from the old URL's last segment (`ruleSetFilename`) so
   bucket filenames do not change with the entry point.
2. If the old URL has no filename, it falls back to `<tag>.srs`.
3. It sets `url = newBase + filename`, skipping the entry when the new URL equals
   the old one.

`local`/`inline` rule sets are untouched, malformed JSON returns
`解析配置失败`, and the output is re-serialized with 2-space indent plus a
trailing newline to match `/router/apply`. The rewrite is idempotent: applying
the same base twice produces zero changes.

### Preview and apply control flow

`previewPublicBaseOnRouter` reads each router's config with `remoteReadConfig`
and runs `rewriteRuleSetURLs` without writing; a read or parse failure sets
`ok: false` with `error` for that host only and does not affect the other
routers. The sample list is omitted when there are no changes.

`applyPublicBaseToRouter` re-reads the router's config, computes the rewrite,
and:

- sets `ok: true, changed: false` immediately when `n == 0` (no write, no
  restart);
- otherwise takes `sha := sha256Hex(cur)` from the fresh read as the optimistic
  lock and calls `remoteApplyConfig(host, cred, newText, sha)`, which runs
  `expectSha` check → upload to `/tmp` → `sing-box check` → backup
  (`config.json.bak-<ts>-before-apply`) → atomic replace → restart → health gate
  (new pid **and** clash port listening) → restore backup and restart on
  unhealthy. Output markers (`CHECK_FAILED`, `ROLLBACK_OK`, `APPLIED`, …) are
  classified before exit codes.
- records the result through `logApplyWrap` into SQLite `apply_log` (best
  effort: host, changed flag, sha from/to, `BACKUP=` path, duration) and returns
  `changed` and `log` per host.

`handlePublicRulesApply` loops over the selected routers sequentially; **one
router's failure does not block the others**, and the HTTP response is 200 with
`ok: true` and a per-host `hosts` array containing each host's `ok`, `changes`,
`changed`, `log`, or `error`. In the console, `applyRules()` first requires a
non-zero total from `rulesPreview()`, then shows a confirmation warning about
the ~1 s sing-box restart and automatic rollback before calling
`publicRulesApply(base)` with `confirm: true`.

## Failure coupling between storage and rules

Storage mode and rules rewrite share the health surface but fail independently:

- A broken file channel blocks publishing (`/publish` returns 503) and turns the
  `file` part of `/share/health` red, while the `http` part reports whether the
  configured public URL actually serves the sample.
- Existing router pulls keep reading from the previous public entry until their
  next remote rule-set fetch fails or their `route.rule_set[].url` is rewritten
  via `/public/rules/apply` (which restarts sing-box on each router).
- A router apply failure (`STALE`, `CHECK_FAILED`, `ROLLBACK_OK`) is reported
  per host and does not roll back the storage config; conversely, saving a new
  storage config does not update router URLs. The status dot distinguishes the
  `file` and `http` channels so an operator can tell whether the problem is the
  backend or the public entry.

For broader recovery conventions, see
[Health Checks & Rollback](../operations/health-checks-and-rollback.md).

## Focused tests

- `service/equivalence_test.go` — `TestNormalizePublicBase`, `TestRuleSetFilename`,
  `TestRewriteRuleSetURLs` (remote-only, filename preservation, `<tag>.srs`
  fallback, idempotence, trailing newline, bad JSON), `TestKeepStoredPasswords`,
  `TestRemoteScripts`, and `TestProbeShareBadPublicBaseDoesNotPanic`.
- `service/sharecfg_test.go` — sibling subscribe-directory derivation per mode
  and `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides.
- `scripts/check.sh` — asserts `/share/health` is 401 unauthenticated, 200 with
  a session, and that both `file.ok` and `http.ok` are true.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — ShareFS backends, hot-swap, subscribe directory, and the read-only file port.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `shareConfig` kv record and `apply_log`.
- [Publish Rule Bucket Flow](publish-rule-bucket.md) — atomic `.json`/`.srs` writes after the rewire.
- [Router Config Apply Flow](router-config-apply.md) — the `remoteApplyConfig` channel used by the URL rewrite.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — health payloads and rollback conventions.
