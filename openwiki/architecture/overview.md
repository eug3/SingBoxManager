---
type: architecture
title: System Overview and Topology
description: The whole SingBoxManager system on one page — the three independently releasable units (Go vault-edit, Angular console, public NAS homepage), the runtime topology across the admin host, NAS rule buckets and sing-box routers, the read versus write channels (behind a single-password login gate on the admin host), and the repo-file to runtime-location mapping.
tags: [architecture, topology, vault-edit, sing-box, nas, deployment, singboxmanager]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# System Overview and Topology

SingBoxManager is the source repository for the **split-routing rule sets of several
sing-box routers**, plus the internal admin console that edits and publishes them.
All of the routers' domain/IP rules live as roughly two dozen remote rule-set
"buckets" on a NAS. Editing a bucket and publishing it makes every router pick up
the change within 60 seconds — **no restart, no traffic interruption**. Rule
editing, node switching, and traffic/connection/log monitoring are concentrated on
one internal **admin host** (`console.lan`); the public internet keeps only a
read-only, desensitized homepage.

Every hostname in this page is a placeholder — `console.lan` (admin host),
`nas.lan` (NAS), `router-a.lan` / `router-b.lan` (routers), `dash.lan:888` (NAS
dashboard), `rules.example.com` (public read-only entry). Real addresses and all
secrets live only in internal ops documents, never in this repository.

## Three independently releasable units

Deployment has exactly three release units; the routers themselves are pure
configuration, never a build artifact.

| Unit | Stack | Ships to | Script | Restart impact |
|---|---|---|---|---|
| Go service `vault-edit` | Go 1.27, single binary, single package | admin host `/usr/local/bin/vault-edit` (systemd `vault-edit.service`) | `scripts/deploy_service.sh` | systemd restart (milliseconds; does not touch routers) |
| Angular console | Angular 22 + TypeScript (signals, zoneless) | admin host `/usr/local/share/vault-edit/edit/` (`PAGE_DIR`), Monaco under `/usr/local/share/vault-edit/static/` | `scripts/deploy_console.sh` | none — pure static file replacement |
| Public homepage | plain HTML/JS (`web/index.html`) | NAS share `WebEdit/index.html` | `scripts/deploy_web.sh` | none (NAS nginx has ~1 min file-handle cache) |

Only changing the Go service restarts anything; front-end and homepage releases
are file swaps. The full upgrade/rollback matrix lives in
[Deployment Operations](../operations/deployment.md).

## Runtime topology

```mermaid
flowchart TD
    BR["浏览器 console.lan 或 console-vpn.lan 入口"]
    subgraph ADMIN["管理机 console.lan"]
        VE["vault-edit 控制台端口 9099"]
        FS["只读文件端口 9098"]
    end
    subgraph NASBOX["NAS nas.lan 规则共享目录"]
        NAS["index.html 脱敏首页"]
        RS["rule-set 桶 json 与 srs"]
        ZB["zashboard 看板"]
    end
    PUB["公网只读入口 rules.example.com"]
    subgraph ROUTERS["路由 router-a.lan 与 router-b.lan"]
        RA["sing-box 路由 A"]
        RB["sing-box 路由 B"]
    end
    BR -->|"打开 /edit/ 管理台"| VE
    BR -->|"直连 clash_api 9090"| RA
    BR -->|"直连 clash_api 9090"| RB
    VE -->|"POST /publish 校验 编译 srs 成对写回"| RS
    VE -->|"SSH 备份 check 替换 重启 回滚"| RA
    VE -->|"SSH 同一套编排"| RB
    FS -->|"只读 rule-set 与 health"| RS
    PUB -->|"nginx 同目录回源 首页"| NAS
    PUB -->|"桶文件"| RS
    PUB -->|"看板"| ZB
    RA -->|"remote rule-set update_interval 1m 拉取"| PUB
    RB -->|"remote rule-set 60s 自动拉取"| PUB
```

*Runtime topology: the browser opens the console on the admin host (:9099) and
talks to each router's clash_api (:9090) directly; publishing compiles buckets on
the admin host and writes them to the NAS; routers pull compiled `.srs` files from
the public entry every 60 seconds; the :9098 listener is the read-only file
surface that may be reverse-proxied outward.*

Hops worth understanding:

