/**
 * flow-types.ts — 流向图六列模型的类型定义、常量、key 工具与基础格式化/着色函数。
 */

import { AnyObj } from './config-ops';
import { Connection, ConnMeta, LAT_LOW, LAT_MID } from './models';

/** 六列（数组顺序即渲染顺序，粒子也按这个方向走） */
export const FLOW_COLS = ['pc', 'router', 'rule', 'group', 'node', 'cloud'] as const;
export type FlowCol = (typeof FLOW_COLS)[number];

/** ① 列终端设备类型（无法识别或电脑一律默认 pc） */
export type ClientDeviceType = 'pc' | 'phone' | 'tablet' | 'router';
export type ClientIconOverrides = Readonly<Record<string, ClientDeviceType>>;

export const DEVICE_ICON: Record<ClientDeviceType, string> = {
  pc: '#ico-pc',
  phone: '#ico-phone',
  tablet: '#ico-tablet',
  router: '#ico-router',
};

export const DEVICE_LABEL: Record<ClientDeviceType, string> = {
  pc: '电脑',
  phone: '手机',
  tablet: '平板',
  router: '路由器',
};

/** 节点视觉类别：直连灰 / 代理蓝 / 拦截红 */
export type FlowKind = 'direct' | 'proxy' | 'block';

/**
 * 每列最多展示的条目数。③④⑤ 是结构主体、允许纵向滚动，所以给得很宽；
 * ① 只是源主机分布概览，⑥ 恒为一个大云。
 */
export const FLOW_MAX: Record<FlowCol, number> = { pc: 8, router: 1, rule: 80, group: 48, node: 400, cloud: 1 };

/** ③ 规则集条目（一条 route 规则聚合后的展示单元） */
export interface StaticRule {
  key: string;
  group: string;
  ruleTag: string;
  ruleTags: string[];
  label: string;
  kind: FlowKind;
  order: number;
  match: string;
  refs: number;
}

/** ④ 分组（selector / urltest） */
export interface StaticGroup {
  tag: string;
  type: string;
  badge: string;
  members: string[];
}

/** ⑤ 一行 = 一个 (分组, 成员) 对 */
export interface StaticNodeRow {
  key: string;
  group: string;
  node: string;
  nested: boolean;
  type: string;
  badge: string;
  server: string;
  kind: FlowKind;
  order: number;
}

/** 节点登记表（⑤ 行元信息 / 分组 member 查表用） */
export interface StaticNode {
  tag: string;
  type: string;
  kind: FlowKind;
  badge: string;
  server: string;
}

/** ③ 的一个小方块（书图标）：一个桶 = 一块 */
export interface StaticRuleTile {
  key: string;
  group: string;
  tag: string;
  kind: FlowKind;
  refs: number;
  bucket: boolean;
  order: number;
  match: string;
  tip: string;
}

/** config 解析结果（buildStatic 的返回） */
export interface FlowStatic {
  ok: boolean;
  err?: string;
  rules: StaticRule[];
  /** ③ 实际渲染的小方块：一个桶一块 */
  tiles: StaticRuleTile[];
  groups: StaticGroup[];
  nodes: StaticNode[];
  /** ⑤ 的全部行（④ 分组展开成成员行，含「其他」行） */
  nodeRows: StaticNodeRow[];
}

/** buildFlow 的静态输入：config 解析结果 + ②列显示信息（由组件补） */
export interface FlowStat extends FlowStatic {
  routerName: string;
  routerSub?: string;
}

/** 渲染用的一个节点块 */
export interface FlowNode {
  key: string;
  name: string;
  badge: string;
  sub: string;
  count: number;
  kind: FlowKind;
  stat: boolean;
  tip: string;
  order: number;
  proto?: string;
  group?: string;
  rowIcon?: string;
  deviceId?: string;
  deviceType?: ClientDeviceType;
  deviceManual?: boolean;
  deviceAutoType?: ClientDeviceType;
  deviceAutoReason?: string;
  band?: number;
  lat?: number;
  latState?: LatState;
  active?: boolean;
}

