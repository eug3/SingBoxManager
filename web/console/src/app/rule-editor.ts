import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MonacoEditorComponent, MonacoRevealTarget } from './monaco-editor';
import { BackendsService } from './backends.service';
import { RouterService } from './router.service';
import { SharedPoolService } from './shared-pool.service';
import { countRuleSetRefs, parseConfig, retagRuleSetDefs, serializeConfig } from './config-ops';
import { RuleCheck, VaultService } from './vault.service';
import type { BucketInfo } from './vault.service';
import { Backend, PublishResp, GeoipRefreshResp } from './models';
import { ConfirmService } from './confirm.service';
import { ToastService } from './toast.service';
import {
  RemoveRuleEntryResult,
  RuleDupBucketOption,
  RuleDupFilter,
  RuleDupGroup,
  RuleDupGroupBy,
  RuleDupItem,
  RuleDupKindFilter,
  RuleDupOccurrence,
  RuleDupResp,
  RuleSearchFileResult,
  RuleSearchMatch,
  cleanIntraBucketDuplicates,
  closeOtherTabsOrder,
  closeTabOrder,
  countDuplicateKinds,
  filterDuplicateItems,
  groupDuplicateItems,
  isTabDirty,
  listDuplicateBuckets,
  mergeSearchWithDrafts,
  openTabOrder,
  removeRuleEntryFromJson,
  renameTabInOrder,
  splitHighlightParts,
} from './rule-editor-model';
import { clockText, errMsg, fmtBytes, storageGet, storageSet } from './util';

/** localStorage：上次选的桶与已打开的标签列表 */
const BUCKET_KEY = 'vaultBucket';
const OPEN_TABS_KEY = 'vaultOpenTabs';

/** 桶名规则（与服务端 bucketRe 同口径）：rs-小写字母/数字/- 或 bard-domains */
const BUCKET_RE = /^(rs-[a-z0-9-]+|bard-domains)$/;

/** 文件树里的一行：桶名 + 右侧元信息（.json 大小/时间） */
interface BucketOption {
  name: string;
  meta: string;
}

/** 单个已打开标签页的独立编辑状态 */
interface RuleTabState {
  loaded: boolean;
  loading: boolean;
  source: string;
  baseline: string;
  check: RuleCheck;
  head: { size: string; time: string } | null;
  result: PublishResp | null;
  publishedAt: string;
}

function blankTabState(loading = false): RuleTabState {
  return {
    loaded: false,
    loading,
    source: '',
    baseline: '',
    check: { ok: false, msg: loading ? '加载中…' : '未加载', detail: '' },
    head: null,
    result: null,
    publishedAt: '',
  };
}

function loadStoredTabs(fallback: string): string[] {
  try {
    const raw = storageGet(OPEN_TABS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const clean = [...new Set(arr.map((x) => String(x ?? '').trim()).filter((x) => BUCKET_RE.test(x)))];
        if (clean.length) return clean;
      }
    }
  } catch {
    /* 忽略损坏的本地缓存 */
  }
  return fallback && BUCKET_RE.test(fallback) ? [fallback] : [];
}

/** 本地时间 MM-DD HH:mm */
function timeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 服务端清单 → 文件树行（只列有 .json 的桶，编译产物 .srs 不上树） */
function optionFromInfo(b: BucketInfo): BucketOption {
  const bits: string[] = [];
  if (b.jsonSize) bits.push(fmtBytes(b.jsonSize));
  if (b.jsonTime) bits.push(timeShort(b.jsonTime));
  return { name: b.name, meta: bits.join(' · ') };
}

/** 桶是否在树里：必须有 .json 源（只有 .srs 的编译产物不显示） */
function hasJsonSource(b: BucketInfo): boolean {
  return b.jsonSize !== undefined || b.jsonTime !== undefined;
}

/**
 * 「规则编辑」主 tab — NAS 规则桶的多文件检索 / 多标签编辑 / 校验 / 格式化 / 发布。
 * 发布走 99 的 /publish（编译 .srs 后成对写回 NAS），路由约 60s 自动拉取。
 */
@Component({
  selector: 'app-rule-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, MonacoEditorComponent],
  templateUrl: './rule-editor.html',
})
export class RuleEditor implements OnInit, OnDestroy {
  private readonly vault = inject(VaultService);
  private readonly bsvc = inject(BackendsService);
  private readonly router = inject(RouterService);
  private readonly pool = inject(SharedPoolService);
  private readonly ui = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');

  /** 文件树：唯一来源是服务端 /rule-set/index（NAS 目录实时列） */
  readonly buckets = signal<BucketOption[]>([]);
  readonly bucketSource = signal<'nas' | 'error'>('error');

  private readonly initBucket = storageGet(BUCKET_KEY) ?? 'rs-tg';
  private readonly initTabs = openTabOrder(loadStoredTabs(this.initBucket), this.initBucket);

  /** 已打开的标签列表与当前激活标签 */
  readonly openTabs = signal<string[]>(this.initTabs);
  readonly bucket = signal<string>(
    this.initTabs.includes(this.initBucket) ? this.initBucket : (this.initTabs[0] ?? ''),
  );
  /** 每个已打开标签的缓冲状态（切标签保留未发布草稿） */
  readonly tabs = signal<Record<string, RuleTabState>>({});

  /** 根节点折叠 */
  readonly folded = signal(false);
  /** 侧栏底部工具面板：无 | 关键字检索 | 重复去重 */
  readonly toolPanel = signal<'none' | 'search' | 'dedup'>('none');

  /** 新建 / 重命名 / 右键菜单 */
  readonly creating = signal(false);
  readonly newName = signal('');
  readonly menu = signal<{ x: number; y: number; target: 'blank' | 'file'; name: string } | null>(null);
  readonly renaming = signal<string | null>(null);
  readonly renameName = signal('');
  readonly acting = signal(false);
  readonly opErr = signal('');

