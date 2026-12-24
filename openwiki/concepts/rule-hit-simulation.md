---
type: concept
title: Rule Hit Simulation
description: How POST /router/rules/simulate answers "which rule would this domain or IP hit" — real DNS resolution through the router's dnsmasq-to-sing-box chain, three-state TUN exclusion per resolved IP, ordered route.rules evaluation on joint domain+IP metadata, rule_set source loading, tri-value logic for unmodelled connection conditions, multi-IP aggregation, and the console's draft-first input with rule-row highlighting.
tags: [rule-simulation, singbox, routing, tun, dns, tri-state, console]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-24T21:09:18.983Z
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
  - id: openwiki-source-661204de31f49a448950d3d0
    resource: repo://web/console/src/app/config-draft.service.ts
  - id: openwiki-source-8c90f7d0d1ae5e6086d46148
    resource: repo://web/console/src/app/router.service.ts
  - id: openwiki-source-8eadae5ef89ac01c9edc6130
    resource: repo://web/console/src/app/rule-order.html
  - id: openwiki-source-a8de0b344ee1b94debd82756
    resource: repo://web/console/src/app/rule-order.ts
  - id: openwiki-source-8d61837777fc6cc4f2bbb4a6
    resource: repo://web/console/src/app/rule-simulator.ts
  - id: openwiki-source-bafbb2e6aa6c407e50e7735a
    resource: repo://web/console/src/styles.css
generated: { by: "openwiki/0.9.0", at: "2026-12-24T21:09:18.983Z" }
---

# Rule Hit Simulation

`POST /router/rules/simulate` is the read-only "what would this domain or IP
hit?" oracle behind the 「规则命中模拟」 box at the top of each backend's
「规则」 sub-tab. It answers against the **console's current config text**
(unsaved draft preferred), resolves domains with the router's real DNS chain,
decides per resolved IP whether the traffic even enters sing-box through the
TUN inbound, and then walks `route.rules` in order.

The single most important invariant: a resolved IP is never matched by domain
rules alone. Every IP carries **both** the domain and the destination address,
so `domain*` predicates and `ip_cidr` / `ip_is_private` / `rule_set` predicates
in one rule sit in the same destination-address OR group, and rule-set contents
are also evaluated against domain **and** IP fields. Reasoning "this bucket is a
domain bucket, so domain-only testing is enough" produces wrong answers — the
same pitfall that [Rule-Set Bucket Model](rule-set-buckets.md) records for bucket
restructuring.

## Evaluation pipeline

```mermaid
flowchart TD
  REQ["POST /router/rules/simulate with host, target, optional config"] --> NORM["parseSimTarget normalizes to domain or IP"]
  NORM -->|invalid| E400["HTTP 400, no evaluation"]
  NORM --> KIND{"targetKind"}
  KIND -->|ip| PERIP["evalSimAddress for that address"]
  KIND -->|domain| DNS["SSH nslookup on the router against 127.0.0.1"]
  DNS -->|no A or AAAA answer| UNRES["status=unresolved, no domain-only guess"]
  DNS -->|deduped addresses, max 64| PERIP
  PERIP --> TUN{"simTUNContext.check"}
  TUN -->|excluded| TEX["per-IP status=tun-excluded"]
  TUN -->|unknown| TUNK["per-IP status=tun-unknown"]
  TUN -->|included or not-applicable| RULES["scan route.rules top down"]
  RULES --> STATUS["per-IP status: uncertain, hit, or final"]
  TEX --> AGG["aggregateSimAddresses"]
  TUNK --> AGG
  STATUS --> AGG
  AGG -->|all IPs agree| SAME["top-level status from the first IP"]
  AGG -->|any IP differs| SPLIT["status=split, top-level hit cleared"]
```

The diagram shows the request-to-verdict path; DNS failure short-circuits before any rule is touched.

## Entry points and request contract

