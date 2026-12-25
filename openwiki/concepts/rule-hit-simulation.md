---
type: concept
title: Rule-Hit Simulation Model
description: How POST /router/rules/simulate answers "which route rule would this domain or IP hit" — target normalization, router-side DNS resolution, TUN route exclusion gating, first-terminal-match evaluation of route.rules with tri-state unknown handling, per-IP result divergence, rule-set loading from NAS buckets vs router-local files, draft-config precedence, and the read-only guarantee.
tags: [rule-sets, simulation, routing, singbox, console, read-only]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-25T21:09:15.635Z
sources:
  - id: openwiki-source-8c8093b640e93334846d5abf
    resource: repo://service/main.go
  - id: openwiki-source-8789110d4dc3da7c8b11ce90
    resource: repo://service/rules_sim_match_test.go
  - id: openwiki-source-6a27ef6371d6ae32320bbe1d
    resource: repo://service/rules_sim_match.go
  - id: openwiki-source-2627a7f9073b53d260da034e
    resource: repo://service/rules_simulate.go
  - id: openwiki-source-ae8f5e754bda77f634474329
    resource: repo://web/console/src/app/backend-pane.html
  - id: openwiki-source-ee8d8b938eaf0e88691ca10b
    resource: repo://web/console/src/app/backend-pane.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-8eadae5ef89ac01c9edc6130
    resource: repo://web/console/src/app/rule-order.html
  - id: openwiki-source-8d61837777fc6cc4f2bbb4a6
    resource: repo://web/console/src/app/rule-simulator.ts
  - id: openwiki-source-bafbb2e6aa6c407e50e7735a
    resource: repo://web/console/src/styles.css
generated: { by: "openwiki/0.9.0", at: "2026-12-25T21:09:15.635Z" }
---

# Rule-Hit Simulation Model

`POST /router/rules/simulate` answers a single operational question: *if this
domain or IP entered the router right now, which `route.rules` entry would it
hit?* The endpoint is implemented in
[`service/rules_simulate.go`](../../service/rules_simulate.go) (HTTP layer, DNS,
rule-set loading) and [`service/rules_sim_match.go`](../../service/rules_sim_match.go)
(pure matching, tri-state logic, TUN gating, aggregation). The console surfaces it
as the "规则命中模拟" panel at the top of the rules sub-tab.

The model deliberately mirrors what sing-box actually sees: a real DNS lookup on
the router, the TUN inbound's exclusion lists, and a match target that carries
**both** the domain and the resolved destination IP — because that is the
metadata sing-box has after sniffing. Anything that cannot be derived from the
target alone (ports, protocols, source addresses, inbound tags) is reported as
*unknown* rather than guessed.

## Entrypoint and contract

- Route registration: `mux.HandleFunc("POST /router/rules/simulate", handleRouterRulesSimulate)`
  in [`service/main.go`](../../service/main.go). The sibling `GET /router/rules`
  ([`service/rules_summary.go`](../../service/rules_summary.go)) returns a
  structural summary of the same config and shares the read-only stance.
- Request body: `{"host": "...", "target": "...", "config": "..."}`. `config` is
  the console's full config text — the **draft if one exists**, otherwise the
  loaded base document. When `config` is empty the handler falls back to reading
  the router's live `config.json` over SSH (`remoteReadConfig`); a read failure
  is `502`.
