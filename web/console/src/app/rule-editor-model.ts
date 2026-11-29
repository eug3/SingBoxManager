/**
 * rule-editor-model.ts — 「规则编辑」多文件标签与全文检索纯逻辑（无 Angular/DOM 依赖，便于单测）。
 */

export interface RuleSearchMatch {
  /** 1-based 行号 */
  line: number;
  /** 1-based UTF-16 列号（与 Monaco setSelection 列号一致） */
  col: number;
  /** 匹配片段 UTF-16 长度 */
  length: number;
  /** 裁剪后的行预览文本 */
  text: string;
  /** 高亮起点（text 的 UTF-16 下标） */
  matchStart: number;
  /** 高亮长度（UTF-16 码元数） */
  matchLen: number;
}

export interface RuleSearchFileResult {
  bucket: string;
  total: number;
  matches: RuleSearchMatch[];
  /** 是否来自当前浏览器尚未发布的未保存草稿 */
  fromDraft?: boolean;
}

export interface RuleSearchResp {
  ok: boolean;
  query: string;
  totalFiles: number;
  totalMatches: number;
  scannedFiles: number;
  truncated: boolean;
  files: RuleSearchFileResult[];
}

export interface RuleSearchOptions {
  caseSensitive?: boolean;
  useRegex?: boolean;
  maxMatches?: number;
}

export interface RuleTabCore {
  loaded: boolean;
  source: string;
  baseline: string;
}

/** 仅当文件已加载完成且当前文本不同于基线时才算脏（加载中不算脏） */
export function isTabDirty(tab: RuleTabCore | null | undefined): boolean {
  return !!tab && tab.loaded && tab.source !== tab.baseline;
}

/** 打开或切到一个桶标签：已存在保持原顺序，不存在追加到末尾 */
export function openTabOrder(tabs: readonly string[], bucket: string): string[] {
  const b = String(bucket ?? '').trim();
  if (!b) return [...tabs];
  if (tabs.includes(b)) return [...tabs];
  return [...tabs, b];
}

/** 关闭目标标签并计算新的活动标签（优先右侧相邻，否则左侧，全关为空） */
export function closeTabOrder(
  tabs: readonly string[],
  active: string,
  target: string,
): { tabs: string[]; active: string } {
  const idx = tabs.indexOf(target);
  if (idx < 0) return { tabs: [...tabs], active };
  const next = tabs.filter((t) => t !== target);
  if (active !== target) return { tabs: next, active };
  if (next.length === 0) return { tabs: [], active: '' };
  const pickIdx = idx < next.length ? idx : next.length - 1;
  return { tabs: next, active: next[pickIdx] };
}

/** 关闭除 keep 外的其他标签 */
export function closeOtherTabsOrder(
  tabs: readonly string[],
  keep: string,
): { tabs: string[]; active: string } {
  if (!keep || !tabs.includes(keep)) {
    return tabs.length ? { tabs: [tabs[0]], active: tabs[0] } : { tabs: [], active: '' };
  }
  return { tabs: [keep], active: keep };
}

