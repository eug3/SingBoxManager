import { Injectable, computed, signal } from '@angular/core';
import { AnyObj, ConfigDoc, endpoints, outbounds } from './config-ops';
import { errMsg, storageGet, storageRemove, storageSet } from './util';
import {
  PoolKind,
  PoolNode,
  PoolRules,
  newPoolId,
  nodeFingerprint,
  normalizePoolImport,
  sameRefSet,
} from './shared-pool-model';
import { PoolNodeGroup, groupPoolNodesByServer } from './shared-pool-model';

export type {
  GroupStatusPerRouter,
  PoolPingResult,
  PoolImportItem,
  PoolImportResult,
  PoolImportRulesItem,
  PoolKind,
  PoolNode,
  PoolRules,
} from './shared-pool-model';
export {
  driftedRouters,
  groupStatus,
  isAppliedEverywhere,
  looksLikeSameNode,
  nodeFingerprint,
  nodeIdentity,
  groupPoolNodesByServer,
  normalizePoolImport,
  replaceSameNameNode,
  routerGroupRefs,
  sameRefSet,
  unknownRouters,
} from './shared-pool-model';

export interface PoolRemoteState {
  version: number;
  nodes: PoolNode[];
  rules: PoolRules[];
}

export interface PoolRemoteResp {
  ok: boolean;
  saved: boolean;
  version: number;
  nodes: PoolNode[];
  rules: PoolRules[];
  updatedAt?: string;
}

export interface PoolRemoteTransport {
  fetch(): Promise<PoolRemoteResp>;
  save(state: PoolRemoteState): Promise<PoolRemoteResp>;
}

const KEY = 'sbm.sharedPool.v2';
const KEY_V1 = 'sbm.sharedPool.v1';

/**
 * 共享池 — 跨后端的「可复用配置元素」仓库。
 * 默认持久化到 99 后端 SQLite（attachRemote 后生效，首次升级自动迁移浏览器旧 localStorage）；
 * 故意不用 Angular inject()，以便 Node 单测直接 `new SharedPoolService()`。
 */
@Injectable({ providedIn: 'root' })
export class SharedPoolService {
  readonly nodes = signal<PoolNode[]>([]);
  /** 按服务器分组的节点（同服务器不同协议一组） */
  readonly nodeGroups = computed<PoolNodeGroup[]>(() => groupPoolNodesByServer(this.nodes()));

  readonly rules = signal<PoolRules[]>([]);
  readonly syncState = signal<'local' | 'loading' | 'saving' | 'synced' | 'error'>('local');
  readonly syncError = signal('');
  readonly lastSyncedAt = signal('');

  private remote: PoolRemoteTransport | null = null;
  private hasLegacyLocalData = false;
  private mutationEpoch = 0;
  private pushDirty = false;
  private pushPendingRetry = false;
  private pushPromise: Promise<boolean> | null = null;
  private syncPromise: Promise<boolean> | null = null;

  constructor() {
    const st = this.load();
    this.nodes.set(st.nodes);
    this.rules.set(st.rules);
    this.hasLegacyLocalData = st.nodes.length > 0 || st.rules.length > 0;
  }

  private normalizeState(raw: unknown): { nodes: PoolNode[]; rules: PoolRules[] } {
    const st = (raw && typeof raw === 'object' ? raw : {}) as Partial<PoolRemoteState> & { version?: number };
    const nodes = Array.isArray(st.nodes)
      ? st.nodes
          .filter((n) => n && typeof n.tag === 'string' && n.node && typeof n.node === 'object')
          .map((n) => ({
            ...n,
            sourceApi: typeof n.sourceApi === 'string' ? n.sourceApi : '',
            sourceName: typeof n.sourceName === 'string' ? n.sourceName : '',
            vpsHost: typeof n.vpsHost === 'string' && n.vpsHost.trim() ? n.vpsHost.trim() : undefined,
            kind: n.kind === 'endpoint' ? 'endpoint' : 'outbound',
          }) as PoolNode)
      : [];
    const rules = Array.isArray(st.rules)
      ? (st.rules as Partial<PoolRules>[])
          .filter((r) => r && typeof r.group === 'string' && Array.isArray(r.refs))
          .map((r) => ({
            id: r.id || newPoolId(),
            group: r.group as string,
            refs: r.refs as string[],
            applied: r.applied === true,
            appliedAt: r.appliedAt,
            originName: r.originName ?? (r as { sourceName?: string }).sourceName,
            addedAt: r.addedAt || Date.now(),
          }))
      : [];
    return { nodes, rules };
  }

