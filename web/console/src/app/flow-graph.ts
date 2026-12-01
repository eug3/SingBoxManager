/**
 * flow-graph.ts — 把静态配置与实时连接合流为六列节点/边拓扑，并计算活跃度过期状态。
 */

import { Connection } from './models';
import {
  ActiveMarks,
  ActivityState,
  ActivityStep,
  ClientIconOverrides,
  ClientMap,
  DEVICE_ICON,
  DEVICE_LABEL,
  DelayMap,
  FLOW_COLS,
  FLOW_MAX,
  FlowBand,
  FlowCol,
  FlowEdge,
  FlowKind,
  FlowLayout,
  FlowNode,
  FlowSample,
  FlowStat,
  FlowStatic,
  StaticNodeRow,
  StaticRule,
  asArray,
  cmpName,
  flowKind,
  guessGroupBadge,
  kindBadge,
  latStateOf,
  latTextOf,
  metaOf,
  nameOfKey,
  nodeKey,
  resolveClientDeviceType,
  rowKey,
  splitRowKey,
  str,
} from './flow-types';

function chainsOf(c: Connection): string[] {
  return asArray(c.chains)
    .map(str)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 连接终点标签（⑥ 云 tooltip 里的目标名）：host / sniffHost / destinationIP，最多 40 字 */
export function destLabel(c: Connection): string {
  const m = metaOf(c);
  const raw = (m.host || m.sniffHost || m.destinationIP || '').trim();
  if (!raw) return '未知目标';
  return raw.length > 40 ? raw.slice(0, 39) + '…' : raw;
}

/** 源主机名（①列节点名）：metadata.sourceIP，缺省「本机」 */
export function sourceLabel(c: Connection): string {
  const ip = (metaOf(c).sourceIP ?? '').trim();
  return ip || '本机';
}

type FlowPick = Pick<FlowStatic, 'groups' | 'nodes'>;

/** 一条连接 → {节点, 分组}（按 config 名册自动判别 clash chains 里外顺序） */
export function resolveChain(chains: readonly string[], stat: FlowPick): { node: string; group: string } {
  const t = chains.map((s) => (s ?? '').trim()).filter(Boolean);
  if (!t.length) return { node: '', group: '' };
  if (t.length === 1) return { node: t[0], group: '' };

  const groupSet = new Set(stat.groups.map((g) => g.tag));
  const nodeSet = new Set(stat.nodes.map((n) => n.tag));
  const isGroup = (s: string): boolean => groupSet.has(s);
  const isNode = (s: string): boolean => nodeSet.has(s) || flowKind(s) !== 'proxy';

  const first = t[0];
  const last = t[t.length - 1];
  const scoreA = (isGroup(first) ? 2 : 0) + (isNode(last) ? 2 : 0);
  const scoreB = (isNode(first) ? 2 : 0) + (isGroup(last) ? 2 : 0);
  return scoreA > scoreB ? { node: last, group: first } : { node: first, group: last };
}

function parseRuleText(rule: string): { bucket?: string; group?: string; matcher?: string } {
  const t = (rule ?? '').trim();
  if (!t) return {};
  const out: { bucket?: string; group?: string; matcher?: string } = {};
  const mRoute = /route\(\s*([^)]+?)\s*\)/i.exec(t);
  if (mRoute) out.group = mRoute[1];
  const mSet = /rule_set\s*=\s*([^=<>\s]+)/i.exec(t);
  if (mSet) {
    out.bucket = mSet[1];
    return out;
  }
  if (/^final\b/i.test(t)) return out;
  const mMatcher = /^([a-z_]+)\s*=/i.exec(t);
  if (mMatcher) out.matcher = mMatcher[1];
  return out;
}

