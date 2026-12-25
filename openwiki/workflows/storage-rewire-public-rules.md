---
type: workflow
title: Storage Rewire & Public Rules Flow
description: What happens when the NAS/rule entry point changes — probing and importing bucket files, hot-swapping ShareFS config, /share/health as the status-dot source, and rewriting route.rule_set[].url across routers via preview/apply.
tags: [storage-rewire, public-rules, hot-swap, health-probe, url-rewrite]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-f9fafda300b014057921ac73
    resource: repo://scripts/check.sh
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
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
  - id: openwiki-source-0d495793d27d341f2eed2ca7
    resource: repo://web/console/src/app/share-config.ts
  - id: openwiki-source-f48df4d1d81e46a08f11469d
    resource: repo://web/console/src/app/share-health.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Storage Rewire & Public Rules Flow

Two runtime changes share one mental model: the **storage backend** (where the bucket
files live) and the **public entry** (the URL that serves them). Neither requires
restarting the service — the storage side hot-swaps an in-process backend, the public
side rewrites router configs through the normal config-apply channel. Both are
surfaced by the same health payload, which is what makes them coupled.

## The rewire sequence

```mermaid
flowchart TD
    DLG["share-config dialog"] --> PRB["POST share probe - test candidate without saving"]
    PRB --> SAVE["POST share config - persist to SQLite kv and hot-swap ShareFS"]
    SAVE --> PORT["file listener restarts on the new filesListen"]
    SAVE --> IMP["optional POST share import - copy existing buckets into local mode"]
    SAVE --> PUB["next publish writes through the new channel"]
```

*Test → persist → hot swap (no service restart). If the new share
is unreachable, `/publish` returns 503 and `/share/health` goes red;
rollback = re-point the kv config back or restore the prior entry.*

### 1. Probe a candidate config — `POST /share/probe`

`handleShareProbe` (`service/sharecfg.go`) takes a candidate `ShareConfig`, runs
`keepStoredPasswords` against the *current* config so blank password fields inherit
the stored ones, builds a throwaway backend with `shareFSFromConfig`, closes it with
`defer fs.Close()`, and runs `probeShare(fs, c.PublicBase, c.Sample)`. Nothing is
written: no kv row, no backend swap, no listener change. The response is the same
shape as `/share/health` plus `mode`, which is why the console can render probe
results with the same component it uses for the status dot.

### 2. Persist and hot-swap — `POST /share/config`

`handleShareConfigSet` is the whole rewire, in order:

1. `keepStoredPasswords(normalizeShareConfig(req.Config), old)` — blank `smb.pass` /
   `sftp.pass` keep the stored values; `normalizeShareConfig` fills empty fields from
   `defaultShareConfig()` (the env/default layer) and normalizes `publicBase`.
2. `saveShareConfig` — one JSON blob into the SQLite `kv` table under key
   `shareConfig`. Failure here returns 500 and nothing is swapped.
3. `applyShareConfig(c)` — the hot swap: normalize and store the config under
   `shareCfgMu`, construct a fresh `ShareFS` from it, swap the global `shareFS`
   reference under `shareFSMu`, then `Close()` the old backend. It also drops the
   cached subscription backend (`subscribeFS` / `subscribeFSDesc`) and closes it, so
   the sibling `subscribe` directory is re-derived from the new connection parameters
   on next use.
4. `filesSrv.apply(c.FilesListen)` — hot restart of the separate read-only files
   listener (`:9098` by default). A bind failure is logged only; it never fails the
   save and never takes the console port down.
5. An immediate `currentShareFS().List()` probe whose result is returned as
   `fileOK` / `files` / `fileError`, so the dialog can refresh the status dot without
   a second round trip. The response also carries `saved: true`, `mode`, and the
   re-masked `config`.

Because the whole config object is replaced atomically, a rewire is all-or-nothing at
the backend level: either the new `ShareFS` is installed or the old one stays.

### 3. Import buckets to the local directory — `POST /share/import`