  private load(): { nodes: PoolNode[]; rules: PoolRules[] } {
    const empty = { nodes: [] as PoolNode[], rules: [] as PoolRules[] };
    try {
      const raw = storageGet(KEY) ?? storageGet(KEY_V1);
      if (!raw) return empty;
      return this.normalizeState(JSON.parse(raw));
    } catch {
      return empty;
    }
  }

  private writeLocalFallback(nodes: PoolNode[], rules: PoolRules[]): void {
    storageSet(KEY, JSON.stringify({ version: 2, nodes, rules } satisfies PoolRemoteState));
    storageRemove(KEY_V1);
  }

  private clearLegacyLocal(): void {
    this.hasLegacyLocalData = false;
    storageRemove(KEY);
    storageRemove(KEY_V1);
  }

  /** 绑定服务端 /pool 传输层（由根组件 App 启动时调用） */
  attachRemote(transport: PoolRemoteTransport): void {
    this.remote = transport;
  }

  /** 从 99 后端拉取共享池（服务端尚未保存而本机 localStorage 有历史数据时自动一次性迁移上传） */
  syncFromServer(): Promise<boolean> {
    if (!this.remote || this.pushPromise || this.pushDirty || this.pushPendingRetry) {
      return Promise.resolve(false);
    }
    if (this.syncPromise) return this.syncPromise;

    const remote = this.remote;
    const startEpoch = this.mutationEpoch;
    if (this.syncState() !== 'synced') this.syncState.set('loading');

    this.syncPromise = (async () => {
      try {
        const resp = await remote.fetch();
        if (!resp?.ok) throw new Error('读取服务端共享池失败');
        if (startEpoch !== this.mutationEpoch || this.pushPromise || this.pushDirty || this.pushPendingRetry) {
          return false;
        }
        if (resp.saved) {
          const clean = this.normalizeState(resp);
          this.nodes.set(clean.nodes);
          this.rules.set(clean.rules);
          this.clearLegacyLocal();
          this.syncState.set('synced');
          this.syncError.set('');
          this.lastSyncedAt.set(resp.updatedAt ?? '');
          return true;
        }
        if (this.hasLegacyLocalData && (this.nodes().length > 0 || this.rules().length > 0)) {
          return await this.queuePush();
        }
        this.syncState.set('synced');
        this.syncError.set('');
        this.lastSyncedAt.set('');
        return true;
      } catch (e) {
        if (startEpoch === this.mutationEpoch && !this.pushPromise && !this.pushDirty) {
          this.syncState.set('error');
          this.syncError.set(errMsg(e));
        }
        return false;
      } finally {
        this.syncPromise = null;
      }
    })();

    return this.syncPromise;
  }

  private queuePush(): Promise<boolean> {
    if (!this.remote) return Promise.resolve(false);
    const remote = this.remote;
    this.pushDirty = true;
    if (this.pushPromise) return this.pushPromise;

    this.pushPromise = (async () => {
      let ok = true;
      try {
        while (this.pushDirty) {
          this.pushDirty = false;
          this.pushPendingRetry = false;
          this.syncState.set('saving');
          const snapshot: PoolRemoteState = {
            version: 2,
            nodes: this.nodes(),
            rules: this.rules(),
          };
          const resp = await remote.save(snapshot);
          if (!resp?.ok) throw new Error('保存服务端共享池失败');
          if (!this.pushDirty) {
            this.clearLegacyLocal();
            this.syncState.set('synced');
            this.syncError.set('');
            this.lastSyncedAt.set(resp.updatedAt ?? '');
          }
        }
      } catch (e) {
        ok = false;
        this.pushDirty = false;
        this.pushPendingRetry = true;
        this.syncState.set('error');
        this.syncError.set(errMsg(e));
        // 远端暂时写入失败时写回本机缓存防止刷新丢数据，待重试成功后清理
        this.writeLocalFallback(this.nodes(), this.rules());
      } finally {
        this.pushPromise = null;
      }
      return ok;
    })();

    return this.pushPromise;
  }

