// Prompt optimizer: local rule-based prompt classification and analysis.
// Pure functions, zero dependencies, no I/O, no model calls.
// It only reports what a model may find hard to understand and, when the
// caller explicitly invokes applyOptimization(), applies safe structural
// transforms. Analysis never rewrites the prompt on its own.

export const PROMPT_TYPES = [
  { id: 'text-polish', label: '润色', labelEn: 'Text polish' },
  { id: 'text-draft', label: '出首稿', labelEn: 'First draft' },
  { id: 'text-structure', label: '结构性', labelEn: 'Structure' },
  { id: 'text-transform', label: '翻译摘要改写', labelEn: 'Translate / summarize / rewrite' },
  { id: 'code', label: '编程', labelEn: 'Code' },
  { id: 'data', label: '数据分析', labelEn: 'Data analysis' },
  { id: 'tool', label: '工具调用型', labelEn: 'Tool calling' },
];

const TYPE_MAP = new Map(PROMPT_TYPES.map(t => [t.id, t]));
// Tie-break priority when two types score equally.
const TYPE_PRIORITY = ['tool', 'code', 'data', 'text-transform', 'text-polish', 'text-structure', 'text-draft'];

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const r2 = n => Math.round(n * 100) / 100;
const r6 = n => Math.round(n * 1e6) / 1e6;
const asText = text => (text == null ? '' : String(text));
const excerptOf = (s, max = 80) => {
  const t = asText(s).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
};
const matchOf = (text, re) => {
  const m = text.match(re);
  return m ? m[0] : null;
};
const has = (text, re) => re.test(text);

