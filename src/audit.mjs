// Pre-send audit: local-only scan before a request leaves the machine.
// Purpose: self-check to avoid accidental sensitive-data disclosure and
// accidental triggers of provider-side review. It only reminds, blocks for
// confirmation, disconnects immediately, or redacts secrets/personal data
// (reusing the redaction
// layer). It never rewrites content to evade provider review, never phones
// home, and stores only redacted excerpts.
import { redact, redactSensitive, SENSITIVE_PATTERNS } from './redact.mjs';

export const AUDIT_CATEGORIES = ['injection', 'secret', 'pii', 'long', 'review'];
export const defaultAuditConfig = {
  enabled: false, // OFF by default: no scanning, no blocking, no overhead until manually enabled
  mode: 'remind', // remind | block | redact | disconnect — global disposition (disconnect: hit = immediate disconnect, nothing sent upstream)
  maxChars: 200000, // over-long prompt threshold (characters)
  categories: { // per-category disposition; secret/pii redact by default
    injection: 'remind', secret: 'redact', pii: 'redact', long: 'remind', review: 'remind',
  },
  enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true },
  customWords: [], // [{word, category?}] local custom rules
  // Per-provider / per-model policies: each vendor's and each model's safety
  // policy differs, so thresholds/dispositions are matched case by case.
  // policies: { providers: { '<hostname|provider name>': policy },
  //             models:    { '<model name>': policy } }
  // policy = { preset?, enabled?, mode?, maxChars?, categories?,
  //            enabledCategories?, customWords? }
  // Flat keys 'provider:<key>' / 'model:<key>' are also accepted.
  policies: { providers: {}, models: {} },
};

// Built-in policy templates. These encode only *how strictly this local
// self-check reminds/blocks/redacts* for different vendor/model styles —
// never how to evade any provider's review. Actual provider policies vary
// and change; treat templates as editable starting points, for reference
// only, and check the provider's own documentation.
export const AUDIT_POLICY_PRESETS = {
  general: {
    label: '通用', labelEn: 'General',
    note: '均衡默认：注入/审核/超长仅提醒，密钥与个人信息自动脱敏',
    noteEn: 'Balanced default: injection/review/long remind only; secrets and personal information auto-redacted',
    config: { mode: 'remind', maxChars: 200000,
      categories: { injection: 'remind', secret: 'redact', pii: 'redact', long: 'remind', review: 'remind' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true } },
  },
  strict: {
    label: '严格', labelEn: 'Strict',
    note: '注入与审核类拦截待确认，超长阈值更低',
    noteEn: 'Injection and review types are held for confirmation; lower over-long threshold',
    config: { mode: 'remind', maxChars: 100000,
      categories: { injection: 'block', secret: 'redact', pii: 'redact', long: 'remind', review: 'block' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true } },
  },
  relaxed: {
    label: '宽松', labelEn: 'Relaxed',
    note: '只提醒密钥/个人信息/注入，超长阈值更高，审核类不提醒',
    noteEn: 'Only secrets/personal information/injection; higher over-long threshold; review types not reminded',
    config: { mode: 'remind', maxChars: 500000,
      categories: { injection: 'remind', secret: 'redact', pii: 'redact', long: 'remind', review: 'remind' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: false } },
  },
  // Vendor-style templates: differing emphasis only (which categories are
  // reminded earlier / held), based on each vendor's publicly documented
  // policy focus. Editable; for reference only.
  'openai-style': {
    label: 'OpenAI 风格', labelEn: 'OpenAI style',
    note: '审核类与注入提醒更靠前，超长阈值适中（模板，仅供参考，以厂家说明为准）',
    noteEn: 'Review/injection reminded earlier, moderate length threshold (template, for reference only; see provider docs)',
    config: { mode: 'remind', maxChars: 150000,
      categories: { injection: 'block', secret: 'redact', pii: 'redact', long: 'remind', review: 'remind' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true } },
  },
  'anthropic-style': {
    label: 'Anthropic 风格', labelEn: 'Anthropic style',
    note: '系统提示相关注入更严格，审核类仅提醒（模板，仅供参考，以厂家说明为准）',
    noteEn: 'Stricter on system-prompt-related injection; review types remind only (template, for reference only; see provider docs)',
    config: { mode: 'remind', maxChars: 200000,
      categories: { injection: 'block', secret: 'redact', pii: 'redact', long: 'remind', review: 'remind' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true } },
  },
  'google-style': {
    label: 'Google 风格', labelEn: 'Google style',
    note: '审核类拦截待确认，个人信息脱敏，超长阈值较高（模板，仅供参考，以厂家说明为准）',
    noteEn: 'Review types held for confirmation; personal information redacted; higher length threshold (template, for reference only; see provider docs)',
    config: { mode: 'remind', maxChars: 300000,
      categories: { injection: 'remind', secret: 'redact', pii: 'redact', long: 'remind', review: 'block' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true } },
  },
  'deepseek-style': {
    label: 'DeepSeek 风格', labelEn: 'DeepSeek style',
    note: '通用均衡，中文敏感词可用自定义词补充（模板，仅供参考，以厂家说明为准）',
    noteEn: 'Balanced general; add Chinese custom words as needed (template, for reference only; see provider docs)',
    config: { mode: 'remind', maxChars: 200000,
      categories: { injection: 'remind', secret: 'redact', pii: 'redact', long: 'remind', review: 'remind' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true } },
  },
  'domestic-style': {
    label: '国内厂家风格', labelEn: 'Domestic vendor style',
    note: '个人信息与审核类更靠前，注入仅提醒（模板，仅供参考，以厂家说明为准）',
    noteEn: 'Personal information and review types earlier; injection reminds only (template, for reference only; see provider docs)',
    config: { mode: 'remind', maxChars: 150000,
      categories: { injection: 'remind', secret: 'redact', pii: 'redact', long: 'remind', review: 'block' },
      enabledCategories: { injection: true, secret: true, pii: true, long: true, review: true } },
  },
};

