import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createState } from '../lib/state.js';
import { runPlan } from '../lib/plan.js';

const SCREEN_A = [
  '屏幕 s1 · 测试 · 竖屏 · 键盘收起 · 共 2 项',
  '中部',
  '  [1] 按钮 确定',
  '  [2] 按钮 取消',
].join('\n');

const SCREEN_B = [
  '屏幕 s2 · 测试 · 竖屏 · 键盘收起 · 共 1 项',
  '中部',
  '  [3] 按钮 完成',
].join('\n');

/** Tiny fake MCP registry: records calls and returns scripted text. */
function fakeCtx(responses) {
  const calls = [];
  return {
    calls,
    tools: {
      get(name) {
        const raw = name.replace('mcp__phone__', '');
        return {
          async execute(args) {
            calls.push([raw, args]);
            const text = responses[raw]?.(args) ?? `ok ${raw}`;
            return { content: [{ type: 'text', text }] };
          },
          output: {
            render(_args, value) {
              return value.content;
            },
          },
        };
      },
    },
  };
}

const exec = { agent: { id: 'a1' }, signal: undefined, callId: 'call-plan', toolSet: undefined };

test('runPlan opens, resolves a label, taps, and returns the final screen', async () => {
  const ctx = fakeCtx({
    open: () => `已尝试打开。\n\n${SCREEN_A}`,
    tap: () => `已提交点击「确定」。\n\n${SCREEN_B}`,
    screen: () => SCREEN_B,
  });
  const state = createState();
  const result = await runPlan(ctx, state, exec, {
    steps: [{ op: 'open', app: '测试' }, { op: 'tap', on: '确定' }, { op: 'screen' }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(ctx.calls.map(([name]) => name), ['open', 'tap', 'screen']);
  assert.deepEqual(ctx.calls[1][1], { id: 1, screen: 's1' });
  assert.match(result.screen, /屏幕 s2/);
  assert.match(result.log.join('\n'), /ok tap 确定/);
});

test('runPlan stops on failure unless the step is optional', async () => {
  const ctx = fakeCtx({
    tap: () => {
      throw new Error('not found');
    },
    screen: () => SCREEN_B,
  });
  const state = createState();
  const failed = await runPlan(ctx, state, exec, { steps: [{ op: 'tap', on: '缺失' }, { op: 'screen' }] });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /not found/);
  // The tap step observes once before resolving the label, then stops.
  assert.equal(ctx.calls.filter(([name]) => name === 'screen').length, 1);

  ctx.calls.length = 0;
  const skipped = await runPlan(ctx, state, exec, {
    steps: [{ op: 'tap', on: '缺失', optional: true }, { op: 'screen' }],
  });
  assert.equal(skipped.ok, true);
  assert.match(skipped.log.join('\n'), /skip step 1 tap/);
});

test('runPlan scrolls until the text appears', async () => {
  let step = 0;
  const ctx = fakeCtx({
    screen: () => (step === 0 ? SCREEN_A : SCREEN_B),
    scroll: () => {
      step += 1;
      return step >= 2 ? `滚到了\n\n${SCREEN_B}` : `还没到\n\n${SCREEN_A}`;
    },
  });
  const state = createState();
  const result = await runPlan(ctx, state, exec, {
    steps: [{ op: 'scroll', direction: 'down', until: '完成' }],
  });
  assert.equal(result.ok, true);
  assert.match(result.log.join('\n'), /scroll down x2/);
});

test('runPlan rejects an empty or oversized plan safely', async () => {
  const ctx = fakeCtx({});
  const state = createState();
  await assert.rejects(() => runPlan(ctx, state, exec, { steps: [] }), /at least one step/);
  const result = await runPlan(ctx, state, exec, {
    steps: Array.from({ length: 12 }, () => ({ op: 'screen' })),
  });
  // Only 8 steps run, so the cap is enforced rather than throwing.
  assert.equal(result.ok, true);
  assert.equal(ctx.calls.length, 8);
});