/** 重命名标签（原地替换并去重；若活动标签被重命名则同步切换） */
export function renameTabInOrder(
  tabs: readonly string[],
  active: string,
  from: string,
  to: string,
): { tabs: string[]; active: string } {
  const next: string[] = [];
  for (const t of tabs) {
    const val = t === from ? to : t;
    if (val && !next.includes(val)) next.push(val);
  }
  return {
    tabs: next,
    active: active === from ? to : active,
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeSnippetPreview(
  line: string,
  u16Start: number,
  u16End: number,
): { text: string; matchStart: number; matchLen: number } {
  let trimLeft = 0;
  while (trimLeft < line.length && (line[trimLeft] === ' ' || line[trimLeft] === '\t')) {
    trimLeft++;
  }
  if (trimLeft > u16Start) trimLeft = u16Start;
  const trimmed = line.slice(trimLeft);
  const relStart = u16Start - trimLeft;
  const relEnd = u16End - trimLeft;

  const cps = Array.from(trimmed);
  const cpStart = Array.from(trimmed.slice(0, relStart)).length;
  const cpEnd = cpStart + Array.from(trimmed.slice(relStart, relEnd)).length;

  const MAX_RUNES = 160;
  let winStart = 0;
  let winEnd = cps.length;
  if (cps.length > MAX_RUNES) {
    winStart = Math.max(0, cpStart - 40);
    winEnd = winStart + MAX_RUNES;
    if (winEnd > cps.length) {
      winEnd = cps.length;
      winStart = Math.max(0, winEnd - MAX_RUNES);
    }
    if (winStart > cpStart) {
      winStart = cpStart;
      winEnd = Math.min(cps.length, winStart + MAX_RUNES);
    }
  }

  const prefix = winStart > 0 ? '…' : '';
  const suffix = winEnd < cps.length ? '…' : '';
  const sliceCps = cps.slice(winStart, winEnd);
  const hitStartCp = cpStart - winStart;
  const hitEndCp = Math.min(sliceCps.length, cpEnd - winStart);
  const text = prefix + sliceCps.join('') + suffix;
  const matchStart = prefix.length + sliceCps.slice(0, hitStartCp).join('').length;
  const matchLen = sliceCps.slice(hitStartCp, hitEndCp).join('').length;
  return { text, matchStart, matchLen };
}

/** 在单文件文本中检索关键字/正则（与后端 searchRuleSetText 口径一致，供本地未保存草稿叠加使用） */
export function searchBucketText(
  text: string,
  query: string,
  opts?: RuleSearchOptions,
): { matches: RuleSearchMatch[]; total: number; error?: string } {
  if (!query) return { matches: [], total: 0 };
  const flags = opts?.caseSensitive ? 'g' : 'gi';
  let re: RegExp;
  try {
    const src = opts?.useRegex ? query : escapeRegExp(query);
    re = new RegExp(src, flags);
  } catch (e) {
    return { matches: [], total: 0, error: (e as Error)?.message ?? '正则表达式不合法' };
  }

  const maxMatches = opts?.maxMatches && opts.maxMatches > 0 ? opts.maxMatches : 100;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const matches: RuleSearchMatch[] = [];
  let total = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    re.lastIndex = 0;
    while (true) {
      const m = re.exec(line);
      if (!m) break;
      if (m[0].length === 0) {
        if (re.lastIndex >= line.length) break;
        re.lastIndex = m.index + 1;
        continue;
      }
      total++;
      if (matches.length < maxMatches) {
        const snap = makeSnippetPreview(line, m.index, m.index + m[0].length);
        matches.push({
          line: i + 1,
          col: m.index + 1,
          length: m[0].length,
          text: snap.text,
          matchStart: snap.matchStart,
          matchLen: snap.matchLen,
        });
      }
    }
  }
  return { matches, total };
}

/** 把当前浏览器里脏标签的实时检索结果覆盖到服务端结果之上（草稿优先） */
export function mergeSearchWithDrafts(
  serverFiles: readonly RuleSearchFileResult[],
  dirtyDrafts: ReadonlyMap<string, string>,
  query: string,
  opts?: RuleSearchOptions,
): { files: RuleSearchFileResult[]; totalFiles: number; totalMatches: number; error?: string } {
  if (!query) return { files: [], totalFiles: 0, totalMatches: 0 };

  const draftResults = new Map<string, RuleSearchFileResult | null>();
  for (const [bucket, text] of dirtyDrafts.entries()) {
    const res = searchBucketText(text, query, opts);
    if (res.error) return { files: [], totalFiles: 0, totalMatches: 0, error: res.error };
    draftResults.set(
      bucket,
      res.total > 0 ? { bucket, total: res.total, matches: res.matches, fromDraft: true } : null,
    );
  }

  const byBucket = new Map<string, RuleSearchFileResult>();
  for (const f of serverFiles) {
    if (draftResults.has(f.bucket)) continue;
    byBucket.set(f.bucket, { ...f, matches: [...f.matches], fromDraft: false });
  }
  for (const [bucket, res] of draftResults.entries()) {
    if (res) byBucket.set(bucket, res);
  }

  const files = [...byBucket.values()].sort((a, b) =>
    a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : 0,
  );
  const totalMatches = files.reduce((sum, f) => sum + f.total, 0);
  return { files, totalFiles: files.length, totalMatches };
}

/** 把预览文本拆成前/命中/后三段（模板安全渲染 <mark>，不拼 HTML） */
export function splitHighlightParts(
  text: string,
  start: number,
  len: number,
): { before: string; hit: string; after: string } {
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(s + Math.max(0, len), text.length));
  return {
    before: text.slice(0, s),
    hit: text.slice(s, e),
    after: text.slice(e),
  };
}

