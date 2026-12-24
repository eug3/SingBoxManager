---
type: workflow
title: Storage Rewire & Public Rules Flow
description: The operator sequence for moving rule-bucket storage at runtime (probe without persisting, optional local import, save that hot-swaps ShareFS and restarts the file listener), the derived subscription directory that a rewire silently repoints, and the preview-then-apply rewrite of route.rule_set[].url through the shared /router/apply channel plus the verification loop afterwards.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-576c5c72782431b02c571d65
    resource: repo://service/subscribe.go
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Storage Rewire & Public Rules Flow

A "rewire" means changing where rule buckets live (`mode` / SMB / SFTP / local
path), changing the public read-only prefix `publicBase`, or changing the
read-only file port `filesListen` — all three are fields of the single
`ShareConfig` document persisted in the SQLite `kv` table under key
`shareConfig`. None of it requires restarting the service: the config is
hot-applied, the file listener is hot-restarted, subscriptions re-derive from
the same config, and the URL half of the change is written into router configs
through the existing configuration-apply channel.

## The rewire sequence

```mermaid
flowchart TD
    DLG["console gear dialog (share-config.ts)"] --> PRB["POST /share/probe: candidate backend, nothing saved"]
    PRB --> IMP["optional POST /share/import: copy rs-* buckets into local dir"]
    IMP --> SAVE["POST /share/config: persist to kv + applyShareConfig"]
    SAVE --> FS["filesSrv.apply(filesListen): hot restart of the read-only port"]
    SAVE --> SUB["subscribe backend cache dropped, re-derived on next use"]
    SAVE --> PROBE["immediate List() probe returned as fileOK / fileError"]
    SAVE --> PREV["GET /public/rules/preview?base= : per-router counts"]
    PREV --> APPLY["POST /public/rules/apply confirm=true: rule_set url rewrite"]
```

Caption: probe → (import) → save/hot-apply → listener and subscription re-derivation,
then the optional second half that repoints routers at the new public prefix.

Ordering rules that fall out of the code:

- **Probe before save.** `POST /share/probe` builds a throwaway backend from the
  submitted config, probes it and closes it; nothing is written to SQLite, so
  testing a candidate NAS/SFTP endpoint is side-effect free.
- **Import before switching to `local`.** `POST /share/import` copies bucket
  files from the *currently active* backend into `Local.Dir`, so it must run
  while the remote share is still the active one.
- **The URL rewrite is independent of the save.** The console sends
  `form().publicBase` to `GET /public/rules/preview` and
  `POST /public/rules/apply`, i.e. the value typed in the dialog, which may not
  be saved yet; and `applyRules()` refuses to run unless a preview has already
  reported a non-zero total. Saving and rewriting are two separate confirmations.
- **Rewriting is a restart.** The rewrite goes through the restart-bearing apply
  pipeline; the console's confirm dialog warns about the ~1 s sing-box outage.

## Probing without persisting

`POST /share/probe` (`routerAuth`) applies `keepStoredPasswords` (a blank
password in the form keeps the stored one, same rule as saving), then builds the
candidate backend with `shareFSFromConfig(c)`, `defer`s `Close()` and returns
`probeShare(fs, c.PublicBase, c.Sample)` plus a `mode` field. No SQLite write, no
global swap, no file-listener change.

## Saving and hot-applying

`POST /share/config` (`routerAuth`) does, in order:

1. `keepStoredPasswords(normalizeShareConfig(req.Config), old)` — empty fields
   are filled from env defaults, `Mode` is lowercased, `publicBase` normalized,
   blank passwords inherit the stored values;
2. `saveShareConfig(c)` → JSON into `kv` key `shareConfig` (failure → 500);
3. `applyShareConfig(c)` — the single install point, also used at startup:
   store the normalized config, build the new backend, swap the global
   `shareFS` reference, then `Close()` the previous backend **after** the swap,
   and drop the cached subscription backend so it is rebuilt from the new
   config;
4. `filesSrv.apply(c.FilesListen)` — hot restart of the read-only file port
   (same address = no-op, otherwise 3 s graceful shutdown then bind); a failure
   is only logged and does not fail the save;
