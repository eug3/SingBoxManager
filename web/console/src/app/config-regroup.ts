/**
 * config-regroup.ts — 规则集与纯条件规则的拆解、合并与重写纯函数。
 */

import { AnyObj, ConfigDoc, ensureRoute, ensureRouteRules, routeRules, ruleSetRefs } from './config-core';

/** 「拆解与合并」弹窗里的一组 = 一条引用 rule_set 的 route.rules 条目 */
export interface RuleSetGroup {
  /** 该规则在 route.rules 里的下标（新增组为 null） */
  index: number | null;
  /** 这组引用指向的出站（分组 / DIRECT / block …） */
  outbound: string;
  /** 这组里引用的桶 tag（拖进拖出的对象） */
  tags: string[];
}

/**
 * 读出「可拆解的分组」：只取引用了 rule_set 的规则。
 * 动作规则（sniff / hijack-dns）、纯条件规则（ip_cidr / port …）不参与拆解合并。
 */
export function ruleSetGroups(doc: ConfigDoc, outbound?: string): RuleSetGroup[] {
  const out: RuleSetGroup[] = [];
  routeRules(doc).forEach((r, i) => {
    if (!r) return;
    const tags = ruleSetRefs(r);
    if (!tags.length) return;
    const ob = String(r['outbound'] ?? '');
    if (outbound !== undefined && ob !== outbound) return;
    out.push({ index: i, outbound: ob, tags });
  });
  return out;
}

/** 弹窗里的一条「纯条件规则」行 */
export interface CondRuleRow {
  index: number;
  outbound: string;
  /** 数组型条件（可合并）：字段名 → 原样值列表（数字仍是数字，CIDR 仍是字符串） */
  arrays: { field: string; values: unknown[] }[];
  /** 标量型条件（原样保留，不参与拖动） */
  scalars: { field: string; value: unknown }[];
  /** 可以参与合并（恰好一个数组字段、没有标量、没有 rule_set / action） */
  mergeable: boolean;
  /** 合并签名：字段集合排序拼串（相同才能合并） */
  sig: string;
}

const ABSENT = new Set(['outbound', 'rule_set', 'action']);

/**
 * 取某个出口下的「纯条件规则」（没有 rule_set、没有 action，只剩条件 + outbound），
 * 值保持原类型（port 等数字数组不会被转成字符串）。
 */
export function condRuleRows(doc: ConfigDoc, outbound?: string): CondRuleRow[] {
  const out: CondRuleRow[] = [];
  routeRules(doc).forEach((r, i) => {
    if (!r || r['rule_set'] || r['action']) return;
    const ob = String(r['outbound'] ?? '');
    if (outbound !== undefined && ob !== outbound) return;
    const arrays: { field: string; values: unknown[] }[] = [];
    const scalars: { field: string; value: unknown }[] = [];
    for (const [k, v] of Object.entries(r)) {
      if (ABSENT.has(k)) continue;
      if (Array.isArray(v)) arrays.push({ field: k, values: [...v] });
      else scalars.push({ field: k, value: v });
    }
    if (!arrays.length && !scalars.length) return;
    arrays.sort((a, b) => a.field.localeCompare(b.field));
    const sig = arrays.map((a) => a.field).join(',');
    out.push({
      index: i,
      outbound: ob,
      arrays,
      scalars,
      mergeable: arrays.length === 1 && scalars.length === 0,
      sig,
    });
  });
  return out;
}

