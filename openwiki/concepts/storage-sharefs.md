---
type: concept
title: Rule Storage (ShareFS)
description: The ShareFS storage abstraction (share.go) — smb/sftp/local implementations, atomic tmp+rename writes, session reuse and retry, hot-swappable runtime config (sharecfg), and the separate read-only file port.
tags: [sharefs, smb, sftp, atomic-write, hot-swap, files-server]
---

# Rule Storage (ShareFS)

`share.go` defines the minimal interface the whole service codes
against:

```go
type ShareFS interface {
    ReadFile(name string) ([]byte, os.FileInfo, error) // FileInfo for Last-Modified
    WriteFile(name string, data []byte) error          // MUST be atomic
    Stat(name string) (os.FileInfo, error)
    List() ([]os.FileInfo, error)
    Remove(name string) error
    Describe() string
}
```

**WriteFile contract**: implementations write to a temp name then
rename, so routers never pull a half-written file. Three
implementations selected by `SHARE_MODE` (or the hot config):

| Mode | Implementation | Notes |
|---|---|---|
| `smb` (default) | cloudsoda/go-smb2, direct to NAS :445 | pure Go, no kernel mount; session kept in-process, dropped and rebuilt once on failure (NAS reboot self-heal) |
| `sftp` | pkg/sftp + x/crypto/ssh | when the NAS only exposes SSH |
| `local` | plain directory (old cifs-mount usage) | simplest; public reads need reverse-proxying instead |

## Hot-swappable runtime config (sharecfg.go)

Config persists in SQLite kv (`shareConfig`), surfaced as
`GET/POST /share/config`, `POST /share/probe` (test-without-save), and
`POST /share/import` (copy current share into local dir before
switching). `applyShareConfig` swaps the FS live — **no restart** — and
even restarts the :9098 file listener when `filesListen` changes. Env
vars remain the fallback defaults for old deployments.

## The port split

The **:9099 main port** stays internal (console + API + publish). The
**:9098 read-only port** (files_server.go) mounts only `/rule-set/*` +
`/health` — no auth surface, no directory traversal (whitelist regex),
CORS open for read-only GETs. This is what "files outward, console
inward" reverse-proxying means in practice; never expose 9099.

## Health surface

`/share/health` (share_health.go) probes List + sample Stat (file
channel) and a cache-busted GET of `${PUBLIC_BASE}<sample>` (public
channel); the same function powers the dialog's probe-with-candidate.
If the share is down, publishes return 503 and the status dot goes red.

## Related pages

- [Storage Rewire & Public Rules Flow](../workflows/storage-rewire-public-rules.md) — the hot-swap walkthrough.
- [SQLite Persistence](persistence-sqlite.md) — where the config is stored.
- [Publish Rule Bucket Flow](../workflows/publish-rule-bucket.md) — the atomic write consumer.
- [Deployment & Release Units](../operations/deployment.md) — env vars per mode.
