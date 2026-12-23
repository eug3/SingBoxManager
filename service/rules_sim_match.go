package main

// rules_sim_match.go — 规则命中模拟的纯匹配逻辑。
//
// 口径：域名先用路由当前 DNS 解析成 IP；每个解析 IP 先过 TUN 入站的
// route_exclude_address / route_exclude_address_set（以及可选的 route_address 白名单）。
// 被 TUN 排除的 IP 根本不会进入 sing-box，也不会命中 route.rules；其余 IP 以
// 「域名 + 该目的 IP」同时参与 route.rules 匹配（对齐 sniff 后 sing-box 的 metadata）。
// 不猜端口 / 入站 / 协议等连接信息；带这些条件的规则若在目标维度已满足，记为
// “无法确认”并在结果里列出。sniff / resolve / route-options 等非终态动作继续向下匹配。
//
// 匹配字段与 sing-box 对齐：domain / domain_suffix / domain_keyword /
// domain_regex / ip_cidr / ip_is_private / rule_set / logical / invert。
// 规则桶内容由 rules_simulate.go 的 loader 提供（remote 读 NAS，local 读路由）。

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

type triState uint8

const (
	triFalse triState = iota
	triTrue
	triUnknown
)

// simTarget 是规整后的模拟目标；Kind 为 domain 或 ip。
type simTarget struct {
	Kind   string
	Value  string
	Domain string
	Addr   netip.Addr
}

type simRuleSetError struct {
	Tag   string `json:"tag"`
	Error string `json:"error"`
}

type simDNSInfo struct {
	Queried   bool     `json:"queried"`
	Server    string   `json:"server,omitempty"`
	Addresses []string `json:"addresses"`
	Error     string   `json:"error,omitempty"`
}

type simTUNInfo struct {
	Present             bool     `json:"present"`
	Tags                []string `json:"tags,omitempty"`
	Tag                 string   `json:"tag,omitempty"`
	AutoRoute           bool     `json:"autoRoute,omitempty"`
	ExcludeAddressCount int      `json:"excludeAddressCount"`
	ExcludeSetCount     int      `json:"excludeSetCount"`
	IncludeAddressCount int      `json:"includeAddressCount,omitempty"`
	IncludeSetCount     int      `json:"includeSetCount,omitempty"`
}

// simAddressResult 是单个解析 IP 的 TUN 判断与路由结果。
// Tun: included（进入 TUN）/ excluded（被 TUN 排除）/ unknown / not-applicable（无 TUN 入站）。
// Status 额外使用 tun-excluded / tun-unknown。
type simAddressResult struct {
	Address   string        `json:"address"`
	Tun       string        `json:"tun"`
	TunReason string        `json:"tunReason,omitempty"`
	Status    string        `json:"status"`
	Hit       *simSelection `json:"hit,omitempty"`
	Blockers  []simBlocker  `json:"blockers,omitempty"`
}

type simBlocker struct {
	Index    int      `json:"index"`
	Action   string   `json:"action,omitempty"`
	Outbound string   `json:"outbound,omitempty"`
	Reason   string   `json:"reason"`
	Evidence []string `json:"evidence,omitempty"`
}

type simSelection struct {
	Index    int      `json:"index"`
	Action   string   `json:"action,omitempty"`
	Outbound string   `json:"outbound,omitempty"`
	RuleSets []string `json:"ruleSets,omitempty"`
	Evidence []string `json:"evidence,omitempty"`
}

// simResult 是 POST /router/rules/simulate 的业务结果。
// Status: hit=确定命中；final=确定未命中并走 final；uncertain=有无法仅凭目标判定的前置规则。
type simResult struct {
	Target        string             `json:"target"`
	TargetKind    string             `json:"targetKind"`
	Status        string             `json:"status"`
	Hit           *simSelection      `json:"hit,omitempty"`
	Final         string             `json:"final"`
	Blockers      []simBlocker       `json:"blockers"`
	Ignored       []int              `json:"ignored"`
	TotalRules    int                `json:"totalRules"`
	RuleSetErrors []simRuleSetError  `json:"ruleSetErrors,omitempty"`
	DNS           simDNSInfo         `json:"dns"`
	TUN           simTUNInfo         `json:"tun"`
	Addresses     []simAddressResult `json:"addresses"`
}

// simEval 是三值求值结果；Evidence 是命中的可读依据，Reasons 是无法判定的原因。
type simEval struct {
	State    triState
	Evidence []string
	Reasons  []string
}

// simDeps 让纯模拟逻辑与 NAS / SSH 解耦（单测直接注入内存数据）。
type simDeps struct {
	readShare func(name string) ([]byte, error)
	readLocal func(path string) ([]byte, error)
	decompile func(srs []byte) ([]byte, error)
	resolve   func(domain string) ([]netip.Addr, error)
	dnsServer string
}

