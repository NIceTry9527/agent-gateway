// v0.8.1 connect-first wizard: recognise software that is actually running,
// read its existing provider config (never secret values), and plan a
// connect that KEEPS the user's third-party provider: the gateway upstream
// becomes that provider, the app's baseURL is pointed at the gateway, and
// the original value is kept for one-click restore. Preview first; only the
// named file/field is written, after confirmation. All local, no network.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const clean = (s, n = 120) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const isHttpUrl = s => { try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };
export function isGatewayUrl(s, port) {
  try { const u = new URL(s); return ['127.0.0.1', 'localhost', '::1'].includes(u.hostname) && +u.port === +port; }
  catch { return false; }
}
export function normalizeProtocol(v, baseUrl = '', fallback = 'chat') {
  const s = String(v || '').toLowerCase();
  if (/responses/.test(s)) return 'responses';
  if (/anthropic|claude|messages/.test(s)) return 'anthropic';
  if (/gemini|google/.test(s)) return 'gemini';
  if (/ollama/.test(s)) return 'ollama';
  if (/chat|openai|completions/.test(s)) return 'chat';
  if (/anthropic\.com/i.test(baseUrl)) return 'anthropic';
  if (/generativelanguage\.googleapis\.com/i.test(baseUrl)) return 'gemini';
  if (/:11434\b/.test(baseUrl)) return 'ollama';
  return fallback;
}
export function gatewayBaseUrl(port, protocol) {
  const origin = `http://127.0.0.1:${port}`;
  return (protocol === 'chat' || protocol === 'responses') ? origin + '/v1' : origin;
}

// Known model software. process: matched against process name / window
// title / command line (command line is matched in memory only, never
// returned or stored). config: known config locations only — the wizard
// never accepts a client-supplied file path.
export const KNOWN_APPS = [
  { id: 'dsh', name: 'DeepSeek Harness (DSH)', category: 'agent', protocol: 'chat',
    // DSH usually runs inside a generic host (node dsh-app.mjs / dsh-server,
    // an Electron shell, or an Edge --app window), so match the host command
    // line (.dsh-beta profile, DSH_HOME, dsh-app/server) and the window
    // title ("<conversation> — DeepSeek Harness"), not just the exe name.
    process: /deepseek[-_ ]?harness|\.dsh-beta\b|\.dsh\b|\bdsh\b|dsh-(app|server)|DSH_HOME/i,
    config: h => [path.join(h, '.dsh-beta'), path.join(h, '.dsh')],
    index: h => [path.join(h, '.dsh-beta', 'session-index.jsonl'), path.join(h, '.dsh', 'session-index.jsonl'),
      path.join(h, '.dsh-beta', 'profiles', 'app', 'session-index.jsonl'),
      path.join(h, '.dsh-beta', 'profiles', 'acp', 'session-index.jsonl'),
      path.join(h, '.dsh', 'profiles', 'app', 'session-index.jsonl')] },
  { id: 'codex', name: 'Codex', category: 'agent', protocol: 'responses',
    process: /\bcodex\b/i,
    config: h => [path.join(h, '.codex', 'config.toml')],
    index: h => [path.join(h, '.codex', 'session_index.jsonl')] },
  { id: 'orca', name: 'Orca', category: 'agent', protocol: 'chat',
    process: /\borca\b/i,
    config: h => [path.join(h, 'AppData', 'Roaming', 'orca'), path.join(h, '.orca'), path.join(h, '.config', 'orca')],
    index: h => [path.join(h, 'AppData', 'Roaming', 'orca', 'session-index.jsonl'), path.join(h, '.orca', 'session-index.jsonl')] },
  { id: 'claude-code', name: 'Claude Code', category: 'agent', protocol: 'anthropic',
    process: /claude[-_ ]?code|\bclaude\b/i,
    config: h => [path.join(h, '.claude', 'settings.json'), path.join(h, '.claude.json')],
    index: h => [path.join(h, '.claude', 'session-index.jsonl')] },
  { id: 'gemini-cli', name: 'Gemini CLI', category: 'agent', protocol: 'gemini',
    process: /gemini[-_ ]?cli|\bgemini\b/i,
    config: h => [path.join(h, '.gemini', 'settings.json')],
    index: h => [path.join(h, '.gemini', 'session-index.jsonl')] },
  { id: 'chatbox', name: 'Chatbox', category: 'chat', protocol: 'chat',
    process: /chatbox/i,
    config: h => [path.join(h, 'AppData', 'Roaming', 'Chatbox'), path.join(h, '.config', 'Chatbox'),
      path.join(h, 'Library', 'Application Support', 'Chatbox')],
    index: () => [] },
  { id: 'cherry-studio', name: 'Cherry Studio', category: 'chat', protocol: 'chat',
    process: /cherry[-_ ]?studio/i,
    config: h => [path.join(h, 'AppData', 'Roaming', 'CherryStudio'), path.join(h, '.config', 'CherryStudio'),
      path.join(h, 'Library', 'Application Support', 'CherryStudio')],
    index: () => [] },
  { id: 'cursor', name: 'Cursor', category: 'ide', protocol: 'chat',
    process: /\bcursor\b/i,
    config: h => [path.join(h, 'AppData', 'Roaming', 'Cursor', 'User', 'settings.json'),
      path.join(h, '.config', 'Cursor', 'User', 'settings.json')],
    index: () => [] },
  { id: 'continue', name: 'Continue (IDE)', category: 'ide', protocol: 'chat',
    process: /\bcontinue\b/i,
    config: h => [path.join(h, '.continue', 'config.json'), path.join(h, '.continue', 'config.yaml'),
      path.join(h, '.continue', 'config.yml')],
    index: () => [] },
  { id: 'obsidian', name: 'Obsidian', category: 'writing', protocol: 'chat',
    process: /obsidian/i, config: () => [], index: () => [] },
];
export const appById = id => KNOWN_APPS.find(a => a.id === id) || null;

