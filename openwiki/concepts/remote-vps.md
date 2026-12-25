---
type: concept
title: Remote VPS Management
description: The /vps/* surface — the SQLite VPS ledger as the single source of truth for managed nodes, masque/AnyTLS one-click deploy with live progress, inbound/endpoint mutation with REALITY support, client-node extraction, per-host sing-box version upgrade/rollback, and the background auto-update scheduler.
tags: [vps, masque, anytls, reality, ssh, auto-update, shared-pool, version-management]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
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
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-78eb7164c33c99d64b795e6c
    resource: repo://web/console/src/app/vps-model.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote VPS machines with the same
orchestration idiom the routers use: the admin host holds credentials,
scripts and cached binaries, and the VPS itself needs no pre-installed
agent. Spec rationale lives in `docs/plan-vps-masque.md`; the `/vps/*`
implementation spans `vps.go` (deploy scripts + config builders),
`vps_http.go` (ledger, probe, deploy), `vps_client.go` (client
extraction/sync), `vps_inbound.go` (inbound/endpoint mutation),
`vps_reality.go` (REALITY keys), `vps_version.go` (versions +
auto-update) and `vps_progress.go` (live progress).

```mermaid
flowchart TD
    BR["console VPS tab (vps-pane.ts)"] --> API["/vps/* handlers"]
    API --> LEDGER[("vps ledger table")]
    API -->|"probe / deploy / inbound / upgrade scripts over SSH"| VPS["remote sing-box"]
    API -->|"pick cached tar.gz by arch + libc"| CACHE["99 version cache"]
    LEDGER -->|"read-time projection id=vps:host"| POOL["shared pool (GET /pool)"]
    POOL --> RT["router config / subscriptions"]
    VPS -->|"read-only collect: configs + nginx/caddy hints"| API
```

*One orchestrator, three artifacts: the ledger (authoritative for
managed nodes), the version cache, and the shared pool that projects the
ledger.*

## The ledger is the single source of truth

The `vps` table (see [SQLite Persistence](persistence-sqlite.md)) owns
every field a managed host needs: SSH credentials (`password` is
write-only — `maskVps()` replaces it with `••••••` and sets
`hasPassword`), masque parameters (`sni`, `listenPort`, `addrPool`,
`certMode` self|existing, `certPath`/`keyPath`), the generated client
node (`nodeJson`), deploy state/log, per-host layout overrides
(`binPath`/`configPath`/`serviceName`), probed `arch`/`libc`/
`installedVersion`/`hasBackup`, the auto-update policy
(`autoUpdate`, `updateChannel`) and the last update status message.

Because `nodeJson` is authoritative, the shared pool does **not** persist
a second copy: `GET /pool` projects each ledger record into a read-only
pool entry with `id = "vps:<host>"` (`vpsRecordToPoolNode` /
`mergeVpsProjection` in `pool_vps.go`), and `POST /pool` strips
`vps:`-prefixed entries before writing KV. See
[Shared Pools and Subscriptions](shared-pools-and-subscriptions.md) for
the projection, dedupe and subscription-composition rules; from this
page's side the contract is simply *"write the ledger, the pool follows"*.
The console's `upsertVpsClient()` therefore only triggers a re-sync — it
no longer pushes a node copy into the pool.

`planFromReqOpts`/`resolvePlanFromReq` (pure, unit-tested) merge a
request with the existing ledger row and apply the defaults: user
`root`, SSH port 22, listen port 443 (or the previous value), SNI =
host, an auto-picked `172.20.N.1/24` address pool via `nextAddrPool`,
`updateChannel` normalized to `prerelease`|`stable`, and the masque user
password reused from the existing `nodeJson` (otherwise a fresh 16-byte
hex token). `sshVerified` is cleared whenever the user, port or password
changes, so an unverified host is always visible as such.

All `/vps/*` routes use the same `sessionOrKeyAuth` guard as `/router/*`
(login cookie or `X-Vault-Key`; see [Auth and CORS](auth-and-cors.md)).

| Route | Role |
|---|---|
| `GET /vps/list` | masked ledger + 99 cache packages + next free addrPool + auto-update config + peeked latest versions |
| `POST /vps/save` | ledger only, no connection (`allowNoPassword` stages a key-based host) |
| `DELETE /vps?host=` | ledger only — the remote host is never uninstalled |
| `POST /vps/preview` | dry run: returns config + deploy script + probe script without connecting |
| `POST /vps/probe` | read-only probe (arch, libc, root, systemd, port owner, existing version, remote masque summary) |
| `POST /vps/deploy` | the real one-click deploy |
| `POST /vps/client` · `/vps/clients` · `/vps/sync` | client extraction / multi-service collection / write-back |
| `POST /vps/inbound/upsert` · `/vps/inbound/delete` | mutate inbounds or masque-server endpoints |
| `POST /vps/reality/keypair` | X25519 keypair generation / public-key derivation |
| `GET /vps/versions/available`, `POST /vps/version/probe\|upgrade\|rollback`, `GET /vps/version/logs\|progress` | version management |
| `GET\|POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy\|run` | auto-update scheduler control |

## One-click masque deploy

`POST /vps/deploy` runs probe → package → upload → script → verify →
endpoint:

1. **Probe** (`vpsProbeScript`): emits `ARCH=`, `LIBC=`, `ROOT=`,
   `HAS_SYSTEMD=`, `PORT_INUSE=`/`PORT_OWNER=`, `OS=`, `EXISTING=`,
   `EXISTING_VER=`. `PORT_OWNER` is `ours` only when the UDP listener
   belongs to `sing-box` *and* unit `sing-box-masque` is active;
   anything else is reported as `other:<process>` and deploy is refused
   (HTTP 409) — the orchestrator never touches firewalls or other
   services. Deploy also requires root + systemd.
2. **Adopt an existing deployment**: when the host already has a config,
   the raw remote JSON is read once and used as the merge base, and
   `parseMasqueServerConfig` + `mergeAdopt` carry forward the live
   values — password always, cert paths / listen port / address pool only
   when the request did not specify them. `buildMasqueConfig` replaces
   just the `type=masque-server` endpoint and leaves `outbounds`,
   `route`, `dns`, `inbounds` and other endpoints (e.g. tailscale)
   untouched; a non-JSON remote config is refused rather than
   overwritten. The adopted values are written back into the ledger and
   returned as `adopted`.
3. **Package**: `pickCachedBinary` selects a tar.gz from the 99 version
   cache matching the probed arch and libc (musl variant vs default/
   glibc), preferring the requested version, else the highest.
4. **Upload + script**: the extracted binary goes to `/tmp/sb-masque.upload`
   and `vpsDeployScript` runs the idempotent sequence — install to
   `<bin>.new`, verify `version`, `mv` into place, timestamped
   `config.json.bak-*`, self-signed cert generation (openssl, falling
   back to `sing-box generate tls-keypair`) unless `certMode=existing`,
   base64-delivered config write, `sing-box check` with restore-on-fail,
   systemd unit write, `restart` (never `enable --now`, which is a no-op
   for an already-running unit), then verification: `is-active`, a
   stale-process guard on `ActiveEnterTimestampMonotonic` (age > 180 s →
   `STALE_SERVICE`), and an `ss -lunH` UDP listen check.
5. **Success** (`OK_DEPLOYED`): the ledger row becomes `state=deployed`
   with `nodeJson` = the generated `masque-client` endpoint
   (`masqueClientEndpoint`: UDP port, `username=masque`, `version: 3`,
   `mtu: 1280`, TLS with `insecure: true` for the self-signed cert),
   plus arch/libc/installed version. Because the pool projects the
   ledger, the node is immediately visible to subscriptions.

`deployFailReason` maps each remote marker
(`MISSING_UPLOAD`, `INSTALL_FAILED`, `CHECK_FAILED`, `NOT_ACTIVE`,
`STALE_SERVICE`, …) to a human-readable cause; the last log is stored in
the ledger.

## Client nodes: extraction and write-back (vps_client.go)

- `POST /vps/client` returns the ledger's `nodeJson` (`source=ledger`)
  unless `refresh` is requested, in which case it reads the remote config
  over SSH and re-extracts. Primary lookup prefers
  `endpoints[].type == "masque-server"`, then falls back to the first
  recognized inbound: `hysteria2`, `tuic`, `trojan`, `vless`, `vmess`,
  `shadowsocks` and **`anytls`**.
- `POST /vps/clients` performs a single read-only SSH pass
  (`vpsClientsCollectScript`) that discovers every sing-box service by
  scanning `sing-box*.service` units and their `ExecStart -c/--config`,
  base64-dumps each config, and also dumps Nginx/Caddy configuration.
  `parseNginxProxyHints` / `parseNginxStreamProxyHints` /
  `parseCaddyProxyHints` extract reverse-proxy hints, and
  `buildVpsClientsList` returns every importable client with
  `service`, `configPath`, `active`, `protocol`, `kind`, `primary`, TLS
  metadata, `egress` summary, `viaProxy` and per-entry `warning`.
  Without an SSH password it degrades to `source=ledger` with the
  single saved primary client.
- `POST /vps/sync` writes shared-pool edits back: port/SNI/password/
  username/mtu are patched into the remote `masque-server` endpoint by
  `applyClientToMasqueServerConfig` (everything else preserved), and if
  the JSON actually changed, `vpsConfigSyncScript` backs up, checks the
  temp file with `sing-box check`, atomically replaces, restarts, and
  restores the backup when the unit does not come back active
  (`RESTART_FAILED_RESTORED`). Non-masque nodes are ledger-only.

Extraction carries newer protocol details:

- **AnyTLS** is a first-class protocol in extraction, validation, the
  client list and the console form (`INBOUND_PROTOCOLS`,
  `PROTOCOL_LABELS`, TLS-on-by-default, password required). AnyTLS
  counts as direct TLS (`directTLS`) so its SNI and self-signed detection
  follow the same path as trojan/hysteria2/tuic, and it never gets a
  `transport` block.
- **REALITY**: when the server's `tls.reality.enabled` is true,
  `extractInboundClient` derives the client `public_key` from the server
  private key (`realityPublicKeyFromPrivate`), takes the first
  `short_id`, and adds `tls.utls = {enabled, fingerprint: "chrome"}`
  (REALITY without uTLS falls back to ordinary traffic). An invalid
  private key produces a warning instead of a hard failure.
- **Self-signed certificates**: `tlsCertLikelySelfSigned` treats paths
  containing `acme`/`letsencrypt`/`certbot`/`fullchain` as trusted and
  `sing-box-masque`/`/xray/`/`*cert.pem` as self-signed, forcing
  `tls.insecure = true` so the generated client actually connects.
- **Loopback-only listeners**: if an inbound binds `127.0.0.1`/`::1`
  (typical for Nginx `stream` SNI multiplexing or ws/grpc behind a web
  server), `matchProxyHint` picks the best matching reverse-proxy hint
  (active > TLS > SNI match > path prefix) and the client is emitted with
  the proxy's public port, SNI and `viaProxy`; with no hint the entry
  carries an explicit warning.
- **Masque primary-tag normalization**: `normalizeMasquePrimaryTag`
  repairs legacy rows where the primary masque node's tag was set to a
  protocol suffix (e.g. `ali-anytls`, `ali-ss-2`). Such tags are
  normalized to `<base>-masque` so the real AnyTLS/SS node keeps its own
  name instead of being pushed to `ali-anytls-2`. The rule is applied
  consistently in `extractClientNodeFromConfig`,
  `extractClientsFromConfig`, `ledgerClientEntry` and the pool
  projection `vpsRecordToPoolNode`, so ledger, client list and pool
  agree.

## Inbound / endpoint mutation (vps_inbound.go)

`POST /vps/inbound/upsert` (`mode=create|update`) and
`POST /vps/inbound/delete` edit `inbounds` or `endpoints` on any
managed sing-box service of that host, after a fresh read-only collect.

- **Supported protocols**: `shadowsocks`, `vmess`, `vless`, `trojan`,
  `hysteria2`, `tuic`, `anytls` for `inbounds`; only `masque-server`
  for `endpoints`. `validateServerInbound` requires the per-protocol
  secrets (password / uuid / tuic uuid+password / masque users[0]
  password + `address`).
- **TLS / REALITY validation**: TLS is required for masque-server,
  hysteria2, tuic, anytls and any inbound with `tls.enabled`. REALITY
  needs no certificate but must have `server_name`, a decodable 32-byte
  X25519 `private_key` and a 1–16 hex `short_id`; otherwise
  `certificate_path`/`key_path` (or an `acme` block) are required.
  `POST /vps/reality/keypair` generates the keypair locally on the admin
  host (X25519, base64url without padding) and a random 8-byte
  `short_id`, or derives the public key from a supplied private key — no
  SSH involved, and the private key only ever lives in the server config.
- **Path guard**: the target `configPath`/`service` must belong to a
  config discovered on the host, except the first `create` on the default
  `sing-box-proxy` / `/etc/sing-box-proxy/config.json`, which bootstraps
  `defaultSingboxProxySkeleton` and its systemd unit.
- **Port conflicts**: `checkInboundPortConflict` scans every collected
  config on the host and rejects a clash only when listen addresses
  overlap and the transport layers collide — so UDP 443 and TCP 443 may
  coexist, while two UDP listeners on the same port cannot.
- **Atomic apply**: `vpsInboundApplyScript` backs up, writes a temp
  file, runs `sing-box check`, replaces atomically, restarts, waits 2 s
  and restores the backup if the unit is not active. Deleting the last
  remaining entry of the **primary** service is refused; emptying a
  non-primary service stops and disables its unit instead
  (`APPLY_STOPPED_OK`). Editing the primary `masque-server` endpoint
  re-runs `extractClientNodeFromConfig` so `nodeJson` follows
  (`syncLedgerAfterPrimaryEdit`). Every mutation response returns a fresh
  `clients` payload so the console can re-render without another round
  trip.

## Version management & auto-update (vps_version.go)

- `GET /vps/versions/available` returns the upstream release list with
  the best `prerelease` and `stable` version; `POST /vps/version/probe`
  probes one host or all hosts (concurrency 4) and syncs the detected
  layout/arch/libc/version/backup into the ledger. Auto-detection of a
  non-standard layout only happens when all three override fields are
  empty (`resolveVpsLayout` → `autoDetect`).
- `POST /vps/version/upgrade` performs a manual upgrade **or** an
  arbitrary version switch: probe → ensure the 99 cache holds the
  package (downloads and sha-verifies if missing) → free-space check →
  upload to `<bin>.new` with byte-count verification → run
  `vpsUpgradeScript`, which verifies the new binary's version, runs
  `sing-box check` (file or directory form), gzip-backs-up the old
  binary to `<bin>.prev.gz` (+ `.prev.ver`), installs, restarts, then
  runs `vps_health` (unit `running`, `MainPID` changed, process age
  ≤ 180 s, still alive after 2 s — a crash-loop guard) and
  auto-restores `.prev.gz` on failure.
- `POST /vps/version/rollback` restores from `.prev.gz`, keeps the
  current binary as `<bin>.cur.tmp`, and reverts to it if the rollback
  is unhealthy.
- Version/channel policy is pure and unit-tested:
  `normalizeUpdateChannel` (default `prerelease`),
  `selectLatestRelease`, and `shouldAutoUpdate`, which requires both
  versions to be standard semver and `latest > current` — a sweep never
  downgrades.
- **Auto-update scheduler**: `vpsAutoUpdateLoop` is started from
  `main.go` and reads its global config from kv `vps_auto_update`
  (default enabled, every 6 h, clamped to 1–168 h). Per-host
  `autoUpdate` defaults **off** and `updateChannel` picks the channel;
  hosts without a password or with `sshVerified=false` are skipped in
  scheduled sweeps. `saveVpsAutoUpdateCfg` writes the KV row and pokes a
  wake channel so the timer is recomputed immediately. `runVpsAutoUpdateSweep`
  is serialized (`vpsAutoRunMu`), holds a per-host lock while upgrading
  (`vpsLockFor` — the same lock that makes concurrent inbound/deploy
  operations return 409), and every attempt lands in `vps_update_log`
  with its trigger (`auto` / `manual` / `rollback`), versions, status,
  message and elapsed seconds, exposed by `GET /vps/version/logs`.
- `POST /vps/autoupdate/policy` also persists per-host layout overrides,
  validated by `validateVpsLayout`.

## Live progress (vps_progress.go)

`GET /vps/version/progress` returns in-memory progress for each host
(`items`, plus `item` for `?host=`, `activeHosts`) and the current sweep
(`sweep`). Progress is driven by real signals only — no synthetic bars:

- `progressReader` wraps the HTTP download body and the SSH upload
  stream (`sshUploadFileProgress`) to report done/total bytes and B/s,
  throttled to `vpsProgressPollInterval` (200 ms); `lineHookWriter` feeds
  complete lines from the remote script to `handleScriptLine`, which
  maps `STAGE=decompress|verify|check|backup|install|restart|health|rollback`
  markers onto the step model.
- Steps differ per action (`buildVpsSteps`): upgrade = probe → package
  → upload → apply → verify; rollback = probe → apply → verify; check =
  probe → check. Finished entries are pruned after `vpsProgressTTL`
  (5 min). The console polls every 500 ms while any host or sweep is
  active and stops when idle.

## Layout compatibility and guard rails

The default masque layout (`/opt/sing-box-masque/sing-box`,
`/etc/sing-box-masque/config.json`, unit `sing-box-masque`) is assumed,
but probe auto-detects non-standard systemd layouts and per-host
overrides win. Every path must be absolute and match
`^/[a-zA-Z0-9._/@+\-]+$` with no `..` segment, and every unit name must
match `^[a-zA-Z0-9@_.:-]+$`; every interpolated value additionally goes
through `shq()` single-quote escaping, and config payloads travel as
base64 rather than heredocs. Passwords never appear in argv. Remote
`sing-box check` failures always leave the original config in place, and
a directory config (`configPath` pointing at a directory) is rejected
with `DIR_CONFIG_UNSUPPORTED` rather than guessed at.

## Tests that pin this behaviour

`vps_test.go` (tag/addrPool pure functions, `masqueClientEndpoint`
shape, deploy-script injection safety, restart+stale guard, config
merge, adopt merge), `vps_clients_test.go` (AnyTLS extraction, AnyTLS
behind an Nginx stream proxy, self-signed detection, masque tag
collision, collect-script safety, nginx/caddy hint parsing),
`vps_inbound_test.go` (protocol/path validation, TCP/UDP conflict rules,
route-preserving upsert/delete, apply-script markers),
`vps_reality_test.go` (keypair round-trip, invalid private key,
short_id rules, server-side REALITY validation),
`vps_version_test.go` (layout validation, semver parsing, channel
selection, probe parsing, upgrade/rollback script markers, fail-reason
mapping, schema migration, progress tracker lifecycle) and
`pool_vps_test.go` (projection, merge, strip, pool follows ledger).

## Related pages

- [SQLite Persistence](persistence-sqlite.md) — the `vps` and `vps_update_log` tables.
- [Shared Pools and Subscriptions](shared-pools-and-subscriptions.md) — the ledger → pool projection and subscription composition.
- [SSH Terminal](ssh-terminal.md) — the shared SSH exec/upload transport used by every `/vps/*` script.
- [sing-box Version Upgrade](../workflows/singbox-version-upgrade.md) — the 99 version cache and release channel used here.
- [Go Service Module Map](../architecture/service-modules.md) — the `/vps/*` route rows.
- [Angular Console Architecture](../architecture/console-frontend.md) — the VpsPane tab (`vps-pane.ts`, `vps-model.ts`, `vps.service.ts`).
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the shared SSH orchestration idiom.