// parseSimTarget 把输入规整为域名或 IP。同时容忍粘贴 URL（取 hostname）。
func parseSimTarget(raw string) (simTarget, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return simTarget{}, errors.New("请输入域名或 IP")
	}
	if strings.Contains(s, "://") {
		u, err := url.Parse(s)
		if err != nil || u.Hostname() == "" {
			return simTarget{}, fmt.Errorf("无法从输入中识别域名或 IP：%s", raw)
		}
		s = u.Hostname()
	}
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
		s = strings.TrimSuffix(strings.TrimPrefix(s, "["), "]")
	}
	if addr, err := netip.ParseAddr(s); err == nil {
		return simTarget{Kind: "ip", Value: addr.String(), Addr: addr}, nil
	}
	// 域名统一小写、去掉根点后再校验。
	s = strings.TrimPrefix(s, ".")
	s = strings.TrimSuffix(s, ".")
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "" {
		return simTarget{}, errors.New("请输入域名或 IP")
	}
	if err := validateSimDomain(s); err != nil {
		return simTarget{}, err
	}
	return simTarget{Kind: "domain", Value: s, Domain: s}, nil
}

func validateSimDomain(s string) error {
	if len(s) > 253 {
		return fmt.Errorf("不是有效的域名或 IP：域名过长")
	}
	labels := strings.Split(s, ".")
	for _, label := range labels {
		if label == "" || len(label) > 63 {
			return fmt.Errorf("不是有效的域名或 IP：%s", s)
		}
		for i, r := range label {
			if r > unicode.MaxASCII {
				return fmt.Errorf("不是有效的域名或 IP：%s", s)
			}
			ok := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_'
			if !ok {
				return fmt.Errorf("不是有效的域名或 IP：%s", s)
			}
			if (i == 0 || i == len(label)-1) && !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')) {
				return fmt.Errorf("不是有效的域名或 IP：%s", s)
			}
		}
	}
	return nil
}

type simRouteOutcome struct {
	status        string
	hit           *simSelection
	blockers      []simBlocker
	ignored       []int
	ruleSetErrors []simRuleSetError
}

type simAddressEval struct {
	simAddressResult
	ignored       []int
	ruleSetErrors []simRuleSetError
}

// simulateRules 解析配置并执行模拟。域名输入在 deps.resolve 存在时先用真实 DNS
// 解析，再逐 IP 检查 TUN 排除；deps.resolve 为 nil 只用于纯规则单测的兼容路径。
func simulateRules(configText, rawTarget string, deps simDeps) (*simResult, error) {
	target, err := parseSimTarget(rawTarget)
	if err != nil {
		return nil, err
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(configText), &cfg); err != nil {
		return nil, fmt.Errorf("解析配置失败: %w", err)
	}
	route, _ := cfg["route"].(map[string]any)
	if route == nil {
		route = map[string]any{}
	}
	rules := mapList(route["rules"])
	ruleSetDefs := mapList(route["rule_set"])
	tun := buildSimTUNContext(cfg, ruleSetDefs)
	res := &simResult{
		Target: target.Value, TargetKind: target.Kind, Final: strOf(route["final"]),
		Blockers: []simBlocker{}, Ignored: []int{}, TotalRules: len(rules),
		DNS: simDNSInfo{Addresses: []string{}}, TUN: tun.info, Addresses: []simAddressResult{},
	}

	if target.Kind == "domain" && deps.resolve != nil {
		res.DNS.Queried = true
		res.DNS.Server = deps.dnsServer
		ips, derr := deps.resolve(target.Domain)
		ips = uniqueSimAddrs(ips)
		if derr != nil || len(ips) == 0 {
			if derr != nil {
				res.DNS.Error = derr.Error()
			} else {
				res.DNS.Error = "DNS 没有返回 A/AAAA 地址"
			}
			res.Status = "unresolved"
			return res, nil
		}
		for _, ip := range ips {
			res.DNS.Addresses = append(res.DNS.Addresses, ip.String())
		}
		evals := make([]simAddressEval, 0, len(ips))
		for _, ip := range ips {
			evals = append(evals, evalSimAddress(tun, ruleSetDefs, deps, route, "domain", target.Domain, ip))
		}
		aggregateSimAddresses(res, evals)
		return res, nil
	}

	if target.Kind == "ip" {
		ev := evalSimAddress(tun, ruleSetDefs, deps, route, "ip", "", target.Addr)
		aggregateSimAddresses(res, []simAddressEval{ev})
		return res, nil
	}

	// 兼容单测的纯规则路径：没有 DNS 回调时只用输入的域名做目标字段匹配。
	out := simulateRouteRules(route, ruleSetDefs, target, deps)
	applySimOutcome(res, out)
	return res, nil
}

