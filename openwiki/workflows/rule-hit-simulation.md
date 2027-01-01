---
type: workflow
title: Rule Hit Simulation Flow
description: How POST /router/rules/simulate resolves a domain or IP target and evaluates route.rules in order — draft-priority config input, rule-set loading from NAS and router SSH, TUN exclude handling, hit/uncertain/ignored classification, and the console's row highlighting and stale-result behavior.
tags: [rule-simulation, routing, tun, rule-sets, singbox, console]
verified:
  - by: openwiki/0.9.0
    at: 2027-01-01T21:09:02.460Z
sources:
  - id: openwiki-source-470258b34c9b7fd53b6c010a
    resource: repo://service/config.go
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-9fdbfb5c6e6a7f1ea8b56a3c
    resource: repo://service/router_http.go
  - id: openwiki-source-1958cc4607980cb2670b60e4
    resource: repo://service/router_ssh.go
  - id: openwiki-source-8789110d4dc3da7c8b11ce90
    resource: repo://service/rules_sim_match_test.go
  - id: openwiki-source-6a27ef6371d6ae32320bbe1d
    resource: repo://service/rules_sim_match.go
  - id: openwiki-source-2627a7f9073b53d260da034e
    resource: repo://service/rules_simulate.go
  - id: openwiki-source-3fd6b4d6fe8a8bf0e5774f47
    resource: repo://service/rules_summary_test.go
  - id: openwiki-source-4de9d5159c4c459ecd5ae4f8
    resource: repo://service/rules_summary.go
  - id: openwiki-source-ae8f5e754bda77f634474329
    resource: repo://web/console/src/app/backend-pane.html
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-8eadae5ef89ac01c9edc6130
    resource: repo://web/console/src/app/rule-order.html
  - id: openwiki-source-a8de0b344ee1b94debd82756
    resource: repo://web/console/src/app/rule-order.ts
  - id: openwiki-source-765e9746592921c2f913102a
    resource: repo://web/console/src/app/rule-simulator.html
  - id: openwiki-source-8d61837777fc6cc4f2bbb4a6
    resource: repo://web/console/src/app/rule-simulator.ts
  - id: openwiki-source-bafbb2e6aa6c407e50e7735a
    resource: repo://web/console/src/styles.css
generated: { by: "openwiki/0.9.0", at: "2027-01-01T21:09:02.460Z" }
---

# Rule Hit Simulation Flow

The console's "规则命中模拟" answers *which `route.rules` entry would this target hit,
in evaluation order, under the configuration currently shown in the editor?* The
endpoint is `POST /router/rules/simulate` on the 99 admin service (`:9099`), registered
in `service/main.go` and implemented by `service/rules_simulate.go` (HTTP layer and
data loading) plus `service/rules_sim_match.go` (pure matching logic).

**Simulation is strictly read-only.** It never writes router config, never restarts
sing-box, and never issues DNS queries of its own beyond reading the router's configured
resolver: for a domain target it runs `nslookup <domain> 127.0.0.1` over SSH so the
reply comes from the router's current dnsmasq → sing-box DNS chain. Rule-set bytes are
read from the current NAS share or fetched with `cat` over SSH; `.srs` binaries are
decompiled locally on the admin host with `sing-box rule-set decompile` in a temporary
directory. No server-side HTTP request is made to a `rule_set.url`.

```mermaid
flowchart TD
    A["Console: RouterService.simulateRules(host, target, config)"] --> B["POST /router/rules/simulate"]
    B --> C["preflight + requireRouter: pickRouter then routerAuth"]
    C --> D{"config field non-blank?"}
    D -->|"yes (draft priority)"| E["use submitted config text"]
    D -->|"no"| F["remoteReadConfig over SSH: cat routerConfigPath"]
    E --> G["parseSimTarget: URL / IP / normalized lowercase domain"]
    F --> G
    G --> H{"domain with resolve callback?"}
    H -->|"yes"| I["resolveRouterDomain: SSH nslookup domain 127.0.0.1"]
    I -->|"NXDOMAIN or no A/AAAA"| Z["status=unresolved"]
    I -->|"unique IPs, max 64"| J["per IP: buildSimTUNContext.check"]
    H -->|"IP target"| J
    J -->|"excluded"| K["address status=tun-excluded"]
    J -->|"unknown"| L["address status=tun-unknown"]
    J -->|"included / not-applicable"| M["simulateRouteRules in route.rules order"]
    M --> N["aggregateSimAddresses: hit / final / uncertain / split"]
    K --> N
    L --> N
    N --> O["ruleSimResponse: flattened simResult + ok/host/name/ms"]
```

