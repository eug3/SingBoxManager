/**
 * subscribe-compose-model.ts — 「订阅制作」右侧画布的纯逻辑：把拖进来的共享节点 / 共享规则
 * 与手动添加的分组，组合成一份 sing-box 客户端配置。
 *
 * 草稿（ComposeDraft）= 节点列表 + 分组列表：
 *   · 节点：从左侧「共享节点」拖入（或点＋），是叶子出站；
 *   · 分组：从左侧「共享规则」拖入（带 rule_set 引用），或手动「＋添加分组」；
 *     分组成员 = 拖到该分组卡上的节点 tag（也可引用其它分组）。
 * 组合（composeSubscribeConfig）= 模板底座（log/inbounds/dns/experimental/非 rule_set 规则/内建出站）
 *   + 草稿节点 + 草稿分组 + 分组的 rule_set 路由规则；rule_set 定义按需补齐并清理未引用的（避免 404 启动失败）。
 */

import { AnyObj, ConfigDoc } from './config-ops';
import { ensureRuleSetDefs, inferRuleSetPrefix, pruneRuleSetDefs, ruleSetDefs } from './config-ops';
import { asArray, asObj, str } from './flow-types';

export interface ComposeNode {
  id: string;
  tag: string;
  kind: 'outbound' | 'endpoint';
  node: AnyObj;
}
export interface ComposeGroup {
  tag: string;
  type: 'selector' | 'urltest';
  members: string[];
  ruleSets: string[];
}
export interface ComposeDraft {
  nodes: ComposeNode[];
  groups: ComposeGroup[];
}

export const emptyDraft = (): ComposeDraft => ({ nodes: [], groups: [] });

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function ruleSetOf(r: AnyObj): string[] {
  const v = r['rule_set'];
  const out: string[] = [];
  if (typeof v === 'string' && v.trim()) out.push(v.trim());
  for (const t of asArray(v).map(str).filter(Boolean)) if (!out.includes(t)) out.push(t);
  return out;
}

/** 拖入 / 点＋ 一个共享节点：按 tag 去重 */
export function addNode(draft: ComposeDraft, n: ComposeNode): { draft: ComposeDraft; added: boolean; reason?: string } {
  const tag = str(n.tag).trim();
  if (!tag) return { draft, added: false, reason: '节点没有 tag' };
  if (draft.nodes.some((x) => x.tag === tag)) return { draft, added: false, reason: `节点 ${tag} 已在订阅里` };
  if (draft.groups.some((g) => g.tag === tag)) return { draft, added: false, reason: `与分组 ${tag} 重名` };
  return { draft: { ...draft, nodes: [...draft.nodes, { ...clone(n), tag }] }, added: true };
}

/** 成员全部消失后，把没人引用的节点定义从注册表里清掉（节点只能靠分组存在） */
function pruneUnusedNodes(draft: ComposeDraft): ComposeDraft {
  const used = new Set(draft.groups.flatMap((g) => g.members));
  return { ...draft, nodes: draft.nodes.filter((n) => used.has(n.tag)) };
}

/**
 * 把共享节点拖到某个分组卡上 = 该分组多一个出口。
 * 节点定义在草稿里只存一份（注册表），可以被多个分组同时引用。
 */
export function addNodeToGroup(
  draft: ComposeDraft,
  n: ComposeNode,
  groupTag: string,
): { draft: ComposeDraft; ok: boolean; reason?: string } {
  const g = draft.groups.find((x) => x.tag === groupTag);
  if (!g) return { draft, ok: false, reason: `分组 ${groupTag} 不存在` };
  const tag = str(n.tag).trim();
  if (!tag) return { draft, ok: false, reason: '节点没有 tag' };
  if (tag === groupTag) return { draft, ok: false, reason: '节点不能与分组同名' };
  let next = draft;
  if (!next.nodes.some((x) => x.tag === tag)) {
    const r = addNode(next, { ...n, tag });
    if (!r.added) return { draft, ok: false, reason: r.reason };
    next = r.draft;
  }
  const m = addMember(next, groupTag, tag);
  if (!m.ok) return { draft, ok: false, reason: m.reason };
  return { draft: m.draft, ok: true };
}