export type RuleKind = 'domain' | 'domain_suffix' | 'domain_keyword' | 'ip_cidr';
export type RuleDupScope = 'intra' | 'cross' | 'both';
export type RuleDupFilter = 'all' | 'exact' | 'intra' | 'cross' | 'covered';
export type RuleDupKindFilter = 'all' | RuleKind;
export type RuleDupGroupBy = 'source' | 'bucket' | 'kind' | 'flat';

export interface RuleDupKindCounts {
  all: number;
  domain: number;
  domain_suffix: number;
  domain_keyword: number;
  ip_cidr: number;
}

export interface RuleDupBucketOption {
  bucket: string;
  total: number;
  targetCount: number;
  coverCount: number;
  intraCount: number;
}

export interface RuleDupGroup {
  key: string;
  title: string;
  subtitle: string;
  badge: string;
  badgeClass: 'intra' | 'cross' | 'both' | 'covered' | 'kind';
  kind?: string;
  coverOcc?: RuleDupOccurrence;
  bucketName?: string;
  intraCount: number;
  defaultExpanded: boolean;
  items: RuleDupItem[];
}

export interface RuleDupOccurrence {
  bucket: string;
  line: number;
  col: number;
  length: number;
  value: string;
  kind: RuleKind | string;
}

export interface RuleDupItem {
  id: string;
  type: 'exact' | 'covered';
  scope: RuleDupScope;
  kind: RuleKind | string;
  norm: string;
  occurrences?: RuleDupOccurrence[];
  cover?: RuleDupOccurrence;
  target?: RuleDupOccurrence;
  reason: string;
}

export interface RuleDupSummary {
  bucketsScanned: number;
  entriesScanned: number;
  exactGroups: number;
  intraExactGroups: number;
  crossExactGroups: number;
  coveredCount: number;
  intraCoveredCount: number;
  crossCoveredCount: number;
  elapsedMs: number;
  keywordCheckSkipped?: boolean;
  truncated?: boolean;
  parseErrors?: string[];
}

export interface RuleDupResp {
  ok: boolean;
  algorithm: string;
  summary: RuleDupSummary;
  items: RuleDupItem[];
}

function normalizeIPv4Cidr(s: string): string | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (octets.some((n) => n < 0 || n > 255)) return null;
  const bits = m[5] !== undefined ? Number(m[5]) : 32;
  if (bits < 0 || bits > 32) return null;
  const ip = (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
  const mask = bits === 0 ? 0 : ((0xffffffff << (32 - bits)) >>> 0);
  const net = (ip & mask) >>> 0;
  return `${(net >>> 24) & 255}.${(net >>> 16) & 255}.${(net >>> 8) & 255}.${net & 255}/${bits}`;
}

/** 规则值语义归一化（与服务端 Go normalizeRuleValue 口径对齐） */
export function normalizeRuleEntryValue(kind: string, raw: string): string {
  const s = raw.trim();
  switch (kind) {
    case 'domain':
      return s.replace(/\.+$/, '').toLowerCase();
    case 'domain_suffix':
      return s.replace(/^\.+|\.+$/g, '').toLowerCase();
    case 'domain_keyword':
      return s.toLowerCase();
    case 'ip_cidr': {
      const v4 = normalizeIPv4Cidr(s);
      if (v4) return v4;
      return s.toLowerCase();
    }
    default:
      return s.toLowerCase();
  }
}

export function itemInvolvesBucket(item: RuleDupItem, bucket: string): boolean {
  if (!bucket) return true;
  if (item.type === 'exact') {
    return (item.occurrences ?? []).some((o) => o.bucket === bucket);
  }
  return item.target?.bucket === bucket || item.cover?.bucket === bucket;
}

function matchesDupQuery(item: RuleDupItem, qLower: string): boolean {
  if (!qLower) return true;
  if (
    item.norm.toLowerCase().includes(qLower) ||
    item.kind.toLowerCase().includes(qLower) ||
    item.reason.toLowerCase().includes(qLower)
  ) {
    return true;
  }
  if (
    item.target &&
    (item.target.bucket.toLowerCase().includes(qLower) ||
      item.target.value.toLowerCase().includes(qLower))
  ) {
    return true;
  }
  if (
    item.cover &&
    (item.cover.bucket.toLowerCase().includes(qLower) ||
      item.cover.value.toLowerCase().includes(qLower))
  ) {
    return true;
  }
  if (item.occurrences) {
    for (const o of item.occurrences) {
      if (o.bucket.toLowerCase().includes(qLower) || o.value.toLowerCase().includes(qLower)) {
        return true;
      }
    }
  }
  return false;
}

