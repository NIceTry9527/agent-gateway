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

export function detectSplitMode(input, opts = {}) {
  const { signals } = collectSignals(input, opts);
  const s = signals;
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

  return { mode, ready: mode === 'direct', reason, reasonEn, signals };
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

  const meta = items.map((content, i) => {
    const file = (content.match(FILE_RE) || [])[0] || null;
    const firstLine = content.split(/\r?\n/).find(l => l.trim()) || '';
    const title = (split.titles && split.titles[i])
      || cleanTitle(firstLine, `子任务 ${i + 1}`);
    return { id: `task-${i + 1}`, title, file, content };
  });

  const subtasks = meta.map((m, i) => ({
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
  }));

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
    subtasks,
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
    model,
    messages: [
      { role: 'system', content: sharedPrefix },
      {
        role: 'user',
        content: [
          `子任务：${t.title}`,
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