  /** 等待进行中的同步请求结束 */
  async flushSync(): Promise<boolean> {
    if (this.pushPromise) return this.pushPromise;
    return !this.pushPendingRetry;
  }

  /** 同步失败后的手动重试（有未上传修改则推到后端，否则重新拉取） */
  async retrySync(): Promise<boolean> {
    if (this.pushPendingRetry || this.pushDirty || this.pushPromise || this.hasLegacyLocalData) {
      return this.queuePush();
    }
    return this.syncFromServer();
  }

  private save(next: { nodes?: PoolNode[]; rules?: PoolRules[] } = {}): void {
    const nodes = next.nodes ?? this.nodes();
    const rules = next.rules ?? this.rules();
    this.mutationEpoch += 1;
    this.nodes.set(nodes);
    this.rules.set(rules);
    if (!this.remote) {
      this.writeLocalFallback(nodes, rules);
      return;
    }
    void this.queuePush();
  }

  /** 加入池子：同一来源 + 同 tag 视为同一条（覆盖旧内容）；返回是否新加入 */
  addNode(
    source: { api: string; name: string },
    node: AnyObj,
    kind: PoolKind = 'outbound',
  ): { ok: boolean; dup: boolean; reason?: string } {
    const tag = String(node['tag'] ?? '').trim();
    if (!tag) return { ok: false, dup: false, reason: '节点没有 tag，无法共享' };
    const type = String(node['type'] ?? '');
    if (!type || type === 'selector' || type === 'urltest' || type === 'direct' || type === 'block') {
      return { ok: false, dup: false, reason: '只能共享节点（分组 / 内置出站不参与）' };
    }
    const list = this.nodes();
    const same = list.find((n) => n.sourceApi === source.api && n.tag === tag);
    const entry: PoolNode = {
      id: same?.id ?? newPoolId(),
      sourceApi: source.api,
      sourceName: source.name || source.api,
      vpsHost: same?.vpsHost,
      tag,
      kind,
      node: structuredClone(node),
      addedAt: Date.now(),
    };
    this.save({ nodes: same ? list.map((n) => (n.id === same.id ? entry : n)) : [entry, ...list] });
    return { ok: true, dup: !!same };
  }

  /** 内置出站条目（池里常驻，供拖到分组当出口用）：id 固定，删了下次同步会补回来 */
  readonly builtinNodeIds = new Set(['builtin:direct']);

  /** 该池条目是不是内置出站（界面里不给删） */
  isBuiltinNode(id: string): boolean {
    return this.builtinNodeIds.has(id);
  }

  /**
   * 确保池里有内置出站 DIRECT：它是合法出口（直连），但 addNode 的校验会拦掉 direct/block，
   * 所以单独种一条，让用户能像普通节点一样把它拖进分组。
   */
  ensureBuiltinNodes(): void {
    const list = this.nodes();
    const hasDirect = list.some((n) => n.tag === 'DIRECT' && String(n.node['type'] ?? '') === 'direct');
    if (hasDirect) return;
    const entry: PoolNode = {
      id: 'builtin:direct',
      sourceApi: 'builtin',
      sourceName: '内置出站',
      tag: 'DIRECT',
      kind: 'outbound',
      node: { type: 'direct', tag: 'DIRECT' },
      addedAt: Date.now(),
    };
    this.save({ nodes: [entry, ...list] });
  }

  /** 按关联 VPS 主机查找共享节点 */
  findByVpsHost(host: string): PoolNode | undefined {
    const h = String(host ?? '').trim();
    if (!h) return undefined;
    return this.nodes().find((n) => n.vpsHost === h || (!n.vpsHost && n.sourceApi === 'vps:' + h));
  }

