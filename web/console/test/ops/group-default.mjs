// 「设置为默认」纯函数回归（流向页节点弹层的新动作）
const m = await import('../../.test-build/group-default.mjs');
const out = [];
const ok = (n, c, x = '') => out.push([n, !!c, x]);

const cfg = {
  log: { level: 'info' },
  inbounds: [{ type: 'tun', tag: 'tun-in' }],
  outbounds: [
    { type: 'selector', tag: '🚀 节点选择', outbounds: ['ali.vmess', 'g.t'], default: 'ali.vmess' },
    { type: 'urltest', tag: '♻ 自动选择', outbounds: ['ali.vmess', 'g.t'], interval: '3m' },
    { type: 'masque-client', tag: 'ali.vmess', server: 'ali.onino.xyz', server_port: 443 },
    { type: 'masque-client', tag: 'g.t', server: 'g.onino.xyz', server_port: 443 },
    { type: 'direct', tag: 'DIRECT' },
  ],
  route: { rules: [{ action: 'sniff' }], final: '🚀 节点选择' },
};
const text = JSON.stringify(cfg, null, 2) + '\n';

// 1) 正常切换
{
  const p = m.setGroupDefault(text, '🚀 节点选择', 'g.t');
  ok('selector 组：changed=true', p.changed === true && p.error === '', p.error);
  const after = JSON.parse(p.config);
  ok('default 已改为目标成员', after.outbounds[0].default === 'g.t', after.outbounds[0].default);
  ok('其余字段原样保留（log/inbounds/route）',
    after.log.level === 'info' && after.inbounds.length === 1 && after.route.final === '🚀 节点选择');
  ok('出站顺序不变（0=selector,1=urltest,2=成员…）',
    after.outbounds[0].tag === '🚀 节点选择' && after.outbounds[1].tag === '♻ 自动选择' && after.outbounds[2].tag === 'ali.vmess');
  ok('键顺序不变（type 在 tag 前）',
    Object.keys(after.outbounds[0])[0] === 'type' && Object.keys(after.outbounds[0])[1] === 'tag',
    JSON.stringify(Object.keys(after.outbounds[0])));
  ok('输出是 2 空格缩进且以换行结尾', p.config.includes('\n  "outbounds"') && p.config.endsWith('\n'));
}

// 2) 幂等：已经是默认
{
  const p = m.setGroupDefault(text, '🚀 节点选择', 'ali.vmess');
  ok('已是默认：changed=false 且无错误', p.changed === false && p.error === '');
  ok('已是默认：配置原样返回', p.config === text);
}

// 3) 各种拒绝
{
  const urltest = m.setGroupDefault(text, '♻ 自动选择', 'g.t');
  ok('URLTest 组被拒', urltest.changed === false && urltest.error.includes('URLTest'), urltest.error);

  const noGroup = m.setGroupDefault(text, '不存在的组', 'g.t');
  ok('分组不存在被拒', noGroup.error.includes('找不到分组'), noGroup.error);

  const notMember = m.setGroupDefault(text, '🚀 节点选择', 'DIRECT');
  ok('成员不在组里被拒', notMember.error.includes('不在分组'), notMember.error);

  const badJson = m.setGroupDefault('{ 坏 json', '🚀 节点选择', 'g.t');
  ok('坏 JSON 被拒', badJson.error.includes('不是合法 JSON') && badJson.config === '{ 坏 json');

  const noOuts = m.setGroupDefault(JSON.stringify({ log: {} }), 'x', 'y');
  ok('没有 outbounds 被拒', noOuts.error.includes('outbounds'), noOuts.error);

  const emptyGroup = m.setGroupDefault(text, '', 'g.t');
  ok('空分组名被拒', emptyGroup.error.includes('没有所属分组'), emptyGroup.error);

  const emptyMember = m.setGroupDefault(text, '🚀 节点选择', '');
  ok('空成员名被拒', emptyMember.error.includes('成员名为空'), emptyMember.error);

  ok('拒绝时都不改原配置', [urltest, noGroup, notMember, emptyGroup, emptyMember].every((p) => p.config === text));
}

// 4) 没有 default 字段的分组也能加上
{
  const noDefault = {
    outbounds: [
      { type: 'selector', tag: 'G', outbounds: ['a', 'b'] },
      { type: 'direct', tag: 'a' },
      { type: 'direct', tag: 'b' },
    ],
  };
  const p = m.setGroupDefault(JSON.stringify(noDefault, null, 2) + '\n', 'G', 'b');
  ok('原本没有 default 也能写入', p.changed === true && JSON.parse(p.config).outbounds[0].default === 'b');
}

// 5) 大小写/空白：分组与成员名做 trim
{
  const p = m.setGroupDefault(text, ' 🚀 节点选择 ', ' g.t ');
  ok('首尾空白被 trim 后仍能匹配', p.changed === true && JSON.parse(p.config).outbounds[0].default === 'g.t', p.error);
}

export const results = out;
export default out;
