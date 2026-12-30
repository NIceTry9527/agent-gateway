import http from 'node:http';
import assert from 'node:assert';
import { createGateway, defaultConfig, fetch } from './loopback.mjs';
import { redact } from '../src/redact.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };

function mockUpstream(handler) {
  return new Promise(resolve => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => { seen.push({ headers: req.headers, body: Buffer.concat(chunks).toString() }); handler(req, res, seen.length); });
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
const chatBody = { model: 'm1', stream: true, messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'f' } }] };
const sse = res => { res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: {"choices":[{"delta":{"content":"he"}}]}\n\n');
  res.end('data: {"choices":[],"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":80},"completion_tokens":10}}\n\ndata: [DONE]\n\n'); };

// 1. transparent pass-through: body & headers unchanged, SSE raw
{
  const up = await mockUpstream((req, res) => sse(res));
  const gw = await startGateway([{ name: 'm1', baseUrl: up.url, price: { input: 1, cached: 0.1, output: 2 }, contextLimit: 100000 }]);
  const r = await fetch(gw.url + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Codex/1.0' }, body: JSON.stringify(chatBody) });
  const text = await r.text();
  check('透传: SSE 原样', () => assert.ok(text.includes('[DONE]') && text.includes('"he"')));
  check('透传: 请求体未改', () => assert.equal(up.seen[0].body, JSON.stringify(chatBody)));
  check('透传: UA 未改、无追踪头', () => { assert.equal(up.seen[0].headers['user-agent'], 'Codex/1.0');
    assert.ok(!Object.keys(up.seen[0].headers).some(h => h.startsWith('x-gateway') || h.startsWith('x-forwarded'))); });
  check('指标: 缓存%与费用', () => { const q = gw.state.requests[0]; assert.equal(q.cachePct, 80); assert.ok(q.cost > 0); });
  gw.server.close(); up.srv.close();
}
// 2. failover on 429 + circuit breaker
{
  const bad = await mockUpstream((req, res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"error":"rate"}'); });
  const good = await mockUpstream((req, res) => sse(res));
  const gw = await startGateway(
    [{ name: 'm1', baseUrl: bad.url }, { name: 'm2', upstreamModel: 'm1', baseUrl: good.url }],
    { circuit: { failureThreshold: 2, cooldownMs: 60000 } });
  for (let i = 0; i < 2; i++) {
    const r = await fetch(gw.url + '/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json', 'x-session-id': 's' + i }, body: JSON.stringify(chatBody) });
    assert.equal(r.status, 200); await r.text();
  }
  check('换模型: 429 自动切到第二模型', () => assert.equal(good.seen.length, 2));
  check('熔断: 连续失败后打开', () => assert.ok(gw.state.health.get('m1').openUntil > Date.now()));
  const r3 = await fetch(gw.url + '/v1/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(chatBody) });
  await r3.text();
  check('熔断: 冷却期不再打坏模型', () => assert.equal(bad.seen.length, 2));
  gw.server.close(); bad.srv.close(); good.srv.close();
}
// 3. concurrency queue
{
  let concurrent = 0, maxConcurrent = 0;
  const up = await mockUpstream((req, res) => { concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent);
    setTimeout(() => { concurrent--; sse(res); }, 120); });
  const gw = await startGateway([{ name: 'm1', baseUrl: up.url }], { concurrency: { global: 2, perModel: 2 } });
  await Promise.all(Array.from({ length: 5 }, () =>
    fetch(gw.url + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(chatBody) }).then(r => r.text())));
  check('并发: 上限 2 不超、排队不拒绝', () => { assert.equal(maxConcurrent, 2); assert.equal(up.seen.length, 5); });
  gw.server.close(); up.srv.close();
}
// 4. redaction
if (process.argv.includes('--sensitive-fixtures')) check('脱敏: 密钥/路径/链接参数', () => {
  const s = redact('Bearer abcdefghij sk-1234567890abcdef C:\\Users\\someone\\x https://a.b/c?token=zzz&sign=yyy');
  assert.ok(!s.includes('abcdefghij') && !s.includes('someone') && !s.includes('zzz') && !s.includes('yyy'), s);
});
// 5. panel + stats
{
  const gw = await startGateway([]);
  const page = await (await fetch(gw.url + '/__panel')).text();
  const stats = await (await fetch(gw.url + '/__panel/api/stats')).json();
  check('面板: 页面含饼图与特别感谢', () => assert.ok(page.includes('pieTokens') && page.includes('特别感谢')));
  check('面板: stats 含内存', () => assert.ok(stats.rssMB > 0));
  gw.server.close();
}
console.log(`\n${passed} tests passed`);
