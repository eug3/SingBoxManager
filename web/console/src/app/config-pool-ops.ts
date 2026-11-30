/**
 * config-pool-ops.ts — 共享规则池（组名 → 整套 rule_set 引用）对 ConfigDoc 的读写纯函数。
 */

import type { AnyObj } from './config-core';
import { ConfigDoc, endpoints, ensureRoute, ensureRouteRules, outbounds, routeRules, ruleSetRefs } from './config-core';

/** 某个出站（组名）下，所有规则引用的 rule_set 并集（按出现顺序去重） */
export function groupRuleRefs(doc: ConfigDoc, group: string): string[] {
  const out: string[] = [];
  for (const r of routeRules(doc)) {
    if (String(r['outbound'] ?? '') !== group) continue;
    for (const s of ruleSetRefs(r)) {
      if (!out.includes(s)) out.push(s);
    }
  }
  return out;
}

/** 有 rule_set 引用的出站（组名）清单：面板左栏用 */
export function groupsWithRuleRefs(doc: ConfigDoc): { group: string; refs: string[]; rules: number }[] {
  const map = new Map<string, { group: string; refs: string[]; rules: number }>();
  for (const r of routeRules(doc)) {
    const g = String(r['outbound'] ?? '');
    const rs = ruleSetRefs(r);
    if (!g || !rs.length) continue;
    const e = map.get(g) ?? { group: g, refs: [], rules: 0 };
    for (const s of rs) {
      if (!e.refs.includes(s)) e.refs.push(s);
    }
    e.rules += 1;
    map.set(g, e);
  }
  return [...map.values()].sort((a, b) => b.refs.length - a.refs.length || a.group.localeCompare(b.group));
}

/**
 * 把「组名」在目标文档里统一成同一套 rule_set 引用（只认同名，出口定义各路由各留）：
 *   · 目标已有 outbound = group 且引用 rule_set 的规则 → 首条保留位置换 refs，其余合并删掉；
 *   · 目标没有这类规则、但有同名出口 → 在 rule_set 块末尾新增一条 `{rule_set: refs, outbound: group}`；
 *   · 带 port / ip_cidr 等条件的例外规则、出口本身、组内节点一律不动。
 */
export function applyGroupRefs(
  doc: ConfigDoc,
  group: string,
  refs: string[],
): {
  ok: boolean;
  reason?: string;
  added: string[];
  removed: string[];
  removedRules: number;
  insertedAt?: number;
} {
  const rules = ensureRouteRules(ensureRoute(doc));
  const hits: number[] = [];
  rules.forEach((r, i) => {
    if (String(r['outbound'] ?? '') !== group) return;
    if (ruleSetRefs(r).length) hits.push(i);
  });
  const target = [...new Set(refs.map(String))];

  if (!hits.length) {
    const tags = new Set([...outbounds(doc), ...endpoints(doc)].map((o) => String(o['tag'] ?? '')));
    tags.add('direct');
    tags.add('block');
    tags.add('dns');
    if (!tags.has(group)) {
      return {
        ok: false,
        reason: `目标路由没有同名出口「${group}」：先在它上面建好同名分组/节点，再来套用`,
        added: [],
        removed: [],
        removedRules: 0,
      };
    }
    let lastRs = -1;
    let lastAction = -1;
    rules.forEach((r, i) => {
      if (ruleSetRefs(r).length) lastRs = i;
      const hasOutbound = typeof r['outbound'] === 'string' && r['outbound'];
      if (!hasOutbound && (r['action'] || r['inbound'])) lastAction = i;
    });
    const at = Math.max(lastRs + 1, lastAction + 1);
    rules.splice(at, 0, { rule_set: target, outbound: group });
    return { ok: true, added: target, removed: [], removedRules: 0, insertedAt: at };
  }

  const before = new Set<string>();
  for (const i of hits) for (const t of ruleSetRefs(rules[i])) before.add(t);
  const added = target.filter((t) => !before.has(t));
  const removed = [...before].filter((t) => !target.includes(t));
  const first = hits[0];
  rules[first]['rule_set'] = target;
  const drop = new Set(hits.slice(1));
  for (let i = rules.length - 1; i >= 0; i -= 1) if (drop.has(i)) rules.splice(i, 1);
  return { ok: true, added, removed, removedRules: hits.length - 1 };
}

/**
 * 「解除应用」：把目标路由上由共享规则挂上去的那条规则撤掉，让这组回到各自独立管理。
 */
