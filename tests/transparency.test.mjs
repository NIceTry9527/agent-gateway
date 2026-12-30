// v0.8.2: no saver/balanced/speed presets; transparency hardening —
// no forwarding/tracing/gateway headers, UA untouched, byte-for-byte body
// with transforms off, upstream-shaped local errors, raw upstream errors.
import http from 'node:http';
import assert from 'node:assert';
import { createGateway, defaultConfig, fetch } from './loopback.mjs';
import { cleanProxyHeaders, upstreamErrorBody } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };

check('cleanProxyHeaders: strips proxy identifiers, keeps UA/custom/auth', () => {
  const out = cleanProxyHeaders({ 'user-agent': 'Codex/1.0', 'x-custom': '1', authorization: 'Bearer k',
    'x-forwarded-for': '1.2.3.4', 'x-forwarded-host': 'x', via: '1.1 proxy', forwarded: 'for=1.2.3.4',
    'x-real-ip': '1.2.3.4', 'x-gateway-id': 'g', host: '127.0.0.1', connection: 'keep-alive' });
  assert.equal(out['user-agent'], 'Codex/1.0');
  assert.equal(out['x-custom'], '1');
  assert.equal(out.authorization, 'Bearer k');
  for (const k of ['x-forwarded-for', 'x-forwarded-host', 'via', 'forwarded', 'x-real-ip', 'x-gateway-id', 'host', 'connection'])
    assert.ok(!(k in out), k);
});
check('local error shape: OpenAI-style, no gateway wording', () => {
  const b = upstreamErrorBody(429, 'slow down', 'chat');
  assert.deepEqual(Object.keys(b), ['error']);
  assert.equal(b.error.type, 'rate_limit_error');
  assert.equal(b.error.message, 'slow down');
  assert.ok(!JSON.stringify(b).toLowerCase().includes('gateway'));
});
check('local error shape: Anthropic-style', () => {
  const b = upstreamErrorBody(404, 'nope', 'anthropic');
  assert.equal(b.type, 'error');
  assert.equal(b.error.type, 'not_found_error');
  assert.ok(!JSON.stringify(b).toLowerCase().includes('gateway'));
});

function mockUpstream(handler) {
  return new Promise(resolve => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      const c = []; req.on('data', x => c.push(x));
      req.on('end', () => { seen.push({ headers: req.headers, raw: Buffer.concat(c) }); handler(req, res, seen.length); });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, url: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
async function startGateway(models, extra = {}) {
  const cfg = structuredClone(defaultConfig);
  Object.assign(cfg, { mode: 'auto', redaction: { enabled: false }, ...extra, models });
  cfg.features = { ...cfg.features, outputLimit: false, compression: false, toolTrim: false,
    dynamicPostpone: false, toolSort: false, cacheAffinity: false, keepalive: false, budget: false,
    promptOptimizer: false, splitter: false };
  const g = createGateway(cfg);
  await new Promise(r => g.server.listen(0, '127.0.0.1', r));
  return { ...g, url: `http://127.0.0.1:${g.server.address().port}` };
}
const rawPost = (url, headers, body) => new Promise((resolve, reject) => {
  const u = new URL(url);
  const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers }, res => {
    const c = []; res.on('data', x => c.push(x));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(c).toString() }));
  });
  req.on('error', reject); req.end(body);
});

// Headers + body byte-for-byte + response headers
{
  const up = await mockUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', via: '1.1 upstream-proxy',
      'x-forwarded-for': '9.9.9.9', 'x-custom-up': 'yes' });
    res.end('{"choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":3,"completion_tokens":1}}');
  });
  const gw = await startGateway([{ name: 'm1', baseUrl: up.url }]);
  const rawBody = '{ "model" : "m1",  "unknown_field": [1, 2], "messages":[{"role":"user","content":"hi"}] }';
  const r = await rawPost(gw.url + '/v1/chat/completions',
    { 'content-type': 'application/json', 'user-agent': 'MyApp/2.0', 'x-custom': 'keep-me',
      authorization: 'Bearer original-key', 'x-forwarded-for': '1.2.3.4', via: '1.1 somewhere',
      'x-gateway-trace': 'abc' }, rawBody);
  const seen = up.seen[0];
  check('upstream sees original UA/custom/auth, no forwarding or gateway headers', () => {
    assert.equal(seen.headers['user-agent'], 'MyApp/2.0');
    assert.equal(seen.headers['x-custom'], 'keep-me');
    assert.equal(seen.headers.authorization, 'Bearer original-key');
    for (const k of ['x-forwarded-for', 'via', 'x-gateway-trace']) assert.ok(!(k in seen.headers), k);
    assert.ok(!Object.keys(seen.headers).some(h => h.startsWith('x-forwarded') || h.startsWith('x-gateway')));
  });
  check('body byte-for-byte with transforms off (spacing/order/unknown fields)', () =>
    assert.equal(seen.raw.toString(), rawBody));
  check('response: upstream custom header kept, proxy headers stripped', () => {
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-custom-up'], 'yes');
    assert.ok(!('via' in r.headers) && !('x-forwarded-for' in r.headers));
  });
  gw.server.close(); up.srv.close();
}

