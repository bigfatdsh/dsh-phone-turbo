#!/usr/bin/env node
/**
 * Replay one real phone session through the same pure functions the plugin
 * runs in the host. This is a regression benchmark, not a mock: the text and
 * the stale calls are copied verbatim from a recorded dsh-go session.
 *
 * Run: node bench/replay.mjs [--json]
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compactScreenText, imageIdsOf, parseScreen, textOf } from '../lib/text.js';
import { createState, rememberScreen } from '../lib/state.js';
import { healArguments } from '../lib/index.js';

const EVENTS = JSON.parse(
  readFileSync(fileURLToPath(new URL('./session.json', import.meta.url)), 'utf8'),
);
const IMAGE_TOKENS = 1400; // conservative: a 1300x867 JPEG on the vision path

function safeJson(value) {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const state = createState();
const TTL_MS = 3000;
const SCREEN_LATENCY_MS = 800;
const report = {
  events: EVENTS.length,
  phoneEvents: 0,
  screens: 0,
  charsBefore: 0,
  charsAfter: 0,
  images: 0,
  imageDupes: 0,
  staleErrors: 0,
  healable: 0,
  screenCalls: 0,
  reusableScreens: 0,
  screenLatencySavedMs: 0,
  healedCalls: [],
  ambiguous: [],
};

for (const event of EVENTS) {
  if (!String(event.tool).startsWith('mcp__phone__')) continue;
  report.phoneEvents += 1;

  const before = parseScreen(event.text);
  if (before !== null && before.elements.size > 0) {
    report.screens += 1;
    rememberScreen(state, before);
  }

  if (event.tool === 'mcp__phone__screen') {
    report.screenCalls += 1;
    const previous = state.lastObservation;
    if (previous !== null && previous.seq === state.actionSeq && Number(event.time) - previous.at <= TTL_MS) {
      report.reusableScreens += 1;
      report.screenLatencySavedMs += SCREEN_LATENCY_MS;
    }
  }

  if (event.error && /已经过期|元素变了/.test(event.text)) {
    report.staleErrors += 1;
    // The historical call failed; ask the healer whether it could have sent
    // the same intent to the newest observation instead.
    const args = safeJson(event.args);
    if (args !== null && typeof args === 'object') {
      const healed = healArguments(args, state);
      if (healed !== null) {
        report.healable += 1;
        report.healedCalls.push(`${event.tool} ${healed.from} -> ${healed.to} (${healed.label})`);
      } else if (report.ambiguous.length < 5) {
        report.ambiguous.push(`${event.tool} ${JSON.stringify(args)}`);
      }
    }
  }

  if (!event.error && event.text !== '') {
    const parsed = parseScreen(event.text);
    if (parsed !== null && parsed.elements.size > 0) {
      state.lastObservation = {
        at: Number(event.time),
        seq: state.actionSeq,
      };
    }
    const compacted = compactScreenText(event.text, { hasImage: event.images.length > 0 });
    report.charsBefore += event.text.length;
    report.charsAfter += compacted.text.length;
  }

  if (['mcp__phone__tap', 'mcp__phone__scroll', 'mcp__phone__type', 'mcp__phone__key'].includes(event.tool) && !event.error) {
    state.actionSeq += 1;
  }

  if (event.images.length > 0) {
    const ids = imageIdsOf(event.images.map((id) => ({ type: 'image', attachment: { attachmentId: id } })));
    for (const id of ids) {
      report.images += 1;
      if (id === state.lastImageId) report.imageDupes += 1;
      state.lastImageId = id;
    }
  }
}

const charsSaved = report.charsBefore - report.charsAfter;
const charPct = report.charsBefore === 0 ? 0 : (charsSaved / report.charsBefore) * 100;
const tokenSaved = Math.round(charsSaved / 4 + report.imageDupes * IMAGE_TOKENS);
const healRate = report.staleErrors === 0 ? 100 : (report.healable / report.staleErrors) * 100;

const summary = {
  ...report,
  charsSaved,
  charPct: Number(charPct.toFixed(1)),
  tokenSaved,
  healRate: Number(healRate.toFixed(1)),
};

if (process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
} else {
  console.log(`events          ${report.phoneEvents} phone / ${report.events} total`);
  console.log(`screens         ${report.screens}`);
  console.log(`text            ${report.charsBefore} -> ${report.charsAfter} chars (${charPct.toFixed(1)}% saved)`);
  console.log(`images          ${report.images} (${report.imageDupes} consecutive duplicates)`);
  console.log(`stale errors    ${report.staleErrors}, healable ${report.healable} (${healRate.toFixed(0)}%)`);
  console.log(`screen calls    ${report.screenCalls}, reusable ${report.reusableScreens} (${(report.screenCalls ? report.reusableScreens / report.screenCalls * 100 : 0).toFixed(0)}%)`);
  console.log(`latency         ~${report.screenLatencySavedMs}ms saved by reuse`);
  for (const line of report.healedCalls) console.log(`  heal          ${line}`);
  console.log(`est. tokens     -${tokenSaved}`);
}
