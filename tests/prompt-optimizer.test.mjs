import assert from 'node:assert';
import {
  PROMPT_TYPES, classifyPrompt, analyzePrompt, applyOptimization, revertOptimization,
} from '../src/prompt-optimizer.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const codes = r => r.issues.map(i => i.code);

// --- types & classification -------------------------------------------------

check('PROMPT_TYPES: 七类 id/label/labelEn 齐全', () => {
  assert.deepEqual(PROMPT_TYPES.map(t => t.id),
    ['text-polish', 'text-draft', 'text-structure', 'text-transform', 'code', 'data', 'tool']);
  assert.deepEqual(PROMPT_TYPES.map(t => t.label),
    ['润色', '出首稿', '结构性', '翻译摘要改写', '编程', '数据分析', '工具调用型']);
  for (const t of PROMPT_TYPES) assert.ok(t.labelEn && /[A-Za-z]/.test(t.labelEn), t.id);
});

check('classify: 七类各一例识别正确且有信号', () => {
  const cases = [
    ['text-polish', '请润色这段文字，改得更通顺一些'],
    ['text-draft', '写一篇关于城市绿化的首稿'],
    ['text-structure', '给季度报告列一个大纲，梳理逻辑层级'],
    ['text-transform', '把下面这篇文章翻译成英文，并做一份摘要'],
    ['code', '帮我写一个 Python 函数计算斐波那契数列'],
    ['data', '分析这份销售数据 CSV 的月度趋势和同比指标'],
    ['tool', '调用天气查询工具，参数城市=北京，期望返回温度字段'],
  ];
  for (const [type, text] of cases) {
    const r = classifyPrompt(text);
    assert.equal(r.type, type, text);
    assert.ok(r.confidence > 0.5 && r.confidence <= 1, `${type} confidence ${r.confidence}`);
    assert.ok(r.signals.length >= 1 && r.signals[0].label && r.signals[0].labelEn, type);
  }
});

check('classify: 英文提示词可识别', () => {
  assert.equal(classifyPrompt('Please polish this paragraph and proofread it').type, 'text-polish');
  assert.equal(classifyPrompt('Summarize the following article').type, 'text-transform');
  assert.equal(classifyPrompt('Debug this JavaScript function, it throws an exception').type, 'code');
});

check('classify: 无信号低置信, override 优先', () => {
  const none = classifyPrompt('帮我处理一下');
  assert.ok(none.confidence <= 0.3);
  const over = classifyPrompt('帮我处理一下', { type: 'data' });
  assert.equal(over.type, 'data');
  assert.equal(over.confidence, 1);
  assert.equal(over.signals[0].code, 'type-override');
  assert.equal(classifyPrompt('帮我处理一下', { override: 'tool' }).type, 'tool');
});

check('analyze: override 决定类型与缺失检查, 无效 override 回退分类', () => {
  const r = analyzePrompt('帮我处理一下', { type: 'data' });
  assert.equal(r.type, 'data');
  assert.equal(r.typeLabel, '数据分析');
  assert.ok(r.typeLabelEn);
  assert.equal(r.confidence, 1);
  assert.ok(codes(r).includes('data-missing-source'));
  const bad = analyzePrompt('请润色这段文字', { type: 'nope' });
  assert.equal(bad.type, 'text-polish');
});

// --- understanding score: vague / reference / conflict / missing ------------

check('analyze: 模糊动词 + 指代不清被检出, 分数低', () => {
  const r = analyzePrompt('把上面那段处理一下');
  assert.ok(codes(r).includes('vague-verb'), codes(r).join());
  assert.ok(codes(r).includes('unclear-reference'), codes(r).join());
  assert.equal(r.checks.hasVagueVerb, true);
  assert.equal(r.checks.hasUnclearReference, true);
  assert.ok(r.score < 55, `score ${r.score}`);
});

