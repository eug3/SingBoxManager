---
type: workflow
title: Sing-box Version Cache & Router Upgrade/Rollback
description: How the admin host maintains a whitelisted sing-box release library, downloads packages through mirrors with SHA-256 metadata, probes routers, and deploys or rolls back binaries over SSH with compressed backups, plus how the same cache feeds VPS upgrades and the auto-update scheduler.
tags: [sing-box, version-cache, router-deploy, rollback, musl, glibc, ssh, mirrors, upgrade]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-2643ea749617b574f9a3d376
    resource: repo://scripts/install_openwrt_singbox.sh
  - id: openwiki-source-c2b29810af8a1432d6d83975
    resource: repo://scripts/mock_clash.mjs
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-487066ba6f696ae45a95326c
    resource: repo://service/version_cache.go
  - id: openwiki-source-2a6b128a7f3a4b9fc052cecb
    resource: repo://service/version.go
  - id: openwiki-source-5996dc596487d72d8a9a695c
    resource: repo://service/vps_http.go
  - id: openwiki-source-0c2a1e1c68a2b53187313da2
    resource: repo://service/vps_version_test.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-1b580fedcc60310a580e1c65
    resource: repo://web/console/src/app/version-pane.ts
  - id: openwiki-source-ddf13b93f7fa3efda6deee97
    resource: repo://web/console/src/app/version.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Sing-box Version Cache & Router Upgrade/Rollback

The admin host (`99`) is the only place that downloads sing-box release
archives. The console's version manager probes each managed router, lists
upstream releases, downloads a selected `version + arch + variant` into the
admin-host cache, and pushes a cached binary to a router over SSH. The router
needs no agent: the deploy script is uploaded to `/tmp` and run with `sh`.
The same cache and release catalog are reused by the remote-VPS upgrade and
auto-update paths (see [Remote VPS Management](../concepts/remote-vps.md)),
and fresh routers are bootstrapped separately by
`scripts/install_openwrt_singbox.sh`.

The Go implementation lives in `service/version.go` (router probe, HTTP
handlers, deploy script) and `service/version_cache.go` (release catalog,
cache scanning, mirror download, tar validation). The console side is
`web/console/src/app/version-pane.ts` and `version.service.ts`. Routes are
registered in `service/main.go`; the admin-host cache directory is part of the
state documented in [Deployment & Release Units](../operations/deployment.md).

```mermaid
flowchart TD
    UI["version-pane.ts console"] --> API["/router/versions handlers (version.go)"]
    API --> RELEASES["fetchReleases: GitHub tags API, 10 min memory cache"]
    API --> CACHE["ensureVersionCachedProgress (version_cache.go)"]
    CACHE --> LOCK["per version/arch/variant mutex"]
    LOCK --> STAGE["staging .part file"]
    STAGE --> MIRRORS["SINGBOX_MIRRORS prefixes, then direct"]
    MIRRORS --> VALIDATE["validate gzip/tar and sing-box binary, >= 1 MB"]
    VALIDATE --> META["record sha256, source, time in meta.json"]
    META --> DEST["atomic rename into cache/version/asset.tar.gz"]
    API --> PROBE["probeRouterVersion over SSH"]
    API --> DEPLOY["handleVersionDeploy"]
    DEPLOY --> CACHE
    DEPLOY --> SSH["stream upload to bin.new, run deploy script"]
```

*The version library is the single download point; routers and VPSes consume
cached archives.*

## Cache layout, configuration, and whitelists

The cache root is `versionCacheDir()`: `SINGBOX_CACHE`, default
`/var/lib/vault-edit/singbox`. Each package is stored as:

```
<cache>/<version>/sing-box-<version>-linux-<arch>[-<variant>].tar.gz
<cache>/<version>/<arch>[-<variant>].meta.json
```

