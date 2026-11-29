/**
 * config-pool-ops.ts — 共享规则池（组名 → 整套 rule_set 引用）对 ConfigDoc 的读写纯函数。
 */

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
