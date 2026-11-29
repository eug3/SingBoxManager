/**
 * flow-layout.ts — 流向图 SVG 六列几何、分带排版与贝塞尔轨迹数学（纯函数，无 DOM）。
 */

import {
  COL_WIDTH,
  FLOW_COLS,
  FLOW_GEO,
  FLOW_HEADERS,
  FLOW_ICONS,
  FlowAddGeom,
  FlowAnchor,
  FlowBand,
  FlowBandGeom,
  FlowCol,
  FlowColGeom,
  FlowEdgeGeom,
  FlowGeom,
  FlowKind,
  FlowLayout,
  FlowNode,
  FlowNodeGeom,
  FlowSize,
  colOfKey,
  fitText,
  protoTint,
} from './flow-types';

const round1 = (n: number): number => Math.round(n * 10) / 10;

const ADD_TIPS: Partial<Record<FlowCol, string>> = {
  rule: '新建桶：可多选/批量建，引用到分组（分组也可新建）',
  group: '新建分组：selector / urltest，可勾成员',
  node: '新建节点：表单或分享链接，可加入分组',
};

function titleWidth(s: string, px: number): number {
  let n = 0;
  for (const ch of s) n += (ch.codePointAt(0) ?? 0) > 0x2e80 ? 1 : 0.56;
  return n * px;
}

function addButton(col: FlowCol, colX: number, mark: string, title: string, titlePx: number): FlowAddGeom | null {
  const tip = ADD_TIPS[col];
  if (!tip) return null;
  const w = 13;
  const h = 13;
  const y = round1(FLOW_GEO.topGap + 6);
  const x = round1(colX + 25 + titleWidth(`${mark} ${title}`, titlePx) + 6);
  const cx = round1(x + w / 2);
  const cy = round1(y + h / 2);
  return {
    x,
    y,
    w,
    h,
    d: `M${cx} ${round1(y + 3)}V${round1(y + h - 3)}M${round1(x + 3)} ${cy}H${round1(x + w - 3)}`,
    tip,
  };
}

function distributeWidths(total: number): Record<FlowCol, number> {
  const out = {} as Record<FlowCol, number>;
  let free: FlowCol[] = [...FLOW_COLS];
  for (let pass = 0; pass < 6 && free.length; pass++) {
    const clampedSum = FLOW_COLS.reduce((n, k) => (free.includes(k) ? n : n + (out[k] ?? 0)), 0);
    const remain = Math.max(0, total - clampedSum);
    const weightSum = free.reduce((n, k) => n + COL_WIDTH[k].weight, 0);
    const unit = remain / weightSum;
    const nextFree: FlowCol[] = [];
    let clamped = false;
    for (const k of free) {
      const want = unit * COL_WIDTH[k].weight;
      const spec = COL_WIDTH[k];
      if (want < spec.min) {
        out[k] = spec.min;
        clamped = true;
      } else if (want > spec.max) {
        out[k] = spec.max;
        clamped = true;
      } else {
        out[k] = round1(want);
        nextFree.push(k);
      }
    }
    free = nextFree;
    if (!clamped) break;
  }
  const sum = FLOW_COLS.reduce((n, k) => n + (out[k] ?? COL_WIDTH[k].min), 0);
  if (sum > total && sum > 0) {
    const ratio = total / sum;
    for (const k of FLOW_COLS) out[k] = Math.max(72, round1((out[k] ?? COL_WIDTH[k].min) * ratio));
  }
  for (const k of FLOW_COLS) if (!out[k]) out[k] = COL_WIDTH[k].min;
  return out;
}

function bezierCtrl(a: FlowAnchor, b: FlowAnchor): { sx: number; sy: number; c1x: number; c2x: number; bx: number; by: number } {
  const sx = a.outX ?? a.x1;
  const sy = a.outY ?? a.cy;
  const dx = Math.max(10, (b.x0 - sx) * 0.5);
  return { sx, sy, c1x: sx + dx, c2x: Math.max(sx + 6, b.x0 - dx), bx: b.x0, by: b.cy };
}

/** 两点之间的横向三次贝塞尔（起点右沿 → 终点左沿） */
export function curvePath(a: FlowAnchor, b: FlowAnchor): string {
  const c = bezierCtrl(a, b);
  return `M${round1(c.sx)} ${round1(c.sy)} C${round1(c.c1x)} ${round1(c.sy)},${round1(c.c2x)} ${round1(c.by)},${round1(c.bx)} ${round1(c.by)}`;
}

