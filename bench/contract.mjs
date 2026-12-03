#!/usr/bin/env node
/**
 * Two-end contract check: the live app MCP catalog vs the plugin's snapshot.
 *
 *   node bench/contract.mjs            # fail on any name/schema/description drift
 *   node bench/contract.mjs --update   # accept the current app as the new contract
 *   node bench/contract.mjs --json
 *
 * The snapshot is intentionally small: name + 64-bit fingerprint of the
 * description and input schema. A description edit is a contract change, so
 * an app update that only rewords a tool still stops the check until someone
 * reviews it. That is the "do not go silently dead" guarantee.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fetchTools } from './fetch-tools.mjs';
import { CONTRACT_VERSION, toolFingerprint } from '../lib/contract.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const snapshotPath = `${root}contract/phone-tools.json`;
const update = process.argv.includes('--update');
const asJson = process.argv.includes('--json');

const live = await fetchTools();
const tools = Array.isArray(live?.tools) ? live.tools : [];
const current = {
  schemaVersion: CONTRACT_VERSION,
  capturedAt: new Date().toISOString(),
  tools: Object.fromEntries(
    tools
      .map((tool) => [String(tool.name), { fingerprint: toolFingerprint(tool) }])
      .sort(([a], [b]) => a.localeCompare(b)),
  ),
};

if (update) {
  mkdirSync(`${root}contract`, { recursive: true });
  writeFileSync(snapshotPath, JSON.stringify(current, null, 2) + '\n');
  console.log(`contract updated: ${Object.keys(current.tools).length} tools`);
  process.exit(0);
}

if (!existsSync(snapshotPath)) {
  console.error('no contract snapshot; run with --update first');
  process.exit(2);
}

const expected = JSON.parse(readFileSync(snapshotPath, 'utf8'));
const expectedNames = Object.keys(expected.tools ?? {});
const currentNames = Object.keys(current.tools);
const added = currentNames.filter((name) => !expected.tools[name]);
const removed = expectedNames.filter((name) => !current.tools[name]);
const changed = currentNames.filter((name) => expected.tools[name] && expected.tools[name].fingerprint !== current.tools[name].fingerprint);

const report = { ok: added.length === 0 && removed.length === 0 && changed.length === 0, added, removed, changed, count: currentNames.length };
if (asJson) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else {
  console.log(`contract: ${report.count} tools, ${report.ok ? 'in sync' : 'DRIFT'}`);
  for (const name of added) console.log(`  + ${name}`);
  for (const name of removed) console.log(`  - ${name}`);
  for (const name of changed) console.log(`  ~ ${name}`);
}
process.exit(report.ok ? 0 : 1);
