import http from 'node:http';
import assert from 'node:assert';
import { createGateway, defaultConfig, fetch } from './loopback.mjs';
import { entrance, modelList, clientRequest, clientError } from '../src/entrances.mjs';
import { softwareOf, softwareStats } from '../src/clients.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const features = { gemini: true, ollama: true };

// ---- unit: routing / model list ----
check('entrance: Gemini generateContent 路由', () => {
  const r = entrance(new URL('http://x/v1beta/models/m1:generateContent'), features);
  assert.equal(r.kind, 'gemini'); assert.equal(r.model, 'm1'); assert.equal(r.stream, false); assert.equal(r.framing, 'json');
});
check('entrance: Gemini stream + alt=sse', () => {
  const r = entrance(new URL('http://x/v1beta/models/m1:streamGenerateContent?alt=sse'), features);
  assert.equal(r.stream, true); assert.equal(r.framing, 'sse');
  const a = entrance(new URL('http://x/v1beta/models/m1:streamGenerateContent'), features);
  assert.equal(a.framing, 'array');
});
check('entrance: Ollama chat/generate 路由, 关闭开关不路由', () => {
  assert.equal(entrance(new URL('http://x/api/chat'), features).kind, 'ollama-chat');
  assert.equal(entrance(new URL('http://x/api/generate'), features).kind, 'ollama-generate');
  assert.equal(entrance(new URL('http://x/api/chat'), { gemini: true, ollama: false }), null);
  assert.equal(entrance(new URL('http://x/v1beta/models/m1:generateContent'), { gemini: false, ollama: true }), null);
});
check('modelList: 去重并排除禁用', () => {
  const l = modelList([{ name: 'a' }, { name: 'a' }, { name: 'b', enabled: false }, { name: 'c' }]);
  assert.deepEqual(l.data.map(m => m.id), ['a', 'c']);
  assert.equal(l.object, 'list');
});

// ---- unit: request conversion ----
check('Gemini 请求转换: system/参数/工具/JSON 模式', () => {
  const route = entrance(new URL('http://x/v1beta/models/m1:generateContent'), features);
  const out = clientRequest({
    systemInstruction: { parts: [{ text: 'be brief' }] },
    contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
    generationConfig: { temperature: 0.5, topP: 0.9, maxOutputTokens: 64, responseMimeType: 'application/json' },
    tools: [{ functionDeclarations: [{ name: 'f', description: 'd', parameters: { type: 'OBJECT', properties: { q: { type: 'STRING' } } } }] }],
  }, route);
  assert.equal(out.model, 'm1');
  assert.equal(out.messages[0].role, 'system');
  assert.equal(out.messages[1].content, 'hi');
  assert.equal(out.temperature, 0.5); assert.equal(out.top_p, 0.9); assert.equal(out.max_tokens, 64);
  assert.equal(out.response_format.type, 'json_object');
  assert.equal(out.tools[0].function.parameters.type, 'object');
  assert.equal(out.tools[0].function.parameters.properties.q.type, 'string');
});
check('Gemini 请求转换: 图片与函数往返', () => {
  const route = entrance(new URL('http://x/v1beta/models/m1:generateContent'), features);
  const out = clientRequest({ contents: [
    { role: 'user', parts: [{ text: 'look' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }] },
    { role: 'model', parts: [{ functionCall: { name: 'f', args: { q: 1 } } }] },
    { role: 'user', parts: [{ functionResponse: { name: 'f', response: { ok: true } } }] },
  ] }, route);
  assert.equal(out.messages[0].content[1].type, 'image_url');
  assert.ok(out.messages[0].content[1].image_url.url.startsWith('data:image/png;base64,'));
  assert.equal(out.messages[1].tool_calls[0].function.name, 'f');
  assert.equal(out.messages[2].role, 'tool');
  assert.equal(out.messages[2].tool_call_id, out.messages[1].tool_calls[0].id);
});
check('Ollama chat 转换: options/format/工具', () => {
  const route = entrance(new URL('http://x/api/chat'), features);
  const out = clientRequest({ model: 'm1', stream: false, messages: [{ role: 'user', content: 'hi' }],
    options: { temperature: 0.2, num_predict: 32 }, format: 'json' }, route);
  assert.equal(out.stream, false); assert.equal(route.framing, 'json');
  assert.equal(out.temperature, 0.2); assert.equal(out.max_tokens, 32);
  assert.equal(out.response_format.type, 'json_object');
});
check('Ollama generate 转换: prompt/system/默认流式', () => {
  const route = entrance(new URL('http://x/api/generate'), features);
  const out = clientRequest({ model: 'm1', system: 's', prompt: 'hi' }, route);
  assert.equal(out.stream, true); assert.equal(route.framing, 'ndjson');
  assert.deepEqual(out.messages.map(m => m.role), ['system', 'user']);
});
check('转换容错: 非法输入抛错', () => {
  assert.throws(() => clientRequest({}, entrance(new URL('http://x/v1beta/models/m1:generateContent'), features)));
  assert.throws(() => clientRequest({ model: 'm1' }, entrance(new URL('http://x/api/chat'), features)));
  assert.throws(() => clientRequest({ prompt: 'x' }, entrance(new URL('http://x/api/generate'), features)));
});
check('clientError: Gemini/Ollama 格式', () => {
  const g = clientError({ kind: 'gemini' }, 429, 'slow down');
  assert.equal(g.error.code, 429); assert.equal(g.error.status, 'RESOURCE_EXHAUSTED');
  assert.equal(clientError({ kind: 'ollama-chat' }, 500, 'boom').error, 'boom');
});

