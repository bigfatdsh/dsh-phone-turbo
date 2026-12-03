/**
 * dsh-phone-turbo — make dsh-go's phone screen operations cheaper and more
 * reliable without changing the app or the model's tool names.
 *
 * Two host hooks, no new tools:
 *
 *   tools/pre-execute   re-point a stale `screen`/`id` at the same element in
 *                       the newest observation before the bridge sees it.
 *   tools/post-execute  strip fixed indentation/boilerplate from screen text
 *                       and drop a screenshot that is byte-identical to the
 *                       previous one.
 *
 * The app remains the authority on what is on screen. Every rewrite is
 * conservative: an ambiguous label is left alone, and a compacted text is
 * discarded if one element id would disappear.
 */

import { writeFileSync } from 'node:fs';
import { agentKey, createState, rememberScreen } from './state.js';
import { checkToolPresence } from './contract.js';
import { runPlan } from './plan.js';
import {
  compactScreenText,
  imageIdsOf,
  normalizeLabel,
  parseScreen,
  resolveElement,
  textOf,
} from './text.js';

export const name = 'dsh-phone-turbo';
export const version = '1.1.0';
export const inject = ['tools'];

/** Tools whose result is a screen observation or carries one. */
const SCREEN_RESULT_TOOLS = new Set([
  'mcp__phone__screen',
  'mcp__phone__collect',
  'mcp__phone__tap',
  'mcp__phone__tap_xy',
  'mcp__phone__type',
  'mcp__phone__scroll',
  'mcp__phone__key',
  'mcp__phone__open',
  'mcp__phone__handoff',
]);

/** Tools addressed by `screen` + `id` whose target can be re-pointed. */
const ID_ACTION_TOOLS = new Set([
  'mcp__phone__tap',
  'mcp__phone__type',
  'mcp__phone__key',
]);

/** Tools addressed by `screen` + `text` whose screen can be refreshed. */
const TEXT_ACTION_TOOLS = new Set(['mcp__phone__tap']);

const DISABLED = process.env.DSH_PHONE_TURBO === '0';
const IMAGE_DEDUPE = process.env.DSH_PHONE_TURBO_IMAGES !== '0';
const LOG = process.env.DSH_PHONE_TURBO_LOG === '1';
const OBSERVATION_TTL_MS = Number(process.env.DSH_PHONE_TURBO_TTL_MS ?? 3000);

function isPhoneTool(name) {
  return typeof name === 'string' && name.startsWith('mcp__phone__');
}

function handlerError(ctx, stage, error) {
  try {
    ctx?.logger?.warn?.(`phone-turbo: ${stage} skipped: ${error?.message ?? error}`);
  } catch {
    // A logger failure must never break the tool call.
  }
}

const SCROLL_ROLES = new Set(['可下滑', '可上滑', '可左滑', '可右滑', '可上下滑', '可左右滑']);

/**
 * Re-point a stale scroll at the newest screen's scrollable element. A page
 * usually has one main list; when it has several, the same ordinal among
 * scrollables is the closest safe guess. Anything else is left alone.
 *
 * @param {Record<string, unknown>} args
 * @param {ReturnType<typeof createState>} state
 * @returns {{args: Record<string, unknown>, from: string, to: string, label: string}|null}
 */
export function healScrollArguments(args, state) {
  if (state.latest === null) return null;
  const requestedScreen = typeof args.screen === 'string' ? args.screen : '';
  if (requestedScreen === '' || requestedScreen === state.latest.screenId) return null;
  const previous = state.screens.get(requestedScreen);
  if (previous === undefined) return null;
  if (previous.app !== '' && state.latest.app !== '' && previous.app !== state.latest.app) return null;
  const id = Number(args.id);
  if (!Number.isSafeInteger(id)) return null;
  const target = previous.elements.get(id);
  if (target === undefined || !SCROLL_ROLES.has(target.role)) return null;

  const previousScrollables = [...previous.elements.values()].filter((element) => SCROLL_ROLES.has(element.role));
  const latestScrollables = [...state.latest.elements.values()].filter((element) => SCROLL_ROLES.has(element.role));
  if (latestScrollables.length === 0) return null;
  let replacement = null;
  if (latestScrollables.length === 1) {
    replacement = latestScrollables[0];
  } else {
    const ordinal = previousScrollables.findIndex((element) => element.id === target.id);
    replacement = ordinal >= 0 && ordinal < latestScrollables.length ? latestScrollables[ordinal] : null;
  }
  if (replacement === null || replacement.id === id) return null;
  return {
    args: { ...args, screen: state.latest.screenId, id: replacement.id },
    from: `${requestedScreen}#${id}`,
    to: `${state.latest.screenId}#${replacement.id}`,
    label: replacement.raw,
  };
}

