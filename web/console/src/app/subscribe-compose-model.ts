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

/**
 * 深度收集任意配置片段里对 rule_set 的引用（rule_set 定义本身有 tag，不会被误收）。
 * 用途：dns.rules / dns 以外的区域也可能引用 route.rule_set 里的定义，
 * 组合时这些定义同样必须保留，否则客户端会报「rule-set not found」起不来。
 */
export function collectRuleSetRefs(node: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(node)) {
    for (const v of node) collectRuleSetRefs(v, out);
    return out;
  }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'rule_set') {
        if (typeof v === 'string' && v.trim()) out.add(v.trim());
        else if (Array.isArray(v)) for (const t of v) if (typeof t === 'string' && t.trim()) out.add(t.trim());
        continue;
      }
      collectRuleSetRefs(v, out);
    }
  }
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

/**
 * 把草稿里的节点定义换成共享池里的当前版本（同源：池是节点信息的唯一出口）。
 *
 * 用途：编辑一份已保存的订阅时，文件里的节点定义是当时的快照；
 * 若池里已有同名节点，应以池为准，否则「改了池 → 编辑订阅再保存」会把旧值又写回去。
 * 池里没有的 tag 必须从画布节点定义里移除（只保留在分组成员里），这样画布/预览图才会按
 * 「缺失成员」标红；否则节点定义还留在草稿里，会被误认为可用节点，且生成时还会写进订阅。
 */
export function applyPoolToDraft(
  draft: ComposeDraft,
  poolNodes: { id: string; tag: string; kind: 'outbound' | 'endpoint'; node: AnyObj }[],
): { draft: ComposeDraft; refreshed: number; missing: string[] } {
  const byTag = new Map(poolNodes.map((n) => [n.tag, n]));
  let refreshed = 0;
  const missing: string[] = [];
  const nodes: ComposeNode[] = [];
  for (const n of draft.nodes) {
    const p = byTag.get(n.tag);
    if (!p) {
      missing.push(n.tag);
      continue;
    }
    refreshed++;
    nodes.push({ id: p.id, tag: n.tag, kind: p.kind, node: { ...clone(p.node), tag: n.tag } });
  }
  return { draft: { nodes, groups: draft.groups }, refreshed, missing };
}

/**
 * 生成后的「能不能启动」自检：把 sing-box 会当场报错的引用断链提前找出来。
 *
 * 目前覆盖（都是真实踩过的坑）：
 *   · rule_set 被引用但 route.rule_set 里没有定义 → initialize router/dns: rule-set not found: X
 *   · dns.rules[].server / dns.final 指向不存在的 dns server tag
 *   · route.final / route.rules[].outbound / 分组成员 指向不存在的出站 tag
 *   · dns.server.detour 指向不存在的出站
 * 返回结构：errors 是「启动必失败」，warnings 是「能用但可能有副作用」。
 */
export function validateSubscribeConfig(cfg: AnyObj): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const outbounds = asArray(cfg['outbounds']).map(asObj).filter((o): o is AnyObj => !!o);
  const outTags = new Set(outbounds.map((o) => str(o['tag'])).filter(Boolean));
  const route = asObj(cfg['route']) ?? {};
  const defs = asArray(route['rule_set']).map(asObj).filter((d): d is AnyObj => !!d);
  const defTags = new Set(defs.map((d) => str(d['tag'])).filter(Boolean));

  // ① 任何位置引用到的 rule_set 都要有定义
  const missingSets = new Set<string>();
  const walk = (node: unknown, where: string): void => {
    if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, `${where}[${i}]`));
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'rule_set') {
        const refs = typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
        for (const t of refs) if (!defTags.has(t)) missingSets.add(`${t}（${where}）`);
        continue;
      }
      walk(v, `${where}.${k}`);
    }
  };
  walk(route['rules'] ?? [], 'route.rules');
  walk(cfg['dns'] ?? {}, 'dns');
  if (missingSets.size) {
    for (const m of missingSets) errors.push(`rule_set 没有定义却被引用：${m} → 客户端启动会报 rule-set not found`);
  }

  // ② dns 的 server / final / detour 引用
  const dns = asObj(cfg['dns']) ?? {};
  const dnsTags = new Set(asArray(dns['servers']).map(asObj).filter(Boolean).map((d) => str(d!['tag'])).filter(Boolean));
  for (const [i, sv] of asArray(dns['servers']).entries()) {
    const o = asObj(sv);
    if (!o) continue;
    const detour = str(o['detour']);
    if (detour && !outTags.has(detour)) errors.push(`dns.servers[${i}] 的 detour 出站不存在：${detour}`);
  }
  for (const [i, r] of asArray(dns['rules']).entries()) {
    const o = asObj(r);
    if (!o) continue;
    const srv = str(o['server']);
    if (srv && !dnsTags.has(srv)) errors.push(`dns.rules[${i}] 指向不存在的 DNS 服务器：${srv}`);
  }
  const dnsFinal = str(dns['final']);
  if (dnsFinal && !dnsTags.has(dnsFinal)) errors.push(`dns.final 指向不存在的 DNS 服务器：${dnsFinal}`);

  // ③ route 的出口引用
  const finalTag = str(route['final']);
  if (finalTag && !outTags.has(finalTag)) errors.push(`route.final 指向不存在的出站：${finalTag}`);
  const walkOut = (node: unknown, where: string): void => {
    if (Array.isArray(node)) { node.forEach((v, i) => walkOut(v, `${where}[${i}]`)); return; }
    if (!node || typeof node !== 'object') return;
    const o = node as AnyObj;
    const ob = str(o['outbound']);
    if (ob && !outTags.has(ob)) errors.push(`${where} 的 outbound 不存在：${ob}`);
    if (Array.isArray(o['rules'])) walkOut(o['rules'], `${where}.rules`);
  };
  walkOut(route['rules'] ?? [], 'route.rules');

  // ④ 分组成员
  for (const o of outbounds) {
    const members = asArray(o['outbounds']).map(str).filter(Boolean);
    for (const m of members) if (!outTags.has(m)) errors.push(`分组 ${str(o['tag']) || '(无 tag)'} 的成员不存在：${m}`);
  }

  // ⑤ 轻量提醒
  if (!defs.length) warnings.push('模板里没有任何 rule_set 定义');
  return { ok: errors.length === 0, errors, warnings };
}

