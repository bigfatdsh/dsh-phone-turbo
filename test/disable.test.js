import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('DSH_PHONE_TURBO=0 is a clean rollback: no hooks, no tools', () => {
  const script = `
    import { apply } from ${JSON.stringify(root + 'lib/index.js')};
    const events = [];
    const tools = [];
    const ctx = {
      logger: { info() {}, warn() {} },
      on(name) { events.push(name); },
      tools: { register(tool) { tools.push(tool.name); }, get() { return undefined; } },
      agents: { list: () => [] },
    };
    apply(ctx);
    console.log(JSON.stringify({ events, tools }));
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, DSH_PHONE_TURBO: '0' },
  }).trim();
  const result = JSON.parse(output);
  assert.deepEqual(result.events, []);
  assert.deepEqual(result.tools, []);
});