- Auth follows the shared `/router/*` gate: `requireRouter` picks the router
  (missing credentials → `400`, the console's connection-gate signal) and then
  accepts either the 99 `VAULT_KEY` or a secret the router's clash API accepts
  (`401` otherwise). See [`service/router_http.go`](../../service/router_http.go).
- The target is validated **before** any SSH round trip, so malformed input
  fails fast with `400`. The response embeds `*simResult` flattened at top level
  next to `ok`, `host`, `name` and `ms`
  (`TestRuleSimResponseFlattensResultJSON`).

Because the console sends its working document, the simulated `route.rules`,
`route.rule_set` definitions and `inbounds` TUN settings come from the draft.
**Rule-set contents do not**: bucket bodies are always read from the live
sources (NAS share / router files), so a draft edit to a bucket body is not
reflected until it is published.

## Target normalization

`parseSimTarget` reduces the raw input to `{Kind: "domain" | "ip", Value, ...}`:

- pasted URLs (`scheme://…`) are reduced to their hostname;
- `[...]`-wrapped IPv6 literals are unwrapped, then `netip.ParseAddr` decides
  whether the input is an IP (a bare IP is never treated as a domain);
- domains are lower-cased, leading/trailing dots stripped, and validated:
  length ≤ 253, each label ≤ 63, ASCII only, characters limited to
  `a-z 0-9 - _` with an alphanumeric first and last character.

Invalid input (wildcards like `*.example.com`, embedded spaces, leading `-`,
empty string, broken URL ports) is rejected — see `TestParseSimTarget`.

## DNS resolution on the router

For a domain target, `resolveRouterDomain` runs
`nslookup <domain> 127.0.0.1` on the router over SSH (20 s timeout), i.e. the
router's *actual* resolution path: dnsmasq on loopback forwarding into sing-box
or upstream. `parseNSLookupAddresses` only reads addresses appearing after
`Non-authoritative answer` / `Name:` lines, so the `Server:`/`Address: 127.0.0.1#53`
header is not mistaken for an answer. Addresses are deduplicated and capped at
64 by `uniqueSimAddrs`.

Failure is terminal for the simulation: `NXDOMAIN` yields
`域名不存在（NXDOMAIN）`, any other failure yields the cleaned command output,
and either way `status = "unresolved"`, `dns.error` is set, `addresses` stays
empty and **no domain-only guess is produced**. The design doc records this as
an intentional correction: a domain that resolves to a Cloudflare IP really does
hit an IP rule, so skipping resolution would give a wrong answer.

An IP target skips DNS entirely (`dns.queried = false`).

## TUN gating (per resolved IP)

`buildSimTUNContext` collects `inbounds[type=tun]`, records their tags, and
selects one inbound — the first with `auto_route: true`, otherwise the first TUN
inbound. From that inbound it reads:

- exclusion prefixes: `route_exclude_address` plus the legacy
  `inet4_route_exclude_address` / `inet6_route_exclude_address`;
- exclusion sets: `route_exclude_address_set`;
- inclusion prefixes/sets: `route_address` (+ legacy v4/v6 variants) and
  `route_address_set`.

`(*simTUNContext).check` evaluates each IP in this order:

1. no TUN inbound at all → `not-applicable` (rules are still evaluated);
2. any exclusion prefix contains the IP → `excluded`, reason names the matched
   prefix;
3. any exclusion rule-set matches the IP (evaluated on the IP dimension only) →
   `excluded`, reason names the bucket; an unevaluable bucket yields `unknown`;
4. if any inclusion list is configured, it acts as a **whitelist**: the IP must
   match an inclusion prefix or set, otherwise it is `excluded` with reason
   `不在 route_address / route_address_set 允许进入 TUN 的范围`; an unevaluable
   inclusion set yields `unknown`;
5. otherwise `included`.

An `excluded` or `unknown` IP never reaches `route.rules`: `evalSimAddress`
returns immediately with `status = "tun-excluded"` / `"tun-unknown"`. This is the
"流量走系统路由，不命中任何规则，也不走 final" semantics, and it is why a target
can produce *no* rule answer at all.

## route.rules evaluation

For each IP that enters the pipeline, `simulateRouteRules` walks `route.rules`
top-down and builds the match metadata `{domain, address}`.

**Non-terminal actions are skipped.** `simActionIsFinal` returns false for
`sniff`, `resolve`, `resolve-pre-4_1`, `route-options` and a `bypass` without an
`outbound`; those rules execute and continue matching in sing-box, so they can
neither hit nor block. `route`, `reject`, `hijack-dns` and `bypass` with an
outbound are terminal. A missing `action` defaults to `route`.

**One destination-address group.** Within a rule, `domain`, `domain_suffix`,
`domain_keyword`, `domain_regex`, `ip_cidr`, `ip_is_private` and `rule_set`
references all fold into a single OR-ed "destination" evaluation
(`evalSimDefaultRule`). That mirrors sing-box, where the sniffed domain and the
destination IP live in the same destination-address group; a rule carrying both
`domain_suffix` and `ip_cidr` hits if *either* matches
(`TestSimulateRulesDomainAndIPShareDestinationGroup`). Rule-set entries are
evaluated with the same dual metadata, so a domain resolving into a bucket's IP
range matches that bucket.

**Tri-state logic.** Every condition evaluates to `triTrue`, `triFalse` or
`triUnknown` (`joinEvalAnd` / `joinEvalOr` / `invertEval`). `unknown` absorbs
through AND/OR and survives `invert`. Unknowns arise from:

- connection conditions that are not modelled — `port`, `protocol`,
  `source_ip_cidr`, `inbound`, `process_name`, etc. Any rule key that is neither
  a target key nor a known action/option key (`simNonConditionKeys`) counts as
  a connection condition and is listed in the blocker reason
  (`还需满足连接条件：port`);
- an invalid `domain_regex` or `ip_cidr` literal;
- a rule-set that cannot be loaded or decompiled.

**Ignored vs blockers vs hit.**

- A rule with **no** target key but with connection conditions is recorded in
  `ignored` and skipped (it cannot be answered from a target). `ip_is_private:
  false` counts as absent, matching sing-box's treatment of false booleans.
- A rule with **no conditions at all** is a genuine match (an unconditional
  `reject` really does fire).
- A rule whose target dimension is satisfied but which also demands connection
  conditions becomes `unknown` → a `blocker` carrying the satisfied evidence.
- The first `triTrue` rule is the hit, and evaluation stops.

Status precedence per IP: any blocker → `uncertain`; else a hit → `hit`; else
`final`. A hit recorded alongside blockers is therefore only a **candidate**
(`可能命中规则 #N`): the blockers ahead of it could still win.

Domain matching follows sing-box: `domain_suffix: ".example.com"` matches strict
subdomains only (not the bare apex), `domain_suffix: "example.com"` matches the
apex and its subdomains, `domain_keyword` is a case-insensitive substring, and
`ip_is_private` mirrors sing-box's `IsPublicAddr` (private, loopback, multicast,
link-local, unspecified are non-public).

