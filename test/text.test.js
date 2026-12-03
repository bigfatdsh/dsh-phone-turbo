import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compactScreenText,
  imageIdsOf,
  normalizeLabel,
  parseScreen,
  resolveElement,
  splitRole,
  textOf,
} from '../lib/text.js';
import { createState, rememberScreen } from '../lib/state.js';
import { healArguments } from '../lib/index.js';

const fixtures = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures.json', import.meta.url)), 'utf8'),
);

const S1 = fixtures.find((fixture) => fixture.text.startsWith('屏幕 s1 ')).text;
const S25 = fixtures.find((fixture) => fixture.text.includes('屏幕 s25 ')).text;

test('parseScreen keeps every element id and role', () => {
  const screen = parseScreen(S1);
  assert.equal(screen.screenId, 's1');
  assert.equal(screen.app, '示例应用');
  assert.equal(screen.elements.size, 23);
  assert.deepEqual(screen.elements.get(2), {
    id: 2,
    role: '按钮',
    label: '返回',
    raw: '按钮 返回',
  });
  assert.equal(screen.elements.get(5).label, '1 视频');
  // A bracket inside a label must not invent a new element id.
  assert.equal(parseScreen(S1).elements.size, 23);
});

test('compactScreenText is lossless for every recorded screen', () => {
  let before = 0;
  let after = 0;
  for (const fixture of fixtures) {
    const parsed = parseScreen(fixture.text);
    const compacted = compactScreenText(fixture.text, { hasImage: fixture.image });
    assert.equal(compacted.afterIds, compacted.beforeIds, fixture.call);
    const again = parseScreen(compacted.text);
    assert.equal(again === null ? 0 : again.elements.size, parsed === null ? 0 : parsed.elements.size);
    before += fixture.text.length;
    after += compacted.text.length;
  }
  // The fixed indentation and two boilerplate lines are worth at least 8%.
  assert.ok(after <= before * 0.92, `only ${before} -> ${after}`);
});

test('compactScreenText halves indentation and drops the timestamp', () => {
  const compacted = compactScreenText(S1, { hasImage: true });
  assert.match(compacted.text, /^屏幕 s1·示例应用·横屏·键盘收起·23项·px1300x867/m);
  assert.doesNotMatch(compacted.text, /截图时间/);
  assert.doesNotMatch(compacted.text, /截图上的数字/);
  assert.match(compacted.text, /^ {1}\[1\] 单元/m);
  assert.match(compacted.text, /^ {3}\[2\] 按钮 返回 {2}\[3\] 按钮 说明/m);
});

test('compactScreenText refuses output that loses an id', () => {
  const broken = S1.replace('[7] 列表 可左滑', '[7] 列表 可左滑\n[[bad');
  const compacted = compactScreenText(broken, { hasImage: false });
  // Either it compacts without touching the ids, or it leaves the input alone.
  assert.equal(compacted.afterIds, compacted.beforeIds);
});

test('normalizeLabel removes state and coordinates only', () => {
  assert.equal(normalizeLabel('标签 单元测验 · 已选 @120,240'), '标签 单元测验');
  assert.equal(normalizeLabel('"瑞幸咖啡(科技园店)"'), '瑞幸咖啡(科技园店)');
  assert.equal(normalizeLabel('2.5 新一代人工智能的社会影响'), '2.5 新一代人工智能的社会影响');
});

test('resolveElement prefers an exact role+label match', () => {
  const screen = parseScreen(S25);
  const target = { role: '标题', label: '示例标题' };
  const found = resolveElement(screen, target);
  assert.ok(found !== null);
  assert.equal(found.role, '标题');
});

test('resolveElement returns null when the label is ambiguous', () => {
  const screen = parseScreen([
    '屏幕 s9 · 测试 · 竖屏 · 键盘收起 · 共 3 项',
    '中部',
    '  [1] 按钮 确定',
    '  [2] 按钮 确定',
    '  [3] 按钮 取消',
  ].join('\n'));
  assert.equal(resolveElement(screen, { role: '按钮', label: '确定' }), null);
});

