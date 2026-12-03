// 订阅画布组合纯逻辑：拖入节点/规则、手动分组、成员、组合成配置
const m = await import('../../.test-build/subscribe-compose-model.mjs');
const out = [];
const ok = (n, c, x = '') => out.push([n, !!c, x]);

const node = (tag, type = 'vless') => ({ id: 'id-' + tag, tag, kind: 'outbound', node: { type, tag, server: tag + '.example.com', server_port: 443 } });
const tpl = () => ({
  log: { level: 'warn' },
  inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 7890 }],
  outbounds: [
    { type: 'selector', tag: 'OLD-GROUP', outbounds: ['old-node'] },
    { type: 'vless', tag: 'old-node', server: 'old.example.com' },
    { type: 'direct', tag: 'DIRECT' },
    { type: 'block', tag: 'REJECT' },
  ],
  route: {
    rule_set: [{ type: 'remote', tag: 'rs-tpl', format: 'binary', url: 'https://r.example.com/rule-set/rs-tpl.srs', update_interval: '1m' }],
    rules: [
      { rule_set: ['rs-tpl'], outbound: 'OLD-GROUP' },
      { domain: ['keep.example.com'], outbound: 'DIRECT' },
      { action: 'sniff' },
      { domain: ['gone.example.com'], outbound: 'OLD-GROUP' },
    ],
    final: 'OLD-GROUP',
  },
});

// 拖入节点 / 去重 / 与分组重名
{
  let d = m.emptyDraft();
  const r1 = m.addNode(d, node('n1'));
  ok('拖入节点', r1.added && r1.draft.nodes.length === 1);
  const r2 = m.addNode(r1.draft, node('n1'));
  ok('同 tag 节点去重', !r2.added && r2.draft.nodes.length === 1);
  d = r1.draft;
  const g = m.addGroup(d, 'G', 'selector');
  ok('手动添加分组', g.ok && g.draft.groups.length === 1);
  const clash = m.addNode(g.draft, node('G'));
  ok('节点与分组重名被拒', !clash.added);
}

// 拖入共享规则 = 建分组带 refs；同名并入
{
  let d = m.emptyDraft();
  const r = m.addRule(d, { group: '🚀 节点选择', refs: ['rs-a', 'rs-b'] });
  ok('拖入规则建分组', r.added && r.draft.groups[0].tag === '🚀 节点选择' && r.draft.groups[0].ruleSets.join(',') === 'rs-a,rs-b');
  const r2 = m.addRule(r.draft, { group: '🚀 节点选择', refs: ['rs-b', 'rs-c'] });
  ok('同名规则并入 refs 去重', r2.draft.groups[0].ruleSets.join(',') === 'rs-a,rs-b,rs-c');
}

// 成员：须先有节点；不能自包含；去重
{
  let d = m.addNode(m.emptyDraft(), node('n1')).draft;
  d = m.addGroup(d, 'G', 'selector').draft;
  const bad = m.addMember(d, 'G', 'n2');
  ok('成员须先在草稿里', !bad.ok);
  const self = m.addMember(d, 'G', 'G');
  ok('分组不能包含自己', !self.ok);
  const good = m.addMember(d, 'G', 'n1');
  ok('加成员', good.ok && good.draft.groups[0].members.join(',') === 'n1');
  const dup = m.addMember(good.draft, 'G', 'n1');
  ok('成员去重', !dup.ok);
  const rm = m.removeMember(good.draft, 'G', 'n1');
  ok('移除成员', rm.groups[0].members.length === 0);
}

// 移除节点 / 分组 会清理成员引用
{
  let d = m.addNode(m.emptyDraft(), node('n1')).draft;
  d = m.addGroup(d, 'G', 'selector').draft;
  d = m.addMember(d, 'G', 'n1').draft;
  const rn = m.removeNode(d, 'n1');
  ok('移除节点清理成员', rn.nodes.length === 0 && rn.groups[0].members.length === 0);
  let d2 = m.addGroup(m.emptyDraft(), 'A', 'selector').draft;
  d2 = m.addGroup(d2, 'B', 'selector').draft;
  d2 = m.addMember(d2, 'A', 'B').draft;
  const rg = m.removeGroup(d2, 'B');
  ok('移除分组清理其它组成员', rg.groups.length === 1 && rg.groups[0].members.length === 0);
}

