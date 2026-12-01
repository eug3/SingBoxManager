// 「订阅制作」纯函数模型回归：名字校验 / 模板解析 / 模板 + 共享节点 → 客户端配置
// 模型不依赖 localStorage，这里不需要 shim。
const m = await import('../../.test-build/shared-subscribe-model.mjs');
const out = [];
const ok = (n, c, x = '') => out.push([n, !!c, x]);

/** 造一个完整出站对象（模拟共享池里 PoolNode.node） */
const node = (type, tag, extra = {}) => ({ type, tag, server: '1.1.1.1', server_port: 443, ...extra });

/** 造一份客户端模板：两个分组 + 两个真节点 + direct/block */
const tpl = () => ({
  log: { level: 'warn' },
  outbounds: [
    { type: 'selector', tag: 'PROXY', outbounds: ['HK', 'US', 'DIRECT'] },
    { type: 'urltest', tag: 'AUTO', outbounds: ['HK', 'US', 'DIRECT'] },
    { type: 'shadowsocks', tag: 'HK', server: '9.9.9.9', server_port: 1, method: 'aes-128-gcm', password: 'old' },
    { type: 'vless', tag: 'US', server: '9.9.9.8', server_port: 1, uuid: 'old' },
    { type: 'direct', tag: 'DIRECT' },
    { type: 'block', tag: 'REJECT' },
  ],
  route: { final: 'PROXY', rules: [{ rule_set: ['rs-cn'], outbound: 'DIRECT' }] },
});
const tags = (cfg) => cfg.outbounds.map((o) => o.tag);
const group = (cfg, tag) => cfg.outbounds.find((o) => o.tag === tag);

/* ① 订阅名 */
ok(
  'SUB_NAME_RE 接受 3–64 位字母数字/下划线/连字符',
  ['abc', 'A1_-x', 'Node-01', 'a'.repeat(64)].every((s) => m.SUB_NAME_RE.test(s)),
  JSON.stringify(['abc', 'A1_-x', 'a'.repeat(64)].map((s) => m.SUB_NAME_RE.test(s))),
);
ok(
  'SUB_NAME_RE 拒绝过短/非字母数字开头/超长/空格/中文',
  ['ab', '-abc', '_abc', 'a'.repeat(65), 'a b', '中文名'].every((s) => !m.SUB_NAME_RE.test(s)),
);
const rnd = m.randomSubscribeName();
const rnd24 = m.randomSubscribeName(24);
ok('randomSubscribeName 默认 16 位小写字母+数字', rnd.length === 16 && /^[a-z0-9]{16}$/.test(rnd), rnd);
ok(
  'randomSubscribeName 支持指定长度且结果符合 SUB_NAME_RE',
  rnd24.length === 24 && /^[a-z0-9]{24}$/.test(rnd24) && m.SUB_NAME_RE.test(rnd) && m.SUB_NAME_RE.test(rnd24),
  rnd24,
);
ok('validateSubscribeName 接受合法名（先 trim）', m.validateSubscribeName('  my-node_1  ').ok === true);
ok(
  'validateSubscribeName 拒绝规则桶名（大小写不敏感）与空/非法名',
  ['rs-google', 'RS-CN', 'bard-domains'].every((s) => {
    const r = m.validateSubscribeName(s);
    return !r.ok && /规则桶/.test(r.reason || '');
  }) &&
    !m.validateSubscribeName('').ok &&
    !m.validateSubscribeName('no de').ok,
  m.validateSubscribeName('rs-google').reason,
);

/* ② 模板解析 */
ok('templateFromJson 拒绝坏 JSON', !m.templateFromJson('{oops').ok && !!m.templateFromJson('{oops').reason);
ok(
  'templateFromJson 拒绝非对象根与缺 outbounds',
  !m.templateFromJson('[1,2]').ok && !m.templateFromJson('"x"').ok && !m.templateFromJson('{"log":{"level":"warn"}}').ok,
);
const parsedTpl = m.templateFromJson(JSON.stringify({ log: { level: 'info' }, outbounds: [{ type: 'direct', tag: 'DIRECT' }] }));
ok(
  'templateFromJson 解析正常模板',
  parsedTpl.ok && parsedTpl.template.outbounds.length === 1 && parsedTpl.template.log.level === 'info',
  JSON.stringify(parsedTpl.ok),
);

