/**
 * shared-pool-model.ts — 共享节点/规则池纯函数与类型（无 Angular / DOM / storage 依赖）。
 */

import { AnyObj, ConfigDoc, endpoints, outbounds, routeRules } from './config-ops';

/** 节点所在的顶层数组：普通出站 or endpoints（masque-client 等） */
export type PoolKind = 'outbound' | 'endpoint';

/** 共享池里的一个节点条目 */
/** 一次测速结果（后端 /pool/ping 返回） */
export interface PoolPingResult {
  ok: boolean;
  /** 连接耗时毫秒；失败为 0 */
  ms: number;
  /** 失败原因（如 timeout / connection refused / 端口不合法） */
  error?: string;
}

/** 共享节点按服务器分组的一项（同服务器的不同协议放一组） */
export interface PoolNodeGroup {
  /** 分组键：服务器地址（归一化小写）；没有 server 的按 vpsHost / 空 */
  key: string;
  /** 展示用的服务器（原样大小写） */
  server: string;
  nodes: PoolNode[];
  /** 这组里的协议种类数（去重） */
  protos: string[];
}

/**
 * 把共享节点按「同一个服务器」分组：同服务器不同协议（vless / anytls / masque…）落在同一组。
 * 组序按节点在池里的先后（第一台出现的服务器先列），组内保持池内顺序；没有 server 的归到末尾的「未写服务器」。
 */
export function groupPoolNodesByServer(nodes: PoolNode[]): PoolNodeGroup[] {
  const groups = new Map<string, PoolNodeGroup>();
  const orphans: PoolNode[] = [];
  for (const n of nodes) {
    const server = String(n.node?.['server'] ?? '').trim();
    if (!server) {
      orphans.push(n);
      continue;
    }
    const key = server.toLowerCase();
    let g = groups.get(key);
    if (!g) {
      g = { key, server, nodes: [], protos: [] };
      groups.set(key, g);
    }
    g.nodes.push(n);
    const proto = String(n.node?.['type'] ?? '').toLowerCase();
    if (proto && !g.protos.includes(proto)) g.protos.push(proto);
  }
  const out = [...groups.values()];
  if (orphans.length) {
    const protos: string[] = [];
    for (const n of orphans) {
      const proto = String(n.node?.['type'] ?? '').toLowerCase();
      if (proto && !protos.includes(proto)) protos.push(proto);
    }
    out.push({ key: '', server: '', nodes: orphans, protos });
  }
  return out;
}

export interface PoolNode {
  /** 池内唯一 id（随机） */
  id: string;
  /** 来源后端 api（同一后端重复加入会覆盖同 tag 的旧条目） */
  sourceApi: string;
  /** 来源标识（仅作内部/历史兼容，界面不再展示「来自 X」） */
  sourceName: string;
  /** 关联的远程 VPS 主机（双向联动与 server/client 同步键） */
  vpsHost?: string;
  /** 原始 tag（导入到别的路由时可能被加上来源前缀） */
  tag: string;
  /** 来自 outbounds 还是 endpoints（导入时原样放回同名数组；老数据默认 outbound） */
  kind: PoolKind;
  /** 完整出站对象（保留 server/密钥/tls/transport 等全部字段） */
  node: AnyObj;
  /** 加入时间（ms） */
  addedAt: number;
}

/**
 * 共享规则池的一条：某个「组名（出站 tag）」下挂的整套 rule_set 引用。
 */
export interface PoolRules {
  id: string;
  /** 组名 / 出站 tag（如 🚀 节点选择）；目标路由只要有同名出口即可套用 */
  group: string;
  /** 这套组名用到的 rule_set 引用（顺序保留；去重后的并集） */
  refs: string[];
  /** 是否已应用到所有路由器（true = 已应用；false/缺省 = 未应用） */
  applied?: boolean;
  /** 最近一次确认/应用成功的时间（ms） */
  appliedAt?: number;
  /** 建立时的来源（仅作日志留痕，界面不再展示「来自 X」） */
  originName?: string;
  addedAt: number;
}

/** 生成共享池条目 id */
export function newPoolId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 稳定序列化（键排序），用于判断「同配置」 */
function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  const o = v as Record<string, unknown>;
  return (
    '{' +
    Object.keys(o)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableJson(o[k]))
      .join(',') +
    '}'
  );
}

/**
 * 节点「配置指纹」：去掉 tag 后的稳定 JSON。
 * 池子里已有同指纹的节点 = 这台路由上这个节点的配置已经在共享池里了 → 列表里打 share 标记、禁止再拖。
 */
