/**
 * config-tag-normalize.ts — 格式化：出站/端点 tag 按类型统一大小写并同步全部引用。
 */

import { AnyObj, ConfigDoc } from './config-core';

/** 服务器节点 / 端点类型：这些 tag 用**小写**（lan-fd-sa、warp-98…） */
const NODE_TYPES = new Set([
  'shadowsocks', 'shadowsocksr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2',
  'tuic', 'socks', 'http', 'ssh', 'wireguard', 'masque-client', 'anytls', 'tor', 'sing-mux',
]);

/**
 * 一个出站/端点该用哪种大小写：
 *  · endpoints 数组里的一律是端点 → 小写；
 *  · outbounds 里 selector/urltest → 大写；
 *  · outbounds 里服务器节点协议 → 小写；
 *  · 其它（direct / block / dns 等内置类型）→ 大写（与历史约定一致，且避免 DIRECT↔direct 合并）。
 */
export function tagCasing(type: unknown, inEndpoints = false): 'upper' | 'lower' {
  const t = String(type ?? '');
  if (inEndpoints || NODE_TYPES.has(t)) return 'lower';
  return 'upper';
}

export interface TagNormalizeResult {
  /** 改名（分组/内置 → 大写；节点/端点 → 小写） */
  renamed: { from: string; to: string }[];
  /** 大写后撞名且类型相同 → 合并（删掉原条目，引用指向已存在那个） */
  merged: { from: string; to: string }[];
  /** 改写掉的引用处数（分组成员 / 规则出口 / final / detour） */
  refs: number;
  /** 需要人看一眼的情况（类型不同被迫改名 / 组内自引用被去掉等） */
  warnings: string[];
}

/**
 * 「格式化」里的 tag 规范化：按类型统一大小写并同步所有引用。
 *
 * 口径：
 *  · 出口分组（selector / urltest）与内置 direct/block 等 → 大写；服务器节点 / 端点 → 小写；
 *  · 只动出站 / 端点的 tag；桶 tag（route.rule_set[].tag）不动；
 *  · 中文 / emoji tag 无大小写，保持原样；
 *  · 撞名：同类型合并，不同类型改名为 `<TARGET>_2` 并记 warning；
 *  · 引用点：所有层的 detour（含 dns.servers[].detour）、outbounds[].outbounds、outbounds[].default、
 *    route.rules[].outbound、route.rules[].action.outbound、route.final；
 *  · 幂等。
 */