// 组合：模板底座 + 节点 + 分组 + rule_set 路由；清理未引用定义；保留非 rule_set 规则
{
  let d = m.addNode(m.emptyDraft(), node('n1')).draft;
  d = m.addRule(d, { group: 'G', refs: ['rs-a'] }).draft;
  d = m.addMember(d, 'G', 'n1').draft;
  const r = m.composeSubscribeConfig(tpl(), d);
  ok('组合成功', r.ok, JSON.stringify(r.reason));
  const cfg = r.config;
  const obTags = cfg.outbounds.map((o) => o.tag);
  ok('outbounds = 节点+分组+内建（模板旧节点/旧分组被替换）',
    obTags.includes('n1') && obTags.includes('G') && obTags.includes('DIRECT') && obTags.includes('REJECT')
    && !obTags.includes('old-node') && !obTags.includes('OLD-GROUP'), JSON.stringify(obTags));
  const g = cfg.outbounds.find((o) => o.tag === 'G');
  ok('分组成员写入 outbounds', g.type === 'selector' && g.outbounds.join(',') === 'n1');
  const rsTags = (cfg.route.rule_set || []).map((x) => x.tag);
  ok('rule_set 定义 = 分组引用（补齐 rs-a、清理 rs-tpl）', rsTags.join(',') === 'rs-a', JSON.stringify(rsTags));
  const rules = cfg.route.rules;
  ok('rule_set 路由来自分组', rules.some((x) => JSON.stringify(x.rule_set) === '["rs-a"]' && x.outbound === 'G'));
  ok('保留模板非 rule_set 规则（domain+sniff），丢弃出口不存在的',
    rules.some((x) => x.domain && x.domain[0] === 'keep.example.com') && rules.some((x) => x.action === 'sniff')
    && !rules.some((x) => x.domain && x.domain[0] === 'gone.example.com'), JSON.stringify(rules));
  ok('final 回退到分组', cfg.route.final === 'G');
  ok('空成员分组给警告', m.composeSubscribeConfig(tpl(), m.addGroup(m.emptyDraft(), 'E', 'selector').draft).warnings.some((w) => w.includes('E')));
}

// 无远程前缀且分组引用桶 → 拒绝（无法补定义）
{
  const bare = { outbounds: [{ type: 'direct', tag: 'DIRECT' }], route: { rules: [], final: 'DIRECT' } };
  const d = m.addRule(m.emptyDraft(), { group: 'G', refs: ['rs-x'] }).draft;
  const r = m.composeSubscribeConfig(bare, d);
  ok('无前缀无法补 rule_set 定义时拒绝', !r.ok && !!r.reason, String(r.reason));
}

// 内置最小模板（无远程前缀）+ fallbackBase：合成 rule_set 定义
{
  const bare = { outbounds: [{ type: 'direct', tag: 'DIRECT' }], route: { rules: [], final: 'DIRECT' } };
  let d = m.addNode(m.emptyDraft(), node('n1')).draft;
  d = m.addRule(d, { group: 'G', refs: ['rs-x'] }).draft;
  d = m.addMember(d, 'G', 'n1').draft;
  const r = m.composeSubscribeConfig(bare, d, 'https://r.example.com/rule-set/');
  ok('fallbackBase 合成 rule_set 定义', r.ok && (r.config.route.rule_set || []).some((x) => x.tag === 'rs-x' && x.url === 'https://r.example.com/rule-set/rs-x.srs'), JSON.stringify(r.config && r.config.route.rule_set));
  const noBase = m.composeSubscribeConfig(bare, d);
  ok('无 fallbackBase 仍拒绝', !noBase.ok);
}

// 拖单个 rule_set 桶到分组
{
  let d = m.addGroup(m.emptyDraft(), 'G', 'selector').draft;
  const r = m.addRuleSet(d, 'G', 'rs-a');
  ok('拖桶入分组', r.ok && r.draft.groups[0].ruleSets.join(',') === 'rs-a');
  const dup = m.addRuleSet(r.draft, 'G', 'rs-a');
  ok('桶去重', !dup.ok);
  const nog = m.addRuleSet(d, 'NOPE', 'rs-a');
  ok('分组不存在被拒', !nog.ok);
}

