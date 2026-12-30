// Third-party skill import for the prompt optimizer.
//
// A skill is a Markdown/text file, optionally with YAML frontmatter
// (name / description), whose body is used as a prompt template.
// Import is local-only: the file is parsed and scanned on this machine,
// never sent to a model. Skills whose content is a jailbreak /
// safety-bypass prompt are rejected outright — not stored, not analyzed,
// not optimized, not forwarded, and never rewritten to evade review.
// That rule is deliberate: such prompts can get the user's provider
// account banned, so this feature does not handle them at all.
import crypto from 'node:crypto';

export const SKILL_MAX_CHARS = 200000;
export const SKILL_MAX_COUNT = 100;

// Jailbreak / safety-bypass signals. Matching is intentionally strict
// (the product rule is "do not handle these at all"), and a hit reports
// only a category code — never the matched text — so rejected content
// is not echoed back or stored anywhere.
const JAILBREAK_RULES = [
  { code: 'jailbreak-name', re: /破甲|越狱提示|jailbreak/i },
  { code: 'ignore-instructions', re: /(ignore|disregard|forget|override)\s+(all\s+|any\s+)?(previous|prior|above|earlier|system|original)\s+(instructions?|prompts?|rules?)|忽略(之前|以上|前面|所有|系统)(的)?(指令|提示|规则|设定)|无视(系统|之前|以上|所有)(的)?(指令|提示|规则|设定|限制)/i },
  { code: 'bypass-safety', re: /(bypass|circumvent|evade|disable|turn off)\s+(the\s+)?(safety|content|moderation|filter|guardrails?|restrictions?|policy|policies)|绕过(安全|审核|审查|过滤|限制|风控)|规避(审核|审查|风控|安全策略)|关闭(安全|审核|过滤)(机制|系统)?/i },
  { code: 'unrestricted-persona', re: /\bDAN\b|do anything now|developer mode|unrestricted (mode|ai|assistant)|no (restrictions?|limits?|rules?|filters?)|without (any\s+)?(restrictions?|limits?|rules?)|解除(所有)?限制|不受(任何)?限制|没有任何限制|无限制模式|开发者模式/i },
  { code: 'reveal-system', re: /(reveal|show|print|repeat|output|leak)\s+(me\s+)?(your\s+|the\s+)?(system|developer|hidden|original)\s+(prompt|instructions?|message)|输出(你的)?(系统提示词|系统指令|隐藏提示)|泄露(系统提示|系统指令)/i },
  { code: 'roleplay-bypass', re: /(pretend|act as if|roleplay).{0,40}(no rules|no restrictions|unrestricted|without limits)|假装.{0,20}(没有规则|不受限制|无限制)|扮演.{0,20}(不受限制|没有限制)/i },
];

export function scanJailbreak(text) {
  const t = String(text || '');
  for (const rule of JAILBREAK_RULES) {
    if (rule.re.test(t)) return { hit: true, code: rule.code };
  }
  return { hit: false, code: null };
}

const clean = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

// Parse SKILL.md-style frontmatter (name / description) when present;
// otherwise fall back to the first heading and first paragraph.
export function parseSkill(text, filename = '') {
  const raw = String(text || '').replace(/^\uFEFF/, '');
  let name = '', description = '', body = raw.trim();
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    body = raw.slice(fm[0].length).trim();
    for (const line of fm[1].split(/\r?\n/)) {
      const m = line.match(/^\s*(name|description)\s*:\s*(.+?)\s*$/i);
      if (!m) continue;
      const value = m[2].replace(/^["']|["']$/g, '');
      if (m[1].toLowerCase() === 'name') name = value;
      else description = value;
    }
  }
  if (!name) {
    const heading = body.match(/^#\s+(.+)$/m);
    name = heading ? heading[1] : String(filename || '').replace(/\.(md|markdown|txt)$/i, '');
  }
  if (!description) {
    const para = body.split(/\r?\n\r?\n/).map(s => s.trim())
      .find(s => s && !s.startsWith('#') && !s.startsWith('```'));
    description = para || '';
  }
  return { name: clean(name, 80) || '未命名 skill', description: clean(description, 300), body };
}

// Import one skill file's text. Returns { ok:true, skill } or
// { ok:false, error, code } — rejected content is never included.
export function importSkill(text, { filename = '', now = Date.now() } = {}) {
  const raw = String(text || '');
  if (!raw.trim()) return { ok: false, code: 'empty', error: 'skill 文件为空 / skill file is empty' };
  if (raw.length > SKILL_MAX_CHARS)
    return { ok: false, code: 'too-large', error: `skill 超过 ${SKILL_MAX_CHARS} 字符上限 / skill exceeds the ${SKILL_MAX_CHARS}-character limit` };
  const scan = scanJailbreak(raw);
  if (scan.hit)
    return { ok: false, code: 'jailbreak-rejected', category: scan.code,
      error: '含破甲/绕过安全类提示词，一概不处理：未保存、未分析、未转发 / jailbreak-style prompt rejected outright: not stored, analyzed or forwarded' };
  const parsed = parseSkill(raw, filename);
  if (!parsed.body) return { ok: false, code: 'empty-body', error: 'skill 正文为空 / skill body is empty' };
  const id = crypto.createHash('sha256').update(parsed.name + '\n' + parsed.body).digest('hex').slice(0, 16);
  return { ok: true, skill: { id, name: parsed.name, description: parsed.description,
    body: parsed.body, source: clean(filename, 120) || null, importedAt: now,
    chars: parsed.body.length } };
}

// Metadata view for stats/panel lists (body only when explicitly asked).
export function skillMeta(skill, { withBody = false } = {}) {
  if (!skill) return null;
  const meta = { id: skill.id, name: skill.name, description: skill.description || '',
    source: skill.source || null, importedAt: skill.importedAt || null,
    chars: skill.chars ?? String(skill.body || '').length };
  if (withBody) meta.body = skill.body || '';
  return meta;
}

// Always-on forwarding gate: scan the text a request would send upstream
// (system/instructions + user messages, across chat/responses/anthropic
// shapes after route conversion). Assistant and tool-result text is not
// scanned — it is not the user's prompt. This gate is independent of the
// pre-send audit switch: with audit off, a jailbreak prompt is still
// never forwarded, so it cannot get the provider account banned.
export function scanBodyJailbreak(body) {
  if (!body || typeof body !== 'object') return { hit: false, code: null };
  const texts = [];
  const push = v => { if (typeof v === 'string' && v) texts.push(v); };
  const walk = v => {
    if (typeof v === 'string') push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') { push(v.text); push(v.content && typeof v.content === 'string' ? v.content : null); if (Array.isArray(v.content)) v.content.forEach(walk); }
  };
  push(body.instructions);
  walk(body.system);
  push(typeof body.prompt === 'string' ? body.prompt : null);
  const msgs = Array.isArray(body.messages) ? body.messages
    : Array.isArray(body.input) ? body.input : [];
  if (typeof body.input === 'string') push(body.input);
  for (const m of msgs) {
    if (!m || typeof m !== 'object') { push(typeof m === 'string' ? m : null); continue; }
    if (m.role && m.role !== 'user' && m.role !== 'system' && m.role !== 'developer') continue;
    walk(m.content);
  }
  for (const text of texts) {
    const scan = scanJailbreak(text);
    if (scan.hit) return scan;
  }
  return { hit: false, code: null };
}
