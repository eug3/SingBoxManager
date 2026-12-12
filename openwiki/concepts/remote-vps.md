---
type: concept
title: Remote VPS Management
description: The /vps/* surface — the VPS ledger as single source for managed pool nodes, masque one-click deploy, inbound/endpoint mutation, client-node extraction, sing-box version upgrade/rollback, and the auto-update scheduler.
tags: [vps, masque, ssh, auto-update, shared-pool, version-management]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
  - id: openwiki-source-0f6c707f7ed97a3f438c1002
    resource: repo://service/vps_clients_test.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-df00b043ed1e05c92e299ac4
    resource: repo://service/vps_inbound.go
  - id: openwiki-source-f9c689f1ce5599d0617ef3d1
    resource: repo://service/vps_progress.go
  - id: openwiki-source-b7180a6903f73e01aa3cc656
    resource: repo://service/vps_reality.go
  - id: openwiki-source-582ad72b88904786cb28032a
    resource: repo://service/vps_test.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-1048b6f408032302ce106ed3
    resource: repo://web/console/src/app/vps-pane.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote VPS machines through the
same SSH orchestration pattern the routers use: the admin host (`99`)
holds credentials and a local sing-box version cache, while the VPS
needs no pre-installed scripts. The `/vps/*` implementation spans
`vps.go`, `vps_http.go`, `vps_client.go`, `vps_inbound.go`,
`vps_version.go`, `vps_progress.go`, `vps_reality.go`, plus the
ledger↔pool projection in `pool_vps.go` and the persistence in `db.go`.
Design rationale lives in `docs/plan-vps-masque.md`. Every route uses
`sessionOrKeyAuth` (login cookie or `X-Vault-Key` = `VAULT_KEY`),
matching `/router/*`.

## Orchestration at a glance

```mermaid
flowchart TD
    UI["VPS console tab"] -->|"save ledger"| DB[("vps SQLite ledger")]
    UI -->|"preview / deploy / probe"| API["99 Go orchestrator"]
    API -->|"SSH upload cached binary and run script"| VPS["VPS sing-box server"]
    CACHE[("99 version cache")] -->|"arch and libc matched tar.gz"| API
    VPS -->|"probe arch and libc layout version"| API
    API -->|"generated client endpoint"| DB
    DB -->|"project as vps host read-only node"| POOL[("shared pool kv")]
    POOL -->|"apply refs"| RT["router config"]
```

*The ledger is the single source for managed nodes: the version cache
and the VPS are execution artifacts, and the shared pool is a read
projection of the ledger, not a second copy.*

## The ledger and auth

The `vps` table (`db.go`) is the host-keyed ledger. SSH passwords are
write-only: `vpsRec.Password` is masked by `maskVps` to `••••••` on every
GET, with `HasPassword` and `SshVerified` flags; the cleartext never leaves
the write path. Records carry masque parameters (`sni`, `listenPort`,
`addrPool`, `certMode` self/existing), deploy state (`state`,
`lastDeployAt`, `lastError`, `lastLog`), the generated client endpoint
(`nodeJson`), detected `arch`/`libc`/`installedVersion`, an optional
layout override (`binPath`/`configPath`/`serviceName`), auto-update policy
(`autoUpdate`, `updateChannel`) and last-update status. Per-host overrides
are validated by `validateVpsLayout`: absolute paths only, no `..`, a
safe-path regex, and a unit-name regex; all values go into remote scripts
through `shq()` single-quote escaping.

Default layout is `/opt/sing-box-masque/sing-box`,
`/etc/sing-box-masque/config.json`, unit `sing-box-masque`; `resolveVpsLayout`
returns defaults plus an `autoDetect` flag when all three overrides are empty.
`GET /vps/list` also returns the cached version packages, the next free
`172.20.N.1/24` address pool, the global auto-update config and the latest
per-channel versions.

Ledger endpoints:

- `POST /vps/save` — ledger only, no connection. `allowNoPassword` permits
  staging an unverified (key-based) host; changing password/user/port clears
  `sshVerified`. Empty password means "reuse stored".
- `DELETE /vps?host=` — deletes only the ledger row; the remote machine is
  not touched.
- `POST /vps/preview` — dry run: returns the full script, config and probe
  script without connecting.
- `POST /vps/probe` — read-only probe (arch, libc, root, systemd, port owner,
  installed version). If the host matches stored credentials, it marks
  `sshVerified`, syncs layout/version and, for an existing deployment,
  reads back a password-free config summary for form backfill.

### One-click deploy

`POST /vps/deploy` (`handleVpsDeploy`) orchestrates: probe → require
systemd, root and a free/ours UDP port → optionally adopt an existing remote
masque config → select a cached sing-box package by arch/libc → stream-upload
the binary → run the idempotent deploy script → read back verification →
persist the generated `masque-client` endpoint into the ledger's `nodeJson`.

`vpsDeployScript` installs the binary via a `.new` + `mv` dance, backs up any
existing `config.json`, generates or reuses certificates, writes the config
through base64, runs `sing-box check` (restoring the backup on failure), writes
the systemd unit, restarts and checks that the service is active, recent
(guards stale processes) and listening on the UDP port. Failures map to human
messages in `deployFailReason`.

`buildMasqueConfig` is careful about existing deployments: when given a base
config it preserves all other top-level sections (`outbounds`, `route`, `dns`,
other endpoints) and replaces only the `masque-server` endpoint. `mergeAdopt`
similarly reuses the deployed password and, unless the user overrides them,
the certificate paths, listen port and address pool. The frontend requires a
preview before deploy and shows a dangerous-action confirmation.

## Client nodes ↔ shared pool (vps_client.go)

Managed nodes use a single-source model: the VPS ledger is the only storage
for managed node data, and the shared pool is the only read/dispatch entry
point. `pool_vps.go` implements it:

- `vpsRecordToPoolNode` projects each ledger record with a parseable
  `nodeJson` tag/server into a read-only pool entry with id `vps:<host>`
  (`kind=endpoint` for masque, otherwise `outbound`).
- `mergeVpsProjection` combines projections with hand-added/builtin pool KV
  entries, dropping stale KV copies of the same host/tag or same tag+server.
- `stripVpsProjection` removes `vps:` entries before `POST /pool` saves, so
  projections never become a second persisted copy. `handlePoolGet` merges
  on read; `handlePoolSave` strips on write. Non-managed pool entries remain
  in the KV unchanged. This is covered by `pool_vps_test.go`, including a
  test that a ledger port change is reflected in the pool immediately.

**AnyTLS normalization.** A historical masque primary node could be tagged
`ali-anytls` (or `ali-anytls-2`), which pushed a real AnyTLS inbound out to
`ali-anytls-2`. `normalizeMasquePrimaryTag` maps such a masque tag back to
`<base>-masque`; it is applied both during client extraction and during pool
projection, so the real protocol node keeps its original name.

Client endpoints:

- `POST /vps/client` — reads the ledger's `nodeJson` (unless `refresh`) or
  extracts/builds the primary client node from the remote config.
  `extractClientNodeFromConfig` first matches a `masque-server` endpoint, then
  falls back to standard inbounds (`hysteria2`, `tuic`, `trojan`, `vless`,
  `vmess`, `shadowsocks`, `anytls`). It derives the client-facing `server`,
  `server_port` and TLS/SNI from the server config, and writes the result back
  to the ledger.
- `POST /vps/clients` — one read-only SSH pass (`vpsClientsCollectScript`)
  gathers all sing-box configs plus Nginx/Caddy reverse-proxy hints and
  returns an importable list of every client on the host. `extractInboundClient`
  turns server inbounds into client nodes: it detects likely self-signed
  certificates and sets `insecure: true` only for those, derives REALITY client
  fields from the server private key, and uses proxy hints so a loopback
  listener behind Nginx stream (`ssl_preread`) or a reverse proxy is exposed as
  the public port/SNI rather than its backloop port.
- `POST /vps/sync` — pushes shared-pool client edits back into the ledger and,
  with `applyRemote` and a `masque-client` node, rewrites the remote
  `masque-server` config. `applyClientToMasqueServerConfig` updates only
  port/mtu/users/SNI and preserves other fields; `vpsConfigSyncScript` backs
  up, runs `sing-box check`, swaps atomically, restarts and restores the
  backup if health fails. Host-level locking (`vpsLockFor`) serializes
  concurrent mutations.

On the console, a successful deploy returns the endpoint and the frontend
calls `SharedPoolService.upsertVpsClient`, which now only triggers a re-sync;
there is no longer a separately written frontend copy of a managed node.

## Inbound/endpoint mutation (vps_inbound.go)

`POST /vps/inbound/upsert` and `POST /vps/inbound/delete` add, modify or remove
inbounds and masque-server endpoints on a deployed host. First-time creation
of a standard `sing-box-proxy` skeleton plus a systemd unit is supported;
deletion may stop/disable a non-primary service once empty, but cannot remove
the last inbound of the primary service.

Guard rails mirror deploy: `validateServerInbound` enforces protocol-specific
required fields (masque password/address, shadowsocks method/password, vless/vmess
uuid, REALITY server_name/private_key/short_id, TLS cert paths);
`checkInboundPortConflict` detects cross-config port collisions per transport
layer (TCP and UDP 443 may coexist); paths/services are whitelisted and
`shq()`-escaped. `vpsInboundApplyScript` writes a temp file, runs
`sing-box check`, atomically installs it, restarts and auto-restores the
backup if the service is not healthy. After a primary endpoint edit,
`syncLedgerAfterPrimaryEdit` re-extracts the client node into the ledger.
Focused coverage: `vps_inbound_test.go` and the AnyTLS extraction tests in
`vps_clients_test.go`.

## Version management & auto-update (vps_version.go / vps_progress.go)

- `GET /vps/versions/available` — upstream release list with the latest per
  channel. `POST /vps/version/probe` — one host or all hosts (concurrency 4),
  syncing detected layout into the ledger.
- `POST /vps/version/upgrade` — manual upgrade or arbitrary version switch;
  `POST /vps/version/rollback` — restore from the remote `<bin>.prev.gz` gzip
  backup. `performVpsUpgrade` probes, ensures a matching package from the 99
  cache (auto-downloading if missing), checks free disk space, uploads with
  byte-count verification, then runs `vpsUpgradeScript`. The upgrade and
  rollback scripts verify the binary version, run `sing-box check`, atomically
  gzip-backup the old binary, restart and run consecutive health checks with
  stale-process and crash-loop guards (`vpsHealthSnippet`); failure restores
  from `.prev.gz` and re-checks health. Every run lands in `vps_update_log`
  (`GET /vps/version/logs`) with trigger, from/to versions, status and log.
- `GET /vps/version/progress` — live progress backed by real download/upload
  bytes (`progressReader`) and remote `STAGE=` markers (`handleScriptLine`),
  with no fake bars; a 200 ms reader interval and a 5 minute completion TTL.
  `vps_progress.go` uses per-operation trackers so a stale `defer` cannot
  overwrite a newer operation's state.
- **Auto-update scheduler** (`vpsAutoUpdateLoop`, started from `main`):
  global config in kv `vps_auto_update` (default enabled, every 6 h,
  clamped 1–168 h via `handleVpsAutoUpdateConfigSet`); per-host `autoUpdate`
  defaults **off** and `updateChannel` is `prerelease` (default) or `stable`
  via `POST /vps/autoupdate/policy`. `runVpsAutoUpdateSweep` (also triggered on
  demand by `POST /vps/autoupdate/run`) checks only SSH-verified, enabled hosts,
  fetches the release list once, and calls `shouldAutoUpdate` so sweeps fire
  only on a discovered **higher** version — never a downgrade. The loop wakes
  immediately on config save via `vpsAutoWakeCh`.

## Security invariants

- Passwords are write-only and masked; they are never echoed to GET responses
  or logs, and config readbacks report only `hasPassword`.
- Every path, service name and script argument passes a whitelist regex and
  `shq()` escaping; configuration bodies travel as base64 to avoid shell
  quoting issues.
- All config/binary writes are back up → check → atomic replace → restart →
  health, with automatic restore on failure. Only local/remote config is
  changed: cloud security groups, iptables and Nginx/Caddy are reported as
  port-occupancy hints, never auto-modified.
- SSH execution reuses the router primitives (`sshExec`, `sshUploadFile`,
  `sshExecOnLine`) from `router_ssh.go`; no agent script is installed on the
  VPS.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the /vps/* route rows.
- [SQLite Persistence](persistence-sqlite.md) — the vps + vps_update_log tables.
- [Angular Console Architecture](../architecture/console-frontend.md) — the VpsPane tab.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the shared SSH orchestration idiom.