| Layer | Location |
| --- | --- |
| Route registration | `POST /router/rules/simulate` (`service/main.go`) |
| HTTP + rule-set/DNS I/O | `service/rules_simulate.go` (`handleRouterRulesSimulate`, `resolveRouterDomain`, `readRouterLocalRuleSet`, `decompileRuleSetBytes`) |
| Pure matching logic | `service/rules_sim_match.go` (`simulateRules`, `evalSimAddress`, `simulateRouteRules`, `simTUNContext`, tri-value helpers) |
| Console component | `web/console/src/app/rule-simulator.ts` / `rule-simulator.html` |
| Console HTTP client | `web/console/src/app/router.service.ts` (`simulateRules`) |

- Request body: `{host, target, config?}`. `host` is resolved to a router
  through the normal router-credential gate. `target` is validated by
  `parseSimTarget` **before** any I/O, so a malformed target returns `400` and
  never touches the router.
- When `config` is blank the handler falls back to reading the router's own
  config over SSH (`remoteReadConfig`), and a read failure is reported as `502`.
- Response: `{ok, host, name, ...simResult, ms}` — `simResult` is embedded so its
  fields are flattened at the top level (asserted by
  `TestRuleSimResponseFlattensResultJSON`).
- Side effects: none on configuration. The handler only reads (NAS share, SSH
  `cat` for local rule sets, one `nslookup`); it never writes or restarts, which
  keeps it far cheaper than the
  [Config Apply workflow](../workflows/router-config-apply.md).

### Target normalization

`parseSimTarget` accepts a domain, an IPv4/IPv6 literal (brackets stripped), or
a pasted URL (hostname extracted). Domains are lowercased, leading/trailing dots
removed, and validated label-by-label (≤253 total, ≤63 per label, ASCII
`a-z0-9-_`, alphanumeric at label edges); wildcards and spaces are rejected.
The result is `targetKind` `domain` or `ip` plus the normalized `target`.

## DNS resolution (domains only)

For a domain target, `deps.resolve` runs over SSH on the selected router:

```
nslookup <domain> 127.0.0.1
```

That is the router's live dnsmasq → sing-box DNS path, not the console's or the
99 server's resolver. `parseNSLookupAddresses` ignores the leading `Server:` /
`Address: 127.0.0.1#53` block and only collects `Address:` lines after
`Non-authoritative answer` or `Name:`; addresses are deduped and capped at 64 by
`uniqueSimAddrs`.

If nothing resolves, the response is `status=unresolved` with `dns.queried=true`,
`dns.server` (`路由器 dnsmasq · 127.0.0.1`), `dns.addresses=[]` and `dns.error`
(`域名不存在（NXDOMAIN）` when the output says so, otherwise the cleaned
nslookup message). Crucially this **returns immediately**: no rule walking, no
`final`, no domain-only guess. The console states the same to the user — without
an IP there is no way to judge TUN exclusion or IP rules.

`simulateRules` also keeps a `deps.resolve == nil` branch that evaluates the
domain-only metadata; that path exists for unit tests, not for the HTTP handler.

## TUN exclusion — three states per IP

`buildSimTUNContext` reads `inbounds[]` entries with `type: "tun"` (preferring
the first with `auto_route: true`) and collects the prefix lists
`route_exclude_address` (plus legacy `inet4_route_exclude_address` /
`inet6_route_exclude_address`), `route_address` (plus its legacy pair), and the
rule-set lists `route_exclude_address_set` / `route_address_set`. The counts and
the chosen tag are echoed back as `tun` metadata for the console chips.

`simTUNContext.check` proceeds in this fixed order and returns a state plus a
human-readable `tunReason`:

1. No TUN inbound in the config → `not-applicable` (`未配置 TUN 入站`), and the
   IP proceeds to rule evaluation as if nothing were excluded.
2. Any `route_exclude_address*` prefix contains the IP → `excluded`, reason
   `命中 route_exclude_address <raw>`.
3. Each `route_exclude_address_set` is evaluated as a **pure-IP** rule set loader
   (the metadata passed in has only the address, no domain): `triTrue` →
   `excluded` (`命中 route_exclude_address_set <tag>`); `triUnknown` →
   recorded, checked next.
