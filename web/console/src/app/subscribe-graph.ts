import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { AnyObj } from './config-core';
import { buildSubscribeGraph, fitText, protoTint, ruleCardBadge } from './subscribe-graph-model';
import { protoBadge } from './flow-types';

interface Box {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  badge: string;
  tip: string;
  tint: string;
  icon: string;
  on: boolean;
  dim: boolean;
  /** 缺定义（画成红色） */
  missing?: boolean;
  /** 元素对应的 tag（排错/测试用，渲染成 data-tag） */
  dataTag?: string;
  chips?: string[];
}

/**
 * 订阅制作 · 竖向三层图（与「流向」tab 同一套图标 / 配色 / 方块语言）：
 *   ① 计算机（订阅使用者）
 *   ③ 共享规则：每个 rule_set 桶一个小方块（一桶一格），上面按共享规则组聚成卡片
 *   ⑤ 共享节点：方格，协议着色同流向
 * 数据来自共享规则池 + 共享节点池；生成预览后叠加「是否写进订阅」的高亮与 组→节点 连线。
 */
@Component({
  selector: 'app-subscribe-graph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './subscribe-graph.html',
})
export class SubscribeGraph {
  readonly rules = input.required<{ group: string; refs: string[] }[]>();
  readonly nodes = input.required<{ id: string; tag: string; kind: 'outbound' | 'endpoint'; node: AnyObj }[]>();
  readonly selectedIds = input.required<ReadonlySet<string>>();
  readonly config = input<AnyObj | null>(null);
  /** config 为空时的回退：各分组的出口 tag（草稿里的 members） */
  readonly members = input<{ group: string; nodes: string[] }[]>([]);
  /** 存储里没有的规则集 tag（画成红块） */
  readonly missingBuckets = input<ReadonlySet<string>>(new Set());
  /** 模板内建出站（DIRECT / REJECT / dns）：是合法成员，画成灰虚块而不是缺节点 */
  readonly builtinTags = input<ReadonlySet<string>>(new Set());

  /** 悬停提示（自绘，同流向 .flowtip） */
  readonly tip = signal<{ x: number; y: number; text: string } | null>(null);

  readonly graph = computed(() =>
    buildSubscribeGraph({
      rules: this.rules(),
      nodes: this.nodes(),
      selectedIds: this.selectedIds(),
      config: this.config(),
      members: this.members(),
    }),
  );