// simulateRouteRules 对单个 metadata（域名 + 目的 IP）按 route.rules 顺序求值。
func simulateRouteRules(route map[string]any, ruleSetDefs []map[string]any, meta simTarget, deps simDeps) simRouteOutcome {
	ld := newSimRuleSetLoader(ruleSetDefs, meta, deps)
	out := simRouteOutcome{blockers: []simBlocker{}, ignored: []int{}}
	for i, rule := range mapList(route["rules"]) {
		action, outbound := simRuleAction(rule)
		// 非终态动作不会决定最终走哪个出口；只按目标字段模拟时直接跳过。
		if !simActionIsFinal(action, outbound) {
			continue
		}
		// 完全没有目标条件、只依赖端口/入站/协议等连接字段的规则不参与本次模拟。
		// 无条件规则例外：它确实会直接命中（例如没有条件的 reject）。
		if !simRuleHasTarget(rule) && len(simOtherConditionKeys(rule)) > 0 {
			out.ignored = append(out.ignored, i)
			continue
		}
		ev := evalSimRule(rule, meta, ld)
		switch ev.State {
		case triFalse:
			continue
		case triUnknown:
			reason := strings.Join(uniqueStrings(ev.Reasons), "；")
			if reason == "" {
				reason = "需要额外的连接信息"
			}
			out.blockers = append(out.blockers, simBlocker{
				Index: i, Action: action, Outbound: outbound,
				Reason: reason, Evidence: uniqueStrings(ev.Evidence),
			})
		case triTrue:
			evidence := uniqueStrings(ev.Evidence)
			if len(evidence) == 0 {
				evidence = []string{"无条件匹配"}
			}
			out.hit = &simSelection{
				Index: i, Action: action, Outbound: outbound,
				RuleSets: ruleSetRefs(rule["rule_set"]), Evidence: evidence,
			}
		}
		if out.hit != nil {
			break
		}
	}
	switch {
	case len(out.blockers) > 0:
		out.status = "uncertain"
	case out.hit != nil:
		out.status = "hit"
	default:
		out.status = "final"
	}
	if len(ld.errs) > 0 {
		out.ruleSetErrors = append([]simRuleSetError(nil), ld.errs...)
	}
	return out
}

func applySimOutcome(res *simResult, out simRouteOutcome) {
	res.Status, res.Hit, res.Blockers = out.status, out.hit, out.blockers
	res.Ignored = out.ignored
	res.RuleSetErrors = out.ruleSetErrors
	if res.Blockers == nil {
		res.Blockers = []simBlocker{}
	}
	if res.Ignored == nil {
		res.Ignored = []int{}
	}
}

func evalSimAddress(tun *simTUNContext, ruleSetDefs []map[string]any, deps simDeps, route map[string]any, kind, domain string, ip netip.Addr) simAddressEval {
	tunState, tunReason, tunErrs := tun.check(ip, ruleSetDefs, deps)
	out := simAddressEval{
		simAddressResult: simAddressResult{
			Address: ip.String(), Tun: tunState, TunReason: tunReason, Blockers: []simBlocker{},
		},
		ruleSetErrors: append([]simRuleSetError(nil), tunErrs...),
	}
	switch tunState {
	case "excluded":
		out.Status = "tun-excluded"
		return out
	case "unknown":
		out.Status = "tun-unknown"
		return out
	}
	meta := simTarget{Kind: kind, Value: ip.String(), Domain: domain, Addr: ip}
	ro := simulateRouteRules(route, ruleSetDefs, meta, deps)
	out.Status, out.Hit, out.Blockers = ro.status, ro.hit, ro.blockers
	out.ignored = ro.ignored
	out.ruleSetErrors = append(out.ruleSetErrors, ro.ruleSetErrors...)
	if out.Blockers == nil {
		out.Blockers = []simBlocker{}
	}
	return out
}

func aggregateSimAddresses(res *simResult, evals []simAddressEval) {
	if len(evals) == 0 {
		return
	}
	res.Addresses = make([]simAddressResult, 0, len(evals))
	ignoredSet := map[int]bool{}
	var errs []simRuleSetError
	var blockers []simBlocker
	for _, e := range evals {
		res.Addresses = append(res.Addresses, e.simAddressResult)
		for _, idx := range e.ignored {
			ignoredSet[idx] = true
		}
		errs = append(errs, e.ruleSetErrors...)
		blockers = append(blockers, e.Blockers...)
	}
	res.Ignored = res.Ignored[:0]
	for idx := range ignoredSet {
		res.Ignored = append(res.Ignored, idx)
	}
	sort.Ints(res.Ignored)
	res.RuleSetErrors = dedupeSimRuleSetErrors(errs)
	if res.RuleSetErrors == nil {
		res.RuleSetErrors = nil
	}

	first := evals[0].simAddressResult
	same := true
	for _, e := range evals[1:] {
		if !sameSimOutcome(first, e.simAddressResult) {
			same = false
			break
		}
	}
	if !same {
		res.Status, res.Hit, res.Blockers = "split", nil, []simBlocker{}
		return
	}
	res.Status = first.Status
	res.Blockers = mergeSimBlockers(blockers)
	if first.Hit != nil {
		merged := *first.Hit
		merged.Evidence = nil
		merged.RuleSets = nil
		for _, e := range evals {
			if e.Hit == nil {
				continue
			}
			merged.Evidence = append(merged.Evidence, e.Hit.Evidence...)
			merged.RuleSets = append(merged.RuleSets, e.Hit.RuleSets...)
		}
		merged.Evidence = uniqueStrings(merged.Evidence)
		merged.RuleSets = uniqueStrings(merged.RuleSets)
		res.Hit = &merged
	} else {
		res.Hit = nil
	}
	if res.Status == "tun-excluded" || res.Status == "tun-unknown" {
		res.Hit = nil
		res.Blockers = []simBlocker{}
	}
}

