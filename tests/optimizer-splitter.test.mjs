import assert from 'node:assert';
import http from 'node:http';
import { createGateway, defaultConfig, fetch } from './loopback.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const post = async (port, path, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
};

// mock upstream
let upstreamHits = 0, lastUpstreamBody = null;
const upstream = http.createServer(async (req, res) => {
  upstreamHits++;
  const chunks = []; for await (const c of req) chunks.push(c);
  lastUpstreamBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ id: 'x', model: 'mock', choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 10 } }));
});
const upPort = await listen(upstream);

const cfg = structuredClone(defaultConfig);
cfg.models = [{ name: 'mock', protocol: 'chat', baseUrl: `http://127.0.0.1:${upPort}/v1`, price: { input: 1, cached: 0.1, output: 2 } }];
const gw = createGateway(cfg);
const port = await listen(gw.server);

// 1. default: analysis recorded, original prompt untouched
let r = await post(port, '/v1/chat/completions', { model: 'mock', messages: [{ role: 'user', content: '帮我润色上面那段，处理一下' }] });
check('proxy ok', () => assert.equal(r.status, 200));
check('original untouched by default', () => assert.equal(lastUpstreamBody.messages[0].content, '帮我润色上面那段，处理一下'));
let stats = await (await fetch(`http://127.0.0.1:${port}/__panel/api/stats`)).json();
check('version 0.8.10', () => assert.equal(stats.version, '0.8.10'));
check('optimizer analysis in stats', () => {
  assert.equal(stats.optimizer.last.type, 'text-polish');
  assert.ok(stats.optimizer.last.score < 100);
  assert.equal(stats.optimizer.apply, false);
  assert.ok(stats.optimizer.types.length === 7);
});
if (process.argv.includes('--with-audit')) check('audit still off by default', () => assert.equal(stats.audit.enabled, false));

// 2. analyze endpoint with manual type correction
r = await post(port, '/__panel/api/optimize/analyze', { text: '修复 src/app.js 的 bug，报错 TypeError，Node 20', type: 'code' });
check('analyze endpoint + override', () => {
  assert.equal(r.json.analysis.type, 'code');
  assert.ok(r.json.splitMode);
});

// 3. apply preview diff + reversible original
const dup = '要求：写一篇介绍\n要求：写一篇介绍\n原文：测试内容';
r = await post(port, '/__panel/api/optimize/apply-preview', { text: dup });
check('apply preview diff/original', () => {
  assert.equal(r.json.original, dup);
  assert.ok(Array.isArray(r.json.diff));
});

// 4. confirm apply -> later request rewritten (dedupe)
r = await post(port, '/__panel/api/optimize/confirm-apply', { apply: true });
check('confirm apply on', () => assert.equal(r.json.apply, true));
await post(port, '/v1/chat/completions', { model: 'mock', messages: [{ role: 'user', content: dup }] });
check('applied to later request', () => assert.ok(!lastUpstreamBody.messages[0].content.includes('要求：写一篇介绍\n要求：写一篇介绍')));
await post(port, '/__panel/api/optimize/confirm-apply', { apply: false });

// 5. split preview + export bundle (no send)
const long = '背景：本地工具。\n' + ['市场分析与规模测算', '用户访谈记录整理', '候选方案成本对比', '结论建议清单汇总'].map((t, i) => `${i + 1}. ${t}：${(t + '的详细要求与验收标准。').repeat(60)}`).join('\n');
r = await post(port, '/__panel/api/split/preview', { text: long });
check('split preview direct', () => {
  assert.equal(r.json.mode.mode, 'direct');
  assert.ok(r.json.preview.subtasks.length >= 3);
});
const hitsBefore = upstreamHits;
r = await post(port, '/__panel/api/split/confirm', { text: long, send: false });
check('export bundle does not send', () => {
  assert.equal(upstreamHits, hitsBefore);
  assert.ok(r.json.bundle);
  assert.ok(r.json.requests.length >= 3);
});

// 6. confirm split + parallel send + summary
r = await post(port, '/__panel/api/split/confirm', { text: long, send: true });
check('split parallel send + summary', () => {
  assert.ok(upstreamHits > hitsBefore);
  assert.equal(r.json.summary.done, r.json.summary.total);
  assert.ok(r.json.summary.summaryEn);
});
stats = await (await fetch(`http://127.0.0.1:${port}/__panel/api/stats`)).json();
check('split results in stats', () => assert.ok(stats.splitter.results.total >= 3));

// 7. discuss-first detection via analyze
r = await post(port, '/__panel/api/optimize/analyze', { text: '你觉得这个方案怎么样？', messages: [
  { role: 'user', content: '我想做个工具，你觉得呢？' }, { role: 'assistant', content: '可以考虑几个方向' },
  { role: 'user', content: '哪个方向好？' }, { role: 'assistant', content: '看场景' },
  { role: 'user', content: '你觉得这个方案怎么样？' }] });
check('discuss-first mode', () => assert.equal(r.json.splitMode.mode, 'discuss-first'));

gw.server.close(); upstream.close();
console.log(`\n${passed} optimizer-splitter integration tests passed`);
