/**
 * 「设置为默认」：把某成员写进所属 selector 组的 `default`（纯数据变换，便于单测）。
 *
 * 语义区分（流向页节点弹层上的两个动作）：
 *  · 激活     = 只改运行态（clash 引擎当前选中），重启后回到配置里的 default；
 *  · 设置为默认 = 写配置 `outbounds[tag].default = member`（重启后仍用它），
 *               界面上通常紧接着再做一次「激活」让运行态立刻跟上。
 *
 * 只有 selector 组有 default：urltest 按延迟自动选、direct/block 无成员概念。
 * 序列化走 JSON.parse → JSON.stringify(…, null, 2)：JS 对象的字符串键保持插入顺序，
 * 因此整篇配置的键顺序不会被打乱（避免制造整文件 diff）。
 */

export interface SetDefaultPlan {
  /** 变更后的配置文本（未变更/出错时等于入参原样） */
  config: string;
  /** 是否真的改了（已是默认 → false） */
  changed: boolean;
  /** 出错原因（空串 = 没有错误） */
  error: string;
}

const fail = (config: string, error: string): SetDefaultPlan => ({ config, changed: false, error });

/** 把 configText 里 tag=group 的 selector 出站的 default 设为 member */
export function setGroupDefault(configText: string, group: string, member: string): SetDefaultPlan {
  const g = (group ?? '').trim();
  const m = (member ?? '').trim();
  if (!g) return fail(configText, '没有所属分组，无法设置默认');
  if (!m) return fail(configText, '成员名为空');

  let root: unknown;
  try {
    root = JSON.parse(configText);
  } catch (e) {
    return fail(configText, '配置不是合法 JSON：' + (e instanceof Error ? e.message : String(e)));
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    return fail(configText, '配置根节点不是对象');
  }
  const outs = (root as Record<string, unknown>)['outbounds'];
  if (!Array.isArray(outs)) return fail(configText, '配置里没有 outbounds 数组');

  const target = outs.find(
    (o) => o && typeof o === 'object' && String((o as Record<string, unknown>)['tag'] ?? '') === g,
  ) as Record<string, unknown> | undefined;
  if (!target) return fail(configText, `找不到分组「${g}」`);

  const type = String(target['type'] ?? '');
  if (type !== 'selector') {
    return fail(
      configText,
      type === 'urltest'
        ? `「${g}」是 URLTest 组，按延迟自动选择，没有默认节点`
        : `「${g}」不是 selector 组（type=${type || '未知'}），没有默认节点`,
    );
  }

  const members = Array.isArray(target['outbounds']) ? (target['outbounds'] as unknown[]) : [];
  if (!members.some((x) => String(x) === m)) {
    return fail(configText, `「${m}」不在分组「${g}」的成员列表里`);
  }

  if (String(target['default'] ?? '') === m) {
    return { config: configText, changed: false, error: '' };
  }
  target['default'] = m;
  return { config: JSON.stringify(root, null, 2) + '\n', changed: true, error: '' };
}
