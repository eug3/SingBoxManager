// 规则编辑器多文件标签与全文检索的纯逻辑回归
const m = await import('../../.test-build/rule-editor-model.mjs');
const out = []; const ok = (n, c, x = '') => out.push([n, !!c, x]);

// 1) isTabDirty
{
  ok('未加载不算脏', !m.isTabDirty({ loaded: false, source: 'a', baseline: '' }));
  ok('已加载且相同不算脏', !m.isTabDirty({ loaded: true, source: 'abc', baseline: 'abc' }));
  ok('已加载且不同算脏', m.isTabDirty({ loaded: true, source: 'abcd', baseline: 'abc' }));
  ok('空值不算脏', !m.isTabDirty(null));
}

// 2) openTabOrder / closeTabOrder / closeOtherTabsOrder / renameTabInOrder
{
  let tabs = m.openTabOrder(['rs-tg'], 'rs-ai');
  ok('追加新标签', tabs.join(',') === 'rs-tg,rs-ai', tabs.join(','));
  tabs = m.openTabOrder(tabs, 'rs-tg');
  ok('重复打开不重复且保持顺序', tabs.join(',') === 'rs-tg,rs-ai', tabs.join(','));
  tabs = m.openTabOrder(tabs, 'rs-media');

  // 关闭非当前激活标签：保留当前激活
  let c1 = m.closeTabOrder(tabs, 'rs-ai', 'rs-tg');
  ok('关非激活标签保留激活', c1.tabs.join(',') === 'rs-ai,rs-media' && c1.active === 'rs-ai');

  // 关闭当前激活（非末尾）：切到右侧相邻
  let c2 = m.closeTabOrder(tabs, 'rs-tg', 'rs-tg');
  ok('关左侧激活标签切到右侧', c2.tabs.join(',') === 'rs-ai,rs-media' && c2.active === 'rs-ai');

  // 关闭当前激活（末尾）：切到左侧相邻
  let c3 = m.closeTabOrder(tabs, 'rs-media', 'rs-media');
  ok('关末尾激活标签切到左侧', c3.tabs.join(',') === 'rs-tg,rs-ai' && c3.active === 'rs-ai');

  // 关闭唯一标签：返回空
  let c4 = m.closeTabOrder(['rs-tg'], 'rs-tg', 'rs-tg');
  ok('关唯一标签归空', c4.tabs.length === 0 && c4.active === '');

  // 关闭其他
  let c5 = m.closeOtherTabsOrder(tabs, 'rs-ai');
  ok('关闭其他只留 keep', c5.tabs.join(',') === 'rs-ai' && c5.active === 'rs-ai');

  // 重命名
  let rn = m.renameTabInOrder(['rs-tg', 'rs-ai'], 'rs-tg', 'rs-tg', 'rs-telegram');
  ok('重命名原地替换并更新激活', rn.tabs.join(',') === 'rs-telegram,rs-ai' && rn.active === 'rs-telegram');
}

// 3) searchBucketText
{
  const doc = '{\n  "🚀中文": ["Google.com", "mail.google.com"]\n}\n';
  const r1 = m.searchBucketText(doc, 'google');
  ok('忽略大小写命中 2 处', r1.total === 2 && r1.matches.length === 2, JSON.stringify(r1));
  ok('第 2 行 Unicode UTF-16 列号准确', r1.matches[0].line === 2 && r1.matches[0].col === 13 && r1.matches[0].length === 6, JSON.stringify(r1.matches[0]));

  const r2 = m.searchBucketText(doc, 'google', { caseSensitive: true });
  ok('大小写敏感只命中 1 处', r2.total === 1 && r2.matches[0].col === 32, JSON.stringify(r2));

  const r3 = m.searchBucketText('a.example.com\nb.example.org\n', 'example\\.(com|org)', { useRegex: true });
  ok('正则检索命中 2 处', r3.total === 2 && r3.matches.length === 2);

  const rBad = m.searchBucketText('abc', '[bad', { useRegex: true });
  ok('非法正则返回 error', !!rBad.error);

  const rZero = m.searchBucketText('bcd\n', 'a*', { useRegex: true });
  ok('零宽正则不死循环且不产空命中', rZero.total === 0 && rZero.matches.length === 0);

  const longLine = '  ' + 'x'.repeat(120) + 'TARGET_KEY' + 'y'.repeat(120);
  const rLong = m.searchBucketText(longLine, 'target_key');
  ok('超长行裁剪窗口保留命中词', rLong.total === 1 && rLong.matches[0].text.startsWith('…') && rLong.matches[0].text.includes('TARGET_KEY'));
  const parts = m.splitHighlightParts(rLong.matches[0].text, rLong.matches[0].matchStart, rLong.matches[0].matchLen);
  ok('长行高亮分段准确', parts.hit === 'TARGET_KEY', JSON.stringify(parts));

  const rCap = m.searchBucketText('"k.com",\n'.repeat(8), 'k.com', { maxMatches: 3 });
  ok('maxMatches 限制返回明细并保留 total', rCap.total === 8 && rCap.matches.length === 3);
}

