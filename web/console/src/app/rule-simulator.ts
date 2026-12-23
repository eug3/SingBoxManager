import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal } from '@angular/core';
import { BackendsService } from './backends.service';
import { ConfigDoc } from './config-ops';
import { Backend } from './models';
import { RuleSimResult, RouterService } from './router.service';
import { errMsg } from './util';

/** 规则顺序表里的模拟命中标记：给定下标行高亮；uncertain=true 用琥珀色表示“候选”。 */
export interface RuleSimMark {
  index: number;
  uncertain: boolean;
}

/**
 * 「规则」子页顶部的目标命中模拟器。
 *
 * 用户输入域名或 IP（也接受粘贴 URL）→ 后端读当前 config（草稿优先），域名用
 * 路由当前 DNS 解析，逐 IP 先判 TUN 排除，再按「域名 + 解析 IP」和 route.rules
 * 的求值顺序返回结果。结果通过 markChange 回传给宿主高亮规则表对应行；
 * 不写路由配置、不重启。
 *
 * 口径说明：
 *  · TUN route_exclude_address / route_exclude_address_set / route_address 已纳入；
 *  · 只按域名 / 解析 IP 条件匹配；依赖端口 / 入站 / 协议 / 来源 IP 等连接字段的规则
 *    若无目标条件则列在 ignored，若目标条件已满足但还缺连接信息则列在 blockers；
 *  · blockers 非空时 status=uncertain（有 hit 则它是候选，没有则可能落 final）；
 *  · 草稿改了之后旧结果仍保留但标 stale，并清掉规则表高亮，直到重新模拟。
 */
@Component({
  selector: 'app-rule-simulator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './rule-simulator.html',
})
export class RuleSimulator {
  /** 当前配置文档（草稿优先，由 backend-pane 传入） */
  readonly doc = input<ConfigDoc | null>(null);
  readonly backend = input.required<Backend>();
  /** 是否有尚未保存的草稿（用于标记模拟依据） */
  readonly dirty = input(false);
  /** 结果命中行回传（无候选时发 null） */
  readonly markChange = output<RuleSimMark | null>();

  private readonly router = inject(RouterService);
  private readonly bsvc = inject(BackendsService);

  readonly target = signal('');
  readonly loading = signal(false);
  readonly error = signal('');
  readonly result = signal<RuleSimResult | null>(null);
  /** 模拟之后配置又改过：旧结果仍展示但淡化，表格高亮清掉 */
  readonly stale = signal(false);
  /** 该结果提交时是否基于草稿 */
  readonly resultDirty = signal(false);

  private resultDoc: ConfigDoc | null = null;
  private seq = 0;

  constructor() {
    // 切换后端或该后端的密钥变化时，清空上一个路由的模拟结果。
    effect(() => {
      this.backend();
      this.bsvc.globalKey();
      this.resetAll();
    });
    // 配置文档换了（暂存新草稿 / 保存后重读 / 取消草稿）：旧结果标过期并清表格高亮。
    effect(() => {
      const d = this.doc();
      if (!this.result()) return;
      const changed = this.resultDoc !== d;
      if (this.stale() !== changed) this.stale.set(changed);
      if (changed) this.markChange.emit(null);
    });
  }

  /** 输入变化：旧结果立即清掉，避免“输入已改、结果还显示旧目标” */
  onInput(ev: Event): void {
    this.target.set((ev.target as HTMLInputElement).value);
    if (this.result() || this.error()) this.clearResult();
  }

  clearTarget(): void {
    this.target.set('');
    this.clearResult();
  }

  /** 证据行去掉已用标签 chip 展示的外层 rule_set=… 前缀，避免同一信息显示两遍 */
  evidenceLine(line: string): string {
    return line.replace(/^rule_set=[^\s·]+\s*·\s*/, '');
  }

  tunIncludedCount(r: RuleSimResult): number {
    return (r.addresses ?? []).filter((a) => a.tun === 'included').length;
  }

  tunExcludedCount(r: RuleSimResult): number {
    return (r.addresses ?? []).filter((a) => a.tun === 'excluded').length;
  }

  /** 表单提交 / 回车：调后端按当前文档模拟 */
  async submit(ev?: Event): Promise<void> {
    ev?.preventDefault();
    const target = this.target().trim();
    const doc = this.doc();
    if (!target || !doc || this.loading()) return;
    const my = ++this.seq;
    const backend = this.backend();
    const wasDirty = this.dirty();
    this.error.set('');
    this.loading.set(true);
    this.result.set(null);
    this.resultDoc = null;
    this.stale.set(false);
    this.markChange.emit(null);
    try {
      const r = await this.router.simulateRules(backend, target, JSON.stringify(doc.root));
      if (my !== this.seq) return;
      this.result.set(r);
      this.resultDoc = doc;
      this.resultDirty.set(wasDirty);
      this.stale.set(this.doc() !== doc);
      this.markChange.emit(
        r.hit && this.doc() === doc
          ? { index: r.hit.index, uncertain: r.status === 'uncertain' }
          : null,
      );
    } catch (e) {
      if (my !== this.seq) return;
      this.error.set(errMsg(e));
    } finally {
      if (my === this.seq) this.loading.set(false);
    }
  }

  private clearResult(): void {
    this.seq++;
    this.loading.set(false);
    this.error.set('');
    this.result.set(null);
    this.resultDoc = null;
    this.resultDirty.set(false);
    this.stale.set(false);
    this.markChange.emit(null);
  }

  private resetAll(): void {
    this.seq++;
    this.target.set('');
    this.loading.set(false);
    this.error.set('');
    this.result.set(null);
    this.resultDoc = null;
    this.resultDirty.set(false);
    this.stale.set(false);
    this.markChange.emit(null);
  }
}
