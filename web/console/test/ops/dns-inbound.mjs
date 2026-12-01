// 「补 DNS 入站」纯函数回归（配置页 DNS 接管面板的修复动作）
const m = await import('../../.test-build/dns-inbound.mjs');
const out = [];
const ok = (n, c, x = '') => out.push([n, !!c, x]);

// 172 的真实形态：tun + mixed，没有 DNS 入站；dns 段有上游
const cfg172 = {
  log: { level: 'warn' },
  dns: {
    servers: [
      { type: 'https', tag: 'google', detour: '🚀 节点选择', server: '8.8.8.8' },
      { type: 'udp', tag: 'ali', server: '223.5.5.5' },
    ],
    rules: [{ rule_set: ['geosite-cn'], server: 'ali' }],
    final: 'google',
  },
  inbounds: [
    { type: 'tun', tag: 'tun-in', auto_route: true, route_exclude_address: ['10.0.0.0/8'] },
    { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 7890 },
  ],
  outbounds: [
    { type: 'selector', tag: '🚀 节点选择', outbounds: ['DIRECT'] },
    { type: 'direct', tag: 'DIRECT' },
  ],
  route: { rules: [{ action: 'sniff' }, { port: 53, action: 'hijack-dns' }], final: '🚀 节点选择' },
};

// 1) 172 形态 → 应能补
{
  const plan = m.addDnsInbound(JSON.stringify(cfg172));
  ok('172 缺 DNS 入站时 added=true', plan.added === true, plan.reason);
  const after = JSON.parse(plan.config);
  ok('补齐后 inbounds 多一条', after.inbounds.length === cfg172.inbounds.length + 1, String(after.inbounds.length));
  ok('新入站是 direct/127.0.0.1:5335',
    after.inbounds.at(-1).type === 'direct' && after.inbounds.at(-1).listen === '127.0.0.1' && after.inbounds.at(-1).listen_port === 5335,
    JSON.stringify(after.inbounds.at(-1)));
  ok('原入站顺序不被破坏', after.inbounds[0].tag === 'tun-in' && after.inbounds[1].tag === 'mixed-in');
  ok('其余段落原样保留（dns/route/outbounds）',
    after.dns.final === 'google' && after.route.rules.length === 2 && after.outbounds.length === 2);
  ok('输出是格式化 JSON 且带结尾换行', plan.config.includes('\n  "inbounds"') && plan.config.endsWith('\n'));
  ok('tag 默认 dns-in', plan.tag === 'dns-in' && after.inbounds.at(-1).tag === 'dns-in');
}

// 2) 幂等：再补一次应该拒绝
{
  const once = m.addDnsInbound(JSON.stringify(cfg172)).config;
  const twice = m.addDnsInbound(once);
  ok('重复补 → added=false', twice.added === false, twice.reason);
  ok('重复补时说明已存在', twice.reason.includes('已经有') && twice.reason.includes('dns-in'), twice.reason);
  ok('重复补不改配置', twice.config === once);
}

// 3) 192 的形态（已有 dns-in）→ 不动
{
  const cfg192 = { ...cfg172, inbounds: [...cfg172.inbounds, { type: 'direct', tag: 'dns-in', listen: '127.0.0.1', listen_port: 5335 }] };
  const plan = m.addDnsInbound(JSON.stringify(cfg192));
  ok('已有 DNS 入站 → added=false', plan.added === false);
  ok('已有时回报 existing tag', plan.existing === 'dns-in', plan.existing);
  ok('hasDnsInbound 能识别', m.hasDnsInbound(cfg192) === true);
  ok('dnsInboundTag 能取到', m.dnsInboundTag(cfg192) === 'dns-in', m.dnsInboundTag(cfg192));
}