Preparing to switch to `local` mode means the bucket files must exist on this host
first. `handleShareImport` lists the *current* backend, copies every entry whose name
matches `rsFileRe` (`^(rs-[a-z0-9-]+|bard-domains)\.(json|srs)$`) into
`cfg.Local.Dir`, and counts everything else (directories, stray files) as `skipped`.
It reads `Local.Dir` from the **persisted** config, not from any unsaved dialog form —
so the local directory must be saved before importing. Failures are immediate and
unwound: 502 when the source share cannot be listed or a file cannot be read, 500
when a file cannot be written; files already copied stay copied (no half-way
rollback). The response is `{ok, copied, skipped, dir, hint}`.

### Startup path and rollback

`main` calls `applyShareConfig(loadShareConfig())` before serving, then
`filesSrv.apply(FilesListen)`, then a `List()` probe that only logs a warning. Config
resolution order is SQLite `kv` → `defaultShareConfig()` (env vars such as
`SHARE_MODE`, `SMB_*`, `SFTP_*`, `SHARE_LOCAL_DIR`, `PUBLIC_BASE`, `FILES_LISTEN`,
`HEALTH_SAMPLE`); the legacy `/etc/vault-edit/share.json` is only a first-start
migration source when the kv row is absent.

Rollback of a bad rewire is another `POST /share/config` with the previous values.
Note the asymmetry: `GET /share/config` never echoes passwords (only `passSet`
booleans), so restoring a backend that needs credentials requires re-entering the
password — the stored one is still in SQLite until overwritten, but it is not
readable back through the API.

## `/share/health` payload contract

`probeShare` (`service/share_health.go`) is the single implementation behind
`GET /share/health` (live config) and `POST /share/probe` (candidate config).

| Field | Content |
|---|---|
| `ok` | `file.ok && http.ok` — both halves must pass |
| `file.mode` | `ShareFS.Describe()` (e.g. `smb://<nas>/<share>/<subdir> (user=guest)`) |
| `file.ok`, `file.files`, `file.sample`, `file.size`, `file.mtime` | `List()` count plus `Stat(sample)` size and mtime; `detail` is a human string like `N 个文件 · 样本 <sample> <n>B` |
| `file.error`, `file.ms` | first failure text (List or sample Stat), elapsed ms |
| `http.url`, `http.status`, `http.size`, `http.mtime`, `http.ok` | the public `GET <publicBase><sample>?probe=<unix-nanos>` result; `ok` needs status 200 **and** a non-empty body; `mtime` is `Last-Modified` |
| `http.error`, `http.ms` | request/parse failure text, elapsed ms |
| `public`, `page` | normalized public base and the console page directory |
| `mode`, `localDir` | added by `handleShareHealth` only, for the dialog and status dot |

Probe details that are part of the contract: `sample` defaults to `rs-tg.srs`; the
request goes through `healthClient` (8 s timeout) with `Cache-Control: no-cache` and
the body is capped at 1 MB; a malformed `publicBase` (it is user-editable and stored
in SQLite) becomes `http.error` instead of panicking the handler; an empty base
yields `公网地址未配置（PUBLIC_BASE）`.

Consumers that depend on this exact shape:

- **Console status dot** — `ShareHealthService.start(30000)` polls `GET /share/health`
  every 30 s (skipping ticks while `document.hidden`), clicking the dot re-probes
  immediately, and closing the config dialog after a save re-probes once. `app.ts`
  renders the label from `file.mode` / `file.ok` / `file.files` and
  `http.ok` / `http.status`, and the tooltip from `file.detail` / `file.ms` /
  `http.url` / `http.size` / `http.ms`. A failed HTTP call is folded into a synthetic
  all-red payload rather than left as `null`.
- **`scripts/check.sh`** — asserts `/share/health` is 401 unauthenticated and 200
  after login, then parses the JSON and **fails the run** unless both `file.ok` and
  `http.ok` are true (printing mode, file count, sample size, status code, bytes and
  timings).

