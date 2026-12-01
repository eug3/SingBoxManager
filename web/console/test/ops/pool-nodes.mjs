// localStorage 桩（service 在 load/save 里用）
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
// Angular 的 Injectable/signal 在 node 里可跑（signal 是纯函数式实现）
const { SharedPoolService } = await import('../../.test-build/shared-pool.mjs');
const m = await import('../../.test-build/config-ops.mjs');

const out = []; const ok = (n, c, x = '') => out.push([n, !!c, x]);

const cfg = () => m.parseConfig(JSON.stringify({
  outbounds: [
    { type: 'selector', tag: 'G1', outbounds: ['LAN-FD-SA'] },
    { type: 'shadowsocks', tag: 'LAN-FD-SA', server: '192.168.31.99', server_port: 17553, method: 'aes-128-gcm', password: 'p' },
    { type: 'direct', tag: 'DIRECT' },
  ],
  route: { final: 'G1', rules: [] },
}));

const svc = new SharedPoolService();
ok('初始为空', svc.nodes().length === 0);

// 1) 只能加节点，分组/内置拒绝
{
  const d = cfg();
  const ob = d.root.outbounds;
  ok('拒绝分组', svc.addNode({ api: 'a', name: '32' }, ob[0]).ok === false, JSON.stringify(svc.addNode({ api: 'a', name: '32' }, ob[0])));
  ok('拒绝 DIRECT', svc.addNode({ api: 'a', name: '32' }, ob[2]).ok === false);
  const r = svc.addNode({ api: 'a', name: '32' }, ob[1]);
  ok('节点加入成功', r.ok && svc.nodes().length === 1, JSON.stringify(r));
  ok('保留完整字段', JSON.stringify(svc.nodes()[0].node.password) === '"p"' && svc.nodes()[0].node.server_port === 17553);
}

// 2) 同来源同 tag 覆盖不重复
{
  const r = svc.addNode({ api: 'a', name: '32' }, { type: 'shadowsocks', tag: 'LAN-FD-SA', server: 'x', server_port: 1 });
  ok('同来源同 tag 覆盖（不重复）', r.dup === true && svc.nodes().length === 1, JSON.stringify(r));
  ok('内容已更新', svc.nodes()[0].node.server === 'x');
}

// 3) 不同来源同 tag 视为两条
{
  svc.addNode({ api: 'b', name: 'GL' }, { type: 'trojan', tag: 'LAN-FD-SA', server: 'y', server_port: 2 });
  ok('不同来源同 tag 并存', svc.nodes().length === 2, svc.nodes().length);
  ok('按来源分组', svc.bySource().length === 2, JSON.stringify(svc.bySource().map((g) => g.sourceName)));
}

// 4) 导入到文档：tag 冲突自动加来源前缀
{
  const d = cfg();
  const item = svc.nodes().find((n) => n.sourceName === 'GL');
  const tag = svc.importInto(d, item);
  const tags = d.root.outbounds.map((o) => o.tag);
  ok('冲突时加来源前缀', tag === 'GL-LAN-FD-SA' && tags.includes(tag), `tag=${tag}`);
  ok('节点确实写进 outbounds', tags.filter((t) => t === 'GL-LAN-FD-SA').length === 1);
  ok('字段完整带过去', d.root.outbounds.find((o) => o.tag === tag).server === 'y');
  ok('validateDoc 通过', m.validateDoc(d).length === 0, m.validateDoc(d).join('/'));
}

// 5) 不冲突时保留原 tag（目标配置里没有同名 tag）
{
  const fresh = m.parseConfig(JSON.stringify({ outbounds: [{ type: 'direct', tag: 'DIRECT' }], route: {} }));
  const item = svc.nodes().find((n) => n.tag === 'LAN-FD-SA' && n.sourceName === '32');
  const tag = svc.importInto(fresh, item);
  ok('不冲突保留原 tag', tag === 'LAN-FD-SA', `tag=${tag}`);
}

// 6) 导出/导入 JSON 往返
{
  const text = svc.exportJson();
  const svc2 = new SharedPoolService();
  const r = svc2.importJson(text);
  ok('导出可再导入', r.ok && svc2.nodes().length === svc.nodes().length, JSON.stringify(r));
  const bad = svc2.importJson('{"nodes": "x"}');
  ok('坏 JSON 报错不崩', bad.ok === false && !!bad.error, JSON.stringify(bad));
}

// 7) 持久化（同 KEY 再 new 能读回）
{
  const svc3 = new SharedPoolService();
  ok('localStorage 持久化', svc3.nodes().length === svc.nodes().length, `${svc3.nodes().length} vs ${svc.nodes().length}`);
}

