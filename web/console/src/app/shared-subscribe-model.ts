/**
 * shared-subscribe-model.ts — 「订阅制作」纯函数模型（无 Angular / DOM / storage 依赖）。
 *
 * 输入：用户提供的 sing-box 客户端配置模板 + 共享节点池里勾选的节点；
 * 产出：把模板里的真实节点换成选中的节点、selector/urltest 成员按新 tag
 *      重写并过滤掉已失效 tag 的完整客户端配置，直接可以当订阅内容下发。
 */

import type { AnyObj } from './config-core';

/** 订阅名合法形态：字母或数字开头，3–64 位，只含字母/数字/下划线/连字符 */
export const SUB_NAME_RE: RegExp = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;

/** 规则桶名（订阅不能与它同名，否则服务端桶语义会被打乱） */
const RULE_BUCKET_RE = /^(rs-[a-z0-9-]+|bard-domains)$/i;

/** 随机订阅名字符集：小写字母 + 数字 */
const NAME_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 不是「真节点」的出站类型：分组与特殊出口 */
const NON_NODE_TYPES = new Set(['selector', 'urltest', 'direct', 'block', 'dns']);

/**
 * 内置默认客户端配置模板（用户没贴模板时用它）。
 *
 * 不是「空壳」：把一套能直接跑的默认件都带上，避免用户以为内置模板什么都没有——
 *   · TUN 入站（auto_route + strict_route），并把内网/回环网段从 TUN 路由里排除（route_exclude_address），
 *     再配一条 ip_is_private → DIRECT 兜底；
 *   · mixed 入站（127.0.0.1:7890），方便不支持 TUN 的客户端直接用；
 *   · DNS：本地解析默认直连，不依赖任何节点；
 *   · 出站：🚀 节点选择（selector，默认 DIRECT）+ DIRECT + REJECT —— DIRECT/REJECT 始终存在；
 *   · route：sniff → dns 劫持 → 内网直连；experimental.cache_file 开缓存。
 * 合成订阅时会保留这些默认件，只替换出站与 rule_set 路由。
 */
export const EMPTY_TEMPLATE: AnyObj = {
  log: { level: 'warn', timestamp: true },
  dns: {
    servers: [
      { type: 'udp', tag: 'dns-local', server: '223.5.5.5' },
      { type: 'udp', tag: 'dns-backup', server: '119.29.29.29' },
    ],
    rules: [{ query_type: ['AAAA'], action: 'reject' }],
    final: 'dns-local',
  },
  inbounds: [
    {
      type: 'tun',
      tag: 'tun-in',
      address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
      auto_route: true,
      strict_route: true,
      stack: 'mixed',
      // TUN 排除：内网 / 回环 / 链路本地 / CGNAT 等不进 TUN，避免把本机与局域网流量也劫走
      route_exclude_address: [
        '127.0.0.0/8',
        '10.0.0.0/8',
        '172.16.0.0/12',
        '192.168.0.0/16',
        '169.254.0.0/16',
        '100.64.0.0/10',
        '224.0.0.0/4',
        'fc00::/7',
        'fe80::/10',
        '::1/128',
      ],
    },
    { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 7890 },
  ],
  outbounds: [
    { type: 'selector', tag: '🚀 节点选择', outbounds: ['DIRECT'] },
    { type: 'direct', tag: 'DIRECT' },
    { type: 'block', tag: 'REJECT' },
  ],
  route: {
    rules: [
      { action: 'sniff', sniffer: ['http', 'tls', 'quic', 'dns'], timeout: '500ms' },
      { protocol: 'dns', action: 'hijack-dns' },
      { ip_is_private: true, outbound: 'DIRECT' },
    ],
    final: '🚀 节点选择',
    auto_detect_interface: true,
  },
  experimental: { cache_file: { enabled: true } },
};