/** 拖入 / 点＋ 一条共享规则：建分组（或并入已有同名分组的 rule_set） */
export function addRule(draft: ComposeDraft, rule: { group: string; refs: string[] }): { draft: ComposeDraft; added: boolean; reason?: string } {
  const tag = str(rule.group).trim();
  if (!tag) return { draft, added: false, reason: '规则没有组名' };
  const refs = [...new Set((rule.refs ?? []).map(str).filter(Boolean))];
  const hit = draft.groups.find((g) => g.tag === tag);
  if (hit) {
    const merged = [...new Set([...hit.ruleSets, ...refs])];
    return { draft: { ...draft, groups: draft.groups.map((g) => (g.tag === tag ? { ...g, ruleSets: merged } : g)) }, added: true };
  }
  if (draft.nodes.some((n) => n.tag === tag)) return { draft, added: false, reason: `与节点 ${tag} 重名` };
  return { draft: { ...draft, groups: [...draft.groups, { tag, type: 'selector', members: [], ruleSets: refs }] }, added: true };
}

/** 手动添加分组 */
export function addGroup(draft: ComposeDraft, tag: string, type: 'selector' | 'urltest'): { draft: ComposeDraft; ok: boolean; reason?: string } {
  const t = str(tag).trim();
  if (!t) return { draft, ok: false, reason: '分组名不能为空' };
  if (draft.groups.some((g) => g.tag === t)) return { draft, ok: false, reason: `分组 ${t} 已存在` };
  if (draft.nodes.some((n) => n.tag === t)) return { draft, ok: false, reason: `与节点 ${t} 重名` };
  return { draft: { ...draft, groups: [...draft.groups, { tag: t, type, members: [], ruleSets: [] }] }, ok: true };
}

/** 把节点拖到分组卡上 = 加成员（节点须已在草稿里，或是另一个分组） */
export function addMember(draft: ComposeDraft, groupTag: string, memberTag: string): { draft: ComposeDraft; ok: boolean; reason?: string } {
  const g = draft.groups.find((x) => x.tag === groupTag);
  if (!g) return { draft, ok: false, reason: `分组 ${groupTag} 不存在` };
  const m = str(memberTag).trim();
  if (!m) return { draft, ok: false, reason: '成员为空' };
  if (m === groupTag) return { draft, ok: false, reason: '分组不能包含自己' };
  if (g.members.includes(m)) return { draft, ok: false, reason: `${m} 已在分组里` };
  const known = draft.nodes.some((n) => n.tag === m) || draft.groups.some((x) => x.tag === m);
  if (!known) return { draft, ok: false, reason: `先把节点 ${m} 拖进订阅，再加为成员` };
  return { draft: { ...draft, groups: draft.groups.map((x) => (x.tag === groupTag ? { ...x, members: [...x.members, m] } : x)) }, ok: true };
}

export function removeMember(draft: ComposeDraft, groupTag: string, memberTag: string): ComposeDraft {
  const next = { ...draft, groups: draft.groups.map((g) => (g.tag === groupTag ? { ...g, members: g.members.filter((m) => m !== memberTag) } : g)) };
  return pruneUnusedNodes(next);
}

export function removeNode(draft: ComposeDraft, tag: string): ComposeDraft {
  return {
    nodes: draft.nodes.filter((n) => n.tag !== tag),
    groups: draft.groups.map((g) => ({ ...g, members: g.members.filter((m) => m !== tag) })),
  };
}

export function removeGroup(draft: ComposeDraft, tag: string): ComposeDraft {
  return pruneUnusedNodes({
    nodes: draft.nodes,
    groups: draft.groups.filter((g) => g.tag !== tag).map((g) => ({ ...g, members: g.members.filter((m) => m !== tag) })),
  });
}

export function setGroupType(draft: ComposeDraft, tag: string, type: 'selector' | 'urltest'): ComposeDraft {
  return { ...draft, groups: draft.groups.map((g) => (g.tag === tag ? { ...g, type } : g)) };
}

/** 把单个 rule_set 桶拖到分组卡上 = 加入该分组的 rule_set */
export function addRuleSet(draft: ComposeDraft, groupTag: string, bucket: string): { draft: ComposeDraft; ok: boolean; reason?: string } {
  const g = draft.groups.find((x) => x.tag === groupTag);
  if (!g) return { draft, ok: false, reason: `分组 ${groupTag} 不存在` };
  const b = str(bucket).trim();
  if (!b) return { draft, ok: false, reason: '规则集为空' };
  if (g.ruleSets.includes(b)) return { draft, ok: false, reason: `${b} 已在分组里` };
  return { draft: { ...draft, groups: draft.groups.map((x) => (x.tag === groupTag ? { ...x, ruleSets: [...x.ruleSets, b] } : x)) }, ok: true };
}

export function removeRuleSet(draft: ComposeDraft, groupTag: string, bucket: string): ComposeDraft {
  return { ...draft, groups: draft.groups.map((g) => (g.tag === groupTag ? { ...g, ruleSets: g.ruleSets.filter((b) => b !== bucket) } : g)) };
}

