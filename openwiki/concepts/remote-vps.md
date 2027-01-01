---
type: concept
title: Remote VPS Management
description: The /vps/* surface — the VPS ledger, masque one-click deploy, inbound/endpoint mutation with rollback, client-node extraction, and the ledger-to-shared-pool projection that makes the ledger the single source of truth for managed nodes.
tags: [vps, masque, ssh, shared-pool, sing-box, inbound-config]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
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
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-35d9ce065858a2846175a2e7
    resource: repo://service/ssh_console.go
  - id: openwiki-source-fe26ae0d3c5c2a3335ba72f2
    resource: repo://service/vps_client.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-df00b043ed1e05c92e299ac4
    resource: repo://service/vps_inbound.go
  - id: openwiki-source-b7180a6903f73e01aa3cc656
    resource: repo://service/vps_reality.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-64d325225fdfe65474320245
    resource: repo://service/vps.go
  - id: openwiki-source-40d7c6edd0a1df016c17bf3b
    resource: repo://web/console/src/app/shared-pool.service.ts
  - id: openwiki-source-1048b6f408032302ce106ed3
    resource: repo://web/console/src/app/vps-pane.ts
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Remote VPS Management

The 🛰 Remote VPS console tab manages remote VPS machines over the same
SSH orchestration pattern the routers use: the admin host (99) holds
credentials and cached binaries, and the VPS needs nothing
pre-installed. The `/vps/*` surface spans `vps.go` (ledger record,
masque config generation, deploy/probe scripts), `vps_http.go`
(ledger + deploy handlers), `vps_client.go` (client-node extraction,
remote inventory, sync), `vps_inbound.go` (inbound/endpoint mutation),
`vps_reality.go` (REALITY keypair helper) and `pool_vps.go` (projection
into the shared pool). Remote sing-box **version upgrade, rollback and
the auto-update scheduler** live on their own page —
[Version Management](version-management.md) — and are only referenced
here.

```mermaid
flowchart TD
    BR["console VPS tab"] -->|"login cookie or X-Vault-Key"| HTTP["/vps handlers"]
    HTTP -->|"save, delete"| LEDGER["vps ledger table"]
    HTTP -->|"probe and deploy over SSH"| VPS["remote sing-box masque server"]
    VPS -->|"probe markers, config read"| HTTP
    HTTP -->|"pick cached tar.gz by arch and libc"| CACHE["sing-box version cache on 99"]
    HTTP -->|"write nodeJson"| LEDGER
    LEDGER -->|"projected as vps:host read-only entries"| POOL["shared pool shared_pool_v2"]
    POOL -->|"apply refs"| RT["router configs"]
    HTTP -->|"inbound upsert and delete with rollback"| VPS
```

*One orchestrator, three artifacts: deployed VPS servers, cached
version packages, and shared-pool client nodes consumed by routers.*

## The ledger and auth

The `vps` table (host as primary key) is the ledger — see
[SQLite Persistence](persistence-sqlite.md) for the schema and
migration. A `vpsRec` row holds SSH credentials (`user`, `password`,
`port`), masque parameters (`sni`, `listenPort`, `addrPool`,
`certMode` `self|existing`, `certPath`, `keyPath`), deploy state
(`state` `new|deployed|failed`, `lastDeployAt`, `lastError`,
`lastLog`), the generated `nodeJson`, per-host layout overrides
(`binPath`, `configPath`, `serviceName`), probed facts (`arch`,
`libc`, `installedVersion`, `hasBackup`), the auto-update policy
fields, and two booleans the API derives rather than stores:
`hasPassword` and `sshVerified`.

- **Passwords are write-only.** `maskVps()` replaces the stored
  password with `••••••` and sets `hasPassword`; an empty password in a
  request body means "keep the stored one".
- **SSH auth is password-only** (`ssh.Password(cred.Password)` in
  `router_ssh.go`). A ledger row with no password is an unverified
  placeholder: every SSH-touching endpoint refuses it with 400, except
  `POST /vps/clients` (which degrades to a ledger-only listing with a
  warning) and `POST /vps/deploy` (which fails at the probe step).
- **Auth matches `/router/*`**: every handler calls `preflight` then
  `sessionOrKeyAuth` — login cookie or `X-Vault-Key` (see
  [Auth and CORS](auth-and-cors.md)).

| Route | Behaviour |
|---|---|
| `GET /vps/list` | Masked ledger rows, the 99 version-cache packages, the next free addr pool, the global auto-update config, and per-channel latest versions read from the in-memory release cache (no network call) |
| `POST /vps/save` | Ledger write only, no SSH. `allowNoPassword` lets an unverified row be stored; `sshVerified` is cleared whenever user, port or password changes |
| `DELETE /vps?host=` | Removes the ledger row only — the remote install is left untouched |
| `POST /vps/preview` | Dry run: returns the generated config JSON, the deploy script and the probe script without connecting |
| `POST /vps/probe` | Read-only probe |
| `POST /vps/deploy` | Real deploy |

### Plan resolution

`planFromReqOpts` / `resolvePlanFromReq` (pure, unit-tested) merge the
request with the existing ledger row to build a `vpsDeployPlan`:
`user` defaults to `root`, `port` to 22, `sni` to the host, `listenPort`
to 443 (kept from the ledger when already set), `addrPool` to the first
free `172.20.N.1/24` (`N` 0..254, format enforced), `certMode` to
`self` unless `existing` (which requires both cert and key paths), the
pool tag to `defaultVpsTag(name, host)` (lowercased, `[a-z0-9._-]`,
`vps-` prefix when it does not start with a letter, 40 chars max), and
the masque user password to the value already present in `nodeJson`
(or a fresh 16-byte hex token).

## Probe and one-click deploy

`vpsProbeScript` emits `ARCH=`, `LIBC=`, `ROOT=`, `HAS_SYSTEMD=`,
`PORT_INUSE=`, `PORT_OWNER=`, `OS=`, `EXISTING=`, `EXISTING_VER=` and
`PROBE_DONE`. `PORT_OWNER` distinguishes `ours` (a sing-box process
owned by the active `sing-box-masque` unit, safe to reinstall) from
`other:<process>` (a foreign listener). On a successful probe whose
credentials still match the ledger row, the handler writes `arch`,
`libc`, `installedVersion` and `lastCheckAt` back; when the host
already runs a deployment it also returns a password-free summary of
the live `masque-server` (listen port, address pool, cert/key paths,
SNI, `hasPassword`) so the console can fill the ledger.

`POST /vps/deploy` runs:

1. **Probe + guards** — refuse without systemd, without root, or when
   the UDP port is held by a foreign process (409).
2. **Adopt** — if a deployment exists, the remote config is read once
   and becomes the merge base; live `masque-server` values are merged
   into the plan (password always; cert, port and pool only when the
   request did not specify them) and mirrored back into the ledger.
3. **Config build** — `buildMasqueConfig` replaces or inserts only the
   `masque-server` entry of `endpoints`, preserving `outbounds`,
   `route`, `dns` and other endpoints; a fresh install gets a minimal
   `log` + endpoint config (users, address pool, `advertise_routes`,
   MTU 1280, `version: [3]`, TLS) with cert paths under the remote dir
   unless `certMode=existing`.
4. **Package selection** — `pickCachedBinary` filters the 99 version
   cache by `unameArch` and libc variant (musl, otherwise default/glibc),
   prefers the requested version, else the highest version; no match is
   a 400 pointing at version management.
5. **Upload + run** — the extracted binary is uploaded to
   `vpsUploadPath` (`/tmp/sb-masque.upload`), then `vpsDeployScript`
   runs; the same invocation removes the upload.
6. **Outcome** — the script prints `OK_DEPLOYED` or one of
   `NOT_ROOT`, `NO_SYSTEMD`, `MISSING_UPLOAD`, `MKDIR_FAILED`,
   `INSTALL_FAILED`, `VERIFY_FAILED`, `CERT_FAILED`, `CFG_WRITE_FAILED`,
   `CHECK_FAILED`, `START_FAILED`, `NOT_ACTIVE`, `STALE_SERVICE`;
   `deployFailReason` maps them to operator-facing text and the row is
   saved as `state=failed` with the log.
7. **Success** — `nodeJson` becomes a `masque-client` endpoint from
   `masqueClientEndpoint` (username `masque`, `version: 3`, MTU 1280,
   `tls.insecure: true` for the self-signed cert, `server` = SNI when
   set else the host), `state=deployed`, `installedVersion`, `arch`,
   `libc` are recorded.

Script-level invariants, all covered by `vps_test.go`:

- every parameter passes `shq()` single-quote escaping and the config
  body is base64-decoded, so nothing interpolates unescaped;
- the binary lands at `$BIN.new` and is `mv`-ed into place (a running
  binary cannot be overwritten);
- an existing `config.json` is backed up with a timestamp, and restored
  if `sing-box check` rejects the new one — the remote stays as it was;
- the unit is written and `systemctl restart` is used deliberately
  (`enable --now` is a no-op for an already-running unit);
- after a 2 s wait the script checks `is-active`, the unit's
  `ActiveEnterTimestampMonotonic` age (older than 180 s ⇒
  `STALE_SERVICE`, catching a process still running the old inode) and
  the UDP listener via `ss`. A missing listener is reported as
  `LISTEN_MISSING` in the log but does not fail the deploy (the usual
  cause is a cloud security group).

## Layout compatibility and path safety

Defaults are `vpsRemoteBin` = `/opt/sing-box-masque/sing-box`,
`vpsRemoteDir` = `/etc/sing-box-masque` and `vpsUnitName` =
`sing-box-masque`. Per-host overrides are validated by
`validateVpsLayout`: paths must be absolute, match
`^/[a-zA-Z0-9._/@+\-]+$` and contain no `..` segment; unit names must
match `^[a-zA-Z0-9@_.:-]+$` after a trailing `.service` is stripped.
`resolveVpsLayout` fills blanks with the defaults and reports
`autoDetect=true` when all three are empty, which lets the version probe
detect a non-standard systemd layout and persist it into the ledger
(see [Version Management](version-management.md)).

One caveat worth remembering: the masque deploy plan and the probe
script are generated from the fixed default constants, so a host with
custom overrides is still deployed to `/opt/sing-box-masque` /
`/etc/sing-box-masque` / `sing-box-masque`. The overrides are honoured
by every path that goes through `resolveVpsLayout` — config reads for
client extraction, config sync, inbound mutation and all version
operations.

## Client nodes and remote inventory (vps_client.go)

`nodeKindForType` classifies `masque*` nodes as `endpoint` and
everything else as `outbound`.

**`POST /vps/client`** returns the ledger's `nodeJson` when it is
present and well-formed, unless `refresh: true` forces a remote read.
Otherwise it SSH-reads the resolved config path and calls
`extractClientNodeFromConfig`, which prefers
`endpoints[type=masque-server]` and falls back to the first recognised
inbound (`hysteria2`, `tuic`, `trojan`, `vless`, `vmess`,
`shadowsocks`, `anytls`). The adopted metadata (listen port, SNI,
address pool, cert/key paths) is written back into the ledger together
with the new `nodeJson`.

Inbound extraction rules (`extractInboundClient`):

- the client port is `listen_port` unless the server listens on
  loopback or uses a `ws`/`http`/`grpc`/`httpupgrade` transport, in
  which case a matching Nginx/Caddy reverse-proxy hint supplies the
  public port, the TLS flag, the SNI and the transport path; an
  unmatched loopback or plaintext listener produces a `warning` on the
  entry instead of a silently wrong node;
- a direct-TLS server whose `certificate_path` looks self-signed
  (`sing-box-masque`, `/xray/`, `.../cert.pem`, `self`) yields
  `tls.insecure: true`, while ACME/`fullchain` paths do not;
- REALITY servers get the client `public_key` derived from the server
  `private_key`, the first `short_id`, and `utls` with the `chrome`
  fingerprint.

**`POST /vps/clients`** runs one read-only SSH pass
(`vpsClientsCollectScript`) that enumerates every sing-box config on
the host — the resolved default unit/config, `sing-box-proxy` at
`/etc/sing-box-proxy/config.json`, `/etc/sing-box/config.json`, and any
other `sing-box*.service` whose `ExecStart` carries `-c`/`--config` —
plus Nginx and Caddy configs. Output is tab-separated base64 lines
(`SB_CFG`, `PROXY_CFG`, terminated by `CLIENTS_DONE`) parsed into a
snapshot. `buildVpsClientsList` then produces entries carrying the tag
(`clientTagForProtocol`: `-ss`, `-hy2`, or `-<type>`), a `Primary` flag
(the masque endpoint, else the first entry, which reuses the ledger's
existing tag), `-2`…`-99` tag de-duplication, an id of
`service:protocol:listenPort`, the matched reverse proxy, and an egress
summary derived from `route.rules`/`route.final`.

## Sync back to the ledger and the server (`POST /vps/sync`)

The submitted node (or the ledger's `nodeJson`) is normalised — port,
SNI into `tls.server_name`, and `server` rewritten when it used to
equal the old SNI — and saved to the ledger first. `applyRemote=false`
stops there. `applyRemote=true` requires a stored password and only
rewrites the remote for `masque-client` nodes: `applyClientToMasqueServerConfig`
patches `listen_port`, `mtu`, `users[0]` credentials and
`tls.server_name` of the `masque-server` endpoint while leaving
`address`, cert paths, `advertise_routes`, `outbounds`/`route`/`dns`
and other endpoints alone. An unchanged config short-circuits without a
restart; a changed one runs `vpsConfigSyncScript` — backup, temp file
plus `sing-box check`, atomic `mv`, `systemctl restart`, `is-active`
health check, automatic restore of the backup on restart or health
failure (`RESTART_FAILED_RESTORED`).

Mutating operations on a host — sync, inbound upsert/delete and the
version operations — take `vpsLockFor(host)` and answer 409 when the
host is busy.

## Inbound and endpoint mutation (vps_inbound.go)

`POST /vps/inbound/upsert` (`mode: create|update`) and
`POST /vps/inbound/delete` add, edit or remove one `inbounds` entry or
one `masque-server` endpoint of a collected config.

- **Target validation** — `configPath`/`service` must pass
  `validateVpsLayout` and the config must be one the collect pass
  discovered. The single exception is `create` + `inbounds` at
  `/etc/sing-box-proxy/config.json`: that bootstraps
  `defaultSingboxProxySkeleton` (`log`, empty `inbounds`, a `direct`
  outbound, `route.final = direct`) and writes the systemd unit if it
  is missing.
- **Payload validation** (`validateServerInbound`) — `endpoints`
  accepts only `masque-server`; `inbounds` accepts
  `shadowsocks`/`vmess`/`vless`/`trojan`/`hysteria2`/`tuic`/`anytls`
  with the per-protocol required secrets and a `listen_port` in
  1..65535. TLS-enabled or TLS-only protocols need REALITY
  (`server_name`, a decodable `private_key`, a 1..16 hex `short_id`),
  ACME, or explicit cert/key paths.
- **Port conflicts** — checked across *every* collected config on both
  `inbounds` and `endpoints`, skipping the item being edited, per
  transport layer (TCP vs UDP) and per listen-address overlap (a
  wildcard overlaps anything), so UDP 443 and TCP 443 may coexist.
- **Item location** — `locateConfigItem` tolerates a stale index: it
  tries index + tag, then a unique tag, then a unique type + port, and
  otherwise returns a "refresh the list" error.
- **Preservation** — an updated `masque-server` payload that omits
  `advertise_routes` or `version` inherits them from the previous
  entry; all other config sections are untouched.
- **Delete guards** — removing the last remaining inbound/endpoint of
  the *primary* service is refused. Deleting the last item of a
  non-primary service stops and disables its unit
  (`APPLY_STOPPED_OK`) rather than leaving an empty service running.
- **Apply script** (`vpsInboundApplyScript`) — root + systemd checks, a
  fallback search for the sing-box binary, backup, temp write,
  `sing-box check`, atomic `mv`, restart, `is-active` health check and
  automatic restore; failures reuse `vpsSyncFailReason`.
- After a successful edit of the primary service's `endpoints`, the
  ledger `nodeJson` is re-extracted from the new config
  (`syncLedgerAfterPrimaryEdit`) so the pool projection follows.

## REALITY helper (vps_reality.go)

`POST /vps/reality/keypair` generates an X25519 pair locally (base64url,
no padding) or derives the public key from a supplied private key, and
returns a fresh `shortId`. Keys never traverse SSH; `decodeRealityKey`
accepts padded or unpadded base64url and standard base64, and the
validators are shared by the inbound form and client-node generation.

## Ledger → shared pool projection (pool_vps.go)

The ledger is the single source of truth for managed nodes. The pool KV
(`shared_pool_v2`) no longer stores a copy: `GET /pool` merges
projections with the KV entries and reports how many were projected, and
`POST /pool` strips projections before writing.

- **Projection shape** — `vpsRecordToPoolNode` emits `id = vps:<host>`
  (`vpsPoolIDPrefix`), `sourceApi = vps:<host>`,
  `sourceName` = the ledger name, `vpsHost` = the host, `tag` and `node`
  taken from `nodeJson`, and `kind = endpoint` when the node type starts
  with `masque` (else `outbound`). Rows with an empty or unparseable
  `nodeJson`, or without a `tag`/`server`, are skipped — a ledger row
  that was never deployed contributes nothing.
- **Masque tag normalisation** — for `masque*` nodes,
  `normalizeMasquePrimaryTag` rewrites a tag that has collided with a
  real protocol name of the same host (`<base>-anytls|ss|hy2|hysteria2|tuic|trojan|vless|vmess|socks`,
  optionally with a numeric suffix, where `base = defaultVpsTag(name, host)`)
  to `<base>-masque`, so the genuine protocol node can keep its own
  name. The rewrite is applied to the projected node payload only; the
  ledger's `nodeJson` is not modified by the projection.
- **Legacy copy de-duplication** — `mergeVpsProjection` drops a KV
  entry if its id starts with `vps:`, if its `vpsHost` + `tag` matches a
  projection, or if its `tag` matches a projection's tag and its
  `node.server` equals that projection's server (covering historical
  copies that lost `vpsHost`). Nodes on the same host with a different
  tag — a hand-added `anytls` variant, say — are kept.
- **"Managed" is a naming convention, not a field.** `sharedPoolNode`
  has no `managed` boolean: the `vps:` id prefix is the marker, the
  console treats such ids as read-only (`isVpsProjected`), and
  `stripVpsProjection` removes them on every save so they can never be
  persisted as a second copy.
- The same `vps:<host>` id is also the SSH console target id built by
  `sshTargets()`, so the pool entry and the terminal target share one
  namespace (see [SSH Console Sessions](ssh-console-sessions.md)).

Because the projection is read-time only, a deploy or a sync never
"writes to the pool": it updates the ledger's `nodeJson`, and the pool
reflects it on the next read — which is what keeps the console view, the
subscription composition (see [Subscription Compose](../workflows/subscription-compose.md))
and the server's actual config in agreement. See
[Shared Node Pool](shared-node-pool.md) for the pool's own model.

## Console surface

`vps.service.ts` wraps every `/vps/*` route with the global key header;
`vps-pane.ts` is the 🛰 tab (ledger form, preview-then-deploy gate where
`canDeploy` requires a completed preview, probe-driven form fill, client
list and import, inbound editor, version panel); `vps-model.ts` holds
the pure logic (`resolvePoolTag`, `buildPoolNode`, probe-to-form
application, inbound draft ↔ JSON, client metadata chips, host state,
version option building). Pool membership is refreshed through
`SharedPoolService.upsertVpsClient`, which after the same-source rework
only triggers a re-sync — the projected entry itself comes from the
backend. See [Angular Console Architecture](../architecture/console-frontend.md)
for the tab layout.

## Tests

`vps_test.go` covers the pure pieces of the deploy path (tag derivation,
address pool allocation, config generation/merge, `masqueClientEndpoint`,
script injection safety, probe markers and port ownership, fail-reason
mapping, `maskVps` + plan resolution, client extraction, sync script).
`vps_clients_test.go` covers the inventory pass, Nginx/Caddy hint
parsing, the all-topologies client list, `anytls` extraction and the
masque tag collision. `vps_inbound_test.go` covers path guards, port
conflict across TCP/UDP, route preservation and the apply script.
`vps_reality_test.go` covers keypair round-trips and REALITY validation.
`pool_vps_test.go` covers the projection, merge, strip and the
"pool follows the ledger record" behaviour.

## Related pages

- [Version Management](version-management.md) — VPS sing-box upgrade, rollback, progress and auto-update.
- [Shared Node Pool](shared-node-pool.md) — the pool that consumes the projection.
- [SSH Console Sessions](ssh-console-sessions.md) — the `vps:<host>` terminal targets.
- [SQLite Persistence](persistence-sqlite.md) — the `vps` + `vps_update_log` tables.
- [Go Service Module Map](../architecture/service-modules.md) — the `/vps/*` route rows.
- [Angular Console Architecture](../architecture/console-frontend.md) — the VpsPane tab.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the shared SSH orchestration idiom.
- [Subscription Compose](../workflows/subscription-compose.md) — how projected nodes reach subscriptions.
