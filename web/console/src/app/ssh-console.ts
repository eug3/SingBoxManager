import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed,
  effect, inject, input, signal, viewChild,
} from '@angular/core';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { SshService, SshTarget } from './ssh.service';
import { errMsg } from './util';

/** UTF-8 字符串 → base64（按键内容） */
function b64encode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** base64 → 字节（输出内容，交给 xterm 直接写） */
function b64decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 「SSH 控制台」tab —— 浏览器里的交互式终端。
 *
 * 数据通路：输出走 EventSource(/ssh/stream，SSE)，输入与调窗口走 POST。
 * 之所以不用 WebSocket：服务是明文 HTTP、且 EventSource 会自动带登录 Cookie，
 * 免去在 query 里塞密钥（那会进访问日志）。
 *
 * 能连的机器只能来自服务端的 /ssh/targets（已登记的路由 + VPS 台账），
 * 前端传不了任意 host —— 避免把这个页面变成 SSH 跳板。
 */
@Component({
  selector: 'app-ssh-console',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ssh-console.html',
})
export class SshConsole implements AfterViewInit, OnDestroy {
  /**
   * 固定目标（如 'router:192.168.31.32'）：给了就不显示下拉框，并在挂载后自动连接。
   * 用于「路由 → 配置 → 终端」与「VPS 台账 → 终端」这类"已知要连哪台"的入口。
   */
  readonly target = input<string>('');
  /** 目标类别过滤：all（默认）/ vps（顶部 tab 只列 VPS）/ router */
  readonly kind = input<string>('all');
  /** 面板高度（嵌在别的页面里时给个矮一点的值） */
  readonly height = input<string>('');

  private readonly svc = inject(SshService);
  private readonly hostRef = viewChild<ElementRef<HTMLDivElement>>('termHost');

  readonly targets = signal<SshTarget[]>([]);
  readonly picked = signal('');
  readonly status = signal<'idle' | 'connecting' | 'open' | 'closed' | 'error'>('idle');
  readonly err = signal('');
  readonly info = signal('');
  /** 已连接的目标名（状态条显示） */
  readonly currentName = computed(() => {
    const t = this.targets().find((x) => x.id === this.picked());
    return t ? `${t.name || t.host}（${t.user}@${t.host}:${t.port}）` : '';
  });

  private term?: Terminal;
  private es?: EventSource;
  private sid = '';
  /** 断线后是否已手动断开（避免重复 close 请求） */
  private closing = false;
  private destroyed = false;
  private connectSeq = 0;
  private readonly ready = signal(false);
  private lastAutoTarget = '';

  constructor() {
    effect(() => {
      if (!this.ready()) return;
      const fixed = this.target();
      if (!fixed || fixed === this.lastAutoTarget) return;
      this.lastAutoTarget = fixed;
      if (this.status() === 'open' || this.status() === 'connecting') this.disconnect();
      if (!this.visible().length) {
        this.picked.set('');
        this.err.set(`服务端没有登记 ${fixed} 这个目标（先去「路由凭据」或「远程 VPS」台账保存）`);
        return;
      }
      this.picked.set(fixed);
      void this.connect();
    });
  }

  /** 按 kind / target 过滤后的目标列表 */
  private readonly visible = computed(() => {
    const k = this.kind();
    const fixed = this.target();
    return this.targets().filter((t) => {
      if (fixed) return t.id === fixed;
      return k === 'all' ? true : t.kind === k;
    });
  });