/** 路由 DHCP/ARP 名册里的一台局域网客户端 */
export interface ClientInfo {
  mac: string;
  name: string;
}

export type ClientMap = ReadonlyMap<string, ClientInfo>;
export type DelayMap = ReadonlyMap<string, number>;

/** 延时色档（阈值与 util.latClass / models.LAT_LOW=400 / LAT_MID=800 同一套） */
export type LatState = 'g' | 'y' | 'r' | 'none';

/** 一条横带（band）：一个 ④ 分组 = 一条带；无分组的直连/拦截单独一条置底 */
export interface FlowBand {
  key: string;
  label: string;
  kind: FlowKind;
  count: number;
  members: number;
  rules: number;
  group?: string;
}

export interface FlowEdge {
  key: string;
  from: string;
  to: string;
  count: number;
  kind: FlowKind;
  stat: boolean;
  active?: boolean;
}

export interface FlowSample {
  id: string;
  path: string[];
  kind: FlowKind;
}

export interface FlowStats {
  total: number;
  pcs: number;
  rules: number;
  ruleCards: number;
  groups: number;
  nodes: number;
  nodeRows: number;
  bands: number;
  hitRules: number;
}

export interface FlowLayout {
  stats: FlowStats;
  pcMode: 'mac' | 'ip';
  bands: FlowBand[];
  cols: Record<FlowCol, FlowNode[]>;
  edges: FlowEdge[];
  sample: FlowSample[];
  ok: boolean;
  targets: { name: string; count: number }[];
}

export interface ActivityState {
  totals: ReadonlyMap<string, number>;
  until: ReadonlyMap<string, number>;
  nodeUntil: ReadonlyMap<string, number>;
}

export interface ActivityStep {
  totals: Map<string, number>;
  until: Map<string, number>;
  nodeUntil: Map<string, number>;
  active: Set<string>;
  activeNodes: Set<string>;
}

export interface ActiveMarks {
  edges: ReadonlySet<string>;
  nodes: ReadonlySet<string>;
}

export interface FlowSize {
  w: number;
  h: number;
}

export interface FlowAnchor {
  outX?: number;
  outY?: number;
  x0: number;
  x1: number;
  cy: number;
}

export interface FlowBandGeom {
  key: string;
  label: string;
  kind: FlowKind;
  alt: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  members: number;
}

export interface FlowAddGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  d: string;
  tip: string;
}

export interface FlowColGeom {
  key: FlowCol;
  mark: string;
  title: string;
  sub: string;
  icon: string;
  total: number;
  rows: number;
  x: number;
  y: number;
  w: number;
  h: number;
  pillX: number;
  pillY: number;
  pillW: number;
  pillH: number;
  pillText: string;
  titlePx: number;
  showPill: boolean;
  add: FlowAddGeom | null;
}

export interface FlowNodeGeom {
  key: string;
  col: FlowCol;
  label: string;
  badge: string;
  count: number;
  kind: FlowKind;
  icon: string;
  x: number;
  y: number;
  w: number;
  h: number;
  mode: 'card' | 'tile' | 'cloud';
  iconSize: number;
  iconX: number;
  iconY: number;
  countX: number;
  countY: number;
  countAnchor: 'start' | 'middle' | 'end';
  tint: string;
  labelY: number;
  badgeY: number;
  labelX: number;
  labelAnchor: 'start' | 'middle' | 'end';
  tip: string;
  deviceId?: string;
  deviceType?: ClientDeviceType;
  deviceManual?: boolean;
  deviceAutoType?: ClientDeviceType;
  deviceAutoReason?: string;
  band?: number;
  latState?: LatState;
  active?: boolean;
}

export interface FlowEdgeGeom {
  key: string;
  from: string;
  to: string;
  d: string;
  count: number;
  kind: FlowKind;
  opacity: number;
  width: number;
  stat: boolean;
  active: boolean;
}

export interface FlowGeom {
  w: number;
  h: number;
  cols: FlowColGeom[];
  bands: FlowBandGeom[];
  nodes: FlowNodeGeom[];
  edges: FlowEdgeGeom[];
  anchors: Map<string, FlowAnchor>;
  fallback: (key: string) => FlowAnchor;
}