  readonly lay = computed(() => {
    const g = this.graph();

    // ── 尺寸（与流向的方块/卡片同一量级）──
    const TILE = 22;        // ③ 桶方块
    const TILE_GAP = 4;
    const N_TILE = 30;      // ⑤ 出口节点方格
    const N_GAP = 6;
    const CARD_PAD = 8;
    const CARD_GAP = 14;
    const CARD_TITLE = 22;
    const CARD_ROW_GAP = 22;
    const NODE_BLOCK_GAP = 16; // 卡底到它自己的出口节点块
    const BUCKETS_PER_ROW_MAX = 4;
    const MAX_WIDTH = 860;
    const SIDE = 28;

    const textW = (t: string): number => {
      let w = 0;
      for (const ch of t) w += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 2 : 1;
      return w;
    };

    const nodeByTag = new Map(g.nodes.map((n) => [n.tag, n]));
    // 成员本身可能是另一个分组（模板里 selected 组嵌套 selected 组），它不是缺节点
    const groupTags = new Set(g.rules.map((r) => r.group));

    // ── 卡片尺寸 + 卡内出口节点块尺寸 ──
    const cards = g.rules.map((r) => {
      const title = fitText(r.group, 22);
      const badge = ruleCardBadge(r.group, this.config()) || '';
      const titleW = Math.ceil(textW(title) * 5.6) + 22 + (badge ? Math.ceil(textW(badge) * 4.6) + 8 : 0);
      const nb = Math.max(1, Math.min(r.buckets.length, BUCKETS_PER_ROW_MAX) || 1);
      const bucketsW = CARD_PAD * 2 + nb * TILE + (nb - 1) * TILE_GAP;
      const w = Math.max(titleW, bucketsW);

      // 该卡自己的出口节点（去重；没有节点定义的也保留，画成红色「缺失」方格）
      const memberTags = [...new Set(r.members)];
      const perRow = Math.max(1, Math.floor((w - CARD_PAD * 2 + N_GAP) / (N_TILE + N_GAP)));
      const nRows = Math.ceil(memberTags.length / perRow) || 0;
      const nodeBlockH = nRows ? NODE_BLOCK_GAP + nRows * N_TILE + (nRows - 1) * N_GAP : 0;

      const perRowBuckets = Math.max(1, Math.min(BUCKETS_PER_ROW_MAX, Math.floor((w - CARD_PAD * 2 + TILE_GAP) / (TILE + TILE_GAP))));
      const bRows = Math.max(1, Math.ceil(Math.max(r.buckets.length, 1) / perRowBuckets));
      const cardH = CARD_TITLE + bRows * TILE + (bRows - 1) * TILE_GAP + CARD_PAD;
      return { r, w, cardH, nodeBlockH, memberTags, perRow, perRowBuckets, x: 0, y: 0 };
    });

    // ── 行内装箱（按卡宽，含它下面的节点块宽度）──
    const rows: { items: typeof cards; w: number; h: number; y: number }[] = [];
    let cur: typeof cards = [];
    let curW = 0;
    const flush = () => {
      if (!cur.length) return;
      rows.push({ items: cur, w: curW - CARD_GAP, h: Math.max(...cur.map((c) => c.cardH + c.nodeBlockH)), y: 0 });
      cur = [];
      curW = 0;
    };
    for (const c of cards) {
      const need = curW ? curW + CARD_GAP + c.w : c.w;
      if (cur.length && need > MAX_WIDTH - SIDE * 2) flush();
      cur.push(c);
      curW = curW ? curW + CARD_GAP + c.w : c.w;
    }
    flush();
    if (!rows.length) rows.push({ items: [], w: 0, h: 0, y: 0 });

    const rulesW = Math.max(0, ...rows.map((r) => r.w));
    const width = Math.max(460, Math.min(MAX_WIDTH, rulesW + SIDE * 2));

    // ── 纵向：设备 → 每条卡行（卡 + 卡自己的出口节点块）──
    const yDev = 14;
    const hDev = 30;
    const yRail1 = 80;
    let y = yRail1 + 26;
    for (const row of rows) {
      row.y = y;
      let x = Math.round((width - row.w) / 2);
      for (const c of row.items) {
        c.x = x;
        c.y = row.y;
        x += c.w + CARD_GAP;
      }
      y += row.h + CARD_ROW_GAP;
    }
    const height = Math.max(yDev + hDev + 120, y - CARD_ROW_GAP + 18);

    const device: Box = {
      key: 'dev',
      x: Math.round((width - 150) / 2),
      y: yDev,
      w: 150,
      h: hDev,
      label: '订阅使用者',
      badge: '',
      tip: '使用这份订阅配置的设备（电脑 / 手机 / 平板）',
      tint: 'col-pc',
      icon: '#ico-pc',
      on: true,
      dim: false,
    };

    // ── 卡 + 卡内桶方块 + 卡下出口节点 ──
    const ruleCards: Box[] = [];
    const ruleTiles: Box[] = [];
    const nodeTiles: Box[] = [];
    const edges: string[] = [];

    for (const c of cards) {
      const { r } = c;
      const on = r.inConfig;
      ruleCards.push({
        key: r.key,
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.cardH,
        label: fitText(r.group, 22),
        badge: ruleCardBadge(r.group, this.config()) || '',
        tip: r.tip,
        tint: 'col-group',
        icon: '#ico-group',
        on,
        dim: !on,
        chips: r.members,
      });
      r.buckets.forEach((b, i) => {
        const row = Math.floor(i / c.perRowBuckets);
        const col = i % c.perRowBuckets;
        const bucketMissing = this.missingBuckets().has(b);
        ruleTiles.push({
          key: `${r.key}:${b}`,
          x: c.x + CARD_PAD + col * (TILE + TILE_GAP),
          y: c.y + CARD_TITLE + row * (TILE + TILE_GAP),
          w: TILE, h: TILE, label: '', badge: '',
          tip: bucketMissing
            ? `规则集 ${b}\n属于分组 ${r.group}（in），但存储里没有这个桶（红色）`
            : `规则集 ${b}\n属于分组 ${r.group}（in）`,
          tint: bucketMissing ? 'miss' : 'col-rule', icon: '#ico-rule', dataTag: b,
          on: on && !bucketMissing, dim: !on || bucketMissing,
          missing: bucketMissing,
        });
      });
      if (!r.buckets.length) {
        ruleTiles.push({
          key: `${r.key}:∅`, x: c.x + CARD_PAD, y: c.y + CARD_TITLE, w: TILE, h: TILE,
          label: '', badge: '', tip: `分组 ${r.group} 还没有 in 规则集`, tint: 'cond', icon: '#ico-rule', on: false, dim: false,
        });
      }

      // 该卡的出口节点块：卡底下逐行排开，并从卡底中点连下来
      if (c.memberTags.length) {
        const blockTop = c.y + c.cardH + NODE_BLOCK_GAP;
        const blockW = Math.min(c.memberTags.length, c.perRow) * N_TILE + (Math.min(c.memberTags.length, c.perRow) - 1) * N_GAP;
        const x0 = c.x + Math.round((c.w - blockW) / 2);
        const cardCx = c.x + c.w / 2;
        const railY = blockTop - 8;
        const tileCxs: number[] = [];
        c.memberTags.forEach((tag, i) => {
          const row = Math.floor(i / c.perRow);
          const col = i % c.perRow;
          const inRow = Math.min(c.memberTags.length - row * c.perRow, c.perRow);
          const rowW = inRow * N_TILE + (inRow - 1) * N_GAP;
          const rx = c.x + Math.round((c.w - rowW) / 2);
          const n = nodeByTag.get(tag);
          const tx = rx + col * (N_TILE + N_GAP);
          const ty = blockTop + row * (N_TILE + N_GAP);
          const isGroupMember = !n && groupTags.has(tag);
          const isBuiltin = !n && this.builtinTags().has(tag);
          const missing = !n && !isGroupMember && !isBuiltin;
          nodeTiles.push({
            key: `${r.key}->${tag}`,
            x: tx, y: ty, w: N_TILE, h: N_TILE, label: '',
            badge: isGroupMember ? '组' : isBuiltin ? '内' : missing ? '缺' : protoBadge(n!.type),
            tip: isGroupMember
              ? `${tag}\n分组 ${r.group} 的成员是另一个分组（嵌套分组），不是节点`
              : isBuiltin
                ? `${tag}\n模板内建出站（direct / block / dns），随模板一起带过去`
                : missing
                  ? `${tag}\n分组 ${r.group} 的出口，但共享节点池里没有这个节点（红色）\n从左侧拖一个共享节点到该分组替换它`
                  : `${tag}\n分组 ${r.group} 的出口（out）\n${protoBadge(n!.type)} · ${n!.server || '—'}`,
            dataTag: tag,
            tint: isGroupMember ? 'col-group' : isBuiltin ? 'cond' : missing ? 'miss' : protoTint(n!.type),
            icon: isGroupMember ? '#ico-group' : '#ico-node',
            on: on && !missing, dim: !on || missing,
            missing,
          });
          if (row === 0) tileCxs.push(tx + N_TILE / 2);
        });
        // 卡底 → 汇流横线 → 各节点顶
        edges.push(`M ${cardCx} ${c.y + c.cardH} V ${railY}`);
        if (tileCxs.length > 1) edges.push(`M ${Math.min(...tileCxs)} ${railY} H ${Math.max(...tileCxs)}`);
        for (const tx of tileCxs) edges.push(`M ${tx} ${railY} V ${blockTop}`);
        void x0;
      }
    }

    // ── 设备 → 每条卡行的横轨 ──
    const devCx = device.x + device.w / 2;
    const liveRows = rows.filter((row) => row.items.length);
    edges.push(`M ${devCx} ${yDev + hDev} V ${yRail1}`);
    if (liveRows.length) {
      edges.push(`M ${devCx} ${yRail1} V ${liveRows[0].y - 12}`);
      for (const row of liveRows) {
        const railY = row.y - 12;
        const xs = row.items.map((c) => c.x + c.w / 2);
        edges.push(`M ${Math.min(devCx, ...xs)} ${railY} H ${Math.max(devCx, ...xs)}`);
        for (const c of row.items) {
          if (!ruleCards.find((b) => b.key === c.r.key)?.on) continue;
          edges.push(`M ${c.x + c.w / 2} ${railY} V ${row.y}`);
        }
      }
    }

    const linked = nodeTiles.length;
    return {
      width, height, yRail1, device, ruleCards, ruleTiles, nodeTiles, edges,
      stats: { ...g.stats, linked },
    };
  });

  readonly header = computed(() => {
    const s = this.lay().stats;
    return [
      { k: '共享规则', v: s.rules },
      { k: '规则集', v: s.buckets },
      { k: '共享节点', v: s.nodes },
      { k: '已勾选', v: s.selected },
      { k: '连通', v: s.linked },
    ];
  });

  showTip(ev: MouseEvent, text: string): void {
    const host = (ev.currentTarget as HTMLElement).closest('.sgcanvas') as HTMLElement | null;
    if (!host) return;
    const r = host.getBoundingClientRect();
    this.tip.set({ x: ev.clientX - r.left + 12, y: ev.clientY - r.top + 12, text });
  }

  clearTip(): void {
    this.tip.set(null);
  }
}
