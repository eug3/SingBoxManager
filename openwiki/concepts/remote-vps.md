---
type: concept
title: Remote VPS Management
description: The /vps/* surface — a write-only-credential VPS ledger that is the authority for managed-node node_json, SSH masque one-click deploy, inbound and endpoint mutation, client-node extraction and sync, remote sing-box upgrade/rollback with a background auto-update scheduler, and the read-time projection into the shared pool.
tags: [vps, masque, ssh, auto-update, shared-pool, version-management, ledger, inbound]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-18T21:08:55.351Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-e3d9949f3f0aeee733c7832e
    resource: repo://service/pool_vps.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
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
generated: { by: "openwiki/0.9.0", at: "2026-12-18T21:08:55.351Z" }
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote VPS machines through the
same SSH orchestration pattern the routers use: the admin host holds
credentials and cached sing-box binaries, the VPS needs no pre-installed
scripts, and all remote work is driven by `sshExec`/`sshUploadFile`
(`service/router_ssh.go`). The design rationale is in
`docs/plan-vps-masque.md`; the implementation spans `vps.go`
(pure planning + deploy scripts), `vps_http.go` (ledger and deploy
handlers), `vps_client.go` (client extraction + sync), `vps_inbound.go`
(server inbound/endpoint mutation), `vps_version.go` (version policy,
upgrade/rollback, auto-update), `vps_progress.go` (live progress), and
`vps_reality.go` (local REALITY keypairs). The frontend is
`vps-model.ts` + `vps-pane.ts` + `vps.service.ts`.

```mermaid
flowchart TD
    BR["browser VPS tab"] --> SR["vault-edit /vps/* handlers session or vault-key auth"]
    SR -->|"pick cached tar.gz by arch and libc"| CACHE["99 version cache"]
    SR -->|"SSH upload cached binary and run script"| VPS["VPS sing-box"]
    VPS -->|"probe layout arch libc version"| SR
    SR -->|"write generated masque-client endpoint"| LEDGER["vps ledger node_json"]
    LEDGER -->|"projected at read time as vps:host"| POOL["GET /pool merged view"]
    POOL -->|"apply refs"| RT["routers and subscriptions"]
```

*One orchestrator, three artifacts: deployed VPS services, cached version
packages, and the ledger entries that the shared pool projects for routers
and subscriptions. The browser never writes a managed node into the pool
directly.*

## The ledger and auth

The `vps` table (schema in `service/db.go`, migrated idempotently by
`migrateVpsSchema`) is one row per host, keyed by `host`. SSH credentials
are **write-only**: the password is never returned by any API —
`maskVps` replaces it with `••••••` and sets a `hasPassword` flag, and
clients send an empty password to mean "keep the stored one". The same
record carries the masque parameters (`listenPort`, `addrPool`, `sni`,
`certMode`, `nodeJson`), deploy state and log, per-host layout overrides
(`binPath`/`configPath`/`serviceName`), detected `arch`/`libc`/
`installedVersion`, auto-update policy (`autoUpdate`, `updateChannel`) and
last-update status. See [SQLite Persistence](persistence-sqlite.md) for
where these values physically live and the file-permission rules.

All `/vps/*` routes require `sessionOrKeyAuth` — a login cookie or
`X-Vault-Key` — the same gate as `/router/*` (see
[Auth and CORS](auth-and-cors.md)). They are registered in `service/main.go`.

- `GET /vps/list` — masked ledger rows, the cached sing-box packages, the
  next free address pool, the global auto-update config and upstream
  "latest" versions.
- `POST /vps/save` — **ledger only, no connection**. `allowNoPassword`
  permits staging a key-based host without credentials; changing the
  password, user or port clears `sshVerified`.
- `DELETE /vps?host=` — **deletes the ledger row only**; the remote service
  is never uninstalled.
- `POST /vps/preview` — dry-run: returns the full generated config, deploy
  script and probe script without connecting to the VPS.
- `POST /vps/probe` — read-only SSH probe; on a successful credential
  match it marks the row `sshVerified`, records arch/libc/installed
  version, and returns an existing masque config summary (password only as
  a boolean).

`sshVerified` is the connection gate: most mutating client, inbound,
version and auto-update paths refuse to act on a host whose SSH channel
has not been verified. `planFromReq`/`resolvePlanFromReq` supply defaults
(SSH port 22, listen port 443, SNI = host, `self` certificate, `prerelease`
channel, next free `172.20.N.1/24` pool) and generate the primary tag with
`defaultVpsTag`.

## The ledger is the authority for managed nodes

A deployed or synced managed node has exactly one persisted home: the
`nodeJson` field of its ledger row. The shared pool is the single
read/delivery surface but does **not** store a second copy of managed
nodes: `GET /pool` projects each ledger row into a read-only `vps:<host>`
entry at read time, and `POST /pool` strips those projections before
writing to `kv` (`shared_pool_v2`). The console's
`SharedPoolService.upsertVpsClient` only refreshes that view; it no longer
adds a node to the local pool. Deploy and sync success therefore show a
"synced" result, not a new pool entry.

Projection shape, dedup rules and the masque primary-tag normalization are
**not** duplicated here — see
[Shared Pool & VPS Ledger Single Source](pool-vps-single-source.md) for the
full ownership boundary, `vpsRecordToPoolNode`/`mergeVpsProjection`/
`stripVpsProjection`, and the anti-drift invariant. The consequence for
this page is simple: **whatever writes `nodeJson` (deploy, `/vps/client`,
`/vps/sync`, primary-endpoint edits) changes what routers and
subscriptions see on the next `GET /pool`.**

## Masque deploy (`POST /vps/deploy`)

The real deploy is an explicit user action after preview and probe:

1. **Probe** (`vpsProbeScript`) reads arch, libc (musl vs glibc), root,
   systemd presence, OS, whether an existing config/binary is present, and
   whether the listen UDP port is free. A port held by another process is
   refused (409); a port held by the managed `sing-box-masque` unit is
   safe to re-take.
2. **Pick a package** with `pickCachedBinary` from the 99-side version
   cache by arch/libc (preferring the requested version), extract the
   binary with `extractBinaryFromTarGz`, and **stream it up** to
   `/tmp/sb-masque.upload`.
3. **Take over an existing deployment** if present: `readRemoteConfigRaw`
   reads the remote config as a merge base, `parseMasqueServerConfig` +
   `mergeAdopt` keep the existing password, certificate paths, SNI, port
   and address pool. `buildMasqueConfig` replaces only the
   `type=masque-server` endpoint and preserves other `endpoints`,
   `outbounds`, `route` and `dns` sections so a reinstall never silently
   drops user customizations.
4. **Run `vpsDeployScript`**: requires root + systemd; installs the binary
   via `.new` then `mv`; timestamped-backup of the old config; self-signed
   certificate only if absent (openssl or `sing-box generate tls-keypair`),
   or validate supplied cert/key paths; base64-write the config;
   `sing-box check` with **restore-on-failure**; write the systemd unit;
   `daemon-reload` + `enable` + `restart`; then verify service active,
   process age under 180 s (stale-process guard) and UDP port listening.
   A non-managed service occupying the port is only *reported*, never
   auto-fixed (no firewall/nginx/caddy changes).
5. On success, `masqueClientEndpoint` builds the client endpoint
   (`insecure: true`, `mtu: 1280`), which is stored in the ledger's
   `nodeJson` and returned to the browser.

All remote strings pass through `shq()` single-quote escaping and the
config body is base64-encoded; `deployFailReason` maps the script's
markers (`NOT_ROOT`, `CHECK_FAILED`, `STALE_SERVICE`, …) to readable
errors. Idempotency and injection safety are locked down by
`TestVpsDeployScriptIsInjectionSafe`,
`TestVpsDeployScriptQuotesSNIAndRestoresOnCheckFail` and the probe tests in
`service/vps_test.go`.

## Client nodes ↔ shared pool (`vps_client.go`)

- `POST /vps/client` reads the primary client from the ledger's `nodeJson`
  unless `refresh` is set; otherwise it reads the remote config via one
  SSH call and runs `extractClientNodeFromConfig`. Supported server types
  are `masque-server` endpoints and standard inbounds (`hysteria2`, `tuic`,
  `trojan`, `vless`, `vmess`, `shadowsocks`, `anytls`). The extracted node
  is written back to `nodeJson` (so the pool projection updates), and
  `insecure` is preserved for self-signed certificates. For REALITY
  inbounds the client `tls.reality` object is derived from the server's
  private key instead of emitting a warning.
- `POST /vps/clients` performs a **single read-only SSH pass**
  (`vpsClientsCollectScript`) collecting every sing-box service config and
  Nginx/Caddy reverse-proxy hints, then returns an importable client list
  tagged with protocol, port, TLS/SNI, transport path and a best-match
  proxy hint. Without a verified SSH channel it falls back to the one
  ledger-recorded primary client.
- `POST /vps/sync` writes shared-node edits (port/SNI/node) back to the
  ledger. When `applyRemote` is set **and** the node is `masque-client`,
  `applyClientToMasqueServerConfig` + `vpsConfigSyncScript` rewrite the
  remote masque-server config: backup, temp file, `sing-box check`, atomic
  `mv`, `systemctl restart`, health check, and **automatic restore of the
  original config on failure**. A per-host `vpsLockFor` mutex serializes
  these writes (a concurrent operation gets 409).

`normalizeMasquePrimaryTag` keeps a legacy masque tag such as
`ali-anytls` from pushing a real AnyTLS node to a `-2` suffix; it is shared
with the pool projection (see the single-source page).

## Server inbound/endpoint mutation (`vps_inbound.go`)

`POST /vps/inbound/upsert|delete` add, modify or remove an inbound or a
masque-server endpoint on an existing remote sing-box config. Creating a
first inbound on `sing-box-proxy` can bootstrap a minimal standard
skeleton plus systemd unit. Guard rails:

- strict layout whitelist and `shq()` escaping;
- cross-config **port-conflict detection per transport layer**
  (`checkInboundPortConflict`) — TCP and UDP 443 may coexist, and listen
  addresses must overlap to clash;
- backup, temp file + `sing-box check`, atomic install, restart, health
  check, and automatic restore of the original config on failure
  (`vpsInboundApplyScript`);
- deletion refuses to remove the **last** inbound/endpoint of the primary
  service; for a non-primary service the last removal stops and disables
  its unit;
- primary endpoint edits refresh the ledger via `syncLedgerAfterPrimaryEdit`,
  so the pool projection follows.

`validateServerInbound` enforces protocol-specific required fields, with
REALITY validations (server name, 32-byte base64url private key, 1–16 hex
short id, handshake port) when REALITY is enabled.

## REALITY keypairs (`vps_reality.go`)

`POST /vps/reality/keypair` generates X25519 keypairs locally with
`crypto/ecdh` (base64url, no padding, 43 characters, matching sing-box and
Xray) and can derive a public key from a supplied private key, plus a short
id — no SSH involved. This backs the console's "TLS masquerade" panel;
REALITY is currently enabled first for vless. Regression:
`service/vps_reality_test.go`.

## Version management & auto-update (`vps_version.go` / `vps_progress.go`)

- `GET /vps/versions/available` — upstream release list with the latest
  per channel; `?refresh=1` forces a fetch (otherwise cached 10 minutes).
- `POST /vps/version/probe` — probe one host or all ledger hosts
  (concurrency 4). `saveProbedLayout` syncs detected layout/arch/libc/
  version into the ledger and never overwrites an operation in progress.
- `POST /vps/version/upgrade` — manual upgrade or arbitrary version switch;
  `POST /vps/version/rollback` — restore the remote `<bin>.prev.gz` gzip
  backup. Both take the per-host lock, re-read the ledger inside it, ensure
  the package is cached (auto-download if not), guard disk space, verify
  the uploaded binary's byte count, run the remote script, then re-probe.
  The scripts verify version and config (file `-c` or directory `-C`),
  gzip-backup the old binary, `mv` it atomically, restart, and run
  `vps_health` (systemd `running`, MainPID changed, process age < 180 s,
  stable for 2 s — a stale-process and crash-loop guard). Failure
  automatically rolls back; rollback itself reverts to the running binary
  if the restored one is unhealthy. `GET /vps/version/logs` reads
  `vps_update_log`.
- `GET /vps/version/progress` — live progress from **real** download/upload
  bytes (`progressReader`) and remote `STAGE=` markers (`handleScriptLine`),
  no fake bars; 200 ms poll interval, 5-minute TTL for finished entries,
  with per-host and sweep views.

**Auto-update scheduler.** `main.go` starts `vpsAutoUpdateLoop()`. Global
config lives in `kv` under `vps_auto_update`: enabled by default, every
6 hours, clamped to 1–168 hours (`GET|POST /vps/autoupdate/config`);
saving wakes the loop immediately through a buffered wake channel. Per
host, `autoUpdate` defaults **off** and `updateChannel` is `prerelease`
(default) or `stable` (`POST /vps/autoupdate/policy`). Each sweep
(`POST /vps/autoupdate/run` for an immediate run) targets only hosts with
a verified SSH channel, fetches the upstream list, and for each host uses
`selectLatestRelease` + `shouldAutoUpdate`: it acts **only on a strictly
higher version and never downgrades** (non-standard or missing versions
are skipped). Every ordered upgrade goes through the same guarded
`performVpsUpgrade`, and every attempt lands in `vps_update_log`.

## Layout compatibility and security invariants

The default masque layout is
`/opt/sing-box-masque/sing-box` + `/etc/sing-box-masque/config.json` +
unit `sing-box-masque`, but `resolveVpsLayout` returns an `autoDetect`
flag when all three overrides are empty, letting the version probe
discover non-standard systemd layouts and persist them into the ledger;
explicit per-host overrides always win. `validateVpsLayout` accepts only
safe absolute paths (no `..`, whitespace or shell metacharacters) and
well-formed unit names, and every interpolated path/unit/user value goes
through `shq()`. Directory-based configs are supported by `sing-box check
-C`. SSH passwords are never echoed to logs or APIs, deploy/sync are
user- or scheduler-triggered only, and no routine mutates firewall rules
or other services.

## Focused tests

- `service/vps_test.go` — deploy/probe script injection safety, SNI quoting,
  restore-on-check-failure, and port-owner detection.
- `service/vps_version_test.go` — layout validation, version parsing,
  channel selection, never-downgrade (`shouldAutoUpdate`), upgrade/rollback
  scripts, auth on version handlers, schema migration idempotence, and
  progress-tracker lifecycle.
- `service/vps_inbound_test.go` — auth on inbound handlers and apply-script
  security/markers.
- `service/vps_clients_test.go` — client-list auth, Nginx/Caddy proxy-hint
  parsing, and client extraction (including masque tag normalization).
- `service/vps_reality_test.go` — keypair round-trip, public-key derivation
  and short-id validation.
- `service/pool_vps_test.go` and `web/console/test/ops/pool-nodes.mjs` —
  the ledger-as-authority projection and "no duplicate pool write" behavior
  (detailed on the [single-source page](pool-vps-single-source.md)).
- `web/console/test/ops/vps-model.mjs` — frontend deploy→node translation
  and form logic.

## Related pages

- [Shared Pool & VPS Ledger Single Source](pool-vps-single-source.md) —
  the projection/dedup mechanics and why the ledger is authoritative.
- [Go Service Module Map](../architecture/service-modules.md) — the /vps/* route rows.
- [SQLite Persistence](persistence-sqlite.md) — the vps + vps_update_log tables.
- [Angular Console Architecture](../architecture/console-frontend.md) — the VpsPane tab.
- [Auth and CORS](auth-and-cors.md) — the session/`X-Vault-Key` gate.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the shared SSH orchestration idiom.
