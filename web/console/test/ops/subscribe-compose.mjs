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

export const results = out;
