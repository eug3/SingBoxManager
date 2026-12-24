---
type: workflow
title: Router sing-box Version Management
description: The two-stage pipeline that gets sing-box binaries onto the OpenWrt/GL.iNet routers — one-shot SSH probing of arch, libc, version, disk and backup; upstream tag listing through mirror prefixes; caching tar.gz packages with checksum metadata on the admin host; and deploying with pre-checks, gzip backup, atomic replace, restart, health gate and automatic rollback.
tags: [sing-box, router-deploy, version-cache, ssh-orchestration, rollback, mirror-fallback]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
sources:
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-f6663b9ae9e3503a8662c066
    resource: repo://web/console/src/app/version-pane.html
  - id: openwiki-source-1b580fedcc60310a580e1c65
    resource: repo://web/console/src/app/version-pane.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Router sing-box Version Management

sing-box release binaries never travel browser → router directly. The admin
host (99) owns the cache and the orchestration: it downloads the upstream
tarball into a local version store, keeps the checksum metadata next to it,
then pushes an extracted binary to one router over SSH and runs an inline
deploy script. Routers need no pre-installed helper — only the stock paths
(`ROUTER_SINGBOX` / `ROUTER_CONFIG` / `ROUTER_INIT`).

The feature is split across two backend files and one console pane:

| Layer | File | Responsibility |
|---|---|---|
| HTTP + deploy script | `service/version.go` | probe, list, available, download, deploy, remove; `deployScript` |
| Inventory + cache | `service/version_cache.go` | tag listing, mirror download, sha256, tar.gz extraction |
| Console pane | `web/console/src/app/version-pane.*`, `version.service.ts` | two-column routing of the above |

Routes are registered in `service/main.go` (`GET /router/versions`,
`GET /router/versions/available`, `POST /router/versions/download`,
`POST /router/versions/deploy`, `POST /router/versions/remove`), and every one
of them calls `routerAuth` (or `requireRouter` for the per-router deploy) with
`X-Vault-Key` — see
[Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).

```mermaid
sequenceDiagram
    participant UI as version-pane.ts
    participant H as version.go handlers
    participant C as version_cache.go
    participant M as mirror prefix or GitHub
    participant R as router over SSH
    UI->>H: POST router versions download version arch variant
    H->>C: ensureVersionCached
    C->>C: validate versionRe, arch, variant, lock key
    alt cache file exists and larger than 1MB and not force
        C-->>H: cached item
    else needs download
        C->>M: GET prefix plus release asset URL
        M-->>C: stream tar.gz to .part staging file
        C->>C: verify archive holds a sing-box binary, sha256, rename, write meta
    end
    H-->>UI: ok, size, sha256, source, secs
    UI->>H: POST router versions deploy host version arch variant
    H->>R: probe uname version df backup libc markers
    H->>H: gate version, cache file, arch, libc variant, disk needMB
    H->>R: upload bin.new then read back remote byte size
    H->>R: upload deploy script to tmp with umask 077 then sh it
    R-->>H: DEPLOYED or UNHEALTHY_ROLLBACK plus marker words
    H->>R: probe again for before and after
    H-->>UI: 200 ok or classified 400 502 500 error
```

*Download-then-deploy end to end: the cache is filled first, and deploy only
ever reads a package that is already on the admin host.*

## 1. Probing a router

`probeRouterVersion` is read-only and runs as **one** SSH command with `echo M1…M8`
markers, then picks the line *after* each marker, so a dropped or shifted line
cannot be mistaken for another field. In a single 25-second round-trip it
collects:

- `uname -m`, normalised to release arch names by `unameArch`
  (`x86_64→amd64`, `aarch64→arm64`, `armv7l→armv7`, `i686→386`, plus mips / riscv64);
- `<bin> version` first line, parsed to the trailing field so
  `sing-box version 1.15.0-alpha.13` yields `1.15.0-alpha.13`;
- binary size (bytes → MB) from `ls -l`, and free space on the binary's
  partition (KB → MB) from `df -k`;
- whether `<bin>.prev.gz` exists — the rollback safety net;
- libc, by counting `/lib/ld-musl-*.so.1` and `/lib/ld-linux*.so.*`; nonzero
  musl wins, else nonzero glibc, else `""` (unknown).

