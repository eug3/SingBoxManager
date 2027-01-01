---
type: concept
title: sing-box Version Management
description: The sing-box version lifecycle across both fleets — the admin-host release cache with mirror download and checksum validation, router version probe and push deploy, VPS probe/upgrade/rollback with live byte progress and history, and the background auto-update scheduler with per-host policy and channels.
tags: [version-management, sing-box, ssh, rollback, auto-update, release-cache]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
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
  - id: openwiki-source-f9c689f1ce5599d0617ef3d1
    resource: repo://service/vps_progress.go
  - id: openwiki-source-0c2a1e1c68a2b53187313da2
    resource: repo://service/vps_version_test.go
  - id: openwiki-source-a058c1e3ae9942246e8a638c
    resource: repo://service/vps_version.go
  - id: openwiki-source-1b580fedcc60310a580e1c65
    resource: repo://web/console/src/app/version-pane.ts
  - id: openwiki-source-1048b6f408032302ce106ed3
    resource: repo://web/console/src/app/vps-pane.ts
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# sing-box Version Management

sing-box is the binary both managed fleets run (routers running
OpenWrt/GL.iNet init scripts, VPS machines running a systemd unit), and
neither fleet is driven through a package manager — the admin host
replaces the binary in place. So the admin host (99) owns the whole
lifecycle: it downloads official release tarballs into a local cache,
then pushes a chosen binary over SSH and orchestrates check → backup →
replace → restart → health → rollback on the target.

The surface spans two file pairs plus their progress tracker:

- `service/version_cache.go` — release listing, cache scan, mirror
  download, tarball validation, arch/libc variant model (shared by
  both fleets);
- `service/version.go` — router fleet: `probeRouterVersion`,
  `deployScript`, `/router/versions/*` handlers;
- `service/vps_version.go` — VPS fleet: layout resolution, probe
  script, upgrade/rollback scripts, `performVpsUpgrade`,
  `performVpsRollback`, `vpsAutoUpdateLoop`, `/vps/version/*` and
  `/vps/autoupdate/*` handlers;
- `service/vps_progress.go` — in-memory progress store and
  `GET /vps/version/progress`.

```mermaid
flowchart TD
    GH["GitHub release tags and tarballs"] -->|"mirror prefixes then direct"| CACHE["admin host cache SINGBOX_CACHE"]
    CACHE -->|"arch and libc match"| RD["router deploy to bin.new"]
    CACHE -->|"ensureVpsPackage"| VD["VPS upgrade to bin.new"]
    RD -->|"script keeps a .prev.gz backup"| RT["router sing-box and init script"]
    VD -->|"script keeps a .prev.gz backup"| VS["VPS sing-box and systemd unit"]
    VD -->|"STAGE lines plus real bytes"| PR["/vps/version/progress snapshot"]
    RD -->|"response markers and log"| BR["console version pane"]
    PR --> BR
```

*One cache, two push pipelines: the same validated tarball feeds the
router deploy path and the VPS upgrade path, and both reuse the SSH
backup→check→replace→health→rollback pattern of the router config
apply flow.*

## The admin-host release cache

`SINGBOX_CACHE` (default `/var/lib/vault-edit/singbox`) is the only
distribution point. Nothing is installed on a target ahead of time,
and no target ever reaches GitHub: the admin host downloads, verifies
and caches, then uploads the extracted binary. The cache is also
consumed by the VPS masque one-click deploy (`pickCachedBinary` in
`vps_http.go`, see [Remote VPS Management](remote-vps.md)).

### Release listing

`fetchReleases(force)` reads `https://api.github.com/repos/SagerNet/sing-box/tags?per_page=100`
— deliberately `/tags` (≈20 KB) rather than `/releases` (≈670 KB, slow
and truncated) because the download URL is fully determined by the
version string and needs no asset metadata. Results are held in
memory for `releaseTTL` = 10 minutes; `SINGBOX_GH_TOKEN` is attached
as a bearer token when set (anonymous quota is 60/hour). A failed
fetch never blanks the list: it returns the last good slice plus a
warning string, and the console renders the warning above the list.

