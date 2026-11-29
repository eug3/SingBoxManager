#!/usr/bin/env node
/**
 * mock_clash.mjs — 本地假 clash_api + 静态托管管理台产物，用来在没有路由的环境里验收前端。
 *
 * 为什么要有：连接子页（三档视图 / 已关闭差分 / 排序 / 分组 / 详情）需要真实形态的数据才验收得出来，
 * 而真路由的 9090 通常只对内网放行、还带密钥。这个 mock 同时模拟 sing-box 1.15 的应答形状
 * （metadata 只有 destinationIP/destinationPort/dnsMode/host/network/processPath/sourceIP/sourcePort/type，
 * chains[0] 是实际出口、末位是分组，rule 是 `rule_set=… => route(…)` 表达式），
 * 以及「字节持续增长 / 连接自然消失 / 手动断开」三种动态。
 *
 * 用法：
 *   cd web/console && npx ng build --configuration development --base-href=/
 *   node ../../scripts/mock_clash.mjs            # 默认 8080，静态目录 web/console/dist/console/browser
 *   # 浏览器打开 http://127.0.0.1:8080/ ，后端地址填 http://127.0.0.1:8080 ，密钥随便填
 *   MOCK_PORT=8081 MOCK_CONNS=800 node scripts/mock_clash.mjs
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname ?? '.', '..');
const DIST = process.env.MOCK_DIST ?? join(ROOT, 'web/console/dist/console/browser');
const PORT = Number(process.env.MOCK_PORT ?? 8080);
const WANT = Number(process.env.MOCK_CONNS ?? 420);

/* ── 造数据 ── */

const SRC_IPS = [
  '172.16.8.105',
  '172.16.8.179',
  '172.16.8.122',
  '192.168.31.20',
  '192.168.31.45',
  '192.168.31.8',
];
const HOSTS = [
  'www.google.com',
  'github.com',
  'api.openai.com',
  'chatgpt.com',
  'www.bilibili.com',
  'api.telegram.org',
  'mtalk.google.com',
  'registry-1.docker.io',
  'docs.rs',
  'cdn.jsdelivr.net',
  'raw.githubusercontent.com',
  'www.youtube.com',
  'claude.ai',
  'api.anthropic.com',
  'www.zhihu.com',
  'update.googleapis.com',
  'ntp.aliyun.com',
  '',
  '',
];
const GROUPS = ['🐟 漏网之鱼', 'Bard', '🎯 全球直连', '📢 谷歌FCM', 'OpenAi', 'BALANCE', 'AI'];
const NODES = ['ali.vmess', 'iplc-ss', 'g.t', 'DIRECT', 'us-vless-1', 'hk-hy2', 'sg-tuic'];
const RULE_EXPRS = [
  ['rule_set=cn_ip => route(DIRECT)', ''],
  ['rule_set=rs-openai => route(OpenAi)', ''],
  ['rule_set=bard-domains => route(Bard)', ''],
  ['rule_set=rs-fcm => route(📢 谷歌FCM)', ''],
  ['rule_set=rs-gdirect => route(🎯 全球直连)', ''],
  ['rule_set=rs-ai => route(AI)', ''],
  ['final', ''],
  ['domain_suffix=google.com', 'route(🐟 漏网之鱼)'],
];
const DNS = ['normal', 'normal', 'normal', 'fakeip'];
const TYPES = ['tun/tun-in', 'tun/tun-in', 'tun/tun-in', 'mixed-in'];