/* ③ 真节点判定 */
ok(
  'isNodeOutbound 只认真节点（分组/特殊出口/无 type 都不算）',
  m.isNodeOutbound({ type: 'shadowsocks' }) &&
    m.isNodeOutbound({ type: 'anytls' }) &&
    !m.isNodeOutbound({ type: 'selector' }) &&
    !m.isNodeOutbound({ type: 'urltest' }) &&
    !m.isNodeOutbound({ type: 'direct' }) &&
    !m.isNodeOutbound({ type: 'block' }) &&
    !m.isNodeOutbound({ type: 'dns' }) &&
    !m.isNodeOutbound({ tag: 'x' }),
);

/* ④ 替换节点 + 重写分组 */
{
  const t = tpl();
  const before = JSON.stringify(t);
  const r = m.buildSubscribeConfig(t, [
    { tag: 'HK', node: node('shadowsocks', 'HK', { server: '2.2.2.2', password: 'new' }) },
    { tag: 'JP', node: node('trojan', 'JP', { server: '3.3.3.3' }) },
  ]);
  const finalTags = tags(r.config);
  const hk = finalTags.includes('HK') ? r.config.outbounds.find((o) => o.tag === 'HK') : null;
  ok(
    'build：模板真节点被替换、新节点追加、nodeTags 返回最终 tag',
    r.ok &&
      !finalTags.includes('US') &&
      finalTags.filter((x) => x === 'HK').length === 1 &&
      finalTags.includes('JP') &&
      JSON.stringify(r.nodeTags) === JSON.stringify(['HK', 'JP']) &&
      !!hk &&
      hk.server === '2.2.2.2' &&
      hk.password === 'new',
    JSON.stringify(finalTags),
  );
  ok(
    'build：非节点出站按原顺序保留且不改动模板对象',
    JSON.stringify(finalTags.slice(0, 4)) === JSON.stringify(['PROXY', 'AUTO', 'DIRECT', 'REJECT']) && JSON.stringify(t) === before,
    JSON.stringify(finalTags),
  );
  ok(
    'build：selector/urltest 成员按映射改写并过滤掉已删掉的模板节点 tag',
    JSON.stringify(group(r.config, 'PROXY').outbounds) === JSON.stringify(['HK', 'DIRECT']) &&
      JSON.stringify(group(r.config, 'AUTO').outbounds) === JSON.stringify(['HK', 'DIRECT']),
    JSON.stringify({ proxy: group(r.config, 'PROXY').outbounds, auto: group(r.config, 'AUTO').outbounds }),
  );
  ok(
    'build：warnings 为空（一切都能对上）',
    Array.isArray(r.warnings) && r.warnings.length === 0,
    JSON.stringify(r.warnings),
  );
}

/* ⑤ tag 冲突加后缀，且不劫持分组里对 DIRECT 的引用 */
{
  const r = m.buildSubscribeConfig(tpl(), [
    { tag: 'DIRECT', node: node('trojan', 'DIRECT') },
    { tag: 'DIRECT', node: node('trojan', 'DIRECT', { server: '4.4.4.4' }) },
  ]);
  ok(
    'build：与已有 tag 冲突自动加 -2/-3 后缀',
    JSON.stringify(r.nodeTags) === JSON.stringify(['DIRECT-2', 'DIRECT-3']),
    JSON.stringify(r.nodeTags),
  );
  ok(
    'build：同名节点不劫持分组里对 DIRECT 的引用',
    JSON.stringify(group(r.config, 'PROXY').outbounds) === JSON.stringify(['DIRECT']) &&
      JSON.stringify(group(r.config, 'AUTO').outbounds) === JSON.stringify(['DIRECT']),
    JSON.stringify(group(r.config, 'PROXY').outbounds),
  );
}

