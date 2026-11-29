/**
 * group-form.ts — 分组编辑/新建弹窗共享常量与成员列表纯函数。
 */

import { ConfigDoc, groups, nodes } from './config-ops';

/** urltest 缺省参数（sing-box 官方默认口径） */
export const URLTEST_DEFAULT_URL = 'https://www.gstatic.com/generate_204';
export const URLTEST_DEFAULT_INTERVAL = '3m';
export const URLTEST_DEFAULT_TOLERANCE = 50;

/** 候选成员行（checkbox 列表用） */
export interface MemberCandidate {
  tag: string;
  type: string;
  /** 其它分组（可嵌套勾选） */
  isGroup: boolean;
  /** direct/block/dns 等特殊出站 */
  special: boolean;
}

/** 构造候选成员列表：全部非分组条目在前 + 其它分组（可排除自身）在后 */
export function buildMemberCandidates(doc: ConfigDoc | null, excludeTag?: string): MemberCandidate[] {
  if (!doc) return [];
  const list: MemberCandidate[] = nodes(doc).map((n) => ({
    tag: n.tag,
    type: n.type,
    isGroup: false,
    special: n.special,
  }));
  for (const g of groups(doc)) {
    const tag = String(g['tag']);
    if (excludeTag !== undefined && tag === excludeTag) continue;
    list.push({ tag, type: String(g['type']), isGroup: true, special: false });
  }
  return list;
}

/** 按关键词过滤候选成员（匹配 tag / 类型 / 「分组」） */
export function filterMemberCandidates(list: readonly MemberCandidate[], query: string): MemberCandidate[] {
  const kw = query.trim().toLowerCase();
  if (!kw) return [...list];
  return list.filter(
    (c) =>
      c.tag.toLowerCase().includes(kw) ||
      c.type.toLowerCase().includes(kw) ||
      (c.isGroup && '分组'.includes(kw)),
  );
}
