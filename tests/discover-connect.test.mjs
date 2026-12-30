// v0.8.0: running-app detection, existing-config reading, third-party
// provider preservation, preview/apply/restore. All mock: fictional
// process lists and config files in a temp home. No real keys anywhere.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWindowsProcesses, parsePosixProcesses, matchRunningApps, discoverApps,
  findProfile, buildConnectPlan, buildManualPlan, applyConnectPlan, restoreConnection,
  upsertUpstreamModel, gatewayBaseUrl } from '../src/discover.mjs';
import { createGateway, defaultConfig } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { const r = fn(); if (r?.then) return r.then(() => { passed++; console.log('✔', name); }); passed++; console.log('✔', name); };
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-discover-'));
const mk = (rel, text) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

// Fictional existing configs (third-party providers the user already uses)
mk('.codex/config.toml', `model = "gpt-demo-1"\nmodel_provider = "thirdparty"\n\n[model_providers.thirdparty]\nname = "ThirdParty"\nbase_url = "https://third.example/v1"\nwire_api = "responses"\n`);
mk('.codex/session_index.jsonl', JSON.stringify({ id: 't1', thread_name: '修复结账 bug', updated_at: '2026-12-30' }) + '\n'
  + JSON.stringify({ id: 't2', thread_name: '写周报', updated_at: '2026-12-29' }) + '\n');
mk('.dsh-beta/profiles/app/providers.json', JSON.stringify({ providers: [
  { name: 'omini-demo', baseUrl: 'https://omini.example/v1', model: 'model-x', apiKey: 'FAKE-SECRET-DO-NOT-LEAK' }] }, null, 2));