func sameSimOutcome(a, b simAddressResult) bool {
	if a.Status != b.Status {
		return false
	}
	if (a.Hit == nil) != (b.Hit == nil) {
		return false
	}
	if a.Hit == nil {
		return true
	}
	return a.Hit.Index == b.Hit.Index && a.Hit.Action == b.Hit.Action && a.Hit.Outbound == b.Hit.Outbound
}

func mergeSimBlockers(items []simBlocker) []simBlocker {
	if len(items) == 0 {
		return []simBlocker{}
	}
	idxByKey := map[string]int{}
	out := make([]simBlocker, 0, len(items))
	for _, b := range items {
		key := fmt.Sprintf("%d\x00%s", b.Index, b.Reason)
		if i, ok := idxByKey[key]; ok {
			out[i].Evidence = uniqueStrings(append(out[i].Evidence, b.Evidence...))
			continue
		}
		idxByKey[key] = len(out)
		b.Evidence = uniqueStrings(b.Evidence)
		out = append(out, b)
	}
	return out
}

func dedupeSimRuleSetErrors(items []simRuleSetError) []simRuleSetError {
	seen := map[string]bool{}
	var out []simRuleSetError
	for _, it := range items {
		key := it.Tag + "\x00" + it.Error
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, it)
	}
	return out
}

func uniqueSimAddrs(in []netip.Addr) []netip.Addr {
	seen := map[netip.Addr]bool{}
	out := make([]netip.Addr, 0, len(in))
	for _, ip := range in {
		if !ip.IsValid() || seen[ip] {
			continue
		}
		seen[ip] = true
		out = append(out, ip)
		if len(out) >= 64 {
			break
		}
	}
	return out
}

// ---- TUN 入站排除 ----

type simPrefixRule struct {
	raw    string
	prefix netip.Prefix
}

type simTUNContext struct {
	info            simTUNInfo
	excludePrefixes []simPrefixRule
	includePrefixes []simPrefixRule
	excludeSets     []string
	includeSets     []string
}

func buildSimTUNContext(cfg map[string]any, ruleSetDefs []map[string]any) *simTUNContext {
	ctx := &simTUNContext{info: simTUNInfo{ExcludeAddressCount: 0, ExcludeSetCount: 0}}
	var tuns []map[string]any
	for _, in := range mapList(cfg["inbounds"]) {
		if strings.ToLower(strOf(in["type"])) == "tun" {
			tuns = append(tuns, in)
			ctx.info.Tags = append(ctx.info.Tags, strOf(in["tag"]))
		}
	}
	if len(tuns) == 0 {
		return ctx
	}
	ctx.info.Present = true
	selected := tuns[0]
	for _, in := range tuns {
		if boolOf(in["auto_route"]) {
			selected = in
			break
		}
	}
	ctx.info.Tag = strOf(selected["tag"])
	ctx.info.AutoRoute = boolOf(selected["auto_route"])

	addPrefixes := func(dst *[]simPrefixRule, keys []string) int {
		n := 0
		for _, key := range keys {
			for _, raw := range stringList(selected[key]) {
				n++
				p, err := parseSimPrefix(raw)
				if err == nil {
					*dst = append(*dst, simPrefixRule{raw: raw, prefix: p})
				}
			}
		}
		return n
	}
	ctx.info.ExcludeAddressCount = addPrefixes(&ctx.excludePrefixes,
		[]string{"route_exclude_address", "inet4_route_exclude_address", "inet6_route_exclude_address"})
	ctx.info.IncludeAddressCount = addPrefixes(&ctx.includePrefixes,
		[]string{"route_address", "inet4_route_address", "inet6_route_address"})
	ctx.excludeSets = stringList(selected["route_exclude_address_set"])
	ctx.includeSets = stringList(selected["route_address_set"])
	ctx.info.ExcludeSetCount = len(ctx.excludeSets)
	ctx.info.IncludeSetCount = len(ctx.includeSets)
	return ctx
}

