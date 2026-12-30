// Protocol conversion: Anthropic Messages <-> OpenAI Chat <-> OpenAI Responses.
// Same-protocol traffic never passes through here (pure byte pass-through in gateway).
// Conversion preserves text, tool calls/results, images and ordering.

const textOf = c => typeof c === 'string' ? c
  : Array.isArray(c) ? c.filter(b => b.type === 'text' || b.type === 'input_text' || b.type === 'output_text').map(b => b.text || '').join('') : '';

export function anthropicToChat(b) {
  const messages = [];
  if (b.system) messages.push({ role: 'system', content: textOf(b.system) || b.system });
  for (const m of b.messages || []) {
    if (typeof m.content === 'string') { messages.push({ role: m.role, content: m.content }); continue; }
    const parts = [], toolCalls = [];
    for (const blk of m.content || []) {
      if (blk.type === 'text') parts.push({ type: 'text', text: blk.text });
      else if (blk.type === 'image') parts.push({ type: 'image_url', image_url: { url: blk.source?.type === 'base64' ? `data:${blk.source.media_type};base64,${blk.source.data}` : blk.source?.url } });
      else if (blk.type === 'tool_use') toolCalls.push({ id: blk.id, type: 'function', function: { name: blk.name, arguments: JSON.stringify(blk.input ?? {}) } });
      else if (blk.type === 'tool_result') messages.push({ role: 'tool', tool_call_id: blk.tool_use_id, content: textOf(blk.content) || JSON.stringify(blk.content ?? '') });
      else if (blk.type === 'thinking') parts.push({ type: 'text', text: blk.thinking || '' });
    }
    if (parts.length || toolCalls.length) {
      const msg = { role: m.role, content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : (parts.length ? parts : null) };
      if (toolCalls.length) msg.tool_calls = toolCalls;
      messages.push(msg);
    }
  }
  const out = { model: b.model, messages, stream: !!b.stream };
  if (b.max_tokens) out.max_tokens = b.max_tokens;
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  if (b.stop_sequences) out.stop = b.stop_sequences;
  if (b.tools) out.tools = b.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  if (b.tool_choice) out.tool_choice = b.tool_choice.type === 'tool' ? { type: 'function', function: { name: b.tool_choice.name } } : ({ any: 'required', none: 'none' }[b.tool_choice.type] || 'auto');
  if (b.output_config?.format?.type === 'json_schema') out.response_format = { type: 'json_schema', json_schema: { name: 'result', schema: b.output_config.format.schema } };
  if (b.metadata?.user_id) out.user = b.metadata.user_id;
  return out;
}

export function chatToAnthropic(b) {
  const system = [], messages = [];
  for (const m of b.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { system.push(textOf(m.content)); continue; }
    if (m.role === 'tool') { messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: textOf(m.content) || String(m.content ?? '') }] }); continue; }
    const blocks = [];
    if (Array.isArray(m.content)) for (const p of m.content) {
      if (p.type === 'text') blocks.push({ type: 'text', text: p.text });
      else if (p.type === 'image_url') {
        const url = p.image_url?.url || '';
        const mm = /^data:([^;]+);base64,(.*)$/.exec(url);
        blocks.push({ type: 'image', source: mm ? { type: 'base64', media_type: mm[1], data: mm[2] } : { type: 'url', url } });
      }
    } else if (m.content) blocks.push({ type: 'text', text: String(m.content) });
    for (const tc of m.tool_calls || []) {
      let input = {}; try { input = JSON.parse(tc.function?.arguments || '{}'); } catch { input = { _raw: tc.function?.arguments }; }
      blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input });
    }
    if (blocks.length) messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks });
  }
  const out = { model: b.model, messages, stream: !!b.stream, max_tokens: b.max_tokens || b.max_completion_tokens || 4096 };
  if (system.length) out.system = system.join('\n');
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  if (b.stop) out.stop_sequences = Array.isArray(b.stop) ? b.stop : [b.stop];
  if (b.tools) out.tools = b.tools.filter(t => t.type === 'function').map(t => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters || { type: 'object', properties: {} } }));
  if (b.tool_choice && typeof b.tool_choice === 'object') out.tool_choice = { type: 'tool', name: b.tool_choice.function?.name };
  else if (b.tool_choice === 'required') out.tool_choice = { type: 'any' };
  else if (b.tool_choice === 'none') out.tool_choice = { type: 'none' };
  else if (b.tool_choice) out.tool_choice = { type: 'auto' };
  if (b.response_format?.type === 'json_schema') out.output_config = { format: { type: 'json_schema', schema: b.response_format.json_schema.schema } };
  return out;
}

