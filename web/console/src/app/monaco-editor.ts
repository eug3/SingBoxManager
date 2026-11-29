/**
 * monaco-editor.ts — Monaco 编辑器的 Angular 受控封装。
 *
 * 走本站 vendored 的 AMD loader（/static/monaco/vs，离线可用），不引 npm monaco。
 * input value 受控：外部 set 与编辑器内部 change 通过「回环抑制」避免互相触发；
 * output valueChange 把内容抛给父组件（配置页/规则编辑做即时校验）。
 * 语言固定 json；销毁时 dispose model/editor 防泄漏。
 */
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  afterNextRender,
  effect,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    require?: any;
    monaco?: any;
  }
}

/** 全局只加载一次 Monaco（多个编辑器实例共享同一个 loader Promise） */
let loading: Promise<any> | null = null;

/** 从本站 /static/monaco/vs 异步加载 Monaco（AMD loader，离线可用，不依赖 CDN） */
function loadMonaco(): Promise<any> {
  if (window.monaco) return Promise.resolve(window.monaco);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/static/monaco/vs/loader.js';
    script.onload = () => {
      const req = window.require;
      if (!req) return reject(new Error('Monaco loader 未提供 require'));
      req.config({ paths: { vs: '/static/monaco/vs' } });
      req(['vs/editor/editor.main'], () => {
        const monaco = window.monaco;
        if (!monaco) return reject(new Error('Monaco 初始化失败'));
        monaco.languages.json?.jsonDefaults?.setDiagnosticsOptions?.({ validate: true, allowComments: false });
        resolve(monaco);
      });
    };
    script.onerror = () => reject(new Error('Monaco loader.js 加载失败（/static/monaco/vs 未部署？）'));
    document.head.appendChild(script);
  }).catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

export interface MonacoRevealTarget {
  seq: number;
  line: number;
  col: number;
  length?: number;
}

