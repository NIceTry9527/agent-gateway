// v0.8.0: feature-switch help (bilingual, searchable) + wizard auto-select
// of the app currently calling models. All mock/local.
import assert from 'node:assert';
import fs from 'node:fs';
import { clientNameOf, activeClients, CLIENT_CANDIDATES, softwareOf } from '../src/clients.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const panel = fs.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
const FEATURES = ['failover','concurrency','metrics','panel','prefixAudit','outputLimit','compression','toolTrim','dynamicPostpone','toolSort','cacheAffinity','keepalive','budget','notifications','charts','statusline','billing','suggestions','quota','insights','promptOptimizer','splitter','modelList','gemini','ollama','softwareStats','localCheck','browserCors'];

check('help: 28 个开关中英说明齐全', () => {
  for (const k of FEATURES) {
    const hits = [...panel.matchAll(new RegExp(`help_${k}:`, 'g'))].length;
    assert.equal(hits, 2, k);
  }
});
check('help: 说明含用途/开/关/默认', () => {
  assert.ok(panel.includes('默认：开') && panel.includes('Default: on'));
  assert.ok(panel.includes('开：') && panel.includes('On:'));
});
check('help: ? 按钮 + 悬停 title + 弹窗', () => {
  assert.ok(panel.includes('data-feat-help'));
  assert.ok(panel.includes('featHelpDlg'));
  assert.ok(panel.includes("title=\"${(I18N[lang]['help_'+k]"));
});
check('help: 设置区可搜索说明列表', () => {
  assert.ok(panel.includes('id="featHelpSearch"') && panel.includes('id="featHelpList"'));
  assert.ok(panel.includes('renderFeatHelp'));
});
check('clientNameOf: 头优先、UA 产品名、浏览器兜底', () => {
  assert.equal(clientNameOf({ 'x-client-name': 'Chatbox' }), 'Chatbox');
  assert.equal(clientNameOf({ 'user-agent': 'Codex/1.0' }), 'Codex');
  assert.equal(clientNameOf({ 'user-agent': 'Mozilla/5.0 Chrome/120' }), 'Browser');
  assert.equal(clientNameOf({}), null);
});
check('clientNameOf: 清洗与截断', () => {
  const n = clientNameOf({ 'x-client-name': '<script>' + 'x'.repeat(80) });
  assert.ok(!n.includes('<') && n.length <= 48);
});
check('activeClients: 最近优先、协议归一、过期排除', () => {
  const now = Date.now();
  const recs = [
    { at: now - 1000, software: 'chat', client: 'Chatbox', protocol: 'chat', model: 'm1' },
    { at: now - 500, software: 'agent', client: 'Codex', protocol: 'responses', model: 'm2' },
    { at: now - 40 * 60000, software: 'ide', client: 'Cursor', protocol: 'chat', model: 'm1' },
    { at: now - 100, software: 'chat', client: 'OllamaApp', protocol: 'ollama-chat', model: 'm3' },
  ];
  const act = activeClients(recs, now);
  assert.equal(act.length, 3);
  assert.equal(act[0].client, 'OllamaApp');
  assert.equal(act[0].protocol, 'ollama');
  assert.equal(act.find(a => a.client === 'Codex').protocol, 'chat');
});
check('candidates: 候选含协议与类别', () => {
  assert.ok(CLIENT_CANDIDATES.length >= 8);
  for (const c of CLIENT_CANDIDATES) assert.ok(['chat','anthropic','gemini','ollama'].includes(c.protocol), c.id);
});
check('wizard: 识别正在跑的软件 + 现有配置/对话 + 预览/还原 UI', () => {
  for (const id of ['wizardAuto','wizardCandidate','wizardCopy','wizardRunning','wizardProfile',
    'wizardConversation','wizardPreview','wizardApply','wizardRestore','wizardManualBase','wizardUpstreamSave'])
    assert.ok(panel.includes(`id="${id}"`), id);
  assert.ok(panel.includes("action:'discover'"));
  assert.ok(panel.includes('wizardNoneRunning'));
});
check('wizard: 明示订阅/不能改地址无法接入', () => {
  assert.ok(panel.includes('订阅登录、不能改接口地址的软件无法接入'));
});
check('softwareOf 不回归', () => {
  assert.equal(softwareOf({ 'user-agent': 'Chatbox/1.0' }), 'chat');
});
console.log(`\n${passed} feature-help-wizard tests passed`);