/** 把模板里的分组并进现有草稿：只补草稿里没有的分组（同名分组保留用户在画布上的改动）。
 * 用于「换了模板 → 按模板把缺的分组建出来」，避免模板 route 里的出口因为画布没有同名分组而被丢弃。
 * poolNodes 给了的话，组员里能对上共享节点的，顺手把节点定义也加进草稿（画布上就是可用节点）。
 */
export function mergeTemplateGroups(
  draft: ComposeDraft,
  config: AnyObj,
  poolNodes: { id: string; tag: string; kind: 'outbound' | 'endpoint'; node: AnyObj }[] = [],
): { draft: ComposeDraft; addedGroups: string[]; addedNodes: string[]; warnings: string[] } {
  const parsed = draftFromConfig(config);
  const poolByTag = new Map(poolNodes.map((n) => [n.tag, n]));
  const haveGroups = new Set(draft.groups.map((g) => g.tag));
  const haveNodes = new Set(draft.nodes.map((n) => n.tag));
  const addedGroups: string[] = [];
  const addedNodes: string[] = [];
  const groups = [...draft.groups];
  const nodes = [...draft.nodes];

  for (const g of parsed.draft.groups) {
    if (haveGroups.has(g.tag)) continue;
    // 组员里能对上共享节点的先补节点定义；对不上的保留（画布标红），用户再拖节点替换
    for (const m of g.members) {
      if (haveNodes.has(m)) continue;
      const pn = poolByTag.get(m);
      if (!pn) continue;
      nodes.push({ id: pn.id, tag: pn.tag, kind: pn.kind, node: pn.node });
      haveNodes.add(m);
      addedNodes.push(m);
    }
    groups.push({ tag: g.tag, type: g.type, members: [...g.members], ruleSets: [...g.ruleSets] });
    haveGroups.add(g.tag);
    addedGroups.push(g.tag);
  }
  return {
    draft: { nodes, groups },
    addedGroups,
    addedNodes,
    warnings: parsed.warnings,
  };
}

/**
 * 从一份已保存的订阅配置反推画布草稿（「就着已有订阅修改」用）。
 *
 * 口径与 composeSubscribeConfig 对称：
 *   · 分组 = type 为 selector/urltest 的出站；
 *   · 组员 = 该出站的 outbounds 列表（节点 tag 或其它分组 tag）；
 *   · 组的 in 规则集 = route.rules 里 outbound 指向该组（含一层逻辑规则嵌套）的 rule_set；
 *   · 节点定义 = 其余出站（排除 direct/block/dns），且只保留被某个分组引用到的。
 * 反推不出来的（未被任何分组引用的节点、模板自有出站）给 warning，不静默丢。
 */
