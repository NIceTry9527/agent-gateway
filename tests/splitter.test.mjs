// Splitter tests: local rules only, mock inputs, no network / model calls.
// Run standalone: node tests/splitter.test.mjs
import assert from 'node:assert';
import {
  detectSplitMode, splitPreview, buildSubtaskRequests,
  toRequestBundle, summarizeResults, DEFAULT_THRESHOLD_CHARS,
} from '../src/splitter.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };

const filler = (n, seed = '背景说明与共同要求，需要完整保留以便各子任务共享。') =>
  seed.repeat(Math.ceil(n / seed.length)).slice(0, n);

// One long request with 4 numbered, separable items.
const longDirect = [
  '请完成以下四部分内容，各部分分别独立完成。',
  filler(900),
  `1. 市场分析：${filler(800, '分析市场规模、主要参与者与变化趋势，并给出数据来源。')}`,
  `2. 用户访谈整理：${filler(800, '整理访谈记录，提炼高频问题与典型原话。')}`,
  `3. 方案对比：${filler(800, '对比三个候选方案的成本、周期与风险。')}`,
  `4. 结论与建议：${filler(800, '汇总前文要点，给出可执行的建议清单。')}`,
].join('\n\n');

// Multi-turn exploration, nothing settled yet.
const discussion = {
  messages: [
    { role: 'user', content: '我在想这个功能怎么做，你觉得是做成独立页面还是弹窗？方案各有什么取舍？' },
    { role: 'assistant', content: '两种方案都可以讨论：独立页面空间大，弹窗打断感强。' },
    { role: 'user', content: '还是不确定，要不要先看看竞品？怎么办，选哪个更合适？' },
    { role: 'assistant', content: '可以先对比一下再决定。' },
    { role: 'user', content: '再想想数据结构的问题，这个也还没定，继续探讨一下。' },
  ],
};

// Same discussion, now converged with numbered work.
const converged = {
  messages: [
    ...discussion.messages,
    { role: 'user', content: '结论是做独立页面，需求定版，就这么定，按这个做：\n1. 页面布局与导航\n2. 数据结构与接口\n3. 列表与筛选交互\n4. 空状态与错误提示' },
  ],
};

check('detect: 单条超长+多编号+独立 -> direct', () => {
  const d = detectSplitMode(longDirect);
  assert.equal(d.mode, 'direct');
  assert.equal(d.ready, true);
  assert.ok(d.signals.chars > DEFAULT_THRESHOLD_CHARS, d.signals.chars);
  assert.ok(d.signals.numberedItems >= 3, d.signals.numberedItems);
  assert.equal(d.signals.turns, 1);
  assert.equal(d.signals.independent, true);
  assert.ok(d.reason && d.reasonEn);
  assert.ok(!/[\u4e00-\u9fff]/.test(d.reasonEn), d.reasonEn);
});

check('detect: 多轮探索未定 -> discuss-first', () => {
  const d = detectSplitMode(discussion);
  assert.equal(d.mode, 'discuss-first');
  assert.equal(d.ready, false);
  assert.ok(d.signals.turns >= 2);
  assert.equal(d.signals.convergence, false);
  assert.equal(d.signals.exploratory, true);
});

check('detect: 收敛信号出现后 discuss-first -> direct/ready', () => {
  const d = detectSplitMode(converged);
  assert.equal(d.signals.convergence, true);
  assert.ok(d.signals.convergenceSignals.length >= 2, d.signals.convergenceSignals);
  assert.equal(d.mode, 'direct');
  assert.equal(d.ready, true);
});

check('detect: 短内容 -> none; 空输入 -> none', () => {
  assert.equal(detectSplitMode('帮我改一句话').mode, 'none');
  assert.equal(detectSplitMode('').mode, 'none');
  assert.equal(detectSplitMode(null).mode, 'none');
  assert.equal(detectSplitMode({ messages: [] }).mode, 'none');
});

check('detect: 阈值可配 (thresholdChars)', () => {
  const text = '说明。\n1. 第一部分内容展开\n2. 第二部分内容展开\n3. 第三部分内容展开';
  assert.equal(detectSplitMode(text).mode, 'none');
  const d = detectSplitMode(text, { thresholdChars: 10 });
  assert.equal(d.mode, 'direct');
  assert.equal(d.signals.thresholdChars, 10);
});

check('detect: {text} 与 messages 两种输入形态', () => {
  assert.equal(detectSplitMode({ text: longDirect }).mode, 'direct');
  const d = detectSplitMode({ messages: [{ role: 'user', content: longDirect }] });
  assert.equal(d.mode, 'direct');
  assert.equal(d.signals.messages, 1);
});

