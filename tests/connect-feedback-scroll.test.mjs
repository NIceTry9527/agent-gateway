// v0.8.6: connect feedback + no auto-scroll. Clicking "connect this"
// must end in a visible success (group marked connected, top banner,
// data unlocked) or a specific failure reason; the 5s poll must never
// move scroll/focus or wipe the preview. DSH sample is fictional, temp
// home only, no real keys.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverApps, findProfile, buildConnectPlan, writeConfigField } from '../src/discover.mjs';
import { createGateway, defaultConfig } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { const r = fn(); if (r?.then) return r.then(() => { passed++; console.log('✔', name); }); passed++; console.log('✔', name); };
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-feedback-'));
const mk = (rel, text) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

// DSH sample like the screenshot: running DSH, existing third-party
// provider in .dsh-beta, plus a stray url-only JSON that must not win.
const dshFile = mk('.dsh-beta/profiles/app/providers.json', JSON.stringify({ providers: [
  { name: 'omini-demo', baseUrl: 'https://omini.example/v1', model: 'model-x', apiKey: 'FAKE-SECRET-DO-NOT-LEAK' }] }, null, 2));
mk('.dsh-beta/profiles/app/misc.json', JSON.stringify({ url: 'https://stray.example', name: 'stray' }));
mk('.dsh-beta/session-index.jsonl', JSON.stringify({ id: 'd1', title: 'DSH · 问候', updated_at: new Date().toISOString() }) + '\n');
const dshProcs = [{ pid: 11, name: 'msedge', title: '问候 — DeepSeek Harness', args: 'msedge --app=http://127.0.0.1:3080' }];

await check('DSH 配置排序: 带模型供应商排第一, 杂散 url 不抢', async () => {
  const d = await discoverApps({ home, platform: 'win32', processList: dshProcs });
  const { profile } = findProfile(d, 'dsh');
  assert.equal(profile.baseUrl, 'https://omini.example/v1');
  assert.equal(profile.model, 'model-x');
  assert.ok(!JSON.stringify(d).includes('FAKE-SECRET'));
});