check('analyze: 有明确维度时不误报模糊, 原文在场时不误报指代', () => {
  const r = analyzePrompt('请优化一下这段文字的语气，只改语病，保留原意。\n\n【原文】\n今天天气很好，我们去公园玩了一整天，感到非常开心。');
  assert.ok(!codes(r).includes('vague-verb'), codes(r).join());
  assert.ok(!codes(r).includes('unclear-reference'), codes(r).join());
  assert.ok(r.score >= 80, `score ${r.score} ${codes(r).join()}`);
});

check('analyze: 约束冲突(简短但详细 / 篇幅区间)被检出', () => {
  const r = analyzePrompt('请简短但详细地总结这篇文章，压缩到200字以内：这是一篇介绍城市绿化背景、现状与未来计划的长文，包含多个章节和数据。');
  assert.ok(codes(r).includes('conflicting-constraints'), codes(r).join());
  assert.equal(r.checks.hasConflictingConstraints, true);
  const n = analyzePrompt('写一篇关于城市绿化的文章，至少800字，不超过300字，受众是居民，结构分三部分，素材包括访谈要点。');
  assert.ok(codes(n).includes('conflicting-length'), codes(n).join());
});

check('analyze: 输入输出未分清被检出', () => {
  const r = analyzePrompt('请润色这段文字只改语病保留原意今天天气很好我们去公园玩了一整天感到非常开心大家都说这次活动办得很好希望下次还能一起去郊外走走看看风景拍拍照把沿途的花草树木和湖边景色都记下来');
  assert.ok(codes(r).includes('input-output-mixed'), codes(r).join());
  assert.equal(r.checks.inputOutputSeparated, false);
});

check('analyze: 空提示词 0 分', () => {
  const r = analyzePrompt('');
  assert.equal(r.score, 0);
  assert.ok(codes(r).includes('empty-prompt'));
  assert.equal(analyzePrompt(null).score, 0);
});

check('analyze: 润色缺失改动幅度/保留原意/原文', () => {
  const r = analyzePrompt('润色一下');
  assert.equal(r.type, 'text-polish');
  for (const c of ['polish-missing-source', 'polish-missing-edit-scope', 'polish-missing-preserve-meaning']) {
    assert.ok(codes(r).includes(c), `${c} in ${codes(r).join()}`);
  }
  assert.ok(r.checks.missing.includes('editScope'));
  assert.equal(r.checks.typeSpecific.editScope.label, '改动幅度');
  assert.ok(r.checks.typeSpecific.editScope.labelEn);
});

check('analyze: 首稿缺失主题/受众/篇幅/结构/素材, 齐全时高分', () => {
  const bare = analyzePrompt('帮我写一篇文章');
  for (const c of ['draft-missing-topic', 'draft-missing-audience', 'draft-missing-length', 'draft-missing-structure', 'draft-missing-material']) {
    assert.ok(codes(bare).includes(c), `${c} in ${codes(bare).join()}`);
  }
  const good = analyzePrompt('写一篇首稿，主题是城市绿化，受众是社区居民，篇幅800字以内，结构分开头、主体、结尾，素材包括近三年绿化率数据和居民访谈要点。');
  assert.equal(good.type, 'text-draft');
  assert.ok(good.score >= 90, `score ${good.score} ${codes(good).join()}`);
});

check('analyze: 结构性缺失层级/逻辑顺序', () => {
  const r = analyzePrompt('给季度报告列大纲');
  assert.equal(r.type, 'text-structure');
  assert.ok(codes(r).includes('structure-missing-hierarchy'), codes(r).join());
  assert.ok(codes(r).includes('structure-missing-logic-order'), codes(r).join());
  const good = analyzePrompt('给季度报告列大纲，主题范围是营收与成本，层级到二级标题，按重要性逻辑顺序排列。');
  assert.ok(good.score >= 90, `score ${good.score} ${codes(good).join()}`);
});