export function responsesToChat(b) {
  const messages = [];
  if (b.instructions) messages.push({ role: 'system', content: b.instructions });
  const input = typeof b.input === 'string' ? [{ role: 'user', content: b.input }] : (b.input || []);
  for (const item of input) {
    if (item.type === 'function_call') {
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id: item.call_id || item.id, type: 'function', function: { name: item.name, arguments: item.arguments || '{}' } }] });
    } else if (item.type === 'function_call_output') {
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output) });
    } else if (item.role) {
      const parts = [];
      if (typeof item.content === 'string') messages.push({ role: item.role, content: item.content });
      else {
        for (const p of item.content || []) {
          if (p.type === 'input_text' || p.type === 'output_text' || p.type === 'text') parts.push({ type: 'text', text: p.text });
          else if (p.type === 'input_image') parts.push({ type: 'image_url', image_url: { url: p.image_url, detail: p.detail } });
        }
        if (parts.length) messages.push({ role: item.role, content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts });
      }
    }
  }
  const out = { model: b.model, messages, stream: !!b.stream };
  if (b.max_output_tokens) out.max_tokens = b.max_output_tokens;
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  if (b.reasoning?.effort) out.reasoning_effort = b.reasoning.effort;
  const format = b.text?.format;
  if (format?.type === 'json_schema') {
    const { type, ...json_schema } = format; out.response_format = { type, json_schema };
  } else if (format) out.response_format = format;
  if (b.tools) out.tools = b.tools.filter(t => t.type === 'function').map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters, strict: t.strict } }));
  if (b.parallel_tool_calls != null) out.parallel_tool_calls = b.parallel_tool_calls;
  if (b.tool_choice) out.tool_choice = typeof b.tool_choice === 'object' && b.tool_choice.name ? { type: 'function', function: { name: b.tool_choice.name } } : b.tool_choice;
  return out;
}

export function chatToResponses(b) {
  const input = []; let instructions;
  for (const m of b.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { instructions = (instructions ? instructions + '\n' : '') + textOf(m.content); continue; }
    if (m.role === 'tool') { input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: textOf(m.content) || String(m.content ?? '') }); continue; }
    const content = [];
    if (Array.isArray(m.content)) for (const p of m.content) {
      if (p.type === 'text') content.push({ type: m.role === 'assistant' ? 'output_text' : 'input_text', text: p.text });
      else if (p.type === 'image_url') content.push({ type: 'input_image', image_url: p.image_url?.url, detail: p.image_url?.detail });
    } else if (m.content) content.push({ type: m.role === 'assistant' ? 'output_text' : 'input_text', text: String(m.content) });
    if (content.length) input.push({ role: m.role, content });
    for (const tc of m.tool_calls || []) input.push({ type: 'function_call', call_id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments || '{}' });
  }
  const out = { model: b.model, input, stream: !!b.stream };
  if (instructions) out.instructions = instructions;
  if (b.max_tokens || b.max_completion_tokens) out.max_output_tokens = b.max_tokens || b.max_completion_tokens;
  if (b.temperature != null) out.temperature = b.temperature;
  if (b.top_p != null) out.top_p = b.top_p;
  if (b.reasoning_effort) out.reasoning = { effort: b.reasoning_effort };
  if (b.response_format) out.text = { format: b.response_format.type === 'json_schema'
    ? { type: 'json_schema', ...b.response_format.json_schema } : b.response_format };
  if (b.tools) out.tools = b.tools.filter(t => t.type === 'function').map(t => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters, strict: t.function.strict }));
  if (b.parallel_tool_calls != null) out.parallel_tool_calls = b.parallel_tool_calls;
  if (b.tool_choice && typeof b.tool_choice === 'object') out.tool_choice = { type: 'function', name: b.tool_choice.function?.name };
  else if (b.tool_choice) out.tool_choice = b.tool_choice;
  return out;
}