/** 按范围、桶名、规则类型与文本关键字多维过滤查重列表 */
export function filterDuplicateItems(
  items: RuleDupItem[],
  filter: RuleDupFilter,
  onlyBucket = '',
  extra?: { kind?: RuleDupKindFilter; query?: string },
): RuleDupItem[] {
  const kindFilter = extra?.kind ?? 'all';
  const qLower = (extra?.query ?? '').trim().toLowerCase();
  return items.filter((it) => {
    if (onlyBucket && !itemInvolvesBucket(it, onlyBucket)) return false;
    if (kindFilter !== 'all' && it.kind !== kindFilter) return false;
    if (qLower && !matchesDupQuery(it, qLower)) return false;
    switch (filter) {
      case 'exact':
        return it.type === 'exact';
      case 'intra':
        return it.scope === 'intra' || it.scope === 'both';
      case 'cross':
        return it.scope === 'cross' || it.scope === 'both';
      case 'covered':
        return it.type === 'covered';
      default:
        return true;
    }
  });
}

/** 统计四类规则匹配键数量，用于类型过滤胶囊数字展示 */
export function countDuplicateKinds(items: RuleDupItem[]): RuleDupKindCounts {
  const counts: RuleDupKindCounts = {
    all: items.length,
    domain: 0,
    domain_suffix: 0,
    domain_keyword: 0,
    ip_cidr: 0,
  };
  for (const it of items) {
    switch (it.kind) {
      case 'domain':
        counts.domain++;
        break;
      case 'domain_suffix':
        counts.domain_suffix++;
        break;
      case 'domain_keyword':
        counts.domain_keyword++;
        break;
      case 'ip_cidr':
        counts.ip_cidr++;
        break;
    }
  }
  return counts;
}

/** 提取查重结果中涉及的全部规则桶，按涉及条数降序排列供筛选下拉使用 */
export function listDuplicateBuckets(items: RuleDupItem[]): RuleDupBucketOption[] {
  const map = new Map<string, RuleDupBucketOption>();
  const ensure = (bucket: string): RuleDupBucketOption => {
    let entry = map.get(bucket);
    if (!entry) {
      entry = { bucket, total: 0, targetCount: 0, coverCount: 0, intraCount: 0 };
      map.set(bucket, entry);
    }
    return entry;
  };
  for (const it of items) {
    if (it.type === 'exact') {
      const perBucket = new Map<string, number>();
      for (const o of it.occurrences ?? []) {
        perBucket.set(o.bucket, (perBucket.get(o.bucket) ?? 0) + 1);
      }
      for (const [b, cnt] of perBucket.entries()) {
        const opt = ensure(b);
        opt.total++;
        opt.targetCount++;
        if (cnt >= 2) opt.intraCount += cnt - 1;
      }
      continue;
    }
    const tb = it.target?.bucket;
    const cb = it.cover?.bucket;
    if (tb && tb === cb) {
      const opt = ensure(tb);
      opt.total++;
      opt.targetCount++;
      opt.coverCount++;
      if (it.scope === 'intra') opt.intraCount++;
    } else {
      if (tb) {
        const opt = ensure(tb);
        opt.total++;
        opt.targetCount++;
      }
      if (cb) {
        const opt = ensure(cb);
        opt.total++;
        opt.coverCount++;
      }
    }
  }
  return [...map.values()].sort((a, b) =>
    b.total !== a.total ? b.total - a.total : a.bucket < b.bucket ? -1 : a.bucket > b.bucket ? 1 : 0,
  );
}

const RULE_KIND_LABELS: Record<string, string> = {
  domain: '精确域名',
  domain_suffix: '域名后缀',
  domain_keyword: '域名关键词',
  ip_cidr: 'IP 网段',
};

const CANONICAL_KIND_ORDER = ['domain', 'domain_suffix', 'domain_keyword', 'ip_cidr'];

