---
type: workflow
title: Storage Rewire & Public Rules Flow
description: What happens when the NAS/rule entry point changes — probing and importing bucket files, hot-swapping ShareFS config, /share/health as the status-dot source, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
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
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Storage Rewire & Public Rules Flow

This page follows the operator flow for moving the rule-bucket entry point: where
the files live (`ShareConfig`), and the public read-only URL baked into router
rule sets (`route.rule_set[].url`). The two are separate changes that share one
health surface. Storage config changes hot-swap in-process with no restart;
rule-URL changes go through the same SSH apply channel as any other router
config edit. Storage passwords are never echoed — config reads expose only a
`passSet` flag.

## The rewire sequence

```mermaid
sequenceDiagram
    participant UI as Console gear dialog
    participant API as POST /share/config
    participant DB as SQLite kv
    participant SW as applyShareConfig
    participant FILE as filesSrv.apply
    UI->>API: config payload with auth headers
    API->>API: keepStoredPasswords then normalizeShareConfig
    API->>DB: saveShareConfig shareConfig
    API->>SW: normalize store cfg replace global shareFS close old invalidate subscribe cache
    API->>FILE: hot-restart read-only listener if filesListen changed
    API->>API: List probe as fileOK files fileError
    API-->>UI: saved masked config plus probe
    UI->>UI: dialog close with changed triggers re-probe of /share/health
```

*Save path: persist to SQLite, hot-swap the backend and file listener, and
return an immediate file-channel probe — no service restart.*

The dialog also supports **test-before-save** and **import-before-switch**:

- `POST /share/probe` builds a candidate backend with `shareFSFromConfig` and
  runs `probeShare` against it **without persisting** (the "Test" button). Like
  save, blank password fields inherit the stored value via
  `keepStoredPasswords`.
- `POST /share/import` copies `rsFileRe`-matching bucket files from the current
  share into `Local.Dir` as preparation for switching to local mode. It is fail
  fast: a read failure returns 502, a write failure 500, and already-copied
  files are kept (no half-way rollback).

The storage config lives in the SQLite `kv` table under key `shareConfig` and is
applied at startup via `applyShareConfig(loadShareConfig())`. A missing or
unparseable row falls back to env/default values; the legacy
`/etc/vault-edit/share.json` is imported only once on first startup. Nothing in
this flow rewrites router config — publishing after a rewire simply uses the new
backend, and a broken one makes `/publish` fail closed with 503 before it
compiles or writes anything.

## /share/health payload contract

`probeShare` (`service/share_health.go`) is the one probe function behind both
`GET /share/health` (current config) and `POST /share/probe` (candidate config).
It checks two **independent** channels and reports a single `ok` only when both
pass:

| Field | Source | Meaning |
|---|---|---|
| `file` | `ShareFS.Describe()` / `List()` / `Stat(sample)` | `mode`, `files` count, sample size/mtime, `ok`, `detail`, `error`, `ms`. Sample defaults to `rs-tg.srs`. |
| `http` | `GET <publicBase>/rule-set/<sample>` | `url`, `status`, `size`, `ms`, `mtime` (Last-Modified), `ok`, `error`. `ok` needs HTTP 200 with a non-empty body. |
| `ok` | conjunction | `file.ok && http.ok`. |
| `public`, `page` | config / server | normalized public base and the page directory. |
| `mode`, `localDir` | added by `handleShareHealth` only | display hints for the top bar and gear. |

The public fetch uses a dedicated 8-second client (`healthClient`), a
nanosecond `?probe=` cache-buster, `Cache-Control: no-cache`, and a 1 MB body
cap. An invalid `publicBase` is reported as an `http.error` rather than
panicking the status dot; an empty one is reported as "not configured".

Consumers: `ShareHealthService` (console) polls `/share/health` every 30 s as
the top-bar status dot source, re-probes immediately when the dot is clicked or
when the gear dialog closes with `changed=true`, and types the response as
`{ ok, file, http, public, page }`. `scripts/check.sh` parses the same `file`
and `http` objects to assert both channels during deployment checks. Keep this
payload shape stable when changing storage code.

**Auth nuance:** `handleShareHealth` has no handler-level auth (read-only, no
secrets), but it sits behind the `:9099` site-wide login gate. `check.sh`
asserts an unauthenticated `/share/health` returns 401 and a keyed or logged-in
one returns 200. All config/probe/import/public-rules calls carry the console's
vault headers (session cookie or `X-Vault-Key`).