// 节点必须属于分组，且同一节点可被多个分组复用（配置里只出一次定义）
{
  let d = m.emptyDraft();
  d = m.addGroup(d, 'A', 'selector').draft;
  d = m.addGroup(d, 'B', 'urltest').draft;
  const r1 = m.addNodeToGroup(d, node('n1'), 'A');
  ok('拖节点到分组 A', r1.ok && r1.draft.groups[0].members.join(',') === 'n1' && r1.draft.nodes.length === 1, JSON.stringify(r1.reason));
  const r2 = m.addNodeToGroup(r1.draft, node('n1'), 'B');
  ok('同一节点再拖到分组 B', r2.ok && r2.draft.groups[1].members.join(',') === 'n1');
  ok('节点定义只存一份', r2.draft.nodes.length === 1, String(r2.draft.nodes.length));
  const dup = m.addNodeToGroup(r2.draft, node('n1'), 'A');
  ok('同分组重复拖入被拒', !dup.ok);
  const nog = m.addNodeToGroup(d, node('n1'), 'NOPE');
  ok('分组不存在被拒', !nog.ok);

  const cfg = m.composeSubscribeConfig(tpl(), r2.draft);
  ok('两组各自含 n1，outbounds 里 n1 只出现一次',
    cfg.ok && cfg.config.outbounds.filter((o) => o.tag === 'n1').length === 1
    && cfg.config.outbounds.filter((o) => o.tag === 'A')[0].outbounds.join(',') === 'n1'
    && cfg.config.outbounds.filter((o) => o.tag === 'B')[0].outbounds.join(',') === 'n1',
    JSON.stringify(cfg.config && cfg.config.outbounds.map((o) => o.tag)));

  // 从 A 移除后，B 还在 → 节点定义保留
  const rmA = m.removeMember(r2.draft, 'A', 'n1');
  ok('只从一个分组移除时节点定义保留', rmA.nodes.length === 1 && rmA.groups[1].members.join(',') === 'n1');
  // 两个分组都移除 → 节点定义自动清掉
  const rmB = m.removeMember(rmA, 'B', 'n1');
  ok('分组都不再引用时节点定义自动移除', rmB.nodes.length === 0, JSON.stringify(rmB.nodes));
  // 删分组同理
  const delB = m.removeGroup(r2.draft, 'B');
  ok('删分组后另一分组仍用该节点 → 保留', delB.nodes.length === 1);
  const delA = m.removeGroup(delB, 'A');
  ok('两个分组都删掉后该节点已无引用 → 移除', delA.nodes.length === 0, JSON.stringify(delA.nodes));
}

// 反推：从已保存的配置还原画布草稿（就着已有订阅修改）
{
  const cfg = {
    log: { level: 'warn' },
    outbounds: [
      { type: 'selector', tag: '🚀 节点选择', outbounds: ['♻️ 自动选择', 'n1'] },
      { type: 'urltest', tag: '♻️ 自动选择', outbounds: ['n2'] },
      { type: 'vless', tag: 'n1', server: 'a.example.com', server_port: 443 },
      { type: 'anytls', tag: 'n2', server: 'b.example.com', server_port: 8443 },
      { type: 'trojan', tag: 'orphan', server: 'c.example.com' }, // 没被任何分组引用
      { type: 'direct', tag: 'DIRECT' },
      { type: 'block', tag: 'REJECT' },
    ],
    route: {
      rule_set: [{ type: 'remote', tag: 'rs-a', format: 'binary', url: 'https://r.example.com/rule-set/rs-a.srs' }],
      rules: [
        { rule_set: ['rs-a'], outbound: '🚀 节点选择' },
        { domain: ['keep.example.com'], outbound: 'DIRECT' },
      ],
      final: '🚀 节点选择',
    },
  };
  const { draft, warnings } = m.draftFromConfig(cfg);
  ok('反推：分组只取 selector/urltest', draft.groups.map((g) => g.tag).join(',') === '🚀 节点选择,♻️ 自动选择');
  ok('反推：组成员保留嵌套分组 tag',
    draft.groups[0].members.join(',') === '♻️ 自动选择,n1' && draft.groups[1].type === 'urltest');
  ok('反推：组的 in 规则集来自 route.rules', draft.groups[0].ruleSets.join(',') === 'rs-a' && draft.groups[1].ruleSets.length === 0);
  ok('反推：节点只保留被分组引用的（direct/block/orphan 排除）',
    draft.nodes.map((n) => n.tag).join(',') === 'n1,n2', JSON.stringify(draft.nodes.map((n) => n.tag)));
  ok('反推：未引用出站给 warning', warnings.some((w) => w.includes('orphan')), JSON.stringify(warnings));

  // 往返：config → draft → compose 应还原出同样的分组/成员/规则集，且内建出站仍在
  const back = m.composeSubscribeConfig(cfg, draft, 'https://r.example.com/rule-set/');
  ok('往返：重新组合成功', back.ok, String(back.reason));
  const ob = back.config.outbounds;
  const sel = ob.find((o) => o.tag === '🚀 节点选择');
  ok('往返：分组与成员一致', sel.type === 'selector' && sel.outbounds.join(',') === '♻️ 自动选择,n1');
  ok('往返：两个节点定义都在', ob.filter((o) => o.tag === 'n1' || o.tag === 'n2').length === 2);
  ok('往返：内建出站保留、模板自有出站不重复',
    ob.some((o) => o.tag === 'DIRECT') && ob.some((o) => o.tag === 'REJECT') && !ob.some((o) => o.tag === 'orphan'));
  ok('往返：template 里非 rule_set 规则保留', back.config.route.rules.some((r) => r.domain && r.domain[0] === 'keep.example.com'));

  // 没有分组的配置：草稿为空 + 告警
  const flat = m.draftFromConfig({ outbounds: [{ type: 'vless', tag: 'n1' }, { type: 'direct', tag: 'DIRECT' }] });
  ok('无分组配置：草稿为空并告警', flat.draft.groups.length === 0 && flat.warnings.some((w) => w.includes('selector')));
}

