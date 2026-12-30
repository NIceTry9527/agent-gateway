// v0.8.10 full-flow end-to-end test: connect -> monitor -> billing ->
// insights -> audit -> optimizer/splitter -> feature toggles -> restore,
// in one continuous scenario.
//
// The upstream is a LOCAL MOCK simulating the Ant MaaS provider with
// model deepseek-v4.1-flash-1214. No real model is ever called, no real
// quota is used, and the pre-send audit is exercised only with mock
// samples (it stays off by default). DSH/Codex configs are fictional
// samples in a temp home; no real software config is touched.
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway, defaultConfig } from '../src/gateway.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = 'deepseek-v4.1-flash-1214'; // mock Ant MaaS model name
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log('✔', name); };
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---------- mock Ant MaaS upstream (loopback only) ----------
const USAGE = { input: 1000, cached: 400, output: 100, cost: 0.00242 };
const seen = [];
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* keep {} */ }
    seen.push({ url: req.url, headers: req.headers, raw, body });
    const text = JSON.stringify(body);
    const head = { 'x-mock-upstream': 'ant-maas-mock', via: '1.1 mock-proxy', 'x-forwarded-for': '198.51.100.7' };
    if (text.includes('MOCK-UPSTREAM-ERROR')) {
      res.writeHead(400, { 'content-type': 'application/json', 'x-request-id': 'mock-req-err', ...head });
      return res.end(JSON.stringify({ error: { message: 'mock upstream bad request', type: 'invalid_request_error', code: 'mock_bad' } }));
    }
    if (req.url.endsWith('/responses')) {
      const usage = { input_tokens: USAGE.input, input_tokens_details: { cached_tokens: USAGE.cached },
        output_tokens: USAGE.output, cost: USAGE.cost };
      const response = { id: 'resp_mock', object: 'response', model: MODEL, status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'mock-responses-ok' }] }],
        output_text: 'mock-responses-ok', usage };
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', ...head });
        res.write('event: response.output_text.delta\ndata: ' + JSON.stringify(
          { type: 'response.output_text.delta', delta: 'mock-responses-ok' }) + '\n\n');
        return res.end('event: response.completed\ndata: ' + JSON.stringify(
          { type: 'response.completed', response }) + '\n\n');
      }
      res.writeHead(200, { 'content-type': 'application/json', ...head });
      return res.end(JSON.stringify(response));
    }
    if (req.url.endsWith('/messages')) { // Anthropic-shaped upstream (fallback)
      res.writeHead(200, { 'content-type': 'application/json', ...head });
      return res.end(JSON.stringify({ id: 'msg_mock', type: 'message', role: 'assistant', model: MODEL,
        content: [{ type: 'text', text: 'mock-anthropic-ok' }], stop_reason: 'end_turn',
        usage: { input_tokens: USAGE.input - USAGE.cached, cache_read_input_tokens: USAGE.cached,
          output_tokens: USAGE.output, cost: USAGE.cost } }));
    }
    // default: OpenAI Chat shape
    const usage = { prompt_tokens: USAGE.input, prompt_tokens_details: { cached_tokens: USAGE.cached },
      completion_tokens: USAGE.output, cost: USAGE.cost };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', ...head });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'mock-' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'chat-ok' } }] }) + '\n\n');
      return res.end('data: ' + JSON.stringify(
        { choices: [{ delta: {}, finish_reason: 'stop' }], usage }) + '\n\ndata: [DONE]\n\n');
    }
    res.writeHead(200, { 'content-type': 'application/json', ...head });
    res.end(JSON.stringify({ id: 'chatcmpl-mock', object: 'chat.completion', model: MODEL,
      choices: [{ index: 0, message: { role: 'assistant', content: 'mock-chat-ok' }, finish_reason: 'stop' }],
      usage }));
  });
});
await new Promise(r => mock.listen(0, '127.0.0.1', r));
const mockBase = `http://127.0.0.1:${mock.address().port}/v1`;