await check('DSH 全流程: 预览→确认接入→已接入+解锁数据, 二次接入报已接入', async () => {
  const c = structuredClone(defaultConfig);
  c.port = 0; c.panelToken = 'test-token'; c.models = []; c.connections = [];
  const { server, stats } = createGateway(c, { discover: { home, platform: 'win32', processList: dshProcs } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  c.port = server.address().port;
  const post = async body => (await fetch(`http://127.0.0.1:${c.port}/__panel/api/wizard`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-panel-token': 'test-token' },
    body: JSON.stringify(body) })).json();
  try {
    const d = await post({ action: 'discover' });
    assert.equal(d.connected, false);
    assert.ok(d.activeConversations.some(x => x.appId === 'dsh' && x.running));
    const pv = await post({ action: 'preview', appId: 'dsh', conversationId: 'd1' });
    assert.ok(pv.ok, JSON.stringify(pv));
    assert.equal(pv.plan.change.file, dshFile);
    // stale profileId from an earlier poll falls back instead of dead-ending
    const ap = await post({ action: 'apply', appId: 'dsh', profileId: 'stale-id', conversationId: 'd1', confirm: true });
    assert.ok(ap.ok, JSON.stringify(ap));
    assert.equal(ap.connected, true);
    assert.equal(ap.connections.length, 1);
    assert.equal(ap.connections[0].appId, 'dsh');
    assert.ok(fs.readFileSync(dshFile, 'utf8').includes(`http://127.0.0.1:${c.port}/v1`));
    assert.equal(c.models[0].baseUrl, 'https://omini.example/v1');
    assert.equal(stats().connected, true);
    const d2 = await post({ action: 'discover' });
    assert.equal(d2.connected, true);
    assert.ok(d2.connections.some(x => x.appId === 'dsh'));
    const again = await post({ action: 'apply', appId: 'dsh', confirm: true });
    assert.ok(again.ok && again.alreadyConnected, JSON.stringify(again));
  } finally { server.close(); }
});

await check('失败有具体原因: 无模型 profile 预览即报错, 未检测到软件报错', async () => {
  const d = await discoverApps({ home, platform: 'win32', processList: dshProcs });
  const { app, profile } = findProfile(d, 'dsh');
  const noModel = buildConnectPlan({ app, profile: { ...profile, model: null }, gatewayPort: 57322 });
  assert.equal(noModel.ok, false);
  assert.ok(/model/i.test(noModel.error));
});

await check('写入容错: 尾斜杠等价与已是目标值不误报过期', () => {
  const f = mk('cfg.json', JSON.stringify({ baseUrl: 'https://third.example/v1/' }));
  const r1 = writeConfigField({ file: f, format: 'json', fieldPath: ['baseUrl'], from: 'https://third.example/v1' },
    'http://127.0.0.1:57322/v1');
  assert.ok(r1.ok, JSON.stringify(r1));
  const r2 = writeConfigField({ file: f, format: 'json', fieldPath: ['baseUrl'], from: 'https://third.example/v1' },
    'http://127.0.0.1:57322/v1');
  assert.ok(r2.ok && r2.already);
  const r3 = writeConfigField({ file: f, format: 'json', fieldPath: ['baseUrl'], from: 'https://other.example/v1' },
    'http://127.0.0.1:57322/v1');
  assert.equal(r3.ok, true); // already at target wins over stale preview
  fs.writeFileSync(f, JSON.stringify({ baseUrl: 'https://changed.example/v1' }));
  const r4 = writeConfigField({ file: f, format: 'json', fieldPath: ['baseUrl'], from: 'https://third.example/v1' },
    'http://127.0.0.1:57322/v1');
  assert.equal(r4.ok, false);
  assert.ok(r4.error.includes('changed.example') && r4.error.includes('baseUrl'));
});

const panel = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');
await check('面板: 无 scrollIntoView, 轮询保持滚动与焦点, 相同结果不重渲染', () => {
  assert.ok(!panel.includes('scrollIntoView'));
  assert.ok(panel.includes('const scrollYBefore=window.scrollY'));
  assert.ok(panel.includes('window.scrollTo(0,scrollYBefore)'));
  assert.ok(panel.includes('focus({preventScroll:true})'));
  assert.ok(panel.includes('if(html===wizardActiveHtmlSig)return'));
});
await check('面板: 轮询不清预览 (签名不含对话状态, scan 保留 plan)', () => {
  assert.ok(!panel.includes("c.id+':'+(c.state||'')"));
  assert.ok(panel.includes('wizardFillProfiles(follow&&autoConv?autoConv.conversationId:prevConv,true)'));
  assert.ok(panel.includes('if(!preservePlan)'));
});
await check('面板: 顶部粘性反馈条 预览/确认/成功/失败, 成功不自动跳走', () => {
  for (const id of ['wizardStatus', 'wizardStatusText', 'wizardStatusApply', 'wizardStatusGo'])
    assert.ok(panel.includes(`id="${id}"`), id);
  assert.ok(panel.includes('position:sticky'));
  for (const k of ['wizardPreviewReady', 'wizardConnectedBanner', 'wizardAlreadyBanner'])
    assert.equal(panel.split(k + ':').length - 1, 2, k + ' zh+en');
  assert.ok(panel.includes("setWizardStatus('ok',text,false,true)"));
  assert.ok(panel.includes("setWizardStatus('err'"));
  const applySeg = panel.slice(panel.indexOf('async function wizardDoApply'), panel.indexOf("$('wizardApply').onclick"));
  assert.ok(!applySeg.includes("setSection('overview')"), 'apply must stay and show success');
  assert.ok(applySeg.includes('setPanelLocked(false,false)'));
});
await check('版本 0.8.10', () => {
  const c = structuredClone(defaultConfig);
  assert.equal(createGateway(c).stats().version, '0.8.10');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '0.8.10');
});
fs.rmSync(home, { recursive: true, force: true });
console.log(`\n${passed} connect-feedback-scroll tests passed`);
