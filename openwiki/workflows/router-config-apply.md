---
type: workflow
title: Workflow: Router Config Apply
description: The restart-bearing write channel behind POST /router/apply — vault-edit uploads a candidate config.json over SSH, runs sing-box check on the router itself, backs up, atomically replaces, restarts, health-checks a new PID plus a listening :9090, and automatically restores the backup on unhealthy, with an expectSha optimistic lock guarding concurrent edits.
tags: [workflow, router, config-apply, ssh, sing-box, optimistic-lock, rollback, vault-edit]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-28T02:27:04.334Z
---

# Workflow: Router Config Apply

`POST /router/apply` is the system's **restart-bearing write channel**: any
change to `config.json` structure — `route.rule_set[]` definitions, the
ordered `route.rules[]`, outbounds/groups, DNS, inbounds — goes through it and
restarts sing-box (about 1–2 s of interrupted traffic). The design constraint
quoted at the top of `service/router_ssh.go`: sing-box has **no reload or
config-write API** (Clash API's `PUT /configs` is a stub; the 1.15
`services{type:"api"}` is read-only runtime observation), so "edit → effective"
must be orchestrated as backup → check → atomic replace → restart → health →
rollback-on-failure, all driven from the admin host over SSH. Routers need no
pre-installed agent; the orchestration uses only the router's own binaries.

## Participants

| Actor | Role | Where |
|---|---|---|
| Console config pane / flow-anim drafts | stage edits, review diff, call apply | browser (`config-pane.ts`, `ConfigDraftService`, `RuleApplyBatchService`) |
| `handleRouterApply` | HTTP surface: auth + error-code mapping | `service/router_http.go` |
| `remoteApplyConfig` | optimistic lock, no-change detection, script dispatch | `service/router_ssh.go` |
| `sshExec` | SSH session with 3-attempt backoff (400/800/1200 ms) | `service/router_ssh.go` |
| Inline script on the router | check → backup → replace → restart → health → rollback | router shell (`/bin/sh` via `sh -s`) |
| SQLite `apply_log` | apply/restart trail (best-effort) | `service/db.go` |

## The full sequence

```mermaid
sequenceDiagram
    autonumber
    participant UI as Console
    participant H as handleRouterApply
    participant A as remoteApplyConfig
    participant R as Router shell script
    participant DB as SQLite apply_log
    UI->>H: POST /router/apply host config expectSha
    H->>H: pickRouter then routerAuth
    H->>A: remoteApplyConfig content expectSha
    A->>R: sha256sum config.json current base
    A->>A: expectSha mismatch then STALE
    A->>A: candidate sha equals current then NO_CHANGE
    A->>R: upload candidate to tmp vault-apply file umask 077
    A->>R: sh -s applyScript 180s timeout
    R->>R: sing-box check candidate
    R->>R: cp config to bak-TS-before-apply
    R->>R: mv candidate onto config.json atomically
    R->>R: init.d restart then health loop up to 60s
    alt healthy
        R-->>A: APPLIED BACKUP path sha downtime_s
    else unhealthy
        R->>R: restore backup and restart
        R-->>A: UNHEALTHY_ROLLBACK and ROLLBACK_OK or ROLLBACK_FAILED
    end
    A-->>H: applyResult or marker error
    H->>DB: logApplyWrap trail row
    H-->>UI: 200 changed log ms
```

*One apply: the candidate is validated by the router's **own** sing-box binary
(more faithful than emulating on the admin host), and the only window in which
the live config differs from the checked candidate is a single `mv`.*

## Stage by stage

1. **Auth order is load-bearing.** `pickRouter` runs **before** `routerAuth`:
   the 400 text `未配置路由凭据` is a trigger keyword of the console's
   connection gate and must win over the 401 path. `routerAuth` accepts
   `VAULT_KEY` outright, or any key the target router's clash_api `/version`
   accepts (5 s probe) — the full rule is in
   [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md).
2. **Optimistic lock** — the caller sends `expectSha` (the sha256 the console
   read when it loaded the config). If the router's current digest differs,
   apply refuses with the marker word `STALE`; the HTTP layer maps it to
   **409** and the UI forces a re-read. This is what makes two operators (or
   the shared-pool batch runner and a manual editor) safe against each other.
3. **No-change short circuit** — if the candidate's digest equals the current
   one, apply returns `changed: false` with a `NO_CHANGE` log and **does not
   restart**. The batch runner uses this to skip routers already in the target
   state.
4. **Upload** — the candidate goes to `/tmp/vault-apply-<nanos>.json` via
   `umask 077; cat > path` (temp config unreadable by other users). The config
   body never enters the script text; the script receives only service-generated
   hex/numeric tokens.