/* ⑥ 分组成员全失效 → 回退 DIRECT + 中文 warning */
{
  const t = tpl();
  // AUTO 只挂模板节点：换掉节点后它的成员全部失效
  t.outbounds.find((o) => o.tag === 'AUTO').outbounds = ['HK', 'US'];
  const r = m.buildSubscribeConfig(t, [{ tag: 'JP', node: node('vless', 'JP') }]);
  ok(
    'build：分组成员全部失效时回退 DIRECT 并给出 warning（带分组 tag）',
    JSON.stringify(group(r.config, 'AUTO').outbounds) === JSON.stringify(['DIRECT']) &&
      r.warnings.some((w) => /分组/.test(w) && w.includes('AUTO')),
    JSON.stringify(r.warnings),
  );
}

/* ⑦ route 规则出口缺失 warning（最多列 5 个） */
{
  const t = tpl();
  t.route.rules = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].map((x) => ({ domain: ['x.example'], outbound: x }));
  const r = m.buildSubscribeConfig(t, []);
  const hit = r.warnings.find((w) => w.includes('规则出口缺失')) || '';
  ok(
    'build：route 规则指向不存在的出口时 warning（最多列 5 个）',
    !!hit && hit.includes('A1') && hit.includes('A5') && !hit.includes('A6') && hit.includes('6'),
    hit,
  );
}

/* ⑧ 空 nodes：ok 但提示没有可用节点 */
{
  const r = m.buildSubscribeConfig(m.EMPTY_TEMPLATE, []);
  ok(
    'build：空 nodes 仍 ok，但提示没有可用节点',
    r.ok && r.warnings.some((w) => w.includes('没有选择任何共享节点')) && JSON.stringify(r.nodeTags) === '[]',
    JSON.stringify(r.warnings),
  );
}

/* ⑨ 模板自身不可用被拒 */
ok(
  'build：模板缺 outbounds 被拒（中文 reason）',
  (() => {
    const r = m.buildSubscribeConfig({ log: { level: 'warn' } }, []);
    return !r.ok && /outbounds/.test(r.reason || '');
  })(),
);

/* ⑩ EMPTY_TEMPLATE 自身可用 + tagSuffix 生效 */
{
  const before = JSON.stringify(m.EMPTY_TEMPLATE);
  const r = m.buildSubscribeConfig(m.EMPTY_TEMPLATE, [{ tag: 'HK', node: node('shadowsocks', 'HK') }], { tagSuffix: '-v2' });
  ok(
    'build：EMPTY_TEMPLATE 可被接受，tagSuffix 生效且不改内置模板',
    r.ok &&
      JSON.stringify(tags(r.config)) === JSON.stringify(['🚀 节点选择', 'DIRECT', 'REJECT', 'HK-v2']) &&
      r.config.route.final === '🚀 节点选择' &&
      JSON.stringify(m.EMPTY_TEMPLATE) === before,
    JSON.stringify(tags(r.config)),
  );

  // 内置默认模板不再空：TUN 排除、DNS、DIRECT/REJECT、常用 route 规则都在
  const tpl = m.EMPTY_TEMPLATE;
  const tun = tpl.inbounds.find((i) => i.type === 'tun');
  ok('内置模板：有 TUN 入站与排除网段',
    !!tun && tun.auto_route === true && tun.strict_route === true
    && Array.isArray(tun.route_exclude_address) && tun.route_exclude_address.includes('192.168.0.0/16')
    && tun.route_exclude_address.includes('127.0.0.0/8'), JSON.stringify(tun && tun.route_exclude_address));
  ok('内置模板：有 mixed 入站', tpl.inbounds.some((i) => i.type === 'mixed'));
  ok('内置模板：DNS 有服务器与 final', Array.isArray(tpl.dns?.servers) && tpl.dns.servers.length > 0 && !!tpl.dns.final);
  ok('内置模板：DIRECT / REJECT 默认存在',
    tpl.outbounds.some((o) => o.type === 'direct' && o.tag === 'DIRECT')
    && tpl.outbounds.some((o) => o.type === 'block' && o.tag === 'REJECT'));
  ok('内置模板：默认 selector 分组存在且指向 DIRECT',
    tpl.outbounds.some((o) => o.type === 'selector' && o.tag === '🚀 节点选择' && o.outbounds.includes('DIRECT')));
  ok('内置模板：route 有 sniff / hijack-dns / 内网直连',
    tpl.route.rules.some((r) => r.action === 'sniff')
    && tpl.route.rules.some((r) => r.action === 'hijack-dns')
    && tpl.route.rules.some((r) => r.ip_is_private === true && r.outbound === 'DIRECT'));
  ok('内置模板：开了 cache_file 与 auto_detect_interface',
    tpl.experimental?.cache_file?.enabled === true && tpl.route.auto_detect_interface === true);
}