export function nodeFingerprint(node: AnyObj, kind: PoolKind = 'outbound'): string {
  const { tag: _tag, ...rest } = node as Record<string, unknown>;
  return kind + '|' + stableJson(rest);
}

/** 归一化一个身份字段（小写、去空白） */
function idPart(v: unknown): string {
  return String(v ?? '').trim().toLowerCase();
}

/**
 * 节点「身份」：kind + type + server + server_port（**忽略 tag**）。
 * 用于识别「改过名但其实是同一个节点」的情况（如池里 ali ↔ 路由上 ali.vmess）。
 */
export function nodeIdentity(node: AnyObj, kind: PoolKind = 'outbound'): string {
  return [kind, idPart(node['type']), idPart(node['server']), idPart(node['server_port'])].join('|');
}

/**
 * 池条目与目标节点是否**看起来是同一个节点**：同 kind、同 type、同 server、同 server_port，
 * 只有 tag 不同。要求四要素都非空 —— 否则 DIRECT / 分组 / 空字段会被误判成「同一个」。
 */
export function looksLikeSameNode(
  poolNode: { tag?: string; node: AnyObj; kind: PoolKind },
  target: { tag?: string; node: AnyObj; kind: PoolKind },
): boolean {
  if (poolNode.kind !== target.kind) return false;
  const a = poolNode.node ?? {};
  const b = target.node ?? {};
  for (const n of [a, b]) {
    if (!idPart(n['type']) || !idPart(n['server']) || !idPart(n['server_port'])) return false;
  }
  return nodeIdentity(a, poolNode.kind) === nodeIdentity(b, target.kind);
}

/**
 * 把池里的节点**覆盖**到文档里的目标节点上：
 *   · 默认只允许同名；`allowDifferentTag: true` 时也允许覆盖「同服务器同端口」的近似名节点
 *     （调用方必须已经让用户确认过 —— tag 仍沿用目标行，不会改 tag、不会新增节点）；
 *   · 目标必须存在该 tag 的 outbound / endpoint，且与池条目同类型（出站↔出站、endpoint↔endpoint）；
 *   · 用池里的配置整体替换（位置不变），不动分组/规则引用。
 */
export function replaceSameNameNode(
  doc: ConfigDoc,
  poolNode: { tag: string; node: AnyObj; kind: PoolKind },
  targetTag: string,
  opts: { allowDifferentTag?: boolean } = {},
): { ok: boolean; reason?: string; kind?: PoolKind } {
  if (poolNode.tag !== targetTag && !opts.allowDifferentTag) {
    return { ok: false, reason: `只有同名节点可以覆盖：拖的是「${poolNode.tag}」，目标是「${targetTag}」` };
  }
  const groupsWhere = (key: 'outbounds' | 'endpoints'): AnyObj[] =>
    Array.isArray(doc.root[key]) ? (doc.root[key] as AnyObj[]) : [];
  const findIn = (key: 'outbounds' | 'endpoints'): { list: AnyObj[]; idx: number } | null => {
    const list = groupsWhere(key);
    const idx = list.findIndex((o) => String(o['tag'] ?? '') === targetTag);
    return idx >= 0 ? { list, idx } : null;
  };
  const inOb = findIn('outbounds');
  const inEp = findIn('endpoints');
  const hit = inOb ?? inEp;
  if (!hit) return { ok: false, reason: `目标路由上没有叫「${targetTag}」的节点` };
  const targetKind: PoolKind = inEp && !inOb ? 'endpoint' : 'outbound';
  if (targetKind !== poolNode.kind) {
    return {
      ok: false,
      reason: `类型不同不能覆盖：池里这条是 ${poolNode.kind === 'endpoint' ? 'endpoints' : '普通出站'}，路由上的是 ${targetKind === 'endpoint' ? 'endpoints' : '普通出站'}`,
    };
  }
  hit.list[hit.idx] = { ...structuredClone(poolNode.node), tag: targetTag };
  return { ok: true, kind: targetKind };
}

/** 一台路由上某个组名的状态 */
export interface GroupStatusPerRouter {
  tag: string;
  name: string;
  /** 读配置失败的原因（非空 = 这台路由的情况未知） */
  err?: string;
  /** 这台路由有没有同名出口（组/节点/内置 direct…） */
  hasOutbound: boolean;
  /** 这台路由该组名的规则集引用（并集） */
  refs: string[];
  /** 目标缺的 / 目标多的 */
  missing: string[];
  extra: string[];
  /** 是否已经「采用同一套规则集」 */
  same: boolean;
}

