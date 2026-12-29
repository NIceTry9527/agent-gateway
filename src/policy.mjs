// Policy layer: presets, output/reasoning caps, budget, compression, tool trim,
// dynamic-content handling, tool ordering, cache-drop attribution.
// Every intervention here runs ONLY when its feature switch is on (default off),
// so with everything off the gateway is a transparent pipe.

export const PRESETS = {
  saver:    { label: '省钱', concurrency: { global: 4, perModel: 2, perConversation: 1 },
    features: { failover: true, concurrency: true, metrics: true, panel: true, prefixAudit: true, outputLimit: true, compression: true, toolTrim: true, budget: true, notifications: true, charts: true, statusline: true },
    limits: { maxOutputTokens: 4096, reasoningEffortMax: 'medium', continuations: 2 },
    compression: { light: 0.5, summary: 0.7, full: 0.9, keepRecent: 6 } },
  balanced: { label: '均衡', concurrency: { global: 8, perModel: 4, perConversation: 2 },
    features: { failover: true, concurrency: true, metrics: true, panel: true, prefixAudit: true, outputLimit: false, compression: true, toolTrim: true, budget: false, notifications: true, charts: true, statusline: true },
    limits: { maxOutputTokens: 8192, reasoningEffortMax: 'high', continuations: 3 },
    compression: { light: 0.6, summary: 0.8, full: 0.95, keepRecent: 8 } },
  speed:    { label: '极速', concurrency: { global: 16, perModel: 8, perConversation: 4 },
    features: { failover: true, concurrency: true, metrics: true, panel: true, prefixAudit: true, outputLimit: false, compression: false, toolTrim: false, budget: false, notifications: true, charts: true, statusline: true },
    limits: { maxOutputTokens: 16384, reasoningEffortMax: 'max', continuations: 5 },
    compression: { light: 0.7, summary: 0.85, full: 0.97, keepRecent: 12 } },
};

export function applyPreset(cfg, name) {
  const p = PRESETS[name]; if (!p) throw new Error('unknown preset ' + name);
  cfg.preset = name;
  cfg.concurrency = { ...cfg.concurrency, ...p.concurrency };
  cfg.features = { ...cfg.features, ...p.features };
  cfg.limits = { ...cfg.limits, ...p.limits };
  cfg.compression = { ...cfg.compression, ...p.compression };
  return cfg;
}

const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export function capEffort(effort, max) {
  if (!effort || !max) return effort;
  return EFFORTS.indexOf(effort) > EFFORTS.indexOf(max) ? max : effort;
}

// Apply output cap + reasoning cap in-place on a cloned body. Returns applied notes.
export function applyLimits(body, cfg, model, conv) {
  const notes = [];
  const cap = Math.min(...[cfg.limits?.maxOutputTokens, model?.maxOutputTokens, conv?.maxOutputTokens].filter(v => v > 0));
  if (cfg.features.outputLimit && Number.isFinite(cap)) {
    for (const k of ['max_tokens', 'max_output_tokens', 'max_completion_tokens']) {
      if (body[k] == null || body[k] > cap) { if (body[k] !== cap) notes.push('output-cap'); body[k] = cap; }
    }
    if (body.max_tokens == null && body.max_output_tokens == null) { body.max_tokens = cap; notes.push('output-cap'); }
  }
  const maxEffort = cfg.limits?.reasoningEffortMax;
  if (cfg.features.outputLimit && maxEffort) {
    if (body.reasoning_effort) { const c = capEffort(body.reasoning_effort, maxEffort); if (c !== body.reasoning_effort) notes.push('effort-cap'); body.reasoning_effort = c; }
    if (body.reasoning?.effort) { const c = capEffort(body.reasoning.effort, maxEffort); if (c !== body.reasoning.effort) notes.push('effort-cap'); body.reasoning.effort = c; }
    if (body.output_config?.effort) body.output_config.effort = capEffort(body.output_config.effort, maxEffort);
  }
  return notes;
}

export function sortTools(body) {
  if (!Array.isArray(body?.tools)) return false;
  const name = t => t.function?.name || t.name || '';
  const before = body.tools.map(name).join(',');
  body.tools = [...body.tools].sort((a, b) => name(a).localeCompare(name(b)));
  return body.tools.map(name).join(',') !== before;
}

const DYNAMIC_RE = /^.*(?:current date|today is|git status|working directory|cwd:|branch:|environment|当前日期|今天是|工作目录).*$/gim;
export function dynamicContent(body) {
  const texts = [];
  if (body?.instructions) texts.push(body.instructions);
  if (typeof body?.system === 'string') texts.push(body.system);
  for (const m of body?.messages || []) if (m.role === 'system' || m.role === 'developer') texts.push(typeof m.content === 'string' ? m.content : '');
  const hits = [];
  for (const t of texts) for (const line of String(t).split('\n')) if (DYNAMIC_RE.test(line)) hits.push(line.trim());
  DYNAMIC_RE.lastIndex = 0;
  return hits;
}
// Move dynamic lines out of system/instructions to the tail (last user message).
export function postponeDynamic(body) {
  const hits = dynamicContent(body);
  if (!hits.length) return [];
  const strip = s => typeof s === 'string' ? s.split('\n').filter(l => !hits.includes(l.trim())).join('\n') : s;
  if (body.instructions) body.instructions = strip(body.instructions);
  if (typeof body.system === 'string') body.system = strip(body.system);
  for (const m of body.messages || []) if ((m.role === 'system' || m.role === 'developer') && typeof m.content === 'string') m.content = strip(m.content);
  const note = '\n[context]\n' + hits.join('\n');
  const msgs = body.messages || (Array.isArray(body.input) ? body.input : null);
  if (msgs?.length) {
    const last = [...msgs].reverse().find(m => m.role === 'user') || msgs[msgs.length - 1];
    if (typeof last.content === 'string') last.content += note;
    else if (Array.isArray(last.content)) last.content.push({ type: 'text', text: note });
  }
  return hits;
}