function ruleLabelOf(
  c: Connection,
  chains: string[],
  stat: FlowStat,
  byRuleTag: Map<string, StaticRule>,
): { label: string; kind: FlowKind; hit?: StaticRule } {
  const ruleText = (c.rule ?? '').trim();
  const payload = (c.rulePayload ?? '').trim();
  const parsed = parseRuleText(ruleText);
  const outerGroup = chains.length >= 2 ? chains[chains.length - 1] : '';
  const nodeTag = chains.length ? chains[0] : '';
  const kind = flowKind(nodeTag || outerGroup);

  const bucket =
    parsed.bucket ?? (ruleText === 'rule_set' && payload && !payload.includes('=') ? payload : '');
  const hit = bucket ? byRuleTag.get(bucket) : undefined;
  const group = hit?.group || parsed.group || outerGroup || nodeTag || 'DIRECT';
  const outKind: FlowKind = hit ? (hit.kind === 'proxy' ? kind : hit.kind) : kind;
  const tag = bucket || parsed.matcher || (ruleText && ruleText !== 'rule_set' ? ruleText : '') || (stat.ok ? 'final' : '未知');
  return { label: `${group}[${tag}]`, kind: outKind, hit };
}

interface DynInfo {
  count: number;
  kind: FlowKind;
  badge?: string;
  tip?: string;
  mid?: string;
}

function bumpDyn(map: Map<string, DynInfo>, key: string, kind: FlowKind, badge?: string): DynInfo {
  const hit = map.get(key);
  if (hit) {
    hit.count++;
    return hit;
  }
  const info: DynInfo = { count: 1, kind, badge };
  map.set(key, info);
  return info;
}

function mergeCol(base: FlowNode[], dyn: Map<string, DynInfo>, max: number, byCount = true): FlowNode[] {
  const byKey = new Map<string, FlowNode>();
  for (const n of base) byKey.set(n.key, { ...n, count: 0 });

  let extra = 0;
  for (const [key, d] of dyn) {
    const hit = byKey.get(key);
    if (hit) {
      hit.count = d.count;
      if (d.kind !== 'proxy') hit.kind = d.kind;
      if (d.badge && !hit.badge) hit.badge = d.badge;
      continue;
    }
    const name = nameOfKey(key);
    byKey.set(key, {
      key,
      name,
      badge: d.badge ?? '',
      sub: '',
      count: d.count,
      kind: d.kind,
      stat: false,
      tip: d.tip ?? name,
      order: 1000 + extra++,
    });
  }

  const list = [...byKey.values()];
  list.sort((a, b) => (byCount ? b.count - a.count || a.order - b.order : a.order - b.order) || cmpName(a.name, b.name));
  return list.slice(0, max);
}

/**
 * 连接列表 + 静态结构 → 六列布局。
 */