Two derived helpers matter elsewhere:

- `peekReleases()` reads the same cache without ever touching the
  network — used by `GET /vps/list` and `peekLatestVersions()` so the
  ledger page echoes the latest prerelease/stable versions instantly;
- `compareVersion` sorts numerically per component (1.9.0 before
  1.10.0) and ranks a same-number prerelease as alpha < beta < rc <
  stable. `splitVersion` / `stageRank` are the primitives; the same
  ordering drives cache listing, channel selection and the
  "is this an upgrade?" test.

### Cache layout and scanning

Files live at `<SINGBOX_CACHE>/<version>/sing-box-<version>-linux-<arch>[-<variant>].tar.gz`,
plus a sidecar `<arch>[-<variant>].meta.json` holding `sha256`,
`source` (the mirror prefix that served it) and download time.
`scanVersionCache()` walks that tree, accepts only directories whose
name matches `versionRe`, parses the arch and optional variant out of
the file name, skips anything outside `versionArches`, and returns
entries newest-version-first. A missing or malformed meta file is
tolerated — the entry still lists, only the checksum/source are empty.

### Download pipeline

`ensureVersionCachedProgress(version, arch, variant, force, onProgress)`
is the single entry point (used by `POST /router/versions/download`
and by `ensureVpsPackageProgress`):

1. Re-validate version, arch and variant against the whitelists.
2. Take the per-`version|arch|variant` mutex from `lockFor` (the same
   `downloadLocks` map `handleVersionRemove` uses) so two concurrent
   requests cannot share one staging file.
3. If the destination already exists with size > 1 MB and `force` is
   false, return it as a cache hit.
4. Otherwise download to a `.part` staging path; **nothing touches the
   final path before validation succeeds**. `downloadToProgress` walks
   `versionMirrors()` in order, concatenating each prefix onto the
   GitHub URL; an empty last entry means "direct" (`prefixLabel`
   renders it as such). Any non-200, error, or body under 1 MB is
   deleted and the next mirror is tried.
5. `tarGzBinarySha` reads the file once through a `TeeReader`,
   computing the archive SHA-256 while scanning the tar stream, and
   rejects the archive unless it contains a regular file whose base
   name ends in `sing-box`.
6. `os.Rename(staging, dest)`, then write the meta sidecar (0600).

Progress callbacks report `phase` (`downloading`, `verifying`), the
serving mirror, real byte counts and a throughput figure from
`progressReader` — the same reader the VPS upgrade path uses.

### Safety invariants

The request body of `POST /router/versions/download` is untrusted, and
the version string ends up in both a URL and a filesystem path. Three
whitelists close that off:

| Whitelist | Value | Effect |
|---|---|---|
| `versionRe` | `^[0-9]+\.[0-9]+\.[0-9]+(-(alpha\|beta\|rc)\.[0-9]+)?$` | Only official version shapes; a leading `v` is stripped first. No `..`, no `/`, no shell or URL metacharacters can pass, so `versionCachePath` cannot escape the cache root and the download URL cannot be redirected elsewhere. |
| `versionArches` | `amd64 arm64 armv7 armv6 386 mipsle mips mips64le riscv64` | Only architectures sing-box publishes for Linux; `unameArch` normalises `uname -m` into this set. |
| `versionVariants` | `""`, `musl`, `glibc` | Only the three official Linux packaging variants. |

Consequences encoded throughout the code: the download URL is always
`https://github.com/SagerNet/sing-box/releases/download/v<version>/<asset>`
built from a validated version — there is no "download this URL"
parameter anywhere; mirror prefixes come from operator-controlled
`SINGBOX_MIRRORS` only; and `handleVersionRemove` re-runs the same
three checks before joining paths, so a delete request cannot be aimed
outside the cache. `scanVersionCache` applies `versionRe` again when
reading the directory back.

### Variant selection: musl vs glibc

Official Linux packages come in three variants and picking the wrong
one yields a package that downloads fine and then fails to execute:

- `""` (default) — glibc dynamic, ships `libcronet.so`, needs
  `/lib/ld-linux-*.so.1`;
