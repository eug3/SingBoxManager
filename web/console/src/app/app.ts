/**
 * app 根壳 —— 控制台的固定外壳（100dvh，滚动只发生在各面板内部，见 styles.css）。
 * 结构自上而下：
 *  - 顶栏：标题 + 存储状态点（SMB/SFTP 文件通道 + 公网 URL 体检，点击重测）+ ⚙ 存储配置齿轮；
 *  - 来源受信横幅：页面来源不在白名单时提示换入口；
 *  - 主 tab：各后端面板（草稿带 ✎ 标记）/ ＋添加后端 / 规则编辑；
 *  - 页脚：控制台版本、当前生效后端的 sing-box 版本、发布链路与入口信息。
 * 密钥不在顶栏填写：统一走「配置」页的连接门禁或各后端「⚙ 后端配置」。
 */
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { BackendPane } from './backend-pane';
import { RuleEditor } from './rule-editor';
import { VersionPane } from './version-pane';
import { VpsPane } from './vps-pane';
import { BackendsService } from './backends.service';
import { PoolApiService } from './pool-api.service';
import { SharedPoolService } from './shared-pool.service';
import { SharedPanel } from './shared-panel';
import { ClashService } from './clash.service';
import { Backend, CONSOLE_VERSION, PAGE_ORIGINS } from './models';
import type { PaneTab } from './backend-pane';
import { ShareHealthService } from './share-health.service';
import { ShareConfigDialog } from './share-config';
import { ConfirmDialog } from './confirm-dialog';
import { Toast } from './toast';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SharedPanel, BackendPane, RuleEditor, VersionPane, VpsPane, ShareConfigDialog, ConfirmDialog, Toast],
  templateUrl: './app.html',
})
/** 根组件：组装顶栏 / 主 tab / 内容区 / 页脚，并驱动存储体检与 sing-box 版本探测 */
export class App {
  /** 后端列表服务：后端增删改、全局密钥与有效性判断 */
  readonly bsvc = inject(BackendsService);
  /** 共享池与后端持久化：启动时挂接传输层并从 99 后端拉取（自动迁移旧 localStorage） */
  private readonly pool = inject(SharedPoolService);
  private readonly poolApi = inject(PoolApiService);
  /** clash_api 客户端：这里只用于探测 sing-box 版本 */
  private readonly clash = inject(ClashService);
  /** 存储体检服务：周期性探测文件通道与公网 URL */
  private readonly shareHealth = inject(ShareHealthService);
  /** 页脚展示的控制台版本号 */
  readonly version = CONSOLE_VERSION;
  /** 底部信息条：当前生效后端的 sing-box 版本 */
  readonly sbVersion = signal('');
  /** 全部后端（含未保存草稿）：主 tab 与内容区据此渲染 */
  readonly backends = this.bsvc.backends;
  /** 当前主 tab：'b'+序号 = 第 n 个后端面板，'edit' = 规则编辑；没有后端时落在规则编辑 */
  readonly active = signal<string>(this.backends().length ? 'b0' : 'edit');
  /** 从共享池跳到「远程 VPS」时聚焦的主机/分页与触发序号 */
  readonly vpsFocusHost = signal<string | null>(null);
  readonly vpsFocusTab = signal<'version' | 'deploy' | 'term' | null>(null);
  readonly vpsFocusSeq = signal(0);

  /** 从其它页面跳到「远程 VPS」并选中指定主机 */
  openVpsHost(ev: { host: string; tab?: 'version' | 'deploy' | 'term' }): void {
    this.vpsFocusHost.set(ev.host);
    this.vpsFocusTab.set(ev.tab ?? null);
    this.vpsFocusSeq.update((n) => n + 1);
    this.active.set('vps');
  }

  /** 从其它页面跳到「共享编辑」 */
  openSharedPool(): void {
    this.active.set('pool');
  }
  /** 退出登录：服务端清 Cookie 后回到登录页 */
  logout(): void {
    location.href = '/logout';
  }

  /** 上一次停在的后端下标（切到「规则编辑 / 共享编辑」页时用来给共享编辑选默认来源） */
  private readonly lastBackendIdx = signal<number | null>(this.backends().length ? 0 : null);

  /** 当前激活的后端（停在编辑类页面时给共享编辑做默认来源） */
  readonly activeBackend = computed(() => {
    const i = this.activeIndex() ?? this.lastBackendIdx();
    return i === null ? null : this.backends()[i] ?? null;
  });
  /** 当前激活后端的下标（active 不是 'b<n>' 时为 null，即停在规则编辑） */
  readonly activeIndex = computed<number | null>(() => {
    const m = /^b(\d+)$/.exec(this.active());
    const i = m ? Number(m[1]) : -1;
    return i >= 0 && i < this.backends().length ? i : null;
  });

