// Text-generation clients share the gateway's Chat policy/routing path. Only
// requests on these routes are rewritten. Upstream protocols stay independent.
import { once } from 'node:events';
import { normalizeResponse, StreamTranslator } from './convert.mjs';
import { redactSensitive } from './redact.mjs';

export function entrance(url, features, accept = '') {
  const path = url.pathname.replace(/\/$/, '');
  const match = /^\/(?:v1(?:beta)?\/)?models\/([^/]+):(generateContent|streamGenerateContent)$/.exec(path);
  if (match && features.gemini) {
    const stream = match[2] === 'streamGenerateContent';
    const sse = url.searchParams.get('alt') === 'sse' || /text\/event-stream/i.test(accept);
    return { kind: 'gemini', model: match[1], stream, framing: stream ? (sse ? 'sse' : 'array') : 'json' };
  }
  if (features.ollama && ['/api/chat', '/api/generate'].includes(path)) {
    return { kind: path === '/api/chat' ? 'ollama-chat' : 'ollama-generate' };
  }
  return null;
}

export function modelList(models) {
  const names = new Set(models.filter(m => m.enabled !== false && m.name).map(m => m.name));
  return { object: 'list', data: [...names].map(id => ({ id, object: 'model', created: 0, owned_by: 'local' })) };
}

const text = value => ({ type: 'text', text: value });
const image = url => ({ type: 'image_url', image_url: { url } });
const compact = parts => parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts;
const stringify = v => typeof v === 'string' ? v : JSON.stringify(v ?? {});
const call = (id, f) => ({ id, type: 'function', function: { name: f.name, arguments: stringify(f.args ?? f.arguments) } });
const requireInput = (ok, message) => { if (!ok) throw new TypeError(message); };

function parameters(out, src, names) {
  for (const [from, to] of Object.entries(names)) if (src?.[from] != null) out[to] = src[from];
}
function jsonFormat(schema) {
  return schema && typeof schema === 'object'
    ? { type: 'json_schema', json_schema: { name: 'result', schema } } : { type: 'json_object' };
}

// Gemini's OpenAPI-style schemas use upper-case enum names. Only change
// schema nodes, not property names, enum values or descriptions.
function geminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const result = { ...schema };
  if (typeof schema.type === 'string') result.type = schema.type.toLowerCase();
  if (schema.properties) result.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, geminiSchema(v)]));
  if (schema.items) result.items = geminiSchema(schema.items);
  if (Array.isArray(schema.anyOf)) result.anyOf = schema.anyOf.map(geminiSchema);
  return result;
}

function geminiRequest(b, route) {
  let model;
  try { model = decodeURIComponent(route.model); } catch { throw new TypeError('Invalid model name'); }
  const messages = [], out = { model, messages, stream: route.stream };
  const system = b.systemInstruction ?? b.system_instruction;
  if (system) {
    const content = typeof system === 'string' ? system : system.parts?.map(p => p.text).join('\n');
    if (content) messages.push({ role: 'system', content });
  }
  requireInput(Array.isArray(b.contents) && b.contents.length, 'Expected non-empty contents');
  let sequence = 0;
  const pending = [];
  for (const c of b.contents) {
    requireInput(Array.isArray(c?.parts) && c.parts.length, 'Expected content parts');
    const role = c.role === 'model' ? 'assistant' : 'user';
    let parts = [], calls = [];
    function flush() {
      if (!parts.length && !calls.length) return;
      const m = { role, content: parts.length ? compact(parts) : null };
      if (calls.length) m.tool_calls = calls;
      messages.push(m); parts = []; calls = [];
    }
    for (const p of c.parts) {
      const data = p.inlineData ?? p.inline_data;
      const fc = p.functionCall ?? p.function_call, fr = p.functionResponse ?? p.function_response;
      if (typeof p.text === 'string') parts.push(text(p.text));
      else if (data?.data && /^image\//.test(data.mimeType ?? data.mime_type)) {
        parts.push(image(`data:${data.mimeType ?? data.mime_type};base64,${data.data}`));
      } else if (fc?.name) {
        const id = fc.id || `call_${++sequence}`;
        pending.push({ name: fc.name, id }); calls.push(call(id, fc));
      } else if (fr?.name) {
        flush();
        const i = pending.findIndex(t => fr.id ? t.id === fr.id : t.name === fr.name);
        const id = i >= 0 ? pending.splice(i, 1)[0].id : fr.id;
        requireInput(id, 'Unmatched function response');
        messages.push({ role: 'tool', tool_call_id: id, content: stringify(fr.response) });
      } else throw new TypeError('Unsupported content part');
    }
    flush();
  }
  const g = b.generationConfig ?? b.generation_config ?? {};
  parameters(out, g, { temperature: 'temperature', topP: 'top_p', top_p: 'top_p', maxOutputTokens: 'max_tokens',
    max_output_tokens: 'max_tokens', stopSequences: 'stop', stop_sequences: 'stop', seed: 'seed',
    presencePenalty: 'presence_penalty', frequencyPenalty: 'frequency_penalty' });
  if ((g.responseMimeType ?? g.response_mime_type) === 'application/json') {
    out.response_format = jsonFormat(g.responseJsonSchema ?? g.response_json_schema ?? geminiSchema(g.responseSchema ?? g.response_schema));
  }
  const declarations = b.tools?.flatMap(t => t.functionDeclarations ?? t.function_declarations ?? []) || [];
  if (declarations.length) out.tools = declarations.map(f => ({ type: 'function', function: {
    name: f.name, description: f.description, parameters: f.parametersJsonSchema ?? f.parameters_json_schema ?? geminiSchema(f.parameters) ?? { type: 'object' },
  } }));
  const fc = b.toolConfig?.functionCallingConfig ?? b.tool_config?.function_calling_config;
  const allowed = fc?.allowedFunctionNames ?? fc?.allowed_function_names;
  if (fc?.mode === 'ANY' && allowed?.length === 1) {
    out.tool_choice = { type: 'function', function: { name: allowed[0] } };
  } else if (['NONE', 'AUTO', 'ANY'].includes(fc?.mode)) out.tool_choice = { NONE: 'none', AUTO: 'auto', ANY: 'required' }[fc.mode];
  return out;
}