4. If any unknown exclude-set reason exists → `unknown`.
5. If an include whitelist is configured (any `route_address*` prefix or
   `route_address_set`), the IP must be covered by it; otherwise `excluded` with
   `不在 route_address / route_address_set 允许进入 TUN 的范围`, or `unknown`
   when coverage itself could not be decided.
6. Otherwise `included`.

Per-address status mapping happens in `evalSimAddress`: `excluded` →
`tun-excluded`, `unknown` → `tun-unknown`, and in both cases the address
**skips `route.rules` entirely** — traffic bypassing TUN never reaches sing-box,
so it does not hit a rule and does not fall to `route.final`.

## Ordered `route.rules` evaluation

For an address that enters TUN (or when no TUN inbound exists), `simulateRouteRules`
walks `route.rules` top-down over the joint metadata `{Kind, Domain, Addr}`:

- **Non-final actions are skipped, not reported.** `simActionIsFinal` treats
  `sniff`, `resolve`, `resolve-pre-4_1`, `route-options` and a `bypass` without
  an outbound as pass-through; `route` (also the default when `action` is
  absent), `reject`, `hijack-dns` and a `bypass` carrying an outbound terminate
  matching.
- **Connection-only rules are `ignored`.** A final-action rule that has no target
  keys (`domain`, `domain_suffix`, `domain_keyword`, `domain_regex`, `ip_cidr`,
  `ip_is_private`, `rule_set`) but does carry other condition keys (port,
  protocol, inbound, source addresses, …) is appended to `ignored` and skipped
  without influencing the verdict. A literal `ip_is_private: false` counts as
  absent, matching sing-box, so `{"ip_is_private":false,"port":[443]}` is
  ignored.
- **Unconditional rules genuinely hit.** A rule with neither target nor other
  keys (e.g. a bare `{"action":"reject"}`) evaluates its destination group as
  `triTrue` with evidence `无条件匹配`.
- **First confirmed hit wins.** The loop stops on `triTrue` and records the
  index, action, outbound, referenced `rule_set` tags and readable evidence.

### Destination-address group (the joint domain+IP rule)

`evalSimDefaultRule` builds one OR group from whatever the rule tests in the
destination dimension: the domain predicates (evaluated only when the metadata
carries a domain) plus `ip_cidr` / `ip_is_private` (evaluated only when the
metadata carries an address) plus the referenced rule sets. Because a sniffed
sing-box connection carries both the domain and the destination IP, the walker
mirrors that: `{"domain_suffix":["dual.example"],"ip_cidr":["198.51.100.0/24"]}`
hits for either a matching domain or a matching resolved IP, and a domain that
resolves to a Cloudflare address hits an IP-only bucket such as `rs-cf-ip`.
Rules inside a `rule_set` are evaluated with the same joint metadata, so
rule-set members can match on either dimension.

Domain predicate semantics follow sing-box: `domain_suffix` with a leading dot
(`.example.com`) matches strict subdomains only, without a dot it matches the
apex and subdomains; `domain_keyword` is a literal case-insensitive substring;
`domain_regex` compiles Go regexps and an invalid pattern yields `triUnknown`
rather than a silent `false`; `ip_is_private` uses `isPublicSimAddr` (private,
loopback, multicast, link-local, interface-local multicast and unspecified all
count as non-public).

A rule with target conditions but **no** domain condition contributes nothing
for a domain-less (pure IP) target: the destination group is an empty OR, i.e.
`triFalse`.

### Tri-value logic and connection conditions

Every predicate returns `simEval{State: triFalse|triTrue|triUnknown, Evidence, Reasons}`.
`joinEvalAnd` (`false` short-circuits, any `unknown` propagates, evidence is
unioned), `joinEvalOr` (`true` short-circuits, `unknown` propagates only when
nothing is true) and `invertEval` (flips true/false, leaves `unknown` unknown)
implement the logic; `type: "logical"` with `mode: and|or` recurses on nested
rules, and an unrecognized mode is `triUnknown`.