/** 将查重条目按「覆盖源 / 规则桶 / 规则类型 / 平铺」分组并确定默认折叠状态 */
export function groupDuplicateItems(
  items: RuleDupItem[],
  groupBy: RuleDupGroupBy,
  activeBucket = '',
): RuleDupGroup[] {
  if (!items.length) return [];

  if (groupBy === 'flat') {
    let intraCount = 0;
    for (const it of items) {
      if (it.scope === 'intra' || it.scope === 'both') intraCount++;
    }
    return [
      {
        key: 'flat',
        title: '全部查重结果',
        subtitle: `共 ${items.length} 条`,
        badge: String(items.length),
        badgeClass: 'kind',
        intraCount,
        defaultExpanded: true,
        items,
      },
    ];
  }

  if (groupBy === 'kind') {
    const byKind = new Map<string, RuleDupItem[]>();
    for (const it of items) {
      let arr = byKind.get(it.kind);
      if (!arr) {
        arr = [];
        byKind.set(it.kind, arr);
      }
      arr.push(it);
    }
    const orderedKeys = [
      ...CANONICAL_KIND_ORDER.filter((k) => byKind.has(k)),
      ...[...byKind.keys()].filter((k) => !CANONICAL_KIND_ORDER.includes(k)),
    ];
    const nonEmptyCount = orderedKeys.length;
    return orderedKeys.map((k) => {
      const list = byKind.get(k) ?? [];
      let exactCnt = 0;
      let coveredCnt = 0;
      let intraCount = 0;
      for (const it of list) {
        if (it.type === 'exact') exactCnt++;
        else coveredCnt++;
        if (it.scope === 'intra' || it.scope === 'both') intraCount++;
      }
      const label = RULE_KIND_LABELS[k] ?? k;
      return {
        key: `kind:${k}`,
        title: `${label} (${k})`,
        subtitle: `完全重复 ${exactCnt} · 覆盖包含 ${coveredCnt}`,
        badge: k,
        badgeClass: 'kind',
        kind: k,
        intraCount,
        defaultExpanded: list.length <= 25 || nonEmptyCount === 1,
        items: list,
      };
    });
  }

  if (groupBy === 'bucket') {
    const byBucket = new Map<string, RuleDupItem[]>();
    const addToBucket = (b: string, it: RuleDupItem) => {
      if (!b) return;
      let arr = byBucket.get(b);
      if (!arr) {
        arr = [];
        byBucket.set(b, arr);
      }
      arr.push(it);
    };
    for (const it of items) {
      if (it.type === 'covered') {
        addToBucket(it.target?.bucket ?? '', it);
      } else {
        const seen = new Set<string>();
        for (const o of it.occurrences ?? []) {
          if (!seen.has(o.bucket)) {
            seen.add(o.bucket);
            addToBucket(o.bucket, it);
          }
        }
      }
    }
    const groups: RuleDupGroup[] = [];
    for (const [bName, list] of byBucket.entries()) {
      let intraCount = 0;
      let exactCnt = 0;
      let coveredCnt = 0;
      for (const it of list) {
        if (it.type === 'covered') {
          coveredCnt++;
          if (it.scope === 'intra' && it.target?.bucket === bName) intraCount++;
        } else {
          exactCnt++;
          const occInB = (it.occurrences ?? []).filter((o) => o.bucket === bName).length;
          if (occInB >= 2) intraCount += occInB - 1;
        }
      }
      groups.push({
        key: `bucket:${bName}`,
        title: `${bName}.json`,
        subtitle: `桶内可清理 ${intraCount} · 完全重复 ${exactCnt} · 被覆盖 ${coveredCnt}`,
        badge: intraCount > 0 ? '含桶内冗余' : '跨桶',
        badgeClass: intraCount > 0 ? 'intra' : 'cross',
        bucketName: bName,
        intraCount,
        defaultExpanded: bName === activeBucket || intraCount > 0 || list.length <= 25,
        items: list,
      });
    }
    groups.sort((a, b) => {
      const aAct = a.bucketName === activeBucket ? 0 : 1;
      const bAct = b.bucketName === activeBucket ? 0 : 1;
      if (aAct !== bAct) return aAct - bAct;
      const aIntra = a.intraCount > 0 ? 0 : 1;
      const bIntra = b.intraCount > 0 ? 0 : 1;
      if (aIntra !== bIntra) return aIntra - bIntra;
      if (b.items.length !== a.items.length) return b.items.length - a.items.length;
      return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
    });
    return groups;
  }

  // 'source'（默认）：完全重复置顶，其余按覆盖源规则分组并按影响条数降序排列
  const exactIntra: RuleDupItem[] = [];
  const exactCross: RuleDupItem[] = [];
  const covMap = new Map<
    string,
    { scope: 'intra' | 'cross'; cover: RuleDupOccurrence; items: RuleDupItem[]; targetBuckets: Set<string> }
  >();

  for (const it of items) {
    if (it.type === 'exact') {
      if (it.scope === 'intra' || it.scope === 'both') exactIntra.push(it);
      else exactCross.push(it);
      continue;
    }
    const cov = it.cover;
    if (!cov) continue;
    const covScope: 'intra' | 'cross' = it.scope === 'intra' ? 'intra' : 'cross';
    const normCov = normalizeRuleEntryValue(cov.kind, cov.value);
    const key = `cov:${covScope}:${cov.bucket}:${cov.kind}:${normCov}`;
    let g = covMap.get(key);
    if (!g) {
      g = { scope: covScope, cover: cov, items: [], targetBuckets: new Set<string>() };
      covMap.set(key, g);
    }
    g.items.push(it);
    if (it.target?.bucket) g.targetBuckets.add(it.target.bucket);
  }

  interface RankedGroup {
    priority: number;
    group: RuleDupGroup;
  }
  const ranked: RankedGroup[] = [];
  if (exactIntra.length > 0) {
    ranked.push({
      priority: 0,
      group: {
        key: 'exact:intra',
        title: '桶内完全重复',
        subtitle: `${exactIntra.length} 组同一规则桶内重复条目`,
        badge: '桶内重复',
        badgeClass: 'intra',
        intraCount: exactIntra.length,
        defaultExpanded: true,
        items: exactIntra,
      },
    });
  }
  if (exactCross.length > 0) {
    ranked.push({
      priority: 1,
      group: {
        key: 'exact:cross',
        title: '跨桶完全重复',
        subtitle: `${exactCross.length} 组跨多个规则桶重复条目`,
        badge: '跨桶重复',
        badgeClass: 'cross',
        intraCount: 0,
        defaultExpanded: true,
        items: exactCross,
      },
    });
  }

  for (const [key, g] of covMap.entries()) {
    ranked.push({
      priority: g.scope === 'intra' ? 2 : 3,
      group: {
        key,
        title: g.cover.value,
        subtitle: `${g.cover.bucket}.json:${g.cover.line} · ${g.cover.kind} · 覆盖 ${g.targetBuckets.size} 桶`,
        badge: g.scope === 'intra' ? '桶内覆盖' : '跨桶覆盖',
        badgeClass: g.scope === 'intra' ? 'intra' : 'covered',
        kind: g.cover.kind,
        coverOcc: g.cover,
        intraCount: g.scope === 'intra' ? g.items.length : 0,
        defaultExpanded: g.scope === 'intra' || g.items.length <= 25,
        items: g.items,
      },
    });
  }

  ranked.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (b.group.items.length !== a.group.items.length) {
      return b.group.items.length - a.group.items.length;
    }
    const ab = a.group.coverOcc?.bucket ?? '';
    const bb = b.group.coverOcc?.bucket ?? '';
    if (ab !== bb) return ab < bb ? -1 : 1;
    return a.group.title < b.group.title ? -1 : a.group.title > b.group.title ? 1 : 0;
  });

  return ranked.map((r) => r.group);
}