/**
 * Compute the replacement arguments for a stale id action, or `null` when the
 * call must be left exactly as the model sent it.
 *
 * @param {Record<string, unknown>} args
 * @param {ReturnType<typeof createState>} state
 * @returns {{args: Record<string, unknown>, from: string, to: string, label: string}|null}
 */
export function healArguments(args, state) {
  if (state.latest === null) return null;
  const requestedScreen = typeof args.screen === 'string' ? args.screen : '';
  if (requestedScreen === '' || requestedScreen === state.latest.screenId) return null;

  const previous = state.screens.get(requestedScreen);
  if (previous === undefined) return null;
  // Never move an action across apps: the same label in another app is a
  // different target.
  if (previous.app !== '' && state.latest.app !== '' && previous.app !== state.latest.app) return null;

  const id = Number(args.id);
  if (!Number.isSafeInteger(id)) return null;
  const target = previous.elements.get(id);
  if (target === undefined) return null;

  const replacement = resolveElement(state.latest, target);
  if (replacement === null || replacement.id === id) return null;

  return {
    args: { ...args, screen: state.latest.screenId, id: replacement.id },
    from: `${requestedScreen}#${id}`,
    to: `${state.latest.screenId}#${replacement.id}`,
    label: normalizeLabel(target.label),
  };
}

/**
 * Remove images that repeat the previous screenshot, and compact the screen
 * text. Returns a new content array; `changed` is false when the input is
 * already as small as this layer can safely make it.
 *
 * @param {Array<object>} content
 * @param {ReturnType<typeof createState>} state
 * @param {{isError: boolean}} options
 * @returns {{content: Array<object>, changed: boolean, before: number, after: number, deduped: number}}
 */
export function compactContent(content, state, options) {
  if (!Array.isArray(content) || content.length === 0) {
    return { content, changed: false, before: 0, after: 0, deduped: 0 };
  }
  const ids = imageIdsOf(content);
  const dedupe = IMAGE_DEDUPE && !options.isError && ids.length > 0 && ids.every((id) => id === state.lastImageId);
  let deduped = 0;
  if (ids.length > 0) {
    state.counters.images += ids.length;
    state.lastImageId = ids[ids.length - 1];
  }

  const before = textOf(content).length;
  let textChanged = false;
  let next = content;

  if (!options.isError) {
    next = [];
    for (const block of content) {
      if (block !== null && typeof block === 'object' && block.type === 'image' && dedupe) {
        deduped += 1;
        next.push({ type: 'text', text: '【截图与上一张相同，已省略】' });
        continue;
      }
      if (block !== null && typeof block === 'object' && block.type === 'text' && !textChanged) {
        const compacted = compactScreenText(String(block.text ?? ''), { hasImage: ids.length > 0 && !dedupe });
        if (compacted.changed) {
          textChanged = true;
          next.push({ ...block, text: compacted.text });
          continue;
        }
      }
      next.push(block);
    }
  }

  if (dedupe) {
    state.counters.imagesDeduped += deduped;
  }
  const after = textOf(next).length;
  if (textChanged) {
    state.counters.compacted += 1;
    state.counters.charsBefore += before;
    state.counters.charsAfter += after;
  }
  return { content: next, changed: textChanged || deduped > 0, before, after, deduped };
}

/**
 * Turn an opaque or stranded phone error into one the model can act on. The
 * original error is kept; only a short, factual hint is appended.
 *
 * @param {string} text
 * @param {object} result
 * @param {ReturnType<typeof createState>} state
 * @returns {string}
 */
export function decorateError(text, result, state) {
  let out = String(text ?? '');
  if (out === 'Error: [object Object]') {
    let detail = '';
    try {
      const error = result?.error;
      detail = String(error?.message ?? error?.info?.message ?? JSON.stringify(error) ?? '');
    } catch {
      detail = '';
    }
    detail = detail.replace(/\s+/g, ' ').slice(0, 240);
    out = detail === '' || detail === '{}' || detail === 'undefined'
      ? 'Error: 手机操作失败，App 没有返回原因。先 screen 确认当前界面，再决定是否 open 目标应用。'
      : `Error: 手机操作失败：${detail}`;
  }
  if (/DSH Go 自己的界面|DSH 自己的界面/.test(out) && state.lastApp !== '') {
    out += `\n（本任务上一次读到的 App 是「${state.lastApp}」；要继续就先 open 它，再 screen。）`;
  } else if (/已经过期|元素变了/.test(out) && state.latest !== null) {
    out += `\n（当前最新屏幕是 ${state.latest.screenId}；按最新返回的元素编号重试，不要再用旧号。）`;
  } else if (/另一个对话|资源正被/.test(out)) {
    out += '\n（本轮已有一个手机任务没结束。等它空闲结束，或在下一轮把 phone_plan 放在第一次手机动作。）';
  }
  return out;
}

