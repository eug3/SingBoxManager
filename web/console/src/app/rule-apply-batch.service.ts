import { Injectable, inject, signal } from '@angular/core';
import { Backend } from './models';
import { RouterService } from './router.service';
import { VaultService } from './vault.service';
import {
  applyGroupRefs,
  detachGroupRefs,
  dropBrokenRuleSetRefs,
  ensureRuleSetDefs,
  parseConfig,
  pruneRuleSetDefs,
  referencedRuleSetTags,
  serializeConfig,
  staleRuleSetDefs,
} from './config-ops';
import { errMsg } from './util';

/** 一台路由在一个批次里的执行状态 */
export type BatchStepState = 'pending' | 'running' | 'ok' | 'skipped' | 'fail';

export interface BatchStep {
  backend: Backend;
  name: string;
  state: BatchStepState;
  /** 已经是目标状态（无需改动）时为 true：算成功，但不算「改了」 */
  unchanged: boolean;
  /** 套用阶段的结果说明（+x / −y / 新增 N 条） */
  detail: string;
  error: string;
  ms: number;
}

export interface BatchSummary {
  total: number;
  changed: number;
  unchanged: number;
  skipped: number;
  failed: number;
}

/** 一条共享规则的套用目标：所有「用得上这组」的路由（有同名出口） */
export type BatchMode = 'apply' | 'detach';

export interface ApplyPlan {
  group: string;
  refs: string[];
  mode: BatchMode;
  /** 是否允许「忽略失效引用」：把 NAS 已不存在的 rule_set 引用从规则里摘掉，避免路由启动失败 */
  dropBroken: boolean;
  steps: BatchStep[];
}

/**
 * 共享规则的「批量套用」编排。
 *
 * 与单路由草稿（ConfigDraftService）的区别：
 *   · 不经过「暂存 → 用户再点保存」那一层，而是一次弹窗里把 N 台路由**逐台**做完；
 *   · 每台独立走完整链路：读配置 → 套用 refs → sing-box check → apply（备份→替换→重启→健康→失败回滚）；
 *   · 一台失败不阻断其它路由（各路由的失败回滚由 99 侧保证，不会改坏）；
 *   · 已经与目标一致的路由直接「跳过（已一致）」，不白白重启。
 */
@Injectable({ providedIn: 'root' })
export class RuleApplyBatchService {
  private readonly router = inject(RouterService);
  private readonly vault = inject(VaultService);
  /** NAS 现存桶名缓存（一次批量里只拉一次） */
  private bucketNames: Set<string> | null = null;

  readonly running = signal(false);
  readonly steps = signal<BatchStep[]>([]);
  readonly summary = signal<BatchSummary | null>(null);
  /** 正在执行第几台（1-based，给进度条用） */
  readonly currentIdx = signal(0);

  private cancelRequested = false;

  /** 拉 NAS 桶清单（失败时返回 null：无法判定失效定义，走保守路径） */
  private async loadBucketNames(): Promise<Set<string> | null> {
    if (this.bucketNames) return this.bucketNames;
    try {
      const list = await this.vault.listBuckets();
      this.bucketNames = new Set(list.map((b) => b.name));
      return this.bucketNames;
    } catch {
      return null;
    }
  }

  /**
   * 套用共享规则时同步维护 route.rule_set 定义（2026-11-30）：
   *   · refs 在目标配置里没有定义 → 按「前缀 + tag + .srs」补（sing-box 启动会预下载所有定义，缺定义必炸）；
   *   · 失效定义（url 桶在 NAS 已不存在）且没被引用 → 直接清理；
   *   · 失效定义仍被引用 → 阻塞并给出明确原因（先把引用改到现存桶）。
   */
  private syncDefs(
    doc: ReturnType<typeof parseConfig>,
    refs: readonly string[],
    bucketNames: Set<string> | null,
    dropBroken = false,
  ): {
    added: string[];
    pruned: string[];
    blocking: { tag: string; bucket: string }[];
    dropped: { rulesTouched: number; rulesRemoved: number };
    reason?: string;
  } {
    const none = { rulesTouched: 0, rulesRemoved: 0 };
    const ens = ensureRuleSetDefs(doc, refs);
    if (!ens.ok) return { added: [], pruned: [], blocking: [], dropped: none, reason: ens.reason };
    if (!bucketNames) return { added: ens.added, pruned: [], blocking: [], dropped: none };
    const stale = staleRuleSetDefs(doc, bucketNames);
    const referenced = new Set(referencedRuleSetTags(doc));
    let blocking = stale.filter((s) => referenced.has(s.tag));
    const prunable = stale.filter((s) => !referenced.has(s.tag)).map((s) => s.tag);
    let dropped = none;
    if (blocking.length && dropBroken) {
      // 用户明确选择「忽略失效引用」：把引用摘掉，再删掉这些失效定义
      const tags = blocking.map((b) => b.tag);
      dropped = dropBrokenRuleSetRefs(doc, tags);
      pruneRuleSetDefs(doc, tags);
      blocking = [];
    }
    if (prunable.length) pruneRuleSetDefs(doc, prunable);
    return { added: ens.added, pruned: prunable, blocking, dropped };
  }

