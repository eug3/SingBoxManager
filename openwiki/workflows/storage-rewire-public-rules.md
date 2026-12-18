---
type: workflow
title: Storage Rewire & Public Rules Flow
description: How the rule-bucket entry point is changed at runtime — probing and persisting ShareFS config, hot-swapping the backend and :9098 files listener, the /share/health payload the console status dot and check.sh consume, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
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
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
  - id: openwiki-source-ab0bfe1bf79c9d2d04c239e3
    resource: repo://service/sharecfg.go
  - id: openwiki-source-7e21bb6fefc1ec9a53654b23
    resource: repo://web/console/src/app/app.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Storage Rewire & Public Rules Flow

"Rewiring" means moving where the public rule buckets live or where the public
read entry points, then making the routers' `route.rule_set[].url` follow. Both
halves are runtime operations: storage changes hot-swap in-process with no
service restart, and the URL rewrite reuses the existing `POST /router/apply`
channel. This page ties the two together; the low-level storage mechanics are in
[Rule Storage (ShareFS)](../concepts/storage-sharefs.md) and the apply channel in
[Router Config Apply Flow](router-config-apply.md).

## The rewire sequence

```mermaid
flowchart TD
    DLG["share-config dialog"] --> PRB["POST share probe - test candidate without saving"]
    PRB --> SAVE["POST share config - persist to SQLite kv and hot-swap ShareFS"]
    SAVE --> PORT["file listener restarts on the new filesListen"]
    SAVE --> IMP["optional POST share import - copy existing buckets into local mode"]
    SAVE --> PUB["next publish writes through the new channel"]
```

*The share-config gear dialog's path: test a candidate, persist it, hot-swap the
backend and the read-only port, optionally seed a local directory, then publish
through the new channel. No process restart is involved.*

The steps, grounded in `service/sharecfg.go`, `service/files_server.go` and
`service/main.go`:

1. **Probe (test without saving).** `POST /share/probe` builds a candidate
   backend with `shareFSFromConfig()` and runs the same `probeShare()` as the
   health endpoint, without persisting. Blank password fields inherit the stored
   values via `keepStoredPasswords`, so a masked round-trip cannot wipe NAS
   credentials. The dialog's Test button calls this through
   `ShareHealthService.probeWith()`.
2. **Persist + hot-swap.** `POST /share/config` (requires `routerAuth`) normalizes
   the config, keeps stored passwords, writes it to the SQLite `kv` row
   `shareConfig`, then calls `applyShareConfig()`. That function is the single
   install point used both at startup (`main.go` calls
   `applyShareConfig(loadShareConfig())`) and on every save: it stores the config
   under `shareCfgMu`, builds the new backend, atomically replaces the global
   `shareFS` under `shareFSMu`, closes the retired backend, and drops the cached
   subscribe backend so it is rebuilt from the new config on next use. Sessions
   are lazy, so the swap needs no restart and in-flight operations finish on the
   object they already captured.
3. **Hot-restart the read-only port.** The same handler calls
   `filesSrv.apply(c.FilesListen)`. An unchanged address with a live listener is
   a no-op; otherwise the old listener gets a 3 s graceful `Shutdown` before the
   new address is bound. An empty `filesListen` disables the port, and a bind
   failure is only logged — the console keeps running. A failed listener start
   also surfaces on the next save/startup warning; it never aborts the config
   save.
4. **Immediate feedback.** The save response carries `fileOK` / `files` or
   `fileError` from a fresh `currentShareFS().List()` under the new backend, so
   the dialog can refresh the status dot without waiting for the next poll.
5. **Optional import.** `POST /share/import` copies files matching `rsFileRe`
   from the current share into `cfg.Local.Dir` as preparation for switching to
   local mode. Non-bucket entries count as `skipped`; a read failure returns 502
   and a write failure 500 with **no partial rollback** (already-copied files
   remain, re-running overwrites them).
6. **Publish.** Subsequent `POST /publish` calls write through the newly
   installed backend. Note that changing storage alone does **not** rewrite the
   routers' rule URLs — those keep pointing at the previous public entry until
   the rewrite below is applied (or a fetch fails).

If the new share is unreachable, `POST /publish` returns 503 and `/share/health`
goes red; recovery is to re-point the `shareConfig` kv row back (or restore the
prior entry) and save again, which hot-swaps back without a restart.

## /share/health payload contract

`service/share_health.go` defines `probeShare(fs, publicBase, sample)` as the one
function behind `GET /share/health` (current config) and `POST /share/probe`
(candidate config). The console status dot and `scripts/check.sh` both consume
the health payload, so **new storage code must keep this shape accurate**.

| Field | Meaning |
|---|---|
| `ok` | `true` only when **both** the file channel and the public URL pass |
| `file.mode` | `fs.Describe()` — `smb://…`, `sftp://…`, or `local:<dir>` |
| `file.ok` / `file.detail` | file-channel pass flag and the human summary |
| `file.files` | count from `fs.List()` |
| `file.sample` / `file.size` / `file.mtime` | sample document name, byte size and RFC3339 mtime from `fs.Stat()` |
| `file.error` / `file.ms` | failure text (on failure) and elapsed milliseconds |
| `http.url` | the fetched URL: `normalizePublicBase(publicBase) + sample` |
| `http.ok` / `http.status` / `http.size` | pass flag (HTTP 200 **and** non-empty body), status code, body bytes |
| `http.mtime` / `http.error` / `http.ms` | `Last-Modified`, failure text, elapsed milliseconds |
| `public` | the normalized public base |
| `page` | the console `pageDir` |