New storage or public-entry code must keep both halves accurate: the status dot is
the operator's only always-on signal, and `check.sh` treats it as a release gate.

## `public_rules.go` — rewriting the rule URLs

Router configs carry many `type: "remote"` rule-set entries whose `url` embeds the
public entry point (`https://<public-entry>/rule-set/<bucket>.srs`). When the entry
changes, those URLs have to follow. Two pure helpers do the transformation, and two
endpoints expose them.

### Base normalization and the rewrite rules

- `normalizePublicBase` trims, and when the URL has no path (or just `/`) inserts
  `/rule-set/`, then guarantees a single trailing slash. `https://rules.example.com`
  therefore becomes `https://rules.example.com/rule-set/`.
- `ruleSetFilename(u, tag)` returns the old URL's last path segment, falling back to
  `<tag>.srs` when the URL has no filename.
- `rewriteRuleSetURLs(configText, newBase)` parses the config, walks
  `route.rule_set[]`, and touches only entries with `type == "remote"`:
  `url = newBase + ruleSetFilename(oldUrl, tag)`. Entries whose new URL equals the old
  one are skipped and not counted; `local` / inline sets are untouched. The output is
  re-serialized with `json.MarshalIndent(cfg, "", "  ")` plus a trailing newline —
  the same 2-space convention the `/router/apply` channel uses. It returns the text,
  a `[{tag, from, to}]` change list, and the change count. Bucket filenames are
  preserved, so **buckets do not move** when the entry changes.

### Preview — `GET /public/rules/preview?base=`

`handlePublicRulesPreview` runs `preflight` + `routerAuth`, then uses `base` from the
query string or falls back to `currentShareCfg().PublicBase` (400 when both are
empty). It loads the router credential table with `loadRouters()` (400 on failure,
e.g. empty credential store) and, per host, reads the live config over SSH
(`remoteReadConfig`) and runs `rewriteRuleSetURLs` on the text without writing
anything. Each host entry is `{host, name, ok, changes, sample?, error?}`; a read or
parse failure sets `ok:false` with `error` and does not affect the other hosts. At
most three old→new samples are returned, and the `sample` key is omitted entirely
when there are no changes. The response is `{ok, base (normalized), hosts}`.

### Apply — `POST /public/rules/apply {base, hosts?, confirm}`

`handlePublicRulesApply` requires `confirm: true` (400 otherwise — this is the guard
against an accidental sing-box restart), defaults `base` to the stored `publicBase`,
and treats an empty/omitted `hosts` as "all configured routers". Each selected host is
processed independently; one failure does not stop the rest.

```mermaid
sequenceDiagram
    participant UI as share-config dialog
    participant Svc as vault-edit service
    participant R as router (SSH)
    participant DB as SQLite apply_log
    UI->>Svc: POST /public/rules/apply with base and confirm true
    Svc->>R: remoteReadConfig
    Svc->>Svc: rewriteRuleSetURLs
    alt zero changes
        Svc-->>UI: ok true changed false (no write, no restart)
    else changes found
        Svc->>R: remoteApplyConfig with expectSha from the just-read config
        R->>R: check, backup, atomic replace, restart, health check
        R-->>Svc: APPLIED or ROLLBACK_OK / CHECK_FAILED
        Svc->>DB: logApplyWrap on success
        Svc-->>UI: ok, changed, changes, log or error
    end
```

Details worth knowing:

- `expectSha` is `sha256Hex` of the text just read, so if someone edits the router
  config between read and apply the channel answers `STALE` and nothing is written.
- A host whose rewrite yields zero changes is reported as `ok:true, changed:false`
  and never reaches the apply channel — no SSH write, **no sing-box restart**.
  (`remoteApplyConfig` independently returns `NO_CHANGE` when the candidate hash
  equals the live hash, so an unchanged config also skips the restart there.)