`meta.json` holds `sha256`, `source` (the mirror prefix that served it, or
`直连` for direct), size, and timestamp. `scanVersionCache` walks the root,
skips directories whose names fail the version regex, parses the architecture
and optional `musl`/`glibc` variant from the tarball name, ignores unknown
architectures, and returns entries sorted by numeric version descending, then
arch and variant. The cache list is included in `GET /router/versions`, along
with `cacheDir`, the free/total space of the cache filesystem (`diskFree` walks
up to an existing parent when the directory does not exist yet), and the
configured mirror list.

Three whitelists gate every path that builds URLs, scans the cache, or accepts
request fields:

- `versionRe` — official version shapes only: `1.15.0`, `1.15.0-alpha.15`,
  `1.15.0-beta.1`, `1.15.0-rc.1`. It prevents path traversal and arbitrary URL
  construction.
- `versionArches` — the Linux architectures published by the official
  sing-box releases: `amd64`, `arm64`, `armv7`, `386`, `armv6`, `mipsle`,
  `mips`, `mips64le`, `riscv64`.
- `versionVariants` — `""` (default package), `musl`, and `glibc`.
  `versionAssetName` adds a `-musl` or `-glibc` suffix only for non-default
  variants; `versionDownloadURL` points at
  `https://github.com/SagerNet/sing-box/releases/download/v<version>/<asset>`.

Mirror prefixes come from `SINGBOX_MIRRORS` (comma-separated, default
`https://gh-proxy.com/,https://ghfast.top/,`). An empty prefix is kept and
means direct GitHub download, so the trailing empty entry is the direct
fallback. `SINGBOX_GH_TOKEN` optionally authenticates the GitHub tag-list
request to raise its rate limit.

### Download and validation pipeline

`ensureVersionCachedProgress` (and its no-progress wrapper
`ensureVersionCached`) is the only function that writes cache archives:

1. It normalizes the `v` prefix, then validates version, architecture, and
   variant against the three whitelists.
2. It takes a per-`version|arch|variant` mutex (`downloadLocks`) so concurrent
   requests for the same package cannot overwrite one another's staging file.
3. A cache hit is an existing archive larger than 1 MB when `force` is false.
   It reads `meta.json` when present and returns `cached=true`.
4. Otherwise it creates `<dest>.<nano>.part` and tries each mirror prefix in
   order. `fetchToFileProgress` requires HTTP 200 and rejects bodies under
   1 MB (a release archive is tens of MB; a small body is usually an error
   page or an interception). Failures remove the staging file and try the next
   prefix; the last error is returned as `下载失败（已试过所有镜像）`.
5. Before moving anything into place, `tarGzBinarySha` reads the same bytes
   through a SHA-256 hasher and a gzip/tar reader, requiring a regular file
   named `sing-box` inside the archive. It returns the SHA-256 of the whole
   compressed tarball. The digest is recorded in `meta.json`; the code does not
   compare it to an upstream checksum because the release catalog is built from
   the tags endpoint rather than release-asset metadata.
6. Only after validation does it atomically rename the staging file to the
   final cache path and write `meta.json` (0600).

`POST /router/versions/remove` takes the same per-key lock, deletes the tarball
and its `meta.json`, removes the version directory when empty, and returns 404
when nothing was cached.

### Release catalog

`fetchReleases(force)` fetches
`https://api.github.com/repos/SagerNet/sing-box/tags?per_page=100` rather than
the much larger releases endpoint, because the download URL is derived from the
tag alone. The response is cached in memory for `releaseTTL` (10 minutes);
`?refresh=1` forces a network refresh. Tags are normalized by stripping `v`,
filtered through `versionRe`, marked `prerelease` when they contain a hyphen,
and annotated with `versionNote` (`alpha`, `beta`, `rc`, or `stable`).
`compareVersion` compares the numeric major/minor/patch parts first and then
ranks stages `stable > rc > beta > alpha`, with the pre-release number as the
final tie-breaker. On network/API/decode failure, the last successful list is
returned with a `warning` instead of failing the page. `peekReleases` exposes
the in-memory list without any network call for fast read-only callers such as
`/vps/list`.

## Router probe and push deployment

