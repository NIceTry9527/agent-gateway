// v0.8.4: connect-page lower sections folded by default; just-opened DSH
// (generic host process / fresh index) auto-captured; unknown live
// conversations classified instead of an "unknown" pile. All mock.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWindowsProcesses, matchRunningApps, discoverApps, classifyLiveApp }
  from '../src/discover.mjs';
import { createGateway, defaultConfig, agentOf } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { const r = fn(); if (r?.then) return r.then(() => { passed++; console.log('✔', name); }); passed++; console.log('✔', name); };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
const NOW = Date.parse('2026-12-30T02:56:00Z');

// ---- Q1 lower sections folded ----
check('Q1 下半部分默认折叠: 5 个 details 折叠区, 均无 open, 标题清晰双语', () => {
  const folds = [...panel.matchAll(/<details class="wizard-fold" id="(wizardFold\w+)"([^>]*)>/g)];
  assert.deepEqual(folds.map(m => m[1]),
    ['wizardFoldRestore', 'wizardFoldManual', 'wizardFoldCopy', 'wizardFoldUpstream', 'wizardFoldNotes']);
  for (const m of folds) assert.ok(!/\bopen\b/.test(m[2]), m[1] + ' collapsed by default');
  for (const k of ['wizardFoldRestore', 'wizardFoldManual', 'wizardFoldCopy',
    'wizardFoldUpstream', 'wizardFoldNotes', 'wizardGatewayLive', 'wizardInferredTag'])
    assert.equal(panel.split(k + ':').length - 1, 2, k + ' zh+en');
  assert.ok(panel.includes('.wizard-fold>summary{cursor:pointer'));
});
check('Q1 首屏只留自动识别/分组/预览确认, 手动/复制/换供应商/说明/已接入都在折叠内', () => {
  const firstFold = panel.indexOf('<details class="wizard-fold"');
  for (const id of ['wizardAuto', 'wizardActiveList', 'wizardRunning', 'wizardProfile',
    'wizardConversation', 'wizardPreviewBtn', 'wizardApply', 'wizardPreview'])
    assert.ok(panel.indexOf(`id="${id}"`) < firstFold, id + ' on first screen');
  for (const id of ['wizardConnections', 'wizardRestore', 'wizardCandidate', 'wizardManualBase',
    'wizardManualApply', 'wizardBase', 'wizardCopy', 'wizardUpstreamModel', 'wizardUpstreamSave',
    'wizardBody', 'wizardTest', 'wizardResult'])
    assert.ok(panel.indexOf(`id="${id}"`) > firstFold, id + ' folded away');
});

// ---- Q2 DSH capture ----
check('Q2 Windows 进程含命令行: node dsh-app / Electron .dsh-beta / Edge 标题均认出 DSH', () => {
  const procs = parseWindowsProcesses(JSON.stringify([
    { Id: 11, ProcessName: 'node', MainWindowTitle: '',
      CommandLine: 'node C:\\Users\\demo\\.muse-orca-chat\\dsh-app.mjs', ExecutablePath: 'C:\\Program Files\\nodejs\\node.exe' },
    { Id: 12, ProcessName: 'electron', MainWindowTitle: '',
      CommandLine: 'electron --user-data-dir=C:\\Users\\demo\\.dsh-beta\\profiles\\app', ExecutablePath: '' },
    { Id: 13, ProcessName: 'msedge', MainWindowTitle: 'ping，只回复 pong — DeepSeek Harness',
      CommandLine: 'msedge --app=http://127.0.0.1:3080', ExecutablePath: '' },
    { Id: 14, ProcessName: 'explorer', MainWindowTitle: '', CommandLine: 'explorer.exe', ExecutablePath: '' }]));
  const apps = matchRunningApps(procs);
  const dsh = apps.find(a => a.id === 'dsh');
  assert.ok(dsh, 'dsh recognised from generic hosts');
  assert.deepEqual(dsh.pids.sort(), [11, 12, 13]);
  assert.ok(dsh.windowTitle.includes('DeepSeek Harness'));
  assert.ok(!JSON.stringify(apps).includes('dsh-app.mjs'), 'command line never returned/stored');
});
check('Q2 标题误报防护: Orca 窗口标题含 DSH 对话不生成 DSH', () => {
  const apps = matchRunningApps([
    { pid: 21, name: 'Orca', title: '续接 DSH 任务 — Orca', args: '' }]);
  assert.deepEqual(apps.map(a => a.id), ['orca']);
});

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-'));
const mk = (rel, text, mtimeMs) => {
  const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  if (mtimeMs) fs.utimesSync(f, new Date(mtimeMs), new Date(mtimeMs));
  return f;
};
mk('.dsh-beta/profiles/app/providers.json', JSON.stringify({ providers: [
  { name: 'omini-demo', baseUrl: 'https://omini.example/v1', model: 'gpt-demo-astra' }] }));
