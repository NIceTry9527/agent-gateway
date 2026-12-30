// v0.8.10 real-device fix: DSH profiles exploded to 2916 because every
// backup/history copy under .dsh-beta was re-parsed and duplicates across
// files were kept. Only current profiles/{app,acp} main config is read,
// profiles dedupe by provider+baseURL+model, capped per app, active
// provider first, discover payload bounded. Fictional values.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverApps, appById, readAppProfiles, MAX_PROFILES_PER_APP } from '../src/discover.mjs';
import { createGateway, defaultConfig } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { const r = fn(); if (r?.then) return r.then(() => { passed++; console.log('✔', name); }); passed++; console.log('✔', name); };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-30T03:44:00Z');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-cap-'));
const mk = (rel, text) => {
  const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text); return f;
};
const cordis = (extra = '') => [
  'plugins:',
  '  - id: llm',
  '    config:',
  '      defaultProvider: omini',
  '      defaultModel: gpt-demo-astra',
  '      providers:',
  '        omini:',
  '          baseURL: https://omini.example.invalid/v1',
  '          models: [gpt-demo-astra]',
  '        second:',
  '          baseURL: https://second.example.invalid/v1',
  '          model: second-model',
  extra,
].join('\n');
// Current main config: app + acp (acp duplicates omini), settings dup.
mk('.dsh-beta/profiles/app/cordis.patch.yml', cordis());
mk('.dsh-beta/profiles/acp/cordis.patch.yml', cordis());
mk('.dsh-beta/profiles/app/settings.json', JSON.stringify({ providers: [
  { name: 'omini', baseUrl: 'https://omini.example.invalid/v1/', model: 'gpt-demo-astra' },
  { name: 'json-demo', baseUrl: 'https://json.example.invalid/v1', model: 'json-model' }] }));
// The explosion sources: backups/, history/, *.bak, plugin data, and a
// whole second root (.dsh copy of .dsh-beta, like a junction duplicate).
for (let i = 0; i < 120; i++) {
  mk(`.dsh-beta/backups/backup-${i}/cordis.patch.yml`, cordis(
    `        ghost-${i}:\n          baseURL: https://ghost-${i}.example.invalid/v1\n          model: ghost-model`));
  mk(`.dsh-beta/profiles/app/history/cordis-${i}.yml`, cordis());
}
mk('.dsh-beta/profiles/app/cordis.patch.yml.bak', cordis());
mk('.dsh-beta/profiles/app/settings.backup.json', JSON.stringify({ providers: [
  { name: 'bak-demo', baseUrl: 'https://bak.example.invalid/v1', model: 'bak-model' }] }));
mk('.dsh-beta/profiles/app/plugins/some-plugin/config.yml', cordis());
mk('.dsh/profiles/app/cordis.patch.yml', cordis());
mk('.dsh-beta/session-index.jsonl', JSON.stringify(
  { id: 'd1', title: 'DSH · 问候', status: 'running', updated_at: NOW - 60000 }) + '\n');

const { profiles, configFiles } = readAppProfiles(appById('dsh'), home);

check('backups/历史/*.bak/插件目录不读: profiles 不爆炸', () => {
  assert.ok(profiles.length <= 5, `profiles ${profiles.length}`);
  assert.ok(!profiles.some(p => /ghost|bak-demo/.test(p.provider || '')), JSON.stringify(profiles.map(p => p.provider)));
  assert.ok(!configFiles.some(f => /backups|history|\.bak|plugins/.test(f)), configFiles.join(','));
  assert.ok(configFiles.length <= 6, `configFiles ${configFiles.length}`);
});

check('只读 profiles/{app,acp} 主配置', () => {
  for (const f of configFiles)
    assert.match(f, /profiles[/\\](app|acp)[/\\](cordis(\.patch)?|settings|config|providers?|models?)\.(json|toml|ya?ml)$/i, f);
});

check('按供应商+baseURL+模型去重: app/acp/settings/.dsh 四份 omini 只剩一个', () => {
  assert.equal(profiles.filter(p => p.provider === 'omini').length, 1);
  assert.equal(profiles.filter(p => p.provider === 'second').length, 1);
  const keys = profiles.map(p => [p.provider, p.baseUrl.replace(/\/+$/, ''), p.model].join('|'));
  assert.equal(new Set(keys).size, keys.length);
});

check('当前使用供应商排第一 (defaultProvider + profiles/app cordis.patch)', () => {
  assert.equal(profiles[0].provider, 'omini');
  assert.equal(profiles[0].active, true);
  assert.match(profiles[0].configFile, /profiles[/\\]app[/\\]cordis\.patch\.yml$/);
});

await check('discover 响应体积受控', async () => {
  const d = await discoverApps({ home, now: NOW, processList: [
    { pid: 11, name: 'node', title: '问候 — DeepSeek Harness', args: 'node dsh-app.mjs' }] });
  const dsh = d.running.find(a => a.id === 'dsh');
  assert.ok(dsh.profiles.length <= MAX_PROFILES_PER_APP);
  assert.equal(d.autoSelectId, 'dsh');
  const bytes = Buffer.byteLength(JSON.stringify(d));
  assert.ok(bytes < 60000, `discover bytes ${bytes}`);
});

check('每软件上限 50: 主配置 80 个供应商也只回 50', () => {
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-many-'));
  const many = ['providers:'];
  for (let i = 0; i < 80; i++)
    many.push(`  p${i}:`, `    baseURL: https://p${i}.example.invalid/v1`, `    model: m${i}`);
  const f = path.join(home2, '.dsh-beta/profiles/app/cordis.patch.yml');
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, many.join('\n'));
  const r = readAppProfiles(appById('dsh'), home2);
  assert.equal(r.profiles.length, MAX_PROFILES_PER_APP);
  assert.equal(MAX_PROFILES_PER_APP, 50);
});

check('其他软件同样跳过 backups/*.bak 并去重限量', () => {
  const home3 = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-orca-cap-'));
  const mk3 = (rel, text) => { const f = path.join(home3, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const cfg = JSON.stringify({ providers: [
    { name: 'a', baseUrl: 'https://a.example.invalid/v1', model: 'ma' }] });
  mk3('AppData/Roaming/orca/settings.json', cfg);
  for (let i = 0; i < 30; i++) mk3(`AppData/Roaming/orca/backups/b${i}/settings.json`, cfg);
  mk3('AppData/Roaming/orca/settings.json.bak', cfg);
  const r = readAppProfiles(appById('orca'), home3);
  assert.equal(r.profiles.length, 1);
  assert.ok(!r.configFiles.some(f => /backups|\.bak/.test(f)));
});

check('版本 0.8.10', () => {
  const c = structuredClone(defaultConfig);
  assert.equal(createGateway(c).stats().version, '0.8.10');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '0.8.10');
  assert.ok(fs.readFileSync(path.join(ROOT, 'src/statusline.mjs'), 'utf8').includes("version: '0.8.10'"));
});

console.log(`\n${passed} dsh-profiles-cap tests passed`);
