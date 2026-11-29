import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { BackendsService } from './backends.service';
import { ClashService } from './clash.service';
import { Backend } from './models';

/** 一条日志行：级别 + 文本 */
interface LogLine {
  type: string;
  text: string;
}

/**
 * 「日志」子页：连接 clash_api /logs WebSocket，支持级别切换 / 暂停 / 清空 / 自动贴底。
 * 组件销毁（切走子页或切换后端）时自动断开 WebSocket。
 */
@Component({
  selector: 'app-logs-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  template: `
    <div class="logpage">
      <div class="bar">
        <select [value]="level()" (change)="setLevel($any($event.target).value)">
          @for (l of levels; track l) {
            <option [value]="l">{{ l }}</option>
          }
        </select>
        <button (click)="paused.set(!paused())">{{ paused() ? '继续' : '暂停' }}</button>
        <button (click)="logLines.set([])">清空</button>
        <span class="dim small">切走该 tab 即断开 WebSocket</span>
      </div>
      <div class="logbox" #logbox (scroll)="onLogScroll()">
        @for (l of logLines(); track $index) {
          <div class="logline">
            <span class="lv {{ l.type }}">{{ l.type }}</span>{{ l.text }}
          </div>
        } @empty {
          <div class="dim small">等待日志…</div>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
    }
    .logpage {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .logpage > .bar {
      flex: 0 0 auto;
    }
  `,
})
export class LogsPane implements OnDestroy {
  readonly backend = input.required<Backend>();

  private readonly clash = inject(ClashService);
  private readonly bsvc = inject(BackendsService);

  readonly paused = signal(false);
  readonly level = signal('info');
  readonly logLines = signal<LogLine[]>([]);
  readonly levels = ['debug', 'info', 'warn', 'error'];

  private readonly logBox = viewChild<ElementRef<HTMLDivElement>>('logbox');
  private ws: WebSocket | null = null;
  private stickToBottom = true;

  constructor() {
    effect(() => {
      const b = this.backend();
      this.bsvc.globalKey();
      if (this.bsvc.valid(b)) this.startLogs();
      else this.stopLogs();
    });
  }

  ngOnDestroy(): void {
    this.stopLogs();
  }

  setLevel(l: string): void {
    this.level.set(l);
    if (this.bsvc.valid(this.backend())) this.startLogs();
  }

  onLogScroll(): void {
    const el = this.logBox()?.nativeElement;
    if (!el) return;
    this.stickToBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
  }

  private startLogs(): void {
    this.stopLogs();
    this.logLines.set([]);
    try {
      this.ws = new WebSocket(this.clash.logsUrl(this.backend(), this.level()));
    } catch (e) {
      this.pushLog('error', '无法建立 WebSocket：' + ((e as Error)?.message ?? e));
      return;
    }
    this.pushLog('info', `— 已连接 ${this.level()} 日志 —`);
    this.ws.onmessage = (ev) => {
      if (this.paused()) return;
      let type = 'info';
      let text = String(ev.data);
      try {
        const m = JSON.parse(String(ev.data)) as { type?: string; payload?: string };
        type = m.type ?? 'info';
        text = m.payload ?? text;
      } catch {
        /* 纯文本行 */
      }
      this.pushLog(type, text);
    };
    this.ws.onerror = () => this.pushLog('error', '— 日志连接出错（密钥不对 / ws 被拦？）—');
    this.ws.onclose = () => this.pushLog('info', '— 连接已关闭 —');
  }

  private stopLogs(): void {
    if (!this.ws) return;
    this.ws.onmessage = null;
    this.ws.onerror = null;
    this.ws.onclose = null;
    try {
      this.ws.close();
    } catch {
      /* 忽略关闭异常 */
    }
    this.ws = null;
  }

  private pushLog(type: string, text: string): void {
    this.logLines.update((l) => [...l.slice(-299), { type, text }]);
    if (this.stickToBottom) {
      setTimeout(() => {
        const el = this.logBox()?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight;
      }, 0);
    }
  }
}
