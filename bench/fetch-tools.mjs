#!/usr/bin/env node
/** Fetch the live phone MCP tool catalog from the app's bridge socket. */
import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export function fetchTools({ timeoutMs = 5000 } = {}) {
  const cfg = JSON.parse(fs.readFileSync(process.env.DSH_PHONE_BRIDGE ?? '/var/lib/dsh-app/phone/bridge.json', 'utf8'));
  const targets = [];
  if (typeof cfg.abstract === 'string' && cfg.abstract) targets.push({ path: '\0' + cfg.abstract });
  if (Number.isInteger(cfg.tcpPort) && cfg.tcpPort > 0) targets.push({ host: '127.0.0.1', port: cfg.tcpPort });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('bridge timeout')), timeoutMs);
    let index = 0;
    const attempt = () => {
      if (index >= targets.length) {
        clearTimeout(timer);
        reject(new Error('bridge unreachable'));
        return;
      }
      const socket = net.connect(targets[index++]);
      let buffer = '';
      socket.on('connect', () => {
        socket.write(JSON.stringify({ dshPhone: 1, token: String(cfg.token ?? '') }) + '\n');
        socket.write(JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'phone-turbo-contract', version: '1' } },
        }) + '\n');
      });
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim() === '') continue;
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (message.id === 1) {
            socket.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
            socket.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
          }
          if (message.id === 2) {
            clearTimeout(timer);
            socket.end();
            resolve(message.result);
            return;
          }
        }
      });
      socket.on('error', () => {
        clearTimeout(timer);
        attempt();
      });
    };
    attempt();
  });
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  fetchTools().then((result) => process.stdout.write(JSON.stringify(result, null, 1) + '\n')).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
