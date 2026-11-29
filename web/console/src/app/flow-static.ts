/**
 * flow-static.ts — 从 sing-box config.json 解析出流向图 ③④⑤ 列的静态拓扑骨架。
 */

import { AnyObj, GROUP_TYPES, SPECIAL_TYPES, parseConfig } from './config-ops';
import {
  FlowKind,
  FlowStat,
  FlowStatic,
  StaticGroup,
  StaticNode,
  StaticNodeRow,
  StaticRule,
  StaticRuleTile,
  asArray,
  asObj,
  cmpName,
  fitText,
  flowKind,
  groupBadge,
  nodeKey,
  protoBadge,
  rowKey,
  str,
} from './flow-types';

const NON_MATCH_KEYS = new Set(['outbound', 'action', 'rule_set', 'type', 'mode', 'rules', 'invert', 'method']);
const NON_ROUTE_ACTIONS = new Set(['sniff', 'hijack-dns', 'resolve', 'resolve-pre-4_1']);

function allRuleSetTags(r: AnyObj, depth = 0): string[] {
  const v = r['rule_set'];
  const out: string[] = [];
  if (typeof v === 'string' && v) out.push(v);
  for (const t of asArray(v).map(str).filter(Boolean)) if (!out.includes(t)) out.push(t);
  if (!out.length && depth < 2) {
    for (const sub of asArray(r['rules'])) {
      const s2 = asObj(sub);
      if (!s2) continue;
      for (const t of allRuleSetTags(s2, depth + 1)) if (!out.includes(t)) out.push(t);
    }
  }
  return out;
}

function firstRuleSet(r: AnyObj, depth = 0): string {
  const v = r['rule_set'];
  if (typeof v === 'string' && v) return v;
  const arr = asArray(v).map(str).filter(Boolean);
  if (arr.length) return arr[0];
  if (depth >= 2) return '';
  for (const sub of asArray(r['rules'])) {
    const s = asObj(sub);
    if (!s) continue;
    const t = firstRuleSet(s, depth + 1);
    if (t) return t;
  }
  return '';
}

function outboundOf(r: AnyObj, depth = 0): string {
  const ob = str(r['outbound']);
  if (ob) return ob;
  const action = str(r['action']).toLowerCase();
  if (action === 'reject') return 'block';
  if (action && NON_ROUTE_ACTIONS.has(action)) return '';
  if (action && action !== 'route') return action;
  if (depth >= 2) return '';
  for (const sub of asArray(r['rules'])) {
    const s = asObj(sub);
    if (!s) continue;
    const o = outboundOf(s, depth + 1);
    if (o) return o;
  }
  return '';
}

function firstMatcherKey(r: AnyObj): string {
  for (const k of Object.keys(r)) if (!NON_MATCH_KEYS.has(k)) return k;
  return '';
}

function ruleTagOf(r: AnyObj): string {
  const rs = firstRuleSet(r);
  if (rs) return rs;
  const matcher = firstMatcherKey(r);
  if (matcher) return matcher;
  return 'final';
}