/** 六列列头文案（①②③④⑤⑥ 与 FLOW_COLS 一一对应） */
export const FLOW_HEADERS: { mark: string; title: string; sub: string; icon: string }[] = [
  { mark: '①', title: '设备', sub: '按源 IP', icon: '#ico-pc' },
  { mark: '②', title: '路由器', sub: 'sing-box', icon: '#ico-router' },
  { mark: '③', title: '规则集', sub: '一个桶一格 · 悬停看名字', icon: '#ico-rule' },
  { mark: '④', title: '分组', sub: 'Selector / URLTest', icon: '#ico-group' },
  { mark: '⑤', title: '节点', sub: '组成员方格', icon: '#ico-node' },
  { mark: '⑥', title: '互联网', sub: '悬停看目标', icon: '#ico-cloud' },
];

/** 每列节点块的图标（<defs> 里的 symbol） */
export const FLOW_ICONS: Record<FlowCol, string> = {
  pc: '#ico-pc',
  router: '#ico-router',
  rule: '#ico-rule',
  group: '#ico-group',
  node: '#ico-node',
  cloud: '#ico-cloud',
};

/** 布局常量（v4 分带模型：分组=横带，成员=方格网格） */
export const FLOW_GEO = {
  padX: 12,
  headerH: 44,
  topGap: 4,
  bandTopGap: 6,
  bandPadY: 3,
  bandGap: 5,
  minBandH: 34,
  bottomGap: 14,
  colGapMin: 10,
  colGapMax: 18,
  cloudGap: 32,
  tile: 21,
  tileGap: 5,
  tilePadX: 8,
  ruleH: 22,
  ruleSquare: 22,
  ruleTileGap: 5,
  ruleGap: 3,
  groupH: 32,
  pcTile: 34,
  pcLabelGap: 3,
  pcGap: 14,
  routerTile: 56,
  cloudW: 124,
  cloudH: 108,
  namePx: 5.3,
  badgePx: 5.0,
} as const;

/** 列宽规则：⑤ 150–190（每行 5–6 个方格），③④ 吃剩余宽度 */
export const COL_WIDTH: Record<FlowCol, { min: number; max: number; weight: number }> = {
  pc: { min: 112, max: 138, weight: 0.55 },
  router: { min: 100, max: 132, weight: 0.55 },
  rule: { min: 220, max: 292, weight: 1.0 },
  group: { min: 106, max: 143, weight: 0.55 },
  node: { min: 150, max: 420, weight: 1.6 },
  cloud: { min: 112, max: 150, weight: 0.6 },
};

/* ────────────────────────────── 公共小工具 ────────────────────────────── */

export function asObj(v: unknown): AnyObj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as AnyObj) : null;
}

export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

export function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

export function cmpName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function metaOf(c: Connection): ConnMeta {
  return (c.metadata ?? {}) as ConnMeta;
}

export function colOfKey(key: string): FlowCol {
  const i = key.indexOf(':');
  const head = i >= 0 ? key.slice(0, i) : key;
  return (FLOW_COLS as readonly string[]).includes(head) ? (head as FlowCol) : 'pc';
}

export function nameOfKey(key: string): string {
  const i = key.indexOf(':');
  return i >= 0 ? key.slice(i + 1) : key;
}

export function nodeKey(col: FlowCol, name: string): string {
  return `${col}:${name}`;
}

export function rowKey(group: string, node: string): string {
  return nodeKey('node', `${group || '-'}/${node}`);
}

export function splitRowKey(key: string): { group: string; node: string } {
  const name = nameOfKey(key);
  const i = name.indexOf('/');
  if (i < 0) return { group: '-', node: name };
  return { group: name.slice(0, i), node: name.slice(i + 1) };
}

const DIRECT_NAMES = new Set(['direct', 'direct-out', 'direct-outbound', '直连']);
const BLOCK_NAMES = new Set(['block', 'reject', 'drop', 'blocked', '拦截', 'block-out']);