// ---- unit: software classification ----
check('软件识别: 七类', () => {
  assert.equal(softwareOf({ 'user-agent': 'Obsidian/1.0' }), 'writing');
  assert.equal(softwareOf({ 'user-agent': 'Immersive Translate/2' }), 'translation');
  assert.equal(softwareOf({ 'user-agent': 'Cherry Studio/1' }), 'chat');
  assert.equal(softwareOf({ 'user-agent': 'Cursor/0.4' }), 'ide');
  assert.equal(softwareOf({ 'user-agent': 'Mozilla/5.0 Chrome/120' }), 'browser');
  assert.equal(softwareOf({ 'user-agent': 'Codex/1.0' }), 'agent');
  assert.equal(softwareOf({ 'user-agent': 'something-else' }), 'unknown');
  assert.equal(softwareOf({}, true), 'agent');
});
check('软件统计: 请求/费用/缓存率', () => {
  const s = softwareStats([
    { software: 'writing', cost: 0.1, input: 100, cached: 50 },
    { software: 'writing', cost: 0.2, input: 100, cached: 100 },
    { software: null, cost: 9, input: 9, cached: 9 },
  ]);
  assert.equal(s.writing.requests, 2);
  assert.equal(s.writing.cachePct, 75);
});

// ---- integration: mock upstream (Chat protocol) ----
function mockUpstream() {
  return new Promise(resolve => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        seen.push({ url: req.url, headers: req.headers, body });
        if (body.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"po"}}]}\n\n');
          res.end('data: {"choices":[{"delta":{"content":"ng"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"prompt_tokens_details":{"cached_tokens":5},"completion_tokens":2}}\n\ndata: [DONE]\n\n');
        } else {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 5 }, completion_tokens: 2 } }));
        }
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, url: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
async function startGateway(models, extra = {}) {
  const cfg = { ...structuredClone(defaultConfig), mode: 'auto', ...extra, models };
  const { server, state } = createGateway(cfg);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, state, url: `http://127.0.0.1:${server.address().port}` };
}
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

