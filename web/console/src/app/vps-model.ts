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
