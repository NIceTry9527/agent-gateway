// Splitter: local, rule-based detection and preview of subtask splitting.
//
// Pure functions only: no I/O, no network, no model calls, no dependencies.
// Two shapes are recognised:
//   - direct:        one long request with several numbered, separable items
//   - discuss-first: several exploratory turns whose conclusion is not set
//                    yet; once a convergence signal appears it can move to
//                    direct / ready.
// Estimates are rough local heuristics, for reference only.

export const DEFAULT_THRESHOLD_CHARS = 3000;

export const CONVERGENCE_SIGNALS = [
  '就这么定', '结论是', '需求定版', '按这个做', '就按这个', '按此执行',
  '最终方案', '已经确定', '确定了', '定版', '拍板', '开始拆分', '开始执行',
  "let's go with", 'lets go with', 'final decision', 'conclusion is',
  'settled on', 'go ahead with this', 'decided:', 'we decided',
];

const EXPLORATORY_SIGNALS = [
  '讨论', '探讨', '你觉得', '怎么办', '选哪个', '要不要', '还是说',
  '方案', '对比一下', '有什么想法', '不确定', '再想想',
  'discuss', 'explore', 'which option', 'should we', 'what do you think',
  'not sure', 'options',
];

const INDEPENDENCE_SIGNALS = [
  '独立', '分别', '各自', '互不依赖', '互不影响', '并行',
  'independent', 'separately', 'in parallel',
];

const DEPENDENCY_RE = /依赖|基于|在第.+完成后|先.+再|depends on|based on|after task/i;

const FILE_RE = /(?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|jsx|ts|tsx|html|css|json|md|py|go|rs|java|c|cpp|h|sh|ya?ml|toml)\b/g;

const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

const r1 = n => +(+n || 0).toFixed(1);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function contentText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object') return part.text || part.content || '';
      return '';
    }).filter(Boolean).join('\n');
  }
  if (typeof content === 'object') return content.text || content.content || '';
  return String(content);
}

// Normalise string | { messages, text } into { text, messages, turns }.
function normalize(input) {
  if (typeof input === 'string') {
    return { text: input, messages: input ? [{ role: 'user', content: input }] : [], turns: input ? 1 : 0 };
  }
  if (!input || typeof input !== 'object') return { text: '', messages: [], turns: 0 };
  const messages = Array.isArray(input.messages) ? input.messages : [];
  const parts = messages.map(m => contentText(m && m.content)).filter(Boolean);
  const extra = typeof input.text === 'string' ? input.text : '';
  if (extra && !parts.includes(extra)) parts.push(extra);
  const userTurns = messages.filter(m => !m || !m.role || m.role === 'user').length;
  return {
    text: parts.join('\n\n'),
    messages,
    turns: messages.length ? (userTurns || messages.length) : (extra ? 1 : 0),
  };
}

// Lines that start a numbered / bulleted / headed item.
const ITEM_START_RE = /^\s*(?:(?:\d{1,3})\s*[.、)）:：]|[-*•]\s+|#{1,4}\s+|第[一二三四五六七八九十\d]+[项条步、.：:]|[一二三四五六七八九十]+[、.：:])\s*/;

function countNumberedItems(text) {
  let n = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\s*(?:\d{1,3}\s*[.、)）]|第[一二三四五六七八九十\d]+[项条步]|[一二三四五六七八九十]+[、.])/.test(line)) n++;
  }
  return n;
}

function findSignals(text, phrases) {
  const lower = text.toLowerCase();
  return phrases.filter(p => lower.includes(p.toLowerCase()));
}

function detectType(text, opts = {}) {
  if (opts.type === 'text' || opts.type === 'code') return opts.type;
  const files = new Set(text.match(FILE_RE) || []);
  const codeHints = (text.match(/模块|组件|函数|接口|代码|module|component|function|refactor|重构/g) || []).length;
  return (files.size >= 2 || (files.size >= 1 && codeHints >= 1) || codeHints >= 3) ? 'code' : 'text';
}