- `musl` — statically linked (≈83 MB), the only one that runs on
  OpenWrt / GL.iNet;
- `glibc` — the explicit desktop-glibc package.

Selection is always driven by what the target reports, never by user
guesswork:

- **Router probe** (`probeRouterVersion`) counts `/lib/ld-musl-*.so.1`
  and `/lib/ld-linux*.so.*` in the same SSH command and reports
  `libc = musl | glibc | ""`. **Deploy enforces it**: a `musl` router
  rejects any non-musl variant, and a `glibc` router rejects the musl
  variant. The console additionally computes
  `recommendedVariant(arch)` — if any router of that arch is musl, the
  musl package is the one offered for download.
- **VPS** (`ensureVpsPackageProgress`): a `musl` host always gets the
  `musl` variant. Otherwise, if the cache already holds an explicit
  `glibc` package for the exact requested version it is reused,
  else the default package is downloaded. `pickCachedBinary` mirrors
  that preference for the masque deploy path.

## Router fleet (`/router/versions/*`)

### Probe

`probeRouterVersion` runs one SSH command that echoes `M1`..`M8`
markers between `uname -m`, `<bin> version`, `ls -l <bin>` size,
`df -k` free space, the presence of `<bin>.prev.gz`, and the two libc
loader probes, then parses each marker's following line. Paths come
from `routerBin()` / `routerConfigPath()` / `routerInit()`
(`ROUTER_SINGBOX` / `ROUTER_CONFIG` / `ROUTER_INIT`, defaulting to the
OpenWrt layout `/opt/sing-box/sing-box`, `/etc/sing-box/config.json`,
`/etc/init.d/sing-box`). A missing version line is reported as an
error on that router rather than failing the whole list.

`GET /router/versions` probes every configured router concurrently
(one goroutine per host, 25 s SSH timeout each) and returns
`routers[]` alongside `local` (the cache scan), `cacheDir`, `disk`
(free/total MB of the cache partition) and `mirrors`. It is the only
place the console learns each router's arch, libc, version, free disk
and backup state.

`GET /router/versions/available?refresh=1` returns the release list,
a `cached` map of already-downloaded `version|arch` keys, and any
listing warning.

### Cache operations

`POST /router/versions/download` (`version`, `arch`, `variant`,
`force`) wraps `ensureVersionCached` and reports either
`{cached:true}` or size/sha256/source/seconds.
`POST /router/versions/remove` deletes the tarball and its meta file
and prunes the now-empty version directory. Neither needs a `host`:
`routerAuth(w, r, "")` accepts the `VAULT_KEY` or any configured
router's clash key.

### Deploy preflight

`POST /router/versions/deploy` (`host`, `version`, `arch`, `variant`)
runs `requireRouter` (host resolution + key check) and then a chain of
refusals, each of which leaves the router completely untouched:

1. `versionRe` and `versionVariants` — 400 on anything else.
2. The cached archive must exist and be ≥ 1 MB, otherwise 400 telling
   the operator to download it first.
3. A fresh probe of the router; probe failure is 502.
4. `info.Arch == req.Arch` — 400 on mismatch, so an amd64 package can
   never be pushed to an arm64 router.
5. The libc cross-check described above — 400.
6. **Disk budget**: the binary is extracted locally to measure its
   size, then the router must have at least
   `size + 40% (gzip backup) + 8 MB` free, else 507.

### Deploy script and outcome classification

The extracted binary is streamed to `<bin>.new` on the same partition
(`sshUploadFile`, umask 022, 15 min timeout) and then **read back**:
`ls -l` is parsed by `uploadBytesMatch` and the remote size must equal
the local size — an SSH upload has silently truncated before, so the
exit code alone is not trusted. The script is written to
`/tmp/vault-deploy-<ns>.sh` under umask 077 rather than piped through
`sh -s` (so a failure can be `cat`-ed for diagnosis, and so a large
binary upload cannot interleave with script stdin on dropbear), then
executed with `sh`, and removed when `SCRIPT_RC=0`.