/** 同一套规则集 = 集合相等（顺序不影响语义） */
export function sameRefSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((x, i) => x === sb[i]);
}

/** 某台路由上「组名 → 规则集并集」（直接收一份 doc，便于测试） */
export function routerGroupRefs(doc: ConfigDoc | null, group: string): { hasOutbound: boolean; refs: string[] } {
  if (!doc) return { hasOutbound: false, refs: [] };
  const tags = new Set([...outbounds(doc), ...endpoints(doc)].map((o) => String(o['tag'] ?? '')));
  tags.add('direct');
  tags.add('block');
  tags.add('dns');
  const refs: string[] = [];
  for (const r of routeRules(doc)) {
    if (String(r['outbound'] ?? '') !== group) continue;
    const v = r['rule_set'];
    const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v.map(String) : [];
    for (const x of list) if (!refs.includes(x)) refs.push(x);
  }
  return { hasOutbound: tags.has(group), refs };
}

/**
 * 判断某条共享规则在各路由器上的采用情况 —— 规则池「已应用 / 未应用」的判定依据：
 *   · 只算**有同名出口**的路由（没有同名出口说明它根本不用这一组，不算未应用）；
 *   · 每台这类路由，该组名的规则集并集必须与池里的 refs 完全一致；
 *   · 有一台读不到配置 → 结论未知（err 非空）。
 */
export function groupStatus(
  poolRefs: string[],
  group: string,
  routers: { tag: string; name: string; doc: ConfigDoc | null; err?: string }[],
): GroupStatusPerRouter[] {
  return routers.map((r) => {
    if (r.err || !r.doc) {
      return {
        tag: r.tag,
        name: r.name,
        err: r.err || '读不到配置',
        hasOutbound: true,
        refs: [],
        missing: poolRefs,
        extra: [],
        same: false,
      };
    }
    const { hasOutbound, refs } = routerGroupRefs(r.doc, group);
    const missing = poolRefs.filter((x) => !refs.includes(x));
    const extra = refs.filter((x) => !poolRefs.includes(x));
    return {
      tag: r.tag,
      name: r.name,
      hasOutbound,
      refs,
      missing,
      extra,
      same: hasOutbound && missing.length === 0 && extra.length === 0,
    };
  });
}

/**
 * 启动核对：这条规则在哪几台「读到了配置、有同名出口、却与共享规则不一致」
 * （池里标了已应用、路由实际没跟上）。
 * **读不到配置的不算漂移**（那是 unknown，要单独提示「没核对到」），否则网络抖动会被误报成规则不一致。
 */
export function driftedRouters(status: GroupStatusPerRouter[]): GroupStatusPerRouter[] {
  return status.filter((s) => !s.err && s.hasOutbound && !s.same);
}

/** 没核对到的路由（读配置失败）：既不能算一致，也不能算漂移 */
export function unknownRouters(status: GroupStatusPerRouter[]): GroupStatusPerRouter[] {
  return status.filter((s) => !!s.err);
}

/** 汇总：全部有同名出口的路由都一致 → 已应用 */
export function isAppliedEverywhere(status: GroupStatusPerRouter[]): boolean {
  const used = status.filter((s) => s.hasOutbound || !!s.err);
  if (!used.length) return false;
  return used.every((s) => s.same);
}

/* ────────────────────────────────────────────────────────────────
 * 共享池导入：把多种 JSON 形态归一成「节点 + 规则」清单（2026-12-01）
 *
 * 支持：
 *   ① 池自身导出格式 {version, nodes:[{tag,node,kind,...}], rules:[{group,refs,...}]}
 *   ② 路由 config.json 形态 {outbounds:[...], endpoints:[...]}（selector/urltest/direct/block/dns 跳过）
 *   ③ 单个节点对象 {type,tag,server,...}（直接粘一条出站就能入池）
 *   ④ 上面几种的数组混排
 * ──────────────────────────────────────────────────────────────── */

/** 池里"可当节点"的类型判定：分组/内建出站不算节点 */
const POOL_IMPORT_SKIP_TYPES = new Set(['direct', 'block', 'dns', 'selector', 'urltest', 'masquerade']);