  ngAfterViewInit(): void {
    const host = this.hostRef();
    if (!host) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace",
      scrollback: 3000,
      theme: {
        background: '#0b1220',
        foreground: '#d7e2f0',
        cursor: '#4ade80',
        selectionBackground: '#25405f',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.nativeElement);
    try {
      fit.fit();
    } catch {
      /* 容器还没尺寸时忽略 */
    }
    term.onData((d) => this.sendInput(d));
    term.onResize(({ cols, rows }) => {
      if (this.sid && this.status() === 'open') void this.svc.resize(this.sid, cols, rows).catch(() => undefined);
    });
    this.term = term;
    // 容器尺寸变化时重新 fit（窗口缩放 / 切 tab）
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        try {
          fit.fit();
        } catch {
          /* 忽略 */
        }
      });
      ro.observe(host.nativeElement);
      this.ro = ro;
    }
    void this.loadTargets().then(() => {
      if (!this.destroyed) this.ready.set(true);
    });
  }

  private ro?: ResizeObserver;

  ngOnDestroy(): void {
    this.destroyed = true;
    this.disconnect();
    this.ro?.disconnect();
    this.term?.dispose();
  }

  async loadTargets(): Promise<void> {
    try {
      const r = await this.svc.targets();
      if (this.destroyed) return;
      this.targets.set(r.targets ?? []);
      if (!this.picked() && this.visible().length) this.picked.set(this.visible()[0].id);
      this.err.set('');
    } catch (e) {
      if (this.destroyed) return;
      this.err.set('读取可连接目标失败：' + errMsg(e));
    }
  }

  /** 连接：开 SSH 会话 + 挂 SSE 输出流 */
  async connect(): Promise<void> {
    const target = this.picked();
    if (!target || !this.term || this.destroyed) return;
    this.disconnect();
    const seq = ++this.connectSeq;
    this.closing = false;
    this.status.set('connecting');
    this.err.set('');
    this.info.set('');
    const { cols, rows } = this.term;
    try {
      const r = await this.svc.open(target, cols, rows);
      if (this.destroyed || seq !== this.connectSeq) {
        void this.svc.close(r.id).catch(() => undefined);
        return;
      }
      this.sid = r.id;
      this.status.set('open');
      this.term.focus();
      this.term.writeln(`\x1b[32m● 已连接 ${r.target.name || r.target.host}（${r.target.user}@${r.target.host}）\x1b[0m`);
      const es = new EventSource(`/ssh/stream?id=${encodeURIComponent(r.id)}`);
      es.onmessage = (ev) => {
        if (this.destroyed || !ev.data) return;
        try {
          this.term?.write(b64decode(ev.data));
        } catch {
          /* 单块解码失败就跳过 */
        }
      };
      es.addEventListener('end', () => {
        es.close();
        if (this.destroyed) return;
        if (this.status() === 'open') {
          this.status.set('closed');
          this.info.set('会话已结束（远端 shell 退出或超时），可重新连接');
        }
      });
      es.onerror = () => {
        // EventSource 默认会自动重连；这里主动关掉，交给用户重新「连接」
        es.close();
        if (this.destroyed) return;
        if (this.status() === 'open') {
          this.status.set('error');
          this.err.set('输出流断开（网络或服务重启），请重新连接');
        }
      };
      this.es = es;
    } catch (e) {
      if (this.destroyed || seq !== this.connectSeq) return;
      this.status.set('error');
      this.err.set(errMsg(e));
    }
  }

  /** 主动断开：关 SSE + 通知服务端清会话 */
  disconnect(): void {
    this.connectSeq += 1;
    this.pending = [];
    if (this.es) {
      this.es.close();
      this.es = undefined;
    }
    const id = this.sid;
    this.sid = '';
    if (id && !this.closing) {
      this.closing = true;
      void this.svc.close(id).catch(() => undefined);
    }
    if (this.status() === 'open' || this.status() === 'connecting') {
      this.status.set('closed');
      if (!this.destroyed) this.term?.writeln('\r\n\x1b[33m● 已断开\x1b[0m');
    }
  }

  /** 按键 → 服务端（队列化，避免快速输入时并发请求乱序） */
  private sendInput(data: string): void {
    if (!this.sid || this.status() !== 'open') return;
    const id = this.sid;
    const payload = b64encode(data);
    if (!payload) return;
    this.pending.push(payload);
    void this.flush(id);
  }

  private pending: string[] = [];
  private flushing = false;

  private async flush(id: string): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      // 逐条发送，保证按键顺序（每条约几十字节，延迟可忽略）
      while (this.pending.length) {
        const next = this.pending.shift();
        if (!next) break;
        await this.svc.input(id, next);
      }
    } catch (e) {
      this.err.set('发送按键失败：' + errMsg(e));
    } finally {
      this.flushing = false;
      if (this.pending.length && this.sid === id) void this.flush(id);
    }
  }

  termStyle(): Record<string, string> {
    const h = this.height();
    return h ? { height: h, minHeight: '240px' } : {};
  }

  /** 标题按类别（顶部 tab 用）；固定目标时父面板已有标题，不重复显示 */
  titleText(): string {
    return this.kind() === 'vps' ? '🖥 VPS 终端' : this.kind() === 'router' ? '🖥 路由终端' : '🖥 SSH 控制台';
  }

  statusLabel(): string {
    switch (this.status()) {
      case 'open': return '已连接';
      case 'connecting': return '连接中…';
      case 'closed': return '已断开';
      case 'error': return '出错';
      default: return '未连接';
    }
  }
}