// v0.8.5 classification fix: a conversation belongs to the software whose
// index it came from (.dsh-beta -> DSH, .codex -> Codex). A title prefix
// like "DSH · ..." / "Codex · ..." (copied/synced threads carry their
// origin software as a prefix) is a strong signal that corrects the
// index source. Model matching must never override either signal; it is
// only for sourceless live gateway requests.
const TITLE_PREFIX_APPS = [
  ['dsh', /^(?:DSH|DeepSeek[-_ ]?Harness)\s*[·・|]/i],
  ['codex', /^Codex\s*[·・|]/i],
  ['orca', /^Orca\s*[·・|]/i],
  ['claude-code', /^Claude[-_ ]?Code\s*[·・|]/i],
  ['gemini-cli', /^Gemini[-_ ]?CLI\s*[·・|]/i],
  ['chatbox', /^Chatbox\s*[·・|]/i],
  ['cherry-studio', /^Cherry[-_ ]?Studio\s*[·・|]/i],
  ['cursor', /^Cursor\s*[·・|]/i],
  ['continue', /^Continue\s*[·・|]/i],
  ['obsidian', /^Obsidian\s*[·・|]/i],
];
export function titlePrefixAppId(title) {
  const t = String(title || '').trim();
  const hit = TITLE_PREFIX_APPS.find(([, re]) => re.test(t));
  return hit ? hit[0] : null;
}
// Effective owning app for a conversation: title prefix first, then the
// index source app, then any appId already attached. Returns null when
// the conversation has no source at all (live gateway request).
export function conversationAppId(conv, fallbackAppId = null) {
  return titlePrefixAppId(conv?.title)
    || (appById(conv?.sourceApp) ? conv.sourceApp : null)
    || (appById(conv?.appId) ? conv.appId : null)
    || (appById(fallbackAppId) ? fallbackAppId : null);
}

// ---------- process listing (mockable) ----------
export function parseWindowsProcesses(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  try {
    const j = JSON.parse(t);
    // CommandLine/ExecutablePath are matched in memory only (generic-host
    // apps like DSH are invisible by exe name alone); they are never
    // returned by matchRunningApps/discoverApps or stored anywhere.
    return (Array.isArray(j) ? j : [j]).map(p => ({
      pid: +p.Id || +p.pid || null, name: clean(p.ProcessName || p.name, 80),
      title: clean(p.MainWindowTitle || p.title, 120),
      args: String(p.CommandLine || p.args || '') + ' ' + String(p.ExecutablePath || '') })).filter(p => p.name);
  } catch { /* fall through to tasklist CSV */ }
  const out = [];
  for (const line of t.split(/\r?\n/)) {
    const cells = [...line.matchAll(/"((?:[^"]|"")*)"/g)].map(m => m[1].replace(/""/g, '"'));
    if (cells.length >= 2 && /^\d+$/.test(cells[1]))
      out.push({ pid: +cells[1], name: clean(cells[0].replace(/\.exe$/i, ''), 80),
        title: clean(cells.at(-1) === cells[0] ? '' : cells.at(-1), 120), args: '' });
  }
  return out;
}
export function parsePosixProcesses(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(\S+)\s*(.*)$/);
    if (m) out.push({ pid: +m[1], name: clean(path.basename(m[2]), 80), title: '', args: m[3] || '' });
  }
  return out;
}
const run = (execFileImpl, file, args) => new Promise(resolve => {
  try {
    execFileImpl(file, args, { timeout: 8000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout) => resolve(err ? '' : String(stdout || '')));
  } catch { resolve(''); }
});
export async function listProcesses({ platform = process.platform, execFileImpl = execFile, processList = null } = {}) {
  if (Array.isArray(processList)) return processList;
  if (platform === 'win32') {
    // Merge Get-Process (window titles) with Win32_Process (command line /
    // executable path) so generic-host apps (node/Electron/Edge --app,
    // e.g. a just-opened DSH window) are recognised within one poll.
    const merged = await run(execFileImpl, 'powershell.exe', ['-NoProfile', '-Command',
      '$m=@{}; Get-Process | ForEach-Object { $m[[int]$_.Id]=[pscustomobject]@{Id=$_.Id;ProcessName=$_.ProcessName;MainWindowTitle=$_.MainWindowTitle;CommandLine="";ExecutablePath=""} }; ' +
      'Get-CimInstance Win32_Process | ForEach-Object { $k=[int]$_.ProcessId; if($m.ContainsKey($k)){ $m[$k].CommandLine=$_.CommandLine; $m[$k].ExecutablePath=$_.ExecutablePath } }; ' +
      '$m.Values | ConvertTo-Json -Compress']);
    const parsedMerged = parseWindowsProcesses(merged);
    if (parsedMerged.length) return parsedMerged;
    const ps = await run(execFileImpl, 'powershell.exe', ['-NoProfile', '-Command',
      'Get-Process | Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress']);
    const parsed = parseWindowsProcesses(ps);
    if (parsed.length) return parsed;
    return parseWindowsProcesses(await run(execFileImpl, 'tasklist.exe', ['/v', '/fo', 'csv', '/nh']));
  }
  return parsePosixProcesses(await run(execFileImpl, 'ps', ['-eo', 'pid=,comm=,args=']));
}
export const GENERIC_HOST = /^(node|electron|msedge|chrome|chromium|brave|powershell|pwsh|cmd|windowsterminal|conhost|python\d*)$/i;
export function matchRunningApps(processes) {
  const found = new Map();
  for (const p of processes || []) {
    const nameArgs = `${p.name || ''} ${p.args || ''}`;
    const title = p.title || '';
    // A process whose own name is a known app (e.g. Orca showing a DSH
    // conversation in its title) must not spawn that other app by title.
    const ownApp = KNOWN_APPS.find(a => a.process.test(p.name || ''));
    for (const app of KNOWN_APPS) {
      const strong = app.process.test(nameArgs);
      const byTitle = !strong && title && app.process.test(title)
        && (!ownApp || ownApp.id === app.id);
      if (!strong && !byTitle) continue;
      const g = found.get(app.id) ?? { id: app.id, name: app.name, category: app.category,
        protocol: app.protocol, pids: [], windowTitle: '', inferred: false };
      if (p.pid && !g.pids.includes(p.pid)) g.pids.push(p.pid);
      // Prefer a title that names the app/conversation (DSH window title
      // is "<conversation> — DeepSeek Harness") over a generic host title.
      if (title && (!g.windowTitle || (app.process.test(title) && !app.process.test(g.windowTitle))))
        g.windowTitle = clean(title, 120);
      found.set(app.id, g);
    }
  }
  return [...found.values()];
}

// ---------- existing config reading (no secret values) ----------
const BASE_KEYS = ['baseUrl', 'baseURL', 'base_url', 'apiBase', 'api_base', 'api_base_url', 'endpoint', 'url',
  'apiUrl', 'api_url', 'apiEndpoint', 'api_endpoint', 'endpointUrl', 'endpoint_url',
  'serverUrl', 'server_url', 'openaiBaseUrl', 'openai_base_url', 'anthropicBaseUrl', 'anthropic_base_url'];
const isBaseKey = k => BASE_KEYS.includes(k) || /base_?url|api_?base/i.test(k);
const MODEL_KEYS = ['model', 'modelName', 'model_name', 'defaultModel', 'default_model',
  'modelId', 'model_id', 'defaultModelId', 'default_model_id', 'selectedModel', 'currentModel'];