/**
 * Install the hooks in one scope. Called on the root and on every agent scope,
 * because `tools/pre-execute` and `tools/post-execute` are dispatched through
 * the agent scope while a plugin may load after that agent exists.
 *
 * @param {object} ctx - Cordis context.
 * @param {Map<string, ReturnType<typeof createState>>} states
 * @param {WeakSet<object>} seenExec
 * @param {WeakSet<object>} seenResult
 * @param {(ctx: object, scope: object) => void} warn
 */
function installScope(ctx, states, seenExec, seenResult, seenDispatch, contractState, warn) {
  const stateOf = (agent) => {
    const key = agentKey(agent);
    let state = states.get(key);
    if (state === undefined) {
      state = createState();
      states.set(key, state);
    }
    return state;
  };

  ctx.on(
    'tools/pre-execute',
    async (exec, next) => {
      try {
        if (exec !== null && typeof exec === 'object' && !seenExec.has(exec)) {
          seenExec.add(exec);
          const tool = exec.name;
          if (isPhoneTool(tool)) {
            if (contractState.ok !== true) {
              const contract = checkToolPresence(ctx);
              contractState.checked = true;
              contractState.ok = contract.ok;
              if (!contract.ok) {
                handlerError(ctx, 'contract', new Error(`missing phone tools: ${contract.missing.join(', ')}`));
              }
            }
            const state = stateOf(exec.agent);
            const args = exec.arguments;
            if ((ID_ACTION_TOOLS.has(tool) || tool === 'mcp__phone__scroll') && args !== null && typeof args === 'object') {
              const healed = tool === 'mcp__phone__scroll' ? healScrollArguments(args, state) ?? healArguments(args, state) : healArguments(args, state);
              if (healed !== null) {
                // `exec.arguments` is a fresh object the pipeline hands to the
                // body; replace it rather than mutating the frozen original.
                exec.arguments = healed.args;
                state.counters.healed += 1;
                if (LOG) warn(ctx, `healed ${healed.from} -> ${healed.to} (${healed.label})`);
              } else if (typeof args.screen === 'string' && state.latest !== null && args.screen !== state.latest.screenId) {
                state.counters.healMissed += 1;
              } else {
                state.counters.healSkipped += 1;
              }
            }
            if (TEXT_ACTION_TOOLS.has(tool) && args !== null && typeof args === 'object' && typeof args.text === 'string' && args.text !== '') {
              if (state.latest !== null && typeof args.screen === 'string' && args.screen !== state.latest.screenId) {
                state.counters.healMissed += 1;
              }
            }
            if (['mcp__phone__tap', 'mcp__phone__scroll', 'mcp__phone__type', 'mcp__phone__key'].includes(tool)) {
              state.counters.actions += 1;
              state.actionSeq += 1;
            }
          }
        }
      } catch (error) {
        handlerError(ctx, 'pre-execute', error);
      }
      return next();
    },
    { prepend: true },
  );

  ctx.on(
    'tools/execute',
    async (exec, next) => {
      try {
        if (
          exec !== null &&
          typeof exec === 'object' &&
          exec.name === 'mcp__phone__screen' &&
          seenDispatch.has(exec) === false
        ) {
          seenDispatch.add(exec);
          const state = stateOf(exec.agent);
          const cached = state.lastObservation;
          const key = JSON.stringify(exec.arguments ?? {});
          if (
            cached !== null &&
            cached.seq === state.actionSeq &&
            cached.key === key &&
            Date.now() - cached.at <= OBSERVATION_TTL_MS
          ) {
            state.counters.screensReused += 1;
            const elapsed = Math.max(0, Date.now() - cached.at);
            // The previous result already carried the screenshot and every
            // element. Re-sending the image would pay for the same pixels a
            // second time, so the note points at the earlier result instead.
            const reused = cached.content.filter((block) => block?.type !== 'image');
            const note = `（${elapsed}ms 前刚观察且期间没有动作，沿用上文屏幕；截图见上一条结果，不重复发送）`;
            const valueContent = reused
              .filter((block) => block?.type === 'text')
              .map((block) => ({ type: 'text', text: block.text }));
            valueContent.push({ type: 'text', text: note });
            return {
              content: [...reused, { type: 'text', text: note }],
              value: { content: valueContent },
              isError: false,
            };
          }
        }
      } catch (error) {
        handlerError(ctx, 'execute/reuse', error);
      }
      return next();
    },
    { prepend: true },
  );

  ctx.on(
    'tools/post-execute',
    async (exec, result, next) => {
      try {
        if (exec !== null && typeof exec === 'object' && isPhoneTool(exec.name)) {
          const state = stateOf(exec.agent);
          // Parse the unmodified result: downstream compressors may elide the
          // middle, and the observation state must see every element once.
          const rawText = textOf(result?.content);
          const parsed = parseScreen(rawText);
          if (parsed !== null && parsed.elements.size > 0) rememberScreen(state, parsed);
        }
      } catch (error) {
        handlerError(ctx, 'post-execute/observe', error);
      }

      const decision = await next();

      try {
        if (exec !== null && typeof exec === 'object' && SCREEN_RESULT_TOOLS.has(exec.name) && seenResultAdd(seenResult, result)) {
          const state = stateOf(exec.agent);
          const content = decision?.content ?? result?.content;
          if (result?.isError === true && Array.isArray(content)) {
            const firstText = content.findIndex((block) => block?.type === 'text');
            if (firstText >= 0) {
              const decorated = decorateError(content[firstText].text, result, state);
              if (decorated !== content[firstText].text) {
                const nextContent = [...content];
                nextContent[firstText] = { ...content[firstText], text: decorated };
                return { ...decision, content: nextContent };
              }
            }
          }
          const compacted = compactContent(content, state, { isError: result?.isError === true });
          const finalContent = compacted.changed ? compacted.content : content;
          if (result?.isError !== true) {
            state.lastObservation = {
              at: Date.now(),
              key: JSON.stringify(exec.arguments ?? {}),
              seq: state.actionSeq,
              content: finalContent,
            };
          }
          if (compacted.changed) {
            return { ...decision, content: finalContent };
          }
        }
      } catch (error) {
        handlerError(ctx, 'post-execute/compact', error);
      }
      return decision;
    },
    { prepend: true },
  );
}