  /** 将远程 VPS 推导出的 client 节点写入或更新到共享节点池，并绑定 vpsHost */
  upsertVpsClient(
    host: string,
    node: AnyObj,
    kind: PoolKind = 'endpoint',
  ): { ok: boolean; id?: string; tag?: string; renamed?: boolean; updated?: boolean; reason?: string } {
    const h = String(host ?? '').trim();
    if (!h) return { ok: false, reason: '缺少 VPS 主机名' };
    if (!node || typeof node !== 'object') return { ok: false, reason: '节点配置为空' };
    const type = String(node['type'] ?? '').trim();
    if (!type || type === 'selector' || type === 'urltest' || type === 'direct' || type === 'block') {
      return { ok: false, reason: `不支持的节点类型「${type || '空'}」` };
    }
    const rawTag = String(node['tag'] ?? '').trim();
    if (!rawTag) return { ok: false, reason: '节点缺少 tag' };
    const server = String(node['server'] ?? '').trim();
    if (!server) return { ok: false, reason: '节点缺少 server' };

    const list = this.nodes();
    const fp = nodeFingerprint(node, kind);
    const existing = this.findByVpsHost(h) ?? list.find((n) => !n.vpsHost && nodeFingerprint(n.node, n.kind) === fp);
    const taken = new Set(list.filter((n) => n.id !== existing?.id).map((n) => n.tag));
    let finalTag = rawTag;
    if (taken.has(finalTag)) {
      let picked = '';
      for (let i = 2; i <= 20; i++) {
        const cand = `${rawTag}-${i}`;
        if (!taken.has(cand)) {
          picked = cand;
          break;
        }
      }
      finalTag = picked || `${rawTag}-${Date.now().toString(36).slice(-4)}`;
    }
    const cloned = { ...structuredClone(node), tag: finalTag } as AnyObj;
    const entry: PoolNode = {
      id: existing?.id ?? newPoolId(),
      sourceApi: existing?.sourceApi || 'vps:' + h,
      sourceName: existing?.sourceName || '',
      vpsHost: h,
      tag: finalTag,
      kind,
      node: cloned,
      addedAt: existing?.addedAt ?? Date.now(),
    };
    this.save({ nodes: existing ? list.map((n) => (n.id === existing.id ? entry : n)) : [entry, ...list] });
    return { ok: true, id: entry.id, tag: finalTag, renamed: finalTag !== rawTag, updated: !!existing };
  }

  /** 将共享池里的节点绑定到远程 VPS 主机（同 host 之前的旧绑定自动解绑） */
  linkNodeToVps(id: string, host: string): { ok: boolean; reason?: string } {
    const h = String(host ?? '').trim();
    if (!h) return { ok: false, reason: 'host 不能为空' };
    const list = this.nodes();
    if (!list.some((n) => n.id === id)) return { ok: false, reason: '池里找不到这条共享节点' };
    this.save({
      nodes: list.map((n) => {
        if (n.id === id) return { ...n, vpsHost: h };
        if (n.vpsHost === h) return { ...n, vpsHost: undefined };
        return n;
      }),
    });
    return { ok: true };
  }

  /** 解除与指定 VPS 主机的关联（保留共享节点本身） */
  unlinkVpsHost(host: string): void {
    const h = String(host ?? '').trim();
    if (!h) return;
    const list = this.nodes();
    if (!list.some((n) => n.vpsHost === h)) return;
    this.save({
      nodes: list.map((n) => (n.vpsHost === h ? { ...n, vpsHost: undefined } : n)),
    });
  }

  /** 扁平共享节点列表（不按来源分组，按 tag 排序） */
  nodesList(): PoolNode[] {
    return [...this.nodes()].sort((a, b) => a.tag.localeCompare(b.tag));
  }

  /** 编辑池里的节点（整体替换 JSON；tag 改了也允许，同来源同 tag 的去重口径不变） */
  updateNode(id: string, node: AnyObj): { ok: boolean; reason?: string } {
    const tag = String(node['tag'] ?? '').trim();
    const type = String(node['type'] ?? '');
    if (!tag) return { ok: false, reason: '节点必须有 tag' };
    if (!type) return { ok: false, reason: '节点必须有 type' };
    const list = this.nodes();
    const cur = list.find((n) => n.id === id);
    if (!cur) return { ok: false, reason: '池里找不到这条' };
    const clash = list.find((n) => n.id !== id && n.sourceApi === cur.sourceApi && n.tag === tag);
    if (clash) return { ok: false, reason: `同来源已有同名 tag「${tag}」` };
    this.save({ nodes: list.map((n) => (n.id === id ? { ...n, tag, node: structuredClone(node) } : n)) });
    return { ok: true };
  }

  removeNode(id: string): void {
    this.save({ nodes: this.nodes().filter((n) => n.id !== id) });
  }

  /** 只清空共享节点（不动共享规则池） */
  clearNodes(): void {
    this.save({ nodes: [] });
  }