## Per-IP aggregation and result statuses

`aggregateSimAddresses` compares the per-IP outcomes (`sameSimOutcome`: status
plus hit index/action/outbound).

- All IPs agree → the top-level status is that outcome, and the evidence and
  rule-set tags of every IP's hit are merged and deduplicated.
- They disagree → `status = "split"`, top-level `hit = null`, `blockers = []`,
  and the per-IP list carries the real answers. This is not a corner case: an
  AAAA record inside a `route_exclude_address` block while the A record is not
  produces exactly this (`TestSimulateRulesSplitAcrossResolvedIPs`,
  `TestSimulateRulesSplitAcrossDifferentHits`).
- `tun-excluded` / `tun-unknown` outcomes clear `hit` and `blockers`.
- `ignored` indices are unioned and sorted; `ruleSetErrors` are deduplicated by
  `tag`+`error`.

Top-level `status` is therefore one of `hit`, `final`, `uncertain`,
`tun-excluded`, `tun-unknown`, `split`, `unresolved`. `totalRules` counts
top-level `route.rules` entries only, and `final` echoes `route.final`.

```mermaid
flowchart TD
  A["target normalized to domain or IP"] --> B{"target kind"}
  B -->|domain| C["nslookup on router loopback 127.0.0.1"]
  C --> D{"A/AAAA addresses"}
  D -->|none| E["status unresolved, no domain-only guess"]
  D -->|deduped, max 64| F["one pass per resolved IP"]
  B -->|ip| F
  F --> G{"TUN inbound present"}
  G -->|no| H["tun not-applicable"]
  G -->|yes| I{"IP in exclusion address or exclusion set"}
  I -->|yes| J["tun excluded, status tun-excluded, route.rules skipped"]
  I -->|unknown| K["tun unknown, status tun-unknown, route.rules skipped"]
  I -->|no| L{"route_address allowlist configured"}
  L -->|not included| J
  L -->|included or no allowlist| M["tun included"]
  H --> N["walk route.rules top-down, first triTrue wins"]
  M --> N
  N --> O["triUnknown rules become blockers, status uncertain"]
  N --> P["no hit and no blocker, status final"]
  O --> R{"all IPs same outcome"}
  P --> R
  J --> R
  K --> R
  R -->|yes| S["top-level hit, final, uncertain, tun-excluded or tun-unknown"]
  R -->|no| T["status split, top-level hit null, per-IP list"]
```

Per-IP evaluation pipeline, from target normalization through aggregation.

## Rule-set loading