// check 返回该目的 IP 是否进入 TUN 以及原因。route_address / route_address_set
// 非空时是白名单：不在其中同样不会进 TUN。
func (tc *simTUNContext) check(ip netip.Addr, ruleSetDefs []map[string]any, deps simDeps) (state, reason string, errs []simRuleSetError) {
	if tc == nil || !tc.info.Present {
		return "not-applicable", "未配置 TUN 入站", nil
	}
	for _, p := range tc.excludePrefixes {
		if p.prefix.Contains(ip) {
			return "excluded", "命中 route_exclude_address " + p.raw, nil
		}
	}
	var ld *simRuleSetLoader
	if len(tc.excludeSets)+len(tc.includeSets) > 0 {
		ld = newSimRuleSetLoader(ruleSetDefs, simTarget{Kind: "ip", Value: ip.String(), Addr: ip}, deps)
	}
	var unknownReasons []string
	for _, tag := range tc.excludeSets {
		ev := ld.evalSet(tag)
		if ev.State == triTrue {
			return "excluded", "命中 route_exclude_address_set " + tag, ld.errs
		}
		if ev.State == triUnknown {
			unknownReasons = append(unknownReasons, "route_exclude_address_set "+tag+"："+strings.Join(ev.Reasons, "；"))
		}
	}
	if len(unknownReasons) > 0 {
		return "unknown", strings.Join(unknownReasons, "；"), ld.errs
	}
	if tc.info.IncludeAddressCount > 0 || tc.info.IncludeSetCount > 0 {
		included := false
		for _, p := range tc.includePrefixes {
			if p.prefix.Contains(ip) {
				included = true
				break
			}
		}
		if !included {
			for _, tag := range tc.includeSets {
				ev := ld.evalSet(tag)
				if ev.State == triTrue {
					included = true
					break
				}
				if ev.State == triUnknown {
					unknownReasons = append(unknownReasons, "route_address_set "+tag+"："+strings.Join(ev.Reasons, "；"))
				}
			}
		}
		if !included {
			if len(unknownReasons) > 0 {
				if ld != nil {
					errs = ld.errs
				}
				return "unknown", strings.Join(unknownReasons, "；"), errs
			}
			if ld != nil {
				errs = ld.errs
			}
			return "excluded", "不在 route_address / route_address_set 允许进入 TUN 的范围", errs
		}
	}
	if ld != nil {
		errs = ld.errs
	}
	return "included", "", errs
}

// ---- 规则求值 ----

type simRuleSetLoader struct {
	defs    map[string]map[string]any
	target  simTarget
	deps    simDeps
	cache   map[string]simEval
	errs    []simRuleSetError
	errSeen map[string]bool
}

func newSimRuleSetLoader(defs []map[string]any, target simTarget, deps simDeps) *simRuleSetLoader {
	m := make(map[string]map[string]any, len(defs))
	for _, d := range defs {
		if tag := strOf(d["tag"]); tag != "" {
			m[tag] = d
		}
	}
	return &simRuleSetLoader{defs: m, target: target, deps: deps, cache: map[string]simEval{}, errSeen: map[string]bool{}}
}

func (l *simRuleSetLoader) recordErr(tag, msg string) {
	key := tag + "\x00" + msg
	if l.errSeen[key] {
		return
	}
	l.errSeen[key] = true
	l.errs = append(l.errs, simRuleSetError{Tag: tag, Error: msg})
}

func (l *simRuleSetLoader) evalSet(tag string) simEval {
	if ev, ok := l.cache[tag]; ok {
		return ev
	}
	ev := l.loadAndEvalSet(tag)
	l.cache[tag] = ev
	return ev
}

func (l *simRuleSetLoader) loadAndEvalSet(tag string) simEval {
	def, ok := l.defs[tag]
	if !ok {
		msg := "未在 route.rule_set 中声明"
		l.recordErr(tag, msg)
		return simUnknown("规则集 " + tag + " " + msg)
	}
	typ := strings.ToLower(strOf(def["type"]))
	if typ == "" {
		typ = "inline"
	}
	var data []byte
	var err error
	var rules []map[string]any
	fromInline := false

	switch typ {
	case "inline":
		rawRules := def["rules"]
		if rawRules == nil {
			if src, ok := def["source"].(map[string]any); ok {
				rawRules = src["rules"]
			}
		}
		arr, ok := rawRules.([]any)
		if !ok {
			msg := "inline 规则集缺少 rules[]"
			l.recordErr(tag, msg)
			return simUnknown("规则集 " + tag + "：" + msg)
		}
		rules = mapList(arr)
		fromInline = true
	case "remote":
		stem, err := bucketNameFromRuleSetURL(strOf(def["url"]))
		if err != nil {
			l.recordErr(tag, err.Error())
			return simUnknown("规则集 " + tag + "：" + err.Error())
		}
		if l.deps.readShare == nil {
			msg := "共享存储不可用，无法读取 NAS 规则桶 " + stem
			l.recordErr(tag, msg)
			return simUnknown("规则集 " + tag + "：" + msg)
		}
		data, err = l.deps.readShare(stem + ".json")
		if err != nil {
			// 兼容只有 .srs 的环境：读取后交给本机 sing-box decompile。
			if alt, aerr := l.deps.readShare(stem + ".srs"); aerr == nil && len(alt) > 0 {
				data, err = alt, nil
			}
		}
		if err != nil {
			msg := fmt.Sprintf("无法读取 NAS 规则桶 %s（%v）", stem, err)
			l.recordErr(tag, msg)
			return simUnknown("规则集 " + tag + "：" + msg)
		}
	case "local":
		path := strOf(def["path"])
		if path == "" {
			msg := "local 规则集缺少 path"
			l.recordErr(tag, msg)
			return simUnknown("规则集 " + tag + "：" + msg)
		}
		if l.deps.readLocal == nil {
			msg := "无法读取路由本地规则集 " + path
			l.recordErr(tag, msg)
			return simUnknown("规则集 " + tag + "：" + msg)
		}
		data, err = l.deps.readLocal(path)
		if err != nil {
			msg := fmt.Sprintf("无法读取路由本地规则集 %s（%v）", path, err)
			l.recordErr(tag, msg)
			return simUnknown("规则集 " + tag + "：" + msg)
		}
	default:
		msg := "不支持的规则集类型 " + typ
		l.recordErr(tag, msg)
		return simUnknown("规则集 " + tag + "：" + msg)
	}

	if !fromInline {
		// SRS 二进制（.srs 或误读二进制）交给本机 sing-box decompile。
		if len(data) >= 3 && string(data[:3]) == "SRS" {
			if l.deps.decompile == nil {
				msg := "规则集是二进制 .srs，但未配置解码器"
				l.recordErr(tag, msg)
				return simUnknown("规则集 " + tag + "：" + msg)
			}
			decoded, err := l.deps.decompile(data)
			if err != nil {
				msg := "解码 .srs 失败：" + err.Error()
				l.recordErr(tag, msg)
				return simUnknown("规则集 " + tag + "：" + msg)
			}
			data = decoded
		}
		parsed, err := parseSimRuleSetJSON(data)
		if err != nil {
			msg := err.Error()
			l.recordErr(tag, msg)
			return simUnknown("规则集 " + tag + "：" + msg)
		}
		rules = parsed
	}

	// 规则桶内多条规则是 OR；取第一条确定命中的规则作为依据。
	unknowns := make([]simEval, 0, 2)
	for i, r := range rules {
		ev := evalSimRule(r, l.target, l)
		if ev.State == triTrue {
			ev.Evidence = prefixed(ev.Evidence, fmt.Sprintf("rule_set=%s · rules[%d]", tag, i))
			ev.Reasons = nil
			return ev
		}
		if ev.State == triUnknown {
			unknowns = append(unknowns, ev)
		}
	}
	if len(unknowns) > 0 {
		return simUnknownEval(unknowns, fmt.Sprintf("rule_set=%s", tag))
	}
	return simEval{State: triFalse}
}