  /** 当前正在发布中的桶名（允许发布期间切标签而不串台） */
  readonly publishingBucket = signal('');
  /** GeoIP 官方库一键刷新共享桶（cn/hk）的状态 */
  readonly geoipBusy = signal(false);
  readonly geoipSelected = signal<Record<string, boolean>>({ cn: true, hk: true });
  readonly geoipResult = signal<GeoipRefreshResp | null>(null);
  readonly geoipErr = signal('');
  /** 跳转到指定行列并选中的信号 */
  readonly revealTarget = signal<MonacoRevealTarget | null>(null);
  private revealSeq = 0;
  private pendingReveal: { bucket: string; line: number; col: number; length?: number } | null = null;
  private readonly loadSeqByBucket = new Map<string, number>();

  /** 全文检索状态 */
  readonly searchQuery = signal('');
  readonly searchCase = signal(false);
  readonly searchRegex = signal(false);
  readonly searching = signal(false);
  readonly searchErr = signal('');
  readonly serverSearchFiles = signal<RuleSearchFileResult[]>([]);
  readonly searchScanned = signal(0);
  readonly searchTruncated = signal(false);
  readonly collapsedSearch = signal<Record<string, boolean>>({});
  private searchSeq = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  /** 重复与覆盖检测状态 */
  readonly dedupLoading = signal(false);
  readonly dedupErr = signal('');
  readonly dedupReport = signal<RuleDupResp | null>(null);
  readonly dedupFilter = signal<RuleDupFilter>('all');
  readonly dedupKindFilter = signal<RuleDupKindFilter>('all');
  readonly dedupBucketFilter = signal('');
  readonly dedupQuery = signal('');
  readonly dedupGroupBy = signal<RuleDupGroupBy>('source');
  readonly dedupGroupOpen = signal<Record<string, boolean>>({});
  readonly dedupGroupLimit = signal<Record<string, number>>({});
  private dedupSeq = 0;

  readonly key = computed(() => this.bsvc.globalKey());
  readonly activeTab = computed<RuleTabState | null>(() => {
    const b = this.bucket();
    return b ? (this.tabs()[b] ?? null) : null;
  });
  readonly source = computed(() => this.activeTab()?.source ?? '');
  readonly check = computed<RuleCheck>(
    () => this.activeTab()?.check ?? { ok: false, msg: '未打开文件', detail: '' },
  );
  readonly head = computed(() => this.activeTab()?.head ?? null);
  readonly loading = computed(() => !!this.activeTab()?.loading);
  readonly result = computed(() => this.activeTab()?.result ?? null);
  readonly publishedAt = computed(() => this.activeTab()?.publishedAt ?? '');
  readonly dirty = computed(() => isTabDirty(this.activeTab()));
  readonly publishing = computed(() => {
    const b = this.bucket();
    return !!b && this.publishingBucket() === b;
  });

  private collectDirtyDrafts(): Map<string, string> {
    const drafts = new Map<string, string>();
    for (const [name, st] of Object.entries(this.tabs())) {
      if (isTabDirty(st)) drafts.set(name, st.source);
    }
    return drafts;
  }

  /** 把当前浏览器里脏标签的未保存修改实时叠加进检索结果 */
  readonly searchView = computed(() => {
    const drafts = this.collectDirtyDrafts();
    return mergeSearchWithDrafts(this.serverSearchFiles(), drafts, this.searchQuery(), {
      caseSensitive: this.searchCase(),
      useRegex: this.searchRegex(),
      maxMatches: 100,
    });
  });

  readonly dedupOnlyCurrent = computed(
    () => !!this.bucket() && this.dedupBucketFilter() === this.bucket(),
  );

  readonly dedupHasActiveFilters = computed(
    () =>
      this.dedupFilter() !== 'all' ||
      this.dedupKindFilter() !== 'all' ||
      !!this.dedupBucketFilter() ||
      !!this.dedupQuery().trim(),
  );

  /** 按范围、桶名和搜索关键字过滤（暂不过滤规则类型），供类型胶囊实时计数 */
  readonly dedupBaseSlice = computed(() =>
    filterDuplicateItems(this.dedupReport()?.items ?? [], this.dedupFilter(), this.dedupBucketFilter(), {
      query: this.dedupQuery(),
    }),
  );

  readonly dedupKindCounts = computed(() => countDuplicateKinds(this.dedupBaseSlice()));

  readonly dedupBucketOptions = computed<RuleDupBucketOption[]>(() =>
    listDuplicateBuckets(this.dedupReport()?.items ?? []),
  );

  /** 过滤后的查重结果列表 */
  readonly dedupFilteredItems = computed(() =>
    filterDuplicateItems(this.dedupReport()?.items ?? [], this.dedupFilter(), this.dedupBucketFilter(), {
      kind: this.dedupKindFilter(),
      query: this.dedupQuery(),
    }),
  );

  /** 按当前分组模式整理后的查重分组 */
  readonly dedupGroups = computed<RuleDupGroup[]>(() =>
    groupDuplicateItems(this.dedupFilteredItems(), this.dedupGroupBy(), this.bucket()),
  );

  /** 总查重问题数（完全重复组 + 覆盖条目数） */
  readonly dedupIssueCount = computed(() => {
    const s = this.dedupReport()?.summary;
    return s ? s.exactGroups + s.coveredCount : 0;
  });

