#!/usr/bin/env node
// agent-gateway: transparent local gateway plugin. Zero runtime dependencies.
// Binds 127.0.0.1 only. Same-protocol traffic is pure byte pass-through:
// no injected fields/prompts, native headers preserved (except Host/Content-
// Length and Authorization when a model key is configured), SSE forwarded as
// it arrives, upstream errors passed through raw. Interventions (output cap,
// compression, dynamic-postpone, tool sort, keepalive) run only when their
// feature switch is explicitly on; all off = transparent pipe.
import http from 'node:http';
import { once } from 'node:events';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { redact, log } from './redact.mjs';
import { convertRequest, normalizeResponse, renderResponse, StreamTranslator } from './convert.mjs';
import { entrance, modelList, clientRequest, clientReply, clientError, writeClient } from './entrances.mjs';
import { softwareOf, softwareStats, clientNameOf, activeClients, CLIENT_CANDIDATES } from './clients.mjs';
import { localCheck } from './local-check.mjs';
import { discoverApps, findProfile, buildConnectPlan, buildManualPlan, applyConnectPlan, restoreConnection, upsertUpstreamModel, appById, isGatewayUrl, classifyLiveApp } from './discover.mjs';
import { applyLimits, sortTools, dynamicContent, postponeDynamic,
  trimToolResults, compress, cacheDropReason, budgetDecision, estimateTokens, contextComposition } from './policy.mjs';
import { priceDetail, deviation, deviationSummary, suggestions, quotaView, forecast, rpmStats } from './billing.mjs';
import { insights, waterfall } from './insights.mjs';
import { auditBody, redactBody, auditSummary, defaultAuditConfig, resolveAuditPolicy, providerOf, AUDIT_POLICY_PRESETS } from './audit.mjs';
import { PROMPT_TYPES, analyzePrompt, applyOptimization } from './prompt-optimizer.mjs';
import { importSkill, scanJailbreak, scanBodyJailbreak, skillMeta, SKILL_MAX_COUNT } from './skill-import.mjs';
import { detectSplitMode, splitPreview, buildSubtaskRequests, toRequestBundle, summarizeResults } from './splitter.mjs';
import { detectOrcaSession, parseOrcaDivision, mapSubtasksToOrca, toOrcaBundle, orcaView } from './orca.mjs';
import { getCredential, setCredential, deleteCredential, listCredentialRefs, purgeCredentials, credentialBackend } from './credentials.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const defaultConfig = {
  port: 57322,
  mode: 'manual', // manual (default): failover needs panel confirmation; auto: switch directly
  failoverModes: {}, // per-trigger override: {http429:'auto', http5xx:'auto', network:'auto', ttft:'manual', budget:'manual'}
  manualConfirmTimeoutMs: 120000,
  privacy: 'strict', // strict | standard | debug
  privacyCategories: { body: false, links: false, headers: false, paths: false, costs: true },
  retentionDays: 7,
  debugMinutes: 60,
  dataDir: null, // standard/debug persistence; null = memory only
  panelToken: null, requirePanelToken: true,
  features: { failover: true, concurrency: true, metrics: true, panel: true, prefixAudit: true,
    outputLimit: false, compression: false, toolTrim: false, dynamicPostpone: false, toolSort: false,
    cacheAffinity: false, keepalive: false, budget: false, notifications: true, charts: true, statusline: true,
    billing: true, suggestions: true, quota: true, insights: true, promptOptimizer: true, splitter: true,
    modelList: true, gemini: true, ollama: true, softwareStats: true, localCheck: true, browserCors: false },
  browserOrigins: [], // exact, explicitly permitted origins; never applies to the panel
  // Prompt optimization: local analysis, suggestions only by default.
  // apply=false means the original prompt is never rewritten automatically;
  // the user confirms in the panel before it applies to later requests.
  optimizer: { apply: false },
  // Imported third-party skills (prompt templates) for the optimizer.
  // Jailbreak-style skills are rejected at import and never stored.
  promptSkills: [],
  // Pre-send audit is OFF by default (audit.enabled=false): zero scanning /
  // blocking / overhead until manually enabled in the panel or config.
  audit: structuredClone(defaultAuditConfig), auditConfirmTimeoutMs: 120000,
  // Redaction layer is independent of the audit: secret/personal-information
  // auto-redaction before sending stays on even while the audit is off.
  redaction: { enabled: true, secret: true, pii: true },
  rateLimit: { rpm: null, warnPct: 80 }, // global RPM display/warning limit (not a hard block)
  concurrency: { global: 8, perModel: 4, perConversation: 2 },
  circuit: { failureThreshold: 3, cooldownMs: 60000 },
  ttftTimeoutMs: 30000,
  limits: { maxOutputTokens: 8192, reasoningEffortMax: 'high', continuations: 3 },
  budget: { dailyLimit: null, perRequestLimit: null, onExceed: 'downgrade' }, // downgrade | pause
  compression: { light: 0.6, summary: 0.8, full: 0.95, keepRecent: 8, toolResultMaxChars: 4000, contextLimit: 200000, model: null },
  keepalive: { intervalMs: 240000, maxMinutes: 60, dailyCostCap: 0.5 },
  models: [], // [{name, upstreamModel?, protocol?:chat|responses|anthropic, baseUrl, apiKeyEnv?, apiKeyRef?, enabled, price, contextLimit, maxOutputTokens?}]
  connections: [], // wizard connect records for one-click restore (local paths; stripped from exports)
};