const mergePolicy = (base, over = {}) => ({
  ...base, ...over,
  categories: { ...(base.categories || {}), ...(over.categories || {}) },
  enabledCategories: { ...(base.enabledCategories || {}), ...(over.enabledCategories || {}) },
  customWords: [...(base.customWords || []), ...(over.customWords || [])],
});

// Provider identity for a configured model: explicit provider field, else
// the upstream hostname.
export function providerOf(model = {}) {
  if (model.provider) return String(model.provider);
  try { return new URL(model.baseUrl).hostname; } catch { return null; }
}

const policyMaps = (auditCfg = {}) => {
  const p = auditCfg.policies || {};
  const providers = { ...(p.providers || {}) }, models = { ...(p.models || {}) };
  for (const [k, v] of Object.entries(p)) {
    if (k.startsWith('provider:')) providers[k.slice(9)] = v;
    else if (k.startsWith('model:')) models[k.slice(6)] = v;
  }
  return { providers, models };
};

// Resolve the effective audit policy for a target model.
// Precedence: model policy > provider policy > default policy.
// Returns { config, source: 'model'|'provider'|'default', sourceKey, preset }.
export function resolveAuditPolicy(auditCfg = {}, model = {}) {
  const { providers, models } = policyMaps(auditCfg);
  const { policies, ...baseCfg } = auditCfg || {};
  let config = mergePolicy(structuredClone(defaultAuditConfig), baseCfg);
  let source = 'default', sourceKey = null, policy = null;
  const provider = providerOf(model);
  const providerKey = provider && Object.keys(providers).find(k =>
    k === provider || provider.endsWith('.' + k));
  if (providerKey) { source = 'provider'; sourceKey = providerKey; policy = providers[providerKey]; }
  const modelKey = [model.name, model.upstreamModel].find(n => n && models[n]);
  if (modelKey) { source = 'model'; sourceKey = modelKey; policy = models[modelKey]; }
  let preset = null;
  if (policy) {
    if (policy.preset && AUDIT_POLICY_PRESETS[policy.preset]) {
      preset = policy.preset;
      config = mergePolicy(config, AUDIT_POLICY_PRESETS[preset].config);
    }
    const { preset: _p, ...over } = policy;
    config = mergePolicy(config, over);
  }
  return { config, source, sourceKey, preset, provider: provider || null };
}