// 8) 移除
{
  const id = svc.nodes()[0].id;
  svc.removeNode(id);
  ok('移除一条', svc.nodes().length === 1);
  svc.clear();
  ok('清空', svc.nodes().length === 0);
}

// 9) 扁平排序列表 & VPS <-> 共享节点双向关联与同步
{
  const s = new SharedPoolService();
  s.clear();
  const r1 = s.upsertVpsClient('1.2.3.4', {
    type: 'masque-client', tag: 'hk-edge', server: 'hk.example.com', server_port: 443, password: 'p1',
  }, 'endpoint');
  ok('VPS client 首次入池', r1.ok && !r1.updated && s.nodes().length === 1 && s.findByVpsHost('1.2.3.4')?.tag === 'hk-edge', JSON.stringify(r1));

  const r2 = s.upsertVpsClient('1.2.3.4', {
    type: 'masque-client', tag: 'hk-edge', server: 'hk.example.com', server_port: 8443, password: 'p2',
  }, 'endpoint');
  ok('同一 VPS 重复同步原地更新不重条', r2.ok && r2.updated === true && s.nodes().length === 1 && s.findByVpsHost('1.2.3.4')?.node?.server_port === 8443, JSON.stringify(r2));

  // 普通节点绑定到 VPS & 解绑
  s.addNode({ api: '', name: '' }, { type: 'vless', tag: 'alpha-node', server: '9.9.9.9', server_port: 443, uuid: 'u1' }, 'outbound');
  const alpha = s.nodes().find((n) => n.tag === 'alpha-node');
  ok('扁平列表按 tag 排序', s.nodesList().map((n) => n.tag).join(',') === 'alpha-node,hk-edge', JSON.stringify(s.nodesList().map((n) => n.tag)));
  const lk = s.linkNodeToVps(alpha.id, '9.9.9.9');
  ok('普通共享节点绑定 VPS', lk.ok && s.findByVpsHost('9.9.9.9')?.id === alpha.id);
  const jsonRound = s.exportJson();
  const s2 = new SharedPoolService();
  s2.clear();
  const imp = s2.importJson(jsonRound);
  ok('导出/导入保留 vpsHost', imp.ok && s2.findByVpsHost('9.9.9.9')?.tag === 'alpha-node' && s2.findByVpsHost('1.2.3.4')?.tag === 'hk-edge', JSON.stringify(imp));
  s2.unlinkVpsHost('9.9.9.9');
  ok('解绑 VPS 保留共享节点本身', !s2.findByVpsHost('9.9.9.9') && s2.nodes().some((n) => n.tag === 'alpha-node'));
}