export function convertRequest(body, from, to) {
  if (from === to) return body;
  const chat = from === 'anthropic' ? anthropicToChat(body) : from === 'responses' ? responsesToChat(body) : body;
  return to === 'anthropic' ? chatToAnthropic(chat) : to === 'responses' ? chatToResponses(chat) : chat;
}

// ---- response normalization ----
export function normalizeResponse(obj, proto) {
  const out = { text: '', toolCalls: [], usage: null, finish: null, model: obj?.model };
  if (proto === 'anthropic') {
    for (const blk of obj?.content || []) {
      if (blk.type === 'text') out.text += blk.text;
      else if (blk.type === 'tool_use') out.toolCalls.push({ id: blk.id, name: blk.name, arguments: JSON.stringify(blk.input ?? {}) });
    }
    out.finish = obj?.stop_reason === 'tool_use' ? 'tool_calls' : obj?.stop_reason === 'max_tokens' ? 'length' : 'stop';
    if (obj?.usage) out.usage = { input: (obj.usage.input_tokens || 0) + (obj.usage.cache_read_input_tokens || 0) + (obj.usage.cache_creation_input_tokens || 0), cached: obj.usage.cache_read_input_tokens || 0, output: obj.usage.output_tokens || 0 };
  } else if (proto === 'responses') {
    for (const item of obj?.output || []) {
      if (item.type === 'message') out.text += textOf(item.content);
      else if (item.type === 'function_call') out.toolCalls.push({ id: item.call_id || item.id, name: item.name, arguments: item.arguments || '{}' });
    }
    if (!out.text && obj?.output_text) out.text = obj.output_text;
    out.finish = obj?.status === 'incomplete' ? 'length' : out.toolCalls.length ? 'tool_calls' : 'stop';
    if (obj?.usage) out.usage = { input: obj.usage.input_tokens || 0, cached: obj.usage.input_tokens_details?.cached_tokens || 0, output: obj.usage.output_tokens || 0, reasoning: obj.usage.output_tokens_details?.reasoning_tokens || 0 };
  } else {
    const msg = obj?.choices?.[0]?.message || {};
    out.text = textOf(msg.content) || (typeof msg.content === 'string' ? msg.content : '');
    for (const tc of msg.tool_calls || []) out.toolCalls.push({ id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments || '{}' });
    if (!out.toolCalls.length && msg.function_call) out.toolCalls.push({ id: 'call_0', name: msg.function_call.name, arguments: msg.function_call.arguments || '{}' });
    const finish = obj?.choices?.[0]?.finish_reason;
    out.finish = finish === 'function_call' ? 'tool_calls' : finish || (out.toolCalls.length ? 'tool_calls' : 'stop');
    if (obj?.usage) out.usage = { input: obj.usage.prompt_tokens || 0, cached: obj.usage.prompt_tokens_details?.cached_tokens || 0, output: obj.usage.completion_tokens || 0, reasoning: obj.usage.completion_tokens_details?.reasoning_tokens || 0 };
  }
  if (out.usage) {
    const u = obj.usage;
    const charge = u.cost ?? u.total_cost ?? u.charge ?? u.user_charge ?? obj.cost;
    if (charge != null) out.usage.actualCharge = charge;
    if (proto === 'chat') out.usage.cached = u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? 0;
  }
  return out;
}