func parseSimRuleSetJSON(data []byte) ([]map[string]any, error) {
	var doc map[string]any
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("解析规则集失败: %w", err)
	}
	arr, ok := doc["rules"].([]any)
	if !ok {
		return nil, errors.New("规则集缺少 rules[]")
	}
	return mapList(arr), nil
}

func simUnknown(reason string) simEval {
	return simEval{State: triUnknown, Reasons: []string{reason}}
}

func simUnknownEval(evals []simEval, prefix string) simEval {
	out := simEval{State: triUnknown}
	for _, e := range evals {
		out.Reasons = append(out.Reasons, e.Reasons...)
		out.Evidence = append(out.Evidence, e.Evidence...)
	}
	out.Reasons = uniqueStrings(out.Reasons)
	out.Evidence = prefixed(uniqueStrings(out.Evidence), prefix)
	return out
}

// evalSimRule 递归求值一条 route.rules 条目或规则集内的 headless rule。
func evalSimRule(r map[string]any, target simTarget, ld *simRuleSetLoader) simEval {
	typ := strings.ToLower(strOf(r["type"]))
	invert := boolOf(r["invert"])
	if typ == "logical" {
		mode := strings.ToLower(strOf(r["mode"]))
		children := mapList(r["rules"])
		evals := make([]simEval, 0, len(children))
		for _, child := range children {
			evals = append(evals, evalSimRule(child, target, ld))
		}
		var ev simEval
		switch mode {
		case "and":
			ev = joinEvalAnd(evals)
		case "or":
			ev = joinEvalOr(evals)
		default:
			ev = simUnknown("logical 规则的 mode 无效：" + mode)
		}
		if invert {
			ev = invertEval(ev)
		}
		return ev
	}

	ev := evalSimDefaultRule(r, target, ld)
	if invert {
		ev = invertEval(ev)
	}
	return ev
}

func evalSimDefaultRule(r map[string]any, target simTarget, ld *simRuleSetLoader) simEval {
	var destParts []simEval
	hasTarget := simRuleHasTarget(r)

	// 真实 TUN 连接经 sniff 后 metadata 同时带域名（Domain）和目的 IP（Destination）。
	// 因此同一规则的 domain* 与 ip_cidr / ip_is_private 按 sing-box 语义进入同一
	// destination-address 组，组内是 OR：满足域名或满足任意解析 IP 都可命中。
	if target.Domain != "" {
		host := target.Domain
		if vals := stringList(r["domain"]); len(vals) > 0 {
			destParts = append(destParts, evalDomainList(vals, "domain", func(v string) bool {
				return strings.EqualFold(strings.TrimSpace(v), host)
			}))
		}
		if vals := stringList(r["domain_suffix"]); len(vals) > 0 {
			destParts = append(destParts, evalDomainList(vals, "domain_suffix", func(v string) bool {
				return domainSuffixMatch(v, host)
			}))
		}
		if vals := stringList(r["domain_keyword"]); len(vals) > 0 {
			destParts = append(destParts, evalDomainList(vals, "domain_keyword", func(v string) bool {
				return v != "" && strings.Contains(host, strings.ToLower(v))
			}))
		}
		if vals := stringList(r["domain_regex"]); len(vals) > 0 {
			destParts = append(destParts, evalDomainRegexps(vals, host))
		}
	}
	if target.Addr.IsValid() {
		if vals := stringList(r["ip_cidr"]); len(vals) > 0 {
			destParts = append(destParts, evalIPCIDRs(vals, target.Addr))
		}
		if boolOf(r["ip_is_private"]) {
			ev := simEval{State: triFalse}
			if !isPublicSimAddr(target.Addr) {
				ev = simEval{State: triTrue, Evidence: []string{"ip_is_private=true"}}
			}
			destParts = append(destParts, ev)
		}
	}

	refs := ruleSetRefs(r["rule_set"])
	if len(refs) > 0 {
		setEvals := make([]simEval, 0, len(refs))
		for _, tag := range refs {
			setEvals = append(setEvals, ld.evalSet(tag))
		}
		destParts = append(destParts, joinEvalOr(setEvals))
	}

	var dest simEval
	if hasTarget {
		dest = joinEvalOr(destParts)
	} else {
		// 没有目标维度条件时，目标条件视作中性（恒真），由其余条件决定。
		dest = simEval{State: triTrue}
	}

	otherKeys := simOtherConditionKeys(r)
	if len(otherKeys) == 0 {
		return dest
	}
	other := simEval{
		State:   triUnknown,
		Reasons: []string{"还需满足连接条件：" + strings.Join(otherKeys, "、")},
	}
	return joinEvalAnd([]simEval{dest, other})
}