- **Browser → admin host :9099.** The console SPA is served by the same Go
  binary that owns `/publish` and `/router/*`; the browser therefore reads bucket
  sources **same-origin** (the server reads the NAS through ShareFS) with no CORS
  involved. The root path `/` 302-redirects to `/edit/`. Since 2026-11-28 the
  whole listener sits behind a **single-password login gate** (`loginGate`):
  browser navigation without a session is redirected to `/login`, API calls get
  401, and requests carrying the correct `X-Vault-Key` bypass it so publish
  scripts and `check.sh` keep working unchanged.
- **Admin host → NAS.** Bucket files are read and written through the `ShareFS`
  abstraction (`service/share.go`): three interchangeable backends selected by
  `SHARE_MODE` — pure-Go SMB2 straight to the NAS on port 445 (default, no kernel
  cifs mount needed), SFTP, or a local directory. All writes follow a
  temp-name-then-rename contract, so a router can never pull a half-written
  bucket.
- **Admin host → routers (SSH).** Besides writing rule buckets, the admin host
  reaches each router over SSH for the config apply channel (below), the
  restart/check operations, `/router/apistatus` (it runs the router's own
  `sing-box api` CLI because the gRPC API service cannot be called from a
  browser), and the sing-box version deploy pipeline — all orchestrated from
  `service/router_ssh.go`, with credentials stored only server-side.
- **NAS → routers.** Each router's `config.json` declares its buckets in
  `route.rule_set[]` as `type: remote`, `format: binary`, with
  `url: https://rules.example.com/rule-set/<bucket>.srs` and
  `update_interval: 1m`. Publishing therefore converges on every router within
  about a minute, and onboarding a new router means pointing it at the same bucket
  URLs — no repository change. Bucket order and shadow buckets are order-sensitive
  (see [Rule-Set Buckets](../concepts/rule-set-buckets.md)).
- **Browser → routers :9090 (direct).** Overview, proxies/groups, connections,
  logs and rules are read straight from each router's clash_api by the browser
  (REST plus WebSocket), which is why every router must whitelist the exact page
  origins in `access_control_allow_origin` — details in
  [Auth, Secrets and CORS Model](../concepts/auth-and-cors.md).

## The two write channels

The write surface is deliberately concentrated on the admin host: only that
machine has both prerequisites — the `sing-box` binary needed to compile rule-sets
and network access to the NAS bucket share. On top of that single surface there
are exactly **two write channels**, kept separate on purpose:

| | Channel 1 — `POST /publish` | Channel 2 — `POST /router/apply` |
|---|---|---|
| Writes | rule **buckets** on the NAS (`<bucket>.json` + compiled `<bucket>.srs`) | the **whole `config.json`** on a router |
| Effect | routers pull the remote rule-set within ~60 s — **zero downtime** | backup → check → atomic replace → restart → health check → rollback; **~1–2 s interruption** |
| Auth | console same-origin requests pass by Origin/Referer; non-browser callers need `X-Vault-Key` = `VAULT_KEY` | `VAULT_KEY` **or** any secret the target router's clash_api accepts (validated against the router's `/version`) |
| Scope guard | bucket-name whitelist `^(rs-[a-z0-9-]+|bard-domains)$`, rules limited to `domain` / `domain_suffix` / `domain_keyword` / `ip_cidr` | optimistic lock `expectSha` (409 STALE), `NO_CHANGE` skips restart |

### Channel 1: `POST /publish` — rule buckets, zero downtime

Pipeline in `service/publish.go`: authenticate → bucket-name whitelist → rule
structure validation → compile `.srs` with the admin host's local `sing-box` in a
temp directory → write `<bucket>.json` and `<bucket>.srs` **as a pair** to the
share → log the publish (bytes + sha256) to SQLite. Because compilation happens
before anything touches the NAS, a failing bucket never reaches the routers, and
because the routers consume the files via the 60 s remote pull, publication is
inherently zero-downtime. The console's rule editor ("保存并发布") and the CLI
`scripts/publish.sh` both land here.

Authentication is intentionally lighter than `/router/*`: a request whose
`Origin`/`Referer` matches the console's whitelist origins is treated as
authorized (the page being open *is* the authorization), while scripts and other
non-browser callers must present `X-Vault-Key` equal to `VAULT_KEY`. Clash
secrets are **not** accepted on this channel.