An unreadable version is reported as an `error` on the entry rather than a
failed request — one broken router must not hide the rest of the fleet.

`GET /router/versions` loads every configured router credential, probes all of
them concurrently in goroutines, and returns the probed list together with the
cache directory, the admin host's free/total space on that directory (statfs,
walking up to the nearest existing parent), the scanned local packages, and the
configured mirror prefixes.

## 2. Release inventory

`GET /router/versions/available` lists upstream releases, but deliberately from
the GitHub **tags** endpoint (`/tags?per_page=100`) instead of `/releases`:
the releases payload is ~670 KB, took ~50 s and got truncated, while tags are
~20 KB. Asset names are derived from the version, so release metadata is not
needed at all.

`fetchReleases` keeps a 10-minute in-memory cache guarded by a mutex; `?refresh=1`
bypasses it. On a network error or non-200 it **returns the last successful list
plus a `warning` string** rather than an empty page, and mentions
`SINGBOX_GH_TOKEN` for rate limits (anonymous 60 requests/hour, token sent as
`Authorization: Bearer`). Tags that do not match `versionRe` are dropped.

Sorting is numeric, not lexical: `compareVersion` compares major/minor/patch as
integers, then stage ranks `alpha < beta < rc < stable`, then the pre-release
number — so `1.10.0` sorts above `1.9.0`. `versionNote` exposes the stage
(`alpha` / `beta` / `rc` / `stable`) for the page badge, and `prerelease` is
simply "the version contains a dash". `peekReleases` gives other handlers a
network-free view of the same cache.

The response body also contains a `cached` map keyed `version|arch`; note that
key omits the variant, so the console ignores it and matches against the
variant-aware `local` list instead.

## 3. The admin-host cache

### Layout

```
<SINGBOX_CACHE>/<version>/sing-box-<version>-linux-<arch>[-musl|-glibc].tar.gz
<SINGBOX_CACHE>/<version>/<arch>[-musl|-glibc].meta.json
```

`SINGBOX_CACHE` defaults to `/var/lib/vault-edit/singbox`; the version directory
is created `0700` and the meta file `0600`. `scanVersionCache` only accepts
version directories matching `versionRe` and filenames starting with
`sing-box-<version>-linux-`, parses the optional `musl`/`glibc` tail, rejects
arches outside the whitelist, and sorts newest-first with `compareVersion`.
Missing meta files are tolerated (sha256/source become empty) — deployment does
not depend on them.

### Version, arch and variant validation

Three whitelists run before anything touches a path or a URL
(`ensureVersionCachedProgress`) or before a cache entry is used
(`handleVersionDeploy`, `handleVersionRemove`):

- `versionRe = ^[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)\.[0-9]+)?$` — official
  shapes only. A caller-supplied `v` prefix is trimmed first. Because the
  version string is interpolated into the cache directory, the asset filename
  and the GitHub download URL, this regex is the path-traversal and
  arbitrary-download guard.
- `versionArches` — the linux architectures upstream actually ships (amd64,
  arm64, armv7, 386, armv6, mipsle, mips, mips64le, riscv64).
- `versionVariants` — `""` (default), `musl`, `glibc`.

### Mirror fallback download

`SINGBOX_MIRRORS` is a comma-separated list of prefixes tried in order
(default `https://gh-proxy.com/,https://ghfast.top/,`); **a trailing empty entry
means direct fallback**, so the admin host — whose own outbound path to
github.com times out — still has a last resort. `versionMirrors()` keeps the
empty entry on purpose and the console footer renders it as 直连.

`downloadToProgress` prepends each prefix to the real
`https://github.com/SagerNet/sing-box/releases/download/v<ver>/<asset>` URL and
logs each failed attempt before moving on. `fetchToFileProgress` streams with a
20-minute client timeout, deletes the destination on a mid-stream error, and
rejects anything under 1 MB as "intercepted or an error page" (real packages are
tens of MB).

Concurrency and ordering guarantees:

- a per-`version|arch|variant` mutex (`lockFor`) serialises downloads so two
  requests cannot share one staging file;
- the download lands on `<dest>.<nanos>.part`, and `dest` is only replaced by
  `os.Rename` after validation — a bad download can never shadow a good cached
  package;
