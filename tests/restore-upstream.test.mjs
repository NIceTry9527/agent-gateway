// Restore must undo the gateway-side upstream added at connect time.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyConnectPlan, restoreConnection } from '../src/discover.mjs';

let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok', name); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-restore-'));
const file = path.join(dir, 'config.json');
fs.writeFileSync(file, JSON.stringify({ baseURL: 'https://third.example/v1' }, null, 2));
const plan = { ok: true, kind: 'auto', appId: 'dsh', appName: 'DSH', provider: 'third',
  model: 'm1', protocol: 'chat', conversation: null,
  change: { file, format: 'json', field: 'baseURL', fieldPath: ['baseURL'], occurrence: 0,
    from: 'https://third.example/v1', to: 'http://127.0.0.1:57322/v1' },
  upstream: { name: 'm1', upstreamModel: 'm1', protocol: 'chat', baseUrl: 'https://third.example/v1', provider: 'third', sourceApp: 'dsh' } };

const cfg = { models: [{ name: 'keep', protocol: 'chat', baseUrl: 'https://keep.example/v1', enabled: true }], connections: [] };
let connId;
ok('connect adds upstream', () => {
  const r = applyConnectPlan(cfg, plan); assert.equal(r.ok, true); connId = r.connection.id;
  assert.equal(cfg.models.length, 2);
});
ok('restore removes added upstream, keeps pre-existing', () => {
  const r = restoreConnection(cfg, connId); assert.equal(r.ok, true);
  assert.equal(r.restored.upstreamRemoved, true);
  assert.deepEqual(cfg.models.map(m => m.name), ['keep']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).baseURL, 'https://third.example/v1');
});
ok('restore of overwritten upstream puts previous back', () => {
  const cfg2 = { models: [{ name: 'm1', protocol: 'chat', baseUrl: 'https://old.example/v1', enabled: false }], connections: [] };
  const r = applyConnectPlan(cfg2, plan); assert.equal(r.ok, true);
  assert.equal(cfg2.models[0].baseUrl, 'https://third.example/v1');
  const back = restoreConnection(cfg2, r.connection.id); assert.equal(back.ok, true);
  assert.equal(cfg2.models[0].baseUrl, 'https://old.example/v1');
  assert.equal(cfg2.models[0].enabled, false);
});
console.log(`restore-upstream: ${n} passed`);