{
  const up = await mockUpstream();
  const gw = await startGateway([{ name: 'm1', baseUrl: up.url, price: { input: 1, cached: 0.1, output: 2 } }]);

  const list = await (await fetch(gw.url + '/v1/models')).json();
  check('集成 /v1/models 列表', () => assert.deepEqual(list.data.map(m => m.id), ['m1']));
  const one = await fetch(gw.url + '/v1/models/m1');
  check('集成 /v1/models/:id', () => assert.equal(one.status, 200));
  const missing = await fetch(gw.url + '/v1/models/nope');
  check('集成 /v1/models 未知模型 404', () => assert.equal(missing.status, 404));

  const g = await (await post(gw.url + '/v1beta/models/m1:generateContent',
    { contents: [{ parts: [{ text: 'ping' }] }] }, { 'user-agent': 'Obsidian/1.0' })).json();
  check('集成 Gemini generateContent', () => {
    assert.equal(g.candidates[0].content.parts[0].text, 'pong');
    assert.equal(g.candidates[0].finishReason, 'STOP');
    assert.equal(g.usageMetadata.promptTokenCount, 10);
  });

  const gs = await (await post(gw.url + '/v1beta/models/m1:streamGenerateContent?alt=sse',
    { contents: [{ parts: [{ text: 'ping' }] }] })).text();
  check('集成 Gemini stream SSE', () => assert.ok(gs.includes('data:') && gs.includes('po') && gs.includes('ng')));

  const ga = await (await post(gw.url + '/v1beta/models/m1:streamGenerateContent',
    { contents: [{ parts: [{ text: 'ping' }] }] })).json();
  check('集成 Gemini stream 数组帧', () => assert.ok(Array.isArray(ga) && ga.at(-1).candidates[0].finishReason === 'STOP'));

  const oc = await (await post(gw.url + '/api/chat',
    { model: 'm1', stream: false, messages: [{ role: 'user', content: 'ping' }] }, { 'user-agent': 'Cherry Studio/1' })).json();
  check('集成 Ollama /api/chat 非流式', () => {
    assert.equal(oc.message.content, 'pong'); assert.equal(oc.done, true); assert.equal(oc.prompt_eval_count, 10);
  });

  const os = await (await post(gw.url + '/api/chat',
    { model: 'm1', messages: [{ role: 'user', content: 'ping' }] })).text();
  check('集成 Ollama /api/chat NDJSON 流式', () => {
    const lines = os.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines.map(l => l.message.content).join(''), 'pong');
    assert.equal(lines.at(-1).done, true);
  });

  const og = await (await post(gw.url + '/api/generate',
    { model: 'm1', prompt: 'ping', stream: false })).json();
  check('集成 Ollama /api/generate', () => assert.equal(og.response, 'pong'));

  const bad = await post(gw.url + '/api/chat', { model: 'm1' });
  check('集成 Ollama 非法请求 400', () => assert.equal(bad.status, 400));

  // field tolerance on native Chat: unknown fields, function calling, JSON mode, image part
  const tol = await post(gw.url + '/v1/chat/completions', {
    model: 'm1', stream: false, temperature: 0.3, top_p: 0.8, max_tokens: 16,
    response_format: { type: 'json_object' }, unknown_field_xyz: { a: 1 },
    tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
  });
  check('集成 Chat 字段容错透传', () => {
    assert.equal(tol.status, 200);
    const sent = up.seen.at(-1).body;
    assert.equal(sent.unknown_field_xyz.a, 1);
    assert.equal(sent.response_format.type, 'json_object');
    assert.equal(sent.messages[0].content[1].type, 'image_url');
  });
  await tol.text();

  const stats = await (await fetch(gw.url + '/__panel/api/stats')).json();
  check('集成 stats 软件分类', () => {
    assert.ok(stats.bySoftware.writing.requests >= 1);
    assert.ok(stats.bySoftware.chat.requests >= 1);
  });

  const wiz = await (await post(gw.url + '/__panel/api/wizard', { test: true })).json();
  check('集成 向导本地自检全过', () => {
    assert.equal(wiz.test.mock, true);
    assert.equal(wiz.test.ok, true, JSON.stringify(wiz.test.checks));
  });

  gw.server.close(); up.srv.close();
}
console.log(`\n${passed} compat tests passed`);