This is the same orchestration pattern as the router config apply flow
(see [Router Config Apply Flow](../workflows/router-config-apply.md)):
one SSH round trip, an inline script, a compressed backup of the old
file, an atomic `mv`, a restart, a health gate, and an automatic
rollback. The version-specific ordering is:

1. `<bin>.new` present and `chmod 755` (exit 31/32);
2. `"$NEW" version` runs and its output contains the target version —
   this is where a wrong arch or libc shows up (exit 33/34);
3. **`"$NEW" check -c "$CFG"` runs before anything is replaced** — a
   failing config check aborts with exit 37 and the old binary is
   never touched, so "check failed" needs no rollback;
4. `gzip -c "$BIN" > "$PREV.tmp" && mv "$PREV.tmp" "$PREV"` — the
   two-step write means a failure mid-compression cannot destroy the
   previous good backup (exit 35);
5. `mv "$NEW" "$BIN"` (rename does not disturb the running process;
   `cat >` would hit `Text file busy`), then `chmod 755` (exit 36);
6. `$INIT restart`, then `health "$OLD"` from `healthSnippet()` — the
   health gate requires **both** a new `sing-box run` pid **and** the
   clash port (`ROUTER_CLASH_PORT`, default 9090) listening, polled
   for up to 60 s;
7. healthy → `DEPLOYED` + `downtime_s=`; unhealthy →
   `UNHEALTHY_ROLLBACK`, restore from `.prev.gz`, restart, and report
   `ROLLBACK_OK` (exit 38) or `ROLLBACK_FAILED`.

`handleVersionDeploy` classifies the script output by marker, **most
dangerous state first**, because the markers can contain one another:

| Marker | HTTP | Meaning |
|---|---|---|
| `ROLLBACK_RESTORE_FAILED` | 500 | Deploy failed and restoring the old binary failed too — the disk now holds an unhealthy new binary; log in manually |
| `ROLLBACK_OK` | 502 | New binary unhealthy, old binary restored and running (`rolledBack` implied by the message) |
| `ROLLBACK_FAILED` | 500 | Rollback ran but the service is still unhealthy |
| `VERSION_MISMATCH`, `VERIFY_FAILED`, `CONFIG_CHECK_FAILED`, `BACKUP_FAILED`, `CHMOD_FAILED`, `INSTALL_FAILED`, `MISSING_NEW`, non-zero exit | 502 | Pre-replace failure; router unchanged or restored |
| no `DEPLOYED` marker | 502 | Unconfirmed outcome |
| `DEPLOYED` | 200 | Success |

Every response carries `before`, `after` (a re-probe after the
script), `backup`, `freeMB`, `sizeMB`, `uploadSecs`, `secs` and the
truncated script `log`.

## VPS fleet (`/vps/version/*`)

The VPS side is the same idea with a systemd unit instead of an init
script, plus a per-host layout, a ledger, live progress and a
scheduler. The design note at the top of `vps_version.go` states the
policy: execution and distribution stay on 99 (no resident scripts or
cron on the VPS), auto-update is opt-in per host, and auto-update
never downgrades.

### Layout resolution

`resolveVpsLayout` fills blank ledger fields with `vpsRemoteBin`
(`/opt/sing-box-masque/sing-box`), `vpsRemoteDir + "/config.json"` and
`vpsUnitName` (`sing-box-masque`), and reports `autoDetect=true` only
when all three overrides are empty. `validateVpsLayout` gates the
overrides: paths must be absolute, contain no `..` segment and match
`^/[a-zA-Z0-9._/@+\-]+$`; unit names must match
`^[a-zA-Z0-9@_.:-]+$` after a trailing `.service` is stripped. Every
value is interpolated into the remote scripts through `shq()`.

When `autoDetect` is set, `vpsVersionProbeScript` additionally scans
`systemctl list-unit-files '*sing-box*'` plus the two known unit names,
reads each unit's `ExecStart` to recover the binary path and its
`-c` / `-C` / `--config=` / `--config-directory=` argument, and falls
back to a list of conventional install paths. A detected layout is
persisted into the ledger by `saveProbedLayout` (which also records
`arch`, `libc`, `installedVersion`, `hasBackup` and `lastCheckAt`).