- validation (`tarGzBinarySha`) reads the gzip in **one pass**, teeing into
  sha256 while walking the tar entries to confirm a regular file named
  `sing-box` exists. The digest is recorded, not compared against an upstream
  manifest: the acceptance criterion is structural;
- the meta file records version, arch, variant, size, sha256, timestamp and the
  source label (mirror prefix, or 直连).

`POST /router/versions/remove` validates the triple, takes the same lock, deletes
the archive and its meta file, then tries to remove the now-empty version
directory; nothing removed → 404.

### Shared with VPS deploys

The store is not router-only. `ensureVpsPackageProgress` calls the same
`ensureVersionCachedProgress` — `musl` variant for musl hosts, otherwise the
default package after checking for an existing `glibc`-labelled cache entry —
and `pickCachedBinary` scans the same index by arch + libc. Improvements to
mirror order, validation or metadata benefit both pipelines; see
[Remote VPS](../concepts/remote-vps.md) for the VPS side of the orchestration
(systemd layout, channels, auto-update scheduler) and
[Health Checks & Rollback](../operations/health-checks-and-rollback.md) for the
shared rollback conventions.

## 4. Deploying a cached package to a router

`POST /router/versions/deploy` takes `{host, version, arch, variant}` and is a
**long synchronous request**: the server sets read/idle timeouts but deliberately
no `WriteTimeout`, because a deploy can legitimately run for minutes.

### Pre-checks (router untouched)