`simRuleSetLoader` resolves each `route.rule_set` tag on demand, caching the
evaluation per tag. Contents come from three sources:

| `type` | Source | Guards |
| --- | --- | --- |
| `inline` (or absent) | `rules[]` in the config, or `source.rules` | must be an array, else unknown |
| `remote` | `<bucket>.json` in the current NAS ShareFS, falling back to `<bucket>.srs` | bucket name derived from the URL basename and must match `^(rs-[a-z0-9-]+|bard-domains)$` |
| `local` | `cat` over SSH of a file under the router config directory | path must stay inside the config dir and end in `.json`/`.srs` |

`bucketNameFromRuleSetURL` never fetches the URL: the remote branch only reads
managed buckets from the share, so an arbitrary `rule_set.url` cannot turn the
simulator into an SSRF probe (paths like `../../etc/passwd`, unknown hosts and
non-`.json/.srs` suffixes are rejected — `TestBucketNameFromRuleSetURL`).
`safeRouterRuleSetPath` resolves relative paths against the directory of
`routerConfigPath()`, cleans the result and rejects anything outside that
directory or with control characters (`TestSafeRouterRuleSetPath`).

When non-inline data starts with the `SRS` magic, `decompileRuleSetBytes` writes
it to a temp file and runs the **local** sing-box (`SINGBOX`, default
`/usr/local/bin/sing-box`) with `rule-set decompile`, with a 30 s timeout; the
decompiled JSON must be an object with a `rules[]` array. Both the raw and
decompiled payloads are capped at 16 MB.

A bucket's inner rules are OR-ed: the first definite match supplies the evidence
(prefixed with `rule_set=<tag> · rules[i]`), otherwise collected unknowns make
the reference unknown, otherwise it is false. Any load failure — undeclared tag,
missing NAS file, SSH read error, decompile failure, unsupported type — records
a `ruleSetErrors` entry and evaluates to `unknown`, which is what turns a later
otherwise-certain hit into `uncertain` (`TestSimulateRulesRuleSetSources`,
`TestSimulateRulesStripsInlineBinaryRuleSetError`).

Note the loader is created **per IP** (once for the TUN check and once for the
rule walk), so a domain with many A/AAAA records multiplies NAS reads and SSH
`cat` calls; the response's `ms` field reflects that.

## Read-only guarantee

Simulation never mutates anything:

- no write path exists in `rules_simulate.go` / `rules_sim_match.go`; the only
  remote commands issued are `nslookup` and `cat`, both read-only;
- the config text is only JSON-parsed in memory — the draft is never staged,
  saved or applied, and the router config is never rewritten or restarted (the
  only local write is the temp file used for `.srs` decompilation, removed on
  return);
- the console's `simulateRules()` call is a plain POST; nothing is persisted, and
  the rules table stays editable and unchanged.

The config-apply flow is a separate path: see
[Router Config Apply](../workflows/router-config-apply.md).

## Console integration

`RuleSimulator` (`web/console/src/app/rule-simulator.ts` + `.html`) sits directly
above `app-rule-order` in the rules sub-tab of `backend-pane`. It receives
`[doc]` = the working document (`draft ?? baseDoc`), `[backend]` and `[dirty]`,
and emits `markChange`.

- **Source badge**: the header shows `当前草稿（未保存）` when a draft exists,
  otherwise `当前已保存配置`; the footer repeats the basis
  (`按当前草稿模拟（尚未生效）` / `按已保存配置模拟`) from `resultDirty`.
- **Submission**: the panel posts `JSON.stringify(doc.root)` as `config`, shows a
  loading state, and discards stale responses with a sequence counter.
- **Verdict rendering**: per-status blocks for `hit`, `final`, `uncertain`
  (candidate hit or no candidate, plus a blocker list), `tun-excluded`, `split`,
  `unresolved` and `tun-unknown`; a DNS/TUN context chip row; evidence chips with
  `rule_set=…` tags (the redundant prefix is stripped from evidence lines); and a
  per-IP panel showing each address's `tun` state and status. Blocker rows show
  the missing condition and the target conditions already satisfied.
- **Row highlighting**: `markChange` emits `{index, uncertain}` only when the
  result carries a top-level `hit` *and* the document has not changed since the
  request. `RuleOrder` applies `sim-hit` (green) and, when
  `uncertain === true`, `sim-uncertain` (amber) to the matching row
  (`web/console/src/app/rule-order.html`, styled in `web/console/src/styles.css`).
  `split`, `tun-excluded`, `tun-unknown` and `unresolved` results have no
  top-level hit, so they highlight nothing — the divergence lives in the per-IP
  panel instead.