  clear(): void {
    this.save({ nodes: [], rules: [] });
  }

  /* ── 共享规则池：组名 → 整套 rule_set 引用 ── */

  /** 按组名查（规则池不区分来源：一个组名只有一条） */
  ruleByGroup(group: string): PoolRules | undefined {
    return this.rules().find((r) => r.group === group);
  }

  /**
   * 把「组名 + 它挂的全部规则集」加入规则池。
   * 规则池不关心来源：同一个组名只有一条，重复加入 = 更新它的 refs 并回到「未应用」。
   */
  addRuleGroup(
    group: string,
    refs: string[],
    origin?: { api: string; name: string },
  ): { ok: boolean; dup: boolean; reason?: string } {
    const g = String(group ?? '').trim();
    if (!g) return { ok: false, dup: false, reason: '没有组名，无法共享' };
    if (!refs.length) return { ok: false, dup: false, reason: '这个组名没有挂规则集，没什么可共享的' };
    const list = this.rules();
    const same = list.find((r) => r.group === g);
    const entry: PoolRules = {
      id: same?.id ?? newPoolId(),
      group: g,
      refs: [...new Set(refs)],
      applied: false,
      appliedAt: undefined,
      originName: origin?.name || origin?.api || same?.originName,
      addedAt: same?.addedAt ?? Date.now(),
    };
    this.save({ rules: same ? list.map((r) => (r.id === same.id ? entry : r)) : [entry, ...list] });
    return { ok: true, dup: !!same };
  }

  /** 编辑规则条目的规则集引用（组名不变）。改完回到「未应用」——需再同步一次才能让各路由跟上 */
  updateRuleRefs(id: string, refs: string[]): { ok: boolean; reason?: string } {
    const list = [...new Set(refs.map((x) => String(x).trim()).filter(Boolean))];
    if (!list.length) return { ok: false, reason: '至少保留一个规则集' };
    const cur = this.rules().find((r) => r.id === id);
    if (!cur) return { ok: false, reason: '池里找不到这条' };
    const same = sameRefSet(cur.refs, list);
    this.save({
      rules: this.rules().map((r) =>
        r.id === id ? { ...r, refs: list, applied: same ? r.applied : false, appliedAt: same ? r.appliedAt : undefined } : r,
      ),
    });
    return { ok: true };
  }

  /** 设置某条规则的「已应用 / 未应用」状态 */
  setRuleApplied(id: string, applied: boolean): void {
    this.save({
      rules: this.rules().map((r) =>
        r.id === id ? { ...r, applied, appliedAt: applied ? Date.now() : undefined } : r,
      ),
    });
  }

  removeRule(id: string): void {
    this.save({ rules: this.rules().filter((r) => r.id !== id) });
  }

  /** 规则池列表：按「未应用优先、再按组名」排（不按来源分组） */
  rulesList(): PoolRules[] {
    return [...this.rules()].sort((a, b) => {
      const x = a.applied === true ? 1 : 0;
      const y = b.applied === true ? 1 : 0;
      return x === y ? a.group.localeCompare(b.group) : x - y;
    });
  }

  /** 已应用 / 未应用计数（页签徽标与总览用） */
  rulesStats(): { applied: number; pending: number } {
    const all = this.rules();
    const applied = all.filter((r) => r.applied === true).length;
    return { applied, pending: all.length - applied };
  }

  /** 池内所有节点的指纹集合（判断「路由上已有同配置」用） */
  fingerprints(): Set<string> {
    return new Set(this.nodes().map((n) => nodeFingerprint(n.node, n.kind)));
  }

  /** 按来源分组（面板展示用） */
  bySource(): { sourceName: string; sourceApi: string; items: PoolNode[] }[] {
    const map = new Map<string, { sourceName: string; sourceApi: string; items: PoolNode[] }>();
    for (const n of this.nodes()) {
      const key = n.sourceApi;
      const g = map.get(key) ?? { sourceName: n.sourceName, sourceApi: n.sourceApi, items: [] };
      g.items.push(n);
      map.set(key, g);
    }
    return [...map.values()];
  }