5. an immediate `currentShareFS().List()` whose outcome is returned in the same
   response as `fileOK: true, files: N` or `fileOK: false, fileError: "..."`.

Because connects are lazy, a save pointing at an unreachable share still returns
`ok`/`saved`; the damage shows up as `fileOK=false` here and red in
`GET /share/health`.

Read-back: `GET /share/config` returns `publicMasked` — every password is
reduced to a `passSet` boolean, so the console can re-open the dialog without
ever seeing stored secrets.

## `GET /share/health` — the status-dot contract

`probeShare(fs, publicBase, sample)` is shared by `GET /share/health` (live
config) and `POST /share/probe` (candidate config), so both return the same
shape:

| Part | Fields | Pass condition |
|---|---|---|
| `file` | `mode` (from `Describe()`), `files`, `sample`, `size`, `mtime`, `ms`, `error` | `List()` succeeds **and** `Stat(sample)` succeeds |
| `http` | `url`, `status`, `size`, `mtime`, `ms`, `error` | `GET <publicBase><sample>?probe=<unix-nano>` with `Cache-Control: no-cache` returns 200 and a non-empty body (1 MB cap, 8 s client) |
| top level | `ok`, `public`, `page` (+ `mode`/`localDir` on `/share/health`, `mode` on `/share/probe`) | `file.ok && http.ok` |

An empty `publicBase` yields "public address not configured"; a URL that fails
to parse is reported as `http.error` instead of panicking (an earlier nil-request
panic is pinned by `TestProbeShareBadPublicBaseDoesNotPanic`).

Consumers: the console's `ShareHealthService` polls `GET /share/health` every
30 s (paused while the document is hidden) and on manual click, using the login
session cookie rather than a vault-key header; `scripts/check.sh` authenticates
first and then fails the run unless **both** `file.ok` and `http.ok` are true
(unauthenticated it asserts 401, since `/share/health` sits behind `loginGate`).
New storage code therefore has to keep this payload accurate.

## The subscription directory rides on the same config

Subscriptions (`<name>.json` sing-box client configs) live in a *sibling*
directory of the bucket directory, derived from the live `ShareConfig` by
`subscribeShareConfig` — only the path field of the active mode is replaced by
`siblingPath(path, subscribeSubdir())`:

| Mode | Bucket path (example) | Derived subscription path |
|---|---|---|
| `smb` | `WebEdit/rule-set` | `WebEdit/subscribe` |
| `sftp` | `/volume1/<share>/WebEdit/rule-set` | `/volume1/<share>/WebEdit/subscribe` |
| `local` | `<local-root>/rule-set` | `<local-root>/subscribe` |

`SUBSCRIBE_SUBDIR` renames the last segment; `SUBSCRIBE_STORE_PATH` overrides the
whole derived path (interpreted per mode). `currentSubscribeFS()` caches the
backend keyed by `mode|localDir|sftpPath|smbAddr|smbShare|smbPath`, calls
`EnsureDir()` once so a missing directory is created, and its cache is cleared by
`applyShareConfig` — i.e. **a rewire silently repoints subscriptions**.

That is the sharp edge of this flow:

- **`/share/import` does not carry subscriptions.** It only copies entries whose
  name matches `rsFileRe`; directories, subscription `.json` files and anything
  else are counted as `skipped`, and the loop aborts on the first read/write
  failure with no rollback of already-copied files. After switching to `local`,
  the old `subscribe` directory (still where the old backend put it) is simply
  no longer read.
- **Legacy migration cannot rescue them either.** `ensureLegacySubscriptionsMigrated`
  lazily moves valid subscription `.json` files from `currentShareFS()` (the
  *current* bucket directory) into `currentSubscribeFS()`; a directory belonging
  to the previous backend is out of scope.
- **The subscription public prefix is not `publicBase`.** `SUBSCRIBE_BASE`
  (default ends in `/subscribe/`) produces the URLs reported by
  `GET /subscribe/list`, so rewriting `publicBase` and routers does not change
  the URLs already handed to clients.

Operational consequence: when a rewire changes backend or directory, treat
subscription files as a manual carry-over step (copy them into the new sibling
directory, or restore them with `SUBSCRIBE_STORE_PATH` pinned to the old
location), and re-check `GET /subscribe/list` plus a real
`GET /subscribe/<name>.json` pull before declaring the move done.

