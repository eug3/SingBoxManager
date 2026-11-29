// ① 列终端设备自动识别 + 手动覆盖 + SVG 布局投影纯逻辑回归
const m = await import('../../.test-build/flow-model.mjs');
const out = []; const ok = (n, c, x = '') => out.push([n, !!c, x]);

// 1) 主机名自动识别：手机 / 平板 / 路由器 / 防误判笔记本或台式机 / 默认电脑
{
  const routerHosts = new Set(['192.168.31.32', '172.16.8.1']);
  const cases = [
    ['iPhone 识别为 phone', { name: 'iPhone-15-Pro', ips: ['192.168.31.50'] }, 'phone'],
    ['Xiaomi 手机识别为 phone', { name: 'Xiaomi-14-Ultra', ips: ['192.168.31.51'] }, 'phone'],
    ['Galaxy S24 识别为 phone', { name: 'SM-S9280', ips: ['192.168.31.52'] }, 'phone'],
    ['iPad 识别为 tablet', { name: 'iPad-Pro', ips: ['192.168.31.60'] }, 'tablet'],
    ['MatePad 识别为 tablet（不被 huawei/mate 误抢）', { name: 'HUAWEI-MatePad-11', ips: ['192.168.31.61'] }, 'tablet'],
    ['Xiaomi Pad 识别为 tablet', { name: 'Xiaomi-Pad-6', ips: ['192.168.31.62'] }, 'tablet'],
    ['Galaxy Tab SM-X710 识别为 tablet', { name: 'SM-X710', ips: ['192.168.31.63'] }, 'tablet'],
    ['OpenWrt 识别为 router', { name: 'OpenWrt-Main', ips: ['192.168.31.2'] }, 'router'],
    ['GL-MT6000 识别为 router', { name: 'GL-MT6000', ips: ['172.16.8.2'] }, 'router'],
    ['ThinkPad 不误判为 tablet，保持 pc', { name: 'ThinkPad-X1', ips: ['192.168.31.70'] }, 'pc'],
    ['IdeaPad 不误判为 tablet，保持 pc', { name: 'IdeaPad-5-Pro', ips: ['192.168.31.71'] }, 'pc'],
    ['MacBook 不误判，保持 pc', { name: 'MacBook-Pro', ips: ['192.168.31.72'] }, 'pc'],
    ['已纳管路由器 IP（无主机名）识别为 router', { name: '', ips: ['192.168.31.32'], routerHosts }, 'router'],
    ['常见网关 .1 IP（无主机名）识别为 router', { name: '', ips: ['192.168.31.1'] }, 'router'],
    ['未知设备默认电脑 pc', { name: 'LivingRoom-Box', ips: ['192.168.31.88'] }, 'pc'],
    ['空主机名普通 IP 默认电脑 pc', { name: '', ips: ['192.168.31.99'] }, 'pc'],
  ];
  for (const [label, info, want] of cases) {
    const r = m.inferClientDeviceType(info);
    ok(label, r.type === want, JSON.stringify(r));
  }
}

// 2) 手动覆盖优先级（MAC 优先 > IP > 自动识别）
{
  const overrides = {
    'aa:bb:cc:11:22:33': 'tablet',
    '192.168.31.99': 'phone',
  };
  const r1 = m.resolveClientDeviceType(
    { name: 'Desktop-Main', mac: 'AA:BB:CC:11:22:33', ips: ['192.168.31.10'] },
    overrides,
  );
  ok('MAC 手动覆盖压过电脑主机名', r1.manual === true && r1.type === 'tablet' && r1.inferred.type === 'pc', JSON.stringify(r1));

  const r2 = m.resolveClientDeviceType(
    { name: '', ips: ['192.168.31.99'] },
    overrides,
  );
  ok('IP 手动覆盖生效', r2.manual === true && r2.type === 'phone', JSON.stringify(r2));

  const r3 = m.resolveClientDeviceType(
    { name: 'Unknown-Host', mac: '00:11:22:33:44:55', ips: ['192.168.31.123'] },
    overrides,
  );
  ok('未覆盖设备按自动识别默认 pc', r3.manual === false && r3.type === 'pc', JSON.stringify(r3));
}

// 3) 端到端 buildFlow + buildLayout 输出正确 icon 与 tint
{
  const stat = { ...m.emptyStatic('192.168.31.32'), ok: true };
  const clients = new Map([
    ['192.168.31.10', { mac: 'aa:00:00:00:00:01', name: 'iPhone-15' }],
    ['192.168.31.11', { mac: 'aa:00:00:00:00:02', name: 'iPad-Air' }],
    ['192.168.31.12', { mac: 'aa:00:00:00:00:03', name: 'OpenWrt-Edge' }],
    ['192.168.31.13', { mac: 'aa:00:00:00:00:04', name: 'Desktop-Work' }],
  ]);
  const conns = [
    { id: 'c1', upload: 10, download: 20, start: '', chains: ['DIRECT'], metadata: { sourceIP: '192.168.31.10', host: 'a.com' } },
    { id: 'c2', upload: 10, download: 20, start: '', chains: ['DIRECT'], metadata: { sourceIP: '192.168.31.11', host: 'b.com' } },
    { id: 'c3', upload: 10, download: 20, start: '', chains: ['DIRECT'], metadata: { sourceIP: '192.168.31.12', host: 'c.com' } },
    { id: 'c4', upload: 10, download: 20, start: '', chains: ['DIRECT'], metadata: { sourceIP: '192.168.31.13', host: 'd.com' } },
    { id: 'c5', upload: 10, download: 20, start: '', chains: ['DIRECT'], metadata: { sourceIP: '192.168.31.99', host: 'e.com' } },
  ];
  // 额外把无名 192.168.31.99 手动改为 phone
  const flow = m.buildFlow(conns, stat, clients, undefined, undefined, undefined, {
    overrides: { '192.168.31.99': 'phone' },
    routerHosts: new Set(['192.168.31.32']),
  });
  const geom = m.buildLayout(flow, { w: 1080, h: 520 });
  const pcGeoms = new Map(geom.nodes.filter((n) => n.col === 'pc').map((n) => [n.deviceId, n]));
  ok('列头名称更新为 设备', geom.cols[0]?.title === '设备', geom.cols[0]?.title);
  ok('iPhone SVG 图标与着色类正确', pcGeoms.get('aa:00:00:00:00:01')?.icon === '#ico-phone' && pcGeoms.get('aa:00:00:00:00:01')?.tint === 'dev-phone');
  ok('iPad SVG 图标与着色类正确', pcGeoms.get('aa:00:00:00:00:02')?.icon === '#ico-tablet' && pcGeoms.get('aa:00:00:00:00:02')?.tint === 'dev-tablet');
  ok('OpenWrt SVG 图标与着色类正确', pcGeoms.get('aa:00:00:00:00:03')?.icon === '#ico-router' && pcGeoms.get('aa:00:00:00:00:03')?.tint === 'dev-router');
  ok('Desktop 默认电脑图标与 col-pc 着色', pcGeoms.get('aa:00:00:00:00:04')?.icon === '#ico-pc' && pcGeoms.get('aa:00:00:00:00:04')?.tint === 'col-pc');
  ok('按 IP 手动覆盖生效且可点击切换', pcGeoms.get('192.168.31.99')?.icon === '#ico-phone' && pcGeoms.get('192.168.31.99')?.deviceManual === true);
}

export const results = out;
