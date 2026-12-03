import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import {
  AnyObj,
  ConfigDoc,
  endpoints,
  groups,
  groupsWithRuleRefs,
  nodes,
  outbounds,
  parseConfig,
} from './config-ops';
import { Backend } from './models';
import { BackendsService } from './backends.service';
import { BucketPicker } from './bucket-picker';
import { ConfigDraftService } from './config-draft.service';
import { ConfirmService } from './confirm.service';
import { RouterService } from './router.service';
import { RuleApplyBatchDialog } from './rule-apply-batch-dialog';
import { RuleApplyBatchService } from './rule-apply-batch.service';
import { BucketInfo, VaultService } from './vault.service';
import {
  GroupStatusPerRouter,
  PoolNode,
  PoolRules,
  SharedPoolService,
  groupStatus,
  sameRefSet,
  driftedRouters,
  unknownRouters,
  isAppliedEverywhere,
  looksLikeSameNode,
  nodeFingerprint,
  replaceSameNameNode,
  groupPoolNodesByServer,
  PoolPingResult,
} from './shared-pool.service';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { copyText, errMsg, storageGet, storageSetJson } from './util';
import { VpsItem, VpsService } from './vps.service';
import { buildVpsReqFromPoolNode } from './vps-model';
import {
  EMPTY_TEMPLATE,
  randomSubscribeName,
  templateFromJson,
  validateSubscribeName,
} from './shared-subscribe-model';
import { SubscribeItem, SubscribeService } from './subscribe.service';
import { SubscribeGraph } from './subscribe-graph';
import { MonacoEditorComponent } from './monaco-editor';
import {
  ComposeDraft, addGroup, addNodeToGroup, addRule, addRuleSet, composeSubscribeConfig, draftFromConfig, emptyDraft,
  applyPoolToDraft, mergeTemplateGroups, validateSubscribeConfig,
  removeGroup, removeMember, removeRuleSet, setGroupType,
} from './subscribe-compose-model';
import { ToastService } from './toast.service';

/** 左栏「当前路由节点」行 */
interface SourceNode {
  tag: string;
  type: string;
  server: string;
  special: boolean;
  /** 来自 outbounds 还是 endpoints（masque-client 这类在 endpoints 里） */
  kind: 'outbound' | 'endpoint';
  raw: AnyObj;
}

/** 页内两个互不相干的子页：共享节点 / 共享规则（各有自己的路由 tab 与数据） */
type Section = 'nodes' | 'rules' | 'subscribe';

/** 订阅制作里模板文本的本地暂存键 */
const SUB_TEMPLATE_KEY = 'sbm-subscribe-template';

/** 每台路由在树里的视图状态（节点清单 / 组名清单 / 加载 / 错误），按 api 键 */
interface RouterView {
  nodes: SourceNode[];
  groups: { group: string; refs: string[]; rules: number }[];
  loading: boolean;
  err: string;
}

/**
 * 「共享编辑」整页 —— 两个子页签，各自独立：
 *   ① 共享节点：把某台路由的节点拖进池子；池条目再拖回**同名节点行**覆盖该路由的配置
 *      （同服务器同端口的近似名节点会先确认再覆盖；不会新增节点）；
 *   ② 共享规则：把某台路由的**组名**拖进池子（连带它挂的整套 rule_set），
 *      再在目标路由上「套用到本路由」——只统一 rule_set 引用，outbound / 组内节点各路由自留。
 *
 * 左栏是**全部路由的树**（展开哪台就拉哪台的配置），两个子页各自记自己的「当前路由」；
 * 池子统一存储在 99 后端 SQLite。
 */
@Component({
  selector: 'app-shared-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RuleApplyBatchDialog, BucketPicker, SubscribeGraph, MonacoEditorComponent],
  templateUrl: './shared-panel.html',
})
export class SharedPanel implements OnInit {
  /** 打开时的默认后端（顶栏当前 tab） */
  readonly initialBackend = input<Backend | null>(null);
  /** 点击池条目的 VPS 状态时跳到「远程 VPS」tab 并选中对应主机 */
  readonly openVps = output<{ host: string; tab?: 'version' | 'deploy' | 'term' }>();

  private readonly router = inject(RouterService);
  private readonly bsvc = inject(BackendsService);
  /** 页内确认框 */
  private readonly ui = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly vpsSvc = inject(VpsService);
  /** 共享规则池的套用落到这个草稿服务（待保存条 / 应用并重启链路与流向图一致） */
  readonly draftSvc = inject(ConfigDraftService);
  /** 批量编排（预演/逐台执行/汇总） */
  private readonly batch = inject(RuleApplyBatchService);
  /** 后端规则桶清单（NAS 目录实时列，/rule-set/index） */
  private readonly vault = inject(VaultService);
  readonly pool = inject(SharedPoolService);
  private readonly subs = inject(SubscribeService);

  readonly backends = this.bsvc.backends;
  /** 当前子页签 */
  readonly section = signal<Section>('nodes');

  /* ── 两个子页各自的路由选择 ── */
  readonly nodeBackend = signal<Backend | null>(null);
  readonly ruleBackend = signal<Backend | null>(null);

  private readonly views = signal<Record<string, RouterView>>({});
  /** 树的折叠状态：展开的路由 api 集合；每台路由下「节点」「规则」两个清单也各自可折叠 */
  readonly openRouters = signal<Set<string>>(new Set());
  private viewOf(api: string): RouterView {
    return this.views()[api] ?? { nodes: [], groups: [], loading: false, err: '' };
  }

  /** 展开某台路由（= 选中它作为当前操作目标，并按需加载配置） */
  toggleRouter(b: Backend): void {
    const api = b.api;
    const cur = this.openRouters();
    const next = new Set(cur);
    if (next.has(api)) {
      next.delete(api);
    } else {
      next.add(api);
      // 展开即选中：共享池「加入 / 套用」的默认目标跟着走
      this.nodeBackend.set(b);
      this.ruleBackend.set(b);
      void this.loadRouterView(b);
    }
    this.openRouters.set(next);
  }

  /** 加载某台路由的节点清单与组名清单（树展开时懒加载；带缓存 + 超时） */
  async loadRouterView(b: Backend): Promise<void> {
    const api = b.api;
    this.views.update((m) => ({ ...m, [api]: { ...this.viewOf(api), loading: true, err: '' } }));
    try {
      const doc = await this.fetchDoc(b);
      if (!doc) throw new Error('读不到配置');
      const v = this.buildView(doc);
      this.views.update((m) => ({ ...m, [api]: { ...v, loading: false, err: '' } }));
    } catch (e) {
      this.views.update((m) => ({ ...m, [api]: { ...this.viewOf(api), loading: false, err: errMsg(e) } }));
    }
  }

  /** 从配置算出节点清单（排除分组 / 内置）与组名清单 */
  private buildView(doc: ConfigDoc): { nodes: SourceNode[]; groups: { group: string; refs: string[]; rules: number }[] } {
    const ob = outbounds(doc);
    const ep = endpoints(doc);
    const gs = new Set(groups(doc).map((g) => String(g['tag'])));
    const rows = nodes(doc).map((n) => {
      const inOb = ob.find((o) => String(o['tag']) === n.tag);
      const inEp = inOb ? undefined : ep.find((o) => String(o['tag']) === n.tag);
      return {
        tag: n.tag,
        type: n.type,
        server: n.server,
        special: n.special,
        kind: (inEp ? 'endpoint' : 'outbound') as 'outbound' | 'endpoint',
        raw: inOb ?? inEp ?? {},
      };
    });
    return {
      nodes: rows.filter((r) => !r.special && !gs.has(r.tag)),
      groups: groupsWithRuleRefs(doc),
    };
  }

  readonly nodesOf = (api: string) => this.viewOf(api).nodes;
  readonly groupsOf = (api: string) => this.viewOf(api).groups;
  readonly viewLoading = (api: string) => this.viewOf(api).loading;
  readonly viewErr = (api: string) => this.viewOf(api).err;

  /** 配置缓存：同一台路由只拉一次（两个子页共用，切页签不重复请求） */
  private readonly docs = new Map<string, ConfigDoc>();
  private readonly loads = new Map<string, Promise<ConfigDoc | null>>();
  readonly refreshing = signal(false);

  /** 节点池：当前路由的可共享节点（树展开某台路由 = 选中它；这里从视图 Map 取） */
  readonly src = computed(() => this.viewOf(this.nodeBackend()?.api ?? '').nodes);
  /** 池内指纹集合：路由上同配置的节点要打 share 标记、且不能再拖进去 */
  readonly poolKeys = computed(() => this.pool.fingerprints());

  /** 这个节点是否已经在共享池里（同配置，tag 不同也算） */
  isShared(row: SourceNode): boolean {
    return this.poolKeys().has(nodeFingerprint(row.raw, row.kind));
  }

  /** 每台路由的配置（判定共享规则是否已应用到所有路由用；'' = 还没读） */
  private readonly allDocs = signal<Record<string, ConfigDoc | null>>({});
  /** 规则池里每条规则在各路由上的实际状态 */
  readonly ruleStatus = computed(() => {
    const docs = this.allDocs();
    const map: Record<string, { per: GroupStatusPerRouter[]; applied: boolean }> = {};
    for (const r of this.pool.rules()) {
      const per = groupStatus(
        r.refs,
        r.group,
        this.backends().map((b) => ({
          tag: b.api,
          name: b.name || b.api,
          // 还没读到（undefined）≠ 读失败（null）：未读到的按「未知」处理，不能当成「不一致」
          doc: docs[b.api] === undefined ? null : docs[b.api],
          err: docs[b.api] === undefined ? '还没读到配置' : undefined,
        })),
      );
      map[r.id] = { per, applied: isAppliedEverywhere(per) };
    }
    return map;
  });