function collectSignals(input, opts = {}) {
  const { text, messages, turns } = normalize(input);
  const thresholdChars = opts.thresholdChars ?? opts.longChars ?? opts.threshold
    ?? (input && typeof input === 'object' ? input.thresholdChars : undefined)
    ?? DEFAULT_THRESHOLD_CHARS;
  const files = [...new Set(text.match(FILE_RE) || [])];
  const convergenceSignals = findSignals(text, CONVERGENCE_SIGNALS);
  const exploratorySignals = findSignals(text, EXPLORATORY_SIGNALS);
  const questions = (text.match(/[?？]/g) || []).length;
  const dependencyMentions = (text.match(new RegExp(DEPENDENCY_RE.source, 'gi')) || []).length;
  const independenceSignals = findSignals(text, INDEPENDENCE_SIGNALS);
  const paragraphs = text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean).length;
  return {
    text,
    signals: {
      chars: text.length,
      numberedItems: countNumberedItems(text),
      turns,
      messages: messages.length,
      paragraphs,
      questions,
      files,
      fileCount: files.length,
      type: detectType(text, opts),
      thresholdChars,
      longSingle: turns <= 1 && text.length > thresholdChars,
      convergence: convergenceSignals.length > 0,
      convergenceSignals,
      exploratory: exploratorySignals.length > 0 || questions >= 2,
      exploratorySignals,
      dependencyMentions,
      independent: independenceSignals.length > 0 || dependencyMentions === 0,
      independenceSignals,
    },
  };
}

// ---- short tasks stay in the main conversation ---------------------------
//
// Fixed sub-sessions each own one module/subtask for its whole lifetime.
// Single-turn Q&A, look-up-one-line jobs and no-tool short work belong in
// the main conversation: never split them out, never pad rounds to fill a
// sub-session.

const TOOL_NEED_RE = /运行|执行|安装|部署|修改文件|编辑文件|写代码|开发|实现|重构|测试|构建|run|execute|install|deploy|implement|refactor|build|edit (?:the )?file/i;
const LOOKUP_RE = /查一下|查一查|看一下|第几行|哪一行|是什么|什么意思|解释一下|翻译|look up|which line|what is|what does|explain|translate/i;

export function classifyShortTask(input, opts = {}) {
  const { text, signals: s } = collectSignals(input, opts);
  const toolsDeclared = Array.isArray(input && input.tools) && input.tools.length > 0;
  const numbered = s.numberedItems;
  let kind = null;
  if (text.trim() && s.turns <= 1 && numbered <= 1 && s.fileCount <= 1) {
    if (LOOKUP_RE.test(text) && s.chars <= 400) kind = 'single-line-lookup';
    else if (!toolsDeclared && !TOOL_NEED_RE.test(text) && s.chars <= 240) kind = 'no-tool-short';
    else if (s.questions <= 1 && s.chars <= 160) kind = 'single-turn-qa';
  }
  const reasons = {
    'single-turn-qa': ['单轮问答并入主会话，不单独开子会话', 'Single-turn Q&A stays in the main conversation; no separate sub-session'],
    'single-line-lookup': ['只查一行/单个事实的短活并入主会话，不单独开子会话', 'A look-up-one-line short task stays in the main conversation; no separate sub-session'],
    'no-tool-short': ['不用工具的短活并入主会话，不单独开子会话，也不凑轮数', 'A no-tool short task stays in the main conversation; no separate sub-session and no padded rounds'],
  };
  return {
    short: !!kind,
    kind,
    stayInMain: !!kind,
    reason: kind ? reasons[kind][0] : '',
    reasonEn: kind ? reasons[kind][1] : '',
    signals: { chars: s.chars, turns: s.turns, numberedItems: numbered, questions: s.questions, toolsDeclared },
  };
}