const deepMerge = (base, user) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(user || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base?.[k] && typeof base[k] === 'object'
      ? deepMerge(base[k], v) : v;
  }
  return out;
};
export function loadConfig(file) {
  let cfg = structuredClone(defaultConfig);
  if (file && fs.existsSync(file)) cfg = deepMerge(cfg, JSON.parse(fs.readFileSync(file, 'utf8')));
  cfg.requirePanelToken = true;
  delete cfg.preset; // legacy saver/balanced/speed presets removed in v0.8.2
  cfg.__file = file || null;
  return cfg;
}
export function saveConfig(cfg) {
  if (!cfg.__file) return false;
  const { __file, ...rest } = cfg;
  const out = redactConfig(rest);
  // A panelToken fixed in the local config file stays fixed across saves;
  // it is still stripped from panel exports (redactConfig) and never logged.
  if (rest.panelToken) out.panelToken = rest.panelToken;
  if (rest.connections) out.connections = rest.connections; // restore records stay local, exports strip them
  fs.writeFileSync(__file, JSON.stringify(out, null, 2));
  return true;
}
export function panelUrl(cfg) {
  return `http://127.0.0.1:${cfg.port}/__panel?token=${encodeURIComponent(cfg.panelToken || '')}`;
}
// The full tokenized panel URL is written next to the config file so the
// user can always open the panel by copying it from panel-url.txt, even
// when the gateway runs hidden with no console. Local file only.
export function writePanelUrlFile(cfg) {
  if (!cfg.__file || !cfg.panelToken) return null;
  const file = path.join(path.dirname(path.resolve(cfg.__file)), 'panel-url.txt');
  try { fs.writeFileSync(file, panelUrl(cfg) + '\n', { mode: 0o600 }); return file; }
  catch (e) { log('panel-url write failed', e.message); return null; }
}
const panelTokenHelpHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>Agent Gateway 面板 / Panel</title>
<style>body{font-family:system-ui,sans-serif;background:#fff;color:#111;margin:0;display:grid;place-items:center;min-height:100vh}
main{max-width:560px;padding:32px;line-height:1.7}code{background:#f2f2f7;padding:2px 6px;border-radius:6px}
@media(prefers-color-scheme:dark){body{background:#000;color:#f5f5f7}code{background:#1c1c1e}}</style></head>
<body><main><h1>需要面板令牌 / Panel token required</h1>
<p>这个地址缺少令牌，所以进不了面板。请打开配置文件同目录下的 <code>panel-url.txt</code>，复制里面完整的面板地址（带 <code>?token=…</code>）到浏览器打开。</p>
<p>This address is missing its token. Open <code>panel-url.txt</code> next to the config file and copy the full panel URL (including <code>?token=…</code>) into your browser.</p>
<p>也可以在 config.json 里固定 <code>panelToken</code>，之后每次都用同一个地址。You can also fix <code>panelToken</code> in config.json to reuse the same URL every time.</p>
</main></body></html>`;
// Export never contains secrets: keys are references only, strip anything key-like.
export function redactConfig(cfg) {
  const c = structuredClone(cfg);
  for (const m of c.models || []) { delete m.apiKey; delete m.key; }
  delete c.panelToken; delete c.__file; delete c.connections; delete c.preset;
  if (Array.isArray(c.promptSkills)) c.promptSkills = c.promptSkills.map(s => skillMeta(s));
  return c;
}
export function configDiff(a, b) {
  const diffs = [];
  const walk = (x, y, p) => {
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    if (x && y && typeof x === 'object' && typeof y === 'object' && !Array.isArray(x) && !Array.isArray(y)) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], p ? p + '.' + k : k);
    } else diffs.push({ path: p, from: redact(x ?? null), to: redact(y ?? null) });
  };
  walk(redactConfig(a), redactConfig(b), '');
  return diffs;
}

export function createState() {
  return {
    startedAt: Date.now(), requests: [], conversations: new Map(), health: new Map(),
    running: 0, queued: 0, events: [], notifications: [], pendingConfirmations: new Map(),
    refs: new Map(), debugRecords: [], keepalive: new Map(), debugUntil: 0,
    daily: new Map(), auditHits: [], pendingAudits: new Map(), optimizerLast: null, splitLast: null, splitResults: null, jailbreakBlocked: 0,
  };
}
const cap = (arr, n) => { while (arr.length > n) arr.shift(); };
function healthOf(state, name) {
  if (!state.health.has(name)) state.health.set(name, { failures: 0, openUntil: 0, lastError: null });
  return state.health.get(name);
}
export function modelAvailable(state, model, now = Date.now()) {
  return model.enabled !== false && healthOf(state, model.name).openUntil <= now;
}
function notify(state, cfg, type, detail) {
  const ev = { at: Date.now(), type, ...detail };
  state.events.push(ev); cap(state.events, 300);
  if (cfg.features.notifications) { state.notifications.push({ ...ev, read: false }); cap(state.notifications, 100); }
  return ev;
}
export function recordFailure(state, cfg, name, err) {
  const h = healthOf(state, name);
  h.failures += 1; h.lastError = redact(String(err?.message || err));
  if (h.failures >= cfg.circuit.failureThreshold && h.openUntil <= Date.now()) {
    h.openUntil = Date.now() + cfg.circuit.cooldownMs;
    notify(state, cfg, 'circuit-open', { model: name, cooldownMs: cfg.circuit.cooldownMs });
  }
}
export function recordSuccess(state, name) {
  const h = healthOf(state, name); h.failures = 0; h.openUntil = 0; h.lastError = null;
}

// Priority semaphore: main > subagent > background; cancellable waiters.
export class Semaphore {
  constructor(limit) { this.limit = limit; this.active = 0; this.waiters = []; this.seq = 0; }
  acquire(priority = 1, onQueue) {
    if (this.active < this.limit && !this.waiters.length) { this.active++; return Promise.resolve(true); }
    onQueue?.(1);
    return new Promise(resolve => {
      const w = { priority, seq: this.seq++, resolve: v => { onQueue?.(-1); resolve(v); } };
      this.waiters.push(w);
      this.waiters.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      w.cancel = () => { const i = this.waiters.indexOf(w); if (i >= 0) { this.waiters.splice(i, 1); w.resolve(false); } };
      this._lastWaiter = w;
    });
  }
  release() {
    const next = this.waiters.shift();
    if (next) next.resolve(true); else this.active = Math.max(0, this.active - 1);
  }
  cancelAll() { while (this.waiters.length) this.waiters.shift().resolve(false); }
}

export function prefixParts(body) {
  const parts = { system: '', tools: '' };
  if (body?.instructions) parts.system += String(body.instructions);
  if (typeof body?.system === 'string') parts.system += body.system;
  for (const m of body?.messages || []) if (m.role === 'system' || m.role === 'developer') parts.system += JSON.stringify(m.content);
  if (body?.tools) parts.tools = JSON.stringify(body.tools);
  return parts;
}
const hash = s => s ? crypto.createHash('sha256').update(s).digest('hex').slice(0, 16) : null;
export function prefixHash(body) {
  const p = prefixParts(body);
  return (p.system || p.tools) ? hash(p.system + '\n' + p.tools) : null;
}
export function conversationId(req, body) {
  const orca = detectOrcaSession(req, body);
  if (orca && orca.session) return 'orca:' + orca.workspace + ':' + orca.session;
  return req.headers['x-session-id'] || body?.prompt_cache_key || body?.metadata?.session_id ||
    crypto.createHash('sha256').update(JSON.stringify(body?.messages?.[0] || (typeof body?.input === 'string' ? body.input : body?.input?.[0]) || '')).digest('hex').slice(0, 12);
}
export function agentOf(req) {
  const hint = [req.headers['x-agent'], req.headers['x-client-name'], req.headers['x-app-name'],
    req.headers['x-title'], req.headers['user-agent']].filter(Boolean).join(' ').toLowerCase();
  if (detectOrcaSession(req)) return 'orca';
  if (/deepseek[-_ ]?harness|\.dsh-beta|\bdsh\b/.test(hint)) return 'dsh';
  if (hint.includes('codex')) return 'codex';
  if (hint.includes('claude')) return 'claude-code';
  if (hint.includes('gemini')) return 'gemini-cli';
  if (hint.includes('cursor')) return 'cursor';
  if (hint.includes('chatbox')) return 'chatbox';
  if (/cherry[-_ ]?studio/.test(hint)) return 'cherry-studio';
  if (hint.includes('obsidian')) return 'obsidian';
  if (/\bcontinue\b|cline/.test(hint)) return 'continue';
  if (hint.includes('opencode')) return 'opencode';
  if (hint.includes('orca')) return 'orca';
  return req.headers['x-agent'] || 'unknown';
}
export function extractUsage(obj) {
  const u = obj?.usage || obj?.response?.usage;
  if (!u) return null;
  const actualCharge = u.cost ?? u.total_cost ?? u.charge ?? u.user_charge ?? obj?.cost ?? null;
  if (u.input_tokens != null || u.cache_read_input_tokens != null) {
    return { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0), cached: u.cache_read_input_tokens ?? u.input_tokens_details?.cached_tokens ?? 0,
      output: u.output_tokens || 0, reasoning: u.output_tokens_details?.reasoning_tokens || 0, actualCharge };
  }
  return { input: u.prompt_tokens || 0, cached: u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? 0,
    output: u.completion_tokens || 0, reasoning: u.completion_tokens_details?.reasoning_tokens || 0, actualCharge };
}
export function estimateCost(model, usage) {
  return priceDetail(model, usage)?.theoretical || 0;
}

function upstreamRequest(model, reqPath, headers, bodyBuf, ttftTimeoutMs) {
  return new Promise((resolve, reject) => {
    const base = new URL(model.baseUrl);
    const isHttps = base.protocol === 'https:';
    const prefix = base.pathname.replace(/\/$/, '');
    const upReq = (isHttps ? https : http).request({
      hostname: base.hostname, port: base.port || (isHttps ? 443 : 80),
      path: prefix + reqPath, method: 'POST', headers,
    }, upRes => { clearTimeout(timer); resolve(upRes); });
    const timer = setTimeout(() => upReq.destroy(new Error('TTFT_TIMEOUT')), ttftTimeoutMs);
    upReq.on('error', err => { clearTimeout(timer); reject(err); });
    upReq.end(bodyBuf);
  });
}
const readBody = async req => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c); };
const sendJson = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const gatewayError = (res, status, msg, extra = {}) => sendJson(res, status, { error: { message: redact(msg), type: 'api_error', ...extra } });
// Transparency (v0.8.2): never add forwarding/tracing/gateway-identifying
// headers, never rewrite the client's User-Agent. Hop-by-hop headers and
// proxy-identifying headers are stripped; every other client header is
// forwarded as-is. The same applies to upstream response headers.
const PROXY_HEADER = /^(forwarded|via|proxy-connection|x-forwarded-.*|x-real-ip|x-client-ip|true-client-ip|cf-connecting-ip|x-proxy-.*|x-gateway.*|x-agent-gateway.*)$/i;
export function cleanProxyHeaders(headers) {
  const out = { ...headers };
  for (const k of Object.keys(out)) {
    if (PROXY_HEADER.test(k) || ['host', 'content-length', 'connection', 'transfer-encoding', 'x-panel-token'].includes(k.toLowerCase())) delete out[k];
  }
  return out;
}
// Local errors use the upstream protocol's own error shape and never name
// this software: OpenAI-style for chat/responses, Anthropic-style for messages.
export function upstreamErrorBody(status, msg, proto = 'chat', extra = {}) {
  const message = redact(String(msg));
  if (proto === 'anthropic') {
    const type = status === 400 ? 'invalid_request_error' : status === 401 ? 'authentication_error'
      : status === 403 ? 'permission_error' : status === 404 ? 'not_found_error'
      : status === 429 ? 'rate_limit_error' : status === 529 ? 'overloaded_error' : 'api_error';
    return { type: 'error', error: { type, message, ...extra } };
  }
  const type = status === 400 || status === 404 ? 'invalid_request_error'
    : status === 401 ? 'authentication_error' : status === 403 ? 'permission_error'
    : status === 429 ? 'rate_limit_error' : 'api_error';
  return { error: { message, type, param: null, code: extra.code ?? null, ...extra } };
}
const upstreamError = (res, status, msg, proto, extra) => sendJson(res, status, upstreamErrorBody(status, msg, proto, extra));


export function lastUserText(body) {
  const msgs = body?.messages || body?.input;
  if (typeof body?.input === 'string') return body.input;
  if (!Array.isArray(msgs)) return '';
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m?.role && m.role !== 'user') continue;
    if (typeof m?.content === 'string') return m.content;
    if (Array.isArray(m?.content)) return m.content.map(c => c?.text || '').join('\n');
    if (typeof m === 'string') return m;
  }
  return '';
}
function setLastUserText(body, text) {
  const msgs = body?.messages || body?.input;
  if (typeof body?.input === 'string') { body.input = text; return true; }
  if (!Array.isArray(msgs)) return false;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m?.role && m.role !== 'user') continue;
    if (typeof m?.content === 'string') { m.content = text; return true; }
    return false;
  }
  return false;
}
const redactExcerpts = obj => JSON.parse(JSON.stringify(obj, (k, v) =>
  (k === 'excerpt' || k === 'content') && typeof v === 'string' ? redact(v).slice(0, 200) : v));

export function createGateway(cfg, deps = {}) {
  cfg.requirePanelToken = true;
  if (!cfg.panelToken) cfg.panelToken = crypto.randomBytes(24).toString('hex');
  const panelToken = cfg.panelToken;
  writePanelUrlFile(cfg);
  const state = createState();
  const semGlobal = new Semaphore(cfg.concurrency.global);
  const semModel = new Map(), semConv = new Map();
  const semFor = (map, key, limit) => { if (!map.has(key)) map.set(key, new Semaphore(limit)); const s = map.get(key); s.limit = limit; return s; };
  const panelHtml = fs.readFileSync(path.join(__dirname, 'panel.html'), 'utf8');
  if (cfg.privacy === 'debug') state.debugUntil = Date.now() + (cfg.debugMinutes || 60) * 60000;

  const todayCost = () => state.requests.filter(r => new Date(r.at).toDateString() === new Date().toDateString())
    .reduce((s, r) => s + r.cost, 0);

  function persist(record) {
    if (!cfg.dataDir || cfg.privacy === 'strict') return;
    try {
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const file = path.join(cfg.dataDir, cfg.privacy === 'debug' ? 'debug.jsonl' : 'metrics.jsonl');
      fs.appendFileSync(file, JSON.stringify(cfg.privacy === 'debug' ? record : redact(record)) + '\n');
      // retention cleanup (standard mode)
      const cutoff = Date.now() - (cfg.retentionDays || 7) * 86400000;
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
        .filter(l => { try { return (JSON.parse(l).at || 0) >= cutoff; } catch { return false; } });
      fs.writeFileSync(file, lines.join('\n') + (lines.length ? '\n' : ''));
    } catch (e) { log('persist failed', e.message); }
  }

  async function confirmSwitch(trigger, from, to, convId) {
    const mode = cfg.failoverModes?.[trigger] || cfg.mode;
    if (mode === 'auto') return true;
    const id = 'cf_' + Math.random().toString(36).slice(2, 10);
    notify(state, cfg, 'confirm-switch', { id, from, to, trigger, conversation: convId,
      note: '切换模型将丢失提示缓存', noteEn: 'Switching models will lose the prompt cache' });
    return new Promise(resolve => {
      const timer = setTimeout(() => { state.pendingConfirmations.delete(id); resolve(false); }, cfg.manualConfirmTimeoutMs);
      state.pendingConfirmations.set(id, { id, from, to, trigger, conversation: convId, at: Date.now(),
        resolve: v => { clearTimeout(timer); state.pendingConfirmations.delete(id); resolve(v); } });
    });
  }

  async function callUpstream(model, inProto, req, body, rawBody, route = null) {
    const outProto = model.protocol || inProto;
    const converting = outProto !== inProto;
    let outBodyObj = body ? structuredClone(body) : null;
    const notes = [];
    if (outBodyObj) {
      if (cfg.features.toolSort && sortTools(outBodyObj)) notes.push('tool-sort');
      const dyn = dynamicContent(outBodyObj);
      if (dyn.length) {
        if (cfg.features.dynamicPostpone) { postponeDynamic(outBodyObj); notes.push('dynamic-postponed'); }
        else notify(state, cfg, 'dynamic-in-prefix', { lines: dyn.length });
      }
      if (cfg.features.toolTrim && trimToolResults(outBodyObj, cfg, state.refs)) notes.push('tool-trim');
      if (cfg.features.compression) {
        const c = compress(outBodyObj, cfg, model, state.refs);
        if (c) { notes.push('compress:' + c.level); notify(state, cfg, 'compression', { level: c.level, savedTokens: c.savedTokens, before: c.before, after: c.after }); }
      }
      notes.push(...applyLimits(outBodyObj, cfg, model, null, inProto));
      if (converting) outBodyObj = convertRequest(outBodyObj, inProto, outProto);
      if (cfg.features.cacheAffinity && !outBodyObj.prompt_cache_key && outProto !== 'anthropic') {
        outBodyObj.prompt_cache_key = conversationId(req, body); notes.push('cache-affinity');
      }
      const upstreamModel = model.upstreamModel || model.name;
      if (outBodyObj.model !== upstreamModel) outBodyObj.model = upstreamModel;
    }
    const untouched = !converting && !notes.length && body && (body.model === (model.upstreamModel || model.name));
    const outBuf = untouched ? rawBody : Buffer.from(JSON.stringify(outBodyObj ?? {}), 'utf8');
    const headers = cleanProxyHeaders(req.headers);
    if (converting || route) {
      headers['accept-encoding'] = 'identity';
      headers['content-type'] = 'application/json';
      headers.accept = body?.stream ? 'text/event-stream' : 'application/json';
    }
    if (route) {
      for (const name of ['x-goog-api-key', 'x-api-key', 'authorization', 'cookie', 'referer']) delete headers[name];
    }
    const key = (model.apiKeyRef && getCredential(model.apiKeyRef)) || (model.apiKeyEnv && process.env[model.apiKeyEnv]);
    if (outProto === 'anthropic' && converting) headers['anthropic-version'] ??= '2023-06-01';
    if (key) {
      if (outProto === 'anthropic') { headers['x-api-key'] = key; headers['anthropic-version'] = headers['anthropic-version'] || '2023-06-01'; delete headers.authorization; }
      else headers.authorization = `Bearer ${key}`;
    }
    headers['content-length'] = Buffer.byteLength(outBuf);
    const reqPath = outProto === 'anthropic' ? '/messages' : outProto === 'responses' ? '/responses' : '/chat/completions';
    const upRes = await upstreamRequest(model, reqPath, headers, outBuf, cfg.ttftTimeoutMs);
    return { upRes, converting, outProto, notes };
  }

  async function handleProxy(req, res, inProto, route = null) {
    const fail = (status, msg) => route ? sendJson(res, status, clientError(route, status, msg)) : upstreamError(res, status, msg, inProto);
    let rawBody = await readBody(req);
    let body = null;
    try { body = JSON.parse(rawBody.toString('utf8')); } catch { return fail(400, 'Invalid JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'Expected JSON object');
    if (route) {
      try { body = clientRequest(body, route); } catch { return fail(400, 'Invalid or unsupported request for ' + route.kind); }
      rawBody = Buffer.from(JSON.stringify(body));
    }
    // Always-on jailbreak gate (independent of the audit switch): a
    // jailbreak / safety-bypass prompt is never forwarded upstream, so
    // turning audit off cannot get the provider account banned. Nothing
    // is stored or echoed; only a counter and a panel notice.
    const jailbreak = scanBodyJailbreak(body);
    if (jailbreak.hit) {
      state.jailbreakBlocked++;
      notify(state, cfg, 'jailbreak-blocked', { category: jailbreak.code });
      return fail(403, 'jailbreak-style prompt rejected locally; nothing was sent upstream');
    }
    const convId = conversationId(req, body || {});
    const agent = agentOf(req);
    let conv = state.conversations.get(convId);
    if (!conv) {
      conv = { id: convId, agent, model: null, requests: 0, input: 0, cached: 0, output: 0, cost: 0,
        lastAt: 0, prefixHash: null, prefixSystem: null, prefixTools: null, prefixChanges: 0,
        lastCachePct: null, archived: false, composition: null };
      state.conversations.set(convId, conv);
    }
    conv.agent = agent; conv.archived = false;
    const orcaSession = detectOrcaSession(req, body);
    const software = cfg.features.softwareStats ? softwareOf(req.headers, !!orcaSession) : null;
    const clientName = software ? clientNameOf(req.headers) : null;
    if (software) conv.software = software;
    if (clientName) conv.client = clientName;
    if (orcaSession) conv.orca = orcaSession;
    const idleMs = conv.lastAt ? Date.now() - conv.lastAt : 0;
    let prefixChanged = false;
    if (cfg.features.prefixAudit && body) {
      const parts = prefixParts(body);
      const hs = hash(parts.system), ht = hash(parts.tools);
      if (conv.prefixHash && prefixHash(body) !== conv.prefixHash) {
        prefixChanged = true; conv.prefixChanges++;
        notify(state, cfg, 'prefix-change', { conversation: convId,
          changed: [hs !== conv.prefixSystem && 'system', ht !== conv.prefixTools && 'tools'].filter(Boolean) });
      }
      conv.prefixHash = prefixHash(body); conv.prefixSystem = hs; conv.prefixTools = ht;
      conv.composition = contextComposition(body);
    }

    let candidates = cfg.models.filter(m => modelAvailable(state, m));
    if (!candidates.length) candidates = cfg.models.filter(m => m.enabled !== false);
    if (!candidates.length) return fail(503, 'no upstream model configured');
    // An explicit change of local alias wins; otherwise preserve manual and
    // failover stickiness for this conversation, then user queue order.
    const preferred = conv.model && conv.requested === body.model ? conv.model : body.model;
    // Same model name may exist per protocol (DSH chat + Codex responses):
    // prefer the entry whose upstream protocol matches the inbound one so
    // both stay native pass-through instead of converting.
    if (preferred) candidates.sort((a, b) => ((b.name === preferred) - (a.name === preferred))
      || (((b.protocol || 'chat') === inProto) - ((a.protocol || 'chat') === inProto)));
    // Target model for policy matching: the requested model if configured,
    // else the first candidate. Each vendor/model safety policy differs, so
    // the audit policy is resolved per target (model > provider > default).
    const targetModel = cfg.models.find(m => (m.name === body?.model || m.upstreamModel === body?.model)
        && (m.protocol || 'chat') === inProto)
      || cfg.models.find(m => m.name === body?.model || m.upstreamModel === body?.model) || candidates[0];

    // Prompt optimization + sub-conversation split detection (local rules,
    // suggestions only): analysis never rewrites the prompt unless the user
    // confirmed apply in the panel (optimizer.apply, off by default).
    if (body && (cfg.features.promptOptimizer || cfg.features.splitter)) {
      const promptText = lastUserText(body);
      if (promptText && !scanJailbreak(promptText).hit) {
        if (cfg.features.promptOptimizer) {
          const price = targetModel.price ? { input: targetModel.price.input, ratio: targetModel.ratio ?? targetModel.price.ratio ?? 1 } : undefined;
          state.optimizerLast = { at: Date.now(), conversation: convId, model: targetModel.name,
            ...redactExcerpts(analyzePrompt(promptText, { price })) };
          if (cfg.optimizer?.apply === true) {
            const applied = applyOptimization(promptText);
            if (applied.applied.length && setLastUserText(body, applied.text)) {
              rawBody = Buffer.from(JSON.stringify(body), 'utf8');
              state.optimizerLast.applied = applied.applied;
              notify(state, cfg, 'prompt-optimized', { conversation: convId, applied: applied.applied });
            }
          }
        }
        if (cfg.features.splitter) {
          const input = { messages: body.messages || body.input, text: promptText };
          const mode = detectSplitMode(input);
          const preview = mode.mode === 'none' ? null : splitPreview(input);
          state.splitLast = { at: Date.now(), conversation: convId, ...mode,
            preview: preview ? redactExcerpts(preview) : null,
            orca: preview ? mapSubtasksToOrca(preview, { workspace: conv.orca?.workspace,
              division: parseOrcaDivision(promptText) }) : null };
        }
      }
    }

    // Pre-send audit (local self-check, OFF by default): only when manually
    // enabled does it scan; remind / block-for-confirm / redact / disconnect
    // per policy (disconnect only when the user manually selects it).
    let auditResult = null, bodyRedacted = false;
    if (cfg.audit?.enabled === true && body) {
      const policy = resolveAuditPolicy(cfg.audit, targetModel);
      auditResult = auditBody(body, policy.config);
      auditResult.policy = { source: policy.source, sourceKey: policy.sourceKey, preset: policy.preset,
        provider: policy.provider, model: targetModel.name };
      if (auditResult.hits.length) {
        const at = Date.now();
        // A disconnect outcome is stamped on every hit of this request so
        // the panel list shows the whole request as disconnected.
        const outcome = auditResult.action === 'disconnect' ? { outcome: 'disconnected' } : {};
        for (const h of auditResult.hits) state.auditHits.push({ at, conversation: convId, agent,
          model: targetModel.name, provider: policy.provider, policySource: policy.source, preset: policy.preset, ...h, ...outcome });
        cap(state.auditHits, 500);
        notify(state, cfg, 'audit-hit', { conversation: convId, count: auditResult.hits.length,
          categories: [...new Set(auditResult.hits.map(h => h.category))], action: auditResult.action,
          model: targetModel.name, policySource: policy.source });
      }
      if (auditResult.action === 'disconnect') {
        // Immediate disconnect: nothing is sent upstream, no confirmation
        // wait, and the redaction layer does not redact-then-send.
        const categories = [...new Set(auditResult.hits.map(h => h.category))];
        const types = [...new Set(auditResult.hits.map(h => h.type))];
        notify(state, cfg, 'audit-disconnected', { conversation: convId, categories, types,
          model: targetModel.name, policySource: policy.source });
        return upstreamError(res, 403,
          'pre-send audit: disconnected on hit (' + categories.join(', ') + '); nothing was sent upstream. ' +
          'Review the audit section in the panel, or change the disposition if this is not intended.', inProto,
          { code: 'audit_disconnected' });
      }
      if (auditResult.action === 'block') {
        const id = 'au_' + Math.random().toString(36).slice(2, 10);
        const approved = await new Promise(resolve => {
          const timer = setTimeout(() => { state.pendingAudits.delete(id); resolve(false); }, cfg.auditConfirmTimeoutMs);
          state.pendingAudits.set(id, { id, conversation: convId, agent, at: Date.now(), hits: auditResult.hits,
            model: targetModel.name, provider: policy.provider, policySource: policy.source,
            resolve: v => { clearTimeout(timer); state.pendingAudits.delete(id); resolve(v); } });
        });
        if (!approved) { notify(state, cfg, 'audit-blocked', { conversation: convId }); return upstreamError(res, 403, 'pre-send audit: held for confirmation and not approved; review the audit section in the panel', inProto, { code: 'audit_held' }); }
        // Approved: still redact secrets/PII before sending.
        const rb = redactBody(body); if (rb.changed) { body = rb.body; rawBody = Buffer.from(JSON.stringify(body), 'utf8'); bodyRedacted = true; }
      } else if (auditResult.action === 'redact') {
        const rb = redactBody(body);
        if (rb.changed) { body = rb.body; rawBody = Buffer.from(JSON.stringify(body), 'utf8'); bodyRedacted = true; notify(state, cfg, 'audit-redacted', { conversation: convId }); }
      }
    }
    // Redaction layer (independent switch, on by default): secret/personal-
    // information auto-redaction applies whether or not the audit is enabled.
    if (!bodyRedacted && cfg.redaction?.enabled !== false && body) {
      const rb = redactBody(body, { secret: cfg.redaction?.secret !== false, pii: cfg.redaction?.pii !== false });
      if (rb.changed) { body = rb.body; rawBody = Buffer.from(JSON.stringify(body), 'utf8');
        notify(state, cfg, 'redaction-applied', { conversation: convId }); }
    }

    // budget gate
    const estCost = estimateCost(candidates[0], { input: estimateTokens(body), cached: 0, output: 1000 });
    const budget = budgetDecision(cfg, { todayCost: todayCost(), estimatedCost: estCost });
    if (budget.warn) notify(state, cfg, 'budget-warn', { todayCost: +todayCost().toFixed(4) });
    if (budget.action === 'pause') { notify(state, cfg, 'budget-pause', { reason: budget.reason }); return fail(429, 'budget limit reached (' + budget.reason + ')'); }
    if (budget.action === 'downgrade' && candidates.length > 1) {
      candidates = [...candidates].sort((a, b) => (a.price?.input || 0) - (b.price?.input || 0));
      notify(state, cfg, 'budget-downgrade', { to: candidates[0].name, reason: budget.reason });
    }

    const priority = /subagent|child/i.test(String(req.headers['x-agent-role'] || '')) ? 2
      : /background|cron/i.test(String(req.headers['x-agent-role'] || '')) ? 3 : 1;
    const sems = []; const queueStarted = Date.now(); let queueMs = 0;
    if (cfg.features.concurrency) {
      semGlobal.limit = cfg.concurrency.global;
      sems.push(semGlobal, semFor(semConv, convId, cfg.concurrency.perConversation || 2));
      for (const s of sems) { const ok = await s.acquire(priority, d => { state.queued += d; }); if (!ok) return fail(499, 'queued request cancelled'); }
    }
    queueMs = Date.now() - queueStarted;
    state.running++;
    const started = Date.now();
    let lastErr = null, modelSwitched = false;
    try {
      const attempts = cfg.features.failover ? candidates : [candidates[0]];
      for (let i = 0; i < attempts.length; i++) {
        const model = attempts[i];
        if (i > 0) {
          modelSwitched = true;
          const ok = await confirmSwitch(lastErr?.trigger || 'network', attempts[i - 1].name, model.name, convId);
          if (!ok) { notify(state, cfg, 'switch-declined', { from: attempts[i - 1].name, to: model.name }); break; }
          notify(state, cfg, 'failover', { from: attempts[i - 1].name, to: model.name, reason: redact(lastErr?.message || '') });
        }
        let modelSem = null;
        if (cfg.features.concurrency) { modelSem = semFor(semModel, model.name, cfg.concurrency.perModel || 4); await modelSem.acquire(priority, d => { state.queued += d; }); }
        try {
          let result = await callUpstream(model, inProto, req, body, rawBody, route);
          let { upRes } = result;
          const retryable = upRes.statusCode === 429 || upRes.statusCode >= 500;
          if (retryable && i < attempts.length - 1) {
            upRes.resume();
            recordFailure(state, cfg, model.name, new Error('HTTP ' + upRes.statusCode));
            lastErr = Object.assign(new Error('HTTP ' + upRes.statusCode), { trigger: upRes.statusCode === 429 ? 'http429' : 'http5xx' });
            continue;
          }
          const okStatus = upRes.statusCode < 400;
          if (!okStatus) recordFailure(state, cfg, model.name, new Error('HTTP ' + upRes.statusCode));

          // Continuation loop only when outputLimit feature on and finish=length.
          const wantStream = !!body?.stream;
          let normalized = null, firstByteAt = null, rawText = '';
          const collect = async (up) => {
            const chunks = [];
            for await (const chunk of up) { if (firstByteAt === null) firstByteAt = Date.now(); chunks.push(chunk); }
            return Buffer.concat(chunks);
          };

          if (route) {
            const follow = async (text, round) => {
              const next = { ...body, messages: [...body.messages, { role: 'assistant', content: text }, { role: 'user', content: 'Continue.' }] };
              notify(state, cfg, 'continuation', { model: model.name, round });
              return (await callUpstream(model, inProto, req, next, Buffer.from(JSON.stringify(next)), route)).upRes;
            };
            try {
              normalized = await clientReply(upRes, result.outProto, res, route, model.name,
                () => { firstByteAt ??= Date.now(); }, follow, cfg.features.outputLimit ? cfg.limits.continuations || 0 : 0);
            } catch {
              if (res.destroyed) return;
              normalized = { usage: null, finish: 'error', status: 502 };
              writeClient(res, route, clientError(route, 502, 'Invalid or interrupted upstream reply'), true, 502);
            }
            if (normalized.status && okStatus) recordFailure(state, cfg, model.name, new Error('HTTP ' + normalized.status));
          } else if (!okStatus || (!result.converting && !(cfg.features.outputLimit && cfg.limits.continuations > 0))) {
            // pure pass-through, byte-for-byte as it arrives
            const resHeaders = cleanProxyHeaders(upRes.headers);
            // Only this gateway's explicit allow-list can grant browser access.
            for (const k of Object.keys(resHeaders)) if (k.startsWith('access-control-')) delete resHeaders[k];
            if (res.hasHeader('access-control-allow-origin')) resHeaders.vary = [resHeaders.vary, 'Origin'].filter(Boolean).join(', ');
            res.writeHead(upRes.statusCode, resHeaders);
            let usage = null; const metricChunks = [];
            for await (const chunk of upRes) {
              if (firstByteAt === null) firstByteAt = Date.now();
              if (!res.write(chunk)) await once(res, 'drain');
              // Billing/insights also need usage: collecting only for
              // metrics/softwareStats made cost silently 0 when both were
              // off but billing stayed on.
              if (cfg.features.metrics || cfg.features.softwareStats
                || cfg.features.billing || cfg.features.insights) metricChunks.push(chunk);
            }
            if (metricChunks.length) {
              let buf = Buffer.concat(metricChunks);
              try { if ((upRes.headers['content-encoding'] || '').includes('gzip')) buf = zlib.gunzipSync(buf); } catch {}
              const text = buf.toString('utf8');
              try { usage = extractUsage(JSON.parse(text)); } catch {
                for (const line of text.split('\n')) {
                  const s = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
                  if (s.startsWith('{')) { try { usage = extractUsage(JSON.parse(s)) || usage; } catch {} }
                }
              }
            }
            res.end();
            normalized = { text: '', toolCalls: [], usage, finish: okStatus ? 'stop' : 'error' };
          } else if (wantStream && !(cfg.features.outputLimit && cfg.limits.continuations > 0)) {
            // Do not wait for EOF before delivering the first translated token.
            const tr = new StreamTranslator(result.outProto, inProto, model.name);
            const cancel = () => upRes.destroy();
            res.once('close', cancel);
            try {
              upRes.setEncoding('utf8');
              res.writeHead(200, { 'content-type': 'text/event-stream' });
              for await (const chunk of upRes) {
                firstByteAt ??= Date.now();
                const part = tr.feed(chunk);
                if (part && !res.write(part)) await once(res, 'drain', { signal: AbortSignal.timeout(cfg.ttftTimeoutMs) });
              }
              res.end(tr.feed('\n\n') + tr.finishStream());
              normalized = tr.normalized();
            } finally { res.off('close', cancel); }
          } else {
            // JSON conversion and explicitly enabled automatic continuation.
            let continuations = 0;
            let currentBody = body, currentRaw = rawBody, current = result;
            const agg = { text: '', toolCalls: [], usage: null, finish: null };
            while (true) {
              const buf = await collect(current.upRes);
              rawText += buf.toString('utf8');
              if (current.upRes.statusCode >= 400) {
                res.writeHead(current.upRes.statusCode, { 'content-type': current.upRes.headers['content-type'] || 'application/json' });
                res.end(buf); agg.finish = 'error'; break;
              }
              let n;
              if (wantStream) {
                const tr = new StreamTranslator(current.outProto, inProto, model.name);
                const sseOut = tr.feed(buf.toString('utf8') + '\n\n');
                n = tr.normalized();
                agg._sse = (agg._sse || '') + sseOut;
                agg.translator = tr;
              } else {
                let obj = null; try { obj = JSON.parse(buf.toString('utf8')); } catch {}
                n = obj ? normalizeResponse(obj, current.outProto) : { text: buf.toString('utf8'), toolCalls: [], usage: null, finish: 'stop' };
              }
              agg.text += n.text || ''; agg.toolCalls.push(...(n.toolCalls || []));
              if (n.usage) agg.usage = agg.usage
                ? { input: agg.usage.input + n.usage.input, cached: agg.usage.cached + n.usage.cached, output: agg.usage.output + n.usage.output, reasoning: (agg.usage.reasoning || 0) + (n.usage.reasoning || 0) }
                : n.usage;
              agg.finish = n.finish;
              const canContinue = cfg.features.outputLimit && n.finish === 'length' && !n.toolCalls.length && continuations < (cfg.limits.continuations || 0);
              if (!canContinue) break;
              continuations++;
              notify(state, cfg, 'continuation', { model: model.name, round: continuations });
              const contBody = structuredClone(body);
              if (inProto === 'anthropic') contBody.messages = [...(contBody.messages || []), { role: 'assistant', content: agg.text }, { role: 'user', content: 'Continue.' }];
              else if (inProto === 'responses') contBody.input = [...(Array.isArray(contBody.input) ? contBody.input : [{ role: 'user', content: contBody.input }]), { role: 'assistant', content: agg.text }, { role: 'user', content: 'Continue.' }];
              else contBody.messages = [...(contBody.messages || []), { role: 'assistant', content: agg.text }, { role: 'user', content: 'Continue.' }];
              currentBody = contBody; currentRaw = Buffer.from(JSON.stringify(contBody));
              current = await callUpstream(model, inProto, req, contBody, currentRaw);
              upRes = current.upRes;
            }
            normalized = agg;
            if (!res.writableEnded) {
              if (wantStream) {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                Object.assign(agg.translator, { text: agg.text, usage: agg.usage });
                res.end(agg._sse + agg.translator.finishStream());
              }
              else if (okStatus) sendJson(res, 200, renderResponse(agg, inProto, model.name));
            }
          }

          const status = normalized.status ?? upRes.statusCode;
          if (status < 400) { recordSuccess(state, model.name); conv.model = model.name; conv.requested = body.model; }
          const durationMs = Date.now() - started;
          const ttftMs = firstByteAt ? firstByteAt - started : durationMs;
          const usage = normalized.usage;
          const billing = cfg.features.billing ? priceDetail(model, usage) : null;
          const cost = billing?.theoretical ?? estimateCost(model, usage);
          const actualCharge = usage?.actualCharge ?? null;
          const dev = billing && actualCharge != null ? deviation(billing, actualCharge) : null;
          const cachePct = usage?.input ? +(100 * usage.cached / usage.input).toFixed(1) : null;
          const dropReason = cacheDropReason({ prevCachePct: conv.lastCachePct, cachePct, prefixChanged, modelSwitched, idleMs });
          if (dropReason) notify(state, cfg, 'cache-drop', { conversation: convId, reason: dropReason, from: conv.lastCachePct, to: cachePct });
          if (cachePct != null) conv.lastCachePct = cachePct;
          conv.requests++; conv.lastAt = Date.now();
          if (usage) { conv.input += usage.input; conv.cached += usage.cached; conv.output += usage.output; conv.cost += cost; }
          const record = { at: started, conversation: convId, agent, model: model.name, protocol: route?.kind || inProto,
            ...(software ? { software, ...(clientName ? { client: clientName } : {}) } : {}),
            status, ttftMs, durationMs, queueMs, waterfall: waterfall({ queueMs, ttftMs, durationMs }), auditHits: auditResult?.hits.length || 0,
            tps: usage?.output && durationMs > ttftMs ? +(usage.output / ((durationMs - ttftMs) / 1000)).toFixed(1) : null,
            input: usage?.input ?? null, cached: usage?.cached ?? null, output: usage?.output ?? null,
            reasoning: usage?.reasoning ?? null, cachePct, cost: +cost.toFixed(6), billing, actualCharge, deviation: dev,
            contextPct: usage?.input && model.contextLimit ? +(100 * usage.input / model.contextLimit).toFixed(1) : null,
            flags: [...(modelSwitched ? ['switched'] : []), ...(dropReason ? ['cache-drop'] : []),
              ...(result.notes?.some(n => n.startsWith('compress')) ? ['compressed'] : []),
              ...(status >= 400 ? ['failed'] : [])],
            dropReason };
          state.requests.push(record); cap(state.requests, 2000);
          const day = new Date(started).toISOString().slice(0, 10);
          const d = state.daily.get(day) || { date: day, tokens: 0, cost: 0, requests: 0 };
          d.tokens += (usage?.input || 0) + (usage?.output || 0); d.cost += cost; d.requests++;
          state.daily.set(day, d);
          if (cfg.privacy === 'debug' && Date.now() < state.debugUntil) {
            state.debugRecords.push({ at: started, request: cfg.privacyCategories.body ? body : '[body category off]', response: rawText.slice(0, 20000) });
            cap(state.debugRecords, 100);
          }
          persist(record);
          log('req', { model: model.name, status, ttftMs, durationMs });
          scheduleKeepalive(conv, model);
          return;
        } catch (err) {
          if (res.headersSent || res.destroyed) { if (!res.writableEnded) res.destroy(); return; }
          lastErr = Object.assign(err, { trigger: err.message === 'TTFT_TIMEOUT' ? 'ttft' : 'network' });
          recordFailure(state, cfg, model.name, err);
          if (i >= attempts.length - 1) break;
        } finally { modelSem?.release(); }
      }
      if (!res.writableEnded) fail(502, route ? 'Upstream unavailable' : 'all upstream models failed or switch declined: ' + (lastErr?.message || 'unknown'));
    } finally {
      state.running--;
      for (const s of sems.reverse()) s.release();
    }
  }

  function scheduleKeepalive(conv, model) {
    if (!cfg.features.keepalive || state.keepalive.has(conv.id)) return;
    const startedAt = Date.now(); let spent = 0;
    const timer = setInterval(async () => {
      if (!cfg.features.keepalive) { clearInterval(timer); state.keepalive.delete(conv.id); return; }
      if (Date.now() - startedAt > (cfg.keepalive.maxMinutes || 60) * 60000 || spent >= (cfg.keepalive.dailyCostCap ?? 0.5)) {
        clearInterval(timer); state.keepalive.delete(conv.id); return;
      }
      try {
        const body = { model: model.upstreamModel || model.name, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
        const { upRes } = await callUpstream(model, 'chat', { headers: {} }, body, Buffer.from(JSON.stringify(body)));
        upRes.resume();
        spent += estimateCost(model, { input: conv.input || 1000, cached: conv.input || 1000, output: 1 });
        notify(state, cfg, 'keepalive', { conversation: conv.id, model: model.name, spent: +spent.toFixed(4) });
      } catch { /* keepalive failure is non-fatal */ }
    }, cfg.keepalive.intervalMs || 240000);
    timer.unref?.();
    state.keepalive.set(conv.id, { timer, startedAt, model: model.name });
  }

  function stats(range = 'session', convFilter = null) {
    const now = Date.now();
    const since = range === 'today' ? new Date().setHours(0, 0, 0, 0)
      : range === '7d' ? now - 7 * 86400000 : range === '30d' ? now - 30 * 86400000 : 0;
    let reqs = state.requests.filter(r => r.at >= since);
    if (convFilter) reqs = reqs.filter(r => r.conversation === convFilter);
    const byAgent = {}, byModelCost = {}, byModelCount = {};
    for (const r of reqs) {
      byAgent[r.agent] = (byAgent[r.agent] || 0) + 1;
      byModelCost[r.model] = (byModelCost[r.model] || 0) + r.cost;
      byModelCount[r.model] = (byModelCount[r.model] || 0) + 1;
    }
    // archive idle conversations (>30min)
    for (const c of state.conversations.values()) if (c.lastAt && now - c.lastAt > 1800000) c.archived = true;
    return redact({
      version: '0.9.0', uptimeMs: now - state.startedAt, running: state.running, queued: state.queued,
      bySoftware: cfg.features.softwareStats ? softwareStats(reqs) : null,
      activeClients: cfg.features.softwareStats ? activeClients(state.requests, now) : [],
      connections: cfg.connections || [],
      connected: (cfg.connections || []).length > 0,
      clientCandidates: CLIENT_CANDIDATES,
      mode: cfg.mode, privacy: cfg.privacy,
      debugUntil: cfg.privacy === 'debug' ? state.debugUntil : null,
      features: cfg.features, concurrency: cfg.concurrency, limits: cfg.limits, budget: cfg.budget,
      compression: cfg.compression, keepalive: cfg.keepalive, privacyCategories: cfg.privacyCategories,
      models: cfg.models.map(m => ({ name: m.name, protocol: m.protocol || 'chat', enabled: m.enabled !== false,
        contextLimit: m.contextLimit || null, price: m.price || null, ratio: m.ratio ?? m.price?.ratio ?? 1, tier: m.tier ?? m.price?.tier ?? 'Standard', quota: m.quota || null, rpmLimit: m.rpmLimit ?? null, health: healthOf(state, m.name),
        available: modelAvailable(state, m), circuitRemainingMs: Math.max(0, healthOf(state, m.name).openUntil - now) })),
      conversations: [...state.conversations.values()],
      requests: reqs.slice(-200), events: state.events.slice(-50),
      notifications: state.notifications.slice(-50), unread: state.notifications.filter(n => !n.read).length,
      pendingConfirmations: [...state.pendingConfirmations.values()].map(({ resolve, ...rest }) => rest),
      todayCost: +todayCost().toFixed(6), byAgent, byModelCost, byModelCount,
      billing: cfg.features.billing ? (() => {
        const rpm = rpmStats(state.requests, cfg.models, cfg.rateLimit?.rpm, now);
        return { deviation: deviationSummary(reqs), rpm,
          suggestions: cfg.features.suggestions ? suggestions({ records: reqs, models: cfg.models, rpm }) : [],
          quotas: cfg.features.quota ? cfg.models.map(m => {
            const spent = state.requests.filter(r => r.model === m.name).reduce((sum, r) => sum + r.cost, 0);
            const q = quotaView(m, spent);
            return q ? { ...q, forecast: forecast(q.remaining, state.requests.filter(r => r.model === m.name), now) } : null;
          }).filter(Boolean) : [],
          note: '费用对账仅供参考，实际计费规则以服务方说明为准',
          noteEn: 'Billing reconciliation is for reference only; actual billing rules are as stated by the provider' };
      })() : null,
      insights: cfg.features.insights ? insights({ records: reqs, conversations: [...state.conversations.values()],
        models: cfg.models, events: state.events, compression: cfg.compression, keepalive: cfg.keepalive, now }) : null,
      audit: { enabled: cfg.audit?.enabled === true, jailbreakBlocked: state.jailbreakBlocked, config: cfg.audit,
        redaction: { enabled: cfg.redaction?.enabled !== false, credentials: cfg.redaction?.secret !== false, pii: cfg.redaction?.pii !== false },
        presets: Object.entries(AUDIT_POLICY_PRESETS).map(([id, p]) => ({ id, label: p.label, labelEn: p.labelEn, note: p.note, noteEn: p.noteEn })),
        // Effective policy per configured model, with its source, so the
        // panel can show model-specific vs provider vs default at a glance.
        perModel: cfg.models.map(m => { const pol = resolveAuditPolicy(cfg.audit || {}, m);
          return { model: m.name, provider: providerOf(m), source: pol.source, sourceName: pol.sourceKey,
            preset: pol.preset, enabled: cfg.audit?.enabled === true && pol.config.enabled !== false,
            mode: pol.config.mode, maxChars: pol.config.maxChars,
            categories: pol.config.categories, enabledCategories: pol.config.enabledCategories }; }),
        ...auditSummary(state.auditHits),
        pending: [...state.pendingAudits.values()].map(({ resolve, ...rest }) => rest) },
      optimizer: { apply: cfg.optimizer?.apply === true, types: PROMPT_TYPES, last: state.optimizerLast,
        skills: (cfg.promptSkills || []).map(s => skillMeta(s, { withBody: true })) },
      splitter: { last: state.splitLast, results: state.splitResults },
      orca: { workspaces: orcaView([...state.conversations.values()]) },
      daily: [...state.daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
      keepaliveActive: [...state.keepalive.keys()],
      credentialBackend, rssMB: +(process.memoryUsage().rss / 1048576).toFixed(1),
      heapMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1),
    });
  }

  async function diagnostics(probe) {
    const checks = [];
    checks.push({ name: 'gateway', ok: true, detail: 'listening on 127.0.0.1' });
    checks.push({ name: 'models-configured', ok: cfg.models.length > 0, detail: cfg.models.length + ' models' });
    for (const m of cfg.models) {
      let ok = modelAvailable(state, m), detail = ok ? 'available' : 'circuit open or disabled';
      if (probe) {
        try {
          const body = { model: m.upstreamModel || m.name, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
          const { upRes } = await callUpstream(m, 'chat', { headers: {} }, body, Buffer.from(JSON.stringify(body)));
          upRes.resume(); ok = upRes.statusCode < 500; detail = 'probe HTTP ' + upRes.statusCode;
        } catch (e) { ok = false; detail = redact(e.message); }
      }
      checks.push({ name: 'model:' + m.name, ok, detail });
    }
    const lastDrop = [...state.events].reverse().find(e => e.type === 'cache-drop');
    checks.push({ name: 'cache', ok: !lastDrop, detail: lastDrop ? 'last drop: ' + lastDrop.reason : 'no cache drop recorded' });
    checks.push({ name: 'credentials', ok: true, detail: credentialBackend });
    checks.push({ name: 'privacy', ok: true, detail: cfg.privacy });
    return { ok: checks.every(c => c.ok), checks };
  }

  function purge() {
    const report = { requests: state.requests.length, conversations: state.conversations.size,
      events: state.events.length, debugRecords: state.debugRecords.length, refs: state.refs.size, auditHits: state.auditHits.length,
      credentialRefs: purgeCredentials(), files: [] };
    state.requests = []; state.conversations.clear(); state.events = []; state.notifications = [];
    state.debugRecords = []; state.refs.clear(); state.daily.clear(); state.auditHits = []; state.optimizerLast = null; state.splitLast = null; state.splitResults = null;
    for (const k of state.keepalive.values()) clearInterval(k.timer);
    state.keepalive.clear();
    if (cfg.dataDir && fs.existsSync(cfg.dataDir)) {
      for (const f of fs.readdirSync(cfg.dataDir)) { fs.rmSync(path.join(cfg.dataDir, f)); report.files.push(f); }
    }
    return report;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      // debug auto-revert
      if (cfg.privacy === 'debug' && state.debugUntil && Date.now() > state.debugUntil) {
        cfg.privacy = 'strict'; state.debugUntil = 0; state.debugRecords = [];
        notify(state, cfg, 'privacy-reverted', { to: 'strict' });
      }
      const panelAuthed = url.searchParams.get('token') === panelToken || req.headers['x-panel-token'] === panelToken;
      if (url.pathname === '/' || url.pathname.startsWith('/__panel')) {
        res.setHeader('cache-control', 'no-store'); res.setHeader('referrer-policy', 'no-referrer');
      }
      if (url.pathname.startsWith('/__panel')) {
        if (!panelAuthed) {
          if (url.pathname === '/__panel' || url.pathname === '/__panel/') {
            res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
            return res.end(panelTokenHelpHtml);
          }
          return gatewayError(res, 401, 'panel token required');
        }
        if (cfg.features.panel && (url.pathname === '/__panel' || url.pathname === '/__panel/')) {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(panelHtml);
        }
        if (url.pathname === '/__panel/api/stats') return sendJson(res, 200, stats(url.searchParams.get('range') || 'session', url.searchParams.get('conversation')));
        if (url.pathname === '/__panel/api/statusline') {
          if (!cfg.features.statusline) return gatewayError(res, 404, 'statusline feature is off');
          const s = stats(); const last = s.requests[s.requests.length - 1];
          const line = last ? `${last.model} · cache ${last.cachePct ?? '—'}% · ctx ${last.contextPct ?? '—'}% · ${last.tps ?? '—'} tok/s` : 'agent-gateway · idle';
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(line);
        }
        if (url.pathname === '/__panel/api/diagnose') return sendJson(res, 200, await diagnostics(url.searchParams.get('probe') === '1'));
        if (url.pathname === '/__panel/api/export-requests') {
          const filter = url.searchParams.get('filter');
          let reqs = state.requests;
          if (filter) reqs = reqs.filter(r => r.flags?.includes(filter));
          res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="requests.json"' });
          return res.end(JSON.stringify(redact(reqs), null, 2));
        }
        if (url.pathname === '/__panel/api/config/export') return sendJson(res, 200, redactConfig(cfg));
        if (url.pathname.startsWith('/__panel/api/refs/')) {
          const id = url.pathname.split('/').pop();
          if (!state.refs.has(id)) return gatewayError(res, 404, 'ref not found or expired');
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(state.refs.get(id));
        }
        if (req.method === 'POST') {
          const payload = JSON.parse((await readBody(req)).toString('utf8') || '{}');
          if (url.pathname === '/__panel/api/config') {
            const merged = deepMerge(cfg, redactConfig(payload));
            Object.assign(cfg, merged); delete cfg.preset;
            semGlobal.limit = cfg.concurrency.global;
            // Turning keepalive off stops already-scheduled pings at once,
            // not at the next interval (they cost quota).
            if (!cfg.features.keepalive && state.keepalive.size) {
              for (const k of state.keepalive.values()) clearInterval(k.timer);
              state.keepalive.clear();
            }
            if (cfg.privacy === 'debug' && !state.debugUntil) state.debugUntil = Date.now() + (cfg.debugMinutes || 60) * 60000;
            saveConfig(cfg);
            return sendJson(res, 200, { ok: true });
          }
          if (url.pathname === '/__panel/api/models/order') {
            const order = payload.order || [];
            cfg.models.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
            saveConfig(cfg); return sendJson(res, 200, { ok: true, order: cfg.models.map(m => m.name) });
          }
          if (url.pathname === '/__panel/api/models/toggle') {
            const m = cfg.models.find(x => x.name === payload.name);
            if (m) m.enabled = payload.enabled !== false;
            saveConfig(cfg); return sendJson(res, 200, { ok: !!m });
          }
          if (url.pathname === '/__panel/api/models/switch') {
            const conv = state.conversations.get(payload.conversation);
            if (conv) conv.model = payload.model;
            notify(state, cfg, 'manual-switch', { conversation: payload.conversation, to: payload.model });
            return sendJson(res, 200, { ok: !!conv });
          }
          if (url.pathname === '/__panel/api/confirm') {
            const pending = state.pendingConfirmations.get(payload.id);
            if (pending) pending.resolve(payload.approve !== false);
            return sendJson(res, 200, { ok: !!pending });
          }
          if (url.pathname === '/__panel/api/config/import') {
            if (payload.preview) return sendJson(res, 200, { diff: configDiff(cfg, payload.config || {}) });
            const incoming = redactConfig(payload.config || {});
            if (Array.isArray(incoming.promptSkills)) {
              // Skills arriving via config import go through the same
              // jailbreak scan as file import; hits are dropped, and
              // body-less metadata entries do not replace stored skills.
              incoming.promptSkills = incoming.promptSkills
                .filter(s => s && typeof s.body === 'string' && s.body && !scanJailbreak(s.body).hit)
                .slice(0, SKILL_MAX_COUNT);
              if (!incoming.promptSkills.length) delete incoming.promptSkills;
            }
            const merged = deepMerge(cfg, incoming);
            Object.assign(cfg, merged); saveConfig(cfg);
            return sendJson(res, 200, { ok: true });
          }
          if (url.pathname === '/__panel/api/privacy/preview') {
            return sendJson(res, 200, { redacted: redact(payload.sample || ''), mode: cfg.privacy });
          }
          if (url.pathname === '/__panel/api/credentials') {
            if (payload.action === 'set') return sendJson(res, 200, setCredential(payload.ref, payload.value));
            if (payload.action === 'delete') return sendJson(res, 200, { deleted: deleteCredential(payload.ref) });
            return sendJson(res, 200, { refs: listCredentialRefs(), backend: credentialBackend });
          }
          if (url.pathname === '/__panel/api/billing/actual') {
            // Manual entry of an upstream charge for reconciliation (data only).
            const rec = [...state.requests].reverse().find(r =>
              (payload.at ? r.at === payload.at : true) && (payload.model ? r.model === payload.model : true) && r.billing);
            if (!rec) return sendJson(res, 200, { ok: false, error: 'no matching request with billing detail' });
            rec.actualCharge = payload.actualCharge;
            rec.deviation = deviation(rec.billing, payload.actualCharge);
            return sendJson(res, 200, { ok: true, deviation: rec.deviation });
          }
          if (url.pathname === '/__panel/api/billing/quota') {
            const m = cfg.models.find(x => x.name === payload.model);
            if (!m) return sendJson(res, 200, { ok: false });
            m.quota = { ...(m.quota || {}), ...(payload.quota || {}) };
            saveConfig(cfg);
            return sendJson(res, 200, { ok: true, quota: quotaView(m, state.requests.filter(r => r.model === m.name).reduce((s, r) => s + r.cost, 0)) });
          }
          if (url.pathname === '/__panel/api/audit/confirm') {
            const pending = state.pendingAudits.get(payload.id);
            if (pending) pending.resolve(payload.approve === true);
            return sendJson(res, 200, { ok: !!pending });
          }
          if (url.pathname === '/__panel/api/optimize/analyze') {
            if (!cfg.features.promptOptimizer) return sendJson(res, 200, { ok: false, error: 'prompt optimizer feature is off' });
            if (scanJailbreak(String(payload.text || '')).hit)
              return sendJson(res, 200, { ok: false, code: 'jailbreak-rejected',
                error: '含破甲/绕过安全类提示词，一概不处理 / jailbreak-style prompt: not processed' });
            const price = cfg.models[0]?.price ? { input: cfg.models[0].price.input, ratio: cfg.models[0].ratio ?? cfg.models[0].price.ratio ?? 1 } : undefined;
            const analysis = analyzePrompt(String(payload.text || ''), { type: payload.type || undefined, price });
            const splitMode = cfg.features.splitter
              ? detectSplitMode({ messages: payload.messages, text: String(payload.text || '') })
              : { mode: 'none' };
            const preview = splitMode.mode === 'none' ? null
              : splitPreview({ messages: payload.messages, text: String(payload.text || '') }, { type: analysis.type === 'code' ? 'code' : 'text' });
            return sendJson(res, 200, { ok: true, analysis, splitMode, preview,
              orca: preview ? mapSubtasksToOrca(preview, { workspace: payload.workspace,
                division: parseOrcaDivision(String(payload.text || '')) }) : null });
          }
          if (url.pathname === '/__panel/api/optimize/apply-preview') {
            if (!cfg.features.promptOptimizer) return sendJson(res, 200, { ok: false, error: 'prompt optimizer feature is off' });
            if (scanJailbreak(String(payload.text || '')).hit)
              return sendJson(res, 200, { ok: false, code: 'jailbreak-rejected',
                error: '含破甲/绕过安全类提示词，一概不处理 / jailbreak-style prompt: not processed' });
            return sendJson(res, 200, { ok: true, ...applyOptimization(String(payload.text || '')) });
          }
          if (url.pathname === '/__panel/api/optimize/confirm-apply') {
            if (!cfg.features.promptOptimizer) return sendJson(res, 200, { ok: false, error: 'prompt optimizer feature is off' });
            cfg.optimizer = { ...(cfg.optimizer || {}), apply: payload.apply === true };
            saveConfig(cfg);
            return sendJson(res, 200, { ok: true, apply: cfg.optimizer.apply });
          }
          if (url.pathname === '/__panel/api/optimize/skill-import') {
            if (!cfg.features.promptOptimizer) return sendJson(res, 200, { ok: false, error: 'prompt optimizer feature is off' });
            const result = importSkill(String(payload.text || ''), { filename: String(payload.filename || '') });
            if (!result.ok) return sendJson(res, 200, result);
            cfg.promptSkills = (cfg.promptSkills || []).filter(s => s.id !== result.skill.id);
            if (cfg.promptSkills.length >= SKILL_MAX_COUNT)
              return sendJson(res, 200, { ok: false, code: 'too-many',
                error: `skill 数量已达上限 ${SKILL_MAX_COUNT} / skill limit reached` });
            cfg.promptSkills.push(result.skill);
            saveConfig(cfg);
            return sendJson(res, 200, { ok: true, skill: skillMeta(result.skill),
              skills: cfg.promptSkills.map(s => skillMeta(s, { withBody: true })) });
          }
          if (url.pathname === '/__panel/api/optimize/skill-remove') {
            const before = (cfg.promptSkills || []).length;
            cfg.promptSkills = (cfg.promptSkills || []).filter(s => s.id !== payload.id);
            saveConfig(cfg);
            return sendJson(res, 200, { ok: true, removed: before - cfg.promptSkills.length,
              skills: cfg.promptSkills.map(s => skillMeta(s, { withBody: true })) });
          }
          if (url.pathname === '/__panel/api/split/preview') {
            if (!cfg.features.splitter) return sendJson(res, 200, { ok: false, error: 'splitter feature is off' });
            const input = { messages: payload.messages, text: String(payload.text || '') };
            const preview = splitPreview(input, { type: payload.type, sharedPrefix: payload.sharedPrefix });
            return sendJson(res, 200, { ok: true, mode: detectSplitMode(input), preview,
              orca: mapSubtasksToOrca(preview, { workspace: payload.workspace,
                division: parseOrcaDivision(String(payload.text || '')) }) });
          }
          if (url.pathname === '/__panel/api/split/confirm') {
            if (!cfg.features.splitter) return sendJson(res, 200, { ok: false, error: 'splitter feature is off' });
            const preview = payload.preview || splitPreview({ messages: payload.messages, text: String(payload.text || '') }, { type: payload.type });
            const model = cfg.models.find(m => m.name === payload.model) || cfg.models[0];
            const requests = buildSubtaskRequests(preview, { model: model?.name });
            if (payload.send && scanJailbreak(String(payload.text || '')).hit)
              return sendJson(res, 200, { ok: false, code: 'jailbreak-rejected',
                error: '含破甲/绕过安全类提示词，一概不处理，未发送 / jailbreak-style prompt: not sent' });
            if (!payload.send) return sendJson(res, 200, { ok: true,
              bundle: payload.format === 'orca'
                ? toOrcaBundle(preview, { model: model?.name, workspace: payload.workspace,
                    division: parseOrcaDivision(String(payload.text || '')) })
                : toRequestBundle(preview, { model: model?.name }), requests });
            if (!model) return sendJson(res, 200, { ok: false, error: 'no model configured' });
            const results = await Promise.all(requests.map(async r => {
              try {
                const b = { model: model.upstreamModel || model.name, messages: r.messages, stream: false };
                const { upRes } = await callUpstream(model, 'chat', { headers: {} }, b, Buffer.from(JSON.stringify(b)));
                const chunks = []; for await (const c of upRes) chunks.push(c);
                let text = ''; try { text = normalizeResponse(JSON.parse(Buffer.concat(chunks).toString('utf8')), model.protocol || 'chat').text; } catch {}
                return { id: r.id, title: r.title, status: upRes.statusCode < 400 ? 'done' : 'failed', text };
              } catch (e) { return { id: r.id, title: r.title, status: 'failed', error: redact(e.message) }; }
            }));
            state.splitResults = summarizeResults(results);
            notify(state, cfg, 'split-done', { total: state.splitResults.total, done: state.splitResults.done });
            return sendJson(res, 200, { ok: true, results, summary: state.splitResults });
          }
          if (url.pathname === '/__panel/api/notifications/read') {
            state.notifications.forEach(n => { n.read = true; });
            return sendJson(res, 200, { ok: true });
          }
          if (url.pathname === '/__panel/api/cancel-queued') { semGlobal.cancelAll(); return sendJson(res, 200, { ok: true }); }
          if (url.pathname === '/__panel/api/purge') return sendJson(res, 200, { ok: true, report: purge() });
          if (url.pathname === '/__panel/api/wizard') {
            // v0.8.1: connect-first; detect running software + its existing provider config.
            // The client only names an app/profile; file paths always come
            // from the server-side known locations, never from the request.
            const discover = () => discoverApps(deps.discover || {});
            if (payload.action === 'discover') {
              const d = await discover();
              // Conversations already flowing through the gateway: a
              // request in flight or one in the last 5 minutes counts as
              // running, merged ahead of index-only signals.
              const now = Date.now();
              const detectedApps = [...(d.running || []), ...(d.installed || [])];
              const live = [...state.conversations.values()]
                .filter(c => !c.archived && c.lastAt && now - c.lastAt <= 30 * 60000)
                .map(c => { const cls = classifyLiveApp(c, detectedApps);
                  return { appId: cls.appId, appName: cls.appName, conversationId: c.id,
                  title: c.id, updatedAt: c.lastAt, updatedMs: c.lastAt, ageMs: now - c.lastAt,
                  state: state.running > 0 || now - c.lastAt <= 5 * 60000 ? 'running' : 'recent',
                  running: state.running > 0 || now - c.lastAt <= 5 * 60000,
                  reason: 'gateway-live', source: 'gateway', classifiedBy: cls.via, model: c.model || null, requests: c.requests }; })
                .sort((a, b) => (b.updatedMs || 0) - (a.updatedMs || 0));
              const merged = [...live.filter(c => c.running),
                ...(d.activeConversations || []), ...live.filter(c => !c.running)];
              const seenConv = new Set();
              const activeConversations = merged.filter(c => {
                const k = (c.appId || c.appName) + '|' + String(c.title || c.conversationId).toLowerCase();
                return seenConv.has(k) ? false : seenConv.add(k); });
              // v0.8.5: an index-sourced running conversation (its own
              // software's index / title prefix) outranks a live request
              // classified only by model match, so auto-select follows
              // the real software (e.g. DSH) instead of the model owner.
              const autoLive = activeConversations.find(c => c.running && c.appId && c.source === 'index')
                || activeConversations.find(c => c.running && c.appId && c.classifiedBy !== 'model')
                || activeConversations.find(c => c.state === 'recent' && c.appId && c.source === 'index')
                || activeConversations.find(c => c.running && c.appId)
                || activeConversations.find(c => c.state === 'recent' && c.appId) || null;
              return sendJson(res, 200, { ok: true, ...d, activeConversations,
                autoSelectConversation: autoLive
                  ? { appId: autoLive.appId, conversationId: autoLive.conversationId, title: autoLive.title, state: autoLive.state }
                  : d.autoSelectConversation,
                autoSelectId: autoLive?.appId || d.autoSelectId,
                runningConversations: activeConversations.filter(c => c.running),
                liveConversations: live,
                connections: cfg.connections || [],
                connected: (cfg.connections || []).length > 0 });
            }
            if (payload.action === 'preview' || payload.action === 'apply') {
              const d = await discover();
              let { app, profile, entry } = findProfile(d, payload.appId, payload.profileId);
              // v0.8.6: a stale profileId (config rewritten by the running
              // app between polls) must not dead-end the connect: fall
              // back to the app's only profile, or report already-connected
              // when a connection record for this app already exists.
              if (app && !profile && payload.action === 'apply' && entry?.profiles?.length === 1) profile = entry.profiles[0];
              if (!app || !profile) {
                const existing = (cfg.connections || []).find(c => c.appId === payload.appId);
                if (existing && payload.action === 'apply') return sendJson(res, 200, { ok: true,
                  alreadyConnected: true, connection: existing,
                  connected: true, connections: cfg.connections || [] });
                return sendJson(res, 200, { ok: false,
                  error: !app ? `software ${payload.appId || ''} was not detected; re-run detection or use the manual path`
                    : `${app.name} was detected but no existing provider profile (base URL + model) could be read from its config; pick another profile or use the manual path below`,
                  connected: (cfg.connections || []).length > 0, connections: cfg.connections || [] });
              }
              const conversation = payload.conversationId
                ? entry.conversations.find(c => c.id === payload.conversationId) : null;
              const plan = buildConnectPlan({ app, profile, gatewayPort: cfg.port, conversation });
              if (plan.alreadyConnected) {
                const existing = (cfg.connections || []).find(c => c.appId === plan.appId || c.appId === payload.appId);
                if (existing) return sendJson(res, 200, { ok: true, alreadyConnected: true,
                  connection: existing, plan, connected: true, connections: cfg.connections || [] });
              }
              if (payload.action === 'preview' || !plan.ok) return sendJson(res, 200,
                { ok: plan.ok, error: plan.ok ? undefined : plan.error, plan,
                  connected: (cfg.connections || []).length > 0, connections: cfg.connections || [] });
              if (payload.confirm !== true) return sendJson(res, 200, { ok: false, error: 'confirmation required', plan });
              const applied = applyConnectPlan(cfg, plan);
              if (applied.ok) { try { saveConfig(cfg); } catch (e) {
                  return sendJson(res, 200, { ok: false, plan,
                    error: 'connected in the app config but saving the gateway config failed: ' + e.message }); }
                notify(state, cfg, 'wizard-connect', { app: plan.appId, model: plan.model }); }
              return sendJson(res, 200, { ...applied, plan,
                connected: (cfg.connections || []).length > 0, connections: cfg.connections || [] });
            }
            if (payload.action === 'preview-manual' || payload.action === 'apply-manual') {
              const known = appById(payload.appId);
              const plan = buildManualPlan({ appId: payload.appId || 'other',
                appName: known?.name || payload.appName, baseUrl: payload.baseUrl,
                model: payload.model, protocol: payload.protocol, gatewayPort: cfg.port });
              if (payload.action === 'preview-manual' || !plan.ok) return sendJson(res, 200, { ok: plan.ok, plan });
              if (payload.confirm !== true) return sendJson(res, 200, { ok: false, error: 'confirmation required', plan });
              const applied = applyConnectPlan(cfg, plan);
              if (applied.ok) saveConfig(cfg);
              return sendJson(res, 200, { ...applied, plan,
                connected: (cfg.connections || []).length > 0, connections: cfg.connections || [] });
            }
            if (payload.action === 'restore') {
              const restored = restoreConnection(cfg, payload.connectionId);
              if (restored.ok) saveConfig(cfg);
              return sendJson(res, 200, restored);
            }
            if (payload.action === 'upstream') {
              // Switch the third-party provider in the panel; apps keep
              // pointing at the gateway and need no further changes.
              if (isGatewayUrl(payload.baseUrl, cfg.port))
                return sendJson(res, 200, { ok: false, error: 'upstream must not be this gateway itself' });
              const up = upsertUpstreamModel(cfg, { name: payload.model, upstreamModel: payload.upstreamModel || payload.model,
                protocol: payload.protocol, baseUrl: payload.baseUrl, provider: payload.provider });
              if (up.ok) saveConfig(cfg);
              return sendJson(res, 200, up);
            }
            const home = process.env.HOME || process.env.USERPROFILE || '';
            const detected = {
              codex: fs.existsSync(path.join(home, '.codex')),
              claudeCode: fs.existsSync(path.join(home, '.claude')),
              dsh: fs.existsSync(path.join(home, '.dsh')) || fs.existsSync(path.join(home, '.dsh-beta')),
              gemini: fs.existsSync(path.join(home, '.gemini')),
              orca: fs.existsSync(path.join(home, '.orca'))
                || fs.existsSync(path.join(home, 'AppData', 'Roaming', 'orca')),
            };
            let test = null;
            if (payload.test && cfg.features.localCheck) test = await localCheck(createGateway, defaultConfig, cfg.features);
            return sendJson(res, 200, { detected, test });
          }
        }
        return gatewayError(res, 404, 'panel api not found');
      }
      if (url.pathname === '/' && cfg.features.panel) {
        if (!panelAuthed) return gatewayError(res, 401, 'panel token required');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(panelHtml);
      }
      const pathname = url.pathname.replace(/\/$/, '');
      const route = entrance(url, cfg.features, req.headers.accept);
      const list = cfg.features.modelList && /^\/(?:v1\/)?models(?:\/[^/:]+)?$/.test(pathname);
      const native = /\/(chat\/completions|responses|messages)$/.test(pathname);
      const origin = req.headers.origin;
      if ((route || list || native) && cfg.features.browserCors && origin && origin !== 'null'
        && Array.isArray(cfg.browserOrigins) && cfg.browserOrigins.includes(origin)) {
        res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'Origin');
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { 'access-control-allow-methods': 'GET, POST',
            'access-control-allow-headers': 'Content-Type, Authorization, X-Client-Type, X-Client-Name, X-App-Name, X-Title, X-Session-Id, X-Api-Key, X-Goog-Api-Key, Anthropic-Version' });
          return res.end();
        }
      }
      if (req.method === 'GET' && list) {
        const models = modelList(cfg.models);
        if (pathname.endsWith('/models') && !pathname.includes('/models/')) return sendJson(res, 200, models);
        let id;
        try { id = decodeURIComponent(pathname.split('/').at(-1)); } catch { return upstreamError(res, 400, 'Invalid model name', 'chat'); }
        const model = models.data.find(m => m.id === id);
        return model ? sendJson(res, 200, model) : upstreamError(res, 404, 'Model not found', 'chat');
      }
      if (req.method === 'POST' && route) return await handleProxy(req, res, 'chat', route);
      if (req.method === 'POST' && native) {
        const proto = pathname.endsWith('/messages') ? 'anthropic'
          : pathname.endsWith('/responses') ? 'responses' : 'chat';
        return await handleProxy(req, res, proto);
      }
      return upstreamError(res, 404, 'not found', 'chat');
    } catch (err) {
      log('gateway error', err.message);
      if (!res.headersSent) upstreamError(res, 500, err.message, 'chat'); else res.end();
    }
  });
  return { server, state, cfg, stats, diagnostics, purge };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'purge') {
    const cfg = loadConfig(process.argv[3] || path.join(__dirname, '..', 'config.json'));
    const { purge } = createGateway(cfg);
    console.log(JSON.stringify({ purged: purge() }, null, 2));
    process.exit(0);
  }
  const cfgFile = process.argv[2] || path.join(__dirname, '..', 'config.json');
  const cfg = loadConfig(cfgFile);
  cfg.requirePanelToken = true;
  cfg.panelToken = process.env.AGENT_GATEWAY_PANEL_TOKEN || cfg.panelToken;
  const { server } = createGateway(cfg);
  server.listen(cfg.port, '127.0.0.1', () => {
    log(`agent-gateway listening http://127.0.0.1:${cfg.port} models=${cfg.models.map(m => m.name).join(',') || '(none configured)'}`);
    if (process.stdout.isTTY) console.log(`Panel: ${panelUrl(cfg)}\nPanel URL file: ${path.join(path.dirname(path.resolve(cfgFile)), 'panel-url.txt')}`);
  });
}
