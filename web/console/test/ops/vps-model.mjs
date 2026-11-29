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

// 6) 版本比较与通道/升级判定
{
  ok('数值版本 1.10.0 > 1.9.0', m.compareSemver('1.10.0', '1.9.0') > 0);
  ok('正式版 > rc > beta > alpha',
    m.compareSemver('1.15.0', '1.15.0-rc.1') > 0 &&
    m.compareSemver('1.15.0-rc.1', '1.15.0-beta.2') > 0 &&
    m.compareSemver('1.15.0-beta.2', '1.15.0-alpha.15') > 0);
  ok('alpha.15 > alpha.9（数值序）', m.compareSemver('1.15.0-alpha.15', '1.15.0-alpha.9') > 0);

  const rels = [
    { version: '1.15.0-alpha.13', prerelease: true },
    { version: '1.15.0-alpha.15', prerelease: true },
    { version: '1.14.9', prerelease: false },
    { version: '1.14.10', prerelease: false },
  ];
  ok('prerelease 通道选最高', m.latestForChannel(rels, 'prerelease') === '1.15.0-alpha.15');
  ok('stable 通道过滤预发布', m.latestForChannel(rels, 'stable') === '1.14.10');

  ok('可升级：alpha.13 -> alpha.15', m.hasNewerVersion('1.15.0-alpha.13', '1.15.0-alpha.15'));
  ok('同版本不触发升级', !m.hasNewerVersion('1.15.0-alpha.15', '1.15.0-alpha.15'));
  ok('不自动降级：alpha.15 vs 1.14.10', !m.hasNewerVersion('1.15.0-alpha.15', '1.14.10'));
  ok('空或非法版本号不触发', !m.hasNewerVersion('', '1.15.0-alpha.15') && !m.hasNewerVersion('1.15.0-custom', '1.15.0-alpha.15'));
}

// 7) libc 变体、状态文案、布局回落与版本下拉选项分组
{
  ok('musl 推荐 musl', m.recommendedVariantForLibc('musl') === 'musl');
  ok('glibc 推荐默认包', m.recommendedVariantForLibc('glibc') === '');
  ok('状态映射 rolled_back', m.formatUpdateStatus('rolled_back').kind === 'warn' && m.formatUpdateStatus('rolled_back').label.includes('回滚'));
  ok('状态映射 failed', m.formatUpdateStatus('failed').kind === 'bad');

  const dflt = m.effectiveLayout({});
  ok('默认布局标准路径', !dflt.isCustom && dflt.binPath === m.DEFAULT_VPS_BIN && dflt.serviceName === m.DEFAULT_VPS_SERVICE);
  const cust = m.effectiveLayout({ binPath: '/usr/bin/sing-box', serviceName: 'sing-box.service' });
  ok('自定义布局剥离 .service 并标记 custom', cust.isCustom && cust.serviceName === 'sing-box' && cust.binPath === '/usr/bin/sing-box');

  const opts = m.buildVersionOptions(
    [
      { version: '1.15.0-alpha.13', arch: 'amd64', variant: '' },
      { version: '1.15.0-alpha.15', arch: 'amd64', variant: 'glibc' },
      { version: '1.15.0-alpha.14', arch: 'amd64', variant: 'musl' },
      { version: '1.15.0-alpha.12', arch: 'arm64', variant: '' },
    ],
    [
      { version: '1.15.0-alpha.15', prerelease: true, note: 'alpha' },
      { version: '1.15.0-alpha.14', prerelease: true, note: 'alpha' },
      { version: '1.14.10', prerelease: false, note: 'stable' },
    ],
    'x86_64',
    'glibc',
  );
  ok('cached 按架构/libc 过滤且倒序', opts.cached.length === 2 && opts.cached[0] === '1.15.0-alpha.15' && opts.cached[1] === '1.15.0-alpha.13', JSON.stringify(opts.cached));
  ok('downloadable 排除已缓存', opts.downloadable.length === 2 && opts.downloadable[0].version === '1.15.0-alpha.14' && opts.downloadable[1].version === '1.14.10', JSON.stringify(opts.downloadable));
}

