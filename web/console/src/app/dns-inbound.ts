/**
 * 「DNS 接管」的前置修复：给路由的 sing-box 补一个 DNS 入站。
 *
 * 背景（2026-11-29 实测）：DNS 接管的做法是把路由器 dnsmasq 的上游指到
 * `127.0.0.1:<port>`（sing-box 的本地 DNS）。这要求 sing-box **真的在该端口提供 DNS**
 * ——即 inbounds 里有一个 `direct`（旧名 dns-in）/`udp` 类型的入站。
 *
 * 甲（192.168.31.32）有：`{"type":"direct","tag":"dns-in","listen":"127.0.0.1","listen_port":5335}`
 * 乙（172.16.8.1）没有：inbounds 只有 `tun` + `mixed` ⇒ 接管被前置检查拒绝，
 * 强行指过去会让整网断解析。
 *
 * 本模块只做纯数据变换（不碰网络、不写盘），便于单测与"先预览再应用"。
 */

/** 与甲保持一致的默认端口 */
export const DNS_INBOUND_PORT = 5335;
/** 默认 tag */
export const DNS_INBOUND_TAG = 'dns-in';

export interface DnsInboundPlan {
  /** 变更后的配置文本（未变更时等于入参原样） */
  config: string;
  /** 是否新增了入站 */
  added: boolean;
  /** 未新增/失败的原因（added=false 时给出人类可读说明） */
  reason: string;
  /** 已存在的 DNS 入站 tag（若本来就有） */
  existing: string;
  /** 新增时用的 tag */
  tag: string;
  /** 新增的入站对象（便于界面上原样展示） */
  inbound: Record<string, unknown> | null;
}

/** 会提供 DNS 服务的入站类型：sing-box 里是 `direct`（旧名 dns-in）与 `udp` */
const DNS_INBOUND_TYPES = new Set(['direct', 'udp']);

function asInbounds(cfg: Record<string, unknown>): unknown[] {
  const v = cfg['inbounds'];
  return Array.isArray(v) ? v : [];
}

function numOf(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return NaN;
}

/** 是不是一个"在某端口提供 DNS"的入站 */
function servesDnsOn(b: unknown, port: number): boolean {
  if (!b || typeof b !== 'object') return false;
  const o = b as Record<string, unknown>;
  const type = String(o['type'] ?? '');
  if (!DNS_INBOUND_TYPES.has(type)) return false;
  return numOf(o['listen_port']) === port;
}

/**
 * 配置里是否已经有在 `port` 提供 DNS 的入站。
 * （不校验 listen 地址：0.0.0.0 / 127.0.0.1 / ::1 都能被本机 dnsmasq 访问）
 */
export function hasDnsInbound(cfg: unknown, port: number = DNS_INBOUND_PORT): boolean {
  if (!cfg || typeof cfg !== 'object') return false;
  return asInbounds(cfg as Record<string, unknown>).some((b) => servesDnsOn(b, port));
}

/** 找出已有的 DNS 入站 tag（没有则空串） */
export function dnsInboundTag(cfg: unknown, port: number = DNS_INBOUND_PORT): string {
  if (!cfg || typeof cfg !== 'object') return '';
  const hit = asInbounds(cfg as Record<string, unknown>).find((b) => servesDnsOn(b, port));
  return hit ? String((hit as Record<string, unknown>)['tag'] ?? '') : '';
}

/**
 * 生成"补 DNS 入站"的方案。
 *
 * 拒绝的两种情况（都会导致整网断解析，不能瞎补）：
 *  1. 配置不是合法 JSON 对象；
 *  2. **没有可用的 DNS 上游**（`dns.servers` 为空）——此时 sing-box 会退回系统解析器，
 *     而系统解析器就是 dnsmasq 自己，形成 `dnsmasq → sing-box → dnsmasq` 的回环。
 */
export function addDnsInbound(cfgText: string, port: number = DNS_INBOUND_PORT): DnsInboundPlan {
  const fail = (reason: string): DnsInboundPlan => ({
    config: cfgText,
    added: false,
    reason,
    existing: '',
    tag: '',
    inbound: null,
  });

  let cfg: unknown;
  try {
    cfg = JSON.parse(cfgText);
  } catch (e) {
    return fail('配置不是合法 JSON：' + (e instanceof Error ? e.message : String(e)));
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return fail('配置根节点不是对象，无法插入入站');
  }
  const root = cfg as Record<string, unknown>;

  const existingTag = dnsInboundTag(root, port);
  if (existingTag !== '' || hasDnsInbound(root, port)) {
    return {
      config: cfgText,
      added: false,
      reason: `已经有在 ${port} 端口提供 DNS 的入站${existingTag ? `（tag=${existingTag}）` : ''}，无需补`,
      existing: existingTag,
      tag: '',
      inbound: null,
    };
  }

  // 防回环：必须有明确的 DNS 上游
  const dns = root['dns'];
  const servers = dns && typeof dns === 'object' ? (dns as Record<string, unknown>)['servers'] : undefined;
  if (!Array.isArray(servers) || servers.length === 0) {
    return fail(
      'dns 段没有上游服务器（dns.servers 为空）。此时补入站会让 sing-box 退回系统解析器，' +
        '而系统解析器正是 dnsmasq 自己，形成回环。请先配好 dns 段（例如 geosite-cn→阿里、其余→DoH 经代理）。',
    );
  }

  // tag 去重
  const inbounds = Array.isArray(root['inbounds']) ? [...(root['inbounds'] as unknown[])] : [];
  const takenTags = new Set(
    inbounds
      .map((b) => (b && typeof b === 'object' ? String((b as Record<string, unknown>)['tag'] ?? '') : ''))
      .filter((t) => t !== ''),
  );
  let tag = DNS_INBOUND_TAG;
  if (takenTags.has(tag)) tag = `${DNS_INBOUND_TAG}-${port}`;
  let n = 2;
  while (takenTags.has(tag)) tag = `${DNS_INBOUND_TAG}-${port}-${n++}`;

  const inbound = { type: 'direct', tag, listen: '127.0.0.1', listen_port: port };
  inbounds.push(inbound);
  root['inbounds'] = inbounds;

  return {
    config: JSON.stringify(root, null, 2) + '\n',
    added: true,
    reason: '',
    existing: '',
    tag,
    inbound,
  };
}

/** 给界面用的一句话摘要 */
export function describePlan(plan: DnsInboundPlan): string {
  if (plan.added) {
    return `将新增入站 ${JSON.stringify(plan.inbound)}（tag=${plan.tag}）`;
  }
  return plan.reason || '无需变更';
}
/**
 * 「开启接管」前的判定：返回需要先弹框说明的问题。
 * 空 code = 可以直接接管。
 */
export interface TakeoverBlock {
  /** ''=可以接管；'taken'=已接管；'no-inbound'=缺 DNS 入站（可自动修复） */
  code: '' | 'taken' | 'no-inbound';
  /** 弹框标题（给用户看的一句话问题描述） */
  title: string;
}

export function takeoverBlock(
  st: { singboxDns: boolean; takenOver: boolean } | null | undefined,
): TakeoverBlock {
  if (!st) return { code: '', title: '' };
  if (st.takenOver) return { code: 'taken', title: '当前已经是接管状态，无需重复操作' };
  if (!st.singboxDns) {
    return { code: 'no-inbound', title: 'sing-box 缺少 DNS 入站，无法接管' };
  }
  return { code: '', title: '' };
}
