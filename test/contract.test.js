import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkToolPresence, CONTRACT_VERSION, REQUIRED_TOOLS, toolFingerprint } from '../lib/contract.js';

const snapshot = JSON.parse(
  readFileSync(fileURLToPath(new URL('../contract/phone-tools.json', import.meta.url)), 'utf8'),
);

function registry(names) {
  return {
    tools: {
      get(name) {
        return names.includes(name) ? { name } : undefined;
      },
    },
  };
}

test('contract snapshot covers every tool the plugin assumes', () => {
  assert.equal(snapshot.schemaVersion, CONTRACT_VERSION);
  const names = Object.keys(snapshot.tools);
  const raw = REQUIRED_TOOLS.map((name) => name.replace('mcp__phone__', ''));
  for (const name of raw) assert.ok(names.includes(name), `snapshot is missing ${name}`);
});

test('checkToolPresence is green for the complete catalog', () => {
  const result = checkToolPresence(registry(REQUIRED_TOOLS));
  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, []);
});

test('checkToolPresence names every missing tool instead of failing silent', () => {
  const broken = checkToolPresence(registry(REQUIRED_TOOLS.filter((name) => name !== 'mcp__phone__screen')));
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.missing, ['mcp__phone__screen']);
});

test('a schema or description change changes the fingerprint', () => {
  const base = { name: 'screen', description: 'read', inputSchema: { type: 'object', properties: { image: { type: 'boolean' } } } };
  const same = { ...base, inputSchema: { type: 'object', properties: { image: { type: 'boolean' } } } };
  const changed = { ...base, inputSchema: { type: 'object', properties: { image: { type: 'boolean' }, detail: { type: 'boolean' } } } };
  assert.equal(toolFingerprint(base), toolFingerprint(same));
  assert.notEqual(toolFingerprint(base), toolFingerprint(changed));
  assert.notEqual(toolFingerprint(base), toolFingerprint({ ...base, description: 'read the screen' }));
});

test('the exported version matches package.json', async () => {
  const { version } = await import('../lib/index.js');
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  assert.equal(version, pkg.version);
});