test('healArguments re-points a stale tap at the newest screen', () => {
  const state = createState();
  rememberScreen(state, parseScreen([
    '屏幕 s31 · 示例应用 · 竖屏 · 键盘收起 · 共 2 项',
    '中部',
    '  [8] 按钮 提交',
    '  [9] 按钮 取消',
  ].join('\n')));
  rememberScreen(state, parseScreen([
    '屏幕 s39 · 示例应用 · 竖屏 · 键盘收起 · 共 3 项',
    '中部',
    '  [2] 按钮 返回',
    '  [4] 按钮 提交',
    '  [5] 按钮 取消',
  ].join('\n')));

  const healed = healArguments({ direction: 'down', id: 8, screen: 's31' }, state);
  assert.deepEqual(healed, {
    args: { direction: 'down', id: 4, screen: 's39' },
    from: 's31#8',
    to: 's39#4',
    label: '提交',
  });
});

test('healArguments never crosses apps or guesses an ambiguous label', () => {
  const state = createState();
  rememberScreen(state, parseScreen([
    '屏幕 s1 · 另一应用 · 竖屏 · 键盘收起 · 共 1 项',
    '  [1] 按钮 发送',
  ].join('\n')));
  rememberScreen(state, parseScreen([
    '屏幕 s2 · 示例应用 · 竖屏 · 键盘收起 · 共 1 项',
    '  [2] 按钮 发送',
  ].join('\n')));
  assert.equal(healArguments({ id: 1, screen: 's1' }, state), null);

  const ambiguous = createState();
  rememberScreen(ambiguous, parseScreen([
    '屏幕 s3 · 示例应用 · 竖屏 · 键盘收起 · 共 1 项',
    '  [3] 按钮 提交',
  ].join('\n')));
  rememberScreen(ambiguous, parseScreen([
    '屏幕 s4 · 示例应用 · 竖屏 · 键盘收起 · 共 2 项',
    '  [4] 按钮 提交',
    '  [5] 按钮 提交',
  ].join('\n')));
  assert.equal(healArguments({ id: 3, screen: 's3' }, ambiguous), null);
});

test('imageIdsOf and textOf handle mixed content', () => {
  const content = [
    { type: 'text', text: '屏幕 s1' },
    { type: 'image', attachment: { attachmentId: 'sha256:a' } },
    { type: 'image', attachment: { mediaType: 'image/jpeg', id: 'b' } },
  ];
  assert.deepEqual(imageIdsOf(content), ['sha256:a', 'b']);
  assert.equal(textOf(content), '屏幕 s1');
});

test('splitRole keeps unknown roles in the label', () => {
  assert.deepEqual(splitRole('章节 · 2.4 大模型'), { role: '', label: '章节 · 2.4 大模型' });
  assert.deepEqual(splitRole('按钮 返回'), { role: '按钮', label: '返回' });
});

test('healScrollArguments re-points a stale scroll at the newest list', async () => {
  const { healScrollArguments } = await import('../lib/index.js');
  const state = createState();
  rememberScreen(state, parseScreen([
    '屏幕 s10 · 示例应用 · 竖屏 · 键盘收起 · 共 3 项',
    '中部',
    '  [4] 列表 可左滑',
    '        [8] 可下滑',
    '  [9] 文本 题目',
  ].join('\n')));
  rememberScreen(state, parseScreen([
    '屏幕 s11 · 示例应用 · 竖屏 · 键盘收起 · 共 3 项',
    '中部',
    '  [4] 列表 可左滑',
    '        [6] 可下滑',
    '  [9] 文本 题目',
  ].join('\n')));
  const healed = healScrollArguments({ direction: 'down', screen: 's10', id: 8 }, state);
  assert.deepEqual(healed?.args, { direction: 'down', screen: 's11', id: 6 });
});
