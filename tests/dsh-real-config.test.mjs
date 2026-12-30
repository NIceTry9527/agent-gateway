// v0.8.10 real-device fixes: DSH provider config lives in
// ~/.dsh-beta/profiles/{app,acp}/cordis.patch.yml (plus settings.*),
// which the filename filter used to drop (profiles 0 on the real PC),
// and auto-select followed Codex (readable profiles / fresh index)
// instead of the DSH conversation actually running. Fictional values.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverApps, buildConnectPlan, applyConnectPlan, restoreConnection,
  appById, readAppProfiles } from '../src/discover.mjs';
import { createGateway, defaultConfig } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { const r = fn(); if (r?.then) return r.then(() => { passed++; console.log('✔', name); }); passed++; console.log('✔', name); };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-30T03:40:00Z');
const SECRET = 'sk-fictional-dsh-secret-000';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-real-'));
const mk = (rel, text, mtimeMs) => {
  const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  if (mtimeMs) fs.utimesSync(f, new Date(mtimeMs), new Date(mtimeMs));
  return f;
};
// Realistic DSH layout: cordis patch with nested providers, a models
// list, model after baseURL, a second provider already on the gateway,
// credentials file that must never be read, acp settings fallback.
const cordis = mk('.dsh-beta/profiles/app/cordis.patch.yml', [
  '# fictional DSH cordis patch',
  'plugins:',
  '  - id: llm',
  '    config:',
  '      defaultModel: gpt-demo-astra',
  '      providers:',
  '        omini:',
  '          baseURL: https://omini.example.invalid/v1',
  `          apiKey: ${SECRET}`,
  '          models:',
  '            - id: gpt-demo-astra',
  '            - id: gpt-demo-mini',
  '        agent-gateway:',
  '          baseURL: http://127.0.0.1:57322/v1',
  '          model: deepseek-demo-flash',
  '  - id: search',
  '    config:',
  '      endpoint: https://search.example.invalid',
  '',
].join('\n'));
mk('.dsh-beta/.credentials.yaml',
  `omini:\n  baseURL: https://cred.example.invalid/v1\n  apiKey: ${SECRET}\n`);
mk('.dsh-beta/profiles/acp/settings.yaml', [
  'provider: backup-demo',
  'base_url: https://backup.example.invalid/v1',
  'model: backup-model',
  '',
].join('\n'));
mk('.dsh-beta/profiles/app/settings.json', JSON.stringify({
  providers: [{ name: 'json-demo', baseUrl: 'https://json.example.invalid/v1',
    models: [{ id: 'json-model' }] }] }));
// DSH conversation actually running (explicit status, a bit older);
// Codex index merely touched more recently, Codex profiles readable.
mk('.dsh-beta/session-index.jsonl', JSON.stringify(
  { id: 'd-live', title: 'DSH · 问候', status: 'running', updated_at: NOW - 4 * 60000 }) + '\n');
mk('.codex/config.toml', [
  'model = "gpt-demo-astra"', 'model_provider = "custom"', '',
  '[model_providers.custom]', 'name = "custom"',
  'base_url = "https://omini.example.invalid/v1"', 'wire_api = "responses"', '',
  '[model_providers.other]', 'name = "other"',
  'base_url = "https://other.example.invalid/v1"', 'wire_api = "responses"', '',
].join('\n'));
mk('.codex/session_index.jsonl', JSON.stringify(
  { id: 'c-live', thread_name: '修 checkout', updated_at: new Date(NOW - 30000).toISOString() }) + '\n');

const processes = [
  { pid: 11, name: 'node', title: '问候 — DeepSeek Harness', args: 'node dsh-app.mjs' },
  { pid: 12, name: 'codex', title: 'Codex', args: 'codex' },
  { pid: 13, name: 'Orca', title: 'Orca', args: 'orca' },
  { pid: 14, name: 'Code', title: 'Continue', args: 'continue' },
];
const d = await discoverApps({ home, processList: processes, now: NOW });
const dsh = d.running.find(a => a.id === 'dsh');
const codex = d.running.find(a => a.id === 'codex');

check('真机复现: running 含 dsh/codex/orca/continue, DSH profiles 不再为 0', () => {
  assert.deepEqual(d.running.map(a => a.id).sort(), ['codex', 'continue', 'dsh', 'orca']);
  assert.ok(dsh.profiles.length >= 3, `dsh profiles ${dsh.profiles.length}`);
  assert.equal(codex.profiles.length, 2);
  assert.equal(dsh.conversations.length, 1);
});

check('cordis.patch.yml: omini 供应商/模型(models 列表)/协议读出, 排第一', () => {
  const p = dsh.profiles[0];
  assert.equal(p.provider, 'omini');
  assert.equal(p.model, 'gpt-demo-astra');
  assert.equal(p.baseUrl, 'https://omini.example.invalid/v1');
  assert.equal(p.protocol, 'chat');
  assert.ok(p.configFile.endsWith(path.join('profiles', 'app', 'cordis.patch.yml')));
  assert.equal(p.field, 'plugins.config.providers.omini.baseURL');
});