1. version matches `versionRe`, then `requireRouter` resolves the host against
   the credential whitelist and authorises (`VAULT_KEY` or a key the target
   router's clash API accepts);
2. variant is in `versionVariants`;
3. the cache file exists and is larger than 1 MB — otherwise 400 telling the
   operator to download it to 99 first;
4. a **fresh** probe of the target router (a stale page was never the source of
   truth): probe failure → 502;
5. arch equality with the probe result → 400 on mismatch (never push an amd64
   package to an arm64 router);
6. libc/variant compatibility (see below) → 400;
7. disk budget: the tarball is extracted locally to measure the real binary
   size, then `needMB = binMB + 40% of binMB + 8MB` is compared with the
   router's free space → 507 when short. The 40% covers the gzip backup, the
   8 MB is headroom.

### libc / variant selection — the pitfall this pipeline exists to prevent

Upstream linux packages come in three flavours and choosing wrong **downloads
and uploads fine, then fails to run**:

- `""` (default asset name, no suffix): glibc dynamic binary plus `libcronet.so`;
  needs `/lib/ld-linux-*.so.1`, which OpenWrt / GL.iNet (musl) does not have — it
  dies with `not found`;
- `musl`: statically linked (~83 MB), the only correct choice for those routers;
- `glibc`: explicit variant for glibc systems.

The probe's `libc` field drives both ends of the guard: the console's
`recommendedVariant(arch)` picks `musl` if *any* router of that arch reports
musl, else `glibc` if any reports glibc, else the default; `variantFor(router)`
prefers the individual router's own libc and falls back to that per-arch
recommendation when the probe could not tell. The server then refuses any
mismatch outright (musl host with a non-musl variant, glibc host with `musl`).
When libc is unknown (`""`) no libc gate applies — and step 1 of the deploy
script catches the mistake late with `VERIFY_FAILED`.

Operational caveat: download targets are derived **per arch**, not per router, so
a fleet mixing musl and glibc routers on one arch will only offer the musl
package for that arch in the release list; the glibc machine's package has to be
downloaded through the API (or after the arch's musl hosts are excluded) before
it can be deployed.

### Upload and integrity

The extracted binary is streamed to `<bin>.new` on the **same partition** as the
final path (so the later rename is atomic) with umask `022` and a 15-minute
timeout, never buffered whole in memory. The remote size is then read back with
`ls -l` and compared byte-for-byte with the local size
(`uploadBytesMatch`) — added because an SSH upload once truncated silently and a
zero exit code proved nothing. Any upload/verify failure deletes `<bin>.new` so
tens of megabytes are not left on a tight router disk.

The deploy script is written to `/tmp/vault-deploy-<nanos>.sh` with umask `077`
and invoked as `sh <path>`, rather than piped into `sh -s`: a large binary
transfer plus a stdin script misbehaves on some dropbear builds, and the script
stays on disk for post-mortem inspection when the run fails (it is removed only
after `SCRIPT_RC=0`).

### The deploy script

`deployScript(version)` embeds `healthSnippet()` (see
[Router Config Apply Flow](router-config-apply.md) for the same helper) and
proceeds in a fixed order:

1. **Verify before touching anything** — `<bin>.new` exists and is non-empty,
   `chmod 755`, `<bin>.new version` runs, and its output contains the target
   version string. A wrong arch or wrong libc surfaces here.
2. **Check the existing config with the new binary** — `"$NEW" check -c "$CFG"`.
   Doing this *before* the swap means a config that the new version rejects
   leaves the router completely untouched: no backup, no rollback, no risk of
   an ENOSPC while decompressing a backup. (The console modal text still lists
   the check after the replace; the script order is the authoritative one.)
3. **Compressed backup** — `gzip -c "$BIN" > "$PREV.tmp" && mv … "$PREV"`,
   i.e. `<bin>.prev.gz` written via tmp+rename so a failed backup cannot destroy
   the previous one; gzip instead of a copy roughly halves the disk needed.
4. **Atomic replace** — `mv "$NEW" "$BIN"` (rename of a running executable is
   safe, whereas overwriting it yields `Text file busy`), then `chmod 755`.
5. **Restart + health gate** — restart via `$INIT`, then `health` requires a
   **new pid** *and* the clash port listening, polling for up to 60 s. The port
   alone is fooled by lingering sockets.
6. **Auto-rollback** — on unhealthy, `gzip -dc "$PREV" > "$BIN.rb"`, `chmod 755`,
   `mv`, restart, and health-check again; the script reports honestly which of
   those happened.

Exit codes and marker words are a contract with the HTTP layer: 31 `MISSING_NEW`,
32 `CHMOD_FAILED`, 33 `VERIFY_FAILED`, 34 `VERSION_MISMATCH`,
35 `BACKUP_FAILED`, 36 `INSTALL_FAILED`, 37 `CONFIG_CHECK_FAILED` (old binary
untouched), 38 `UNHEALTHY_ROLLBACK` (with `ROLLBACK_OK` or `ROLLBACK_FAILED`
printed by the restore attempt), 39 `ROLLBACK_RESTORE_FAILED`.

### Outcome classification

`handleVersionDeploy` re-probes the router and returns `before`, `after`,
`backup`, `freeMB`, `sizeMB`, `uploadSecs`, `secs` and a 4000-character log
excerpt. It decides success by scanning the marker words in **order of
increasing danger**, so overlapping markers cannot be mis-attributed:

| Marker | HTTP | Meaning |
|---|---|---|
| `ROLLBACK_RESTORE_FAILED` | 500 | the unhealthy new binary is now on disk and the restore failed — log in to the router now |
| `ROLLBACK_OK` | 502 | new binary was unhealthy, old binary restored and healthy |
| `ROLLBACK_FAILED` | 500 | rolled back but still unhealthy |
| `VERSION_MISMATCH` / `VERIFY_FAILED` / `CONFIG_CHECK_FAILED` / `BACKUP_FAILED` / `CHMOD_FAILED` / `INSTALL_FAILED` / `MISSING_NEW` / script error | 502 | failed in a stage that never left the router broken |
| anything without `DEPLOYED` | 502 | unconfirmed |
| `DEPLOYED` | 200 | success |

## 5. Rollback paths

- **Automatic**, in the deploy script: the gzip backup at `<bin>.prev.gz` is
  restored whenever the new binary restarts unhealthy.
- **Manual**, on the router: `gzip -dc /opt/sing-box/sing-box.prev.gz >
  /opt/sing-box/sing-box.rb && chmod 755 … && mv … sing-box` followed by
  `/etc/init.d/sing-box restart`.
- **Via the console**: deploy a still-cached older version again — the fastest
  route when 99 still holds the previous package.

The probe's `backup` flag (whether `<bin>.prev.gz` exists) is surfaced per router
in the pane, so "no backup" is visible before an operator starts a deploy. The
same `.prev.gz` convention and the shared health snippet are documented in
[Health Checks & Rollback](../operations/health-checks-and-rollback.md).

## 6. Console pane behaviour

`app-version-pane` is a two-column view registered as the 「⤓ 版本管理」 tab:

- **left** — per router: arch · libc, current version, binary size, partition free
  space, `.prev.gz` backup presence, probe error, and a 「部署…」 button that is
  disabled with an explanatory title when arch is unknown or no cached package
  matches the required variant;
- **right** — the version library: cached packages (version · arch-variant ·
  size, click ✕ to delete) and the upstream tag list with a search box and a
  "只看已缓存" filter. Each release row shows one button per distinct router
  arch (`targets()`, deduped by arch with the recommended variant); the button
  downloads when absent and **deletes when present**, turning to
  `arm64-musl ✓`;
- **below** — the deploy result panel (before → after, package size, upload and
  total seconds, backup flag, full script log) and a rolling operation log.

`doDeploy` uses `variantFor(router)` so the deployed variant always matches that
router's own libc. It also normalises the two failure shapes the API can return:
a script-stage failure comes back as a full `DeployResp`, while a pre-check
failure is only `{error}`. The handler inflates the latter into a complete object
with zeroed numeric fields, because the template calls `uploadSecs.toFixed(1)`
and a bare `{error}` used to throw a `TypeError` that froze the page. A
pre-check failure also shows "未进入部署阶段（前置校验未通过，路由未被改动）".

Deploying the version the router already runs is allowed and is described as an
in-place reinstall — useful for validating the pipeline.

## Configuration

| Variable | Default | Role |
|---|---|---|
| `SINGBOX_CACHE` | `/var/lib/vault-edit/singbox` | admin-host package store |
| `SINGBOX_MIRRORS` | `https://gh-proxy.com/,https://ghfast.top/,` | ordered mirror prefixes; keep the trailing empty entry for direct fallback |
| `SINGBOX_GH_TOKEN` | (empty) | optional GitHub token, only raises the tag-listing rate limit |
| `ROUTER_SINGBOX` | `/opt/sing-box/sing-box` | probed and replaced binary |
| `ROUTER_CONFIG` | `/etc/sing-box/config.json` | config validated with `check -c` |
| `ROUTER_INIT` | `/etc/init.d/sing-box` | restart script |
| `ROUTER_CLASH_PORT` | `9090` | port the health gate requires to be listening |
| `ROUTER_HOSTS` | — | host whitelist that `pickRouter` and the credential endpoints enforce |

All of these are documented for operators in `docs/deploy.md` and
`docs/runbook.md` §4.8, and the container-side defaults live in `.env.example`.
Deployment of the service itself is covered in
[Deployment](../operations/deployment.md); SSH transport behaviour (dial-only
retries, no command retries, IPv4-first dialing) in
[SSH Access & Terminal](../concepts/ssh-access-and-terminal.md).

## Focused tests and gaps

`service/vps_version_test.go` covers the helpers this pipeline shares with VPS
upgrades: `parseSingboxVersion` (ANSI stripping, `v` prefix, `none`, truncated
output), and `selectLatestRelease` / `shouldAutoUpdate` (numeric comparison
`1.14.10 > 1.14.9`, no auto-downgrade, non-standard version rejection).
`service/equivalence_test.go` asserts the shared health snippet still encodes
both the new-pid and :9090 conditions. There is no dedicated Go test for
`versionRe` validation, cache scanning, mirror fallback or the deploy script's
marker ordering — those paths are guarded only by code comments and operator
runbook entries, so changes to `deployScript` or the marker-priority switch in
`handleVersionDeploy` deserve manual verification.

## Related pages

- [Remote VPS](../concepts/remote-vps.md) — the other consumer of the same 99
  version cache, with its own probe/upgrade/rollback scripts and auto-update scheduler.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the
  new-pid-and-port health gate, backup naming conventions and the manual rollback table.
- [Router Config Apply Flow](router-config-apply.md) — the sibling SSH
  orchestration idiom and the `healthSnippet` it shares with this pipeline.
- [SSH Access & Terminal](../concepts/ssh-access-and-terminal.md) — transport
  retry rules and credential storage.
- [Deployment](../operations/deployment.md) — shipping the service and console
  that host this feature.
- [Console Frontend](../architecture/console-frontend.md) — how panes and the
  `X-Vault-Key` header plumbing are structured.
