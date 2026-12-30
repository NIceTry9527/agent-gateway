// v0.8.5: conversation classification fix. "DSH · ..." threads sitting
// in the Codex index must group under DSH (title prefix / index source
// wins), model matching only classifies sourceless live requests, and
// auto-select follows the running DSH conversation + DSH profile.
// All mock (fictional indexes in a temp home).
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverApps, classifyLiveApp, titlePrefixAppId, conversationAppId,
  activeConversationsFromApps } from '../src/discover.mjs';
import { createGateway, defaultConfig } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { const r = fn(); if (r?.then) return r.then(() => { passed++; console.log('✔', name); }); passed++; console.log('✔', name); };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
const NOW = Date.parse('2026-12-30T03:08:00Z');

check('标题前缀强信号: DSH·/Codex·/DeepSeek Harness· 识别, 普通标题不误判', () => {
  assert.equal(titlePrefixAppId('DSH · 问候'), 'dsh');
  assert.equal(titlePrefixAppId('DSH·续接 agent-gateway v0.6.0 开发任务'), 'dsh');
  assert.equal(titlePrefixAppId('DeepSeek Harness · ping'), 'dsh');
  assert.equal(titlePrefixAppId('Codex · 修 bug'), 'codex');
  assert.equal(titlePrefixAppId('问候'), null);
  assert.equal(titlePrefixAppId('DSH 任务讨论'), null, 'no separator, no prefix claim');
});

check('归类优先级: 标题前缀 > 索引来源 > 已有 appId, 模型匹配不覆盖来源', () => {
  assert.equal(conversationAppId({ title: 'DSH · 问候', sourceApp: 'codex' }), 'dsh');
  assert.equal(conversationAppId({ title: '问候', sourceApp: 'dsh' }), 'dsh');
  assert.equal(conversationAppId({ title: '问候', appId: 'codex' }), 'codex');
  assert.equal(conversationAppId({ title: '问候' }), null);
  const apps = [{ id: 'codex', name: 'Codex', profiles: [{ model: 'gpt-demo-astra' }] },
    { id: 'dsh', name: 'DeepSeek Harness (DSH)', profiles: [{ model: 'other' }] }];
  // sourced DSH conversation whose model matches Codex profile: stays DSH
  assert.equal(classifyLiveApp({ title: 'DSH · 问候', model: 'gpt-demo-astra' }, apps).appId, 'dsh');
  assert.equal(classifyLiveApp({ sourceApp: 'dsh', model: 'gpt-demo-astra' }, apps).appId, 'dsh');
  // sourceless live request: model match still allowed
  const live = classifyLiveApp({ agent: 'unknown', model: 'gpt-demo-astra' }, apps);
  assert.equal(live.appId, 'codex'); assert.equal(live.via, 'model');
});

check('activeConversations: Codex 索引里的 DSH 对话归 DSH 组', () => {
  const list = activeConversationsFromApps([{ id: 'codex', name: 'Codex', running: true,
    conversations: [
      { id: 'x1', title: 'DSH · 问候', sourceApp: 'codex', updatedMs: NOW - 1000 },
      { id: 'x2', title: '修 checkout', sourceApp: 'codex', updatedMs: NOW - 2000 }] }], { now: NOW });
  assert.equal(list.find(c => c.conversationId === 'x1').appId, 'dsh');
  assert.equal(list.find(c => c.conversationId === 'x1').classifiedBy, 'title-prefix');
  assert.equal(list.find(c => c.conversationId === 'x2').appId, 'codex');
});

// Screenshot repro: DSH window open, its threads ("DSH · 问候" running)
// are in the Codex session index; Codex process detected, DSH not.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-classify-'));
const mk = (rel, text, mtimeMs) => {
  const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  if (mtimeMs) fs.utimesSync(f, new Date(mtimeMs), new Date(mtimeMs));
  return f;
};
mk('.dsh-beta/profiles/app/providers.json', JSON.stringify({ providers: [
  { name: 'omini-demo', baseUrl: 'https://omini.example/v1', model: 'gpt-demo-astra' }] }));
mk('.codex/config.toml', 'model = "gpt-demo-astra"\nmodel_provider = "tp"\n\n[model_providers.tp]\nbase_url = "https://third.example/v1"\nwire_api = "responses"\n');
mk('.codex/session_index.jsonl', [
  { id: 't1', thread_name: 'DSH · 问候', updated_at: new Date(NOW - 30000).toISOString() },
  { id: 't2', thread_name: 'DSH · 续接 agent-gateway v0.6.0 开发任务', updated_at: new Date(NOW - 3600000).toISOString() },
  { id: 't3', thread_name: 'DSH · 根据提示文件开始任务', updated_at: new Date(NOW - 7200000).toISOString() },
  { id: 't4', thread_name: 'Codex 自己的任务', updated_at: new Date(NOW - 7200000).toISOString() },
].map(j => JSON.stringify(j)).join('\n') + '\n', NOW - 30000);