  /**
   * 给导入的节点取一个不冲突的 tag：
   * 原 tag 没被占用就用原 tag；否则 `<来源>-<tag>`；还冲突就 -2/-3…
   */
  uniqueTagFor(doc: ConfigDoc | null, tag: string, sourceName: string): string {
    const used = new Set(
      doc ? [...outbounds(doc), ...endpoints(doc)].map((o) => String(o['tag'] ?? '')) : [],
    );
    if (!used.has(tag)) return tag;
    const prefix = (sourceName || 'pool').replace(/\s+/g, '-');
    let cand = `${prefix}-${tag}`;
    let n = 2;
    while (used.has(cand)) {
      cand = `${prefix}-${tag}-${n}`;
      n += 1;
    }
    return cand;
  }

  /**
   * 把池里的节点导入文档（保留原对象全部字段；tag 冲突自动改名）。
   * endpoints（masque-client 等）原样放回 `endpoints`，普通节点放回 `outbounds`。
   * 返回最终 tag。
   */
  importInto(doc: ConfigDoc, item: PoolNode): string {
    const tag = this.uniqueTagFor(doc, item.tag, item.sourceName);
    const node: AnyObj = { ...structuredClone(item.node), tag };
    const key = item.kind === 'endpoint' ? 'endpoints' : 'outbounds';
    if (!Array.isArray(doc.root[key])) doc.root[key] = [];
    (doc.root[key] as AnyObj[]).push(node);
    return tag;
  }

  exportJson(): string {
    return JSON.stringify({ version: 2, nodes: this.nodes(), rules: this.rules() }, null, 2);
  }

  /**
   * 导入 JSON：支持池自身导出格式、路由 config.json 形态、单条出站对象，以及它们的数组混排
   * （归一化见 shared-pool-model 的 normalizePoolImport；同来源同 tag 覆盖）
   */
  importJson(text: string): { ok: boolean; added: number; error?: string } {
    try {
      const raw: unknown = JSON.parse(text);
      const parsed = normalizePoolImport(raw);
      if (parsed.error) return { ok: false, added: 0, error: parsed.error };
      const valid = parsed.nodes.map((n) => ({
        id: n.id,
        tag: n.tag,
        kind: n.kind,
        node: n.node,
        vpsHost: n.vpsHost,
        sourceApi: n.sourceApi,
        sourceName: n.sourceName,
        addedAt: n.addedAt,
      })) as unknown as PoolNode[];
      const incomingRules = parsed.rules as unknown as PoolRules[];
      const list = [...this.nodes()];
      let added = 0;
      for (const n of valid) {
        const vh = typeof n.vpsHost === 'string' && n.vpsHost.trim() ? n.vpsHost.trim() : undefined;
        const sa = typeof n.sourceApi === 'string' ? n.sourceApi : vh ? 'vps:' + vh : '';
        const entry: PoolNode = {
          id: n.id || newPoolId(),
          sourceApi: sa,
          sourceName: typeof n.sourceName === 'string'
            ? n.sourceName
            : sa === 'vps:' + (vh ?? '') && vh
              ? vh
              : '',
          vpsHost: vh,
          tag: n.tag,
          kind: n.kind === 'endpoint' ? 'endpoint' : 'outbound',
          node: structuredClone(n.node),
          addedAt: n.addedAt || Date.now(),
        };
        const i = list.findIndex(
          (x) => (vh && x.vpsHost === vh) || (x.sourceApi === entry.sourceApi && x.tag === entry.tag),
        );
        if (i >= 0) list[i] = entry;
        else {
          list.unshift(entry);
          added += 1;
        }
      }
      const rl = [...this.rules()];
      for (const r of incomingRules) {
        if (!r || typeof r.group !== 'string' || !Array.isArray(r.refs)) continue;
        const entry: PoolRules = {
          id: (r as { id?: string }).id || newPoolId(),
          group: r.group,
          refs: [...new Set(r.refs.map((x) => String(x)))],
          applied: r.applied === true,
          appliedAt: r.appliedAt,
          originName: r.originName,
          addedAt: (r as { addedAt?: number }).addedAt || Date.now(),
        };
        const i = rl.findIndex((x) => x.group === entry.group);
        if (i >= 0) rl[i] = entry;
        else {
          rl.unshift(entry);
          added += 1;
        }
      }
      this.save({ nodes: list, rules: rl });
      return { ok: true, added };
    } catch (e) {
      return { ok: false, added: 0, error: (e as Error)?.message ?? 'JSON 解析失败' };
    }
  }
}
