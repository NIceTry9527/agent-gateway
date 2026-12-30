// v0.8.3: connect page groups running/recent conversations by software
// (DSH / Codex / Orca / ...) with collapsible group headers showing
// software name, running count and connection status. Panel-string checks
// plus a behavioural run of the grouping helper extracted from panel.html.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');

check('分组容器与组头样式: app-group / head / body 网格, 折叠隐藏组体', () => {
  assert.ok(panel.includes('.app-group{'));
  assert.ok(panel.includes('.app-group-head{'));
  assert.ok(panel.includes('.app-group-body{display:grid'));
  assert.ok(panel.includes('.app-group.collapsed .app-group-body{display:none}'));
  assert.ok(panel.includes('#wizardActiveList{display:flex;flex-direction:column'));
});

check('组头显示软件名+正在跑数量+总数+接入状态+运行标签', () => {
  assert.ok(panel.includes('data-app-group="${escHtml(g.key)}"'));
  assert.ok(panel.includes('class="app-name"') && panel.includes("t('wizardGatewayLive')"));
  assert.ok(panel.includes("t('wizardGroupRunning',{n:g.running})"));
  assert.ok(panel.includes("t('wizardGroupTotal',{n:g.total})"));
  assert.ok(panel.includes("t(g.connected?'wizardGroupConnected':'wizardGroupNotConnected')"));
  assert.ok(panel.includes("t('wizardRunningTag')"));
});

check('可折叠展开: aria-expanded, 状态跨轮询保留, 自动跟随展开目标组', () => {
  assert.ok(panel.includes('data-group-toggle="${escHtml(g.key)}"'));
  assert.ok(panel.includes('aria-expanded="${!collapsed}"'));
  assert.ok(panel.includes('let wizardGroupCollapsed={}'));
  assert.ok(panel.includes('wizardGroupCollapsed[key]=willCollapse'));
  assert.ok(panel.includes("el.setAttribute('aria-expanded',String(!willCollapse))"));
  assert.ok(panel.includes('delete wizardGroupCollapsed[autoConv.appId]'));
});

check('自动跟随/多对话/接入按钮保留: data-active 与 data-connect-active 原索引', () => {
  assert.ok(panel.includes('id="wizardAutoFollow" checked'));
  assert.ok(panel.includes('data-active="${i}"'));
  assert.ok(panel.includes('data-connect-active="${i}"'));
  assert.ok(panel.includes("t('wizardConnectThis')"));
  assert.ok(panel.includes('wizardSelectAppConv(c.appId,c.conversationId,true)'));
  assert.ok(panel.includes("setInterval(()=>{if(section==='connect')scanWizard()},5000)"));
});

check('双语分组文案齐全', () => {
  for (const k of ['wizardGroupRunning', 'wizardGroupTotal', 'wizardGroupConnected',
    'wizardGroupNotConnected', 'wizardGroupToggle'])
    assert.equal(panel.split(k + ':').length - 1, 2, k + ' zh+en');
  assert.ok(panel.includes('按软件分组'));
  assert.ok(panel.includes('grouped by software'));
});

// Behavioural: run groupWizardActive extracted from the panel script.
const src = panel.slice(panel.indexOf('function groupWizardActive(list){'), panel.indexOf('function renderWizardActive(){'));
const make = (discovery, apps) => new Function('wizardDiscovery', 'S', 'wizardApps',
  src + ';return groupWizardActive;')(discovery, null, () => apps);

check('分组逻辑: 按软件归组, 正在跑多的组排前, 接入状态正确', () => {
  const list = [
    { appId: 'codex', appName: 'Codex', conversationId: 'c1', title: 'a', state: 'idle', running: false, updatedMs: 100 },
    { appId: 'dsh', appName: 'DSH', conversationId: 'd1', title: 'b', state: 'running', running: true, updatedMs: 300 },
    { appId: 'codex', appName: 'Codex', conversationId: 'c2', title: 'c', state: 'running', running: true, updatedMs: 200 },
    { appId: 'orca', appName: 'Orca', conversationId: 'o1', title: 'd', state: 'recent', running: false, updatedMs: 400 },
    { appId: 'dsh', appName: 'DSH', conversationId: 'd2', title: 'e', state: 'running', running: true, updatedMs: 250 }];
  const group = make({ connections: [{ appId: 'dsh' }] },
    [{ id: 'dsh', running: true }, { id: 'codex', running: true }, { id: 'orca', running: false }]);
  const groups = group(list);
  assert.deepEqual(groups.map(g => g.appName), ['DSH', 'Codex', 'Orca']);
  assert.equal(groups[0].running, 2); assert.equal(groups[0].total, 2);
  assert.equal(groups[0].connected, true); assert.equal(groups[0].appRunning, true);
  assert.equal(groups[1].running, 1); assert.equal(groups[1].total, 2);
  assert.equal(groups[1].connected, false);
  assert.equal(groups[2].running, 0); assert.equal(groups[2].appRunning, false);
  // original flat indices preserved for connect buttons
  assert.deepEqual(groups[1].items.map(x => x.i), [0, 2]);
});

check('分组逻辑: 无 appId 的网关实时对话单独成组不丢失, unknown 归为 gateway-live', () => {
  const group = make({ connections: [] }, []);
  const groups = group([
    { appId: null, appName: 'codex', conversationId: 'gw1', title: 'live', state: 'running', running: true, updatedMs: 10 },
    { appId: null, appName: 'unknown', conversationId: 'gw2', title: 'live2', state: 'running', running: true, updatedMs: 20 }]);
  assert.equal(groups.length, 2);
  assert.ok(groups.some(g => g.key === 'gateway-live' && g.appName === 'gateway-live'));
  assert.ok(!groups.some(g => g.appName === 'unknown'));
  assert.equal(groups.find(g => g.appName === 'codex').connected, false);
});

console.log(`\n${passed} panel-groups tests passed`);