func evalDomainList(vals []string, field string, match func(string) bool) simEval {
	for _, raw := range vals {
		v := strings.TrimSpace(raw)
		if match(v) {
			return simEval{State: triTrue, Evidence: []string{field + "=" + raw}}
		}
	}
	return simEval{State: triFalse}
}

func evalDomainRegexps(vals []string, host string) simEval {
	var reasons []string
	for _, raw := range vals {
		re, err := regexp.Compile(raw)
		if err != nil {
			reasons = append(reasons, "domain_regex 无效："+raw)
			continue
		}
		if re.MatchString(host) {
			return simEval{State: triTrue, Evidence: []string{"domain_regex=" + raw}}
		}
	}
	if len(reasons) > 0 {
		return simEval{State: triUnknown, Reasons: reasons}
	}
	return simEval{State: triFalse}
}

func evalIPCIDRs(vals []string, addr netip.Addr) simEval {
	var reasons []string
	for _, raw := range vals {
		p, err := parseSimPrefix(raw)
		if err != nil {
			reasons = append(reasons, "ip_cidr 无效："+raw)
			continue
		}
		if p.Contains(addr) {
			return simEval{State: triTrue, Evidence: []string{"ip_cidr=" + raw}}
		}
	}
	if len(reasons) > 0 {
		return simEval{State: triUnknown, Reasons: reasons}
	}
	return simEval{State: triFalse}
}

func parseSimPrefix(raw string) (netip.Prefix, error) {
	s := strings.TrimSpace(raw)
	if strings.Contains(s, "/") {
		p, err := netip.ParsePrefix(s)
		if err != nil {
			return netip.Prefix{}, err
		}
		return p.Masked(), nil
	}
	a, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Prefix{}, err
	}
	return netip.PrefixFrom(a, a.BitLen()), nil
}

// domainSuffixMatch 对齐 sing-box 的 domain_suffix：
//   - ".example.com" 只匹配严格子域，不匹配裸的 example.com；
//   - "example.com" 匹配自身和子域。
func domainSuffixMatch(suffix, host string) bool {
	s := strings.ToLower(strings.TrimSpace(suffix))
	if s == "" {
		return false
	}
	if strings.HasPrefix(s, ".") {
		return len(host) > len(s) && strings.HasSuffix(host, s)
	}
	s = strings.TrimSuffix(s, ".")
	return host == s || strings.HasSuffix(host, "."+s)
}

// isPublicSimAddr 对齐 sing-box common/network.IsPublicAddr：
// 私有、回环、组播、链路本地、未指定地址都不算 public。
func isPublicSimAddr(addr netip.Addr) bool {
	return !(addr.IsPrivate() ||
		addr.IsLoopback() ||
		addr.IsMulticast() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsInterfaceLocalMulticast() ||
		addr.IsUnspecified())
}

// ---- 三值逻辑 ----

func joinEvalAnd(evals []simEval) simEval {
	out := simEval{State: triTrue}
	unknown := false
	for _, e := range evals {
		if e.State == triFalse {
			return simEval{State: triFalse}
		}
		if e.State == triUnknown {
			unknown = true
			out.Reasons = append(out.Reasons, e.Reasons...)
		} else {
			out.Evidence = append(out.Evidence, e.Evidence...)
		}
	}
	if unknown {
		out.State = triUnknown
	}
	out.Reasons = uniqueStrings(out.Reasons)
	out.Evidence = uniqueStrings(out.Evidence)
	return out
}

func joinEvalOr(evals []simEval) simEval {
	out := simEval{State: triFalse}
	var unknown []simEval
	for _, e := range evals {
		if e.State == triTrue {
			return simEval{State: triTrue, Evidence: uniqueStrings(e.Evidence)}
		}
		if e.State == triUnknown {
			unknown = append(unknown, e)
		}
	}
	if len(unknown) > 0 {
		out.State = triUnknown
		for _, e := range unknown {
			out.Reasons = append(out.Reasons, e.Reasons...)
			out.Evidence = append(out.Evidence, e.Evidence...)
		}
		out.Reasons = uniqueStrings(out.Reasons)
		out.Evidence = uniqueStrings(out.Evidence)
	}
	return out
}