/** 同一条贝塞尔在 t∈[0,1] 处的点（粒子沿真实连线走） */
export function bezierAt(a: FlowAnchor, b: FlowAnchor, t: number): { x: number; y: number } {
  const c = bezierCtrl(a, b);
  const mt = 1 - t;
  const w0 = mt * mt * mt;
  const w1 = 3 * mt * mt * t;
  const w2 = 3 * mt * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * c.sx + w1 * c.c1x + w2 * c.c2x + w3 * c.bx,
    y: w0 * c.sy + w1 * c.sy + w2 * c.by + w3 * c.by,
  };
}

/** ③ 规则集方格每行放几个 */
export function ruleTilesPerRow(colW: number): number {
  return Math.max(1, Math.floor((colW - 8) / (FLOW_GEO.ruleSquare + FLOW_GEO.ruleTileGap)));
}

/** ⑤ 成员网格每行放几个方格 */
export function tilesPerRow(colW: number): number {
  const usable = colW - FLOW_GEO.tilePadX * 2;
  return Math.max(2, Math.floor((usable + FLOW_GEO.tileGap) / (FLOW_GEO.tile + FLOW_GEO.tileGap)));
}

/** 六列几何（v4 分带模型） */
export function buildLayout(flow: FlowLayout, size: FlowSize): FlowGeom {
  const G = FLOW_GEO;
  const w = Math.max(360, Math.round(size.w || 900));
  const containerH = Math.max(160, Math.round(size.h || 400));
  const gapBase = Math.min(G.colGapMax, Math.max(G.colGapMin, Math.round(w * 0.008)));
  const avail = w - G.padX * 2;
  const gapBudget = gapBase * (FLOW_COLS.length - 2) + G.cloudGap;
  const widths = distributeWidths(avail - gapBudget);
  let usedW = FLOW_COLS.reduce((n, k) => n + widths[k], 0);
  let slack = Math.max(0, avail - usedW - gapBudget);
  const gapAdd = Math.min(14, slack / (FLOW_COLS.length - 1));
  const gap = round1(gapBase + gapAdd);
  slack -= gapAdd * (FLOW_COLS.length - 1);
  usedW = FLOW_COLS.reduce((n, k) => n + widths[k], 0);
  const cloudGap = round1(Math.max(G.cloudGap, gap + 8));
  const blockW = usedW + gap * (FLOW_COLS.length - 2) + cloudGap;
  const startX = round1(G.padX + Math.max(0, (avail - blockW) / 2));

  const colX = {} as Record<FlowCol, number>;
  let cx = startX;
  for (const col of FLOW_COLS) {
    colX[col] = round1(cx);
    cx += widths[col] + (col === 'node' ? cloudGap : gap);
  }

  const tpr = tilesPerRow(widths.node);
  const bandsIn: FlowBand[] =
    flow.bands.length > 0
      ? flow.bands
      : [{ key: '-', label: '全部', kind: 'proxy' as FlowKind, count: 0, members: 0, rules: 0 }];
  const bandNodes = (col: FlowCol, k: number): FlowNode[] =>
    flow.cols[col].filter((n) => (n.band ?? 0) === k);

  const bands: FlowBandGeom[] = [];
  const bandCY: number[] = [];
  const bandGridY: number[] = [];
  const bandRuleGridY: number[] = [];
  let by = G.topGap + G.headerH + G.bandTopGap;
  bandsIn.forEach((b, k) => {
    const members = bandNodes('node', k);
    const rules = bandNodes('rule', k);
    const groups = bandNodes('group', k);
    const rows = Math.max(1, Math.ceil(members.length / tpr));
    const gridH = members.length ? rows * G.tile + (rows - 1) * G.tileGap : 0;
    const tprRule = ruleTilesPerRow(widths.rule);
    const ruleRows = rules.length ? Math.ceil(rules.length / tprRule) : 0;
    const ruleH = ruleRows ? ruleRows * G.ruleSquare + (ruleRows - 1) * G.ruleTileGap : 0;
    const groupH = groups.length ? groups.length * G.groupH + (groups.length - 1) * 4 : 0;
    const contentH = Math.max(gridH, ruleH, groupH, G.minBandH);
    const h = contentH + G.bandPadY * 2;
    bands.push({
      key: b.key,
      label: b.label,
      kind: b.kind,
      alt: k % 2 === 1,
      x: G.padX,
      y: round1(by),
      w: round1(w - G.padX * 2),
      h: round1(h),
      members: members.length,
    });
    bandCY.push(round1(by + G.bandPadY + contentH / 2));
    bandGridY.push(round1(by + G.bandPadY + (contentH - gridH) / 2));
    bandRuleGridY.push(round1(by + G.bandPadY + (contentH - ruleH) / 2));
    by += h + G.bandGap;
  });
  const bandsBottom = by - G.bandGap;
  const viewH = Math.max(containerH, Math.round(bandsBottom + G.bottomGap));
  const areaTop = G.topGap + G.headerH + G.bandTopGap;
  const wholeCenter = areaTop + (bandsBottom - areaTop) / 2;
  const viewCenter = G.topGap + Math.max(160, (containerH - G.topGap) / 2);
  const centerY = Math.round(Math.min(wholeCenter, viewCenter));

  const cols: FlowColGeom[] = [];
  const nodes: FlowNodeGeom[] = [];
  const anchors = new Map<string, FlowAnchor>();
  const slotAnchors: FlowAnchor[] = [];
  const pushAnchor = (key: string, x0: number, x1: number, y: number, h: number): void => {
    anchors.set(key, { x0: round1(x0), x1: round1(x1), cy: round1(y + h / 2) });
  };

  FLOW_COLS.forEach((col, i) => {
    const head = FLOW_HEADERS[i];
    const colW = Math.max(72, Math.round(widths[col]));
    const list = flow.cols[col];
    const total = list.reduce((n, it) => n + it.count, 0);
    const pillText = String(total);
    const pillH = 14;
    const pillW = Math.max(20, Math.round(10 + pillText.length * 6.2));
    const titlePx = colW < 112 ? 9.5 : 10.5;
    const add = addButton(col, colX[col], head.mark, head.title, titlePx);
    const pillX = round1(colX[col] + colW - 6 - pillW);
    const showPill = !add || add.x + add.w + 3 <= pillX;
    cols.push({
      key: col,
      mark: head.mark,
      title: head.title,
      sub: col === 'pc' ? (flow.pcMode === 'mac' ? '按 MAC · 回落 IP' : '按源 IP') : head.sub,
      icon: head.icon,
      total,
      rows: list.length,
      x: colX[col],
      y: G.topGap,
      w: colW,
      h: Math.max(120, viewH - G.topGap * 2),
      pillX,
      pillY: G.topGap + 6,
      pillW,
      pillH,
      pillText,
      titlePx,
      showPill,
      add,
    });
    slotAnchors.push({ x0: colX[col], x1: round1(colX[col] + colW), cy: centerY });
  });

  {
    const list = flow.cols.pc;
    const tile = G.pcTile;
    const labelH = 12;
    const totalH = list.length ? list.length * tile + (list.length - 1) * (labelH + G.pcLabelGap) + labelH : 0;
    let y = Math.round(centerY - totalH / 2);
    const x = round1(colX.pc + (widths.pc - tile) / 2);
    const units = Math.max(4, Math.floor((widths.pc - 4) / 4.7));
    for (const it of list) {
      nodes.push({
        key: it.key,
        col: 'pc',
        label: fitText(it.name, units),
        badge: '',
        count: it.count,
        kind: it.kind,
        icon: it.rowIcon || FLOW_ICONS.pc,
        x,
        y,
        w: tile,
        h: tile,
        mode: 'tile',
        iconSize: 16,
        iconX: round1(x + (tile - 16) / 2),
        iconY: y + 5,
        countX: round1(x + tile / 2),
        countY: y + tile - 5,
        countAnchor: 'middle',
        tint: it.deviceType && it.deviceType !== 'pc' ? `dev-${it.deviceType}` : 'col-pc',
        labelY: y + tile + 10,
        badgeY: 0,
        labelX: round1(colX.pc + widths.pc / 2),
        labelAnchor: 'middle',
        tip: it.tip || it.name,
        deviceId: it.deviceId,
        deviceType: it.deviceType,
        deviceManual: it.deviceManual,
        deviceAutoType: it.deviceAutoType,
        deviceAutoReason: it.deviceAutoReason,
      });
      pushAnchor(it.key, x, x + tile, y, tile);
      y += tile + G.pcLabelGap + labelH;
    }
  }

  {
    const it = flow.cols.router[0];
    if (it) {
      const tile = G.routerTile;
      const x = round1(colX.router + (widths.router - tile) / 2);
      const y = Math.round(centerY - tile / 2);
      const units = Math.max(4, Math.floor((widths.router - 4) / 4.7));
      nodes.push({
        key: it.key,
        col: 'router',
        label: fitText(it.sub || '', units),
        badge: '',
        count: it.count,
        kind: it.kind,
        icon: FLOW_ICONS.router,
        x,
        y,
        w: tile,
        h: tile,
        mode: 'tile',
        iconSize: 28,
        iconX: round1(x + (tile - 28) / 2),
        iconY: y + 8,
        countX: round1(x + tile / 2),
        countY: y + tile - 6,
        countAnchor: 'middle',
        tint: 'col-router',
        labelY: y + tile + 11,
        badgeY: 0,
        labelX: round1(colX.router + widths.router / 2),
        labelAnchor: 'middle',
        tip: it.tip || it.name,
      });
      pushAnchor(it.key, x, x + tile, y, tile);
    }
  }

  {
    const it = flow.cols.cloud[0];
    if (it) {
      const cw = Math.min(G.cloudW, Math.round(widths.cloud));
      const ch = G.cloudH;
      const x = round1(colX.cloud + (widths.cloud - cw) / 2);
      const y = Math.round(centerY - ch / 2);
      nodes.push({
        key: it.key,
        col: 'cloud',
        label: '',
        badge: fitText(it.sub || '', Math.max(4, Math.floor((cw - 12) / 4.8))),
        count: it.count,
        kind: it.kind,
        icon: FLOW_ICONS.cloud,
        x,
        y,
        w: cw,
        h: ch,
        mode: 'cloud',
        iconSize: 40,
        iconX: round1(x + (cw - 40) / 2),
        iconY: y + 12,
        countX: round1(x + cw / 2),
        countY: y + 76,
        countAnchor: 'middle',
        tint: 'col-cloud',
        labelY: 0,
        badgeY: y + ch - 11,
        labelX: round1(x + cw / 2),
        labelAnchor: 'middle',
        tip: it.tip || '互联网',
      });
      pushAnchor(it.key, x, x + cw, y, ch);
    }
  }

  bandsIn.forEach((_, k) => {
    const cy = bandCY[k];
    const tprRule = ruleTilesPerRow(widths.rule);
    const rules = bandNodes('rule', k);
    if (rules.length) {
      const side = G.ruleSquare;
      const step = side + G.ruleTileGap;
      const gridX = round1(colX.rule + 4);
      const gridY = bandRuleGridY[k];
      const rowEdge = new Map<number, { x: number; y: number }>();
      const placed: { it: (typeof rules)[number]; x: number; y: number; row: number }[] = [];
      rules.forEach((it, idx) => {
        const row = Math.floor(idx / tprRule);
        const col = idx % tprRule;
        const x = round1(gridX + col * step);
        const y = round1(gridY + row * step);
        placed.push({ it, x, y, row });
        const edge = rowEdge.get(row);
        const right = round1(x + side);
        if (!edge) rowEdge.set(row, { x: right, y: round1(y + side / 2) });
        else if (right > edge.x) edge.x = right;
        nodes.push({
          key: it.key,
          col: 'rule',
          label: '',
          badge: it.badge ?? '',
          count: it.count,
          kind: it.kind,
          icon: FLOW_ICONS.rule,
          x,
          y,
          w: side,
          h: side,
          mode: 'tile',
          iconSize: 12,
          iconX: round1(x + (side - 12) / 2),
          iconY: round1(y + (side - 12) / 2),
          countX: 0,
          countY: 0,
          countAnchor: 'end',
          tint: it.kind === 'direct' ? 'direct' : it.kind === 'block' ? 'block' : 'col-rule',
          labelY: 0,
          badgeY: 0,
          labelX: 0,
          labelAnchor: 'start',
          tip: it.tip || it.name,
          band: k,
        });
      });
      for (const { it, x, y, row } of placed) {
        pushAnchor(it.key, x, rowEdge.get(row)?.x ?? round1(x + side), y, side);
        const anc = anchors.get(it.key);
        const edge = rowEdge.get(row);
        if (anc && edge) {
          anc.outX = edge.x;
          anc.outY = edge.y;
        }
      }
    }
    const groups = bandNodes('group', k);
    if (groups.length) {
      const blockH = groups.length * G.groupH + (groups.length - 1) * 4;
      let y = Math.round(cy - blockH / 2);
      const x = colX.group;
      const colW = widths.group;
      const nameUnits = Math.max(8, Math.floor((colW - 50) / G.namePx));
      const badgeUnits = Math.max(6, Math.floor((colW - 30) / G.badgePx));
      for (const it of groups) {
        const line2 = it.badge && it.sub ? `${it.badge} · ${it.sub}` : it.badge || it.sub || '';
        nodes.push({
          key: it.key,
          col: 'group',
          label: fitText(it.name, nameUnits),
          badge: line2 ? fitText(line2, badgeUnits) : '',
          count: it.count,
          kind: it.kind,
          icon: FLOW_ICONS.group,
          x,
          y,
          w: round1(colW),
          h: G.groupH,
          mode: 'card',
          iconSize: 13,
          iconX: round1(x + 7),
          iconY: round1(y + 6),
          countX: round1(x + colW - 8),
          countY: y + 14,
          countAnchor: 'end',
          tint: it.kind === 'direct' ? 'direct' : 'col-group',
          labelY: y + 14,
          badgeY: y + 27,
          labelX: round1(x + 25),
          labelAnchor: 'start',
          tip: it.tip || it.name,
          band: k,
          latState: it.latState,
        });
        pushAnchor(it.key, x, x + colW, y, G.groupH);
        y += G.groupH + 4;
      }
    }
    const members = bandNodes('node', k);
    if (members.length) {
      const tile = G.tile;
      const gridX = round1(colX.node + G.tilePadX);
      const gridY = bandGridY[k];
      members.forEach((it, idx) => {
        const row = Math.floor(idx / tpr);
        const col = idx % tpr;
        const x = round1(gridX + col * (tile + G.tileGap));
        const y = round1(gridY + row * (tile + G.tileGap));
        nodes.push({
          key: it.key,
          col: 'node',
          label: '',
          badge: '',
          count: it.count,
          kind: it.kind,
          icon: it.rowIcon ?? FLOW_ICONS.node,
          x,
          y,
          w: tile,
          h: tile,
          mode: 'tile',
          iconSize: 13,
          iconX: round1(x + (tile - 13) / 2),
          iconY: round1(y + (tile - 13) / 2),
          countX: 0,
          countY: 0,
          countAnchor: 'end',
          tint: it.rowIcon ? 'col-group' : it.kind !== 'proxy' ? it.kind : protoTint(it.proto ?? ''),
          labelY: 0,
          badgeY: 0,
          labelX: x,
          labelAnchor: 'start',
          tip: it.tip || it.name,
          band: k,
          latState: it.latState,
        });
        pushAnchor(it.key, x, x + tile, y, tile);
      });
    }
  });

  const activeKeys = new Set<string>();
  for (const col of FLOW_COLS) for (const n of flow.cols[col]) if (n.active) activeKeys.add(n.key);
  for (const g of nodes) g.active = activeKeys.has(g.key);

  const fallback = (key: string): FlowAnchor => slotAnchors[FLOW_COLS.indexOf(colOfKey(key))] ?? slotAnchors[0];

  const edges: FlowEdgeGeom[] = flow.edges.map((e) => {
    const a = anchors.get(e.from) ?? fallback(e.from);
    const b = anchors.get(e.to) ?? fallback(e.to);
    return {
      key: e.key,
      from: e.from,
      to: e.to,
      d: curvePath(a, b),
      count: e.count,
      kind: e.kind,
      opacity: e.active ? 0.9 : e.stat ? 0.12 : round1(Math.min(0.6, 0.14 + Math.log2(1 + e.count) * 0.14)),
      width: e.stat ? 0.8 : round1(Math.min(2.8, 0.9 + Math.log2(e.count) * 0.6)),
      stat: e.stat,
      active: e.active === true,
    };
  });

  return { w, h: viewH, cols, bands, nodes, edges, anchors, fallback };
}

/** 一条列 key 路径在 t∈[0,1] 处的坐标 */
export function pointOnPath(keys: readonly string[], t: number, geom: FlowGeom): { x: number; y: number } | null {
  const segs = keys.length - 1;
  if (segs < 1) return null;
  const u = Math.min(1, Math.max(0, t)) * segs;
  const idx = Math.min(segs - 1, Math.floor(u));
  const a = geom.anchors.get(keys[idx]) ?? geom.fallback(keys[idx]);
  const b = geom.anchors.get(keys[idx + 1]) ?? geom.fallback(keys[idx + 1]);
  if (!a || !b) return null;
  return bezierAt(a, b, u - idx);
}

/** 一条列 key 路径在 t∈[0,1] 处的前进方向（角度，度） */
export function tangentOnPath(keys: readonly string[], t: number, geom: FlowGeom, eps = 0.004): number {
  const a = pointOnPath(keys, Math.max(0, t - eps), geom);
  const b = pointOnPath(keys, Math.min(1, t + eps), geom);
  if (!a || !b) return 0;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (!dx && !dy) return 0;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}
