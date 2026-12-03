import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, compactContent } from '../lib/index.js';
import { createState, rememberScreen } from '../lib/state.js';
import { parseScreen } from '../lib/text.js';

/** Minimal Cordis host: records hook listeners and invokes them in order. */
function fakeHost() {
  const listeners = new Map();
  const ctx = {
    logger: { info() {}, warn() {} },
    agents: { list: () => [] },
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => {};
    },
  };
  apply(ctx);
  return {
    listeners,
    async run(event, ...args) {
      const handlers = listeners.get(event) ?? [];
      assert.ok(handlers.length > 0, `no listener for ${event}`);
      // The last argument is `next`; call it in the innermost position.
      const next = args.pop();
      let index = -1;
      const dispatch = async () => {
        index += 1;
        if (index >= handlers.length) return next();
        return handlers[index](...args, dispatch);
      };
      return dispatch();
    },
  };
}

const OLD_SCREEN = [
  '屏幕 s31 · 示例应用 · 竖屏 · 键盘收起 · 共 3 项',
  '中部',
  '  [7] 按钮 提交',
  '  [8] 按钮 取消',
  '  [9] 文本 1. 题目',
].join('\n');

const NEW_SCREEN = [
  '屏幕 s39 · 示例应用 · 竖屏 · 键盘收起 · 共 3 项',
  '中部',
  '  [2] 按钮 提交',
  '  [3] 按钮 取消',
  '  [4] 文本 1. 题目',
].join('\n');

test('apply registers both hooks without throwing', () => {
  const host = fakeHost();
  assert.ok(host.listeners.get('tools/pre-execute')?.length >= 1);
  assert.ok(host.listeners.get('tools/post-execute')?.length >= 1);
});

test('pre-execute rewrites a stale tap before the bridge sees it', async () => {
  const host = fakeHost();
  const agent = { id: 'agent-1' };

  // Seed the observation state through the public post-execute hook.
  await host.run(
    'tools/post-execute',
    { name: 'mcp__phone__screen', agent, arguments: {} },
    { isError: false, content: [{ type: 'text', text: OLD_SCREEN }] },
    async () => ({ kind: 'accept' }),
  );
  await host.run(
    'tools/post-execute',
    { name: 'mcp__phone__screen', agent, arguments: {} },
    { isError: false, content: [{ type: 'text', text: NEW_SCREEN }] },
    async () => ({ kind: 'accept' }),
  );

  const exec = {
    name: 'mcp__phone__tap',
    agent,
    arguments: { screen: 's31', id: 7 },
  };
  await host.run('tools/pre-execute', exec, async () => ({ kind: 'allow' }));
  assert.deepEqual(exec.arguments, { screen: 's39', id: 2 });
});

test('pre-execute leaves an ambiguous or cross-app action alone', async () => {
  const host = fakeHost();
  const agent = { id: 'agent-2' };
  const first = OLD_SCREEN.replace('示例应用', '另一应用');
  await host.run(
    'tools/post-execute',
    { name: 'mcp__phone__screen', agent, arguments: {} },
    { isError: false, content: [{ type: 'text', text: first }] },
    async () => ({ kind: 'accept' }),
  );
  await host.run(
    'tools/post-execute',
    { name: 'mcp__phone__screen', agent, arguments: {} },
    { isError: false, content: [{ type: 'text', text: NEW_SCREEN }] },
    async () => ({ kind: 'accept' }),
  );
  const exec = { name: 'mcp__phone__tap', agent, arguments: { screen: 's31', id: 7 } };
  await host.run('tools/pre-execute', exec, async () => ({ kind: 'allow' }));
  assert.deepEqual(exec.arguments, { screen: 's31', id: 7 });
});

test('post-execute compacts text and keeps the decision', async () => {
  const host = fakeHost();
  const agent = { id: 'agent-3' };
  const decision = await host.run(
    'tools/post-execute',
    { name: 'mcp__phone__screen', agent, arguments: { image: true } },
    {
      isError: false,
      content: [
        {
          type: 'text',
          text: `${NEW_SCREEN}\n截图上的数字是元素编号；tap_xy 用截图像素（1300×867）。\n截图时间：18:55:41（系统截图时间戳，设备时钟）。`,
        },
        { type: 'image', attachment: { attachmentId: 'sha256:aa', width: 1300, height: 867 } },
      ],
    },
    async () => ({ kind: 'accept' }),
  );
  assert.equal(decision.kind, 'accept');
  assert.match(decision.content[0].text, /^屏幕 s39·示例应用·竖屏·键盘收起·3项·px1300x867/m);
  assert.doesNotMatch(decision.content[0].text, /截图时间/);
  assert.equal(decision.content[1].type, 'image');
});