### Probing a router

`probeRouterVersion` runs one read-only SSH command per router, separated by
`M1`…`M8` markers so output lines cannot bleed into each other. It collects:

- `uname -m`, normalized by `unameArch` (`x86_64` → `amd64`, `aarch64` →
  `arm64`, `armv7l` → `armv7`, and the other official architectures);
- the first line of `<routerBin()> version`, from which the last field is
  taken as the version string;
- the binary size and free space on its filesystem, converted to MB;
- whether `<bin>.prev.gz` exists;
- whether `/lib/ld-musl-*.so.1` or `/lib/ld-linux*.so.*` loader files exist.

The libc field is `musl` when a musl loader is found, `glibc` when a glibc
loader is found, and empty when neither is detected. A missing/unreadable
version is reported in `Error` instead of being treated as a version. Router
binary, config, and init paths default to `/opt/sing-box/sing-box`,
`/etc/sing-box/config.json`, and `/etc/init.d/sing-box` and can be overridden
with `ROUTER_SINGBOX`, `ROUTER_CONFIG`, and `ROUTER_INIT` (`router_ssh.go`).
`GET /router/versions` probes all configured routers concurrently and returns
one `routerVersionInfo` per host, sorted by host, plus the cache listing and
mirror list.

### Deploy preflight

`POST /router/versions/deploy` accepts `host`, `version`, `arch`, and
`variant`. Before touching the router it:

1. trims a leading `v` from the version and validates it with `versionRe`;
2. authenticates against the target host with `requireRouter` (the key must be
   `VAULT_KEY` or accepted by that router's clash API; see
   [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) for the
   general `/router/*` rule);
3. validates the variant against `versionVariants`;
4. requires the cached tarball to exist and be at least 1 MB, otherwise 400
   with a message to download it into the version library first;
5. probes the router and refuses an architecture mismatch;
6. refuses a libc/variant mismatch in both directions: a `musl` router must use
   the `musl` package, and a `glibc` router must not use a `musl` package;
7. extracts the binary from the cached tarball to a local temp file and
   computes the required space as
   `binary size + 40% (gzip backup) + 8 MB`; if the probed `FreeMB` is below
   that, it answers 507 without uploading;
8. streams the extracted binary to `<bin>.new` over SSH (mode `022`), then
   reads back `ls -l <bin>.new` and requires the byte count to equal the local
   size (SSH uploads have silently truncated before);
9. uploads the deploy script to `/tmp/vault-deploy-<nano>.sh` and runs it with
   `sh`, with a 240 s timeout.

Any failure before the script runs removes the remote `.new` file so a large
binary is not left on a tight router overlay. `handleVersionList` /
`available` / `download` / `remove` use `routerAuth` with an empty host, which
accepts `VAULT_KEY` or any configured router's clash secret.

### Deploy script: backup, replace, restart, health, rollback

`deployScript(version)` runs the following sequence on the router. Exit codes
are part of the contract: 31 missing new file, 32 chmod failure, 33 new binary
cannot run, 34 version mismatch, 35 backup failure, 36 replace failure, 37
`sing-box check` failure (old binary untouched), 38 restart unhealthy (rollback
attempted), 39 rollback restore failure.

1. Verify `<bin>.new` exists and `chmod 755`.
2. Run `<bin>.new version` and require the requested version string in its
   output. This is also where an architecture/libc mismatch that slipped past
   preflight would show up.
3. Run `<bin>.new check -c <config>` **before replacing the old binary**. A
   failed check removes the new file and leaves the router exactly as it was.
4. Compress the old binary to `<bin>.prev.gz` via `gzip -c ... > .prev.gz.tmp`
   then `mv`, so a failed backup cannot destroy the previous good backup.
5. Atomically `mv` `<bin>.new` over `<bin>` and `chmod 755`. Rename does not
   affect the already-running process.
