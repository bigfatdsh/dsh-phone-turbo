/**
 * The two ends of the optimization are the app's MCP tool catalog and this
 * host plugin. The app can rename a tool, change a parameter, or change the
 * result text without breaking the transport — the plugin would then quietly
 * stop healing or compacting. This module makes that visible:
 *
 * - `REQUIRED_TOOLS` is the exact set the optimization assumes.
 * - `checkToolPresence` asks the live registry, not a hard-coded boolean.
 * - `toolFingerprint` is used by `bench/contract.mjs` to fail a contract test
 *   when the app ships a different schema.
 *
 * A missing tool never disables the safe passes (compaction and image dedupe
 * are text/attachment based). It only disables the features that name it, and
 * the stats surface reports `contract.ok:false` with the missing names.
 */

export const CONTRACT_VERSION = 1;

export const REQUIRED_TOOLS = [
  'mcp__phone__apps',
  'mcp__phone__open',
  'mcp__phone__screen',
  'mcp__phone__collect',
  'mcp__phone__tap',
  'mcp__phone__type',
  'mcp__phone__scroll',
  'mcp__phone__key',
  'mcp__phone__tap_xy',
  'mcp__phone__handoff',
  'mcp__phone__notify',
  'mcp__phone__clipboard',
  'mcp__phone__intent',
  'mcp__phone__android_shell',
  'mcp__phone__diagnostics',
];

/**
 * @param {object} ctx - plugin context with `tools.get`.
 * @param {object} [agent] - scope to query; undefined checks global tools.
 * @returns {{ok: boolean, version: number, checked: number, missing: string[]}}
 */
export function checkToolPresence(ctx, agent) {
  const missing = [];
  let checked = 0;
  for (const name of REQUIRED_TOOLS) {
    checked += 1;
    try {
      const definition = ctx?.tools?.get?.(name, agent);
      if (definition === undefined) missing.push(name);
    } catch {
      missing.push(name);
    }
  }
  return { ok: missing.length === 0, version: CONTRACT_VERSION, checked, missing };
}

/**
 * Stable fingerprint of one tool's model-facing contract: name, description
 * and input schema. The benchmark stores one hash per tool; a changed hash is
 * a deliberate review point, not an automatic failure of a live request.
 *
 * @param {{name: string, description?: string, inputSchema?: unknown}} tool
 * @returns {string}
 */
export function toolFingerprint(tool) {
  const payload = JSON.stringify({
    name: String(tool?.name ?? ''),
    description: String(tool?.description ?? ''),
    inputSchema: tool?.inputSchema ?? null,
  });
  // FNV-1a 64-bit, hex. No dependency and stable across Node versions.
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= BigInt(payload.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}
