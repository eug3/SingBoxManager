---
type: workflow
title: Workflow: Publish a Rule Bucket
description: The restart-free write channel behind POST /publish — console or CLI submits bucket JSON, vault-edit validates the four-key rule structure, compiles the .srs with the admin host's sing-box binary, atomically writes the .json/.srs pair to the NAS share, logs to SQLite, and every router pulls the new bytes within its ~60s remote rule-set cycle.
tags: [workflow, publish, rule-set, sing-box, nas, vault-edit, atomic-write]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Workflow: Publish a Rule Bucket

Publishing is the system's **restart-free write channel**: bucket content changes
never touch any router's `config.json`, so the effect is delivered by each
router's own ~60 s remote rule-set pull. This page walks one `POST /publish`
end-to-end, from the console's rule editor (or the CLI script) to the routers.
The bucket model itself — naming whitelist, four-key constraint, ordering and
shadow buckets — is documented in [Rule-Set Bucket Model](../concepts/rule-set-buckets.md);
this page is the sequence and its failure semantics.

## Participants

| Actor | Role | Where |
|---|---|---|
| Console rule editor (`rule-editor.ts`) | edit JSON, pre-validate, publish | browser, 🧩 规则编辑 main tab |
| `VaultService.publish()` | HTTP client for `/publish` | browser (`web/console/src/app/vault.service.ts`) |
| `scripts/publish.sh` | CLI alternative (local syntax check, then POST) | dev machine |
| `handlePublish` | auth → whitelist → validate → probe → compile → write | `service/publish.go` |
| `compileRuleSet` | temp-dir `.srs` compile with the admin host's `sing-box` binary | `service/publish.go` |
| `ShareFS` | paired atomic write to the bucket directory | `service/share.go` |
| SQLite `publish_log` | publish trail (best-effort) | `service/db.go` |
| NAS nginx + routers | serve and pull the compiled `.srs` | runtime, outside this repo |

```mermaid
sequenceDiagram
    autonumber
    participant UI as Console rule editor
    participant PUB as handlePublish
    participant CMP as compileRuleSet
    participant FS as ShareFS
    participant DB as SQLite publish_log
    participant RT as Routers sing-box
    UI->>PUB: POST /publish bucket and content
    PUB->>PUB: publishAllowedOrigin or X-Vault-Key check
    PUB->>PUB: bucketRe whitelist then parseRules four-key check
    PUB->>FS: List share availability probe
    PUB->>CMP: normalize JSON then compile in temp dir
    CMP-->>PUB: srs bytes or compile error 500
    PUB->>FS: WriteFile bucket.json then bucket.srs
    PUB->>DB: logPublish best-effort trail row
    PUB-->>UI: 200 with json bytes, srs bytes, sha256 prefix
    RT->>RT: pull remote rule-set within 60s, content-hash decides
```

*One publish: every validation and the compile happen before the first byte
reaches the NAS, so a failing bucket never reaches a router.*

## Stage by stage

1. **Auth (`publishAllowedOrigin`)** — requests whose `Origin` (fallback
   `Referer`) is in the console whitelist `allowOrigins` pass with no key: the
   page being open *is* the authorization. Every other caller must present
   `X-Vault-Key` equal to `VAULT_KEY`; anything else is `401 bad key`. This
   channel deliberately does **not** accept router clash secrets — bucket
   writes answer "who may change NAS rule files", a question unrelated to any
   router's clash_api (the layering is in
   [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md)).
2. **Bucket-name whitelist** — `bucketRe` is `^(rs-[a-z0-9-]+|bard-domains)$`;
   anything else is `400 bad bucket name`. The console applies the same regex
   client-side before calling (`BUCKET_RE` in `rule-editor.ts`).
3. **Structure validation (`parseRules`)** — `content` may be a JSON object or
   a JSON string (the CLI posts the string form). `rules` must be a non-empty
   array of non-empty objects whose keys are exactly the four bucket keys
   (`domain`, `domain_suffix`, `domain_keyword`, `ip_cidr`) with non-empty
   string-array values; violations answer `400` with a `rules[i]`-located
   message. Note the console's instant pre-check (`VaultService.validate`)
   uses a **wider** `ALLOWED` key set for fast feedback — the server's four-key
   check remains the authority, so client-pass does not imply publish-success.
   The console additionally refuses outright to publish an empty `rules` array
   (an empty bucket can only save `.json`; it cannot compile).