*The read-only simulation pipeline: credential-gated config selection, DNS resolution
on the router, per-IP TUN gating, ordered rule evaluation, and result aggregation.*

## Request and response contract

`ruleSimRequest` is `{host, target, config?}`. `config` is the **entire configuration
text** from the console's current document, with draft priority: `RuleSimulator` submits
`JSON.stringify(doc.root)` where `doc` comes from `BackendPane.workDoc()`
(`draft.draft() ?? draft.baseDoc()`). If `config` is blank or omitted, the handler falls
back to `remoteReadConfig(host, cred)` (`cat $ROUTER_CONFIG` over SSH, default
`/etc/sing-box/config.json`) and returns HTTP 502 on read failure. `host` is resolved
to router SSH credentials by `requireRouter`, which runs `pickRouter` before
`routerAuth` so the `未配置路由凭据` 400 remains the console's connection-gate trigger
(`VAULT_KEY` or a clash secret accepted by the target router's `/version`).

`parseSimTarget` accepts an IP (including bracketed IPv6), a lowercase-trimmed domain
(leading/trailing dots stripped, ASCII labels up to 253 chars), or a pasted URL whose
hostname is extracted. Invalid targets and invalid JSON config return HTTP 400 with the
error text; rule-set load failures instead become `triUnknown` blockers inside a 200
response. Successful simulation returns HTTP 200. The embedded `simResult` is **flattened** into
`ruleSimResponse` so fields appear at the top level (`ok`, `host`, `name`, `target`,
`targetKind`, `status`, `hit`, `final`, `blockers`, `ignored`, `totalRules`,
`ruleSetErrors`, `dns`, `tun`, `addresses`, `ms`); `TestRuleSimResponseFlattensResultJSON`
guards that there is no nested `simResult` key.

Key response fields (`service/rules_sim_match.go`, mirrored by `RuleSimResult` in
`web/console/src/app/router.service.ts`):

| Field | Meaning |
| --- | --- |
| `status` | Aggregate verdict: `hit`, `final`, `uncertain`, `tun-excluded`, `tun-unknown`, `split`, `unresolved` |
| `hit` | `simSelection`: `index`, `action`, `outbound`, `ruleSets`, `evidence` — a confirmed hit, or a *candidate* when `status=uncertain` |
| `blockers` | `simBlocker[]`: earlier rules whose outcome cannot be decided from target fields alone, with `reason` and already-satisfied `evidence` |
| `ignored` | Sorted `route.rules` indices skipped because they depend only on connection fields (port, inbound, protocol, source IP, etc.) |
| `final` | `route.final` value used when nothing matches |
| `dns` | `queried`, `server` (`路由器 dnsmasq · 127.0.0.1`), `addresses`, `error` |
| `tun` | TUN inbound presence/tag/autoRoute and counts of exclude/include addresses and sets |
| `addresses` | Per-IP `tun` state (`included`/`excluded`/`unknown`/`not-applicable`), `tunReason`, `status`, `hit`, `blockers` |
| `ruleSetErrors` | Deduplicated `{tag, error}` list for rule-set definitions that could not be loaded or parsed |

## Target resolution and DNS

`simulateRules` (`service/rules_sim_match.go#L202-L258`) parses the target and
JSON-unmarshals `config`, reading `route.rules`, `route.rule_set`, and `route.final`.
For a domain target with a `resolve` callback,
`res.DNS.Queried = true` and `deps.resolve` calls `resolveRouterDomain`, which runs
`nslookup <domain> 127.0.0.1` via `sshExec` (20 s timeout) and parses BusyBox's
"Non-authoritative answer" `Address:` lines with `parseNSLookupAddresses`. Server
addresses (`127.0.0.1#53`) and NXDOMAIN text are ignored; duplicate and invalid
addresses are dropped and the list is capped at 64 by `uniqueSimAddrs`. DNS failure or
zero addresses yields `status=unresolved` with `dns.error` and **no** rule evaluation:
the simulator does not fall back to guessing a domain-only hit, because TUN exclusion
and `ip_cidr` rules cannot be judged without an IP. An IP target skips DNS and evaluates
that single address. The `deps.resolve == nil` path exists only for pure-rule unit tests.

Every resolved IP is evaluated against `buildSimTUNContext(cfg, ruleSetDefs)` first, then
against `route.rules` with `simTarget{Kind: "domain", Domain: domain, Addr: ip}`. This
mirrors sniffed sing-box metadata where both domain and destination IP are present, so
`domain*` and `ip_cidr`/`ip_is_private`/`rule_set` conditions live in one OR-ed
destination-address group (`evalSimDefaultRule`). `domainSuffixMatch` follows sing-box:
`.example.com` matches strict subdomains only, while `example.com` matches the apex and
subdomains; `isPublicSimAddr` treats private, loopback, multicast, link-local, and
unspecified addresses as non-public.

## TUN exclude handling

`buildSimTUNContext` scans `inbounds[]` for `type: tun`, sets `present=true`, records
all tags, and prefers the first inbound with `auto_route: true` (otherwise the first
TUN). From that selected inbound it collects
`route_exclude_address`, `inet4_route_exclude_address`, `inet6_route_exclude_address`
into `excludePrefixes`; `route_address`, `inet4_route_address`, `inet6_route_address`
into `includePrefixes`; and `route_exclude_address_set` / `route_address_set` into tag
lists. `parseSimPrefix` accepts bare IPs as host prefixes and masks CIDRs.

`simTUNContext.check` decides whether an IP enters sing-box:

1. No TUN inbound → `not-applicable` ("未配置 TUN 入站"); `route.rules` still apply.
2. Any `excludePrefixes` containing the IP → `excluded` with reason
   `命中 route_exclude_address <raw>`; the IP never reaches `route.rules` or `final`.
3. Any `route_exclude_address_set` whose `simRuleSetLoader.evalSet` returns `triTrue`
   → `excluded` (`命中 route_exclude_address_set <tag>`). Any `triUnknown` in those sets
   yields `unknown` (`tun-unknown`) instead of a confident exclusion.
4. When `route_address` or `route_address_set` is non-empty, it acts as an allowlist: an
   IP that matches neither prefix nor include set is `excluded` with reason
   `不在 route_address / route_address_set 允许进入 TUN 的范围`, unless an include-set
   evaluation was `triUnknown`, in which case the state is `unknown`.
5. Otherwise `included`, and rule evaluation proceeds.

`simAddressResult.Tun` is included in each per-IP row, and `simTUNInfo` summarizes the
counts for the UI chips. Excluded/unknown addresses never get a `hit` or `blockers`.

## Rule-set resolution

`simRuleSetLoader` indexes `route.rule_set` by `tag`, caches each `evalSet(tag)` result,
and deduplicates errors into `ruleSetErrors`. Missing tag declarations, unsupported
types, and load/parse failures return `triUnknown` with a recorded error, so an
unreadable bucket turns dependent rules into **blockers** rather than silently treating
them as non-matches (`TestSimulateRulesRuleSetSources`,
`TestSimulateRulesStripsInlineBinaryRuleSetError`).

| `type` | How bytes are obtained |
| --- | --- |
| `inline` (default when `type` is empty) | `rules[]` directly from the definition (or `source.rules`), no file I/O |
| `remote` | `bucketNameFromRuleSetURL` takes the basename of `url`, requires `.json`/`.srs` and `bucketRe` (`^(rs-[a-z0-9-]+|bard-domains)$`); reads `<stem>.json` from `currentShareFS()`, falling back to `<stem>.srs`. Only managed NAS files are read — never an arbitrary URL. |
| `local` | `readRouterLocalRuleSet` validates `path` via `safeRouterRuleSetPath`, then fetches it with `sshExec(host, cred, "cat < "+shq(p), nil, 30s)`. Relative paths are joined to `routerConfigDir()` (parent of `ROUTER_CONFIG`, default `/etc/sing-box`); the cleaned path must stay strictly beneath that directory, contain no NUL/CR/LF, and end in `.json`/`.srs`. |

For non-inline sources, data beginning with the magic `SRS` (or a `.srs` fallback) is
decompiled by `decompileRuleSetBytes`: `sing-box rule-set decompile <tmp>/rule.srs -o
<tmp>/rule.json` on the admin host with a 30 s timeout, verifying the output starts
with `{`. Both fetched bytes and decompiled JSON are capped at `maxSimRuleSetBytes`
(16 MiB). The resulting JSON document must contain a `rules[]` array; rules inside a
bucket are OR-ed and the first definite `triTrue` supplies the evidence, prefixed with
`rule_set=<tag> · rules[<i>]`.

`simDeps` injects `readShare`, `readLocal`, `decompile`, `resolve`, and `dnsServer` so the
pure matching logic is decoupled from NAS, SSH, and local `sing-box`; the HTTP handler
supplies the live implementations and tests supply in-memory maps.

## Evaluation order and the three result classes

`simulateRouteRules` walks `route.rules` in array order (the index is the row number in
the console's rule table). For each rule:

- `simRuleAction` normalizes `action` (default `route`) and `outbound`.
- `simActionIsFinal` skips non-final actions: `sniff`, `resolve`, `resolve-pre-4_1`,
  `route-options`, and `bypass` without an `outbound`. `route`, `reject`,
  `hijack-dns`, and `bypass` with an `outbound` terminate matching.
- **Ignored**: if the rule has no target-dimension condition (`simRuleHasTarget` false,
  considering `domain`, `domain_suffix`, `domain_keyword`, `domain_regex`, `ip_cidr`,
  `ip_is_private`, `rule_set`, recursively for `logical`) but has other condition keys
  (`simOtherConditionKeys` minus `simNonConditionKeys`, e.g. `port`, `protocol`,
  `inbound`, `source_ip_cidr`), its index is appended to `ignored` and it is skipped.
  An unconditional final rule (such as bare `{"action":"reject"}`) is the exception and
  still hits. `ip_is_private: false` is treated as absent, matching sing-box.
- Otherwise `evalSimRule` performs a three-valued evaluation (`triFalse`, `triTrue`,
  `triUnknown`) with `joinEvalAnd` / `joinEvalOr` and `invertEval`, supporting
  `type: logical` (`mode: and` / `or`, recursive `rules[]`) and `invert`. Target
  conditions from the destination-address group are OR-ed; if they are satisfied but
  other connection fields remain unknown, the rule evaluates to `triUnknown` with
  reason `还需满足连接条件：<keys>` plus the already-satisfied target evidence.
- `triFalse` → continue; `triUnknown` → append a `simBlocker` (with `index`, `action`,
  `outbound`, `reason`, `evidence`) and continue; `triTrue` → record `hit` and break.
- Status precedence: **any blocker ⇒ `uncertain`** (even if a later candidate `hit`
  exists; `hit` then means "if none of the blockers match in reality, this is the
  outcome"), else `hit` if a rule matched, else `final` with `route.final`.

This is the core distinction for the UI:

- **`hit` (green row highlight)**: the first final rule whose target-dimension
  conditions are decisively satisfied; evaluation stops there.
- **`uncertain` with blockers (amber row highlight on the candidate hit)**: one or more
  earlier rules could not be decided without port/inbound/protocol/source-IP information
  or because a rule bucket failed to load. `blockers` lists those earlier indices and
  their satisfied evidence; `hit` is only a candidate, and with no candidate the result
  may fall to `final`.
- **`ignored` (no highlight)**: rules that cannot be evaluated at all from domain/IP
  alone because they have no target condition; their indices are reported in `ignored`
  and shown as a count in the verdict footer.

`aggregateSimAddresses` merges per-IP evaluations. If all resolved IPs agree on status
and hit identity (`sameSimOutcome`), the aggregate keeps that status, merges blocker
evidence by `(index, reason)` and unions hit `evidence`/`ruleSets`; `ignored` is the
sorted union of indices and `ruleSetErrors` is deduplicated. If IPs differ, status is
`split` with `hit=nil` and empty `blockers` — the kernel chooses per-connection IP —
while `addresses` still shows each IP's individual verdict. If all addresses share
`tun-excluded` or `tun-unknown`, the aggregate clears `hit` and `blockers`.

## Console simulator and row highlighting

`RuleSimulator` (`web/console/src/app/rule-simulator.ts`) is the form above the rule
table on the "规则" sub-tab; `BackendPane` wires `[doc]="workDoc()"`, `[dirty]="draft.dirty()"`,
`[backend]="backend()"`, and `(markChange)="simMark.set($event)"`, then passes
`[simMark]="simMark()"` to `RuleOrder`. `RuleSimMark` is `{index, uncertain}`;
`RuleOrder` binds `sim-hit` when `simMark().index === r.index` and adds `sim-uncertain`
when `uncertain === true`. `styles.css` renders a confirmed hit with a green tint and
accent left bar, and an uncertain candidate with an amber tint and amber left bar.
Mark emission requires `r.hit` to be present and the submitted `doc` to still be
the current document, so `final`, `split`, `tun-excluded`, `tun-unknown`, and
`unresolved` (none of which has a `hit`) produce no highlight.

Stale-result and concurrency handling:

- `submit()` increments a `seq` counter, clears `result`, `resultDoc`, `stale`, and
  emits `markChange.emit(null)` before calling `RouterService.simulateRules`. A late
  response whose `seq` no longer matches is discarded; `loading` is cleared only for
  the current `seq`.
- On success it stores `resultDoc = doc`, sets `resultDirty` from `dirty()`, sets
  `stale = (this.doc() !== doc)`, and emits a mark only if `r.hit` exists and the
  document is still the same object.
- An `effect` watches `doc()`: when the document identity changes (staging a new draft,
  saving and re-reading, or cancelling a draft), `stale` becomes true and the table
  highlight is cleared; the old verdict remains visible but dimmed (`.verdict.stale`
  opacity 0.6) with a "配置已改动，下面是改动前的结果" banner until the user reruns
  the simulation.
- Editing the target input immediately clears results (`onInput`/`clearTarget`), and a
  backend or global-key change calls `resetAll()` to clear target, result, error, and
  highlight. `BackendPane` also clears `simMark` when the backend/key changes.
- Because `config` is draft-priority, simulated results reflect **unsaved** staged
  edits; the footer badges `resultDirty()` as "按当前草稿模拟（尚未生效）" versus
  "按已保存配置模拟", and the banner distinguishes `当前草稿（未保存）` from
  `当前已保存配置`. Simulation never persists that draft — writing changes requires
  the [Router Config Apply Flow](router-config-apply.md).

The companion `GET /router/rules?host=` (`handleRouterRules` in
`service/rules_summary.go`) is a separate read-only structural summary of
`route.rule_set` and `route.rules` for the rules page: each `rule_set` entry carries
`contentRestartFree` (true only for `type: remote`, whose content is published to NAS
and hot-reloaded), while every `rules[]` entry carries `structural: true` (changing the
rule order requires a router restart), with `index` equal to its `route.rules` position
and `ruleSets` normalized from a string or string array. The console's "核对运行态"
section compares this with the config-derived rule table after a restart to confirm the
runtime order; simulation itself is evaluated against the submitted/live config instead.
See [Rule-Set Bucket Model](../concepts/rule-set-buckets.md) and
[Publish Rule Bucket Flow](publish-rule-bucket.md) for how NAS buckets are produced.

## Focused tests

`service/rules_sim_match_test.go` drives `simulateRules` through `simDeps` with in-memory
share/local readers and optional DNS callbacks, covering: target parsing (URLs, IPv6,
wildcards, invalid labels); end-to-end domain/IP matching, evidence, ignored indices,
order sensitivity, `final`, `logical`/`invert`, `ip_is_private`, bare CIDRs and
`ip_is_private: false`; inline/remote/local/missing rule sets and `.srs` decompile
failure turning into blockers; final vs non-final action skipping; `bucketNameFromRuleSetURL`
and `safeRouterRuleSetPath` containment (including `ROUTER_CONFIG` overrides); flattened
response JSON; DNS-resolved IP matching `ip_cidr` and shared destination-address groups;
TUN exclusion by address, by rule set, and by `route_address` allowlist; per-IP `split`,
`unresolved`, and `parseNSLookupAddresses` BusyBox output parsing.
`service/rules_summary_test.go` covers the separate `/router/rules` summary, including
`structural=true` per rule, `contentRestartFree` for remote rule sets, and truncated long
arrays in `other` fields.