export function flowKind(name: string): FlowKind {
  const n = (name ?? '').trim().toLowerCase();
  if (DIRECT_NAMES.has(n)) return 'direct';
  if (BLOCK_NAMES.has(n)) return 'block';
  return 'proxy';
}

export function kindBadge(kind: FlowKind): string {
  return kind === 'direct' ? '直连' : kind === 'block' ? '拦截' : '';
}

const PROTO_BADGE: Record<string, string> = {
  shadowsocks: 'ss',
  'shadowsocks-legacy': 'ss',
  shadowsocksr: 'ssr',
  vmess: 'vmess',
  vless: 'vless',
  trojan: 'trojan',
  hysteria: 'hy',
  hysteria2: 'hy2',
  tuic: 'tuic',
  anytls: 'anytls',
  shadowtls: 'stls',
  socks: 'socks',
  http: 'http',
  ssh: 'ssh',
  tor: 'tor',
  naive: 'naive',
  juicity: 'juicity',
  mieru: 'mieru',
  masque: 'masque',
  'masque-client': 'masque',
  wireguard: 'wg',
  direct: '直连',
  block: '拦截',
  dns: 'dns',
};

export function protoBadge(type: string): string {
  const t = (type ?? '').trim().toLowerCase();
  return PROTO_BADGE[t] ?? (t || '?');
}

export function protoTint(type: string): string {
  const t = (type ?? '').trim().toLowerCase();
  return PROTO_BADGE[t] ? `p-${PROTO_BADGE[t]}` : 'p-other';
}

export function groupBadge(tag: string, type: string): string {
  if (/balance|负载|均衡/i.test(tag ?? '')) return '负载均衡';
  return type === 'selector' ? '手动' : '延迟排序';
}

export function guessGroupBadge(tag: string): string {
  const n = (tag ?? '').toLowerCase();
  if (/urltest|url-test|url_test|auto|自动|延迟|测速|fallback|故障转移/.test(n)) return '延迟排序';
  if (/balance|负载|均衡/.test(n)) return '负载均衡';
  return '手动';
}

export function fitText(s: string, units: number): string {
  let used = 0;
  let out = '';
  for (const ch of s) {
    const w = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 2 : 1;
    if (used + w > units) return out ? out + '…' : s.slice(0, 1);
    used += w;
    out += ch;
  }
  return out;
}

export function latStateOf(delay: number | null | undefined): LatState {
  if (delay === null || delay === undefined || !Number.isFinite(delay)) return 'none';
  if (delay <= 0) return 'r';
  if (delay < LAT_LOW) return 'g';
  if (delay < LAT_MID) return 'y';
  return 'r';
}

export function latTextOf(delay: number | null | undefined, st: LatState): string {
  if (st === 'none' || delay === null || delay === undefined) return '未测速';
  if (delay <= 0) return '超时/失败';
  return `${delay} ms`;
}

const RE_DEV_PC =
  /(macbook|imac|mac[-_ ]?(?:mini|studio|pro)|thinkpad|ideapad|thinkbook|legion|desktop|laptop|workstation|minipc|proxmox|unraid|synology|qnap|truenas|fnos|电脑)|\b(?:pc|nas|pve|nuc|server|win(?:dows)?|ubuntu|debian|fedora)\b/i;
const RE_DEV_ROUTER =
  /(openwrt|immortalwrt|lede|istoreos|routeros|mikrotik|padavan|pandorabox|merlin|pfsense|opnsense|ikuai|glinet|nanopi|miwifi|edgerouter|unifi|tp[-_]?link|d[-_]?link|netgear|orbi|linksys|asus[-_]?rt|rt[-_](?:ax|ac)|gt[-_]?ax|redmi[-_]?(?:ax|router)|xiaomi[-_]?router|zyxel|eero|fritz|ruijie|mercusys|tenda|gateway|router|路由|网关|光猫)|\b(?:gl-[a-z0-9]+|r[2456]s|tl-[a-z0-9]+|xdr[0-9]+|deco|archer|ubnt|h3c|mesh|ap(?:[-_][a-z0-9]+)?)\b/i;