check('analyze: 翻译缺目标语言/术语表, 摘要缺压缩比例', () => {
  const tr = analyzePrompt('把这段翻译一下');
  assert.equal(tr.type, 'text-transform');
  assert.ok(codes(tr).includes('transform-missing-target-language'), codes(tr).join());
  assert.ok(codes(tr).includes('transform-missing-glossary'), codes(tr).join());
  assert.ok(codes(tr).includes('transform-missing-source'), codes(tr).join());
  const sum = analyzePrompt('总结这篇文章：这是一篇介绍城市绿化背景、现状与未来计划的长文，包含多个章节、数据表格和居民访谈记录。');
  assert.ok(codes(sum).includes('transform-missing-compression'), codes(sum).join());
  assert.ok(!codes(sum).includes('transform-missing-target-language'));
});

check('analyze: 数据缺失来源/指标口径/时间范围', () => {
  const r = analyzePrompt('分析销售额趋势');
  assert.equal(r.type, 'data');
  assert.ok(codes(r).includes('data-missing-source'), codes(r).join());
  assert.ok(codes(r).includes('data-missing-metric-definition'), codes(r).join());
  assert.ok(codes(r).includes('data-missing-time-range'), codes(r).join());
  const good = analyzePrompt('分析销售数据，数据来源是 orders.csv 数据表，指标口径为含税销售额扣除退款，时间范围近30天，按渠道分组。');
  assert.ok(good.score >= 90, `score ${good.score} ${codes(good).join()}`);
});

check('analyze: 工具缺失工具名/参数/期望返回, 齐全时高分', () => {
  const r = analyzePrompt('调用工具查一下天气');
  assert.equal(r.type, 'tool');
  assert.ok(codes(r).includes('tool-missing-name'), codes(r).join());
  assert.ok(codes(r).includes('tool-missing-parameters'), codes(r).join());
  assert.ok(codes(r).includes('tool-missing-expected-return'), codes(r).join());
  const good = analyzePrompt('调用天气查询工具，参数：城市=北京、日期=2026-12-31，期望返回温度和天气状况字段。');
  assert.ok(good.score >= 90, `score ${good.score} ${codes(good).join()}`);
});

// --- code type ---------------------------------------------------------------

check('analyze: 编程缺失上下文/报错/复现/版本/接口约束', () => {
  const r = analyzePrompt('代码报错了，帮我看看怎么办');
  assert.equal(r.type, 'code');
  for (const c of ['code-missing-context', 'code-missing-error', 'code-missing-repro', 'code-missing-version', 'code-missing-interface']) {
    assert.ok(codes(r).includes(c), `${c} in ${codes(r).join()}`);
  }
});

check('analyze: 编程信息齐全高分, 且绝不建议改代码本身', () => {
  const text = [
    'Node 20 环境，函数签名 parseConfig(input: string): Config，参数与返回值约束明确。',
    '运行 npm test 时报错：Error: Cannot read properties of undefined。',
    '复现步骤：传入空字符串运行 parseConfig，期望返回默认配置，实际抛错。',
    '```js',
    'function parseConfig(input) { return JSON.parse(input); }',
    '```',
  ].join('\n');
  const r = analyzePrompt(text);
  assert.equal(r.type, 'code');
  assert.ok(r.score >= 90, `score ${r.score} ${codes(r).join()}`);
  const bare = analyzePrompt('代码报错了，帮我看看怎么办');
  for (const res of [r, bare]) {
    const all = [...res.issues, ...res.suggestions]
      .map(i => `${i.message} ${i.suggestion} ${i.messageEn} ${i.suggestionEn}`).join('\n');
    assert.ok(!/修改代码|改代码|edit the code|modify the code|change the code/i.test(all), all);
  }
});

check('analyze: 编程动态行在开头命中缓存前缀检查', () => {
  const r = analyzePrompt('当前时间：2026-12-30 04:56\nNode 20，代码报错：Error: boom，复现步骤已给出，接口参数约束明确。\n```js\nrun();\n```');
  assert.equal(r.type, 'code');
  assert.ok(codes(r).includes('code-cache-prefix'), codes(r).join());
  assert.equal(r.cacheImpact.level, 'high');
});

