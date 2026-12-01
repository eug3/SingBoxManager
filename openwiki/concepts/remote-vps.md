---
type: concept
title: Remote VPS Management
description: The /vps/* surface — the VPS ledger, masque one-click deploy, inbound/endpoint mutation, client-node extraction synced with the shared pool, remote sing-box version upgrade/rollback, and the background auto-update scheduler.
tags: [vps, masque, ssh, auto-update, shared-pool, version-management]
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote VPS machines through the
same SSH orchestration pattern the routers use: the admin host holds
credentials and cached binaries, the VPS itself needs no pre-installed
scripts. Spec rationale in `docs/plan-vps-masque.md`; the `/vps/*`
implementation spans `vps.go`, `vps_http.go`, `vps_client.go`,
`vps_inbound.go`, `vps_version.go`, `vps_progress.go`.

```mermaid
flowchart TD
    BR["browser VPS tab"] --> SR["vault-edit vps_http.go session or vault-key auth"]
    SR -->|"SSH upload and run script"| VPS["VPS sing-box masque"]
    SR -->|"pick cached tar.gz by arch libc"| CACHE["99 version cache"]
    VPS -->|"probe layout version"| SR
    SR -->|"masque-client endpoint"| POOL["shared pool kv shared_pool_v2"]
    POOL -->|"apply refs"| RT["routers config"]
```

*One orchestrator, three artifacts: deployed VPS servers, cached
version packages, and shared-pool client nodes consumed by routers.*

## The ledger and auth

The `vps` table is the ledger (host PK; password write-only, masked
in GET responses; layout overrides `bin_path/config_path/service_name`
with a strict path whitelist — no `..`, single-quoted through
`shq()`; `auto_update` + `update_channel` per host). `/vps/*` auth
matches `/router/*`: login cookie or `X-Vault-Key`.

- `POST /vps/save` — ledger only, no connection (optional
  `allowNoPassword` for key-based hosts; `ssh_verified` marks a host
  whose credentials were successfully probed).
- `POST /vps/preview` — dry-run: returns the full script without
  connecting; `POST /vps/probe` — read-only probe (layout, arch,
  libc, installed version); `POST /vps/deploy` — the real run.
- Deploy sequence: pick a cached sing-box tar.gz by the VPS's
  arch/libc → upload → run script → verify (systemd active, port
  listening, config check) → generate the **masque-client endpoint**
  JSON.

## Client nodes ↔ shared pool (vps_client.go)

The VPS and the shared-pool stay two-way linked:

- `POST /vps/client` — read/build the host's primary client node
  (from the ledger's `nodeJson` or the remote config), for masque
  endpoints and standard inbounds (hysteria2/tuic/trojan/vless/vmess/
  shadowsocks);
- `POST /vps/clients` — one read-only SSH pass collects **all**
  sing-box services + Nginx/Caddy reverse-proxy hints on the host
  into an importable client list;
- `POST /vps/sync` — push shared-pool node edits back to the ledger
  and, when needed, rewrite the remote masque-server config and
  restart safely.

Deploy success auto-writes the generated endpoint into the shared
pool (`kind=endpoint`), so routers can reference it via the pool's
「应用到全部」 flow.

## Inbound/endpoint mutation (vps_inbound.go)

`POST /vps/inbound/upsert|delete` add/remove/modify inbounds or
masque-server endpoints on an existing remote sing-box config
(first-time creation can bootstrap a standard skeleton + systemd
unit). Guard rails: cross-config **port-conflict detection per
transport layer** (TCP and UDP 443 may coexist), backup before
modify, temp-file + `sing-box check` before install, health check
after restart with **automatic restore of the original config on
failure**, and a ban on deleting the last inbound of the primary
service.

## Version management & auto-update (vps_version.go / vps_progress.go)

- `GET /vps/versions/available` — upstream release list with the
  latest per channel; `POST /vps/version/probe` — one or all hosts
  (concurrency 4), syncing layout into the ledger.
- `POST /vps/version/upgrade` — manual upgrade or arbitrary version
  switch; `POST /vps/version/rollback` — restore from the remote
  `.prev.gz` gzip backup. Both run: check config first → atomic gzip
  backup of the old binary → `systemctl restart` → consecutive health
  checks with stale-process and crash-loop guards → auto-rollback on
  failure.
- `GET /vps/version/progress` — live progress driven by **real**
  download/upload bytes and remote `STAGE=` markers (no fake bars;
  200 ms poll interval, 5 min TTL).
- **Auto-update scheduler** (`vpsAutoUpdateLoop`, started by main):
  global config in kv `vps_auto_update` (default enabled, every 6 h,
  clamped 1–168 h); per-host `autoUpdate` defaults **off** and
  `updateChannel` picks `prerelease` (default) or `stable`. Sweeps
  fire only on a discovered **higher** version — never a downgrade —
  and wake immediately on config save via a wake channel. Every run
  lands in `vps_update_log`.

## Layout compatibility

Default masque layout (`/opt/sing-box-masque/sing-box`,
`/etc/sing-box-masque/config.json`, unit `sing-box-masque`) is
assumed, but probe auto-detects non-standard systemd layouts and
per-host overrides win. All paths/unit names pass the whitelist
regexes and `shq()` escaping.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the /vps/* route rows.
- [SQLite Persistence](persistence-sqlite.md) — the vps + vps_update_log tables.
- [Angular Console Architecture](../architecture/console-frontend.md) — the VpsPane tab.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the shared SSH orchestration idiom.