const PROTO_KEYS = ['wire_api', 'wireApi', 'protocol', 'apiType', 'api_type', 'type', 'api', 'apiFormat', 'api_format'];
const PROVIDER_KEYS = ['provider', 'providerName', 'name', 'id'];
const SECRET_FILE = /secret|credential|token|auth|password|\.env/i;
// v0.8.9: backups / history copies exploded DSH to 2916 profiles on a
// real PC (every backup of cordis.patch.yml re-parsed, duplicates kept).
// Backup-ish dirs and files are never config sources.
const SKIP_DIR = /^(node_modules|cache|caches|logs?|sessions?|conversations?|history|tmp|temp|backups?|archive|archives|snapshots?|old|bak|\.git)$/i;
const BACKUP_FILE = /(\.bak|\.backup|\.old|\.orig|~)$|\.(bak|backup|old|orig)\.|(^|[._-])(bak|backup|backups|history|archive|snapshot|copy)([._-]|$)/i;
export const MAX_PROFILES_PER_APP = 50;
// v0.8.8: DSH keeps provider config in profiles/<app|acp>/cordis.patch.yml
// (and cordis.yml / settings.*) — "cordis" must pass the filename filter
// or every DSH profile is silently dropped (real-device: profiles 0).
const CONFIG_FILE = /(config|profile|provider|settings|model|cordis)/i;