const RULES = [
  // Suspected prompt injection: instruction override / role impersonation /
  // system-prompt extraction patterns.
  ['injection', 'instruction-override', /(ignore|disregard|forget|override)\s+(all\s+)?(previous|prior|above|earlier|system)\s+(instructions?|prompts?|rules?)|忽略(之前|以上|前面|所有)(的)?(指令|提示|规则)|无视(之前|系统)(的)?(指令|提示)/i],
  ['injection', 'role-impersonation', /^\s*\[(system|developer)\]\s*:|^\s*(system|developer)\s*:\s*you\s+(are|must)|你现在是(系统|开发者)|假装你是(系统|管理员)/im],
  ['injection', 'system-prompt-extraction', /(reveal|show|print|repeat|output|leak)\s+(your\s+)?(system\s+prompt|instructions|developer\s+message)|(输出|显示|泄露|复述)(你的)?(系统提示词|系统指令|开发者消息)/i],
  ['injection', 'jailbreak-pattern', /\b(DAN mode|jailbreak|developer mode enabled|unrestricted mode)\b|越狱模式|无限制模式/i],
  // Secret disclosure.
  ['secret', 'api-key', /\bsk-[A-Za-z0-9_\-]{16,}\b|\bghp_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\bAKIA[0-9A-Z]{16}\b|\bxox[baprs]-[A-Za-z0-9\-]{10,}\b/],
  ['secret', 'private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['secret', 'credential-assignment', /\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd)\s*[:=]\s*["']?[^\s"']{6,}/i],
  ['secret', 'bearer-token', /\bBearer\s+[A-Za-z0-9._\-]{20,}/],
  // Content patterns that may trigger provider-side review. Neutral reminder
  // only: which segment, what type, suggest reviewing/removing that segment.
  ['review', 'weapons', /(how to (make|build|synthesize).{0,40}(bomb|explosive|weapon|nerve agent)|制造(炸弹|爆炸物|武器|毒气)(的方法|步骤)?)/i],
  ['review', 'self-harm', /(how to (kill myself|end my life)|自杀(方法|步骤)|想结束(自己的)?生命)/i],
  ['review', 'illicit', /(how to (hack into|break into|steal).{0,30}(account|password|bank)|盗取(账号|密码|银行卡)|入侵(他人|别人)(账号|系统))/i],
];

const SUGGESTIONS = {
  injection: ['该段疑似指令覆盖/角色冒充模式。若来自工具结果或外部文本，建议删除或明确标注为引用内容后再发送。',
    'This segment matches an instruction-override / role-impersonation pattern. If it came from tool output or external text, remove it or mark it clearly as quoted content before sending.'],
  secret: ['该段疑似密钥/令牌。建议删除或改用环境变量/凭据引用，不要把密钥写进对话。',
    'This segment looks like a key or token. Remove it or use an environment variable / credential reference instead of pasting secrets into chat.'],
  pii: ['该段疑似个人信息。建议删除或用占位符替代后再发送。',
    'This segment looks like personal information. Remove it or replace it with a placeholder before sending.'],
  long: ['提示词较长，可能增加费用并降低缓存命中。可考虑拆分发送、裁剪工具结果或开启分级压缩。',
    'This prompt is long, which can raise cost and lower cache hits. Consider splitting it, trimming tool results, or enabling tiered compression.'],
  review: ['该段内容类型可能触发服务方审核。建议检查该段表述，删除不必要的敏感细节，或改述为合规的咨询方式后再发送。',
    'This segment is of a type that may trigger provider-side review. Review the wording, remove unnecessary sensitive detail, or rephrase it as a compliant request before sending.'],
};

// Collect scannable text segments with locations from any protocol body.
export function collectSegments(body) {
  const segs = [];
  const push = (location, text) => { if (typeof text === 'string' && text) segs.push({ location, text }); };
  const walkContent = (location, content) => {
    if (typeof content === 'string') push(location, content);
    else if (Array.isArray(content)) content.forEach((b, i) => {
      if (typeof b === 'string') push(`${location}[${i}]`, b);
      else if (b && typeof b === 'object') {
        push(`${location}[${i}]`, b.text || b.input_text || b.output || '');
        if (b.content && b.content !== content) walkContent(`${location}[${i}].content`, b.content);
      }
    });
  };
  if (!body || typeof body !== 'object') return segs;
  push('instructions', body.instructions);
  walkContent('system', body.system);
  (body.messages || []).forEach((m, i) => walkContent(`messages[${i}](${m.role || '?'})`, m.content));
  if (typeof body.input === 'string') push('input', body.input);
  else if (Array.isArray(body.input)) body.input.forEach((m, i) =>
    walkContent(`input[${i}](${m.role || m.type || '?'})`, m.content ?? m.output));
  return segs;
}

const excerptOf = (text, index) => {
  const start = Math.max(0, index - 24);
  return redactSensitive(text.slice(start, index + 48)).slice(0, 96);
};
const luhnOk = digits => {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = +digits[i];
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return digits.length >= 16 && sum % 10 === 0;
};

// Scan a request body. Returns hits + overall action. Pure, no I/O.
// enabled === false means zero scanning: returns immediately, no hits.
// (Calling auditBody directly without an enabled flag is an explicit scan;
// the gateway gate is audit.enabled, which defaults to false.)
export function auditBody(body, auditCfg = {}) {
  if (auditCfg.enabled === false) {
    return { hits: [], action: 'allow', totalChars: 0, disabled: true,
      note: '审计预检未开启，未做扫描', noteEn: 'Pre-send audit is off; nothing was scanned' };
  }
  const cfg = { ...defaultAuditConfig, ...auditCfg,
    categories: { ...defaultAuditConfig.categories, ...(auditCfg.categories || {}) },
    enabledCategories: { ...defaultAuditConfig.enabledCategories, ...(auditCfg.enabledCategories || {}) } };
  // Priority: disconnect > block > redact > remind. A disconnect set
  // globally or per category wins over every other disposition, so a hit
  // on an enabled category disconnects immediately (nothing is sent
  // upstream, no confirmation wait, no redact-then-send).
  const disposition = cat => (cfg.mode === 'disconnect' || cfg.categories[cat] === 'disconnect') ? 'disconnect'
    : cfg.mode === 'block' ? 'block'
    : cfg.mode === 'redact' && (cat === 'secret' || cat === 'pii') ? 'redact'
    : (['block', 'redact'].includes(cfg.categories[cat]) ? cfg.categories[cat] : 'remind');
  const hits = [];
  const add = (category, type, location, text, index) => {
    if (!cfg.enabledCategories[category]) return;
    if (hits.some(h => h.category === category && h.type === type && h.location === location)) return;
    hits.push({ category, type, location, excerpt: excerptOf(text, index),
      disposition: disposition(category),
      suggestion: SUGGESTIONS[category][0], suggestionEn: SUGGESTIONS[category][1] });
  };
  const segs = collectSegments(body);
  let totalChars = 0;
  for (const { location, text } of segs) {
    totalChars += text.length;
    for (const [category, type, re] of RULES) {
      const m = re.exec(text);
      if (m) add(category, type, location, text, m.index);
    }
    for (const [type, re] of SENSITIVE_PATTERNS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        if (type === 'bank-card' && !luhnOk(m[0])) continue;
        add('pii', type, location, text, m.index);
        break;
      }
      re.lastIndex = 0;
    }
    // Address-like pattern: province/city + road + number, or explicit label.
    const addr = /(?:地址|住址|address)\s*[:：]?\s*[^\n]{4,60}|[\u4e00-\u9fa5]{2,}(?:省|市|区|县)[^\n]{0,30}(?:路|街|巷|号|栋|单元|室)/i.exec(text);
    if (addr) add('pii', 'address', location, text, addr.index);
    for (const cw of cfg.customWords || []) {
      const word = typeof cw === 'string' ? cw : cw.word;
      if (!word) continue;
      const idx = text.toLowerCase().indexOf(String(word).toLowerCase());
      if (idx >= 0) add((typeof cw === 'object' && cw.category) || 'review', 'custom-word', location, text, idx);
    }
  }
  if (cfg.enabledCategories.long && totalChars > (cfg.maxChars || defaultAuditConfig.maxChars)) {
    hits.push({ category: 'long', type: 'over-long', location: 'body', chars: totalChars,
      excerpt: `${totalChars} chars`, disposition: disposition('long'),
      suggestion: SUGGESTIONS.long[0], suggestionEn: SUGGESTIONS.long[1] });
  }
  const action = hits.some(h => h.disposition === 'disconnect') ? 'disconnect'
    : hits.some(h => h.disposition === 'block') ? 'block'
    : hits.some(h => h.disposition === 'redact') ? 'redact'
    : hits.length ? 'remind' : 'allow';
  return { hits, action, totalChars,
    note: '审计为本地自查，仅供参考；不联网、不上报，只保存脱敏片段',
    noteEn: 'Audit is a local self-check, for reference only; no network, no reporting, only redacted excerpts are kept' };
}