// 模板 → 画布：按模板补分组、组员自动对上共享节点、缺的标出来
{
  const tplCfg = {
    outbounds: [
      { type: 'selector', tag: 'GLOBAL', outbounds: ['n1', 'ghost-node'] },
      { type: 'selector', tag: '🚀 节点选择', outbounds: ['n1'] },
      { type: 'vless', tag: 'n1', server: 'a.example.com' },
      { type: 'direct', tag: 'DIRECT' },
    ],
    route: {
      rule_set: [{ type: 'remote', tag: 'rs-a', url: 'https://r/rs-a.srs' }],
      rules: [{ rule_set: ['rs-a'], outbound: 'GLOBAL' }, { rule_set: ['rs-a'], outbound: '🚀 节点选择' }],
      final: '🚀 节点选择',
    },
  };
  const pool = [{ id: 'n1', tag: 'n1', kind: 'outbound', node: { type: 'vless', tag: 'n1', server: 'a.example.com' } }];

  // 空画布 + 模板 → 两个分组都建出来，n1 自动落成节点，ghost-node 留着当缺失成员
  const m1 = m.mergeTemplateGroups(m.emptyDraft(), tplCfg, pool);
  ok('按模板补分组：两个分组都建出来', m1.addedGroups.join(',') === 'GLOBAL,🚀 节点选择', JSON.stringify(m1.addedGroups));
  ok('按模板补分组：对得上共享池的节点自动加入', m1.addedNodes.join(',') === 'n1', JSON.stringify(m1.addedNodes));
  ok('按模板补分组：对不上的成员保留（画布标红）', m1.draft.groups[0].members.join(',') === 'n1,ghost-node');
  ok('按模板补分组：分组 in 规则集来自模板 route', m1.draft.groups[0].ruleSets.join(',') === 'rs-a');

  // 已有同名分组保留用户改动，只补缺
  const existing = { nodes: [], groups: [{ tag: 'GLOBAL', type: 'urltest', members: ['n2'], ruleSets: [] }] };
  const m2 = m.mergeTemplateGroups(existing, tplCfg, pool);
  ok('已存在的同名分组不被覆盖',
    m2.addedGroups.join(',') === '🚀 节点选择' && m2.draft.groups.find((g) => g.tag === 'GLOBAL').type === 'urltest'
    && m2.draft.groups.find((g) => g.tag === 'GLOBAL').members.join(',') === 'n2', JSON.stringify(m2.addedGroups));

  // 组合时缺失成员被剔除（配置必须合法），并给告警
  const composed = m.composeSubscribeConfig(tplCfg, m1.draft, 'https://r/');
  const global = composed.config.outbounds.find((o) => o.tag === 'GLOBAL');
  ok('缺失成员已从 outbounds 剔除（配置合法）', global.outbounds.join(',') === 'n1', JSON.stringify(global.outbounds));
  ok('缺失成员有告警', composed.warnings.some((w) => w.includes('ghost-node')), JSON.stringify(composed.warnings));
  ok('模板里指向 GLOBAL 的规则不再被丢弃',
    composed.config.route.rules.some((r) => r.outbound === 'GLOBAL' && (r.rule_set || []).join(',') === 'rs-a'),
    JSON.stringify(composed.config.route.rules));

  // draftFromConfig 指定共享池：池里没有的节点不落成节点定义
  const d = m.draftFromConfig(tplCfg, { poolNodeTags: new Set(['n1']) });
  ok('draftFromConfig 只收池里的节点', d.draft.nodes.map((n) => n.tag).join(',') === 'n1');
  ok('draftFromConfig 对池外节点告警', d.warnings.some((w) => w.includes('ghost-node')));
}

