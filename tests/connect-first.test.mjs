// v0.8.1: connect-first locked panel, auto scan/follow of running
// conversations (all listed), desktop icon. Mock process/config only.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverApps, classifyConversationActivity, activeConversationsFromApps,
  parseTimeMs } from '../src/discover.mjs';
import { createGateway, defaultConfig } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { const r = fn(); if (r?.then) return r.then(() => { passed++; console.log('✔', name); }); passed++; console.log('✔', name); };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
const NOW = Date.parse('2026-12-30T02:45:00Z');
const iso = ms => new Date(ms).toISOString();

// ---- Q1 connect first / locked ----
check('Q1 接入页签在最前, 数据页签默认 disabled, 接入区默认展开', () => {
  const tabs = [...panel.matchAll(/id="sectionTab-(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ['connect', 'overview', 'billing', 'insights', 'audit', 'optimize', 'settings']);
  assert.ok(panel.includes('id="sectionTab-overview" data-section="overview" aria-controls="section-overview" aria-selected="false" tabindex="-1" disabled'));
  assert.ok(!/<section class="section-panel" id="section-connect"[^>]*hidden/.test(panel));
  assert.ok(/<section class="section-panel" id="section-overview"[^>]*hidden/.test(panel));
  assert.ok(panel.includes('<body class="panel-locked">'), 'no data flash before stats');
  assert.ok(panel.includes('id="connectLockNote"'));
});
check('Q1 未接入锁定: setSection/setView 守卫, refresh 不渲染数据', () => {
  assert.ok(panel.includes("if(panelLocked&&name!=='connect')name='connect'"));
  assert.ok(panel.includes("if(panelLocked){setSection('connect',false);return}"));
  assert.ok(panel.includes('b.disabled=locked&&b.dataset.section!==\'connect\''));
  assert.ok(panel.includes('if(panelLocked){$(\'sub\').textContent='));
  assert.ok(panel.includes("const connected=S.connected===true||(S.connections||[]).length>0"));
});
check('Q1 接入成功解锁并显示成功 (v0.8.6 不自动跳走), 已接入直接解锁, 还原到零重新锁定', () => {
  assert.ok(panel.includes("setPanelLocked(false,false);await refresh();await scanWizard();"));
  assert.ok(panel.includes("setWizardStatus('ok',text,false,true)"));
  assert.ok(panel.includes('if(!lockChecked||connected===panelLocked)setPanelLocked(!connected,connected)'));
  assert.ok(panel.includes("else if(was&&goOverview)setSection('overview')"));
});
check('Q1 stats.connected 反映 connections 记录', async () => {
  const c = structuredClone(defaultConfig); c.connections = [];
  const g = createGateway(c);
  assert.equal(g.stats().connected, false);
  c.connections = [{ id: 'x', appId: 'codex' }];
  assert.equal(g.stats().connected, true);
  assert.equal(g.stats().version, '0.8.10');
});

// ---- Q2 activity classification ----
check('Q2 活动判定: 状态/窗口标题/刚更新=正在跑, 30分钟内=最近, 更久=空闲', () => {
  const base = { id: 'a', title: '修复结账 bug' };
  assert.equal(classifyConversationActivity({ ...base, status: 'running', updatedMs: NOW - 3600000 }, { now: NOW }).state, 'running');
  assert.equal(classifyConversationActivity({ ...base, updatedMs: NOW - 3600000 }, { now: NOW, windowTitle: 'Codex - 修复结账 bug' }).reason, 'window-title');
  assert.equal(classifyConversationActivity({ ...base, updatedMs: NOW - 60000 }, { now: NOW }).state, 'running');
  assert.equal(classifyConversationActivity({ ...base, updatedMs: NOW - 20 * 60000 }, { now: NOW }).state, 'recent');
  assert.equal(classifyConversationActivity({ ...base, updatedMs: NOW - 3 * 3600000 }, { now: NOW }).state, 'idle');
  assert.equal(classifyConversationActivity({ ...base, status: 'running', updatedMs: NOW }, { now: NOW, appRunning: false }).state, 'idle');
  assert.equal(parseTimeMs(1760000000), 1760000000000);
  assert.equal(parseTimeMs('2026-12-30T02:45:00Z'), NOW);
});
check('Q2 多个对话全部列出, 正在跑排前', () => {
  const apps = [
    { id: 'codex', name: 'Codex', running: true, windowTitle: '', conversations: [
      { id: 'c1', title: '旧对话', updatedMs: NOW - 3 * 3600000 },
      { id: 'c2', title: '正在改的', updatedMs: NOW - 30000 }] },
    { id: 'dsh', name: 'DSH', running: true, windowTitle: 'DSH - 写周报', conversations: [
      { id: 'd1', title: '写周报', updatedMs: NOW - 3600000 },
      { id: 'd2', title: '查资料', updatedMs: NOW - 10 * 60000 }] }];
  const list = activeConversationsFromApps(apps, { now: NOW });
  assert.equal(list.length, 4);
  assert.deepEqual(list.filter(c => c.running).map(c => c.conversationId).sort(), ['c2', 'd1']);
  assert.equal(list[0].state, 'running');
  assert.equal(list.at(-1).conversationId, 'c1');
});

// ---- Q2 discover integration (mock home/processes) ----
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-connect-first-'));
const mk = (rel, text) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
mk('.codex/config.toml', 'model = "gpt-demo-1"\nmodel_provider = "tp"\n\n[model_providers.tp]\nbase_url = "https://third.example/v1"\nwire_api = "responses"\n');
mk('.codex/session_index.jsonl', [
  { id: 't-old', thread_name: '旧任务', updated_at: iso(NOW - 5 * 3600000) },
  { id: 't-live', thread_name: '正在跑的任务', updated_at: iso(NOW - 45000) },
  { id: 't-recent', thread_name: '刚聊完', updated_at: iso(NOW - 12 * 60000) },
].map(x => JSON.stringify(x)).join('\n') + '\n');
mk('.dsh-beta/profiles/app/providers.json', JSON.stringify({ providers: [
  { name: 'demo', baseUrl: 'https://omini.example/v1', model: 'model-x' }] }));
mk('.dsh-beta/session-index.jsonl', JSON.stringify(
  { id: 'd-live', title: 'DSH 并行任务', status: 'running', updated_at: iso(NOW - 3600000) }) + '\n');
const procs = [
  { pid: 1, name: 'Codex', title: 'Codex', args: '' },
  { pid: 2, name: 'node', title: 'DeepSeek Harness', args: '' }];

await check('Q2 discover: 自动扫描选正在跑对话, 多个全列, scannedAt', async () => {
  const d = await discoverApps({ home, platform: 'win32', processList: procs, now: NOW });
  assert.equal(d.scannedAt, NOW);
  assert.equal(d.activeConversations.length, 4);
  assert.deepEqual(d.runningConversations.map(c => c.conversationId).sort(), ['d-live', 't-live']);
  assert.equal(d.autoSelectConversation.conversationId, 't-live');
  assert.equal(d.autoSelectId, 'codex');
  const codex = d.running.find(a => a.id === 'codex');
  assert.equal(codex.conversations[0].id, 't-live', 'conversations sorted newest first');
  assert.equal(codex.conversations[0].state, 'running');
});
await check('Q2 网关 API: discover 带 connected/runningConversations/live 合并', async () => {
  const c = structuredClone(defaultConfig);
  c.port = 0; c.panelToken = 'test-token'; c.models = []; c.connections = [];
  const { server, state } = createGateway(c, { discover: { home, platform: 'win32', processList: procs, now: NOW } });
  state.conversations.set('gw-live', { id: 'gw-live', agent: 'codex', model: 'm', lastAt: Date.now() - 1000, requests: 3, archived: false });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  c.port = server.address().port;
  try {
    const d = await (await fetch(`http://127.0.0.1:${c.port}/__panel/api/wizard`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-panel-token': 'test-token' },
      body: JSON.stringify({ action: 'discover' }) })).json();
    assert.ok(d.ok);
    assert.equal(d.connected, false);
    assert.ok(d.activeConversations.some(x => x.conversationId === 'gw-live' && x.running && x.source === 'gateway'));
    assert.ok(d.runningConversations.length >= 3);
    const stats = await (await fetch(`http://127.0.0.1:${c.port}/__panel/api/stats`,
      { headers: { 'x-panel-token': 'test-token' } })).json();
    assert.equal(stats.connected, false);
  } finally { server.close(); }
});
check('Q2 面板: 打开接入自动扫描+5秒轮询+自动跟随+逐个接入按钮', () => {
  assert.ok(panel.includes('startWizardPolling'));
  assert.ok(panel.includes("setInterval(()=>{if(section==='connect')scanWizard()},5000)"));
  assert.ok(panel.includes('id="wizardAutoFollow" checked'));
  assert.ok(panel.includes('id="wizardActiveList"'));
  assert.ok(panel.includes('data-connect-active'));
  assert.ok(panel.includes('wizardManualPickAt'));
  assert.ok(panel.includes("setSection('connect',false);refresh()"), 'initial load lands on connect');
});
fs.rmSync(home, { recursive: true, force: true });

// ---- Q3 icon ----
check('Q3 icon.ico 存在于 cmd 同目录, 多尺寸 PNG-in-ICO', () => {
  const ico = fs.readFileSync(path.join(ROOT, 'icon.ico'));
  assert.ok(fs.existsSync(path.join(ROOT, 'Agent Gateway.cmd')));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 6, `count ${count}`);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    sizes.push(ico[o] === 0 ? 256 : ico[o]);
    const bytes = ico.readUInt32LE(o + 8), off = ico.readUInt32LE(o + 12);
    assert.equal(ico.subarray(off, off + 4).toString('hex'), '89504e47', 'PNG signature');
    assert.ok(off + bytes <= ico.length);
  }
  for (const s of [16, 32, 48, 256]) assert.ok(sizes.includes(s), `size ${s}`);
});
check('Q3 create-shortcut.ps1 设置 IconLocation=icon.ico 并删旧快捷方式刷图标', () => {
  const ps1 = fs.readFileSync(path.join(ROOT, 'create-shortcut.ps1'), 'utf8');
  assert.ok(ps1.includes("Join-Path $root 'icon.ico'"));
  assert.ok(ps1.includes('$link.IconLocation = "$icon,0"'));
  assert.ok(ps1.includes('Remove-Item $linkPath'));
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/make-icon.py')));
});

console.log(`\n${passed} connect-first tests passed`);