func invertEval(e simEval) simEval {
	switch e.State {
	case triFalse:
		return simEval{State: triTrue, Evidence: []string{"invert=true（取反后命中）"}}
	case triTrue:
		return simEval{State: triFalse}
	default:
		return simEval{State: triUnknown, Evidence: e.Evidence, Reasons: e.Reasons}
	}
}

// ---- 规则字段解析 / 动作分类 ----

var simTargetKeys = map[string]bool{
	"domain": true, "domain_suffix": true, "domain_keyword": true, "domain_regex": true,
	"ip_cidr": true, "ip_is_private": true, "rule_set": true,
}

// 这些键是动作选项 / 规则控制字段，不是匹配条件。
var simNonConditionKeys = map[string]bool{
	"type": true, "mode": true, "rules": true, "invert": true, "action": true, "outbound": true,
	"method": true, "no_drop": true,
	"override_address": true, "override_port": true, "network_strategy": true,
	"fallback_network_type": true, "fallback_delay": true,
	"udp_disable_domain_unmapping": true, "udp_connect": true, "udp_timeout": true,
	"tls_fragment": true, "tls_fragment_fallback_delay": true, "tls_record_fragment": true,
	"tls_spoof": true, "tls_spoof_method": true,
	"sniffer": true, "timeout": true, "server": true, "strategy": true,
	"disable_cache": true, "disable_optimistic_cache": true, "rewrite_ttl": true, "client_subnet": true,
	"rule_set_ip_cidr_match_source": true, "rule_set_ipcidr_match_source": true,
}

func simRuleHasTarget(r map[string]any) bool {
	if strings.ToLower(strOf(r["type"])) == "logical" {
		for _, child := range mapList(r["rules"]) {
			if simRuleHasTarget(child) {
				return true
			}
		}
		return false
	}
	for _, k := range []string{"domain", "domain_suffix", "domain_keyword", "domain_regex"} {
		if len(stringList(r[k])) > 0 {
			return true
		}
	}
	if len(stringList(r["ip_cidr"])) > 0 || boolOf(r["ip_is_private"]) {
		return true
	}
	if len(ruleSetRefs(r["rule_set"])) > 0 {
		return true
	}
	return false
}

// simOtherConditionKeys 返回规则依赖的、无法仅凭目标确定的匹配键（排序去重）。
func simOtherConditionKeys(r map[string]any) []string {
	set := map[string]bool{}
	collectSimOtherKeys(r, set)
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func collectSimOtherKeys(r map[string]any, set map[string]bool) {
	if strings.ToLower(strOf(r["type"])) == "logical" {
		for _, child := range mapList(r["rules"]) {
			collectSimOtherKeys(child, set)
		}
		return
	}
	for k := range r {
		if simTargetKeys[k] || simNonConditionKeys[k] {
			continue
		}
		set[k] = true
	}
}

// simRuleAction 返回归一化的 action 与 route outbound（缺省 action 按旧写法 route）。
func simRuleAction(r map[string]any) (action, outbound string) {
	action = strings.ToLower(strings.TrimSpace(strOf(r["action"])))
	outbound = strings.TrimSpace(strOf(r["outbound"]))
	if action == "" {
		action = "route"
	}
	return action, outbound
}

// simActionIsFinal 对齐 sing-box：route / reject / hijack-dns / 带 outbound 的 bypass 终止匹配；
// sniff / resolve / route-options / 无 outbound 的 bypass 执行后继续向下匹配。
func simActionIsFinal(action, outbound string) bool {
	switch action {
	case "sniff", "resolve", "resolve-pre-4_1", "route-options":
		return false
	case "bypass":
		return outbound != ""
	default:
		return true
	}
}

// ---- 小工具 ----

func boolOf(v any) bool {
	b, _ := v.(bool)
	return b
}

func mapList(v any) []map[string]any {
	switch x := v.(type) {
	case []any:
		out := make([]map[string]any, 0, len(x))
		for _, it := range x {
			if m, ok := it.(map[string]any); ok {
				out = append(out, m)
			}
		}
		return out
	case []map[string]any:
		return x
	}
	return nil
}

func stringList(v any) []string {
	switch x := v.(type) {
	case string:
		if x == "" {
			return nil
		}
		return []string{x}
	case []any:
		out := make([]string, 0, len(x))
		for _, it := range x {
			if s, ok := it.(string); ok && s != "" {
				out = append(out, s)
			}
		}
		return out
	case []string:
		return x
	}
	return nil
}

func uniqueStrings(xs []string) []string {
	if len(xs) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(xs))
	out := make([]string, 0, len(xs))
	for _, s := range xs {
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func prefixed(xs []string, prefix string) []string {
	if len(xs) == 0 {
		return nil
	}
	out := make([]string, 0, len(xs))
	for _, s := range xs {
		out = append(out, prefix+": "+s)
	}
	return out
}
