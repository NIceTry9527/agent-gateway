// The wizard never inherits configured models, credentials, persistence,
// custom policy or keepalive. Both ends of the check live on loopback.
import http from 'node:http';
import { once } from 'node:events';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

export async function localCheck(createGateway, defaults, features) {
  const checks = [];
  const mock = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { res.writeHead(400).end(); return; }
    const ok = req.url === '/v1/chat/completions' && body?.model === 'demo' && body.messages?.at?.(-1)?.content === 'ping';
    res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }] }));
  });
  let server;
  try {
    const cfg = structuredClone(defaults);
    cfg.features.panel = false; cfg.features.localCheck = false;
    cfg.requirePanelToken = true;
    cfg.models = [{ name: 'demo', protocol: 'chat', baseUrl: await listen(mock) + '/v1' }];
    ({ server } = createGateway(cfg));
    const base = await listen(server);
    const run = async (name, path, body, matches) => {
      try {
        const r = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(3000),
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        checks.push({ name, ok: r.ok && !!matches(await r.json()) });
      } catch { checks.push({ name, ok: false }); }
    };
    const messages = [{ role: 'user', content: 'ping' }];
    if (features.modelList) await run('Models', '/v1/models', undefined, x => x.data[0].id === 'demo');
    await run('OpenAI Chat', '/v1/chat/completions', { model: 'demo', messages }, x => x.choices[0].message.content === 'pong');
    await run('Responses', '/v1/responses', { model: 'demo', input: 'ping' }, x => x.output_text === 'pong');
    await run('Anthropic', '/v1/messages', { model: 'demo', messages, max_tokens: 8 }, x => x.content[0].text === 'pong');
    if (features.gemini) await run('Gemini', '/v1beta/models/demo:generateContent', { contents: [{ parts: [{ text: 'ping' }] }] }, x => x.candidates[0].content.parts[0].text === 'pong');
    if (features.ollama) {
      await run('Ollama chat', '/api/chat', { model: 'demo', messages, stream: false }, x => x.message.content === 'pong');
      await run('Ollama generate', '/api/generate', { model: 'demo', prompt: 'ping', stream: false }, x => x.response === 'pong');
    }
  } catch { checks.push({ name: 'Loopback', ok: false }); }
  finally {
    for (const s of [server, mock]) if (s?.listening) { s.close(); s.closeAllConnections(); }
  }
  return { mock: true, ok: checks.length > 0 && checks.every(c => c.ok), checks };
}