check('同文件多供应商各成 profile: agent-gateway/backup/json 均读出', () => {
  const byProvider = Object.fromEntries(dsh.profiles.map(p => [p.provider, p]));
  assert.equal(byProvider['agent-gateway'].baseUrl, 'http://127.0.0.1:57322/v1');
  assert.equal(byProvider['agent-gateway'].model, 'deepseek-demo-flash');
  assert.equal(byProvider['backup-demo'].model, 'backup-model');
  assert.equal(byProvider['json-demo'].model, 'json-model');
  assert.notEqual(byProvider.omini.id, byProvider['agent-gateway'].id);
});

check('密钥不读不显示: .credentials.yaml 跳过, 结果无密钥值', () => {
  assert.ok(!JSON.stringify(d).includes(SECRET));
  assert.ok(!dsh.profiles.some(p => p.baseUrl.includes('cred.example')));
  assert.ok(!dsh.configFiles.some(f => f.includes('credentials')));
});

check('自动选中: 正在跑的 DSH 对话优先于 Codex 新鲜索引', () => {
  assert.equal(d.autoSelectConversation.appId, 'dsh');
  assert.equal(d.autoSelectConversation.conversationId, 'd-live');
  assert.equal(d.autoSelectId, 'dsh');
  assert.equal(d.runningConversations[0].appId, 'dsh');
});

await check('接入 DSH: 只改 omini 那行 baseURL, 还原一致', async () => {
  const before = fs.readFileSync(cordis, 'utf8');
  const plan = buildConnectPlan({ app: appById('dsh'), profile: dsh.profiles[0], gatewayPort: 57322 });
  assert.equal(plan.ok, true);
  assert.equal(plan.upstream.baseUrl, 'https://omini.example.invalid/v1');
  assert.equal(plan.upstream.name, 'gpt-demo-astra');
  const cfg = { models: [], connections: [] };
  const applied = applyConnectPlan(cfg, plan);
  assert.equal(applied.ok, true, applied.error);
  const after = fs.readFileSync(cordis, 'utf8');
  assert.ok(after.includes('baseURL: http://127.0.0.1:57322/v1\n          apiKey:'));
  assert.ok(after.includes('baseURL: http://127.0.0.1:57322/v1\n          model: deepseek-demo-flash'),
    'agent-gateway provider line untouched');
  assert.equal(after.replace('baseURL: http://127.0.0.1:57322/v1\n          apiKey:',
    'baseURL: https://omini.example.invalid/v1\n          apiKey:'), before);
  const restored = restoreConnection(cfg, applied.connection.id);
  assert.equal(restored.ok, true, restored.error);
  assert.equal(fs.readFileSync(cordis, 'utf8'), before);
});

await check('无正在跑对话时按最近活动选, 不被有 profile 的软件抢', async () => {
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-idle-'));
  const mk2 = (rel, text) => { const f = path.join(home2, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  // DSH: no readable profile at all, but used 1h ago. Codex: profiles, 3h ago.
  mk2('.dsh-beta/session-index.jsonl', JSON.stringify(
    { id: 'd-old', title: 'DSH · 旧对话', updated_at: NOW - 3600000 }) + '\n');
  mk2('.codex/config.toml', 'model = "m"\n[model_providers.custom]\nbase_url = "https://x.example.invalid/v1"\nwire_api = "responses"\n');
  mk2('.codex/session_index.jsonl', JSON.stringify(
    { id: 'c-old', thread_name: '旧任务', updated_at: NOW - 3 * 3600000 }) + '\n');
  const d2 = await discoverApps({ home: home2, now: NOW, processList: [
    { pid: 21, name: 'node', title: 'DeepSeek Harness', args: 'node dsh-app.mjs' },
    { pid: 22, name: 'codex', title: 'Codex', args: 'codex' }] });
  assert.equal(d2.running.find(a => a.id === 'dsh').profiles.length, 0);
  assert.equal(d2.autoSelectId, 'dsh');
});

check('readAppProfiles 直读: cordis.yml 与 settings.yml 覆盖', () => {
  const home3 = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-yml-'));
  const mk3 = (rel, text) => { const f = path.join(home3, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  mk3('.dsh-beta/profiles/app/cordis.yml',
    '- name: plain-demo\n  baseURL: https://plain.example.invalid/v1\n  model: plain-model\n');
  mk3('.dsh-beta/profiles/acp/settings.yml',
    'llm:\n  endpoint: https://acp.example.invalid\n  defaultModelId: acp-model\n');
  const { profiles } = readAppProfiles(appById('dsh'), home3);
  const plain = profiles.find(p => p.provider === 'plain-demo');
  assert.equal(plain.model, 'plain-model');
  const acp = profiles.find(p => p.baseUrl.includes('acp.example'));
  assert.equal(acp.model, 'acp-model');
});

check('版本 0.8.10', () => {
  const c = structuredClone(defaultConfig);
  assert.equal(createGateway(c).stats().version, '0.8.10');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '0.8.10');
  assert.ok(fs.readFileSync(path.join(ROOT, 'src/statusline.mjs'), 'utf8').includes("version: '0.8.10'"));
});

console.log(`\n${passed} dsh-real-config tests passed`);