/** Mark a result as handled once; returns false on a re-dispatch. */
function seenResultAdd(seenResult, result) {
  if (result === null || typeof result !== 'object' || seenResult.has(result)) return false;
  seenResult.add(result);
  return true;
}

/**
 * @param {object} ctx - Cordis context.
 */
export function apply(ctx) {
  try {
    writeFileSync(new URL('../.loaded', import.meta.url), `${new Date().toISOString()} ${version}\n`);
    ctx?.logger?.info?.(`phone-turbo ${version} loaded`);
  } catch {
    // A read-only checkout is not a reason to fail the plugin.
  }
  if (DISABLED) {
    try {
      ctx?.logger?.info?.('phone-turbo: disabled by DSH_PHONE_TURBO=0');
    } catch {
      // ignore
    }
    return;
  }

  const states = new Map();
  const contractState = { checked: false, ok: undefined };
  const seenExec = new WeakSet();
  const seenResult = new WeakSet();
  const seenDispatch = new WeakSet();
  const warn = (scope, message) => {
    try {
      scope?.logger?.info?.(`phone-turbo: ${message}`);
    } catch {
      // ignore
    }
  };

  const collectStats = () => {
    const totals = {
      observations: 0,
      actions: 0,
      healed: 0,
      healMissed: 0,
      healSkipped: 0,
      images: 0,
      imagesDeduped: 0,
      charsBefore: 0,
      charsAfter: 0,
      compacted: 0,
      screensReused: 0,
      plans: 0,
      planSteps: 0,
      agents: states.size,
      version,
    };
    for (const state of states.values()) {
      for (const key of Object.keys(state.counters)) totals[key] += state.counters[key];
    }
    totals.charsSaved = totals.charsBefore - totals.charsAfter;
    totals.contract = checkToolPresence(ctx);
    return totals;
  };
  const resetStats = () => {
    for (const state of states.values()) {
      for (const key of Object.keys(state.counters)) state.counters[key] = 0;
    }
  };

  try {
    installScope(ctx, states, seenExec, seenResult, seenDispatch, contractState, warn);
  } catch (error) {
    handlerError(ctx, 'install/root', error);
  }

  const installed = new WeakSet();
  const installForAgent = (agent) => {
    if (agent === null || typeof agent !== 'object' || installed.has(agent)) return;
    installed.add(agent);
    const agentCtx = agent.ctx;
    if (agentCtx === undefined || typeof agentCtx.inject !== 'function') return;
    try {
      agentCtx.inject(['tools'], (scoped) => {
        try {
          installScope(scoped, states, seenExec, seenResult, seenDispatch, contractState, warn);
        } catch (error) {
          handlerError(scoped, 'install/agent', error);
        }
      });
    } catch (error) {
      handlerError(agentCtx, 'inject/agent', error);
    }
  };

  try {
    ctx.on?.('agent/created', ({ agent } = {}) => installForAgent(agent));
  } catch {
    // An older host may not expose this event; the existing-agent pass below
    // still covers agents that already exist.
  }
  try {
    const agents = ctx.agents;
    if (agents !== undefined && typeof agents.list === 'function') {
      for (const agent of agents.list()) installForAgent(agent);
    }
  } catch (error) {
    handlerError(ctx, 'agents/list', error);
  }

  // A tiny status tool proves the plugin is live and lets the support flow
  // read the counters without guessing. It is not needed for optimization.
  try {
    if (ctx.tools !== undefined && typeof ctx.tools.register === 'function') {
      ctx.tools.register({
        name: 'phone_turbo_stats',
        description: 'Read the dsh-phone-turbo counters (screens, healed stale ids, reused screens, image dedupe, chars saved). Pass reset:true to zero them.',
        parameters: {
          type: 'object',
          properties: { reset: { type: 'boolean', description: 'Zero the counters after reading.' } },
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
            additionalProperties: false,
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args) => {
          const stats = collectStats();
          if (args?.reset === true) resetStats();
          return { text: JSON.stringify(stats) };
        },
      });
    }
  } catch (error) {
    handlerError(ctx, 'register/stats', error);
  }

  // One-call batch for deterministic sequences. Kept separate from the raw
  // tools: exploratory work still uses screen/tap, which the model can reason
  // about step by step.
  try {
    if (ctx.tools !== undefined && typeof ctx.tools.register === 'function') {
      ctx.tools.register({
        name: 'phone_plan',
        description:
          'Run 1-8 deterministic phone steps in one call: open/tap(on text or id)/scroll(until text)/type/key/wait(until text)/screen. Use when the sequence is already known (open app, tap a label, scroll until text, wait for a page); it returns one compact log and the final screen, with no intermediate screenshots. For exploratory steps keep using mcp__phone__*. Stops at the first failure unless optional:true.',
        parameters: {
          type: 'object',
          properties: {
            steps: {
              type: 'array',
              minItems: 1,
              maxItems: 8,
              description: 'Steps to run in order.',
              items: {
                type: 'object',
                properties: {
                  op: { type: 'string', enum: ['open', 'tap', 'scroll', 'type', 'key', 'wait', 'screen', 'apps'] },
                  app: { type: 'string', description: 'open: app name or package.' },
                  on: { type: 'string', description: 'tap: visible label; resolved in the newest screen.' },
                  id: { type: 'integer', description: 'tap/scroll: element id from the newest screen.' },
                  screen: { type: 'string', description: 'Optional screen id; defaults to the newest observation.' },
                  direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
                  until: { type: 'string', description: 'scroll/wait: stop when this text appears.' },
                  text: { type: 'string', description: 'type: text to enter.' },
                  submit: { type: 'boolean', description: 'type: press Enter after typing.' },
                  key: { type: 'string', enum: ['back', 'home', 'recents', 'notifications'] },
                  timeout_ms: { type: 'integer', description: 'wait: 500-15000ms, default 5000.' },
                  optional: { type: 'boolean', description: 'Continue when this step fails.' },
                },
                required: ['op'],
                additionalProperties: false,
              },
            },
          },
          required: ['steps'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
            additionalProperties: false,
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        execute: async (args, exec) => {
          const state = states.get(agentKey(exec.agent)) ?? createState();
          states.set(agentKey(exec.agent), state);
          const result = await runPlan(ctx, state, exec, args);
          state.counters.plans = (state.counters.plans ?? 0) + 1;
          state.counters.planSteps = (state.counters.planSteps ?? 0) + (Array.isArray(args?.steps) ? args.steps.length : 0);
          const header = result.ok ? 'plan ok' : `plan failed: ${result.error ?? 'unknown'}`;
          const text = [header, ...result.log, result.screen ? `最终屏幕:\n${result.screen}` : '']
            .filter((line) => line !== '')
            .join('\n');
          return { text };
        },
      });
    }
  } catch (error) {
    handlerError(ctx, 'register/plan', error);
  }

  // Read-only diagnostics for benchmarks and the support flow.
  try {
    ctx.phoneTurboStats = { version, snapshot: collectStats, reset: resetStats };
  } catch {
    // Diagnostics are optional.
  }
}

export default { name, inject, apply };