check('preview: 文字按编号主题拆 + 前言作 sharedPrefix', () => {
  const p = splitPreview(longDirect);
  assert.equal(p.mode, 'direct');
  assert.equal(p.ready, true);
  assert.equal(p.type, 'text');
  assert.equal(p.subtasks.length, 4);
  assert.deepEqual(p.subtasks.map(t => t.id), ['task-1', 'task-2', 'task-3', 'task-4']);
  assert.ok(p.subtasks[0].title.includes('市场分析'), p.subtasks[0].title);
  assert.ok(p.subtasks.every(t => t.goal && t.content && Array.isArray(t.dependsOn)));
  assert.ok(p.sharedPrefix.includes('四部分内容'), p.sharedPrefix.slice(0, 60));
  assert.ok(!p.subtasks[0].content.includes('四部分内容'));
});

check('preview: 无编号时按段落拆', () => {
  const text = [
    '第一段讨论背景与目标，说明为什么要做这件事以及期望的结果。',
    '第二段梳理现有流程，指出其中耗时最长的几个环节。',
    '第三段给出改进设想，并列出需要验证的假设。',
  ].join('\n\n');
  const p = splitPreview(text);
  assert.equal(p.subtasks.length, 3);
  assert.ok(p.subtasks[1].content.includes('第二段'));
  assert.ok(p.sharedPrefix.length > 0); // default shared prefix
});

check('preview: opts.sharedPrefix 优先于自动提取', () => {
  const p = splitPreview(longDirect, { sharedPrefix: '共同背景：产品为本地工具。' });
  assert.equal(p.sharedPrefix, '共同背景：产品为本地工具。');
});

check('preview: 编程按文件拆', () => {
  const text = [
    '请分别修改下面三个文件，互不依赖。',
    'src/auth.mjs：登录校验改为统一入口，补充过期处理。',
    'src/billing.mjs：费用明细增加缓存读取一行。',
    'src/panel.html：面板增加语言切换按钮与字典。',
  ].join('\n\n');
  const p = splitPreview(text, { type: 'code' });
  assert.equal(p.type, 'code');
  assert.equal(p.subtasks.length, 3);
  assert.deepEqual(p.subtasks.map(t => t.title),
    ['src/auth.mjs', 'src/billing.mjs', 'src/panel.html']);
  assert.ok(p.subtasks[1].goal.includes('src/billing.mjs'));
  assert.ok(p.sharedPrefix.includes('三个文件'));
});

check('preview: 编程按模块拆 (自动识别 type)', () => {
  const text = [
    '模块 auth：处理登录与会话。',
    '模块 billing：处理费用汇总。',
    '模块 panel：处理界面展示。',
  ].join('\n\n');
  const p = splitPreview(text);
  assert.equal(p.type, 'code');
  assert.equal(p.subtasks.length, 3);
  assert.deepEqual(p.subtasks.map(t => t.title), ['auth', 'billing', 'panel']);
});

check('preview: 依赖标注 (基于第X / 依赖第X)', () => {
  const text = [
    '1. 整理原始数据并输出清洗后的表格',
    '2. 基于第1项的结果做统计分析',
    '3. 依赖第2项的结论撰写报告',
    '4. 独立校对术语表',
  ].join('\n');
  const p = splitPreview(text);
  assert.deepEqual(p.subtasks[0].dependsOn, []);
  assert.deepEqual(p.subtasks[1].dependsOn, ['task-1']);
  assert.deepEqual(p.subtasks[2].dependsOn, ['task-2']);
  assert.deepEqual(p.subtasks[3].dependsOn, []);
});

check('preview: 依赖标注 (先...再 / 英文 depends on)', () => {
  const text = [
    '1. 先确定接口字段',
    '2. 先等接口字段定下来再写前端调用',
    '3. Write the docs, depends on task 2',
  ].join('\n');
  const p = splitPreview(text);
  assert.deepEqual(p.subtasks[1].dependsOn, ['task-1']);
  assert.deepEqual(p.subtasks[2].dependsOn, ['task-2']);
});

check('preview: estimated 双语 note 与合理区间', () => {
  const p = splitPreview(longDirect);
  const e = p.estimated;
  assert.ok(e.cacheSavingPct >= 0 && e.cacheSavingPct <= 90, e);
  assert.ok(e.costSavingPct > 0 && e.costSavingPct <= 60, e);
  assert.ok(e.note.includes('仅供参考'));
  assert.ok(e.noteEn.includes('for reference only'));
  assert.ok(!/[\u4e00-\u9fff]/.test(e.noteEn));
  const single = splitPreview('只有一件事');
  assert.equal(single.estimated.cacheSavingPct, 0);
  assert.equal(single.estimated.costSavingPct, 0);
});