export function detectSplitMode(input, opts = {}) {
  const { signals } = collectSignals(input, opts);
  const s = signals;
  const shortTask = classifyShortTask(input, opts);
  let mode = 'none';
  let reason = '内容较短或子任务不明确，暂不需要拆分';
  let reasonEn = 'The content is short or the subtasks are not clear yet, so splitting is not needed for now';

  const splittableUnits = Math.max(s.numberedItems, s.fileCount);
  const directShape = s.longSingle && splittableUnits >= 3;
  const convergedShape = s.convergence && s.turns >= 2
    && (splittableUnits >= 2 || s.paragraphs >= 3 || s.chars >= 800);
  const discussShape = s.turns >= 2 && !s.convergence
    && (s.exploratory || s.questions >= 1)
    && (s.chars >= 200 || s.numberedItems >= 2 || s.turns >= 3);

  if (directShape) {
    mode = 'direct';
    reason = `单条内容较长（${s.chars} 字），包含 ${splittableUnits} 个可分辨的子任务${s.independent ? '，且未见明显相互依赖' : '，依赖关系可在拆分预览中标注顺序'}，可直接拆分`;
    reasonEn = `A single long request (${s.chars} chars) with ${splittableUnits} distinguishable subtasks${s.independent ? ' and no clear interdependence' : '; dependencies can be ordered in the split preview'}, so it can be split directly`;
  } else if (convergedShape) {
    mode = 'direct';
    reason = '多轮讨论已出现收敛信号，结论趋于确定，可按已定内容拆分执行';
    reasonEn = 'The discussion shows convergence signals and the conclusion looks settled, so it can now be split for execution';
  } else if (discussShape) {
    mode = 'discuss-first';
    reason = '多轮探索中，结论尚未确定，建议先讨论收敛后再拆分';
    reasonEn = 'This is still a multi-turn exploration without a settled conclusion; discussing first and splitting after convergence is suggested';
  } else if (s.convergence && splittableUnits >= 3 && s.chars > s.thresholdChars) {
    mode = 'direct';
    reason = '已出现收敛信号且子任务数量明确，可直接拆分';
    reasonEn = 'Convergence signals are present and the subtasks are clear, so it can be split directly';
  }

  if (mode === 'none' && shortTask.short) { reason = shortTask.reason; reasonEn = shortTask.reasonEn; }
  return { mode, ready: mode === 'direct', reason, reasonEn, signals, shortTask };
}

// ---- splitting -----------------------------------------------------------