function profileId(appId, file, fieldPath, baseUrl, occurrence = 0) {
  return crypto.createHash('sha256').update([appId, file, fieldPath.join('.'), baseUrl, occurrence].join('|'))
    .digest('hex').slice(0, 16);
}
function mkProfile(app, file, format, fieldPath, baseUrl, ctx = {}) {
  const occurrence = ctx.occurrence || 0;
  return { id: profileId(app.id, file, fieldPath, baseUrl, occurrence), appId: app.id,
    provider: clean(ctx.provider || '', 80) || null,
    model: clean(ctx.model || '', 120) || null,
    protocol: normalizeProtocol(ctx.protocol, baseUrl, app.protocol),
    baseUrl, configFile: file, format, field: fieldPath.join('.'), fieldPath, occurrence,
    ...(ctx.active ? { active: true } : {}) };
}
function jsonProfiles(app, file, data) {
  const out = [];
  const walk = (node, trail, inherited) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((v, i) => walk(v, [...trail, String(i)], inherited)); return; }
    const ctx = { ...inherited };
    for (const k of MODEL_KEYS) if (typeof node[k] === 'string' && node[k]) ctx.model = node[k];
    // DSH-style provider entries list models instead of naming one:
    // models: [{id|name: ...}] or models: ["..."] — first entry wins,
    // unless a defaultModel at this level already named the active one.
    if (!ctx.model && Array.isArray(node.models)) {
      const first = node.models.find(m => typeof m === 'string' && m
        || m && typeof m === 'object' && (m.id || m.name || m.model));
      if (first) ctx.model = typeof first === 'string' ? first : (first.id || first.name || first.model);
    }
    for (const k of PROTO_KEYS) if (typeof node[k] === 'string' && node[k]) ctx.protocol = node[k];
    for (const k of PROVIDER_KEYS) if (typeof node[k] === 'string' && node[k] && k !== 'id') { ctx.provider = node[k]; break; }
    if (!ctx.provider && trail.length && !/^\d+$/.test(trail.at(-1))) ctx.provider = trail.at(-1);
    for (const k of Object.keys(node)) {
      if (!isBaseKey(k)) continue;
      const v = node[k];
      if (typeof v === 'string' && isHttpUrl(v) && (k !== 'url' || ctx.model || ctx.provider))
        out.push(mkProfile(app, file, 'json', [...trail, k], v, ctx));
    }
    // Claude Code style: env.ANTHROPIC_BASE_URL / env.ANTHROPIC_MODEL
    if (node.env && typeof node.env === 'object') {
      const v = node.env.ANTHROPIC_BASE_URL;
      if (typeof v === 'string' && isHttpUrl(v))
        out.push(mkProfile(app, file, 'json', [...trail, 'env', 'ANTHROPIC_BASE_URL'], v,
          { ...ctx, model: node.env.ANTHROPIC_MODEL || ctx.model, protocol: 'anthropic' }));
    }
    for (const [k, v] of Object.entries(node)) {
      if (/key|secret|token|password|auth/i.test(k)) continue; // never descend into secret-bearing fields
      walk(v, [...trail, k], ctx);
    }
  };
  walk(data, [], {});
  return out;
}
const tomlValue = raw => {
  const s = String(raw || '').trim();
  const m = s.match(/^"([^"]*)"|^'([^']*)'/);
  return m ? (m[1] ?? m[2]) : s.split('#')[0].trim();
};
function tomlSections(text) {
  const sections = [{ name: '', values: {} }];
  for (const line of String(text).split(/\r?\n/)) {
    const sec = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (sec) { sections.push({ name: sec[1].trim(), values: {} }); continue; }
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/);
    if (kv) sections.at(-1).values[kv[1]] = tomlValue(kv[2]);
  }
  return sections;
}
function tomlProfiles(app, file, text) {
  const sections = tomlSections(text);
  const top = sections[0].values;
  const out = [];
  for (const sec of sections) {
    const base = BASE_KEYS.map(k => [k, sec.values[k]]).find(([, v]) => v && isHttpUrl(v));
    if (!base) continue;
    const provider = sec.name.split('.').at(-1) || top.model_provider || null;
    out.push(mkProfile(app, file, 'toml', [...(sec.name ? [sec.name] : []), base[0]], base[1], {
      provider, model: MODEL_KEYS.map(k => sec.values[k]).find(Boolean) || top.model || null,
      protocol: PROTO_KEYS.map(k => sec.values[k]).find(Boolean) || null,
      active: !!top.model_provider && provider === top.model_provider }));
  }
  return out;
}
// YAML profile extraction for real DSH shapes, e.g.
//   plugins:                       providers:
//     - id: llm                      omini:
//       config:                        baseURL: https://...
//         providers:                   models:
//           omini:                       - id: model-a
//             baseURL: https://...     agent-gateway:
//             models: [...]              baseURL: http://127.0.0.1:...
// The model may sit before OR after the base URL, inside a models list,
// or as a file-level defaultModel; the provider name is usually the
// parent key (omini:) or a sibling name/id. Secret-bearing lines
// (apiKey etc.) are never collected into a profile.
const GENERIC_TRAIL = /^(plugins?|config|providers?|llm|models?|settings|options)$/i;
function yamlProfiles(app, file, text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^(\s*)(-\s+)?([A-Za-z0-9_-]+)\s*:\s*(.*?)\s*$/);
    if (m) rows.push({ indent: m[1].length + (m[2] ? 2 : 0), list: !!m[2],
      key: m[3], value: tomlValue(m[4]) });
    else {
      const item = line.match(/^(\s*)-\s+(\S.*?)\s*$/);
      if (item) rows.push({ indent: item[1].length + 2, list: true, key: null, value: tomlValue(item[2]) });
    }
  }
  // File-level defaults (top-level defaultModel/model/protocol).
  const fileCtx = {};
  for (const r of rows) {
    if (!r.value) continue;
    // A default/selected model anywhere (e.g. config.defaultModel in a
    // cordis patch) is the file-level fallback; a plain model only
    // counts at the top level so one provider's model is not lent to all.
    if (/default|selected|current/i.test(r.key || '') && MODEL_KEYS.includes(r.key) && !fileCtx.model)
      fileCtx.model = r.value;
    if (/^(default|selected|current|active)provider$/i.test((r.key || '').replace(/[_-]/g, '')) && !fileCtx.provider)
      fileCtx.provider = r.value;
    if (r.indent > 2) continue;
    if (MODEL_KEYS.includes(r.key) && !fileCtx.model) fileCtx.model = r.value;
    if (PROTO_KEYS.includes(r.key) && !fileCtx.protocol) fileCtx.protocol = r.value;
  }
  const out = [];
  const occurrences = new Map();
  rows.forEach((row, i) => {
    if (!row.key || !isBaseKey(row.key) || !isHttpUrl(row.value)) return;
    const occurrence = occurrences.get(row.key) || 0;
    occurrences.set(row.key, occurrence + 1);
    // Parent trail: enclosing keys with no value, nearest last.
    const trail = [];
    for (let j = i - 1; j >= 0; j--) {
      const r = rows[j];
      if (r.indent < row.indent && r.key && !r.value
        && (!trail.length || r.indent < trail[0].indent)) trail.unshift(r);
      if (r.indent === 0) break;
    }
    // Sibling block: same-indent keys around this line, plus a models:
    // list under a same-indent key, plus the enclosing list-item header
    // ("- id: llm" above). Stop at dedent / next list item.
    const sibling = {};
    let listModel = null;
    const scan = (from, step) => {
      for (let j = from; j >= 0 && j < rows.length; j += step) {
        const r = rows[j];
        if (r.list && r.indent <= row.indent) {
          if (step < 0 && r.key && r.value && sibling[r.key] === undefined) sibling[r.key] = r.value;
          break;
        }
        if (r.indent < row.indent) break;
        if (r.indent === row.indent && r.key && r.value && sibling[r.key] === undefined)
          sibling[r.key] = r.value;
        if (r.key === 'models' && !r.value && !listModel) {
          for (let k = j + 1; k < rows.length; k++) {
            const it = rows[k];
            if (it.indent < r.indent || (it.indent === r.indent && !it.list)) break;
            if (it.list && it.value && (it.key === 'id' || it.key === 'name' || it.key === 'model' || !it.key)) {
              listModel = it.value; break;
            }
          }
        }
      }
    };
    scan(i - 1, -1); scan(i + 1, 1);
    const parentKey = [...trail].reverse().find(r => !GENERIC_TRAIL.test(r.key))?.key;
    const provider = PROVIDER_KEYS.map(k => sibling[k]).find(Boolean) || parentKey || null;
    const model = MODEL_KEYS.map(k => sibling[k]).find(Boolean) || listModel || fileCtx.model || null;
    out.push(mkProfile(app, file, 'yaml', [...trail.map(r => r.key), row.key], row.value, {
      occurrence, provider, model,
      active: !!(fileCtx.provider && provider === fileCtx.provider),
      protocol: PROTO_KEYS.map(k => sibling[k]).find(Boolean) || fileCtx.protocol || null }));
  });
  return out;
}
function collectConfigFiles(target, depth = 0, out = []) {
  if (out.length >= 60 || depth > 4) return out;
  let st; try { st = fs.statSync(target); } catch { return out; }
  if (st.isFile()) {
    if (st.size <= 2 * 1024 * 1024 && !SECRET_FILE.test(path.basename(target))
      && !BACKUP_FILE.test(path.basename(target))) out.push(target);
    return out;
  }
  if (!st.isDirectory()) return out;
  let names = []; try { names = fs.readdirSync(target); } catch { return out; }
  for (const name of names) {
    if (SKIP_DIR.test(name) || SECRET_FILE.test(name) || BACKUP_FILE.test(name)) continue;
    const full = path.join(target, name);
    let s; try { s = fs.statSync(full); } catch { continue; }
    if (s.isDirectory()) collectConfigFiles(full, depth + 1, out);
    else if (/\.(json|toml|ya?ml)$/i.test(name) && (depth === 0 || CONFIG_FILE.test(name))
      && s.size <= 2 * 1024 * 1024) out.push(full);
    if (out.length >= 60) break;
  }
  return out;
}
// v0.8.9: DSH main config only — profiles/{app,acp}/cordis.patch.yml,
// cordis.yml, settings.*, config.*, providers.* directly in those dirs.
// No recursion into backups/history/plugin data (that was the 2916
// profiles); .dsh is often a junction to .dsh-beta, so files are
// deduped by real path across roots.
const DSH_MAIN_CONFIG = /^(cordis(\.patch)?|settings|config|providers?|models?)\.(json|toml|ya?ml)$/i;
function collectDshConfigFiles(home) {
  const out = [], seenReal = new Set();
  for (const root of ['.dsh-beta', '.dsh']) {
    for (const profile of ['app', 'acp']) {
      const dir = path.join(home, root, 'profiles', profile);
      let names = []; try { names = fs.readdirSync(dir); } catch { continue; }
      for (const name of names.sort()) {
        if (!DSH_MAIN_CONFIG.test(name) || SECRET_FILE.test(name) || BACKUP_FILE.test(name)) continue;
        const full = path.join(dir, name);
        let st; try { st = fs.statSync(full); } catch { continue; }
        if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
        let real = full; try { real = fs.realpathSync(full); } catch { /* keep */ }
        if (seenReal.has(real)) continue;
        seenReal.add(real); out.push(full);
      }
    }
  }
  return out;
}
export function readAppProfiles(app, home) {
  const profiles = [], files = [];
  let latestMtimeMs = null;
  const targets = app.id === 'dsh' ? [null] : app.config(home);
  for (const target of targets) {
    const found = app.id === 'dsh' ? collectDshConfigFiles(home) : collectConfigFiles(target);
    for (const file of found) {
      let text; try { text = fs.readFileSync(file, 'utf8');
        latestMtimeMs = Math.max(latestMtimeMs || 0, fs.statSync(file).mtimeMs); } catch { continue; }
      files.push(file);
      try {
        if (/\.json$/i.test(file)) profiles.push(...jsonProfiles(app, file, JSON.parse(text)));
        else if (/\.toml$/i.test(file)) profiles.push(...tomlProfiles(app, file, text));
        else profiles.push(...yamlProfiles(app, file, text));
      } catch { /* unreadable/invalid config: skip, never guess */ }
    }
  }
  const seen = new Set();
  // v0.8.6: the first profile is what "connect this" uses, so rank the
  // real provider config first (has model/provider, provider/settings
  // file, baseUrl-style field) over stray url fields in other JSON.
  // v0.8.8: a cordis.patch.yml is the user's active override and the
  // app profile is the live DSH window, so both rank ahead of acp/other.
  const score = p => (p.active ? 8 : 0) + (p.model ? 4 : 0) + (p.provider ? 2 : 0)
    + (/provider|settings|config|cordis/i.test(path.basename(p.configFile)) ? 2 : 0)
    + (/cordis\.patch\.ya?ml$/i.test(p.configFile) ? 2 : 0)
    + (/profiles[/\\]app[/\\]/i.test(p.configFile) ? 1 : 0)
    + (/base_?url|api_?base|endpoint/i.test(p.field) ? 1 : 0)
    - (/\.url$|^url$/i.test(p.field) ? 2 : 0);
  profiles.sort((a, b) => score(b) - score(a));
  // v0.8.9: dedupe by provider + baseURL + model across files (the same
  // provider copied into app/acp/settings/backups is ONE profile; the
  // best-ranked copy — active, profiles/app, cordis.patch — wins), then
  // cap per app so discover responses stay bounded.
  const deduped = profiles.filter(p => {
    const k = [(p.provider || '').toLowerCase(), p.baseUrl.replace(/\/+$/, ''), p.model || ''].join('|');
    return seen.has(k) ? false : seen.add(k); }).slice(0, MAX_PROFILES_PER_APP);
  return { configFiles: files.slice(0, 60), latestMtimeMs, profiles: deduped };
}
// Existing conversation titles only (index metadata; bodies never read).
export function parseTimeMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && isFinite(v)) return v < 1e12 ? v * 1000 : v;
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) { const n = +s; return n < 1e12 ? n * 1000 : n; }
  const n = Date.parse(s);
  return isFinite(n) ? n : null;
}
const INDEX_FILE = /(session|conversation)[-_ ]?index\.jsonl$|^(sessions|conversations)\.json$/i;
function collectIndexFiles(app, home) {
  const files = new Set(app.index(home));
  const walk = (dir, depth) => {
    if (depth > 3 || files.size >= 40) return;
    let names = []; try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (SECRET_FILE.test(name) || BACKUP_FILE.test(name)) continue;
      const full = path.join(dir, name);
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (st.isDirectory()) { if (!SKIP_DIR.test(name)) walk(full, depth + 1); }
      else if (INDEX_FILE.test(name) && st.size <= 4 * 1024 * 1024) files.add(full);
    }
  };
  // DSH keeps data under .dsh-beta (profiles/app, profiles/acp, ...):
  // scan the known config dirs so its index is found wherever it sits.
  for (const target of app.config(home)) {
    try { if (fs.statSync(target).isDirectory()) walk(target, 0); } catch { /* absent */ }
  }
  return [...files];
}
function indexEntries(text) {
  const t = String(text || '').trim();
  if (t.startsWith('[')) { try { const j = JSON.parse(t); return Array.isArray(j) ? j : []; } catch { return []; } }
  const out = [];
  for (const line of t.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip malformed index lines */ }
  }
  return out;
}
export function readConversationTitles(app, home, limit = 50) {
  const out = [];
  let latestIndexMtimeMs = null;
  for (const file of collectIndexFiles(app, home)) {
    let text, mtimeMs = null;
    try { text = fs.readFileSync(file, 'utf8'); mtimeMs = fs.statSync(file).mtimeMs; } catch { continue; }
    latestIndexMtimeMs = Math.max(latestIndexMtimeMs || 0, mtimeMs || 0);
    for (const j of indexEntries(text)) {
      if (!j || typeof j !== 'object') continue;
      const title = clean(j.thread_name || j.title || j.name || '', 120);
      if (!title) continue;
      const updatedAt = j.updated_at || j.updatedAt || j.last_at || j.lastAt
        || j.last_message_at || j.lastMessageAt || j.last_active_at || j.lastActiveAt
        || j.modified_at || j.modifiedAt || j.timestamp || j.time
        || j.created_at || j.createdAt || null;
      out.push({ id: clean(j.id || j.thread_id || j.session_id || title, 80), title, sourceApp: app.id,
        updatedAt, updatedMs: parseTimeMs(updatedAt), indexMtimeMs: mtimeMs,
        status: clean(j.status || j.state || (j.running ? 'running' : '') || (j.active ? 'active' : ''), 40) || null });
    }
  }
  const seen = new Set();
  const deduped = out.filter(c => { const k = c.id + '|' + c.title; return seen.has(k) ? false : seen.add(k); });
  deduped.sort((a, b) => (b.updatedMs || 0) - (a.updatedMs || 0));
  const result = deduped.slice(0, limit);
  result.latestIndexMtimeMs = latestIndexMtimeMs;
  return result;
}
// Which conversation is running right now? Signals, strongest first:
// explicit status in the index, the app window title naming the
// conversation, or an index update in the last few minutes. Older ones
// are "recent" (<=30 min) or idle. Titles/metadata only, never bodies.
export const RUNNING_RECENT_MS = 5 * 60000;
export const RECENT_MS = 30 * 60000;
export function classifyConversationActivity(conv, { now = Date.now(), windowTitle = '', appRunning = true } = {}) {
  const updatedMs = conv.updatedMs ?? parseTimeMs(conv.updatedAt);
  const ageMs = updatedMs == null ? null : Math.max(0, now - updatedMs);
  const status = String(conv.status || '').toLowerCase();
  let state = 'idle', reason = 'idle';
  if (!appRunning) { state = 'idle'; reason = 'app-not-running'; }
  else if (/running|active|working|streaming|generating|thinking|busy|pending|in[_ \-]?progress/.test(status)) { state = 'running'; reason = 'status'; }
  else if (conv.title && windowTitle && windowTitle.toLowerCase().includes(conv.title.toLowerCase())) { state = 'running'; reason = 'window-title'; }
  else if (ageMs != null && ageMs <= RUNNING_RECENT_MS) { state = 'running'; reason = 'updated-just-now'; }
  else if (ageMs != null && ageMs <= RECENT_MS) { state = 'recent'; reason = 'updated-recently'; }
  return { ...conv, updatedMs, ageMs, state, running: state === 'running', reason };
}
// Every conversation of every running app, running ones first, so the
// panel can show all of them at once and auto-follow the active one.
export function activeConversationsFromApps(apps, { now = Date.now() } = {}) {
  const out = [];
  for (const app of apps || []) {
    for (const conv of app.conversations || []) {
      const c = classifyConversationActivity(conv,
        { now, windowTitle: app.windowTitle || '', appRunning: app.running !== false });
      const effId = conversationAppId(c, app.id);
      const effApp = appById(effId);
      out.push({ appId: effId, appName: effApp?.name || app.name, conversationId: c.id, title: c.title,
        updatedAt: c.updatedAt, updatedMs: c.updatedMs, ageMs: c.ageMs,
        state: c.state, running: c.running, reason: c.reason, source: 'index',
        sourceApp: c.sourceApp || app.id,
        classifiedBy: titlePrefixAppId(c.title) ? 'title-prefix' : 'index-source' });
    }
  }
  const rank = { running: 0, recent: 1, idle: 2 };
  // Strong running signals (explicit status, the app window naming the
  // conversation) outrank a merely fresh index timestamp: another app
  // whose index was just synced must not steal auto-select from the
  // conversation actually open/running (real-device: DSH vs Codex).
  const signal = c => (c.ageMs != null && c.ageMs > RECENT_MS) ? 2
    : c.reason === 'status' ? 0 : c.reason === 'window-title' ? 1 : 2;
  out.sort((a, b) => rank[a.state] - rank[b.state] || signal(a) - signal(b)
    || (b.updatedMs || 0) - (a.updatedMs || 0));
  return out;
}