/** JSON 对象判定（数组、null 都不算） */
function isObj(v: unknown): v is AnyObj {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 深拷贝（优先 structuredClone；有函数等不可克隆值时退回 JSON 往返） */
function deepClone(v: AnyObj): AnyObj {
  try {
    if (typeof structuredClone === 'function') return structuredClone(v);
  } catch {
    /* 不可克隆：退回 JSON 往返 */
  }
  return JSON.parse(JSON.stringify(v)) as AnyObj;
}

/** 出站类型（小写去空白）；缺失/非法 → 空串 */
function outType(o: AnyObj): string {
  const t = o['type'];
  return typeof t === 'string' ? t.trim().toLowerCase() : '';
}

/** 出站 tag（去空白）；缺失/非法 → 空串 */
function outTag(o: AnyObj): string {
  const t = o['tag'];
  return typeof t === 'string' ? t.trim() : '';
}

/** 生成随机订阅名（小写字母 + 数字，默认 16 位） */
export function randomSubscribeName(len = 16): string {
  const n = Number.isFinite(len) ? Math.min(64, Math.max(3, Math.floor(len))) : 16;
  let s = '';
  for (let i = 0; i < n; i++) s += NAME_ALPHABET.charAt(Math.floor(Math.random() * NAME_ALPHABET.length));
  return s;
}

/** 校验订阅名：形态合法且不与规则桶同名 */
export function validateSubscribeName(name: string): { ok: boolean; reason?: string } {
  const t = typeof name === 'string' ? name.trim() : '';
  if (!t) return { ok: false, reason: '订阅名不能为空' };
  if (!SUB_NAME_RE.test(t)) {
    return { ok: false, reason: '名字需 3–64 位，字母或数字开头，只含字母/数字/下划线/连字符' };
  }
  if (RULE_BUCKET_RE.test(t)) return { ok: false, reason: '不能与规则桶同名（rs-* / bard-domains）' };
  return { ok: true };
}

/** 模板文本 → 模板对象（根必须是对象且带非空 outbounds 数组） */
export function templateFromJson(text: string): { ok: boolean; template?: AnyObj; reason?: string } {
  const raw = typeof text === 'string' ? text : '';
  if (!raw.trim()) return { ok: false, reason: '模板内容为空' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (e) {
    return { ok: false, reason: `模板不是合法 JSON：${e instanceof Error ? e.message : String(e)}` };
  }
  if (!isObj(parsed)) return { ok: false, reason: '模板根节点必须是 JSON 对象（不能是数组或标量）' };
  const outs = parsed['outbounds'];
  if (!Array.isArray(outs)) return { ok: false, reason: '模板缺少 outbounds 数组' };
  if (!outs.length) return { ok: false, reason: '模板 outbounds 为空，至少要有一个出站' };
  return { ok: true, template: parsed };
}

/** 是不是「真节点」出站（有 type 且不是分组/特殊出口） */
export function isNodeOutbound(o: AnyObj): boolean {
  if (!isObj(o)) return false;
  const t = outType(o);
  return t !== '' && !NON_NODE_TYPES.has(t);
}

/** 在已用 tag 集合里取一个不冲突的 tag（冲突则加 -2、-3…） */
function uniqueTag(base: string, used: Set<string>): string {
  const root = base || 'node';
  if (!used.has(root)) return root;
  for (let i = 2; i < 1000; i++) {
    const cand = `${root}-${i}`;
    if (!used.has(cand)) return cand;
  }
  return `${root}-${Date.now().toString(36)}`;
}

/** 生成订阅时传入的一个共享池节点：tag + 完整出站对象 */
export interface SubscribeNode {
  tag: string;
  node: AnyObj;
}

/** buildSubscribeConfig 的结果 */
export interface BuildSubscribeResult {
  ok: boolean;
  config?: AnyObj;
  warnings: string[];
  reason?: string;
  nodeTags?: string[];
}

/**
 * 用共享节点池里选中的节点，重写模板生成订阅配置。
 *
 * 步骤：验模板 → 深拷贝 → 删模板真节点（保留分组/direct/block/dns）
 *      → 追加选中节点（tag 冲突自动加后缀）→ 重写 selector/urltest 成员
 *      → 检查 route 规则出口是否还存在。模板对象本身不会被修改。
 */
export function buildSubscribeConfig(
  template: AnyObj,
  nodes: SubscribeNode[],
  opts?: { tagSuffix?: string },
): BuildSubscribeResult {
  const warnings: string[] = [];

  // ① 模板校验
  if (!isObj(template)) return { ok: false, warnings, reason: '模板必须是 JSON 对象' };
  const tplOut = template['outbounds'];
  if (!Array.isArray(tplOut)) return { ok: false, warnings, reason: '模板缺少 outbounds 数组' };
  if (!tplOut.length) return { ok: false, warnings, reason: '模板 outbounds 为空，至少要有一个出站' };

  // ② 深拷贝（后续都在副本上改）
  const config = deepClone(template);
  const suffix = typeof opts?.tagSuffix === 'string' ? opts.tagSuffix : '';

  // ③ 保留非节点出站，删掉模板里的真节点
  const rawOut = Array.isArray(config['outbounds']) ? (config['outbounds'] as unknown[]) : [];
  const finalOut: AnyObj[] = [];
  for (const raw of rawOut) {
    if (!isObj(raw)) continue;
    if (isNodeOutbound(raw)) continue;
    finalOut.push(raw);
  }
  // 模板留下来的 tag（分组与特殊出口）：分组引用它们时不该被同名节点的改名映射劫持
  const keptTags = new Set<string>();
  for (const o of finalOut) {
    const t = outTag(o);
    if (t) keptTags.add(t);
  }

  // ④ 逐个加入选中的共享节点（clone 后写新 tag，冲突加 -2/-3…）
  const usedTags = new Set<string>(keptTags);
  const renamed = new Map<string, string>();
  const nodeTags: string[] = [];
  const picked = Array.isArray(nodes) ? nodes : [];
  for (const item of picked) {
    if (!isObj(item)) continue;
    const node = item.node;
    if (!isObj(node)) continue;
    const oldTag = String(item.tag ?? '').trim() || outTag(node) || 'node';
    const finalTag = uniqueTag(oldTag + suffix, usedTags);
    usedTags.add(finalTag);
    const copy = deepClone(node);
    copy['tag'] = finalTag;
    finalOut.push(copy);
    nodeTags.push(finalTag);
    if (!renamed.has(oldTag)) renamed.set(oldTag, finalTag);
  }
  config['outbounds'] = finalOut;

  if (!nodeTags.length) warnings.push('没有选择任何共享节点（生成的配置将没有可用节点）');

  const finalTags = new Set<string>();
  for (const o of finalOut) {
    const t = outTag(o);
    if (t) finalTags.add(t);
  }

  // ⑤ 重写分组（selector/urltest）成员：按映射替换 → 去重保序 → 只留存在的 tag
  for (const o of finalOut) {
    const type = outType(o);
    if (type !== 'selector' && type !== 'urltest') continue;
    const members = Array.isArray(o['outbounds']) ? (o['outbounds'] as unknown[]) : [];
    const replaced: string[] = [];
    for (const mem of members) {
      if (typeof mem !== 'string') continue;
      const mapped = keptTags.has(mem) ? mem : (renamed.get(mem) ?? mem);
      if (!replaced.includes(mapped)) replaced.push(mapped);
    }
    const live = replaced.filter((t) => finalTags.has(t));
    if (!live.length) {
      live.push('DIRECT');
      warnings.push(`分组「${outTag(o) || '未命名分组'}」的成员全部失效，已回退为 DIRECT`);
    }
    o['outbounds'] = live;
  }

  // ⑥ route 规则出口缺失提醒（模板规则可能还指着已删掉的模板节点）
  const route = config['route'];
  if (isObj(route)) {
    const rules = route['rules'];
    if (Array.isArray(rules)) {
      const missing: string[] = [];
      for (const r of rules) {
        if (!isObj(r)) continue;
        const ob = r['outbound'];
        if (typeof ob !== 'string' || !ob) continue;
        if (finalTags.has(ob) || missing.includes(ob)) continue;
        missing.push(ob);
      }
      if (missing.length) {
        const head = missing.slice(0, 5).join('、');
        const more = missing.length > 5 ? ` 等 ${missing.length} 个` : '';
        warnings.push(`route 规则里的出口不存在：${head}${more}（规则出口缺失，这些规则不会生效）`);
      }
    }
  }

  return { ok: true, config, warnings, nodeTags };
}