  /** 预演：只读各路由配置，算出哪些要改、哪些已一致、哪些没有同名出口 */
  async plan(
    group: string,
    refs: string[],
    backends: Backend[],
    mode: BatchMode = 'apply',
    opts?: { dropBroken?: boolean },
  ): Promise<ApplyPlan> {
    const steps: BatchStep[] = [];
    const dropBroken = Boolean(opts?.dropBroken);
    this.bucketNames = null;
    const bucketNames = mode === 'apply' ? await this.loadBucketNames() : null;
    for (const b of backends) {
      const step: BatchStep = {
        backend: b,
        name: b.name || b.api,
        state: 'pending',
        unchanged: false,
        detail: '',
        error: '',
        ms: 0,
      };
      try {
        const res = await this.router.config(b);
        const doc = parseConfig(res.config);
        const probe = structuredClone(doc);
        if (mode === 'detach') {
          const r = detachGroupRefs(probe, group, refs);
          if (r.removed === 0) {
            step.state = 'skipped';
            step.unchanged = true;
            step.detail = '没有挂着这条共享规则，无需解除';
          } else {
            step.detail = `将撤掉 ${r.removed} 条共享规则（出口与组内节点不动）`;
          }
        } else {
          const r = applyGroupRefs(probe, group, refs);
          const d = r.ok ? this.syncDefs(probe, refs, bucketNames, dropBroken) : null;
          if (!r.ok) {
            step.state = 'skipped';
            step.detail = r.reason ?? '不适用';
          } else if (d?.reason) {
            step.state = 'fail';
            step.error = d.reason;
          } else if (d?.blocking.length) {
            step.state = 'fail';
            step.error =
              `无法套用：有 ${d.blocking.length} 个 rule_set 定义在 NAS 上已不存在、但仍被规则引用（` +
              d.blocking.map((b) => `${b.tag}`).join('、') +
              '）。sing-box 启动时会预下载所有定义，直接套用会让路由重启失败；请先把这些引用改成现存桶（或删掉对应规则）。';
          } else if (
            r.insertedAt === undefined
            && !r.added.length
            && !r.removed.length
            && !r.removedRules
            && !(d?.added.length)
            && !(d?.pruned.length)
          ) {
            step.state = 'skipped';
            step.unchanged = true;
            step.detail = '已与共享规则一致，无需改动';
          } else {
            const extra: string[] = [];
            if (d?.added.length) extra.push(`新增 ${d.added.length} 个 rule_set 定义`);
            if (d?.pruned.length) extra.push(`清理 ${d.pruned.length} 个失效定义`);
            if (d?.dropped.rulesTouched) extra.push(`摘掉 ${d.dropped.rulesTouched} 条失效引用`);
            if (d?.dropped.rulesRemoved) extra.push(`删掉 ${d.dropped.rulesRemoved} 条空规则`);
            step.detail =
              r.insertedAt !== undefined
                ? `将新增 1 条规则（出口 ${group}）` + (extra.length ? '，' + extra.join('，') : '')
                : `将改：+${r.added.length} / −${r.removed.length} 个规则集` +
                  (r.removedRules ? `，合并 ${r.removedRules} 条` : '') +
                  (extra.length ? '，' + extra.join('，') : '');
          }
        }
      } catch (e) {
        step.state = 'skipped';
        step.detail = `读不到配置：${errMsg(e)}`;
      }
      steps.push(step);
    }
    return { group, refs, mode, dropBroken, steps };
  }

  cancel(): void {
    this.cancelRequested = true;
  }