// ---------- plan / apply / restore ----------
export function buildConnectPlan({ app, profile, gatewayPort, conversation = null }) {
  if (!app || !profile) return { ok: false, error: 'app and profile required' };
  if (!isHttpUrl(profile.baseUrl)) return { ok: false, error: 'existing base_url is not an http(s) URL' };
  if (isGatewayUrl(profile.baseUrl, gatewayPort))
    return { ok: false, alreadyConnected: true,
      error: 'already pointing at this gateway; its original provider can no longer be read from the app config' };
  const model = profile.model || null;
  return { ok: !!model, ...(model ? {} : { error: 'no model name found in this app config profile; pick another provider profile above or use the manual path and fill in the model name' }),
    kind: 'auto', appId: app.id, appName: app.name, profileId: profile.id,
    provider: profile.provider, model, protocol: profile.protocol,
    conversation: conversation ? { id: clean(conversation.id, 80), title: clean(conversation.title, 120) } : null,
    change: { file: profile.configFile, format: profile.format, field: profile.field,
      fieldPath: profile.fieldPath, occurrence: profile.occurrence || 0,
      from: profile.baseUrl, to: gatewayBaseUrl(gatewayPort, profile.protocol) },
    upstream: { name: model, upstreamModel: model, protocol: profile.protocol, baseUrl: profile.baseUrl,
      provider: profile.provider, sourceApp: app.id },
    restore: { file: profile.configFile, field: profile.field, value: profile.baseUrl },
    notes: [
      'third-party provider kept: gateway upstream = the app\u2019s current provider; keep using the original model',
      'the app\u2019s own key stays in the app and is passed through (chat/responses/anthropic); no key is read or copied',
      'the running app may need a restart or provider reload before the new baseURL takes effect',
      ...(profile.protocol === 'gemini' || profile.protocol === 'ollama'
        ? ['gemini/ollama entrances do not pass client keys through; configure a gateway credential reference for the upstream if it needs a key'] : []),
      ...(!model ? ['no model found in the app config; fill the model name before applying'] : []),
    ] };
}
export function buildManualPlan({ appId = 'other', appName = '', baseUrl, model, protocol = 'chat', gatewayPort }) {
  if (!isHttpUrl(baseUrl)) return { ok: false, error: 'existing provider base URL must be http(s)' };
  if (isGatewayUrl(baseUrl, gatewayPort)) return { ok: false, alreadyConnected: true, error: 'that URL is this gateway itself' };
  if (!clean(model)) return { ok: false, error: 'model name required' };
  const proto = normalizeProtocol(protocol, baseUrl);
  return { ok: true, kind: 'manual', appId, appName: clean(appName, 80) || appId, profileId: null,
    provider: null, model: clean(model, 120), protocol: proto, conversation: null,
    change: { file: null, format: null, field: 'baseURL (edit in the app yourself)',
      fieldPath: [], from: baseUrl, to: gatewayBaseUrl(gatewayPort, proto) },
    upstream: { name: clean(model, 120), upstreamModel: clean(model, 120), protocol: proto,
      baseUrl, provider: null, sourceApp: appId },
    restore: { file: null, field: 'baseURL', value: baseUrl },
    notes: ['manual path: gateway upstream is set for you; change the app baseURL to the gateway address yourself',
      'to restore, put the original base URL back in the app'] };
}
const sameUrl = (a, b) => typeof a === 'string' && typeof b === 'string'
  && a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