The two checks are independent:

1. **File channel** — `List()` for the count, then `Stat(sample)` (default
   `rs-tg.srs`, configurable via `HEALTH_SAMPLE` / the `sample` field) for size
   and mtime.
2. **Public URL** — `GET` the base plus sample with a nanosecond `?probe=`
   cache-buster through a dedicated 8 s `healthClient` (separate from the clash
   probe client), body capped at 1 MB. An empty base records "public address not
   configured"; an `http.NewRequest` failure is reported as `error` rather than
   panicking, because `publicBase` is operator-supplied through `/share/config`
   (pinned by `TestProbeShareBadPublicBaseDoesNotPanic`).

`GET /share/health` adds `mode` and `localDir` from the current config for the
top bar and gear. It has no handler-level key check, but it sits behind the
site-wide login gate: `scripts/check.sh` asserts unauthenticated → 401 and, with
a session, 200 plus a valid `file`/`http` structure. In the console,
`ShareHealthService.start()` polls it every 30 s (skipped while the document is
hidden), the `health` signal drives the top-bar dot's text and tooltip, clicking
the dot re-probes immediately, and closing the config dialog after a save
re-probes. The probe is unrelated to router sing-box configuration.

## Rewriting `route.rule_set[].url` across routers

`service/public_rules.go` changes the public entry embedded in router rule URLs.
In the documented deployment, both routers' `config.json` files carry roughly 24
`type=remote` `route.rule_set` entries whose `url` looks like
`https://<public-entry>/rule-set/rs-node.srs`; when the entry changes, all of
them must follow. Two authenticated endpoints (`routerAuth`) do this:

- `GET /public/rules/preview?base=` — read-only. For each configured router,
  `previewPublicBaseOnRouter()` reads the config via `remoteReadConfig()` and
  reports `{host, name, ok, changes, sample}` (up to three old→new samples; no
  `sample` field when there are no changes). A per-router read or parse failure
  sets `ok:false` and an `error` without affecting other routers. A missing
  `base` falls back to `currentShareCfg().PublicBase`.
- `POST /public/rules/apply {base, hosts?, confirm:true}` — requires
  `confirm:true`, and `hosts` narrows the target set (default: all configured
  routers). Routers are processed independently, so one failure does not block
  the others.

`rewriteRuleSetURLs()` is the shared rewrite primitive. `normalizePublicBase()`
turns a bare domain into a rule path ending in `/rule-set/`, and each `remote`
set's `url` becomes `newBase + ruleSetFilename(oldUrl, tag)`:

- the filename keeps the **old URL's last segment** (bucket files do not move),
  falling back to `<tag>.srs` when the old URL has no filename;
- `local` / `inline` sets are left untouched;
- a set whose new URL equals the old one is skipped and not counted;
- output is 2-space-indented JSON with a trailing newline, matching the
  `/router/apply` convention.

```mermaid
sequenceDiagram
    participant DLG as share-config dialog
    participant API as public_rules handlers
    participant RT as router
    DLG->>API: GET public rules preview with base
    API->>RT: remoteReadConfig per router
    RT-->>API: current config.json
    API-->>DLG: per-router change count and samples
    DLG->>API: POST public rules apply with base and confirm true
    API->>RT: remoteReadConfig and sha256Hex
    API->>API: rewriteRuleSetURLs remote entries only
    alt no changes
        API-->>DLG: changed false, no restart
    else changes
        API->>RT: remoteApplyConfig with expectSha
        RT-->>API: APPLIED or rollback marker
        API->>API: logApplyWrap writes apply_log
        API-->>DLG: changed and log
    end
```

*Preview is read-only; apply reuses the `/router/apply` SSH channel and writes an
`apply_log` row only when something actually changed.*

`applyPublicBaseToRouter()` hands the rewritten text to `remoteApplyConfig()`
with `expectSha` computed from the just-read content, so the same
backup → `sing-box check` → atomic replace → restart → health → failure-rollback
orchestration as `POST /router/apply` applies (see
[Router Config Apply Flow](router-config-apply.md)). A sha mismatch is a `STALE`
conflict; `changed=false` (no URL difference) returns early and **skips the
restart** entirely. Each successful rewrite is recorded through
`logApplyWrap()` into `apply_log` with before/after sha, backup path and elapsed
ms, for forensics.

The console exposes these as `publicRulesPreview()` and `publicRulesApply()` on
`ShareHealthService` (the latter posts `confirm:true`); the gear dialog previews
first, asks for confirmation, and warns that applying restarts sing-box with
about one second of interruption.

## Failure coupling

Storage mode and the rules rewrite share the health surface but fail
independently. A broken file channel makes `/publish` return 503 before anything
is compiled or written, turns the file half of `/share/health` red, and shows a
`fileOK:false` on save — but it does not by itself change what routers pull.
Because a rewrite is a separate, confirmed action, routers keep pulling the old
public entry (and its old bucket files) until the URLs are rewritten or a fetch
actually fails. The status dot surfaces the file and public channels distinctly
(`file` vs `http`), so a green file channel with a red public URL points at the
entry point or reverse proxy rather than at shared storage. The :9098 read-only
port, including `/subscribe/`, is a third surface with its own minimal
`GET /health`.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap and two-port split in detail.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `shareConfig` kv record and `apply_log`.
- [Router Config Apply Flow](router-config-apply.md) — the rewrite's write channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload.
- [Subscription Composition](subscription-composition.md) — the `/subscribe/` files served on the same read-only port.