## Rewriting `route.rule_set[].url` (service/public_rules.go)

Each router's `/etc/sing-box/config.json` carries `type: remote` rule-sets whose
`url` embeds the public entry point, e.g.
`https://rules.example.com/rule-set/rs-a.srs`. When the entry point changes,
those URLs have to follow.

`normalizePublicBase` is the shared normalizer: it trims whitespace, appends a
trailing `/`, and inserts `/rule-set/` when the URL has no path — so
`https://rules.example.com` becomes `https://rules.example.com/rule-set/`.

`rewriteRuleSetURLs(configText, newBase)` rewrites only `type: remote` entries
under `route.rule_set`:

1. the filename keeps the **last segment of the old URL** (buckets do not move
   during a rewire);
2. an old URL with no usable last segment falls back to `<tag>.srs`;
3. a URL that already equals its target is skipped and not counted;
4. `local` / `inline` rule-sets are untouched;
5. output is 2-space indented with a trailing newline, matching the formatting
   convention of the apply channel; a second pass over the same base yields zero
   changes (idempotent).

| Endpoint | Auth | Behaviour |
|---|---|---|
| `GET /public/rules/preview?base=` | `routerAuth` | read-only; `base` defaults to the live `ShareConfig.PublicBase`; per host reports `changes` plus up to three `old → new` samples (no `sample` key when nothing changes); a read/parse failure on one router sets that host's `ok:false` + `error` and does not affect the others |
| `POST /public/rules/apply` | `routerAuth` | body `{base, hosts?, confirm}`; `confirm:true` is mandatory (else 400); `base` normalized, falling back to the live `PublicBase`; `hosts` absent = every stored router; per-router results are collected and one failure does not block the rest, while the envelope still returns HTTP 200 with `ok:true` — read the per-host `ok` fields, not the status code |

## The exact write path: the shared `/router/apply` channel

`applyPublicBaseToRouter` does **not** POST to `/router/apply` over HTTP; it
calls the same Go function the handler calls, `remoteApplyConfig(host, cred,
newText, expectSha)`. The two callers therefore share one pipeline:

1. read the live config with `remoteReadConfig` (`cat <ROUTER_CONFIG>`, default
   `/etc/sing-box/config.json`) and rewrite it;
2. **short-circuit when `changes == 0`** — the function returns
   `changed:false` before touching SSH-write, restart or `apply_log`;
3. pass `expectSha = sha256Hex(<text just read>)` so `remoteApplyConfig`'s
   optimistic lock aborts with `STALE` if someone edited the router in between;
4. candidate same as current → `NO_CHANGE`, no restart;
5. upload the candidate to `/tmp/vault-apply-<nanos>.json`, then run the inline
   `applyScript` over SSH: `sing-box check` → `cp -p` backup
   (`<cfg>.bak-<ts>-before-apply`) → `cp`+`chmod 644`+`mv` atomic install →
   `restart` → health gate;
6. the health gate requires **both a new sing-box pid and `:9090` listening**
   (`ROUTER_CLASH_PORT`), polling up to 60 s; a failure restores the backup,
   restarts and reports `ROLLBACK_OK` / `ROLLBACK_FAILED`.

SSH mechanics: every remote step is its own `sshExec` call, and
`sshExecStreamHooks` dials a fresh SSH connection per command (no pooled
session across steps). Only the dial is retried — up to three attempts, IPv4
first then IPv6, with `Permission denied` short-circuiting — because remote
scripts use non-zero exit codes as data and are not idempotent; a command that
ran is never re-run.

Forensics: on success `logApplyWrap(host, ar.Changed, sha, sha256Hex(newText),
ar.Log, ms)` inserts into `apply_log` (host, changed, sha_from, sha_to, backup
path scraped from the `BACKUP=` line, ms, ts) — best effort, never blocking the
response. Visible via `GET /db/info` (`apply_log` row count and `lastApply`).
Because of the `changes == 0` short-circuit, a no-op run leaves no `apply_log`
row.

## Verification loop after a rewire

Run these in order; the same set is the definition of "the move is done":