// 4) mergeSearchWithDrafts（脏草稿覆盖服务端结果）
{
  const server = [
    { bucket: 'rs-ai', total: 1, matches: [{ line: 1, col: 1, length: 6, text: 'openai', matchStart: 0, matchLen: 6 }] },
    { bucket: 'rs-tg', total: 1, matches: [{ line: 1, col: 1, length: 6, text: 'openai', matchStart: 0, matchLen: 6 }] },
  ];
  const drafts = new Map([
    ['rs-ai', '{"rules":[{"domain":["claude.ai"]}]}'], // 原先有 openai，草稿删掉了
    ['rs-media', '{"rules":[{"domain":["openai.com","api.openai.com"]}]}'], // 原先没有，草稿新加了
  ]);
  const merged = m.mergeSearchWithDrafts(server, drafts, 'openai');
  ok('合并后文件数与顺序正确',
    merged.totalFiles === 2 && merged.files[0].bucket === 'rs-media' && merged.files[1].bucket === 'rs-tg',
    JSON.stringify(merged));
  ok('草稿新命中带 fromDraft=true 且总数=3',
    merged.files[0].fromDraft === true && merged.files[0].total === 2 && merged.totalMatches === 3,
    JSON.stringify(merged));
}

// 5) splitHighlightParts 边界
{
  const p = m.splitHighlightParts('hello', -5, 99);
  ok('越界钳位安全', p.before === '' && p.hit === 'hello' && p.after === '');
}

// 6) normalizeRuleEntryValue / filterDuplicateItems / removeRuleEntryFromJson / cleanIntraBucketDuplicates
{
  ok('domain 归一化去尾点并小写', m.normalizeRuleEntryValue('domain', 'Example.COM.') === 'example.com');
  ok('domain_suffix 归一化去首尾点并小写', m.normalizeRuleEntryValue('domain_suffix', '.Shared.NET.') === 'shared.net');
  ok('ip_cidr 归一化裸 IP 与非网络地址',
    m.normalizeRuleEntryValue('ip_cidr', '1.1.1.1') === '1.1.1.1/32' &&
    m.normalizeRuleEntryValue('ip_cidr', '10.1.0.5/16') === '10.1.0.0/16');

  const doc = JSON.stringify({
    version: 1,
    rules: [
      {
        domain: ['Example.COM.', 'example.com', 'api.github.com'],
        domain_suffix: ['github.com'],
      },
    ],
  }, null, 2);

  // keepFirst=true：保留首条，删除第二条同值副本并保留 api.github.com
  const deduped = m.removeRuleEntryFromJson(doc, 'domain', 'example.com', { keepFirst: true });
  ok('keepFirst 删除重复副本保留首条', deduped.ok && deduped.removed === 1, JSON.stringify(deduped));
  const parsed1 = JSON.parse(deduped.text);
  ok('keepFirst 保留数组顺序及非目标条目',
    JSON.stringify(parsed1.rules[0].domain) === JSON.stringify(['Example.COM.', 'api.github.com']));

  // 触发空 rules 防护
  const singleDoc = '{"version":1,"rules":[{"domain":["only.com"]}]}';
  const blocked = m.removeRuleEntryFromJson(singleDoc, 'domain', 'only.com', { keepFirst: false });
  ok('阻止清空 rules 数组', !blocked.ok && blocked.removed === 0 && blocked.text === singleDoc);

  // cleanIntraBucketDuplicates + filterDuplicateItems
  const items = [
    {
      id: 'exact:domain:example.com',
      type: 'exact',
      scope: 'both',
      kind: 'domain',
      norm: 'example.com',
      occurrences: [
        { bucket: 'rs-a', line: 1, col: 1, length: 12, value: 'Example.COM.', kind: 'domain' },
        { bucket: 'rs-a', line: 1, col: 15, length: 11, value: 'example.com', kind: 'domain' },
        { bucket: 'rs-b', line: 2, col: 1, length: 11, value: 'example.com', kind: 'domain' },
      ],
      reason: 'both',
    },
    {
      id: 'covered:domain:api.github.com',
      type: 'covered',
      scope: 'intra',
      kind: 'domain',
      norm: 'api.github.com',
      cover: { bucket: 'rs-a', line: 3, col: 1, length: 10, value: 'github.com', kind: 'domain_suffix' },
      target: { bucket: 'rs-a', line: 1, col: 30, length: 14, value: 'api.github.com', kind: 'domain' },
      reason: 'intra covered',
    },
    {
      id: 'covered:domain:mail.github.com',
      type: 'covered',
      scope: 'cross',
      kind: 'domain',
      norm: 'mail.github.com',
      cover: { bucket: 'rs-a', line: 3, col: 1, length: 10, value: 'github.com', kind: 'domain_suffix' },
      target: { bucket: 'rs-b', line: 4, col: 1, length: 15, value: 'mail.github.com', kind: 'domain' },
      reason: 'cross covered',
    },
  ];
  ok('filter=intra 包含 both 和 intra', m.filterDuplicateItems(items, 'intra').length === 2);
  ok('filter=cross 包含 both 和 cross', m.filterDuplicateItems(items, 'cross').length === 2);
  ok('filter=covered 仅含 covered', m.filterDuplicateItems(items, 'covered').length === 2);
  ok('onlyBucket=rs-b 仅保留涉及 rs-b 项', m.filterDuplicateItems(items, 'all', 'rs-b').length === 2);

  const cleaned = m.cleanIntraBucketDuplicates(doc, 'rs-a', items);
  ok('cleanIntraBucketDuplicates 清理 2 处同桶冗余而不触碰跨桶项',
    cleaned.ok && cleaned.removed === 2, JSON.stringify(cleaned));
  const parsed2 = JSON.parse(cleaned.text);
  ok('清理后保留首个 example.com 与 github.com，移除副本及 api.github.com',
    JSON.stringify(parsed2.rules[0].domain) === JSON.stringify(['Example.COM.']) &&
    JSON.stringify(parsed2.rules[0].domain_suffix) === JSON.stringify(['github.com']));
}

export const results = out;
