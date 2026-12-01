import { AnyObj } from './config-ops';

/**
 * VPS 部署结果 → 共享节点池条目 的纯逻辑（单独成文件便于单测）。
 *
 * 后端 POST /vps/deploy 成功后返回 `node`（一个 masque-client endpoint）。
 * 这里负责：校验形状、处理池内 tag 冲突（同 tag 会覆盖别的来源的节点，不能不管）。
 */

/** 池内 tag 去冲突：desired → desired-2 → desired-3 …（最多 20 次，仍冲突则加短随机后缀） */
export function resolvePoolTag(desired: string, taken: readonly string[]): string {
  const set = new Set(taken.map((t) => String(t ?? '').trim()).filter(Boolean));
  const base = (String(desired ?? '').trim() || 'vps').slice(0, 40);
  if (!set.has(base)) return base;
  for (let i = 2; i <= 20; i++) {
    const t = `${base}-${i}`;
    if (!set.has(t)) return t;
  }
  return `${base}-${Date.now().toString(36).slice(-4)}`;
}

export interface PoolNodeBuild {
  ok: boolean;
  node?: AnyObj;
  /** 最终写进池的 tag（可能与后端给的不同） */
  tag?: string;
  /** tag 是否被改过（界面要提示） */
  renamed?: boolean;
  reason?: string;
}

/**
 * 把部署返回的 endpoint 变成可直接喂给 SharedPoolService.addNode 的节点。
 * taken = 池里已被其它来源占用的 tag（同来源的会被覆盖，所以不用排除）。
 */
export function buildPoolNode(
  host: string,
  node: AnyObj | null | undefined,
  taken: readonly string[],
): PoolNodeBuild {
  if (!host || !String(host).trim()) return { ok: false, reason: '缺少 VPS 主机名' };
  if (!node || typeof node !== 'object') return { ok: false, reason: '部署结果里没有节点' };
  const type = String(node['type'] ?? '').trim();
  if (type !== 'masque-client') return { ok: false, reason: `只接受 masque-client 端点，实际是「${type || '空'}」` };
  const server = String(node['server'] ?? '').trim();
  if (!server) return { ok: false, reason: '节点缺少 server' };
  const rawTag = String(node['tag'] ?? '').trim();
  if (!rawTag) return { ok: false, reason: '节点缺少 tag' };
  const finalTag = resolvePoolTag(rawTag, taken);
  const out = { ...structuredClone(node), tag: finalTag } as AnyObj;
  return { ok: true, node: out, tag: finalTag, renamed: finalTag !== rawTag };
}

/** 与 VpsReq 对应但放在 vps-model 里，避免纯逻辑文件依赖 service */
export interface ProbeFormLike {
  host: string;
  name: string;
  user: string;
  password: string;
  port: number;
  sni: string;
  listenPort: number;
  addrPool: string;
  certMode: string;
  certPath: string;
  keyPath: string;
  version: string;
}

export interface ProbeRemoteLike {
  listenPort?: number;
  addrPool?: string;
  certPath?: string;
  keyPath?: string;
  sni?: string;
  hasPassword?: boolean;
}

/**
 * 把「探测到的远端现网配置」回填进表单（纯函数）。
 * 用于「已在跑的老部署」：用户本来不知道它的端口/地址池/证书路径，探测一次就补齐，
 * 然后直接「加入台账」，不用去翻服务器。
 * 返回 applied（给人看的已回填项），界面据此提示"按现网配置填充，可改"。
 */
export function applyProbeToForm<T extends ProbeFormLike>(
  form: T,
  remote: ProbeRemoteLike | null | undefined,
): { form: T; applied: string[] } {
  const applied: string[] = [];
  if (!remote) return { form, applied };
  const next: T = { ...form };
  if (remote.listenPort && remote.listenPort > 0 && next.listenPort !== remote.listenPort) {
    next.listenPort = remote.listenPort;
    applied.push(`UDP 端口 ${remote.listenPort}`);
  }
  if (remote.addrPool && next.addrPool !== remote.addrPool) {
    next.addrPool = remote.addrPool;
    applied.push(`地址池 ${remote.addrPool}`);
  }
  if (remote.sni && next.sni !== remote.sni) {
    next.sni = remote.sni;
    applied.push(`SNI ${remote.sni}`);
  }
  if (remote.certPath && remote.keyPath && next.certPath !== remote.certPath) {
    next.certMode = 'existing';
    next.certPath = remote.certPath;
    next.keyPath = remote.keyPath;
    applied.push('复用现网证书');
  }
  return { form: next, applied };
}

// ---- sing-box 版本管理与自动更新纯逻辑 ----

export const DEFAULT_VPS_BIN = '/opt/sing-box-masque/sing-box';
export const DEFAULT_VPS_CONFIG = '/etc/sing-box-masque/config.json';
export const DEFAULT_VPS_SERVICE = 'sing-box-masque';

const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)\.[0-9]+)?$/;