function listText(v: unknown): string {
  if (Array.isArray(v)) {
    const items = asArray(v).map(str).filter(Boolean);
    if (!items.length) return '';
    const head = items.slice(0, 2).map((s) => (s.length > 24 ? s.slice(0, 24) + '…' : s));
    return head.join('、') + (items.length > 2 ? ` …共${items.length}项` : '');
  }
  if (typeof v === 'string') return v.length > 28 ? v.slice(0, 28) + '…' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function matchSummary(r: AnyObj): string {
  const parts: string[] = [];
  const rs = firstRuleSet(r);
  if (rs) parts.push(`rule_set=${rs}`);
  for (const k of Object.keys(r)) {
    if (k === 'rule_set' || k === 'outbound' || k === 'action') continue;
    const txt = listText(r[k]);
    if (txt) parts.push(`${k}=${txt}`);
  }
  return parts.join(' · ');
}

function serverOf(o: AnyObj): string {
  const host = str(o['server']);
  if (!host) return '—';
  const port = str(o['server_port']);
  return port ? `${host}:${port}` : host;
}

/** 规则集 → ③ 小方块（一桶一块；非桶规则也占一块，tag 用匹配条件类型） */
function buildRuleTiles(rules: StaticRule[]): StaticRuleTile[] {
  const out: StaticRuleTile[] = [];
  const byKey = new Map<string, StaticRuleTile>();
  for (const r of rules) {
    const tags = r.ruleTags.length ? r.ruleTags : [r.ruleTag];
    for (const tag of tags) {
      const key = nodeKey('rule', `${r.group}[${tag}]`);
      const hit = byKey.get(key);
      if (hit) {
        hit.refs += r.refs;
        if (!hit.match && r.match) hit.match = r.match;
        continue;
      }
      const tip = [
        `${r.ruleTags.length ? '规则集' : '匹配条件'} ${tag}`,
        `出站 ${r.group}`,
        r.match ? `条件 ${fitText(r.match, 60)}` : '',
        r.refs > 1 ? `合并了 ${r.refs} 条 route 规则` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const tile: StaticRuleTile = {
        key,
        group: r.group,
        tag,
        kind: r.kind,
        refs: r.refs,
        bucket: r.ruleTags.length > 0,
        order: r.order,
        match: r.match,
        tip,
      };
      byKey.set(key, tile);
      out.push(tile);
    }
  }
  out.sort((a, b) => a.order - b.order || cmpName(a.tag, b.tag));
  return out;
}

/** 空静态结构（配置还没拉到时用；ok=false 会让界面提示「仅实时」） */
export function emptyStatic(routerName = 'sing-box', routerSub = ''): FlowStat {
  return { ok: false, rules: [], tiles: [], groups: [], nodes: [], nodeRows: [], routerName, routerSub };
}

/**
 * 解析整份 sing-box config.json → ③④⑤ 三列的结构。
 * 只读，不改任何东西；JSON 坏掉/不是对象时返回 ok=false + 中文 error，不抛。
 */
export function buildStatic(configText: string): FlowStatic {
  const empty = (err: string): FlowStatic => ({
    ok: false,
    err,
    rules: [],
    tiles: [],
    groups: [],
    nodes: [],
    nodeRows: [],
  });
  const text = (configText ?? '').trim();
  if (!text) return empty('配置为空');

  let root: AnyObj;
  try {
    root = parseConfig(text).root;
  } catch (e) {
    return empty(`配置解析失败：${(e as Error)?.message ?? String(e)}`);
  }

  const outbounds = asArray(root['outbounds']).map(asObj).filter((o): o is AnyObj => !!o);
  const endpoints = asArray(root['endpoints']).map(asObj).filter((o): o is AnyObj => !!o);
  const all = [...outbounds, ...endpoints];

  const byTag = new Map<string, AnyObj>();
  for (const o of all) {
    const tag = str(o['tag']);
    if (tag && !byTag.has(tag)) byTag.set(tag, o);
  }

  const groups: StaticGroup[] = [];
  const groupTags = new Set<string>();
  for (const o of outbounds) {
    const type = str(o['type']);
    if (!GROUP_TYPES.has(type)) continue;
    const tag = str(o['tag']) || '?';
    if (groupTags.has(tag)) continue;
    groupTags.add(tag);
    groups.push({
      tag,
      type,
      badge: groupBadge(tag, type),
      members: asArray(o['outbounds']).map(str).filter(Boolean),
    });
  }

  const nodes: StaticNode[] = [];
  const nodeTags = new Set<string>();
  for (const o of all) {
    const type = str(o['type']);
    if (GROUP_TYPES.has(type) || SPECIAL_TYPES.has(type)) continue;
    const tag = str(o['tag']) || '?';
    if (nodeTags.has(tag)) continue;
    nodeTags.add(tag);
    nodes.push({ tag, type, kind: 'proxy', badge: protoBadge(type), server: serverOf(o) });
  }

  const rowMeta = (tag: string): { type: string; badge: string; server: string; kind: FlowKind } | null => {
    const o = byTag.get(tag);
    if (!o) return null;
    const type = str(o['type']);
    const kind = flowKind(tag) !== 'proxy' ? flowKind(tag) : SPECIAL_TYPES.has(type) ? flowKind(tag) : 'proxy';
    return { type, badge: protoBadge(type), server: serverOf(o), kind };
  };

  const nodeRows: StaticNodeRow[] = [];
  const rowSeen = new Set<string>();
  const pushRow = (group: string, node: string): void => {
    const key = rowKey(group, node);
    if (rowSeen.has(key)) return;
    rowSeen.add(key);
    const nested = groupTags.has(node);
    const meta = rowMeta(node);
    const type = nested ? 'group' : (meta?.type ?? '?');
    const kind: FlowKind = nested ? 'proxy' : (meta?.kind ?? 'proxy');
    nodeRows.push({
      key,
      group,
      node,
      nested,
      type,
      badge: nested ? '组' : kind === 'direct' ? '直连' : kind === 'block' ? '拦截' : meta ? protoBadge(type) : '?',
      server: nested ? '—' : (meta?.server ?? '—'),
      kind,
      order: nodeRows.length,
    });
  };
  for (const g of groups) for (const m of g.members) pushRow(g.tag, m);

  const rules: StaticRule[] = [];
  const byLabel = new Map<string, StaticRule>();
  const addRule = (group: string, ruleTag: string, match: string, tags: string[] = []): void => {
    if (!group) return;
    const label = `${group}[${ruleTag}]`;
    const hit = byLabel.get(label);
    if (hit) {
      hit.refs++;
      if (!hit.match && match) hit.match = match;
      for (const t of tags) if (!hit.ruleTags.includes(t)) hit.ruleTags.push(t);
      return;
    }
    const rule: StaticRule = {
      key: nodeKey('rule', label),
      group,
      ruleTag,
      ruleTags: [...tags],
      label,
      kind: flowKind(group),
      order: rules.length,
      match,
      refs: 1,
    };
    byLabel.set(label, rule);
    rules.push(rule);
  };

  const route = asObj(root['route']);
  asArray(route?.['rules']).forEach((item) => {
    const r = asObj(item);
    if (!r) return;
    const group = outboundOf(r);
    if (!group) return;
    addRule(group, ruleTagOf(r), matchSummary(r), allRuleSetTags(r));
    if (!groupTags.has(group)) pushRow('-', group);
  });

  const finalTag = str(route?.['final']);
  if (finalTag) {
    addRule(finalTag, 'final', '未命中任何规则时的兜底出站');
    if (!groupTags.has(finalTag)) pushRow('-', finalTag);
  }

  return {
    ok: true,
    rules,
    tiles: buildRuleTiles(rules),
    groups,
    nodes,
    nodeRows,
  };
}