/** 归一化后的导入项 */
export interface PoolImportItem {
  tag: string;
  node: AnyObj;
  kind: PoolKind;
  /** 池导出包装里携带的来源元信息（裸节点/路由 config 导入时为空） */
  id?: string;
  vpsHost?: string;
  sourceApi?: string;
  sourceName?: string;
  addedAt?: number;
}
export interface PoolImportRulesItem {
  group: string;
  refs: string[];
  applied?: boolean;
  appliedAt?: string;
  originName?: string;
}
export interface PoolImportResult {
  nodes: PoolImportItem[];
  rules: PoolImportRulesItem[];
  error?: string;
}

function asObj(v: unknown): AnyObj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as AnyObj) : null;
}

/** 把一条原始对象按「池条目包装 / 裸出站 / endpoint」归类 */
function collectNode(raw: unknown, kindHint: PoolKind | undefined, out: PoolImportItem[]): void {
  const o = asObj(raw);
  if (!o) return;
  // 池导出包装形态：{ tag, node:{...}, kind }
  const inner = asObj(o['node']);
  if (inner && typeof o['tag'] === 'string' && o['tag'].trim()) {
    const item: PoolImportItem = {
      tag: o['tag'].trim(),
      node: structuredClone(inner),
      kind: kindHint ?? (o['kind'] === 'endpoint' ? 'endpoint' : 'outbound'),
    };
    if (typeof o['id'] === 'string' && o['id']) item.id = o['id'];
    if (typeof o['vpsHost'] === 'string' && o['vpsHost'].trim()) item.vpsHost = o['vpsHost'].trim();
    if (typeof o['sourceApi'] === 'string') item.sourceApi = o['sourceApi'];
    if (typeof o['sourceName'] === 'string') item.sourceName = o['sourceName'];
    if (typeof o['addedAt'] === 'number') item.addedAt = o['addedAt'];
    out.push(item);
    return;
  }
  // 裸出站 / endpoint 对象
  const type = String(o['type'] ?? '').trim().toLowerCase();
  if (!type || POOL_IMPORT_SKIP_TYPES.has(type)) return;
  const tag = String(o['tag'] ?? '').trim();
  if (!tag) return;
  const kind: PoolKind = kindHint ?? (type.endsWith('-client') || type === 'masque-client' ? 'endpoint' : 'outbound');
  out.push({ tag, node: structuredClone(o), kind });
}

function collectRules(raw: unknown, out: PoolImportRulesItem[]): void {
  if (!Array.isArray(raw)) return;
  for (const r of raw) {
    const o = asObj(r);
    if (!o || typeof o['group'] !== 'string' || !Array.isArray(o['refs'])) continue;
    const group = o['group'].trim();
    if (!group) continue;
    const refs = [...new Set((o['refs'] as unknown[]).map((x) => String(x)).filter(Boolean))];
    if (!refs.length) continue;
    out.push({
      group,
      refs,
      applied: o['applied'] === true,
      appliedAt: typeof o['appliedAt'] === 'string' ? o['appliedAt'] : undefined,
      originName: typeof o['originName'] === 'string' ? o['originName'] : undefined,
    });
  }
}

/** 把任意一种支持形态归一成节点/规则清单；两样都没有时给中文 error */
export function normalizePoolImport(input: unknown): PoolImportResult {
  const nodes: PoolImportItem[] = [];
  const rules: PoolImportRulesItem[] = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) visit(x);
      return;
    }
    const o = asObj(v);
    if (!o) return;
    // ② 路由 config 形态
    if (Array.isArray(o['outbounds']) || Array.isArray(o['endpoints'])) {
      if (Array.isArray(o['outbounds'])) for (const x of o['outbounds'] as unknown[]) collectNode(x, 'outbound', nodes);
      if (Array.isArray(o['endpoints'])) for (const x of o['endpoints'] as unknown[]) collectNode(x, 'endpoint', nodes);
    } else if (Array.isArray(o['nodes']) || Array.isArray(o['rules'])) {
      // ① 池导出形态
      if (Array.isArray(o['nodes'])) for (const x of o['nodes'] as unknown[]) collectNode(x, undefined, nodes);
      collectRules(o['rules'], rules);
    } else {
      // ③ 单节点对象
      collectNode(o, undefined, nodes);
    }
  };
  visit(input);

  // 同一 kind+tag 去重（后出现的覆盖先出现的），保持首次出现的位置
  const byTag = new Map<string, PoolImportItem>();
  for (const n of nodes) byTag.set(`${n.kind}:${n.tag}`, n);
  const deduped = [...byTag.values()];
  if (!deduped.length && !rules.length) {
    return { nodes: [], rules: [], error: '没有可导入的节点或规则池条目（结构不符）' };
  }
  return { nodes: deduped, rules };
}