// ---------- fictional DSH / Codex home ----------
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fullflow-'));
const mk = (rel, text) => {
  const f = path.join(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
const nowIso = new Date().toISOString();
const dshFile = mk('.dsh-beta/profiles/app/providers.json', JSON.stringify({ providers: [
  { name: 'ant-maas-mock', baseUrl: mockBase, model: MODEL, apiKey: 'FAKE-KEY-DO-NOT-LEAK' }] }, null, 2) + '\n');
mk('.dsh-beta/session-index.jsonl',
  JSON.stringify({ id: 'dsh-conv-1', title: '全流程实测对话', updated_at: nowIso }) + '\n');
const codexFile = mk('.codex/config.toml',
  `model = "${MODEL}"\nmodel_provider = "antmaas"\n\n[model_providers.antmaas]\nname = "Ant MaaS (mock)"\nbase_url = "${mockBase}"\nwire_api = "responses"\n`);
mk('.codex/session_index.jsonl',
  JSON.stringify({ id: 'codex-conv-1', thread_name: 'Codex 全流程对话',
    updated_at: new Date(Date.now() - 60000).toISOString() }) + '\n');
const dshOriginal = fs.readFileSync(dshFile, 'utf8');
const codexOriginal = fs.readFileSync(codexFile, 'utf8');
const processList = [
  { pid: 11, name: 'node', title: '全流程实测对话 — DeepSeek Harness', args: 'node dsh-app.mjs --profile .dsh-beta' },
  { pid: 12, name: 'Codex', title: 'Codex', args: 'codex' },
];

const cfg = structuredClone(defaultConfig);
cfg.port = 0; cfg.panelToken = 'full-flow-token'; cfg.models = []; cfg.connections = [];
const gw = createGateway(cfg, { discover: { home, platform: 'win32', processList } });
await new Promise(r => gw.server.listen(0, '127.0.0.1', r));
cfg.port = gw.server.address().port;
const base = `http://127.0.0.1:${cfg.port}`;
const panelHtml = fs.readFileSync(path.join(ROOT, 'src/panel.html'), 'utf8');

const req = (p, { method = 'GET', body, headers = {}, panel = false } = {}) => fetch(base + p, {
  method, redirect: 'error',
  headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(panel ? { 'x-panel-token': cfg.panelToken } : {}), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const panelPost = async (p, body) => (await req(p, { method: 'POST', body, panel: true })).json();
const wizard = body => panelPost('/__panel/api/wizard', body);
const stats = async () => (await req('/__panel/api/stats', { panel: true })).json();
const setConfig = body => panelPost('/__panel/api/config', body);
const chat = (text, { headers = {}, stream = false } = {}) => req('/v1/chat/completions', {
  method: 'POST', headers,
  body: { model: MODEL, stream, messages: [{ role: 'user', content: text }] },
});
const rawPost = (p, headers, raw) => new Promise((resolve, reject) => {
  const r = http.request({ hostname: '127.0.0.1', port: cfg.port, path: p, method: 'POST', headers },
    res => { const c = []; res.on('data', x => c.push(x));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers,
        text: Buffer.concat(c).toString('utf8') })); });
  r.on('error', reject); r.end(raw);
});
const groupWizardActive = (discovery) => {
  const src = panelHtml.slice(panelHtml.indexOf('function groupWizardActive(list){'),
    panelHtml.indexOf('function renderWizardActive(){'));
  const apps = [...(discovery.running || []), ...(discovery.installed || [])];
  return new Function('wizardDiscovery', 'S', 'wizardApps', src + ';return groupWizardActive;')
    (discovery, null, () => apps)(structuredClone(discovery.activeConversations || []));
};

try {
  // ===== Phase A: panel locked, discovery, grouping, connect =====
  await check('版本 0.8.10: package / stats / statusline 同步', async () => {
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '0.8.10');
    assert.equal((await stats()).version, '0.8.10');
    assert.ok(fs.readFileSync(path.join(ROOT, 'src/statusline.mjs'), 'utf8').includes("version: '0.8.10'"));
  });

  await check('未接入锁定: stats.connected=false, 数据页签 disabled + 锁定提示', async () => {
    const s = await stats();
    assert.equal(s.connected, false);
    assert.deepEqual(s.connections, []);
    for (const sec of ['overview', 'billing', 'insights', 'audit', 'optimize', 'settings'])
      assert.ok(new RegExp(`id="sectionTab-${sec}"[^>]*disabled`).test(panelHtml), sec + ' tab disabled');
    assert.ok(panelHtml.includes('id="connectLockNote"'));
    assert.ok(panelHtml.includes('panel-locked') && panelHtml.includes('setPanelLocked'));
    const page = await (await req('/__panel', { panel: true })).text();
    assert.ok(page.includes('id="section-connect"'));
  });

  await check('面板分区/折叠/反馈条: 7 分区顺序, 5 个默认折叠区, 粘性反馈条', () => {
    const order = ['connect', 'overview', 'billing', 'insights', 'audit', 'optimize', 'settings']
      .map(s => panelHtml.indexOf(`data-section="${s}"`));
    assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), 'section order');
    const folds = [...panelHtml.matchAll(/<details class="wizard-fold"[^>]*>/g)].map(m => m[0]);
    assert.equal(folds.length, 5);
    assert.ok(folds.every(f => !f.includes(' open')), 'folds start collapsed');
    assert.ok(panelHtml.includes('id="wizardStatus"') && panelHtml.includes('id="wizardStatusApply"')
      && panelHtml.includes('id="wizardStatusGo"'), 'sticky feedback bar');
    assert.ok(panelHtml.includes('S.features.charts'), 'charts switch gates chart rendering');
  });

  let discovery;
  await check('接入发现: DSH/Codex 正在跑, 自动选中, 现有供应商/模型/协议读出, 密钥不出现', async () => {
    discovery = await wizard({ action: 'discover' });
    assert.equal(discovery.ok, true);
    assert.equal(discovery.connected, false);
    const ids = discovery.running.map(a => a.id);
    assert.ok(ids.includes('dsh') && ids.includes('codex'), ids.join(','));
    assert.equal(discovery.autoSelectId, 'dsh');
    assert.ok(discovery.scannedAt > 0);
    const dsh = discovery.running.find(a => a.id === 'dsh');
    const codex = discovery.running.find(a => a.id === 'codex');
    assert.equal(dsh.profiles[0].provider, 'ant-maas-mock');
    assert.equal(dsh.profiles[0].model, MODEL);
    assert.equal(dsh.profiles[0].protocol, 'chat');
    assert.equal(dsh.profiles[0].baseUrl, mockBase);
    assert.equal(codex.profiles[0].model, MODEL);
    assert.equal(codex.profiles[0].protocol, 'responses');
    assert.ok(discovery.activeConversations.some(c => c.appId === 'dsh' && c.running
      && c.title === '全流程实测对话'));
    assert.ok(discovery.activeConversations.some(c => c.appId === 'codex'
      && c.title === 'Codex 全流程对话'));
    assert.ok(!JSON.stringify(discovery).includes('FAKE-KEY-DO-NOT-LEAK'));
  });

  await check('按软件分组: DSH/Codex 各成组, 正在跑计数, 未接入状态', () => {
    const groups = groupWizardActive(discovery);
    const dsh = groups.find(g => g.appId === 'dsh');
    const codex = groups.find(g => g.appId === 'codex');
    assert.ok(dsh && codex, groups.map(g => g.key).join(','));
    assert.ok(dsh.running >= 1 && dsh.total >= 1);
    assert.equal(dsh.connected, false);
    assert.equal(codex.connected, false);
    assert.ok(!groups.some(g => g.appName === 'unknown'));
  });

  let dshPlan;
  await check('预览 DSH: 改哪个文件/字段, 上游保留蚂蚁 mock, 还原值, 预览不写文件', async () => {
    const pv = await wizard({ action: 'preview', appId: 'dsh', conversationId: 'dsh-conv-1' });
    assert.equal(pv.ok, true, JSON.stringify(pv));
    dshPlan = pv.plan;
    assert.equal(dshPlan.change.file, dshFile);
    assert.equal(dshPlan.change.from, mockBase);
    assert.equal(dshPlan.change.to, `http://127.0.0.1:${cfg.port}/v1`);
    assert.equal(dshPlan.upstream.baseUrl, mockBase);
    assert.equal(dshPlan.upstream.name, MODEL);
    assert.equal(dshPlan.upstream.protocol, 'chat');
    assert.equal(dshPlan.restore.value, mockBase);
    assert.equal(fs.readFileSync(dshFile, 'utf8'), dshOriginal, 'preview must not write');
  });

  await check('未确认不接入: apply 无 confirm 被拒, 文件不变', async () => {
    const r = await wizard({ action: 'apply', appId: 'dsh' });
    assert.equal(r.ok, false);
    assert.equal(fs.readFileSync(dshFile, 'utf8'), dshOriginal);
    assert.equal((await stats()).connected, false);
  });

  let dshConnection;
  await check('确认接入 DSH: 只改 baseUrl, 已接入状态, 数据解锁 (stats.connected)', async () => {
    const ap = await wizard({ action: 'apply', appId: 'dsh', conversationId: 'dsh-conv-1', confirm: true });
    assert.equal(ap.ok, true, JSON.stringify(ap));
    assert.equal(ap.connected, true);
    dshConnection = ap.connection;
    assert.equal(dshConnection.appId, 'dsh');
    assert.equal(dshConnection.model, MODEL);
    const after = fs.readFileSync(dshFile, 'utf8');
    assert.ok(after.includes(`http://127.0.0.1:${cfg.port}/v1`));
    assert.equal(after.replace(`http://127.0.0.1:${cfg.port}/v1`, mockBase), dshOriginal);
    const s = await stats();
    assert.equal(s.connected, true);
    assert.equal(s.connections.length, 1);
    assert.ok(cfg.models.some(m => m.name === MODEL && m.protocol === 'chat' && m.baseUrl === mockBase));
  });

  let codexConnection;
  await check('确认接入 Codex: TOML 只改 base_url, 同模型 chat/responses 两条上游并存', async () => {
    const pv = await wizard({ action: 'preview', appId: 'codex', conversationId: 'codex-conv-1' });
    assert.equal(pv.ok, true, JSON.stringify(pv));
    assert.equal(pv.plan.change.file, codexFile);
    assert.equal(pv.plan.change.field, 'model_providers.antmaas.base_url');
    assert.equal(pv.plan.upstream.protocol, 'responses');
    const ap = await wizard({ action: 'apply', appId: 'codex', conversationId: 'codex-conv-1', confirm: true });
    assert.equal(ap.ok, true, JSON.stringify(ap));
    codexConnection = ap.connection;
    const after = fs.readFileSync(codexFile, 'utf8');
    assert.ok(after.includes(`base_url = "http://127.0.0.1:${cfg.port}/v1"`));
    assert.equal(after.replace(`http://127.0.0.1:${cfg.port}/v1`, mockBase), codexOriginal);
    // Regression: connecting Codex (responses) must not overwrite the DSH
    // (chat) upstream entry for the same model name.
    const entries = cfg.models.filter(m => m.name === MODEL);
    assert.deepEqual(entries.map(m => m.protocol).sort(), ['chat', 'responses']);
    assert.ok(entries.every(m => m.baseUrl === mockBase));
    assert.equal((await stats()).connections.length, 2);
  });

  await check('已接入状态: discover 显示两条记录, 分组标已接入, 重复接入报已接入', async () => {
    discovery = await wizard({ action: 'discover' });
    assert.equal(discovery.connected, true);
    assert.deepEqual(discovery.connections.map(c => c.appId).sort(), ['codex', 'dsh']);
    const groups = groupWizardActive(discovery);
    assert.equal(groups.find(g => g.appId === 'dsh').connected, true);
    assert.equal(groups.find(g => g.appId === 'codex').connected, true);
    const again = await wizard({ action: 'apply', appId: 'dsh', confirm: true });
    assert.equal(again.ok, true);
    assert.equal(again.alreadyConnected, true);
  });

  // ===== Phase B: pricing, entrances, transparency, stats =====
  await check('配置单价/额度 (面板 config): 两条协议入口同价, stats 可见', async () => {
    const priced = ['chat', 'responses'].map(protocol => ({
      name: MODEL, upstreamModel: MODEL, protocol, baseUrl: mockBase, provider: 'ant-maas-mock',
      price: { input: 2, cached: 0.5, output: 8, ratio: 1 }, contextLimit: 128000,
      quota: { total: 10 } }));
    await setConfig({ models: priced });
    const s = await stats();
    assert.equal(s.models.length, 2);
    assert.ok(s.models.every(m => m.price.input === 2 && m.price.output === 8));
    assert.equal(s.connected, true, 'connections survive config save');
  });

  await check('/v1/models: 列表去重, 单查, 未知模型 OpenAI 式 404', async () => {
    const list = await (await req('/v1/models')).json();
    assert.deepEqual(list.data.map(m => m.id), [MODEL]);
    const one = await req('/v1/models/' + MODEL);
    assert.equal(one.status, 200);
    assert.equal((await one.json()).id, MODEL);
    const missing = await req('/v1/models/no-such-model');
    assert.equal(missing.status, 404);
    const err = await missing.json();
    assert.equal(err.error.type, 'invalid_request_error');
  });

  await check('OpenAI Chat 非流式 + 透明转发头: UA/自定义头/原密钥原样, 无网关/转发头', async () => {
    const before = seen.length;
    const r = await rawPost('/v1/chat/completions', {
      'content-type': 'application/json', 'user-agent': 'DSH-Mock/1.0 (DeepSeek Harness)',
      'x-session-id': 'full-dsh', 'x-custom-client': 'keep-me',
      authorization: 'Bearer mock-client-key', 'x-forwarded-for': '203.0.113.9',
      via: '1.1 client-proxy', 'x-gateway-trace': 'should-strip',
    }, JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: '你好,全流程' }] }));
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.text).choices[0].message.content, 'mock-chat-ok');
    const up = seen[before];
    assert.equal(up.url, '/v1/chat/completions');
    assert.equal(up.headers['user-agent'], 'DSH-Mock/1.0 (DeepSeek Harness)');
    assert.equal(up.headers['x-custom-client'], 'keep-me');
    assert.equal(up.headers.authorization, 'Bearer mock-client-key');
    for (const k of ['x-forwarded-for', 'via', 'x-gateway-trace', 'x-panel-token'])
      assert.ok(!(k in up.headers), k + ' must not reach upstream');
    assert.ok(!Object.keys(up.headers).some(h => h.startsWith('x-forwarded') || h.startsWith('x-gateway')));
    assert.equal(r.headers['x-mock-upstream'], 'ant-maas-mock', 'upstream custom header kept');
    assert.ok(!('via' in r.headers) && !('x-forwarded-for' in r.headers), 'response proxy headers stripped');
  });

  await check('OpenAI Chat 流式: SSE 分片 + usage + [DONE]', async () => {
    const r = await chat('流式你好', { stream: true, headers: { 'x-session-id': 'full-dsh', 'user-agent': 'DSH-Mock/1.0' } });
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.ok(text.includes('mock-') && text.includes('chat-ok'));
    assert.ok(text.includes('"prompt_tokens":1000'));
    assert.ok(text.includes('data: [DONE]'));
  });

  await check('OpenAI Responses 非流式: 原生 responses 上游, output_text', async () => {
    const before = seen.length;
    const r = await req('/v1/responses', { method: 'POST',
      headers: { 'x-session-id': 'full-codex', 'user-agent': 'Codex/1.0' },
      body: { model: MODEL, input: '你好 Codex' } });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.output_text, 'mock-responses-ok');
    assert.equal(seen[before].url, '/v1/responses', 'Codex traffic stays native responses');
  });

  await check('OpenAI Responses 流式: delta + completed 事件', async () => {
    const r = await req('/v1/responses', { method: 'POST',
      headers: { 'x-session-id': 'full-codex', 'user-agent': 'Codex/1.0' },
      body: { model: MODEL, input: '流式 Codex', stream: true } });
    const text = await r.text();
    assert.ok(text.includes('response.output_text.delta'));
    assert.ok(text.includes('mock-responses-ok'));
    assert.ok(text.includes('response.completed'));
  });

  await check('Anthropic 入口非流式: 转换到 chat 上游, Anthropic 响应形状', async () => {
    const r = await req('/v1/messages', { method: 'POST',
      headers: { 'anthropic-version': '2023-06-01', 'x-session-id': 'full-claude', 'user-agent': 'Claude Code/1.0' },
      body: { model: MODEL, max_tokens: 64, messages: [{ role: 'user', content: '你好 Claude' }] } });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.type, 'message');
    assert.equal(j.content[0].text, 'mock-chat-ok');
    assert.equal(j.stop_reason, 'end_turn');
    assert.equal(j.usage.output_tokens, USAGE.output);
  });

  await check('Anthropic 入口流式: message_start/text_delta/message_stop', async () => {
    const r = await req('/v1/messages', { method: 'POST',
      headers: { 'anthropic-version': '2023-06-01', 'x-session-id': 'full-claude' },
      body: { model: MODEL, max_tokens: 64, stream: true, messages: [{ role: 'user', content: '流式 Claude' }] } });
    const text = await r.text();
    assert.ok(text.includes('message_start') && text.includes('text_delta') && text.includes('message_stop'));
    assert.ok(text.includes('mock-'));
  });

  await check('Gemini 入口: generateContent + usageMetadata', async () => {
    const r = await req(`/v1beta/models/${MODEL}:generateContent`, { method: 'POST',
      headers: { 'user-agent': 'Obsidian/1.0' },
      body: { contents: [{ parts: [{ text: '你好 Gemini' }] }] } });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.candidates[0].content.parts[0].text, 'mock-chat-ok');
    assert.equal(j.candidates[0].finishReason, 'STOP');
    assert.equal(j.usageMetadata.promptTokenCount, USAGE.input);
    assert.equal(j.usageMetadata.candidatesTokenCount, USAGE.output);
  });

  await check('Gemini 入口流式: streamGenerateContent SSE', async () => {
    const r = await req(`/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`, { method: 'POST',
      body: { contents: [{ parts: [{ text: '流式 Gemini' }] }] } });
    const text = await r.text();
    assert.ok(text.includes('data:') && text.includes('mock-') && text.includes('chat-ok'));
  });

  await check('Ollama 入口: /api/chat 非流式 + /api/generate', async () => {
    const c = await (await req('/api/chat', { method: 'POST',
      headers: { 'user-agent': 'Cherry Studio/1.0' },
      body: { model: MODEL, stream: false, messages: [{ role: 'user', content: '你好 Ollama' }] } })).json();
    assert.equal(c.message.content, 'mock-chat-ok');
    assert.equal(c.done, true);
    assert.equal(c.prompt_eval_count, USAGE.input);
    const g = await (await req('/api/generate', { method: 'POST',
      body: { model: MODEL, stream: false, prompt: '生成一下' } })).json();
    assert.equal(g.response, 'mock-chat-ok');
    assert.equal(g.done, true);
  });

  await check('Ollama 入口流式: NDJSON 分行, 末行 done', async () => {
    const r = await req('/api/chat', { method: 'POST',
      body: { model: MODEL, messages: [{ role: 'user', content: '流式 Ollama' }] } });
    const lines = (await r.text()).trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines.map(l => l.message.content).join(''), 'mock-chat-ok');
    assert.equal(lines.at(-1).done, true);
  });

  await check('上游错误原样: 状态/正文/request-id 不变, 代理头剥除', async () => {
    const r = await chat('MOCK-UPSTREAM-ERROR please', { headers: { 'x-session-id': 'full-dsh' } });
    assert.equal(r.status, 400);
    assert.equal(r.headers.get('x-request-id'), 'mock-req-err');
    assert.equal(r.headers.get('via'), null);
    const j = await r.json();
    assert.equal(j.error.message, 'mock upstream bad request');
    assert.equal(j.error.code, 'mock_bad');
  });

  await check('本地错误格式: Chat OpenAI 式 / Anthropic 式 / 未知路由, 不暴露网关字样', async () => {
    const badChat = await rawPost('/v1/chat/completions', { 'content-type': 'application/json' }, '{not json');
    assert.equal(badChat.status, 400);
    const jc = JSON.parse(badChat.text);
    assert.equal(jc.error.type, 'invalid_request_error');
    assert.ok(!/gateway/i.test(badChat.text));
    const badAnt = await rawPost('/v1/messages', { 'content-type': 'application/json' }, '{not json');
    assert.equal(badAnt.status, 400);
    const ja = JSON.parse(badAnt.text);
    assert.equal(ja.type, 'error');
    assert.equal(ja.error.type, 'invalid_request_error');
    const nf = await req('/no-such-route');
    assert.equal(nf.status, 404);
    assert.ok((await nf.json()).error.message);
  });

  await check('监控墙 stats: KPI/模型/对话/软件分类/日数据请求后有数据', async () => {
    const s = await stats();
    assert.ok(s.requests.length >= 10, 'requests=' + s.requests.length);
    assert.ok(s.conversations.length >= 3);
    assert.ok(s.byModelCount[MODEL] >= 10);
    assert.ok(s.byModelCost[MODEL] > 0);
    assert.ok(s.todayCost > 0);
    assert.ok(s.byAgent.dsh >= 1 && s.byAgent.codex >= 1, JSON.stringify(s.byAgent));
    assert.ok(s.bySoftware && Object.keys(s.bySoftware).length >= 1);
    assert.ok(Array.isArray(s.activeClients));
    assert.ok(s.daily.length >= 1 && s.daily.at(-1).requests >= 10);
    assert.ok(s.models.every(m => m.available));
    const last = s.requests.filter(r => r.status === 200).at(-1);
    assert.equal(last.model, MODEL);
    assert.equal(last.input, USAGE.input);
    assert.equal(last.cachePct, 40);
    assert.ok(last.waterfall && last.waterfall.totalMs >= 0);
  });

  await check('费用对账: 单价拆分/理论费用/差额/仅供参考/额度/RPM', async () => {
    const s = await stats();
    const rec = s.requests.filter(r => r.billing).at(-1);
    // (1000-400)*2 + 400*0.5 + 100*8 = 2200 per 1M -> 0.0022
    assert.ok(close(rec.billing.theoretical, 0.0022), JSON.stringify(rec.billing));
    assert.ok(close(rec.billing.inputCost, 0.0012));
    assert.ok(close(rec.billing.cachedCost, 0.0002));
    assert.ok(close(rec.billing.outputCost, 0.0008));
    assert.equal(rec.billing.inputPrice, 2);
    assert.equal(rec.billing.outputPrice, 8);
    assert.ok(rec.billing.note.includes('仅供参考'));
    assert.equal(rec.actualCharge, USAGE.cost);
    assert.ok(close(rec.deviation.diff, 0.00022));
    assert.ok(close(rec.deviation.diffPct, 10, 0.01));
    assert.ok(rec.deviation.note.includes('仅供参考'));
    assert.ok(s.billing.note.includes('仅供参考'));
    assert.ok(s.billing.deviation.samples >= 5);
    assert.ok(close(s.billing.deviation.diffPct, 10, 0.01));
    assert.ok(s.billing.quotas.length >= 1);
    assert.ok(s.billing.quotas[0].remaining < 10 && s.billing.quotas[0].remaining > 9);
    assert.ok(s.billing.rpm.rpm >= 5);
    assert.ok(s.billing.rpm.byModel[MODEL].tpm > 0);
    assert.ok(Array.isArray(s.billing.suggestions));
  });

  await check('费用对账手动录入实际扣费: deviation 回算', async () => {
    const r = await panelPost('/__panel/api/billing/actual', { model: MODEL, actualCharge: 0.0022 });
    assert.equal(r.ok, true);
    assert.ok(close(r.deviation.diff, 0));
    assert.ok(r.deviation.note.includes('仅供参考'));
  });

  await check('数据洞察: 缓存经济/延迟/错误/上下文/预测/模型对比', async () => {
    const s = await stats();
    const ins = s.insights;
    assert.ok(ins, 'insights present');
    assert.ok(ins.cache.saved > 0);
    assert.equal(ins.cache.cachePct, 40);
    assert.ok(ins.cache.note.includes('仅供参考'));
    assert.ok(ins.latency.ttft.samples >= 10 && ins.latency.ttft.p50 != null);
    assert.ok(ins.errors.counts.ok >= 10);
    assert.ok(ins.errors.counts.http4xx >= 1, 'upstream 400 counted');
    assert.ok(ins.context.length >= 1);
    assert.ok(ins.context.some(c => c.contextLimit === 128000 && c.currentTokens === USAGE.input));
    assert.ok(ins.forecast.todaySpent > 0);
    assert.ok(ins.forecast.ranking.length >= 1 && ins.forecast.ranking[0].cost > 0);
    const row = ins.models.find(m => m.model === MODEL);
    assert.ok(row.requests >= 10 && row.cost > 0 && row.cachePct === 40);
  });

  await check('一键诊断 + 状态行', async () => {
    const diag = await (await req('/__panel/api/diagnose', { panel: true })).json();
    assert.ok(diag.checks.length >= 4);
    assert.ok(diag.checks.some(c => c.name === 'models-configured' && c.ok));
    const line = await (await req('/__panel/api/statusline', { panel: true })).text();
    assert.ok(line.includes(MODEL) && line.includes('cache'));
  });

  await check('向导本地自检: 内置 mock 全入口通过, 零额度', async () => {
    const before = seen.length;
    const wiz = await wizard({ test: true });
    assert.equal(wiz.test.mock, true);
    assert.equal(wiz.test.ok, true, JSON.stringify(wiz.test.checks));
    const names = wiz.test.checks.map(c => c.name);
    for (const n of ['Models', 'OpenAI Chat', 'Responses', 'Anthropic', 'Gemini', 'Ollama chat', 'Ollama generate'])
      assert.ok(names.includes(n), n);
    assert.equal(seen.length, before, 'self-check never touches the provider mock');
  });

  // ===== Phase C: optimizer / splitter / audit (mock samples only) =====
  await check('提示词优化 analyze: 类型/评分/问题/splitMode', async () => {
    const r = await panelPost('/__panel/api/optimize/analyze',
      { text: '修复 src/app.js 的 bug，报错 TypeError，Node 20', type: 'code' });
    assert.equal(r.ok, true);
    assert.equal(r.analysis.type, 'code');
    assert.ok(typeof r.analysis.score === 'number');
    assert.ok(Array.isArray(r.analysis.issues));
    assert.ok(r.splitMode && r.splitMode.mode);
  });

  await check('提示词优化 apply-preview: 去重 diff + 原文可逆', async () => {
    const dup = '要求：写一篇介绍\n要求：写一篇介绍\n原文：测试内容';
    const r = await panelPost('/__panel/api/optimize/apply-preview', { text: dup });
    assert.equal(r.ok, true);
    assert.equal(r.original, dup);
    assert.ok(Array.isArray(r.diff));
    assert.ok(Array.isArray(r.applied));
    assert.ok(!r.text.includes('要求：写一篇介绍\n要求：写一篇介绍'));
  });

  await check('提示词优化确认应用: 开后后续请求去重, 关后恢复原文', async () => {
    const dup = '要求：写一篇介绍\n要求：写一篇介绍\n原文：测试内容';
    let r = await panelPost('/__panel/api/optimize/confirm-apply', { apply: true });
    assert.equal(r.apply, true);
    await (await chat(dup, { headers: { 'x-session-id': 'full-opt' } })).text();
    assert.ok(!seen.at(-1).raw.includes('要求：写一篇介绍\\n要求：写一篇介绍'));
    r = await panelPost('/__panel/api/optimize/confirm-apply', { apply: false });
    assert.equal(r.apply, false);
    await (await chat(dup, { headers: { 'x-session-id': 'full-opt' } })).text();
    assert.ok(seen.at(-1).raw.includes('要求：写一篇介绍\\n要求：写一篇介绍'));
  });

  const longTask = '背景：本地工具。\n' + ['市场分析与规模测算', '用户访谈记录整理', '候选方案成本对比', '结论建议清单汇总']
    .map((t, i) => `${i + 1}. ${t}：${(t + '的详细要求与验收标准。').repeat(60)}`).join('\n');
  await check('子对话拆分 preview: 直接拆, 子任务>=3', async () => {
    const r = await panelPost('/__panel/api/split/preview', { text: longTask });
    assert.equal(r.ok, true);
    assert.equal(r.mode.mode, 'direct');
    assert.ok(r.preview.subtasks.length >= 3);
    assert.ok(r.preview.subtasks.every(t => t.title || t.goal || t.id));
  });

  await check('子对话拆分 confirm: 导出不发送, 确认后并行发送到 mock 并汇总', async () => {
    const before = seen.length;
    const exp = await panelPost('/__panel/api/split/confirm', { text: longTask, send: false });
    assert.equal(exp.ok, true);
    assert.ok(exp.bundle && exp.requests.length >= 3);
    assert.equal(seen.length, before, 'export must not send');
    const sent = await panelPost('/__panel/api/split/confirm', { text: longTask, send: true });
    assert.equal(sent.ok, true);
    assert.ok(seen.length > before);
    assert.equal(sent.summary.done, sent.summary.total);
    assert.ok(sent.results.every(x => x.status === 'done'));
    const s = await stats();
    assert.ok(s.splitter.results.total >= 3);
  });

  await check('审计默认关: 不扫描不拦截, 独立脱敏层仍脱敏 mock 密钥', async () => {
    const s0 = await stats();
    assert.equal(s0.audit.enabled, false);
    assert.equal(s0.audit.total, 0);
    const secret = 'sk-MOCKMOCKMOCKMOCK1234';
    const r = await chat('帮我看看这个 key ' + secret, { headers: { 'x-session-id': 'full-audit' } });
    assert.equal(r.status, 200);
    await r.text();
    assert.ok(!seen.at(-1).raw.includes(secret), 'secret redacted before upstream');
    const s = await stats();
    assert.equal(s.audit.enabled, false);
    assert.equal(s.audit.total, 0, 'audit off = zero hits recorded');
    assert.ok(!JSON.stringify(s).includes(secret));
  });

  await check('审计手动开 (mock 样本): 自定义词提醒命中, 请求放行, 命中记录', async () => {
    await setConfig({ audit: { enabled: true, mode: 'remind',
      customWords: [{ word: 'MOCK-AUDIT-WORD', category: 'review' }],
      categories: { review: 'remind' } } });
    const r = await chat('这段含 MOCK-AUDIT-WORD 样本', { headers: { 'x-session-id': 'full-audit' } });
    assert.equal(r.status, 200);
    await r.text();
    assert.ok(seen.at(-1).raw.includes('MOCK-AUDIT-WORD'), 'remind does not rewrite');
    const s = await stats();
    assert.equal(s.audit.enabled, true);
    assert.equal(s.audit.total, 1);
    assert.equal(s.audit.recent[0].type, 'custom-word');
    assert.equal(s.audit.recent[0].disposition, 'remind');
    assert.equal(s.audit.pending.length, 0);
  });

  await check('审计拦截处置 (mock 样本): 命中待确认, 面板批准后放行', async () => {
    await setConfig({ audit: { categories: { review: 'block' } } });
    const before = seen.length;
    const pendingReq = chat('再来一段 MOCK-AUDIT-WORD', { headers: { 'x-session-id': 'full-audit' } });
    let pending = null;
    for (let i = 0; i < 50 && !pending; i++) {
      await sleep(50);
      const s = await stats();
      pending = s.audit.pending[0] || null;
    }
    assert.ok(pending, 'request held for confirmation');
    assert.equal(seen.length, before, 'nothing sent upstream while held');
    const ok = await panelPost('/__panel/api/audit/confirm', { id: pending.id, approve: true });
    assert.equal(ok.ok, true);
    const r = await pendingReq;
    assert.equal(r.status, 200);
    await r.text();
    assert.ok(seen.length > before);
    const s = await stats();
    assert.equal(s.audit.total, 2);
    assert.equal(s.audit.pending.length, 0);
  });

  await check('审计关回默认: 同样本不再命中', async () => {
    await setConfig({ audit: { enabled: false } });
    const r = await chat('关后 MOCK-AUDIT-WORD', { headers: { 'x-session-id': 'full-audit' } });
    assert.equal(r.status, 200);
    await r.text();
    const s = await stats();
    assert.equal(s.audit.enabled, false);
    assert.equal(s.audit.total, 2, 'no new hits while off');
  });

  // ===== Phase D: 28 feature switches, instant effect =====
  const FEATURES = ['failover', 'concurrency', 'metrics', 'panel', 'prefixAudit', 'outputLimit',
    'compression', 'toolTrim', 'dynamicPostpone', 'toolSort', 'cacheAffinity', 'keepalive',
    'budget', 'notifications', 'charts', 'statusline', 'billing', 'suggestions', 'quota',
    'insights', 'promptOptimizer', 'splitter', 'modelList', 'gemini', 'ollama',
    'softwareStats', 'localCheck', 'browserCors'];
  await check('功能开关共 28 个, 与 stats.features 一一对应', async () => {
    const s = await stats();
    assert.deepEqual(Object.keys(s.features).sort(), [...FEATURES].sort());
  });

  await check('开关即时生效: modelList 关 404 / 开 200', async () => {
    await setConfig({ features: { modelList: false } });
    assert.equal((await req('/v1/models')).status, 404);
    await setConfig({ features: { modelList: true } });
    assert.equal((await req('/v1/models')).status, 200);
  });

  await check('开关即时生效: gemini/ollama 入口关 404, 开恢复', async () => {
    await setConfig({ features: { gemini: false, ollama: false } });
    assert.equal((await req(`/v1beta/models/${MODEL}:generateContent`, { method: 'POST',
      body: { contents: [{ parts: [{ text: 'x' }] }] } })).status, 404);
    assert.equal((await req('/api/chat', { method: 'POST',
      body: { model: MODEL, stream: false, messages: [{ role: 'user', content: 'x' }] } })).status, 404);
    await setConfig({ features: { gemini: true, ollama: true } });
    assert.equal((await req(`/v1beta/models/${MODEL}:generateContent`, { method: 'POST',
      body: { contents: [{ parts: [{ text: 'x' }] }] } })).status, 200);
  });

  await check('开关即时生效: billing/insights/softwareStats 关后 stats 对应区为空', async () => {
    await setConfig({ features: { billing: false, insights: false, softwareStats: false } });
    const s = await stats();
    assert.equal(s.billing, null);
    assert.equal(s.insights, null);
    assert.equal(s.bySoftware, null);
    assert.deepEqual(s.activeClients, []);
    await setConfig({ features: { billing: true, insights: true, softwareStats: true } });
    const s2 = await stats();
    assert.ok(s2.billing && s2.insights && s2.bySoftware);
  });

  await check('开关即时生效: localCheck 关后向导自检不可用', async () => {
    await setConfig({ features: { localCheck: false } });
    assert.equal((await wizard({ test: true })).test, null);
    await setConfig({ features: { localCheck: true } });
    assert.equal((await wizard({ test: true })).test.ok, true);
  });

  await check('开关即时生效: panel 关后面板页 404 (API 仍可开回), statusline 关后 404', async () => {
    await setConfig({ features: { panel: false, statusline: false } });
    assert.equal((await req('/__panel', { panel: true })).status, 404);
    assert.equal((await req('/__panel/api/statusline', { panel: true })).status, 404);
    await setConfig({ features: { panel: true, statusline: true } });
    assert.equal((await req('/__panel', { panel: true })).status, 200);
    assert.equal((await req('/__panel/api/statusline', { panel: true })).status, 200);
  });

  await check('开关即时生效: promptOptimizer/splitter 关后分析接口拒绝', async () => {
    await setConfig({ features: { promptOptimizer: false, splitter: false } });
    assert.equal((await panelPost('/__panel/api/optimize/analyze', { text: 'x' })).ok, false);
    assert.equal((await panelPost('/__panel/api/split/preview', { text: longTask })).ok, false);
    await setConfig({ features: { promptOptimizer: true, splitter: true } });
    assert.equal((await panelPost('/__panel/api/optimize/analyze', { text: '修复 bug' })).ok, true);
  });

  await check('开关即时生效: metrics+softwareStats 关时费用对账仍拿到 usage', async () => {
    await setConfig({ features: { metrics: false, softwareStats: false } });
    const r = await chat('指标关时对账', { headers: { 'x-session-id': 'full-metrics-off' } });
    assert.equal(r.status, 200);
    await r.text();
    const s = await stats();
    const rec = s.requests.at(-1);
    assert.equal(rec.input, USAGE.input);
    assert.ok(close(rec.cost, 0.0022), 'cost=' + rec.cost);
    await setConfig({ features: { metrics: true, softwareStats: true } });
  });

  await check('开关即时生效: keepalive 关后已排保活立即清除', async () => {
    await setConfig({ features: { keepalive: true } });
    await (await chat('保活会话', { headers: { 'x-session-id': 'full-keepalive' } })).text();
    assert.ok((await stats()).keepaliveActive.includes('full-keepalive'));
    await setConfig({ features: { keepalive: false } });
    assert.deepEqual((await stats()).keepaliveActive, []);
  });

  for (const key of FEATURES) {
    await check(`开关逐个切换: ${key} 翻转即时反映且可恢复`, async () => {
      const before = (await stats()).features[key];
      await setConfig({ features: { [key]: !before } });
      assert.equal((await stats()).features[key], !before, key + ' flipped');
      await setConfig({ features: { [key]: before } });
      assert.equal((await stats()).features[key], before, key + ' restored');
    });
  }

  // ===== Phase E: one-click restore, re-lock =====
  await check('一键还原 Codex: 文件改回原地址, 仍已接入 (DSH 还在)', async () => {
    const r = await wizard({ action: 'restore', connectionId: codexConnection.id });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(fs.readFileSync(codexFile, 'utf8'), codexOriginal);
    const s = await stats();
    assert.equal(s.connected, true);
    assert.deepEqual(s.connections.map(c => c.appId), ['dsh']);
  });

  await check('一键还原 DSH: 文件改回原地址, 还原到零重新锁定', async () => {
    const r = await wizard({ action: 'restore', connectionId: dshConnection.id });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(fs.readFileSync(dshFile, 'utf8'), dshOriginal);
    const s = await stats();
    assert.equal(s.connected, false);
    assert.deepEqual(s.connections, []);
    const d = await wizard({ action: 'discover' });
    assert.equal(d.connected, false);
    const groups = groupWizardActive(d);
    assert.equal(groups.find(g => g.appId === 'dsh').connected, false);
  });
} finally {
  gw.server.closeAllConnections?.();
  gw.server.close();
  mock.closeAllConnections?.();
  mock.close();
  fs.rmSync(home, { recursive: true, force: true });
}
console.log(`\n${passed} full-flow tests passed`);