  /** 当前激活桶中可一键安全清理的桶内冗余条目估算 */
  readonly activeBucketIntraCount = computed(() => {
    const b = this.bucket();
    const items = this.dedupReport()?.items ?? [];
    if (!b || !items.length) return 0;
    let count = 0;
    for (const it of items) {
      if (it.type === 'covered' && it.scope === 'intra' && it.target?.bucket === b) {
        count++;
      } else if (it.type === 'exact') {
        const inB = (it.occurrences ?? []).filter((o) => o.bucket === b).length;
        if (inB >= 2) count += inB - 1;
      }
    }
    return count;
  });

  readonly highlightParts = splitHighlightParts;

  ngOnInit(): void {
    void this.boot();
  }

  ngOnDestroy(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
  }

  private async boot(): Promise<void> {
    await this.initBuckets();
    if (this.bucketSource() === 'nas') {
      const valid = new Set(this.buckets().map((b) => b.name));
      let pruned = this.openTabs().filter((t) => valid.has(t));
      if (!pruned.length && this.buckets().length) {
        pruned = [this.buckets()[0].name];
      }
      this.saveTabsOrder(pruned);
      if (!pruned.includes(this.bucket())) {
        this.applyBucket(pruned[0] ?? '');
      }
    }
    const cur = this.bucket();
    if (cur) {
      this.ensureTabEntry(cur);
      void this.loadTab(cur);
    }
  }

  private async initBuckets(): Promise<void> {
    try {
      const list = await this.vault.listBuckets();
      const source = list.filter(hasJsonSource);
      this.buckets.set(source.map(optionFromInfo));
      this.bucketSource.set('nas');
    } catch {
      /* 服务不可用：保留空清单，模板里提示 /rule-set/index 未响应 */
    }
  }

  private saveTabsOrder(list: string[]): void {
    this.openTabs.set(list);
    storageSet(OPEN_TABS_KEY, JSON.stringify(list));
  }

  private applyBucket(name: string): void {
    this.bucket.set(name);
    storageSet(BUCKET_KEY, name);
  }

  private ensureTabEntry(name: string): void {
    if (!name || this.tabs()[name]) return;
    this.tabs.update((m) => ({ ...m, [name]: blankTabState(false) }));
  }

  private patchTab(name: string, patch: Partial<RuleTabState>): void {
    if (!name) return;
    this.tabs.update((m) => {
      const cur = m[name] ?? blankTabState(false);
      return { ...m, [name]: { ...cur, ...patch } };
    });
  }

  private removeTabEntry(name: string): void {
    this.tabs.update((m) => {
      if (!(name in m)) return m;
      const next = { ...m };
      delete next[name];
      return next;
    });
  }

  isBucketDirty(name: string): boolean {
    return isTabDirty(this.tabs()[name]);
  }

  isBucketOpen(name: string): boolean {
    return this.openTabs().includes(name);
  }

  private focusSearchInput(): void {
    queueMicrotask(() => {
      const el = this.searchInput()?.nativeElement;
      if (el) {
        el.focus();
        el.select();
      }
    });
  }

  openSearchPanel(): void {
    this.toolPanel.set('search');
    this.focusSearchInput();
  }

  toggleSearchPanel(): void {
    if (this.toolPanel() === 'search') {
      this.closeToolPanel();
      return;
    }
    this.openSearchPanel();
  }

  toggleDedupPanel(): void {
    if (this.toolPanel() === 'dedup') {
      this.closeToolPanel();
      return;
    }
    this.toolPanel.set('dedup');
    void this.runDedupScan();
  }

  closeToolPanel(): void {
    this.toolPanel.set('none');
  }

