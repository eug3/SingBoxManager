---
type: workflow
title: Workflow: Storage Rewire (Public Rules)
description: Moving the public read-only rule entry — GET /public/rules/preview diffs every router's remote rule-set URLs against a new base, and POST /public/rules/apply rewrites them through the /router/apply channel (backup, check, replace, restart, health, rollback) with confirm:true required, per-router isolation, and an apply_log trail; plus the storage-backend rewire (SMB/SFTP/local) that shares the same publicBase knob.
tags: [workflow, public-rules, rewire, storage, sharefs, router-apply, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Workflow: Storage Rewire (Public Rules)

Two operational moves share this page because they share one knob and one
goal — keeping the **read-only public chain** correct:

1. **Storage rewire**: switching where buckets physically live (SMB → SFTP →
   local directory) via the storage gear (`/share/config`, hot-swap, no
   restart).
2. **Public-rules rewire**: changing the **public URL** the routers pull those
   buckets from (`/public/rules/preview` + `/public/rules/apply`), which
   rewrites every `type: remote` `rule_set` URL inside each router's
   `config.json` through the apply channel.

Changing `publicBase` in the storage config alone only changes where *health
checks* look; the routers keep pulling the old domain until the rewire below
runs. That distinction is the core of this workflow.

## What the routers actually reference

Each router's `config.json` declares every NAS bucket as
`route.rule_set[]` entries of `type: remote` with `url` pointing at the public
read-only entry (e.g. `https://rules.example.com/rule-set/<bucket>.srs`) and
`update_interval: 1m`. When the public entry moves — new domain, or
switching to the admin host's read-only `:9098` port behind a reverse proxy —
every one of those URLs must change. `public_rules.go` exists to do that
safely and in bulk.

```mermaid
sequenceDiagram
    autonumber
    participant OP as Operator
    participant API as vault-edit
    participant R1 as Router A
    participant R2 as Router B
    participant DB as SQLite apply_log
    OP->>API: GET /public/rules/preview base
    API->>R1: SSH read config then rewriteRuleSetURLs dry
    API->>R2: SSH read config then rewrite dry
    API-->>OP: per-host change count plus up to 3 old-to-new samples
    OP->>API: POST /public/rules/apply base confirm true
    API->>R1: remoteApplyConfig rewritten text expectSha from just-read config
    API->>R2: remoteApplyConfig same
    API->>DB: logApply per changed host
    API-->>OP: per-host ok changed log or error
```

*Preview is a real read + dry rewrite per router (no writes); apply then runs
the full apply channel per router, isolated — one failure never blocks the
others.*

## Stage by stage

### Preview — `GET /public/rules/preview?base=`

- `base` empty falls back to the stored storage config's `PublicBase`; both
  empty is `400`.
- `normalizePublicBase` regularizes the input: a bare domain gets `/rule-set/`
  appended, trailing slashes are normalized (`https://x.com` →
  `https://x.com/rule-set/`), and legacy domain-only configs upgrade cleanly.
  Pinned by `TestNormalizePublicBase`.
- For each configured router: SSH-read the config, run `rewriteRuleSetURLs`
  as a **dry pass**, and report `{ok, changes, sample}` — up to 3 old→new URL
  pairs. A read or parse failure marks that host `ok: false` with the error
  and does not affect the others.

### The rewrite rule (`rewriteRuleSetURLs`)

- Only `type: remote` entries are touched; `local`/`inline` rule sets are left
  alone.
- The **filename is preserved from the old URL's last segment** (bucket file
  names never change with the entry); entries whose new URL equals the old one
  are skipped and not counted.
- Output is re-serialized with 2-space indent and trailing newline — the same
  canonical formatting the apply channel expects.
- Pinned by `TestRuleSetFilename` (`service/equivalence_test.go`).

### Apply — `POST /public/rules/apply`

1. Body must carry `confirm: true`; anything else is `400` ("需要 confirm=true
   才会写路由器配置") — this endpoint rewrites N live router configs, so the
   guard is explicit.
2. Optional `hosts` array selects a subset; default is **all** configured
   routers.
3. Per router: read config → compute digest → rewrite → if 0 changes, report
   `changed: false` and skip; otherwise call `remoteApplyConfig` with the
   **just-read digest** as `expectSha` — the full
   backup → check → atomic replace → restart → health → rollback pipeline of
   [Workflow: Router Config Apply](router-config-apply.md).
4. Trail: `logApply` records `sha_from` (config as read), `sha_to` (rewritten
   text), `changed`, `ms = 0`; the backup path is produced by the apply
   script itself on the router.
5. Response is always `{ok: true, base, hosts: [...]}` with per-host
   outcomes; a failed host carries `ok: false` and the error text.

### Storage rewire (the other half)

The backend move itself is hot and restart-free, documented fully in
[Storage: ShareFS](../concepts/storage-sharefs.md): probe the candidate with
`POST /share/probe` (never persisted), optionally stage bucket files onto the
admin host with `POST /share/import` before switching to `local` mode, then
`POST /share/config` persists to SQLite, atomically swaps the global ShareFS
and hot-restarts the `:9098` file listener. Routers notice nothing except —
at the next 60 s pull — identical or updated bytes.

## When this workflow is used

| Scenario | Moves |
|---|---|
| Public entry domain changes | storage config `publicBase` (health) **+** `/public/rules/apply` (routers) |
| Moving file serving to the admin host | storage mode → `local`, reverse-proxy `:9098`, then rewrite router URLs to the proxy address |
| NAS temporarily unavailable, want local serving | `POST /share/import` → switch mode `local` (no URL rewrite needed if the public entry still serves the files) |

## Verification after a rewire

- `/share/health` must go double-green (file channel + public URL) — the
  console top-bar dot re-checks immediately after a storage save, and
  `scripts/check.sh` section 4 parses the same payload.
- Router logs must show `updated rule-set <bucket>` within ~60 s for remote
  buckets (content changed only if the URL change coincides with a publish).
- `/router/rules` summary shows each remote bucket with its current `url` —
  a quick post-rewire audit
  ([Go Service Module Map](../architecture/service-modules.md)).

## Related pages

- [Storage: ShareFS](../concepts/storage-sharefs.md) — the backend swap and hot-replace machinery
- [Workflow: Router Config Apply](router-config-apply.md) — the per-router pipeline apply reuses
- [Persistence: SQLite](../concepts/persistence-sqlite.md) — where `publicBase` and the trail rows live
- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what the rewritten URLs point at
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the double-green assertion after rewire
