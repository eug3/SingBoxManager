---
type: concept
title: Remote VPS Management
description: The /vps/* surface — the SQLite VPS ledger as the single source of truth, masque one-click deploy, inbound and endpoint mutation, client extraction, local REALITY keypairs, version upgrade/rollback, auto-update, and the read-only shared-pool projection of managed nodes.
tags: [vps, masque, ssh, reality, auto-update, version-management, shared-pool]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T12:18:36.035Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-ac7f8613095fd05d53793b69
    resource: repo://service/pool_vps_test.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-b3950931fc5dd443e165efbd
    resource: repo://service/pool.go
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-df00b043ed1e05c92e299ac4
    resource: repo://service/vps_inbound.go
  - id: openwiki-source-f9c689f1ce5599d0617ef3d1
    resource: repo://service/vps_progress.go
  - id: openwiki-source-b7180a6903f73e01aa3cc656
    resource: repo://service/vps_reality.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-05T12:18:36.035Z" }
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote VPS machines through the
same SSH orchestration pattern the routers use: the admin host (the "99"
Go service) holds credentials and cached binaries, and the VPS itself
needs no pre-installed scripts or cron. Spec rationale lives in
`docs/plan-vps-masque.md`; the `/vps/*` implementation spans
`vps.go`, `vps_http.go`, `vps_client.go`, `vps_inbound.go`,
`vps_reality.go`, `vps_version.go`, `vps_progress.go`, and
`pool_vps.go`. Every route is registered in `main.go` and gated by
`sessionOrKeyAuth` (login session cookie or `X-Vault-Key`).

```mermaid
flowchart TD
    UI["VPS console tab vps-pane"] --> AUTH["sessionOrKeyAuth"]
    AUTH --> H["Go /vps handlers"]
    H -->|"SSH upload and run"| VPS["VPS sing-box service"]
    H -->|"save probe deploy sync"| LEDGER["SQLite vps ledger"]
    LEDGER -->|"pool read projects vps host nodes"| POOL["Shared pool read view"]
    POOL -->|"managed read-only nodes"| ROUTER["Router config refs"]
    H -->|"vps sync rewrites remote config"| VPS
    CACHE["99 version cache"] -->|"arch libc matched binary"| H
```

*The ledger is authoritative: VPS work writes it, and `/pool` reads project
it into managed read-only nodes; `/vps/sync` is the path that rewrites the
remote server config.*

## The ledger is the single source of truth

The `vps` table (SQLite, `host` as primary key) is the one durable store for
managed node information. The SSH `password` is write-only — it is masked
in every GET response via `maskVps` and never placed in argv, while
`hasPassword` / `sshVerified` are output-only flags. The record carries
layout overrides (`bin_path` / `config_path` / `service_name`), per-host
`auto_update` + `update_channel`, detected `arch` / `libc` /
`installed_version`, `has_backup`, and the generated `node_json` client
endpoint. `vps_update_log` records every upgrade/rollback with trigger,
from/to version, status, message, log and duration.

The corrected pool model (`pool_vps.go`, `pool.go`) is **one-way projection**,
not two-way copying:

- `GET /pool` calls `mergeVpsProjection`: each ledger record with a parseable
  `node_json` (`tag` + `server`) becomes a pool node with id and `sourceApi`
  of `vps:<host>`, `vpsHost` set, `kind=endpoint` for masque-client and
  `kind=outbound` otherwise. These are managed, read-only projections.
  Legacy KV copies with the same host/tag (or same tag+server, even if
  `vpsHost` was lost) are discarded in favour of the ledger; manually added
  nodes of other protocols are kept.
- `POST /pool` runs `stripVpsProjection` before `normalizeSharedPool`, so a
  `vps:` projection is never written back into pool KV — doing so would
  recreate a second, stale copy. The front-end `upsertVpsClient` likewise
  only triggers a refresh (`syncFromServer`) rather than storing a copy.
- Because of this, a port/SNI change in the ledger immediately changes what
  `/pool` returns; `TestPoolFollowsVpsRecord` asserts exactly that (443 →
  8443 follows the ledger).

This replaces the older "pool edits pushed back into the ledger" model:
routers consume the projected nodes through the pool's 「应用到全部」 flow,
while server-side changes are made through `/vps/*`, not by editing pool
copies.

## Ledger and deploy lifecycle

All `/vps/*` handlers use `preflight` + `sessionOrKeyAuth`, matching
`/router/*` auth. The main entrypoints:

- `GET /vps/list` — masked ledger items, cached sing-box packages,
  `nextAddrPool`, latest channel versions and global auto-update config.
- `POST /vps/save` — ledger only, no connection. `allowNoPassword` lets a
  key-based/unverified host be staged; empty password means "reuse stored".
  Changing user/password/port clears `sshVerified`.
- `DELETE /vps?host=` — removes the ledger row only; the remote machine is
  **not** uninstalled.
- `POST /vps/preview` — dry-run: returns the full script, config and probe
  script without connecting.
- `POST /vps/probe` — read-only SSH probe (arch, libc, root, systemd, UDP
  port owner, existing version); on success syncs layout fields and marks
  the host verified.
- `POST /vps/deploy` — the real run.

Deploy control flow (`handleVpsDeploy`): resolve/merge the plan from the
request and existing ledger → probe (refuse non-root, no systemd, or a UDP
port held by another process) → if a deployment already exists, read the
remote config and *adopt* its password/certs/port/pool while preserving
`outbounds`/`route`/`dns`, replacing only the `masque-server` endpoint
(`buildMasqueConfig`) → pick a cached tar.gz matching arch/libc
(`pickCachedBinary`) → extract the binary to a temp dir → stream-upload it
→ run the idempotent script → verify (`systemd is-active`, UDP listen,
binary age) → write the generated `masque-client` endpoint into the ledger's
`node_json`. The deploy script (`vpsDeployScript`) passes every parameter
through `shq()` single-quote escaping, carries the config as base64, backs
up an existing `config.json`, and restores it if `sing-box check` fails;
it uses `restart` (not `enable --now`) so a stale process cannot survive a
reinstall. Generate-first or self-signed certs are created only when
absent; `existing` mode validates given cert/key paths.

## Client nodes ↔ shared pool

The ledger endpoint is the client shape routers need; extraction turns
remote server configs into that same shape:

- `POST /vps/client` — without `refresh`, returns the ledger's `node_json`
  directly. With `refresh` (or no saved node), it SSH-reads the remote
  config and calls `extractClientNodeFromConfig`: first a `masque-server`
  endpoint, otherwise the first supported inbound. The result is adopted
  into the ledger record.
- `POST /vps/clients` — one read-only SSH pass (`vpsClientsCollectScript`)
  collects every sing-box service config (default layout, `sing-box-proxy`,
  `sing-box`, and units discovered from `ExecStart`) plus Nginx/Caddy
  reverse-proxy hints. `parseNginxProxyHints` / `parseCaddyProxyHints`
  (including Nginx `stream` SNI maps) let loopback listeners get the correct
  public port/SNI; self-signed cert paths get `tls.insecure=true`. The full
  importable client list is returned with egress summaries and warnings.
- `POST /vps/sync` — updates the ledger's `nodeJson` / `listenPort` / `SNI`,
  and, when `applyRemote` is true **and** the node is `masque-client`,
  rewrites the remote `masque-server` config via
  `applyClientToMasqueServerConfig` + `vpsConfigSyncScript` (backup →
  `sing-box check` on a temp file → atomic replace → restart → health
  check → auto-restore on failure). Non-masque nodes update the ledger
  only. A per-host mutex (`vpsLockFor`) serializes VPS operations.

Standard inbounds (hysteria2, tuic, trojan, vless, vmess, shadowsocks,
anytls) are exported with the right credentials, transport and uTLS. For
REALITY inbounds, `extractInboundClient` derives `tls.reality.public_key`
from the server private key, takes `short_id`, and adds
`tls.utls.fingerprint: chrome`, so "Client JSON" works without a manual
warning.

## Inbound / endpoint mutation (`vps_inbound.go`)

`POST /vps/inbound/upsert` and `/vps/inbound/delete` add, edit or remove an
`inbound` or a `masque-server` `endpoint` on a managed remote config.
`validateServerInbound` enforces per-protocol required fields and port range;
`endpoints` accepts only `masque-server`, `inbounds` accepts the standard
protocols. Guard rails:

- Strict path/service-name whitelist (`validateVpsLayout`) plus `shq()`
  escaping; directory-style configs are refused for auto-write.
- Cross-config **port-conflict detection per transport layer**
  (`checkInboundPortConflict`): TCP and UDP 443 may coexist, wildcard and
  equal listen addresses overlap; the item being edited is skipped.
- `applyInboundUpsertToConfig` / `applyInboundDeleteFromConfig` mutate only
  the target array, preserving `outbounds`, `route`, `dns`, `advertise_routes`
  and other sections; duplicate tags are rejected. Deleting the primary
  service's last inbound/endpoint is blocked; deleting the last entry of a
  non-primary service stops and disables that unit.
- `vpsInboundApplyScript` backs up, base64-writes a temp file, runs
  `sing-box check`, atomically replaces, restarts and health-checks with
  automatic restore of the original config on failure. First-time creation
  on `sing-box-proxy` bootstraps a standard skeleton and systemd unit.
  Successful primary-endpoint edits re-run client extraction to refresh the
  ledger's `node_json`.

## REALITY keypair (`vps_reality.go`)

`POST /vps/reality/keypair` is entirely local — no SSH. It uses
`crypto/ecdh` X25519 to generate a keypair as 43-character unpadded
base64url strings (matching sing-box / Xray), returning an 8-byte hex
`shortId`. If `privateKey` is supplied it instead derives and returns the
public key (`realityPublicKeyFromPrivate`), which is the "推算公钥" button.
`decodeRealityKey`, `realityShortIDs` and `validateRealityShortID` (1–16 hex
digits) are shared by the inbound form validation and client-node
generation; REALITY TLS needs `server_name`, `private_key` and `short_id`,
not certificate paths.

## Version management & auto-update (`vps_version.go`)

- `GET /vps/versions/available` — upstream release list with the latest
  per channel; `POST /vps/version/probe` — one host or all hosts (goroutines
  capped at 4), syncing detected layout/version into the ledger.
- `POST /vps/version/upgrade` — manual switch to any valid version;
  `POST /vps/version/rollback` — restore the remote `.prev.gz` backup.
  `performVpsUpgrade` / `performVpsRollback` probe first, ensure the arch/libc
  package in the 99 cache (auto-download if missing), check free disk,
  upload to `<bin>.new` with byte-count verification, then run the remote
  script. That script verifies version, runs `sing-box check` (`-c` or `-C`),
  atomically gzip-backs-up the old binary to `<bin>.prev.gz` (+ `.prev.ver`),
  replaces and restarts, then runs `vps_health` — systemd `running`, changed
  `MainPID`, non-stale start time, stable after 2 s (crash-loop guard) — and
  auto-rolls back on failure. Results are classified by severity
  (`ROLLBACK_RESTORE_FAILED` > `ROLLBACK_FAILED` > `ROLLBACK_OK`), persisted
  to the ledger and to `vps_update_log`, and surfaced by
  `GET /vps/version/logs`.
- **Auto-update scheduler**: `vpsAutoUpdateLoop` is started by `main`.
  Global config in KV `vps_auto_update` is enabled by default with a 6 h
  interval, clamped to 1–168 h; per-host `autoUpdate` defaults **off** and
  `updateChannel` is `prerelease` (default) or `stable`. `runVpsAutoUpdateSweep`
  targets only verified, opted-in hosts (or one named host), fetches the
  release list once, and uses `shouldAutoUpdate` so it fires only on a
  strictly higher version — never a downgrade. Saving config wakes the loop
  immediately via `vpsAutoWakeCh`; each run updates `LastRunAt`/`LastRunNote`.

## Live progress (`vps_progress.go`)

`GET /vps/version/progress` reads an in-memory, mutex-protected snapshot
(5-minute TTL, 200 ms byte-report interval). Every value comes from real
signals: `progressReader` reports actual HTTP download bytes and SSH upload
bytes with throughput, and `lineHookWriter` feeds remote `STAGE=...` markers
(`verify`, `check`, `backup`, `install`, `restart`, `health`, `rollback`)
into `handleScriptLine` — there is no fabricated progress bar. Each host
operation has its own tracker/sequence so a late `defer` cannot overwrite a
newer run; sweeps publish aggregate updated/skipped/failed counts.

## Layout compatibility

Default masque layout (`/opt/sing-box-masque/sing-box`,
`/etc/sing-box-masque/config.json`, unit `sing-box-masque`) is assumed, but
`vpsVersionProbeScript` auto-detects non-standard systemd layouts from
`ExecStart` when all three overrides are empty, and per-host overrides win.
All paths/unit names must pass the absolute-path whitelist (no `..`, no
whitespace) and `shq()` escaping before entering a remote script.

## Focused tests

Go tests in `service/` cover the injection-safe deploy and script markers
(`vps_test.go`), ledger↔pool projection and "pool follows ledger"
(`pool_vps_test.go`), inbound validation / TCP-UDP conflicts / route
preservation (`vps_inbound_test.go`), REALITY keypair round-trip and
validation (`vps_reality.go` tests), version script safety, auto-update
policy and progress lifecycle (`vps_version_test.go`), and Nginx/Caddy
proxy-hint extraction (`vps_clients_test.go`).

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the /vps/* route rows.
- [SQLite Persistence](persistence-sqlite.md) — the vps + vps_update_log tables.
- [Auth, Secrets & CORS](auth-and-cors.md) — `sessionOrKeyAuth` and `X-Vault-Key`.
- [Angular Console Architecture](../architecture/console-frontend.md) — the VpsPane tab.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the shared SSH orchestration idiom.
- [Deployment](../operations/deployment.md) — running the vault-edit service.