function ollamaContent(m) {
  requireInput(m.images == null || Array.isArray(m.images), 'Expected an array of images');
  if (!m.images?.length) return m.content ?? '';
  const parts = m.content ? [text(m.content)] : [];
  for (const data of m.images) {
    requireInput(typeof data === 'string', 'Expected base64 image data');
    const mime = data.startsWith('/9j/') ? 'jpeg' : data.startsWith('UklGR') ? 'webp' : data.startsWith('R0lG') ? 'gif' : 'png';
    parts.push(image(data.startsWith('data:') ? data : `data:image/${mime};base64,${data}`));
  }
  return parts;
}
function ollamaRequest(b, route) {
  requireInput(typeof b.model === 'string' && b.model.trim(), 'Expected model');
  requireInput(b.stream == null || typeof b.stream === 'boolean', 'Expected boolean stream');
  route.stream = b.stream !== false;
  route.framing = route.stream ? 'ndjson' : 'json';
  const messages = [], out = { model: b.model, messages, stream: route.stream };
  if (b.system) messages.push({ role: 'system', content: b.system });
  if (route.kind === 'ollama-generate') {
    requireInput(typeof b.prompt === 'string' && (b.prompt.length || b.images?.length), 'Expected prompt');
    messages.push({ role: 'user', content: ollamaContent({ content: b.prompt, images: b.images }) });
  } else {
    requireInput(Array.isArray(b.messages) && b.messages.length, 'Expected non-empty messages');
    let sequence = 0;
    const pending = [];
    for (const m of b.messages) {
      requireInput(typeof m?.role === 'string', 'Expected message role');
      const msg = { role: m.role, content: ollamaContent(m) };
      if (m.tool_calls?.length) msg.tool_calls = m.tool_calls.map(tc => {
        const item = call(tc.id || `call_${++sequence}`, tc.function);
        pending.push(item); return item;
      });
      if (m.role === 'tool') {
        const i = pending.findIndex(tc => m.tool_call_id ? tc.id === m.tool_call_id : !m.tool_name || m.tool_name === tc.function.name);
        msg.tool_call_id = i >= 0 ? pending.splice(i, 1)[0].id : m.tool_call_id;
        requireInput(msg.tool_call_id, 'Unmatched tool response');
      }
      messages.push(msg);
    }
    if (b.tools) out.tools = b.tools;
  }
  parameters(out, b.options, { temperature: 'temperature', top_p: 'top_p', stop: 'stop', seed: 'seed',
    presence_penalty: 'presence_penalty', frequency_penalty: 'frequency_penalty' });
  if (b.options?.num_predict > 0) out.max_tokens = b.options.num_predict;
  if (b.format === 'json' || (b.format && typeof b.format === 'object')) out.response_format = jsonFormat(b.format);
  return out;
}

export function clientRequest(b, route) {
  requireInput(b && typeof b === 'object' && !Array.isArray(b), 'Expected a JSON object');
  return route.kind === 'gemini' ? geminiRequest(b, route) : ollamaRequest(b, route);
}

export function clientError(route, code, reason) {
  const message = redactSensitive(typeof reason === 'string' ? reason.slice(0, 512) : `Upstream HTTP ${code}`);
  const status = ({ 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED',
    404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 503: 'UNAVAILABLE', 504: 'DEADLINE_EXCEEDED' })[code] || 'INTERNAL';
  return route.kind === 'gemini' ? { error: { code, message, status } } : { error: message };
}