check('preview: discuss-first 仍可预览但 ready=false', () => {
  const p = splitPreview(discussion);
  assert.equal(p.mode, 'discuss-first');
  assert.equal(p.ready, false);
  const p2 = splitPreview(converged);
  assert.equal(p2.mode, 'direct');
  assert.equal(p2.ready, true);
  assert.ok(p2.subtasks.length >= 4, p2.subtasks.length);
});

check('requests: 请求包形状 (system=sharedPrefix, model 可配, 可 JSON 导出)', () => {
  const p = splitPreview(longDirect);
  const reqs = buildSubtaskRequests(p, { model: 'mock-model' });
  assert.equal(reqs.length, p.subtasks.length);
  for (const [i, r] of reqs.entries()) {
    assert.equal(r.id, p.subtasks[i].id);
    assert.equal(r.model, 'mock-model');
    assert.deepEqual(r.messages[0], { role: 'system', content: p.sharedPrefix });
    assert.equal(r.messages[1].role, 'user');
    assert.ok(r.messages[1].content.includes(p.subtasks[i].title));
    assert.ok(Array.isArray(r.dependsOn));
  }
  const roundTrip = JSON.parse(JSON.stringify(reqs));
  assert.deepEqual(roundTrip, reqs);
  assert.equal(buildSubtaskRequests(p)[0].model, 'default');
});

check('requests: toRequestBundle 导出包不自动发送的说明双语', () => {
  const bundle = toRequestBundle(splitPreview(longDirect), { model: 'm1' });
  assert.equal(bundle.kind, 'agent-gateway/splitter-requests');
  assert.equal(bundle.requests.length, 4);
  assert.ok(bundle.note.includes('不会自动发送'));
  assert.ok(bundle.noteEn.includes('nothing is sent automatically'));
  assert.ok(!/[\u4e00-\u9fff]/.test(bundle.noteEn));
});

check('summarize: 完成/失败/待处理混合汇总', () => {
  const s = summarizeResults([
    { id: 'task-1', title: '市场分析', status: 'done', text: '规模约 X，趋势向上。' },
    { id: 'task-2', title: '访谈整理', status: 'failed', error: 'mock error' },
    { id: 'task-3', title: '方案对比', status: 'pending' },
    { id: 'task-4', title: '结论', text: '建议先做 A。' }, // text implies done
  ]);
  assert.equal(s.total, 4);
  assert.equal(s.done, 2);
  assert.equal(s.failed, 1);
  assert.equal(s.pending, 1);
  assert.ok(s.summary.includes('共 4 个子任务') && s.summary.includes('市场分析'));
  assert.ok(s.summary.includes('访谈整理'));
  assert.ok(s.summaryEn.includes('4 subtask') && s.summaryEn.includes('task-2'));
  assert.ok(!/[\u4e00-\u9fff]/.test(s.summaryEn), s.summaryEn);
  assert.equal(s.items.length, 4);
  assert.equal(s.items[0].status, 'done');
  assert.ok(s.items[0].excerpt.includes('规模'));
  assert.equal(s.items[1].excerpt, 'mock error');
});

check('summarize: 空结果与状态别名', () => {
  const empty = summarizeResults([]);
  assert.deepEqual(
    { total: empty.total, done: empty.done, failed: empty.failed },
    { total: 0, done: 0, failed: 0 });
  assert.ok(empty.summary && empty.summaryEn);
  const s = summarizeResults([
    { title: 'A', status: 'completed', content: 'ok' },
    { title: 'B', status: 'error' },
    { title: 'C', status: 'running' },
  ]);
  assert.equal(s.done, 1); assert.equal(s.failed, 1); assert.equal(s.running, 1);
  assert.equal(s.items[0].id, 'task-1');
});

check('措辞: 双语字段中性, 无贬损词', () => {
  const p = splitPreview(longDirect);
  const zh = [p.reason, p.estimated.note, summarizeResults([]).summary].join(' ');
  const en = [p.reasonEn, p.estimated.noteEn, summarizeResults([]).summaryEn].join(' ');
  assert.ok(!/偷扣|乱扣|欺诈|坑人|黑心/.test(zh));
  assert.ok(!/overcharg|scam|fraud|rip[- ]?off|cheat|steal/i.test(en));
});

console.log(`\nsplitter: ${passed} passed`);
