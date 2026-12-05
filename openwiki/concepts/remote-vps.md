---
type: concept
title: Remote VPS Management
description: The /vps/* surface — the SQLite VPS ledger, masque one-click deploy from the 99-side version cache, client-node extraction projected into the shared pool, remote inbound/endpoint mutation, sing-box version upgrade/rollback with live progress, and the background auto-update scheduler.
tags: [vps, masque, ssh, auto-update, shared-pool, version-management]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-05T21:10:06.599Z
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
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-df00b043ed1e05c92e299ac4
    resource: repo://service/vps_inbound.go
  - id: openwiki-source-f9c689f1ce5599d0617ef3d1
    resource: repo://service/vps_progress.go
  - id: openwiki-source-b7180a6903f73e01aa3cc656
    resource: repo://service/vps_reality.go
  - id: openwiki-source-0c2a1e1c68a2b53187313da2
    resource: repo://service/vps_version_test.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
generated: { by: "openwiki/0.9.0", at: "2026-12-05T21:10:06.599Z" }
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote VPS machines through the same
SSH orchestration pattern the routers use: the 99 host holds credentials and
a local sing-box version cache, and the VPS needs no pre-installed scripts —
the service SSHes in, uploads a cached binary, and runs a generated POSIX-sh
script. The design spec is `docs/plan-vps-masque.md`; the implementation spans
`vps.go`, `vps_http.go`, `vps_client.go`, `vps_inbound.go`, `vps_reality.go`,
`vps_version.go`, `vps_progress.go`, `pool_vps.go` (Go service) and
`vps-model.ts`, `vps.service.ts`, `vps-pane.ts` (console).

All `/vps/*` handlers are registered in `main.go` and gated by
`sessionOrKeyAuth` — login cookie or `X-Vault-Key` — like `/ssh/*` and the
persisted UI stores; unauthenticated calls return 401 (asserted for every
endpoint in `vps_version_test.go`, `vps_inbound_test.go`, `vps_clients_test.go`).

```mermaid
flowchart TD
    UI["VpsPane form and vault key"] --> LEDGER["vps SQLite ledger authoritative node_json"]
    UI -->|"preview dry run"| PREVIEW["generate config and script no SSH"]
    UI -->|"deploy"| DEPLOY["probe select cached binary upload run script verify"]
    CACHE["99 local version cache"] -->|"arch and libc matched tar.gz"| DEPLOY
    DEPLOY -->|"systemd active and UDP listen"| VPS["remote VPS sing-box masque"]
    DEPLOY -->|"write masque-client endpoint JSON"| LEDGER
    UI -->|"fetchClient refresh"| LEDGER
    LEDGER -->|"project id vps host managed read only"| POOL["shared pool shared_pool_v2"]
    POOL -->|"apply refs"| ROUTERS["router configs"]
    UI -->|"upsertVpsClient triggers sync"| POOL
```

*One authoritative ledger feeds both the deploy pipeline and a read-only
projection into the shared pool; routers consume pool refs, not a second copy.*

## The ledger and auth

The SQLite `vps` table (`host` primary key) is the ledger (`db.go`; schema and
migration in `vps_version_test.go`). A `vpsRec` carries SSH fields
(`user`/`password`/`port`), masque params (`sni`, `listenPort`, `addrPool`,
`certMode`, `certPath`, `keyPath`, `version`), deploy state/log, the generated
`nodeJson`, per-host layout overrides (`binPath`/`configPath`/`serviceName`),
detected `arch`/`libc`/`installedVersion`/`hasBackup`, auto-update policy
(`autoUpdate`, `updateChannel`), last-check/update status, and an `sshVerified`
flag. The password is write-only: `maskVps` blanks it and sets `hasPassword`
for every outward response (`vps.go`, `vps_http.go`), and it is never logged.
`GET /vps/list` also returns the 99-side version cache, a suggested
`nextAddrPool`, the global auto-update config, and cached latest per-channel
versions (via non-networking `peekLatestVersions`).

Ledger endpoints (`vps_http.go`):

- `POST /vps/save` — ledger only, no connection. Empty password reuses the
  stored one; `allowNoPassword` permits staging an unverified host.
  Changing user/password/port clears `sshVerified`. `nodeJson`, when supplied,
  must be a valid JSON object. Layout overrides are validated against the
  whitelist before saving.
- `DELETE /vps?host=` — deletes **only** the ledger row; the remote machine is
  not uninstalled (the plan lists remote uninstall as future work).
- A record created from a shared-pool node via
  `buildVpsReqFromPoolNode` (`vps-model.ts`) uses `allowNoPassword: true`, so
  it lands unverified until SSH credentials are probed.

Validation and defaults are pure functions (`resolvePlanFromReq` in `vps.go`,
covered by `vps_test.go`): host required, SSH port ≤ 65535 (default 22),
listen port default 443, `addrPool` must match `172.20.N.1/24` with the next
free pool auto-assigned from `172.20.0.0/16`, `certMode` defaults to `self`
(`existing` requires cert/key paths), `updateChannel` defaults to `prerelease`,
and SNI defaults to the host. The masque user is `masque`; its password is
reused from the stored `nodeJson` if present, otherwise generated with
`randomToken(16)`. Node tags come from `defaultVpsTag` (lowercased, sanitized,
≤ 40 chars).

## Preview, probe and deploy

- `POST /vps/preview` — dry run: builds the masque-server config and deploy
  script and returns them without connecting.
- `POST /vps/probe` — read-only SSH probe of arch/libc/root/systemd, UDP port
  occupancy and owner, OS, and existing install version. When an existing
  masque-server is found, `readRemoteMasqueConfig`/`parseMasqueServerConfig`
  return a password-free summary for form backfill (`applyProbeToForm` in
  `vps-model.ts`). A successful probe against matching stored credentials sets
  `sshVerified` and records arch/libc/installed version.
- `POST /vps/deploy` — the real run (`handleVpsDeploy`). Sequence: probe →
  refuse if no systemd, non-root, or the UDP port is held by another process
  (only "ours" is safe to replace) → adopt any existing deployment's password,
  cert paths, port and pool while preserving the remote config's other
  sections → build/validate config → pick a cached tar.gz matching the probed
  arch/libc → extract the binary to a temp dir → stream-upload to
  `/tmp/sb-masque.upload` → run the deploy script → verify.

`buildMasqueConfig` produces a minimal config for a fresh install, but for an
existing deployment it uses the remote config as the base and only
replaces/inserts the `masque-server` endpoint — preserving `outbounds`,
`route`, `dns`, `inbounds` and other endpoints (regression-tested). The deploy
script (`vpsDeployScript`) installs the binary via `.new` + `mv`, backs up an
existing `config.json`, generates a self-signed cert only when missing (or
validates given paths in `existing` mode), writes the config from base64, runs
`sing-box check` (restoring the backup on failure), writes and restarts the
`sing-box-masque` systemd unit, then re-reads service state (active, fresh
start time, UDP listen). All parameters pass through `shq()` and the config
body is base64-embedded, so no raw JSON or injectable string appears in the
script (`TestVpsDeployScriptIsInjectionSafe`).

On success the handler generates the masque-client endpoint JSON
(`masqueClientEndpoint`: `type=masque-client`, tag, server = SNI when present
else host, `server_port`, user/password, `version: 3`, `tls.insecure: true`,
`mtu: 1280`), stores it in the ledger's `nodeJson` with state `deployed`, and
returns it as `node`. The console calls `addToPool`/`upsertVpsClient` so the
node appears in the shared pool.

## Single source of truth and the shared pool

Managed client nodes live in exactly one place: the VPS ledger's `nodeJson`.
The shared pool (`shared_pool_v2` kv, see
[Console Data Flow](../workflows/console-data-flow.md)) no longer stores a
second copy. `pool_vps.go` projects each ledger record with a valid `nodeJson`
(tag + server) into a **read-only** pool entry with id `vps:<host>`,
`vpsHost` set, `sourceApi: "vps:<host>"`, and `kind` derived from `type`
(`endpoint` for masque, else `outbound`). `GET /pool` merges these projections
with the KV's manual/built-in nodes (`mergeVpsProjection`), dropping historical
duplicates (same host+tag, or same tag+server) in favor of the ledger.
`POST /pool` strips `vps:` entries before persisting (`stripVpsProjection`) so
a pool save never re-creates a second copy. Managed masque primary tags whose
name borrowed another protocol suffix are normalized to `<base>-masque` during
projection so real protocol nodes keep their tag. The pure-function tests in
`pool_vps_test.go` verify projection, dedup, strip and the
"change the ledger → pool follows" invariant. Manually added pool nodes
(including other protocols on the same server) are unaffected. On the console
side `SharedPoolService.isVpsProjected` treats `vps:` ids as read-only, and
`findByVpsHost` locates the projection for a host.

## Client nodes, bulk extraction and sync

`vps_client.go` implements the read/sync side:

- `POST /vps/client` — without `refresh`, returns the stored `nodeJson`
  (`source: ledger`); with `refresh`, SSHes to read the remote config and
  rebuilds the primary client node (`source: remote`), writing the result back
  to the ledger. `extractClientNodeFromConfig` first looks for a
  `masque-server` endpoint, then falls back to common proxy inbounds
  (`hysteria2`, `tuic`, `trojan`, `vless`, `vmess`, `shadowsocks`, `anytls`).
  `normalizeMasquePrimaryTag` repairs legacy masque tags that occupied a
  protocol suffix.
- `POST /vps/clients` — one read-only SSH pass runs `vpsClientsCollectScript`,
  which collects all sing-box systemd units/configs (base64) plus Nginx/Caddy
  reverse-proxy hints, capped at 128 KB. The parsed snapshot
  (`buildVpsClientsList`) yields an importable client list with server/client
  ports, TLS/SNI, transport/path, reverse-proxy `viaProxy` notes and warnings
  (loopback-only listeners, self-signed certs, inactive proxies). When SSH is
  unverified it falls back to the ledger's saved primary client with a warning.
  The console's `addClientEntryToPool`/`addAllClientsToPool` add entries to the
  pool (primary via `upsertVpsClient`; others via `addNode` with tag
  de-confliction through `resolvePoolTag`), and `matchClientInPool` reports
  synced/drifted/none status.
- `POST /vps/sync` — takes a pool-edited node, applies port/SNI changes, and
  always writes them back to the ledger. With `applyRemote: true` and a
  `masque-client` node it also reads the remote config, calls
  `applyClientToMasqueServerConfig` to update the masque-server's
  `listen_port`/`mtu`/users/SNI while preserving address, cert paths,
  advertise_routes, route/dns/outbounds and other endpoints, then runs
  `vpsConfigSyncScript` (backup + check + atomic replace + restart + health +
  restore). Non-masque nodes update only the ledger. Remote writes are
  serialized per host with `vpsLockFor`.

All three scripts share the safety idiom: whitelist + `shq()` quoting, backup
before modify, `sing-box check` before install, health check after restart
with automatic restore of the original config.

## Inbound / endpoint mutation

`vps_inbound.go` exposes `POST /vps/inbound/upsert` and
`POST /vps/inbound/delete` for adding/editing/removing `inbounds` or
masque-server `endpoints` on an existing remote config. `create` on
`/etc/sing-box-proxy/config.json` can bootstrap a standard `sing-box-proxy`
skeleton and systemd unit. Validation (`validateServerInbound`) permits
masque-server in `endpoints` and shadowsocks/vmess/vless/trojan/hysteria2/
tuic/anytls in `inbounds`, checks port range and required credentials, and
handles TLS/ACME/REALITY cert requirements. `checkInboundPortConflict`
scans every collected config for cross-config port clashes **per transport
layer** (candidate vs existing TCP/UDP sets, with wildcard/overlapping listen
addresses), so UDP 443 and TCP 443 may coexist. Targets must be a whitelisted
path in a collected config (arbitrary paths such as `/etc/passwd` and `..`
are rejected). Upserts/edits preserve unknown sections (`outbounds`, `route`,
DNS, `fallback`, `advertise_routes`, other endpoints) and reuse the previous
`advertise_routes`/`version` when updating a masque-server. The apply script
backs up, writes to a temp file, runs `sing-box check`, atomically replaces,
restarts and health-checks; on failure it restores the backup.
`applyInboundDeleteFromConfig` refuses to delete the **last** inbound of the
primary service (a non-primary service that becomes empty is stopped/disabled
via `APPLY_STOPPED_OK`). Edits to the primary service's endpoints re-sync the
ledger `nodeJson` through `syncLedgerAfterPrimaryEdit`. The Go tests cover
auth, path guards, port conflicts, config preservation and script safety.

## REALITY keypair

`POST /vps/reality/keypair` (`vps_reality.go`) generates an X25519 keypair
locally as unpadded base64url (matching sing-box/Xray), or derives the public
key from a supplied `privateKey` for the console's "derive public key"
action; it also returns an 8-byte hex `shortId`. `decodeRealityKey`,
`validateRealityShortID` (1–16 hex digits) and `tlsCertLikelySelfSigned` are
shared by inbound form validation and client-node generation. Keys never
travel over SSH; the private key only appears in the server config JSON.

## Version management

- `GET /vps/versions/available` — upstream release list from GitHub tags
  (10-minute cache, `SINGBOX_GH_TOKEN` optional) with latest `prerelease` and
  `stable` versions. `?refresh=1` forces a fetch. `peekLatestVersions`
  (`/vps/list`) is non-networking.
- `POST /vps/version/probe` — read-only probe of one host or all hosts (4-way
  concurrency), reporting arch/libc/root/systemd, binary path/version/size,
  config/backup state, service state and free disk; probing syncs a detected
  non-standard layout and arch/libc/installedVersion into the ledger via
  `saveProbedLayout`.
- `POST /vps/version/upgrade` — manual switch to any valid version; `POST
  /vps/version/rollback` — restore the remote `<bin>.prev.gz`. `performVpsUpgrade`
  takes a per-host lock, re-reads the ledger, probes, ensures the arch/libc
  package is in the 99 cache (downloading if missing), extracts it, checks
  free disk, uploads to `<bin>.new`, verifies bytes, then runs
  `vpsUpgradeScript`: verify version → `sing-box check` → atomic gzip backup
  of the old binary to `.prev.gz` (with `.prev.ver`) → `mv` → restart →
  `vpsHealthSnippet` health check (systemd running, MainPID changed, not a
  stale process, stable 2 s against crash-loop) → `UPGRADED`, or automatic
  restore with `ROLLBACK_OK`/`ROLLBACK_FAILED`/`ROLLBACK_RESTORE_FAILED`.
  `vpsRollbackScript` mirrors this for `.prev.gz` and reverts to the running
  binary if the restored version is unhealthy. Both scripts use `STAGE=...`
  markers and `shq()`-quoted paths. Results update the ledger and write
  `vps_update_log` via `logVpsUpdate` (best-effort).
- `GET /vps/version/logs?host=&limit=` — recent upgrade/rollback history from
  `vps_update_log` (`recentVpsUpdates`, default 50, max 200).
- `GET /vps/version/progress?host=` — live progress (see below).

## Live progress and state

`vps_progress.go` drives `GET /vps/version/progress` entirely from real data:
HTTP download and SSH upload bytes via `progressReader`, remote `STAGE=...`
lines via `lineHookWriter`, and per-step state transitions. Each host has a
thread-safe `vpsOpProgress` (steps probe/package/upload/apply/verify for
upgrade; probe/apply/verify for rollback) with transfer stats (bytes, pct,
B/s), status (`running`/`ok`/`uptodate`/`skipped`/`rolled_back`/`failed`) and
a global `vpsSweepProgress` for auto-update sweeps. The callback reporting
interval is 200 ms (`vpsProgressPollInterval`) and completed entries are
pruned after a 5-minute TTL (`vpsProgressTTL`). A `vpsHostTracker` binds each
operation instance so a late `defer` cannot overwrite a newer run. The console
(`vps-pane.ts`) polls every 500 ms while any operation is active (plus a
200 ms clock tick for elapsed time), and temporarily keeps optimistic local
state to avoid a stale completed snapshot overwriting a just-started action.

## Auto-update scheduler

`vpsAutoUpdateLoop` is started once in `main.go` and loops on a timer plus a
wake channel. Global config lives in kv `vps_auto_update`
(`vpsAutoUpdateCfg`): enabled by default, 6-hour interval clamped to 1–168 h;
`GET|POST /vps/autoupdate/config` reads/writes it and saving wakes the loop
immediately. Per-host policy (`POST /vps/autoupdate/policy`) sets `autoUpdate`
(default **off**, so only enabled hosts are swept), `updateChannel`
(`prerelease` default or `stable`) and layout overrides, all whitelist-checked.
`POST /vps/autoupdate/run` triggers an immediate sweep (optionally one host).

`runVpsAutoUpdateSweep` is guarded against concurrent runs (`vpsAutoRunMu`),
skips hosts without a password/`sshVerified`, fetches a fresh release list,
then probes and compares each target using `shouldAutoUpdate`: it fires only
when both versions are standard semver and the channel's latest is **higher**
than the current one — never a downgrade — and records `ok`/`uptodate`/
`skipped`/`failed` plus a summary into `vps_update_log`. Each run lands in
progress state. Host-level operations are serialized with `vpsLockFor`.

## Safety rails (cross-cutting)

- Path/unit whitelists (`vpsSafePathRe`, `vpsSafeUnitRe`, no `..` segments)
  and `shq()` single-quote escaping on every remote script parameter; config
  bodies are base64-embedded, passwords avoid argv.
- Backup before modify (config `.bak-<ts>`, binary `.prev.gz` + `.prev.ver`).
- `sing-box check -c`/`-C` on the staged file before install; failure leaves
  the remote unchanged.
- Post-restart health check with automatic restore of the original config or
  binary (including stale-process and crash-loop guards).
- The primary service's last inbound cannot be deleted.
- Auto-update only on a strictly higher version; manual switches may target
  any version.

## Layout compatibility

The default masque layout is
`/opt/sing-box-masque/sing-box`, `/etc/sing-box-masque/config.json`, unit
`sing-box-masque` (`vps.go`). `resolveVpsLayout` falls back to these when all
three overrides are empty; in that case `vpsVersionProbeScript` auto-detects a
non-standard systemd layout (from `ExecStart`, common binary/config paths) and
`saveProbedLayout` records it. Per-host overrides win and are validated.
Deployed VPS hosts also appear as registered `vps:<host>` SSH-console targets
(`ssh_console.go`), so the 🛰 tab's terminal sub-tab can open a session using
the ledger credentials.

## Console surface and focused tests

`VpsPane` (`vps-pane.ts`) is the 🛰 tab: a filtered ledger list, a deploy form
with the preview-then-deploy gate (`canDeploy` requires a preview), a
danger-confirm before deploy, and three detail sub-tabs — `version`, `deploy`,
`term` (embedded `SshConsole`). It owns version probe/upgrade/rollback, the
auto-update config/policy/run controls, the client list/inbound editor with
REALITY keypair helpers, and the progress/log panels. `vps-model.ts` holds the
pure logic (semver compare, channel selection, `hasNewerVersion`, pool tag
de-confliction, probe backfill, inbound draft/serialization, REALITY helpers)
exercised by `npm run test:ops`.

Go tests: `vps_test.go` (tag/pool allocation, config & endpoint shape, deploy
script injection safety, config merge, adopt/parse, masking), `vps_http_test`
behavior via `vps_test.go`/`vps_version_test.go`, `vps_client_test`
(`vps_clients_test.go`: proxy-hint parsing, all client topologies, tag
normalization), `vps_inbound_test.go` (auth, path/port guards, config
preservation, script markers), `vps_reality_test.go` (keypair/short-id),
`vps_version_test.go` (layout/version policy, upgrade/rollback scripts,
schema migration, auth, progress tracker), and `pool_vps_test.go`
(projection/dedup/strip).

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — the `/vps/*` route rows.
- [SQLite Persistence](persistence-sqlite.md) — the `vps` + `vps_update_log` tables.
- [Angular Console Architecture](../architecture/console-frontend.md) — the VpsPane tab and service layer.
- [Console Data Flow](../workflows/console-data-flow.md) — the shared pool's persistence flow.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the shared SSH orchestration idiom.
- [Auth and CORS](auth-and-cors.md) — `sessionOrKeyAuth` on the `/vps/*` surface.