export function clientResult(route, model, n, final = true) {
  const u = n.usage;
  const calls = (n.toolCalls || []).map(t => ({ name: t.name, args: typeof t.arguments === 'object' ? t.arguments : JSON.parse(t.arguments || '{}'), id: t.id }));
  if (route.kind === 'gemini') {
    const parts = n.text ? [{ text: n.text }] : [];
    for (const f of calls) parts.push({ functionCall: f });
    const candidate = { index: 0, content: { role: 'model', parts } };
    if (final) candidate.finishReason = n.finish === 'length' ? 'MAX_TOKENS' : n.finish === 'content_filter' ? 'SAFETY' : 'STOP';
    const result = { candidates: [candidate], modelVersion: model };
    if (final && u) result.usageMetadata = { promptTokenCount: u.input, cachedContentTokenCount: u.cached,
      candidatesTokenCount: u.output, totalTokenCount: u.input + u.output };
    return result;
  }
  const result = { model, created_at: new Date().toISOString(), done: final };
  if (route.kind === 'ollama-generate') result.response = n.text;
  else {
    result.message = { role: 'assistant', content: n.text };
    if (calls.length) result.message.tool_calls = calls.map(f => ({ function: { name: f.name, arguments: f.args } }));
  }
  if (final) {
    result.done_reason = n.finish === 'length' ? 'length' : 'stop';
    if (u) { result.prompt_eval_count = u.input; result.eval_count = u.output; }
  }
  return result;
}

const types = { json: 'application/json', array: 'application/json', sse: 'text/event-stream', ndjson: 'application/x-ndjson' };

// Emit each delta immediately, holding only incomplete function arguments
// until the final frame. Never emit a success terminator after a stream error.
export function writeClient(res, route, obj, final, status = 200) {
  const first = !res.headersSent;
  const format = first && status >= 400 ? 'json' : route.framing;
  if (first) res.writeHead(status, { 'content-type': types[format] + '; charset=utf-8', 'cache-control': 'no-store' });
  const json = JSON.stringify(obj);
  const frame = format === 'sse' ? `data: ${json}\n\n` : format === 'ndjson' ? json + '\n'
    : format === 'array' ? (first ? '[' : ',') + json + (final ? ']' : '') : json;
  if (final) { res.end(frame); return true; }
  return res.write(frame);
}

export async function readClientReply(up, proto, res, route, model, onByte) {
  const stream = route.stream && !/application\/json/i.test(up.headers['content-type'] || '');
  const tr = stream ? new StreamTranslator(proto, 'normalized', model) : null;
  let raw = '';
  up.setEncoding('utf8');
  const reading = new AbortController();
  const cancel = () => { reading.abort(); up.destroy(); };
  res.once('close', cancel);
  try {
    for await (const chunk of up) {
      onByte();
      if (!tr) { raw += chunk; continue; }
      const delta = tr.feed(chunk);
      if (delta && !writeClient(res, route, clientResult(route, model, { text: delta }, false), false)) {
        await once(res, 'drain', { signal: reading.signal });
      }
    }
    if (!tr) {
      const obj = JSON.parse(raw);
      if (obj?.error || obj?.status === 'failed' || !(proto === 'chat' ? obj?.choices?.[0]?.message
        : proto === 'responses' ? obj?.output || obj?.output_text != null : Array.isArray(obj?.content))) {
        throw new Error('Invalid upstream response');
      }
      const n = normalizeResponse(obj, proto);
      if (route.stream && n.text) writeClient(res, route, clientResult(route, model, { text: n.text }, false), false);
      return n;
    }
    const tail = tr.feed('\n\n');
    if (tail) writeClient(res, route, clientResult(route, model, { text: tail }, false), false);
    if (!tr.complete) throw new Error('Incomplete upstream stream');
    return tr.normalized();
  } finally { res.off('close', cancel); }
}

// A single downstream stream spans all explicitly enabled continuations.
export async function clientReply(up, proto, res, route, model, onByte, follow, limit) {
  const aggregate = { text: '', toolCalls: [], usage: null, finish: null };
  for (let round = 0; ; round++) {
    if (res.destroyed) { up.destroy(); throw new Error('Client closed'); }
    if (up.statusCode >= 400) {
      let raw = '';
      up.setEncoding('utf8');
      for await (const chunk of up) { onByte(); if (raw.length < 8192) raw += chunk.slice(0, 8192); }
      let reason;
      try { const obj = JSON.parse(raw); reason = obj.error?.message ?? obj.error ?? obj.message; } catch {}
      writeClient(res, route, clientError(route, up.statusCode, reason), true, up.statusCode);
      return { ...aggregate, finish: 'error', status: up.statusCode };
    }
    const n = await readClientReply(up, proto, res, route, model, onByte);
    aggregate.text += n.text; aggregate.toolCalls.push(...n.toolCalls); aggregate.finish = n.finish;
    if (n.usage) {
      aggregate.usage ??= {};
      for (const [key, value] of Object.entries(n.usage)) {
        if (value != null) aggregate.usage[key] = (aggregate.usage[key] || 0) + Number(value);
      }
    }
    if (n.finish !== 'length' || round >= limit || n.toolCalls.length || res.destroyed) break;
    up = await follow(aggregate.text, round + 1);
  }
  const final = route.stream ? { ...aggregate, text: '' } : aggregate;
  writeClient(res, route, clientResult(route, model, final), true);
  return aggregate;
}