### Channel 2: `POST /router/apply` — whole config, ~1–2 s interruption

This channel exists because sing-box has **no reload or config-write API**: the
Clash API `PUT /configs` is an empty implementation, and sing-box 1.15's
`services[{type:"api"}]` is gRPC runtime observation only. Changing node config,
CORS origins or rule-set URLs therefore means "replace the file + restart", and
that dance is orchestrated entirely on the admin host (`service/router_ssh.go`)
over SSH, so **routers need no pre-installed scripts** — only stock commands
(`/opt/sing-box/sing-box`, `/etc/init.d/sing-box`, `netstat`, `sha256sum`,
`cp`/`mv`).

The apply script embedded by `applyScript` runs on the router: `sing-box check`
the candidate → back up `config.json.bak-<ts>-before-apply` → atomic replace →
restart → health check that requires **both** a new sing-box pid **and** port
:9090 listening (a leftover socket from the old process must not fool it) → on
failure, restore the backup and restart again (`UNHEALTHY_ROLLBACK`). The script
reports its own `downtime_s` (measured apply ≈ 1.3 s, restart ≈ 1.1–2.4 s, i.e.
1–2 s of interruption); `expectSha` mismatch yields 409 STALE and an unchanged
candidate returns `changed=false` and skips the restart. The same SSH
orchestration also backs `POST /router/check`, `POST /router/restart`, the
public-entry URL rewrite (`POST /public/rules/apply`), and the sing-box version
deploy (`POST /router/versions/deploy`), all visible in the console's "配置" tab
and version panel.

### Sing-box version management (admin-host pipeline, 2026-11-28)

`service/version.go` extends the admin-host orchestration from config files to
the **sing-box binary itself**. The admin host — not the routers — downloads
official sing-box releases (through the `SINGBOX_MIRRORS` download-mirror
prefixes, since the admin host cannot reach GitHub directly), caches the tar.gz
per version+architecture+libc-variant under `/var/lib/vault-edit/singbox`
(`SINGBOX_CACHE`), and `POST /router/versions/deploy` pushes a cached binary to
one router: verify it runs and reports the expected version → gzip the old
binary to `.prev.gz` (disk constraint: small overlay partitions) → atomic `mv`
replace (a running binary cannot be overwritten in place) → `check` the existing
config with the new binary → restart → same dual-condition health check →
automatic rollback from `.prev.gz` on any failure. Before any upload the server
validates architecture and libc variant against a live probe of the router
(musl routers reject the glibc default package, which would fail with `not
found`) and disk headroom (HTTP 507 when the router's free space cannot hold
binary + compressed backup + margin).

## Read channels

- **Public entry (`rules.example.com`)** — served by the NAS nginx from the rule
  share directory: the desensitized homepage, `rule-set/` bucket files, and
  `zashboard/`. This is also the URL the routers pull their remote rule-sets from.
- **Read-only file port :9098** — a second listener of the same Go binary that
  mounts **only** `GET/HEAD /rule-set/*` and `/health`; `/edit`, `/router/*` and
  `/publish` are 404 there. It exists so "files available outward" and "console
  stays private" can be separated: an external reverse proxy should expose 9098
  and never 9099. The listener hot-restarts when the storage config is saved.
- **Console same-origin reads (:9099)** — the rule editor reads `.json` sources
  through the main service, which fetches from the NAS via ShareFS; no CORS
  applies because it is the same origin as the SPA.
- **Direct clash_api (:9090)** — monitoring data does not pass through the admin
  host at all; the browser talks to the routers directly.

## Port and exposure summary

| Listener | Surface | Contents | Exposure rule |
|---|---|---|---|
| `:9099` (`LISTEN`) | vault-edit main service | `/edit/`, `/static/`, `/rule-set/*`, `/publish`, `/router/*`, `/share/*`, `/public/rules/*`, `/db/info`, `/login`+`/logout`, `/health` | LAN / virtual LAN only; never expose publicly; behind the single-password login gate (`X-Vault-Key` bypasses) |
| `:9098` (`FILES_LISTEN`) | read-only file service | `/rule-set/*`, `/health` only; everything else 404 | the only listener meant to be reverse-proxied outward |
| router `:9090` | sing-box clash_api | REST + WebSocket (browser-direct) | CORS whitelist = exact page origins |
| NAS `:888` / public entry | NAS nginx | homepage, `rule-set/`, `zashboard/` | public, read-only |