### Probe

`vpsVersionProbeScript` emits `ARCH=`, `LIBC=`, `ROOT=`,
`HAS_SYSTEMD=`, `OS=`, `BIN_PATH=`, `CONFIG_PATH=`, `SERVICE_NAME=`,
`DETECTED=`, `BIN_EXISTS=`, `CONFIG_EXISTS=`, `VERSION=`,
`BIN_BYTES=`, `FREE_KB=`, `HAS_BACKUP=`, `BACKUP_VER=` (from the
`<bin>.prev.ver` sidecar), `SERVICE_ACTIVE=`, `SERVICE_SUBSTATE=`,
`SERVICE_SINCE=` and a terminating `VER_PROBE_DONE`.
`parseVpsVersionProbe` turns that into a `vpsVersionInfo` and derives
an operator-facing error when the arch is unreadable, the binary is
missing, or the version cannot be parsed. `parseSingboxVersion`
extracts the version from `sing-box version X`, a bare version line,
or a `v`-prefixed token, and treats `none` as absent.

`POST /vps/version/probe` probes one host or the whole ledger (bounded
by a 4-slot semaphore) and writes the results back through
`probeAndSyncVps`, which **skips the ledger write when the per-host
lock is held** so a probe can never clobber an in-flight upgrade. A
row with no stored SSH password is refused before any connection
attempt.

### Upgrade

`performVpsUpgrade(rec, targetVersion, trigger)` is the single path
used by manual upgrades, the scheduler sweep, and per-host reruns:

1. Validate the version string, take the per-host mutex with
   `TryLock` (409 if busy), re-read the ledger row inside the lock.
2. Start a progress record (`action=upgrade`, five steps: `probe`,
   `package`, `upload`, `apply`, `verify`) and arm a `defer` that
   force-finishes it if anything panics out.
3. Probe; refuse non-root or no-systemd hosts (400).
4. `ensureVpsPackageProgress` obtains the matching package from the
   cache, downloading it through the mirror list if needed — this is
   where the musl/glibc rule is applied and where the download byte
   progress is reported.
5. Extract the binary, apply the same disk budget
   (`size + 40% + 8 MB` → 507), upload to `<bin>.new` with
   `sshUploadFileProgress` and verify the remote byte count with
   `uploadBytesMatch`.
6. Upload the upgrade script to `/tmp/vault-vps-upgrade-<ns>.sh`
   (umask 077) and run it via `sshExecOnLine`, so every `STAGE=` line
   updates the progress record in real time.

`vpsUpgradeScript` performs the same sequence as the router deploy
script, adapted to systemd: `verify` (`$NEW version` contains the
target version) → `check` (`sing-box check -C` for a config directory
or `-c` for a file, exit 37, nothing replaced yet) → `backup`
(`gzip -c` into `.prev.gz` via `.tmp`, plus the old version line into
`.prev.ver`) → `install` (`mv -f`) → `restart` (`systemctl restart`,
whose failure is reported but never short-circuits) → `health`. The
VPS health gate (`vps_health`) is stricter than the router's: it polls
up to 15 times for `is-active` + `SubState=running` + a **changed**
`MainPID`, rejects a unit whose `ActiveEnterTimestampMonotonic` is
older than 180 s (`STALE_SERVICE`, i.e. the old process survived),
and then waits 2 s to confirm the same pid is still running — a
crash-loop guard. On a healthy result it optionally checks that the
recorded masque UDP port is listening via `ss` (informational only).
Unhealthy → `UNHEALTHY_ROLLBACK`, decompress `.prev.gz`, restart and
report `ROLLBACK_OK`, `ROLLBACK_FAILED`, `ROLLBACK_RESTORE_FAILED` or
`ROLLBACK_NO_BACKUP`.