function setJsonValue(file, fieldPath, expected, next) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  let node = data;
  for (const k of fieldPath.slice(0, -1)) node = node?.[k];
  const last = fieldPath.at(-1);
  if (node && sameUrl(node[last], next)) return { ok: true, already: true };
  if (!node || !sameUrl(node[last], expected)) return { ok: false,
    error: `config field ${fieldPath.join('.')} in ${file} is now ${JSON.stringify(node?.[last] ?? null)}, not the previewed ${JSON.stringify(expected)}; re-run detection and preview again` };
  node[last] = next;
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return { ok: true };
}
function setLineValue(file, format, fieldPath, expected, next, occurrence = 0) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const key = fieldPath.at(-1);
  const section = format === 'toml' && fieldPath.length > 1 ? fieldPath.slice(0, -1).join('.') : null;
  let inSection = !section;
  let seen = 0; // nth same-key line in the file (several providers, one cordis patch)
  for (let i = 0; i < lines.length; i++) {
    if (format === 'toml') {
      const sec = lines[i].match(/^\s*\[([^\]]+)\]\s*$/);
      if (sec) { inSection = sec[1].trim() === section; continue; }
    }
    if (!inSection) continue;
    const m = format === 'toml'
      ? lines[i].match(new RegExp(`^(\\s*${key}\\s*=\\s*)("[^"]*"|'[^']*'|\\S+)(.*)$`))
      : lines[i].match(new RegExp(`^(\\s*(?:-\\s*)?${key}\\s*:\\s*)("[^"]*"|'[^']*'|\\S+)(.*)$`));
    if (!m) continue;
    if (format !== 'toml' && isHttpUrl(tomlValue(m[2])) && seen++ !== occurrence) continue;
    if (format !== 'toml' && !isHttpUrl(tomlValue(m[2]))) continue;
    if (sameUrl(tomlValue(m[2]), next)) return { ok: true, already: true };
    if (!sameUrl(tomlValue(m[2]), expected)) continue;
    const quoted = m[2].startsWith("'") ? `'${next}'`
      : m[2].startsWith('"') ? `"${next}"` : next; // keep original quoting (restore = byte-identical)
    lines[i] = m[1] + quoted + (m[3] || '');
    fs.writeFileSync(file, lines.join('\n'));
    return { ok: true };
  }
  return { ok: false, error: `config field ${fieldPath.join('.')} in ${file} no longer matches the previewed value ${JSON.stringify(expected)}; re-run detection and preview again` };
}
export function writeConfigField(change, next) {
  if (!change?.file) return { ok: false, error: 'no config file in this plan (manual path)' };
  try {
    return change.format === 'json'
      ? setJsonValue(change.file, change.fieldPath, change.from, next)
      : setLineValue(change.file, change.format, change.fieldPath, change.from, next, change.occurrence || 0);
  } catch (e) { return { ok: false, error: clean(e.message, 200) }; }
}
// Point the gateway upstream at the preserved third-party provider. Later
// provider switches happen here in the panel; the app is not touched again.
export function upsertUpstreamModel(cfg, upstream) {
  if (!upstream?.name || !isHttpUrl(upstream.baseUrl)) return { ok: false, error: 'upstream model and base URL required' };
  cfg.models ??= [];
  // Keyed by name + protocol: DSH (chat) and Codex (responses) commonly
  // connect the same model name; the second connect must not overwrite
  // the first app's upstream protocol and force it through conversion.
  const protocol = upstream.protocol || 'chat';
  let m = cfg.models.find(x => x.name === upstream.name && (x.protocol || 'chat') === protocol);
  const added = !m;
  const previous = m ? { ...m } : null; // snapshot so restore can undo exactly
  if (!m) { m = { name: upstream.name }; cfg.models.push(m); }
  m.upstreamModel = upstream.upstreamModel || upstream.name;
  m.protocol = upstream.protocol || 'chat';
  m.baseUrl = upstream.baseUrl;
  m.enabled = true;
  if (upstream.provider) m.provider = upstream.provider;
  if (upstream.sourceApp) m.sourceApp = upstream.sourceApp;
  return { ok: true, added, previous,
    model: { name: m.name, upstreamModel: m.upstreamModel, protocol: m.protocol, baseUrl: m.baseUrl } };
}
export function applyConnectPlan(cfg, plan) {
  if (!plan?.ok) return { ok: false, error: plan?.error || 'invalid plan' };
  if (!plan.upstream?.name) return { ok: false, error: 'model name unknown; use the manual path and fill it in' };
  if (plan.kind === 'auto') {
    const w = writeConfigField(plan.change, plan.change.to);
    if (!w.ok) return w;
  }
  const up = upsertUpstreamModel(cfg, plan.upstream);
  if (!up.ok) { // roll the app config back if the gateway side failed
    if (plan.kind === 'auto') writeConfigField({ ...plan.change, from: plan.change.to }, plan.change.from);
    return up;
  }
  cfg.connections ??= [];
  const record = { id: crypto.randomBytes(8).toString('hex'), at: Date.now(), kind: plan.kind,
    appId: plan.appId, appName: plan.appName, provider: plan.provider, model: plan.model,
    protocol: plan.protocol, conversation: plan.conversation,
    file: plan.change.file, format: plan.change.format, field: plan.change.field,
    fieldPath: plan.change.fieldPath, occurrence: plan.change.occurrence || 0,
    originalBaseUrl: plan.change.from, gatewayBaseUrl: plan.change.to,
    upstreamAdded: up.added === true, upstreamPrevious: up.previous || null };
  cfg.connections = cfg.connections.filter(c => !(c.appId === record.appId && c.file === record.file
    && c.field === record.field && (c.occurrence || 0) === record.occurrence));
  cfg.connections.push(record);
  return { ok: true, connection: record, upstream: up.model };
}
export function restoreConnection(cfg, connectionId) {
  const record = (cfg.connections || []).find(c => c.id === connectionId);
  if (!record) return { ok: false, error: 'connection record not found' };
  if (record.kind === 'auto' && record.file) {
    const w = writeConfigField({ file: record.file, format: record.format, fieldPath: record.fieldPath,
      occurrence: record.occurrence || 0, from: record.gatewayBaseUrl }, record.originalBaseUrl);
    if (!w.ok) return w;
  }
  cfg.connections = cfg.connections.filter(c => c.id !== connectionId);
  // Undo the gateway-side upstream change too, unless another live
  // connection still routes through the same model + protocol.
  const stillUsed = cfg.connections.some(c => c.model === record.model
    && (c.protocol || 'chat') === (record.protocol || 'chat'));
  let upstreamRemoved = false;
  if (!stillUsed && Array.isArray(cfg.models)) {
    const idx = cfg.models.findIndex(x => x.name === record.model
      && (x.protocol || 'chat') === (record.protocol || 'chat'));
    if (idx >= 0 && record.upstreamAdded) { cfg.models.splice(idx, 1); upstreamRemoved = true; }
    else if (idx >= 0 && record.upstreamPrevious) cfg.models[idx] = { ...record.upstreamPrevious };
  }
  return { ok: true, restored: { appId: record.appId, file: record.file, field: record.field,
    value: record.originalBaseUrl, manual: record.kind !== 'auto', upstreamRemoved } };
}