- **Invalidation**: changing the input clears the result immediately; a new
  config document (staged draft, save, cancel) marks the displayed result stale,
  shows `配置已改动，下面是改动前的结果`, and emits `markChange(null)` so the row
  highlight disappears; switching backend or global key resets everything
  (`simMark` is also cleared in `backend-pane`'s backend effect). A stale result
  is never re-highlighted — the user must re-run the simulation.

`RouterService.simulateRules()` and the `RuleSimResult` / `RuleSimHit` /
`RuleSimBlocker` / `RuleSimDNS` / `RuleSimTUNInfo` / `RuleSimAddressResult`
interfaces in `web/console/src/app/router.service.ts` mirror the Go `simResult`
JSON shape field for field, including the status unions (`hit | final |
uncertain | tun-excluded | split | unresolved | tun-unknown` at the top level and
`hit | final | uncertain | tun-excluded | tun-unknown` per address).

## Focused tests

`service/rules_sim_match_test.go` exercises the pure layer through injected
`simDeps` (in-memory share/local maps, stubbed resolver):

- target normalization (`TestParseSimTarget`);
- end-to-end order, `final`, logical `and`/`or`, `invert`, `ip_is_private`,
  bare-IP `ip_cidr`, inline/local/remote rule-set sources, non-terminal actions,
  unconditional `reject`, ignored connection-only rules, blockers and
  `uncertain` (`TestSimulateRulesEndToEnd`, `TestSimulateRulesOrderAndFinal`,
  `TestSimulateRulesLogicalAndInvert`, `TestSimulateRulesIPPrivateAndBareCIDR`,
  `TestSimulateRulesRuleSetSources`,
  `TestSimulateRulesUnconditionalFinalAndNonFinal`,
  `TestSimulateRulesUncertainOtherConditions`,
  `TestSimulateRulesRemoteEvidenceAndIgnored`,
  `TestSimulateRulesIgnoresFalseTargetFlag`);
- DNS-driven behaviour: resolved IP hitting an `ip_cidr` rule, domain and IP in
  one destination group, TUN address exclusion, `route_exclude_address_set`
  exclusion, `route_address` allowlist, `split` across resolved IPs (both
  TUN-divergent and different-hit variants), and `unresolved` on DNS failure
  (`TestSimulateRulesResolvedDomainMatchesIP`,
  `TestSimulateRulesDomainAndIPShareDestinationGroup`,
  `TestSimulateRulesTUNExcludedByAddress`,
  `TestSimulateRulesTUNExcludedByRuleSet`,
  `TestSimulateRulesSplitAcrossResolvedIPs`,
  `TestSimulateRulesSplitAcrossDifferentHits`,
  `TestSimulateRulesDNSFailureIsUnresolved`,
  `TestSimulateRulesTUNRouteAddressAllowlist`);
- `.srs` decompile failure becoming a blocker, response JSON flattening, and the
  BusyBox `nslookup` parser (`TestSimulateRulesStripsInlineBinaryRuleSetError`,
  `TestRuleSimResponseFlattensResultJSON`, `TestParseNSLookupAddresses`);
- bucket-URL and local-path guards (`TestBucketNameFromRuleSetURL`,
  `TestSafeRouterRuleSetPath`).

The console has no spec files; the frontend is verified by build plus manual
browser checks (recorded in [`docs/plan-rule-simulator.md`](../../docs/plan-rule-simulator.md),
which also lists live-router spot checks: `chatgpt.com` → a single `rs-openai`
hit, `www.aliyun.com` → `tun-excluded`, `www.bilibili.com` → `split`).

## Related pages

- [Angular Console Architecture](../architecture/console-frontend.md) — where the
  simulator panel and rules table live.
- [Service Modules](../architecture/service-modules.md) — backend module map.
- [Rule-Set Bucket Model](rule-set-buckets.md) — bucket naming, `.json`/`.srs`
  pairing, and the shadow-bucket ordering semantics the simulator reproduces.
- [Router Config Apply](../workflows/router-config-apply.md) — the write path the
  simulator deliberately does not touch.