  /** 共享节点池扁平列表（不按来源分组）与过滤 */
  readonly poolNodes = computed(() => this.pool.nodesList());
  readonly nodeFilter = signal('');
  readonly filteredPoolNodes = computed(() => {
    const q = this.nodeFilter().trim().toLowerCase();
    const list = this.poolNodes();
    if (!q) return list;
    return list.filter((n) =>
      n.tag.toLowerCase().includes(q)
      || String(n.node['type'] ?? '').toLowerCase().includes(q)
      || String(n.node['server'] ?? '').toLowerCase().includes(q)
      || String(n.vpsHost ?? '').toLowerCase().includes(q),
    );
  });
  private readonly http = inject(HttpClient);
  /** 最近一次测速结果：池内 id → { ok, ms, error, at } */
  readonly poolPings = signal<Map<string, PoolPingResult & { at: number }>>(new Map());
  /** 正在测速的节点 id 集合 */
  readonly poolPinging = signal<Set<string>>(new Set());

  /** 测一批节点的 TCP 连接延时（服务端从 99 拨出去，浏览器拿不到裸 TCP） */
  private async runPing(nodes: PoolNode[]): Promise<void> {
    if (!nodes.length) return;
    const ids = nodes.map((n) => n.id);
    this.poolPinging.update((s0) => new Set([...s0, ...ids]));
    try {
      const targets = nodes.map((n) => ({
        id: n.id,
        server: String(n.node?.['server'] ?? ''),
        port: n.node?.['server_port'],
      }));
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; results: Record<string, PoolPingResult> }>('/pool/ping', { targets }),
      );
      const at = Date.now();
      this.poolPings.update((m) => {
        const next = new Map(m);
        for (const [id, r] of Object.entries(res.results ?? {})) next.set(id, { ...r, at });
        return next;
      });
    } finally {
      this.poolPinging.update((s0) => {
        const next = new Set(s0);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  }

  /** 按服务器分组后的池列表（跟随筛选框；组序按首次出现） */
  readonly filteredPoolGroups = computed(() => {
    const groups = groupPoolNodesByServer(this.filteredPoolNodes());
    return groups
      .map((g) => ({ ...g }))
      .sort((a, b) => b.nodes.length - a.nodes.length || a.key.localeCompare(b.key));
  });

  /** 单个节点测速 */
  async pingPoolNode(n: PoolNode, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    try {
      await this.runPing([n]);
    } catch (e) {
      this.toast.error(`测速失败：${errMsg(e)}`);
    }
  }

  /** 一组（同一服务器）测速 */
  async pingGroup(nodes: PoolNode[]): Promise<void> {
    try {
      await this.runPing(nodes);
    } catch (e) {
      this.toast.error(`测速失败：${errMsg(e)}`);
    }
  }

  /** 全部测速 */
  async pingAllPool(): Promise<void> {
    try {
      await this.runPing(this.pool.nodes());
      const ok = [...this.poolPings().values()].filter((p) => p.ok).length;
      this.toast.ok(`测速完成：${ok} 个可连`);
    } catch (e) {
      this.toast.error(`测速失败：${errMsg(e)}`);
    }
  }

  /** 延时配色（同流向图：<200 绿 / <500 黄 / 其余红） */
  poolPingClass(p: { ok: boolean; ms: number; error?: string }): string {
    if (!p.ok) return 'ping-bad';
    if (p.ms < 200) return 'ping-good';
    if (p.ms < 500) return 'ping-mid';
    return 'ping-slow';
  }

  /** 测速时间距今多久（「3 分钟前」之类，简单口径） */
  poolPingAge(at: number): string {
    const sec = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (sec < 60) return `${sec} 秒前`;
    if (sec < 3600) return `${Math.round(sec / 60)} 分钟前`;
    return `${Math.round(sec / 3600)} 小时前`;
  }

  readonly total = computed(() => this.pool.nodes().length);
  /** 远程 VPS 台账列表（用于在共享节点上展示关联与 SSH 验证状态） */
  readonly vpsItems = signal<VpsItem[]>([]);
  readonly vpsBusyId = signal<string | null>(null);
  readonly syncRemoteOnEdit = signal(true);
  /** 规则池列表（不区分来源；未应用排在前面） */
  readonly rulesList = computed(() => this.pool.rulesList());
  readonly rulesTotal = computed(() => this.pool.rules().length);
  /** 页签徽标 / 头部统计：以「实时判定」为准（读不到路由时退回手动标记） */
  /** 路由器维度统计：一共几台、其中「所有共享规则都一致」的有几台 */
  readonly routerStats = computed(() => {
    const st = this.ruleStatus();
    const backs = this.backends();
    const routers = backs.length;
    let routersOk = 0;
    const unknown = new Set(this.unknownRouters());
    for (const b of backs) {
      const name = b.name || b.api;
      if (unknown.has(name)) continue; // 没核对到的不算「全部一致」也不算「不一致」
      let ok = true;
      for (const r of this.pool.rules()) {
        const per = st[r.id]?.per.find((p) => p.name === name);
        if (per && !per.err && per.hasOutbound && !per.same) {
          ok = false;
          break;
        }
      }
      if (ok) routersOk += 1;
    }
    return { routers, routersOk, routersUnknown: unknown.size };
  });

  readonly rulesStats = computed(() => {
    const st = this.ruleStatus();
    const all = this.pool.rules();
    const known = all.filter((r) => st[r.id] !== undefined);
    const rs = this.routerStats();
    if (!known.length) return { ...this.pool.rulesStats(), ...rs };
    const applied = known.filter((r) => st[r.id].applied).length;
    return { applied, pending: known.length - applied, ...rs };
  });

  /** 启动核对是否已完成（所有后端都读过一遍配置，不论成功失败） */
  readonly auditDone = computed(() => {
    const docs = this.allDocs();
    return this.backends().every((b) => docs[b.api] !== undefined);
  });

  /** 读不到配置的路由名（这些没法核对，要单独提示，不能混进「漂移」或「一致」） */
  readonly unknownRouters = computed(() => {
    const docs = this.allDocs();
    return this.backends().filter((b) => docs[b.api] === null).map((b) => b.name || b.api);
  });

  /**
   * 启动核对结果：池里**标了已应用**、但某台路由实际没跟上的（漂移）。
   * 这是用户最该先处理的：池说是共享的，路由却各行其是。
   */
  readonly drift = computed(() => {
    const st = this.ruleStatus();
    const out: { rule: PoolRules; routers: GroupStatusPerRouter[] }[] = [];
    for (const r of this.pool.rules()) {
      const marked = r.applied === true || st[r.id]?.applied === true;
      if (!marked) continue;
      const bad = driftedRouters(st[r.id]?.per ?? []);
      if (bad.length) out.push({ rule: r, routers: bad });
    }
    return out;
  });

  /** 某条规则当前是否「在漂移」（标了已应用但有路由没跟上） */
  isDrifted(r: PoolRules): boolean {
    return this.drift().some((d) => d.rule.id === r.id);
  }

  readonly note = signal('');
  /** 池里正在编辑的条目 id（null = 没在编辑） */
  readonly editingId = signal<string | null>(null);
  readonly editText = signal('');
  readonly editErr = signal('');
  /** 正在拖的池条目 id（池 → 同名节点覆盖） */
  readonly dragPoolId = signal<string | null>(null);
  /** 左栏某个节点行正被池条目悬停：key=viewKey(api,tag)，mode=same（同名）/ like（近似名，需确认） */
  readonly overRow = signal<{ key: string; mode: 'same' | 'like' } | null>(null);
  /** 左栏里正在「查看配置」的节点 tag（null = 没展开） */
  readonly viewTag = signal<string | null>(null);

  /** 节点完整配置的只读 JSON 文本 */
  viewJson(row: SourceNode): string {
    return JSON.stringify(row.raw, null, 2);
  }

  viewKey(api: string, tag: string): string {
    return `${api}::${tag}`;
  }

  toggleView(b: Backend, row: SourceNode, ev: MouseEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    const key = this.viewKey(b.api, row.tag);
    this.viewTag.set(this.viewTag() === key ? null : key);
  }

  async copyView(row: SourceNode, ev: MouseEvent): Promise<void> {
    ev.preventDefault();
    ev.stopPropagation();
    const ok = await copyText(this.viewJson(row));
    this.note.set(ok ? `已复制「${row.tag}」的配置 JSON` : '复制失败：浏览器不允许剪贴板，手动选中复制即可');
  }
  readonly rulesNote = signal('');
  /** 批量弹窗：对哪条规则开着（null = 关）；mode 决定是「应用到全部」还是「解除应用」 */
  readonly batchFor = signal<PoolRules | null>(null);
  readonly batchMode = signal<'apply' | 'detach'>('apply');
  /** 后端规则桶清单（供「从规则集选」；空 = 还没拉或拉失败） */
  readonly buckets = signal<BucketInfo[]>([]);
  readonly bucketsErr = signal('');
  /** 新建共享规则：组名输入 + 正在挑的 refs */
  readonly newRuleOpen = signal(false);
  readonly newRuleGroup = signal('');
  readonly newRuleRefs = signal<string[]>([]);
  readonly newRuleErr = signal('');

  /** 拉一次后端规则桶清单（进规则子页时拉；失败不致命，仍可手填） */
  async loadBuckets(): Promise<void> {
    this.bucketsErr.set('');
    try {
      this.buckets.set(await this.vault.listBuckets());
    } catch (e) {
      this.bucketsErr.set(errMsg(e));
    }
  }

  /** 规则条目编辑器正在用的 refs（以 textarea 文本为准，点选桶时同步写回文本） */
  private editRefsFromText(): string[] {
    return this.editRuleText()
      .split(/[\n,，]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  readonly editRefs = computed(() => this.editRefsFromText());

  /** 编辑器里点一个桶：没在用就加，已在用就移除 */
  toggleBucketInEdit(name: string): void {
    const cur = this.editRefsFromText();
    const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name];
    this.editRuleText.set(next.join('\n'));
  }

  /** 新建共享规则时点一个桶 */
  toggleBucketInNew(name: string): void {
    this.newRuleRefs.update((cur) => (cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]));
  }

  /** 打开「新建共享规则」 */
  openNewRule(): void {
    this.newRuleOpen.set(true);
    this.newRuleGroup.set('');
    this.newRuleRefs.set([]);
    this.newRuleErr.set('');
    if (!this.buckets().length) void this.loadBuckets();
  }

  /** 保存新建的共享规则（组名必填；refs 可以全靠点选，不用手打） */
  saveNewRule(): void {
    const group = this.newRuleGroup().trim();
    if (!group) {
      this.newRuleErr.set('请填组名（= 路由上的出口 tag，如 🚀 节点选择）');
      return;
    }
    const res = this.pool.addRuleGroup(group, this.newRuleRefs());
    if (!res.ok) {
      this.newRuleErr.set(res.reason ?? '保存失败');
      return;
    }
    this.newRuleOpen.set(false);
    this.rulesNote.set(
      `已新建共享规则「${group}」（${this.newRuleRefs().length} 个规则集）。它是「未应用」状态——点「应用到全部」让各路由同步。`,
    );
    void this.refreshAllDocs(true);
  }

  /** 规则条目编辑：哪条在编、编辑中的 refs 文本（每行一个） */
  readonly editRuleId = signal<string | null>(null);
  readonly editRuleText = signal('');
  readonly editRuleErr = signal('');

  /** 「应用到所有路由」：打开预演弹窗 */
  openBatch(r: PoolRules): void {
    this.batchMode.set('apply');
    this.batchFor.set(r);
  }

  /** 解除应用：把这条共享规则从各路由撤掉（回到各自独立），同样走预演→逐台→汇总 */
  openDetach(r: PoolRules): void {
    this.batchMode.set('detach');
    this.batchFor.set(r);
  }

  /** 弹窗跑完：重新核对各路由状态；解除应用成功的话，把池里的「已应用」标记一并清掉 */
  onBatchFinished(): void {
    const r = this.batchFor();
    const sum = this.batch.summary();
    if (r && this.batchMode() === 'detach' && sum && sum.changed > 0) {
      this.pool.setRuleApplied(r.id, false);
      this.rulesNote.set(`已解除「${r.group}」的应用（${sum.changed} 台路由撤掉了共享规则）：这组回到各自独立管理`);
    } else {
      this.rulesNote.set('批量应用已结束，状态已按各路由实际配置重新核对');
    }
    void this.refreshAllDocs(true);
  }

  startEditRule(r: PoolRules): void {
    this.editRuleId.set(r.id);
    this.editRuleErr.set('');
    this.editRuleText.set(r.refs.join('\n'));
    if (!this.buckets().length) void this.loadBuckets();
  }

  cancelEditRule(): void {
    this.editRuleId.set(null);
    this.editRuleErr.set('');
  }

  /** 保存编辑：refs 变了就回到未应用，并提示去同步（未同步前各路由不受影响） */
  saveEditRule(r: PoolRules): void {
    const refs = this.editRuleText()
      .split(/[\n,，]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    const res = this.pool.updateRuleRefs(r.id, refs);
    if (!res.ok) {
      this.editRuleErr.set(res.reason ?? '保存失败');
      return;
    }
    const changed = !sameRefSet(refs, r.refs);
    this.editRuleId.set(null);
    if (changed) {
      this.rulesNote.set(
        `已修改「${r.group}」的规则集（${refs.length} 个）。它已回到「未应用」——点「应用到全部」让各路由同步；未同步前各路由保持原样、不受影响。`,
      );
    } else {
      this.rulesNote.set(`「${r.group}」没有变化`);
    }
  }

  /** 勾选待加入节点池的 tag */
  readonly picked = signal<string[]>([]);
  readonly importOpen = signal(false);
  readonly exportOpen = signal(false);
  readonly importText = signal('');
  /** 暂存草稿归属的路由（共享页里直接「保存并重启」用） */
  readonly draftTarget = signal<Backend | null>(null);

  ngOnInit(): void {
    const def = this.initialBackend() ?? this.bsvc.backends()[0] ?? null;
    if (def) {
      this.nodeBackend.set(def);
      this.ruleBackend.set(def);
      void this.loadCurrentView(def);
    }
    void this.refreshAllDocs();
    void this.loadVpsList();
    void this.pool.syncFromServer().then(() => this.pool.ensureBuiltinNodes());
  }

  async loadVpsList(): Promise<void> {
    try {
      const r = await this.vpsSvc.list();
      this.vpsItems.set(r.items ?? []);
    } catch {
      // 未登录或 VPS 接口暂不可用时不阻塞共享编辑页
    }
  }

  vpsForNode(n: PoolNode): VpsItem | null {
    const list = this.vpsItems();
    const vh = String(n.vpsHost ?? '').trim();
    if (vh) return list.find((v) => v.host === vh) ?? null;
    if (n.sourceApi?.startsWith('vps:')) {
      const h = n.sourceApi.slice(4);
      return list.find((v) => v.host === h) ?? null;
    }
    return null;
  }

  goToVps(host: string, tab: 'version' | 'deploy' | 'term' = 'deploy'): void {
    this.openVps.emit({ host, tab });
  }

  async addNodeToVps(n: PoolNode): Promise<void> {
    if (this.vpsBusyId()) return;
    const built = buildVpsReqFromPoolNode(n);
    if (!built.ok || !built.req || !built.host) {
      this.note.set(`无法添加到远程 VPS：${built.reason ?? '缺少主机地址'}`);
      return;
    }
    const host = built.host;
    this.vpsBusyId.set(n.id);
    try {
      await this.loadVpsList();
      const existing = this.vpsItems().find((v) => v.host === host);
      if (existing) {
        this.pool.linkNodeToVps(n.id, host);
        if (!String(existing.nodeJson ?? '').trim()) {
          await this.vpsSvc.syncClient({ host, node: n.node, applyRemote: false });
        }
        await this.loadVpsList();
        const msg = existing.sshVerified === false
          ? `已关联到远程 VPS「${host}」（SSH 未验证，请点「⚠ VPS 未验证」前往手动配置 SSH 凭据）`
          : `已关联到已纳管的远程 VPS「${existing.name || host}」`;
        this.note.set(msg);
        this.toast.ok(msg);
        return;
      }

      const res = await this.vpsSvc.save(built.req);
      this.pool.linkNodeToVps(n.id, res.item.host);
      await this.loadVpsList();
      const msg = `已将「${n.tag}」(${res.item.host}) 添加到远程 VPS；尚未获得 SSH 连接通道，显示为「未验证」，需人工处理。`;
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      const msg = `添加到远程 VPS 失败：${errMsg(e)}`;
      this.note.set(msg);
      this.toast.error(msg);
    } finally {
      this.vpsBusyId.set(null);
    }
  }

  async pullFromVps(n: PoolNode, v: VpsItem): Promise<void> {
    if (this.vpsBusyId()) return;
    if (v.sshVerified === false) {
      this.goToVps(v.host, 'deploy');
      return;
    }
    this.vpsBusyId.set(n.id);
    try {
      const r = await this.vpsSvc.fetchClient(v.host, true);
      const up = this.pool.upsertVpsClient(v.host, r.node, r.kind);
      if (!up.ok) {
        this.note.set(`同步失败：${up.reason}`);
        return;
      }
      await this.loadVpsList();
      const msg = `已从远程 VPS「${v.name || v.host}」拉取最新配置并同步共享节点「${up.tag}」`;
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      const msg = `从 VPS 同步失败：${errMsg(e)}`;
      this.note.set(msg);
      this.toast.error(msg);
    } finally {
      this.vpsBusyId.set(null);
    }
  }

  /* ── 路由 tab ── */

  hostOf(b: Backend): string {
    return String(b.api ?? '')
      .replace(/^https?:\/\//, '')
      .replace(/\/$/, '');
  }

  /** 切到规则子页时拉一次后端规则桶（选择器要用）；订阅页拉一次已有订阅 */
  onSectionChange(sec: Section): void {
    this.section.set(sec);
    if (sec === 'rules' && !this.buckets().length) void this.loadBuckets();
    if (sec === 'subscribe' && !this.subItems().length) void this.loadSubscriptions();
    if (sec === 'subscribe' && !this.buckets().length) void this.loadBuckets();
    // 第一次进订阅页：画布为空时按当前模板（没贴就是内置默认模板）把分组铺出来
    if (sec === 'subscribe' && !this.subDraft().groups.length) this.applyTemplateGroups(true);
  }


  /* ── 子页③：订阅制作（用共享节点生成一份远程配置，存到存储里给客户端当订阅） ── */

  /** 右侧画布草稿：拖进来的节点 + 分组（含手动添加） */
  readonly subDraft = signal<ComposeDraft>(emptyDraft());
  /** 预览切换：图形 / Monaco JSON */
  readonly subView = signal<'graph' | 'json'>('graph');
  /** Monaco 里的 JSON 文本（保存时的最终产物） */
  readonly subJson = signal('');
  /** 生成结果自检：启动必失败的引用断链（红色，保存前必须修） */
  readonly subErrors = signal<string[]>([]);
  readonly subNewGroup = signal('');
  /** 左栏「＋ / 全部加入」的目标分组（点分组卡标题选中） */
  readonly subActiveGroup = signal('');
  /** 正在编辑的已有订阅名（非空 = 「就着已有订阅修改」模式，保存走覆盖） */
  readonly subEditing = signal('');
  readonly subNewGroupType = signal<'selector' | 'urltest'>('selector');
  /** 拖拽悬停落点：'canvas' | 'nodes' | 分组 tag */
  readonly subDropOver = signal('');
  readonly subName = signal('');
  /** 模板文本（空 = 内置最小模板）；本地暂存，避免每次重贴 */
  readonly subTemplate = signal(storageGet(SUB_TEMPLATE_KEY) ?? '');
  readonly subPreview = signal('');
  /** 组合出的配置对象（给竖向三层图用） */
  readonly subPreviewObj = signal<AnyObj | null>(null);
  readonly subWarnings = signal<string[]>([]);
  readonly subErr = signal('');
  readonly subSaving = signal(false);
  readonly subLoading = signal(false);
  readonly subItems = signal<SubscribeItem[]>([]);
  /** 订阅公开前缀（订阅文件所在目录） */
  readonly subBase = signal('');
  /** 规则桶公开前缀（合成 rule_set 定义时拼 .srs 用） */
  readonly subRuleBase = signal('');
  /** 最近一次保存得到的公开 URL */
  readonly subUrl = signal('');

  /** 左侧 drag 源：共享节点（仅 outbound）与共享规则 */
  readonly subLeftNodes = computed(() => this.poolNodes().filter((n) => n.kind === 'outbound'));
  readonly subLeftRules = computed(() => this.pool.rules().map((r) => ({ group: r.group, refs: r.refs ?? [] })));
  readonly subSkippedEndpoints = computed(() => this.poolNodes().filter((n) => n.kind !== 'outbound').length);
  /** 左栏第三区：规则集桶（NAS 实时清单） */
  readonly subLeftBuckets = computed(() => this.buckets());
  readonly subBucketInDraft = (name: string): boolean => this.subDraft().groups.some((g) => g.ruleSets.includes(name));
  /** 图的数据源 = 草稿（不是整池） */
  readonly subGraphNodes = computed(() => this.subDraft().nodes);
  readonly subGraphRules = computed(() => this.subDraft().groups.map((g) => ({ group: g.tag, refs: g.ruleSets })));
  /** 各分组的出口节点（配置还没生成时图里也能连出来） */
  readonly subGraphMembers = computed(() => this.subDraft().groups.map((g) => ({ group: g.tag, nodes: [...g.members] })));
  readonly subGraphSelected = computed(() => new Set(this.subDraft().nodes.map((n) => n.id)));
  /** 该节点是否已在某个分组里（左栏淡显用） */
  readonly subNodeUsed = (tag: string): boolean => this.subDraft().groups.some((g) => g.members.includes(tag));
  /** 出口引用数 = 所有分组成员数之和（同一节点被 2 个分组用 = 2 处引用） */
  readonly subGroupLinks = computed(() => this.subDraft().groups.reduce((n, g) => n + g.members.length, 0));
  readonly subInDraft = (tag: string): boolean =>
    this.subDraft().nodes.some((n) => n.tag === tag) || this.subDraft().groups.some((g) => g.tag === tag);

  /* ── 拖拽 ── */
  onSubNodeDragStart(n: PoolNode, ev: DragEvent): void {
    ev.dataTransfer?.setData('application/x-sbm-node', n.id);
    ev.dataTransfer?.setData('text/plain', n.tag);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
  }
  onSubBucketDragStart(b: BucketInfo, ev: DragEvent): void {
    ev.dataTransfer?.setData('application/x-sbm-bucket', b.name);
    ev.dataTransfer?.setData('text/plain', b.name);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
  }
  onSubRuleDragStart(r: { group: string; refs: string[] }, ev: DragEvent): void {
    ev.dataTransfer?.setData('application/x-sbm-rule', JSON.stringify(r));
    ev.dataTransfer?.setData('text/plain', r.group);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
  }
  private readSubDrag(ev: DragEvent): { nodeId?: string; rule?: { group: string; refs: string[] }; bucket?: string } {
    const dt = ev.dataTransfer;
    if (!dt) return {};
    const nid = dt.getData('application/x-sbm-node');
    if (nid) return { nodeId: nid };
    const bucket = dt.getData('application/x-sbm-bucket');
    if (bucket) return { bucket };
    const raw = dt.getData('application/x-sbm-rule');
    if (raw) {
      try { return { rule: JSON.parse(raw) as { group: string; refs: string[] } }; } catch { return {}; }
    }
    return {};
  }
  onSubCanvasDragOver(ev: DragEvent): void {
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
    this.subDropOver.set('canvas');
  }
  onSubCanvasDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.subDropOver.set('');
    const d = this.readSubDrag(ev);
    if (d.nodeId) {
      const n = this.poolNodes().find((x) => x.id === d.nodeId);
      this.subErr.set(`节点${n ? ' ' + n.tag : ''} 请拖到某个分组卡上（节点是分组的出口）；还没有分组就先用「＋ 添加分组」建一个`);
    } else if (d.rule) this.applySubRule(d.rule);
    else if (d.bucket) this.subErr.set(`规则集 ${d.bucket} 请拖到某个分组卡上（规则集属于分组）`);
  }
  onSubGroupDragOver(tag: string, ev: DragEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
    this.subDropOver.set(tag);
  }
  onSubGroupDrop(tag: string, ev: DragEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    this.subDropOver.set('');
    const d = this.readSubDrag(ev);
    if (d.nodeId) {
      const n = this.poolNodes().find((x) => x.id === d.nodeId);
      if (!n) return;
      const r = addNodeToGroup(this.subDraft(), { id: n.id, tag: n.tag, kind: n.kind, node: n.node }, tag);
      if (!r.ok) { this.subErr.set(r.reason ?? ''); return; }
      this.subDraft.set(r.draft);
      this.subActiveGroup.set(tag);
    } else if (d.rule) {
      // 规则拖到已有分组 = 并入该分组的 rule_set
      const g = this.subDraft().groups.find((x) => x.tag === tag);
      if (!g) return;
      const merged = [...new Set([...g.ruleSets, ...(d.rule.refs ?? [])])];
      this.subDraft.set({ ...this.subDraft(), groups: this.subDraft().groups.map((x) => (x.tag === tag ? { ...x, ruleSets: merged } : x)) });
    } else if (d.bucket) {
      const r = addRuleSet(this.subDraft(), tag, d.bucket);
      if (!r.ok) { this.subErr.set(r.reason ?? ''); return; }
      this.subDraft.set(r.draft);
      this.subErr.set('');
    }
    this.refreshSubPreview();
  }
  onSubDragLeave(): void {
    this.subDropOver.set('');
  }

  /* ── 草稿操作 ── */
  /** 左栏＋：把该节点加到当前选中的分组（没有分组时提示先建/先选） */
  addPoolNodeById(id: string): void {
    const n = this.poolNodes().find((x) => x.id === id);
    if (!n) return;
    const g = this.subActiveGroup();
    if (!g || !this.subDraft().groups.some((x) => x.tag === g)) {
      this.subErr.set('先点一个分组卡标题把它设为当前分组，或直接把节点拖到分组卡上');
      return;
    }
    const r = addNodeToGroup(this.subDraft(), { id: n.id, tag: n.tag, kind: n.kind, node: n.node }, g);
    if (!r.ok) { this.subErr.set(r.reason ?? ''); return; }
    this.subDraft.set(r.draft);
    this.subErr.set('');
    this.refreshSubPreview();
  }

  /** 点分组卡标题 = 选中为当前分组 */
  selectSubGroup(tag: string): void {
    this.subActiveGroup.set(this.subActiveGroup() === tag ? '' : tag);
  }
  applySubRule(rule: { group: string; refs: string[] }): void {
    const r = addRule(this.subDraft(), rule);
    if (!r.added) { this.subErr.set(r.reason ?? ''); return; }
    this.subDraft.set(r.draft);
    this.subErr.set('');
    this.refreshSubPreview();
  }
  addAllSubNodes(): void {
    const g = this.subActiveGroup();
    if (!g || !this.subDraft().groups.some((x) => x.tag === g)) {
      this.subErr.set('先点一个分组卡标题把它设为当前分组，再「全部加入」');
      return;
    }
    let draft = this.subDraft();
    for (const n of this.subLeftNodes()) draft = addNodeToGroup(draft, { id: n.id, tag: n.tag, kind: n.kind, node: n.node }, g).draft;
    this.subDraft.set(draft);
    this.subErr.set('');
    this.refreshSubPreview();
  }
  addAllSubRules(): void {
    let draft = this.subDraft();
    for (const r of this.subLeftRules()) draft = addRule(draft, r).draft;
    this.subDraft.set(draft);
    this.refreshSubPreview();
  }
  manualAddSubGroup(): void {
    const r = addGroup(this.subDraft(), this.subNewGroup(), this.subNewGroupType());
    if (!r.ok) { this.subErr.set(r.reason ?? ''); return; }
    this.subDraft.set(r.draft);
    this.subActiveGroup.set(this.subNewGroup().trim());
    this.subNewGroup.set('');
    this.subErr.set('');
    this.refreshSubPreview();
  }
  removeSubGroup(tag: string): void { this.subDraft.set(removeGroup(this.subDraft(), tag)); this.refreshSubPreview(); }
  removeSubMember(g: string, m: string): void { this.subDraft.set(removeMember(this.subDraft(), g, m)); this.refreshSubPreview(); }
  removeSubRuleSet(g: string, b: string): void { this.subDraft.set(removeRuleSet(this.subDraft(), g, b)); this.refreshSubPreview(); }
  setSubGroupType(g: string, t: string): void {
    this.subDraft.set(setGroupType(this.subDraft(), g, t === 'urltest' ? 'urltest' : 'selector'));
    this.refreshSubPreview();
  }
  clearSubDraft(): void { this.subDraft.set(emptyDraft()); this.refreshSubPreview(); }

  randomSubNameInput(): void {
    this.subName.set(randomSubscribeName(16));
    this.subErr.set('');
    this.subUrl.set('');
  }

  onSubTemplateInput(v: string): void {
    this.subTemplate.set(v);
    storageSetJson(SUB_TEMPLATE_KEY, v);
    this.subErr.set('');
    this.refreshSubPreview();
    // 换了模板：立刻按模板把画布缺的分组补出来（否则模板 route 里的出口会被丢弃，画布/预览也不更新）
    if (v.trim()) this.applyTemplateGroups(true);
  }

  async importSubTemplate(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const r = templateFromJson(text);
      if (!r.ok || !r.template) {
        this.subErr.set(`模板不可用：${r.reason ?? '解析失败'}`);
        return;
      }
      const hasGroups = this.subDraft().groups.length > 0;
      const clear = hasGroups
        ? await this.ui.ask({
            title: `导入「${file.name}」：要清空当前画布吗？`,
            body: '清空：只保留新模板里的分组（画布上现有的分组与拖入的节点都会被丢弃）。\n不清空：把新模板里缺的分组补进来，已有分组与你的改动保留。',
            okText: '清空并导入',
            cancelText: '不清空，只补分组',
          })
        : false;
      if (clear) {
        this.subDraft.set(emptyDraft());
        this.subActiveGroup.set('');
      }
      const before = this.subDraft().groups.length;
      this.onSubTemplateInput(text); // 内部会按模板自动补分组
      this.subErr.set('');
      const addedGroups = this.subDraft().groups.length - before;
      this.toast.ok(
        addedGroups
          ? `已导入模板（${file.name}）：${clear ? '清空后' : ''}补上 ${addedGroups} 个分组`
          : `已导入模板（${file.name}）：分组都已存在`,
      );
    } catch (e) {
      this.subErr.set(`读取模板失败：${errMsg(e)}`);
    }
  }

  resetSubTemplate(): void {
    this.onSubTemplateInput('');
    this.toast.ok('已恢复内置最小模板');
  }

  onSubTemplateSelect(v: string): void {
    if (v === 'builtin') {
      if (this.subTemplate().trim()) this.resetSubTemplate();
      return;
    }
    if (!this.subTemplate().trim()) {
      this.subErr.set('已切到自定义模板：请点「导入 JSON」或切到 JSON 视图粘贴');
    }
  }

  /** 当前模板对象：空文本用内置最小模板，否则解析用户模板 */
  private subTemplateObj(): { ok: boolean; template?: Record<string, unknown>; reason?: string } {
    const text = this.subTemplate().trim();
    if (!text) return { ok: true, template: structuredClone(EMPTY_TEMPLATE) };
    return templateFromJson(text);
  }

  /** 组合草稿 → 配置；同步图与 Monaco 文本 */
  private refreshSubPreview(): void {
    const tpl = this.subTemplateObj();
    if (!tpl.ok || !tpl.template) {
      this.subPreviewObj.set(null);
      this.subWarnings.set([]);
      this.subErrors.set([]);
      return;
    }
    const r = composeSubscribeConfig(tpl.template as AnyObj, this.subDraft(), this.subRuleBase() || undefined);
    this.subPreviewObj.set(r.ok && r.config ? r.config : null);
    this.subWarnings.set(r.warnings ?? []);
    if (r.ok && r.config) {
      const text = JSON.stringify(r.config, null, 2);
      this.subJson.set(text);
      this.subPreview.set(text);
      // 能生成 ≠ 能启动：把 rule_set / 出站 / dns 的引用断链提前查出来显示
      const v = validateSubscribeConfig(r.config);
      this.subErrors.set(v.errors);
      if (v.warnings.length) this.subWarnings.update((w) => [...w, ...v.warnings]);
    } else {
      this.subErrors.set([]);
    }
  }

  buildSubPreview(): void {
    this.subErr.set('');
    this.subUrl.set('');
    this.refreshSubPreview();
    if (!this.subPreviewObj()) this.subErr.set('组合失败：检查模板与分组');
  }

  /** Monaco 编辑：JSON 文本即最终产物（图仍按草稿画） */
  onSubJsonChange(v: string): void {
    this.subJson.set(v);
    this.subPreview.set(v);
  }

  async saveSubscription(overwrite: boolean): Promise<void> {
    if (this.subSaving()) return;
    this.subErr.set('');
    const name = this.subName().trim();
    const nameCheck = validateSubscribeName(name);
    if (!nameCheck.ok) {
      this.subErr.set(nameCheck.reason ?? '名字不合法');
      return;
    }
    let config: unknown;
    try {
      config = JSON.parse(this.subJson() || '{}');
    } catch (e) {
      this.subErr.set(`JSON 不合法：${errMsg(e)}`);
      return;
    }
    if (!config || typeof config !== 'object' || !Array.isArray((config as AnyObj)['outbounds'])) {
      this.subErr.set('配置缺少 outbounds：先拖节点/分组或生成预览');
      return;
    }
    this.subSaving.set(true);
    try {
      const ow = this.subSaveOverwrite(overwrite);
      const res = await this.subs.save({ name, config, overwrite: ow });
      this.subUrl.set(res.url);
      this.subEditing.set(res.name);
      this.toast.ok(ow ? `已覆盖订阅「${res.name}」` : `已创建订阅「${res.name}」`);
      await this.loadSubscriptions();
    } catch (e) {
      this.subErr.set(`保存失败：${errMsg(e)}`);
    } finally {
      this.subSaving.set(false);
    }
  }

  /** 共享池里的节点 tag（判定成员是不是真实可用的共享节点） */
  readonly subPoolNodeTags = computed(() => new Set(this.poolNodes().map((n) => n.tag)));
  /** 存储里已有的规则桶名（判定规则集是否存在） */
  private readonly bucketNames = computed(() => new Set(this.buckets().map((b) => b.name)));
  /** 模板里 rule_set 定义的 tag → type（local 的不需要存储文件） */
  private readonly templateRuleSetDefs = computed<Map<string, string>>(() => {
    const tpl = this.subTemplateObj();
    if (!tpl.ok || !tpl.template) return new Map();
    const cfg = tpl.template as AnyObj;
    const route = (cfg['route'] as AnyObj | undefined) ?? {};
    const defs = Array.isArray(route['rule_set']) ? (route['rule_set'] as AnyObj[]) : [];
    return new Map(defs.map((d) => [String(d['tag'] ?? ''), String(d['type'] ?? 'remote')]));
  });

  /** 模板里的内建出站 tag（DIRECT / REJECT / dns 等）：它们本来就合法，不算缺节点 */
  readonly templateBuiltinTags = computed<Set<string>>(() => {
    const tpl = this.subTemplateObj();
    if (!tpl.ok || !tpl.template) return new Set();
    const cfg = tpl.template as AnyObj;
    const obs = Array.isArray(cfg['outbounds']) ? (cfg['outbounds'] as AnyObj[]) : [];
    return new Set(
      obs
        .filter((o) => ['direct', 'block', 'dns'].includes(String(o['type'] ?? '').toLowerCase()))
        .map((o) => String(o['tag'] ?? ''))
        .filter(Boolean),
    );
  });

  /** 画布上「找不到对应节点/分组」的成员 tag（红色） */
  readonly subMissingNodes = computed<Set<string>>(() => {
    const draft = this.subDraft();
    const groupTags = new Set(draft.groups.map((g) => g.tag));
    const nodeTags = new Set(draft.nodes.map((n) => n.tag));
    const builtin = this.templateBuiltinTags();
    const out = new Set<string>();
    for (const g of draft.groups) {
      for (const m of g.members) {
        if (groupTags.has(m) || nodeTags.has(m) || builtin.has(m)) continue;
        out.add(m);
      }
    }
    return out;
  });

  /** 画布上「存储里没有」的规则集 tag（红色）：local 定义不需要文件，其余要在桶清单里 */
  readonly subMissingBuckets = computed<Set<string>>(() => {
    const buckets = this.bucketNames();
    const defs = this.templateRuleSetDefs();
    const out = new Set<string>();
    for (const g of this.subDraft().groups) {
      for (const b of g.ruleSets) {
        const type = defs.get(b);
        if (type === 'local') continue; // 模板自带本地规则集，不依赖存储
        if (!buckets.has(b)) out.add(b);
      }
    }
    return out;
  });

  /** 成员是否缺失（模板里被引用但画布/共享池里没有） */
  readonly subNodeMissing = (tag: string): boolean => this.subMissingNodes().has(tag);
  /** 规则集是否缺失（存储里没有对应桶） */
  readonly subBucketMissing = (tag: string): boolean => this.subMissingBuckets().has(tag);

  /**
   * 按当前模板把缺的分组补进画布（模板 route 里用到的出口不会再被丢弃）。
   * 组员能对上共享节点的自动落成节点定义；对不上的保留并标红，等用户拖节点替换。
   */
  applyTemplateGroups(quiet = false): { groups: number; nodes: number } {
    const tpl = this.subTemplateObj();
    if (!tpl.ok || !tpl.template) {
      if (!quiet) this.subErr.set(tpl.reason ?? '模板不可用');
      return { groups: 0, nodes: 0 };
    }
    const r = mergeTemplateGroups(this.subDraft(), tpl.template as AnyObj, this.poolNodes());
    if (!r.addedGroups.length) {
      if (!quiet) this.toast.ok('模板里的分组都已经在画布上了');
      return { groups: 0, nodes: 0 };
    }
    this.subDraft.set(r.draft);
    this.subErr.set('');
    this.refreshSubPreview();
    if (!quiet) {
      this.toast.ok(`已按模板补上 ${r.addedGroups.length} 个分组${r.addedNodes.length ? `（含 ${r.addedNodes.length} 个共享节点）` : ''}`);
    }
    return { groups: r.addedGroups.length, nodes: r.addedNodes.length };
  }

  /** 把一份已保存的订阅读回画布（模板 = 它本身，节点/分组/规则集按配置反推） */
  async loadSubscriptionForEdit(item: SubscribeItem): Promise<void> {
    this.subErr.set('');
    try {
      const cfg = (await this.subs.content(item.name)) as AnyObj;
      if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg['outbounds'])) {
        this.subErr.set(`「${item.name}」内容不是合法配置（缺 outbounds）`);
        return;
      }
      const text = JSON.stringify(cfg, null, 2);
      // 同源：文件里的节点定义是当时的快照，池里有的同名节点以池为准（避免把旧值再写回去）；
      // 池里没有的节点只保留在分组成员里，画布按「缺失」标红，生成时也不会被写进订阅。
      const base = draftFromConfig(cfg, { poolNodeTags: this.subPoolNodeTags() });
      const applied = applyPoolToDraft(base.draft, this.poolNodes());
      const r = { draft: applied.draft, warnings: base.warnings };
      // 模板就用这份配置：route/dns/inbounds/非 rule_set 规则都原样保留，画布只接管出站与 rule_set 路由
      this.subTemplate.set(text);
      storageSetJson(SUB_TEMPLATE_KEY, text);
      this.subDraft.set(r.draft);
      this.subEditing.set(item.name);
      this.subName.set(item.name);
      this.subActiveGroup.set(r.draft.groups[0]?.tag ?? '');
      this.subView.set('graph');
      this.subWarnings.set(r.warnings);
      this.refreshSubPreview();
      const note = applied.refreshed ? `，节点定义已按共享池刷新 ${applied.refreshed} 个` : '';
      const miss = applied.missing.length ? `；池里没有：${applied.missing.join('、')}` : '';
      this.toast.ok(`已载入订阅「${item.name}」${note}${miss}，改完点「保存修改」覆盖它`);
    } catch (e) {
      this.subErr.set(`载入订阅失败：${errMsg(e)}`);
    }
  }

  /** 「＋ 新建」：清掉当前草稿与模板，用内置默认模板重新开始 */
  newSubscription(): void {
    this.subEditing.set('');
    this.subName.set('');
    this.subUrl.set('');
    this.subErr.set('');
    this.subWarnings.set([]);
    this.subTemplate.set('');
    storageSetJson(SUB_TEMPLATE_KEY, '');
    this.subDraft.set(emptyDraft());
    this.subActiveGroup.set('');
    this.subView.set('graph');
    // 内置默认模板自带 🚀 节点选择 分组，铺到画布上，免得看着还是空的
    this.applyTemplateGroups(true);
    this.refreshSubPreview();
    this.toast.ok('已新建：内置默认模板 + 空画布');
  }

  /**
   * 把一份已有订阅的配置设为当前模板（反推分组铺到画布，后续新建订阅都用它当骨架）。
   */
  async useSubscriptionAsTemplate(item: SubscribeItem): Promise<void> {
    this.subErr.set('');
    try {
      const cfg = (await this.subs.content(item.name)) as AnyObj;
      if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg['outbounds'])) {
        this.subErr.set(`「${item.name}」内容不是合法配置（缺 outbounds）`);
        return;
      }
      const text = JSON.stringify(cfg, null, 2);
      this.onSubTemplateInput(text); // 设模板 + 自动按模板补分组
      this.subErr.set('');
      this.toast.ok(`已把订阅「${item.name}」设为模板：${this.subDraft().groups.length} 个分组，可在模板里查看/替换`);
    } catch (e) {
      this.subErr.set(`设为模板失败：${errMsg(e)}`);
    }
  }

  /** 把当前画布合成出来的配置直接设为模板（还没保存成订阅时用） */
  usePreviewAsTemplate(): void {
    const text = this.subJson().trim();
    if (!text) {
      this.toast.error('预览还是空的：先往画布上拖节点/分组');
      return;
    }
    this.onSubTemplateInput(text);
    this.toast.ok(`已用当前配置当模板（${this.subTemplate().length} 字符，${this.subDraft().groups.length} 个分组）`);
  }

  /** 退出编辑模式，回到「新建订阅」 */
  exitSubEditing(): void {
    this.subEditing.set('');
    this.subName.set('');
    this.subUrl.set('');
    this.subErr.set('');
  }

  /** 保存：编辑模式下一律覆盖同名，新建时按参数决定 */
  private subSaveOverwrite(overwrite: boolean): boolean {
    return overwrite || (!!this.subEditing() && this.subEditing() === this.subName().trim());
  }

  async loadSubscriptions(): Promise<void> {
    if (this.subLoading()) return;
    this.subLoading.set(true);
    try {
      const res = await this.subs.list();
      this.subItems.set(res.items ?? []);
      this.subBase.set(res.base ?? '');
      this.subRuleBase.set(res.ruleBase ?? '');
    } catch (e) {
      this.subErr.set(`读取订阅列表失败：${errMsg(e)}`);
    } finally {
      this.subLoading.set(false);
    }
  }

  async removeSubscription(item: SubscribeItem): Promise<void> {
    const ok = await this.ui.ask({
      title: `删除订阅「${item.name}」？`,
      body: '会从存储里删掉这份远程配置；已经用这个 URL 的客户端会拉取失败。',
      okText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.subs.remove(item.name);
      this.toast.ok(`已删除订阅「${item.name}」`);
      if (this.subUrl() === item.url) this.subUrl.set('');
      await this.loadSubscriptions();
    } catch (e) {
      this.subErr.set(`删除失败：${errMsg(e)}`);
    }
  }

  async copySubPreview(): Promise<void> {
    const ok = await copyText(this.subPreview());
    if (!ok) {
      this.toast.error('无法写入剪贴板，请展开 JSON 手动复制');
      return;
    }
    this.toast.ok('已复制生成的配置 JSON');
  }

  async copySubUrl(url: string): Promise<void> {
    const ok = await copyText(url);
    if (!ok) {
      this.toast.error('无法写入剪贴板，请手动复制地址');
      return;
    }
    this.toast.ok('已复制订阅地址');
  }

  /** 把已有订阅的名字填进「名称」框，便于覆盖重存 */
  reuseSubName(name: string): void {
    this.subName.set(name);
    this.subErr.set('');
    this.subUrl.set('');
  }

  /* ── 拉配置（带缓存 / 超时 / 防串台） ── */

  private withTimeout<T>(p: Promise<T>, ms = 12000): Promise<T> {
    return Promise.race([
      p,
      new Promise<T>((_, reject) => setTimeout(() => reject(new Error('读取配置超时（路由不可达？）')), ms)),
    ]);
  }

  private fetchDoc(b: Backend): Promise<ConfigDoc | null> {
    const key = b.api;
    const hit = this.docs.get(key);
    if (hit) return Promise.resolve(hit);
    const inflight = this.loads.get(key);
    if (inflight) return inflight;
    const p = this.withTimeout(this.router.config(b))
      .then((res) => {
        const doc = parseConfig(res.config);
        this.docs.set(key, doc);
        return doc;
      })
      .catch((e) => {
        this.loads.delete(key);
        throw e;
      })
      .finally(() => this.loads.delete(key));
    this.loads.set(key, p);
    return p;
  }

  /** 加载当前子页选中路由的视图，并更新顶部刷新按钮状态 */
  async loadCurrentView(b = this.section() === 'nodes' ? this.nodeBackend() : this.ruleBackend()): Promise<void> {
    if (!b) return;
    this.refreshing.set(true);
    try {
      await this.loadRouterView(b);
    } finally {
      this.refreshing.set(false);
    }
  }

  reload(): void {
    const b = this.section() === 'nodes' ? this.nodeBackend() : this.ruleBackend();
    if (b) this.docs.delete(b.api);
    void this.loadCurrentView(b);
    void this.loadVpsList();
    void this.pool.syncFromServer();
  }

  /* ── ① 共享节点池 ── */

  /** 树里某一行被操作时：把它所属的路由设为「当前路由」，后续加入/拖拽都落到它上面 */
  focusRouter(b: Backend): void {
    if (this.nodeBackend()?.api !== b.api) {
      this.nodeBackend.set(b);
      this.ruleBackend.set(b);
      this.picked.set([]);
    }
  }

  togglePick(tag: string, on: boolean): void {
    // 已在共享池里的（同配置）不允许再勾选
    const row = this.src().find((r) => r.tag === tag);
    if (on && row && this.isShared(row)) {
      this.note.set(`「${tag}」的配置已经在共享池里了（标记 share），不用重复加入`);
      return;
    }
    this.picked.update((list) => (on ? [...new Set([...list, tag])] : list.filter((x) => x !== tag)));
  }

  isPicked(tag: string): boolean {
    return this.picked().includes(tag);
  }

  private addTags(tags: string[]): void {
    const b = this.nodeBackend();
    if (!b) return;
    const source = { api: b.api, name: b.name || b.api };
    const byTag = new Map(this.src().map((r) => [r.tag, r]));
    let added = 0;
    let dup = 0;
    const bad: string[] = [];
    for (const t of tags) {
      const row = byTag.get(t);
      if (!row) continue;
      const res = this.pool.addNode(source, row.raw, row.kind);
      if (!res.ok) bad.push(`${t}（${res.reason}）`);
      else if (res.dup) dup += 1;
      else added += 1;
    }
    this.picked.set([]);
    this.note.set(
      [added ? `已加入 ${added} 个` : '', dup ? `更新 ${dup} 个` : '', bad.length ? `跳过 ${bad.join('、')}` : '']
        .filter(Boolean)
        .join(' · ') || '没有变化',
    );
  }

  addPicked(): void {
    const shared = new Set(this.src().filter((r) => this.isShared(r)).map((r) => r.tag));
    this.addTags(this.picked().filter((t) => !shared.has(t)));
  }

  onDragStart(node: SourceNode, ev: DragEvent): void {
    if (this.isShared(node)) {
      ev.preventDefault();
      this.note.set(`「${node.tag}」的配置已经在共享池里了（标记 share），不用重复拖入`);
      return;
    }
    ev.dataTransfer?.setData('text/plain', node.tag);
    this.dragTag.set(node.tag);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
  }

  readonly dragTag = signal<string | null>(null);
  readonly over = signal(false);

  onDragOver(ev: DragEvent): void {
    if (!this.dragTag()) return;
    ev.preventDefault();
    this.over.set(true);
  }

  onDragLeave(): void {
    this.over.set(false);
  }

  onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.over.set(false);
    const tag = this.dragTag() ?? ev.dataTransfer?.getData('text/plain') ?? '';
    this.dragTag.set(null);
    if (tag) this.addTags([tag]);
  }

  /* ── 池条目：拖动覆盖同名节点 / 编辑 ── */

  readonly editingVps = computed(() => {
    const id = this.editingId();
    if (!id) return null;
    const item = this.pool.nodes().find((n) => n.id === id);
    return item ? this.vpsForNode(item) : null;
  });

  startEdit(item: PoolNode): void {
    this.editingId.set(item.id);
    this.editErr.set('');
    this.editText.set(JSON.stringify(item.node, null, 2));
    this.syncRemoteOnEdit.set(true);
  }

  cancelEdit(): void {
    this.editingId.set(null);
    this.editErr.set('');
    this.editText.set('');
  }

  async saveEdit(): Promise<void> {
    const id = this.editingId();
    if (!id) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.editText());
    } catch (e) {
      this.editErr.set(`JSON 语法错误：${(e as Error).message}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.editErr.set('节点必须是一个 JSON 对象');
      return;
    }
    const obj = parsed as AnyObj;
    const cur = this.pool.nodes().find((n) => n.id === id);
    const linkedVps = cur ? this.vpsForNode(cur) : null;
    const res = this.pool.updateNode(id, obj);
    if (!res.ok) {
      this.editErr.set(res.reason ?? '保存失败');
      return;
    }
    this.cancelEdit();
    if (!linkedVps) {
      this.note.set('共享节点已更新（池内条目已替换）');
      return;
    }
    const canApplyRemote = linkedVps.sshVerified !== false && String(obj['type'] ?? '') === 'masque-client' && this.syncRemoteOnEdit();
    try {
      const sr = await this.vpsSvc.syncClient({ host: linkedVps.host, node: obj, applyRemote: canApplyRemote });
      await this.loadVpsList();
      const msg = sr.remoteSynced
        ? (sr.note || `共享节点已更新，并同步更新了 VPS「${linkedVps.name || linkedVps.host}」服务端`)
        : `共享节点已更新，并已同步到 VPS「${linkedVps.name || linkedVps.host}」台账`;
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      const msg = `共享节点已保存到池中，但同步到 VPS 失败：${errMsg(e)}`;
      this.note.set(msg);
      this.toast.error(msg);
      void this.loadVpsList();
    }
  }

  onPoolDragStart(item: PoolNode, ev: DragEvent): void {
    ev.dataTransfer?.setData('text/plain', item.tag);
    this.dragPoolId.set(item.id);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
  }

  /** 拖动结束（含在空白处松手 / ESC 取消）：清掉落点状态，别让整棵树一直停在「不可落」样式 */
  onPoolDragEnd(): void {
    this.dragPoolId.set(null);
    this.overRow.set(null);
  }

  /** 正在拖的池条目（null = 没在拖池条目） */
  readonly dragPoolItem = computed<PoolNode | null>(() => {
    const id = this.dragPoolId();
    return id ? (this.pool.nodes().find((n) => n.id === id) ?? null) : null;
  });

  /**
   * 池条目落到这一行的模式：
   *   'same' = 完全同名（直接覆盖）；'like' = 同服务器同端口但 tag 不同（先确认再覆盖）；null = 不能落。
   */
  private dropModeOn(item: PoolNode, n: SourceNode): 'same' | 'like' | null {
    if (item.tag === n.tag) return item.kind === n.kind ? 'same' : null;
    return looksLikeSameNode(
      { tag: item.tag, node: item.node, kind: item.kind },
      { tag: n.tag, node: n.raw, kind: n.kind },
    )
      ? 'like'
      : null;
  }

  /** 这一行当前是不是落点（模板用）：'same' 绿框 / 'like' 琥珀框 */
  rowOver(b: Backend, n: SourceNode): 'same' | 'like' | null {
    const o = this.overRow();
    return o && o.key === this.viewKey(b.api, n.tag) ? o.mode : null;
  }

  /** 拖池条目时这一行能不能接（模板给「不可落」样式用） */
  rowAccepts(n: SourceNode): boolean {
    const item = this.dragPoolItem();
    return !!item && this.dropModeOn(item, n) !== null;
  }

  onRowDragOver(b: Backend, n: SourceNode, ev: DragEvent): void {
    const item = this.dragPoolItem();
    if (!item) return;
    ev.stopPropagation();
    const mode = this.dropModeOn(item, n);
    if (!mode) {
      // 不能落：不 preventDefault（浏览器显示禁止光标），也不高亮——避免「高亮了却拒绝」
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none';
      if (this.overRow()) this.overRow.set(null);
      return;
    }
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
    const key = this.viewKey(b.api, n.tag);
    const cur = this.overRow();
    if (cur?.key !== key || cur?.mode !== mode) this.overRow.set({ key, mode });
  }

  onRowDragLeave(b: Backend, n: SourceNode): void {
    const cur = this.overRow();
    if (cur?.key === this.viewKey(b.api, n.tag)) this.overRow.set(null);
  }

  /** 不能落时的原因（尽量说清「为什么」和「该拖到哪」） */
  private noDropReason(item: PoolNode, b: Backend, n: SourceNode): string {
    if (item.tag === n.tag) {
      const a = item.kind === 'endpoint' ? 'endpoints' : '普通出站';
      const c = n.kind === 'endpoint' ? 'endpoints' : '普通出站';
      return `「${n.tag}」两边类型不同：池里是 ${a}，这行是 ${c}，不能覆盖`;
    }
    const near = this.nodesOf(b.api).find((x) =>
      looksLikeSameNode({ tag: item.tag, node: item.node, kind: item.kind }, { tag: x.tag, node: x.raw, kind: x.kind }),
    );
    if (near) {
      return `池里「${item.tag}」与这行「${n.tag}」不是同一台服务器：这台路由上接近的是「${near.tag}」，拖到那一行会先问你确认`;
    }
    return `「${b.name || b.api}」上没有「${item.tag}」这个节点：共享池只覆盖已有节点、不会新增 —— 要新增请先去「配置」页加节点，再回来共享`;
  }

  /** 池条目落到某台路由的标题行 / 树上空白处：解释落点，而不是静默无反应 */
  private explainRouterDrop(b: Backend, item: PoolNode): string {
    const list = this.nodesOf(b.api);
    if (list.some((x) => x.tag === item.tag)) {
      return `要覆盖到「${b.name || b.api}」，请拖到它展开后的「${item.tag}」那一行（落点只能精确到节点行）`;
    }
    const like = list.find((x) =>
      looksLikeSameNode({ tag: item.tag, node: item.node, kind: item.kind }, { tag: x.tag, node: x.raw, kind: x.kind }),
    );
    if (like) {
      return `「${b.name || b.api}」上没有「${item.tag}」，但「${like.tag}」同服务器同端口 —— 拖到那一行会先问你确认覆盖`;
    }
    return `「${b.name || b.api}」上没有「${item.tag}」：共享池只覆盖已有节点、不会新增（要新增请先去「配置」页加节点）`;
  }

  onRouterHeaderDragOver(ev: DragEvent): void {
    if (!this.dragPoolId()) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none';
  }

  onRouterHeaderDrop(b: Backend, ev: DragEvent): void {
    ev.preventDefault();
    ev.stopPropagation();
    const item = this.dragPoolItem();
    this.dragPoolId.set(null);
    this.overRow.set(null);
    if (item) this.note.set(this.explainRouterDrop(b, item));
  }

  onTreeDragOver(ev: DragEvent): void {
    if (!this.dragPoolId()) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none';
  }

  onTreeDrop(ev: DragEvent): void {
    if (!this.dragPoolId()) return;
    ev.preventDefault();
    const item = this.dragPoolItem();
    this.dragPoolId.set(null);
    this.overRow.set(null);
    if (item) this.note.set(`拖到具体节点行上才会覆盖：先展开目标路由，把「${item.tag}」拖到同名（或同服务器同端口）的那一行`);
  }

  /** 池里的节点拖到左栏某个节点行上：同名直接覆盖；近似名先确认（tag/位置沿用目标行，不新增节点） */
  async onRowDrop(b: Backend, n: SourceNode, ev: DragEvent): Promise<void> {
    ev.preventDefault();
    ev.stopPropagation();
    this.overRow.set(null);
    const id = this.dragPoolId();
    this.dragPoolId.set(null);
    if (!id) return;
    const item = this.pool.nodes().find((x) => x.id === id);
    if (!item) return;
    const targetTag = n.tag;
    const mode = this.dropModeOn(item, n);
    if (!mode) {
      this.note.set(this.noDropReason(item, b, n));
      return;
    }
    if (mode === 'like') {
      const ok = await this.ui.ask({
        title: `池里「${item.tag}」看起来就是这行的「${targetTag}」`,
        body: `两者同类型、同服务器、同端口，只是 tag 不同（常见于改名）。要把池里的配置覆盖到「${targetTag}」上吗？tag 保持「${targetTag}」不变。`,
        okText: '覆盖它',
      });
      if (!ok) {
        this.note.set('已取消覆盖');
        return;
      }
    }
    // 草稿是全局单份：同一台路由可继续叠改，换路由必须先保存/丢弃（提示里点明是哪一台）
    const draftBackend = this.draftSvc.backend();
    if (this.draftSvc.dirty() && draftBackend?.api !== b.api) {
      this.note.set(
        `「${draftBackend?.name || draftBackend?.api || '另一台路由'}」上还有未保存的草稿：先「保存并重启」或「丢弃」，再来改「${b.name || b.api}」`,
      );
      return;
    }
    this.note.set('覆盖中…');
    try {
      if (!this.draftSvc.dirty()) await this.draftSvc.load(b);
      const srcDoc = this.draftSvc.draft() ?? this.draftSvc.baseDoc();
      if (!srcDoc) {
        this.note.set(this.draftSvc.error() || '目标路由配置读不出来');
        return;
      }
      const doc: ConfigDoc = structuredClone(srcDoc);
      const res = replaceSameNameNode(doc, item, targetTag, { allowDifferentTag: mode === 'like' });
      if (!res.ok) {
        this.note.set(`未覆盖：${res.reason}`);
        return;
      }
      this.draftSvc.stage(doc);
      this.draftTarget.set(b);
      const extra = mode === 'like' ? `（池里叫「${item.tag}」，tag 沿用目标行的「${targetTag}」）` : '';
      this.note.set(
        `已用共享池里「${item.tag}」的配置覆盖 ${b.name || b.api} 的「${targetTag}」${extra} → 点上面的「保存并重启」写回路由`,
      );
    } catch (e) {
      this.note.set(errMsg(e));
    }
  }

  remove(id: string): void {
    this.pool.removeNode(id);
    this.note.set('已从共享池移除');
  }

  async clearAll(): Promise<void> {
    const ok = await this.ui.ask({
      title: '清空共享节点池？',
      body: `确定清空共享节点池里的全部 ${this.total()} 个节点？规则池不受影响。`,
      okText: '清空',
      danger: true,
    });
    if (!ok) return;
    this.pool.clearNodes();
    this.note.set('共享节点池已清空');
  }

  openExport(): void {
    this.exportOpen.set(true);
    this.importOpen.set(false);
    this.importText.set(this.pool.exportJson());
  }

  openImport(): void {
    this.importOpen.set(true);
    this.exportOpen.set(false);
  }

  async doExport(): Promise<void> {
    const ok = await copyText(this.pool.exportJson());
    this.note.set(ok ? '已复制到剪贴板（也可以直接复制下面的文本）' : '复制失败，请手动全选复制下面的文本');
  }

  doImport(): void {
    const res = this.pool.importJson(this.importText());
    this.note.set(res.ok ? `导入完成：新增 ${res.added} 个` : `导入失败：${res.error}`);
    if (res.ok) {
      this.importOpen.set(false);
      this.importText.set('');
    }
  }

  /* ── ② 共享规则池 ── */

  onGroupDragStart(b: Backend, row: { group: string; refs: string[] }, ev: DragEvent): void {
    ev.dataTransfer?.setData('text/plain', row.group);
    this.dragGroup.set({ api: b.api, group: row.group, refs: row.refs });
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
  }

  /** 正在被拖的组：连同它来自哪台路由、行上显示的那份 refs（行就是按这台路由的配置渲染的，直接用它） */
  readonly dragGroup = signal<{ api: string; group: string; refs: string[] } | null>(null);
  readonly overRules = signal(false);

  onRulesDragOver(ev: DragEvent): void {
    if (!this.dragGroup()) return;
    ev.preventDefault();
    this.overRules.set(true);
  }

  onRulesDragLeave(): void {
    this.overRules.set(false);
  }

  onRulesDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.overRules.set(false);
    const d = this.dragGroup();
    this.dragGroup.set(null);
    const plain = ev.dataTransfer?.getData('text/plain') ?? '';
    if (d) {
      const src = this.backends().find((x) => x.api === d.api) ?? null;
      if (src) this.addGroupToPool(src, d.group, d.refs);
    } else if (plain) {
      // 外部拖入（没有来源信息）：按当前路由兜底，refs 从它的视图里取
      const b = this.ruleBackend();
      if (b) this.addGroupToPool(b, plain);
    }
  }

  /**
   * 把某台路由上的一个组加入共享规则池。
   *
   * 必须按「这行来自哪台路由」取 refs，不能用 ruleDoc()：那是「最后一次展开的路由」的文档，
   * 多台同时展开时，在甲的行上点「＋」会拿到乙的配置算 refs，随后「应用到全部」把错的 refs 推到每台路由。
   * refs 优先用行上显示的那份（它就是从这台路由的配置渲染出来的）；没给再从该路由的缓存文档算。
   */
  addGroupToPool(b: Backend, group: string, refs?: string[]): void {
    if (!refs) {
      const view = this.viewOf(b.api).groups.find((g) => g.group === group);
      refs = view?.refs;
    }
    if (!refs) {
      this.rulesNote.set(`规则池：跳过「${group}」· 这台路由上没有这个组或它没挂规则集`);
      return;
    }
    const res = this.pool.addRuleGroup(group, refs, { api: b.api, name: b.name || b.api });
    this.rulesNote.set(
      res.ok
        ? `规则池：${res.dup ? '已更新' : '已加入'}「${group}」→ ${refs.length} 个规则集（状态：未应用）`
        : `规则池：跳过「${group}」· ${res.reason}`,
    );
    if (res.ok) void this.refreshAllDocs();
  }

  /** 读全部后端的配置（规则池要跨所有路由判断「已应用」） */
  async refreshAllDocs(force = false): Promise<void> {
    const list = this.backends();
    const next: Record<string, ConfigDoc | null> = { ...this.allDocs() };
    // force 的语义是「真去路由上重读」：必须先把每台的文档缓存丢掉，否则 fetchDoc 仍命中
    // apply 之前的旧配置，批量应用弹窗报「✓ 成功」而列表还显示「未应用 / 漂移」。
    if (force) for (const b of list) this.docs.delete(b.api);
    await Promise.all(
      list.map(async (b) => {
        if (!force && next[b.api]) return;
        try {
          next[b.api] = await this.fetchDoc(b);
        } catch {
          next[b.api] = null;
        }
      }),
    );
    this.allDocs.set(next);
  }

  /** 某条规则在各路由上的状态文字 */
  statusText(r: PoolRules): string {
    const st = this.ruleStatus()[r.id];
    if (!st) return '未应用';
    if (Object.keys(this.allDocs()).length === 0) return '正在核对各路由配置…';
    const used = st.per.filter((p) => p.hasOutbound || p.err);
    if (!used.length) return '未应用（没有路由有这个组名）';
    const unknown = unknownRouters(st.per);
    const bad = driftedRouters(st.per);
    if (!bad.length && unknown.length) return `已应用到 ${used.length - unknown.length} 台 · ${unknown.map((p) => p.name).join('、')} 没核对到`;
    if (!bad.length) return `已应用 · ${used.length} 台路由一致`;
    return `未应用 · ${bad.map((p) => p.name).join('、')} 未一致` + (unknown.length ? `（${unknown.map((p) => p.name).join('、')} 没核对到）` : '');
  }

  addGroupRow(b: Backend, row: { group: string; refs: string[] }): void {
    this.addGroupToPool(b, row.group, row.refs);
  }

  async saveDraft(): Promise<void> {
    const b = this.draftTarget() ?? this.ruleBackend();
    if (!b) return;
    const setBoth = (msg: string): void => {
      this.rulesNote.set(msg);
      this.note.set(msg);
    };
    setBoth('保存中（备份 → 校验 → 替换 → 重启）…');
    await this.draftSvc.save(b);
    if (this.draftSvc.warn()) {
      setBoth(`⚠ ${this.draftSvc.warn()}`);
    } else if (this.draftSvc.needCreds()) {
      setBoth(`✗ ${this.draftSvc.error()}（先到「配置」页保存一次录入凭据）`);
    } else if (this.draftSvc.error()) {
      setBoth(`✗ ${this.draftSvc.error()}`);
    } else {
      setBoth(`✓ 已保存并重启 ${b.name || b.api}；草稿已清空`);
      this.draftTarget.set(null);
      this.docs.delete(b.api);
      this.allDocs.update((m) => ({ ...m, [b.api]: null }));
      await this.loadCurrentView(this.ruleBackend());
      await this.refreshAllDocs(true);
    }
  }

  async discardDraft(): Promise<void> {
    const b = this.draftTarget() ?? this.ruleBackend();
    this.draftTarget.set(null);
    this.rulesNote.set('已丢弃暂存修改');
    this.note.set('已丢弃暂存修改');
    if (b) await this.draftSvc.load(b);
  }
}
