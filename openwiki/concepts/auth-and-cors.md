---
type: security-model
title: Auth, Secrets & CORS Model
description: The three credential layers (VAULT_KEY env secret, per-router clash secrets kept in browser localStorage, server-side-only router SSH credentials), the dual /router/* key validation against the router's /version, the exact-origin CORS contract behind browser-direct clash_api access, and the public/private exposure boundary.
tags: [security, auth, cors, secrets, vault-key, clash-api, sing-box, vault-edit, console]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Auth, Secrets & CORS Model

The system splits credentials into **three layers with three different owners**, and it
authenticates two very different kinds of callers: browsers that talk to routers
*directly* over CORS-gated `clash_api`, and scripts or the console itself that talk to
the admin host's `vault-edit` service. This page documents where each secret lives,
how `/router/*` decides "is this key valid", why every router must whitelist the exact
page origins, and which invariants keep the public surface read-only.

> No real secret ever appears in this repository, this wiki, or any page source. All
> hostnames below are placeholders (`console.lan`, `router-a.lan`); real values live
> only in the internal credentials registry on the NAS.

## The three credential layers

| Credential | Lives in | Who can read it | What it unlocks |
|---|---|---|---|
| `VAULT_KEY` | Admin host `/etc/vault-edit.env` (mode 0600), injected by systemd | Only the `vault-edit` process | `/publish`, bucket writes from scripts, `/router/*` (as one accepted key), login-gate bypass |
| Clash secret (per router) | Browser localStorage **and** that router's `config.json` (`clash_api.secret`) | The page user | Direct `clash_api` REST/WebSocket calls; also accepted by `/router/*` |
| Router SSH user/password | Server-side only: SQLite `routers` table in `/etc/vault-edit/sbm.db` (0600, WAL) | Only the service process; never echoed to any UI | The SSH orchestration behind `/router/config`, `/router/check`, `/router/apply`, `/router/restart` |

```mermaid
flowchart TD
    subgraph BROWSER["Browser"]
        LSG["localStorage vaultKey and clashBackends"]
    end
    subgraph ADMIN["Admin host"]
        ENV["/etc/vault-edit.env VAULT_KEY mode 0600"]
        SDB["SQLite routers table SSH credentials"]
        VE["vault-edit on 9099"]
    end
    subgraph ROUTER["Each router"]
        RC["config.json clash_api secret"]
        AO["access_control_allow_origin whitelist"]
    end
    ENV -->|"systemd EnvironmentFile"| VE
    SDB -->|"SSH only never echoed to UI"| VE
    LSG -->|"Bearer and ws token and X-Vault-Key"| VE
    LSG -->|"direct clash_api calls"| RC
    AO -.->|"must include every page origin"| LSG
```

*Where each credential lives and which hop consumes it: the browser's clash keys feed
both the direct `clash_api` calls and the `X-Vault-Key` header to the admin host; the
env file feeds only the service; SSH passwords stay inside the admin host's SQLite.*

### Layer 1: `VAULT_KEY` — the publish key

`VAULT_KEY` is read with `os.Getenv` — **no default, no fallback** — and a missing
value is the *single* fatal startup condition of the whole service
(`service/config.go`, `service/main.go`). It reaches the admin host only through the
environment: `scripts/deploy_service.sh` stages it into `/etc/vault-edit.env` and
installs that file with `install -m 0600 -o root -g root`; the systemd unit
(`service/vault-edit.service`) loads it via `EnvironmentFile=`. The key is never
committed and never compiled into the binary — `.env` is gitignored and
`.env.example` only documents the variable name.

Operationally, `VAULT_KEY` holds **the same value as the routers' clash_api secret**
(the deploy script's own comment says "= 两台路由 clash_api secret"). That equality is
what lets the console use one key everywhere; the code nonetheless treats
"equals `VAULT_KEY`" and "accepted by the router" as two independent checks.

### Layer 2: clash secrets — the browser's keys

Each configured backend in the console carries its own clash key; `BackendsService`
persists the backend list under localStorage key `clashBackends` and the global key
under `vaultKey`. `keyFor(b)` returns the backend's own key when set, falling back to
the global key — this one resolver feeds every consumer (`ClashService`,
`RouterService`, the flow page). "Draft" backends are deliberately memory-only and
vanish on refresh, so half-entered backends never persist.

### Layer 3: router SSH credentials — server-side only

SSH credentials (user + password per router host) live exclusively in the SQLite
`routers` table (`/etc/vault-edit/sbm.db`, chmod 0600, WAL). The legacy
`routers.json` file is only a **one-time first-boot migration source**; after that the
database is authoritative and the old file is neither read nor written. Two guards
wrap this store:

- **No echo.** `GET /router/credentials` returns `host`/`name`/`user`/`port` plus a
  `configured` boolean — never the password. A successful `POST` answers with
  `host`/`user` only. On the console side, the password passes through component
  memory exactly once and is cleared immediately after submit
  (`ssh-cred-dialog.ts`, `config-pane.ts`).
- **Host whitelist.** A host must match `ROUTER_HOSTS` (comma-separated env,
  defaulting to the two router addresses) before `POST /router/credentials` accepts
  it — otherwise the service could be turned into an arbitrary SSH jump host. The
  unit-test suite pins both the default and the parsing behavior.

The console's **connection gate** ("配置" tab) is where these credentials are
provisioned: with no global key in localStorage the whole sub-page is replaced by a
login-like gate; pressing "连接" writes the clash key into localStorage (global +
per-backend) and, only if a password was typed, POSTs the SSH credentials to the
admin host — the browser never persists the SSH password itself.

## How `/router/*` authenticates: "能访问 clash_api 就是有密钥"

Every `/router/*` handler (config, check, apply, restart, credentials, apistatus,
clients, rules, and the storage/public-rule rewrites that reuse the same helper)
passes through `routerAuth`. The governing rule was fixed by an explicit user
decision, quoted in the source: **"能访问 clash_api 就是有密钥"** — being able to
reach a router's clash_api *means* you hold its secret, so presenting a key the
router accepts is proof of authorization.

`routerKeyValid(host, key)` implements it in two steps:

1. If the key equals `VAULT_KEY`, accept immediately (the admin host's own key is
   trusted unconditionally).
2. Otherwise probe `GET http://<host>:<ROUTER_CLASH_PORT, default 9090>/version`
   with `Authorization: Bearer <key>` through a shared 5-second-timeout client;
   **HTTP 200 passes, anything else fails**. An empty key, an empty host without a
   `VAULT_KEY` match, and any probe failure all fail closed.

For **host-independent endpoints** (credentials listing, storage config, public-rule
preview), handlers call `routerAuth(w, r, "")`; the helper then accepts the key if
*any* configured router's clash_api accepts it, iterating the credentials table. On
failure the API answers 401 with a message that names both accepted key kinds.

The request key is read from the `X-Vault-Key` header, with `X-Router-Key` accepted
as a legacy-compatible fallback. The console's `RouterService` sends every call with
`X-Vault-Key: keyFor(backend)` — the exact clash key the browser already needs for
direct `clash_api` access — which is why the UI never asks for a second secret.

```mermaid
sequenceDiagram
    autonumber
    participant BR as Browser console
    participant VE as vault-edit admin host 9099
    participant RT as Router clash_api 9090
    BR->>VE: POST /router/apply with X-Vault-Key header
    VE->>VE: pickRouter resolves SSH credentials for the host
    VE->>VE: key equals VAULT_KEY
    alt match
        VE->>VE: accept
    else no match
        VE->>RT: GET /version with Authorization Bearer key
        RT-->>VE: HTTP status
        VE->>VE: status 200 passes any other status fails
    end
    VE->>RT: SSH orchestration check backup replace restart
    VE-->>BR: 200 result or 401 bad key
```

*The dual /router/* key check: VAULT_KEY short-circuits; any other key must earn a
200 from the target router's /version before the SSH work starts.*

Two ordering and wording details are load-bearing:

- **`pickRouter` runs before `routerAuth`.** The comment in `router_http.go` forbids
  reordering: the 400 text `未配置路由凭据` is a trigger keyword the console's
  connection gate matches on to pop the credential form, and it must win over the
  401 path.
- **`pickRouter`'s error text is API surface.** Changing the phrase silently breaks
  the frontend's credential-retry automation (the console also matches
  `Permission denied` and SSH-failure wording).

## How `/publish` and bucket writes authenticate

The rule-bucket write channels use a **different, deliberately lighter** standard —
bucket writes answer "who may change NAS rule files", a question unrelated to any
router's clash_api:

- `POST /publish` first checks `publishAllowedOrigin`: if the request's `Origin` (or,
  failing that, `Referer`) matches the console whitelist `allowOrigins`, it passes
  **without any key** — the page being open *is* the authorization. Every other
  caller must present `X-Vault-Key` equal to `VAULT_KEY` exactly. Clash secrets are
  not specially recognized on this channel.
- Bucket create/rename/delete share the same rule via `bucketWriteAuth`: same-origin
  console requests pass, everyone else falls back to the full `routerAuth` check
  (so scripts may use `VAULT_KEY` *or* an accepted router key here).

The CORS preflight machinery backs this up: `setCors` echoes
`Access-Control-Allow-Origin` **only** for exact matches against `allowOrigins`,
always exposes the `Content-Type,X-Vault-Key` request headers to preflights, answers
`OPTIONS` with 204 (including on the fallback 404 handler), and marks console APIs
`no-store`.

## The login gate in front of everything

Since the single-password login feature, the entire `:9099` mux is wrapped in
`loginGate`. A request passes without login only if it targets a public path
(`/login`, `/logout`, `/health`, `/favicon.ico`), carries a valid `sbm_session`
cookie, or carries a **correct `X-Vault-Key` header** — so deploy scripts, health
checks and the console's own key-bearing calls bypass the login page entirely.
Unauthenticated page navigations get a 302 to `/login`; API calls get a 401 JSON
body. The session cookie is `v1.<expiry>.<HMAC-SHA256(expiry|password-hash)>`,
`HttpOnly`, `SameSite=Lax`, 7 days — changing the login password invalidates every
existing cookie at once because the password hash is part of the MAC.

## The CORS contract: browsers直连 clash_api

Monitoring data (overview curves, connections, logs, traffic WebSockets) never
passes through the admin host — the browser opens each router's clash_api on :9090
**directly**. That design choice creates the system's central CORS constraint:

> Each router's `access_control_allow_origin` must list the **exact** origins of
> every page that talks to it.

The whitelist exists in three places that must stay consistent:

1. `web/console/src/app/models.ts` — `PAGE_ORIGINS` (the LAN and virtual-LAN console
   entries).
2. `service/config.go` — `allowOrigins` (same two origins, **compile-time**: the
   `.env.example` notes that changing them requires modifying `config.go` and
   rebuilding).
3. Each router's `config.json` — `experimental.clash_api.access_control_allow_origin`
   (in practice three entries: the NAS zashboard origin plus the two console
   origins), together with `access_control_allow_private_network: true`.

If a page origin is missing from a router's list, every direct call from that entry
point fails with the classic `Failed to fetch` / no-ACAO symptom — the most common
troubleshooting row in the README. Two hard rules apply:

- **Origins are exact `scheme://host:port` strings.** CIDR ranges such as
  `10.x.x.0/24` are silently ineffective; sing-box matches strings, not networks.
  Adding a console entry point therefore means editing **every** router config
  (backup → `sing-box check` → replace → restart), and the runbook lists this as a
  standing pitfall.
- `scripts/check.sh` verifies the contract continuously: for each router it issues
  OPTIONS preflights with all three page origins and expects an ACAO header for
  each.

On the wire, the browser authenticates each hop differently:

- **REST** calls carry `Authorization: Bearer <keyFor(backend)>`.
- **WebSocket** endpoints (`/traffic`, `/memory`, `/connections`, `/logs`) put the
  key in the **`?token=` query parameter** — the clash client's comment records that
  sing-box only reads the query parameter for WebSocket upgrades, so a header-based
  scheme would never connect.

The console also mirrors the whitelist in the UI: when `location.origin` is not in
`PAGE_ORIGINS`, the app shell shows a banner telling the user to re-enter through a
trusted origin, because the routers would block the direct calls anyway.

## The public/private boundary

Exposure is split so that "files readable outward" and "console reachable at all"
are physically separate listeners:

| Listener | Surface | Auth | May face the internet? |
|---|---|---|---|
| Admin host `:9099` | `/edit/`, `/publish`, `/router/*`, `/share/*`, `/db/info` | login gate + key checks | **No** — internal networks only |
| Admin host `:9098` (`FILES_LISTEN`) | `GET/HEAD /rule-set/*`, `/health` only; everything else 404 | none (read-only, bucket-name whitelist) | Yes — this is the reverse-proxy target |
| Public entry (NAS) | desensitized homepage, `rule-set/`, `zashboard/` | none (read-only) | Yes |
| Router `:9090` | clash_api REST + WS | secret + exact-origin CORS | LAN only |

The invariants this page's readers must preserve:

- **The public `/edit/` must 404.** The console directory was removed from the
  public share, and `scripts/check.sh` asserts the public `/edit/` returns 404 while
  the homepage and sample bucket files return 200 on every health run.
- **The :9098 file port has no auth surface by construction**: only GET/HEAD on
  bucket files matching the name whitelist, `Access-Control-Allow-Origin: *` for
  read-only rule files, and a hard 404 mux fallback so `/edit`, `/router/*` and
  `/publish` can never appear there.
- **No secrets in the repository or the wiki.** `VAULT_KEY` exists only in the env
  file; clash secrets only in localStorage and router configs; SSH passwords only in
  the admin host's SQLite. The authoritative credentials registry is an internal NAS
  file that is intentionally not versioned.

## Rotation

Rotating the clash secret touches every consumer at once, because the same value is
used in several places that must move **together**:

1. Each router's `config.json` — `clash_api.secret` **and** the sing-box 1.15
   `services[{type:"api"}]` secret, which intentionally shares the same value and is
   documented as "轮换时两处一起改".
2. The admin host's `/etc/vault-edit.env` (`VAULT_KEY`), followed by a service
   restart.
3. Every browser's stored keys (users simply re-enter the key; localStorage is
   per-device).

Changing a page origin additionally requires rebuilding the Go service
(compile-time `allowOrigins`) and editing every router's CORS list. Rotation was
explicitly deferred at handoff time because an older key had already entered a
public repository's commit history — a concrete reminder of why the "no secrets in
the repo" invariant exists.

## Related pages

- [System Overview and Topology](../architecture/overview.md) — the two write channels and the exposure map this model protects
- [Go Service Module Map](../architecture/service-modules.md) — where `routerAuth`, `setCors` and `loginGate` sit in the route table
- [Angular Console Architecture](../architecture/console-frontend.md) — the service layer (`backends`/`clash`/`router`) that carries the keys
- [Health Checks and Rollback](../operations/health-checks-and-rollback.md) — how `check.sh` asserts the CORS and public-boundary invariants
- [Console Data Flow](../workflows/console-data-flow.md) — how keys flow through the console's services at runtime
- [Router Config Apply](../workflows/router-config-apply.md) — the `/router/*` pipeline these credentials unlock