let seq = 0;
/** 造一条连接；ageSec 越大表示越老（用来铺出 ≥5 分 / ≥30 分的档位） */
function makeConn(now, ageSec) {
  const src = pick(SRC_IPS);
  const host = pick(HOSTS);
  const dst = host
    ? `${(20 + Math.floor(Math.random() * 200)).toString()}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`
    : `192.168.31.${10 + Math.floor(Math.random() * 60)}`;
  const group = pick(GROUPS);
  const node = pick(NODES);
  const chains = node === 'DIRECT' ? ['DIRECT', '🎯 全球直连'] : Math.random() < 0.45 ? [node, group] : Math.random() < 0.5 ? [node] : [node, 'BALANCE', group];
  const [rule, rulePayload] = pick(RULE_EXPRS);
  const udp = Math.random() < 0.3;
  const dl = Math.floor(Math.random() * 4_000_000);
  const ul = Math.floor(Math.random() * 400_000);
  return {
    id: `mock-${++seq}`,
    upload: ul,
    download: dl,
    start: new Date(now - ageSec * 1000).toISOString(),
    chains,
    rule,
    rulePayload,
    metadata: {
      destinationIP: dst,
      destinationPort: String(udp ? 443 : 80 + Math.floor(Math.random() * 8000)),
      dnsMode: pick(DNS),
      host,
      network: udp ? 'udp' : 'tcp',
      processPath: '',
      sourceIP: src,
      sourcePort: String(30000 + Math.floor(Math.random() * 30000)),
      type: pick(TYPES),
    },
    /** 还剩多少次快照后自然消失（0 = 长期存活） */
    ttl: Math.random() < 0.12 ? 1 + Math.floor(Math.random() * 8) : 0,
    /** 僵死样本：永不增长字节，用来演示「空转」与批量断开 */
    stuck: Math.random() < 0.08,
  };
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

const now0 = Date.now();
let conns = Array.from({ length: WANT }, (_, i) => {
  // 前 15% 造老连接（30 分 ~ 2 小时），其余按秒铺开
  const age = i < WANT * 0.15 ? 1800 + Math.random() * 5400 : Math.random() * 900;
  return makeConn(now0, age);
});
/** 每次取快照：长一点字节、老连接偶尔下线、补几条新的（保持总量大致稳定） */
function step() {
  const now = Date.now();
  const gone = [];
  const alive = [];
  for (const c of conns) {
    // 约 1/3 的连接这 2 秒里在跑数据，其余静止（空转）；stuck 的永不增长
    if (!c.stuck && Math.random() < 0.34) {
      c.download += Math.floor(Math.random() * 120_000);
      c.upload += Math.floor(Math.random() * 20_000);
    }
    if (c.ttl > 0) {
      c.ttl -= 1;
      if (c.ttl <= 0) {
        gone.push(c);
        continue;
      }
    }
    alive.push(c);
  }
  conns = alive;
  // 下线的那些补成新连接，让「活跃 / 已关闭」两边都有得看
  for (let i = 0; i < gone.length; i++) conns.push(makeConn(now, Math.random() * 5));
  // 被手动断开 / 全部断开后补足，保证页面不会永远空着
  while (conns.length < WANT) conns.push(makeConn(now, Math.random() * 60));
  if (process.env.MOCK_DEBUG) {
    console.log('[step] conns', conns.length, 'ttl>0', conns.filter((c) => c.ttl > 0).length, 'gone', gone.length);
  }
}

/* ── 应答 ── */

const VERSION = { version: '1.15.0-alpha.13-mock', meta: true };

const PROXIES = {
  proxies: {
    // 与 /router/config 同名的分组：流向图 ⑤ 行的「激活 / 测速」用（Selector 可切、URLTest 只读）
    '🚀 节点选择': {
      type: 'Selector',
      name: '🚀 节点选择',
      now: '🇭🇰 香港 01',
      all: ['🇭🇰 香港 01', '🇯🇵 日本 02', '🇺🇸 美国 03', 'DIRECT'],
    },
    '📲 电报信息': { type: 'Selector', name: '📲 电报信息', now: '🚀 节点选择', all: ['🚀 节点选择', 'DIRECT'] },
    '♻️ 自动选择': { type: 'URLTest', name: '♻️ 自动选择', now: '🇭🇰 香港 01', all: ['🇭🇰 香港 01', '🇯🇵 日本 02'] },
    '🍎 苹果服务': { type: 'Selector', name: '🍎 苹果服务', now: 'DIRECT', all: ['DIRECT'] },
    '🇭🇰 香港 01': { type: 'Shadowsocks', name: '🇭🇰 香港 01', history: [{ time: new Date().toISOString(), delay: 38 }] },
    '🇯🇵 日本 02': { type: 'Shadowsocks', name: '🇯🇵 日本 02', history: [{ time: new Date().toISOString(), delay: 92 }] },
    '🇺🇸 美国 03': { type: 'Trojan', name: '🇺🇸 美国 03', history: [{ time: new Date().toISOString(), delay: 210 }] },
    Bard: { type: 'Selector', name: 'Bard', now: 'iplc-ss', all: ['iplc-ss', 'ali.vmess', 'hk-hy2'] },
    OpenAi: { type: 'Selector', name: 'OpenAi', now: 'ali.vmess', all: ['ali.vmess', 'us-vless-1'] },
    AI: { type: 'Selector', name: 'AI', now: 'sg-tuic', all: ['sg-tuic', 'ali.vmess'] },
    '🐟 漏网之鱼': { type: 'Selector', name: '🐟 漏网之鱼', now: '🚀 节点选择', all: ['🚀 节点选择', 'DIRECT'] },
    BALANCE: { type: 'URLTest', name: 'BALANCE', now: 'hk-hy2', all: ['hk-hy2', 'us-vless-1', 'iplc-ss'] },
    '🎯 全球直连': { type: 'Selector', name: '🎯 全球直连', now: 'DIRECT', all: ['DIRECT'] },
    '📢 谷歌FCM': { type: 'Selector', name: '📢 谷歌FCM', now: 'g.t', all: ['g.t', 'ali.vmess'] },
    'ali.vmess': { type: 'Shadowsocks', name: 'ali.vmess', history: [{ time: new Date().toISOString(), delay: 42 }] },
    'iplc-ss': { type: 'Shadowsocks', name: 'iplc-ss', history: [{ time: new Date().toISOString(), delay: 88 }] },
    'g.t': { type: 'Trojan', name: 'g.t', history: [{ time: new Date().toISOString(), delay: 120 }] },
    'us-vless-1': { type: 'VLESS', name: 'us-vless-1', history: [{ time: new Date().toISOString(), delay: 210 }] },
    'hk-hy2': { type: 'Hysteria2', name: 'hk-hy2', history: [{ time: new Date().toISOString(), delay: 65 }] },
    'sg-tuic': { type: 'TUIC', name: 'sg-tuic', history: [{ time: new Date().toISOString(), delay: 150 }] },
    DIRECT: { type: 'Direct', name: 'DIRECT' },
  },
};

const ROUTES = {
  rules: [
    { type: 'logical', payload: '', proxy: '🐟 漏网之鱼' },
    { type: 'remote', payload: 'cn_ip', proxy: '🎯 全球直连' },
    { type: 'remote', payload: 'rs-openai', proxy: 'OpenAi' },
    { type: 'default', payload: '', proxy: '🐟 漏网之鱼' },
  ],
};

const MOCK_BACKENDS_STATE = { saved: false, items: [] };
const MOCK_POOL_STATE = { saved: false, version: 2, nodes: [], rules: [], updatedAt: '' };
const MOCK_CLIENT_ICONS_STATE = { saved: false, items: {} };

const MOCK_VPS_ITEMS = [
  {
    host: '203.0.113.10', name: 'tokyo-test', user: 'root', password: '••••••', port: 22,
    sni: 'tokyo.example.com', listenPort: 443, addrPool: '172.20.0.1/24',
    certMode: 'self', certPath: '', keyPath: '', version: '1.15.0-alpha.13',
    state: 'deployed', lastDeployAt: '2026-11-29T00:40:00Z', lastError: '', lastLog: '',
    nodeJson: JSON.stringify({ type: 'masque-client', tag: 'vps-mock', server: 'tokyo.example.com', server_port: 443,
      username: 'masque', password: 'mock-pw', version: 3,
      tls: { enabled: true, server_name: 'tokyo.example.com', insecure: true }, mtu: 1280 }),
    updatedAt: '2026-11-29T00:40:00Z',
    binPath: '/opt/sing-box-masque/sing-box',
    configPath: '/etc/sing-box-masque/config.json',
    serviceName: 'sing-box-masque',
    arch: 'amd64',
    libc: 'glibc',
    installedVersion: '1.15.0-alpha.13',
    hasBackup: true,
    autoUpdate: true,
    updateChannel: 'prerelease',
    lastCheckAt: '2026-11-29T00:40:00Z',
    lastUpdateAt: '',
    lastUpdateStatus: 'uptodate',
    lastUpdateMsg: '可升级至 1.15.0-alpha.15',
    sshVerified: true,
    hasPassword: true,
  },
];

let MOCK_VPS_AUTO_CFG = {
  enabled: true,
  intervalHours: 6,
  lastRunAt: '2026-11-29T00:35:00Z',
  lastRunNote: '检查 1 台：升级 0，无需/跳过 1，失败 0',
  nextRunAt: '2026-11-29T06:35:00Z',
  running: false,
};

const MOCK_VPS_RELEASES = [
  { version: '1.15.0-alpha.15', tag: 'v1.15.0-alpha.15', prerelease: true, note: 'alpha' },
  { version: '1.15.0-alpha.14', tag: 'v1.15.0-alpha.14', prerelease: true, note: 'alpha' },
  { version: '1.15.0-alpha.13', tag: 'v1.15.0-alpha.13', prerelease: true, note: 'alpha' },
  { version: '1.14.10', tag: 'v1.14.10', prerelease: false, note: 'stable' },
  { version: '1.14.9', tag: 'v1.14.9', prerelease: false, note: 'stable' },
];

const MOCK_VPS_LOGS = [];
const MOCK_VPS_PROGRESS = new Map();
let MOCK_VPS_SWEEP = null;

function mockUpgradeMs() {
  const raw = process.env.MOCK_VPS_UPGRADE_MS;
  if (raw === undefined || raw === '') return 2200;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 2200;
}

function sleepMs(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

async function runMockUpgradeProgress(v, toVer, fail, trigger = 'manual') {
  const fromVer = v.installedVersion || v.version || '1.15.0-alpha.13';
  const totalMs = mockUpgradeMs();
  const unitMs = totalMs > 0 ? Math.max(40, Math.round(totalMs / 5)) : 0;
  const t0 = Date.now();
  const startedAt = new Date(t0).toISOString();
  const steps = [
    { key: 'probe', label: '探测远端环境', state: 'active', detail: '正在连接 VPS…' },
    { key: 'package', label: '准备安装包', state: 'pending' },
    { key: 'upload', label: '上传二进制到 VPS', state: 'pending' },
    { key: 'apply', label: '校验配置并替换重启', state: 'pending' },
    { key: 'verify', label: '回读确认新状态', state: 'pending' },
  ];
  const entry = {
    host: v.host,
    name: v.name || v.host,
    action: 'upgrade',
    trigger,
    fromVersion: fromVer,
    targetVersion: toVer,
    status: 'running',
    stage: 'probe',
    stageLabel: '探测远端环境',
    detail: '正在探测架构、版本与磁盘空间…',
    percent: 4,
    steps,
    startedAt,
    updatedAt: startedAt,
    elapsedSecs: 0,
  };
  const touch = () => {
    entry.updatedAt = new Date().toISOString();
    entry.elapsedSecs = Number(((Date.now() - t0) / 1000).toFixed(1));
  };
  MOCK_VPS_PROGRESS.set(v.host, entry);

  await sleepMs(unitMs);
  steps[0].state = 'done';
  steps[0].secs = Number((unitMs / 1000).toFixed(1));
  steps[0].detail = `amd64/glibc · 当前 ${fromVer}`;
  steps[1].state = 'active';
  steps[1].detail = '命中 99 缓存，正在解包…';
  entry.stage = 'package';
  entry.stageLabel = '准备安装包';
  entry.detail = '命中 99 缓存，正在解包…';
  entry.percent = 20;
  touch();

  await sleepMs(unitMs);
  steps[1].state = 'done';
  steps[1].secs = Number((unitMs / 1000).toFixed(1));
  steps[1].detail = '已准备 81.5 MB（命中缓存）';
  steps[2].state = 'active';
  steps[2].detail = '正在上传二进制：40.8 MB / 81.5 MB (50%) · 18.2 MB/s';
  entry.stage = 'upload';
  entry.stageLabel = '上传二进制到 VPS';
  entry.detail = steps[2].detail;
  entry.percent = 52;
  entry.transfer = { kind: 'upload', done: 42781900, total: 85458944, pct: 50, bps: 19084083 };
  touch();

  await sleepMs(unitMs);
  delete entry.transfer;
  steps[2].state = 'done';
  steps[2].secs = Number((unitMs / 1000).toFixed(1));
  steps[2].detail = '已上传 81.5 MB（校验一致）';
  steps[3].state = 'active';
  steps[3].detail = '正在执行 sing-box check 并重启服务…';
  entry.stage = 'apply';
  entry.stageLabel = '校验配置并替换重启';
  entry.detail = steps[3].detail;
  entry.percent = 86;
  touch();

  await sleepMs(unitMs);
  if (fail) {
    steps[3].state = 'failed';
    steps[3].secs = Number((unitMs / 1000).toFixed(1));
    steps[3].detail = '新版本启动不健康，已自动回滚到旧版本并重启';
    steps[4].state = 'active';
    entry.stage = 'verify';
    entry.stageLabel = '回读确认新状态';
    entry.percent = 96;
    touch();
    await sleepMs(unitMs);
    steps[4].state = 'done';
    steps[4].secs = Number((unitMs / 1000).toFixed(1));
    steps[4].detail = `已自动回滚并保持 ${fromVer}`;
    entry.status = 'rolled_back';
    entry.stage = 'done';
    entry.stageLabel = '已自动回滚';
    entry.error = '新版本启动不健康，已自动回滚到旧版本并重启';
    entry.detail = entry.error;
    touch();
    return entry.elapsedSecs;
  }

  steps[3].state = 'done';
  steps[3].secs = Number((unitMs / 1000).toFixed(1));
  steps[3].detail = '配置校验通过，已备份并重启服务';
  steps[4].state = 'active';
  steps[4].detail = '正在回读确认新版本与服务运行状态…';
  entry.stage = 'verify';
  entry.stageLabel = '回读确认新状态';
  entry.detail = steps[4].detail;
  entry.percent = 96;
  touch();

  await sleepMs(unitMs);
  steps[4].state = 'done';
  steps[4].secs = Number((unitMs / 1000).toFixed(1));
  steps[4].detail = `服务运行中 · ${fromVer} → ${toVer}`;
  entry.status = 'ok';
  entry.stage = 'done';
  entry.stageLabel = '操作完成';
  entry.percent = 100;
  entry.detail = `${fromVer} → ${toVer}`;
  touch();
  return entry.elapsedSecs;
}

const CONFIGS = { mode: 'rule', 'mode-list': ['rule', 'global', 'direct'], 'log-level': 'info' };

/* ── HTTP ── */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res, body, code = 200) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

/** 读请求体（PUT /proxies/<组> 的 {name} 要用） */
/** 每台「路由」被 apply 之后生效的配置：host → { config, sha }（模拟真实服务的落盘） */
const appliedByHost = new Map();

const MOCK_BUCKETS = new Map([
  ['rs-tg', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['telegram.org', 't.me', 'telegra.ph'], ip_cidr: ['91.108.4.0/22'] }] }, null, 2)],
  ['rs-github', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['github.com', 'githubusercontent.com', 'github.io'] }] }, null, 2)],
  ['rs-msft', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['microsoft.com', 'live.com', 'bing.com'] }] }, null, 2)],
  ['rs-apple', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['apple.com', 'icloud.com'] }] }, null, 2)],
  ['cn_ip', JSON.stringify({ version: 1, rules: [{ ip_cidr: ['114.114.114.114/32', '223.5.5.5/32'] }] }, null, 2)],
  ['bard-domains', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['gemini.google.com', 'bard.google.com', 'aistudio.google.com'] }] }, null, 2)],
  ['rs-netflix', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['netflix.com', 'nflxvideo.net'] }] }, null, 2)],
  ['rs-youtube', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['youtube.com', 'googlevideo.com', 'ytimg.com'] }] }, null, 2)],
  ['rs-openai', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['openai.com', 'chatgpt.com', 'oaistatic.com'], domain_keyword: ['openai'] }] }, null, 2)],
  ['rs-telegram', JSON.stringify({ version: 1, rules: [{ domain_suffix: ['telegram.org', 'telegram.me'] }] }, null, 2)],
]);

function readBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', (c) => {
      buf += c;
    });
    req.on('end', () => resolve(buf));
    req.on('error', () => resolve(buf));
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    });
    return res.end();
  }

  // clash_api 模拟（同源，页面把后端地址填成 http://127.0.0.1:<port> 即可）
  if (path === '/version') return json(res, VERSION);
  if (path === '/proxies') return json(res, PROXIES);
  if (path === '/rules') return json(res, ROUTES);
  // 3/4 弹窗（规则集 / 分组）需要 /router/config：给一份带多分组、多节点、多 rule_set 的假配置
  // sing-box check 的 mock：MOCK_CHECK_FAIL=1 时模拟校验不过（用于批量应用的失败分支）
  // 规则桶清单（NAS 目录的 mock）：与 mock 配置里的 rule_set 部分同名，供「从后端规则集选」测试
  if (path === '/rule-set/index') {
    const names = [...MOCK_BUCKETS.keys()];
    return json(res, {
      ok: true,
      dir: 'mock://rule-set',
      buckets: names.map((name) => {
        const text = MOCK_BUCKETS.get(name) || '';
        return { name, jsonSize: Buffer.byteLength(text), jsonTime: '2026-11-01T00:00:00Z', srsSize: 512, srsTime: '2026-11-01T00:00:00Z' };
      }),
    });
  }
  if (path === '/rule-set/search') {
    const q = url.searchParams.get('q') || '';
    const caseSensitive = url.searchParams.get('case') === '1';
    const useRegex = url.searchParams.get('regex') === '1';
    if (!q) return json(res, { error: '请输入检索关键字' }, 400);
    let re;
    try {
      const src = useRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      re = new RegExp(src, caseSensitive ? 'g' : 'gi');
    } catch (e) {
      return json(res, { error: '正则表达式不合法：' + e.message }, 400);
    }
    const files = [];
    let totalMatches = 0;
    const sorted = [...MOCK_BUCKETS.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [bucket, text] of sorted) {
      const lines = text.split('\n');
      const matches = [];
      let total = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) !== null) {
          if (m[0].length === 0) {
            if (re.lastIndex >= line.length) break;
            re.lastIndex = m.index + 1;
            continue;
          }
          total++;
          if (matches.length < 100) {
            const trimmed = line.replace(/^[ \t]+/, '');
            const shift = line.length - trimmed.length;
            const ms = Math.max(0, m.index - shift);
            matches.push({
              line: i + 1, col: m.index + 1, length: m[0].length,
              text: trimmed, matchStart: ms, matchLen: m[0].length,
            });
          }
        }
      }
      if (total > 0) {
        totalMatches += total;
        files.push({ bucket, total, matches });
      }
    }
    return json(res, {
      ok: true, query: q, totalFiles: files.length, totalMatches,
      scannedFiles: sorted.length, truncated: false, files,
    });
  }
  if (path === '/rule-set/duplicates') {
    const t0 = Date.now();
    let drafts = {};
    if (req.method === 'POST') {
      try {
        const b = JSON.parse((await readBody(req)) || '{}');
        if (b && typeof b.drafts === 'object' && b.drafts) drafts = b.drafts;
      } catch {
        return json(res, { ok: false, error: 'bad body' }, 400);
      }
    }
    const merged = new Map(MOCK_BUCKETS);
    for (const [k, v] of Object.entries(drafts)) {
      if (typeof v === 'string') merged.set(k, v);
    }
    const normVal = (kind, raw) => {
      const s = String(raw || '').trim();
      if (kind === 'domain') return s.replace(/\.+$/, '').toLowerCase();
      if (kind === 'domain_suffix') return s.replace(/^\.+|\.+$/g, '').toLowerCase();
      if (kind === 'domain_keyword') return s.toLowerCase();
      const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(s);
      if (m) {
        const bits = m[5] !== undefined ? Number(m[5]) : 32;
        const ip = (((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0);
        const mask = bits === 0 ? 0 : ((0xffffffff << (32 - bits)) >>> 0);
        const net = (ip & mask) >>> 0;
        return `${(net >>> 24) & 255}.${(net >>> 16) & 255}.${(net >>> 8) & 255}.${net & 255}/${bits}`;
      }
      return s.toLowerCase();
    };
    const entries = [];
    const exact = new Map();
    const suffixes = new Map();
    let bucketsScanned = 0;
    const sorted = [...merged.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [bucket, text] of sorted) {
      let doc;
      try { doc = JSON.parse(text); } catch { continue; }
      bucketsScanned++;
      const lines = text.split('\n');
      const findPos = (val, afterLine) => {
        const needle = `"${val}"`;
        for (let i = afterLine; i < lines.length; i++) {
          const idx = lines[i].indexOf(needle);
          if (idx >= 0) return { line: i + 1, col: idx + 2, length: val.length, nextLine: i };
        }
        return { line: 1, col: 1, length: val.length, nextLine: afterLine };
      };
      let cursor = 0;
      for (const r of (doc.rules || [])) {
        if (!r || typeof r !== 'object') continue;
        for (const kind of ['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr']) {
          const arr = Array.isArray(r[kind]) ? r[kind] : [];
          for (const raw of arr) {
            if (typeof raw !== 'string') continue;
            const norm = normVal(kind, raw);
            if (!norm) continue;
            const pos = findPos(raw, cursor);
            cursor = pos.nextLine;
            const occ = { bucket, line: pos.line, col: pos.col, length: pos.length, value: raw, kind };
            entries.push({ occ, norm });
            const ek = `${kind}\x00${norm}`;
            if (!exact.has(ek)) exact.set(ek, { kind, norm, occs: [] });
            exact.get(ek).occs.push(occ);
            if (kind === 'domain_suffix') {
              if (!suffixes.has(norm)) suffixes.set(norm, []);
              suffixes.get(norm).push(occ);
            }
          }
        }
      }
    }
    const items = [];
    let intraExactGroups = 0, crossExactGroups = 0;
    for (const g of exact.values()) {
      if (g.occs.length < 2) continue;
      const bCounts = new Map();
      let hasIntra = false;
      for (const o of g.occs) {
        const n = (bCounts.get(o.bucket) || 0) + 1;
        bCounts.set(o.bucket, n);
        if (n >= 2) hasIntra = true;
      }
      const scope = bCounts.size === 1 ? 'intra' : (hasIntra ? 'both' : 'cross');
      if (scope === 'intra' || scope === 'both') intraExactGroups++;
      if (scope === 'cross' || scope === 'both') crossExactGroups++;
      items.push({
        id: `exact:${g.kind}:${g.norm}`,
        type: 'exact', scope, kind: g.kind, norm: g.norm, occurrences: g.occs,
        reason: scope === 'intra' ? `同桶内重复 ${g.occs.length} 次（${g.kind}）` : `跨 ${bCounts.size} 个规则桶重复（${g.kind}）`,
      });
    }
    let intraCoveredCount = 0, crossCoveredCount = 0;
    for (const e of entries) {
      if (e.occ.kind !== 'domain' && e.occ.kind !== 'domain_suffix') continue;
      const parts = e.norm.split('.');
      const startIdx = e.occ.kind === 'domain' ? 0 : 1;
      for (let i = startIdx; i < parts.length; i++) {
        const parent = parts.slice(i).join('.');
        const owners = suffixes.get(parent);
        if (!owners?.length) continue;
        const cover = owners.find((o) => o.bucket === e.occ.bucket) || owners[0];
        const scope = cover.bucket === e.occ.bucket ? 'intra' : 'cross';
        if (scope === 'intra') intraCoveredCount++;
        else crossCoveredCount++;
        items.push({
          id: `covered:${e.occ.kind}:${e.norm}:${e.occ.bucket}:${e.occ.line}:${e.occ.col}`,
          type: 'covered', scope, kind: e.occ.kind, norm: e.norm, cover, target: e.occ,
          reason: `已被 ${cover.bucket} 中的 domain_suffix "${cover.value}" 覆盖`,
        });
        break;
      }
    }
    return json(res, {
      ok: true,
      algorithm: '归一化哈希索引 + 倒序域名后缀 Trie + IPv4/IPv6 CIDR 二进制前缀树 + 关键词子串包含检测',
      summary: {
        bucketsScanned, entriesScanned: entries.length,
        exactGroups: intraExactGroups + crossExactGroups,
        intraExactGroups, crossExactGroups,
        coveredCount: intraCoveredCount + crossCoveredCount,
        intraCoveredCount, crossCoveredCount,
        elapsedMs: Date.now() - t0,
      },
      items,
    });
  }
  if (path.startsWith('/rule-set/') && path.endsWith('.json') && req.method === 'GET') {
    const name = path.slice('/rule-set/'.length, -'.json'.length);
    if (!MOCK_BUCKETS.has(name)) return json(res, { error: 'not found' }, 404);
    const body = MOCK_BUCKETS.get(name);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    return res.end(body);
  }
  if (path.startsWith('/rule-set/') && path.endsWith('.srs') && req.method === 'HEAD') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': '512',
      'Last-Modified': 'Sun, 01 Nov 2026 00:00:00 GMT',
    });
    return res.end();
  }
  if (path === '/publish' && req.method === 'POST') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const bucket = String(b.bucket || '');
    const content = String(b.content || '');
    if (!bucket || !content) return json(res, { ok: false, error: 'bad body' }, 400);
    MOCK_BUCKETS.set(bucket, content);
    const crypto = await import('node:crypto');
    const sha256 = crypto.createHash('sha256').update(content).digest('hex');
    return json(res, { ok: true, bucket, json: Buffer.byteLength(content), srs: 512, sha256 });
  }
  if (path === '/router/check') {
    let host = 'mock';
    try { host = JSON.parse((await readBody(req)) || '{}').host || 'mock'; } catch { /* 忽略 */ }
    if (process.env.MOCK_CHECK_FAIL === '1') {
      return json(res, { ok: false, host, output: 'FATAL route.rules[0]: outbound not found: NOPE' });
    }
    return json(res, { ok: true, host, output: '' });
  }
  // 测试用：MOCK_CONFIG_FAIL=1 让 /router/config 返回 SSH 失败（验证连接页/凭据逻辑）
  if (path === '/router/config' && process.env.MOCK_CONFIG_FAIL === '1') {
    return json(res, { ok: false, error: 'ssh: handshake failed: ssh: unable to authenticate (Permission denied)' }, 500);
  }
  if (path === '/router/config') {
    {
      // 已经被 apply 过的配置优先返回：真实服务里 apply 是落盘的，
      // 之后读配置必须读到新内容，否则「应用后重新核对状态」永远对不上
      const h = new URL(req.url, 'http://x').searchParams.get('host') || '';
      const applied = appliedByHost.get(h);
      if (applied) return json(res, { config: applied.config, sha256: applied.sha, size: applied.config.length });
    }
    // 按 host 区分不同「路由」：真实服务是按 host 选凭据再 SSH 到不同路由的，
    // mock 只有一个进程，就用 host 查询参数返回不同的配置。
    // host=router-b 时「📲 电报信息」引用 rs-telegram-b，其余引用 rs-tg ——
    // 用来验证共享规则树在多台同时展开时「在甲的行点＋」不会拿到乙的 refs。
    // 兼容旧用法 MOCK_TG_REF（整进程统一改）。
    const host = new URL(req.url, 'http://x').searchParams.get('host') || '';
    const tgRef = host === 'router-b' ? 'rs-telegram-b' : (process.env.MOCK_TG_REF || 'rs-tg');
    const cfg = {
      log: { level: 'info' },
      // 带真实的 route_exclude_address，供「配置 → TUN 私网排除」面板回归
      inbounds: [{
        type: 'tun', tag: 'tun-in', auto_route: true, strict_route: true,
        route_exclude_address: [
          '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
          '172.16.0.0/12', '192.168.0.0/16',
          '2603:c024:c003:5866:0:8dce:6c18:1226/128',
        ],
      }],
      outbounds: [
        { type: 'selector', tag: '🚀 节点选择', outbounds: ['🇭🇰 香港 01', '🇯🇵 日本 02', '🇺🇸 美国 03', 'DIRECT'] },
        { type: 'selector', tag: '📲 电报信息', outbounds: ['🚀 节点选择', 'DIRECT'] },
        { type: 'urltest', tag: '♻️ 自动选择', outbounds: ['🇭🇰 香港 01', '🇯🇵 日本 02'] },
        { type: 'selector', tag: '🍎 苹果服务', outbounds: ['DIRECT'] },
        { type: 'selector', tag: '🎯 全球直连', outbounds: ['DIRECT'] },
        { type: 'selector', tag: '🐟 漏网之鱼', outbounds: ['🚀 节点选择', 'DIRECT'] },
        { type: 'shadowsocks', tag: '🇭🇰 香港 01', server: '1.1.1.1', server_port: 443 },
        { type: 'shadowsocks', tag: '🇯🇵 日本 02', server: '1.1.1.2', server_port: 443 },
        { type: 'trojan', tag: '🇺🇸 美国 03', server: '1.1.1.3', server_port: 443 },
        { type: 'vmess', tag: '🇸🇬 新加坡 04', server: '1.1.1.4', server_port: 443 },
        { type: 'direct', tag: 'DIRECT' },
        { type: 'direct', tag: 'direct' },      // 小写变体：格式化时并入 DIRECT
        { type: 'selector', tag: 'OpenAi', outbounds: ['DIRECT'] }, // 混合大小写：格式化时变大写
        { type: 'block', tag: 'REJECT' },
      ],
      route: {
        rule_set: [
          { type: 'remote', tag: 'rs-tg', url: 'http://x/rs-tg.srs' },
          ...(tgRef !== 'rs-tg' ? [{ type: 'remote', tag: tgRef, url: `http://x/${tgRef}.srs` }] : []),
          { type: 'remote', tag: 'rs-github', url: 'http://x/rs-github.srs' },
          { type: 'remote', tag: 'rs-netflix', url: 'http://x/rs-netflix.srs' },
          { type: 'remote', tag: 'rs-apple', url: 'http://x/rs-apple.srs' },
          { type: 'remote', tag: 'rs-msft', url: 'http://x/rs-msft.srs' },
          { type: 'local', tag: 'cn_ip', path: 'cn.srs' },
          { type: 'local', tag: 'bard-domains', path: 'bard.srs' },
        ],
        rules: [
          // MOCK_TG_REF 可换掉「📲 电报信息」引用的规则集：起两个实例给不同值，
          // 用来验证共享规则树在多台同时展开时「在甲的行点＋」不会拿到乙的 refs
          { rule_set: [tgRef], outbound: '📲 电报信息' },
          { rule_set: ['rs-github', 'rs-msft'], outbound: '🚀 节点选择' },
          { rule_set: ['cn_ip'], outbound: 'DIRECT' },
          { ip_cidr: ['192.168.0.0/16'], outbound: 'direct' },
          { port: [6969], outbound: 'DIRECT' },
          { port: [2710], outbound: 'DIRECT' },
          { port: [1337], outbound: 'DIRECT' },
          { rule_set: ['rs-apple'], outbound: 'OpenAi' },
        ],
        final: '🐟 漏网之鱼',
      },
      experimental: { clash_api: { external_controller: '0.0.0.0:9090' } },
    };
    const text = JSON.stringify(cfg, null, 2);
    return json(res, { ok: true, host: '127.0.0.1', name: 'mock', config: text, size: text.length, sha256: 'mock', mtime: '' });
  }
  // ── 前端路由页签名称/地址持久化（/backends）──
  if (path === '/backends' && req.method === 'GET') {
    return json(res, { ok: true, saved: MOCK_BACKENDS_STATE.saved, items: MOCK_BACKENDS_STATE.items });
  }
  if (path === '/backends' && req.method === 'POST') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    MOCK_BACKENDS_STATE.saved = true;
    MOCK_BACKENDS_STATE.items = Array.isArray(b.items) ? b.items : [];
    return json(res, { ok: true, saved: true, items: MOCK_BACKENDS_STATE.items });
  }
  // ── 共享节点与规则池持久化（/pool）──
  if (path === '/pool' && req.method === 'GET') {
    return json(res, {
      ok: true,
      saved: MOCK_POOL_STATE.saved,
      version: MOCK_POOL_STATE.version,
      nodes: MOCK_POOL_STATE.nodes,
      rules: MOCK_POOL_STATE.rules,
      updatedAt: MOCK_POOL_STATE.updatedAt,
    });
  }
  // ── 局域网客户端名册（/router/clients）与设备图标持久化（/client-icons）──
  if (path === '/router/clients') {
    const host = new URL(req.url, 'http://x').searchParams.get('host') || '127.0.0.1';
    return json(res, {
      ok: true,
      host,
      clients: [
        { ip: '172.16.8.105', mac: 'aa:bb:cc:11:22:01', name: 'iPhone-15-Pro' },
        { ip: '172.16.8.179', mac: 'aa:bb:cc:11:22:02', name: 'iPad-Pro' },
        { ip: '172.16.8.122', mac: 'aa:bb:cc:11:22:03', name: 'OpenWrt-Main' },
        { ip: '192.168.31.20', mac: 'aa:bb:cc:11:22:04', name: 'MacBook-Pro' },
        { ip: '192.168.31.45', mac: 'aa:bb:cc:11:22:05', name: 'Workstation-PC' },
      ],
      ms: 8,
    });
  }
  if (path === '/client-icons' && req.method === 'GET') {
    return json(res, {
      ok: true,
      saved: MOCK_CLIENT_ICONS_STATE.saved,
      items: MOCK_CLIENT_ICONS_STATE.items,
    });
  }
  if (path === '/client-icons' && req.method === 'POST') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch {
      return json(res, { ok: false, error: 'bad body' }, 400);
    }
    const clean = {};
    for (const [k, v] of Object.entries(b.items || {})) {
      const key = String(k || '').trim().toLowerCase();
      const val = String(v || '').trim().toLowerCase();
      if (!key || !val || val === 'auto') continue;
      if (!['pc', 'phone', 'tablet', 'router'].includes(val)) {
        return json(res, { ok: false, error: 'invalid device icon: ' + val }, 400);
      }
      clean[key] = val;
    }
    MOCK_CLIENT_ICONS_STATE.saved = true;
    MOCK_CLIENT_ICONS_STATE.items = clean;
    return json(res, { ok: true, saved: true, items: clean });
  }
  if (path === '/pool' && req.method === 'POST') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch {
      return json(res, { ok: false, error: 'bad body' }, 400);
    }
    MOCK_POOL_STATE.saved = true;
    MOCK_POOL_STATE.version = 2;
    MOCK_POOL_STATE.nodes = Array.isArray(b.nodes) ? b.nodes : [];
    MOCK_POOL_STATE.rules = Array.isArray(b.rules) ? b.rules : [];
    MOCK_POOL_STATE.updatedAt = new Date().toISOString();
    return json(res, {
      ok: true,
      saved: true,
      version: 2,
      nodes: MOCK_POOL_STATE.nodes,
      rules: MOCK_POOL_STATE.rules,
      updatedAt: MOCK_POOL_STATE.updatedAt,
    });
  }
  // ── 局域网客户端名册（/router/clients）与设备图标持久化（/client-icons）──
  if (path === '/router/clients') {
    const host = new URL(req.url, 'http://x').searchParams.get('host') || '127.0.0.1';
    return json(res, {
      ok: true,
      host,
      clients: [
        { ip: '172.16.8.105', mac: 'aa:bb:cc:11:22:01', name: 'iPhone-15-Pro' },
        { ip: '172.16.8.179', mac: 'aa:bb:cc:11:22:02', name: 'iPad-Pro' },
        { ip: '172.16.8.122', mac: 'aa:bb:cc:11:22:03', name: 'OpenWrt-Main' },
        { ip: '192.168.31.20', mac: 'aa:bb:cc:11:22:04', name: 'MacBook-Pro' },
        { ip: '192.168.31.45', mac: 'aa:bb:cc:11:22:05', name: 'Workstation-PC' },
      ],
      ms: 8,
    });
  }
  if (path === '/client-icons' && req.method === 'GET') {
    return json(res, {
      ok: true,
      saved: MOCK_CLIENT_ICONS_STATE.saved,
      items: MOCK_CLIENT_ICONS_STATE.items,
    });
  }
  if (path === '/client-icons' && req.method === 'POST') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch {
      return json(res, { ok: false, error: 'bad body' }, 400);
    }
    const clean = {};
    for (const [k, v] of Object.entries(b.items || {})) {
      const key = String(k || '').trim().toLowerCase();
      const val = String(v || '').trim().toLowerCase();
      if (!key || !val || val === 'auto') continue;
      if (!['pc', 'phone', 'tablet', 'router'].includes(val)) {
        return json(res, { ok: false, error: 'invalid device icon: ' + val }, 400);
      }
      clean[key] = val;
    }
    MOCK_CLIENT_ICONS_STATE.saved = true;
    MOCK_CLIENT_ICONS_STATE.items = clean;
    return json(res, { ok: true, saved: true, items: clean });
  }
  // 「保存并重启」链路：凭据清单 + apply（MOCK_APPLY=fail 可模拟失败，默认成功）
  if (path === '/router/credentials') {
    const need = process.env.MOCK_NOCRED === '1';
    return json(res, { ok: true, hosts: [{ host: '127.0.0.1', user: need ? '' : 'root', configured: !need }] });
  }
  if (path === '/router/apply') {
    const mode = process.env.MOCK_APPLY || 'ok';
    if (mode === 'fail') {
      return json(res, { ok: false, error: 'sing-box check 未通过：level: unknown field "levelz"' }, 400);
    }
    if (mode === 'slow') {
      // 让前端看得到完整进度推进
      await new Promise((r) => setTimeout(r, 9000));
    }
    // 记住每台路由「已生效」的配置（真实服务里 apply 是落盘的）
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const crypto = await import('node:crypto');
      appliedByHost.set(String(body.host || ''), {
        config: String(body.config || ''),
        sha: crypto.createHash('sha256').update(String(body.config || '')).digest('hex'),
      });
    } catch { /* 忽略坏请求体 */ }
    return json(res, { ok: true, changed: true, log: 'APPLIED' });
  }
  // ── 版本管理（最小实现，供「版本管理」页与部署失败路径的 UI 回归）──
  if (path === '/router/versions') {
    return json(res, {
      cacheDir: '/tmp/mock-singbox',
      disk: { freeMB: 875, totalMB: 4324 },
      local: [
        { version: '1.15.0-alpha.15', arch: 'amd64', variant: 'musl', size: 31251303,
          sha256: 'b'.repeat(64), at: '2026-11-28T10:34:13Z', source: 'https://gh-proxy.com/' },
      ],
      routers: [{ host: '127.0.0.1', name: 'mock', arch: 'amd64', libc: 'musl',
                  version: '1.15.0-alpha.15', bin: '/opt/sing-box/sing-box', binMB: 85,
                  freeMB: 115, backup: true, probedAt: '2026-11-28T10:34:13Z' }],
    });
  }
  if (path === '/router/versions/available') {
    return json(res, {
      releases: [
        { version: '1.15.0-alpha.15', note: '最新' },
        { version: '1.15.0-alpha.14', note: '' },
        { version: '1.15.0-alpha.9', note: '' },
      ],
    });
  }
  if (path === '/router/versions/deploy' && req.method === 'POST') {
    await readBody(req);
    // MOCK_DEPLOY_FAIL=1：只回 {error}（**前置校验失败**的形状，不含 uploadSecs/secs/log）。
    // 「版本管理」页原来把这个形状强转成 DeployResp 塞进模板，模板读 uploadSecs.toFixed 直接抛
    // TypeError 卡死 —— 这条分支就是那个回归点。
    if (process.env.MOCK_DEPLOY_FAIL === '1') {
      return json(res, { error: '192.168.31.32/amd64/musl 还没下载到 99，先在版本库里下载' }, 400);
    }
    return json(res, { ok: true, host: '127.0.0.1', version: '1.15.0-alpha.15', arch: 'amd64',
      before: '1.15.0-alpha.15', after: '1.15.0-alpha.15', sizeMB: 85, uploadSecs: 11.8,
      secs: 50.9, backup: true, freeMB: 115, log: 'DEPLOYED\ndowntime_s=2' });
  }
  // Monaco 等静态资源由 99 提供，mock 不实现。这里显式 404：
  // 否则会回退成 index.html，浏览器把 HTML 当 JS 解析 → 报 "Unexpected token '<'"，
  // 看起来像前端 bug（进 JSON 编辑视图时必现）。
  if (path.startsWith('/static/')) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('mock 不提供 /static/*（Monaco 在 99 上）');
  }
  // ---- 远程 VPS（/vps/*）：供「🛰 远程 VPS」tab 的浏览器回归 ----
  if (path === '/vps/list') {
    return json(res, {
      ok: true,
      items: MOCK_VPS_ITEMS,
      cache: [
        { version: '1.15.0-alpha.15', arch: 'amd64', variant: 'musl', size: 31_000_000 },
        { version: '1.15.0-alpha.15', arch: 'amd64', variant: 'glibc', size: 32_000_000 },
        { version: '1.15.0-alpha.15', arch: 'arm64', variant: 'musl', size: 29_000_000 },
      ],
      nextAddrPool: '172.20.1.1/24',
      autoUpdate: MOCK_VPS_AUTO_CFG,
      latest: { prerelease: '1.15.0-alpha.15', stable: '1.14.10' },
    });
  }
  if (path === '/vps/versions/available') {
    return json(res, {
      ok: true,
      releases: MOCK_VPS_RELEASES,
      latest: { prerelease: '1.15.0-alpha.15', stable: '1.14.10' },
      warning: '',
    });
  }
  if (path === '/vps/version/probe') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const targets = b.host ? MOCK_VPS_ITEMS.filter((x) => x.host === b.host) : MOCK_VPS_ITEMS;
    if (b.host && targets.length === 0) return json(res, { error: '台账里没有这台 VPS：' + b.host }, 404);
    const items = targets.map((v) => ({
      host: v.host, name: v.name, arch: v.arch || 'amd64', libc: v.libc || 'glibc',
      root: true, hasSystemd: true, os: 'Debian GNU/Linux 12 (bookworm)',
      binPath: v.binPath || '/opt/sing-box-masque/sing-box',
      configPath: v.configPath || '/etc/sing-box-masque/config.json',
      serviceName: v.serviceName || 'sing-box-masque',
      detected: false, binExists: true, configExists: true,
      version: v.installedVersion || v.version || '1.15.0-alpha.13',
      binMB: 31, freeMB: 4096, hasBackup: !!v.hasBackup, backupVer: '1.15.0-alpha.11',
      serviceActive: true, serviceSubState: 'running', serviceSince: '2026-11-29T00:40:00Z',
      probedAt: new Date().toISOString(), error: '',
    }));
    return json(res, { ok: true, item: items[0], items });
  }
  if (path === '/vps/version/upgrade') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS' }, 404);
    const fromVer = v.installedVersion || v.version || '1.15.0-alpha.13';
    const toVer = b.version || '1.15.0-alpha.15';
    const fail = process.env.MOCK_VPS_UPGRADE_FAIL === '1';
    const secs = await runMockUpgradeProgress(v, toVer, fail, 'manual');
    const now = new Date().toISOString();
    if (fail) {
      const msg = '新版本启动不健康，已自动回滚到旧版本并重启';
      v.lastUpdateAt = now;
      v.lastUpdateStatus = 'rolled_back';
      v.lastUpdateMsg = msg;
      MOCK_VPS_LOGS.unshift({
        id: MOCK_VPS_LOGS.length + 1, host: v.host, trigger: 'manual',
        fromVersion: fromVer, toVersion: toVer, status: 'rolled_back',
        message: msg, log: 'UNHEALTHY_ROLLBACK\nROLLBACK_OK', secs, ts: now,
      });
      return json(res, {
        ok: false, host: v.host, version: toVer, before: fromVer, after: fromVer,
        rolledBack: true, error: msg, log: 'UNHEALTHY_ROLLBACK\nROLLBACK_OK', secs,
      }, 502);
    }
    v.version = toVer;
    v.installedVersion = toVer;
    v.hasBackup = true;
    v.lastCheckAt = now;
    v.lastUpdateAt = now;
    v.lastUpdateStatus = 'ok';
    v.lastUpdateMsg = `${fromVer} → ${toVer}`;
    MOCK_VPS_LOGS.unshift({
      id: MOCK_VPS_LOGS.length + 1, host: v.host, trigger: 'manual',
      fromVersion: fromVer, toVersion: toVer, status: 'ok',
      message: v.lastUpdateMsg, log: `NEW_VERSION=sing-box version ${toVer}\nUPGRADED`, secs, ts: now,
    });
    return json(res, {
      ok: true, host: v.host, version: toVer, before: fromVer, after: toVer,
      hasBackup: true, secs, log: `NEW_VERSION=sing-box version ${toVer}\nUPGRADED`,
    });
  }
  if (path === '/vps/version/rollback') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS' }, 404);
    const fromVer = v.installedVersion || v.version;
    const toVer = '1.15.0-alpha.11';
    const unitMs = mockUpgradeMs() > 0 ? Math.max(40, Math.round(mockUpgradeMs() / 3)) : 0;
    const t0 = Date.now();
    const rbEntry = {
      host: v.host, name: v.name || v.host, action: 'rollback', trigger: 'rollback',
      fromVersion: fromVer, targetVersion: toVer, status: 'running', stage: 'probe',
      stageLabel: '探测远端环境与备份', detail: '正在检查 .prev.gz 备份…', percent: 15,
      steps: [
        { key: 'probe', label: '探测远端环境与备份', state: 'active', detail: '检查 .prev.gz' },
        { key: 'apply', label: '解压备份并重启服务', state: 'pending' },
        { key: 'verify', label: '回读确认回滚状态', state: 'pending' },
      ],
      startedAt: new Date(t0).toISOString(), updatedAt: new Date(t0).toISOString(), elapsedSecs: 0,
    };
    MOCK_VPS_PROGRESS.set(v.host, rbEntry);
    await sleepMs(unitMs);
    rbEntry.steps[0].state = 'done'; rbEntry.steps[0].secs = Number((unitMs / 1000).toFixed(1));
    rbEntry.steps[1].state = 'active'; rbEntry.steps[1].detail = '正在解压备份并重启服务…';
    rbEntry.stage = 'apply'; rbEntry.stageLabel = '解压备份并重启服务'; rbEntry.percent = 70;
    await sleepMs(unitMs);
    rbEntry.steps[1].state = 'done'; rbEntry.steps[1].secs = Number((unitMs / 1000).toFixed(1));
    rbEntry.steps[2].state = 'active'; rbEntry.steps[2].detail = '正在回读确认回滚后版本…';
    rbEntry.stage = 'verify'; rbEntry.stageLabel = '回读确认回滚状态'; rbEntry.percent = 95;
    await sleepMs(unitMs);
    const secs = Number(((Date.now() - t0) / 1000).toFixed(1));
    rbEntry.steps[2].state = 'done'; rbEntry.steps[2].secs = Number((unitMs / 1000).toFixed(1));
    rbEntry.status = 'ok'; rbEntry.stage = 'done'; rbEntry.stageLabel = '操作完成';
    rbEntry.percent = 100; rbEntry.detail = `已回滚：${fromVer} → ${toVer}`; rbEntry.elapsedSecs = secs;
    const now = new Date().toISOString();
    v.version = toVer;
    v.installedVersion = toVer;
    v.lastUpdateAt = now;
    v.lastUpdateStatus = 'ok';
    v.lastUpdateMsg = `已回滚：${fromVer} → ${toVer}`;
    MOCK_VPS_LOGS.unshift({
      id: MOCK_VPS_LOGS.length + 1, host: v.host, trigger: 'rollback',
      fromVersion: fromVer, toVersion: toVer, status: 'ok',
      message: v.lastUpdateMsg, log: `NEW_VERSION=sing-box version ${toVer}\nROLLED_BACK`, secs, ts: now,
    });
    return json(res, {
      ok: true, host: v.host, before: fromVer, after: toVer, hasBackup: true, secs,
      log: `NEW_VERSION=sing-box version ${toVer}\nROLLED_BACK`,
    });
  }
  if (path === '/vps/version/progress') {
    const h = url.searchParams.get('host') || '';
    const items = {};
    const activeHosts = [];
    for (const [k, val] of MOCK_VPS_PROGRESS.entries()) {
      const cp = JSON.parse(JSON.stringify(val));
      if (cp.status === 'running') {
        cp.elapsedSecs = Number(((Date.now() - Date.parse(cp.startedAt)) / 1000).toFixed(1));
        activeHosts.push(k);
      }
      items[k] = cp;
    }
    const resp = { ok: true, items, activeHosts };
    if (h && items[h]) resp.item = items[h];
    if (MOCK_VPS_SWEEP) resp.sweep = MOCK_VPS_SWEEP;
    return json(res, resp);
  }
  if (path === '/vps/version/logs') {
    const h = url.searchParams.get('host') || '';
    const items = h ? MOCK_VPS_LOGS.filter((l) => l.host === h) : MOCK_VPS_LOGS;
    return json(res, { ok: true, items });
  }
  if (path === '/vps/autoupdate/config') {
    if (req.method === 'POST') {
      let b = {};
      try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
      if (typeof b.enabled === 'boolean') MOCK_VPS_AUTO_CFG.enabled = b.enabled;
      if (typeof b.intervalHours === 'number' && b.intervalHours >= 1) MOCK_VPS_AUTO_CFG.intervalHours = b.intervalHours;
    }
    return json(res, { ok: true, config: MOCK_VPS_AUTO_CFG });
  }
  if (path === '/vps/autoupdate/policy') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS' }, 404);
    if (typeof b.autoUpdate === 'boolean') v.autoUpdate = b.autoUpdate;
    if (typeof b.updateChannel === 'string' && b.updateChannel) v.updateChannel = b.updateChannel;
    if (typeof b.binPath === 'string') v.binPath = b.binPath;
    if (typeof b.configPath === 'string') v.configPath = b.configPath;
    if (typeof b.serviceName === 'string') v.serviceName = b.serviceName;
    return json(res, { ok: true, item: v });
  }
  if (path === '/vps/autoupdate/run') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const targets = b.host ? MOCK_VPS_ITEMS.filter((x) => x.host === b.host) : MOCK_VPS_ITEMS.filter((x) => x.autoUpdate);
    const t0 = Date.now();
    MOCK_VPS_SWEEP = {
      running: true,
      trigger: 'manual-sweep',
      onlyHost: b.host || '',
      total: targets.length,
      index: 0,
      stage: 'releases',
      detail: `准备检查 ${targets.length} 台 VPS，正在拉取官方版本清单…`,
      updated: 0,
      skipped: 0,
      failed: 0,
      startedAt: new Date(t0).toISOString(),
      updatedAt: new Date(t0).toISOString(),
      elapsedSecs: 0,
    };
    const now = new Date().toISOString();
    let updated = 0;
    for (let idx = 0; idx < targets.length; idx++) {
      const v = targets[idx];
      const hostLabel = v.name || v.host;
      MOCK_VPS_SWEEP.index = idx + 1;
      MOCK_VPS_SWEEP.stage = 'host';
      MOCK_VPS_SWEEP.currentHost = v.host;
      MOCK_VPS_SWEEP.currentName = v.name || '';
      MOCK_VPS_SWEEP.detail = `正在检查 (${idx + 1}/${targets.length})：${hostLabel}`;
      const target = v.updateChannel === 'stable' ? '1.14.10' : '1.15.0-alpha.15';
      const cur = v.installedVersion || v.version || '';
      if (cur !== target && !(v.updateChannel === 'stable' && cur.startsWith('1.15'))) {
        MOCK_VPS_SWEEP.detail = `正在升级 (${idx + 1}/${targets.length})：${hostLabel} (${cur} → ${target})`;
        const secs = await runMockUpgradeProgress(v, target, false, b.host ? 'manual-sweep' : 'auto');
        v.version = target;
        v.installedVersion = target;
        v.hasBackup = true;
        v.lastCheckAt = now;
        v.lastUpdateAt = now;
        v.lastUpdateStatus = 'ok';
        v.lastUpdateMsg = `${cur} → ${target}`;
        MOCK_VPS_LOGS.unshift({
          id: MOCK_VPS_LOGS.length + 1, host: v.host, trigger: b.host ? 'manual-sweep' : 'auto',
          fromVersion: cur, toVersion: target, status: 'ok',
          message: v.lastUpdateMsg, log: 'UPGRADED', secs, ts: now,
        });
        updated++;
        MOCK_VPS_SWEEP.updated = updated;
      } else {
        MOCK_VPS_SWEEP.skipped++;
      }
    }
    const note = `检查 ${targets.length} 台：升级 ${updated}，无需/跳过 ${targets.length - updated}，失败 0`;
    MOCK_VPS_SWEEP.running = false;
    MOCK_VPS_SWEEP.stage = 'done';
    MOCK_VPS_SWEEP.detail = note;
    MOCK_VPS_SWEEP.updatedAt = now;
    MOCK_VPS_SWEEP.elapsedSecs = Number(((Date.now() - t0) / 1000).toFixed(1));
    if (!b.host) {
      MOCK_VPS_AUTO_CFG.lastRunAt = now;
      MOCK_VPS_AUTO_CFG.lastRunNote = note;
    }
    return json(res, { ok: true, checked: targets.length, updated, skipped: targets.length - updated, failed: 0, note });
  }
  if (path === '/vps/probe') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const existing = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (existing) {
      existing.sshVerified = true;
      existing.hasPassword = true;
      if (!existing.arch) existing.arch = 'amd64';
      if (!existing.libc) existing.libc = 'glibc';
    }
    return json(res, {
      ok: true,
      item: existing,
      probe: {
        arch: 'x86_64', libc: 'glibc', root: true, hasSystemd: true,
        portInUse: true, portOwner: 'ours', os: 'Debian GNU/Linux 12 (bookworm)',
        existing: true, existingVer: 'sing-box version 1.15.0-alpha.13',
        remote: {
          listenPort: 443, addrPool: '172.20.2.1/24', sni: 'ali.onino.xyz',
          certPath: '/root/.acme.sh/ali.onino.xyz_ecc/fullchain.cer',
          keyPath: '/root/.acme.sh/ali.onino.xyz_ecc/ali.onino.xyz.key',
          hasPassword: true,
        },
      },
    });
  }
  if (path === '/vps/client') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS：' + b.host }, 404);
    let node = null;
    if (!b.refresh && v.nodeJson) {
      try { node = JSON.parse(v.nodeJson); } catch { /* 忽略 */ }
    }
    let source = 'ledger';
    if (!node) {
      source = 'remote';
      node = {
        type: 'masque-client',
        tag: v.name || v.host,
        server: v.sni || v.host,
        server_port: v.listenPort || 443,
        username: 'masque',
        password: 'mock-masque-pw',
        version: 3,
        tls: { enabled: true, server_name: v.sni || v.host, insecure: true },
        mtu: 1280,
      };
      v.nodeJson = JSON.stringify(node);
      v.sshVerified = true;
    }
    const kind = String(node.type || '').startsWith('masque') ? 'endpoint' : 'outbound';
    return json(res, { ok: true, host: v.host, kind, node, source, item: v });
  }
  if (path === '/vps/clients') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS：' + b.host }, 404);
    const baseTag = (v.name || v.host).toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
    const masqueNode = {
      type: 'masque-client',
      tag: baseTag,
      server: v.sni || v.host,
      server_port: v.listenPort || 443,
      username: 'masque',
      password: 'mock-masque-pw',
      version: 3,
      tls: { enabled: true, server_name: v.sni || v.host, insecure: true },
      mtu: 1280,
    };
    const ssNode = {
      type: 'shadowsocks',
      tag: `${baseTag}-ss`,
      server: v.host,
      server_port: 48960,
      method: 'aes-256-gcm',
      password: 'mock-ss-pw',
    };
    const vmNode = {
      type: 'vmess',
      tag: `${baseTag}-vmess`,
      server: v.sni || v.host,
      server_port: 443,
      uuid: '00000000-0000-0000-0000-000000000001',
      security: 'auto',
      tls: { enabled: true, server_name: v.sni || v.host },
      transport: { type: 'ws', path: '/rayws', headers: { Host: v.sni || v.host } },
    };
    return json(res, {
      ok: true,
      host: v.host,
      source: v.sshVerified === false ? 'ledger' : 'remote',
      probedAt: new Date().toISOString(),
      services: v.sshVerified === false ? [] : [
        { service: 'sing-box-masque', configPath: '/etc/sing-box-masque/config.json', active: true, state: 'active', count: 1 },
        { service: 'sing-box-proxy', configPath: '/etc/sing-box-proxy/config.json', active: true, state: 'active', count: 2 },
      ],
      items: [
        {
          id: `sing-box-masque:masque-client:${v.listenPort || 443}`,
          tag: masqueNode.tag,
          protocol: 'masque-client',
          kind: 'endpoint',
          section: 'endpoints',
          index: 0,
          service: 'sing-box-masque',
          configPath: '/etc/sing-box-masque/config.json',
          sourceTag: 'masque-server',
          active: true,
          server: masqueNode.server,
          clientPort: masqueNode.server_port,
          listenPort: masqueNode.server_port,
          network: 'udp',
          tls: true,
          sni: v.sni || v.host,
          primary: true,
          node: masqueNode,
          serverConfig: {
            type: 'masque-server',
            tag: 'masque-server',
            listen: '::',
            listen_port: v.listenPort || 443,
            users: [{ username: 'masque', password: 'mock-masque-pw' }],
            address: [v.addrPool || '172.20.0.1/24'],
            mtu: 1280,
            tls: {
              enabled: true,
              server_name: v.sni || v.host,
              certificate_path: '/etc/sing-box-masque/cert.pem',
              key_path: '/etc/sing-box-masque/key.pem',
            },
          },
        },
        ...(v.sshVerified === false ? [] : [
          {
            id: 'sing-box-proxy:shadowsocks:48960',
            tag: ssNode.tag,
            protocol: 'shadowsocks',
            kind: 'outbound',
            section: 'inbounds',
            index: 0,
            service: 'sing-box-proxy',
            configPath: '/etc/sing-box-proxy/config.json',
            sourceTag: 'ss-in',
            active: true,
            server: ssNode.server,
            clientPort: 48960,
            listenPort: 48960,
            network: 'tcp+udp',
            tls: false,
            node: ssNode,
            serverConfig: {
              type: 'shadowsocks',
              tag: 'ss-in',
              listen: '::',
              listen_port: 48960,
              method: 'aes-256-gcm',
              password: 'mock-ss-pw',
            },
          },
          {
            id: 'sing-box-proxy:vmess:47923',
            tag: vmNode.tag,
            protocol: 'vmess',
            kind: 'outbound',
            section: 'inbounds',
            index: 1,
            service: 'sing-box-proxy',
            configPath: '/etc/sing-box-proxy/config.json',
            sourceTag: 'vm-in',
            active: true,
            server: vmNode.server,
            clientPort: 443,
            listenPort: 47923,
            network: 'tcp',
            tls: true,
            sni: v.sni || v.host,
            transport: 'ws',
            path: '/rayws',
            viaProxy: 'nginx :443 → :47923',
            node: vmNode,
            serverConfig: {
              type: 'vmess',
              tag: 'vm-in',
              listen: '127.0.0.1',
              listen_port: 47923,
              users: [{ uuid: '00000000-0000-0000-0000-000000000001' }],
              transport: { type: 'ws', path: '/rayws' },
            },
          },
        ]),
      ],
    });
  }
  if (path === '/vps/inbound/upsert') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS：' + b.host }, 404);
    const typ = b?.inbound?.type || 'inbound';
    const port = b?.inbound?.listen_port || 443;
    return json(res, {
      ok: true,
      host: v.host,
      changed: true,
      note: `已模拟应用 ${typ}:${port} 到 ${b.service || 'sing-box-proxy'}`,
      item: v,
    });
  }
  if (path === '/vps/inbound/delete') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS：' + b.host }, 404);
    return json(res, {
      ok: true,
      host: v.host,
      note: `已模拟删除接入 ${b.origType || ''}:${b.origPort || ''}`,
      item: v,
    });
  }
  if (path === '/vps/sync') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const v = MOCK_VPS_ITEMS.find((x) => x.host === b.host);
    if (!v) return json(res, { error: '台账里没有这台 VPS：' + b.host }, 404);
    let node = b.node;
    if (!node && v.nodeJson) {
      try { node = JSON.parse(v.nodeJson); } catch { /* 忽略 */ }
    }
    if (!node) return json(res, { error: '缺少 node 配置' }, 400);
    if (b.listenPort > 0) {
      node.server_port = b.listenPort;
      v.listenPort = b.listenPort;
    }
    if (b.sni) {
      v.sni = b.sni;
      if (node.tls) node.tls.server_name = b.sni;
    }
    v.nodeJson = JSON.stringify(node);
    const kind = String(node.type || '').startsWith('masque') ? 'endpoint' : 'outbound';
    return json(res, { ok: true, remoteSynced: !!b.applyRemote, changed: !!b.applyRemote, kind, node, item: v });
  }
  if (path === '/vps/preview') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const host = b?.host || '1.2.3.4';
    return json(res, {
      ok: true, host, tag: 'vps-mock',
      config: JSON.stringify({
        log: { level: 'warn', timestamp: true },
        endpoints: [{
          type: 'masque-server', tag: 'masque-server', listen: '::', listen_port: 443,
          version: [3], users: [{ username: 'masque', password: '******' }],
          address: ['172.20.0.1/24'], advertise_routes: ['0.0.0.0/0', '::/0'], mtu: 1280,
          tls: { enabled: true, certificate_path: '/etc/sing-box-masque/cert.pem', key_path: '/etc/sing-box-masque/key.pem', server_name: host },
        }],
      }, null, 2),
      script: 'set -u\nBIN=/opt/sing-box-masque/sing-box\n... (mock 预览)\necho OK_DEPLOYED',
      probe: 'echo "ARCH=$(uname -m)"',
      note: '预览不连远端；确认无误后再点「部署」',
    });
  }
  if (path === '/vps/deploy') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    if (process.env.MOCK_VPS_FAIL === '1') {
      return json(res, {
        ok: false, host: b.host || '1.2.3.4', tag: 'vps-mock',
        error: 'sing-box check 未通过（配置被拒，远端保持原样）',
        log: 'CHECK_FAILED\nFATAL decode config at endpoints[0]: unknown field "listne_port"',
        secs: 0.4,
      }, 502);
    }
    return json(res, {
      ok: true, host: b.host || '1.2.3.4', tag: 'vps-mock', version: '1.15.0-alpha.15',
      secs: 6.2,
      binary: { version: '1.15.0-alpha.15', arch: 'amd64', variant: 'glibc', sizeMB: 31 },
      log: 'BIN_VERSION=sing-box version 1.15.0-alpha.15\nCERT=self\nCHECK_OK\nLISTEN_OK=443/udp\nOK_DEPLOYED',
      node: {
        type: 'masque-client', tag: 'vps-mock', server: b.sni || b.host || '1.2.3.4',
        server_port: b.listenPort || 443, username: 'masque',
        password: 'mock-masque-pw', version: 3,
        tls: { enabled: true, server_name: b.sni || b.host || '1.2.3.4', insecure: true },
        mtu: 1280,
      },
    });
  }
  if (path === '/vps/save') {
    let b = {};
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch { /* 忽略 */ }
    const i = MOCK_VPS_ITEMS.findIndex((x) => x.host === b.host);
    const old = i >= 0 ? MOCK_VPS_ITEMS[i] : null;
    const rawPw = String(b.password || '').trim();
    const hasPassword = !!rawPw || !!old?.hasPassword;
    const sshVerified = old ? (hasPassword && !rawPw && old.user === (b.user || old.user) && old.port === (b.port || old.port) ? old.sshVerified : false) : false;
    // 真的落进内存台账，这样 /vps/list 能看到（否则「加入台账」在 mock 下无效）
    const item = {
      ...b,
      password: hasPassword ? '••••••' : '',
      hasPassword,
      sshVerified,
      state: b.state || old?.state || 'new',
      user: b.user || 'root',
      port: b.port || 22,
      listenPort: b.listenPort || 443,
      addrPool: b.addrPool || old?.addrPool || '172.20.1.1/24',
      lastDeployAt: b.lastDeployAt || old?.lastDeployAt || '',
      lastError: b.lastError || old?.lastError || '',
      lastLog: b.lastLog || old?.lastLog || '',
      nodeJson: b.nodeJson || old?.nodeJson || '',
      updatedAt: new Date().toISOString(),
    };
    if (i >= 0) MOCK_VPS_ITEMS[i] = { ...MOCK_VPS_ITEMS[i], ...item };
    else MOCK_VPS_ITEMS.push(item);
    return json(res, { ok: true, item });
  }
  if (path === '/configs') return json(res, CONFIGS);
  if (path === '/connections' && req.method === 'GET') {
    step();
    const downloadTotal = conns.reduce((n, c) => n + c.download, 0);
    const uploadTotal = conns.reduce((n, c) => n + c.upload, 0);
    return json(res, {
      connections: conns,
      downloadTotal,
      uploadTotal,
      memory: 0,
    });
  }
  if (path === '/connections' && req.method === 'DELETE') {
    conns = [];
    return json(res, null, 204);
  }
  if (path.startsWith('/connections/') && req.method === 'DELETE') {
    const id = decodeURIComponent(path.slice('/connections/'.length));
    conns = conns.filter((c) => c.id !== id);
    return json(res, null, 204);
  }
  // 注：断开后不用墓碑——被移除的对象不会再回来，step() 会补新连接
  // Selector 切换（流向图 ⑤ 弹层「激活」/ 分组与节点子页点 chip 共用）：有状态，回读 /proxies 能看到 now 变了
  if (path.startsWith('/proxies/') && req.method === 'PUT') {
    const tag = decodeURIComponent(path.slice('/proxies/'.length));
    const raw = await readBody(req);
    let name = '';
    try {
      name = String(JSON.parse(raw || '{}')?.name ?? '');
    } catch {
      name = '';
    }
    const g = PROXIES.proxies[tag];
    if (!g || g.type !== 'Selector') return json(res, { message: 'selector not found' }, 400);
    if (!(g.all ?? []).includes(name)) return json(res, { message: 'member not in group' }, 400);
    g.now = name;
    return json(res, null, 204);
  }
  // 单节点测速：有 history 的沿用末次值，其余按名字造一个稳定的毫秒数（便于断言文案）
  if (path.startsWith('/proxies/') && path.endsWith('/delay')) {
    const name = decodeURIComponent(path.slice('/proxies/'.length, -'/delay'.length));
    const h = PROXIES.proxies[name]?.history ?? [];
    const delay = h.length ? h[h.length - 1].delay : 60 + (name.length * 7) % 400;
    return json(res, { delay });
  }

  // 管理台同源接口（顶栏存储体检 / 规则桶）：给一个体面的假值，避免页面到处报错
  if (path === '/share/health') {
    return json(res, {
      file: { mode: 'smb', ok: true, files: 47, detail: 'mock 目录可读', ms: 3 },
      http: { url: 'https://rules.example.com/', ok: true, status: 200, size: 1024, ms: 12 },
    });
  }
  if (path === '/share/config') {
    return json(res, {
      mode: 'smb',
      smb: { addr: '127.0.0.1:445', share: 'HddShare', path: 'WebEdit/rule-set', user: '', passSet: false, domain: '' },
      sftp: { addr: '', user: '', passSet: false, key: '', path: '' },
      local: { dir: '' },
      publicBase: 'https://rules.example.com/',
      filesListen: ':9098',
      sample: 'rs-tg.srs',
    });
  }

  // 静态产物（SPA 回退）
  const file = path === '/' ? '/index.html' : path;
  try {
    const body = await readFile(join(DIST, file));
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    return res.end(body);
  } catch {
    try {
      const body = await readFile(join(DIST, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': body.length });
      return res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`没有找到静态产物：${DIST}\n先执行 cd web/console && npx ng build --configuration development --base-href=/\n`);
    }
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock clash_api + 管理台：http://127.0.0.1:${PORT}/  （${WANT} 条连接，静态目录 ${DIST}）`);
});