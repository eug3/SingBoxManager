/**
 * subscribe-graph-model.ts — 「订阅制作」竖向三层图（计算机 → 共享规则 → 共享节点）的纯逻辑。
 *
 * 与「流向」tab 同一套视觉语言：三层 = 流向的 ①设备 / ③规则集(桶) / ④分组 / ⑤节点，
 * 只是改成竖向。数据来源有两处：
 *   · 共享规则池 + 共享节点池：页面上直接画出来（没生成预览也能看池里有什么）；
 *   · 订阅配置预览：有的话就叠加「这条规则/这个节点有没有被写进订阅」的高亮。
 *
 * 规则一层画的是 **rule_set 桶方块**（一个桶一格，同流向 ③），桶上面再按「共享规则组」聚成卡片（同流向 ④）。
 */

import { AnyObj } from './config-ops';
import { asArray, asObj, cmpName, fitText, groupBadge, protoBadge, protoTint, str } from './flow-types';

export interface SubGraphRule {
  key: string;
  /** 共享规则组名（= 出口 tag） */
  group: string;
  /** 该组引用的 rule_set 桶 */
  buckets: string[];
  /** 该组在订阅配置里是否存在（生成预览后才有意义） */
  inConfig: boolean;
  /** 该组的出口节点 tag（按配置或草稿 members） */
  members: string[];
  tip: string;
}

export interface SubGraphNode {
  key: string;
  tag: string;
  type: string;
  server: string;
  /** 池内 id（勾选用） */
  id: string;
  kind: 'outbound' | 'endpoint';
  /** 是否已勾选进订阅 */
  selected: boolean;
  /** 订阅配置里实际存在（生成预览后才有意义；未生成时等于 selected） */
  inConfig: boolean;
  /** 哪些共享规则组能走到这个节点（按配置里的分组展开；无配置时回退到 members） */
  viaGroups: string[];
  tip: string;
}

export interface SubGraphInput {
  /** 共享规则池：[{group, refs}] */
  rules: { group: string; refs: string[] }[];
  /** 共享节点池：[{id, tag, kind, node}] */
  nodes: { id: string; tag: string; kind: 'outbound' | 'endpoint'; node: AnyObj }[];
  /** 已勾选的池节点 id */
  selectedIds: ReadonlySet<string>;
  /** 生成预览后的订阅配置（可空） */
  config: AnyObj | null;
  /** config 为空时的回退：各分组的出口 tag（来自草稿，保证预览图始终有 组→出口 连线） */
  members?: { group: string; nodes: string[] }[];
}

export interface SubGraph {
  rules: SubGraphRule[];
  nodes: SubGraphNode[];
  /** 订阅里出现、但规则池没登记过的桶（模板自带的 rule_set） */
  extraBuckets: string[];
  stats: { rules: number; buckets: number; nodes: number; selected: number; linked: number };
  /** 第二层 ↔ 第三层之间实际连上的 (组, 节点) 对数 */
  links: { group: string; node: string }[];
}

function ruleSetOf(r: AnyObj): string[] {
  const v = r['rule_set'];
  const out: string[] = [];
  if (typeof v === 'string' && v.trim()) out.push(v.trim());
  for (const t of asArray(v).map(str).filter(Boolean)) if (!out.includes(t)) out.push(t);
  return out;
}

/** 订阅配置里：组 → 递归展开到的叶子出站（深度≤3，防环） */
function groupLeaves(tag: string, byTag: Map<string, AnyObj>, depth: number, seen: Set<string>): string[] {
  if (depth > 3 || seen.has(tag)) return [];
  seen.add(tag);
  const o = byTag.get(tag);
  if (!o) return [];
  const type = str(o['type']).toLowerCase();
  if (type === 'selector' || type === 'urltest') {
    const out: string[] = [];
    for (const m of asArray(o['outbounds']).map(str)) {
      for (const x of groupLeaves(m, byTag, depth + 1, seen)) if (!out.includes(x)) out.push(x);
    }
    return out;
  }
  return [tag];
}

/** 组在配置里引用的全部 rule_set（含逻辑规则嵌套，深度≤2） */
function ruleSetsOfGroup(group: string, rules: AnyObj[], depth = 0): string[] {
  const out: string[] = [];
  for (const r of rules) {
    if (str(r['outbound']) !== group) continue;
    for (const t of ruleSetOf(r)) if (!out.includes(t)) out.push(t);
    if (depth < 2) {
      for (const sub of asArray(r['rules'])) {
        const s = asObj(sub);
        if (!s) continue;
        for (const t of ruleSetsOfGroup(group, [s], depth + 1)) if (!out.includes(t)) out.push(t);
      }
    }
  }
  return out;
}