await check('截图回归: DSH 对话不进 Codex 组, 自动选中 DSH + DSH 供应商配置', async () => {
  const d = await discoverApps({ home, now: NOW, platform: 'win32', processList: [
    { pid: 61, name: 'Codex', title: 'Codex', args: '' },
    { pid: 62, name: 'msedge', title: 'agent-gateway', args: 'msedge --app=http://127.0.0.1:57322' }] });
  const dshConvs = d.activeConversations.filter(c => c.title.startsWith('DSH'));
  assert.equal(dshConvs.length, 3);
  assert.ok(dshConvs.every(c => c.appId === 'dsh'), 'all DSH threads under DSH');
  assert.ok(!d.activeConversations.some(c => c.appId === 'codex' && c.title.startsWith('DSH')),
    'none in Codex group');
  assert.equal(d.autoSelectConversation.appId, 'dsh');
  assert.equal(d.autoSelectConversation.title, 'DSH · 问候');
  assert.equal(d.autoSelectId, 'dsh');
  const dsh = d.running.find(a => a.id === 'dsh');
  assert.ok(dsh, 'DSH entry promoted to running');
  assert.ok(dsh.profiles.some(p => p.baseUrl === 'https://omini.example/v1'),
    'provider profile read from DSH config');
  assert.ok(dsh.conversations.some(c => c.title === 'DSH · 问候'));
  const codex = d.running.find(a => a.id === 'codex');
  assert.ok(!codex.conversations.some(c => c.title.startsWith('DSH')),
    'moved out of Codex conversation list');
});

await check('网关 API: 模型匹配的实时请求不抢索引来源的 DSH 自动选中', async () => {
  const c = structuredClone(defaultConfig);
  c.port = 0; c.panelToken = 'test-token'; c.connections = [];
  c.models = [{ name: 'gpt-demo-astra', upstreamModel: 'gpt-demo-astra', protocol: 'chat',
    baseUrl: 'https://omini.example/v1', enabled: true }];
  const { server, state } = createGateway(c, { discover: { home, now: NOW, platform: 'win32',
    processList: [{ pid: 71, name: 'Codex', title: 'Codex', args: '' }] } });
  state.conversations.set('live-model', { id: 'live-model', agent: 'unknown',
    model: 'gpt-demo-astra', requests: 1, lastAt: Date.now(), archived: false });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  c.port = server.address().port;
  try {
    const d = await (await fetch(`http://127.0.0.1:${c.port}/__panel/api/wizard`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-panel-token': 'test-token' },
      body: JSON.stringify({ action: 'discover' }) })).json();
    assert.ok(d.activeConversations.filter(x => x.title.startsWith('DSH'))
      .every(x => x.appId === 'dsh'));
    assert.equal(d.autoSelectConversation.appId, 'dsh');
    assert.equal(d.autoSelectId, 'dsh');
  } finally { server.close(); }
});

check('面板分组兜底校正: groupWizardActive 按标题前缀改归 DSH', () => {
  const src = panel.slice(panel.indexOf('function groupWizardActive(list){'),
    panel.indexOf('function renderWizardActive(){'));
  const group = new Function('wizardDiscovery', 'S', 'wizardApps',
    src + ';return groupWizardActive;')({ connections: [] }, null,
    () => [{ id: 'codex', running: true }, { id: 'dsh', running: true }]);
  const list = [
    { appId: 'codex', appName: 'Codex', conversationId: 't1', title: 'DSH · 问候', state: 'running', running: true, updatedMs: 300 },
    { appId: 'codex', appName: 'Codex', conversationId: 't4', title: 'Codex 自己的任务', state: 'idle', running: false, updatedMs: 100 }];
  const groups = group(list);
  assert.equal(groups[0].appId, 'dsh');
  assert.equal(groups[0].items[0].c.title, 'DSH · 问候');
  assert.equal(list[0].appId, 'dsh', 'item corrected for select/connect');
  assert.equal(groups.find(g => g.appId === 'codex').total, 1);
});

check('版本 0.8.10', () => {
  const c = structuredClone(defaultConfig);
  assert.equal(createGateway(c).stats().version, '0.8.10');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '0.8.10');
});
fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${passed} connect-classify tests passed`);
