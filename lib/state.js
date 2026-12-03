/**
 * Per-agent observation state. The phone bridge numbers screens monotonically
 * (`s31`, `s39`, …) and element ids are only valid for one observation. The
 * host keeps the last few observations so an action that names an older screen
 * can be re-pointed at the same element in the newest one before it is sent.
 */

const MAX_SCREENS = 24;

/**
 * @typedef {import('./text.js').parseScreen extends (text: string) => infer R ? NonNullable<R> : never} Screen
 */

/** @returns {{latest: Screen|null, screens: Map<string, Screen>, lastImageId: string, counters: object}} */
export function createState() {
  return {
    latest: null,
    lastApp: '',
    screens: new Map(),
    lastImageId: '',
    /** Last successful observation that a repeated `screen` call may reuse. */
    lastObservation: null,
    /** Monotonic action counter; a new action invalidates cross-action reuse. */
    actionSeq: 0,
    counters: {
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
    },
  };
}

/**
 * Keep a bounded screen history; the newest observation also becomes
 * `latest`.
 *
 * @param {ReturnType<typeof createState>} state
 * @param {Screen} screen
 */
export function rememberScreen(state, screen) {
  state.latest = screen;
  if (screen.app !== '') state.lastApp = screen.app;
  state.counters.observations += 1;
  state.screens.delete(screen.screenId);
  state.screens.set(screen.screenId, screen);
  while (state.screens.size > MAX_SCREENS) {
    const oldest = state.screens.keys().next().value;
    state.screens.delete(oldest);
  }
}

/**
 * A stable key for the agent that owns a tool call. Agent objects survive
 * turns; the id is enough and avoids retaining the object.
 *
 * @param {{id?: string}|undefined} agent
 * @returns {string}
 */
export function agentKey(agent) {
  const id = agent?.id;
  return typeof id === 'string' && id !== '' ? id : 'root';
}