export interface RemoveRuleEntryResult {
  ok: boolean;
  text: string;
  removed: number;
  error?: string;
}

/**
 * 从单个规则桶 JSON 文本中安全移除指定条目：
 * - keepFirst=true：保留第一条（用于完全重复去重），删除后续同值副本
 * - keepFirst=false：删除全部匹配条目（用于被覆盖子规则清理或跨桶去重）
 * - 自动裁剪空数组与空规则对象；若结果会导致 rules[] 为空则拒绝删除。
 */
export function removeRuleEntryFromJson(
  jsonText: string,
  kind: string,
  normTarget: string,
  opts: { keepFirst?: boolean; matchRawValues?: string[] } = {},
): RemoveRuleEntryResult {
  let doc: unknown;
  try {
    doc = JSON.parse(jsonText);
  } catch (e) {
    return { ok: false, text: jsonText, removed: 0, error: `JSON 语法错误：${(e as Error).message}` };
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, text: jsonText, removed: 0, error: '根节点必须是 JSON 对象' };
  }
  const obj = doc as Record<string, unknown>;
  if (!Array.isArray(obj['rules'])) {
    return { ok: false, text: jsonText, removed: 0, error: 'rules 必须是数组' };
  }

  const rawSet = new Set((opts.matchRawValues ?? []).map((v) => v.trim()));
  const normExpected = normalizeRuleEntryValue(kind, normTarget);
  const keepFirst = !!opts.keepFirst;
  let seenFirst = false;
  let removed = 0;

  const isMatch = (val: string): boolean => {
    if (normalizeRuleEntryValue(kind, val) === normExpected) return true;
    return rawSet.has(val.trim());
  };

  const nextRules: Record<string, unknown>[] = [];
  for (const ruleItem of obj['rules']) {
    if (typeof ruleItem !== 'object' || ruleItem === null || Array.isArray(ruleItem)) {
      return { ok: false, text: jsonText, removed: 0, error: 'rules 中存在非对象元素' };
    }
    const ruleCopy: Record<string, unknown> = { ...(ruleItem as Record<string, unknown>) };
    const field = ruleCopy[kind];
    if (Array.isArray(field)) {
      const kept: unknown[] = [];
      for (const entry of field) {
        if (typeof entry === 'string' && isMatch(entry)) {
          if (keepFirst && !seenFirst) {
            seenFirst = true;
            kept.push(entry);
          } else {
            removed++;
          }
        } else {
          kept.push(entry);
        }
      }
      if (kept.length > 0) {
        ruleCopy[kind] = kept;
      } else {
        delete ruleCopy[kind];
      }
    } else if (typeof field === 'string' && isMatch(field)) {
      if (keepFirst && !seenFirst) {
        seenFirst = true;
      } else {
        delete ruleCopy[kind];
        removed++;
      }
    }
    if (Object.keys(ruleCopy).length > 0) {
      nextRules.push(ruleCopy);
    }
  }

  if (removed === 0) {
    return { ok: true, text: jsonText, removed: 0 };
  }
  if (nextRules.length === 0) {
    return {
      ok: false,
      text: jsonText,
      removed: 0,
      error: '移除后 rules 将为空，sing-box 不允许空规则集，已阻止本次删除',
    };
  }
  const nextDoc = { ...obj, rules: nextRules };
  return { ok: true, text: JSON.stringify(nextDoc, null, 2) + '\n', removed };
}