6. Restart `/etc/init.d/sing-box` and run the shared `healthSnippet` health
   gate: a new `sing-box run` PID **and** port `:9090` listening, polled for up
   to 60 s. The PID condition prevents a lingering socket from the old process
   from faking health; the port condition prevents a new process that has not
   opened clash_api from passing.
7. If healthy, print `DEPLOYED` and exit 0. Otherwise print
   `UNHEALTHY_ROLLBACK`, decompress `.prev.gz` to `<bin>.rb`, `chmod 755`, move
   it over the binary, restart, and health-check again. It reports
   `ROLLBACK_OK` (exit 38), `ROLLBACK_FAILED` (exit 38), or
   `ROLLBACK_RESTORE_FAILED` (exit 39) if the restore itself failed.

```mermaid
sequenceDiagram
    participant C as Console
    participant S as version.go
    participant R as Router
    C->>S: POST /router/versions/deploy host version arch variant
    S->>S: validate whitelists and cached tarball
    S->>R: probeRouterVersion over SSH
    R-->>S: arch, libc, version, free space, backup flag
    S->>S: reject arch or libc mismatch and insufficient disk
    S->>R: stream binary to bin.new and verify byte count
    S->>R: upload deploy script to /tmp and run sh
    R->>R: verify version, check config with new binary
    R->>R: gzip backup old binary to .prev.gz
    R->>R: atomic mv bin.new to bin, restart init
    R->>R: health requires new PID and :9090 listening
    alt healthy
        R-->>S: DEPLOYED
    else unhealthy
        R->>R: restore .prev.gz and restart
        R-->>S: ROLLBACK_OK or ROLLBACK_FAILED or ROLLBACK_RESTORE_FAILED
    end
    S->>R: probeRouterVersion after deployment
    S-->>C: before, after, backup, freeMB, log, error
```

*The deploy script verifies config compatibility before replacing the binary
and rolls back to the compressed backup when the restart is unhealthy.*

The handler classifies output markers in most-dangerous-first order:
`ROLLBACK_RESTORE_FAILED` (500, unhealthy new binary may be on disk),
`ROLLBACK_FAILED` (500), `ROLLBACK_OK` (502 with `rolledBack` in the response),
then script failures (`VERSION_MISMATCH`, `VERIFY_FAILED`,
`CONFIG_CHECK_FAILED`, `BACKUP_FAILED`, `CHMOD_FAILED`, `INSTALL_FAILED`,
`MISSING_NEW`, or a non-zero script exit → 502), then a missing `DEPLOYED`
marker (502), and finally success (200). The response carries `before` and
`after` versions, `backup`, `freeMB`, `sizeMB`, `uploadSecs`, total `secs`,
and the truncated script log. The server deliberately has no `WriteTimeout`
because this synchronous request can run for minutes; see
[Health Checks & Rollback](../operations/health-checks-and-rollback.md) for
the backup naming and manual recovery procedures.

## The musl vs glibc variant trap

Upstream publishes three Linux package variants, and choosing the wrong one
produces a package that downloads and unpacks but cannot execute:

- the **default** package (`variant=""`) is glibc-linked, ships `libcronet.so`,
  and requires `/lib/ld-linux-*.so.1`;
- the **`musl`** package is static and is the one OpenWrt and GL.iNet routers
  need;
- the **`glibc`** variant is for desktop/glibc systems; the cache selection
  code treats it as a fallback behind the default package for glibc hosts.

On an OpenWrt/GL.iNet router the default glibc package fails with a
"not found" loader error, not with a version mismatch. The system therefore
enforces the probed variant on both sides:

- `probeRouterVersion` infers `libc` from the router's loader files.
- In the console, `recommendedVariant(arch)` returns `musl` if any router of
  that architecture reports `musl`, otherwise `glibc` if any reports `glibc`,
  otherwise the default package. The release-list download buttons are built
  from `targets()`, which deduplicates by architecture and uses that
  recommended variant.