Outcome classification is again ordered most-dangerous-first
(`ROLLBACK_RESTORE_FAILED` and `ROLLBACK_FAILED` → 500,
`ROLLBACK_OK` → 502 with `rolledBack: true`,
`!UPGRADED || scriptErr != nil` → 502, success → 200). Failures are
translated to operator text by `vpsUpgradeFailReason`, which maps every
script marker (`NOT_ROOT`, `NO_SYSTEMD`, `UNIT_NOT_FOUND`,
`NO_BACKUP`, `CONFIG_CHECK_FAILED`, `STALE_SERVICE`, …) to a sentence.

Every attempt — success, rollback or failure — writes the ledger
(`installedVersion`, `hasBackup`, `arch`, `libc`, `lastCheckAt`,
`lastUpdateAt`, `lastUpdateStatus`, `lastUpdateMsg`, `lastLog`) and
appends a `vps_update_log` row (`host`, `trigger`, `from_version`,
`to_version`, `status`, `message`, truncated `log`, `secs`, `ts`) via
`logVpsUpdate`, read back by `GET /vps/version/logs?host=&limit=`
(`recentVpsUpdates`, default 50, max 200).

### Rollback

`performVpsRollback` is the explicit, operator-initiated counterpart.
It uses the same per-host lock, refuses hosts without a `.prev.gz`
backup, and runs `vpsRollbackScript`: decompress `.prev.gz` to
`<bin>.rb` → verify it executes → check the current config with it →
**copy the current binary to `<bin>.cur.tmp`** → `mv` the backup into
place → restart → health. If the rolled-back binary is also
unhealthy, the saved current binary is restored and the script reports
`ROLLBACK_REVERTED` (or `ROLLBACK_FAILED` if that also fails), so a
rollback is itself reversible. Success prints `ROLLED_BACK`.

## Live progress

`vps_progress.go` tracks both a per-host operation record
(`vpsOpProgress`) and one global sweep record (`vpsSweepProgress`),
keyed by host in an in-memory map guarded by `vpsProgressMu`.
`GET /vps/version/progress?host=` returns `item` (for the requested
host), `items` (all hosts), `activeHosts` and `sweep`.

Everything shown is derived from real events — there is no synthetic
progress bar:

- **Bytes** come from `progressReader`, which wraps an `io.Reader`,
  throttles callbacks to `vpsProgressPollInterval` (200 ms), and always
  emits a final report at EOF even when the total length is unknown
  (`total = -1`, which becomes `pct: -1`). It wraps both the HTTP
  response body during a mirror download and the local file reader
  during an SSH upload.
- **Script phases** come from `lineHookWriter`, which tees the SSH
  stdout into a `syncBuffer`, splits complete lines (handling `\r\n`
  and chunk boundaries) and calls `handleScriptLine` outside the lock.
  The remote scripts print `STAGE=verify|check|backup|install|restart|health|rollback|decompress`,
  and each maps to a step detail plus a target percentage that differs
  between `upgrade` and `rollback` actions.
- **Percentages** are monotonic: `setPercentLocked` only ever moves
  upward, and transfer steps interpolate inside a fixed span
  (`updateTransfer(step, kind, done, total, bps, detail, basePct, spanPct)`).

Step lists are built per action by `buildVpsSteps` (upgrade: 5 steps,
rollback: 3, check: 2). Each `vpsHostTracker` is bound to one
operation instance and every mutator checks
`vpsHostProgress[host] == t.entry`, so a finishing `defer` from an old
operation cannot overwrite a newer one. `finish` is idempotent, marks
any still-active step `failed` for `failed`/`rolled_back` outcomes,
sets `Percent = 100` for `ok`/`uptodate`/`skipped`, and clears the
transfer block. `snapshotVpsProgress` deep-copies steps and transfer so
serialisation cannot mutate the store, and finished entries are pruned
after `vpsProgressTTL` (5 minutes). The console polls the endpoint
every 500 ms while any host or sweep is active and stops when idle.

## Auto-update scheduler

Global scheduler state lives in the KV store under `vps_auto_update`
(`vpsAutoUpdateCfg`: `enabled`, `intervalHours`, `lastRunAt`,
`lastRunNote`, plus derived `nextRunAt`/`running`). Defaults are
`enabled: true` and `intervalHours: 6`, clamped by
`clampIntervalHours` to 1–168.