function cleanTitle(line, fallback) {
  const t = String(line || '')
    .replace(ITEM_START_RE, '')
    .replace(/[*`#]/g, '')
    .trim()
    .split(/[。；;]/)[0]
    .trim();
  if (!t) return fallback;
  return t.length > 42 ? t.slice(0, 42) + '…' : t;
}

// Split by numbered / bulleted / headed items; returns { preamble, items }.
function splitByItems(text) {
  const lines = text.split(/\r?\n/);
  const preambleLines = [];
  const items = [];
  let current = null;
  for (const line of lines) {
    if (ITEM_START_RE.test(line) && line.trim().length > 2) {
      current = [line];
      items.push(current);
    } else if (current) {
      current.push(line);
    } else {
      preambleLines.push(line);
    }
  }
  return {
    preamble: preambleLines.join('\n').trim(),
    items: items.map(ls => ls.join('\n').trim()).filter(Boolean),
  };
}

function splitByParagraphs(text) {
  const paras = text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  if (paras.length >= 2) return { preamble: '', items: paras };
  // One long block: chunk by sentences into roughly even pieces.
  const sentences = text.split(/(?<=[。！？.!?])\s*/).map(s => s.trim()).filter(Boolean);
  if (sentences.length < 2) return { preamble: '', items: text.trim() ? [text.trim()] : [] };
  const target = Math.max(400, Math.ceil(text.length / Math.min(6, Math.ceil(text.length / 800))));
  const items = [];
  let buf = '';
  for (const sen of sentences) {
    if (buf && buf.length + sen.length > target) { items.push(buf); buf = sen; }
    else buf += sen;
  }
  if (buf) items.push(buf);
  return { preamble: '', items };
}

// Group segments by the file / module they mention (code tasks).
function splitByFileOrModule(text) {
  const segments = text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  const groups = new Map(); // key -> { title, parts }
  const preamble = [];
  const moduleRe = /(?:模块|组件|module|component)\s*[:：]?\s*([A-Za-z][\w-]*|[\u4e00-\u9fff]{2,12})/i;
  for (const seg of segments) {
    const file = (seg.match(FILE_RE) || [])[0];
    const mod = !file && seg.match(moduleRe);
    const key = file || (mod && mod[1]);
    if (!key) { preamble.push(seg); continue; }
    if (!groups.has(key)) groups.set(key, { title: key, parts: [] });
    groups.get(key).parts.push(seg);
  }
  if (groups.size < 2) return null;
  return {
    preamble: preamble.join('\n\n'),
    items: [...groups.values()].map(g => g.parts.join('\n\n')),
    titles: [...groups.values()].map(g => g.title),
  };
}

function parseRefNumber(token) {
  if (!token) return null;
  const digits = token.match(/\d+/);
  if (digits) return parseInt(digits[0], 10);
  for (const ch of token) if (CN_NUM[ch]) return CN_NUM[ch];
  return null;
}

function dependenciesFor(content, index, subtasksMeta) {
  const deps = new Set();
  const addRef = token => {
    const n = parseRefNumber(token);
    if (n && n >= 1 && n <= subtasksMeta.length && n - 1 !== index) deps.add(subtasksMeta[n - 1].id);
  };
  for (const m of content.matchAll(/(?:依赖|基于|在|先完成|先做|完成)\s*第\s*([一二三四五六七八九十\d]+)\s*[项条步个]?/g)) addRef(m[1]);
  for (const m of content.matchAll(/(?:depends on|based on|after)\s+(?:task\s*)?#?(\d+)/gi)) addRef(m[1]);
  // 依赖 <file/module/title keyword> pointing at another subtask.
  if (/依赖|基于|depends on|based on/i.test(content)) {
    subtasksMeta.forEach((meta, i) => {
      if (i === index) return;
      const keys = [meta.file, meta.title].filter(k => k && k.length >= 3);
      if (keys.some(k => content.includes(k))) deps.add(meta.id);
    });
  }
  // Generic sequencing language with no explicit target: previous subtask.
  const genericSeq = /(?:依赖|基于)(?:上|前|之)?(?:一|面|述)?(?:项|条|步|个|任务|结果|结论)?/.test(content)
    || /先[^，。；\n]{1,40}再/.test(content)
    || /上一(?:项|条|步|个)/.test(content);
  if (genericSeq && deps.size === 0 && index > 0) deps.add(subtasksMeta[index - 1].id);
  return [...deps];
}

// ---- fixed scope, dedupe, overlap ----------------------------------------
//
// Parallel sub-sessions must own non-overlapping scope. Identical prompts
// are never fanned out to several sessions: duplicates merge into one.
// Same file/module scope merges too; looser topic overlap is warned about
// in the preview so the user can confirm with eyes open.

const MODULE_RE = /(?:模块|组件|module|component)\s*[:：]?\s*([A-Za-z][\w-]*|[\u4e00-\u9fff]{2,12})/gi;

export function scopeOf(content, title = '') {
  const text = `${title}\n${content || ''}`;
  const files = [...new Set(text.match(FILE_RE) || [])];
  const modules = [...new Set([...text.matchAll(MODULE_RE)].map(m => m[1]))];
  const keywords = [...new Set((String(title || '').match(/[\u4e00-\u9fff]{2,6}|[A-Za-z][\w-]{2,}/g) || [])
    .filter(w => !/子任务|完成|subtask|complete/i.test(w)))].slice(0, 8);
  return { files, modules, keywords };
}

function normalizeForDedupe(content) {
  return String(content || '')
    .replace(ITEM_START_RE, '')
    .toLowerCase()
    .replace(/[\s，。；：、,.!?！？;:'"“”‘’()（）【】[\]{}<>《》\-—_*`#]+/g, '');
}

function tokenSet(content) {
  const norm = normalizeForDedupe(content);
  const tokens = new Set(norm.match(/[\u4e00-\u9fff]{2}|[a-z][a-z0-9-]{2,}/g) || []);
  return tokens;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const t of a) if (b.has(t)) hit++;
  return hit / (a.size + b.size - hit);
}

// Merge duplicate / same-scope items; warn on remaining topic overlap.
// Input items: [{title, content}]. Returns { items, merged, overlaps }.
export function dedupeAndCheckOverlap(items) {
  const merged = [];
  const kept = [];
  for (const item of items) {
    const norm = normalizeForDedupe(item.content);
    const tokens = tokenSet(item.content);
    const scope = scopeOf(item.content, item.title);
    const dupOf = kept.find(k => norm && (k.norm === norm || jaccard(k.tokens, tokens) >= 0.92));
    if (dupOf) {
      merged.push({ title: item.title, into: dupOf.item.title, kind: 'duplicate',
        note: '与已有子任务内容相同或近乎相同，已合并，不重复派发到多个会话',
        noteEn: 'Identical or near-identical to an existing subtask; merged instead of being sent to multiple sessions' });
      continue;
    }
    const sameScope = kept.find(k =>
      scope.files.some(f => k.scope.files.includes(f))
      || scope.modules.some(m => k.scope.modules.includes(m)));
    if (sameScope) {
      sameScope.item.content += `\n\n${item.content}`;
      sameScope.scope = scopeOf(sameScope.item.content, sameScope.item.title);
      sameScope.norm = normalizeForDedupe(sameScope.item.content);
      sameScope.tokens = tokenSet(sameScope.item.content);
      merged.push({ title: item.title, into: sameScope.item.title, kind: 'same-scope',
        note: '与已有子任务范围重叠（同一文件/模块），已合并为一个固定子会话',
        noteEn: 'Scope overlaps an existing subtask (same file/module); merged into one fixed sub-session' });
      continue;
    }
    kept.push({ item: { ...item }, norm, tokens, scope });
  }
  const overlaps = [];
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      const a = kept[i], b = kept[j];
      const sharedKeywords = a.scope.keywords.filter(k => b.scope.keywords.includes(k));
      const bigrams = t => new Set([...String(t).replace(/[\s，。；：、,.!?！？;:'"“”‘’()（）]+/g, '')]
        .slice(0, -1).map((c, i, arr) => c + arr[i + 1]));
      const sim = jaccard(bigrams(a.item.title), bigrams(b.item.title));
      const topicOf = t => String(t).split(/[：:，,。；;]/)[0].replace(/\s+/g, '').slice(0, 4);
      const sameTopic = topicOf(a.item.title).length >= 4 && topicOf(a.item.title) === topicOf(b.item.title);
      if (sharedKeywords.length >= 2 || sim >= 0.35 || sameTopic) {
        overlaps.push({ a: a.item.title, b: b.item.title, shared: sharedKeywords,
          note: '主题范围可能重叠，确认拆分前请核对边界；并行会话范围应互不重叠',
          noteEn: 'Topic scope may overlap; check the boundary before confirming. Parallel sessions should not overlap' });
      }
    }
  }
  return { items: kept.map(k => k.item), merged, overlaps };
}

// Is a follow-up request inside a fixed sub-session's scope? Out-of-scope
// work goes back to the main conversation instead of widening the session.
export function checkScope(subtask, requestText) {
  const scope = (subtask && subtask.scope) || scopeOf(subtask && subtask.content, subtask && subtask.title);
  const text = String(requestText || '');
  const files = [...new Set(text.match(FILE_RE) || [])];
  const foreignFiles = files.filter(f => scope.files.length && !scope.files.includes(f));
  const keywords = scope.keywords || [];
  const hits = keywords.filter(k => text.includes(k));
  const inScope = !foreignFiles.length && (hits.length > 0 || files.some(f => scope.files.includes(f)) || !keywords.length);
  return {
    inScope,
    foreignFiles,
    matched: hits,
    note: inScope ? '在该子会话固定职责范围内' : '超出该子会话固定职责范围，建议回主会话处理，不要扩大子会话范围',
    noteEn: inScope ? 'Within this sub-session\'s fixed responsibility' : 'Outside this sub-session\'s fixed responsibility; handle it in the main conversation instead of widening the session',
  };
}

const DEFAULT_SHARED_PREFIX = '背景与共同要求见主对话已确定的内容；请只完成本子任务，输出可直接汇总的结果。\nShared context is as settled in the main conversation; complete only this subtask and return a result that can be summarised directly.';

export function splitPreview(input, opts = {}) {
  const detection = detectSplitMode(input, opts);
  const { text } = normalize(input);
  const type = detectType(text, opts);

  let split = null;
  if (type === 'code') split = splitByFileOrModule(text);
  if (!split || split.items.length < 2) {
    const byItems = splitByItems(text);
    split = byItems.items.length >= 2 ? byItems : splitByParagraphs(text);
  }
  const items = split.items.length ? split.items : (text.trim() ? [text.trim()] : []);

  const sharedPrefix = typeof opts.sharedPrefix === 'string' && opts.sharedPrefix
    ? opts.sharedPrefix
    : (split.preamble || DEFAULT_SHARED_PREFIX);

  const titled = items.map((content, i) => {
    const firstLine = content.split(/\r?\n/).find(l => l.trim()) || '';
    return { title: (split.titles && split.titles[i]) || cleanTitle(firstLine, `子任务 ${i + 1}`), content };
  });
  // Duplicates and same-scope items merge: the same prompt is never sent
  // to several sessions, and parallel scope stays non-overlapping.
  const { items: deduped, merged, overlaps } = dedupeAndCheckOverlap(titled);

  const meta = deduped.map((item, i) => ({
    id: `task-${i + 1}`,
    title: item.title,
    file: (item.content.match(FILE_RE) || [])[0] || null,
    content: item.content,
  }));

  const subtasks = meta.map((m, i) => {
    const scope = scopeOf(m.content, m.title);
    return {
      id: m.id,
      title: m.title,
      titleEn: /^[\x00-\x7f…]+$/.test(m.title) ? m.title : `Subtask ${i + 1}`,
      goal: type === 'code' && m.file
        ? `完成 ${m.file} 相关的子任务：${m.title}`
        : `完成子任务：${m.title}`,
      goalEn: type === 'code' && m.file
        ? `Complete the subtask related to ${m.file}`
        : `Complete subtask ${i + 1}`,
      content: m.content,
      dependsOn: dependenciesFor(m.content, i, meta),
      scope,
      // Fixed responsibility: this sub-session owns only this item for its
      // whole lifetime; out-of-scope work returns to the main conversation.
      responsibility: {
        name: m.title,
        scope: [...scope.files, ...scope.modules],
        fixed: true,
        status: 'pending',
        note: '固定职责：只完成这一项的开发和完善；范围外事项回主会话',
        noteEn: 'Fixed responsibility: develop and refine only this item; out-of-scope work returns to the main conversation',
      },
    };
  });

  // Heuristic estimate, for reference only. Cache saving: the shared prefix
  // is sent with every subtask but can be read from cache after the first
  // (assumed cached reads cost about 10% of full input). Cost saving:
  // compared with resending the full context on every sequential round in
  // the main conversation, discounted conservatively and capped.
  const n = subtasks.length;
  const sharedChars = sharedPrefix.length;
  const bodyChars = subtasks.reduce((sum, t) => sum + t.content.length, 0);
  let cacheSavingPct = 0;
  let costSavingPct = 0;
  if (n > 1) {
    cacheSavingPct = r1(clamp(((n - 1) * sharedChars * 0.9) / Math.max(1, n * sharedChars + bodyChars) * 100, 0, 90));
    const baseline = n * (sharedChars + bodyChars);
    const splitCost = sharedChars + 0.1 * (n - 1) * sharedChars + bodyChars;
    costSavingPct = r1(clamp((1 - splitCost / Math.max(1, baseline)) * 100 * 0.7, 0, 60));
  }

  return {
    mode: detection.mode,
    ready: detection.ready,
    type,
    reason: detection.reason,
    reasonEn: detection.reasonEn,
    signals: detection.signals,
    shortTask: detection.shortTask,
    subtasks,
    merged,
    overlaps,
    sharedPrefix,
    estimated: {
      cacheSavingPct,
      costSavingPct,
      note: '估算假设共享前缀在首个子任务后可命中缓存、且与主对话逐轮重发完整上下文相比；实际以服务商计费为准，仅供参考',
      noteEn: 'Estimated assuming the shared prefix is cached after the first subtask and compared with resending the full context each round in the main conversation; actual billing depends on the provider, for reference only',
    },
  };
}

// ---- request bundle (export only, never sent automatically) --------------

export function buildSubtaskRequests(preview, opts = {}) {
  const subtasks = Array.isArray(preview) ? preview : (preview && preview.subtasks) || [];
  const sharedPrefix = (!Array.isArray(preview) && preview && preview.sharedPrefix) || DEFAULT_SHARED_PREFIX;
  const model = opts.model ?? (!Array.isArray(preview) && preview && preview.model) ?? 'default';
  return subtasks.map(t => ({
    id: t.id,
    title: t.title,
    dependsOn: Array.isArray(t.dependsOn) ? [...t.dependsOn] : [],
    responsibility: t.responsibility || null,
    scope: t.scope || null,
    model,
    messages: [
      { role: 'system', content: sharedPrefix },
      {
        role: 'user',
        content: [
          `子任务：${t.title}`,
          '固定职责：本子会话只完成这一项的开发和完善，范围外事项回主会话处理，不要扩大范围，也不要凑轮数。',
          t.goal ? `目标：${t.goal}` : '',
          t.dependsOn && t.dependsOn.length ? `依赖：${t.dependsOn.join('、')}（请在其结果基础上完成）` : '',
          '',
          t.content || '',
          '',
          '请只完成本子任务并输出可直接汇总的结果。',
          'Complete only this subtask and return a result that can be summarised directly.',
        ].filter(line => line !== '').join('\n'),
      },
    ],
  }));
}

// JSON-serialisable package a caller may save or hand to another runner.
// Building it sends nothing.
export function toRequestBundle(preview, opts = {}) {
  return {
    kind: 'agent-gateway/splitter-requests',
    version: 1,
    mode: (!Array.isArray(preview) && preview && preview.mode) || 'direct',
    sharedPrefix: (!Array.isArray(preview) && preview && preview.sharedPrefix) || DEFAULT_SHARED_PREFIX,
    requests: buildSubtaskRequests(preview, opts),
    note: '请求包仅供导出与人工确认，不会自动发送',
    noteEn: 'This bundle is for export and manual review only; nothing is sent automatically',
  };
}

// ---- result summary for the main conversation -----------------------------

function normalizeStatus(result) {
  const raw = String((result && result.status) || '').toLowerCase();
  if (/done|completed|complete|success|succeeded|ok|fulfilled|完成|成功/.test(raw)) return 'done';
  if (/failed|failure|error|rejected|失败|错误/.test(raw)) return 'failed';
  if (/running|in[-_ ]?progress|进行中/.test(raw)) return 'running';
  if (/pending|queued|waiting|待处理|等待/.test(raw)) return 'pending';
  const text = result && (result.text ?? result.content ?? result.output ?? result.result);
  if (result && result.error) return 'failed';
  return text ? 'done' : 'pending';
}

export function summarizeResults(results = []) {
  const list = Array.isArray(results) ? results : [];
  const items = list.map((r, i) => {
    const text = String((r && (r.text ?? r.content ?? r.output ?? r.result)) || '');
    const status = normalizeStatus(r || {});
    const excerptSource = text || String((r && r.error) || '');
    return {
      id: (r && r.id) || `task-${i + 1}`,
      title: (r && r.title) || `子任务 ${i + 1}`,
      status,
      chars: text.length,
      excerpt: excerptSource.replace(/\s+/g, ' ').trim().slice(0, 120),
    };
  });
  const total = items.length;
  const done = items.filter(i => i.status === 'done').length;
  const failed = items.filter(i => i.status === 'failed').length;
  const running = items.filter(i => i.status === 'running').length;
  const pending = items.filter(i => i.status === 'pending').length;
  const doneTitles = items.filter(i => i.status === 'done').map(i => i.title);
  const failedTitles = items.filter(i => i.status === 'failed').map(i => i.title);

  let summary = `共 ${total} 个子任务，完成 ${done} 个，失败 ${failed} 个`;
  if (running) summary += `，进行中 ${running} 个`;
  if (pending) summary += `，待处理 ${pending} 个`;
  summary += '。';
  if (doneTitles.length) summary += `已完成：${doneTitles.join('、')}。`;
  if (failedTitles.length) summary += `未完成：${failedTitles.join('、')}，可在主对话中决定重试或调整。`;

  let summaryEn = `${total} subtask(s) in total: ${done} done, ${failed} failed`;
  if (running) summaryEn += `, ${running} running`;
  if (pending) summaryEn += `, ${pending} pending`;
  summaryEn += '.';
  const failedIds = items.filter(i => i.status === 'failed').map(i => i.id);
  if (failedIds.length) summaryEn += ` Not completed: ${failedIds.join(', ')}; retrying or adjusting can be decided in the main conversation.`;

  return { total, done, failed, running, pending, summary, summaryEn, items };
}
