---
type: workflow
title: Storage Rewire & Public Rules Flow
description: What happens when the NAS/rule entry point changes — probing and importing bucket files, hot-swapping ShareFS config, /share/health as the status-dot source, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-a475c77c0ae00ec13d0bb669
    resource: repo://service/public_rules.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-2c165278eeb3d2f159ad83ff
    resource: repo://service/router_config_write_test.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-6d8e4335a0a37193f1c51c83
    resource: repo://service/share_health.go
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

# Storage Rewire & Public Rules Flow

Changing the NAS/rule entry point moves two coupled things: the storage
backend (where bucket files live and how they are served publicly) and the
`route.rule_set[].url` values in router configs that embed the public entry.
This page covers the probe → import → hot-swap sequence, the `/share/health`
contract that drives the console status dot, and the preview/apply URL rewrite.

## The rewire sequence

```mermaid
flowchart TD
    DLG["share-config dialog"] --> PRB["POST share probe - test candidate without saving"]
    PRB --> SAVE["POST share config - persist to SQLite kv and hot-swap ShareFS"]
    SAVE --> PORT["file listener restarts on the new filesListen"]
    SAVE --> IMP["optional POST share import - copy existing buckets into local mode"]
    SAVE --> PUB["next publish writes through the new channel"]
```

*Figure: Test a candidate, persist it (hot-swapping ShareFS and the file
listener), import buckets when moving to local, then publish through the new
channel.*

Test → persist → hot swap happens **without a service restart**: backends
connect lazily, so in-flight operations finish on the old object. `POST
/share/config` also returns an immediate `List()` probe (`fileOK`/`files`/
`fileError`) so the gear can refresh the dot in place. If the new share is
unreachable, `POST /publish` returns 503 and `/share/health` goes red. Unlike
router apply, storage config has **no automatic rollback** — recovery means
re-saving the prior config into the SQLite `shareConfig` key. (See
[Rule Storage (ShareFS)](../concepts/storage-sharefs.md) for the backend
interface and [SQLite Persistence](../concepts/persistence-sqlite.md) for the
kv record.)

## Storage config endpoints and the hot-swap

The gear dialog (`web/console/src/app/share-config.ts`) drives four endpoints
from `share-health.service.ts`, all with an `X-Vault-Key` header:

- `GET /share/config` — masked config: passwords are never echoed, only
  `passSet` booleans, plus `file: dbFile()`.
- `POST /share/config` — `routerAuth`; `keepStoredPasswords` makes a blank
  password keep the stored value; saves the config to SQLite kv, calls
  `applyShareConfig`, hot-restarts the read-only file listener via
  `filesSrv.apply(c.FilesListen)`, then returns the immediate probe.
- `POST /share/probe` — `routerAuth`; runs `probeShare` against a **candidate**
  config built by `shareFSFromConfig` without persisting it (the "Test"
  button), sharing the `keepStoredPasswords` rule so a masked round-trip
  cannot wipe NAS credentials.
- `POST /share/import` — `routerAuth`; copies `rsFileRe`-matching bucket files
  from the current share into `cfg.Local.Dir` as preparation for switching to
  `local` (502 on read failure, 500 on write failure, no partial rollback).

`applyShareConfig` is the single install point used at startup
(`applyShareConfig(loadShareConfig())`) and on save: it normalizes and stores
the config under `shareCfgMu`, builds the new `ShareFS`, atomically replaces the
global `shareFS` reference under `shareFSMu`, closes the old backend, and drops
the cached subscribe backend so it is rebuilt from the new config on next use.
The file listener's `apply` is a no-op when the address is unchanged and a
server is live; otherwise the old listener is shut down within 3 s and the new
one bound (a bind failure is only logged, the main service is unaffected).
(`service/sharecfg.go`, `service/files_server.go`, `service/main.go`)

## /share/health payload contract — load-bearing

`probeShare(fs, publicBase, sample)` in `service/share_health.go` is the single
implementation behind both `GET /share/health` (current config) and `POST
/share/probe` (candidate). **New storage code must keep this contract
accurate** — the console top-bar status dot and `scripts/check.sh` both consume
it. It returns `{ok, file, http, public, page}`, and `/share/health` adds
`mode` (`cfg.Mode`) and `localDir` (`cfg.Local.Dir`):

- `ok` — true only when **both** channels pass; `public` — normalized public
  base; `page` — `pageDir`.
- `file` — `mode` (`fs.Describe()`, e.g. `smb://...` or `local:...`), `ok`,
  `detail`, `files` (`len(List())`), `sample` (default `rs-tg.srs`), `size` and
  `mtime` (`Stat(sample)`, RFC3339), optional `error`, `ms`. A failed `List()`
  or `Stat()` leaves `ok` false with an `error` string.
- `http` — `url` (`publicBase + sample`), `ok`, `status`, `size`, `ms`, optional
  `mtime` (`Last-Modified`) and `error`. It is `GET ${PUBLIC_BASE}/rule-set/<sample>`
  with a nanosecond `?probe=` cache-buster and `Cache-Control: no-cache`,
  through a dedicated 8-second client; the body is capped at 1 MB and `ok`
  requires HTTP 200 with a non-empty body. An invalid `publicBase` is captured
  as an `error` rather than panicking.