// 8) 实时进度与状态表达纯函数
{
  ok('状态 running -> kind=run', m.formatUpdateStatus('running').kind === 'run' && m.formatUpdateStatus('running').label === '更新中');
  ok('空状态但 hasChecked -> 已探测', m.formatUpdateStatus('', true).label === '已探测' && m.formatUpdateStatus('', false).label === '未检查');

  ok('formatBytes 覆盖 B/KB/MB/GB',
    m.formatBytes(-5) === '0 B' &&
    m.formatBytes(512) === '512 B' &&
    m.formatBytes(2048) === '2 KB' &&
    m.formatBytes(10 * 1024 * 1024) === '10.0 MB' &&
    m.formatBytes(2 * 1024 * 1024 * 1024) === '2.00 GB');

  const trKnown = m.formatTransfer({ kind: 'upload', done: 40 * 1024 * 1024, total: 80 * 1024 * 1024, pct: 50, bps: 2 * 1024 * 1024 });
  ok('已知总字节 formatTransfer 含百分比与速率', trKnown === '40.0 MB / 80.0 MB (50%) · 2.0 MB/s', trKnown);

  const trUnk = m.formatTransfer({ kind: 'download', done: 12 * 1024 * 1024, total: -1, pct: -1, bps: 1.5 * 1024 * 1024 });
  ok('未知总字节 formatTransfer 无 NaN', trUnk === '12.0 MB · 1.5 MB/s', trUnk);

  const opt = m.buildOptimisticProgress('g.onino.xyz', 'g', 'upgrade', '1.15.0-alpha.13', '1.15.0-alpha.15');
  ok('乐观升级进度初始化 5 步', opt.status === 'running' && opt.steps.length === 5 && opt.steps[0].state === 'active', JSON.stringify(opt));
  ok('probe 阶段徽标', m.progressBadgeText(opt) === '探测中…', m.progressBadgeText(opt));

  const uploading = { ...opt, stage: 'upload', percent: 48, transfer: { kind: 'upload', done: 40, total: 80, pct: 50, bps: 10 } };
  ok('上传阶段徽标含传输百分比', m.progressBadgeText(uploading) === '上传中 50%', m.progressBadgeText(uploading));

  const dlUnk = { ...opt, stage: 'package', transfer: { kind: 'download', done: 100, total: -1, pct: -1, bps: 10 } };
  ok('未知总长下载徽标不现负百分比', m.progressBadgeText(dlUnk) === '下载中…', m.progressBadgeText(dlUnk));

  const sum = m.summarizeStepTimings([
    { key: 'probe', label: '探测', state: 'done', secs: 1.2 },
    { key: 'package', label: '准备', state: 'done', secs: 0.4 },
    { key: 'upload', label: '上传', state: 'done', secs: 41.3 },
    { key: 'apply', label: '重启', state: 'skipped' },
    { key: 'verify', label: '确认', state: 'failed' },
  ]);
  ok('summarizeStepTimings 汇总各步耗时与结果', sum === '探测 1.2s · 准备 0.4s · 上传 41.3s · 重启 跳过 · 确认 失败', sum);

  ok('hostManageState deployed -> 已部署', m.hostManageState({ state: 'deployed' }).kind === 'ok');
  ok('hostManageState sshVerified=false -> 未验证(warn)', m.hostManageState({ state: 'new', sshVerified: false }).label === '未验证' && m.hostManageState({ state: 'new', sshVerified: false }).kind === 'warn');
  ok('hostManageState failed -> 部署失败', m.hostManageState({ state: 'failed' }).kind === 'bad');
  ok('hostManageState new + installedVersion -> 已部署', m.hostManageState({ state: 'new', sshVerified: true, installedVersion: '1.15.0-alpha.15' }).label === '已部署' && m.hostManageState({ state: 'new', sshVerified: true, installedVersion: '1.15.0-alpha.15' }).kind === 'ok');
  ok('hostManageState new + 无版本 -> 未部署', m.hostManageState({ state: 'new' }).kind === 'dim');

  const reqRes = m.buildVpsReqFromPoolNode({
    tag: 'sg-node',
    node: { type: 'hysteria2', tag: 'sg-node', server: 'sg.example.com', server_port: 8443, password: 'pw', tls: { enabled: true, server_name: 'sni.example.com' } },
  });
  ok('共享节点转 VPS 请求提取字段并设 allowNoPassword',
    reqRes.ok && reqRes.host === 'sg.example.com' && reqRes.req?.listenPort === 8443 && reqRes.req?.sni === 'sni.example.com' && reqRes.req?.allowNoPassword === true,
    JSON.stringify(reqRes));
  ok('缺少 server 时拒绝加入远程 VPS', !m.buildVpsReqFromPoolNode({ tag: 'bad', node: { type: 'vless', server: '' } }).ok);

  const syncedClient = m.applyVpsParamsToClientNode({
    type: 'masque-client', tag: 'a', server: 'old.example.com', server_port: 443, tls: { enabled: true, server_name: 'old.example.com', insecure: true },
  }, { listenPort: 9443, sni: 'new.example.com' });
  ok('VPS 参数同步回 client JSON',
    syncedClient.server_port === 9443 && syncedClient.server === 'new.example.com' && syncedClient.tls.server_name === 'new.example.com',
    JSON.stringify(syncedClient));
}

export const results = out;
