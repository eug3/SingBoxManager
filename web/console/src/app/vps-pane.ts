import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { JsonPipe } from '@angular/common';
import {
  VpsAutoUpdateCfg,
  VpsClientEntry,
  VpsClientsResp,
  VpsDeployResp,
  VpsInboundMutateResp,
  VpsItem,
  VpsOpProgress,
  VpsPreviewResp,
  VpsProbe,
  VpsProgressStep,
  VpsReq,
  VpsRollbackResp,
  VpsService,
  VpsSweepProgress,
  VpsTransferStat,
  VpsUpdateLogEntry,
  VpsUpgradeResp,
  VpsVersionInfo,
} from './vps.service';
import { SharedPoolService, nodeFingerprint } from './shared-pool.service';
import { AnyObj } from './config-ops';
import {
  INBOUND_PROTOCOLS,
  InboundFormDraft,
  SS_METHODS,
  applyProbeToForm,
  buildOptimisticProgress,
  buildServerInboundFromDraft,
  buildVersionOptions,
  clientMetaChips,
  clientProtocolLabel,
  createBlankInboundDraft,
  effectiveLayout,
  formatTransfer,
  formatUpdateStatus,
  generateInboundSecret,
  generateRealityShortId,
  hasNewerVersion,
  hostManageState,
  inboundDraftFromEntry,
  inboundDraftFromServerObj,
  latestForChannel,
  matchClientInPool,
  progressBadgeText,
  resolvePoolTag,
  summarizeStepTimings,
  supportsReality,
} from './vps-model';
import { CachedVersion, ReleaseItem } from './version.service';
import { copyText, errMsg } from './util';
import { ConfirmService } from './confirm.service';
import { ToastService } from './toast.service';
import { SshConsole } from './ssh-console';

/** 空表单（默认值：443 / 自动地址池由后端补） */
function blankForm(addrPool: string): VpsReq {
  return {
    host: '', name: '', user: 'root', password: '', port: 22,
    sni: '', listenPort: 443, addrPool, certMode: 'self',
    certPath: '', keyPath: '', version: '',
  };
}

/**
 * 「远程 VPS」tab —— 管理 VPS 台账，一键部署 sing-box masque server。
 *
 * 流程：填主机/凭据 → 保存台账 → 探测（只读）→ 预览脚本（dry-run，不连）→ 部署
 * → 成功后端回 masque-client endpoint → 自动写进共享节点池（kind=endpoint）。
 *
 * 部署是**破坏性**操作（远端装二进制、写 systemd、起服务），所以：
 *  · 必须先「预览」看过脚本，部署按钮才可用；
 *  · 部署前弹确认框，写明目标主机与端口；
 *  · 远端配置会先备份，sing-box check 不过就停（不影响远端现状）。
 */
@Component({
  selector: 'app-vps-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [JsonPipe, SshConsole],
  templateUrl: './vps-pane.html',
})
export class VpsPane implements OnInit, OnDestroy {
  readonly focusHost = input<string | null>(null);
  readonly focusTab = input<'version' | 'deploy' | 'term' | null>(null);
  readonly focusSeq = input<number>(0);
  readonly openPool = output<void>();

  private readonly svc = inject(VpsService);
  private readonly pool = inject(SharedPoolService);
  private readonly ui = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  private appliedFocusSeq = 0;
  private readonly localPending = new Map<string, number>();
  private localSweepPending = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private copiedClientTimer: ReturnType<typeof setTimeout> | null = null;
  private pollInFlight = false;
  private wasActive = false;
  private destroyed = false;

  readonly items = signal<VpsItem[]>([]);
  readonly cache = signal<CachedVersion[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly err = signal('');
  readonly note = signal('');

  readonly form = signal<VpsReq>(blankForm(''));
  readonly selectedHost = signal('');
  readonly probeRes = signal<VpsProbe | null>(null);
  readonly previewRes = signal<VpsPreviewResp | null>(null);
  readonly deployRes = signal<VpsDeployResp | null>(null);
  readonly previewOpen = signal(false);
  /** 本次表单是否已经预览过（未预览不允许部署） */
  readonly previewed = signal(false);
  /** 部署成功后的入池结果提示 */
  readonly poolMsg = signal('');
  readonly showLog = signal(false);
  /** 详情工作区子页签 */
  readonly detailTab = signal<'version' | 'deploy' | 'term'>('version');
  /** 正在引导新增 VPS */
  readonly creating = signal(false);
  readonly syncingClient = signal(false);
  /** 每台 VPS 的服务端 Client 清单缓存（按 host 索引） */
  readonly clientsMap = signal<Record<string, VpsClientsResp>>({});
  readonly clientsLoading = signal<Record<string, boolean>>({});
  readonly clientsErr = signal<Record<string, string>>({});
  readonly expandedClientIds = signal<Record<string, boolean>>({});
  readonly copiedClientId = signal('');
  /** 服务端接入配置（inbounds / endpoints）增删改编辑器 */
  readonly mutatingInbound = signal(false);
  readonly inboundEditor = signal<InboundFormDraft | null>(null);
  readonly inboundEditorTab = signal<'form' | 'json'>('form');
  readonly inboundJsonText = signal('');
  readonly inboundEditorErr = signal('');
  readonly inboundEditorLog = signal('');
  readonly inboundSyncPool = signal(false);
  readonly inboundProtocols = INBOUND_PROTOCOLS;
  readonly ssMethods = SS_METHODS;
  readonly selectedClients = computed(() => {
    const h = this.selectedHost();
    return h ? (this.clientsMap()[h] ?? null) : null;
  });
  readonly selectedClientsLoading = computed(() => {
    const h = this.selectedHost();
    return h ? !!this.clientsLoading()[h] : false;
  });
  readonly selectedClientsErr = computed(() => {
    const h = this.selectedHost();
    return h ? (this.clientsErr()[h] ?? '') : '';
  });
  readonly selectedUnpooledCount = computed(() => {
    const h = this.selectedHost();
    const sc = this.selectedClients();
    if (!h || !sc?.items?.length) return 0;
    const nodes = this.pool.nodes();
    return sc.items.filter((e) => matchClientInPool(e, nodes, h, nodeFingerprint).state !== 'synced').length;
  });
  /** 左侧台账检索关键词 */
  readonly hostFilter = signal('');
  readonly filteredItems = computed(() => {
    const q = this.hostFilter().trim().toLowerCase();
    const list = this.items();
    if (!q) return list;
    return list.filter((v) =>
      (v.name || '').toLowerCase().includes(q)
      || v.host.toLowerCase().includes(q)
      || (v.installedVersion || v.version || '').toLowerCase().includes(q)
      || (v.arch || '').toLowerCase().includes(q),
    );
  });

  // ---- sing-box 版本管理与自动更新 ----
  readonly autoCfg = signal<VpsAutoUpdateCfg>({
    enabled: true, intervalHours: 6, lastRunAt: '', lastRunNote: '', nextRunAt: '', running: false,
  });
  readonly releases = signal<ReleaseItem[]>([]);
  readonly latestPre = signal('');
  readonly latestStable = signal('');
  readonly releaseWarn = signal('');
  readonly verMap = signal<Record<string, VpsVersionInfo>>({});
  readonly selectedVersion = signal('');
  readonly upgrading = signal('');
  readonly probingVer = signal(false);
  readonly autoRunning = signal(false);
  readonly upgradeRes = signal<VpsUpgradeResp | null>(null);
  readonly showUpgradeLog = signal(false);
  readonly updateLogs = signal<VpsUpdateLogEntry[]>([]);
  readonly expandedLogId = signal<number | null>(null);
  readonly layoutDraft = signal<{ binPath: string; configPath: string; serviceName: string }>({
    binPath: '', configPath: '', serviceName: '',
  });
  readonly progressMap = signal<Record<string, VpsOpProgress>>({});
  readonly sweepProgress = signal<VpsSweepProgress | null>(null);
  readonly nowMs = signal(Date.now());
  readonly dismissedProgressAt = signal<Record<string, string>>({});
  readonly showStepDetails = signal(false);

  readonly selectedItem = computed(() => this.items().find((i) => i.host === this.selectedHost()) ?? null);
  readonly selectedUnverified = computed(() => this.selectedItem()?.sshVerified === false);
  readonly linkedPoolNode = computed(() => this.pool.findByVpsHost(this.selectedHost()));
  readonly selectedProgress = computed<VpsOpProgress | null>(() => {
    const h = this.selectedHost();
    if (!h) return null;
    const p = this.progressMap()[h] ?? null;
    if (!p) return null;
    if (p.status !== 'running' && this.dismissedProgressAt()[h] === p.startedAt) return null;
    return p;
  });
  readonly selectedRunning = computed(() => {
    const h = this.selectedHost();
    if (!h) return false;
    return this.progressMap()[h]?.status === 'running' || this.upgrading() === h;
  });
  readonly anyActive = computed(() => {
    if (this.upgrading() || this.autoRunning() || this.sweepProgress()?.running) return true;
    return Object.values(this.progressMap()).some((p) => p?.status === 'running');
  });
  readonly sweepBannerText = computed(() => {
    const sw = this.sweepProgress();
    if (sw?.running) {
      const ch = sw.currentHost ? this.progressMap()[sw.currentHost] : undefined;
      if (ch && ch.status === 'running' && ch.action === 'upgrade') {
        const badge = progressBadgeText(ch);
        if (badge) return `${sw.detail || '巡检更新中'} · ${badge}`;
      }
      if (sw.detail) return sw.detail;
      const cnt = sw.total > 0 ? ` (${sw.index}/${sw.total})` : '';
      const host = sw.currentName || sw.currentHost ? ` · ${sw.currentName || sw.currentHost}` : '';
      return `巡检更新中${cnt}${host}`;
    }
    return '巡检更新中…';
  });
  readonly selectedProbe = computed(() => {
    const h = this.selectedHost();
    return h ? (this.verMap()[h] ?? null) : null;
  });
  readonly selectedLayout = computed(() => effectiveLayout(this.selectedItem() ?? {}));
  readonly selectedArch = computed(() => this.selectedProbe()?.arch || this.selectedItem()?.arch || '');
  readonly selectedLibc = computed(() => this.selectedProbe()?.libc || this.selectedItem()?.libc || '');
  readonly selectedChannel = computed(() => (this.selectedItem()?.updateChannel === 'stable' ? 'stable' : 'prerelease'));
  readonly selectedCurrentVer = computed(() => {
    const it = this.selectedItem();
    return it ? this.hostCurrentVer(it) : '';
  });
  readonly selectedLatest = computed(() => this.latestForHost(this.selectedItem()));
  readonly selectedHasNewer = computed(() => hasNewerVersion(this.selectedCurrentVer(), this.selectedLatest()));
  readonly selectedHasBackup = computed(() => this.selectedProbe()?.hasBackup ?? this.selectedItem()?.hasBackup ?? false);
  readonly versionOptions = computed(() =>
    buildVersionOptions(this.cache(), this.releases(), this.selectedArch(), this.selectedLibc()),
  );
  readonly autoEnabledCount = computed(() => this.items().filter((i) => i.autoUpdate).length);
  readonly intervalChoices = [1, 3, 6, 12, 24, 48, 72];

  /** 探测成功后才建议部署（或直接保存台账） */
  readonly canDeploy = computed(() => this.previewed() && !this.busy() && !!this.form().host.trim());
  readonly deployedCount = computed(() => this.items().filter((i) => hostManageState(i).kind === 'ok').length);
  readonly unverifiedCount = computed(() => this.items().filter((i) => i.sshVerified === false).length);

  constructor() {
    effect(() => {
      const seq = this.focusSeq();
      const host = this.focusHost();
      const tab = this.focusTab();
      const list = this.items();
      if (!host || !list.length || seq === this.appliedFocusSeq) return;
      const hit = list.find((i) => i.host === host);
      if (!hit) return;
      untracked(() => {
        this.appliedFocusSeq = seq;
        this.pick(hit);
        if (tab) this.detailTab.set(tab);
      });
    });

    effect(() => {
      const tab = this.detailTab();
      const host = this.selectedHost();
      const creating = this.creating();
      if (tab !== 'deploy' || creating || !host) return;
      untracked(() => {
        void this.ensureClientsLoaded(host);
      });
    });
  }

  ngOnInit(): void {
    void this.initLoad();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.copiedClientTimer) {
      clearTimeout(this.copiedClientTimer);
      this.copiedClientTimer = null;
    }
    this.stopPolling();
  }