Unmodelled connection conditions (`simOtherConditionKeys` = every key that is
neither a target key nor a declared action/control key such as `action`,
`outbound`, `method`, `override_*`, `sniff*`, `tls_*`, `udp_*`, DNS resolver
options, …) are folded in as a single `triUnknown` reason
`还需满足连接条件：<sorted keys>` joined by `AND` with the destination group.
That yields the two distinct reporting buckets:

- `ignored` — the rule depends **only** on such keys, so it can never be judged
  and must not block the answer; the index list is returned so the console can
  say "N rules depending only on port/inbound/protocol did not participate".
- `blockers` — the target conditions of the rule are **satisfied** but the rule
  still needs connection information. Each blocker carries index, action,
  outbound, `reason` and the already-satisfied `evidence`. A blocker does not
  stop the walk.

### Status precedence and vocabulary

After the walk, `simulateRouteRules` assigns the per-IP status by precedence:

| Status | Meaning as implemented |
| --- | --- |
| `hit` | A final-action rule matched on target conditions and no earlier blocker exists; `hit` names it. |
| `uncertain` | At least one blocker was recorded. `hit`, if present, is only a **candidate** (the rule that would win if the undecidable predecessors do not match); otherwise the outcome would fall through to `final`. |
| `final` | No hit and no blockers → `route.final`. |
| `tun-excluded` | The IP is excluded by TUN; no rule evaluation, no `final`. |
| `tun-unknown` | TUN exclusion could not be decided (e.g. an unreadable `route_exclude_address_set`). Ranked above rule results. |
| `unresolved` | DNS produced no address (domain targets). |
| `split` | Aggregate only: resolved IPs disagree. |

Note the asymmetry: blockers outrank a hit, so `uncertain` is returned even when
a later rule clearly matches; the console renders that as 「可能命中规则 #N」 in
amber and explains that the earlier blockers would change the result if they hit.

## `rule_set` source resolution

`simRuleSetLoader` indexes `route.rule_set[]` by tag (cached per evaluation so a
set is loaded at most once per address) and resolves each reference by `type`:

- `inline` (also the default when `type` is missing): reads `rules[]`, or
  `source.rules`; a missing array is an error.
- `remote`: `bucketNameFromRuleSetURL` takes the URL's base name, requires a
  `.json`/`.srs` extension and a stem matching the managed bucket whitelist
  (`rs-*` or `bard-domains`), then reads `<stem>.json` from the current NAS
  share, falling back to `<stem>.srs`. No arbitrary URL is ever fetched
  server-side. If the bytes start with the `SRS` magic they are decoded by
  `sing-box rule-set decompile` in a temp dir (30 s timeout, 16 MiB cap).
- `local`: `safeRouterRuleSetPath` confines `path` to the router config directory
  (`routerConfigDir()`, default `/etc/sing-box`), rejects traversal, control
  characters and any non-`.json`/`.srs` extension, then reads it with SSH
  `cat` (30 s timeout, 16 MiB cap).

Any failure — undeclared tag, unsupported type, missing share, unreadable file,
decompiler error, malformed JSON, missing `rules[]` — is recorded through
`recordErr` as `simRuleSetError{tag, error}` **and** returned as `triUnknown`
with a reason like `规则集 <tag>：<message>`. Those errors surface in
`ruleSetErrors[]` (deduped by tag+message) and, because they are unknown, also
become blockers that push the verdict to `uncertain`. A rule set's rules are
OR-ed: the first confirmed hit is returned with evidence prefixed
`rule_set=<tag> · rules[i]`; otherwise any unknowns are merged; otherwise
`triFalse`.

## Multi-IP aggregation

`aggregateSimAddresses` combines the per-IP results:

- `addresses[]` always carries the per-IP breakdown (`address`, `tun`
  ∈ `included|excluded|unknown|not-applicable`, `tunReason`, `status`, `hit`,
  `blockers`).
- `ignored` is the sorted union over all IPs; `ruleSetErrors` is deduped across
  all IPs.
- If every IP shares the same `status` **and** the same hit
  (index/action/outbound), the top level takes that status and the hit, with
  evidence and rule-set tags unioned across IPs and blockers merged by
  `(index, reason)`.
