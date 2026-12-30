// Split rules + Orca compatibility tests: local rules, mock upstream only.
import assert from 'node:assert';
import http from 'node:http';
import { classifyShortTask, detectSplitMode, splitPreview, checkScope } from '../src/splitter.mjs';
import { detectOrcaSession, parseOrcaDivision, mapSubtasksToOrca, toOrcaBundle, orcaView } from '../src/orca.mjs';
import { createGateway, defaultConfig, agentOf, conversationId, fetch } from './loopback.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const acheck = async (name, fn) => { await fn(); passed++; console.log('✔', name); };

// ---- short tasks stay in the main conversation ----
check('short: 单轮问答不拆', () => {
  const c = classifyShortTask('缓存命中率怎么算？');
  assert.equal(c.short, true); assert.equal(c.stayInMain, true);
  assert.equal(detectSplitMode('缓存命中率怎么算？').mode, 'none');
  assert.ok(detectSplitMode('缓存命中率怎么算？').reason.includes('主会话'));
});
check('short: 只查一行不拆', () => {
  const c = classifyShortTask('查一下 gateway.mjs 里端口定义在第几行');
  assert.equal(c.short, true); assert.equal(c.kind, 'single-line-lookup');
});
check('short: 不用工具短活不拆, 不凑轮数', () => {
  const c = classifyShortTask('帮我把这句话改得正式一点');
  assert.equal(c.short, true);
  assert.ok(c.reason.includes('主会话') && c.reasonEn.includes('main conversation'));
});
check('short: 多编号长需求不是短活', () => {
  const text = '请完成：\n1. ' + '开发模块甲并完善测试。'.repeat(160)
    + '\n2. ' + '开发模块乙并完善测试。'.repeat(160)
    + '\n3. ' + '开发模块丙并完善测试。'.repeat(160);
  assert.equal(classifyShortTask(text).short, false);
  assert.equal(detectSplitMode(text).mode, 'direct');
});

// ---- dedupe + overlap + fixed responsibility ----
check('dedupe: 完全相同提示词合并, 不多会话重复跑', () => {
  const item = '整理用户访谈记录，提炼高频问题与典型原话，并输出表格。'.repeat(3);
  const p = splitPreview(`1. ${item}\n2. ${item}\n3. 对比三个候选方案的成本、周期与风险，给出结论。`);
  assert.equal(p.subtasks.length, 2);
  assert.equal(p.merged.length, 1);
  assert.equal(p.merged[0].kind, 'duplicate');
  assert.ok(p.merged[0].note.includes('不重复派发'));
});
check('overlap: 同一文件范围合并为一个固定子会话', () => {
  const p = splitPreview([
    '1. src/auth.mjs 登录校验改为统一入口并补充日志。',
    '2. src/auth.mjs 补充会话过期处理与刷新逻辑。',
    '3. src/billing.mjs 费用明细增加缓存读取一行。',
  ].join('\n'));
  assert.equal(p.subtasks.length, 2);
  assert.ok(p.merged.some(m => m.kind === 'same-scope'));
  const auth = p.subtasks.find(t => t.title.includes('auth'));
  assert.ok(auth.content.includes('统一入口') && auth.content.includes('过期处理'));
});
check('overlap: 主题重叠警告', () => {
  const p = splitPreview('1. 用户访谈整理：记录受访者原话与背景信息\n2. 用户访谈分析：统计满意度分数与渠道分布\n3. 财务报表核对：逐项检查发票金额');
  assert.ok(p.overlaps.length >= 1, JSON.stringify(p.overlaps));
  assert.ok(p.overlaps[0].note.includes('互不重叠'));
});
check('fixed: 每子会话固定职责卡 + 范围外回主会话', () => {
  const p = splitPreview('1. src/auth.mjs 登录校验\n2. src/billing.mjs 费用明细');
  for (const t of p.subtasks) {
    assert.equal(t.responsibility.fixed, true);
    assert.equal(t.responsibility.status, 'pending');
    assert.ok(t.responsibility.note.includes('只完成这一项'));
  }
  const auth = p.subtasks[0];
  assert.equal(checkScope(auth, '继续完善 src/auth.mjs 的登录校验').inScope, true);
  const out = checkScope(auth, '顺便改一下 src/billing.mjs 的费用明细');
  assert.equal(out.inScope, false);
  assert.ok(out.note.includes('回主会话'));
});