`vpsAutoUpdateLoop` is started from `main.go` as a goroutine. Each
iteration loads the config, computes `due` from `lastRunAt + interval`
(but never sooner than 2 minutes out, so a fresh enable or a config
save does not fire immediately), publishes `vpsAutoNextAt` for
`GET /vps/autoupdate/config`, and waits on a timer or the
`vpsAutoWakeCh` wake channel (`saveVpsAutoUpdateCfg` wakes it, so
toggling the config reschedules without a restart). When disabled it
parks on the wake channel.

`runVpsAutoUpdateSweep(trigger, onlyHost)` does the actual work behind
`POST /vps/autoupdate/run` and the timer:

- It takes `vpsAutoRunMu` with `TryLock` (409 if a sweep is already
  running) and opens a sweep progress record.
- **Target selection**: with `onlyHost` it takes exactly that ledger
  row (400 if it has no SSH password, 404 if unknown); otherwise it
  takes rows with `autoUpdate` set **and** a stored password **and**
  `sshVerified` — unverified rows are counted as `skipped` rather than
  probed. Since `autoUpdate` defaults to false on every row (and on
  migration), enabling the global scheduler alone updates nothing.
- It calls `fetchReleases(true)` for a fresh listing and refuses the
  sweep (502) if that fails.
- For each host, serially: probe, resolve the channel with
  `normalizeUpdateChannel` (only `prerelease` | `stable`, defaulting to
  `prerelease`), pick the channel's newest release with
  `selectLatestRelease`, then decide with `shouldAutoUpdate`.
- `shouldAutoUpdate` is the safety rule: both versions must be
  standard `versionRe` strings and the channel latest must be strictly
  greater. Equal → `已是最新` (recorded as `uptodate`); current newer
  than the channel's latest → skipped with an explicit "no automatic
  downgrade" reason; empty or non-standard current version → skipped.
- When an update is warranted, `performVpsUpgrade(rec, best.Version, trigger)`
  runs with the same locks, progress record and rollback semantics as
  a manual upgrade. Per-host `check` progress entries are created for
  hosts that turn out to be up to date.
- The sweep finishes with a summary string that is stored as
  `lastRunNote` when the run was timer-driven or covered all hosts.

Per-host policy is set through `POST /vps/autoupdate/policy`
(`autoUpdate`, `updateChannel`, and the three layout overrides, all
validated by `validateVpsLayout`); the global switch and interval go
through `POST /vps/autoupdate/config`.

## HTTP surface

| Route | Auth | Purpose |
|---|---|---|
| `GET /router/versions` | router key | Per-router probe results + cache scan + disk + mirrors |
| `GET /router/versions/available` | router key | Release list (10 min cache) + which `version\|arch` are cached |
| `POST /router/versions/download` | router key | Download one version/arch/variant into the cache |
| `POST /router/versions/deploy` | `requireRouter` | Push a cached package to one router |
| `POST /router/versions/remove` | router key | Delete a cached package |
| `GET /vps/versions/available` | session or key | Release list + latest per channel |
| `POST /vps/version/probe` | session or key | Probe one host or the whole ledger |
| `POST /vps/version/upgrade` | session or key | Manual upgrade / version switch |
| `POST /vps/version/rollback` | session or key | Restore from `.prev.gz` |
| `GET /vps/version/logs` | session or key | `vps_update_log` history |
| `GET /vps/version/progress` | session or key | Live per-host and sweep progress |
| `GET`/`POST /vps/autoupdate/config` | session or key | Global scheduler switch and interval |
| `POST /vps/autoupdate/policy` | session or key | Per-host auto-update flag, channel, layout |
| `POST /vps/autoupdate/run` | session or key | Immediate sweep (all or one host) |