export function buildFlow(
  conns: Connection[],
  stat: FlowStat,
  clients?: ClientMap,
  delays?: DelayMap,
  activeEdges?: ReadonlySet<string>,
  activeNodes?: ReadonlySet<string>,
  deviceOpts?: { overrides?: ClientIconOverrides; routerHosts?: ReadonlySet<string> },
): FlowLayout {
  const routerName = stat.routerName || 'sing-box';
  const routerKey = nodeKey('router', routerName);
  const cloudKey = nodeKey('cloud', '互联网');

  const byRuleTag = new Map<string, StaticRule>();
  for (const r of stat.rules) if (!byRuleTag.has(r.ruleTag)) byRuleTag.set(r.ruleTag, r);
  const groupByTag = new Map(stat.groups.map((g) => [g.tag, g]));
  const nodeByTag = new Map(stat.nodes.map((n) => [n.tag, n]));
  const rowByTag = new Map<string, StaticNodeRow>();
  for (const r of stat.nodeRows) rowByTag.set(`${r.group}\u0000${r.node}`, r);

  interface PcAgg {
    count: number;
    ips: Set<string>;
    mac: string;
    name: string;
  }
  const pcAgg = new Map<string, PcAgg>();
  let pcUsedMac = false;
  const ruleDyn = new Map<string, DynInfo>();
  const groupDyn = new Map<string, DynInfo>();
  const rowDyn = new Map<string, DynInfo>();
  const targetDyn = new Map<string, number>();
  const edges = new Map<string, FlowEdge>();
  const sample: FlowSample[] = [];
  let total = 0;

  const rowOf = (group: string, node: string): string => rowKey(group || '-', node);

  const addEdge = (from: string, to: string, kind: FlowKind): void => {
    if (from === to) return;
    const key = `${from}\u0000${to}`;
    const e = edges.get(key);
    if (e) {
      e.count++;
      e.stat = false;
      return;
    }
    edges.set(key, { key, from, to, count: 1, kind, stat: false });
  };

  for (const c of conns ?? []) {
    const chains = chainsOf(c);
    const hitChain = resolveChain(chains, stat);
    const src = sourceLabel(c);
    const dest = destLabel(c);
    const { label, kind: ruleKind, hit } = ruleLabelOf(c, chains, stat, byRuleTag);
    const outKind = flowKind(hitChain.node || chains[chains.length - 1] || '');
    const shortCircuit = !chains.length;

    const cli = clients?.get(src);
    const pcKey = cli?.mac ? nodeKey('pc', cli.mac) : nodeKey('pc', src);
    if (cli?.mac) pcUsedMac = true;
    const pcHit = pcAgg.get(pcKey);
    if (pcHit) {
      pcHit.count++;
      if (src) pcHit.ips.add(src);
      if (!pcHit.name && cli?.name) pcHit.name = cli.name;
    } else {
      pcAgg.set(pcKey, { count: 1, ips: new Set(src ? [src] : []), mac: cli?.mac ?? '', name: cli?.name ?? '' });
    }

    const entries: { col: FlowCol; key: string }[] = [
      { col: 'pc', key: pcKey },
      { col: 'router', key: routerKey },
      { col: 'rule', key: nodeKey('rule', label) },
    ];
    const kind: FlowKind = shortCircuit ? ruleKind : outKind;
    const mids = chains.length > 2 ? chains.slice(1, -1) : [];
    let group = '';
    let nodeRow = '';
    if (!shortCircuit) {
      group = hitChain.group || '-';
      nodeRow = rowOf(group, hitChain.node);
      entries.push({ col: 'group', key: nodeKey('group', group) });
      entries.push({ col: 'node', key: nodeRow });
    }
    entries.push({ col: 'cloud', key: cloudKey });

    total++;
    bumpDyn(ruleDyn, entries[2].key, ruleKind, kindBadge(ruleKind));
    if (!shortCircuit) {
      if (group) {
        const g = groupByTag.get(group);
        bumpDyn(groupDyn, nodeKey('group', group), 'proxy', group === '-' ? '无分组' : (g?.badge ?? guessGroupBadge(group)));
      }
      const info = bumpDyn(rowDyn, nodeRow, 'proxy');
      if (mids.length && !info.mid) info.mid = mids.join(' › ');
      if (!info.tip) {
        const meta = nodeByTag.get(hitChain.node);
        const row = rowByTag.get(`${group || '-'}\u0000${hitChain.node}`);
        info.tip = [
          `节点 ${hitChain.node}`,
          `协议 ${meta?.type ?? row?.type ?? '—'}`,
          `服务器 ${meta?.server ?? row?.server ?? '—'}`,
          `所属分组 ${group || '无分组'}`,
        ].join('\n');
      }
      if (hit) {
        const infoRule = ruleDyn.get(entries[2].key);
        if (infoRule && !infoRule.tip) infoRule.tip = `规则 ${label}${hit.match ? '\n' + hit.match : ''}`;
      }
    }
    targetDyn.set(dest, (targetDyn.get(dest) ?? 0) + 1);

    for (let i = 0; i < entries.length - 1; i++) addEdge(entries[i].key, entries[i + 1].key, kind);
    sample.push({
      id: c.id ?? `${src}>${dest}#${sample.length}`,
      path: entries.map((e) => e.key),
      kind,
    });
  }

  const groupPartOf = (label: string): string => {
    const i = label.indexOf('[');
    return i > 0 ? label.slice(0, i) : label;
  };
  const hasExtraBand =
    stat.nodeRows.some((r) => r.group === '-') ||
    stat.rules.some((r) => !groupByTag.has(r.group)) ||
    [...rowDyn.keys()].some((k) => {
      const g = splitRowKey(k).group;
      return g === '-' || !groupByTag.has(g);
    }) ||
    [...groupDyn.keys()].some((k) => {
      const g = nameOfKey(k);
      return g === '-' || !groupByTag.has(g);
    }) ||
    [...ruleDyn.keys()].some((k) => {
      const g = groupPartOf(nameOfKey(k));
      return g === '-' || !groupByTag.has(g);
    });
  const bands: FlowBand[] = stat.groups.map((g) => ({
    key: g.tag,
    label: g.tag,
    kind: 'proxy' as FlowKind,
    count: 0,
    members: 0,
    rules: 0,
    group: g.tag,
  }));
  const bandIndex = new Map<string, number>(bands.map((b, i) => [b.key, i]));
  let extraBand = -1;
  if (hasExtraBand) {
    extraBand = bands.length;
    bands.push({ key: '-', label: '直连 / 拦截', kind: 'direct', count: 0, members: 0, rules: 0 });
  }
  const bandIdxOf = (group: string): number => bandIndex.get(group) ?? extraBand;

  const ruleBase: FlowNode[] = stat.tiles.map((t) => ({
    key: t.key,
    name: t.tag,
    badge: t.bucket ? '' : '条件',
    sub: '',
    count: 0,
    kind: t.kind,
    stat: true,
    tip: t.tip,
    order: t.order,
    band: bandIdxOf(t.group),
  }));

  const groupBase: FlowNode[] = stat.groups.map((g, i) => ({
    key: nodeKey('group', g.tag),
    name: g.tag,
    badge: g.badge,
    sub: `${g.members.length} 成员`,
    count: 0,
    kind: 'proxy',
    stat: true,
    tip: `分组 ${g.tag} · ${g.type} · ${g.members.length} 个成员${g.members.length ? `\n${g.members.slice(0, 10).join('、')}${g.members.length > 10 ? ' …' : ''}` : ''}`,
    order: i,
    band: i,
  }));
  if (extraBand >= 0) {
    groupBase.push({
      key: nodeKey('group', '-'),
      name: '直连 / 拦截',
      badge: '无分组',
      sub: `${stat.nodeRows.filter((r) => r.group === '-').length} 成员`,
      count: 0,
      kind: 'direct',
      stat: true,
      tip: '直连 / 拦截 · 出站不经过 selector/urltest\nDIRECT 走直连、block 直接拦截',
      order: 900,
      band: extraBand,
    });
  }

  const rowBase: FlowNode[] = stat.nodeRows.map((r) => ({
    key: r.key,
    name: r.node,
    badge: r.badge,
    sub: r.server,
    count: 0,
    kind: r.kind,
    stat: true,
    order: r.order,
    proto: r.type,
    group: r.group,
    rowIcon: r.nested ? '#ico-group' : undefined,
    tip: [
      `节点 ${r.node}`,
      `协议 ${r.type}`,
      `服务器 ${r.server}`,
      `所属分组 ${r.group === '-' ? '无分组' : r.group}`,
    ].join('\n'),
    band: bandIdxOf(r.group),
  }));

  const pcNodes: FlowNode[] = [...pcAgg.entries()]
    .sort((a, b) => b[1].count - a[1].count || cmpName(a[0], b[0]))
    .slice(0, FLOW_MAX.pc)
    .map(([key, a]) => {
      const ips = [...a.ips].sort(cmpName);
      const ipText = ips.length ? ips.join('、') : '本机';
      const deviceId = (a.mac || ips[0] || '').trim().toLowerCase();
      const dev = resolveClientDeviceType(
        { name: a.name, mac: a.mac, ips, routerHosts: deviceOpts?.routerHosts },
        deviceOpts?.overrides,
      );
      const devNote = dev.manual ? `${DEVICE_LABEL[dev.type]}（手动指定）` : `${DEVICE_LABEL[dev.type]}（${dev.inferred.reason}）`;
      return {
        key,
        name: a.name || a.mac || ips[0] || '本机',
        badge: '',
        sub: ipText,
        count: a.count,
        kind: 'proxy' as FlowKind,
        stat: false,
        order: 0,
        rowIcon: DEVICE_ICON[dev.type],
        deviceId,
        deviceType: dev.type,
        deviceManual: dev.manual,
        deviceAutoType: dev.inferred.type,
        deviceAutoReason: dev.inferred.reason,
        tip: [
          `主机名 ${a.name || '—'}`,
          `设备 ${devNote}`,
          `MAC ${a.mac || '—'}`,
          `IP ${ipText}${ips.length > 1 ? `（同 MAC 合并 ${ips.length} 个 IP）` : ''}`,
          `连接数 ${a.count}`,
          deviceId ? '点击可切换设备图标' : '',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    });
  if (!pcNodes.length) {
    pcNodes.push({
      key: nodeKey('pc', '本机'),
      name: '本机',
      badge: '',
      sub: '',
      count: 0,
      kind: 'proxy',
      stat: true,
      tip: '还没有活跃连接（采样 1.5s 一次）',
      order: 0,
    });
  }

  const targets = [...targetDyn.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || cmpName(a.name, b.name));
  const cloudTip = [
    `互联网 · ${total} 条连接 · ${targets.length} 个目标`,
    ...targets.slice(0, 12).map((t) => `${t.name} ×${t.count}`),
    targets.length > 12 ? `…另有 ${targets.length - 12} 个目标` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const cloudNode: FlowNode = {
    key: cloudKey,
    name: '互联网',
    badge: '',
    sub: targets.length ? `${targets.length} 个目标` : '云',
    count: total,
    kind: 'proxy',
    stat: true,
    tip: cloudTip,
    order: 0,
  };

  const routerNode: FlowNode = {
    key: routerKey,
    name: routerName,
    badge: '',
    sub: stat.routerSub || 'sing-box',
    count: total,
    kind: 'proxy',
    stat: true,
    tip: `路由器 ${routerName}${stat.routerSub ? ` · ${stat.routerSub}` : ''}\n经过 ${total} 条连接`,
    order: 0,
  };

  const cols: Record<FlowCol, FlowNode[]> = {
    pc: pcNodes,
    router: [routerNode],
    rule: mergeCol(ruleBase, ruleDyn, FLOW_MAX.rule),
    group: mergeCol(groupBase, groupDyn, FLOW_MAX.group),
    node: mergeCol(rowBase, rowDyn, FLOW_MAX.node, false),
    cloud: [cloudNode],
  };
  cols.rule = cols.rule.map((n) => {
    const full = n.name;
    const lb = full.indexOf('[');
    const rb = full.lastIndexOf(']');
    const tag = lb >= 0 && rb > lb ? full.slice(lb + 1, rb) : full;
    return {
      ...n,
      name: tag,
      band: n.band ?? bandIdxOf(groupPartOf(full)),
      tip: n.count > 0 ? `${n.tip}\n命中 ${n.count} 条` : n.tip,
    };
  });
  cols.node = cols.node.map((n) => {
    const mid = rowDyn.get(n.key)?.mid;
    const tag = splitRowKey(n.key).node;
    const delay = delays?.get(tag);
    const latState = latStateOf(delay);
    return {
      ...n,
      band: n.band ?? bandIdxOf(splitRowKey(n.key).group),
      lat: latState === 'none' ? -1 : (delay as number),
      latState,
      tip: `${n.tip}${mid ? `\n经由 ${mid}` : ''}\n延时 ${latTextOf(delay, latState)}\n实时 ${n.count} 条`,
    };
  });
  cols.group = cols.group.map((n) => {
    const band = n.band ?? bandIdxOf(n.name);
    const tested = cols.node.filter((m) => (m.band ?? 0) === band && (m.lat ?? 0) > 0);
    const avg = tested.length
      ? Math.round(tested.reduce((sum, m) => sum + (m.lat ?? 0), 0) / tested.length)
      : -1;
    const latState = latStateOf(avg);
    return {
      ...n,
      band,
      lat: latState === 'none' ? -1 : avg,
      latState,
      tip: latState === 'none' ? n.tip : `${n.tip}\n平均延时 ${avg} ms（${tested.length} 个成员参与）`,
    };
  });
  bands.forEach((b, k) => {
    const members = cols.node.filter((n) => (n.band ?? 0) === k);
    b.members = members.length;
    b.count = members.reduce((sum, n) => sum + n.count, 0);
    b.rules = cols.rule.filter((n) => (n.band ?? 0) === k).length;
  });

  for (const col of FLOW_COLS) {
    cols[col] = cols[col].map((n) => ({ ...n, active: activeNodes?.has(n.key) === true }));
  }

  const visible = new Set<string>();
  for (const col of FLOW_COLS) for (const n of cols[col]) visible.add(n.key);
  const structural: FlowEdge[] = [];
  const addStructural = (from: string, to: string): void => {
    if (from === to || !visible.has(from) || !visible.has(to)) return;
    const key = `${from}\u0000${to}`;
    if (edges.has(key) || structural.some((e) => e.key === key)) return;
    structural.push({ key, from, to, count: 0, kind: 'proxy', stat: true });
  };

  for (const t of stat.tiles) addStructural(t.key, nodeKey('group', groupByTag.has(t.group) ? t.group : '-'));
  for (const r of stat.nodeRows) addStructural(nodeKey('group', r.group), r.key);
  if (total === 0) {
    for (const p of cols.pc) addStructural(p.key, routerKey);
    for (const r of cols.rule) addStructural(routerKey, r.key);
  }

  const edgeList: FlowEdge[] = [
    ...structural,
    ...[...edges.values()].sort((a, b) => b.count - a.count || cmpName(a.key, b.key)),
  ].map((e) => ({ ...e, active: !e.stat && !!activeEdges?.has(e.key) }));

  return {
    pcMode: pcUsedMac ? 'mac' : 'ip',
    stats: {
      total,
      pcs: pcNodes.filter((n) => n.stat === false).length,
      rules: stat.rules.length,
      ruleCards: stat.tiles.length,
      groups: stat.groups.length,
      nodes: stat.nodes.length,
      nodeRows: stat.nodeRows.length,
      bands: bands.length,
      hitRules: ruleDyn.size,
    },
    bands,
    cols,
    edges: edgeList,
    sample,
    ok: stat.ok,
    targets: targets.slice(0, 12),
  };
}

/** 相邻列 key → 边 key */
export function edgeKeyOf(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

/** 一条连接的累计流量（upload+download；缺字段按 0） */
export function trafficTotal(c: Connection | null | undefined): number {
  const o = c as { upload?: unknown; download?: unknown } | null | undefined;
  const up = Number(o?.upload);
  const down = Number(o?.download);
  const sum = (Number.isFinite(up) ? up : 0) + (Number.isFinite(down) ? down : 0);
  return Number.isFinite(sum) ? sum : 0;
}

/** 推进一步活跃度判定 */
export function stepActivity(
  conns: readonly Connection[],
  pathsById: ReadonlyMap<string, readonly string[]>,
  prev: ActivityState | null,
  now: number,
  idleMs: number,
): ActivityStep {
  const totals = new Map<string, number>();
  const until = new Map<string, number>();
  const nodeUntil = new Map<string, number>();
  for (const [k, t] of prev?.until ?? []) if (t > now) until.set(k, t);
  for (const [k, t] of prev?.nodeUntil ?? []) if (t > now) nodeUntil.set(k, t);
  for (const c of conns ?? []) {
    const id = String((c as { id?: unknown } | null | undefined)?.id ?? '');
    if (!id) continue;
    const cur = trafficTotal(c);
    const before = prev?.totals.get(id);
    totals.set(id, cur);
    const grew = before === undefined ? true : cur > before;
    if (!grew) continue;
    const path = pathsById.get(id);
    if (!path || path.length < 2) continue;
    const exp = now + idleMs;
    for (let i = 0; i < path.length - 1; i++) until.set(edgeKeyOf(path[i], path[i + 1]), exp);
    for (const k of path) nodeUntil.set(k, exp);
  }
  return {
    totals,
    until,
    nodeUntil,
    active: new Set(until.keys()),
    activeNodes: new Set(nodeUntil.keys()),
  };
}

/** 把活跃边/节点贴到 flow 上（只改 active 标志，其余原样返回） */
export function markActive(flow: FlowLayout, marks: ActiveMarks): FlowLayout {
  const edges = flow.edges.map((e) => {
    const a = !e.stat && marks.edges.has(e.key);
    return a === !!e.active ? e : { ...e, active: a };
  });
  let changed = false;
  const cols = {} as Record<FlowCol, FlowNode[]>;
  for (const col of FLOW_COLS) {
    let any = false;
    const mapped = flow.cols[col].map((n) => {
      const a = marks.nodes.has(n.key);
      if (a === !!n.active) return n;
      any = true;
      return { ...n, active: a };
    });
    cols[col] = any ? mapped : flow.cols[col];
    if (any) changed = true;
  }
  return changed ? { ...flow, edges, cols } : { ...flow, edges };
}