4. **Share availability probe** — `currentShareFS().List()` runs once (a real
   SMB connect in `smb` mode, a directory check in `local` mode). Failure is
   `503 "share 不可用"`: the publish path is fail-closed, it never produces a
   half-state (see [Storage: ShareFS](../concepts/storage-sharefs.md)).
5. **Normalization** — the accepted rules are re-serialized as
   `{"version": 1, "rules": [...]}` with 2-space indent and a trailing
   newline, matching the page's 格式化 button, so identical content always
   yields identical bytes and compile output.
6. **Compile (`compileRuleSet`)** — a temp dir holds `a.json`; the admin
   host's `sing-box rule-set compile` produces `a.srs`. Compiler output on
   failure is truncated to the **last 400 bytes** (the useful tail). Any
   failure here is `500` and, because compilation precedes all NAS writes,
   **nothing was written**.
7. **Paired atomic write-back** — `bucket.json` first, then `bucket.srs`;
   ShareFS `WriteFile` writes to a temp name and renames (`.tmp-sbm`), so a
   router pulling mid-publish never sees a partial file. The one deliberate
   exception is the `local` backend's plain overwrite, documented in
   [Storage: ShareFS](../concepts/storage-sharefs.md).
8. **Trail** — `logPublish` appends one `publish_log` row (bucket, json/srs
   byte counts, 16-hex-character `sha256` prefix of the `.srs`). Best-effort:
   a dead database only costs a log line, never the publish
   ([Persistence: SQLite](../concepts/persistence-sqlite.md)).
9. **Response** — `{"ok": true, "bucket", "json": bytes, "srs": bytes,
   "sha256": prefix, "hint": "两台路由约 60s 内自动刷新"}`.

## Effect timeline after 200

- Each router pulls `type: remote` buckets every `update_interval: 1m`; sing-box
  compares **content hash**, so unchanged content is not reloaded and a
  recompile (which always changes bytes) always propagates.
- Two windows can delay visibility without indicating failure: the NAS nginx
  holds file handles for roughly a minute, so the public URL may serve old
  bytes for 0–60 s; and the pull cycle itself adds up to 60 s. Verify with the
  router log line `updated rule-set <bucket>`, the editor's re-fetch, or
  `scripts/check.sh` ([Health Checks & Rollback](../operations/health-checks-and-rollback.md)).
- **Rollback of a bucket = re-publish the previous content.** There is no
  server-side history of bucket bodies (only sizes and digests in
  `publish_log`), so keep the previous JSON before a risky edit.

## Error semantics

| Status | Meaning |
|---|---|
| 401 | neither console-same-origin nor a matching `X-Vault-Key` |
| 400 | bad body, bad bucket name, or rule-structure violation (with `rules[i]` location) |
| 503 | storage channel unavailable (SMB connect or local dir listing failed) |
| 500 | compile failure or write-back failure |

## CLI path

`VAULT_KEY=… scripts/publish.sh <bucket> <file.json>` checks JSON syntax
locally with Python, then POSTs the file body as a JSON **string** in
`content` — the same endpoint, same server-side validation and compile, same
failure guarantees. Scripts must pass the `X-Vault-Key` header (the
`loginGate` on `:9099` also admits key-bearing requests, so no browser session
is needed — see
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md)).

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — what a bucket is, ordering and shadow buckets
- [Storage: ShareFS](../concepts/storage-sharefs.md) — the atomic-write contract the paired write relies on
- [Persistence: SQLite](../concepts/persistence-sqlite.md) — the `publish_log` trail this flow appends
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — why this channel accepts origin-or-key and not clash secrets
- [Angular Console Architecture](../architecture/console-frontend.md) — the rule editor tab that drives this flow
- [Workflow: Router Config Apply](router-config-apply.md) — the other write channel, for config structure
