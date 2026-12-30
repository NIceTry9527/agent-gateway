import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { createGateway, defaultConfig, configDiff, redactConfig, fetch } from './loopback.mjs';
import { convertRequest, normalizeResponse, renderResponse, StreamTranslator } from '../src/convert.mjs';
import { applyPreset, compress, trimToolResults, postponeDynamic, cacheDropReason, budgetDecision } from '../src/policy.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function mock(handler) {
  return new Promise(resolve => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      const c = []; req.on('data', x => c.push(x));
      req.on('end', () => { seen.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(c).toString() || '{}') }); handler(req, res, seen); });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, url: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
async function gw(models, extra = {}) {
  const cfg = { ...structuredClone(defaultConfig), mode: 'auto', ...extra, models };
  cfg.features = { ...defaultConfig.features, ...(extra.features || {}) };
  const g = createGateway(cfg);
  await new Promise(r => g.server.listen(0, '127.0.0.1', r));
  return { ...g, cfg, url: `http://127.0.0.1:${g.server.address().port}` };
}
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const chatSSE = (res, text = 'hello', usage = { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 50 }, completion_tokens: 5 }) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage })}\n\ndata: [DONE]\n\n`);
};

// --- protocol conversion units ---
{
  const a = { model: 'm', system: 'sys', max_tokens: 100, messages: [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'f', input: { x: 1 } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'done' }] }],
    tools: [{ name: 'f', description: 'd', input_schema: { type: 'object' } }] };
  const c = convertRequest(a, 'anthropic', 'chat');
  check('转换 Anthropic→Chat 工具调用/结果/系统', () => {
    assert.equal(c.messages[0].content, 'sys');
    assert.equal(c.messages[2].tool_calls[0].function.name, 'f');
    assert.equal(c.messages[3].role, 'tool');
    assert.equal(c.tools[0].function.parameters.type, 'object');
  });
  const back = convertRequest(c, 'chat', 'anthropic');
  check('转换 Chat→Anthropic 往返', () => {
    assert.equal(back.system, 'sys');
    assert.ok(JSON.stringify(back).includes('tool_use') && JSON.stringify(back).includes('tool_result'));
  });
  const r = convertRequest(c, 'chat', 'responses');
  const c2 = convertRequest(r, 'responses', 'chat');
  check('转换 Chat↔Responses 工具往返', () => {
    assert.equal(r.instructions, 'sys');
    assert.ok(JSON.stringify(c2).includes('tool_calls'));
  });
  const tr = new StreamTranslator('chat', 'anthropic', 'm');
  const out = tr.feed('data: {"choices":[{"delta":{"content":"he"}}]}\n\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"t1","function":{"name":"f","arguments":"{\\"x\\":1}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":3}}\n\n') + tr.finishStream();
  check('流式转换 Chat→Anthropic 事件', () => {
    assert.ok(out.includes('message_start') && out.includes('text_delta') && out.includes('input_json_delta') && out.includes('message_stop'));
  });
  const n = normalizeResponse({ content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn', usage: { input_tokens: 5, cache_read_input_tokens: 5, output_tokens: 2 } }, 'anthropic');
  check('响应归一化+渲染 Responses', () => {
    assert.equal(n.usage.input, 10); assert.equal(n.usage.cached, 5);
    assert.equal(renderResponse(n, 'responses', 'm').output_text, 'x');
  });
}

// --- Anthropic inbound -> Chat upstream, stream + tool ---
{
  const up = await mock((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"yo"}}]}\n\n');
    res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
  });
  const g = await gw([{ name: 'm1', protocol: 'chat', baseUrl: up.url }]);
  const r = await post(g.url + '/v1/messages', { model: 'm1', max_tokens: 100, stream: true, system: 's', messages: [{ role: 'user', content: 'hi' }] }, { 'anthropic-version': '2023-06-01' });
  const text = await r.text();
  check('Anthropic 入口→Chat 上游流式', () => {
    assert.ok(text.includes('message_start') && text.includes('yo'));
    assert.equal(up.seen[0].url, '/v1/chat/completions');
    assert.equal(up.seen[0].body.messages[0].content, 's');
  });
  g.server.close(); up.srv.close();
}
// Chat inbound -> Anthropic upstream non-stream
{
  const up = await mock((req, res) => { res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'm1', content: [{ type: 'text', text: 'from-anthropic' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 3 } })); });
  const g = await gw([{ name: 'm1', protocol: 'anthropic', baseUrl: up.url }]);
  const r = await post(g.url + '/v1/chat/completions', { model: 'm1', messages: [{ role: 'user', content: 'hi' }] });
  const j = await r.json();
  check('Chat 入口→Anthropic 上游', () => {
    assert.equal(j.choices[0].message.content, 'from-anthropic');
    assert.equal(up.seen[0].url, '/v1/messages');
  });
  g.server.close(); up.srv.close();
}

// --- panel policy / preset / order / import-export / diagnose / wizard ---
{
  const up = await mock((req, res) => chatSSE(res));
  const g = await gw([{ name: 'm1', baseUrl: up.url }, { name: 'm2', baseUrl: up.url }]);
  let r = await post(g.url + '/__panel/api/preset', { name: 'saver' }); let j = await r.json();
  check('预设档位应用', () => { assert.equal(j.preset, 'saver'); assert.equal(g.cfg.concurrency.global, 4); assert.equal(g.cfg.features.outputLimit, true); });
  r = await post(g.url + '/__panel/api/config', { concurrency: { global: 3 } }); j = await r.json();
  check('面板改策略即时生效+自定义', () => { assert.equal(g.cfg.concurrency.global, 3); assert.equal(j.preset, 'custom'); });
  r = await post(g.url + '/__panel/api/models/order', { order: ['m2', 'm1'] }); j = await r.json();
  check('模型拖拽排序接口', () => assert.deepEqual(j.order, ['m2', 'm1']));
  const exported = await (await fetch(g.url + '/__panel/api/config/export')).json();
  check('配置导出不含密钥', () => assert.ok(!JSON.stringify(exported).includes('panelToken')));
  r = await post(g.url + '/__panel/api/config/import', { preview: true, config: { ...exported, mode: 'manual' } }); j = await r.json();
  check('配置导入差异预览', () => assert.ok(j.diff.some(d => d.path === 'mode')));
  const diag = await (await fetch(g.url + '/__panel/api/diagnose')).json();
  check('一键诊断', () => assert.ok(diag.checks.length >= 4));
  r = await post(g.url + '/__panel/api/wizard', { preset: 'balanced' }); j = await r.json();
  check('首次启动向导探测+预设', () => { assert.ok('detected' in j); assert.equal(j.preset, 'balanced'); });
  const page = await (await fetch(g.url + '/__panel')).text();
  check('面板含命令面板/向导/拖拽/对话列表', () => assert.ok(page.includes('palette') && page.includes('wizardDlg') && page.includes('draggable') && page.includes('convs')));
  g.server.close(); up.srv.close();
}

// --- manual confirm failover ---
{
  const bad = await mock((req, res) => { res.writeHead(429); res.end('{}'); });
  const good = await mock((req, res) => chatSSE(res, 'switched'));
  const g = await gw([{ name: 'm1', baseUrl: bad.url }, { name: 'm2', upstreamModel: 'm1', baseUrl: good.url }],
    { mode: 'manual', manualConfirmTimeoutMs: 5000 });
  const pending = post(g.url + '/v1/chat/completions', { model: 'm1', stream: true, messages: [{ role: 'user', content: 'hi' }] });
  await sleep(150);
  const stats = await (await fetch(g.url + '/__panel/api/stats')).json();
  check('手动模式弹确认', () => assert.equal(stats.pendingConfirmations.length, 1));
  await post(g.url + '/__panel/api/confirm', { id: stats.pendingConfirmations[0].id, approve: true });
  const r = await pending; const text = await r.text();
  check('确认后切换成功', () => assert.ok(text.includes('switched')));
  g.server.close(); bad.srv.close(); good.srv.close();
}

// --- output cap + continuation + reasoning cap ---
{
  let calls = 0;
  const up = await mock((req, res, seen) => {
    calls++;
    res.writeHead(200, { 'content-type': 'application/json' });
    if (calls === 1) res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'part1 ' }, finish_reason: 'length' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    else res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'part2' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3 } }));
  });
  const g = await gw([{ name: 'm1', baseUrl: up.url }], { features: { outputLimit: true }, limits: { maxOutputTokens: 100, reasoningEffortMax: 'low', continuations: 2 } });
  const r = await post(g.url + '/v1/chat/completions', { model: 'm1', max_tokens: 9999, reasoning_effort: 'max', messages: [{ role: 'user', content: 'hi' }] });
  const j = await r.json();
  check('输出上限+超长续写合并', () => { assert.equal(j.choices[0].message.content, 'part1 part2'); assert.equal(calls, 2); });
  check('输出/推理上限已下发上游', () => { assert.equal(up.seen[0].body.max_tokens, 100); assert.equal(up.seen[0].body.reasoning_effort, 'low'); });
  g.server.close(); up.srv.close();
}

// --- budget downgrade / pause ---
check('预算闸门决策', () => {
  const cfg = { features: { budget: true }, budget: { dailyLimit: 1, perRequestLimit: null, onExceed: 'pause' } };
  assert.equal(budgetDecision(cfg, { todayCost: 2, estimatedCost: 0 }).action, 'pause');
  assert.equal(budgetDecision(cfg, { todayCost: 0.95, estimatedCost: 0 }).warn, 'budget-90pct');
});
{
  const up = await mock((req, res) => chatSSE(res));
  const g = await gw([{ name: 'm1', baseUrl: up.url, price: { input: 100, output: 100 } }],
    { features: { budget: true }, budget: { dailyLimit: 0.0001, perRequestLimit: null, onExceed: 'pause' } });
  g.state.requests.push({ at: Date.now(), cost: 1, model: 'm1', flags: [] });
  const r = await post(g.url + '/v1/chat/completions', { model: 'm1', messages: [{ role: 'user', content: 'hi' }] });
  check('预算超限暂停', () => assert.equal(r.status, 429));
  await r.text(); g.server.close(); up.srv.close();
}

// --- compression / trim / dynamic / attribution units ---
{
  const refs = new Map();
  const body = { messages: [{ role: 'system', content: 'sys\nCurrent date: 2026-12-29' },
    ...Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'turn ' + i + ' ' + 'x'.repeat(400) })),
    { role: 'tool', tool_call_id: 't', content: 'y'.repeat(9000) }, { role: 'user', content: 'last' }] };
  const cfg = { compression: { light: 0.1, summary: 0.2, full: 0.3, keepRecent: 4, toolResultMaxChars: 1000 } };
  const hits = postponeDynamic(structuredClone(body));
  check('动态内容后置识别', () => assert.ok(hits.length >= 1));
  const b2 = structuredClone(body);
  const trimmed = trimToolResults(b2, cfg, refs);
  check('工具结果裁剪+引用', () => { assert.equal(trimmed, 1); assert.ok(b2.messages.at(-2).content.includes('/__panel/api/refs/')); assert.equal(refs.size, 1); });
  const b3 = structuredClone(body);
  const c = compress(b3, cfg, { contextLimit: 2000 }, new Map());
  check('分级压缩触发并节省', () => { assert.ok(c && c.level); assert.ok(b3.messages.length < body.messages.length); });
  check('掉缓存归因', () => {
    assert.equal(cacheDropReason({ prevCachePct: 90, cachePct: 10, prefixChanged: true }), 'prefix-changed');
    assert.equal(cacheDropReason({ prevCachePct: 90, cachePct: 10, modelSwitched: true }), 'model-switched');
    assert.equal(cacheDropReason({ prevCachePct: 90, cachePct: 10, idleMs: 999999 }), 'idle-expired');
    assert.equal(cacheDropReason({ prevCachePct: 90, cachePct: 10 }), 'upstream-miss');
    assert.equal(cacheDropReason({ prevCachePct: 90, cachePct: 85 }), null);
  });
}

// --- privacy tiers, purge, credentials, refs endpoint ---
{
  const dir = fs.mkdtempSync(path.resolve('tests', 'ag-test-'));
  const up = await mock((req, res) => chatSSE(res));
  const g = await gw([{ name: 'm1', baseUrl: up.url }], { privacy: 'standard', dataDir: dir });
  await (await post(g.url + '/v1/chat/completions', { model: 'm1', stream: true, messages: [{ role: 'user', content: 'secret-body' }] })).text();
  check('标准模式落盘指标不落正文', () => {
    const f = fs.readFileSync(path.join(dir, 'metrics.jsonl'), 'utf8');
    assert.ok(!f.includes('secret-body'));
  });
  let r, j;
  if (process.argv.includes('--sensitive-fixtures')) {
  r = await post(g.url + '/__panel/api/privacy/preview', { sample: 'Bearer abcdefghij /home/someone/x' });
  j = await r.json();
  check('脱敏预览', () => assert.ok(!j.redacted.includes('abcdefghij') && !j.redacted.includes('someone')));
  }
  // Never write to a Windows user's credential store from tests.
  if (process.platform !== 'win32' && process.argv.includes('--sensitive-fixtures')) {
  r = await post(g.url + '/__panel/api/credentials', { action: 'set', ref: 'test-ref', value: 'shh' }); j = await r.json();
  check('凭据接口(降级说明)', () => assert.ok(j.stored && j.backend));
  }
  g.state.refs.set('ref_x', 'original-tool-output');
  const refText = await (await fetch(g.url + '/__panel/api/refs/ref_x')).text();
  check('裁剪引用取回', () => assert.equal(refText, 'original-tool-output'));
  r = await post(g.url + '/__panel/api/purge', {}); j = await r.json();
  check('purge 一键清理回报', () => { assert.ok(j.report.requests >= 1); assert.equal(g.state.requests.length, 0); assert.ok(!fs.existsSync(path.join(dir, 'metrics.jsonl'))); });
  g.server.close(); up.srv.close(); fs.rmSync(dir, { recursive: true, force: true });
}
// debug auto-revert
{
  const g = await gw([], { privacy: 'debug', debugMinutes: 0.001 });
  g.state.debugUntil = Date.now() - 1;
  await fetch(g.url + '/__panel/api/stats');
  check('调试模式自动切回严格', () => assert.equal(g.cfg.privacy, 'strict'));
  g.server.close();
}

// --- stats range/filter/export/statusline/multi-conv ---
{
  const up = await mock((req, res) => chatSSE(res));
  const g = await gw([{ name: 'm1', baseUrl: up.url, contextLimit: 1000, price: { input: 1, cached: 0.1, output: 2 } }]);
  await (await post(g.url + '/v1/chat/completions', { model: 'm1', stream: true, messages: [{ role: 'user', content: 'a' }] }, { 'x-session-id': 'conv-a', 'user-agent': 'Codex/1.0' })).text();
  await (await post(g.url + '/v1/chat/completions', { model: 'm1', stream: true, messages: [{ role: 'user', content: 'b' }] }, { 'x-session-id': 'conv-b' })).text();
  const stats = await (await fetch(g.url + '/__panel/api/stats?range=today')).json();
  check('多对话识别+Agent统计+日柱数据', () => {
    assert.equal(stats.conversations.length, 2);
    assert.equal(stats.byAgent.codex, 1);
    assert.ok(stats.daily.length >= 1);
  });
  const line = await (await fetch(g.url + '/__panel/api/statusline')).text();
  check('状态行一行指标', () => assert.ok(line.includes('m1') && line.includes('cache')));
  const exp = await (await fetch(g.url + '/__panel/api/export-requests')).json();
  check('请求明细脱敏导出', () => assert.equal(exp.length, 2));
  g.server.close(); up.srv.close();
}

// --- statusline MCP stdio ---
{
  const up = await mock((req, res) => chatSSE(res));
  const g = await gw([{ name: 'm1', baseUrl: up.url }]);
  await (await post(g.url + '/v1/chat/completions', { model: 'm1', stream: true, messages: [{ role: 'user', content: 'a' }] })).text();
  const child = spawn(process.execPath, ['src/statusline.mjs'], { env: { AGENT_GATEWAY_URL: g.url, AGENT_GATEWAY_PANEL_TOKEN: g.cfg.panelToken } });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'statusline' } }) + '\n');
  await sleep(600); child.kill();
  check('Codex 状态栏 MCP provider', () => assert.ok(out.includes('statusline') && out.includes('cache')));
  g.server.close(); up.srv.close();
}

// --- preset unit + config diff/redact ---
{
  const cfg = structuredClone(defaultConfig);
  applyPreset(cfg, 'speed');
  check('预设单元: 极速并发', () => assert.equal(cfg.concurrency.global, 16));
  if (process.argv.includes('--sensitive-fixtures')) check('配置脱敏与差异', () => {
    assert.ok(!JSON.stringify(redactConfig({ models: [{ apiKey: 'x' }], panelToken: 'y' })).includes('"x"'));
    assert.ok(configDiff({ mode: 'auto' }, { mode: 'manual' }).length === 1);
  });
}

console.log(`\n${passed} full tests passed`);