| Step | Check | Failure meaning |
|---|---|---|
| 1 | `GET /share/health` → `file.ok` | new backend unreachable or the sample bucket missing; `/publish` will answer 503 |
| 2 | `GET /share/health` → `http.ok` | public read path broken (wrong `publicBase`, reverse proxy, or the file listener is not exposed) — the status dot goes red for the HTTP half even though the file half is green |
| 3 | `GET http://<host>:<filesListen>/health` → `{ok, role:"files", files}` | the read-only port did not rebind (check the save response / logs for a bind error that is only logged) |
| 4 | `POST /publish` (or one bucket save) | 503 = share unusable; 500 = compile or write failure |
| 5 | `GET /public/rules/preview?base=<new>` → all hosts `changes: 0` | leftover URLs pointing at the old prefix |
| 6 | `POST /public/rules/apply` → per-host `ok`, `changed` | `STALE` (concurrent edit), check failure, or rollback on that router |
| 7 | `GET /db/info` → `apply_log` / `lastApply` | no audit trail means the apply path never reached the router |
| 8 | `GET <new-publicBase><sample>` (or `scripts/check.sh`) | end-to-end: `/share/health` green, and the public prefix still serves `/rule-set/*.srs` |
| 9 | Router side, within ~60 s | routers re-pull remote rule-sets on their own timer; a stale/failed fetch shows as `update rule-set` errors in the router log |

Rollback for the file half is a second `POST /share/config` pointing back at the
previous entry (the old backend and the previously saved config row are
unchanged). Rollback for the URL half is another preview/apply with the old
base, or restoring
`<cfg>.bak-<ts>-before-apply` on the router and restarting sing-box.

## Failure coupling

Storage mode and the URL rewrite share one health surface but fail differently:

- A broken file channel blocks publishing with 503 and turns `file.ok` false;
  existing routers keep pulling from the *old* NAS URL until their own fetch
  fails, so a rewire does not cut traffic at the moment of saving.
- A wrong `publicBase` leaves the file channel green while `http.ok` goes false
  — and the same string is the rewrite target, so a bad `publicBase` saved to
  `kv` becomes both a red status dot and a wrong router URL.
- The read-only file port is deliberately separate (`:9098` by default, only
  `/rule-set/`, `/subscribe/`, `/health`) so exposing the public entry never
  exposes `/edit`, `/router/*` or `/publish`; changing `filesListen` from the
  dialog moves that exposure boundary and takes effect on save.
- The console reports a save that persisted but cannot connect as an
  informational toast ("已保存，但连通性失败…"), not an error — the config *is*
  live and the next `/share/health` poll shows red.

## Focused tests

- `service/equivalence_test.go` — `TestRewriteRuleSetURLs` (remote-only rewrite,
  filename reuse, `<tag>.srs` fallback, identical-URL skip, `local` untouched,
  trailing newline, idempotence), `TestRewriteRuleSetURLsBadJSON`,
  `TestKeepStoredPasswords`, `TestProbeShareBadPublicBaseDoesNotPanic`.
- `service/sharecfg_test.go` — sibling subscription directory per mode,
  `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides, `siblingPath` edges, and
  the default subscription prefix not pointing at `/rule-set/`.
- `service/router_config_write_test.go`, `service/router_ssh_dial_test.go` — the
  inline-script invariants of the sibling write/no-restart channel (backup before
  install, atomic `cp`+`chmod`+`mv`, sha re-check, no `install`, no restart) and
  the SSH dial policy used by every `sshExec` call in the apply pipeline (IPv4
  first, IPv6 fallback, auth errors not retried, both error reasons preserved).
- `service/equivalence_test.go` also pins the `applyScript` / `restartScript`
  markers and the "new pid + `:9090` listening" health gate.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the `ShareFS` contract, backends, hot-swap internals, and the derived subscription directory.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `kv` row holding `shareConfig` and the `apply_log` table.
- [Router Config Apply Flow](router-config-apply.md) — the apply channel this rewrite borrows.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload and how rollbacks are staged.
- [Publish Rule Bucket Flow](publish-rule-bucket.md) — what returns 503 while the share is broken.
- [Auth and CORS](../concepts/auth-and-cors.md) — `routerAuth` on the config and rewrite endpoints, the login gate on `/share/health`.