  /** 全局快捷键：Ctrl/Cmd+Shift+F 打开检索，Esc 关闭右键菜单/空检索栏 */
  onGlobalKeydown(ev: KeyboardEvent): void {
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'f') {
      ev.preventDefault();
      this.openSearchPanel();
      return;
    }
    if (ev.key === 'Escape') {
      this.closeMenu();
      if (this.toolPanel() === 'search' && !this.searchQuery()) {
        this.closeToolPanel();
      }
    }
  }

  /** 打开或切到指定桶标签；有 reveal 时跳转到对应行列并高亮 */
  openBucket(name: string, reveal?: { line: number; col: number; length?: number }): void {
    if (!name) return;
    this.opErr.set('');
    const nextTabs = openTabOrder(this.openTabs(), name);
    if (nextTabs.length !== this.openTabs().length) {
      this.saveTabsOrder(nextTabs);
    }
    this.applyBucket(name);
    this.ensureTabEntry(name);
    const tab = this.tabs()[name];
    if (!tab?.loaded && !tab?.loading) {
      if (reveal) this.pendingReveal = { bucket: name, ...reveal };
      void this.loadTab(name);
      return;
    }
    if (reveal) {
      this.pendingReveal = null;
      if (tab?.loaded) {
        this.revealTarget.set({ seq: ++this.revealSeq, ...reveal });
      } else {
        this.pendingReveal = { bucket: name, ...reveal };
      }
    }
  }

  /** 关闭单个标签（有未发布改动时先确认） */
  async closeTab(name: string, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    ev?.preventDefault();
    if (!this.openTabs().includes(name)) return;
    if (this.isBucketDirty(name)) {
      const ok = await this.ui.ask({
        title: `关闭 ${name}.json？`,
        body: '该标签有尚未发布到 NAS 的改动，关闭会丢弃这些改动。',
        okText: '丢弃并关闭',
        danger: true,
      });
      if (!ok) return;
      if (!this.openTabs().includes(name)) return;
    }
    const next = closeTabOrder(this.openTabs(), this.bucket(), name);
    this.saveTabsOrder(next.tabs);
    this.removeTabEntry(name);
    this.applyBucket(next.active);
    if (next.active) {
      this.ensureTabEntry(next.active);
      const t = this.tabs()[next.active];
      if (!t?.loaded && !t?.loading) void this.loadTab(next.active);
    }
  }

  /** 关闭除 keep 之外的其它标签 */
  async closeOtherTabs(keep: string): Promise<void> {
    const dirtyOthers = this.openTabs().filter((t) => t !== keep && this.isBucketDirty(t));
    if (dirtyOthers.length) {
      const ok = await this.ui.ask({
        title: `关闭其余 ${this.openTabs().length - 1} 个标签？`,
        body: `其中 ${dirtyOthers.join('、')} 有未发布改动，关闭会丢弃这些改动。`,
        okText: '丢弃并关闭其它',
        danger: true,
      });
      if (!ok) return;
    }
    const next = closeOtherTabsOrder(this.openTabs(), keep);
    this.saveTabsOrder(next.tabs);
    const keepSet = new Set(next.tabs);
    this.tabs.update((m) => {
      const out: Record<string, RuleTabState> = {};
      for (const [k, v] of Object.entries(m)) {
        if (keepSet.has(k)) out[k] = v;
      }
      return out;
    });
    this.applyBucket(next.active);
  }

  /** 重新拉取当前激活桶（若当前标签有未发布改动先确认） */
  async reloadActive(): Promise<void> {
    const b = this.bucket();
    if (!b) return;
    if (this.isBucketDirty(b)) {
      const ok = await this.ui.ask({
        title: `${b}.json 有未发布改动`,
        body: '重新拉取会用 NAS 上的内容覆盖当前未发布改动。',
        okText: '覆盖并拉取',
        danger: true,
      });
      if (!ok) return;
    }
    void this.loadTab(b);
  }

  /** 拉取指定桶并写入对应标签状态（带按桶序号守卫，允许并发加载多个标签互不干扰） */
  async loadTab(name: string): Promise<void> {
    if (!name) return;
    const seq = (this.loadSeqByBucket.get(name) ?? 0) + 1;
    this.loadSeqByBucket.set(name, seq);
    this.patchTab(name, {
      loading: true,
      result: null,
      check: this.tabs()[name]?.loaded ? this.tabs()[name].check : { ok: false, msg: '加载中…', detail: '' },
    });
    const stale = (): boolean => this.loadSeqByBucket.get(name) !== seq || !this.openTabs().includes(name);
    try {
      const text = await this.vault.fetch(name);
      if (stale()) return;
      this.patchTab(name, {
        loaded: true,
        loading: false,
        source: text,
        baseline: text,
        check: this.vault.validate(text),
      });
      if (this.pendingReveal && this.pendingReveal.bucket === name && this.bucket() === name) {
        const r = this.pendingReveal;
        this.pendingReveal = null;
        this.revealTarget.set({ seq: ++this.revealSeq, line: r.line, col: r.col, length: r.length });
      }
      const head = await this.vault.head(name);
      if (stale()) return;
      this.patchTab(name, { head });
    } catch (e) {
      if (stale()) return;
      this.patchTab(name, {
        loading: false,
        check: { ok: false, msg: '拉取失败', detail: (e as Error)?.message ?? String(e) },
      });
    }
  }

  /* ── 多文件关键字检索 ── */

  onSearchInput(val: string): void {
    this.searchQuery.set(val);
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (!val) {
      this.searchSeq++;
      this.searching.set(false);
      this.searchErr.set('');
      this.serverSearchFiles.set([]);
      this.searchScanned.set(0);
      this.searchTruncated.set(false);
      return;
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      void this.runSearch();
    }, 220);
  }

  clearSearch(): void {
    this.onSearchInput('');
    this.focusSearchInput();
  }

  handleSearchCloseClick(): void {
    if (this.searchQuery()) {
      this.clearSearch();
      return;
    }
    this.closeToolPanel();
  }

  toggleSearchCase(): void {
    this.searchCase.update((v) => !v);
    if (this.searchQuery()) void this.runSearch();
  }

  toggleSearchRegex(): void {
    this.searchRegex.update((v) => !v);
    if (this.searchQuery()) void this.runSearch();
  }

  async runSearch(): Promise<void> {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    const q = this.searchQuery();
    const seq = ++this.searchSeq;
    if (!q) return;
    this.searching.set(true);
    this.searchErr.set('');
    try {
      const r = await this.vault.searchBuckets(q, {
        caseSensitive: this.searchCase(),
        useRegex: this.searchRegex(),
      });
      if (seq !== this.searchSeq) return;
      this.serverSearchFiles.set(r.files ?? []);
      this.searchScanned.set(r.scannedFiles ?? 0);
      this.searchTruncated.set(!!r.truncated);
    } catch (e) {
      if (seq !== this.searchSeq) return;
      this.serverSearchFiles.set([]);
      this.searchErr.set(errMsg(e));
    } finally {
      if (seq === this.searchSeq) this.searching.set(false);
    }
  }

  isSearchCollapsed(bucket: string): boolean {
    return !!this.collapsedSearch()[bucket];
  }

  toggleSearchFile(bucket: string, ev: Event): void {
    ev.stopPropagation();
    this.collapsedSearch.update((m) => ({ ...m, [bucket]: !m[bucket] }));
  }

  openSearchResult(bucket: string, match?: RuleSearchMatch): void {
    this.openBucket(
      bucket,
      match ? { line: match.line, col: match.col, length: match.length } : undefined,
    );
  }

  /* ── 自动查重与安全去重（仅改编辑器缓冲区，不自动发布） ── */

  setDedupFilter(f: RuleDupFilter): void {
    this.dedupFilter.set(f);
  }

  setDedupKindFilter(k: RuleDupKindFilter): void {
    this.dedupKindFilter.set(k);
  }

  setDedupBucketFilter(b: string): void {
    this.dedupBucketFilter.set(b);
  }

  setDedupQuery(q: string): void {
    this.dedupQuery.set(q);
  }

  toggleDedupOnlyCurrent(): void {
    const b = this.bucket();
    if (!b) return;
    this.dedupBucketFilter.set(this.dedupBucketFilter() === b ? '' : b);
  }

  resetDedupFilters(): void {
    this.dedupFilter.set('all');
    this.dedupKindFilter.set('all');
    this.dedupBucketFilter.set('');
    this.dedupQuery.set('');
  }

  setDedupGroupBy(g: RuleDupGroupBy): void {
    this.dedupGroupBy.set(g);
    this.dedupGroupOpen.set({});
    this.dedupGroupLimit.set({});
  }

  isDedupGroupExpanded(g: RuleDupGroup): boolean {
    return this.dedupGroupOpen()[g.key] ?? g.defaultExpanded;
  }

  toggleDedupGroup(g: RuleDupGroup): void {
    const next = !this.isDedupGroupExpanded(g);
    this.dedupGroupOpen.update((m) => ({ ...m, [g.key]: next }));
  }

  setAllDedupGroups(expanded: boolean): void {
    const next: Record<string, boolean> = {};
    for (const g of this.dedupGroups()) {
      next[g.key] = expanded;
    }
    this.dedupGroupOpen.set(next);
  }

  private groupPageLimit(key: string): number {
    return this.dedupGroupLimit()[key] ?? (key === 'flat' ? 80 : 40);
  }

  visibleGroupItems(g: RuleDupGroup): RuleDupItem[] {
    const limit = this.groupPageLimit(g.key);
    return g.items.length > limit ? g.items.slice(0, limit) : g.items;
  }

  remainingInGroup(g: RuleDupGroup): number {
    return Math.max(0, g.items.length - this.groupPageLimit(g.key));
  }

  showMoreInGroup(key: string, step = 80): void {
    const cur = this.groupPageLimit(key);
    this.dedupGroupLimit.update((m) => ({ ...m, [key]: cur + step }));
  }

  async runDedupScan(): Promise<void> {
    const seq = ++this.dedupSeq;
    this.dedupLoading.set(true);
    this.dedupErr.set('');
    const draftsObj: Record<string, string> = {};
    for (const [k, v] of this.collectDirtyDrafts().entries()) {
      draftsObj[k] = v;
    }
    try {
      const resp = await this.vault.findDuplicates(draftsObj, this.key());
      if (seq !== this.dedupSeq) return;
      this.dedupReport.set(resp);
    } catch (e) {
      if (seq !== this.dedupSeq) return;
      this.dedupErr.set(errMsg(e));
    } finally {
      if (seq === this.dedupSeq) this.dedupLoading.set(false);
    }
  }

  jumpToOccurrence(occ: RuleDupOccurrence, ev?: Event): void {
    ev?.stopPropagation();
    this.openBucket(occ.bucket, { line: occ.line, col: occ.col, length: occ.length });
  }

  uniqueBucketsOf(item: RuleDupItem): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const o of item.occurrences ?? []) {
      if (!seen.has(o.bucket)) {
        seen.add(o.bucket);
        out.push(o.bucket);
      }
    }
    return out;
  }

  bucketOccCount(item: RuleDupItem, bucketName: string): number {
    let n = 0;
    for (const o of item.occurrences ?? []) {
      if (o.bucket === bucketName) n++;
    }
    return n;
  }

  private async ensureTabLoaded(name: string): Promise<RuleTabState | null> {
    if (!name) return null;
    const nextTabs = openTabOrder(this.openTabs(), name);
    if (nextTabs.length !== this.openTabs().length) {
      this.saveTabsOrder(nextTabs);
    }
    this.applyBucket(name);
    this.ensureTabEntry(name);
    if (!this.tabs()[name]?.loaded) {
      await this.loadTab(name);
    }
    const st = this.tabs()[name];
    return st?.loaded ? st : null;
  }

  private async applyBufferMutation(
    targetBucket: string,
    mutate: (src: string) => RemoveRuleEntryResult,
    okMsg: (removed: number) => string,
    noopMsg: string,
  ): Promise<void> {
    const tab = await this.ensureTabLoaded(targetBucket);
    if (!tab) {
      this.toast.error(`未能加载 ${targetBucket}.json，请先检查存储连接`);
      return;
    }
    const res = mutate(tab.source);
    if (!res.ok) {
      this.toast.error(res.error ?? '移除失败');
      return;
    }
    if (res.removed === 0) {
      this.toast.show(noopMsg, 'info');
      void this.runDedupScan();
      return;
    }
    this.patchTab(targetBucket, {
      source: res.text,
      check: this.vault.validate(res.text),
      result: null,
    });
    this.toast.ok(okMsg(res.removed));
    void this.runDedupScan();
  }

  async cleanBucketIntraDuplicates(targetBucket: string, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    const items = this.dedupReport()?.items ?? [];
    if (!targetBucket) return;
    await this.applyBufferMutation(
      targetBucket,
      (src) => cleanIntraBucketDuplicates(src, targetBucket, items),
      (n) => `已从 ${targetBucket}.json 缓冲区清理 ${n} 处桶内冗余（尚未发布，核对后请点「发布」）`,
      `${targetBucket}.json 当前没有可安全自动清理的桶内冗余`,
    );
  }

  async cleanCurrentBucketDuplicates(): Promise<void> {
    const b = this.bucket();
    if (!b) return;
    await this.cleanBucketIntraDuplicates(b);
  }

  async dedupExactInBucket(item: RuleDupItem, bucketName: string, keepFirst: boolean): Promise<void> {
    const raws = (item.occurrences ?? [])
      .filter((o) => o.bucket === bucketName)
      .map((o) => o.value);
    await this.applyBufferMutation(
      bucketName,
      (src) => removeRuleEntryFromJson(src, item.kind, item.norm, { keepFirst, matchRawValues: raws }),
      (n) =>
        keepFirst
          ? `已在 ${bucketName}.json 保留首条并去重 ${n} 条（尚未发布）`
          : `已从 ${bucketName}.json 移除 ${item.norm} 共 ${n} 条（尚未发布）`,
      `${bucketName}.json 中未找到可移除的 ${item.norm}`,
    );
  }

  async removeCoveredEntry(item: RuleDupItem): Promise<void> {
    const target = item.target;
    if (!target) return;
    await this.applyBufferMutation(
      target.bucket,
      (src) =>
        removeRuleEntryFromJson(src, item.kind, item.norm, {
          keepFirst: false,
          matchRawValues: [target.value],
        }),
      (n) => `已从 ${target.bucket}.json 移除被覆盖条目 "${target.value}"（${n} 处，尚未发布）`,
      `${target.bucket}.json 中未找到 "${target.value}"`,
    );
  }

  /* ── 新建 / 删除 / 重命名桶 ── */

  startCreate(): void {
    this.toolPanel.set('none');
    this.creating.set(true);
    this.newName.set('');
    this.opErr.set('');
  }

  cancelCreate(): void {
    this.creating.set(false);
    this.newName.set('');
  }

  async createBucket(): Promise<void> {
    const name = this.newName().trim();
    if (!BUCKET_RE.test(name)) {
      this.opErr.set('桶名只能是 rs-小写字母/数字/短横线，或 bard-domains');
      return;
    }
    if (this.buckets().some((b) => b.name === name)) {
      this.opErr.set('同名桶已存在：' + name);
      return;
    }
    this.acting.set(true);
    this.opErr.set('');
    try {
      await this.vault.createBucket(name, this.key());
      this.creating.set(false);
      await this.initBuckets();
      this.openBucket(name);
    } catch (e) {
      this.opErr.set('新建失败：' + errMsg(e));
    } finally {
      this.acting.set(false);
    }
  }

  async deleteBucket(name: string): Promise<void> {
    if (!name) return;
    const ok = await this.ui.ask({
      title: `删除桶 ${name}.json？`,
      body: '会同时删除 .json 与 .srs，不可恢复；若还有路由 config 引用它，路由会拉取失败并在日志报错。',
      okText: '删除',
      danger: true,
    });
    if (!ok) return;
    this.acting.set(true);
    this.opErr.set('');
    try {
      await this.vault.deleteBucket(name, this.key());
      await this.initBuckets();
      if (this.openTabs().includes(name)) {
        const next = closeTabOrder(this.openTabs(), this.bucket(), name);
        let nextTabs = next.tabs;
        let nextActive = next.active;
        if (!nextTabs.length && this.buckets().length) {
          nextTabs = [this.buckets()[0].name];
          nextActive = nextTabs[0];
        }
        this.saveTabsOrder(nextTabs);
        this.removeTabEntry(name);
        this.applyBucket(nextActive);
        if (nextActive) {
          this.ensureTabEntry(nextActive);
          const t = this.tabs()[nextActive];
          if (!t?.loaded && !t?.loading) void this.loadTab(nextActive);
        }
      }
      if (this.searchQuery()) void this.runSearch();
    } catch (e) {
      this.opErr.set('删除失败：' + errMsg(e));
    } finally {
      this.acting.set(false);
    }
  }

  onTreeContext(ev: MouseEvent, name = ''): void {
    ev.preventDefault();
    ev.stopPropagation();
    const x = Math.max(4, Math.min(ev.clientX, innerWidth - 152));
    const y = Math.max(4, Math.min(ev.clientY, innerHeight - 96));
    this.menu.set({ x, y, target: name ? 'file' : 'blank', name });
  }

  closeMenu(): void {
    this.menu.set(null);
  }

  /** 改名前的只读扫描：各路由配置里的定义/引用数 + 共享规则池引用数 */
  private async scanBucketRefs(from: string): Promise<{
    backends: { backend: Backend; name: string; defs: number; refs: number }[];
    pool: number;
  }> {
    const list = this.bsvc.backends().filter((b) => !b.draft && b.api);
    const backends: { backend: Backend; name: string; defs: number; refs: number }[] = [];
    const scans = await Promise.all(
      list.map(async (b) => {
        try {
          const res = await this.router.config(b);
          const doc = parseConfig(res.config);
          const { defs, refs } = countRuleSetRefs(doc, from);
          return { backend: b, name: b.name || b.api, defs, refs };
        } catch {
          return { backend: b, name: b.name || b.api, defs: 0, refs: 0 };
        }
      }),
    );
    for (const r of scans) if (r.defs || r.refs) backends.push(r);
    const pool = this.pool.rules().filter((r) => (r.refs || []).includes(from)).length;
    return { backends, pool };
  }

  /**
   * 改名后同步引用：把各路由 config 里的 `tag === from` 定义改成 to（url 文件名一起换）
   * 与规则引用一起改，逐台 check → apply；共享规则池的 refs 一起换。
   * 不同步的话 url = 规则路径 + tag + .srs 会 404，sing-box 启动预下载所有定义 → 路由重启失败。
   */
  private async syncRenameRefs(
    from: string,
    to: string,
    refs: { backends: { backend: Backend; name: string }[] },
  ): Promise<{ changed: string[]; failed: { name: string; msg: string }[] }> {
    const changed: string[] = [];
    const failed: { name: string; msg: string }[] = [];
    for (const item of refs.backends) {
      try {
        const res = await this.router.config(item.backend);
        const doc = parseConfig(res.config);
        const r = retagRuleSetDefs(doc, from, to);
        if (!r.defs && !r.refs) continue;
        const text = serializeConfig(doc, res.config);
        const chk = await this.router.check(item.backend, text);
        if (!chk.ok) throw new Error(`sing-box check 未通过：${(chk.output || '').trim().slice(0, 200)}`);
        const out = await this.router.apply(item.backend, text, res.sha256);
        if (out && out.ok === false) throw new Error(`应用失败：${(out.log || '').trim().slice(0, 200) || '路由返回 ok=false'}`);
        changed.push(`${item.name}（定义 ${r.defs} / 引用 ${r.refs}）`);
      } catch (e) {
        failed.push({ name: item.name, msg: errMsg(e) });
      }
    }
    for (const rule of this.pool.rules()) {
      if (!(rule.refs || []).includes(from)) continue;
      const next = (rule.refs || []).map((x) => (x === from ? to : x));
      const res = this.pool.updateRuleRefs(rule.id, next);
      if (res.ok) changed.push(`共享规则池「${rule.group}」`);
      else failed.push({ name: `共享规则池「${rule.group}」`, msg: res.reason || '更新失败' });
    }
    return { changed, failed };
  }

  startRename(name: string): void {
    this.toolPanel.set('none');
    this.renaming.set(name);
    this.renameName.set(name);
    this.creating.set(false);
    this.opErr.set('');
  }

  cancelRename(): void {
    this.renaming.set(null);
  }

  async renameBucket(): Promise<void> {
    const from = this.renaming();
    const to = this.renameName().trim();
    if (!from) return;
    if (to === from) {
      this.cancelRename();
      return;
    }
    if (!BUCKET_RE.test(to)) {
      this.opErr.set('桶名只能是 rs-小写字母/数字/短横线，或 bard-domains');
      return;
    }
    if (this.buckets().some((b) => b.name === to)) {
      this.opErr.set('同名桶已存在：' + to);
      return;
    }
    // 先扫一遍：哪些路由 config / 共享规则池还引用旧桶名（改名后必须同步，否则 URL = 前缀 + tag + .srs 会 404，
    // sing-box 启动时预下载所有定义 → 路由重启失败）
    const refs = await this.scanBucketRefs(from);
    const details: string[] = [];
    for (const r of refs.backends) {
      details.push(`${r.name}：${r.defs} 个 rule_set 定义 / ${r.refs} 条引用`);
    }
    if (refs.pool) details.push(`共享规则池：${refs.pool} 条规则引用`);
    const ok = await this.ui.ask({
      title: `把 ${from}.json 重命名为 ${to}.json？`,
      body: details.length
        ? `会同时搬 .srs，并把下面这些引用里的旧名字（tag 与 url）一起改成 ${to}，需要改的路由会 sing-box check 后重启：`
        : '会同时搬 .srs。当前没有任何路由 config 或共享规则池引用它，改名不影响线上。',
      details,
      okText: details.length ? '重命名并同步' : '重命名',
      danger: true,
    });
    if (!ok) return;
    this.acting.set(true);
    this.opErr.set('');
    try {
      await this.vault.renameBucket(from, to, this.key());
      this.renaming.set(null);
      // 同步引用：路由 config（定义 + 规则引用）与共享规则池
      const sync = await this.syncRenameRefs(from, to, refs);
      await this.initBuckets();
      if (sync.failed.length) {
        this.opErr.set(`已改名，但同步引用失败：${sync.failed.map((f) => `${f.name}（${f.msg}）`).join('；')}`);
      } else if (sync.changed.length) {
        this.toast.ok(`已重命名并同步引用：${sync.changed.join('、')}`);
      }
      if (this.openTabs().includes(from)) {
        const rn = renameTabInOrder(this.openTabs(), this.bucket(), from, to);
        this.saveTabsOrder(rn.tabs);
        const oldState = this.tabs()[from];
        this.removeTabEntry(from);
        if (oldState) {
          this.tabs.update((m) => ({ ...m, [to]: oldState }));
        }
        this.applyBucket(rn.active);
        if (!oldState?.loaded) void this.loadTab(to);
      }
      if (this.searchQuery()) void this.runSearch();
    } catch (e) {
      this.opErr.set('重命名失败：' + errMsg(e));
    } finally {
      this.acting.set(false);
    }
  }

  /* ── 编辑器内容 / 校验 / 格式化 / 发布 ── */

  onValueChange(v: string): void {
    const b = this.bucket();
    if (!b) return;
    this.patchTab(b, {
      loaded: true,
      source: v,
      check: this.vault.validate(v),
      result: null,
    });
  }

  format(): void {
    const b = this.bucket();
    const tab = this.activeTab();
    if (!b || !tab) return;
    try {
      const pretty = this.vault.format(tab.source);
      this.patchTab(b, {
        source: pretty,
        check: this.vault.validate(pretty),
      });
    } catch {
      this.patchTab(b, {
        result: {
          ok: false,
          bucket: b,
          json: 0,
          srs: 0,
          sha256: '',
          error: 'JSON 语法错误，先修好再格式化',
        },
      });
    }
  }

  async publish(): Promise<void> {
    const pubBucket = this.bucket();
    const tab = this.activeTab();
    if (!pubBucket || !tab) return;

    const c = tab.check;
    if (!c.ok) {
      this.patchTab(pubBucket, {
        result: {
          ok: false,
          bucket: pubBucket,
          json: 0,
          srs: 0,
          sha256: '',
          error: '校验没通过：' + c.msg,
        },
      });
      return;
    }

    let rulesCount = 0;
    try {
      const doc = JSON.parse(tab.source) as { rules?: unknown[] };
      rulesCount = Array.isArray(doc.rules) ? doc.rules.length : 0;
    } catch {
      /* 语法错已被校验拦掉 */
    }
    if (!rulesCount) {
      this.patchTab(pubBucket, {
        result: {
          ok: false,
          bucket: pubBucket,
          json: 0,
          srs: 0,
          sha256: '',
          error: 'rules 为空：空桶不生成 .srs，先加规则再发布',
        },
      });
      return;
    }

    this.publishingBucket.set(pubBucket);
    this.patchTab(pubBucket, { result: null });
    const pubText = tab.source;
    try {
      const r = await this.vault.publish(pubBucket, pubText, this.key());
      const patch: Partial<RuleTabState> = { result: r };
      if (r?.ok) {
        patch.baseline = pubText;
        patch.publishedAt = `${clockText(Date.now())} 已发布`;
        patch.head = await this.vault.head(pubBucket);
        void this.initBuckets();
        if (this.searchQuery()) void this.runSearch();
        if (this.toolPanel() === 'dedup') void this.runDedupScan();
      }
      if (this.openTabs().includes(pubBucket)) {
        this.patchTab(pubBucket, patch);
      }
    } catch (e) {
      const err = e as { error?: PublishResp; message?: string };
      const body = err?.error;
      if (this.openTabs().includes(pubBucket)) {
        this.patchTab(pubBucket, {
          result: body ?? {
            ok: false,
            bucket: pubBucket,
            json: 0,
            srs: 0,
            sha256: '',
            error: err?.message ?? String(e),
          },
        });
      }
    } finally {
      if (this.publishingBucket() === pubBucket) this.publishingBucket.set('');
    }
  }

  /** 切换 GeoIP 地区勾选（cn/hk） */
  toggleGeoipCountry(code: string): void {
    this.geoipSelected.update((s) => ({ ...s, [code]: !s[code] }));
  }

  /** 从官方 GeoIP .db 一键刷新选中的共享桶（只发布，不碰路由配置）。 */
  async refreshGeoIP(): Promise<void> {
    const countries = ['cn', 'hk'].filter((c) => this.geoipSelected()[c]);
    if (!countries.length) {
      this.geoipErr.set('至少选一个地区（CN / HK）');
      return;
    }
    this.geoipBusy.set(true);
    this.geoipResult.set(null);
    this.geoipErr.set('');
    try {
      const resp = await this.vault.refreshGeoIP(countries, this.key());
      this.geoipResult.set(resp);
      if (resp?.ok) {
        void this.initBuckets(); // 新桶出现在文件树
        if (this.toolPanel() === 'dedup') void this.runDedupScan();
      }
    } catch (e) {
      this.geoipErr.set(errMsg(e));
    } finally {
      this.geoipBusy.set(false);
    }
  }

  /** GeoIP 刷新结果的简短汇总（给按钮旁回显） */
  geoipSummary(): string {
    const r = this.geoipResult();
    if (!r) return '';
    const ok = (r.results ?? []).filter((x) => !x.error);
    const bad = (r.results ?? []).filter((x) => x.error);
    const parts = ok.map((x) => `${x.bucket} ${x.cidrs}条/${this.fmtB(x.srs)}`);
    if (bad.length) parts.push(`${bad.length} 个失败`);
    return `${r.ok ? '✓' : '⚠'} ${parts.join(' · ')}`;
  }

  dismissResult(): void {
    const b = this.bucket();
    if (b) this.patchTab(b, { result: null });
  }

  failHint(error?: string): string {
    const e = (error || '').toLowerCase();
    if (e.includes('校验没通过')) {
      if (e.includes('json 语法错误')) return '编辑器里的 JSON 括号/逗号不完整：点「格式化」会指出位置，修好后再发布。';
      return '内容不通过前端校验（版本号、rules[] 结构或字段名）：按上面校验条的提示逐条修。';
    }
    if (e.includes('没有密钥')) return '页面同源发布不需要密钥；若从脚本调用，需要在请求头带 X-Vault-Key。';
    if (e.includes('rules 为空') || e.includes('rules[] required')) {
      return '空桶只保存 .json，不会生成 .srs：先在编辑器里加至少一条规则，再点发布。';
    }
    if (e.includes('bad key') || e.includes('401')) return '服务端拒绝了这次发布请求：从管理台页面重试通常即可（同源放行）；脚本调用请核对 X-Vault-Key。';
    if (e.includes('bad bucket')) return '桶名不合法：从下拉里选一个桶，不要手动改文件名。';
    if (e.includes('bad body') || e.includes('非法') || e.includes('invalid')) {
      return '内容被服务端拒收：多为 rules[] 结构或字段名不合法，看上面校验条的提示逐条修。';
    }
    if (e.includes('share') || e.includes('503')) return '存储通道不可用（NAS/SMB 读不到或写不进）：先在顶栏点存储状态点重测，或到「⚙ 存储配置」确认通道。';
    if (e.includes('write') || e.includes('500')) return '写回失败：服务端编译通过但写盘出错，稍后重试；持续失败看管理机 vault-edit 日志。';
    if (e.includes('failed to fetch') || e.includes('network') || e.includes('unknown error')) {
      return '请求没到达服务端（网络/服务中断）：确认入口地址可达、vault-edit 在运行，然后点「重试」。';
    }
    return '按错误原文排查；不确定时把这条错误贴给我。';
  }

  fmtB(n: number | undefined): string {
    const v = n ?? 0;
    if (v < 1024) return v + 'B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + 'K';
    return (v / 1024 / 1024).toFixed(2) + 'M';
  }

  fmtBytes(size: string | undefined): string {
    const n = Number(size);
    return Number.isFinite(n) ? fmtBytes(n) : (size ?? '?');
  }
}
