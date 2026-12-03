/**
 * `phone_plan`: run a short, deterministic sequence of phone steps inside one
 * tool call. This is the only feature that attacks the dominant cost of
 * screen control — one model round trip per action — without changing the
 * app's tool set.
 *
 * Steps call the same MCP tools through their registered definitions, so the
 * app still sees ordinary `tools/call` messages and its own safety prompts.
 * Intermediate observations never reach the model; only a compact log and the
 * final screen do.
 */

import { compactScreenText, parseScreen, resolveElement, textOf } from './text.js';

const MAX_STEPS = 8;
const MAX_WAIT_MS = 15000;
const MAX_SCROLLS = 6;

/**
 * @param {object} ctx - plugin context with `tools`.
 * @param {ReturnType<import('./state.js').createState>} state
 * @param {object} exec - outer tool execution (agent, signal, callId, toolSet).
 * @param {{steps: Array<Record<string, unknown>>}} args
 * @returns {Promise<{ok: boolean, log: string[], screen: string, error?: string}>}
 */
export async function runPlan(ctx, state, exec, args) {
  const steps = Array.isArray(args?.steps) ? args.steps.slice(0, MAX_STEPS) : [];
  if (steps.length === 0) throw new Error('phone_plan: steps must contain at least one step');
  const log = [];
  let sequence = 0;

  const call = async (tool, parameters) => {
    const name = `mcp__phone__${tool}`;
    const definition = typeof ctx.tools?.get === 'function' ? ctx.tools.get(name, exec.agent, exec.toolSet) : undefined;
    if (definition === undefined || typeof definition.execute !== 'function') {
      throw new Error(`phone_plan: ${name} is not available`);
    }
    const fakeExec = {
      name,
      arguments: parameters,
      agent: exec.agent,
      signal: exec.signal,
      callId: `${exec.callId ?? 'phone-plan'}:${++sequence}`,
      toolSet: exec.toolSet,
      parent: exec.parent,
      ...(exec.phoneCaller !== undefined ? { phoneCaller: exec.phoneCaller } : {}),
      ...(exec.rootCallId !== undefined ? { rootCallId: exec.rootCallId } : {}),
      deferContext() {},
      concludeTurn() {},
    };
    const value = await definition.execute(parameters, fakeExec);
    const rendered = typeof definition.output?.render === 'function'
      ? definition.output.render(parameters, value)
      : [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
    const content = Array.isArray(rendered) ? rendered : [];
    const text = textOf(content);
    observe(state, text);
    return { text, content };
  };

  const ensureScreen = async () => {
    if (state.latest !== null) return state.latest;
    await call('screen', { image: false });
    return state.latest;
  };

  for (const [index, step] of steps.entries()) {
    const op = String(step?.op ?? '');
    const label = `step ${index + 1} ${op}`;
    try {
      if (op === 'apps') {
        const result = await call('apps', {});
        log.push(`ok apps (${result.text.length} chars)`);
        continue;
      }
      if (op === 'open') {
        const app = String(step.app ?? '').trim();
        if (app === '') throw new Error('open needs `app`');
        const result = await call('open', { app });
        log.push(`ok open ${app}`);
        if (!hasScreen(result.text)) await call('screen', { image: false });
        continue;
      }
      if (op === 'screen') {
        const result = await call('screen', { image: false });
        log.push(`ok screen ${state.latest?.screenId ?? ''}`.trim());
        if (result.text === '') throw new Error('screen returned no text');
        continue;
      }
      if (op === 'key') {
        const key = String(step.key ?? '');
        if (key === '') throw new Error('key needs `key`');
        await call('key', { key, ...(typeof step.screen === 'string' ? { screen: step.screen } : {}) });
        log.push(`ok key ${key}`);
        continue;
      }
      if (op === 'type') {
        const text = String(step.text ?? '');
        if (text === '') throw new Error('type needs `text`');
        await call('type', { text, ...(step.submit === true ? { submit: true } : {}) });
        log.push(`ok type ${text.length} chars${step.submit === true ? ' + submit' : ''}`);
        continue;
      }
      if (op === 'tap') {
        const screen = await ensureScreen();
        let id = Number(step.id);
        if (!Number.isSafeInteger(id) && typeof step.on === 'string' && step.on !== '') {
          const found = resolveElement(screen, { label: step.on });
          if (found === null) throw new Error(`tap target not found: ${step.on}`);
          id = found.id;
        }
        if (!Number.isSafeInteger(id)) throw new Error('tap needs `on` text or `id`');
        await call('tap', { id, screen: screen.screenId });
        log.push(`ok tap ${step.on ?? `#${id}`}`);
        continue;
      }
      if (op === 'scroll') {
        const direction = ['up', 'down', 'left', 'right'].includes(String(step.direction)) ? String(step.direction) : 'down';
        const until = typeof step.until === 'string' ? step.until : '';
        let found = until === '';
        let moves = 0;
        for (let i = 0; i < (until === '' ? 1 : MAX_SCROLLS); i += 1) {
          const screen = await ensureScreen();
          const parameters = { direction, screen: screen.screenId };
          if (Number.isSafeInteger(Number(step.id))) parameters.id = Number(step.id);
          const result = await call('scroll', parameters);
          moves += 1;
          if (until !== '' && result.text.includes(until)) {
            found = true;
            break;
          }
          if (until === '') break;
        }
        if (!found) throw new Error(`scroll did not find: ${until}`);
        log.push(`ok scroll ${direction}${moves > 1 ? ` x${moves}` : ''}${until ? ` -> ${until}` : ''}`);
        continue;
      }
      if (op === 'wait') {
        const until = String(step.until ?? '');
        if (until === '') throw new Error('wait needs `until`');
        const timeout = Math.min(MAX_WAIT_MS, Math.max(500, Number(step.timeout_ms) || 5000));
        const started = Date.now();
        let seen = false;
        while (Date.now() - started <= timeout) {
          const result = await call('screen', { image: false });
          if (result.text.includes(until)) {
            seen = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        if (!seen) throw new Error(`wait timed out: ${until}`);
        log.push(`ok wait ${until}`);
        continue;
      }
      throw new Error(`unknown op: ${op}`);
    } catch (error) {
      const message = String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 300);
      if (step?.optional === true) {
        log.push(`skip ${label}: ${message}`);
        continue;
      }
      log.push(`fail ${label}: ${message}`);
      return { ok: false, log, screen: finalScreen(state), error: message };
    }
  }
  return { ok: true, log, screen: finalScreen(state) };
}

/** @param {string} text */
function hasScreen(text) {
  return parseScreen(text)?.elements?.size > 0;
}

/**
 * Update the shared observation state from a text-only result.
 *
 * @param {ReturnType<import('./state.js').createState>} state
 * @param {string} text
 */
function observe(state, text) {
  const parsed = parseScreen(text);
  if (parsed !== null && parsed.elements.size > 0) {
    state.latest = parsed;
    if (parsed.app !== '') state.lastApp = parsed.app;
    state.screens.set(parsed.screenId, parsed);
    while (state.screens.size > 24) {
      const oldest = state.screens.keys().next().value;
      state.screens.delete(oldest);
    }
  }
}

/**
 * Final screen text, compacted. The plan returns text only: if the model needs
 * the picture, one explicit `screen({image:true})` later is cheaper than
 * carrying every intermediate screenshot.
 *
 * @param {ReturnType<import('./state.js').createState>} state
 * @returns {string}
 */
function finalScreen(state) {
  if (state.latest === null) return '';
  const header = state.latest.header;
  const lines = [header];
  const elements = [...state.latest.elements.values()]
    .sort((a, b) => a.id - b.id)
    .map((element) => `[${element.id}] ${element.raw}`);
  const text = `${lines.join('\n')}\n${elements.join('\n')}`;
  return compactScreenText(text, { hasImage: false, stripTextRole: true }).text;
}