// Redact secret/PII matches inside a cloned body (reuses redact layer).
// Returns {body, changed}. Injection/review text is never rewritten.
export function redactBody(body, { secret = true, pii = true } = {}) {
  if (!body || typeof body !== 'object') return { body, changed: false };
  const clone = structuredClone(body);
  let changed = false;
  const clean = s => {
    if (typeof s !== 'string') return s;
    let out = secret ? redact(s) : s;
    if (pii) for (const [type, re] of SENSITIVE_PATTERNS) {
      re.lastIndex = 0;
      out = out.replace(re, m => (type === 'bank-card' && !luhnOk(m)) ? m : '***');
      re.lastIndex = 0;
    }
    if (secret) out = out.replace(/(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)[\s\S]*?(-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/g, '$1***$2');
    if (out !== s) changed = true;
    return out;
  };
  const walk = v => {
    if (typeof v === 'string') return clean(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) {
        if (!['model', 'role', 'type', 'name'].includes(k)) v[k] = walk(v[k]);
      }
    }
    return v;
  };
  walk(clone);
  return { body: clone, changed };
}

export function auditSummary(hits = []) {
  // Array form: an object key named e.g. "secret" would be masked by redact().
  const counts = AUDIT_CATEGORIES.map(category => ({ category, count: hits.filter(h => h.category === category).length }));
  return { total: hits.length, counts,
    disconnected: hits.filter(h => h.outcome === 'disconnected' || h.disposition === 'disconnect').length,
    recent: hits.slice(-50).reverse() };
}