@Component({
  selector: 'app-monaco-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) {
      <div class="banner show">✗ {{ error() }}</div>
    }
    <div class="monaco-host" #host></div>
  `,
  styles: `
    /* 默认就是「100% 高度」：撑满父容器（父容器需给出确定高度或 flex 剩余空间）；
       加 .fill 时再显式吃满 flex 剩余空间（编辑器页面用） */
    :host { display: flex; flex-direction: column; min-height: 0; min-width: 0; height: 100%; }
    :host(.fill) { flex: 1 1 auto; }
    .monaco-host { width: 100%; height: 100%; min-height: 180px; border: 1px solid var(--line); }
    :host(.fill) .monaco-host { flex: 1 1 auto; min-height: 180px; }
  `,
  host: { '[class.fill]': 'fill()' },
})
/**
 * Monaco 编辑器封装 — [value] 进 /(valueChange) 出 的受控组件。
 * 资源来自本站 /static/monaco/vs（AMD loader，离线可用）；外部 setValue 与
 * 用户输入通过 lastEmitted 去重，避免「输出→回填→再输出」回环。
 *
 * 高度：默认 **100%**（撑满父容器，父容器要给高度或 flex 剩余空间）；传 [fill]="true" 时
 * 再显式吃满 flex 剩余空间（浏览器窗口缩放、侧栏折叠、断点行变化都会经 ResizeObserver 通知重排）。
 */
export class MonacoEditorComponent implements OnDestroy {
  readonly value = input<string>('');
  /** 多标签模式下当前文件的唯一键（空 = 单模型受控模式，兼容配置页） */
  readonly fileKey = input<string>('');
  /** 多标签模式下当前打开的所有文件键（用于释放已关闭标签的 model） */
  readonly openKeys = input<readonly string[] | null>(null);
  /** 跳转到指定行列并高亮选中（seq 递增防重复触发） */
  readonly reveal = input<MonacoRevealTarget | null>(null);
  /** 是否撑满父容器高度（规则编辑页用；配置页保持固定高度随页面滚动） */
  readonly fill = input<boolean>(false);
  readonly valueChange = output<string>();
  readonly ready = signal(false);
  readonly error = signal<string>('');

  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private editor: any = null;
  private lastEmitted: string | null = null;
  private readonly models = new Map<string, { model: any; viewState: any }>();
  private currentKey = '';
  private suppressChange = false;
  private lastRevealSeq = 0;
  /** 尺寸观察器：容器变化（窗口缩放 / 布局变化）时通知 Monaco 重新计算 */
  private ro: ResizeObserver | null = null;
  private destroyed = false;

  constructor() {
    afterNextRender(() => void this.init());
    // 外部改 value / 切标签时同步进对应 Monaco model；用 suppressChange + lastEmitted 防止回环
    effect(() => {
      const ready = this.ready();
      const key = this.fileKey();
      const v = this.value() ?? '';
      if (!ready || !this.editor) return;

      if (key) {
        if (key !== this.currentKey) {
          if (this.currentKey) {
            const prev = this.models.get(this.currentKey);
            if (prev) prev.viewState = this.editor.saveViewState();
          }
          const prevAnonModel = !this.currentKey ? this.editor.getModel() : null;
          let entry = this.models.get(key);
          if (!entry) {
            const monaco = window.monaco;
            const model = monaco?.editor?.createModel
              ? monaco.editor.createModel(v, 'json')
              : null;
            if (model) {
              entry = { model, viewState: null };
              this.models.set(key, entry);
            }
          }
          if (entry) {
            this.suppressChange = true;
            try {
              this.editor.setModel(entry.model);
              if (prevAnonModel && prevAnonModel !== entry.model) {
                prevAnonModel.dispose?.();
              }
              if (entry.model.getValue() !== v) {
                entry.model.setValue(v);
              }
              if (entry.viewState) {
                this.editor.restoreViewState(entry.viewState);
              }
              this.currentKey = key;
              this.lastEmitted = v;
            } finally {
              this.suppressChange = false;
            }
            return;
          }
        }
        if (v !== this.lastEmitted && v !== this.editor.getValue()) {
          this.suppressChange = true;
          try {
            this.editor.setValue(v);
            this.lastEmitted = v;
          } finally {
            this.suppressChange = false;
          }
        }
        return;
      }

      if (v === this.lastEmitted) return;
      if (v !== this.editor.getValue()) {
        this.suppressChange = true;
        try {
          this.editor.setValue(v);
          this.lastEmitted = v;
        } finally {
          this.suppressChange = false;
        }
      }
    });

    // 关闭标签后释放不再打开的 Monaco model（保留 Undo 栈给仍打开的标签）
    effect(() => {
      const keys = this.openKeys();
      if (!keys) return;
      const keep = new Set(keys);
      for (const [k, ent] of this.models.entries()) {
        if (!keep.has(k) && k !== this.currentKey) {
          ent.model?.dispose?.();
          this.models.delete(k);
        }
      }
    });

    // 跳转到指定行列并高亮选中匹配词
    effect(() => {
      const ready = this.ready();
      const target = this.reveal();
      if (!ready || !this.editor || !target || target.seq === this.lastRevealSeq) return;
      this.lastRevealSeq = target.seq;
      queueMicrotask(() => {
        if (this.destroyed || !this.editor) return;
        const model = this.editor.getModel();
        if (!model) return;
        const maxLine = Math.max(1, model.getLineCount());
        const line = Math.max(1, Math.min(target.line, maxLine));
        const maxCol = Math.max(1, model.getLineMaxColumn(line));
        const startCol = Math.max(1, Math.min(target.col, maxCol));
        const endCol = Math.max(startCol, Math.min(startCol + Math.max(0, target.length ?? 0), maxCol));
        this.editor.revealLineInCenter(line);
        this.editor.setSelection({
          startLineNumber: line,
          startColumn: startCol,
          endLineNumber: line,
          endColumn: endCol,
        });
        this.editor.focus();
      });
    });
  }

  private async init(): Promise<void> {
    try {
      const monaco = await loadMonaco();
      if (this.destroyed) return;
      const el = this.host().nativeElement;
      const initVal = this.value() ?? '';
      const initKey = this.fileKey();
      this.editor = monaco.editor.create(el, {
        value: initVal,
        language: 'json',
        theme: 'vs',
        fontSize: 12,
        lineHeight: 19,
        fontFamily: '"SF Mono","JetBrains Mono","Cascadia Code",Menlo,Consolas,monospace',
        minimap: { enabled: false },
        wordWrap: 'on',
        automaticLayout: true,
        tabSize: 2,
        scrollBeyondLastLine: false,
        renderWhitespace: 'none',
        fixedOverflowWidgets: true,
      });
      if (initKey) {
        const m = this.editor.getModel();
        if (m) this.models.set(initKey, { model: m, viewState: null });
        this.currentKey = initKey;
        this.lastEmitted = initVal;
      }
      this.editor.onDidChangeModelContent(() => {
        if (this.suppressChange) return;
        const v = this.editor.getValue();
        this.lastEmitted = v;
        this.valueChange.emit(v);
      });
      // 容器尺寸变化 → 主动重排（automaticLayout 只监听窗口级事件，容器自身变化要靠这里）
      this.ro = new ResizeObserver(() => this.editor?.layout());
      this.ro.observe(el);
      this.ready.set(true);
    } catch (e) {
      if (!this.destroyed) this.error.set((e as Error).message);
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.ro?.disconnect();
    this.ro = null;
    const activeModel = this.editor?.getModel?.() ?? null;
    for (const ent of this.models.values()) {
      if (ent.model && ent.model !== activeModel) {
        ent.model.dispose?.();
      }
    }
    this.models.clear();
    this.editor?.dispose?.();
    activeModel?.dispose?.();
    this.editor = null;
  }
}