/** 合并两条条件规则的字段（同字段集合才能合并；数组取并集，标量必须相等） */
export function mergeCondData(
  a: AnyObj,
  b: AnyObj,
): { ok: true; merged: AnyObj } | { ok: false; reason: string } {
  const keysA = Object.keys(a).filter((k) => !ABSENT.has(k)).sort();
  const keysB = Object.keys(b).filter((k) => !ABSENT.has(k)).sort();
  if (keysA.join(',') !== keysB.join(',')) {
    return { ok: false, reason: `条件字段不同（${keysA.join('+') || '空'} vs ${keysB.join('+') || '空'}），不能合并` };
  }
  const merged: AnyObj = {};
  for (const k of keysA) {
    const va = a[k];
    const vb = b[k];
    if (Array.isArray(va) && Array.isArray(vb)) {
      const seen = new Set<string>();
      const arr: unknown[] = [];
      for (const x of [...va, ...vb]) {
        const key = JSON.stringify(x);
        if (seen.has(key)) continue;
        seen.add(key);
        arr.push(x);
      }
      merged[k] = arr;
    } else if (JSON.stringify(va) === JSON.stringify(vb)) {
      merged[k] = va;
    } else {
      return { ok: false, reason: `字段 ${k} 的取值不同（${JSON.stringify(va)} vs ${JSON.stringify(vb)}），不能合并` };
    }
  }
  return { ok: true, merged };
}

/** 条件对象是否「实质为空」：没有键，或所有数组都是空数组 */
export function condIsEmpty(cond: AnyObj | null | undefined): boolean {
  if (!cond) return true;
  for (const v of Object.values(cond)) {
    if (Array.isArray(v)) {
      if (v.length) return false;
    } else {
      return false;
    }
  }
  return true;
}

/** 去掉条件里已经拖空的数组字段（保留标量） */
export function tidyCond(cond: AnyObj | null | undefined): AnyObj {
  const out: AnyObj = {};
  for (const [k, v] of Object.entries(cond ?? {})) {
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

/** 弹窗保存用的一行（桶引用 / 条件规则 二选一） */
export interface RegroupRowPlan {
  index: number | null;
  anchor: number;
  outbound: string;
  buckets: string[];
  cond: AnyObj | null;
}

/**
 * 按弹窗结果重写 route.rules：
 *  · index 存在 → 原地替换（保留原规则其它字段；buckets/cond 都空 → 删掉这条规则）；
 *  · index=null → 插在 anchor 之后（buckets/cond 都空 → 不落盘）；
 *  · 未参与的行原样保留。
 */
export function applyRegroupRows(doc: ConfigDoc, rows: RegroupRowPlan[]): void {
  const rules = ensureRouteRules(ensureRoute(doc));
  const byIndex = new Map<number, RegroupRowPlan>();
  for (const r of rows) if (r.index !== null) byIndex.set(r.index, r);
  const inserts = new Map<number, RegroupRowPlan[]>();
  for (const r of rows) {
    if (r.index !== null) continue;
    if (!r.buckets.length && !r.cond) continue;
    const list = inserts.get(r.anchor) ?? [];
    list.push(r);
    inserts.set(r.anchor, list);
  }
  const build = (orig: AnyObj | null, row: RegroupRowPlan): AnyObj | null => {
    const hasCond = !condIsEmpty(row.cond);
    if (row.buckets.length === 0 && !hasCond) return null;
    const next: AnyObj = orig ? { ...orig } : {};
    delete next['rule_set'];
    if (row.buckets.length) next['rule_set'] = [...row.buckets];
    if (hasCond) {
      for (const k of Object.keys(next)) {
        if (k === 'outbound' || k === 'rule_set' || k === 'invert') continue;
        delete next[k];
      }
      Object.assign(next, row.cond!);
    }
    next['outbound'] = row.outbound;
    return next;
  };
  const nextRules: AnyObj[] = [];
  rules.forEach((r, i) => {
    const row = byIndex.get(i);
    if (!row) {
      nextRules.push(r);
    } else {
      const built = build(r, row);
      if (built) nextRules.push(built);
    }
    for (const add of inserts.get(i) ?? []) {
      const built = build(null, add);
      if (built) nextRules.push(built);
    }
  });
  for (const add of inserts.get(-1) ?? []) {
    const built = build(null, add);
    if (built) nextRules.push(built);
  }
  rules.length = 0;
  rules.push(...nextRules);
}