export function draftFromConfig(
  config: AnyObj,
  opts: { poolNodeTags?: ReadonlySet<string> } = {},
): { draft: ComposeDraft; warnings: string[] } {
  const warnings: string[] = [];
  const outbounds = asArray(config['outbounds']).map(asObj).filter((o): o is AnyObj => !!o);
  const byTag = new Map<string, AnyObj>();
  for (const o of outbounds) {
    const t = str(o['tag']).trim();
    if (t) byTag.set(t, o);
  }
  const route = asObj(config['route']) ?? {};
  const rules = asArray(route['rules']).map(asObj).filter((r): r is AnyObj => !!r);

  const ruleSetsOfGroup = (group: string, list: AnyObj[], depth = 0): string[] => {
    const out: string[] = [];
    for (const r of list) {
      if (str(r['outbound']) !== group) continue;
      for (const t of ruleSetOf(r)) if (!out.includes(t)) out.push(t);
      if (depth < 2) {
        for (const sub of asArray(r['rules'])) {
          const s2 = asObj(sub);
          if (!s2) continue;
          for (const t of ruleSetsOfGroup(group, [s2], depth + 1)) if (!out.includes(t)) out.push(t);
        }
      }
    }
    return out;
  };

  const groups: ComposeGroup[] = [];
  for (const o of outbounds) {
    const type = str(o['type']).toLowerCase();
    if (type !== 'selector' && type !== 'urltest') continue;
    const tag = str(o['tag']).trim();
    if (!tag) continue;
    const members = [...new Set(asArray(o['outbounds']).map(str).filter(Boolean))];
    groups.push({ tag, type: type === 'urltest' ? 'urltest' : 'selector', members, ruleSets: ruleSetsOfGroup(tag, rules) });
  }

  const usedByGroup = new Set(groups.flatMap((g) => g.members));
  const nodes: ComposeNode[] = [];
  for (const o of outbounds) {
    const type = str(o['type']).toLowerCase();
    if (type === 'selector' || type === 'urltest') continue;
    const tag = str(o['tag']).trim();
    if (!tag) continue;
    if (type === 'direct' || type === 'block' || type === 'dns') continue;
    if (!usedByGroup.has(tag)) {
      warnings.push(`出站 ${tag} 没有被任何分组引用，画布里会忽略它`);
      continue;
    }
    // 指定了共享池时，只有池里存在的节点才作为画布节点；其余留作「缺失成员」（画布标红，等用户拖入）
    if (opts.poolNodeTags && !opts.poolNodeTags.has(tag)) {
      warnings.push(`节点 ${tag} 不在共享节点池里，画布上标红：请从左侧拖一个共享节点替代它`);
      continue;
    }
    nodes.push({ id: tag, tag, kind: 'outbound', node: { ...clone(o) } });
  }
  // 组员里出现但配置里没有定义的 tag：保留在 members 里（画布会标红提示），并告警
  for (const g of groups) {
    for (const m of g.members) {
      if (!byTag.has(m) && !groups.some((x) => x.tag === m)) warnings.push(`分组 ${g.tag} 的成员 ${m} 在配置里没有定义`);
    }
  }
  if (!groups.length) warnings.push('这份配置里没有 selector/urltest 分组，画布会是空的（可用 JSON 视图直接改）');

  return { draft: { nodes, groups }, warnings };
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
  // 组成员只保留真实存在的（草稿节点或其它分组）；缺失成员从 outbounds 剔除并告警，
  // 否则客户端会因为 outbounds 里有不存在的 tag 而启动失败
  const groupTags = new Set(draft.groups.map((g) => g.tag));
  // 模板自带的内建出站（DIRECT / REJECT / dns 等）也是合法成员
  const builtinTags = new Set(builtin.map((o) => str(o['tag'])).filter(Boolean));
  const knownMembers = new Set([...draft.nodes.map((n) => n.tag), ...groupTags, ...builtinTags]);
  const groupOut = draft.groups.map((g) => {
    const kept = g.members.filter((m) => knownMembers.has(m));
    const lost = g.members.filter((m) => !knownMembers.has(m));
    if (lost.length) warnings.push(`分组 ${g.tag} 的成员 ${lost.join('、')} 没有对应节点/分组，已从 outbounds 移除（画布上是红色的）`);
    return { type: g.type, tag: g.tag, outbounds: kept };
  });
  // 按 tag 去重：池里的 DIRECT 与模板自带的内建 DIRECT 只能出现一次
  const emitted = new Set([...nodeOut, ...groupOut].map((o) => str(o['tag'])));
  const builtinOut = builtin.filter((o) => !emitted.has(str(o['tag'])));
  const outbounds = [...nodeOut, ...groupOut, ...builtinOut];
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

  // rule_set 定义：补齐分组引用的桶，清理未引用的（未引用的远程定义启动时会 404 致命）。
  // 注意：不只分组会引用定义——模板 dns.rules 里也可能引用（如 geosite-cn），这些定义必须留住，
  // 否则客户端启动就报「initialize dns router: rule-set not found」。
  const groupRuleSets = draft.groups.flatMap((g) => g.ruleSets);
  const outsideRefs = collectRuleSetRefs(base['dns'] ?? {});
  const referenced = [...new Set([...groupRuleSets, ...outsideRefs])];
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