// ---- Orca compatibility ----
check('orca: header/UA/metadata 识别工作区与标签', () => {
  const s = detectOrcaSession({ headers: { 'x-orca-workspace': 'RUST STUDIO ONE', 'x-orca-session': encodeURIComponent('员工小蓝'), 'user-agent': 'Orca/1.4' } });
  assert.equal(s.workspace, 'RUST STUDIO ONE');
  assert.equal(s.session, '员工小蓝');
  assert.equal(s.kind, 'worker');
  assert.equal(agentOf({ headers: { 'user-agent': 'Orca/1.4' } }), 'orca');
  assert.equal(conversationId({ headers: { 'x-orca-workspace': 'W', 'x-orca-session': '员工小黑' } }, {}), 'orca:W:员工小黑');
  assert.equal(detectOrcaSession({ headers: { 'user-agent': 'curl' } }), null);
});
check('orca: 解析经理/员工分工与 P1-P6 阶段', () => {
  const d = parseOrcaDivision([
    'P1 离线 WAV 播放、时间线、混音、导出',
    'P2 自有工程格式、保存重开、Undo/Redo、基础 UI',
    'P6 VST3 和插件进程隔离',
    '两位员工分工',
    '小黑负责：产品边界；用户流程；工程模型；UI 交互验收；需求和验收文档。',
    '小蓝负责：Rust workspace；音频引擎；离线 renderer；CPAL 适配；测试基准和 CI。',
  ].join('\n'));
  assert.equal(d.workers.length, 2);
  assert.equal(d.workers[0].name, '小黑');
  assert.ok(d.workers[0].responsibilities.includes('产品边界'));
  assert.equal(d.workers[1].name, '小蓝');
  assert.deepEqual(d.phases.map(p => p.id), ['P1', 'P2', 'P6']);
});
check('orca: 子任务映射到经理/员工标签 + 导入清单', () => {
  const p = splitPreview('1. 产品边界与用户流程\n2. 音频引擎与离线 renderer');
  const division = parseOrcaDivision('小黑负责：产品边界；用户流程。\n小蓝负责：音频引擎；离线 renderer。\nP1 基础播放\nP2 工程格式');
  const mapped = mapSubtasksToOrca(p, { workspace: 'RUST STUDIO ONE', division });
  assert.equal(mapped.workspace, 'RUST STUDIO ONE');
  assert.equal(mapped.manager.role, 'manager');
  assert.deepEqual(mapped.sessions.map(s => s.name), ['员工小黑', '员工小蓝']);
  assert.ok(mapped.sessions.every(s => s.responsibility.fixed));
  const bundle = toOrcaBundle(p, { workspace: 'RUST STUDIO ONE', division, model: 'm1' });
  assert.equal(bundle.kind, 'agent-gateway/orca-import');
  assert.equal(bundle.sessions.length, 2);
  assert.ok(bundle.sharedPrefix);
  assert.deepEqual(bundle.phases.map(x => x.id), ['P1', 'P2']);
  assert.ok(bundle.sessions[0].messages[1].content.includes('固定职责'));
  assert.ok(bundle.note.includes('不会自动发送') && bundle.noteEn.includes('nothing is sent'));
  assert.deepEqual(JSON.parse(JSON.stringify(bundle)), bundle);
});
check('orca: 工作区分工视图分组', () => {
  const view = orcaView([
    { id: 'a', requests: 3, cost: 0.1, lastAt: 2, orca: { workspace: 'W', session: '经理肥鱼', kind: 'manager' } },
    { id: 'b', requests: 5, cost: 0.2, lastAt: 3, orca: { workspace: 'W', session: '员工小蓝', kind: 'worker' } },
    { id: 'c', requests: 1, cost: 0, lastAt: 1 },
  ]);
  assert.equal(view.length, 1);
  assert.equal(view[0].manager.name, '经理肥鱼');
  assert.equal(view[0].sessions[0].name, '员工小蓝');
});

// ---- gateway integration (mock upstream) ----
const upstream = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; });
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', model: 'mock', choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2 } }));
  });
});
await new Promise(r => upstream.listen(0, '127.0.0.1', r));
const upPort = upstream.address().port;
const cfg = structuredClone(defaultConfig);
cfg.models = [{ name: 'mock', protocol: 'chat', baseUrl: `http://127.0.0.1:${upPort}/v1` }];
const { server } = createGateway(cfg);
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const post = async (path, body, headers = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() };
};

await acheck('gateway: Orca 会话按工作区/标签抓取, stats 分工视图', async () => {
  await post('/v1/chat/completions', { model: 'mock', messages: [{ role: 'user', content: '继续音频引擎' }] },
    { 'x-orca-workspace': 'RUST STUDIO ONE', 'x-orca-session': encodeURIComponent('员工小蓝'), 'user-agent': 'Orca/1.4' });
  await post('/v1/chat/completions', { model: 'mock', messages: [{ role: 'user', content: '汇总进度' }] },
    { 'x-orca-workspace': 'RUST STUDIO ONE', 'x-orca-session': encodeURIComponent('经理肥鱼'), 'x-orca-role': encodeURIComponent('经理') });
  const s = await (await fetch(`http://127.0.0.1:${port}/__panel/api/stats`)).json();
  assert.equal(s.version, '0.8.10');
  assert.equal(s.orca.workspaces.length, 1);
  assert.equal(s.orca.workspaces[0].workspace, 'RUST STUDIO ONE');
  assert.equal(s.orca.workspaces[0].manager.name, '经理肥鱼');
  assert.equal(s.orca.workspaces[0].sessions[0].name, '员工小蓝');
  assert.ok(s.conversations.some(c => c.agent === 'orca'));
});
await acheck('gateway: Orca 导出格式 + 短活不拆', async () => {
  const text = '1. 产品边界与用户流程\n2. 音频引擎与离线 renderer';
  const r = await post('/__panel/api/split/confirm', { text, send: false, format: 'orca', workspace: 'RUST STUDIO ONE' });
  assert.equal(r.json.bundle.kind, 'agent-gateway/orca-import');
  assert.equal(r.json.bundle.workspace, 'RUST STUDIO ONE');
  assert.equal(r.json.bundle.sessions.length, 2);
  const a = await post('/__panel/api/optimize/analyze', { text: '查一下端口在第几行' });
  assert.equal(a.json.splitMode.mode, 'none');
  assert.equal(a.json.splitMode.shortTask.short, true);
  assert.equal(a.json.preview, null);
});

server.close(); upstream.close();
console.log(`\norca-split-rules: ${passed} passed`);