`/router/versions/*` uses `routerAuth(w, r, "")` — the `VAULT_KEY` or
any configured router's clash key is accepted for the cache-level
operations — while deploy resolves a specific host through
`requireRouter` (see [Auth, Secrets & CORS Model](auth-and-cors.md)).
`routerKeyFrom` checks `X-Vault-Key` first and falls back to
`X-Router-Key`; `routerKeyValid` accepts the vault key directly or
probes the target router's clash API `/version` endpoint on
`ROUTER_CLASH_PORT` (default 9090) for a 200.
All `/vps/*` version endpoints use `sessionOrKeyAuth`, and
`TestVpsVersionAuthRequired` asserts 401 without credentials for every
one of them. `main.go` deliberately sets no `WriteTimeout` on the HTTP
server because these synchronous deploy/upgrade requests legitimately
run for minutes.

## Console wiring

`version.service.ts` is a thin client for the five `/router/versions/*`
routes; `version-pane.ts` renders the two-column page (routers left,
version library right). It derives the download targets from the
probed routers (`targets()` = one entry per distinct arch with the
recommended variant), offers a per-router variant through
`variantFor(r)` from that router's own libc, and toggles a release row
between download and delete. `doDeploy` normalises the two distinct
failure shapes the API can return — a full `DeployResp` from a script
failure versus a bare `{error}` from a preflight refusal — into a
complete object before storing it, because the template reads numeric
fields like `uploadSecs` unconditionally.

The VPS console side (`vps-pane.ts` / `vps.service.ts`) drives the same
endpoints: per-host version tab, `versionProgress()` polling at 500 ms
with an optimistic local pending map that ignores stale completed
snapshots, auto-update config/policy forms, and the update log list.

## Tests

`service/vps_version_test.go` covers the pure and near-pure layers
without touching a network or a real VPS:

- `TestValidateVpsLayout` — blank layouts pass, valid overrides pass,
  and relative paths, `..`, spaces, quotes and `$(...)` are rejected
  for both paths and unit names;
- `TestParseSingboxVersion` — ANSI-wrapped output, `v` prefixes,
  trailing tag noise, bare version lines, `none` and shell error text;
- `TestSelectLatestReleaseAndShouldAutoUpdate` — channel selection,
  numeric ordering (`1.14.10` over `1.14.9`), and the no-downgrade rule
  for both a lower channel latest and non-standard current versions;
- `TestVpsVersionProbeScriptAndParse` — the probe script stays
  POSIX-only (no GNU `\+`), disables auto-detection when a layout is
  given, escapes paths with `shq`, and the marker output parses into
  the expected `vpsVersionInfo`;
- `TestVpsUpgradeAndRollbackScripts` — every `STAGE=` marker, the
  `-c`/`-C` config-check branches, the `.prev.gz` two-step backup, the
  health gate and each rollback outcome string must be present, and
  `systemctl restart` failure must not bypass the rollback path;
- `TestVpsUpgradeFailReasons` — each script marker maps to its
  operator message;
- `TestMigrateVpsSchema` — a legacy 18-column `vps` table migrates
  idempotently, gains all 13 version/auto-update columns (`vpsExtraColumns`
  in `db.go`) with `update_channel` defaulting to `prerelease` and
  `auto_update` defaulting to 0, keeps old rows, and backfills
  `ssh_verified` only for rows that had a password and a deploy trace;
- `TestProgressReaderAndLineHookWriter` — the progress reader never
  alters the byte stream and reports a final count for both known and
  unknown totals; the line hook splits on chunk boundaries, flushes a
  trailing partial line idempotently, and is race-free under concurrent
  writes;
- `TestVpsProgressTrackerLifecycle` — monotonic percentages, unknown
  length transfers (`pct: -1`), `STAGE=` updates, deep-copied
  snapshots, active-step failure on `rolled_back`, and the sweep
  record's running/finished states.

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — where
  `version*.go`, `vps_version.go` and `vps_progress.go` sit.
- [Router Config Apply Flow](../workflows/router-config-apply.md) — the
  backup→check→replace→restart→health→rollback pattern both upgrade
  paths reuse.
- [Remote VPS Management](remote-vps.md) — the ledger, the masque
  deploy that consumes the same cache, and the per-host layout fields.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md)
  — backup naming (`sing-box.prev.gz`, `<bin>.prev.gz`) and the
  recovery procedures.
- [SSH Console Sessions](ssh-console-sessions.md) — the SSH transport
  and the streaming/line-hook primitives used here.
