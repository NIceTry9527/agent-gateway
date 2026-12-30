// Each fixture gets its own ephemeral panel session. Never pass the panel
// header on generation requests or to a different origin.
import { createGateway as create } from '../src/gateway.mjs';
export { defaultConfig, agentOf, conversationId, configDiff, redactConfig } from '../src/gateway.mjs';

const sessions = new Map();
export function createGateway(cfg) {
  const g = create(cfg);
  g.server.once('listening', () => {
    const origin = `http://127.0.0.1:${g.server.address().port}`;
    sessions.set(origin, cfg.panelToken);
    g.server.once('close', () => sessions.delete(origin));
  });
  return g;
}
export function fetch(url, init = {}) {
  const { hostname, origin, pathname } = new URL(url);
  if (hostname !== '127.0.0.1') throw new Error('Loopback only');
  const headers = new Headers(init.headers);
  if (pathname.startsWith('/__panel') && sessions.has(origin)) headers.set('x-panel-token', sessions.get(origin));
  return globalThis.fetch(url, { ...init, headers, redirect: 'error' });
}
