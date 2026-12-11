---
type: workflow
title: Publish Rule Bucket Flow
description: End-to-end rule-bucket publish path — console/CLI to POST /publish, two-layer auth, whitelist and structure validation, local sing-box .srs compile, atomic pair write to ShareFS, publish_log audit, and the routers' 60-second hash-based pull; plus failure semantics and GeoIP refresh reuse of the same compile and write chain.
tags: [publish, rule-buckets, compile, zero-downtime, audit]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-11T21:12:37.974Z
sources:
  - id: openwiki-source-98c2d416de5872823203ac78
    resource: repo://docs/deploy.md
  - id: openwiki-source-215a76bbbbfd53173c1c9195
    resource: repo://docs/runbook.md
  - id: openwiki-source-f72bb5f252f573e4ffcde4de
    resource: repo://scripts/publish.sh
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-280d1535baf5a50d91c3ff2c
    resource: repo://service/db.go
  - id: openwiki-source-2e1e2a41e644b6dd477b43a3
    resource: repo://service/geoip.go
  - id: openwiki-source-be2a441c18ca3bfee5399d7d
    resource: repo://service/httpx.go
  - id: openwiki-source-f79f0795d33239a661cb97cf
    resource: repo://service/login.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-48bb101e93d07be3ed76f8eb
    resource: repo://service/publish.go
  - id: openwiki-source-ffb2bd0bf11f9e1b404bd315
    resource: repo://service/share.go
  - id: openwiki-source-2181e15b414468725c7e7570
    resource: repo://web/console/src/app/rule-editor.ts
  - id: openwiki-source-e7238d78868d0c8df1927efe
    resource: repo://web/console/src/app/vault.service.ts
generated: { by: "openwiki/0.9.0", at: "2026-12-11T21:12:37.974Z" }
---

# Publish Rule Bucket Flow

A "publish" only changes **pure rule buckets** (`domain`, `domain_suffix`,
`domain_keyword`, `ip_cidr`) stored as a `.json` + `.srs` pair on the shared
filesystem. It never touches router `config.json` — structural/config changes
go through the router config channel instead. The service compiles locally on
the management host, writes the pair atomically, records an audit row, and
lets each router pull the new rule-set on its ~60 s `update_interval`. The
whole path is restart-free.

```mermaid
sequenceDiagram
    participant ED as Editor or publish.sh
    participant GW as Login gate
    participant PU as handlePublish
    participant SB as sing-box local
    participant FS as ShareFS NAS
    participant DB as SQLite
    participant RT as Routers
    ED->>GW: POST publish content
    GW->>PU: session or key accepted
    PU->>PU: whitelist and parseRules
    alt validation fails
        PU-->>ED: 400 with per-index error
    else share unavailable
        PU-->>ED: 503
    else valid
        PU->>SB: compileRuleSet in temp dir
        alt compile fails
            SB-->>PU: error
            PU-->>ED: 500 nothing written
        else compile ok
            SB-->>PU: srs bytes
            PU->>FS: atomic write json then srs
            PU->>DB: publish_log row
            PU-->>ED: 200 ok sha and 60s hint
            RT->>FS: remote rule-set pull within 60s
        end
    end
```

*Auth → validate → compile → write → log → 60 s pull. A failed compile or a
failed share probe never lands anything on the NAS.*

## Entrypoints and request shape

- **Console** — `VaultService.publish(bucket, content, key)` POSTs
  `{ bucket, content }` to `/publish`; `content` is the editor's JSON as a
  string. On success it refreshes the `.srs` HEAD metadata and bucket list.
- **CLI** — `scripts/publish.sh <bucket> <file.json>` reads `VAULT_KEY` only
  from the environment (never argv, so it is invisible to `ps`), rejects a
  missing bucket/file/key, checks the bucket name against the same whitelist,
  validates JSON syntax locally with `python3`, and sends the body from a
  temp file with `--data-binary @$BODY` (with `X-Vault-Key`) to avoid putting
  content on the command line.
- **Server** — `/publish` is registered without a method verb in `main.go`,
  so the handler also receives `OPTIONS` preflights (handled by `preflight`).

`content` may be a JSON object **or** a JSON-encoded string: `parseRules`
detects a leading quote, unmarshals the string, and validates the inner
document. This is what lets the CLI pass the file text verbatim while the
console and GeoIP path pass structured data.

## Authentication (two layers)

1. **Global login gate.** The whole mux is wrapped in `subscribePublicGate`
   → `loginGate`, which passes a request only with a valid session cookie or
   a correct `X-Vault-Key`; otherwise an API request gets 401 and a browser
   navigation is redirected to `/login`.
2. **Publish handler gate.** `handlePublish` additionally requires either a
   same-origin request (`Origin`, or the host of `Referer`, in `allowOrigins`)
   **or** a correct `X-Vault-Key` (`vaultKeyEqual`, constant-time). It checks
   `Origin` first and falls back to `Referer`; a script with neither header
   must supply the key.

A browser editor therefore publishes with no manual key entry (session +
same-origin `Origin`), while `publish.sh` and other scripts authenticate with
`X-Vault-Key`. The publish gate is independent of the routers' `clash_api`
secret. `allowOrigins` holds the two management entries
(`http://192.168.31.99:9099`, `http://10.1.1.99:9099`); CORS reflects only
whitelisted origins and every API response is `no-store`.

## Validation and failure semantics