- As soon as one IP differs, the top-level becomes `split` with `hit` cleared
  and `blockers` emptied, so no single rule row is highlighted; the UI explains
  that the kernel decides by the address the client actually connects to.
- For `tun-excluded` / `tun-unknown` the top-level `hit` is cleared and
  `blockers` emptied as well.

A single-IP target (a raw IP) goes through the same aggregation with one entry,
so a lone excluded IP reports `tun-excluded` at the top level.

## Console side

`app-rule-simulator` sits above `app-rule-order` on the 「规则」 sub-tab of
`backend-pane`, which feeds it `[doc]="workDoc()"` — `ConfigDraftService.draft`
if present, otherwise `baseDoc` — plus `[dirty]="draft.dirty()"`. The badge on
the panel reads 「当前草稿（未保存）」 or 「当前已保存配置」, so the user always
knows which text was simulated.

- **Draft-first input.** `submit()` posts `JSON.stringify(doc.root)` as the
  request's `config`, so simulation runs against the config text the console is
  currently showing (drafts preferred) rather than the router's saved file. That
  is why a user can verify a pending rule reorder before saving.
- **Result → row highlight.** `RuleSimulator` emits `markChange` with
  `{index: hit.index, uncertain: status === 'uncertain'}` only when the result
  has a `hit` and the document is still the one that was simulated; `backend-pane`
  stores it in its `simMark` signal and passes `[simMark]` to `app-rule-order`,
  which adds `sim-hit` (green) or `sim-uncertain` (amber) to the matching `<tr>`.
  `final`, `split`, `tun-excluded`, `tun-unknown` and `unresolved` results emit
  `null`, so nothing is highlighted.
- **Staleness.** If the config document identity changes after a simulation
  (a new draft staged, a save reload, a cancelled draft), the displayed result is
  kept but marked stale, a warning banner appears, and the row highlight is
  cleared until the user re-runs the simulation. Editing the target input clears
  the result outright, switching backend or global key resets everything, and a
  sequence counter discards out-of-order responses.
- **Rendering.** The panel shows DNS/TUN context chips, the status verdict,
  per-status explanations, evidence chips (with the outer `rule_set=…` prefix
  stripped because the tag is already rendered as a chip), the per-IP list, the
  blocker list, and a footer with `totalRules`, the `ignored` count and `ms`.

## Failure modes worth remembering

- A stale header comment in `service/rules_simulate.go` still says the handler
  issues no DNS queries; the handler does perform one `nslookup` per domain
  simulation. Treat the code, not that comment, as the contract.
- `uncertain` with a candidate `hit` is *not* a confirmed hit — do not highlight
  it as final in downstream tooling.
- `ignored` indices are informational; they never change `status`.
- Missing/unreadable rule-set content always degrades to `uncertain` plus a
  `ruleSetErrors` entry, never to a silent `false`.
- Ports, protocols, inbound tags, source addresses/ports, process identity and
  Clash mode are not modelled at all; anything depending on them can only be
  ignored or reported as a blocker.

## Related pages

- [Console Frontend Architecture](../architecture/console-frontend.md) — where `rule-simulator` / `rule-order` live in the Angular console.
- [Service Modules](../architecture/service-modules.md) — the HTTP surface this endpoint belongs to.
- [Rule-Set Bucket Model](rule-set-buckets.md) — bucket whitelist and the domain+IP dual-dimension equivalence rule.
- [Router Config Apply Workflow](../workflows/router-config-apply.md) — the write path that simulation deliberately avoids.
- [Testing & Verification](../testing/verification.md) — Go suites and the pre-deploy gate.

Focused tests live in `service/rules_sim_match_test.go`: end-to-end rule order and
`final`, remote/local/inline rule-set loading and `ruleSetErrors`, `logical` and
`invert`, `ignored` vs `blockers`, TUN exclusion by address set, by
`route_exclude_address_set` and by the `route_address` allow-list, the joint
domain+IP destination group, `split` across both TUN states and differing hits,
`unresolved` on DNS failure, `parseNSLookupAddresses`, bucket-name and local-path
validation, and the flattened response JSON.