The file half is `ShareFS.List()` then `Stat(sample)`; the HTTP half is a real
public read of the sample `.srs`. The probe is **independent of router
sing-box config** — it checks only the file channel and the public read link.
The console `ShareHealthService` fetches `/share/health` as its `health`
signal, polls every 30 s (skipping while the tab is hidden), and re-probes on
click; `App.statusText`/`statusTitle` render the mode, file count and HTTP
status (`web/console/src/app/share-health.service.ts`,
`web/console/src/app/app.ts`). `scripts/check.sh` asserts unauthenticated
`/share/health` → 401 and, with `LOGIN_PW` set, validates that `file` and
`http` exist and both `ok` flags are true; `scripts/mock_clash.mjs` returns a
sample payload for frontend development.

## public_rules.go — rewriting the rule URLs

Two routers' `config.json` carry about 24 `type=remote` `route.rule_set`
entries whose `url` embeds the public entry. `normalizePublicBase` treats the
`base` as a path (not a filename), appending `/rule-set/` when a bare domain
or `/` is given; both endpoints default `base` to the current
`currentShareCfg().PublicBase` when it is omitted, tying the rule rewrite to
the storage config above.

- `GET /public/rules/preview?base=` — read-only. For each configured router it
  reads the config (`remoteReadConfig`) and dry-runs `rewriteRuleSetURLs`,
  returning per-router `changes` counts and up to three `sample` old→new
  entries; a read/parse failure is isolated to that router as
  `ok:false, error`. No config is written.
- `POST /public/rules/apply {base, hosts?, confirm:true}` — requires
  `confirm:true`; `hosts?` restricts the target routers (default all). Per
  router it re-reads the config, rewrites it, and calls `remoteApplyConfig`
  with `expectSha` derived from the just-read content (optimistic lock → 409
  STALE if the router changed meanwhile). A per-router failure does not block
  the others.

`rewriteRuleSetURLs` only touches `type=remote` sets: the new URL is
`base + last-segment-of-old-url` so bucket filenames never move (fallback
`<tag>.srs` when the old URL has no filename); unchanged URLs are skipped;
`local`/`inline` sets are untouched. Apply reuses the standard
backup → `sing-box check` → atomic replace → restart → health → failure
rollback channel, and **skips the restart when `changed=false`**. Only a
successful, actually-changed apply calls `logApplyWrap` into `apply_log`
(no-change and failed applies are not logged). The restart causes about 1 s of
disruption, which the console confirms before writing.

```mermaid
sequenceDiagram
    participant UI as Gear dialog
    participant SV as share-health.service
    participant GO as public_rules.go
    participant RT as Routers
    UI->>SV: previewRules with base
    SV->>GO: GET public rules preview with base
    GO->>RT: read config per router
    GO->>GO: rewriteRuleSetURLs dry run
    GO-->>SV: per router counts plus samples
    SV-->>UI: hosts preview
    UI->>SV: applyRules after confirm
    SV->>GO: POST public rules apply with base and confirm
    GO->>RT: read config and compute sha
    GO->>GO: rewriteRuleSetURLs
    GO->>RT: remoteApplyConfig check backup replace restart health
    RT-->>GO: APPLIED or rollback marker
    GO->>GO: logApplyWrap records changed applies
    GO-->>SV: per router results
    SV-->>UI: hosts applied
```

*Figure: Preview is read-only; apply rewrites each router's remote rule_set
URLs through the shared apply channel and records changed applies in
apply_log.*

## Failure coupling and rollback

Storage mode and rules-rewrite share the health surface but not the same
recovery path. A broken file channel blocks publishing (503 from
`POST /publish`'s `List()` gate) while existing router pulls keep serving the
last-fetched files until their next refresh fails; the status dot surfaces the
two channels distinctly (`file` vs `http`), and the health probe is unrelated
to router sing-box config. Router-side config writes are atomically replaced
and auto-rolled-back on a failed health check by the shared apply channel;
storage config changes are not auto-rolled-back and must be re-saved. Applying
a new public base only rewrites URLs — buckets do not move, so a wrong `base`
manifests as routers pulling the wrong path, recoverable by previewing and
re-applying the correct base. (`service/publish.go`, `service/share.go`,
`service/router_ssh.go`)

## Operational checks and focused tests

There is no dedicated Go unit test for `rewriteRuleSetURLs` or `probeShare`;
the rewrite is exercised through the shared apply channel, whose script shape
is pinned by `TestWriteScriptKeySteps` in `service/router_config_write_test.go`
(backup before install, atomic `cp`+`chmod`+`mv`, sha recheck, and explicitly
**no** restart for the no-restart variant). `service/sharecfg_test.go` pins the
sibling subscribe-directory derivation and overrides
(`TestSubscribeShareConfigSibling`, `TestSubscribeShareConfigOverrides`,
`TestSiblingPath`), which the hot-swap invalidation relies on. End-to-end
assertions for the `/share/health` payload live in `scripts/check.sh` and the
frontend mock in `scripts/mock_clash.mjs`. When changing the probe or rewrite,
update those consumers together so the payload contract stays intact.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap implementation.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the kv record and apply_log.
- [Router Config Apply Flow](router-config-apply.md) — the rewrite's write channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload.