export interface ComposeResult {
  ok: boolean;
  config?: AnyObj;
  warnings: string[];
  reason?: string;
}

/** 模板底座 + 草稿 → 客户端配置 */
export function composeSubscribeConfig(template: AnyObj, draft: ComposeDraft, fallbackBase?: string): ComposeResult {
  const warnings: string[] = [];
  if (!template || typeof template !== 'object' || !Array.isArray(template['outbounds'])) {
    return { ok: false, warnings, reason: '模板缺少 outbounds 数组' };
  }
  const base = clone(template);
  const baseOut = (base['outbounds'] as AnyObj[]) ?? [];
  const builtin = baseOut.filter((o) => ['direct', 'block', 'dns'].includes(str(o['type'])));

  // 节点只通过分组存在：只输出被至少一个分组引用的节点定义（同一节点被多个分组引用也只出一次）
  const usedTags = new Set(draft.groups.flatMap((g) => g.members));
  const nodeOut = draft.nodes.filter((n) => usedTags.has(n.tag)).map((n) => ({ ...clone(n.node), tag: n.tag }));
  const groupOut = draft.groups.map((g) => ({ type: g.type, tag: g.tag, outbounds: [...g.members] }));
  const outbounds = [...nodeOut, ...groupOut, ...builtin];
  const tags = new Set(outbounds.map((o) => str(o['tag'])));

  // 分组成员过滤到真实存在的 tag
  for (const g of draft.groups) {
    const bad = g.members.filter((m) => !tags.has(m));
    if (bad.length) warnings.push(`分组 ${g.tag} 的成员不存在：${bad.join('、')}`);
    if (!g.members.length) warnings.push(`分组 ${g.tag} 还没有成员（拖节点到分组卡上）`);
  }
  for (const n of draft.nodes) {
    if (!usedTags.has(n.tag)) warnings.push(`节点 ${n.tag} 未被任何分组引用，已忽略`);
  }

  // rule_set 定义：补齐分组引用的桶，清理未引用的（未引用的远程定义启动时会 404 致命）
  const referenced = [...new Set(draft.groups.flatMap((g) => g.ruleSets))];
  const route = (base['route'] as AnyObj) ?? {};
  base['route'] = route;
  const doc = { root: base } as ConfigDoc;
  if (!inferRuleSetPrefix(doc) && fallbackBase && referenced.length) {
    // 模板（如内置最小模板）没有远程 rule_set 前缀：用存储的公开 rule-set base 合成定义
    const base_url = fallbackBase.endsWith('/') ? fallbackBase : fallbackBase + '/';
    const have = new Set(ruleSetDefs(doc).map((d) => d.tag));
    const rt = (base['route'] as AnyObj);
    let arr = rt['rule_set'];
    if (!Array.isArray(arr)) { arr = []; rt['rule_set'] = arr; }
    for (const t of referenced) {
      if (!have.has(t)) (arr as AnyObj[]).push({ type: 'remote', tag: t, format: 'binary', url: base_url + t + '.srs', update_interval: '1m' });
    }
  } else {
    const ens = ensureRuleSetDefs(doc, referenced);
    if (!ens.ok) return { ok: false, warnings, reason: ens.reason };
  }
  const keep = new Set(referenced);
  const drop = ruleSetDefs(doc).map((d) => d.tag).filter((t) => !keep.has(t));
  if (drop.length) pruneRuleSetDefs(doc, drop);

  // route.rules：模板里非 rule_set 的规则（出口存在或纯 action）保留；rule_set 路由由分组提供
  const tplRules = asArray(route['rules']).map(asObj).filter((r): r is AnyObj => !!r);
  const keptTpl: AnyObj[] = [];
  for (const r of tplRules) {
    if (ruleSetOf(r).length) continue; // 组合接管 rule_set 路由
    const ob = str(r['outbound']);
    const hasAction = !!r['action'];
    if (!ob || tags.has(ob) || hasAction) keptTpl.push(r);
    else warnings.push(`模板规则出口 ${ob} 不在订阅里，已丢弃`);
  }
  const groupRules = draft.groups.filter((g) => g.ruleSets.length).map((g) => ({ rule_set: [...g.ruleSets], outbound: g.tag }));
  route['rules'] = [...keptTpl, ...groupRules];
  const finalTag = str(route['final']);
  route['final'] = tags.has(finalTag) ? finalTag : (draft.groups[0]?.tag ?? 'DIRECT');

  base['outbounds'] = outbounds;
  return { ok: true, config: base, warnings };
}
