---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction (share.go) — smb/sftp/local implementations, atomic tmp+rename writes, session reuse and retry, hot-swappable runtime config (sharecfg), and the separate read-only file port.
tags: [sharefs, smb, sftp, local, atomic-write, hot-swap, files-port]
---

# Rule Storage (ShareFS)

## The interface contract

`ShareFS` (share.go) is the minimal file interface every backend must
satisfy: `ReadFile` returns content **plus FileInfo** (for
Last-Modified), `WriteFile` must be atomic (temp-name + rename so
routers never pull a half-written file), `List` returns all entries,
`Stat`, `Remove`, and `Describe` (human-readable, feeds /health and
logs).

## Three implementations, chosen by SHARE_MODE

| Mode | Implementation | Notes |
|---|---|---|
| `smb` (default) | pure-Go SMB2 (`cloudsoda/go-smb2`) direct to NAS :445 | no kernel mount needed; NAS share is guest/sec=none so zero credentials by default |
| `sftp` | `pkg/sftp` + `x/crypto/ssh` | for NAS-with-SSH-only; password or key |
| `local` | plain directory on the admin host | the legacy `/mnt/hdd` cifs-mount usage |

Session resilience: the SMB session is kept in-process behind a mutex;
on failure it's dropped and rebuilt once (self-heals NAS reboots and
network blips). When the share is unreachable, publishes return **503**
and `/share/health` goes red.

## Hot-swappable runtime config (sharecfg.go)

Config is persisted in SQLite kv (key `shareConfig`), not hardcoded —
surfaced as `GET/POST /share/config` (passwords masked in echoes),
`POST /share/probe` (test a candidate without saving), `POST /share/import`
(copy the current share's buckets into the local dir before switching to
local mode). `applyShareConfig` swaps the global ShareFS **live**, and a
changed `filesListen` hot-restarts the file port — no service restart.
Legacy env vars (`SMB_ADDR` etc.) still seed defaults for old deploys.

## The separate read-only port (files_server.go)

:9099 is console + API and stays internal; :9098 (`filesListen`) mounts
**only** `GET/HEAD /rule-set/<bucket>.{json,srs}` + `/health`, with
permissive read-only CORS — everything else 404s. That split lets
"files externally, console internally" be reverse-proxied
independently (`/rule-set/*` → 9098; never expose 9099). Byte-identical
responses to the main port (shared `writeRuleSetData`). The listener is
hot-restartable on config save.

## Related pages

- [Rule-Set Bucket Model](rule-set-buckets.md) — what the files are.
- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap user flow.
- [SQLite Persistence](persistence-sqlite.md) — where the config lives.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the write path through ShareFS.
