---
type: concept
title: Remote VPS Management
description: The /vps/* surface — the VPS ledger as the single authoritative record of managed nodes, masque one-click deploy and dry-run preview, guarded inbound/endpoint mutation, client-node extraction that the shared pool projects read-only, remote sing-box upgrade/rollback with real-byte progress, and the background auto-update scheduler.
tags: [vps, masque, ssh, auto-update, shared-pool, version-management]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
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
  - id: openwiki-source-582ad72b88904786cb28032a
    resource: repo://service/vps_test.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-78eb7164c33c99d64b795e6c
    resource: repo://web/console/src/app/vps-model.ts
  - id: openwiki-source-1048b6f408032302ce106ed3
    resource: repo://web/console/src/app/vps-pane.ts
  - id: openwiki-source-9dc6150ee6f72f9e697a2db5
    resource: repo://web/console/src/app/vps.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote Linux VPS machines through the same
SSH orchestration idiom the routers use: the admin host (99) holds the
credentials and the cached release binaries, and the VPS itself needs no
pre-installed agent, script or cron entry. Design rationale is in
`docs/plan-vps-masque.md`; the implementation is split across `vps.go` (ledger
model, probe/deploy scripts, pure plan helpers), `vps_http.go` (ledger and
deploy routes), `vps_client.go` (client-node extraction and sync),
`vps_inbound.go` (inbound/endpoint mutation), `vps_reality.go` (REALITY keys),
`vps_version.go` (probe/upgrade/rollback orchestration and the auto-update
scheduler), `vps_progress.go` (in-memory live progress), and `pool_vps.go` on
the shared-pool read side. Every `/vps/*` route is gated by `sessionOrKeyAuth`
(login session cookie or `X-Vault-Key`), the same check the `/ssh/*` routes use.

```mermaid
flowchart TD
    UI["vps-pane console tab"] --> API["/vps handlers behind sessionOrKeyAuth"]
    API -->|"SSH upload binary and run script"| HOST["managed VPS sing-box service"]
    HOST -->|"probe arch, libc, layout, version"| API
    CACHE["99 version cache tar.gz"] -->|"pick by arch and libc"| API
    API --> LEDGER["vps table, the single source of truth"]
    LEDGER -->|"node_json projected read-only as id vps host"| POOL["GET /pool node list"]
    POOL -->|"config apply and subscription"| ROUTER["routers"]
```

*One orchestrator, three artifacts: the ledger record of each managed VPS, the
cached release packages it deploys, and the pool entries routers consume.*

## The ledger and its routes

The SQLite `vps` table is the ledger, keyed by `host`. Besides the deploy
parameters (user, password, SSH port, SNI, listen port, `172.20.N.1/24` address
pool, certificate mode/paths, desired `version`) it carries the operational
columns: `state` (`new`/`deployed`/`failed`), `node_json`, the layout overrides
`bin_path`/`config_path`/`service_name`, `arch`, `libc`, `installed_version`,
`has_backup`, `auto_update`, `update_channel`, `last_check_at`,
`last_update_at`, `last_update_status`, `last_update_msg`, `ssh_verified`. The
SSH password is write-only: `maskVps` masks it on every response and reports
`hasPassword` instead, and a blank password on a later request means "keep the
stored one".

Layout overrides go through `validateVpsLayout`: paths must be absolute and
match `^/[a-zA-Z0-9._/@+\-]+$` with no `..` segment, the systemd unit name must
match `^[a-zA-Z0-9@_.:-]+$`. Empty values mean the default masque layout. Every
value that reaches a remote script is single-quote escaped by `shq()`.

| Route | Behaviour |
| --- | --- |
| `GET /vps/list` | Masked ledger rows, cached sing-box packages, the next free `172.20.N.1/24`, the global auto-update config and the peeked latest version per channel. |
| `POST /vps/save` | Ledger only, no SSH. `allowNoPassword` (or an already password-less row) permits staging a host before SSH is verified; changing user, port or password clears `sshVerified`. |
| `POST /vps/preview` | Dry run: returns the generated masque-server config, the deploy script and the probe script without connecting. |
| `POST /vps/probe` | Read-only SSH probe (arch, libc, root, systemd, UDP port owner, existing config/version). If a deployment already exists it also returns the current masque-server fields with `hasPassword` rather than the password. On success it marks `sshVerified` and stores arch/libc/last-check. |
| `POST /vps/deploy` | The real deploy (next section). |
| `DELETE /vps?host=` | Deletes the ledger row only; nothing is uninstalled remotely. |
| `POST /vps/client`, `POST /vps/clients`, `POST /vps/sync` | Client-node extraction and ledger/pool/remote sync. |
| `POST /vps/inbound/upsert`, `POST /vps/inbound/delete` | Guarded inbound/endpoint mutation on the remote config. |
| `POST /vps/reality/keypair` | X25519 keypair generation (and public key derivation from a private key). |
| `GET /vps/versions/available`, `POST /vps/version/probe`, `POST /vps/version/upgrade`, `POST /vps/version/rollback`, `GET /vps/version/logs`, `GET /vps/version/progress` | Version surface. |
| `GET /vps/autoupdate/config`, `POST /vps/autoupdate/config`, `POST /vps/autoupdate/policy`, `POST /vps/autoupdate/run` | Scheduler configuration, per-host policy and on-demand sweep. |

`resolvePlanFromReq` merges the request with the existing row and fills
defaults: user `root`, SSH port 22, listen port 443, SNI equal to the host,
cert mode `self`, update channel `prerelease`. When neither request nor ledger
supplies an address pool it allocates the next unused `172.20.N.1/24`
(`nextAddrPool`, N in 0..254, error when exhausted). The masque user password is
reused from the ledger's `nodeJson` when present, otherwise freshly generated.
The node tag comes from `defaultVpsTag` (lowercased, sanitized, at most 40
characters, `vps-` prefix when the first character is not a letter).

## Deploy orchestration

```mermaid
sequenceDiagram
    participant Pane as vps-pane
    participant API as vps_http
    participant Cache as 99 version cache
    participant VPS as Remote VPS
    participant Ledger as vps table

    Pane->>API: POST /vps/deploy form
    API->>API: resolve plan against ledger row
    API->>VPS: sshExec read-only probe script
    VPS-->>API: ARCH LIBC ROOT HAS_SYSTEMD PORT_OWNER EXISTING
    alt no systemd or not root or foreign port owner
        API-->>Pane: 400 or 409, nothing written remotely
    else probe acceptable
        API->>VPS: cat existing config when a deployment exists
        VPS-->>API: base config JSON plus adopted masque-server fields
        API->>API: buildMasqueConfig merges only the masque-server endpoint
        API->>Cache: pickCachedBinary by arch and libc
        Cache-->>API: tar.gz extracted to a temporary sing-box binary
        API->>VPS: sshUploadFile to /tmp/sb-masque.upload
        API->>VPS: run idempotent deploy script
        VPS-->>API: OK_DEPLOYED plus script log
        API->>Ledger: node_json, installedVersion, state deployed
        API-->>Pane: client node and deploy log
    end
```

*Deploy path: probe, adopt, merge, upload, run, verify, record — the ledger
write is the only persistence step.*

Points worth knowing:

- **Hard preconditions.** No systemd, a non-root SSH user, or a UDP port held
  by a process that is not our own `sing-box-masque` unit aborts before any
  upload (HTTP 400/409). The probe reports `PORT_OWNER=ours` only when the
  owning process is `sing-box` *and* the managed unit is active, so
  reinstallation over our own deployment stays allowed.
- **Adoption of an existing deployment.** When the probe finds a deployment, the
  deploy reads the remote config once, uses its raw JSON as the merge base for
  `buildMasqueConfig` (only the `type=masque-server` endpoint is replaced, so
  `outbounds`/`route`/`dns` and other endpoints such as tailscale survive), and
  `mergeAdopt` keeps the remote password and adopts certificate paths, listen
  port and address pool unless the request explicitly supplied them. Adopted
  values are written back into the ledger row.
- **Package selection.** `pickCachedBinary` matches the probed arch and
  libc (musl variant for musl hosts, default or glibc variant otherwise),
  prefers the requested version, else the highest cached version. A missing
  package fails with a hint to download it on the version page.
- **The remote script** installs to `$BIN.new`, verifies it runs, then atomically
  moves it over `$BIN`; backs up an existing `config.json`; generates a
  self-signed certificate only when one is missing (openssl, falling back to
  `sing-box generate tls-keypair`) or validates the supplied paths in `existing`
  mode; writes the config from base64; runs `sing-box check` and restores the
  backup (or removes the new file) on failure; installs the systemd unit and
  always `restart`s (an `enable --now` would be a no-op for a running unit);
  then re-reads state and rejects a stale process whose
  `ActiveEnterTimestampMonotonic` age exceeds 180 s. It reports a distinct
  marker per failure (`MISSING_UPLOAD`, `CERT_FAILED`, `CHECK_FAILED`,
  `NOT_ACTIVE`, `STALE_SERVICE`, `LISTEN_MISSING`, ...) which
  `deployFailReason` translates for the UI.
- **Result.** On success the ledger row gets `state=deployed`, the new
  `installedVersion`, arch/libc, the deploy log, and `node_json` holding the
  generated `masque-client` endpoint (`server` is the SNI when set, otherwise
  the host; `tls.insecure` is true because the certificate is self-signed by
  default). Nothing is written into the shared-pool kv — see the next section.

## Layout compatibility

The default masque layout (`/opt/sing-box-masque/sing-box`,
`/etc/sing-box-masque/config.json`, unit `sing-box-masque`) is assumed, but
`resolveVpsLayout` enables auto-detection only while all three overrides are
empty; the probe script then inspects `sing-box-masque`, `sing-box` and every
other `sing-box*` systemd unit's `ExecStart` to discover the binary and config
path, and `saveProbedLayout` persists the detected triple so later operations
target the same files. Explicit per-host overrides always win. Port ownership
detection parses `ss -lunpH` and compares the owning process name, which is
reported back as `none`, `ours` or `other:<name>`.

## Client nodes ↔ shared pool

The ledger is the single authoritative record for managed nodes; the shared pool
is only a read/dispatch surface. `GET /pool` calls `mergeVpsProjection`, which
projects each ledger row's `nodeJson` into a read-only pool entry with id
`vps:<host>` (`kind=endpoint` when the type starts with `masque`, `outbound`
otherwise) and drops superseded copies: legacy `vps:` entries, entries with
`vpsHost` plus the same tag, and same-tag/same-server duplicates left over from
the old two-copy scheme. `POST /pool` calls `stripVpsProjection` before saving,
so a projection can never become a second stored copy. Hand-added pool nodes
(including other protocols on the same host) remain untouched. This is why
editing a managed node in one place immediately changes what the console shows,
what subscriptions synthesize, and what `TestPoolFollowsVpsRecord` asserts. The
pool endpoint rows themselves are catalogued in the
[Go Service Module Map](../architecture/service-modules.md).

Projection also repairs a legacy tag collision: `normalizeMasquePrimaryTag`
rewrites a primary masque tag that was overwritten by a protocol suffix
(`<base>-anytls`, `<base>-ss`, `<base>-hy2`, ..., including `-2` style
suffixed variants) back to `<base>-masque`, so the real protocol node can keep
its own name.

Three routes keep the client and server sides in step:

- `POST /vps/client` — returns the host's primary client node. Without
  `refresh` it answers straight from the ledger's `nodeJson` (`source=ledger`);
  otherwise it reads the remote config over SSH and runs
  `extractClientNodeFromConfig`, preferring a `masque-server` endpoint
  (`kind=endpoint`) and falling back to a standard proxy inbound
  (hysteria2/tuic/trojan/vless/vmess/shadowsocks, `kind=outbound`). The extracted
  node and adopted SNI/port/certificate metadata are saved back into the ledger.
- `POST /vps/clients` — one read-only SSH pass. The collection script emits
  every recognised sing-box config (the ledger layout, `sing-box-proxy`,
  `sing-box`, and any `sing-box*.service` found in the systemd directories),
  plus Nginx and Caddy configuration files (capped at 128 KB, base64). The Go
  side parses reverse-proxy hints (Nginx `proxy_pass`/stream blocks, Caddy site
  blocks) so a loopback listen port published through a TLS-terminating proxy is
  exported with the proxy's public port and SNI. When SSH is not configured it
  degrades to the ledger entry with an explicit warning.
- `POST /vps/sync` — pushes console edits (node JSON, listen port, SNI) back to
  the ledger. With `applyRemote=true` and a `masque-client` node it also reads
  the remote config, applies the client-side values onto the masque-server
  endpoint through `applyClientToMasqueServerConfig` (preserving `address`,
  certificate paths, `advertise_routes`, other endpoints and the
  `outbounds`/`route`/`dns` sections) and runs `vpsConfigSyncScript`, which
  validates with `sing-box check`, backs up, restarts and restores on failure.
  A no-op diff reports `changed=false` and skips the restart; other protocol
  types report `remoteSynced=false` with a note.

## Inbound and endpoint mutation

`POST /vps/inbound/upsert` (mode `create` or `update`) and
`POST /vps/inbound/delete` mutate a single item in the `inbounds` or `endpoints`
array of a remote sing-box config. Guard rails, in order:

- The target config must already be in the collected snapshot
  (`validateInboundTargetWithRec`); the one exception is creating the first
  inbound of the default `sing-box-proxy` at `/etc/sing-box-proxy/config.json`,
  which is allowed to bootstrap a minimal skeleton
  (`log`/`inbounds`/`outbounds(direct)`/`route`) and its systemd unit.
- Paths and unit names pass `validateVpsLayout`; the payload passes
  `validateServerInbound` (protocol-specific checks including REALITY fields)
  and `normalizeServerInbound`.
- `checkInboundPortConflict` scans every collected config and rejects a
  conflicting listen port **per transport layer**: TCP and UDP on the same port
  may coexist (so UDP 443 masque plus TCP 443 nginx is fine), wildcard listens
  overlap any address, and an unrelated protocol's transport is inferred from
  its type (`masque-server`/`hysteria2`/`tuic` are UDP, `shadowsocks` depends on
  `network`). The item being edited is skipped in its own config.
- `locateConfigItem` resolves the original item by index, then tag, then
  type+port, and refuses ambiguous or missing matches (forcing a list refresh).
- `vpsInboundApplyScript` backs up the config, writes a temp file, runs
  `sing-box check` against it, moves it into place, restarts the unit, and on
  restart failure or a non-active unit restores the backup and restarts again
  (`RESTART_FAILED_RESTORED`). Deleting the last inbound of the primary service
  is rejected (`applyInboundDeleteFromConfig`); deleting down to zero items on a
  non-primary service stops and disables its unit instead. When the primary
  service's `endpoints` change, `syncLedgerAfterPrimaryEdit` re-extracts the
  client node so `nodeJson` (and therefore the pool projection) follows.
- Before returning, the handler re-collects the remote client list so the UI
  refreshes from the host's real state.

`POST /vps/reality/keypair` generates X25519 keypairs locally with Go's
`crypto/ecdh` (unpadded base64url, matching sing-box/Xray), can derive a public
key from a supplied private key, and enforces the 32-byte key and 1–16 hex
`short_id` formats used by the inbound validator and the client extractor. No
key material passes over SSH from the admin host.

## Version management: probe, upgrade, rollback

- `GET /vps/versions/available` returns the upstream release list plus the
  newest version per channel; `?refresh=1` forces a fetch.
- `POST /vps/version/probe` probes one host or all ledger hosts (concurrency 4)
  and syncs the detected layout, arch/libc, installed version and backup state
  into the ledger. A host that is mid-operation is left alone rather than having
  its row overwritten.
- `POST /vps/version/upgrade` switches a host to an explicit version (manual
  upgrade or arbitrary version switch); `POST /vps/version/rollback` restores
  the binary from the remote `<bin>.prev.gz`.

Both go through `performVpsUpgrade` / `performVpsRollback`, which share these
invariants:

- A per-host mutex (`vpsLockFor`) is taken with `TryLock`; a busy host answers
  409 instead of queuing. The ledger row is re-read under the lock, and a host
  with no SSH password is refused up front.
- The remote probe must succeed, be root and have systemd. Upgrade also requires
  enough free space (binary size + 40 % + 8 MB, else 507) and ensures the
  matching package exists in the 99 cache, downloading it when missing.
- The upgrade script verifies the new binary's `version` output contains the
  target version (`VERSION_MISMATCH` otherwise), checks the config with the new
  binary before touching anything (`-c` for a file, `-C` for a config
  directory), gzips the old binary to `<bin>.prev.gz` plus a `.prev.ver` record,
  atomically swaps the binary and restarts the unit.
- Health checks use `vps_health`: up to 15 attempts requiring the unit to be
  active, `SubState=running`, a `MainPID` different from the pre-restart one, a
  `ActiveEnterTimestampMonotonic` age below 180 s (stale-process guard), then
  2 s of stability with an unchanged `MainPID` (crash-loop guard).
- Failure auto-restores: upgrade decompresses `.prev.gz` and restarts
  (`ROLLBACK_OK`, status `rolled_back`, HTTP 502), reporting
  `ROLLBACK_RESTORE_FAILED` / `ROLLBACK_FAILED` when recovery itself fails;
  rollback keeps a copy of the running binary and reverts to it
  (`ROLLBACK_REVERTED`) if the restored one does not come up.
- Every attempt — success, skip, rollback or failure — is written to the ledger
  (`lastUpdateStatus`, `lastUpdateMsg`, `lastLog`, `hasBackup`,
  `installedVersion`) and appended to `vps_update_log` with the trigger, from/to
  version, status, message, truncated log and duration. `GET /vps/version/logs`
  reads that table (optionally per host and with a limit).

```mermaid
flowchart TD
    U1["performVpsUpgrade: per-host lock then probe"] --> U2["ensure package in 99 cache and check disk space"]
    U2 --> U3["upload to bin.new and verify remote byte count"]
    U3 --> U4["stream upgrade script, parse STAGE lines"]
    U4 --> U5{"binary version matches target and config check passes"}
    U5 -->|"no"| U6["remote untouched, status failed"]
    U5 -->|"yes"| U7["gzip old binary to prev.gz, atomic swap, systemctl restart"]
    U7 --> U8{"health: active, new MainPID, not stale, stable 2s"}
    U8 -->|"yes"| U9["status ok, ledger records new version"]
    U8 -->|"no"| U10["restore prev.gz, restart, health check again"]
    U10 --> U11["status rolled_back or failed"]
```

*Upgrade guard chain: nothing is replaced until the new binary is verified and
the config check passes, and an unhealthy restart rolls itself back.*

## Live progress

`GET /vps/version/progress` returns in-memory state keyed by host, plus the
current sweep. Nothing is simulated:

- **Real transfer bytes.** HTTP downloads of release archives go through
  `progressReader` (a byte-counting wrapper that reports at most every 200 ms
  with throughput), and SSH uploads go through `sshUploadFileProgress`; the
  callbacks map the reported bytes into step-relative percent bands (for example
  10–13 % for the package download and 26–52 % for the upload).
- **Real remote stages.** The upgrade and rollback scripts print `STAGE=<name>`
  markers (`decompress`, `verify`, `check`, `backup`, `install`, `restart`,
  `health`, `rollback`). The script output is streamed line by line through
  `sshExecOnLine` and `lineHookWriter`, and `handleScriptLine` turns each marker
  into a step detail and percent.
- **Monotonic and isolated.** Percent only ever increases; each operation gets a
  tracker bound to its own entry, and `activeLocked` compares entry identity so
  a finishing older operation cannot overwrite a newer operation's progress.
  Finished entries and the sweep snapshot are pruned after a 5-minute TTL.
- The step list depends on the action: upgrade uses
  `probe`/`package`/`upload`/`apply`/`verify`, rollback `probe`/`apply`/`verify`,
  a sweep check `probe`/`check`.

The console side (`vps-pane.ts`) polls this endpoint every 500 ms while any host
is running (with a 200 ms render tick), seeds a local optimistic entry when an
action is submitted and ignores a stale completed snapshot that predates that
submission, then stops polling and reloads the ledger once nothing is active.

## Auto-update scheduler

`vpsAutoUpdateLoop` is started once from `main` (`go vpsAutoUpdateLoop()`), so
distribution stays on the admin host — no cron or agent is ever installed on a
VPS.

- **Global config** lives in the kv key `vps_auto_update`
  (`enabled`, `intervalHours`, `lastRunAt`, `lastRunNote`), defaulting to enabled
  with a 6-hour interval. `clampIntervalHours` maps non-positive values to 6 and
  caps at 168, while `POST /vps/autoupdate/config` rejects anything outside
  1–168 with a 400. Saving the config clears the computed next-run fields and
  signals `vpsAutoWakeCh`, so the loop recomputes its timer immediately.
- **Per-host policy** lives in the ledger: `autoUpdate` defaults to off and
  `updateChannel` defaults to `prerelease` (`stable` is the opt-in
  alternative); both are edited along with layout overrides through
  `POST /vps/autoupdate/policy`.
- **Timing.** The loop sleeps until `lastRunAt + interval`, never sooner than
  two minutes after the current time, and waits on a timer that is also
  selectable against the wake channel; when disabled it parks on the wake
  channel and clears the next-run timestamp.
- **Sweep.** `runVpsAutoUpdateSweep` takes a process-wide mutex (a concurrent
  sweep answers 409) and walks targets serially, reporting a sweep-level
  progress snapshot. An automatic sweep only targets rows that have
  `autoUpdate`, a stored SSH password and `sshVerified`, and counts the skipped
  unverified hosts in its note; an explicit `POST /vps/autoupdate/run` with a
  host targets that host regardless of its `autoUpdate` flag (400 if it has no
  SSH credentials, 404 if unknown).
- **Decision rule.** Per target the sweep probes the installed version, picks
  the newest release for the host's channel (`selectLatestRelease`, which
  excludes prereleases for `stable`), and asks `shouldAutoUpdate`. That function
  returns true only for two well-formed versions where the upstream version is
  strictly greater; it explicitly refuses to downgrade when the installed
  version is newer than the channel's latest, and skips hosts whose current
  version could not be detected. Only a positive decision calls
  `performVpsUpgrade`, so every upgrade inherits the backup, health-check and
  rollback guarantees above.
- **Records.** Per-host outcomes land in the ledger
  (`ok`/`uptodate`/`skipped`/`rolled_back`/`failed` plus message) and in
  `vps_update_log` with the sweep trigger; automatic sweeps also store
  `lastRunAt`/`lastRunNote` in the kv config.

## Console surface

`vps.service.ts` is the thin HTTP client for all the routes above (plus the
version and progress calls). `vps-model.ts` holds the Angular-free helpers:
probe-to-form adoption (`applyProbeToForm`), pool-node construction and
parameter application (`buildPoolNode`, `applyVpsParamsToClientNode`), semver
comparison and channel selection, optimistic progress construction and step
timing summaries, layout defaults, inbound drafts with secret/short-id/port
generation, and template matching against pool nodes. `vps-pane.ts` owns the tab
state, the 500 ms progress polling loop and the refresh-after-background-work
behaviour. See [Angular Console Architecture](../architecture/console-frontend.md)
for the console structure itself.

## Tests that pin this behaviour

`vps_test.go` (script injection safety, config merge and adoption, probe port
ownership, stale-process guard, endpoint generation, client extraction and sync
script), `vps_version_test.go` (layout validation, version parsing, channel and
auto-update decisions, upgrade/rollback script markers, schema migration, auth
requirements, progress reader and tracker lifecycle), `vps_clients_test.go`
(nginx/caddy hint parsing, client list across topologies, tag collision),
`vps_inbound_test.go` (path guard, TCP/UDP port-conflict rules, route
preservation, script markers), `vps_reality_test.go` (keypair round-trip,
short-id checks) and `pool_vps_test.go` (projection, stripping, and the
pool-follows-ledger invariant).

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the `/vps/*` and `/pool` route rows.
- [SQLite Persistence](persistence-sqlite.md) — the `vps`, `vps_update_log` tables and the `vps_auto_update` kv key.
- [Angular Console Architecture](../architecture/console-frontend.md) — where `vps-pane.ts` sits in the shell.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the SSH backup/restart/rollback idiom these scripts follow.
- [Console Data Flow](../workflows/console-data-flow.md) — how pool entries reach the console.
