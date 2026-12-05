---
type: workflow
title: Storage Rewire & Public Rules Flow
description: What happens when the NAS/rule entry point changes — probing and importing bucket files, hot-swapping ShareFS config, /share/health as the status-dot source, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
sources:
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-52ccdf5cb207acab40fa1708
    resource: repo://service/equivalence_test.go
  - id: openwiki-source-1f65b80dbd8aaedf1f6415a3
    resource: repo://service/files_server.go
  - id: openwiki-source-a4c8e8dabedfe8f542cfc617
    resource: repo://service/files.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Storage Rewire & Public Rules Flow

Two things change together when the rule entry point moves: **where the
bucket files live** (the `ShareConfig` stored in SQLite, materialized as a
live `ShareFS` backend) and **the public URL that routers fetch** (the
`route.rule_set[].url` values in each router's `config.json`). The storage
side hot-swaps in-process with no service restart; the URL side is a
separate, explicitly confirmed write through the router apply channel.
They meet at the `/share/health` status dot.

## The rewire sequence

```mermaid
flowchart TD
    DLG["gear dialog loads masked config via GET share config"] --> PRB["POST share probe - probeShare on candidate config, no save"]
    PRB --> SAVE["POST share config - keepStoredPasswords, save SQLite kv shareConfig"]
    SAVE --> SWAP["applyShareConfig - atomically swap global shareFS, drop subscribe cache"]
    SWAP --> PORT["filesSrv.apply FilesListen - hot restart read-only port"]
    SAVE --> IMP["before switching to local: POST share import copies rsFileRe buckets into local dir"]
    IMP --> SAVE
    SAVE --> PUB["next POST publish writes through the new channel"]
    PUB --> HEA["share health re-probe - file and public channels refreshed"]
```

*Test → persist → hot swap (no service restart). `applyShareConfig`
normalizes and stores the config under `shareCfgMu`, swaps the global
`shareFS` reference under `shareFSMu`, closes the old backend, and drops
the cached subscribe backend so it rebuilds lazily on next use; because
backends connect lazily, in-flight operations finish on the old object.
`POST /share/config` additionally hot-restarts the read-only file port via
`filesSrv.apply(FilesListen)` (an unchanged address is a no-op; a bind
failure is only logged), then returns an immediate `List` probe as
`fileOK`/`files`/`fileError` so the dialog can refresh the dot.*

Switching **to local mode** has an extra preparatory step: `POST
/share/import` copies `rsFileRe`-matching bucket files from the current
share into `Local.Dir` — run it *before* saving `mode=local`, since it
reads from the currently active backend. It returns `502` on a source
read failure and `500` on a write failure, with **no partial rollback**
(already-copied files stay). `GET /share/config` echoes only `passSet`
booleans for passwords; a blank password on save or probe inherits the
stored value through `keepStoredPasswords`.

## /share/health payload contract

`probeShare` is the single health function behind both `GET /share/health`
(current config) and `POST /share/probe` (candidate config from the gear's
Test button, built by `shareFSFromConfig` and never persisted). It checks
two independent channels and sets `ok = file.ok && http.ok`:

| Field | Source | Meaning |
|---|---|---|
| `file.mode` / `ok` / `detail` | `ShareFS.Describe()`, `List()`, `Stat(sample)` | backend description, reachability, human-readable summary (`N files · sample <name> <size>B`) |
| `file.files` / `sample` / `size` / `mtime` / `ms` / `error` | `List()` count, `Stat()` size + modtime, timed probe | file-channel detail; `sample` defaults to `rs-tg.srs` |
| `http.url` / `ok` / `status` / `size` / `mtime` / `ms` / `error` | `GET ${PUBLIC_BASE}/rule-set/<sample>` | public read path; `ok` requires **200 and a non-empty body** |
| `public` / `page` | normalized `PublicBase` / `pageDir` | configured entry point and served page dir |
| `ok` | `file.ok && http.ok` | overall status |
| `mode` / `localDir` | added by `handleShareHealth` | current mode and local directory for the dot/tooltip |

The public URL request carries a nanosecond `?probe=` cache-buster and
`Cache-Control: no-cache`, uses a dedicated 8-second client, caps the body
at 1 MB, and records `Last-Modified` as `mtime`. An invalid `PUBLIC_BASE`
is reported as an error rather than panicking. The handler itself adds no
auth, but these endpoints sit behind the site-wide `loginGate`: the
console's `probe()` relies on its session cookie, while the gear's config,
probe, import, and rules calls send an `X-Vault-Key` header.

The console polls `/share/health` every 30 seconds (skipping calls while
the document is hidden) and re-probes immediately when the status dot is
clicked or the gear closes with `changed=true`. The top-bar dot is
computed from `file.ok` and `http.ok` and names the channels separately
(e.g. `存储 · SMB ✓ 47 文件 · HTTP 200`); the hover tooltip expands both.
`scripts/check.sh` consumes the same payload — it first asserts an
unauthenticated `401`, then a logged-in `200`, then that `file` and `http`
are present and both `ok`. **New storage code must keep this shape
accurate for both the dot and `check.sh`.**

## public_rules.go — rewriting the rule URLs

Each router's `config.json` carries `route.rule_set` entries with
`type=remote` whose `url` embeds the public entry point. `normalizePublicBase`
turns a bare host into a full rule path ending in `/` (e.g.
`https://x.com` → `https://x.com/rule-set/`). `rewriteRuleSetURLs`
then rewrites each `type=remote` entry:

- **Only `type=remote` entries change** — `local`/`inline` rule sets are
  left untouched.
- The **filename is the old URL's last segment**, so buckets do not move;
  when the old URL has no filename it falls back to `<tag>.srs`.
- A new URL equal to the old one is **skipped and not counted**, making the
  rewrite idempotent (pinned by `TestRewriteRuleSetURLs`).
- Output is normalized to 2-space indent plus a trailing newline, matching
  the `/router/apply` convention.

The two endpoints wrap this:

- `GET /public/rules/preview?base=` — read-only. `base` defaults to the
  stored `PublicBase` (`400` if neither is set). For each configured
  router it reads the live config, rewrites in memory, and reports
  `changes` plus up to three `old → new` samples, or an `error` for that
  router without blocking the others.
- `POST /public/rules/apply {base, hosts?, confirm:true}` — **`confirm:true`
  is required** (`400` otherwise); `hosts` defaults to all configured
  routers. For each router it re-reads the config, computes `sha256Hex(cur)`
  as `expectSha`, and calls `remoteApplyConfig` — the same backup →
  `sing-box check` → atomic replace → restart → health → automatic
  rollback channel as `/router/apply`, guarded by the optimistic lock.
  When the rewrite yields **zero changes** it returns `ok:true,
  changed:false` and **skips the apply/restart entirely**. A single
  router's failure does not stop the others. Every actual apply is
  recorded in `apply_log` via `logApplyWrap` for forensics.

In the gear dialog, 预览规则改写 (preview) fills the per-router change
list; 写入路由器规则 (apply) is gated on a non-zero preview total and asks
for confirmation, warning of roughly 1 second of downtime because
sing-box restarts.

## Failure coupling

Storage mode and rules rewrite share the health surface, but their
failure blast radii differ:

- A **broken file channel blocks publishing**: after request validation
  but before compiling/writing, `POST /publish` calls
  `currentShareFS().List()` and returns **503 "share 不可用"**, so a broken
  NAS never produces a half-published bucket.
- **Existing router pulls keep working until their next fetch fails**:
  the rewrite only changes config URLs; it does not move or delete the
  already-published bucket files, and the read-only file port / NAS static
  site keep serving whatever files exist. Routers re-fetch remote rule
  sets on the order of ~60 s, so they continue on the last good copy until
  a fetch actually hits the broken channel.
- The **status dot surfaces both channels distinctly** (file vs public),
  so a file-channel outage with a healthy public URL renders as
  `文件 ✗ / HTTP ✓` rather than a single opaque failure.

## Focused tests

- `TestRewriteRuleSetURLs` / `TestRewriteRuleSetURLsBadJSON` in
  `service/equivalence_test.go` pin remote-only rewriting, filename
  inheritance, the `<tag>.srs` fallback, unchanged skip, local untouched,
  trailing newline, idempotence, and bad-JSON handling.
- `TestKeepStoredPasswords` pins the blank-password-inherits contract.
- `service/sharecfg_test.go` covers subscribe-directory derivation and
  the `SUBSCRIBE_SUBDIR` / `SUBSCRIBE_STORE_PATH` overrides that follow a
  re-pointed share.
- `scripts/check.sh` asserts the `/share/health` status codes and payload
  structure end to end.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap and backend implementation.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `shareConfig` kv record and `apply_log`.
- [Router Config Apply Flow](router-config-apply.md) — the rewrite's write channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload.
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what the bucket files contain.