## public_rules.go — rewriting the rule URLs

Two routers' configs carry ~24 `type=remote` `route.rule_set` entries whose
`url` embeds the public entry point. When the entry changes, the console's gear
dialog previews then applies the rewrite. Both endpoints are auth-gated and
accept a `base` (a public rule path); when omitted, `currentShareCfg().PublicBase`
is used.

### Preview — `GET /public/rules/preview?base=`

`previewPublicBaseOnRouter` reads each configured router's `config.json`, tries
the rewrite in memory, and returns a per-host item: `ok`, `name`, `changes`
(count) and up to three `sample` `tag`/`from`/`to` entries. A read or parse
failure on one router sets `ok=false` + `error` for that host without blocking
the others. The handler returns `{ ok: true, base, hosts }`, read-only. `base`
is normalized so a bare domain becomes `.../rule-set/`.

### Rewrite rules

`rewriteRuleSetURLs` only touches `type=remote` entries:

1. The new `url` is `normalizePublicBase(base)` plus the old URL's **last path
   segment** — the bucket filename does not move when the entry point changes.
2. If the old URL has no filename, it falls back to `<tag>.srs`.
3. If old and new URLs are identical the entry is skipped and not counted.

`local`/`inline` rule sets are untouched. Output is re-marshalled with 2-space
indentation and a trailing newline (matching the `/router/apply` convention).
The rewrite is **idempotent** — applying it twice yields zero changes — and bad
JSON returns a "parse failed" error rather than silently rewriting nothing
(`TestRewriteRuleSetURLs`).

### Apply — `POST /public/rules/apply {base, hosts?, confirm}`

Apply requires `confirm=true` and, optionally, a `hosts` list (default: all
configured routers). For each target `applyPublicBaseToRouter`:

1. Read the current config verbatim via `remoteReadConfig`.
2. Run `rewriteRuleSetURLs`; if `n == 0`, report `ok=true, changed=false` and
   **do not write or restart**.
3. Otherwise use the just-read content's `sha256` as `expectSha` and call
   `remoteApplyConfig` — the same backup → `sing-box check` → atomic replace →
   restart → health-check → auto-rollback channel used by `POST /router/apply`.
   A concurrent edit between read and write trips the optimistic lock (STALE),
   so the caller must refresh and retry. A failed health check is
   auto-restored from the `config.json.bak-<ts>-before-apply` backup.
4. On a successful write, `logApplyWrap` records `changed`, before/after sha,
   backup path, and elapsed `ms` in the SQLite `apply_log` table.

Per-host failures are returned in the `hosts` results without aborting other
routers. The console warns that a real apply restarts sing-box (~1 s of
interruption) and rolls back automatically on failure; its "apply" button
refuses to run unless the preview reported at least one change.

```mermaid
flowchart TD
    A["POST /public/rules/apply confirm true"] --> B["for each target host"]
    B --> C["remoteReadConfig current config"]
    C --> D["rewriteRuleSetURLs"]
    D --> E{"changes > 0"}
    E -- no --> F["changed=false no write no restart"]
    E -- yes --> G["remoteApplyConfig with expectSha from current"]
    G --> H{"sing-box check and health pass"}
    H -- yes --> I["APPLIED changed=true log apply_log"]
    H -- no --> J["auto restore backup then restart or STALE 409"]
```

*Apply path: per-host rewrite gated on a real change, then the shared
restart-bearing apply channel with optimistic locking and rollback.*

## Failure coupling

Storage and URL rewriting share the health surface but fail differently. A
broken file channel makes `/publish` return 503 and turns the `file` half of
`/share/health` red; existing router pulls keep working from the NAS until
their next fetch actually fails. A bad public URL turns only the `http` half
red — rule files may still be published normally, but routers cannot fetch
them through the public entry. Rollback for storage is to re-point the
`shareConfig` kv record to the prior entry (or restore its backup); rollback
for a rule rewrite is the router config backup restored automatically by
`remoteApplyConfig`, with `apply_log` recording the event.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap implementation.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the kv record and `apply_log`.
- [Router Config Apply Flow](router-config-apply.md) — the rewrite's write channel.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload.