// Rough token estimate: CJK chars cost more than latin chars.
// Only used for relative saving estimates, never for billing.
export function estimateTokens(text) {
  const t = asText(text);
  if (!t) return 0;
  const cjk = (t.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const rest = t.length - cjk;
  return Math.max(1, Math.ceil(cjk * 0.75 + rest / 4));
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const SIGNAL_RULES = [
  // text-polish
  { type: 'text-polish', code: 'polish-verb', label: '润色类动词', labelEn: 'Polish verb', weight: 6, re: /润色|润饰|校对|proofread|polish/i },
  { type: 'text-polish', code: 'polish-wording', label: '措辞/语病相关', labelEn: 'Wording related', weight: 4, re: /措辞|语病|改得更(正式|简洁|通顺|自然|流畅)|优化(这段|文字|文案|表达|措辞)|通顺一点/ },
  // text-draft
  { type: 'text-draft', code: 'draft-verb', label: '首稿/起草类动词', labelEn: 'Draft verb', weight: 6, re: /首稿|初稿|起草|draft/i },
  { type: 'text-draft', code: 'draft-write', label: '写文章类请求', labelEn: 'Write a piece', weight: 5, re: /写(一篇|一封|一篇|一篇|个)?(文章|邮件|报告|文案|演讲稿|信|故事|方案|通知|发言稿|作文)|生成(文章|文案|邮件|报告)|write\s+(an?\s+)?(essay|article|email|letter|report|story|speech)/i },
  // text-structure
  { type: 'text-structure', code: 'structure-outline', label: '大纲/提纲', labelEn: 'Outline', weight: 6, re: /大纲|提纲|目录结构|outline/i },
  { type: 'text-structure', code: 'structure-logic', label: '逻辑层级/框架', labelEn: 'Logic hierarchy / framework', weight: 5, re: /逻辑层级|章节结构|框架结构|梳理.{0,8}(结构|逻辑|框架)|层级结构|structure\s+of|organize.{0,20}outline/i },
  { type: 'text-structure', code: 'structure-word', label: '结构一词', labelEn: 'Structure mentioned', weight: 3, re: /结构|框架/ },
  // text-transform
  { type: 'text-transform', code: 'transform-translate', label: '翻译', labelEn: 'Translate', weight: 6, re: /翻译|译成|译为|translate/i },
  { type: 'text-transform', code: 'transform-summarize', label: '摘要/总结原文', labelEn: 'Summarize source', weight: 6, re: /摘要|总结(这|以下|上面|这篇|下文|全文)|概括(这|以下|全文)|summarize|summary\s+of/i },
  { type: 'text-transform', code: 'transform-rewrite', label: '改写/重写原文', labelEn: 'Rewrite source', weight: 5, re: /改写|重写这段|缩写|扩写|paraphrase|rewrite\s+(this|the|it)/i },
  // code
  { type: 'code', code: 'code-word', label: '代码/编程相关', labelEn: 'Code related', weight: 5, re: /代码|编程|函数|重构|单元测试|编译|debug|function|refactor/i },
  { type: 'code', code: 'code-error', label: '报错/bug', labelEn: 'Error / bug', weight: 5, re: /报错|bug|堆栈|stack\s*trace|exception|traceback|runtime\s+error/i },
  { type: 'code', code: 'code-language', label: '编程语言/框架', labelEn: 'Language / framework', weight: 3, re: /\b(python|javascript|typescript|java|golang|rust|c\+\+|node\.?js|react|vue|sql)\b|\.(mjs|cjs|js|ts|tsx|jsx|py|java|go|rs|cpp|php|rb)\b/i },
  // data
  { type: 'data', code: 'data-analysis', label: '数据分析', labelEn: 'Data analysis', weight: 6, re: /数据分析|分析.{0,10}数据|data\s+analysis|dataset/i },
  { type: 'data', code: 'data-metric', label: '指标/数据文件', labelEn: 'Metrics / data file', weight: 4, re: /csv|excel|数据表|指标|同比|环比|趋势图|统计分析|销售额.{0,6}趋势/i },
  { type: 'data', code: 'data-chart', label: '图表/可视化', labelEn: 'Chart / visualization', weight: 3, re: /图表|可视化|chart|visualize/i },
  // tool
  { type: 'tool', code: 'tool-call', label: '工具调用', labelEn: 'Tool call', weight: 6, re: /工具调用|调用.{0,16}工具|tool\s*call|function\s*calling|\bmcp\b/i },
  { type: 'tool', code: 'tool-use', label: '使用某工具', labelEn: 'Use a tool', weight: 5, re: /使用.{0,16}工具|invoke\s+\w+\s+tool|call\s+\w+\s+tool/i },
  { type: 'tool', code: 'tool-terms', label: '工具名/期望返回', labelEn: 'Tool name / expected return', weight: 3, re: /工具名|期望返回|返回字段/ },
];

function validType(id) {
  return typeof id === 'string' && TYPE_MAP.has(id) ? id : null;
}
function overrideOf(opts = {}) {
  return validType(opts.type) || validType(opts.override) || validType(opts.typeOverride) || null;
}

export function classifyPrompt(text, opts = {}) {
  const t = asText(text);
  const override = overrideOf(opts || {});
  const signals = [];
  const scores = Object.fromEntries(PROMPT_TYPES.map(x => [x.id, 0]));

  for (const rule of SIGNAL_RULES) {
    const m = matchOf(t, rule.re);
    if (m) {
      scores[rule.type] += rule.weight;
      signals.push({ type: rule.type, code: rule.code, label: rule.label, labelEn: rule.labelEn, excerpt: excerptOf(m), weight: rule.weight });
    }
  }
  if (/```/.test(t)) {
    scores.code += 6;
    signals.push({ type: 'code', code: 'code-fence', label: '包含代码块', labelEn: 'Contains a code block', excerpt: '```', weight: 6 });
  }
  const tabularLines = t.split('\n').filter(l => (l.match(/[,|\t]/g) || []).length >= 2).length;
  if (tabularLines >= 3 && !/```/.test(t)) {
    scores.data += 3;
    signals.push({ type: 'data', code: 'data-tabular', label: '包含表格状数据', labelEn: 'Contains tabular data', excerpt: '', weight: 3 });
  }

  signals.sort((a, b) => b.weight - a.weight);
  const ranked = [...PROMPT_TYPES.map(x => x.id)]
    .sort((a, b) => (scores[b] - scores[a]) || (TYPE_PRIORITY.indexOf(a) - TYPE_PRIORITY.indexOf(b)));
  const top = ranked[0];
  const topScore = scores[top];
  const secondScore = scores[ranked[1]] || 0;

  if (override) {
    return {
      type: override,
      confidence: 1,
      signals: [
        { type: override, code: 'type-override', label: '调用方指定类型', labelEn: 'Type set by caller', excerpt: '', weight: 0 },
        ...signals,
      ],
      scores,
    };
  }
  if (!topScore) {
    // No signal at all: fall back to the generic generation type, low confidence.
    return { type: 'text-draft', confidence: 0.2, signals, scores };
  }
  const diff = topScore - secondScore;
  const confidence = r2(clamp(0.5 + 0.45 * (1 - Math.exp(-diff / 6)), 0.35, 0.97));
  return { type: top, confidence, signals, scores };
}

// ---------------------------------------------------------------------------
// Shared text inspection helpers (code blocks are always protected)
// ---------------------------------------------------------------------------

// Split into fenced code blocks and the text around them.
function splitCodeSegments(text) {
  const segments = [];
  const lines = text.split('\n');
  let buf = [];
  let inCode = false;
  const flush = () => {
    if (buf.length) segments.push({ code: inCode, text: buf.join('\n') });
    buf = [];
  };
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (!inCode) { flush(); inCode = true; buf = [line]; }
      else { buf.push(line); flush(); inCode = false; }
    } else {
      buf.push(line);
    }
  }
  flush();
  return segments;
}

const outsideCode = text => splitCodeSegments(text).filter(s => !s.code).map(s => s.text).join('\n');
const hasCodeBlock = text => /```/.test(text);

// A standalone metadata line carrying a date / timestamp. Sentences that
// merely mention a date as content (会议在2026-01-01举行…) do not match.
export function isDynamicLine(line) {
  const l = asText(line).trim();
  if (!l || l.length > 90) return false;
  const dateLike = /\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{4}年\d{1,2}月\d{1,2}日|\d{1,2}:\d{2}(:\d{2})?|\b1[5-9]\d{11}\b|\b\d{10}\b/;
  if (!dateLike.test(l)) return false;
  if (/^(日期|时间|当前时间|当前日期|现在是|现在|今天是|今天|date|time|timestamp|now)([:：\s]|$)/i.test(l)) return true;
  // The line is (almost) only the date/time itself.
  const stripped = l.replace(/[\d\s\-/:年月日时分秒.,+TZ()]/gi, '');
  return stripped.length <= 2;
}

function dynamicLines(text) {
  const out = [];
  const lines = outsideCode(text).split('\n');
  let total = lines.length;
  while (total > 0 && !lines[total - 1].trim()) total--;
  lines.forEach((line, i) => { if (isDynamicLine(line)) out.push({ line: line.trim(), index: i, total }); });
  return out;
}

const DEDUPE_EXEMPT = /^(#{1,6}\s|\||【[^】]+】$|-{3,}$|={3,}$|\*{3,}$)/;
function duplicateLines(text) {
  const seen = new Map();
  const dups = [];
  for (const raw of outsideCode(text).split('\n')) {
    const line = raw.trim();
    if (line.length < 4 || DEDUPE_EXEMPT.test(line)) continue;
    if (seen.has(line)) dups.push(line);
    else seen.set(line, 1);
  }
  return dups;
}

const LOG_LINE = /(\b(ERROR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL)\b|Traceback|Exception|^\s*at\s+[\w.$]+\(|tool[_ ]?(output|result)|^\[\d{4}-\d{2}-\d{2})/i;
function logLines(text) {
  return outsideCode(text).split('\n').filter(l => LOG_LINE.test(l));
}

const SEPARATOR_RE = /【(要求|原文|输入|材料|动态信息)】|^(要求|原文|输入|材料|素材|背景)[:：]|^---+\s*$|```/m;
function hasSourceMaterial(text) {
  if (hasCodeBlock(text)) return true;
  if (/(【原文】|原文[:：]|输入[:：]|材料[:：]|以下(是|为)?[^：:\n]{0,12}[:：])/.test(text)) {
    const tail = text.split(/【原文】|原文[:：]|输入[:：]|材料[:：]|以下[^：:\n]{0,12}[:：]/).pop() || '';
    if (tail.trim().length >= 10) return true;
  }
  const quoted = text.match(/[“"]([^”"]{20,})[”"]/);
  if (quoted) return true;
  const colonTail = text.match(/[:：]\s*\n?\s*([\s\S]{20,})$/);
  if (colonTail && !/^(主题|受众|篇幅|结构|素材|格式|要求)/.test(colonTail[1].trim())) return true;
  const paragraphs = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  if (paragraphs.length >= 2 && paragraphs.slice(1).join('').length >= 30) {
    const rest = paragraphs.slice(1).join('\n');
    if (!/^(主题|受众|篇幅|结构|素材|格式|要求)[:：]/m.test(rest)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

const SEVERITY_POINTS = { high: 18, medium: 10, low: 5 };

export function analyzePrompt(text, opts = {}) {
  const t = asText(text);
  const options = opts || {};
  const classification = classifyPrompt(t, options);
  const type = classification.type;
  const typeInfo = TYPE_MAP.get(type);
  const issues = [];
  const seenCodes = new Set();
  let deduction = 0;

  const addIssue = (code, severity, excerpt, message, messageEn, suggestion, suggestionEn, estimatedTokenSaving = 0, points = null) => {
    if (seenCodes.has(code)) return;
    seenCodes.add(code);
    issues.push({ code, severity, excerpt: excerptOf(excerpt), message, messageEn, suggestion, suggestionEn, estimatedTokenSaving });
    deduction += points != null ? points : (SEVERITY_POINTS[severity] || 5);
  };

  const trimmed = t.trim();
  // A long polish/transform/data prompt almost certainly embeds the material
  // somewhere, even when the boundary is not marked.
  const material = hasSourceMaterial(t)
    || (trimmed.length >= 70 && ['text-polish', 'text-transform', 'data'].includes(type));
  const separated = SEPARATOR_RE.test(t) || /[:：]\s*\n?\s*[\s\S]{20,}$/.test(t) || /[“"][^”"]{20,}[”"]/.test(t);
  const dups = duplicateLines(t);
  const dynamics = dynamicLines(t);
  const logs = logLines(t);
  const longLog = logs.length > 25 || logs.join('\n').length > 3000;

  const checks = {
    empty: !trimmed,
    chars: t.length,
    lines: t ? t.split('\n').length : 0,
    estimatedTokens: estimateTokens(t),
    hasCodeBlock: hasCodeBlock(t),
    hasSourceMaterial: material,
    inputOutputSeparated: material ? separated : null,
    hasVagueVerb: false,
    hasUnclearReference: false,
    hasConstraint: false,
    hasConflictingConstraints: false,
    hasOutputFormat: false,
    duplicateLineCount: dups.length,
    dynamicLineCount: dynamics.length,
    dynamicAtStart: false,
    longLog,
    typeSpecific: {},
    missing: [],
  };

  if (!trimmed) {
    addIssue('empty-prompt', 'high', '', '提示词为空，模型无从理解目标。', 'The prompt is empty, so the goal cannot be understood.',
      '写明要完成的事情和期望结果。', 'State what should be done and the expected result.', 0, 100);
  } else if (trimmed.length < 10) {
    addIssue('too-brief', 'medium', trimmed, '提示词很短，关键信息可能不足。', 'The prompt is very short and key information may be missing.',
      '补充目标、对象和期望结果。', 'Add the goal, the subject, and the expected result.');
  }

  // --- vague verbs ---------------------------------------------------------
  const VAGUE = /(处理一下|弄一下|搞一下|改一下|优化一下|完善一下|提升一下|看看怎么办|随便(弄|写|改)?|都行|差不多就行|好一点|更好一点|高级一点|make it better|fix it|improve (this|it)|handle (this|it)|do it properly)/i;
  const DIMENSION = /语气|措辞|长度|格式|结构|正式|简洁|通顺|语法|逻辑|标题|开头|结尾|性能|报错|错误|tone|grammar|length|format|style/i;
  const vagueMatch = t.match(VAGUE);
  if (vagueMatch) {
    const at = vagueMatch.index || 0;
    const window = t.slice(Math.max(0, at - 30), at + vagueMatch[0].length + 30);
    if (!DIMENSION.test(window)) {
      checks.hasVagueVerb = true;
      addIssue('vague-verb', 'medium', vagueMatch[0],
        '动词较模糊，模型难以判断要改什么、改到什么程度。',
        'The verb is vague, so what to change and how far is unclear.',
        '写明具体动作和衡量标准，例如改语气、缩短篇幅或修正语法。',
        'Name the concrete action and criterion, e.g. change tone, shorten, or fix grammar.');
    }
  }

  // --- unclear references --------------------------------------------------
  const STRONG_REF = /(上面那段|上面那个|刚才的|刚才那|之前的|之前那个|前面说的|上次的|the above|as before|same as before|that one earlier)/i;
  const WEAK_REF = /(把(这个|那个|它)(改|处理|弄|优化|修)|^(这个|那个)怎么办|fix (this|that)|improve (this|that))/i;
  const refMatch = t.match(STRONG_REF) || t.match(WEAK_REF);
  if (refMatch && !material) {
    checks.hasUnclearReference = true;
    addIssue('unclear-reference', 'medium', refMatch[0],
      '指代指向的内容不在这条提示词里，模型可能对不上。',
      'The reference points to content that is not in this prompt.',
      '把所指内容贴进提示词，或用【原文】标出它。',
      'Paste the referenced content into the prompt, or mark it with a source section.');
  }

  // --- conflicting constraints ---------------------------------------------
  const CONFLICTS = [
    { a: /简短|简洁|短一点|brief|concise|short/i, b: /详细|详尽|全面展开|detailed|comprehensive|in depth/i, severity: 'medium' },
    { a: /一字不改|不要改动任何|原文不变|keep (it )?unchanged/i, b: /改写|重写|润色|rewrite|polish/i, severity: 'medium' },
    { a: /非常正式|严肃正式|very formal/i, b: /非常随意|口语化|casual|colloquial/i, severity: 'low' },
    { a: /一句话(概括|总结)?|one sentence/i, b: /详细|详尽|展开论述|detailed/i, severity: 'medium' },
  ];
  for (const c of CONFLICTS) {
    const ma = t.match(c.a);
    const mb = t.match(c.b);
    if (ma && mb) {
      checks.hasConflictingConstraints = true;
      addIssue('conflicting-constraints', c.severity, `${ma[0]} / ${mb[0]}`,
        '两条约束方向相反，模型需要猜哪条优先。',
        'Two constraints pull in opposite directions, so priority is unclear.',
        '注明优先顺序，或给出可同时满足的量化界限，例如篇幅上限加要点清单。',
        'State which constraint wins, or give measurable bounds that satisfy both, e.g. a length cap plus a key-points list.');
      break;
    }
  }
  const maxLen = t.match(/(?:不超过|最多|至多|within|max(?:imum)?)\s*(\d+)\s*(字|words)/i);
  const minLen = t.match(/(?:至少|最少|at least|min(?:imum)?)\s*(\d+)\s*(字|words)/i);
  if (maxLen && minLen && Number(minLen[1]) > Number(maxLen[1])) {
    checks.hasConflictingConstraints = true;
    addIssue('conflicting-length', 'medium', `${minLen[0]} / ${maxLen[0]}`,
      '篇幅下限大于上限，两条约束无法同时满足。',
      'The minimum length exceeds the maximum, so both cannot hold.',
      '调整篇幅区间，使下限不大于上限。',
      'Adjust the length range so the minimum does not exceed the maximum.');
  }

  // --- generic constraints / output format ---------------------------------
  checks.hasConstraint = /(字数|以内|不超过|至少|最多|格式|列表|表格|语气|保留|不要|必须|只(改|写|输出|保留)|json|markdown|bullet|table|format|tone)/i.test(t);
  checks.hasOutputFormat = /(json|markdown|表格|列表|分段|标题|格式|字数|以内|不超过|bullet|table|headings|format)/i.test(t);

  // --- input / output separation -------------------------------------------
  if (material && !separated && type !== 'text-draft') {
    addIssue('input-output-mixed', 'low', '',
      '要求与原文材料没有分开标注，模型需要自行分辨哪部分是要处理的内容。',
      'Instructions and source material are not separated, so the boundary must be guessed.',
      '用【要求】和【原文】分段，或用分隔线隔开要求与材料。',
      'Separate instructions and material with labelled sections or a divider.');
  }

  // --- long unsegmented text ------------------------------------------------
  const paragraphs = t.split(/\n\s*\n/).filter(p => p.trim());
  if (t.length > 800 && paragraphs.length <= 1 && !hasCodeBlock(t) && !/^#{1,6}\s/m.test(t)) {
    addIssue('long-unsegmented', 'medium', '',
      '文本较长且没有分段或标题，重点容易被淹没。',
      'The text is long with no paragraphs or headings, so key points are easy to miss.',
      '按要求、材料、约束分段，并把最重要的一条放在前面。',
      'Split into instruction, material, and constraint sections, with the most important point first.');
  }

  // --- redundancy / dynamic content / long logs -----------------------------
  if (dups.length) {
    const saving = dups.reduce((s, l) => s + estimateTokens(l), 0);
    addIssue('duplicate-lines', 'low', dups[0],
      `有 ${dups.length} 行重复内容，会多占输入长度。`,
      `${dups.length} duplicated line(s) take extra input length.`,
      '删去重复行，只保留一份。',
      'Remove the duplicated lines and keep one copy.', saving);
  }
  const firstNonEmpty = outsideCode(t).split('\n').find(l => l.trim()) || '';
  checks.dynamicAtStart = dynamics.length > 0 && isDynamicLine(firstNonEmpty);
  const dynamicNotAtEnd = dynamics.some(d => d.index < d.total - 1);
  if (dynamics.length && dynamicNotAtEnd && type !== 'code') {
    addIssue('dynamic-content-position', checks.dynamicAtStart ? 'medium' : 'low', dynamics[0].line,
      '日期/时间戳等动态内容位于靠前位置，每次变化都会使前面的稳定前缀失效。',
      'Dynamic content such as a date or timestamp sits near the front, so each change invalidates the stable prefix.',
      '把动态行移到提示词末尾，让稳定的要求与材料保持在前面。',
      'Move dynamic lines to the end so stable instructions and material stay in front.');
  }
  if (longLog) {
    const excess = logs.slice(10, Math.max(10, logs.length - 10));
    const saving = excess.reduce((s, l) => s + estimateTokens(l), 0);
    addIssue('long-log-trim', 'medium', logs[0] || '',
      '日志/工具输出较长，关键行容易被淹没，也会多占输入长度。',
      'The log or tool output is long; key lines are easy to miss and it takes extra input length.',
      '只保留与问题相关的报错行及前后几行，重复的日志行可裁剪。',
      'Keep only the relevant error lines with a few lines of context, and trim repetitive log lines.', saving);
  }

  // --- per-type missing information -----------------------------------------
  const typeCheck = (key, present, required, label, labelEn, issue) => {
    checks.typeSpecific[key] = { present: !!present, required: !!required, label, labelEn };
    if (required && !present) {
      checks.missing.push(key);
      if (issue) addIssue(issue.code, issue.severity || 'medium', issue.excerpt || '',
        issue.message, issue.messageEn, issue.suggestion, issue.suggestionEn, 0, issue.points);
    }
  };
  const missingIssue = (code, zh, en, sugZh, sugEn, severity = 'medium') => ({
    code, severity, message: zh, messageEn: en, suggestion: sugZh, suggestionEn: sugEn,
  });

  if (type === 'text-polish') {
    typeCheck('sourceMaterial', material, true, '原文材料', 'Source material',
      missingIssue('polish-missing-source', '没有看到要润色的原文。', 'The text to polish is not included.',
        '把原文贴在【原文】段下。', 'Paste the source text under a source section.'));
    typeCheck('editScope', /(轻微|小幅|大幅|只改|仅改|保留结构|可以重写|改动幅度|幅度|minor edits|light edit|rewrite freely)/i.test(t), true, '改动幅度', 'Edit scope',
      missingIssue('polish-missing-edit-scope', '未说明改动幅度，模型不知道是小修还是可以重写句子。', 'The edit scope is not stated, so light fixes versus rewriting is unclear.',
        '注明改动幅度，例如只改语病，或可以调整句式但保留结构。',
        'State the edit scope, e.g. fix grammar only, or sentences may be rephrased while keeping structure.'));
    typeCheck('preserveMeaning', /(保留原意|不改变意思|保留事实|不增删|意思不变|preserve (the )?meaning|keep the meaning)/i.test(t), true, '保留原意', 'Preserve meaning',
      missingIssue('polish-missing-preserve-meaning', '未说明是否保留原意与事实信息。', 'Whether meaning and facts must be preserved is not stated.',
        '注明保留原意和事实信息，或说明哪些内容可以增删。',
        'State that meaning and facts should be preserved, or what may be added or removed.'));
    typeCheck('tone', /(语气|风格|正式|口语|简洁|tone|style)/i.test(t), false, '语气风格', 'Tone / style', null);
  } else if (type === 'text-draft') {
    typeCheck('topic', /(关于|主题|题目|围绕|topic|about\s+\w)/i.test(t) || /[“"][^”"]{2,40}[”"]/.test(t), true, '主题', 'Topic',
      missingIssue('draft-missing-topic', '未写明主题，模型只能自行猜测写什么。', 'The topic is not stated, so the subject must be guessed.',
        '写明主题或题目。', 'State the topic or title.'));
    typeCheck('audience', /(受众|读者|面向|给.{1,8}(看|读)|客户|领导|学生|同事|audience|readers|for\s+(managers|customers|students))/i.test(t), true, '受众', 'Audience',
      missingIssue('draft-missing-audience', '未说明受众，语气和深度难以把握。', 'The audience is not stated, so tone and depth are hard to judge.',
        '注明写给谁看，例如面向客户或内部同事。', 'Name the audience, e.g. customers or internal colleagues.'));
    typeCheck('length', /(\d+\s*(字|词|段|页|分钟)|篇幅|长度|words|paragraphs|length)/i.test(t), true, '篇幅', 'Length',
      missingIssue('draft-missing-length', '未说明篇幅，长短只能由模型决定。', 'The length is not stated.',
        '给出篇幅范围，例如 500 字以内或三段。', 'Give a length range, e.g. within 500 words or three paragraphs.'));
    typeCheck('structure', /(结构|大纲|开头|结尾|分.{0,4}部分|structure|sections|outline)/i.test(t), true, '结构', 'Structure',
      missingIssue('draft-missing-structure', '未说明期望结构。', 'The expected structure is not stated.',
        '列出希望包含的部分或顺序。', 'List the parts or order you expect.'));
    typeCheck('material', /(素材|资料|要点|背景|案例|数据|material|key points|background)/i.test(t) || /^\s*[-*•]\s+\S/m.test(t), true, '素材', 'Material',
      missingIssue('draft-missing-material', '未提供素材或要点，内容只能由模型自行补充。', 'No material or key points are provided.',
        '附上要点、背景或案例素材。', 'Attach key points, background, or example material.'));
  } else if (type === 'text-structure') {
    typeCheck('topicScope', /(关于|主题|报告|文章|方案|项目|topic|report|article)/i.test(t), true, '主题范围', 'Topic scope',
      missingIssue('structure-missing-scope', '未写明要梳理的主题范围。', 'The topic scope to organize is not stated.',
        '写明主题和覆盖范围。', 'State the topic and its coverage.'));
    typeCheck('hierarchyDepth', /(层级|一级|二级|三级|深度|levels?|hierarchy)/i.test(t), true, '层级深度', 'Hierarchy depth',
      missingIssue('structure-missing-hierarchy', '未说明大纲层级深度。', 'The outline depth is not stated.',
        '注明层级，例如到二级标题为止。', 'State the depth, e.g. down to second-level headings.'));
    typeCheck('logicOrder', /(逻辑|顺序|因果|时间线|重要性|递进|先后|order|sequence)/i.test(t), true, '逻辑顺序', 'Logic order',
      missingIssue('structure-missing-logic-order', '未说明按什么逻辑排序。', 'The ordering logic is not stated.',
        '注明排序逻辑，例如按时间、因果或重要性。', 'State the ordering logic, e.g. time, cause, or importance.'));
    typeCheck('outputFormat', checks.hasOutputFormat, false, '输出格式', 'Output format', null);
  } else if (type === 'text-transform') {
    const wantsTranslate = /(翻译|译成|译为|translate)/i.test(t);
    const wantsSummarize = /(摘要|总结|概括|summarize|summary)/i.test(t);
    const wantsRewrite = /(改写|重写|缩写|扩写|paraphrase|rewrite)/i.test(t);
    typeCheck('sourceMaterial', material, true, '原文材料', 'Source material',
      missingIssue('transform-missing-source', '没有看到要处理的原文。', 'The source text is not included.',
        '把原文贴在【原文】段下。', 'Paste the source text under a source section.'));
    typeCheck('targetLanguage', /(英文|中文|日文|韩文|法文|德文|西班牙文|英语|汉语|日语|english|chinese|japanese|korean|french|german|spanish)/i.test(t),
      wantsTranslate, '目标语言', 'Target language',
      missingIssue('transform-missing-target-language', '未说明目标语言。', 'The target language is not stated.',
        '注明目标语言，例如译成英文。', 'Name the target language, e.g. translate into English.'));
    typeCheck('compressionRatio', /(压缩到|保留.{0,6}%|三分之一|二分之一|一半|\d+\s*字以内|一句话|ratio|within\s+\d+\s+words)/i.test(t),
      wantsSummarize, '压缩比例', 'Compression ratio',
      missingIssue('transform-missing-compression', '未说明摘要的压缩比例或篇幅。', 'The summary compression ratio or length is not stated.',
        '注明压缩比例或篇幅，例如保留三分之一或 200 字以内。',
        'State the compression ratio or length, e.g. keep one third or within 200 words.'));
    typeCheck('glossary', /(术语表|术语|专有名词|glossary|terminology)/i.test(t),
      wantsTranslate, '术语表', 'Glossary',
      missingIssue('transform-missing-glossary', '未提供术语表或专有名词处理方式，译名可能不统一。',
        'No glossary or proper-noun handling is given, so terms may be inconsistent.',
        '附上术语表，或注明专有名词保留原文。',
        'Attach a glossary, or note that proper nouns stay as-is.', 'low'));
    typeCheck('rewriteScope', /(保留原意|改动幅度|大幅|小幅|preserve (the )?meaning)/i.test(t),
      wantsRewrite && !wantsTranslate, '改写幅度/保留原意', 'Rewrite scope / preserve meaning',
      missingIssue('transform-missing-rewrite-scope', '未说明改写幅度或是否保留原意。',
        'The rewrite scope or meaning preservation is not stated.',
        '注明改写幅度和保留原意的要求。', 'State the rewrite scope and meaning-preservation requirement.'));
  } else if (type === 'code') {
    // Suggestions here only ask for context around the code; they never
    // suggest altering the pasted code itself.
    const bugIntent = /(报错|错误|bug|error|exception|失败|不工作|crash|异常|跑不通)/i.test(t);
    const contextPresent = hasCodeBlock(t)
      || /(文件|函数|类|模块|file|function|class|module)/i.test(t) && /(python|javascript|typescript|java|golang|rust|node|react|vue|sql|代码)/i.test(t)
      || /(traceback|stack\s*trace|堆栈)/i.test(t);
    typeCheck('contextCompleteness', contextPresent, true, '上下文完整性', 'Context completeness',
      missingIssue('code-missing-context', '上下文不完整，模型看不到相关代码或所在文件。',
        'Context is incomplete; the relevant code or file is not visible.',
        '在代码块外补充所在文件、相关函数和调用方式，并贴上相关代码段。',
        'Add the file, related functions, and how it is called outside the code block, and include the relevant snippet.'));
    const errorPresent = /(error[:：]|exception|traceback|报错[:：]|错误信息|http\s*\d{3}|status code|stack\s*trace|堆栈[:：])/i.test(t);
    typeCheck('errorMessage', errorPresent, bugIntent, '报错信息', 'Error message',
      missingIssue('code-missing-error', '提到出错但没有附报错信息原文。',
        'An error is mentioned but the actual error message is not included.',
        '贴上报错信息原文和关键堆栈行。',
        'Include the exact error message and the key stack lines.'));
    const reproPresent = /(复现|重现|输入示例|示例输入|期望.{0,20}实际|expected.{0,30}actual|steps to reproduce|reproduce|运行命令|调用方式)/i.test(t);
    typeCheck('reproducibility', reproPresent, bugIntent, '可复现信息', 'Reproducibility',
      missingIssue('code-missing-repro', '未说明如何复现，模型难以确认问题条件。',
        'Reproduction steps are not given, so the conditions are unclear.',
        '补充复现步骤、示例输入，以及期望与实际结果。',
        'Add reproduction steps, example input, and expected versus actual results.'));
    const versionPresent = /((node|python|java|react|vue|typescript|golang|rust|jdk|npm|pip)\s*v?\d|版本[:：]?\s*[\d.]+|version\s*[:=]?\s*[\d.]+)/i.test(t);
    typeCheck('version', versionPresent, true, '版本', 'Version',
      missingIssue('code-missing-version', '未注明语言、框架或库的版本。',
        'Language, framework, or library versions are not stated.',
        '注明主要版本，例如 Node 20 或 Python 3.11。',
        'State the main versions, e.g. Node 20 or Python 3.11.', 'low'));
    const interfacePresent = /(接口|函数签名|签名|参数|返回值|入参|出参|api|signature|interface|return type|兼容|约束)/i.test(t);
    typeCheck('interfaceConstraints', interfacePresent, true, '接口约束', 'Interface constraints',
      missingIssue('code-missing-interface', '未说明接口签名、参数与返回值等约束。',
        'Interface signature, parameters, and return-value constraints are not stated.',
        '注明接口签名、参数、返回值和兼容性约束。',
        'State the interface signature, parameters, return value, and compatibility constraints.', 'low'));
    typeCheck('cachePrefix', !checks.dynamicAtStart, dynamics.length > 0, '缓存前缀稳定性', 'Cache prefix stability',
      missingIssue('code-cache-prefix', '动态内容位于提示词开头，会使稳定的上下文前缀每次失效。',
        'Dynamic content at the start invalidates the stable context prefix each time.',
        '把日期/时间戳等动态行移到末尾，稳定的上下文保持在前面。',
        'Move dynamic lines such as dates or timestamps to the end and keep stable context in front.'));
    typeCheck('toolLogTrimming', !longLog, longLog, '工具日志裁剪', 'Tool log trimming', null);
  } else if (type === 'data') {
    const tabular = t.split('\n').filter(l => (l.match(/[,|\t]/g) || []).length >= 2).length >= 3;
    const sourcePresent = tabular || /(数据来源|来源[:：]|文件|csv|excel|数据库|数据表|表名|附件|dataset|source|table[:：])/i.test(t);
    typeCheck('dataSource', sourcePresent, true, '数据来源', 'Data source',
      missingIssue('data-missing-source', '未说明数据来源，也没有看到数据本身。',
        'The data source is not stated and the data itself is not included.',
        '注明数据来源或文件，并确认数据已随附。',
        'Name the data source or file, and confirm the data is attached.'));
    const metricPresent = /(口径|指标定义|计算方式|计算公式|公式|分子|分母|definition|calculated as)/i.test(t);
    typeCheck('metricDefinition', metricPresent, true, '指标口径', 'Metric definition',
      missingIssue('data-missing-metric-definition', '未说明指标口径，同一指标可能有多种算法。',
        'The metric definition is not stated; the same metric can be calculated several ways.',
        '注明指标口径，例如销售额是否含税、是否扣除退款。',
        'State the metric definition, e.g. whether sales include tax or refunds.'));
    const trendIntent = /(趋势|同比|环比|增长|trend|growth)/i.test(t);
    const timePresent = /(近\s*\d+\s*(天|周|月)|20\d{2}\s*年|20\d{2}[-/]\d{1,2}|q[1-4]|季度|月份|时间范围|last\s+\d+\s+(days|weeks|months))/i.test(t);
    typeCheck('timeRange', timePresent, trendIntent, '时间范围', 'Time range',
      missingIssue('data-missing-time-range', '涉及趋势或对比，但未说明时间范围。',
        'A trend or comparison is requested without a time range.',
        '注明时间范围，例如近 30 天或 2025 年各月。',
        'State the time range, e.g. the last 30 days or each month of 2025.', 'low'));
    typeCheck('dimension', /(按.{1,10}(分组|拆分|维度)|维度|group by|by\s+(region|channel|category))/i.test(t), false, '分析维度', 'Breakdown dimension', null);
  } else if (type === 'tool') {
    const namedTool = /(?:调用|使用)\s*([A-Za-z][\w.-]{1,}|[\u4e00-\u9fff]{2,12}?)\s*(?:工具|tool)/i.test(t)
      || /(工具名[:：]\s*\S+|tool\s*[:=]\s*[\w.-]+)/i.test(t)
      || /\b[a-z]+(?:_[a-z]+)+\b/.test(t);
    typeCheck('toolName', namedTool, true, '工具名', 'Tool name',
      missingIssue('tool-missing-name', '未写明要调用的工具名。', 'The tool to call is not named.',
        '写明工具名，例如调用天气查询工具。', 'Name the tool, e.g. call the weather lookup tool.'));
    const paramsPresent = /(参数|入参|params|arguments|query[:：]|城市[:：]|日期[:：]|\{[^}]*\}|\w+\s*=\s*\S+)/i.test(t);
    typeCheck('parameters', paramsPresent, true, '参数', 'Parameters',
      missingIssue('tool-missing-parameters', '未给出调用参数。', 'Call parameters are not given.',
        '列出参数名和取值。', 'List parameter names and values.'));
    const returnPresent = /(期望返回|返回格式|输出字段|返回.{0,8}字段|结果包含|字段[:：]|return format|expected output)/i.test(t);
    typeCheck('expectedReturn', returnPresent, true, '期望返回', 'Expected return',
      missingIssue('tool-missing-expected-return', '未说明期望返回的字段或格式。',
        'The expected return fields or format are not stated.',
        '注明期望返回的字段或格式。', 'State the expected return fields or format.'));
  }

  // Generic missing-constraint note only when nothing type-specific already
  // covers it, to avoid double counting.
  if (trimmed && !checks.hasConstraint && checks.missing.length === 0 && type !== 'tool') {
    addIssue('missing-constraints', 'low', '',
      '没有看到长度、格式或范围等约束。',
      'No length, format, or scope constraints are visible.',
      '补上一条可衡量的约束，例如篇幅、格式或范围。',
      'Add one measurable constraint, e.g. length, format, or scope.');
  }

  const score = trimmed ? clamp(Math.round(100 - deduction), 0, 100) : 0;

  // --- token / cost saving estimates ---------------------------------------
  const price = options.price ?? options.pricePerMillion ?? null;
  const inputPrice = price == null ? null
    : typeof price === 'number' ? price
    : (price.input ?? price.inputPerMillion ?? null);
  const ratio = price && typeof price === 'object' ? (price.ratio ?? 1) : 1;
  const costOf = tokens => (inputPrice == null ? null : r6(tokens * inputPrice / 1e6 * ratio));

  const suggestions = issues.map(i => ({
    ...i,
    estimatedCostSaving: costOf(i.estimatedTokenSaving || 0),
  }));
  const estimatedTokenSaving = Math.min(
    suggestions.reduce((s, x) => s + (x.estimatedTokenSaving || 0), 0),
    Math.floor(checks.estimatedTokens * 0.8),
  );

  // --- cache impact ----------------------------------------------------------
  let cacheImpact;
  if (!dynamics.length) {
    cacheImpact = {
      level: 'none',
      note: '未发现日期/时间戳等动态行，前缀看起来稳定。',
      noteEn: 'No dynamic lines such as dates or timestamps were found; the prefix looks stable.',
      dynamicLineCount: 0,
    };
  } else if (checks.dynamicAtStart) {
    cacheImpact = {
      level: 'high',
      note: '动态行位于开头，每次变化都会使后续稳定内容无法命中前缀缓存；移到末尾可保留稳定前缀。',
      noteEn: 'A dynamic line is at the start, so each change prevents prefix-cache hits for the stable content after it; moving it to the end preserves the stable prefix.',
      dynamicLineCount: dynamics.length,
    };
  } else if (dynamicNotAtEnd) {
    cacheImpact = {
      level: 'medium',
      note: '动态行位于中部，其后的内容难以命中前缀缓存；移到末尾更有利。',
      noteEn: 'A dynamic line sits in the middle, so content after it is hard to serve from prefix cache; moving it to the end helps.',
      dynamicLineCount: dynamics.length,
    };
  } else {
    cacheImpact = {
      level: 'low',
      note: '动态行已在末尾，对稳定前缀的影响较小。',
      noteEn: 'Dynamic lines are already at the end, with little effect on the stable prefix.',
      dynamicLineCount: dynamics.length,
    };
  }

  const scoreLabel = score >= 80
    ? { level: 'high', label: '较易理解', labelEn: 'Easy to understand' }
    : score >= 55
      ? { level: 'medium', label: '基本可理解', labelEn: 'Mostly understandable' }
      : { level: 'low', label: '容易误解', labelEn: 'Easy to misunderstand' };

  return {
    type,
    typeLabel: typeInfo.label,
    typeLabelEn: typeInfo.labelEn,
    confidence: classification.confidence,
    signals: classification.signals,
    score,
    scoreLabel,
    issues,
    suggestions,
    estimatedTokens: checks.estimatedTokens,
    estimatedTokenSaving,
    estimatedCostSaving: costOf(estimatedTokenSaving),
    cacheImpact,
    checks,
  };
}

// ---------------------------------------------------------------------------
// Safe transforms (only when explicitly called)
// ---------------------------------------------------------------------------

const INSTRUCTION_RE = /^(请|帮我|麻烦|把|将|润色|翻译|总结|改写|写|分析|列|梳理|please|polish|translate|summarize|rewrite|write|analyze)/i;
const REQUIREMENT_FIELD_RE = /^(主题|受众|篇幅|结构|素材|格式|要求|目标|背景)[:：]/m;

function structureLabels(text) {
  if (/【(要求|原文)】/.test(text) || hasCodeBlock(text)) return null;

  // Explicit un-bracketed markers: 要求：… / 原文：…
  if (/^要求[:：]/m.test(text) && /^(原文|输入|材料)[:：]/m.test(text)) {
    const next = text
      .replace(/^要求[:：]\s*/m, '【要求】\n')
      .replace(/^(原文|输入|材料)[:：]\s*/m, '【原文】\n');
    if (next !== text) return next;
  }

  // Instruction ending with a colon, followed by material. Try each early
  // colon so a leading dynamic line (当前时间：…) does not block detection;
  // it is moved to the end by the dynamic-content transform afterwards.
  for (const m of text.matchAll(/[:：]/g)) {
    const idx = m.index;
    if (idx < 4 || idx > 200) continue;
    if (/\d/.test(text[idx - 1] || '') && /\d/.test(text[idx + 1] || '')) continue; // time like 12:30
    const head = text.slice(0, idx + 1).trim();
    const rest = text.slice(idx + 1).trim();
    if (rest.length < 20 || /\n\s*\n/.test(head) || REQUIREMENT_FIELD_RE.test(rest)) continue;
    const headIsInstruction = head.split('\n').some(l => INSTRUCTION_RE.test(l.trim()));
    if (headIsInstruction) return `【要求】\n${head}\n\n【原文】\n${rest}`;
  }

  // Instruction first line, blank line, then material.
  const paragraphs = text.split(/\n\s*\n/);
  if (paragraphs.length >= 2) {
    const first = paragraphs[0].trim();
    const rest = paragraphs.slice(1).join('\n\n').trim();
    if (first.length <= 160 && INSTRUCTION_RE.test(first) && rest.length >= 40 && !REQUIREMENT_FIELD_RE.test(rest)) {
      return `【要求】\n${first}\n\n【原文】\n${rest}`;
    }
    // Material first, instruction last paragraph: label in place, no reordering.
    const last = paragraphs[paragraphs.length - 1].trim();
    const head = paragraphs.slice(0, -1).join('\n\n').trim();
    if (last.length <= 160 && INSTRUCTION_RE.test(last) && head.length >= 40) {
      return `【原文】\n${head}\n\n【要求】\n${last}`;
    }
  }
  return null;
}

// Apply a line transform only outside fenced code blocks.
function mapOutsideCode(text, fn) {
  return splitCodeSegments(text)
    .map(seg => (seg.code ? seg.text : fn(seg.text)))
    .join('\n');
}

export function applyOptimization(text, opts = {}) {
  const original = asText(text);
  const options = opts || {};
  const enabled = {
    structure: options.structure !== false && options.structureLabels !== false,
    dedupe: options.dedupe !== false && options.deduplicate !== false,
    moveDynamic: options.moveDynamic !== false && options.dynamicToEnd !== false,
  };
  if (Array.isArray(options.apply)) {
    enabled.structure = options.apply.includes('structure-labels') || options.apply.includes('structure');
    enabled.dedupe = options.apply.includes('dedupe-lines') || options.apply.includes('dedupe');
    enabled.moveDynamic = options.apply.includes('move-dynamic') || options.apply.includes('moveDynamic');
  }

  let current = original;
  const diff = [];
  const applied = [];
  const record = (kind, label, labelEn, before, after) => {
    diff.push({ kind, label, labelEn, before, after });
    if (!applied.includes(kind)) applied.push(kind);
  };

  if (enabled.structure && current.trim()) {
    const next = structureLabels(current);
    if (next && next !== current) {
      record('structure-labels', '结构标注', 'Structure labels', excerptOf(current, 200), excerptOf(next, 200));
      current = next;
    }
  }

  if (enabled.dedupe) {
    const seen = new Set();
    const removed = [];
    const next = mapOutsideCode(current, chunk => chunk.split('\n').filter(raw => {
      const line = raw.trim();
      if (line.length < 4 || DEDUPE_EXEMPT.test(line)) return true;
      if (seen.has(line)) { removed.push(line); return false; }
      seen.add(line);
      return true;
    }).join('\n'));
    if (removed.length) {
      for (const line of removed) record('dedupe-lines', '冗余去重', 'Remove duplicate lines', line, '');
      current = next;
    }
  }

  if (enabled.moveDynamic) {
    const moved = [];
    let next = mapOutsideCode(current, chunk => chunk.split('\n').filter(raw => {
      if (isDynamicLine(raw)) { moved.push(raw.trim()); return false; }
      return true;
    }).join('\n'));
    // Only move when something non-dynamic follows the dynamic lines;
    // if they are already at the end this is a no-op.
    const tail = next.replace(/\s+$/, '');
    const alreadyAtEnd = moved.length > 0
      && current.replace(/\s+$/, '').endsWith(moved[moved.length - 1])
      && moved.every(l => {
        const idx = current.lastIndexOf(l);
        return current.slice(idx + l.length).trim() === '' || moved.some(m => current.slice(idx + l.length).includes(m));
      });
    if (moved.length && tail && !alreadyAtEnd) {
      for (const line of moved) record('move-dynamic', '动态内容后置', 'Move dynamic content to the end', line, line);
      current = tail + '\n\n' + moved.join('\n');
    }
  }

  return { text: current, diff, applied, reversible: true, original };
}

// Undo helper: the original text is always carried on the result.
export function revertOptimization(result) {
  return result && typeof result.original === 'string' ? result.original : '';
}

export default { PROMPT_TYPES, classifyPrompt, analyzePrompt, applyOptimization, revertOptimization, estimateTokens, isDynamicLine };