| Stage | Check | Failure |
| --- | --- | --- |
| Body | `decodeJSONLimited` (16 MB cap) | 400 `bad body: …` (specific error kept for script debugging) |
| Bucket name | `bucketRe` = `^(rs-[a-z0-9-]+\|bard-domains)$` | 400 `bad bucket name` |
| Rule structure | `parseRules`: non-empty `rules[]`; each entry a non-empty object; keys limited to the four `ruleKeys`; values non-empty string arrays | 400 with a **per-index** message (`rules[i]: …`) |
| Share availability | `currentShareFS().List()` (SMB makes a real connection) | 503 `share 不可用：…` |
| Compile | `compileRuleSet` in a temp dir | 500 with a staged error prefix |
| Write | `WriteFile` for `.json`, then `.srs` | 500 `write json/srs: …` |

`ruleKeys` and `bucketRe` live in `config.go`; the CLI's `case` whitelist
mirrors `bucketRe` so a typo is caught before the HTTP call. `service_test.go`
covers the validator's edge cases (missing/empty `rules`, empty object, unknown
key, non-array value, empty string entry, the JSON-string form) and the bucket
whitelist.

## Compile safety and atomic write

Before compiling, the handler normalizes the document to `version: 1`, two-space
indent and a trailing newline — the same formatting habit as the console's
"format" action and other file writes. `compileRuleSet` then:

1. creates a temp dir (`os.MkdirTemp`, removed via `defer`),
2. writes the normalized JSON there,
3. runs `sing-box rule-set compile <tmp.json> -o <tmp.srs>` under a
   **2-minute** `context.WithTimeout`,
4. reads the `.srs` bytes back and returns them.

The compiled bytes are returned to the handler before any share write, so a
compile error (or timeout, reported as `compile 超时`) leaves the NAS untouched —
"编译失败不落 NAS". Long compiler output is truncated to its last 400 bytes.

`ShareFS.WriteFile` is contractually atomic: it writes a `<name>.tmp-sbm` file
and renames it over the target. The `local`, `smb`, and `sftp` backends all
implement this (SFTP prefers `PosixRename` and falls back to delete + rename).
The handler writes `.json` first, then `.srs`, so a router can never observe a
half-written file. Note the pair is written as two separate atomic files, not
as a single transaction.

## Audit and response

Only after both writes succeed does the handler compute `sha256BytesHex(srs)[:16]`,
call `logPublish`, and return 200 with `{ ok, bucket, json, srs, sha256, hint }`
(`hint` tells the operator that both routers refresh within ~60 s). `logPublish`
inserts a `publish_log` row (bucket, both byte sizes, the 16-char sha, timestamp)
into SQLite. It is **best-effort**: a DB or insert failure is only logged and
never fails the publish. The row is visible through `/db/info` and
`recentPublishes`.

## Router pickup and verification loop

Routers pull each remote rule-set roughly every 60 s and detect changes by
**hash**, so publishing is restart-free but a content-unchanged publish is a
no-op on the routers (touching a file without changing its bytes does not
reload it). NAS nginx can also serve a stale handle for ~0–60 s. Verify a
publish by re-fetching the bucket in the editor, watching zashboard for
`rule=rule_set:<bucket>` hits, allowing up to 60 s, and running
`scripts/check.sh`. If rules do not take effect, check the publish log at
`/db/info`, `/share/health`, the router log line `update rule-set <bucket>`,
and whether the content hash actually changed.

## GeoIP refresh reuses the same chain

`POST /rule-set/geoip-refresh` turns official SagerNet `sing-geoip` `.db` files
into rule buckets. It uses the **same auth** as `/publish`, the same
`parseRules` validator, the same `compileRuleSet`, and the same atomic
`ShareFS.WriteFile` pair write — but adds no router-config change:

- Supported regions map `cn → geoip-cn.db → rs-cn-ip` and
  `hk → geoip.db → rs-hk-ip` (`geoipCountries`); `.db` files are downloaded
  from a pinned release via `versionMirrors()` (mirror prefixes then direct),
  with a ≥1 KB sanity check.
- `exportGeoIPRules` runs `sing-box geoip export <country> -f <db> -o <json>`
  under a 3-minute timeout, validates the exported rules with `parseRules`,
  and counts CIDR entries.
- `refreshOneGeoIP` does download → export → compile → normalize →
  availability probe → atomic pair write entirely in a temp dir; **any failure
  returns before writing, so an old bucket is never overwritten by a partial
  result**.
- The endpoint deduplicates and fixes the order of `countries`, accepts only
  `cn`/`hk`, and always returns 200 with per-bucket results (each carrying
  country, bucket, CIDR count, byte sizes, sha, source, and optional error).
  `ok` is false if any bucket failed. Its hint stresses that new buckets are
  **published only, not auto-referenced** — the user decides in the console.

From the console, `VaultService.refreshGeoIP` calls the endpoint and, on success,
reloads the bucket tree; pure-function guardrails in `geoip_test.go` protect the
country mappings and pinned download URLs.

## Configuration & operations

- `VAULT_KEY` (required at startup) authenticates scripts and the global gate;
  never stored in source or on disk by the service.
- `SINGBOX` (default `/usr/local/bin/sing-box`) is the local compiler binary.
- `allowOrigins`, `bucketRe`, and `ruleKeys` in `config.go` define the security
  boundary; changing the console origin/entry requires updating `allowOrigins`
  and the router CORS whitelist together.
- Storage mode/health is managed through `/share/*`; a failed share probe
  surfaces as publish 503 and is reported by `/health` and `/share/health`.

## Related pages

- [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) — bucket model, four keys, 60 s pull, lifecycle.
- [Rule Storage (ShareFS)](../concepts/storage-sharefs.md) — the atomic-write target and its backends.
- [SQLite Persistence](../concepts/persistence-sqlite.md) — the `publish_log` audit row.
- [Health Checks & Rollback](../operations/health-checks-and-rollback.md) — the verification loop and non-effect failure mode.