export function detachGroupRefs(doc: ConfigDoc, group: string, refs: string[]): { removed: number } {
  const target = [...new Set(refs.map(String))].sort().join('\n');
  let removed = 0;
  const rules = routeRules(doc);
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const r = rules[i];
    if (String(r['outbound'] ?? '') !== group) continue;
    const cur = ruleSetRefs(r);
    if (!cur.length) continue;
    if ([...cur].sort().join('\n') === target) {
      rules.splice(i, 1);
      removed += 1;
    }
  }
  return { removed };
}

/* ────────────────────────────────────────────────────────────────
 * rule_set 定义维护（2026-11-30）
 *
 * 背景：共享规则池只描述「组名 → rule_set 引用」；单路由配置里还有一份
 * `route.rule_set` 定义（tag + url）。规则桶改名/删除后，定义里的 url 会变成 404，
 * 而 sing-box 启动时会**预下载所有定义**（即使没被引用）→ `FATAL initial rule-set: ... 404`；
 * 引用一个未定义的 tag 则 `FATAL rule-set not found`。
 * 这里提供纯函数：推断 URL 前缀、补齐缺失定义、找出失效定义、清理、以及改名同步。
 * ──────────────────────────────────────────────────────────────── */

type RuleDef = { tag: string; url: string; raw: AnyObj };

/** doc.route.rule_set 定义（不存在时返回空数组，不凭空创建） */
export function ruleSetDefs(doc: ConfigDoc): RuleDef[] {
  const route = doc.root['route'];
  if (!route || typeof route !== 'object') return [];
  const arr = (route as AnyObj)['rule_set'];
  if (!Array.isArray(arr)) return [];
  return (arr as AnyObj[])
    .filter((d) => d && typeof d === 'object')
    .map((d) => ({ tag: String(d['tag'] ?? '').trim(), url: String(d['url'] ?? '').trim(), raw: d }));
}