// 4) 防回环：dns 段缺失 / servers 为空
{
  const noDns = { ...cfg172 };
  delete noDns.dns;
  const p1 = m.addDnsInbound(JSON.stringify(noDns));
  ok('没有 dns 段 → 拒绝（防回环）', p1.added === false && p1.reason.includes('回环'), p1.reason);

  const emptyServers = { ...cfg172, dns: { servers: [], final: 'google' } };
  const p2 = m.addDnsInbound(JSON.stringify(emptyServers));
  ok('dns.servers 为空 → 拒绝（防回环）', p2.added === false && p2.reason.includes('回环'), p2.reason);
}

// 5) 非法输入
{
  const bad = m.addDnsInbound('{ 这不是 json');
  ok('坏 JSON → added=false 且有原因', bad.added === false && bad.reason.includes('不是合法 JSON'), bad.reason);
  ok('坏 JSON 时配置原样返回', bad.config === '{ 这不是 json');
  const arr = m.addDnsInbound('[1,2,3]');
  ok('根节点是数组 → 拒绝', arr.added === false && arr.reason.includes('不是对象'), arr.reason);
}

// 6) tag 冲突与端口自定义
{
  const conflict = {
    ...cfg172,
    inbounds: [...cfg172.inbounds, { type: 'mixed', tag: 'dns-in', listen: '127.0.0.1', listen_port: 7000 }],
  };
  const plan = m.addDnsInbound(JSON.stringify(conflict));
  ok('tag 已被占用时改名', plan.added === true && plan.tag === 'dns-in-5335', plan.tag);

  const p6000 = m.addDnsInbound(JSON.stringify(cfg172), 6000);
  const after = JSON.parse(p6000.config);
  ok('自定义端口生效', p6000.added === true && after.inbounds.at(-1).listen_port === 6000);
  ok('自定义端口时 hasDnsInbound 用同端口判断', m.hasDnsInbound(after, 6000) === true && m.hasDnsInbound(after) === false);
}

// 7) 兼容旧字段：type=dns-in（旧版配置写法）也应识别为已存在
{
  const legacy = { ...cfg172, inbounds: [...cfg172.inbounds, { type: 'dns-in', tag: 'legacy', listen_port: '5335' }] };
  // 旧写法不是 direct/udp，属于无法确定性判断的类型 → 本模块按"不认识"处理并会补一条（这是安全的：多一条合法入站）
  const plan = m.addDnsInbound(JSON.stringify(legacy));
  ok('旧 type=dns-in 不被误判为已存在（避免漏补）', plan.added === true, plan.reason);
}

// 8) describePlan 文案
{
  const plan = m.addDnsInbound(JSON.stringify(cfg172));
  ok('describePlan 说明新增内容', m.describePlan(plan).includes('将新增入站') && m.describePlan(plan).includes('5335'));
  ok('describePlan 无变更时给原因', m.describePlan({ added: false, reason: 'x', config: '', existing: '', tag: '', inbound: null }) === 'x');
}

// 9) 「开启接管」前的问题判定
{
  const st = (singboxDns, takenOver) => ({ singboxDns, takenOver });
  ok('正常路由 → 不拦（code 空）', m.takeoverBlock(st(true, false)).code === '', JSON.stringify(m.takeoverBlock(st(true, false))));
  ok('已接管 → 拦，code=taken', m.takeoverBlock(st(true, true)).code === 'taken' && m.takeoverBlock(st(true, true)).title.includes('已经是接管状态'));
  const noInbound = m.takeoverBlock(st(false, false));
  ok('缺 DNS 入站 → 拦，code=no-inbound', noInbound.code === 'no-inbound', JSON.stringify(noInbound));
  ok('缺入站时标题明确说"无法接管"', noInbound.title.includes('缺少 DNS 入站') && noInbound.title.includes('无法接管'), noInbound.title);
  ok('传入 null → 不拦（交给调用方处理）', m.takeoverBlock(null).code === '');
  ok('优先级：已接管优先于缺入站', m.takeoverBlock(st(false, true)).code === 'taken');
}

export const results = out;
export default out;