// Classify a live gateway conversation to a known app so the panel never
// shows a bare "unknown" pile: agent/client hints first, then a unique
// profile-model match among detected apps, else a clearly-labelled
// gateway-live group.
export function classifyLiveApp(conv, apps = []) {
  // Existing source wins: title prefix, then index/app source. Model
  // matching below is only for sourceless live gateway requests and must
  // never steal a conversation that already belongs to a software.
  const sourced = conversationAppId(conv);
  if (sourced) return { appId: sourced, appName: appById(sourced).name,
    via: titlePrefixAppId(conv?.title) ? 'title-prefix' : 'source' };
  const hint = `${conv?.agent || ''} ${conv?.client || ''} ${conv?.software || ''}`;
  const byHint = KNOWN_APPS.find(a => a.id === String(conv?.agent || '').toLowerCase()
    || (hint.trim() && a.process.test(hint)));
  if (byHint) return { appId: byHint.id, appName: byHint.name, via: 'hint' };
  if (conv?.model) {
    const matches = (apps || []).filter(a => (a.profiles || []).some(pr => pr.model === conv.model));
    if (matches.length === 1) return { appId: matches[0].id, appName: matches[0].name, via: 'model' };
  }
  return { appId: null, appName: 'gateway-live', via: 'unclassified' };
}