mk('.dsh-beta/profiles/app/session-index.jsonl',
  JSON.stringify({ id: 'dsh-1', title: 'ping，只回复 pong', updated_at: new Date(NOW - 60000).toISOString() }) + '\n', NOW - 60000);
mk('.codex/config.toml', 'model = "gpt-demo-1"\nmodel_provider = "tp"\n\n[model_providers.tp]\nbase_url = "https://third.example/v1"\nwire_api = "responses"\n');
mk('.codex/session_index.jsonl',
  JSON.stringify({ id: 'c1', thread_name: '旧任务', updated_at: new Date(NOW - 3600000).toISOString() }) + '\n', NOW - 3600000);

await check('Q2 刚打开 DSH: 进程没枚举到标题时, 新鲜索引+通用宿主推断正在运行并自动选中', async () => {
  const d = await discoverApps({ home, now: NOW, platform: 'win32', processList: [
    { pid: 31, name: 'msedge', title: 'agent-gateway', args: 'msedge --app=http://127.0.0.1:57322' },
    { pid: 32, name: 'Codex', title: 'Codex', args: '' }] });
  const dsh = d.running.find(a => a.id === 'dsh');
  assert.ok(dsh, 'dsh promoted to running');
  assert.equal(dsh.inferred, true);
  assert.ok(dsh.conversations.some(c => c.title.includes('ping')), 'profile index path read');
  assert.ok(d.activeConversations.some(c => c.appId === 'dsh' && c.running));
  assert.equal(d.autoSelectConversation.appId, 'dsh');
  assert.equal(d.autoSelectId, 'dsh');
});
await check('Q2 DSH 进程直认时不标推断, 对话按窗口标题判正在跑', async () => {
  const d = await discoverApps({ home, now: NOW, platform: 'win32', processList: [
    { pid: 41, name: 'node', title: '', args: 'node dsh-server.ps1 -DSH_HOME=.dsh-beta' }] });
  const dsh = d.running.find(a => a.id === 'dsh');
  assert.ok(dsh && !dsh.inferred);
  assert.equal(d.autoSelectId, 'dsh');
});
check('Q2 unknown 归类: agent/client 提示、唯一模型匹配、其余标网关实时请求', () => {
  const apps = [{ id: 'dsh', name: 'DeepSeek Harness (DSH)', profiles: [{ model: 'gpt-demo-astra' }] },
    { id: 'codex', name: 'Codex', profiles: [{ model: 'gpt-demo-1' }] }];
  assert.equal(classifyLiveApp({ agent: 'dsh' }, apps).appId, 'dsh');
  assert.equal(classifyLiveApp({ agent: 'unknown', client: 'Chatbox' }, apps).appId, 'chatbox');
  assert.equal(classifyLiveApp({ agent: 'unknown', model: 'gpt-demo-astra' }, apps).appId, 'dsh');
  const amb = classifyLiveApp({ agent: 'unknown', model: 'other' }, apps);
  assert.equal(amb.appId, null); assert.equal(amb.appName, 'gateway-live');
  assert.ok(panel.includes("t('wizardGatewayLive')"), 'panel labels gateway-live bilingually');
  assert.equal(agentOf({ headers: { 'x-client-name': 'DeepSeek Harness' } }), 'dsh');
  assert.equal(agentOf({ headers: { 'user-agent': 'Chatbox/1.0' } }), 'chatbox');
});
await check('Q2 网关 API: 实时 unknown 对话按模型归到 DSH, 自动选中跟随', async () => {
  const c = structuredClone(defaultConfig);
  c.port = 0; c.panelToken = 'test-token'; c.connections = [];
  c.models = [{ name: 'gpt-demo-astra', upstreamModel: 'gpt-demo-astra', protocol: 'chat',
    baseUrl: 'https://omini.example/v1', enabled: true }];
  const { server, state } = createGateway(c, { discover: { home, now: NOW, platform: 'win32',
    processList: [{ pid: 51, name: 'Codex', title: 'Codex', args: '' }] } });
  state.conversations.set('live1', { id: 'live1', agent: 'unknown', model: 'gpt-demo-astra',
    requests: 1, lastAt: Date.now(), archived: false });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  c.port = server.address().port;
  try {
    const d = await (await fetch(`http://127.0.0.1:${c.port}/__panel/api/wizard`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-panel-token': 'test-token' },
      body: JSON.stringify({ action: 'discover' }) })).json();
    const live = d.activeConversations.find(x => x.conversationId === 'live1');
    assert.equal(live.appId, 'dsh');
    assert.ok(!d.activeConversations.some(x => x.appName === 'unknown'), 'no unknown pile');
    assert.equal(d.autoSelectConversation.appId, 'dsh');
  } finally { server.close(); }
});
check('版本 0.8.10', () => {
  const c = structuredClone(defaultConfig);
  assert.equal(createGateway(c).stats().version, '0.8.10');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '0.8.10');
});
fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${passed} connect-fold-dsh tests passed`);
