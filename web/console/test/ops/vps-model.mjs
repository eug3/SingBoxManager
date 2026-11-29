// 远程 VPS 部署结果 → 共享节点池 的纯逻辑回归
const m = await import('../../.test-build/vps-model.mjs');
const out = []; const ok = (n, c, x = '') => out.push([n, !!c, x]);

// 1) tag 去冲突：空池原样、冲突加 -2、再冲突 -3
{
  ok('空池原样', m.resolvePoolTag('vps-a', []) === 'vps-a', m.resolvePoolTag('vps-a', []));
  ok('冲突加 -2', m.resolvePoolTag('vps-a', ['vps-a']) === 'vps-a-2', m.resolvePoolTag('vps-a', ['vps-a']));
  ok('再冲突 -3', m.resolvePoolTag('vps-a', ['vps-a', 'vps-a-2']) === 'vps-a-3');
  ok('不相关不干扰', m.resolvePoolTag('vps-a', ['other']) === 'vps-a');
  ok('空描述回落 vps', m.resolvePoolTag('', []) === 'vps', m.resolvePoolTag('', []));
  ok('忽略空白条目', m.resolvePoolTag('x', ['  ', '']) === 'x');
}

// 2) 正常节点：合法 masque-client → 保留全部字段
{
  const node = {
    type: 'masque-client', tag: 'vps-a', server: 'a.example.com', server_port: 443,
    username: 'masque', password: 'pw', version: 3,
    tls: { enabled: true, server_name: 'a.example.com', insecure: true }, mtu: 1280,
  };
  const r = m.buildPoolNode('1.2.3.4', node, []);
  ok('合法节点 ok', r.ok && r.tag === 'vps-a' && !r.renamed, JSON.stringify(r));
  ok('字段完整保留', r.node.password === 'pw' && r.node.tls.insecure === true && r.node.mtu === 1280, JSON.stringify(r.node));
  const src = { ...node };
  r.node.mtu = 900; // 改返回对象不应影响入参
  ok('不修改入参（深拷贝）', src.mtu === 1280, String(src.mtu));
}

// 3) 冲突时改名
{
  const node = { type: 'masque-client', tag: 'dup', server: 's', server_port: 443, username: 'masque', password: 'p', version: 3, tls: {}, mtu: 1280 };
  const r = m.buildPoolNode('h', node, ['dup']);
  ok('冲突改名 dup-2', r.ok && r.tag === 'dup-2' && r.renamed === true, JSON.stringify(r));
  ok('改名后 node.tag 同步', r.node.tag === 'dup-2');
}

// 4) 各种非法输入
{
  const good = { type: 'masque-client', tag: 't', server: 's', server_port: 443, username: 'masque', password: 'p', version: 3, tls: {}, mtu: 1280 };
  const cases = [
    ['缺 host', '', good, '缺少 VPS 主机名'],
    ['无节点', 'h', null, '部署结果里没有节点'],
    ['非 masque-client', 'h', { ...good, type: 'shadowsocks' }, 'masque-client'],
    ['缺 server', 'h', { ...good, server: '' }, 'server'],
    ['缺 tag', 'h', { ...good, tag: '' }, 'tag'],
  ];
  for (const [name, host, node, want] of cases) {
    const r = m.buildPoolNode(host, node, []);
    ok('拒绝：' + name, !r.ok && String(r.reason).includes(want), JSON.stringify(r));
  }
}

// 5) 探测结果回填表单（老部署：端口/地址池/SNI/证书）
{
  const form = { host: 'ali.onino.xyz', name: 'ali', user: 'root', password: '', port: 22,
    sni: '', listenPort: 443, addrPool: '172.20.0.1/24', certMode: 'self',
    certPath: '', keyPath: '', version: '' };
  const remote = { listenPort: 443, addrPool: '172.20.2.1/24', sni: 'ali.onino.xyz',
    certPath: '/root/.acme.sh/ali/fullchain.cer', keyPath: '/root/.acme.sh/ali/ali.key', hasPassword: true };
  const r = m.applyProbeToForm(form, remote);
  ok('回填地址池', r.form.addrPool === '172.20.2.1/24', r.form.addrPool);
  ok('回填 SNI', r.form.sni === 'ali.onino.xyz', r.form.sni);
  ok('证书切 existing 并回填路径', r.form.certMode === 'existing' && r.form.certPath === '/root/.acme.sh/ali/fullchain.cer' && r.form.keyPath === '/root/.acme.sh/ali/ali.key');
  ok('applied 列出 3 项（端口未变不算）', r.applied.length === 3, JSON.stringify(r.applied));
  ok('不改入参（纯函数）', form.addrPool === '172.20.0.1/24' && form.sni === '', JSON.stringify(form));
  // 无 remote（新装）→ 原样返回
  const r2 = m.applyProbeToForm(form, null);
  ok('无 remote 原样返回', r2.form === form && r2.applied.length === 0);
  // remote 端口与表单不同 → 也回填并计数
  const r3 = m.applyProbeToForm({ ...form, listenPort: 9443 }, remote);
  ok('端口不同则回填', r3.form.listenPort === 443 && r3.applied.some((x) => x.includes('443')), JSON.stringify(r3.applied));
  // 只给 certPath 没给 keyPath → 不切 existing
  const r4 = m.applyProbeToForm(form, { certPath: '/c.pem' });
  ok('缺 keyPath 不切证书模式', r4.form.certMode === 'self' && r4.form.certPath === '');
}

export const results = out;