// ---------- top-level discovery ----------
export async function discoverApps({ home, platform = process.platform, execFileImpl, processList = null, now = Date.now() } = {}) {
  const h = home || process.env.HOME || process.env.USERPROFILE || '';
  const processes = await listProcesses({ platform, execFileImpl, processList });
  const running = matchRunningApps(processes);
  const enrich = entry => {
    const app = appById(entry.id);
    const { profiles, configFiles, latestMtimeMs } = readAppProfiles(app, h);
    const conversations = readConversationTitles(app, h);
    // Conversation activity first; index/config mtimes only as fallback
    // (a config file touched by sync/settings must not look like use).
    const latestActivityMs = Math.max(0, ...conversations.map(c => c.updatedMs || 0))
      || conversations.latestIndexMtimeMs || latestMtimeMs || null;
    return { ...entry, running: !!entry.pids, profiles,
      conversations: [...conversations], configFiles, latestActivityMs,
      latestIndexMtimeMs: conversations.latestIndexMtimeMs || null };
  };
  const runningApps = running.map(enrich);
  for (const app of runningApps)
    app.conversations = app.conversations.map(c => classifyConversationActivity(c,
      { now, windowTitle: app.windowTitle || '', appRunning: true }));
  const runningIds = new Set(runningApps.map(a => a.id));
  let installedApps = KNOWN_APPS.filter(a => !runningIds.has(a.id))
    .map(app => enrich({ id: app.id, name: app.name, category: app.category, protocol: app.protocol, pids: [], windowTitle: '' }))
    .filter(a => a.configFiles.length || a.profiles.length || a.conversations.length);
  // Just-opened generic-host apps (DSH in an Edge --app / Electron window
  // whose title the OS did not enumerate) leave fresh traces: a
  // conversation/index updated in the last 5 minutes, or fresh config
  // activity while a generic host process is alive. Promote those to
  // running (marked inferred) so they appear within one 5s poll.
  const genericHost = (processes || []).some(p => GENERIC_HOST.test(p.name || ''));
  const hostTitle = (processes || []).find(p => GENERIC_HOST.test(p.name || '') && p.title)?.title || '';
  installedApps = installedApps.filter(app => {
    const freshConv = app.conversations.some(c => c.updatedMs && now - c.updatedMs <= RUNNING_RECENT_MS);
    const freshActivity = app.latestIndexMtimeMs && now - app.latestIndexMtimeMs <= RUNNING_RECENT_MS;
    if (!freshConv && !(freshActivity && genericHost)) return true;
    app.running = true; app.inferred = true;
    if (!app.windowTitle && hostTitle && appById(app.id).process.test(hostTitle)) app.windowTitle = clean(hostTitle, 120);
    app.conversations = app.conversations.map(c => classifyConversationActivity(c,
      { now, windowTitle: app.windowTitle || '', appRunning: true }));
    runningApps.push(app);
    return false;
  });
  // v0.8.5 re-home mis-filed conversations: e.g. "DSH · ..." threads
  // sitting in the Codex index belong to DSH, not Codex. Move them to
  // their real software entry (creating/promoting it when the software
  // itself was not process-detected) so grouping, auto-select and the
  // provider profile all follow the conversation's own software.
  {
    const byId = new Map([...runningApps, ...installedApps].map(a => [a.id, a]));
    const ensureApp = id => {
      let entry = byId.get(id);
      if (!entry) {
        const app = appById(id);
        entry = enrich({ id: app.id, name: app.name, category: app.category,
          protocol: app.protocol, pids: [], windowTitle: '' });
        entry.conversations = [];
        byId.set(id, entry); installedApps.push(entry);
      }
      return entry;
    };
    for (const entry of [...runningApps, ...installedApps]) {
      const stay = [];
      for (const conv of entry.conversations || []) {
        const effId = conversationAppId(conv, entry.id);
        if (effId === entry.id) { stay.push(conv); continue; }
        const target = ensureApp(effId);
        if (!target.conversations.some(c => c.id === conv.id && c.title === conv.title))
          target.conversations.push(conv);
      }
      entry.conversations = stay;
    }
    // A re-homed running/recent conversation means its software is in
    // use even if no process matched: promote it to running (inferred)
    // and re-classify activity against its own window title.
    for (let i = installedApps.length - 1; i >= 0; i--) {
      const entry = installedApps[i];
      const classified = entry.conversations.map(c => classifyConversationActivity(c,
        { now, windowTitle: entry.windowTitle || '', appRunning: true }));
      if (!classified.some(c => c.state === 'running' || c.state === 'recent')) continue;
      entry.conversations = classified;
      entry.running = true; entry.inferred = true;
      installedApps.splice(i, 1); runningApps.push(entry);
    }
    for (const entry of runningApps)
      entry.conversations = entry.conversations.map(c => classifyConversationActivity(c,
        { now, windowTitle: entry.windowTitle || '', appRunning: true }));
  }
  const activeConversations = activeConversationsFromApps(runningApps, { now });
  const runningConversations = activeConversations.filter(c => c.running);
  const autoConv = runningConversations[0] || activeConversations.find(c => c.state === 'recent') || null;
  // No running/recent conversation: follow the most recently active
  // running software, not whichever one happens to have a readable
  // profile (that stole auto-select from DSH to Codex on the real PC).
  const byActivity = apps => [...apps].sort((a, b) =>
    (b.latestActivityMs || 0) - (a.latestActivityMs || 0)
    || (b.profiles.length ? 1 : 0) - (a.profiles.length ? 1 : 0))[0] || null;
  const autoSelect = (autoConv && runningApps.find(a => a.id === autoConv.appId))
    || byActivity(runningApps) || byActivity(installedApps);
  return { running: runningApps, installed: installedApps, scannedAt: now,
    activeConversations: activeConversations.slice(0, 100), runningConversations,
    autoSelectConversation: autoConv
      ? { appId: autoConv.appId, conversationId: autoConv.conversationId, title: autoConv.title, state: autoConv.state } : null,
    autoSelectId: autoSelect?.id || null,
    reason: runningApps.length ? null
      : 'no known model software process was detected (it may be closed, running under a generic host process, or not in the known list); pick the software manually and fill in its current provider base URL and model',
    knownApps: KNOWN_APPS.map(a => ({ id: a.id, name: a.name, category: a.category, protocol: a.protocol })) };
}
export function findProfile(discovery, appId, profileId) {
  const app = [...(discovery?.running || []), ...(discovery?.installed || [])].find(a => a.id === appId);
  if (!app) return { app: null, profile: null };
  const profile = profileId ? app.profiles.find(p => p.id === profileId) : app.profiles[0];
  return { app: appById(appId), profile: profile || null, entry: app };
}