export function normalizeOutboundTags(doc: ConfigDoc): TagNormalizeResult {
  const res: TagNormalizeResult = { renamed: [], merged: [], refs: 0, warnings: [] };
  if (!Array.isArray(doc.root['outbounds'])) doc.root['outbounds'] = [];
  const list = doc.root['outbounds'] as AnyObj[];
  const eps = Array.isArray(doc.root['endpoints']) ? (doc.root['endpoints'] as AnyObj[]) : [];
  const wantCase = (o: AnyObj, inEp: boolean): string => {
    const t = String(o['tag'] ?? '');
    return tagCasing(o['type'], inEp) === 'lower' ? t.toLowerCase() : t.toUpperCase();
  };
  const byTag = new Map<string, AnyObj>();
  for (const o of list) {
    const t = o['tag'];
    if (typeof t === 'string' && !byTag.has(t)) byTag.set(t, o);
  }
  const rename = new Map<string, string>();
  const dropped = new Set<string>();
  const wanted = new Map<string, string>();
  for (const o of list) wanted.set(String(o['tag'] ?? ''), wantCase(o, false));
  for (const o of eps) wanted.set(String(o['tag'] ?? ''), wantCase(o, true));
  const stays = (t: string): boolean => {
    const w = wanted.get(t);
    return w === undefined || w === t;
  };
  const taken = new Set<string>();
  const plan = (o: AnyObj, inEp: boolean): void => {
    const tag = String(o['tag'] ?? '');
    if (!tag || rename.has(tag)) return;
    const want = wantCase(o, inEp);
    if (want === tag) {
      taken.add(tag);
      return;
    }
    const holder = byTag.get(want);
    const occupied = (holder !== undefined && stays(want)) || taken.has(want);
    if (!occupied) {
      rename.set(tag, want);
      taken.add(want);
      res.renamed.push({ from: tag, to: want });
      return;
    }
    if (holder && String(holder['type']) === String(o['type'])) {
      rename.set(tag, want);
      dropped.add(tag);
      res.merged.push({ from: tag, to: want });
      return;
    }
    let n = 2;
    let cand = `${want}_${n}`;
    while (taken.has(cand) || (byTag.has(cand) && stays(cand))) {
      n += 1;
      cand = `${want}_${n}`;
    }
    rename.set(tag, cand);
    taken.add(cand);
    res.renamed.push({ from: tag, to: cand });
    res.warnings.push(
      `「${tag}」改为目标大小写后与「${want}」撞名但类型不同（${String(o['type'])} ≠ ${String(holder?.['type'] ?? '?')}），改名 ${cand}`,
    );
  };
  for (const o of list) plan(o, false);
  for (const o of eps) plan(o, true);
  if (!rename.size) return res;

  const fix = (v: unknown): unknown => {
    if (typeof v !== 'string') return v;
    const to = rename.get(v);
    if (to === undefined) return v;
    res.refs += 1;
    return to;
  };
  const fixMembers = (owner: AnyObj): void => {
    const arr = owner['outbounds'];
    if (!Array.isArray(arr)) return;
    const seen = new Set<string>();
    const next: unknown[] = [];
    for (const m of arr) {
      const t = fix(m);
      const s = String(t);
      if (seen.has(s)) continue;
      seen.add(s);
      next.push(t);
    }
    const selfTag = typeof owner['tag'] === 'string' ? String(fix(owner['tag'])) : '';
    owner['outbounds'] = selfTag ? next.filter((m) => String(m) !== selfTag) : next;
  };

  // 1) 先改所有引用（detour 递归覆盖 dns.servers[].detour / inbounds / endpoints 等全部节点，不可重复改写）
  const fixDetours = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(fixDetours);
      return;
    }
    if (node && typeof node === 'object') {
      const o = node as AnyObj;
      if (typeof o['detour'] === 'string') o['detour'] = fix(o['detour']);
      for (const v of Object.values(o)) fixDetours(v);
    }
  };
  fixDetours(doc.root);

  for (const o of list) {
    fixMembers(o);
    if (typeof o['default'] === 'string') o['default'] = fix(o['default']);
  }
  const route = doc.root['route'];
  if (route && typeof route === 'object' && !Array.isArray(route)) {
    const r = route as AnyObj;
    if (typeof r['final'] === 'string') r['final'] = fix(r['final']);
    for (const rule of Array.isArray(r['rules']) ? (r['rules'] as AnyObj[]) : []) {
      if (typeof rule['outbound'] === 'string') rule['outbound'] = fix(rule['outbound']);
      const act = rule['action'];
      if (act && typeof act === 'object' && !Array.isArray(act) && typeof (act as AnyObj)['outbound'] === 'string') {
        (act as AnyObj)['outbound'] = fix((act as AnyObj)['outbound']);
      }
    }
  }

  // 2) 再改 tag 本身 + 丢掉被合并掉的重复出站
  const kept: AnyObj[] = [];
  for (const o of list) {
    const t = o['tag'];
    if (typeof t === 'string' && dropped.has(t)) continue;
    if (typeof t === 'string' && rename.has(t)) o['tag'] = rename.get(t)!;
    kept.push(o);
  }
  list.length = 0;
  list.push(...kept);
  const keptEp: AnyObj[] = [];
  for (const o of eps) {
    const t = o['tag'];
    if (typeof t === 'string' && dropped.has(t)) continue;
    if (typeof t === 'string' && rename.has(t)) o['tag'] = rename.get(t)!;
    keptEp.push(o);
  }
  if (eps.length) {
    eps.length = 0;
    eps.push(...keptEp);
  }

  // 3) 兜底扫残余旧 tag（已被换走但仍有字段引用且不在现存 tag 名册里的旧名才算残留；互换场景 PROXY↔proxy 不误报）
  const leftovers: string[] = [];
  const activeTags = new Set<string>();
  for (const o of list) activeTags.add(String(o['tag'] ?? ''));
  for (const o of eps) activeTags.add(String(o['tag'] ?? ''));
  const defPoints = new Set<AnyObj>([...list, ...eps]);
  const walk = (node: unknown, path: string, key = ''): void => {
    if (typeof node === 'string') {
      if (rename.has(node) && !activeTags.has(node)) leftovers.push(`${path} = ${node}`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, `${path}[${i}]`));
      return;
    }
    if (node && typeof node === 'object') {
      const skipTag = key === '' && defPoints.has(node as AnyObj);
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === 'type') continue;
        if (skipTag && k === 'tag') continue;
        walk(v, path ? `${path}.${k}` : k, k);
      }
    }
  };
  walk(doc.root, '');
  for (const l of leftovers.slice(0, 5)) res.warnings.push(`旧 tag 残留：${l}`);
  return res;
}