export const estimateTokens = v => Math.ceil(JSON.stringify(v ?? '').length / 4);

export function contextComposition(body) {
  let system = 0, tools = estimateTokens(body?.tools || []), conversation = 0, toolResults = 0, skills = 0;
  if (body?.instructions) system += estimateTokens(body.instructions);
  if (body?.system) system += estimateTokens(body.system);
  const msgs = body?.messages || (Array.isArray(body?.input) ? body.input : []);
  for (const m of msgs) {
    const t = estimateTokens(m.content ?? m.output ?? '');
    if (m.role === 'system' || m.role === 'developer') system += t;
    else if (m.role === 'tool' || m.type === 'function_call_output') toolResults += t;
    else conversation += t;
    if (/skill/i.test(JSON.stringify(m.content || '').slice(0, 200))) skills += Math.min(t, 500);
  }
  return { system, tools, conversation, toolResults, skills, total: system + tools + conversation + toolResults };
}

// Tool-result trim with retrievable reference. refs: Map refId -> original text.
export function trimToolResults(body, cfg, refs) {
  const max = cfg.compression?.toolResultMaxChars || 4000;
  let trimmed = 0;
  const trimText = s => {
    if (typeof s !== 'string' || s.length <= max) return s;
    const id = 'ref_' + Math.random().toString(36).slice(2, 10);
    refs.set(id, s); trimmed++;
    return s.slice(0, max) + `\n…[trimmed ${s.length - max} chars, retrieve: /__panel/api/refs/${id}]`;
  };
  for (const m of body?.messages || []) {
    if (m.role === 'tool') m.content = trimText(typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
    if (Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_result' && typeof b.content === 'string') b.content = trimText(b.content);
  }
  for (const item of Array.isArray(body?.input) ? body.input : []) {
    if (item.type === 'function_call_output' && typeof item.output === 'string') item.output = trimText(item.output);
  }
  return trimmed;
}

// Deterministic local extractive summary (no model call, no quota, does not
// touch the original conversation's cache prefix upstream).
export function summarizeMessages(msgs) {
  const lines = [];
  for (const m of msgs) {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? m.output ?? '');
    const first = text.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (first) lines.push(`- ${m.role || m.type}: ${first}`);
  }
  return '[compressed summary of earlier turns]\n' + lines.slice(0, 40).join('\n');
}

// Tiered compression. Returns {level, before, after} or null.
export function compress(body, cfg, model, refs) {
  const comp = cfg.compression || {};
  const limit = model?.contextLimit || comp.contextLimit || 200000;
  const before = contextComposition(body);
  const ratio = before.total / limit;
  const keep = comp.keepRecent ?? 8;
  let level = null;
  if (ratio >= (comp.full ?? 0.95)) level = 'full';
  else if (ratio >= (comp.summary ?? 0.8)) level = 'summary';
  else if (ratio >= (comp.light ?? 0.6)) level = 'light';
  if (!level) return null;
  if (level === 'light') trimToolResults(body, cfg, refs);
  const msgs = body.messages || (Array.isArray(body.input) ? body.input : null);
  if (level !== 'light' && msgs && msgs.length > keep + 1) {
    const head = msgs.filter(m => m.role === 'system' || m.role === 'developer');
    const rest = msgs.filter(m => !(m.role === 'system' || m.role === 'developer'));
    const old = rest.slice(0, Math.max(0, rest.length - (level === 'full' ? Math.ceil(keep / 2) : keep)));
    const recent = rest.slice(old.length);
    const summaryMsg = body.messages
      ? { role: 'user', content: summarizeMessages(old) }
      : { role: 'user', content: [{ type: 'input_text', text: summarizeMessages(old) }] };
    const rebuilt = [...head, summaryMsg, ...recent];
    if (body.messages) body.messages = rebuilt; else body.input = rebuilt;
    if (level === 'full') trimToolResults(body, cfg, refs);
  }
  const after = contextComposition(body);
  return { level, ratio: +ratio.toFixed(3), before, after, savedTokens: Math.max(0, before.total - after.total) };
}

export function cacheDropReason({ prevCachePct, cachePct, prefixChanged, modelSwitched, idleMs }) {
  if (cachePct == null || prevCachePct == null || cachePct >= prevCachePct - 10) return null;
  if (prefixChanged) return 'prefix-changed';
  if (modelSwitched) return 'model-switched';
  if (idleMs > 5 * 60 * 1000) return 'idle-expired';
  return 'upstream-miss';
}

export function budgetDecision(cfg, { todayCost, estimatedCost }) {
  if (!cfg.features.budget) return { action: 'allow' };
  const daily = cfg.budget?.dailyLimit, perReq = cfg.budget?.perRequestLimit;
  if (perReq && estimatedCost > perReq) return { action: cfg.budget?.onExceed || 'downgrade', reason: 'per-request-budget' };
  if (daily && todayCost >= daily) return { action: cfg.budget?.onExceed || 'pause', reason: 'daily-budget' };
  if (daily && todayCost >= daily * 0.9) return { action: 'allow', warn: 'budget-90pct' };
  return { action: 'allow' };
}