// 10) 服务端持久化和一次性本地迁移、合并写入与失败重试
{
  // 10a) saved: false 且本地有历史 localStorage 数据 → 自动迁移推到服务端并清理本地存储
  store.clear();
  const seed = new SharedPoolService();
  seed.addNode({ api: 'a', name: '甲' }, { type: 'vless', tag: 'legacy-node', server: '1.1.1.1', server_port: 443 });
  seed.addRuleGroup('G-LEGACY', ['rs-tg']);
  ok('迁移前 localStorage 有旧缓存', store.has('sbm.sharedPool.v2'));

  const pushed = [];
  const mig = new SharedPoolService();
  mig.attachRemote({
    async fetch() {
      return { ok: true, saved: false, version: 2, nodes: [], rules: [] };
    },
    async save(st) {
      pushed.push(st);
      return { ok: true, saved: true, version: 2, nodes: st.nodes, rules: st.rules, updatedAt: '2026-11-29T08:00:00Z' };
    },
  });
  const okMig = await mig.syncFromServer();
  ok('saved=false 自动迁移本地池子到服务端并清空 localStorage',
    okMig && pushed.length === 1 && pushed[0].nodes.length === 1 && pushed[0].rules.length === 1 &&
    !store.has('sbm.sharedPool.v2') && mig.syncState() === 'synced' && mig.lastSyncedAt() === '2026-11-29T08:00:00Z',
    JSON.stringify({ okMig, pushedLen: pushed.length, hasKey: store.has('sbm.sharedPool.v2'), state: mig.syncState() }));

  // 10b) saved: true 以服务端为准替换本地，并清空残留 localStorage
  store.set('sbm.sharedPool.v2', JSON.stringify({
    version: 2,
    nodes: [{ id: 'stale', sourceApi: '', sourceName: '', tag: 'stale-node', kind: 'outbound', node: { type: 'ss', tag: 'stale-node' }, addedAt: 1 }],
    rules: [],
  }));
  const authSvc = new SharedPoolService();
  authSvc.attachRemote({
    async fetch() {
      return {
        ok: true,
        saved: true,
        version: 2,
        nodes: [{ id: 'srv-1', sourceApi: 'b', sourceName: '乙', tag: 'srv-node', kind: 'outbound', node: { type: 'trojan', tag: 'srv-node', server: '2.2.2.2' }, addedAt: 2 }],
        rules: [{ id: 'srv-r1', group: 'AI', refs: ['rs-ai'], applied: true, addedAt: 3 }],
        updatedAt: '2026-11-29T08:05:00Z',
      };
    },
    async save(st) {
      return { ok: true, saved: true, version: 2, nodes: st.nodes, rules: st.rules, updatedAt: '2026-11-29T08:06:00Z' };
    },
  });
  const okSync = await authSvc.syncFromServer();
  ok('saved=true 以服务端覆盖并清理本地存储',
    okSync && authSvc.nodes().length === 1 && authSvc.nodes()[0].tag === 'srv-node' &&
    authSvc.rules()[0].group === 'AI' && !store.has('sbm.sharedPool.v2'));

  // 10c) 快速连续修改自动合并推送（保证最终写盘包含最新完整修改）
  const snapshots = [];
  let releaseFirst;
  let saveCalls = 0;
  const coalSvc = new SharedPoolService();
  coalSvc.attachRemote({
    async fetch() {
      return { ok: true, saved: true, version: 2, nodes: [], rules: [] };
    },
    async save(st) {
      saveCalls++;
      snapshots.push({ nodes: st.nodes.map((n) => n.tag), rules: st.rules.map((r) => r.group) });
      if (saveCalls === 1) {
        await new Promise((res) => { releaseFirst = res; });
      }
      return { ok: true, saved: true, version: 2, nodes: st.nodes, rules: st.rules, updatedAt: '2026-11-29T08:10:00Z' };
    },
  });
  await coalSvc.syncFromServer();
  coalSvc.addNode({ api: 'a', name: '甲' }, { type: 'ss', tag: 'n1', server: '1.1.1.1' });
  coalSvc.addNode({ api: 'a', name: '甲' }, { type: 'ss', tag: 'n2', server: '1.1.1.2' });
  coalSvc.addRuleGroup('G1', ['rs-tg']);
  releaseFirst();
  const okFlush = await coalSvc.flushSync();
  ok('快速连续修改合并写入，最终快照不丢后续改动',
    okFlush && saveCalls === 2 && snapshots[1].nodes.length === 2 && snapshots[1].rules.join(',') === 'G1' &&
    coalSvc.syncState() === 'synced',
    JSON.stringify({ okFlush, saveCalls, snapshots }));

  // 10d) 写入失败保留本地兜底，retrySync 重试成功后清本地并恢复 synced
  store.clear();
  let failOnce = true;
  const errSvc = new SharedPoolService();
  errSvc.attachRemote({
    async fetch() {
      return { ok: true, saved: true, version: 2, nodes: [], rules: [] };
    },
    async save(st) {
      if (failOnce) {
        failOnce = false;
        throw new Error('network down');
      }
      return { ok: true, saved: true, version: 2, nodes: st.nodes, rules: st.rules, updatedAt: '2026-11-29T08:15:00Z' };
    },
  });
  await errSvc.syncFromServer();
  errSvc.addNode({ api: 'a', name: '甲' }, { type: 'ss', tag: 'retry-node', server: '3.3.3.3' });
  const failFlush = await errSvc.flushSync();
  ok('保存失败切到 error 并写本机兜底',
    !failFlush && errSvc.syncState() === 'error' && errSvc.syncError().includes('network down') && store.has('sbm.sharedPool.v2'));
  const okRetry = await errSvc.retrySync();
  ok('retrySync 重试成功恢复 synced 并清理本机兜底',
    okRetry && errSvc.syncState() === 'synced' && !store.has('sbm.sharedPool.v2'));
}

// 按服务器分组：同服务器不同协议并到一组
{
  const { groupPoolNodesByServer } = await import('../../.test-build/shared-pool.mjs');
  const mk = (id, tag, type, server) => ({ id, tag, sourceApi: '', sourceName: '', tag, kind: 'outbound', node: { type, tag, server, server_port: 443 } });
  const nodes = [
    mk('1', 'g-vless', 'vless', 'g.onino.xyz'),
    mk('2', 'g-anytls', 'anytls', 'g.onino.xyz'),
    mk('3', 'arm-anytls', 'anytls', 'ARM.onino.xyz'),
    mk('4', 'no-server', 'vless', ''),
    mk('5', 'iplc-ss', 'shadowsocks', 'tokc1.cloudiplc.net'),
  ];
  const g = groupPoolNodesByServer(nodes);
  ok('分组：同服务器不同协议并成一组', g.length === 4, JSON.stringify(g.map((x) => x.server)));
  const gsrv = g.find((x) => x.key === 'g.onino.xyz');
  ok('分组：组内保持池内顺序且协议去重', gsrv.nodes.map((n) => n.tag).join(',') === 'g-vless,g-anytls' && gsrv.protos.join(',').length > 0, JSON.stringify(gsrv));
  ok('分组：服务器名大小写不敏感归一', g.filter((x) => x.key === 'arm.onino.xyz').length === 1);
  const orphan = g[g.length - 1];
  ok('分组：没有 server 的排在最后', orphan.key === '' && orphan.nodes[0].tag === 'no-server', JSON.stringify(orphan));
  ok('分组：空输入不炸', groupPoolNodesByServer([]).length === 0);
}