- Success writes an `apply_log` row via `logApplyWrap` (host, changed, `sha_from`,
  `sha_to`, backup path parsed out of the `BACKUP=` line, elapsed ms). **Only
  successful applies are logged** — a host that fails check, restart or rollback is
  reported in the per-host JSON result with `ok:false` + `error` and leaves no
  `apply_log` row, so the per-host response is the only record of that attempt.
- The write path itself (backup → `sing-box check` → atomic replace → restart →
  health check → automatic rollback) belongs to `remoteApplyConfig` in
  [`service/router_ssh.go`](../../service/router_ssh.go) — see the
  [Router Config Apply Flow](router-config-apply.md); `public_rules.go` only decides
  *what* text to send.

### Console integration

The storage dialog (`web/console/src/app/share-config.ts`) drives all of this from
one form: `probe()` posts the unsaved form to `/share/probe`; `importLocal()` asks for
confirmation and posts `/share/import`; `previewRules()` posts the form's
`publicBase` to the preview endpoint and stores `hosts`; `applyRules()` refuses to run
unless the last preview reported a non-zero total, asks for confirmation naming the
host count and total change count (warning about the ~1 s outage and automatic
rollback), then posts `{base, confirm: true}`. `save()` reports
`已保存并生效：<mode> · <n> 个文件可用` when `fileOK`, otherwise
`已保存，但连通性失败：<fileError>`, and emits `closed({changed: true})` so the parent
re-probes. One subtlety: apply always sends the form's *current* `publicBase`, while
the confirmation text is built from the last preview — editing the field after
previewing can therefore show stale counts.

## Failure coupling

Storage mode and rules-rewrite share the health surface, and the ordering matters:

- **File channel red** — `probeShare`'s `file` half fails, so `/share/health` goes red
  and every write path degrades: `/publish` answers 503 (`share 不可用：…`) before
  doing any work, `/rule-set/index` and the bucket APIs answer 503, and the files
  port's `/health` reports `ok:false`. Existing routers keep pulling from the NAS
  until their own next fetch fails; the status dot shows the file half red while the
  `http` half may still be green (the reverse proxy and the NAS read path are
  independent).
- **Public entry red** — `http` half fails, so the status dot and `check.sh` go red
  even though publishing still works; routers with remote rule-sets pointing at that
  entry start failing on their next pull window.
- **Ordering invariant** — `/share/health` probes `publicBase` from the *stored*
  config, while the routers keep using whatever URL their `config.json` currently
  contains. Saving a new `publicBase` therefore turns the `http` half red immediately
  if the new entry is not yet serving, and applying the rewrite before the new entry
  is reachable breaks router pulls. The safe order is: make the new entry serve the
  buckets → save the storage config → confirm `/share/health` green → preview, then
  apply the rewrite.
- **Rewrite failure is self-limiting** — the apply channel rolls a router back to its
  backup and restarts, so a failed rewrite leaves that router pointing at the old
  entry rather than in a broken state; the other routers in the same request are
  still processed.

## Focused tests

`service/equivalence_test.go` covers the pure rewrite helpers: `normalizePublicBase`
and `ruleSetFilename` edge cases (missing filename falls back to `<tag>.srs`, empty
URL too), `rewriteRuleSetURLs` (remote entries only, filename preserved, `local` set
untouched, trailing newline, idempotent second pass yielding zero changes), and a bad
JSON input yielding `解析配置失败`. The same file asserts `keepStoredPasswords` and
that `probeShare` with a malformed `publicBase` reports an error instead of panicking.
`service/sharecfg_test.go` covers the sibling `subscribe` directory derivation that
follows the storage rewire.

## Related pages

- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the hot-swap implementation and the three backends.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `kv` record and the `apply_log` table.
- [Router Config Apply Flow](router-config-apply.md) — the backup/check/restart/rollback channel the rewrite reuses.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — who consumes the health payload and what `check.sh` asserts.
- [Rule Set Buckets](../concepts/rule-set-buckets.md) — `rsFileRe`, the bucket file set that the rewrite keeps in place.