- `variantFor(router)` prefers the router's own probed `libc`
  (`musl`/`glibc`), falling back to `recommendedVariant(arch)`. The deploy
  dialog lists only `deployCandidates(router)`, which filters the cache by the
  router's architecture **and** that variant, and `doDeploy` sends
  `variantFor(router)` to the backend.
- The backend re-probes the router and refuses a mismatch before uploading:
  a `musl` router with a non-`musl` variant gets 400, and a `glibc` router with
  a `musl` variant gets 400. If probing cannot determine libc (`libc=""`), the
  backend does not reject on variant, so the console recommendation is the
  only guard in that case.

The deploy dialog also explains the disk cost as `binMB + 40%` and warns when
no cached package exists for the router's `arch-libc` combination. Never force
a glibc/default package onto a musl router.

## Console page and service

`web/console/src/app/version-pane.ts` renders two columns: managed routers on
the left (arch/libc, current version, binary size, free space, `.prev.gz`
presence, probe error, deploy button) and the version library on the right
(cached packages with size/source/sha prefix/delete, upstream release rows with
per-target download buttons, search, and a "only cached" filter). It also
shows the last deploy result and a rolling operation log.

`VersionService` (`version.service.ts`) wraps the five `/router/versions`
endpoints and sends the shared `X-Vault-Key` header built by
`BackendsService.vaultHeaders`. Its `DeployResp` type matches the success /
script-failure response; a preflight failure returns only `{error}`, so
`doDeploy` catches that shape and normalizes it into a complete `DeployResp`
with zeroed numeric fields before rendering. This avoids the previous
template crash on `uploadSecs.toFixed` when the server rejected a request
before deployment started.

| Endpoint | Role |
|---|---|
| `GET /router/versions` | probes all routers, returns `cacheDir`, cache disk space, cached packages, routers, mirrors |
| `GET /router/versions/available?refresh=1` | upstream release tags, cached key set, warning; `refresh=1` bypasses the 10-minute cache |
| `POST /router/versions/download` | `version`, `arch`, `variant`, `force`; returns cache hit or download result with size, sha256, source, secs |
| `POST /router/versions/deploy` | `host`, `version`, `arch`, `variant`; preflight + SSH deploy + result/log |
| `POST /router/versions/remove` | `version`, `arch`, `variant`; deletes the cached tarball and metadata |

## Bootstrapping a router with the install script

`scripts/install_openwrt_singbox.sh` is the independent first-install path
from a developer machine; it does not use the admin-host cache. It connects to
an OpenWrt/GL.iNet router over SSH (password via `sshpass` or a key), checks
for at least 60 MB free on `/opt`, maps `uname -m` to `amd64`/`arm64`/`armv7`,
and downloads the **musl** tarball for `SINGBOX_VERSION` (default `1.14.4`;
the script notes that prerelease lines require the full tag such as
`1.15.0-alpha.13`) directly from GitHub or through an optional `GH_PROXY`
prefix. A local `.temp` tarball is reused across runs and a corrupt archive is
removed and retried.

The script then installs the same layout the service's `/router/*` defaults
expect:

- binary: `/opt/sing-box/sing-box` (an existing binary is copied to
  `sing-box.bak-<ts>`, not `.prev.gz`);
- procd init script: `/etc/init.d/sing-box`, enabled with
  `respawn` and `reload_service = stop + start`;
- config: `/etc/sing-box/config.json` — an existing config is never
  overwritten; a supplied `CONFIG_JSON` or the built-in minimal template is
  staged as `config.json.new` when a config already exists, otherwise installed
  with mode 0600.

It optionally installs `kmod-tun` (warning only on failure), starts the
service, and self-checks process liveness, binary version, `sing-box check`,
port 9090 listening, and the `/etc/rc.d/S99sing-box` autostart link. The
script's header explicitly warns that this is an initial bootstrap; later
upgrades should go through the console version manager (or re-run the script
with a new `SINGBOX_VERSION`, which still leaves the config untouched).

## Shared cache: VPS upgrades and auto-update