function splitSemver(v: string): { nums: [number, number, number]; rank: number; pre: number } {
  const clean = String(v ?? '').trim().replace(/^v/i, '');
  const dash = clean.indexOf('-');
  const main = dash >= 0 ? clean.slice(0, dash) : clean;
  const rest = dash >= 0 ? clean.slice(dash + 1) : '';
  const parts = main.split('.').map((x) => {
    const n = Number.parseInt(x, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  let rank = 3;
  if (rest.startsWith('alpha')) rank = 0;
  else if (rest.startsWith('beta')) rank = 1;
  else if (rest.startsWith('rc')) rank = 2;
  let pre = 0;
  if (rest) {
    const dot = rest.lastIndexOf('.');
    const tail = dot >= 0 ? rest.slice(dot + 1) : rest;
    const p = Number.parseInt(tail, 10);
    pre = Number.isFinite(p) && p >= 0 ? p : 0;
  }
  return {
    nums: [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0],
    rank,
    pre,
  };
}

/** 比较两个 sing-box 版本号（支持 1.15.0-alpha.15 与 1.14.9；数值比较，不按字典序） */
export function compareSemver(a: string, b: string): number {
  const pa = splitSemver(a);
  const pb = splitSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1;
  }
  if (pa.rank !== pb.rank) return pa.rank < pb.rank ? -1 : 1;
  if (pa.pre !== pb.pre) return pa.pre < pb.pre ? -1 : 1;
  return 0;
}

/** 从官方清单里按通道（prerelease | stable）挑最高版本 */
export function latestForChannel(
  releases: readonly { version: string; prerelease?: boolean }[],
  channel: string,
): string {
  const stableOnly = String(channel ?? '').trim().toLowerCase() === 'stable';
  let best = '';
  for (const r of releases) {
    if (!r?.version) continue;
    if (stableOnly && r.prerelease) continue;
    if (!best || compareSemver(r.version, best) > 0) best = r.version;
  }
  return best;
}

/** 是否存在更高版本（两方均须为标准版本号且 latest > current；绝不触发降级） */
export function hasNewerVersion(
  current: string | null | undefined,
  latest: string | null | undefined,
): boolean {
  const cur = String(current ?? '').trim().replace(/^v/i, '');
  const lat = String(latest ?? '').trim().replace(/^v/i, '');
  if (!SEMVER_RE.test(cur) || !SEMVER_RE.test(lat)) return false;
  return compareSemver(lat, cur) > 0;
}

/** 按目标 VPS libc 推荐包变体（musl → 'musl'；glibc/默认 → ''） */
export function recommendedVariantForLibc(libc: string | null | undefined): string {
  return String(libc ?? '').trim().toLowerCase() === 'musl' ? 'musl' : '';
}

/** 传输实时统计（下载或 SSH 上传） */
export interface VpsTransferStat {
  kind: 'download' | 'upload' | string;
  done: number;
  total: number;
  pct: number;
  bps: number;
}

/** 单步进度 */
export interface VpsProgressStep {
  key: string;
  label: string;
  state: 'pending' | 'active' | 'done' | 'failed' | 'skipped' | string;
  detail?: string;
  secs?: number;
}

/** 单台 VPS 的实时版本操作进度 */
export interface VpsOpProgress {
  host: string;
  name: string;
  action: 'upgrade' | 'rollback' | 'check' | string;
  trigger: string;
  fromVersion: string;
  targetVersion: string;
  status: 'running' | 'ok' | 'uptodate' | 'skipped' | 'rolled_back' | 'failed' | string;
  stage: string;
  stageLabel: string;
  detail: string;
  percent: number;
  transfer?: VpsTransferStat;
  steps: VpsProgressStep[];
  startedAt: string;
  updatedAt: string;
  elapsedSecs: number;
  error?: string;
}

/** 后台自动更新巡检全局进度 */
export interface VpsSweepProgress {
  running: boolean;
  trigger: string;
  onlyHost?: string;
  total: number;
  index: number;
  currentHost?: string;
  currentName?: string;
  stage: 'releases' | 'host' | 'done' | string;
  detail: string;
  updated: number;
  skipped: number;
  failed: number;
  startedAt: string;
  updatedAt: string;
  elapsedSecs: number;
  error?: string;
}

export interface VpsProgressResp {
  ok: boolean;
  item?: VpsOpProgress;
  items: Record<string, VpsOpProgress>;
  activeHosts?: string[];
  sweep?: VpsSweepProgress;
}

/** 左侧台账行与详情头部的部署状态徽标（未验证 / 部署失败 / 已部署 / 未部署） */
export function hostManageState(v: {
  state?: string;
  installedVersion?: string;
  version?: string;
  sshVerified?: boolean;
  hasPassword?: boolean;
}): { label: string; kind: 'ok' | 'bad' | 'dim' | 'warn' } {
  if (v?.sshVerified === false) return { label: '未验证', kind: 'warn' };
  if (v?.state === 'failed') return { label: '部署失败', kind: 'bad' };
  if (v?.state === 'deployed' || String(v?.installedVersion ?? '').trim() || String(v?.version ?? '').trim()) {
    return { label: '已部署', kind: 'ok' };
  }
  return { label: '未部署', kind: 'dim' };
}

/** 从共享池节点构造加入「远程 VPS」台账的请求（无 SSH 凭据，标为 allowNoPassword -> 未验证） */
export function buildVpsReqFromPoolNode(item: {
  tag: string;
  node: AnyObj;
}): {
  ok: boolean;
  host?: string;
  req?: ProbeFormLike & { allowNoPassword: boolean; nodeJson: string };
  reason?: string;
} {
  const node = item?.node;
  if (!node || typeof node !== 'object') {
    return { ok: false, reason: '节点配置为空' };
  }
  const host = String(node['server'] ?? '').trim();
  if (!host) {
    return { ok: false, reason: '该节点缺少 server 地址，无法加入远程 VPS' };
  }
  const rawPort = Number(node['server_port']);
  const listenPort = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535 ? Math.floor(rawPort) : 443;
  const tls = node['tls'] as AnyObj | undefined;
  const sni = String(tls?.['server_name'] ?? '').trim() || host;
  const name = String(item.tag ?? '').trim() || host;
  return {
    ok: true,
    host,
    req: {
      host,
      name,
      user: 'root',
      password: '',
      port: 22,
      sni,
      listenPort,
      addrPool: '',
      certMode: 'self',
      certPath: '',
      keyPath: '',
      version: '',
      allowNoPassword: true,
      nodeJson: JSON.stringify(node),
    },
  };
}

/** 把 VPS 上的端口/SNI 参数同步映射到对应的 client 节点 JSON（纯函数） */
export function applyVpsParamsToClientNode(
  node: AnyObj,
  patch: { listenPort?: number; sni?: string },
): AnyObj {
  const out = structuredClone(node);
  if (patch.listenPort && patch.listenPort > 0 && patch.listenPort <= 65535) {
    out['server_port'] = patch.listenPort;
  }
  const nextSni = String(patch.sni ?? '').trim();
  if (nextSni) {
    const tls = (out['tls'] && typeof out['tls'] === 'object' ? out['tls'] : null) as AnyObj | null;
    const oldSni = String(tls?.['server_name'] ?? '').trim();
    const curServer = String(out['server'] ?? '').trim();
    if (!curServer || (oldSni && curServer === oldSni)) {
      out['server'] = nextSni;
    }
    if (tls) {
      tls['server_name'] = nextSni;
    } else if (String(out['type'] ?? '') === 'masque-client') {
      out['tls'] = { enabled: true, server_name: nextSni, insecure: true };
    }
  }
  return out;
}

/** 把后台 lastUpdateStatus 映射成人话标签与样式级别 */
export function formatUpdateStatus(
  status: string | null | undefined,
  hasChecked = false,
): { label: string; kind: 'ok' | 'bad' | 'warn' | 'dim' | 'run' } {
  const s = String(status ?? '').trim();
  switch (s) {
    case 'running':
      return { label: '更新中', kind: 'run' };
    case 'ok':
      return { label: '已更新', kind: 'ok' };
    case 'uptodate':
      return { label: '已是最新', kind: 'ok' };
    case 'rolled_back':
      return { label: '已自动回滚', kind: 'warn' };
    case 'skipped':
      return { label: '已跳过', kind: 'dim' };
    case 'failed':
      return { label: '更新失败', kind: 'bad' };
    default:
      if (!s && hasChecked) return { label: '已探测', kind: 'dim' };
      return { label: s || '未检查', kind: 'dim' };
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatTransfer(t: VpsTransferStat | null | undefined): string {
  if (!t) return '';
  const speed = t.bps > 0 ? ` · ${formatBytes(t.bps)}/s` : '';
  if (t.total > 0) {
    const pct = t.pct >= 0
      ? Math.max(0, Math.min(100, Math.round(t.pct)))
      : Math.max(0, Math.min(100, Math.round((t.done * 100) / t.total)));
    return `${formatBytes(t.done)} / ${formatBytes(t.total)} (${pct}%)${speed}`;
  }
  return `${formatBytes(t.done)}${speed}`;
}

export function progressBadgeText(p: VpsOpProgress | null | undefined): string {
  if (!p) return '';
  if (p.status !== 'running') return formatUpdateStatus(p.status).label;
  if (p.transfer) {
    const verb = p.transfer.kind === 'download' ? '下载中' : '上传中';
    if (p.transfer.pct >= 0) {
      return `${verb} ${Math.max(0, Math.min(100, Math.round(p.transfer.pct)))}%`;
    }
    return `${verb}…`;
  }
  switch (p.stage) {
    case 'probe':
      return '探测中…';
    case 'package':
      return '准备中…';
    case 'upload':
      return p.percent > 0 ? `上传中 ${Math.round(p.percent)}%` : '上传中…';
    case 'apply':
      return p.action === 'rollback' ? '回滚重启中…' : '重启校验中…';
    case 'verify':
      return '确认中…';
    case 'check':
      return '检查中…';
    default:
      if (p.action === 'rollback') return '回滚中…';
      if (p.action === 'check') return '检查中…';
      return p.percent > 0 ? `升级中 ${Math.round(p.percent)}%` : '升级中…';
  }
}

export function buildOptimisticProgress(
  host: string,
  name: string,
  action: 'upgrade' | 'rollback' | 'check',
  fromVersion: string,
  targetVersion: string,
): VpsOpProgress {
  const now = new Date().toISOString();
  const steps: VpsProgressStep[] = action === 'rollback'
    ? [
      { key: 'probe', label: '探测远端环境与备份', state: 'active', detail: '正在发送请求并连接 VPS…' },
      { key: 'apply', label: '解压备份并重启服务', state: 'pending' },
      { key: 'verify', label: '回读确认回滚状态', state: 'pending' },
    ]
    : action === 'check'
      ? [
        { key: 'probe', label: '探测远端当前版本', state: 'active', detail: '正在连接 VPS…' },
        { key: 'check', label: '比对通道最新版本', state: 'pending' },
      ]
      : [
        { key: 'probe', label: '探测远端环境', state: 'active', detail: '正在发送请求并连接 VPS…' },
        { key: 'package', label: '准备安装包', state: 'pending' },
        { key: 'upload', label: '上传二进制到 VPS', state: 'pending' },
        { key: 'apply', label: '校验配置并替换重启', state: 'pending' },
        { key: 'verify', label: '回读确认新状态', state: 'pending' },
      ];
  return {
    host,
    name,
    action,
    trigger: action === 'rollback' ? 'rollback' : 'manual',
    fromVersion,
    targetVersion,
    status: 'running',
    stage: 'probe',
    stageLabel: steps[0]?.label ?? '探测远端环境',
    detail: '正在发送请求并连接 VPS…',
    percent: 2,
    steps,
    startedAt: now,
    updatedAt: now,
    elapsedSecs: 0,
  };
}

const STEP_SHORT_NAMES: Record<string, string> = {
  probe: '探测',
  package: '准备',
  upload: '上传',
  apply: '重启',
  verify: '确认',
  check: '比对',
};

export function summarizeStepTimings(steps: readonly VpsProgressStep[]): string {
  const parts: string[] = [];
  for (const s of steps) {
    if (!s) continue;
    const label = STEP_SHORT_NAMES[s.key] ?? s.label;
    if (s.state === 'done') {
      const sec = Number.isFinite(s.secs) ? (s.secs ?? 0).toFixed(1) : '0.0';
      parts.push(`${label} ${sec}s`);
    } else if (s.state === 'skipped') {
      parts.push(`${label} 跳过`);
    } else if (s.state === 'failed') {
      parts.push(`${label} 失败`);
    }
  }
  return parts.join(' · ');
}

/** 解析 VPS 实际使用的二进制/配置/systemd 服务名（空字段回落默认 masque 布局） */
export function effectiveLayout(v: {
  binPath?: string;
  configPath?: string;
  serviceName?: string;
}): { binPath: string; configPath: string; serviceName: string; isCustom: boolean } {
  const binPath = String(v?.binPath ?? '').trim() || DEFAULT_VPS_BIN;
  const configPath = String(v?.configPath ?? '').trim() || DEFAULT_VPS_CONFIG;
  const svcRaw = String(v?.serviceName ?? '').trim().replace(/\.service$/, '');
  const serviceName = svcRaw || DEFAULT_VPS_SERVICE;
  const isCustom =
    binPath !== DEFAULT_VPS_BIN ||
    configPath !== DEFAULT_VPS_CONFIG ||
    serviceName !== DEFAULT_VPS_SERVICE;
  return { binPath, configPath, serviceName, isCustom };
}

function normArch(arch: string): string {
  const a = String(arch ?? '').trim().toLowerCase();
  if (a === 'x86_64') return 'amd64';
  if (a === 'aarch64') return 'arm64';
  return a;
}

/** 为升级下拉生成两组选项：「99 已缓存」与「官方版本（未缓存，选择即自动下载并升级）」 */
export function buildVersionOptions(
  cache: readonly { version: string; arch: string; variant: string }[],
  releases: readonly { version: string; prerelease?: boolean; note?: string }[],
  arch: string,
  libc: string,
): { cached: string[]; downloadable: { version: string; note: string; prerelease: boolean }[] } {
  const targetArch = normArch(arch);
  const wantMusl = recommendedVariantForLibc(libc) === 'musl';
  const cachedSet = new Set<string>();
  for (const c of cache) {
    if (!c?.version) continue;
    if (targetArch && normArch(c.arch) !== targetArch) continue;
    const cv = String(c.variant ?? '').trim().toLowerCase();
    if (wantMusl) {
      if (cv !== 'musl') continue;
    } else if (cv !== '' && cv !== 'glibc') {
      continue;
    }
    cachedSet.add(c.version);
  }
  const cached = [...cachedSet].sort((a, b) => compareSemver(b, a));
  const dlMap = new Map<string, { version: string; note: string; prerelease: boolean }>();
  for (const r of releases) {
    if (!r?.version || cachedSet.has(r.version) || dlMap.has(r.version)) continue;
    const pre = !!r.prerelease || r.version.includes('-');
    dlMap.set(r.version, {
      version: r.version,
      note: r.note || (pre ? 'pre' : 'stable'),
      prerelease: pre,
    });
  }
  const downloadable = [...dlMap.values()].sort((a, b) => compareSemver(b.version, a.version));
  return { cached, downloadable };
}

// ---- 服务端 Client 清单展示与共享池匹配纯逻辑 ----

const PROTOCOL_LABELS: Record<string, string> = {
  'masque-client': 'MASQUE',
  masque: 'MASQUE',
  shadowsocks: 'Shadowsocks',
  vmess: 'VMess',
  vless: 'VLESS',
  trojan: 'Trojan',
  hysteria2: 'Hysteria2',
  tuic: 'TUIC',
  anytls: 'AnyTLS',
};

/** 协议显示名（统一人类可读标签） */
export function clientProtocolLabel(protocol: string | null | undefined): string {
  const key = String(protocol ?? '').trim().toLowerCase();
  return PROTOCOL_LABELS[key] ?? (key || 'unknown');
}

/** 构造 Client 行次要标签（网络 / 传输+路径 / TLS） */
export function clientMetaChips(c: {
  network?: string;
  transport?: string;
  path?: string;
  tls?: boolean;
  sni?: string;
  server?: string;
}): string[] {
  const chips: string[] = [];
  const net = String(c?.network ?? '').trim();
  if (net) chips.push(net.toUpperCase());
  const tr = String(c?.transport ?? '').trim().toLowerCase();
  const path = String(c?.path ?? '').trim();
  if (tr) {
    chips.push(path ? `${tr.toUpperCase()} ${path}` : tr.toUpperCase());
  }
  if (c?.tls) {
    const sni = String(c?.sni ?? '').trim();
    const srv = String(c?.server ?? '').trim();
    chips.push(sni && sni !== srv ? `TLS (${sni})` : 'TLS');
  }
  return chips;
}

/**
 * 判断一条服务端提取出的 Client 是否已经在共享节点池中（synced / drifted / none）：
 *   1. 按去掉 tag 的配置指纹（fpFn）完全一致 → synced（优先归属同 host，再任意同配置条目）；
 *   2. 若指纹不等：主节点对比 vpsHost === host 且 kind 一致 → drifted；
 *   3. 附属节点对比 sourceApi === 'vps-client:' + host && tag && kind → drifted；
 *   4. 否则 → none。
 */
export function matchClientInPool(
  entry: {
    tag: string;
    kind: 'endpoint' | 'outbound';
    primary?: boolean;
    node: AnyObj;
  },
  poolNodes: readonly {
    id: string;
    tag: string;
    kind: 'endpoint' | 'outbound';
    sourceApi: string;
    vpsHost?: string;
    node: AnyObj;
  }[],
  host: string,
  fpFn: (node: AnyObj, kind: 'endpoint' | 'outbound') => string,
): { state: 'synced' | 'drifted' | 'none'; poolTag?: string; poolId?: string } {
  const h = String(host ?? '').trim();
  const fp = fpFn(entry.node, entry.kind);
  const fpHits = poolNodes.filter((n) => fpFn(n.node, n.kind) === fp);
  if (fpHits.length) {
    const preferred =
      fpHits.find((n) => n.vpsHost === h || n.sourceApi === 'vps-client:' + h || n.sourceApi === 'vps:' + h)
      ?? fpHits[0];
    return { state: 'synced', poolTag: preferred.tag, poolId: preferred.id };
  }
  if (entry.primary && h) {
    const byVps = poolNodes.find(
      (n) => (n.vpsHost === h || (!n.vpsHost && n.sourceApi === 'vps:' + h)) && n.kind === entry.kind,
    );
    if (byVps) return { state: 'drifted', poolTag: byVps.tag, poolId: byVps.id };
  }
  if (h) {
    const sub = poolNodes.find(
      (n) => n.sourceApi === 'vps-client:' + h && n.tag === entry.tag && n.kind === entry.kind,
    );
    if (sub) return { state: 'drifted', poolTag: sub.tag, poolId: sub.id };
  }
  return { state: 'none' };
}

// ---- 服务端接入配置（inbounds / endpoints）增删改表单与序列化纯逻辑 ----

export const DEFAULT_PROXY_SERVICE = 'sing-box-proxy';
export const DEFAULT_PROXY_CONFIG = '/etc/sing-box-proxy/config.json';

export const INBOUND_PROTOCOLS = [
  { value: 'shadowsocks', label: 'Shadowsocks' },
  { value: 'vmess', label: 'VMess' },
  { value: 'vless', label: 'VLESS' },
  { value: 'trojan', label: 'Trojan' },
  { value: 'hysteria2', label: 'Hysteria2' },
  { value: 'tuic', label: 'TUIC' },
  { value: 'anytls', label: 'AnyTLS' },
] as const;

/** 支持 REALITY 的入站协议（sing-box 的 reality 挂在 tls 上，面板先开放 vless） */
export const REALITY_PROTOCOLS = ['vless'] as const;

export function supportsReality(protocol: string): boolean {
  return (REALITY_PROTOCOLS as readonly string[]).includes(String(protocol ?? '').trim().toLowerCase());
}

/** REALITY short_id：8 字节随机 → 16 位十六进制 */
export function generateRealityShortId(): string {
  const b = randomBytes(8);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export const SS_METHODS = [
  'aes-256-gcm',
  'chacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
] as const;

export interface InboundFormDraft {
  mode: 'create' | 'update';
  service: string;
  configPath: string;
  section: 'inbounds' | 'endpoints';
  origTag: string;
  origType: string;
  origPort: number;
  origIndex: number;
  viaProxy: string;
  protocol: string;
  tag: string;
  listen: string;
  listenPort: number;
  network: string;
  method: string;
  password: string;
  username: string;
  uuid: string;
  flow: string;
  mtu: number;
  addrPool: string;
  tlsEnabled: boolean;
  tlsServerName: string;
  tlsCertPath: string;
  tlsKeyPath: string;
  /** REALITY：免证书，用 X25519 私钥 + short_id，未认证连接回落到 handshake 目标 */
  realityEnabled: boolean;
  realityPrivateKey: string;
  /** 由私钥推导 / 后端返回的公钥（只读展示；写回服务端配置不需要） */
  realityPublicKey: string;
  realityShortId: string;
  realityHandshakeServer: string;
  realityHandshakePort: number;
  transportType: string;
  wsPath: string;
  grpcServiceName: string;
  extraFields?: AnyObj;
  extraTls?: AnyObj;
  extraReality?: AnyObj;
  extraTransport?: AnyObj;
}

function randomBytes(len: number): Uint8Array {
  const arr = new Uint8Array(len);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < len; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return arr;
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  if (typeof globalThis.btoa === 'function') return globalThis.btoa(bin);
  const gBuf = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer;
  return gBuf ? gBuf.from(bytes).toString('base64') : '';
}

/** 生成随机密码 / UUID / SS-2022 base64 密钥 / WS 路径 */
export function generateInboundSecret(
  kind: 'password' | 'uuid' | 'ss2022-128' | 'ss2022-256' | 'wspath',
): string {
  if (kind === 'uuid') {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const b = randomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  if (kind === 'ss2022-128') return encodeBase64Bytes(randomBytes(16));
  if (kind === 'ss2022-256') return encodeBase64Bytes(randomBytes(32));
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const rand = randomBytes(kind === 'wspath' ? 10 : 20);
  let out = '';
  for (let i = 0; i < rand.length; i++) out += chars[rand[i] % chars.length];
  return kind === 'wspath' ? '/' + out : out;
}

/** 从 10000..59999 中选一个不与 usedPorts 冲突的监听端口 */
export function pickAvailableInboundPort(usedPorts: readonly number[], preferred = 0): number {
  const taken = new Set(usedPorts.filter((p) => Number.isFinite(p) && p > 0 && p <= 65535));
  if (preferred > 0 && preferred <= 65535 && !taken.has(preferred)) {
    return preferred;
  }
  const seed = (randomBytes(2)[0] * 256 + randomBytes(2)[1]) % 40000;
  for (let i = 0; i < 500; i++) {
    const p = 10000 + ((seed + i * 37) % 50000);
    if (!taken.has(p)) return p;
  }
  return 28443;
}

const HANDLED_SERVER_KEYS = new Set([
  'type',
  'tag',
  'listen',
  'listen_port',
  'network',
  'method',
  'password',
  'users',
  'address',
  'mtu',
  'tls',
  'transport',
]);
const HANDLED_TLS_KEYS = new Set(['enabled', 'server_name', 'certificate_path', 'key_path', 'reality']);
const HANDLED_REALITY_KEYS = new Set(['enabled', 'private_key', 'short_id', 'handshake']);
const HANDLED_TR_KEYS = new Set(['type', 'path', 'service_name']);

/** 将服务端 JSON 对象映射进表单草稿（保留未知扩展字段） */
export function inboundDraftFromServerObj(
  src: AnyObj,
  base: InboundFormDraft,
  vps?: { host?: string; sni?: string; certPath?: string; keyPath?: string },
): InboundFormDraft {
  const obj = src && typeof src === 'object' ? src : {};
  const protoRaw = String(obj['type'] ?? base.protocol ?? '').trim().toLowerCase();
  const section: 'inbounds' | 'endpoints' = protoRaw === 'masque-server' ? 'endpoints' : base.section;
  const listenPort = Number(obj['listen_port']) > 0 ? Number(obj['listen_port']) : base.listenPort;
  const users = Array.isArray(obj['users']) ? (obj['users'] as AnyObj[]) : [];
  const u0 = users[0] && typeof users[0] === 'object' ? users[0] : {};
  const addrs = Array.isArray(obj['address']) ? obj['address'].map(String) : [];

  const tlsObj = obj['tls'] && typeof obj['tls'] === 'object' ? (obj['tls'] as AnyObj) : null;
  const trObj = obj['transport'] && typeof obj['transport'] === 'object' ? (obj['transport'] as AnyObj) : null;

  const extraFields: AnyObj = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!HANDLED_SERVER_KEYS.has(k)) extraFields[k] = structuredClone(v);
  }
  const extraTls: AnyObj = {};
  if (tlsObj) {
    for (const [k, v] of Object.entries(tlsObj)) {
      if (!HANDLED_TLS_KEYS.has(k)) extraTls[k] = structuredClone(v);
    }
  }
  const realityObj = tlsObj && typeof tlsObj['reality'] === 'object' ? (tlsObj['reality'] as AnyObj) : null;
  const extraReality: AnyObj = {};
  if (realityObj) {
    for (const [k, v] of Object.entries(realityObj)) {
      if (!HANDLED_REALITY_KEYS.has(k)) extraReality[k] = structuredClone(v);
    }
  }
  const hsObj = realityObj && typeof realityObj['handshake'] === 'object' ? (realityObj['handshake'] as AnyObj) : null;
  const sidRaw = realityObj?.['short_id'];
  const sidFirst = Array.isArray(sidRaw) ? String(sidRaw[0] ?? '').trim() : String(sidRaw ?? '').trim();
  const extraTransport: AnyObj = {};
  if (trObj) {
    for (const [k, v] of Object.entries(trObj)) {
      if (!HANDLED_TR_KEYS.has(k)) extraTransport[k] = structuredClone(v);
    }
  }

  const tlsDefaultOn = protoRaw === 'masque-server' || protoRaw === 'hysteria2' || protoRaw === 'tuic' || protoRaw === 'anytls';
  const tlsEnabled = tlsObj ? Boolean(tlsObj['enabled'] ?? tlsDefaultOn) : tlsDefaultOn;
  const certDefault = String(vps?.certPath ?? '').trim() || '/etc/sing-box-masque/cert.pem';
  const keyDefault = String(vps?.keyPath ?? '').trim() || '/etc/sing-box-masque/key.pem';

  return {
    ...base,
    section,
    protocol: protoRaw || base.protocol,
    tag: String(obj['tag'] ?? base.tag ?? '').trim(),
    listen: String(obj['listen'] ?? base.listen ?? '::').trim() || '::',
    listenPort,
    network: String(obj['network'] ?? base.network ?? '').trim(),
    method: String(obj['method'] ?? base.method ?? 'aes-256-gcm').trim() || 'aes-256-gcm',
    password: String(obj['password'] ?? u0['password'] ?? base.password ?? ''),
    username: String(u0['username'] ?? base.username ?? 'masque'),
    uuid: String(u0['uuid'] ?? base.uuid ?? ''),
    flow: String(u0['flow'] ?? ''),
    mtu: Number(obj['mtu']) > 0 ? Number(obj['mtu']) : (base.mtu || 1280),
    addrPool: addrs[0] ?? base.addrPool,
    tlsEnabled,
    tlsServerName: String(tlsObj?.['server_name'] ?? vps?.sni ?? vps?.host ?? ''),
    tlsCertPath: String(tlsObj?.['certificate_path'] ?? (tlsEnabled ? certDefault : '')),
    tlsKeyPath: String(tlsObj?.['key_path'] ?? (tlsEnabled ? keyDefault : '')),
    realityEnabled: Boolean(realityObj?.['enabled']),
    realityPrivateKey: String(realityObj?.['private_key'] ?? base.realityPrivateKey ?? ''),
    realityPublicKey: '',
    realityShortId: sidFirst,
    realityHandshakeServer: String(hsObj?.['server'] ?? '127.0.0.1'),
    realityHandshakePort: Number(hsObj?.['server_port']) > 0 ? Number(hsObj?.['server_port']) : 443,
    extraReality: Object.keys(extraReality).length ? extraReality : undefined,
    transportType: String(trObj?.['type'] ?? '').trim().toLowerCase(),
    wsPath: String(trObj?.['path'] ?? ''),
    grpcServiceName: String(trObj?.['service_name'] ?? ''),
    extraFields: Object.keys(extraFields).length ? extraFields : undefined,
    extraTls: Object.keys(extraTls).length ? extraTls : undefined,
    extraTransport: Object.keys(extraTransport).length ? extraTransport : undefined,
  };
}

/** 构造新建接入配置草稿（默认放到 sing-box-proxy 并生成不冲突端口与随机密钥） */
export function createBlankInboundDraft(
  vps: { host: string; sni?: string; certPath?: string; keyPath?: string; addrPool?: string },
  existingEntries: readonly { service?: string; configPath?: string; listenPort?: number }[],
  protocol = 'shadowsocks',
): InboundFormDraft {
  const usedPorts = existingEntries.map((e) => Number(e.listenPort ?? 0)).filter((p) => p > 0);
  const port = pickAvailableInboundPort(usedPorts);
  const proxyHit = existingEntries.find(
    (e) => (e.service === DEFAULT_PROXY_SERVICE || e.configPath === DEFAULT_PROXY_CONFIG) && e.configPath,
  );
  const service = proxyHit?.service || DEFAULT_PROXY_SERVICE;
  const configPath = proxyHit?.configPath || DEFAULT_PROXY_CONFIG;
  const proto = String(protocol || 'shadowsocks').trim().toLowerCase();
  const shortProto = proto === 'shadowsocks' ? 'ss' : proto === 'hysteria2' ? 'hy2' : proto;
  const tlsOn = proto === 'trojan' || proto === 'hysteria2' || proto === 'tuic' || proto === 'anytls';
  const needPwd = proto === 'shadowsocks' || proto === 'trojan' || proto === 'hysteria2' || proto === 'tuic' || proto === 'anytls';
  const needUuid = proto === 'vmess' || proto === 'vless' || proto === 'tuic';
  const certDefault = String(vps.certPath ?? '').trim() || '/etc/sing-box-masque/cert.pem';
  const keyDefault = String(vps.keyPath ?? '').trim() || '/etc/sing-box-masque/key.pem';

  return {
    mode: 'create',
    service,
    configPath,
    section: 'inbounds',
    origTag: '',
    origType: '',
    origPort: 0,
    origIndex: -1,
    viaProxy: '',
    protocol: proto,
    tag: `${shortProto}-${port}-in`,
    listen: '::',
    listenPort: port,
    network: '',
    method: 'aes-256-gcm',
    password: needPwd ? generateInboundSecret('password') : '',
    username: 'masque',
    uuid: needUuid ? generateInboundSecret('uuid') : '',
    flow: '',
    mtu: 1280,
    addrPool: vps.addrPool || '172.20.99.1/24',
    tlsEnabled: tlsOn,
    tlsServerName: String(vps.sni ?? '').trim() || vps.host || '',
    tlsCertPath: tlsOn ? certDefault : '',
    tlsKeyPath: tlsOn ? keyDefault : '',
    realityEnabled: false,
    realityPrivateKey: '',
    realityPublicKey: '',
    realityShortId: '',
    realityHandshakeServer: '127.0.0.1',
    realityHandshakePort: 443,
    transportType: '',
    wsPath: '',
    grpcServiceName: '',
  };
}

/** 从 Client 清单条目创建编辑草稿（优先读取 serverConfig 真实服务端字段） */
export function inboundDraftFromEntry(
  entry: {
    tag: string;
    protocol: string;
    section?: 'endpoints' | 'inbounds';
    index?: number;
    service: string;
    configPath: string;
    sourceTag?: string;
    listenPort: number;
    viaProxy?: string;
    serverConfig?: AnyObj;
    node?: AnyObj;
  },
  vps?: { host?: string; sni?: string; certPath?: string; keyPath?: string; addrPool?: string },
): InboundFormDraft {
  const isMasque = entry.section === 'endpoints' || entry.protocol === 'masque-client' || entry.protocol === 'masque-server';
  const baseProto = isMasque ? 'masque-server' : entry.protocol;
  const port = Number(entry.serverConfig?.['listen_port'] ?? entry.listenPort ?? 443);
  const srcTag = String(entry.sourceTag ?? entry.serverConfig?.['tag'] ?? entry.tag ?? '').trim();
  const base: InboundFormDraft = {
    mode: 'update',
    service: entry.service,
    configPath: entry.configPath,
    section: isMasque ? 'endpoints' : 'inbounds',
    origTag: srcTag,
    origType: baseProto,
    origPort: port,
    origIndex: typeof entry.index === 'number' ? entry.index : -1,
    viaProxy: entry.viaProxy ?? '',
    protocol: baseProto,
    tag: srcTag || entry.tag,
    listen: '::',
    listenPort: port,
    network: '',
    method: 'aes-256-gcm',
    password: '',
    username: 'masque',
    uuid: '',
    flow: '',
    mtu: 1280,
    addrPool: vps?.addrPool ?? '172.20.0.1/24',
    tlsEnabled: isMasque,
    tlsServerName: String(vps?.sni ?? vps?.host ?? ''),
    tlsCertPath: String(vps?.certPath ?? '/etc/sing-box-masque/cert.pem'),
    tlsKeyPath: String(vps?.keyPath ?? '/etc/sing-box-masque/key.pem'),
    realityEnabled: false,
    realityPrivateKey: '',
    realityPublicKey: '',
    realityShortId: '',
    realityHandshakeServer: '127.0.0.1',
    realityHandshakePort: 443,
    transportType: '',
    wsPath: '',
    grpcServiceName: '',
  };
  return inboundDraftFromServerObj(entry.serverConfig ?? entry.node ?? {}, base, vps);
}

/** 将表单草稿编译为服务端 inbound / endpoint JSON（含前端校验与未知字段保留） */
export function buildServerInboundFromDraft(
  draft: InboundFormDraft,
  strict = true,
): { ok: boolean; inbound?: AnyObj; reason?: string } {
  const port = Number(draft.listenPort);
  if (strict && (!Number.isFinite(port) || port < 1 || port > 65535)) {
    return { ok: false, reason: '监听端口必须在 1..65535 之间' };
  }
  const typ = String(draft.protocol ?? '').trim().toLowerCase();
  if (strict && !typ) return { ok: false, reason: '请选择协议类型' };

  const obj: AnyObj = draft.extraFields ? structuredClone(draft.extraFields) : {};
  obj['type'] = typ;
  const tag = String(draft.tag ?? '').trim();
  if (tag) obj['tag'] = tag;
  obj['listen'] = String(draft.listen ?? '').trim() || '::';
  obj['listen_port'] = Number.isFinite(port) && port > 0 ? Math.floor(port) : 443;

  const pwd = String(draft.password ?? '').trim();
  const uuid = String(draft.uuid ?? '').trim();

  switch (typ) {
    case 'masque-server': {
      const pool = String(draft.addrPool ?? '').trim();
      if (strict && !pool) return { ok: false, reason: 'masque-server 必须填写地址池（如 172.20.N.1/24）' };
      if (strict && !pwd) return { ok: false, reason: 'masque-server 必须填写认证密码' };
      obj['users'] = [{ username: String(draft.username ?? '').trim() || 'masque', password: pwd }];
      obj['address'] = pool ? [pool] : [];
      if (Number(draft.mtu) > 0) obj['mtu'] = Math.floor(Number(draft.mtu));
      break;
    }
    case 'shadowsocks': {
      const method = String(draft.method ?? '').trim();
      if (strict && !method) return { ok: false, reason: 'Shadowsocks 必须选择加密方式' };
      if (strict && !pwd) return { ok: false, reason: 'Shadowsocks 必须填写密码' };
      if (method) obj['method'] = method;
      obj['password'] = pwd;
      const net = String(draft.network ?? '').trim().toLowerCase();
      if (net === 'tcp' || net === 'udp') obj['network'] = net;
      break;
    }
    case 'vmess':
    case 'vless': {
      if (strict && !uuid) return { ok: false, reason: `${typ.toUpperCase()} 必须填写 UUID` };
      const u: AnyObj = { uuid };
      if (typ === 'vless' && String(draft.flow ?? '').trim()) {
        u['flow'] = String(draft.flow).trim();
      }
      obj['users'] = [u];
      break;
    }
    case 'trojan':
    case 'hysteria2':
    case 'anytls': {
      if (strict && !pwd) return { ok: false, reason: `${typ} 必须填写密码` };
      obj['users'] = [{ password: pwd }];
      break;
    }
    case 'tuic': {
      if (strict && (!uuid || !pwd)) return { ok: false, reason: 'TUIC 必须同时填写 UUID 与密码' };
      obj['users'] = [{ uuid, password: pwd }];
      break;
    }
    default:
      if (strict) return { ok: false, reason: `不支持的协议：${typ}` };
  }

  const wantReality = Boolean(draft.realityEnabled) && supportsReality(typ);
  const tlsActive =
    draft.tlsEnabled
    || wantReality
    || typ === 'masque-server'
    || typ === 'hysteria2'
    || typ === 'tuic'
    || typ === 'anytls';
  if (tlsActive) {
    const tlsObj: AnyObj = draft.extraTls ? structuredClone(draft.extraTls) : {};
    tlsObj['enabled'] = true;
    const sn = String(draft.tlsServerName ?? '').trim();
    if (sn) tlsObj['server_name'] = sn;
    const hasAcme = !!tlsObj['acme'];
    if (wantReality) {
      if (strict && !sn) return { ok: false, reason: 'REALITY 必须填写 TLS SNI (server_name) 作为伪装域名' };
      const priv = String(draft.realityPrivateKey ?? '').trim();
      if (strict && !priv) return { ok: false, reason: 'REALITY 必须填写 private_key（点「🎲 生成密钥对」自动生成）' };
      const sid = String(draft.realityShortId ?? '').trim();
      if (strict && !/^[0-9a-fA-F]{1,16}$/.test(sid)) {
        return { ok: false, reason: 'REALITY short_id 必须是 1..16 位十六进制' };
      }
      const rel: AnyObj = draft.extraReality ? structuredClone(draft.extraReality) : {};
      rel['enabled'] = true;
      rel['private_key'] = priv;
      rel['short_id'] = [sid];
      const hsServer = String(draft.realityHandshakeServer ?? '').trim() || '127.0.0.1';
      const hsPort = Number(draft.realityHandshakePort) > 0 ? Math.floor(Number(draft.realityHandshakePort)) : 443;
      rel['handshake'] = { server: hsServer, server_port: hsPort };
      tlsObj['reality'] = rel;
      // REALITY 不需要、也不该带证书路径
      delete tlsObj['certificate_path'];
      delete tlsObj['key_path'];
    } else {
      delete tlsObj['reality'];
      const cert = String(draft.tlsCertPath ?? '').trim();
      const key = String(draft.tlsKeyPath ?? '').trim();
      if (!hasAcme && strict && (!cert || !key)) {
        return { ok: false, reason: '启用 TLS 时必须填写证书路径（certificate_path）与私钥路径（key_path）' };
      }
      if (cert) tlsObj['certificate_path'] = cert;
      if (key) tlsObj['key_path'] = key;
    }
    obj['tls'] = tlsObj;
  }

  const trType = String(draft.transportType ?? '').trim().toLowerCase();
  if (
    trType
    && typ !== 'masque-server'
    && typ !== 'shadowsocks'
    && typ !== 'hysteria2'
    && typ !== 'tuic'
    && typ !== 'anytls'
  ) {
    const tr: AnyObj = draft.extraTransport ? structuredClone(draft.extraTransport) : {};
    tr['type'] = trType;
    if (trType === 'ws' || trType === 'http' || trType === 'httpupgrade') {
      const p = String(draft.wsPath ?? '').trim();
      if (p) tr['path'] = p.startsWith('/') ? p : '/' + p;
    } else if (trType === 'grpc') {
      const sn = String(draft.grpcServiceName ?? '').trim();
      if (strict && !sn) return { ok: false, reason: 'gRPC 传输必须填写 service_name' };
      if (sn) tr['service_name'] = sn;
    }
    obj['transport'] = tr;
  }

  return { ok: true, inbound: obj };
}