  private async initLoad(): Promise<void> {
    await this.load();
    void this.pollProgressOnce();
    void this.loadReleases(false);
  }

  private startPolling(): void {
    if (this.destroyed) return;
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        void this.pollProgressOnce();
      }, 500);
    }
    if (!this.tickTimer) {
      this.nowMs.set(Date.now());
      this.tickTimer = setInterval(() => {
        this.nowMs.set(Date.now());
      }, 200);
    }
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private async pollProgressOnce(): Promise<void> {
    if (this.destroyed || this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const r = await this.svc.versionProgress();
      const srvItems = r.items ?? {};
      const curMap = this.progressMap();
      const nextMap: Record<string, VpsOpProgress> = {};
      for (const [host, srv] of Object.entries(srvItems)) {
        const pendingAt = this.localPending.get(host);
        const srvStarted = Date.parse(srv.startedAt);
        // 请求刚发出、后端尚未新建进度时，不让几秒前的旧完成快照覆盖本地乐观状态
        if (
          pendingAt !== undefined &&
          srv.status !== 'running' &&
          Number.isFinite(srvStarted) &&
          srvStarted < pendingAt - 2000
        ) {
          if (curMap[host]) nextMap[host] = curMap[host];
          continue;
        }
        nextMap[host] = srv;
      }
      for (const [host] of this.localPending) {
        if (!nextMap[host] && curMap[host]) {
          nextMap[host] = curMap[host];
        }
      }
      this.progressMap.set(nextMap);
      this.sweepProgress.set(r.sweep ?? null);

      const active = this.anyActive();
      if (active) {
        this.wasActive = true;
        this.startPolling();
      } else {
        if (this.wasActive && this.localPending.size === 0 && !this.localSweepPending) {
          this.wasActive = false;
          void this.refreshAfterBackgroundDone();
        }
        if (this.localPending.size === 0 && !this.localSweepPending) {
          this.stopPolling();
        }
      }
    } catch {
      // 轮询偶发失败不打断操作，保留已有进度状态
    } finally {
      this.pollInFlight = false;
    }
  }

  private async refreshAfterBackgroundDone(): Promise<void> {
    await this.load();
    const sel = this.selectedHost();
    if (sel) {
      this.syncDefaultTargetVersion();
      await this.loadLogs(sel);
    }
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.err.set('');
    try {
      const r = await this.svc.list();
      const items = r.items ?? [];
      this.items.set(items);
      this.cache.set(r.cache ?? []);
      if (r.autoUpdate) this.autoCfg.set(r.autoUpdate);
      if (r.latest?.prerelease && !this.latestPre()) this.latestPre.set(r.latest.prerelease);
      if (r.latest?.stable && !this.latestStable()) this.latestStable.set(r.latest.stable);
      if (r.latest?.warning && !this.releaseWarn()) this.releaseWarn.set(r.latest.warning);
      const cur = this.form();
      if (!cur.addrPool && r.nextAddrPool) this.form.set({ ...cur, addrPool: r.nextAddrPool });
      const curHost = this.selectedHost();
      if (!this.creating()) {
        if (!curHost && items.length > 0) {
          this.pick(items[0]);
        } else if (curHost && !items.some((i) => i.host === curHost)) {
          if (items.length > 0) this.pick(items[0]);
          else this.newVps();
        }
      }
      const sel = this.selectedItem();
      if (sel) {
        this.layoutDraft.set({
          binPath: sel.binPath ?? '',
          configPath: sel.configPath ?? '',
          serviceName: sel.serviceName ?? '',
        });
      }
    } catch (e) {
      this.err.set(errMsg(e));
    } finally {
      this.loading.set(false);
    }
  }

  async loadReleases(force = false): Promise<void> {
    try {
      const r = await this.svc.availableVersions(force);
      this.releases.set(r.releases ?? []);
      this.latestPre.set(r.latest?.prerelease ?? '');
      this.latestStable.set(r.latest?.stable ?? '');
      this.releaseWarn.set(r.warning ?? '');
      if (!this.selectedVersion()) this.syncDefaultTargetVersion();
    } catch (e) {
      this.releaseWarn.set(errMsg(e));
    }
  }

  /** 选中台账里的一台，填进表单（密码留空 = 沿用） */
  pick(v: VpsItem): void {
    this.creating.set(false);
    this.selectedHost.set(v.host);
    if (v.sshVerified === false) {
      this.detailTab.set('deploy');
    } else if (this.detailTab() === 'term') {
      this.detailTab.set('version');
    }
    this.form.set({
      host: v.host, name: v.name, user: v.user, password: '', port: v.port,
      sni: v.sni, listenPort: v.listenPort, addrPool: v.addrPool, certMode: v.certMode,
      certPath: v.certPath, keyPath: v.keyPath, version: v.version,
    });
    this.layoutDraft.set({
      binPath: v.binPath ?? '',
      configPath: v.configPath ?? '',
      serviceName: v.serviceName ?? '',
    });
    this.probeRes.set(null);
    this.previewRes.set(null);
    this.deployRes.set(null);
    this.upgradeRes.set(null);
    this.showUpgradeLog.set(false);
    this.showStepDetails.set(false);
    this.expandedLogId.set(null);
    this.expandedClientIds.set({});
    this.copiedClientId.set('');
    this.closeInboundEditor();
    this.previewed.set(false);
    this.poolMsg.set('');
    this.err.set('');
    this.note.set('');
    this.syncDefaultTargetVersion();
    void this.loadLogs(v.host);
  }

  newVps(): void {
    this.creating.set(true);
    this.selectedHost.set('');
    this.form.set(blankForm(this.form().addrPool));
    this.layoutDraft.set({ binPath: '', configPath: '', serviceName: '' });
    this.probeRes.set(null);
    this.previewRes.set(null);
    this.deployRes.set(null);
    this.upgradeRes.set(null);
    this.updateLogs.set([]);
    this.selectedVersion.set('');
    this.showUpgradeLog.set(false);
    this.showStepDetails.set(false);
    this.expandedLogId.set(null);
    this.expandedClientIds.set({});
    this.copiedClientId.set('');
    this.closeInboundEditor();
    this.previewed.set(false);
    this.poolMsg.set('');
    this.err.set('');
    this.note.set('');
  }

  cancelCreate(): void {
    this.creating.set(false);
    const first = this.items()[0];
    if (first) this.pick(first);
  }

  patch(p: Partial<VpsReq>): void {
    this.form.set({ ...this.form(), ...p });
    // 任何字段改动都让「已预览」失效（防止改了参数直接部署）
    if (this.previewed()) {
      this.previewed.set(false);
      this.note.set('参数已改动，请重新预览后再部署');
    }
  }

  num(v: string, dflt: number): number {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
  }

  /** 保存台账（不连远端，统一处理新增与编辑） */
  async save(): Promise<void> {
    if (!this.form().host.trim()) {
      this.err.set('请先填写主机名或 IP');
      return;
    }
    const wasNew = this.creating() || !this.selectedHost();
    this.busy.set(true);
    this.err.set('');
    try {
      const r = await this.svc.save(this.form());
      this.creating.set(false);
      this.selectedHost.set(r.item.host);
      await this.load();
      const picked = this.items().find((i) => i.host === r.item.host);
      if (picked && wasNew) this.pick(picked);
      const msg = wasNew ? `已加入台账：${r.item.name || r.item.host}` : '台账已保存';
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      this.err.set(errMsg(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** 台账行上的 ssh 链接：选中这台并切到 SSH 终端标签（未验证则切到 SSH 凭据配置） */
  openTerm(v: VpsItem): void {
    this.pick(v);
    this.detailTab.set(v.sshVerified === false ? 'deploy' : 'term');
  }

  openDeploy(v: VpsItem): void {
    this.pick(v);
    this.detailTab.set('deploy');
  }

  hostLinkedPool(host: string) {
    return this.pool.findByVpsHost(host) ?? null;
  }

  hostBadge(v: VpsItem): { label: string; kind: 'ok' | 'bad' | 'dim' | 'warn' } {
    return hostManageState(v);
  }

  /** 探测：只读，不改远端 */
  async probe(): Promise<void> {
    this.busy.set(true);
    this.err.set('');
    this.probeRes.set(null);
    try {
      const r = await this.svc.probe(this.form());
      this.probeRes.set(r.probe);
      if (r.item) await this.load();
      // 已在跑的老部署：把远端现网端口/地址池/证书回填进表单，方便直接加入台账
      const { form, applied } = applyProbeToForm(this.form(), r.probe?.remote);
      if (applied.length) {
        this.form.set(form);
        this.previewed.set(false);
        this.note.set(`探测成功，已按现网配置回填：${applied.join('、')}（可改，改完再保存）`);
      } else {
        this.note.set('探测成功（只读，未改动远端）');
      }
    } catch (e) {
      this.err.set(errMsg(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** 保存 SSH 凭据并立即通过探测验证连接通道（未验证 VPS 人工处理主路径） */
  async saveAndVerifySsh(): Promise<void> {
    const f = this.form();
    const cur = this.selectedItem();
    if (!f.host.trim()) {
      this.err.set('请先填写主机名或 IP');
      return;
    }
    if (!f.password.trim() && !cur?.hasPassword) {
      this.err.set('请先填写 SSH 密码，再验证连接通道');
      return;
    }
    this.busy.set(true);
    this.err.set('');
    this.probeRes.set(null);
    try {
      const saved = await this.svc.save(f);
      const probed = await this.svc.probe(f);
      this.probeRes.set(probed.probe);
      const { form: nextForm, applied } = applyProbeToForm(f, probed.probe?.remote);
      if (applied.length) {
        this.form.set(nextForm);
        await this.svc.save(nextForm);
      }
      await this.load();
      const fresh = this.items().find((i) => i.host === saved.item.host);
      if (fresh) {
        this.pick(fresh);
        this.detailTab.set('deploy');
      }
      const msg = `✓ ${saved.item.name || saved.item.host} 的 SSH 连接通道已验证通过`;
      this.note.set(msg);
      this.toast.ok(msg);
      void this.probeVersions(saved.item.host);
      void this.loadClients(saved.item.host, true);
    } catch (e) {
      this.err.set(`SSH 验证失败：${errMsg(e)}`);
    } finally {
      this.busy.set(false);
    }
  }

  /** 预览：不连远端，只看将要执行的配置与脚本 */
  async preview(): Promise<void> {
    this.busy.set(true);
    this.err.set('');
    try {
      const r = await this.svc.preview(this.form());
      this.previewRes.set(r);
      this.previewOpen.set(true);
      this.previewed.set(true);
      this.note.set('已生成部署方案：确认脚本无误后点「部署」');
    } catch (e) {
      this.err.set(errMsg(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** 部署：真改远端 */
  async deploy(): Promise<void> {
    if (!this.canDeploy()) return;
    const f = this.form();
    const ok = await this.ui.ask({
      title: `在 ${f.host} 上部署 masque server？`,
      body: `会安装 ${f.user === 'root' ? 'root' : f.user} 名下的 sing-box、写 systemd 单元并启动 `
        + `sing-box-masque（UDP ${f.listenPort}）。远端已有配置会先备份；check 不通过会自动中止。`,
      okText: '开始部署',
      danger: true,
    });
    if (!ok) return;
    this.busy.set(true);
    this.err.set('');
    this.deployRes.set(null);
    this.poolMsg.set('');
    this.showLog.set(false);
    try {
      const r = await this.svc.deploy(f);
      this.deployRes.set(r);
      if (r.ok && r.node) this.addToPool(r);
      await this.load();
      if (r.ok && r.host) void this.loadClients(r.host, true);
    } catch (e) {
      // 后端失败会带 body（error/log/probe），尽量显示出来
      const body = (e as { error?: VpsDeployResp })?.error;
      if (body && typeof body === 'object') {
        this.deployRes.set(body);
        this.err.set(body.error || '部署失败');
      } else {
        this.err.set(errMsg(e));
      }
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }

  /** 部署成功 → 自动写进共享节点池并与当前 VPS 绑定 */
  private addToPool(r: VpsDeployResp): void {
    const item = this.items().find((i) => i.host === r.host);
    this.poolMsg.set(this.addNodeToPool(r.host, item?.name || r.host, r.node));
  }

  /** 共用：把 client 写入或更新到共享节点池并绑定 vpsHost */
  private addNodeToPool(host: string, _name: string, node: unknown): string {
    const obj = node as AnyObj | null | undefined;
    if (!obj || typeof obj !== 'object') return '未能入池：节点配置为空';
    const typ = String(obj['type'] ?? '').trim();
    const kind = typ === 'masque-client' || typ.startsWith('masque') ? 'endpoint' : 'outbound';
    const res = this.pool.upsertVpsClient(host, obj, kind);
    if (!res.ok) return '入池失败：' + (res.reason ?? '未知原因');
    if (res.renamed) {
      return `已同步共享节点池（tag 冲突已自动命名为 ${res.tag}）`;
    }
    return res.updated
      ? `已同步更新共享节点池：${res.tag}（${kind}）`
      : `已添加 client 到共享节点池：${res.tag}（${kind}）`;
  }

  /** 将当前 VPS 的 client 节点添加/同步到共享节点池 */
  async syncClientToPool(v: VpsItem, refreshFromRemote: boolean): Promise<void> {
    if (this.syncingClient() || this.busy()) return;
    if (refreshFromRemote && v.sshVerified === false) {
      this.toast.error('该 VPS SSH 尚未验证，请先配置 SSH 凭据并验证');
      this.detailTab.set('deploy');
      return;
    }
    if (!refreshFromRemote && v.sshVerified === false && !String(v.nodeJson ?? '').trim()) {
      this.toast.error('该 VPS 尚未验证 SSH 且无节点配置，请先验证 SSH');
      this.detailTab.set('deploy');
      return;
    }
    this.syncingClient.set(true);
    this.err.set('');
    this.poolMsg.set('');
    try {
      const r = await this.svc.fetchClient(v.host, refreshFromRemote);
      const up = this.pool.upsertVpsClient(v.host, r.node, r.kind);
      if (!up.ok) {
        this.err.set(`添加 client 到共享节点失败：${up.reason ?? '未知错误'}`);
        return;
      }
      await this.load();
      if (this.selectedHost() === v.host) {
        const refreshed = this.items().find((i) => i.host === v.host);
        if (refreshed) this.pick(refreshed);
      }
      const msg = up.updated
        ? `已从「${v.name || v.host}」同步更新共享节点「${up.tag}」`
        : `已添加 client「${up.tag}」到共享节点池，并与「${v.name || v.host}」关联`;
      this.poolMsg.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      const msg = `读取/同步 client 失败：${errMsg(e)}`;
      this.err.set(msg);
      this.toast.error(msg);
    } finally {
      this.syncingClient.set(false);
    }
  }

  /** 将当前表单中的服务端端口/SNI 与关联共享节点双向同步（会按需重启远端服务） */
  async syncServerAndClient(): Promise<void> {
    const cur = this.selectedItem();
    const lp = this.linkedPoolNode();
    const f = this.form();
    if (!cur || !lp || cur.sshVerified === false || this.busy() || this.syncingClient()) return;
    const sni = f.sni.trim() || cur.host;
    const ok = await this.ui.ask({
      title: `同步「${cur.name || cur.host}」的服务端与共享节点？`,
      body: `将共享节点「${lp.tag}」同步到 UDP 端口 ${f.listenPort} / SNI ${sni}，并在远端执行 sing-box check 校验后同步服务端配置（若配置有变更将重启服务）。`,
      okText: '确认同步',
    });
    if (!ok) return;
    this.syncingClient.set(true);
    this.err.set('');
    this.poolMsg.set('');
    try {
      const r = await this.svc.syncClient({
        host: cur.host,
        listenPort: f.listenPort,
        sni,
        applyRemote: true,
      });
      if (r.node) {
        this.pool.upsertVpsClient(cur.host, r.node, r.kind ?? lp.kind);
      }
      await this.load();
      const fresh = this.items().find((i) => i.host === cur.host);
      if (fresh) this.pick(fresh);
      const msg = r.note || '服务端与共享节点已同步';
      this.poolMsg.set(msg);
      this.toast.ok(msg);
      void this.loadClients(cur.host, true);
    } catch (e) {
      const msg = `同步 server & client 失败：${errMsg(e)}`;
      this.err.set(msg);
      this.toast.error(msg);
    } finally {
      this.syncingClient.set(false);
    }
  }

  // ---- 服务端 Client 清单（POST /vps/clients）----

  private async ensureClientsLoaded(host: string): Promise<void> {
    if (!host || this.clientsLoading()[host] || this.clientsMap()[host] || this.clientsErr()[host]) return;
    await this.loadClients(host, false);
  }

  async loadClients(host: string, force = false): Promise<void> {
    const h = String(host ?? '').trim();
    if (!h || this.clientsLoading()[h]) return;
    if (!force && this.clientsMap()[h]) return;
    this.clientsLoading.update((m) => ({ ...m, [h]: true }));
    this.clientsErr.update((m) => {
      const next = { ...m };
      delete next[h];
      return next;
    });
    try {
      const resp = await this.svc.listClients(h);
      if (!this.destroyed) {
        this.clientsMap.update((m) => ({ ...m, [h]: resp }));
      }
    } catch (e) {
      if (!this.destroyed) {
        this.clientsErr.update((m) => ({ ...m, [h]: errMsg(e) }));
      }
    } finally {
      if (!this.destroyed) {
        this.clientsLoading.update((m) => ({ ...m, [h]: false }));
      }
    }
  }

  toggleClientJson(id: string): void {
    this.expandedClientIds.update((m) => ({ ...m, [id]: !m[id] }));
  }

  isClientExpanded(id: string): boolean {
    return !!this.expandedClientIds()[id];
  }

  async copyClientJson(entry: VpsClientEntry): Promise<void> {
    const text = JSON.stringify(entry.node, null, 2);
    const ok = await copyText(text);
    if (!ok) {
      this.toast.error('无法写入剪贴板，请展开 JSON 手动复制');
      return;
    }
    this.copiedClientId.set(entry.id);
    if (this.copiedClientTimer) clearTimeout(this.copiedClientTimer);
    this.copiedClientTimer = setTimeout(() => {
      if (this.copiedClientId() === entry.id) this.copiedClientId.set('');
    }, 2000);
    this.toast.ok(`已复制 Client「${entry.tag}」JSON`);
  }

  protocolLabel(protocol: string): string {
    return clientProtocolLabel(protocol);
  }

  clientChips(entry: VpsClientEntry): string[] {
    return clientMetaChips(entry);
  }

  clientPoolStatus(entry: VpsClientEntry, host: string) {
    return matchClientInPool(entry, this.pool.nodes(), host, nodeFingerprint);
  }

  addClientEntryToPool(v: VpsItem, entry: VpsClientEntry, silent = false): { ok: boolean; msg: string } {
    if (!v?.host || !entry?.node) {
      return { ok: false, msg: '节点配置为空' };
    }
    let msg = '';
    if (entry.primary) {
      const res = this.pool.upsertVpsClient(v.host, entry.node, entry.kind);
      if (!res.ok) {
        const reason = `加入共享池失败：${res.reason ?? '未知错误'}`;
        if (!silent) {
          this.err.set(reason);
          this.toast.error(reason);
        }
        return { ok: false, msg: reason };
      }
      if (res.renamed) {
        msg = `已添加主 Client「${res.tag}」到共享池（原 tag 冲突已自动避让）`;
      } else if (res.updated) {
        msg = `已更新共享池中的主 Client「${res.tag}」`;
      } else {
        msg = `已添加主 Client「${res.tag}」到共享池，并与「${v.name || v.host}」关联`;
      }
    } else {
      const subApi = 'vps-client:' + v.host;
      const subName = v.name || v.host;
      const nodes = this.pool.nodes();
      const sameOwn = nodes.find((n) => n.sourceApi === subApi && n.tag === entry.tag);
      let targetNode = entry.node;
      let finalTag = entry.tag;
      let renamed = false;
      if (!sameOwn) {
        const taken = nodes.filter((n) => n.sourceApi !== subApi).map((n) => n.tag);
        finalTag = resolvePoolTag(entry.tag, taken);
        if (finalTag !== entry.tag) {
          targetNode = { ...structuredClone(entry.node), tag: finalTag };
          renamed = true;
        }
      }
      const res = this.pool.addNode({ api: subApi, name: subName }, targetNode, entry.kind);
      if (!res.ok) {
        const reason = `加入共享池失败：${res.reason ?? '未知错误'}`;
        if (!silent) {
          this.err.set(reason);
          this.toast.error(reason);
        }
        return { ok: false, msg: reason };
      }
      if (renamed) {
        msg = `已添加「${finalTag}」到共享池（原 tag 冲突已自动命名为 ${finalTag}）`;
      } else if (res.dup) {
        msg = `已更新共享池节点「${finalTag}」`;
      } else {
        msg = `已添加「${finalTag}」到共享池`;
      }
    }
    if (!silent) {
      this.err.set('');
      this.poolMsg.set(msg);
      this.toast.ok(msg);
    }
    return { ok: true, msg };
  }

  addAllClientsToPool(v: VpsItem): void {
    const sc = this.clientsMap()[v.host];
    if (!sc?.items?.length) return;
    let added = 0;
    let failed = 0;
    let lastErr = '';
    for (const entry of sc.items) {
      const st = this.clientPoolStatus(entry, v.host);
      if (st.state === 'synced') continue;
      const r = this.addClientEntryToPool(v, entry, true);
      if (r.ok) added += 1;
      else {
        failed += 1;
        lastErr = r.msg;
      }
    }
    if (added > 0 && failed === 0) {
      const msg = `已将「${v.name || v.host}」的 ${added} 个 Client 同步加入共享节点池`;
      this.err.set('');
      this.poolMsg.set(msg);
      this.toast.ok(msg);
    } else if (failed > 0) {
      const msg = `已同步 ${added} 个 Client，${failed} 个失败：${lastErr}`;
      this.err.set(msg);
      this.toast.error(msg);
    } else {
      this.toast.show('当前所有 Client 均已在共享池中', 'info');
    }
  }

  // ---- 服务端接入配置增删改（POST /vps/inbound/upsert | delete）----

  inboundTargetServices(): { service: string; configPath: string }[] {
    const sc = this.selectedClients();
    const out: { service: string; configPath: string }[] = [];
    const seen = new Set<string>();
    if (sc?.services?.length) {
      for (const s of sc.services) {
        if (!s.configPath || seen.has(s.configPath)) continue;
        seen.add(s.configPath);
        out.push({ service: s.service, configPath: s.configPath });
      }
    }
    const proxyCfg = '/etc/sing-box-proxy/config.json';
    if (!seen.has(proxyCfg)) {
      out.push({ service: 'sing-box-proxy', configPath: proxyCfg });
    }
    return out;
  }

  openCreateInbound(v: VpsItem): void {
    if (v.sshVerified === false || this.mutatingInbound() || this.busy()) return;
    const entries = this.selectedClients()?.items ?? [];
    const draft = createBlankInboundDraft(v, entries, 'shadowsocks');
    this.inboundEditor.set(draft);
    this.inboundEditorTab.set('form');
    this.inboundEditorErr.set('');
    this.inboundEditorLog.set('');
    this.inboundSyncPool.set(false);
    const preview = buildServerInboundFromDraft(draft, false);
    this.inboundJsonText.set(JSON.stringify(preview.inbound ?? {}, null, 2));
  }

  openEditInbound(v: VpsItem, entry: VpsClientEntry): void {
    if (v.sshVerified === false || this.mutatingInbound() || this.busy()) return;
    const draft = inboundDraftFromEntry(entry, v);
    this.inboundEditor.set(draft);
    this.inboundEditorTab.set('form');
    this.inboundEditorErr.set('');
    this.inboundEditorLog.set('');
    const st = this.clientPoolStatus(entry, v.host);
    this.inboundSyncPool.set(st.state !== 'none');
    const preview = buildServerInboundFromDraft(draft, false);
    this.inboundJsonText.set(JSON.stringify(preview.inbound ?? entry.serverConfig ?? {}, null, 2));
  }

  closeInboundEditor(): void {
    this.inboundEditor.set(null);
    this.inboundEditorErr.set('');
    this.inboundEditorLog.set('');
    this.inboundJsonText.set('');
  }

  patchInbound(patch: Partial<InboundFormDraft>): void {
    const cur = this.inboundEditor();
    if (!cur) return;
    const next: InboundFormDraft = { ...cur, ...patch };

    // 切换目标配置文件时自动同步服务名
    if (patch.configPath !== undefined && patch.service === undefined) {
      const hit = this.inboundTargetServices().find((s) => s.configPath === patch.configPath);
      if (hit) next.service = hit.service;
    }

    // 切换协议时自动补齐缺失的认证字段、默认 TLS 与默认 tag
    if (patch.protocol && patch.protocol !== cur.protocol) {
      const p = patch.protocol.toLowerCase();
      if ((p === 'vmess' || p === 'vless' || p === 'tuic') && !next.uuid) {
        next.uuid = generateInboundSecret('uuid');
      }
      if ((p === 'shadowsocks' || p === 'trojan' || p === 'hysteria2' || p === 'tuic' || p === 'anytls') && !next.password) {
        next.password = generateInboundSecret('password');
      }
      if (p === 'trojan' || p === 'hysteria2' || p === 'tuic' || p === 'anytls') {
        next.tlsEnabled = true;
        const vps = this.selectedItem();
        if (!next.tlsCertPath) next.tlsCertPath = vps?.certPath || '/etc/sing-box-masque/cert.pem';
        if (!next.tlsKeyPath) next.tlsKeyPath = vps?.keyPath || '/etc/sing-box-masque/key.pem';
      } else if (cur.mode === 'create' && cur.protocol !== 'trojan' && p === 'shadowsocks') {
        next.tlsEnabled = false;
      }
      if (cur.mode === 'create' && (!cur.tag || /-(in)$/.test(cur.tag))) {
        const sp = p === 'shadowsocks' ? 'ss' : p === 'hysteria2' ? 'hy2' : p;
        next.tag = `${sp}-${next.listenPort}-in`;
      }
    }

    // 在新增模式切换为 SS-2022 加密时生成兼容长度的 base64 密钥
    if (patch.method && patch.method !== cur.method && cur.mode === 'create') {
      if (patch.method === '2022-blake3-aes-128-gcm') {
        next.password = generateInboundSecret('ss2022-128');
      } else if (patch.method === '2022-blake3-aes-256-gcm') {
        next.password = generateInboundSecret('ss2022-256');
      }
    }

    // REALITY 一定要求 TLS 打开；离开支持的协议时自动关掉，避免写出非法组合
    if (patch.realityEnabled === true) {
      next.tlsEnabled = true;
      if (!next.realityHandshakeServer) next.realityHandshakeServer = '127.0.0.1';
      if (!next.realityHandshakePort) next.realityHandshakePort = 443;
    }
    if (patch.protocol && !supportsReality(next.protocol)) next.realityEnabled = false;

    // 勾选 TLS 时自动回填默认证书路径
    if (patch.tlsEnabled === true) {
      const vps = this.selectedItem();
      if (!next.tlsCertPath) next.tlsCertPath = vps?.certPath || '/etc/sing-box-masque/cert.pem';
      if (!next.tlsKeyPath) next.tlsKeyPath = vps?.keyPath || '/etc/sing-box-masque/key.pem';
      if (!next.tlsServerName && vps) next.tlsServerName = vps.sni || vps.host;
    }

    this.inboundEditor.set(next);
    this.inboundEditorErr.set('');
  }

  switchInboundTab(tab: 'form' | 'json'): void {
    const cur = this.inboundEditor();
    if (!cur || tab === this.inboundEditorTab()) return;
    this.inboundEditorErr.set('');
    if (tab === 'json') {
      const built = buildServerInboundFromDraft(cur, false);
      this.inboundJsonText.set(JSON.stringify(built.inbound ?? {}, null, 2));
      this.inboundEditorTab.set('json');
      return;
    }
    try {
      const parsed = JSON.parse(this.inboundJsonText() || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.inboundEditorErr.set('高级 JSON 必须是一个 JSON 对象');
        return;
      }
      const synced = inboundDraftFromServerObj(parsed as AnyObj, cur, this.selectedItem() ?? undefined);
      this.inboundEditor.set(synced);
      this.inboundEditorTab.set('form');
    } catch (e) {
      this.inboundEditorErr.set(`JSON 解析失败，无法切回表单模式：${errMsg(e)}`);
    }
  }

  /** 当前协议是否支持 REALITY（面板「TLS 伪装方式」选择器据此显示） */
  realityCapable(protocol: string): boolean {
    return supportsReality(protocol);
  }

  /** 生成 REALITY 密钥对（服务端本地 X25519 计算，不走远端 SSH） */
  async generateRealityKeypair(): Promise<void> {
    const cur = this.inboundEditor();
    if (!cur || this.mutatingInbound()) return;
    this.inboundEditorErr.set('');
    try {
      const res = await this.svc.realityKeypair();
      if (!res?.ok || !res.privateKey) {
        this.inboundEditorErr.set('生成 REALITY 密钥对失败：服务端未返回私钥');
        return;
      }
      const vps = this.selectedItem();
      const patch: Partial<InboundFormDraft> = {
        realityEnabled: true,
        realityPrivateKey: res.privateKey,
        realityPublicKey: res.publicKey,
        tlsEnabled: true,
      };
      if (!cur.realityShortId && res.shortId) patch.realityShortId = res.shortId;
      if (!cur.tlsServerName && vps) patch.tlsServerName = vps.sni || vps.host;
      this.patchInbound(patch);
    } catch (e) {
      this.inboundEditorErr.set(`生成 REALITY 密钥对失败：${errMsg(e)}`);
    }
  }

  /** 由当前私钥推算 public_key（手填私钥时用） */
  async deriveRealityPublicKey(): Promise<void> {
    const cur = this.inboundEditor();
    if (!cur) return;
    const priv = String(cur.realityPrivateKey ?? '').trim();
    if (!priv) {
      this.inboundEditorErr.set('请先填写或生成 REALITY 私钥');
      return;
    }
    this.inboundEditorErr.set('');
    try {
      const res = await this.svc.realityKeypair(priv);
      if (!res?.ok || !res.publicKey) {
        this.inboundEditorErr.set('推算 public_key 失败：请检查私钥是否合法');
        return;
      }
      this.patchInbound({ realityPublicKey: res.publicKey });
    } catch (e) {
      this.inboundEditorErr.set(`推算 public_key 失败：${errMsg(e)}`);
    }
  }

  /** 随机 short_id（1..16 位十六进制） */
  randomRealityShortId(): void {
    this.patchInbound({ realityShortId: generateRealityShortId() });
  }

  regenInboundSecret(field: 'password' | 'uuid' | 'wspath'): void {
    const cur = this.inboundEditor();
    if (!cur) return;
    if (field === 'uuid') {
      this.patchInbound({ uuid: generateInboundSecret('uuid') });
      return;
    }
    if (field === 'wspath') {
      this.patchInbound({ wsPath: generateInboundSecret('wspath') });
      return;
    }
    if (cur.protocol === 'shadowsocks') {
      if (cur.method === '2022-blake3-aes-128-gcm') {
        this.patchInbound({ password: generateInboundSecret('ss2022-128') });
        return;
      }
      if (cur.method === '2022-blake3-aes-256-gcm') {
        this.patchInbound({ password: generateInboundSecret('ss2022-256') });
        return;
      }
    }
    this.patchInbound({ password: generateInboundSecret('password') });
  }

  canDeleteClient(c: VpsClientEntry, sc: VpsClientsResp | null): boolean {
    if (!c || c.service === 'ledger') return false;
    const cfgPath = c.configPath;
    if (!cfgPath) return false;
    const layout = this.selectedLayout();
    const isPrimaryCfg = cfgPath === layout.configPath || c.service === layout.serviceName;
    if (!isPrimaryCfg) return true;
    const sameCfgCount = (sc?.items ?? []).filter((x) => x.configPath === cfgPath).length;
    return sameCfgCount > 1;
  }

  async saveInbound(v: VpsItem): Promise<void> {
    const ed = this.inboundEditor();
    if (!ed || !v?.host || this.mutatingInbound() || this.busy()) return;
    this.inboundEditorErr.set('');
    this.inboundEditorLog.set('');

    let inboundObj: AnyObj;
    let effectiveSection: 'inbounds' | 'endpoints' = ed.section;
    if (this.inboundEditorTab() === 'json') {
      try {
        const parsed = JSON.parse(this.inboundJsonText() || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          this.inboundEditorErr.set('接入配置 JSON 必须是一个对象');
          return;
        }
        inboundObj = parsed as AnyObj;
        const typ = String(inboundObj['type'] ?? '').trim().toLowerCase();
        effectiveSection = typ === 'masque-server' ? 'endpoints' : ed.section;
      } catch (e) {
        this.inboundEditorErr.set(`JSON 格式错误：${errMsg(e)}`);
        return;
      }
    } else {
      const built = buildServerInboundFromDraft(ed, true);
      if (!built.ok || !built.inbound) {
        this.inboundEditorErr.set(built.reason || '表单参数不完整');
        return;
      }
      inboundObj = built.inbound;
    }

    const wantSyncPool = this.inboundSyncPool();
    this.mutatingInbound.set(true);
    this.err.set('');
    try {
      const resp = await this.svc.upsertInbound({
        host: v.host,
        mode: ed.mode,
        service: ed.service,
        configPath: ed.configPath,
        section: effectiveSection,
        origTag: ed.origTag,
        origType: ed.origType,
        origPort: ed.origPort,
        origIndex: ed.origIndex,
        inbound: inboundObj,
      });
      if (resp.clients) {
        this.clientsMap.update((m) => ({ ...m, [v.host]: resp.clients! }));
      } else {
        void this.loadClients(v.host, true);
      }
      if (resp.item) {
        this.items.update((list) => list.map((it) => (it.host === v.host ? resp.item! : it)));
      }
      if (wantSyncPool && resp.clients?.items?.length) {
        const targetPort = Number(inboundObj['listen_port'] ?? ed.listenPort);
        const targetTag = String(inboundObj['tag'] ?? ed.tag);
        const match =
          resp.clients.items.find((c) => c.configPath === ed.configPath && c.sourceTag === targetTag && c.listenPort === targetPort)
          ?? resp.clients.items.find((c) => c.configPath === ed.configPath && c.listenPort === targetPort)
          ?? (effectiveSection === 'endpoints' ? resp.clients.items.find((c) => c.primary) : undefined);
        if (match) {
          this.addClientEntryToPool(v, match, true);
        }
      }
      this.closeInboundEditor();
      const msg = resp.note || '接入配置已应用到远端';
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      const body = (e as { error?: VpsInboundMutateResp })?.error;
      if (body && typeof body === 'object') {
        this.inboundEditorErr.set(body.error || '写入远端配置失败');
        this.inboundEditorLog.set(body.log || '');
      } else {
        this.inboundEditorErr.set(errMsg(e));
      }
    } finally {
      this.mutatingInbound.set(false);
    }
  }

  async deleteInbound(v: VpsItem, entry: VpsClientEntry): Promise<void> {
    if (!v?.host || this.mutatingInbound() || this.busy()) return;
    const sc = this.selectedClients();
    if (!this.canDeleteClient(entry, sc)) {
      this.toast.error('主服务的最后一条接入不能直接删除，请点击「编辑」修改参数');
      return;
    }
    const section: 'endpoints' | 'inbounds' = entry.section || (entry.kind === 'endpoint' ? 'endpoints' : 'inbounds');
    const origType = section === 'endpoints' ? 'masque-server' : entry.protocol;
    const ok = await this.ui.ask({
      title: `删除 ${v.name || v.host} 上的「${entry.tag}」？`,
      body: `将从 ${entry.service}（${entry.configPath}）移除 ${origType} :${entry.listenPort}。\n`
        + `远端操作前会自动备份并执行 sing-box check；若为非主服务且删除后无剩余入站，将自动停用该服务。共享节点池里已添加的节点将保留不动。`,
      okText: '确认删除',
      danger: true,
    });
    if (!ok) return;

    this.mutatingInbound.set(true);
    this.err.set('');
    try {
      const resp = await this.svc.deleteInbound({
        host: v.host,
        service: entry.service,
        configPath: entry.configPath,
        section,
        origTag: entry.sourceTag || '',
        origType,
        origPort: entry.listenPort,
        origIndex: typeof entry.index === 'number' ? entry.index : -1,
      });
      if (resp.clients) {
        this.clientsMap.update((m) => ({ ...m, [v.host]: resp.clients! }));
      } else {
        void this.loadClients(v.host, true);
      }
      if (resp.item) {
        this.items.update((list) => list.map((it) => (it.host === v.host ? resp.item! : it)));
      }
      if (this.inboundEditor() && this.inboundEditor()!.configPath === entry.configPath && this.inboundEditor()!.origIndex === entry.index) {
        this.closeInboundEditor();
      }
      const msg = resp.note || `已删除接入 ${entry.tag}`;
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      const body = (e as { error?: VpsInboundMutateResp })?.error;
      const msg = body && typeof body === 'object' && body.error ? body.error : errMsg(e);
      this.err.set(`删除接入失败：${msg}`);
      this.toast.error(msg);
    } finally {
      this.mutatingInbound.set(false);
    }
  }

  /** 删除台账（不动远端），二次确认 */
  async remove(v: VpsItem): Promise<void> {
    const ok = await this.ui.ask({
      title: `从台账删除 ${v.name || v.host}？`,
      body: '只删控制台里的记录，**不会**卸载远端服务；远端 sing-box-masque 会继续运行（若已关联共享节点，将仅解除关联、保留共享节点）。',
      okText: '删除记录',
      danger: true,
    });
    if (!ok) return;
    this.busy.set(true);
    try {
      await this.svc.remove(v.host);
      this.pool.unlinkVpsHost(v.host);
      if (this.selectedHost() === v.host) {
        this.selectedHost.set('');
        this.creating.set(false);
      }
      await this.load();
      this.note.set('台账记录已删除（远端未动）');
      this.toast.show(`已从台账删除 ${v.name || v.host}`, 'info');
    } catch (e) {
      this.err.set(errMsg(e));
    } finally {
      this.busy.set(false);
    }
  }

  readonly cacheVersions = computed(() => [...new Set(this.cache().map((c) => c.version))]);

  /** 从 99 缓存里挑出给这台机器用的候选包（按表单版本过滤） */
  readonly cacheHint = computed(() => {
    const list = this.cache();
    if (!list.length) return '99 上还没有缓存任何 sing-box 包（先去「⤓ 版本管理」下载）';
    return `99 已缓存 ${list.length} 个包：` + list.slice(0, 6).map((c) => `${c.version}${c.variant ? '/' + c.variant : ''}/${c.arch}`).join('、')
      + (list.length > 6 ? ' …' : '');
  });

  // ---- 版本管理与自动更新动作 ----

  latestForHost(v: VpsItem | null): string {
    if (!v) return '';
    if (v.updateChannel === 'stable') {
      return this.latestStable() || latestForChannel(this.releases(), 'stable');
    }
    return this.latestPre() || latestForChannel(this.releases(), 'prerelease');
  }

  hostCurrentVer(v: VpsItem): string {
    return this.verMap()[v.host]?.version || v.installedVersion || v.version || '';
  }

  hostHasNewer(v: VpsItem): boolean {
    return hasNewerVersion(this.hostCurrentVer(v), this.latestForHost(v));
  }

  statusInfo(status: string | undefined, hasChecked = false): { label: string; kind: 'ok' | 'bad' | 'warn' | 'dim' | 'run' } {
    return formatUpdateStatus(status, hasChecked);
  }

  hostProgress(host: string): VpsOpProgress | null {
    return this.progressMap()[host] ?? null;
  }

  liveElapsed(p: VpsOpProgress): number {
    if (p.status === 'running') {
      const st = Date.parse(p.startedAt);
      if (Number.isFinite(st)) {
        const diff = (this.nowMs() - st) / 1000;
        if (diff > p.elapsedSecs) return diff;
      }
    }
    return p.elapsedSecs ?? 0;
  }

  progressBarPct(p: VpsOpProgress): number {
    if (p.transfer && p.transfer.pct >= 0) return p.percent;
    if (p.transfer && p.transfer.pct < 0) return -1;
    return p.percent;
  }

  progressBadge(p: VpsOpProgress | null | undefined): string {
    return progressBadgeText(p);
  }

  transferText(t: VpsTransferStat | null | undefined): string {
    return formatTransfer(t);
  }

  stepSummary(steps: readonly VpsProgressStep[]): string {
    return summarizeStepTimings(steps);
  }

  actionTitle(p: VpsOpProgress): string {
    if (p.status === 'running') {
      switch (p.action) {
        case 'rollback': return '正在回滚 sing-box';
        case 'check': return '正在检查通道更新';
        default: return '正在升级 sing-box';
      }
    }
    switch (p.status) {
      case 'ok':
        if (p.action === 'rollback') return '✓ 回滚成功';
        if (p.action === 'check') return '✓ 通道检查完成';
        return '✓ 版本操作成功';
      case 'uptodate':
        return '✓ 已是最新版本';
      case 'skipped':
        return '— 已跳过自动更新';
      case 'rolled_back':
        return '⚠ 新版启动异常，已自动回滚';
      default:
        return p.action === 'rollback' ? '✗ 回滚失败' : '✗ 版本操作失败';
    }
  }

  dismissProgress(host: string): void {
    const cur = this.progressMap()[host];
    if (cur && cur.status !== 'running') {
      this.dismissedProgressAt.update((d) => ({ ...d, [host]: cur.startedAt }));
    }
    if (this.upgradeRes()?.host === host) {
      this.upgradeRes.set(null);
      this.showUpgradeLog.set(false);
    }
    this.showStepDetails.set(false);
  }

  private clearProgressDismissal(host: string): void {
    this.dismissedProgressAt.update((d) => {
      if (!(host in d)) return d;
      const next = { ...d };
      delete next[host];
      return next;
    });
  }

  triggerLabel(trigger: string): string {
    switch (trigger) {
      case 'auto': return '后台自动';
      case 'manual-sweep': return '巡检更新';
      case 'rollback': return '版本回滚';
      default: return '手动升级';
    }
  }

  shortTime(iso?: string): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
  }

  private syncDefaultTargetVersion(): void {
    const opts = this.versionOptions();
    if (this.selectedHasNewer()) {
      this.selectedVersion.set(this.selectedLatest());
      return;
    }
    const fallback = opts.cached[0] ?? opts.downloadable[0]?.version ?? '';
    this.selectedVersion.set(fallback);
  }

  patchLayout(p: Partial<{ binPath: string; configPath: string; serviceName: string }>): void {
    this.layoutDraft.set({ ...this.layoutDraft(), ...p });
  }

  toggleExpandLog(id: number): void {
    this.expandedLogId.update((cur) => (cur === id ? null : id));
  }

  async loadLogs(host: string): Promise<void> {
    try {
      const r = await this.svc.versionLogs(host, 20);
      if (this.selectedHost() === host) {
        this.updateLogs.set(r.items ?? []);
      }
    } catch {
      // 日志查询失败不打断主面板操作
    }
  }

  async probeVersions(host?: string): Promise<void> {
    if (this.probingVer()) return;
    if (host) {
      const target = this.items().find((i) => i.host === host);
      if (target?.sshVerified === false) {
        this.toast.error('该 VPS 尚未验证 SSH 连接通道，请先配置 SSH 凭据并验证');
        this.openDeploy(target);
        return;
      }
    }
    this.probingVer.set(true);
    this.err.set('');
    try {
      const r = await this.svc.probeVersions(host);
      const nextMap = { ...this.verMap() };
      for (const it of r.items ?? []) {
        nextMap[it.host] = it;
      }
      this.verMap.set(nextMap);
      await this.load();
      this.syncDefaultTargetVersion();
      const errs = (r.items ?? []).filter((x) => !!x.error);
      if (errs.length === 1 && host) {
        this.err.set(`${host} 探测提示：${errs[0].error}`);
      } else if (errs.length > 0) {
        this.note.set(`探测完成 ${(r.items ?? []).length} 台（其中 ${errs.length} 台有异常，见详情）`);
      } else {
        this.note.set(host ? `${host} 版本探测完成` : `已探测 ${(r.items ?? []).length} 台 VPS 的 sing-box 版本`);
      }
    } catch (e) {
      this.err.set(errMsg(e));
    } finally {
      this.probingVer.set(false);
    }
  }

  async upgradeSelected(): Promise<void> {
    const item = this.selectedItem();
    const target = this.selectedVersion().trim();
    if (!item || !target || this.upgrading() || this.busy() || this.autoRunning()) return;
    if (item.sshVerified === false) {
      this.toast.error('该 VPS 尚未验证 SSH 连接通道，请先配置 SSH 凭据并验证');
      this.detailTab.set('deploy');
      return;
    }
    const layout = this.selectedLayout();
    const curVer = this.selectedCurrentVer() || '未知';
    const ok = await this.ui.ask({
      title: `将 ${item.name || item.host} 的 sing-box 切换到 ${target}？`,
      body: `当前版本 ${curVer} → 目标 ${target}。\n`
        + `路径 ${layout.binPath} · 配置 ${layout.configPath} · 服务 ${layout.serviceName}。\n`
        + `若 99 缓存缺该包将自动下载；替换前会做 sing-box check 并将旧二进制压缩备份到 .prev.gz，不改配置与证书；重启不健康自动回滚。`,
      okText: '开始切换',
    });
    if (!ok) return;

    this.upgrading.set(item.host);
    this.err.set('');
    this.note.set('');
    this.upgradeRes.set(null);
    this.showUpgradeLog.set(false);
    this.showStepDetails.set(false);
    this.clearProgressDismissal(item.host);
    const opt = buildOptimisticProgress(
      item.host, item.name || item.host, 'upgrade', curVer === '未知' ? '' : curVer, target,
    );
    this.localPending.set(item.host, Date.now());
    this.progressMap.update((m) => ({ ...m, [item.host]: opt }));
    this.wasActive = true;
    this.startPolling();
    try {
      const res = await this.svc.upgradeVersion(item.host, target);
      this.upgradeRes.set(res);
      this.note.set(`${item.name || item.host} 已升级到 ${res.after || target}（用时 ${(res.secs ?? 0).toFixed(1)}s）`);
    } catch (e) {
      const body = (e as { error?: VpsUpgradeResp })?.error;
      if (body && typeof body === 'object') {
        this.upgradeRes.set(body);
        this.err.set(body.error || '升级失败');
      } else {
        this.err.set(errMsg(e));
      }
    } finally {
      this.localPending.delete(item.host);
      this.upgrading.set('');
      await this.pollProgressOnce();
      if (!this.anyActive()) this.stopPolling();
      await this.load();
      this.syncDefaultTargetVersion();
      await this.loadLogs(item.host);
    }
  }

  async rollbackSelected(): Promise<void> {
    const item = this.selectedItem();
    if (!item || !this.selectedHasBackup() || this.upgrading() || this.busy() || this.autoRunning()) return;
    if (item.sshVerified === false) {
      this.toast.error('该 VPS 尚未验证 SSH 连接通道，请先配置 SSH 凭据并验证');
      this.detailTab.set('deploy');
      return;
    }
    const layout = this.selectedLayout();
    const ok = await this.ui.ask({
      title: `回滚 ${item.name || item.host} 的 sing-box？`,
      body: `将从远端 ${layout.binPath}.prev.gz 解压恢复上一版本，校验配置后重启 ${layout.serviceName}；若回滚版不健康会自动切回当前版本。`,
      okText: '确认回滚',
      danger: true,
    });
    if (!ok) return;

    this.upgrading.set(item.host);
    this.err.set('');
    this.note.set('');
    this.upgradeRes.set(null);
    this.showUpgradeLog.set(false);
    this.showStepDetails.set(false);
    this.clearProgressDismissal(item.host);
    const opt = buildOptimisticProgress(
      item.host, item.name || item.host, 'rollback', this.selectedCurrentVer(), this.selectedProbe()?.backupVer ?? '',
    );
    this.localPending.set(item.host, Date.now());
    this.progressMap.update((m) => ({ ...m, [item.host]: opt }));
    this.wasActive = true;
    this.startPolling();
    try {
      const res = await this.svc.rollbackVersion(item.host);
      this.upgradeRes.set(res);
      this.note.set(`${item.name || item.host} 已回滚到 ${res.after || '上一版本'}（用时 ${(res.secs ?? 0).toFixed(1)}s）`);
    } catch (e) {
      const body = (e as { error?: VpsRollbackResp })?.error;
      if (body && typeof body === 'object') {
        this.upgradeRes.set(body);
        this.err.set(body.error || '回滚失败');
      } else {
        this.err.set(errMsg(e));
      }
    } finally {
      this.localPending.delete(item.host);
      this.upgrading.set('');
      await this.pollProgressOnce();
      if (!this.anyActive()) this.stopPolling();
      await this.load();
      this.syncDefaultTargetVersion();
      await this.loadLogs(item.host);
    }
  }

  async toggleAutoCfgEnabled(enabled: boolean): Promise<void> {
    await this.saveAutoConfig(enabled, this.autoCfg().intervalHours);
  }

  async changeAutoCfgInterval(hoursStr: string): Promise<void> {
    const h = this.num(hoursStr, 6);
    await this.saveAutoConfig(this.autoCfg().enabled, h);
  }

  private async saveAutoConfig(enabled: boolean, intervalHours: number): Promise<void> {
    this.err.set('');
    try {
      const r = await this.svc.saveAutoUpdateConfig(enabled, intervalHours);
      this.autoCfg.set(r.config);
      const msg = enabled ? `后台自动更新已开启（每 ${r.config.intervalHours} 小时巡检）` : '后台自动更新已暂停';
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      this.err.set(errMsg(e));
    }
  }

  async saveHostPolicy(patch: { autoUpdate?: boolean; updateChannel?: string }): Promise<void> {
    const item = this.selectedItem();
    if (!item) return;
    this.err.set('');
    try {
      await this.svc.saveAutoUpdatePolicy({ host: item.host, ...patch });
      await this.load();
      this.syncDefaultTargetVersion();
      const msg = `已更新 ${item.name || item.host} 的自动更新策略`;
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      this.err.set(errMsg(e));
    }
  }

  async saveLayoutOverride(): Promise<void> {
    const item = this.selectedItem();
    if (!item) return;
    const d = this.layoutDraft();
    this.err.set('');
    try {
      await this.svc.saveAutoUpdatePolicy({
        host: item.host,
        binPath: d.binPath.trim(),
        configPath: d.configPath.trim(),
        serviceName: d.serviceName.trim(),
      });
      await this.load();
      const msg = `已保存 ${item.name || item.host} 的路径/服务配置`;
      this.note.set(msg);
      this.toast.ok(msg);
    } catch (e) {
      this.err.set(errMsg(e));
    }
  }

  async runSweep(host?: string): Promise<void> {
    if (this.autoRunning() || this.upgrading() || this.busy()) return;
    if (host) {
      const target = this.items().find((i) => i.host === host);
      if (target?.sshVerified === false) {
        this.toast.error('该 VPS 尚未验证 SSH 连接通道，请先配置 SSH 凭据并验证');
        this.openDeploy(target);
        return;
      }
    }
    this.autoRunning.set(true);
    this.localSweepPending = true;
    this.err.set('');
    this.note.set(host ? `正在按通道检查并更新 ${host}…` : '正在按通道巡检并滚动更新已开启自动更新的 VPS…');
    if (host) {
      this.clearProgressDismissal(host);
      const it = this.items().find((i) => i.host === host);
      const opt = buildOptimisticProgress(host, it?.name || host, 'check', it ? this.hostCurrentVer(it) : '', '');
      this.localPending.set(host, Date.now());
      this.progressMap.update((m) => ({ ...m, [host]: opt }));
    } else if (!this.sweepProgress()?.running) {
      const now = new Date().toISOString();
      this.sweepProgress.set({
        running: true, trigger: 'manual-sweep', total: this.autoEnabledCount(), index: 0,
        stage: 'releases', detail: '正在发起巡检更新…', updated: 0, skipped: 0, failed: 0,
        startedAt: now, updatedAt: now, elapsedSecs: 0,
      });
    }
    this.wasActive = true;
    this.startPolling();
    try {
      const r = await this.svc.runAutoUpdate(host);
      this.note.set(r.note || `检查完成（升级 ${r.updated ?? 0}，跳过 ${r.skipped ?? 0}，失败 ${r.failed ?? 0}）`);
      if (!r.ok && r.error) this.err.set(r.error);
    } catch (e) {
      this.err.set(errMsg(e));
    } finally {
      if (host) this.localPending.delete(host);
      this.localSweepPending = false;
      this.autoRunning.set(false);
      await this.pollProgressOnce();
      if (!this.anyActive()) this.stopPolling();
      await this.load();
      const sel = this.selectedHost();
      if (sel) {
        this.syncDefaultTargetVersion();
        await this.loadLogs(sel);
      }
    }
  }
}