  /**
   * 逐台执行。每台都是完整链路，失败不阻断；返回汇总。
   * 注意：这里直接 apply 到路由（用户已在弹窗里确认过计划）。
   */
  async run(plan: ApplyPlan): Promise<BatchSummary> {
    if (this.running()) return this.summary()!;
    this.cancelRequested = false;
    this.running.set(true);
    this.summary.set(null);
    this.steps.set(plan.steps.map((s) => ({ ...s, ms: 0 })));

    for (let i = 0; i < plan.steps.length; i += 1) {
      const step = this.steps()[i];
      if (step.state !== 'pending') continue; // 预演时已判定 跳过/已一致
      if (this.cancelRequested) {
        this.patch(i, { state: 'skipped', detail: '已取消，未执行' });
        continue;
      }
      this.currentIdx.set(i + 1);
      this.patch(i, { state: 'running', detail: '读取配置…', error: '' });
      const t0 = Date.now();
      try {
        await this.applyOne(
          step.backend,
          plan.group,
          plan.refs,
          plan.mode,
          plan.dropBroken,
          (msg) => this.patch(i, { detail: msg }),
        );
        this.patch(i, { state: 'ok', ms: Date.now() - t0 });
      } catch (e) {
        this.patch(i, { state: 'fail', error: errMsg(e), ms: Date.now() - t0 });
      }
    }

    const all = this.steps();
    const summary: BatchSummary = {
      total: all.length,
      changed: all.filter((s) => s.state === 'ok').length,
      unchanged: all.filter((s) => s.state === 'skipped' && s.unchanged).length,
      skipped: all.filter((s) => s.state === 'skipped' && !s.unchanged).length,
      failed: all.filter((s) => s.state === 'fail').length,
    };
    this.summary.set(summary);
    this.running.set(false);
    this.currentIdx.set(0);
    return summary;
  }

  private patch(i: number, p: Partial<BatchStep>): void {
    this.steps.update((list) => list.map((s, idx) => (idx === i ? { ...s, ...p } : s)));
  }

  /** 单台完整链路：读 → 套用 → check → apply */
  private async applyOne(
    b: Backend,
    group: string,
    refs: string[],
    mode: BatchMode,
    dropBroken: boolean,
    progress: (msg: string) => void,
  ): Promise<void> {
    progress('读取配置…');
    const res = await this.router.config(b);
    const doc = parseConfig(res.config);
    let what: string;
    if (mode === 'detach') {
      const r = detachGroupRefs(doc, group, refs);
      if (!r.removed) throw new Error('没有可解除的共享规则');
      what = `已撤掉 ${r.removed} 条共享规则`;
    } else {
      const r = applyGroupRefs(doc, group, refs);
      if (!r.ok) throw new Error(r.reason);
      const d = this.syncDefs(doc, refs, await this.loadBucketNames(), dropBroken);
      if (d.reason) throw new Error(d.reason);
      if (d.blocking.length) {
        throw new Error(
            `有 ${d.blocking.length} 个 rule_set 定义在 NAS 上已不存在但仍被引用（`
            + d.blocking.map((b) => b.tag).join('、')
            + '）：sing-box 启动会预下载所有定义，套用后路由将无法启动；请先把这些引用改成现存桶',
        );
      }
      const bits: string[] = [];
      if (r.insertedAt !== undefined) bits.push('新增 1 条规则');
      else bits.push(`+${r.added.length} / −${r.removed.length} 规则集`);
      if (d.added.length) bits.push(`补 ${d.added.length} 个定义`);
      if (d.pruned.length) bits.push(`清理 ${d.pruned.length} 个失效定义`);
      if (d.dropped.rulesTouched) bits.push(`摘掉 ${d.dropped.rulesTouched} 条失效引用`);
      if (d.dropped.rulesRemoved) bits.push(`删掉 ${d.dropped.rulesRemoved} 条空规则`);
      what = bits.join(' · ');
    }
    const text = serializeConfig(doc, res.config);
    progress('sing-box check…');
    const chk = await this.router.check(b, text);
    if (!chk.ok) throw new Error(`sing-box check 未通过：${(chk.output || '').trim().slice(0, 300)}`);
    progress('备份 → 替换 → 重启…');
    const out = await this.router.apply(b, text, res.sha256);
    // 99 的 apply 是同步的：备份→替换→重启→健康检查→失败回滚全部做完才返回；
    // 失败走非 2xx（上面 catch），这里只兜底 ok=false
    if (out && out.ok === false) throw new Error(`应用失败：${(out.log || '').trim().slice(0, 300) || '路由返回 ok=false'}`);
    // changed=false：内容其实没变（99 侧比对），未重启 —— 如实告诉用户
    progress(out.changed === false ? `${what} · 内容未变，未重启` : `${what} · 已重启并健康`);
  }
}