// 内置出站 DIRECT 常驻共享池（可直接拖进分组当出口）
{
  const s = new SharedPoolService();
  s.clearNodes(); // 单测共用同一份存储，先清干净
  ok('内置出站：池为空时先没有 DIRECT', !s.nodes().some((n) => n.tag === 'DIRECT'));
  s.ensureBuiltinNodes();
  const d = s.nodes().find((n) => n.tag === 'DIRECT');
  ok('内置出站：种入 DIRECT', !!d && d.node.type === 'direct' && d.id === 'builtin:direct', JSON.stringify(d));
  ok('内置出站：标记为内建（界面不给删）', s.isBuiltinNode('builtin:direct') && !s.isBuiltinNode('other'));
  const count = s.nodes().length;
  s.ensureBuiltinNodes();
  ok('内置出站：重复调用不会种出第二条', s.nodes().length === count, `${count} → ${s.nodes().length}`);
  // 已有同名 DIRECT（用户自己加的）就不再种
  const s2 = new SharedPoolService();
  const rejected = s2.addNode({ api: 'a', name: 'A' }, { type: 'direct', tag: 'DIRECT' });
  ok('内置出站：addNode 仍拒绝手工共享内置出站',
    rejected.ok === false && s2.nodes().filter((n) => n.tag === 'DIRECT').length <= 1, JSON.stringify(rejected));
}

export const results = out;

// 共享池导入归一化（2026-12-01）：池导出 / 路由 config / 单条出站 / 数组混排
// 夹具用 example.com 域名与全零 UUID（不带入任何真实节点凭据）
{
  const { normalizePoolImport } = await import('../../.test-build/shared-pool.mjs');
  const node = {
    type: 'vless', tag: 'node-a', server: 'a.example.com', server_port: 443,
    uuid: '00000000-0000-4000-8000-000000000001',
    tls: { enabled: true, server_name: 'a.example.com', insecure: true },
    transport: { type: 'ws', path: '/?ed=2048' },
  };
  const r1 = normalizePoolImport(node);
  ok('单条出站对象可直接导入',
    r1.nodes.length === 1 && r1.nodes[0].tag === 'node-a' && r1.nodes[0].kind === 'outbound' && !r1.error,
    JSON.stringify(r1).slice(0, 200));
  ok('单条出站保留全部字段（tls/transport/uuid 不丢）',
    JSON.stringify(r1.nodes[0].node) === JSON.stringify(node));

  const r2 = normalizePoolImport({
    outbounds: [node, { type: 'selector', tag: 'SEL', outbounds: ['node-a'] }, { type: 'direct', tag: 'DIRECT' }],
    endpoints: [{ type: 'masque-client', tag: 'ep-a', server: 'ep.example.com', server_port: 443 }],
    route: { rules: [] },
  });
  ok('路由 config 形态只取真节点与 endpoint',
    r2.nodes.length === 2
    && r2.nodes.find((n) => n.tag === 'node-a')?.kind === 'outbound'
    && r2.nodes.find((n) => n.tag === 'ep-a')?.kind === 'endpoint',
    JSON.stringify(r2.nodes));

  const r3 = normalizePoolImport({
    version: 2,
    nodes: [{ tag: 'a', node: { type: 'trojan', tag: 'a', server: 'x' }, kind: 'outbound' }],
    rules: [{ group: 'X', refs: ['rs-a', 'rs-b'] }],
  });
  ok('池自身导出格式兼容',
    r3.nodes.length === 1 && r3.nodes[0].tag === 'a' && r3.rules.length === 1 && r3.rules[0].group === 'X',
    JSON.stringify(r3).slice(0, 200));

  const r4 = normalizePoolImport([node, { type: 'direct', tag: 'D' }, { type: 'block', tag: 'REJECT' }]);
  ok('数组混排且跳过内建出站', r4.nodes.length === 1 && r4.nodes[0].tag === 'node-a', JSON.stringify(r4.nodes));

  const r5 = normalizePoolImport({ hello: 'world' });
  ok('无法识别时给中文错误（结构不符）', r5.nodes.length === 0 && r5.rules.length === 0 && !!r5.error, String(r5.error));
}