test('compactContent drops a repeated screenshot but never the text', () => {
  const state = createState();
  const screen = parseScreen(NEW_SCREEN);
  rememberScreen(state, screen);
  state.lastImageId = 'sha256:same';
  const content = [
    { type: 'text', text: NEW_SCREEN },
    { type: 'image', attachment: { attachmentId: 'sha256:same' } },
  ];
  const compacted = compactContent(content, state, { isError: false });
  assert.equal(compacted.changed, true);
  assert.equal(compacted.deduped, 1);
  assert.equal(compacted.content[1].type, 'text');
  assert.match(compacted.content[1].text, /截图与上一张相同/);
  assert.match(compacted.content[0].text, /屏幕 s39/);
});

test('tools/execute reuses a just-seen screen without another capture', async () => {
  const host = fakeHost();
  const agent = { id: 'agent-4' };
  await host.run(
    'tools/post-execute',
    { name: 'mcp__phone__screen', agent, arguments: { image: true } },
    { isError: false, content: [{ type: 'text', text: NEW_SCREEN }] },
    async () => ({ kind: 'accept' }),
  );

  let dispatched = 0;
  const result = await host.run(
    'tools/execute',
    { name: 'mcp__phone__screen', agent, arguments: { image: true } },
    async () => {
      dispatched += 1;
      return { isError: false, content: [{ type: 'text', text: 'fresh' }] };
    },
  );
  assert.equal(dispatched, 0);
  assert.equal(result.isError, false);
  assert.match(result.content[0].text, /屏幕 s39/);
  assert.match(result.content.at(-1).text, /沿用上文屏幕/);
  assert.ok(result.value && Array.isArray(result.value.content), 'synthetic result must carry a lossless value');
});

test('tools/execute still dispatches after an action invalidates the cache', async () => {
  const host = fakeHost();
  const agent = { id: 'agent-5' };
  await host.run(
    'tools/post-execute',
    { name: 'mcp__phone__screen', agent, arguments: {} },
    { isError: false, content: [{ type: 'text', text: NEW_SCREEN }] },
    async () => ({ kind: 'accept' }),
  );
  await host.run(
    'tools/pre-execute',
    { name: 'mcp__phone__tap', agent, arguments: { screen: 's39', id: 2 } },
    async () => ({ kind: 'allow' }),
  );
  let dispatched = 0;
  const result = await host.run(
    'tools/execute',
    { name: 'mcp__phone__screen', agent, arguments: {} },
    async () => {
      dispatched += 1;
      return { isError: false, content: [{ type: 'text', text: 'fresh' }] };
    },
  );
  assert.equal(dispatched, 1);
  assert.equal(result.content[0].text, 'fresh');
});

test('decorateError replaces [object Object] with the underlying message', async () => {
  const { decorateError } = await import('../lib/index.js');
  const state = createState();
  const text = decorateError('Error: [object Object]', { error: { message: '示例应用 not found' } }, state);
  assert.match(text, /手机操作失败：示例应用 not found/);
});

test('decorateError names the last app and the newest screen', async () => {
  const { decorateError } = await import('../lib/index.js');
  const state = createState();
  rememberScreen(state, parseScreen(NEW_SCREEN));
  const dshGo = decorateError('Error: 没有读取这个屏幕的内容。\n\n屏幕 s40 · DSH Go\n这是 DSH 自己的界面，不读取也不操作。', {}, state);
  assert.match(dshGo, /上一次读到的 App 是「示例应用」/);
  const stale = decorateError('Error: 屏幕 s1 已经过期，或者这个元素变了，没有执行。', {}, state);
  assert.match(stale, /当前最新屏幕是 s39/);
});

test('compaction fails open on a malformed result', async () => {
  const { compactContent } = await import('../lib/index.js');
  const state = createState();
  assert.deepEqual(compactContent(undefined, state, { isError: false }).content, undefined);
  assert.deepEqual(compactContent('not-an-array', state, { isError: false }).content, 'not-an-array');
  const content = [{ type: 'text', text: '屏幕 s1 · 应用 · 竖屏 · 键盘收起 · 共 0 项' }];
  const result = compactContent(content, state, { isError: true });
  assert.deepEqual(result.content, content);
  assert.equal(result.changed, false);
});

test('decorateError fails open on a circular error object', async () => {
  const { decorateError } = await import('../lib/index.js');
  const error = {};
  error.self = error;
  const text = decorateError('Error: [object Object]', { error }, createState());
  assert.match(text, /手机操作失败/);
});
