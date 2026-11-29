const m = await import('../../.test-build/backends-model.mjs');
const out = []; const ok = (n, c, x = '') => out.push([n, !!c, x]);

// 1) normalizeBackendApi
{
  ok('去掉首尾空白与尾部斜杠',
    m.normalizeBackendApi('  http://192.168.31.32:9090///  ') === 'http://192.168.31.32:9090',
    m.normalizeBackendApi('  http://192.168.31.32:9090///  '));
}

// 2) mergeRemoteBackends：采纳远端改名 + 保留本地 key（含尾部斜杠归一化匹配）+ 保留草稿
{
  const local = [
    { name: '甲 · 主干', api: 'http://192.168.31.32:9090/', key: 'sec-1' },
    { name: '乙 · 侧翼', api: 'http://172.16.8.1:9090', key: 'sec-2' },
    { name: '新后端', api: '', key: '', draft: true },
  ];
  const remote = [
    { name: '家里主路由', api: 'http://192.168.31.32:9090' },
    { name: '家里主路由-重复', api: 'http://192.168.31.32:9090/' },
    { name: '   ', api: 'https://edge.example.com:9443/' },
    { name: '非法协议', api: 'ftp://1.2.3.4' },
  ];
  const merged = m.mergeRemoteBackends(local, remote);
  ok('合并去重后为 2 条远端 + 1 条草稿', merged.length === 3, JSON.stringify(merged));
  ok('采纳远端改名并保留本地 key', merged[0].name === '家里主路由' && merged[0].key === 'sec-1', JSON.stringify(merged[0]));
  ok('空名称回落默认名', merged[1].name === '后端2' && merged[1].api === 'https://edge.example.com:9443', JSON.stringify(merged[1]));
  ok('未保存草稿不被覆盖', merged[2].draft === true && merged[2].name === '新后端', JSON.stringify(merged[2]));
}

// 3) mergeRemoteBackends：远端允许为空（保留本地草稿）
{
  const merged = m.mergeRemoteBackends([{ name: '新后端', api: '', key: '', draft: true }], []);
  ok('远端为空时只保留草稿', merged.length === 1 && merged[0].draft === true);
}

// 4) toRemoteBackends：剥离 key、过滤 draft 与非法地址
{
  const remote = m.toRemoteBackends([
    { name: '主干(改)', api: 'http://192.168.31.32:9090/', key: 'top-secret' },
    { name: '草稿', api: 'http://10.0.0.1:9090', key: 'k', draft: true },
    { name: '坏地址', api: 'not-a-url', key: 'k' },
  ]);
  ok('只导出非草稿合法项且不含 key',
    remote.length === 1 && remote[0].name === '主干(改)' && remote[0].api === 'http://192.168.31.32:9090' && !('key' in remote[0]),
    JSON.stringify(remote));
}

export const results = out;