  /** 每个后端各自记住的子页（优先按 backend.api 键存，未保存草稿按序号兜底） */
  private readonly panes = signal<Record<string, PaneTab>>({});
  private paneKey(i: number): string {
    const b = this.backends()[i];
    return b?.api || `draft:${i}`;
  }
  /** 某后端当前应落在的子页 */
  paneOf(i: number): PaneTab {
    return this.panes()[this.paneKey(i)] ?? 'overview';
  }
  /** 记录某后端切到了哪个子页 */
  onPaneChange(i: number, t: PaneTab): void {
    const k = this.paneKey(i);
    this.panes.update((m) => ({ ...m, [k]: t }));
  }
  /** 当前页面来源是否受信（不受信时模板显示横幅提示） */
  readonly originOk = PAGE_ORIGINS.includes(location.origin);
  /** 受信来源清单（横幅文案用） */
  readonly origins = PAGE_ORIGINS;

  /** 文件通道 + 公网 URL 体检结果（顶栏右侧那个点） */
  readonly share = this.shareHealth.health;
  /** 齿轮弹窗开关 */
  readonly shareCfgOpen = signal(false);

  /** 顶栏状态点文案：SMB/SFTP 文件通道 + 公网 HTTP 读取是否都通 */
  readonly statusText = computed(() => {
    const h = this.share();
    if (!h) return '存储 · 检测中…';
    const mode = h.file.mode.startsWith('smb') ? 'SMB' : h.file.mode.startsWith('sftp') ? 'SFTP' : '本地';
    const file = h.file.ok ? `${mode} ✓ ${h.file.files} 文件` : `${mode} ✗`;
    const http = h.http.ok ? `HTTP ${h.http.status}` : h.http.status ? `HTTP ${h.http.status}` : 'HTTP ✗';
    return `存储 · ${file} · ${http}`;
  });

  /** 悬停提示：把体检细节摊开 */
  readonly statusTitle = computed(() => {
    const h = this.share();
    if (!h) return '正在检查文件通道与公网 URL…';
    const f = h.file;
    const x = h.http;
    return [
      `文件通道：${f.mode}`,
      f.ok ? `  ✓ ${f.detail}（${f.ms}ms）` : `  ✗ ${f.error ?? '不可用'}`,
      `公网 URL：${x.url}`,
      x.ok ? `  ✓ ${x.status} · ${x.size}B（${x.ms}ms）` : `  ✗ ${x.error ?? '状态 ' + x.status}`,
      '点击重新检测',
    ].join('\n');
  });

  /** 点击状态点：立即重测 */
  probeShare(): void {
    void this.shareHealth.probe();
  }

  /** 齿轮：打开存储配置弹窗 */
  openShareConfig(e: Event): void {
    e.stopPropagation(); // 别触发状态点的重测
    this.shareCfgOpen.set(true);
  }

  /** 弹窗关闭：改了配置就立刻重新体检 */
  onShareCfgClosed(ev: { changed: boolean }): void {
    this.shareCfgOpen.set(false);
    if (ev.changed) void this.shareHealth.probe();
  }

  private lastVerKey = '';

  constructor() {
    void this.bsvc.syncFromServer();
    this.pool.attachRemote(this.poolApi);
    void this.pool.syncFromServer();
    this.shareHealth.start(); // 每 30s 体检一次文件通道 + 公网 URL
    // 若远端同步导致列表变短、当前激活的后端下标越界，自动切回首个可用后端或规则编辑
    effect(() => {
      if (/^b\d+$/.test(this.active()) && this.activeIndex() === null) {
        this.active.set(this.backends().length ? 'b0' : 'edit');
      }
    });
    // 记录最近停留的后端（给共享编辑页做默认来源）
    effect(() => {
      const i = this.activeIndex();
      if (i !== null) this.lastBackendIdx.set(i);
    });
    // 生效后端（或它的密钥）变化时重新探测 sing-box 版本（按 api|key 去重）
    effect(() => {
      const b = this.backends().find((x) => this.bsvc.valid(x));
      const key = b ? `${b.api}|${this.bsvc.keyFor(b)}` : '';
      if (key === this.lastVerKey) return;
      this.lastVerKey = key;
      void this.loadVersion(b, key);
    });
  }

  /** 底部信息条的 sing-box 版本：取第一个有效后端探测 */
  private async loadVersion(b: Backend | undefined, verKey: string): Promise<void> {
    if (!b) {
      this.sbVersion.set('');
      return;
    }
    try {
      const v = await this.clash.version(b);
      if (verKey === this.lastVerKey) this.sbVersion.set(v?.version ?? '');
    } catch {
      if (verKey === this.lastVerKey) this.sbVersion.set('');
    }
  }

  /** 「＋ 添加后端」：新建一个草稿后端并立即切到它的 tab */
  addBackend(): void {
    const i = this.bsvc.addDraft();
    this.active.set('b' + i);
  }

  /** 某后端面板被删除后回到第一个后端；没有后端时落在规则编辑 */
  onRemoved(): void {
    this.active.set(this.backends().length ? 'b0' : 'edit');
  }
}