export function buildSubscribeGraph(input: SubGraphInput): SubGraph {
  const cfg = input.config;
  const outbounds = cfg && Array.isArray(cfg['outbounds']) ? (cfg['outbounds'] as AnyObj[]) : [];
  const byTag = new Map<string, AnyObj>();
  for (const o of outbounds) {
    const t = str(o?.['tag']).trim();
    if (t) byTag.set(t, o as AnyObj);
  }
  const routeRules =
    cfg && Array.isArray((cfg['route'] as AnyObj | undefined)?.['rules'])
      ? ((cfg['route'] as AnyObj)['rules'] as AnyObj[])
      : [];

  // ── 第二层：共享规则（组 → 桶）──
  const rules: SubGraphRule[] = [];
  const knownBuckets = new Set<string>();
  for (const r of [...input.rules].sort((a, b) => cmpName(a.group, b.group))) {
    const group = str(r.group).trim();
    if (!group) continue;
    const buckets = [...new Set((r.refs ?? []).map(str).filter(Boolean))];
    for (const b of buckets) knownBuckets.add(b);
    const inConfig = byTag.has(group);
    // 配置里这个组实际挂的桶（模板自带、池里没登记的也在这里出现）
    const cfgBuckets = cfg ? ruleSetsOfGroup(group, routeRules) : [];
    const draftMembers = (input.members ?? []).find((m) => m.group === group)?.nodes ?? [];
    const memberNodes = cfg
      ? [...new Set([...groupLeaves(group, byTag, 0, new Set()), ...draftMembers])]
      : [...draftMembers];
    for (const b of cfgBuckets) knownBuckets.add(b);
    const extra = cfgBuckets.filter((b) => !buckets.includes(b));
    rules.push({
      key: `rule:${group}`,
      group,
      buckets: cfg ? [...buckets, ...extra] : buckets,
      inConfig,
      members: memberNodes,
      tip: [
        `共享规则 ${group}`,
        buckets.length ? `规则集 ${buckets.join('、')}` : '没有规则集',
        extra.length ? `订阅里另有 ${extra.join('、')}` : '',
        cfg ? (inConfig ? '已写进订阅' : '订阅里没有这个分组') : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
  }

  // 订阅里出现、但共享规则池没登记过的桶（模板自带）
  const poolGroups = new Set(rules.map((r) => r.group));
  const extraBuckets: string[] = [];
  if (cfg) {
    for (const r of routeRules) {
      const g = str(r['outbound']);
      if (poolGroups.has(g)) continue;
      for (const t of ruleSetOf(r)) if (!extraBuckets.includes(t)) extraBuckets.push(t);
    }
  }

  // ── 第三层：共享节点 ──
  const nodes: SubGraphNode[] = [];
  for (const n of [...input.nodes].sort((a, b) => cmpName(a.tag, b.tag))) {
    const type = str(n.node?.['type']).toLowerCase();
    if (!type || type === 'direct' || type === 'block' || type === 'dns' || type === 'selector' || type === 'urltest') continue;
    const selected = input.selectedIds.has(n.id);
    const inConfig = cfg ? byTag.has(n.tag) : selected;
    const viaGroups = rules
      .filter((r) => (cfg ? r.inConfig : true) && r.members.includes(n.tag))
      .map((r) => r.group);
    nodes.push({
      key: `node:${n.kind}:${n.tag}`,
      tag: n.tag,
      type,
      server: str(n.node?.['server']),
      id: n.id,
      kind: n.kind,
      selected,
      inConfig,
      viaGroups,
      tip: [
        `${n.tag}`,
        `${protoBadge(type)}${n.kind === 'endpoint' ? '（endpoint）' : ''} · ${str(n.node?.['server']) || '—'}`,
        selected ? '已勾选' : '未勾选',
        cfg ? (inConfig ? '已写进订阅' : '订阅里没有') : '',
        viaGroups.length ? `经 ${viaGroups.join('、')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
  }

  // ── 连线：组 → 节点 ──
  const links: { group: string; node: string }[] = [];
  for (const r of rules) {
    if (cfg && !r.inConfig) continue;
    const leaves = cfg ? groupLeaves(r.group, byTag, 0, new Set()) : r.members;
    for (const n of nodes) if (leaves.includes(n.tag)) links.push({ group: r.group, node: n.tag });
  }

  const allBuckets = new Set<string>([...rules.flatMap((r) => r.buckets), ...extraBuckets]);
  return {
    rules,
    nodes,
    extraBuckets,
    stats: {
      rules: rules.length,
      buckets: allBuckets.size,
      nodes: nodes.length,
      selected: nodes.filter((n) => n.selected).length,
      linked: links.length,
    },
    links,
  };
}

/** 规则组卡的显示名（同流向 ④：fitText 截断） */
export function ruleCardLabel(group: string): string {
  return fitText(group, 18);
}

/** 分组徽标：selector=手动 / urltest=延迟排序；没配置时按名字猜（同流向） */
export function ruleCardBadge(group: string, cfg: AnyObj | null): string {
  const o = cfg && Array.isArray(cfg['outbounds'])
    ? (cfg['outbounds'] as AnyObj[]).find((x) => str(x?.['tag']) === group)
    : undefined;
  if (o) return groupBadge(group, str(o['type']));
  return '';
}

export { protoTint, fitText, protoBadge };