const RE_DEV_TABLET =
  /(ipad|tablet|平板|matepad|mediapad|mi[-_ ]?pad|xiaomi[-_ ]?pad|redmi[-_ ]?pad|galaxy[-_ ]?tab|tab[-_ ]?[sa]\d*|oppo[-_ ]?pad|vivo[-_ ]?pad|oneplus[-_ ]?pad|honor[-_ ]?pad|lenovo[-_ ]?tab|xiaoxin[-_ ]?pad|surface[-_ ]?(?:pro|go)|kindle|fire[-_ ]?hd)|\b(?:sm-[txp]\d+[a-z0-9]*|pad)\b/i;
const RE_DEV_PHONE =
  /(iphone|android|pixel|xiaomi|redmi|huawei|honor|oppo|vivo|realme|oneplus|iqoo|meizu|nubia|galaxy|xperia|nothing[-_ ]?phone|rog[-_ ]?phone|smartphone|手机)|\b(?:sm-[gsafn]\d+[a-z0-9]*|poco|moto[-_ ]?[a-z0-9]*|mi[-_]?(?:1\d|mix)|mate[-_]?\d{2}|nova[-_]?\d*|find[-_ ]?x\d*|phone|mobile)\b/i;
const RE_LAN_GATEWAY_IP = /^(192\.168\.\d+\.1|10\.\d+\.\d+\.1|172\.(?:1[6-9]|2\d|3[01])\.\d+\.1)$/;

/** 根据主机名 / 已纳管路由器 IP / 网关 IP 自动推断设备类型（未知与普通主机默认电脑） */
export function inferClientDeviceType(info: {
  name?: string;
  mac?: string;
  ips?: readonly string[];
  routerHosts?: ReadonlySet<string>;
}): { type: ClientDeviceType; reason: string } {
  const name = String(info?.name ?? '').trim();
  const ips = info?.ips ?? [];

  if (name) {
    if (RE_DEV_PC.test(name)) return { type: 'pc', reason: '主机名识别为电脑/服务器' };
    if (RE_DEV_ROUTER.test(name)) return { type: 'router', reason: '主机名识别为路由器' };
    if (RE_DEV_TABLET.test(name)) return { type: 'tablet', reason: '主机名识别为平板' };
    if (RE_DEV_PHONE.test(name)) return { type: 'phone', reason: '主机名识别为手机' };
  }

  for (const rawIp of ips) {
    const ip = String(rawIp ?? '').trim();
    if (!ip) continue;
    if (info?.routerHosts?.has(ip)) return { type: 'router', reason: '已纳管路由器 IP' };
    if (!name && RE_LAN_GATEWAY_IP.test(ip)) return { type: 'router', reason: '局域网网关 IP' };
  }

  return { type: 'pc', reason: '默认电脑图标' };
}

function isValidDeviceType(v: unknown): v is ClientDeviceType {
  return v === 'pc' || v === 'phone' || v === 'tablet' || v === 'router';
}

/** 结合手动覆盖记录（MAC 优先，其次 IP）与自动识别结果返回最终设备类型 */
export function resolveClientDeviceType(
  info: {
    name?: string;
    mac?: string;
    ips?: readonly string[];
    routerHosts?: ReadonlySet<string>;
  },
  overrides?: ClientIconOverrides | null,
): {
  type: ClientDeviceType;
  manual: boolean;
  inferred: { type: ClientDeviceType; reason: string };
} {
  const inferred = inferClientDeviceType(info);
  if (overrides) {
    const mac = String(info?.mac ?? '').trim().toLowerCase();
    if (mac && isValidDeviceType(overrides[mac])) {
      return { type: overrides[mac], manual: true, inferred };
    }
    for (const rawIp of info?.ips ?? []) {
      const ip = String(rawIp ?? '').trim().toLowerCase();
      if (ip && isValidDeviceType(overrides[ip])) {
        return { type: overrides[ip], manual: true, inferred };
      }
    }
  }
  return { type: inferred.type, manual: false, inferred };
}
