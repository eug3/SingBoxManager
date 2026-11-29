---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction (share.go) — smb/sftp/local implementations, atomic tmp+rename writes, session reuse and retry, hot-swappable runtime config (sharecfg), and the separate read-only file port.
tags: [sharefs, smb, sftp, hot-swap, atomic-write, files-port]
---

# Rule Storage (ShareFS)

`share.go` abstracts the minimal file interface the service needs:

```go
ReadFile(name) (data, FileInfo, err)  // FileInfo → Last-Modified
WriteFile(name, data) error           // MUST be atomic (tmp + rename)
List() Stat() Remove() Describe()
```

Three implementations chosen by `SHARE_MODE` / sharecfg:

| Mode | Impl | Notes |
|---|---|---|
| `smb` (default) | cloudsoda/go-smb2, direct to NAS :445 | pure Go — **no kernel cifs mount needed** |
| `sftp` | pkg/sftp + x/crypto/ssh | when NAS only exposes SSH |
| `local` | plain os.* on a directory | the legacy /mnt/hdd usage |

## Atomicity & resilience

`WriteFile` must be temp-name + rename — **routers never pull half-written
files** (the 60 s pullers read continuously). SMB session kept in-process,
mutex-serialized; on failure the session is dropped and rebuilt once
(NAS reboot / network blip self-heals). Share unavailable → `/publish`
503, `/share/health` red.

## Hot-swappable runtime config (sharecfg.go)

Config persisted in SQLite kv (`shareConfig`), env vars as fallback
defaults for old deployments. Surface:

- `GET /share/config` — passwords never echoed, only `passSet` flags
- `POST /share/config` — save + `applyShareConfig` hot swap (new ShareFS
  instance; the :9098 files port hot-restarts if `filesListen` changed),
  **no service restart**
- `POST /share/probe` — test candidate config without saving
- `POST /share/import` — copy current share's buckets into the local dir
  (used when switching to local mode)

## The port split (files_server.go)

:9099 stays internal (console + write APIs). :9098 mounts **only**
`GET/HEAD /rule-set/<bucket>` (regex-whitelisted names, CORS `*` —
read-only) and a minimal `/health`; everything else 404s. So the public
reverse proxy exposes 9098 alone; the console is never co-exposed.
Responses are byte-identical with the main port's `/rule-set/` (shared
`writeRuleSetData`: no-store, Last-Modified, explicit Content-Length).

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap in action.
- [SQLite Persistence](persistence-sqlite.md) — where the config lives.
- [Go Service (vault-edit) Module Map](../architecture/service-modules.md) — files_server.go in the route map.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — how the channel is monitored.
