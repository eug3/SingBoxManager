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

  /** 悬停提示（自绘，同流向 .flowtip） */
  readonly tip = signal<{ x: number; y: number; text: string } | null>(null);

  readonly graph = computed(() =>
    buildSubscribeGraph({
      rules: this.rules(),
      nodes: this.nodes(),
      selectedIds: this.selectedIds(),
      config: this.config(),
    }),
  );

  readonly lay = computed(() => {
    const g = this.graph();
    const cfg = this.config();
    const trunkOf = (prefer: number, xs: number[]): number =>
      xs.reduce((best, x) => (Math.abs(x - prefer) < Math.abs(best - prefer) ? x : best), xs[0] ?? prefer);

    // ── 尺寸（与流向的方块/卡片同一量级）──
    const TILE = 22; // ③ 桶方块
    const TILE_GAP = 4;
    const N_TILE = 30; // ⑤ 节点方格
    const N_GAP = 5;
    const CARD_PAD = 8;
    const CARD_GAP = 12;
    const CARD_TITLE = 22; // 卡内标题行高
    const CARD_ROW_GAP = 14;
    const BUCKETS_PER_ROW_MAX = 4;
    const MAX_WIDTH = 720; // 规则卡区的最大行宽：超出就换行，避免十几张卡挤成一排
    const SIDE = 24;

    // 规则组卡：宽 = max(标题宽, min(桶数,4) 个方块宽)；标题按「中日韩=2、其余=1」估宽（同流向 fitText 口径）
    const textW = (t: string): number => {
      let w = 0;
      for (const ch of t) w += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 2 : 1;
      return w;
    };
    const cards = g.rules.map((r) => {
      const title = fitText(r.group, 22);
      // 徽标（手动/延迟排序/模板里没有分组）在右上角，需要额外留位
      const badge = ruleCardBadge(r.group, cfg) || (cfg && !g.rules.some((x) => x.inConfig) ? '模板里没有分组' : '');
      const titleW = Math.ceil(textW(title) * 5.6) + 22 + (badge ? Math.ceil(textW(badge) * 4.6) + 8 : 0);
      const n = Math.max(1, Math.min(r.buckets.length, BUCKETS_PER_ROW_MAX) || 1);
      const bucketsW = CARD_PAD * 2 + n * TILE + (n - 1) * TILE_GAP;
      const w = Math.max(titleW, bucketsW);
      // 方块按卡宽自动决定每行几个（至少 1 个）
      const perRow = Math.max(1, Math.min(BUCKETS_PER_ROW_MAX, Math.floor((w - CARD_PAD * 2 + TILE_GAP) / (TILE + TILE_GAP))));
      const rowsN = Math.max(1, Math.ceil(Math.max(r.buckets.length, 1) / perRow));
      const h = CARD_TITLE + rowsN * TILE + (rowsN - 1) * TILE_GAP + CARD_PAD;
      return { r, w, h, x: 0, y: 0, perRow, title };
    });
    // 行内装箱：放不下就换行；每行在画布内水平居中
    const rows: { items: typeof cards; w: number; h: number; y: number }[] = [];
    let cur: typeof cards = [];
    let curW = 0;
    const flush = () => {
      if (!cur.length) return;
      rows.push({ items: cur, w: curW - CARD_GAP, h: Math.max(...cur.map((c) => c.h)), y: 0 });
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

    const nodesW = g.nodes.length * N_TILE + Math.max(0, g.nodes.length - 1) * N_GAP;
    const rulesW = Math.max(0, ...rows.map((r) => r.w));
    // 节点多时也换行（每行最多 18 个方格 ≈ 630px）
    const N_PER_ROW = 18;
    const nodeRows = Math.ceil(g.nodes.length / N_PER_ROW) || 1;
    const width = Math.max(420, Math.min(MAX_WIDTH, Math.max(rulesW, Math.min(nodesW, N_PER_ROW * (N_TILE + N_GAP))) + SIDE * 2));

    // ── 纵向坐标 ──
    const yDev = 14;
    const hDev = 30;
    const yRail1 = 80;
    let y = yRail1 + 24;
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
    const yRulesBottom = y - CARD_ROW_GAP;
    const yRail2 = rows.length ? yRulesBottom + 26 : yRail1 + 20;
    const yNode = yRail2 + 26;
    const height = yNode + nodeRows * N_TILE + (nodeRows - 1) * N_GAP + 44;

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

    // ── 规则组卡 + 桶方块 ──
    const ruleCards: Box[] = [];
    const ruleTiles: Box[] = [];
    for (const c of cards) {
      const { r } = c;
      // 有预览配置却没有任何池内分组 → 模板里没有分组（如内置最小模板），此时不压暗，只标「模板里没有」
      const anyInCfg = cfg ? g.rules.some((x) => x.inConfig) : false;
      const on = !!cfg && r.inConfig;
      const dim = !!cfg && anyInCfg && !r.inConfig;
      ruleCards.push({
        key: r.key,
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.h,
        label: c.title,
        badge: ruleCardBadge(r.group, cfg) || (cfg && !anyInCfg ? '模板里没有分组' : ''),
        tip: r.tip,
        tint: 'col-group',
        icon: '#ico-group',
        on,
        dim,
      });
      r.buckets.forEach((b, i) => {
        const row = Math.floor(i / c.perRow);
        const col = i % c.perRow;
        ruleTiles.push({
          key: `${r.key}:${b}`,
          x: c.x + CARD_PAD + col * (TILE + TILE_GAP),
          y: c.y + CARD_TITLE + row * (TILE + TILE_GAP),
          w: TILE,
          h: TILE,
          label: '',
          badge: '',
          tip: `规则集 ${b}\n属于共享规则 ${r.group}`,
          tint: 'col-rule',
          icon: '#ico-rule',
          on,
          dim,
        });
      });
      if (!r.buckets.length) {
        ruleTiles.push({
          key: `${r.key}:∅`,
          x: c.x + CARD_PAD,
          y: c.y + CARD_TITLE,
          w: TILE,
          h: TILE,
          label: '',
          badge: '',
          tip: `共享规则 ${r.group} 还没有引用任何规则集`,
          tint: 'cond',
          icon: '#ico-rule',
          on: false,
          dim: false,
        });
      }
    }

    // ── 节点方格（每行最多 18 个）──
    const nodeTiles: Box[] = [];
    g.nodes.forEach((n, i) => {
      const row = Math.floor(i / N_PER_ROW);
      const col = i % N_PER_ROW;
      const inRow = Math.min(g.nodes.length - row * N_PER_ROW, N_PER_ROW);
      const rowW = inRow * N_TILE + (inRow - 1) * N_GAP;
      const x0 = Math.round((width - rowW) / 2);
      nodeTiles.push({
        key: n.key,
        x: x0 + col * (N_TILE + N_GAP),
        y: yNode + row * (N_TILE + N_GAP),
        w: N_TILE,
        h: N_TILE,
        label: '',
        badge: protoBadge(n.type),
        tip: n.tip,
        tint: protoTint(n.type),
        icon: '#ico-node',
        on: cfg ? n.inConfig : n.selected,
        dim: cfg ? !n.inConfig : !n.selected,
      });
    });
    const nodePos = new Map(nodeTiles.map((b) => [b.key, b]));

    // ── 连线 ──
    const edges: string[] = [];
    const devCx = device.x + device.w / 2;
    // ① → 规则卡。规则卡分若干行；每行卡顶上方 12px 一条横轨，横轨到各卡顶一条短竖线。
    // 行与行之间的竖干线只走「行间水平空隙」：在上一行卡底下方 6px 的水平通道里横向挪到本行的缝 x，
    // 再竖直下到本行横轨 —— 这样竖线永远落在卡片之间的缝里，不压在卡上。
    const railOf = (cardY: number): number => cardY - 12;
    const rowYs = [...new Set(ruleCards.map((b) => b.y))].sort((a, b) => a - b);
    const rowCards = (ry: number): Box[] => ruleCards.filter((b) => b.y === ry);
    // 一行里「离 x 最近的卡片缝」中点；整行只有一张卡时取卡中心
    const gapX = (cards: Box[], x: number): number => {
      const sorted = [...cards].sort((a, b) => a.x - b.x);
      const gaps = sorted.slice(1).map((c, i) => (sorted[i].x + sorted[i].w + c.x) / 2);
      if (!gaps.length) return sorted[0].x + sorted[0].w / 2;
      return gaps.reduce((best, gx) => (Math.abs(gx - x) < Math.abs(best - x) ? gx : best), gaps[0]);
    };
    let trunk = devCx;
    for (let ri = 0; ri < rowYs.length; ri++) {
      const ry = rowYs[ri];
      const railY = railOf(ry);
      const inRow = rowCards(ry);
      const rowGap = gapX(inRow, trunk);
      if (ri === 0) {
        edges.push(`M ${devCx} ${yDev + hDev} V ${railY}`);
        trunk = devCx;
      } else {
        const prevRailY = railOf(rowYs[ri - 1]);
        const prevBottom = Math.max(...rowCards(rowYs[ri - 1]).map((b) => b.y + b.h)) + 6;
        // 上一行横轨 → 沿上一行的缝竖直下到行间通道 → 横向挪 → 竖直到本行横轨
        const prevGap = gapX(rowCards(rowYs[ri - 1]), trunk);
        edges.push(`M ${prevGap} ${prevRailY} V ${prevBottom}`);
        if (Math.abs(rowGap - prevGap) > 0.5) edges.push(`M ${prevGap} ${prevBottom} H ${rowGap}`);
        edges.push(`M ${rowGap} ${prevBottom} V ${railY}`);
        trunk = rowGap;
      }
      const xs = inRow.map((b) => b.x + b.w / 2);
      const minX = Math.min(trunk, ...xs);
      const maxX = Math.max(trunk, ...xs);
      if (maxX > minX) edges.push(`M ${minX} ${railY} H ${maxX}`);
      for (const b of inRow) {
        if (b.dim) continue;
        edges.push(`M ${b.x + b.w / 2} ${railY} V ${b.y}`);
      }
    }
    // ③ → 第二条横轨（yRail2）→ ⑤：每张连通的卡下引到横轨；横轨分到每个连通节点
    if (g.links.length) {
      // 连通的卡：从卡底竖直下到「最后一行卡底下方的横向汇流轨」，再一路到 yRail2
      const linked = g.links
        .map((l) => ({ card: ruleCards.find((b) => b.key === `rule:${l.group}`), node: l.node }))
        .filter((x): x is { card: Box; node: string } => !!x.card);
      const lastRow = rowYs.length ? rowYs[rowYs.length - 1] : yRail1;
      const lastBottom = Math.max(0, ...ruleCards.map((b) => b.y + b.h)) + 10;
      const busY = Math.max(lastBottom, yRail2 - 14);
      const dropped = new Set<string>();
      const busXs: number[] = [];
      for (const { card } of linked) {
        if (dropped.has(card.key)) continue;
        dropped.add(card.key);
        const x = card.x + card.w / 2;
        // 卡在非末行：竖线会穿过下一行的卡 → 改走该卡右侧的缝（与相邻卡的间隙中点）
        const siblings = rowCards(card.y).filter((b) => b.x > card.x).sort((a, b) => a.x - b.x);
        let vx = x;
        if (card.y !== lastRow && siblings.length) vx = (card.x + card.w + siblings[0].x) / 2;
        edges.push(`M ${x} ${card.y + card.h} V ${card.y + card.h + 4} H ${vx} V ${busY}`);
        busXs.push(vx);
        void lastBottom;
      }
      if (busXs.length) {
        const bx0 = Math.min(...busXs);
        const bx1 = Math.max(...busXs);
        if (bx1 > bx0) edges.push(`M ${bx0} ${busY} H ${bx1}`);
        edges.push(`M ${trunkOf(devCx, busXs)} ${busY} V ${yRail2}`);
      }
      const nodeXs: number[] = [];
      for (const { node } of linked) {
        const nb = nodePos.get(`node:outbound:${node}`) ?? nodePos.get(`node:endpoint:${node}`);
        if (!nb) continue;
        edges.push(`M ${nb.x + nb.w / 2} ${yRail2} V ${nb.y}`);
        nodeXs.push(nb.x + nb.w / 2);
      }
      if (nodeXs.length) edges.push(`M ${Math.min(...nodeXs)} ${yRail2} H ${Math.max(...nodeXs)}`);
    }

    return { width, height, device, ruleCards, ruleTiles, nodeTiles, edges, stats: g.stats, rows: rows.length, yRail1, yRail2 };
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