export function renderResponse(n, proto, model) {
  const usage = n.usage || { input: 0, cached: 0, output: 0 };
  if (proto === 'anthropic') {
    const content = [];
    if (n.text) content.push({ type: 'text', text: n.text });
    for (const tc of n.toolCalls) { let input = {}; try { input = JSON.parse(tc.arguments); } catch {} content.push({ type: 'tool_use', id: tc.id, name: tc.name, input }); }
    return { id: 'msg_' + Math.random().toString(36).slice(2, 10), type: 'message', role: 'assistant', model, content,
      stop_reason: n.finish === 'tool_calls' ? 'tool_use' : n.finish === 'length' ? 'max_tokens' : 'end_turn',
      usage: { input_tokens: Math.max(0, usage.input - usage.cached), cache_read_input_tokens: usage.cached, output_tokens: usage.output } };
  }
  if (proto === 'responses') {
    const output = [];
    if (n.text) output.push({ type: 'message', id: 'msg_' + Math.random().toString(36).slice(2, 10), role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: n.text, annotations: [] }] });
    for (const tc of n.toolCalls) output.push({ type: 'function_call', id: 'fc_' + Math.random().toString(36).slice(2, 10), call_id: tc.id, name: tc.name, arguments: tc.arguments, status: 'completed' });
    return { id: 'resp_' + Math.random().toString(36).slice(2, 10), object: 'response', model, status: n.finish === 'length' ? 'incomplete' : 'completed', output, output_text: n.text,
      usage: { input_tokens: usage.input, input_tokens_details: { cached_tokens: usage.cached }, output_tokens: usage.output, output_tokens_details: { reasoning_tokens: usage.reasoning || 0 }, total_tokens: usage.input + usage.output } };
  }
  return { id: 'chatcmpl-' + Math.random().toString(36).slice(2, 10), object: 'chat.completion', model,
    choices: [{ index: 0, message: { role: 'assistant', content: n.text || null,
      ...(n.toolCalls.length ? { tool_calls: n.toolCalls.map(tc => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) },
      finish_reason: n.finish || 'stop' }],
    usage: { prompt_tokens: usage.input, prompt_tokens_details: { cached_tokens: usage.cached }, completion_tokens: usage.output, total_tokens: usage.input + usage.output } };
}

// Incremental stream translator: feed upstream SSE text, get downstream SSE text.
export class StreamTranslator {
  constructor(from, to, model) {
    this.from = from; this.to = to; this.model = model; this.buf = '';
    this.callIds = new Map(); this.complete = false;
    this.text = ''; this.toolCalls = []; this.usage = null; this.finish = null; this.started = false; this.blockIdx = -1; this.toolState = new Map();
  }
  #emit(event, data) {
    if (this.to === 'anthropic') return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    if (this.to === 'responses') return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    return `data: ${JSON.stringify(data)}\n\n`;
  }
  #start() {
    if (this.to === 'normalized') return '';
    if (this.started) return ''; this.started = true;
    if (this.to === 'anthropic') return this.#emit('message_start', { type: 'message_start', message: { id: 'msg_gw', type: 'message', role: 'assistant', model: this.model, content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } } });
    if (this.to === 'responses') return this.#emit('response.created', { type: 'response.created', response: { id: 'resp_gw', object: 'response', model: this.model, status: 'in_progress', output: [] } });
    return this.#emit(null, { id: 'chatcmpl-gw', object: 'chat.completion.chunk', model: this.model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
  }
  #textDelta(t) {
    if (!t) return ''; this.text += t; let out = this.#start();
    if (this.to === 'normalized') return t;
    if (this.to === 'anthropic') {
      if (this.blockIdx < 0) { this.blockIdx = 0; out += this.#emit('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }); }
      out += this.#emit('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } });
    } else if (this.to === 'responses') out += this.#emit('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg_gw', output_index: 0, content_index: 0, delta: t });
    else out += this.#emit(null, { id: 'chatcmpl-gw', object: 'chat.completion.chunk', model: this.model, choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
    return out;
  }
  #toolDelta(id, name, argsDelta) {
    let out = this.#start();
    let tc = this.toolCalls.find(x => x.id === id);
    if (!tc) { tc = { id, name: name || '', arguments: '' }; this.toolCalls.push(tc); }
    if (name) tc.name = name;
    tc.arguments += argsDelta || '';
    if (this.to === 'normalized') return '';
    const idx = this.toolCalls.indexOf(tc);
    if (this.to === 'anthropic') {
      const bi = idx + 1;
      if (!this.toolState.has(id)) { this.toolState.set(id, true); out += this.#emit('content_block_start', { type: 'content_block_start', index: bi, content_block: { type: 'tool_use', id, name: tc.name, input: {} } }); }
      if (argsDelta) out += this.#emit('content_block_delta', { type: 'content_block_delta', index: bi, delta: { type: 'input_json_delta', partial_json: argsDelta } });
    } else if (this.to === 'responses') {
      if (!this.toolState.has(id)) { this.toolState.set(id, true); out += this.#emit('response.output_item.added', { type: 'response.output_item.added', output_index: idx + 1, item: { type: 'function_call', id: 'fc_' + id, call_id: id, name: tc.name, arguments: '', status: 'in_progress' } }); }
      if (argsDelta) out += this.#emit('response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: 'fc_' + id, output_index: idx + 1, delta: argsDelta });
    } else {
      out += this.#emit(null, { id: 'chatcmpl-gw', object: 'chat.completion.chunk', model: this.model, choices: [{ index: 0, delta: { tool_calls: [{ index: idx, id, type: 'function', function: { name: name || undefined, arguments: argsDelta || '' } }] }, finish_reason: null }] });
    }
    return out;
  }
  feed(chunkText) {
    this.buf = (this.buf + chunkText).replace(/\r\n/g, '\n'); let out = '';
    let sep;
    while ((sep = this.buf.indexOf('\n\n')) >= 0) {
      const block = this.buf.slice(0, sep); this.buf = this.buf.slice(sep + 2);
      const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
      if (!data) continue;
      if (data === '[DONE]') { this.complete = true; continue; }
      let obj; try { obj = JSON.parse(data); } catch (err) { if (this.to === 'normalized') throw err; continue; }
      if (obj.error || obj.type === 'error' || obj.type === 'response.failed') throw new Error('Upstream stream error');
      out += this.#handle(obj);
      if (this.finish || obj.type === 'message_stop') this.complete = true;
    }
    return out;
  }
  #handle(obj) {
    let out = '';
    if (this.from === 'chat') {
      const d = obj.choices?.[0]?.delta || {};
      if (d.content) out += this.#textDelta(textOf(d.content));
      if (d.function_call) out += this.#toolDelta('call_0', d.function_call.name, d.function_call.arguments);
      for (const tc of d.tool_calls || []) {
        const index = tc.index ?? 0;
        if (tc.id) this.callIds.set(index, tc.id);
        out += this.#toolDelta(this.callIds.get(index) || `call_${index}`, tc.function?.name, tc.function?.arguments || '');
      }
      if (obj.choices?.[0]?.finish_reason) this.finish = obj.choices[0].finish_reason === 'function_call' ? 'tool_calls' : obj.choices[0].finish_reason;
      if (obj.usage) this.usage = normalizeResponse(obj, 'chat').usage;
    } else if (this.from === 'anthropic') {
      if (obj.type === 'content_block_start' && obj.content_block?.type === 'tool_use') {
        this.callIds.set(obj.index, obj.content_block.id);
        out += this.#toolDelta(obj.content_block.id, obj.content_block.name, '');
      }
      else if (obj.type === 'content_block_delta' && obj.delta?.type === 'text_delta') out += this.#textDelta(obj.delta.text);
      else if (obj.type === 'content_block_delta' && obj.delta?.type === 'input_json_delta') {
        const id = this.callIds.get(obj.index); if (id) out += this.#toolDelta(id, null, obj.delta.partial_json);
      } else if (obj.type === 'message_delta') {
        this.finish = obj.delta?.stop_reason === 'tool_use' ? 'tool_calls' : obj.delta?.stop_reason === 'max_tokens' ? 'length' : 'stop';
        if (obj.usage) this.usage = { input: 0, cached: 0, ...this.usage, output: obj.usage.output_tokens || 0 };
      } else if (obj.type === 'message_start' && obj.message?.usage) {
        this.usage = normalizeResponse(obj.message, 'anthropic').usage;
      }
    } else if (this.from === 'responses') {
      if (obj.type === 'response.output_text.delta') out += this.#textDelta(obj.delta);
      else if (obj.type === 'response.output_item.added' && obj.item?.type === 'function_call') {
        const id = obj.item.call_id || obj.item.id;
        if (obj.output_index != null) this.callIds.set(obj.output_index, id);
        if (obj.item.id) this.callIds.set(obj.item.id, id);
        out += this.#toolDelta(id, obj.item.name, '');
      }
      else if (obj.type === 'response.function_call_arguments.delta') {
        const id = this.callIds.get(obj.item_id) || this.callIds.get(obj.output_index);
        if (id) out += this.#toolDelta(id, null, obj.delta);
      } else if (obj.type === 'response.function_call_arguments.done' || (obj.type === 'response.output_item.done' && obj.item?.type === 'function_call')) {
        const id = obj.item?.call_id || this.callIds.get(obj.item_id) || this.callIds.get(obj.output_index) || obj.item?.id;
        if (id && !this.toolCalls.find(t => t.id === id)?.arguments) out += this.#toolDelta(id, obj.item?.name || obj.name, obj.item?.arguments ?? obj.arguments);
      } else if (obj.type === 'response.completed' || obj.type === 'response.incomplete') {
        const n = normalizeResponse(obj.response, 'responses');
        this.usage = n.usage; this.finish = n.finish;
        if (!this.text && n.text) out += this.#textDelta(n.text);
        for (const tc of n.toolCalls) if (!this.toolCalls.find(x => x.id === tc.id)?.arguments) out += this.#toolDelta(tc.id, tc.name, tc.arguments);
        if (this.toolCalls.length && this.finish === 'stop') this.finish = 'tool_calls';
      }
    }
    return out;
  }
  finishStream() {
    let out = this.#start();
    const finish = this.finish || (this.toolCalls.length ? 'tool_calls' : 'stop');
    const usage = this.usage || { input: 0, cached: 0, output: 0 };
    if (this.to === 'anthropic') {
      if (this.blockIdx >= 0) out += this.#emit('content_block_stop', { type: 'content_block_stop', index: 0 });
      this.toolCalls.forEach((tc, i) => { out += this.#emit('content_block_stop', { type: 'content_block_stop', index: i + 1 }); });
      out += this.#emit('message_delta', { type: 'message_delta', delta: { stop_reason: finish === 'tool_calls' ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn' }, usage: { output_tokens: usage.output } });
      out += this.#emit('message_stop', { type: 'message_stop' });
    } else if (this.to === 'responses') {
      const n = { text: this.text, toolCalls: this.toolCalls, usage, finish };
      out += this.#emit(finish === 'length' ? 'response.incomplete' : 'response.completed', { type: finish === 'length' ? 'response.incomplete' : 'response.completed', response: renderResponse(n, 'responses', this.model) });
    } else {
      out += this.#emit(null, { id: 'chatcmpl-gw', object: 'chat.completion.chunk', model: this.model, choices: [{ index: 0, delta: {}, finish_reason: finish }],
        usage: { prompt_tokens: usage.input, prompt_tokens_details: { cached_tokens: usage.cached }, completion_tokens: usage.output, total_tokens: usage.input + usage.output } });
      out += 'data: [DONE]\n\n';
    }
    return out;
  }
  normalized() { return { text: this.text, toolCalls: this.toolCalls, usage: this.usage, finish: this.finish || (this.toolCalls.length ? 'tool_calls' : 'stop') }; }
}