## Repo ↔ runtime mapping

Which repository file lands where — and which script ships it:

| Repo path | Runtime location | Shipped by | Restart? |
|---|---|---|---|
| `service/` (Go sources + `service/vault-edit.service`) | admin host `/usr/local/bin/vault-edit`; unit `/etc/systemd/system/vault-edit.service`; env `/etc/vault-edit.env` (0600) | `scripts/deploy_service.sh` (cross-compile linux/amd64 → single scp → sudo install with automatic `vault-edit.bak-<ts>` → systemd restart) | yes |
| `web/console/` Angular build (`dist/console/browser`) | admin host `/usr/local/share/vault-edit/edit/` (`PAGE_DIR`); Monaco `min/vs` → `/usr/local/share/vault-edit/static/monaco/vs` | `scripts/deploy_console.sh` (`ng build --base-href=/edit/`, backup `edit.bak-<ts>`, whole-directory replace; Monaco uploaded only when its VERSION changes) | no |
| `web/index.html` | NAS share `WebEdit/index.html` | `scripts/deploy_web.sh` | no (NAS nginx ~1 min cache) |
| `web/edit/index.html` | retired single-file console — rollback reference only, not deployed | — | — |
| *(nothing)* bucket `.json` / `.srs` | NAS share `WebEdit/rule-set/` — **runtime data, not in this repo** | console "保存并发布" (`POST /publish`) or `scripts/publish.sh` | no — routers self-pull |

The bucket sources being runtime data is a hard rule of thumb: the repository owns
pages and service code; the NAS owns the live rule files. On the admin host the
binary and both static directories are wired through env vars (`LISTEN`,
`FILES_LISTEN`, `PAGE_DIR`, `STATIC_DIR`, `SINGBOX`, `DB_FILE`, `SHARE_*`/`SMB_*`/
`SFTP_*`, `PUBLIC_BASE`, `VAULT_KEY`) — see the variable table in
`docs/deploy.md` §2 and [Go Service Module Map](service-modules.md).

## Boundary invariants

- **Public boundary:** the public entry serves only the desensitized homepage,
  `rule-set/` files and zashboard. The console directory was removed from the
  public share, so public `/edit/` must return **404** — `scripts/check.sh`
  asserts exactly that (public `/edit/` 404, homepage 200, sample `.srs` 200) on
  every health run.
- **Desensitization:** the homepage renders only built-in bucket cards (name,
  rule count, size, mtime) — no outbound mapping, no IPs, no node names, no
  topology, and it deliberately does not fetch a manifest.
- **Exposure split:** only :9098 (and the NAS entry) may face outward; :9099 with
  `/publish` and `/router/*` stays on the internal networks.
- **No secrets in the repo:** `VAULT_KEY` reaches the service only via the
  environment (systemd `EnvironmentFile=/etc/vault-edit.env`, mode 0600, written
  by `deploy_service.sh`); clash secrets live in the browser localStorage plus
  router configs; router SSH credentials live only server-side (SQLite `routers`
  table) and are never echoed back to any UI. The login password lives in
  `/etc/vault-edit/login.json` (0600, created with a default on first start —
  meant to be changed). The layering details are in
  [Auth, Secrets and CORS Model](../concepts/auth-and-cors.md).
- **Degradation, not crash:** a missing `VAULT_KEY` is the *only* fatal startup
  error. SQLite, the bucket share or the file port failing to initialize merely
  logs a warning and the service keeps running, with `GET /health` and
  `GET /share/health` (file channel + public URL probe — also the console top-bar
  status dot's data source) exposing the problem to `scripts/check.sh`.

## Related pages

- [Angular Console Architecture](console-frontend.md) — the front end served at `/edit/`
- [Go Service Module Map](service-modules.md) — `service/` route table and module boundaries
- [Auth, Secrets and CORS Model](../concepts/auth-and-cors.md) — the credential layers behind the table above
- [Rule-Set Buckets](../concepts/rule-set-buckets.md) — bucket semantics, ordering and shadow buckets
- [Deployment Operations](../operations/deployment.md) — release, health checks, rollback