check('analyze: 长日志建议裁剪并估算节省', () => {
  const logs = Array.from({ length: 40 }, (_, i) =>
    `2026-12-30 04:56:${String(i % 60).padStart(2, '0')} ERROR worker failed request ${i}`).join('\n');
  const r = analyzePrompt(`代码报错，Node 20，Error: boom，复现步骤已给出，接口参数约束明确，日志如下：\n${logs}`);
  assert.ok(codes(r).includes('long-log-trim'), codes(r).join());
  assert.ok(r.estimatedTokenSaving > 0);
  assert.equal(r.checks.longLog, true);
});

// --- bilingual fields, savings, cache ---------------------------------------

check('analyze: issues/suggestions 双语字段齐全, analyze 不自动改写', () => {
  const r = analyzePrompt('把上面那段处理一下');
  assert.ok(r.issues.length >= 2);
  for (const i of [...r.issues, ...r.suggestions]) {
    for (const f of ['code', 'severity', 'excerpt', 'message', 'messageEn', 'suggestion', 'suggestionEn']) {
      assert.equal(typeof i[f], 'string', `${i.code}.${f}`);
      if (f !== 'excerpt') assert.ok(i[f].length > 0, `${i.code}.${f}`);
    }
    assert.ok(['low', 'medium', 'high'].includes(i.severity));
  }
  for (const s of r.suggestions) assert.equal(typeof s.estimatedTokenSaving, 'number');
  assert.ok(!('optimizedText' in r) && !('text' in r));
  assert.ok(r.cacheImpact.note && r.cacheImpact.noteEn && r.cacheImpact.level);
  assert.ok(r.checks && typeof r.checks === 'object');
});

check('analyze: 重复行 token 节省与费用估算(price 对象/数字/缺省)', () => {
  const line = '请保留原意和全部事实信息，不要增删任何数据。';
  const text = `请润色这段文字，只改语病。\n${line}\n${line}\n${line}\n\n【原文】\n今天天气很好，我们去公园玩了一整天，感到非常开心。`;
  const noPrice = analyzePrompt(text);
  assert.ok(codes(noPrice).includes('duplicate-lines'), codes(noPrice).join());
  assert.ok(noPrice.estimatedTokenSaving > 0);
  assert.equal(noPrice.estimatedCostSaving, null);
  const priced = analyzePrompt(text, { price: { input: 2 } });
  assert.ok(priced.estimatedCostSaving > 0);
  assert.ok(Math.abs(priced.estimatedCostSaving - priced.estimatedTokenSaving * 2 / 1e6) < 1e-6);
  const numeric = analyzePrompt(text, { price: 2 });
  assert.equal(numeric.estimatedCostSaving, priced.estimatedCostSaving);
});

check('analyze: cacheImpact 动态行位置分级', () => {
  const front = analyzePrompt('当前时间：2026-12-30 04:56\n请润色这段文字，只改语病，保留原意：今天天气很好，我们去公园玩。');
  assert.equal(front.cacheImpact.level, 'high');
  assert.ok(codes(front).includes('dynamic-content-position'));
  const none = analyzePrompt('请润色这段文字，只改语病，保留原意：今天天气很好，我们去公园玩。');
  assert.equal(none.cacheImpact.level, 'none');
  const end = analyzePrompt('请润色这段文字，只改语病，保留原意：今天天气很好，我们去公园玩。\n当前时间：2026-12-30 04:56');
  assert.equal(end.cacheImpact.level, 'low');
});

// --- applyOptimization --------------------------------------------------------