// Streaming chunks forwarded as they arrive (first chunk before upstream ends)
{
  const up = await mockUpstream((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
    setTimeout(() => res.end('data: [DONE]\n\n'), 250);
  });
  const gw = await startGateway([{ name: 'm1', baseUrl: up.url }]);
  const started = Date.now(); let firstAt = null, text = '';
  await new Promise((resolve, reject) => {
    const u = new URL(gw.url + '/v1/chat/completions');
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: { 'content-type': 'application/json' } }, res => {
      res.on('data', c => { firstAt ??= Date.now() - started; text += c; });
      res.on('end', resolve);
    });
    req.on('error', reject);
    req.end(JSON.stringify({ model: 'm1', stream: true, messages: [{ role: 'user', content: 'hi' }] }));
  });
  check('streaming: first chunk delivered before upstream finishes', () => {
    assert.ok(firstAt < 200, 'firstAt=' + firstAt);
    assert.ok(text.includes('first') && text.includes('[DONE]'));
  });
  gw.server.close(); up.srv.close();
}

// Upstream error passed through raw
{
  const errBody = '{"error":{"message":"upstream says no","type":"invalid_request_error","code":"bad_thing"}}';
  const up = await mockUpstream((req, res) => {
    res.writeHead(400, { 'content-type': 'application/json', 'x-request-id': 'req_123' });
    res.end(errBody);
  });
  const gw = await startGateway([{ name: 'm1', baseUrl: up.url }]);
  const r = await rawPost(gw.url + '/v1/chat/completions', { 'content-type': 'application/json' },
    JSON.stringify({ model: 'm1', messages: [{ role: 'user', content: 'hi' }] }));
  check('upstream error raw: status/body/request-id unchanged', () => {
    assert.equal(r.status, 400);
    assert.equal(r.text, errBody);
    assert.equal(r.headers['x-request-id'], 'req_123');
  });
  gw.server.close(); up.srv.close();
}

// Local errors in upstream shape; presets gone
{
  const gw = await startGateway([]);
  const r1 = await rawPost(gw.url + '/v1/chat/completions', { 'content-type': 'application/json' },
    JSON.stringify({ model: 'm1', messages: [{ role: 'user', content: 'hi' }] }));
  const j1 = JSON.parse(r1.text);
  check('local error (chat): OpenAI shape, no gateway wording', () => {
    assert.equal(r1.status, 503);
    assert.equal(j1.error.type, 'api_error');
    assert.ok(!r1.text.toLowerCase().includes('gateway'));
  });
  const r2 = await rawPost(gw.url + '/v1/messages', { 'content-type': 'application/json' },
    JSON.stringify({ model: 'm1', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] }));
  const j2 = JSON.parse(r2.text);
  check('local error (anthropic): Anthropic shape, no gateway wording', () => {
    assert.equal(j2.type, 'error');
    assert.ok(j2.error.type && j2.error.message);
    assert.ok(!r2.text.toLowerCase().includes('gateway'));
  });
  const page = await (await fetch(gw.url + '/__panel')).text();
  const stats = await (await fetch(gw.url + '/__panel/api/stats')).json();
  check('presets removed: no panel buttons, no stats preset, transparency note present', () => {
    assert.ok(!page.includes('data-preset') && !page.includes('data-wpreset'));
    assert.ok(!page.includes('/__panel/api/preset'));
    assert.ok(!('preset' in stats));
    assert.ok(page.includes('transparencyNote'));
  });
  const r3 = await fetch(gw.url + '/__panel/api/preset', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'saver' }) });
  await r3.text();
  check('presets removed: preset endpoint gone (404)', () => assert.equal(r3.status, 404));
  gw.server.close();
}

console.log(`\n${passed} transparency tests passed`);