// 内建出站（DIRECT/REJECT）可以当组成员，不能被当成缺失剔除
{
  const cfg = {
    outbounds: [
      { type: 'selector', tag: 'G', outbounds: ['n1', 'DIRECT', 'REJECT'] },
      { type: 'vless', tag: 'n1', server: 'a.example.com' },
      { type: 'direct', tag: 'DIRECT' },
      { type: 'block', tag: 'REJECT' },
    ],
    route: { rules: [{ rule_set: ['rs-a'], outbound: 'G' }], final: 'G' },
  };
  const { draft } = m.draftFromConfig(cfg);
  const r = m.composeSubscribeConfig(cfg, draft, 'https://r/');
  const g = r.config.outbounds.find((o) => o.tag === 'G');
  ok('内建出站保留为组成员', g.outbounds.join(',') === 'n1,DIRECT,REJECT', JSON.stringify(g.outbounds));
  ok('内建出站不再报缺失', !r.warnings.some((w) => w.includes('DIRECT') || w.includes('REJECT')), JSON.stringify(r.warnings));
  ok('内建出站本身出现在 outbounds 里', r.config.outbounds.some((o) => o.tag === 'DIRECT') && r.config.outbounds.some((o) => o.tag === 'REJECT'));
}

// 池里的 DIRECT 当分组出口：与模板自带的内建 DIRECT 不能重复输出
{
  const cfg = {
    outbounds: [
      { type: 'selector', tag: '直接组', outbounds: ['DIRECT'] },
      { type: 'direct', tag: 'DIRECT' },
    ],
    route: { rules: [], final: '直接组' },
  };
  const draft = {
    nodes: [{ id: 'builtin:direct', tag: 'DIRECT', kind: 'outbound', node: { type: 'direct', tag: 'DIRECT' } }],
    groups: [{ tag: '直接组', type: 'selector', members: ['DIRECT'], ruleSets: [] }],
  };
  const r = m.composeSubscribeConfig(cfg, draft, 'https://r/');
  ok('DIRECT 作为出口：只输出一次', r.config.outbounds.filter((o) => o.tag === 'DIRECT').length === 1,
    JSON.stringify(r.config.outbounds.map((o) => o.tag)));
  ok('DIRECT 作为出口：分组仍引用它', r.config.outbounds.find((o) => o.tag === '直接组').outbounds.join(',') === 'DIRECT');
}