5. **Inline script (`applyScript`)** — executed via `sh -s` with the script on
   stdin, 180 s overall timeout. Exit-code contract: `13` check failed,
   `14` backup failed, `15` install failed, `16` unhealthy (rollback attempted),
   `0` success. Marker words on stdout (`CHECK_FAILED`, `BACKUP=<path>`,
   `APPLIED`, `UNHEALTHY_ROLLBACK`, `ROLLBACK_OK`, `ROLLBACK_FAILED`) are the
   **primary** result signal — the Go side judges by markers first and uses the
   exit code only as fallback, and must check failure markers *before*
   `APPLIED` (a `ROLLBACK_OK` output also contains an `APPLIED`-adjacent
   history).
6. **Health check (`healthSnippet`)** — success requires **both** a *new*
   `sing-box run` PID **and** `:9090` listening, polled once per second for up
   to 60 s. Port-liveness alone is not sufficient: a dying old process can
   leave the socket listening (a real incident that motivated the two-condition
   check). The same snippet is embedded in restart and version-deploy scripts.
7. **Automatic rollback** — unhealthy after restart: restore the timestamped
   backup `config.json.bak-<ts>-before-apply`, restart again, report
   `ROLLBACK_OK` (recoverable) or `ROLLBACK_FAILED` (needs human attention).
   The HTTP layer maps rollback outcomes and check failures to **502**, and
   `check 未通过` to **422**.
8. **Trail** — `logApplyWrap` appends one `apply_log` row: `changed`,
   `sha_from = expectSha`, the backup path parsed from `BACKUP=`, wall-clock
   `ms`. The applied digest travels in the response log (`candidate_sha=`),
   not in the row ([Persistence: SQLite](../concepts/persistence-sqlite.md)).

## Error-code map

| Condition | Marker | HTTP |
|---|---|---|
| base changed elsewhere | `STALE` | 409 |
| candidate rejected by `sing-box check` | `CHECK_FAILED` | 422 |
| SSH failure, restart failure, rollback happened | various | 502 |
| body/config empty / missing credentials | — | 400 |
| key invalid | — | 401 |

## SSH transport details that matter

- `sshExec` retries 3 times with 400/800/1200 ms backoff because dropbear
  intermittently refuses rapid consecutive handshakes; `Permission denied`
  fails immediately (wrong password — retrying is pointless).
- stdout and stderr are buffered **separately** (x/crypto/ssh silently drops
  output if they share a writer) and merged stdout-first afterwards.
- On timeout the remote process gets SIGKILL and whatever output was already
  received is returned together with the timeout error — so a script that
  logged before hanging is still debuggable.

## Same channel, other drivers

- **`POST /router/restart`** — the same health snippet around a bare restart,
  no config change; `changed=false` trail row.
- **`POST /public/rules/apply`** — rewrites every `type: remote` `rule_set`
  URL to a new public base (`rewriteRuleSetURLs`) and hands the rewritten text
  to `remoteApplyConfig` with the just-read digest as `expectSha`; per-router
  results, one failure does not stop the others
  ([Workflow: Storage Rewire (Public Rules)](storage-rewire-public-rules.md)).
- **Version deploy** (`/router/versions/deploy`, `version.go`) — pushes a new
  sing-box binary through the identical backup → check → replace → restart →
  health → rollback orchestration.
- **Console batch runner** (`RuleApplyBatchService`) — plans per-router diffs
  read-only, then executes routers one at a time; a router already consistent
  is skipped (`NO_CHANGE`), a failure is contained by that router's own
  server-side rollback.

## Front-end pipeline that feeds this workflow

The console's 配置 sub-page stages every structured edit through the same
pipeline before apply: read (record `original` + `sha256`) → structured edits
or Monaco hand edit → `enterReview` serializes with the original's indent and
line endings and shows a line diff → local `validateDoc` plus remote
`/router/check` → apply with `expectSha`. On success the draft is cleared and
the base is re-read; if the re-read fails (transient network), the save is
**not** reported as failed — it degrades to a warning banner after 3 retries,
because apply already returned and the health check passed
(`ConfigDraftService.refreshAfterSave`). The full UI side is in
[Angular Console Architecture](../architecture/console-frontend.md).

## Related pages

- [Go Service Module Map](../architecture/service-modules.md) — where `router_ssh.go`/`router_http.go` sit
- [Auth, Secrets & CORS Model](../concepts/auth-and-cors.md) — the dual-key check in front of this workflow
- [Persistence: SQLite](../concepts/persistence-sqlite.md) — the `apply_log` columns each writer fills
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — backup naming and recovery surface
- [Workflow: Publish a Rule Bucket](publish-rule-bucket.md) — the restart-free channel for bucket content
- [Workflow: Storage Rewire (Public Rules)](storage-rewire-public-rules.md) — the URL-rewrite driver of this channel