/** 一键安全清理当前规则桶内的冗余（桶内重复副本保留首条 + 桶内已被更宽泛规则覆盖的子条目） */
export function cleanIntraBucketDuplicates(
  jsonText: string,
  bucket: string,
  items: RuleDupItem[],
): RemoveRuleEntryResult {
  let curText = jsonText;
  let totalRemoved = 0;

  // 1) 先清理桶内已被覆盖的条目（scope === 'intra'）
  for (const it of items) {
    if (it.type !== 'covered' || it.scope !== 'intra' || it.target?.bucket !== bucket) continue;
    const res = removeRuleEntryFromJson(curText, it.kind, it.norm, {
      keepFirst: false,
      matchRawValues: it.target?.value ? [it.target.value] : [],
    });
    if (!res.ok) return { ok: false, text: jsonText, removed: 0, error: res.error };
    if (res.removed > 0) {
      curText = res.text;
      totalRemoved += res.removed;
    }
  }

  // 2) 再对本桶出现 >= 2 次的完全重复组保留首条、清理多余副本
  for (const it of items) {
    if (it.type !== 'exact') continue;
    const inBucket = (it.occurrences ?? []).filter((o) => o.bucket === bucket);
    if (inBucket.length < 2) continue;
    const res = removeRuleEntryFromJson(curText, it.kind, it.norm, {
      keepFirst: true,
      matchRawValues: inBucket.map((o) => o.value),
    });
    if (!res.ok) return { ok: false, text: jsonText, removed: 0, error: res.error };
    if (res.removed > 0) {
      curText = res.text;
      totalRemoved += res.removed;
    }
  }

  return { ok: true, text: curText, removed: totalRemoved };
}

