---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction (share.go) — smb/sftp/local implementations, atomic tmp+rename writes, session reuse and retry, hot-swappable runtime config (sharecfg), and the separate read-only file port.
tags: [sharefs, smb, sftp, atomic-write, hot-swap, files-port]
---

# Rule Storage (ShareFS)

## Interface contract (share.go)

`ReadFile` returns content + FileInfo (Last-Modified), `WriteFile`
**must be atomic** (temp-name + rename so routers never pull a
half-written file), plus Stat/List/Remove/Describe. Three
implementations chosen by `SHARE_MODE` / runtime config:

| Mode | Implementation | Notes |
|---|---|---|
| `smb` (default) | `cloudsoda/go-smb2`, direct NAS :445 | pure Go, **no kernel mount**; guest (`sec=none`) works with zero credentials, `SMB_USER/PASS/DOMAIN` optional |
| `sftp` | `pkg/sftp` + `x/crypto/ssh` | pure Go; for NAS-with-SSH-only |
| `local` | local directory | legacy cifs-mount equivalent |

Session resilience: the SMB session is kept in-process and dropped +
rebuilt once on failure (NAS reboot/network blip self-heal);
publishes return **503** when the share is unavailable.

## Hot-swappable runtime config (sharecfg.go)

Config persisted in SQLite kv (`shareConfig`), surfaced as
`GET/POST /share/config` (passwords never echoed — only
`configured`/`passSet` flags), `POST /share/probe` (test-without-save),
`POST /share/import` (copy current share into local dir before
switching). Save applies live via `applyShareConfig` — **no
restart**, including a hot restart of the :9098 file listener. Env
vars remain the fallback default when no kv record exists.

## The port split

`:9099` console+API stays internal; `:9098` (`files_server.go`)
serves **only** `/rule-set/*` (GET/HEAD, CORS open for reads, regex
whitelist, no directory listing) and `/health` — so "files对外、控制台对内"
can be reverse-proxied independently. Never expose 9099.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap sequence.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write in action.
- [SQLite Persistence](persistence-sqlite.md) — where the config lives.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is probed.
