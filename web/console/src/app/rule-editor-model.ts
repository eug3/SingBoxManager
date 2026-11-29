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