mk('.claude/settings.json', JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://claude-third.example', ANTHROPIC_MODEL: 'claude-demo' } }));
mk('.continue/config.yaml', 'name: demo\nmodels:\n  - name: local-demo\n    model: demo-7b\n    apiBase: https://yaml-third.example/v1\n');

const winProcs = parseWindowsProcesses(JSON.stringify([
  { Id: 101, ProcessName: 'Orca', MainWindowTitle: 'Orca - Home' },
  { Id: 102, ProcessName: 'node', MainWindowTitle: 'DeepSeek Harness' },
  { Id: 103, ProcessName: 'Chatbox', MainWindowTitle: 'Chatbox' },
  { Id: 104, ProcessName: 'explorer', MainWindowTitle: '' }]));
const csvProcs = parseWindowsProcesses('"Codex.exe","201","Console","1","10,000 K","Running","user","0:00:01","Codex"\r\n"notepad.exe","202","Console","1","1,000 K","Running","user","0:00:01","N/A"');
const posixProcs = parsePosixProcesses(' 301 codex codex --model x\n 302 node node /opt/gemini-cli/dist/index.js\n 303 bash -bash');

await check('进程解析: PowerShell JSON / tasklist CSV / ps', () => {
  assert.equal(winProcs.length, 4); assert.equal(winProcs[0].name, 'Orca');
  assert.equal(csvProcs[0].name, 'Codex'); assert.equal(csvProcs[0].pid, 201);
  assert.equal(posixProcs.length, 3);
});
await check('正在跑识别: DSH/Codex/Orca/Chatbox/Gemini, 无关进程不误报', () => {
  const ids = matchRunningApps([...winProcs, ...csvProcs, ...posixProcs]).map(a => a.id);
  for (const id of ['orca', 'dsh', 'chatbox', 'codex', 'gemini-cli']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('obsidian'));
});
let discovery;
await check('discover: 自动选中正在跑且有现有配置的软件, 对话标题只读元数据', async () => {
  discovery = await discoverApps({ home, platform: 'win32', processList: winProcs });
  assert.ok(discovery.running.some(a => a.id === 'dsh'));
  assert.equal(discovery.autoSelectId, 'dsh');
  const codex = [...discovery.running, ...discovery.installed].find(a => a.id === 'codex');
  assert.ok(codex, 'codex installed profile found even when not running');
  assert.deepEqual(codex.conversations.map(c => c.title), ['修复结账 bug', '写周报']);
});
await check('现有配置解析: Codex TOML 供应商/模型/协议', () => {
  const { profile } = findProfile(discovery, 'codex');
  assert.equal(profile.baseUrl, 'https://third.example/v1');
  assert.equal(profile.model, 'gpt-demo-1');
  assert.equal(profile.protocol, 'responses');
  assert.equal(profile.field, 'model_providers.thirdparty.base_url');
});
await check('现有配置解析: DSH JSON 且密钥值绝不出现在结果里', () => {
  const { profile } = findProfile(discovery, 'dsh');
  assert.equal(profile.provider, 'omini-demo'); assert.equal(profile.model, 'model-x');
  assert.ok(!JSON.stringify(discovery).includes('FAKE-SECRET-DO-NOT-LEAK'));
});
await check('现有配置解析: Claude env 与 Continue YAML', () => {
  assert.equal(findProfile(discovery, 'claude-code').profile.protocol, 'anthropic');
  const y = findProfile(discovery, 'continue').profile;
  assert.equal(y.baseUrl, 'https://yaml-third.example/v1'); assert.equal(y.model, 'demo-7b');
});
let plan, cfg;
await check('预览: 改哪个文件哪个字段 + 上游保留原第三方 + 还原值', () => {
  const { app, profile } = findProfile(discovery, 'codex');
  plan = buildConnectPlan({ app, profile, gatewayPort: 57322,
    conversation: { id: 't1', title: '修复结账 bug' } });
  assert.ok(plan.ok);
  assert.equal(plan.change.from, 'https://third.example/v1');
  assert.equal(plan.change.to, 'http://127.0.0.1:57322/v1');
  assert.equal(plan.upstream.baseUrl, 'https://third.example/v1');
  assert.equal(plan.upstream.name, 'gpt-demo-1');
  assert.equal(plan.restore.value, 'https://third.example/v1');
  assert.equal(plan.conversation.title, '修复结账 bug');
  assert.ok(!JSON.stringify(plan).includes('FAKE-SECRET'));
});
await check('应用: 只改指定字段, 网关上游=原第三方, 记录可还原', () => {
  cfg = structuredClone(defaultConfig); cfg.models = []; cfg.connections = [];
  const before = fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8');
  const applied = applyConnectPlan(cfg, plan);
  assert.ok(applied.ok, JSON.stringify(applied));
  const after = fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8');
  assert.ok(after.includes('base_url = "http://127.0.0.1:57322/v1"'));
  assert.equal(after.replace('http://127.0.0.1:57322/v1', 'https://third.example/v1'), before);
  assert.equal(cfg.models[0].baseUrl, 'https://third.example/v1');
  assert.equal(cfg.models[0].protocol, 'responses');
  assert.equal(cfg.connections.length, 1);
});
await check('还原: 一键改回原 baseURL', () => {
  const r = restoreConnection(cfg, cfg.connections[0].id);
  assert.ok(r.ok);
  assert.ok(fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8')
    .includes('base_url = "https://third.example/v1"'));
  assert.equal(cfg.connections.length, 0);
});
await check('防回环: 已指向网关的配置不再当上游', () => {
  const { app, profile } = findProfile(discovery, 'codex');
  const p = buildConnectPlan({ app, profile: { ...profile, baseUrl: 'http://127.0.0.1:57322/v1' }, gatewayPort: 57322 });
  assert.equal(p.ok, false); assert.equal(p.alreadyConnected, true);
});
await check('预览后配置被改: 应用拒绝, 不乱写', () => {
  const { app, profile } = findProfile(discovery, 'dsh');
  const p = buildConnectPlan({ app, profile, gatewayPort: 57322 });
  const f = path.join(home, '.dsh-beta/profiles/app/providers.json');
  const orig = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, orig.replace('https://omini.example/v1', 'https://changed.example/v1'));
  const r = applyConnectPlan(structuredClone(defaultConfig), p);
  assert.equal(r.ok, false);
  fs.writeFileSync(f, orig);
});
await check('手动路径: 选软件+填现有供应商, 网关上游设置, 不写软件文件', () => {
  const p = buildManualPlan({ appId: 'chatbox', baseUrl: 'https://manual.example/v1', model: 'm-manual', protocol: 'chat', gatewayPort: 57322 });
  assert.ok(p.ok); assert.equal(p.change.file, null);
  const c = structuredClone(defaultConfig);
  assert.ok(applyConnectPlan(c, p).ok);
  assert.equal(c.models[0].baseUrl, 'https://manual.example/v1');
  assert.equal(buildManualPlan({ baseUrl: 'not-a-url', model: 'x', gatewayPort: 57322 }).ok, false);
});
await check('检测不到: 给原因 + 已知软件清单供手动选', async () => {
  const d = await discoverApps({ home: path.join(home, 'empty'), platform: 'linux', processList: [] });
  assert.equal(d.running.length, 0); assert.ok(d.reason.includes('manually'));
  assert.ok(d.knownApps.length >= 8);
});
await check('换第三方: 面板改上游即可, 软件地址不动', () => {
  const c = structuredClone(defaultConfig);
  upsertUpstreamModel(c, { name: 'gpt-demo-1', baseUrl: 'https://third.example/v1', protocol: 'responses' });
  upsertUpstreamModel(c, { name: 'gpt-demo-1', baseUrl: 'https://new-third.example/v1', protocol: 'responses' });
  assert.equal(c.models.length, 1);
  assert.equal(c.models[0].baseUrl, 'https://new-third.example/v1');
  assert.equal(gatewayBaseUrl(57322, 'anthropic'), 'http://127.0.0.1:57322');
});
await check('网关 API: discover/preview/apply/restore 全流程 (mock 进程+临时 home)', async () => {
  const c = structuredClone(defaultConfig);
  c.port = 0; c.panelToken = 'test-token'; c.models = []; c.connections = [];
  const { server } = createGateway(c, { discover: { home, platform: 'win32', processList: csvProcs } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  c.port = server.address().port;
  const post = async body => (await fetch(`http://127.0.0.1:${c.port}/__panel/api/wizard`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-panel-token': 'test-token' },
    body: JSON.stringify(body) })).json();
  try {
    const d = await post({ action: 'discover' });
    assert.ok(d.ok && d.running.some(a => a.id === 'codex'));
    assert.ok(!JSON.stringify(d).includes('FAKE-SECRET'));
    const pv = await post({ action: 'preview', appId: 'codex', conversationId: 't2' });
    assert.ok(pv.ok && pv.plan.change.to.endsWith('/v1'));
    const noConfirm = await post({ action: 'apply', appId: 'codex' });
    assert.equal(noConfirm.ok, false);
    const ap = await post({ action: 'apply', appId: 'codex', confirm: true });
    assert.ok(ap.ok, JSON.stringify(ap));
    assert.equal(c.models[0].baseUrl, 'https://third.example/v1');
    const rs = await post({ action: 'restore', connectionId: ap.connection.id });
    assert.ok(rs.ok);
    const badPath = await post({ action: 'preview', appId: 'codex', profileId: 'nope' });
    assert.equal(badPath.ok, false);
  } finally { server.close(); }
});
fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${passed} discover-connect tests passed`);