export const results = out;
// 竖向三层图（计算机 → 共享规则 → 共享节点）；数据源 = 共享规则池 + 共享节点池 (+ 可选预览配置)
{
  const gm = await import('../../.test-build/subscribe-graph-model.mjs');
  const poolRules = [
    { group: '🚀 节点选择', refs: ['rs-a', 'rs-b'] },
    { group: '🎯 全球直连', refs: ['rs-cn'] },
    { group: '📲 电报信息', refs: [] },
  ];
  const poolNodes = [
    { id: 'n1', tag: 'n1', kind: 'outbound', node: { type: 'vless', tag: 'n1', server: 'a.example.com' } },
    { id: 'n2', tag: 'n2', kind: 'outbound', node: { type: 'anytls', tag: 'n2', server: 'b.example.com' } },
    { id: 'n3', tag: 'n3', kind: 'outbound', node: { type: 'shadowsocks', tag: 'n3', server: 'c.example.com' } },
    { id: 'e1', tag: 'g.t', kind: 'endpoint', node: { type: 'masque-client', tag: 'g.t', server: 'g.example.com' } },
  ];

  // ① 没有预览：池里有什么就画什么，连线为 0
  const g0 = gm.buildSubscribeGraph({ rules: poolRules, nodes: poolNodes, selectedIds: new Set(['n1', 'n2', 'e1']), config: null });
  ok('图：第二层 = 共享规则池（按名排序）', g0.rules.map((r) => r.group).join(',') === '🎯 全球直连,📲 电报信息,🚀 节点选择', JSON.stringify(g0.rules.map((r) => r.group)));
  ok('图：规则组下的桶 = 共享规则 refs', g0.rules.find((r) => r.group === '🚀 节点选择').buckets.join(',') === 'rs-a,rs-b');
  ok('图：第三层 = 共享节点池（含 endpoint，不含分组/内建）',
    g0.nodes.map((x) => x.tag).join(',') === 'g.t,n1,n2,n3' && g0.nodes.find((x) => x.tag === 'g.t').kind === 'endpoint',
    JSON.stringify(g0.nodes.map((x) => x.tag)));
  ok('图：无预览时 inConfig = 已勾选，且不画连线',
    g0.nodes.find((x) => x.tag === 'n1').inConfig === true && g0.nodes.find((x) => x.tag === 'n3').inConfig === false && g0.links.length === 0);
  ok('图：统计口径', g0.stats.rules === 3 && g0.stats.buckets === 3 && g0.stats.nodes === 4 && g0.stats.selected === 3, JSON.stringify(g0.stats));

  // ② 有预览：叠加「是否写进订阅」与 组→节点 连线
  const cfg = {
    outbounds: [
      { type: 'selector', tag: '🚀 节点选择', outbounds: ['♻️ 自动选择', 'n1', 'n2'] },
      { type: 'urltest', tag: '♻️ 自动选择', outbounds: ['n1', 'n3'] },
      { type: 'vless', tag: 'n1', server: 'a.example.com' },
      { type: 'anytls', tag: 'n2', server: 'b.example.com' },
      { type: 'shadowsocks', tag: 'n3', server: 'c.example.com' },
      { type: 'direct', tag: 'DIRECT' },
    ],
    route: {
      rules: [
        { rule_set: ['rs-a', 'rs-b', 'rs-tpl'], outbound: '🚀 节点选择' },
        { rule_set: 'rs-cn', outbound: '🎯 全球直连' },
        { rule_set: 'rs-x', outbound: '♻️ 自动选择' },
      ],
    },
  };
  const g1 = gm.buildSubscribeGraph({ rules: poolRules, nodes: poolNodes, selectedIds: new Set(['n1', 'n2']), config: cfg });
  ok('图：有预览时按配置判定分组是否在订阅里', g1.rules.find((r) => r.group === '🚀 节点选择').inConfig === true && g1.rules.find((r) => r.group === '📲 电报信息').inConfig === false);
  ok('图：分组实际挂的桶并入（模板自带的 rs-tpl）',
    g1.rules.find((r) => r.group === '🚀 节点选择').buckets.join(',') === 'rs-a,rs-b,rs-tpl', JSON.stringify(g1.rules[2].buckets));
  ok('图：订阅里池外的规则集单独统计', g1.extraBuckets.join(',') === 'rs-x', JSON.stringify(g1.extraBuckets));
  // 🚀 节点选择 直接含 n1/n2，且经嵌套分组 ♻️ 自动选择 到 n3；池里没登记的 ♻️ 自动选择 不作为规则组出现
  ok('图：嵌套分组递归展开到叶子 → 连线',
    g1.links.some((l) => l.group === '🚀 节点选择' && l.node === 'n1')
    && g1.links.some((l) => l.group === '🚀 节点选择' && l.node === 'n2')
    && g1.links.some((l) => l.group === '🚀 节点选择' && l.node === 'n3')
    && !g1.links.some((l) => l.group === '🎯 全球直连'),
    JSON.stringify(g1.links));
  ok('图：节点上的 viaGroups 来自连线', g1.nodes.find((x) => x.tag === 'n1').viaGroups.join(',') === '🚀 节点选择');
  ok('图：规则集总数 = 池内 ∪ 模板自带（a,b,tpl,cn,x）', g1.stats.buckets === 5, String(g1.stats.buckets));

  // 草稿里有、组合配置里被剔除的缺失成员也要留在图上（红色），不能悄悄消失
  const gm2 = await import('../../.test-build/subscribe-graph-model.mjs');
  const gMiss = gm2.buildSubscribeGraph({
    rules: [{ group: 'G', refs: [] }],
    nodes: [{ id: 'n1', tag: 'n1', kind: 'outbound', node: { type: 'vless', tag: 'n1' } }],
    selectedIds: new Set(['n1']),
    config: { outbounds: [{ type: 'selector', tag: 'G', outbounds: ['n1'] }, { type: 'vless', tag: 'n1' }, { type: 'direct', tag: 'DIRECT' }], route: { rules: [], final: 'G' } },
    members: [{ group: 'G', nodes: ['n1', 'ghost'] }],
  });
  ok('缺失成员保留在图数据里（画布画红）', gMiss.rules[0].members.join(',') === 'n1,ghost', JSON.stringify(gMiss.rules[0].members));
  // 画布上红方格的排布由组件按 rules[].members 直接画（不走 links），这里只确认数据没丢
  ok('缺失成员不影响已定义节点的连线', gMiss.links.some((l) => l.node === 'n1'), JSON.stringify(gMiss.links));

  // 嵌套分组：成员是另一个分组时，不该被当成「缺节点」
  const gNest = gm.buildSubscribeGraph({
    rules: [{ group: 'A', refs: [] }, { group: 'B', refs: [] }],
    nodes: [{ id: 'n1', tag: 'n1', kind: 'outbound', node: { type: 'vless', tag: 'n1' } }],
    selectedIds: new Set(['n1']),
    config: null,
    members: [{ group: 'A', nodes: ['B', 'n1'] }, { group: 'B', nodes: ['n1'] }],
  });
  ok('嵌套分组保留在成员里', gNest.rules[0].members.join(',') === 'B,n1', JSON.stringify(gNest.rules[0].members));

  const empty = gm.buildSubscribeGraph({ rules: [], nodes: [], selectedIds: new Set(), config: null });
  ok('图：空池不炸', empty.rules.length === 0 && empty.nodes.length === 0 && empty.stats.buckets === 0);
  ok('图：卡片标签/徽标', gm.ruleCardLabel('🚀 节点选择').length > 0 && gm.ruleCardBadge('🚀 节点选择', cfg) === '手动' && gm.ruleCardBadge('♻️ 自动选择', cfg) === '延迟排序');
}