/** 远程定义 url 里的桶名（去掉 .srs/.json 与查询串）；本地路径 / 空 url 返回空串 */
export function ruleSetUrlBucket(def: AnyObj): string {
  const url = String(def['url'] ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return '';
  const path = url.split('?')[0].split('#')[0];
  const base = path.split('/').pop() ?? '';
  return base.replace(/\.(srs|json)$/i, '');
}

/** 从现有远程定义推断「规则路径前缀」（出现次数最多、含结尾 /）；推断不出返回空串 */
export function inferRuleSetPrefix(doc: ConfigDoc): string {
  const counts = new Map<string, number>();
  for (const d of ruleSetDefs(doc)) {
    if (!/^https?:\/\//i.test(d.url)) continue;
    const idx = d.url.lastIndexOf('/');
    if (idx < 0) continue;
    const prefix = d.url.slice(0, idx + 1);
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  let best = '';
  let bestN = 0;
  for (const [p, n] of counts) {
    if (n > bestN) {
      best = p;
      bestN = n;
    }
  }
  return best;
}

/** rules 里被引用到的 rule_set tag 集合 */
export function referencedRuleSetTags(doc: ConfigDoc): string[] {
  const set = new Set<string>();
  for (const r of routeRules(doc)) for (const t of ruleSetRefs(r)) set.add(t);
  return [...set];
}

/**
 * 补齐 refs 的 rule_set 定义：缺失的按 `前缀 + tag + .srs` 生成
 * `{type:"remote", tag, format:"binary", url, update_interval:"1m"}`（与现网定义同形）。
 */
export function ensureRuleSetDefs(
  doc: ConfigDoc,
  refs: readonly string[],
): { ok: boolean; added: string[]; prefix: string; reason?: string } {
  const have = new Set(ruleSetDefs(doc).map((d) => d.tag));
  const want = [...new Set(refs.map(String))].filter((t) => t && !have.has(t));
  const prefix = inferRuleSetPrefix(doc);
  if (!want.length) return { ok: true, added: [], prefix };
  if (!prefix) {
    return {
      ok: false,
      added: [],
      prefix,
      reason: '配置里没有可推断的规则路径前缀（没有任何远程 rule_set url），无法自动补定义，请先在配置里加一条 remote rule_set',
    };
  }
  const route = ensureRoute(doc);
  let arr = route['rule_set'];
  if (!Array.isArray(arr)) {
    arr = [];
    route['rule_set'] = arr;
  }
  for (const t of want) {
    (arr as AnyObj[]).push({
      type: 'remote',
      tag: t,
      format: 'binary',
      url: `${prefix}${t}.srs`,
      update_interval: '1m',
    });
  }
  return { ok: true, added: want, prefix };
}

/** 失效定义：远程 url 的桶名不在 knownBuckets 里（本地路径的定义不参与判定） */
export function staleRuleSetDefs(
  doc: ConfigDoc,
  knownBuckets: ReadonlySet<string>,
): { tag: string; bucket: string }[] {
  const out: { tag: string; bucket: string }[] = [];
  for (const d of ruleSetDefs(doc)) {
    const bucket = ruleSetUrlBucket(d.raw);
    if (bucket && !knownBuckets.has(bucket)) out.push({ tag: d.tag, bucket });
  }
  return out;
}

/** 删除指定 tag 的 rule_set 定义，返回删掉条数 */
export function pruneRuleSetDefs(doc: ConfigDoc, tags: readonly string[]): number {
  const route = doc.root['route'] as AnyObj | undefined;
  if (!route || typeof route !== 'object') return 0;
  const arr = route['rule_set'];
  if (!Array.isArray(arr)) return 0;
  const drop = new Set(tags.map(String));
  const before = arr.length;
  const kept = (arr as AnyObj[]).filter((d) => !drop.has(String(d?.['tag'] ?? '')));
  route['rule_set'] = kept;
  return before - kept.length;
}

/**
 * 改名同步：把定义里 `tag === from` 的定义改成 `to`（url 里的文件名一起换），
 * 并把 rules 里引用 `from` 的地方改成 `to`。返回改动计数。
 */
export function retagRuleSetDefs(doc: ConfigDoc, from: string, to: string): { defs: number; refs: number } {
  const src = String(from ?? '').trim();
  const dst = String(to ?? '').trim();
  if (!src || !dst || src === dst) return { defs: 0, refs: 0 };
  let defs = 0;
  const prefix = inferRuleSetPrefix(doc);
  for (const d of ruleSetDefs(doc)) {
    if (d.tag !== src) continue;
    d.raw['tag'] = dst;
    const bucket = ruleSetUrlBucket(d.raw);
    if (bucket === src) {
      d.raw['url'] = prefix ? `${prefix}${dst}.srs` : d.url.replace(/[^/]*$/, `${dst}.srs`);
    }
    defs += 1;
  }
  let refs = 0;
  for (const r of routeRules(doc)) {
    const cur = ruleSetRefs(r);
    if (!cur.includes(src)) continue;
    const next = cur.map((t) => (t === src ? dst : t));
    r['rule_set'] = next;
    refs += 1;
  }
  return { defs, refs };
}

/** 统计某 tag 在配置里的定义数与被引用规则数（改名前的只读扫描用） */
export function countRuleSetRefs(doc: ConfigDoc, tag: string): { defs: number; refs: number } {
  const t = String(tag ?? '').trim();
  if (!t) return { defs: 0, refs: 0 };
  const defs = ruleSetDefs(doc).filter((d) => d.tag === t).length;
  let refs = 0;
  for (const r of routeRules(doc)) if (ruleSetRefs(r).includes(t)) refs += 1;
  return { defs, refs };
}

/**
 * 把「失效定义」的引用从规则里摘掉（用户明确选择"忽略失效引用"时才用）：
 *   · 规则 rule_set 数组里去掉这些 tag；
 *   · 去掉后既没有 rule_set、也没有其它匹配条件的规则（只剩 outbound/action）一并删除。
 * 返回改动计数。不做这一步的话，失效定义被引用 → sing-box 启动 `rule-set not found` 必炸。
 */
export function dropBrokenRuleSetRefs(
  doc: ConfigDoc,
  tags: readonly string[],
): { rulesTouched: number; rulesRemoved: number } {
  const drop = new Set(tags.map(String).filter(Boolean));
  if (!drop.size) return { rulesTouched: 0, rulesRemoved: 0 };
  const rules = ensureRouteRules(ensureRoute(doc));
  let rulesTouched = 0;
  let rulesRemoved = 0;
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const r = rules[i];
    const cur = ruleSetRefs(r);
    const next = cur.filter((t) => !drop.has(t));
    if (next.length === cur.length) continue;
    // 只剩 outbound/action 这类非匹配键的规则 → 摘掉引用后就是空规则，直接删
    const hasOtherMatcher = Object.keys(r).some(
      (k) => !['rule_set', 'outbound', 'action', 'invert', 'type', 'mode', 'description'].includes(k),
    );
    if (!next.length && !hasOtherMatcher) {
      rules.splice(i, 1);
      rulesRemoved += 1;
      continue;
    }
    r['rule_set'] = next;
    rulesTouched += 1;
  }
  return { rulesTouched, rulesRemoved };
}