The admin-host cache is the single package source for VPS version management
as well. `ensureVpsPackageProgress` (in `service/vps_version.go`) requests the
`musl` variant for a musl VPS, and for glibc VPSes first looks for a cached
default/`glibc` package via `pickCachedBinary`, then falls back to
`ensureVersionCachedProgress` with the default variant. `performVpsUpgrade`
extracts the cached tarball through `versionCachePath` and uses the same
`extractBinaryFromTarGz` helper. The VPS deploy path likewise selects cached
packages by arch/libc via `pickCachedBinary`.

The release catalog is shared too: `fetchReleases`, `selectLatestRelease`, and
`shouldAutoUpdate` drive the background VPS auto-update sweep, which only
upgrades to a higher version in the configured `prerelease`/`stable` channel
and never auto-downgrades. VPS-specific layout probing, upgrade/rollback
scripts, progress tracking, per-host policies, and scheduler configuration are
documented in [Remote VPS Management](../concepts/remote-vps.md); this page
owns the cache and release-library mechanics they consume.

## Operational failure modes

| Symptom | Cause and handling |
|---|---|
| Deploy rejected with "包变体不匹配" | Router is musl and a default/glibc package was selected (or vice versa). Download and select the probed variant; the console normally filters the list to the correct one. |
| Deploy rejected with "架构不匹配" | Cached package architecture differs from the probed `uname -m`. Download the router's architecture. |
| Download fails after all mirrors | All `SINGBOX_MIRRORS` prefixes and the direct fallback failed, or returned a body under 1 MB / not a valid sing-box tarball. Check network reachability and the trailing empty mirror entry. |
| GitHub tag list warning / rate limit | `fetchReleases` returns the last cached list with a warning; set `SINGBOX_GH_TOKEN` or retry later. |
| 507 insufficient disk | Router free space is below `binary size + 40% + 8 MB`. Free space on the binary's partition or use a smaller variant. |
| Upload failed / byte-count mismatch | The SSH upload was truncated or failed; the remote `.new` file is removed and the router is untouched. Retry the deploy. |
| `CONFIG_CHECK_FAILED` | The new binary rejected the existing config with `sing-box check`; the script exits 37 before replacing the old binary. Fix the config or choose a compatible version. |
| `ROLLBACK_OK` with 502 | The new binary restarted unhealthy and the script restored `.prev.gz` and restarted successfully. The router is back on the old version; the response log records why the health gate failed. |
| `ROLLBACK_RESTORE_FAILED` with 500 | The restore of `.prev.gz` itself failed, so the unhealthy new binary may still be on disk. Log in to the router and recover manually; see [Health Checks & Rollback](../operations/health-checks-and-rollback.md). |

## Focused tests

`service/vps_version_test.go` covers the shared version policy and VPS-side
mechanics: layout validation, `parseSingboxVersion`,
`selectLatestRelease`/`shouldAutoUpdate` (including no auto-downgrade),
probe-script construction and parsing, upgrade/rollback script markers, failure
reason mapping, schema migration, endpoint authentication, and the progress
tracker. The console's mock backend (`scripts/mock_clash.mjs`) includes
`/router/versions*` responses and a `MOCK_DEPLOY_FAIL=1` branch that returns
the preflight-only `{error}` shape to guard the version pane's error
normalization. The router cache/download/deploy paths are otherwise exercised
against real routers rather than a dedicated Go unit suite; see
[Testing & Verification](../testing/verification.md).

## Related pages

- [Remote VPS Management](../concepts/remote-vps.md) — VPS upgrade/rollback scripts, progress, auto-update scheduler, and layout overrides.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — `.prev.gz` backup conventions and manual recovery for router and VPS binaries.
- [Deployment & Release Units](../operations/deployment.md) — admin-host cache state, env vars, and the install script's router onboarding role.
- [Go Service Module Map](../architecture/service-modules.md) — route table and `version.go`/`version_cache.go` ownership.
- [Router Config Apply Flow](router-config-apply.md) — the sibling SSH orchestration used for config changes.
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — `/router/*` key rules and console headers.
