// rule_set 定义维护（补齐缺失定义 / 识别与清理失效定义 / 改名同步）—— 2026-11-30
// 背景：规则桶改名后 url = 规则路径 + tag + .srs 会 404；sing-box 启动时预下载所有定义 → 路由重启失败。
const m = await import('../../.test-build/config-ops.mjs');
const out = [];
const ok = (n, c, x = '') => out.push([n, !!c, x]);

const PREFIX = 'https://r.example.com/rule-set/';
const doc = () => m.parseConfig(JSON.stringify({
  outbounds: [{ type: 'direct', tag: 'DIRECT' }],
  route: {
    final: 'DIRECT',
    rule_set: [
      { type: 'remote', tag: 'rs-a', format: 'binary', url: PREFIX + 'rs-a.srs', update_interval: '1m' },
      { type: 'remote', tag: 'rs-gone', format: 'binary', url: PREFIX + 'rs-gone.srs', update_interval: '1m' },
      { type: 'remote', tag: 'rs-unused-gone', format: 'binary', url: PREFIX + 'rs-unused-gone.srs', update_interval: '1m' },
      { type: 'local', tag: 'cn_ip', path: '/etc/sing-box/rule-set/cn.srs', format: 'binary' },
    ],
    rules: [
      { rule_set: ['rs-a', 'rs-gone'], outbound: 'DIRECT' },
      { rule_set: ['rs-a'], outbound: 'DIRECT' },
      { domain: ['x.com'], outbound: 'DIRECT' },
    ],
  },
}));

ok('推断规则路径前缀', m.inferRuleSetPrefix(doc()) === PREFIX, m.inferRuleSetPrefix(doc()));
ok('ruleSetUrlBucket 去掉扩展名与查询串', m.ruleSetUrlBucket({ url: PREFIX + 'rs-x.srs?t=1' }) === 'rs-x');
ok('ruleSetUrlBucket 对本地路径返回空串', m.ruleSetUrlBucket({ path: '/etc/sing-box/rule-set/cn.srs' }) === '');

// 补齐缺失定义
{
  const d = doc();
  const r = m.ensureRuleSetDefs(d, ['rs-a', 'rs-new1', 'rs-new2']);
  const defs = m.ruleSetDefs(d);
  const added = defs.filter((x) => ['rs-new1', 'rs-new2'].includes(x.tag));
  ok('只补缺失的定义', r.ok && JSON.stringify(r.added.sort()) === '["rs-new1","rs-new2"]', JSON.stringify(r));
  ok('新定义 url = 前缀 + tag + .srs', added.every((x) => x.url === PREFIX + x.tag + '.srs'), JSON.stringify(added));
  ok('新定义带 format/update_interval',
    added.every((x) => x.raw['format'] === 'binary' && x.raw['update_interval'] === '1m'), JSON.stringify(added));
  ok('已有定义不重复', defs.filter((x) => x.tag === 'rs-a').length === 1);

  // 幂等：再跑一次不再新增
  const r2 = m.ensureRuleSetDefs(d, ['rs-a', 'rs-new1', 'rs-new2']);
  ok('补齐幂等', r2.ok && r2.added.length === 0);
}

// 无法推断前缀 → 明确失败而不是瞎补
{
  const d = m.parseConfig(JSON.stringify({ outbounds: [{ type: 'direct', tag: 'DIRECT' }], route: { rules: [], final: 'DIRECT' } }));
  const r = m.ensureRuleSetDefs(d, ['rs-x']);
  ok('无远程前缀时拒绝自动补定义', !r.ok && !!r.reason, JSON.stringify(r));
}

// 失效定义识别：NAS 上只剩 rs-a
{
  const d = doc();
  const known = new Set(['rs-a']);
  const stale = m.staleRuleSetDefs(d, known).map((s) => s.tag).sort();
  ok('识别失效定义（忽略本地路径）', JSON.stringify(stale) === '["rs-gone","rs-unused-gone"]', JSON.stringify(stale));
  const refs = new Set(m.referencedRuleSetTags(d));
  ok('失效定义里被引用的 / 未引用的能分开',
    refs.has('rs-gone') && !refs.has('rs-unused-gone'), JSON.stringify([...refs]));
  const removed = m.pruneRuleSetDefs(d, ['rs-unused-gone']);
  ok('清理未引用的失效定义', removed === 1 && !m.ruleSetDefs(d).some((x) => x.tag === 'rs-unused-gone'));
}

// 改名同步：定义 tag/url + 规则引用一起改
{
  const d = doc();
  const r = m.retagRuleSetDefs(d, 'rs-gone', 'rs-new');
  const def = m.ruleSetDefs(d).find((x) => x.tag === 'rs-new');
  const rules = d.root['route'].rules;
  ok('改名：定义与 url 一起改', r.defs === 1 && def?.url === PREFIX + 'rs-new.srs', JSON.stringify(r) + JSON.stringify(def));
  ok('改名：规则引用一起改', r.refs === 1 && JSON.stringify(rules[0].rule_set) === '["rs-a","rs-new"]', JSON.stringify(rules[0]));
  const c = m.countRuleSetRefs(d, 'rs-new');
  ok('countRuleSetRefs 统计定义/引用', c.defs === 1 && c.refs === 1, JSON.stringify(c));
  ok('改名对不存在的 tag 无副作用', JSON.stringify(m.retagRuleSetDefs(d, 'nope', 'x')) === '{"defs":0,"refs":0}');
}

// 「忽略失效引用」：把失效 tag 从规则里摘掉；摘完只剩 outbound 的空规则直接删
{
  const d = m.parseConfig(JSON.stringify({
    outbounds: [{ type: 'direct', tag: 'DIRECT' }],
    route: {
      final: 'DIRECT',
      rule_set: [
        { type: 'remote', tag: 'rs-gone', format: 'binary', url: PREFIX + 'rs-gone.srs', update_interval: '1m' },
      ],
      rules: [
        { rule_set: ['rs-gone'], outbound: 'DIRECT' },
        { rule_set: ['rs-gone'], port: [80], outbound: 'DIRECT' },
        { domain: ['keep.com'], outbound: 'DIRECT' },
      ],
    },
  }));
  const r = m.dropBrokenRuleSetRefs(d, ['rs-gone']);
  const rules = d.root['route'].rules;
  ok('摘引用：空规则删除、带条件规则保留', r.rulesRemoved === 1 && r.rulesTouched === 1, JSON.stringify(r));
  ok('摘引用后规则里不再出现失效 tag', JSON.stringify(rules).indexOf('rs-gone') < 0, JSON.stringify(rules));
  ok('摘引用不碰无关规则', rules.some((x) => JSON.stringify(x).includes('keep.com')));
  ok('摘引用对空清单无副作用', JSON.stringify(m.dropBrokenRuleSetRefs(d, [])) === '{"rulesTouched":0,"rulesRemoved":0}');
}

export const results = out;