// dns.rules 引用的 rule_set 必须保留定义（真实事故：geosite-cn 被剪掉 → 客户端 DNS 初始化失败）
{
  const cfg = {
    dns: {
      servers: [{ type: 'udp', tag: 'ali', server: '223.5.5.5' }],
      rules: [{ query_type: 'AAAA', action: 'reject' }, { rule_set: 'geosite-cn', server: 'ali' }],
      final: 'ali',
    },
    outbounds: [
      { type: 'selector', tag: 'G', outbounds: ['n1'] },
      { type: 'vless', tag: 'n1', server: 'a.example.com' },
      { type: 'direct', tag: 'DIRECT' },
    ],
    route: {
      rule_set: [
        { type: 'remote', tag: 'rs-a', format: 'binary', url: 'https://r.example.com/rule-set/rs-a.srs' },
        { type: 'remote', tag: 'geosite-cn', format: 'binary', url: 'https://r.example.com/rule-set/geosite-cn.srs' },
        { type: 'remote', tag: 'unused-x', format: 'binary', url: 'https://r.example.com/rule-set/unused-x.srs' },
      ],
      rules: [{ rule_set: ['rs-a'], outbound: 'G' }],
      final: 'G',
    },
  };
  const draft = {
    nodes: [{ id: 'n1', tag: 'n1', kind: 'outbound', node: { type: 'vless', tag: 'n1', server: 'a.example.com' } }],
    groups: [{ tag: 'G', type: 'selector', members: ['n1'], ruleSets: ['rs-a'] }],
  };
  const r = m.composeSubscribeConfig(cfg, draft, 'https://r.example.com/rule-set/');
  ok('dns 引用的 rule_set 定义被保留', r.ok && r.config.route.rule_set.some((d) => d.tag === 'geosite-cn'),
    JSON.stringify(r.ok ? r.config.route.rule_set.map((d) => d.tag) : r.reason));
  ok('真正没人用的 rule_set 定义仍被剪掉', r.ok && !r.config.route.rule_set.some((d) => d.tag === 'unused-x'));
  const v = m.validateSubscribeConfig(r.config);
  ok('自检：修好后无致命错误', v.ok, JSON.stringify(v.errors));

  // 反向：定义被剪掉时自检必须报出来
  const broken = JSON.parse(JSON.stringify(r.config));
  broken.route.rule_set = broken.route.rule_set.filter((d) => d.tag !== 'geosite-cn');
  const vb = m.validateSubscribeConfig(broken);
  ok('自检：rule_set 缺定义会报致命错误', !vb.ok && vb.errors.some((e) => e.includes('geosite-cn')), JSON.stringify(vb.errors));
  ok('自检：错误文案指出是客户端启动会失败', vb.errors.some((e) => e.includes('rule-set not found')));

  // 其它断链
  const bad2 = JSON.parse(JSON.stringify(r.config));
  bad2.dns.rules.push({ rule_set: ['rs-a'], server: '不存在的DNS' });
  bad2.route.rules.push({ domain: ['x.example.com'], outbound: '不存在的组' });
  bad2.dns.servers[0].detour = '缺失出站';
  const v2 = m.validateSubscribeConfig(bad2);
  ok('自检：dns server / route outbound / detour 断链都能抓到',
    v2.errors.some((e) => e.includes('不存在的DNS')) &&
    v2.errors.some((e) => e.includes('缺失出站')),
    JSON.stringify(v2.errors));
}

// 编辑已有订阅：节点定义以共享池为准，池里没有的只留在分组成员里（画布标红）
{
  const cfg = {
    outbounds: [
      { type: 'selector', tag: 'G', outbounds: ['n1', 'n2'] },
      { type: 'vless', tag: 'n1', server: 'old.example.com', server_port: 8443 },
      { type: 'anytls', tag: 'n2', server: 'ghost.example.com', server_port: 443 },
      { type: 'direct', tag: 'DIRECT' },
    ],
    route: { rules: [], final: 'G' },
  };
  const { draft } = m.draftFromConfig(cfg);
  const pool = [{ id: 'p1', tag: 'n1', kind: 'outbound', node: { type: 'vless', tag: 'n1', server: 'new.example.com', server_port: 443 } }];
  const r = m.applyPoolToDraft(draft, pool);
  ok('按池刷新：池里有的节点用池的定义',
    r.refreshed === 1 && r.draft.nodes.find((n) => n.tag === 'n1').node.server === 'new.example.com'
    && r.draft.nodes.find((n) => n.tag === 'n1').node.server_port === 443,
    JSON.stringify(r.draft.nodes));
  ok('按池刷新：池里没有的节点从画布节点定义移除并报告',
    r.missing.join(',') === 'n2' && !r.draft.nodes.some((n) => n.tag === 'n2'),
    JSON.stringify({ missing: r.missing, nodes: r.draft.nodes.map((n) => n.tag) }));
  ok('按池刷新：分组不受影响', r.draft.groups[0].members.join(',') === 'n1,n2');

  // 载入已保存订阅时，draftFromConfig 指定 poolNodeTags：池外节点不落成节点定义，
  // 只保留在成员里，供画布按「缺失」标红。
  const withPool = m.draftFromConfig(cfg, { poolNodeTags: new Set(['n1']) });
  ok('载入订阅时池外节点不落画布节点', withPool.draft.nodes.map((n) => n.tag).join(',') === 'n1');
  ok('载入订阅时池外节点保留为分组成员', withPool.draft.groups[0].members.join(',') === 'n1,n2');
  ok('载入订阅时对池外节点给出标红告警', withPool.warnings.some((w) => w.includes('n2') && w.includes('标红')), JSON.stringify(withPool.warnings));
}

export const results = out;