check('apply: 结构标注【要求】/【原文】, diff 与撤销(original)', () => {
  const input = '请润色下面这段文字，保留原意：今天天气很好，我们去公园玩了一整天，感到非常开心。';
  const r = applyOptimization(input);
  assert.ok(r.text.includes('【要求】') && r.text.includes('【原文】'), r.text);
  assert.ok(r.text.includes('今天天气很好'));
  assert.ok(r.applied.includes('structure-labels'));
  assert.ok(r.diff.some(d => d.kind === 'structure-labels' && d.before && d.after));
  assert.equal(r.reversible, true);
  assert.equal(r.original, input);
  assert.equal(revertOptimization(r), input);
});

check('apply: 已有标注或要求字段清单时不重复标注', () => {
  const labeled = '【要求】\n请润色，只改语病，保留原意。\n\n【原文】\n今天天气很好，我们去公园玩了一整天。';
  assert.equal(applyOptimization(labeled).text, labeled);
  const fields = '写一篇文章\n\n主题：城市绿化\n受众：社区居民\n篇幅：800字';
  const r = applyOptimization(fields);
  assert.ok(!r.applied.includes('structure-labels'), r.text);
});

check('apply: 重复行去重, 代码块内重复行不动', () => {
  const code = '```js\nconst a = 1;\nconst a = 1;\n```';
  const input = `请保留原意，只改语病。\n请保留原意，只改语病。\n${code}`;
  const r = applyOptimization(input);
  assert.ok(r.applied.includes('dedupe-lines'));
  assert.ok(r.diff.some(d => d.kind === 'dedupe-lines' && d.before.includes('保留原意') && d.after === ''));
  assert.equal(r.text.split('请保留原意，只改语病。').length - 1, 1);
  assert.ok(r.text.includes(code), r.text);
  assert.equal(r.original, input);
});

check('apply: 动态行移到末尾, 正文中的日期句不动', () => {
  const input = '当前时间：2026-12-30 04:56\n请总结以下内容，压缩到100字以内：\n这是一段介绍城市绿化背景、现状和未来计划的材料，包含多个要点和数据。';
  const r = applyOptimization(input);
  assert.ok(r.applied.includes('move-dynamic'), r.applied.join());
  assert.ok(r.diff.some(d => d.kind === 'move-dynamic'));
  assert.ok(r.text.trimEnd().endsWith('当前时间：2026-12-30 04:56'), r.text);
  assert.ok(r.text.includes('【要求】') && r.text.includes('【原文】'), r.text);
  const content = '会议在2026-01-01举行，请写邀请函，主题是新品发布，受众是客户，篇幅500字。';
  const untouched = applyOptimization(content);
  assert.ok(!untouched.applied.includes('move-dynamic'));
  assert.equal(untouched.text, content);
});

check('apply: 代码块内容绝不修改(动态行/重复行都在块内)', () => {
  const input = '请看这段代码的报错，Node 20，Error: boom。\n```js\n// 2026-12-30 04:56\nconst a = 1;\nconst a = 1;\n```';
  const r = applyOptimization(input);
  assert.equal(r.text, input);
  assert.deepEqual(r.diff, []);
  assert.deepEqual(r.applied, []);
});

check('apply: 幂等, 且可按项关闭变换', () => {
  const input = '当前时间：2026-12-30 04:56\n请润色下面这段文字，保留原意：\n今天天气很好，我们去公园玩。\n今天天气很好，我们去公园玩。';
  const once = applyOptimization(input);
  const twice = applyOptimization(once.text);
  assert.equal(twice.text, once.text);
  assert.deepEqual(twice.diff, []);
  const noDedupe = applyOptimization(input, { dedupe: false });
  assert.ok(!noDedupe.applied.includes('dedupe-lines'));
  const onlyDedupe = applyOptimization(input, { apply: ['dedupe-lines'] });
  assert.deepEqual(onlyDedupe.applied, ['dedupe-lines']);
  const empty = applyOptimization('');
  assert.equal(empty.text, '');
  assert.equal(empty.reversible, true);
  assert.equal(empty.original, '');
});

console.log(`\n${passed} prompt-optimizer tests passed`);
