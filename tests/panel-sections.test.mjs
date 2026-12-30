// Panel sections: connect first (locked until connected), then monitor wall
// one screen; billing / insights / audit / optimize / settings behind tabs.
import assert from 'node:assert';
import fs from 'node:fs';
import vm from 'node:vm';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };

const panel = fs.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
const SECTIONS = ['connect', 'overview', 'billing', 'insights', 'audit', 'optimize', 'settings'];

// Slice one section panel's markup (up to the next panel / end of wrap).
function panelHtml(name) {
  const start = panel.indexOf(`id="section-${name}"`);
  assert.ok(start >= 0, `section-${name} exists`);
  const rest = panel.slice(start);
  const next = rest.slice(10).search(/id="section-(connect|overview|billing|insights|audit|optimize|settings)"/);
  return next >= 0 ? rest.slice(0, next + 10) : rest.slice(0, rest.indexOf('<dialog'));
}
const hasId = (html, id) => html.includes(`id="${id}"`);

check('sections: 七个标签页签顺序(接入最前)/ARIA/data-i18n 齐全', () => {
  assert.ok(panel.includes('class="section-tabs" id="sectionTabs" role="tablist"'));
  const tabs = [...panel.matchAll(/<button type="button" role="tab" id="sectionTab-(\w+)" data-section="(\w+)" aria-controls="section-(\w+)" aria-selected="(\w+)"(?: tabindex="-1")?(?: disabled)? data-i18n="(sec\w+)">/g)];
  assert.deepEqual(tabs.map(m => m[1]), SECTIONS);
  for (const [, id, data, controls, , key] of tabs) {
    assert.equal(data, id);
    assert.equal(controls, id);
    assert.equal(key, 'sec' + id[0].toUpperCase() + id.slice(1));
  }
  assert.equal(tabs[0][4], 'true');
  assert.ok(tabs.slice(1).every(m => m[4] === 'false'));
});

check('sections: 默认只展开接入页, 数据分区静态 hidden 且页签禁用', () => {
  for (const name of SECTIONS) {
    const tag = panel.match(new RegExp(`<section class="section-panel" id="section-${name}"[^>]*>`))[0];
    assert.ok(tag.includes(`data-section-panel="${name}"`), name);
    assert.ok(tag.includes('role="tabpanel"'), name);
    assert.ok(tag.includes(`aria-labelledby="sectionTab-${name}"`), name);
    if (name === 'connect') assert.ok(!/\bhidden\b/.test(tag), 'connect visible by default');
    else assert.ok(/\bhidden\b/.test(tag), `${name} hidden by default`);
  }
  assert.ok(panel.includes('.section-panel[hidden]{display:none}'));
});

check('sections: 监控墙只留 KPI/图表/模型与对话摘要/双视图', () => {
  const html = panelHtml('overview');
  for (const id of ['kpis', 'pieTokens', 'pieCost', 'pieCtx', 'pieAgent', 'line', 'bars',
    'softwareTable', 'convs', 'models', 'viewport', 'track', 'viewMonitor', 'viewRing',
    'dot0', 'dot1', 'ringQuota', 'ringCache', 'ringRpm', 'mode', 'range'])
    assert.ok(hasId(html, id), `overview keeps ${id}`);
  for (const id of ['billingSummary', 'diffLine', 'quotas', 'suggestions', 'reqs',
    'cacheEco', 'latency', 'errors', 'ctxHealth', 'modelCompare', 'events',
    'auditEnabled', 'auditMode', 'optText', 'optAnalyze',
    'features', 'concGlobal', 'savePolicy', 'settingsCard', 'exportCfg', 'purge'])
    assert.ok(!hasId(html, id), `overview drops ${id}`);
});

check('sections: 费用对账分区含对账/额度/RPM/建议/请求明细', () => {
  const html = panelHtml('billing');
  for (const id of ['billingSummary', 'diffLine', 'quotas', 'rpmInfo', 'suggestions',
    'reqs', 'reqFilter', 'exportReqs'])
    assert.ok(hasId(html, id), id);
});

check('sections: 数据洞察分区含缓存/延迟/错误/上下文/预测/对比/事件', () => {
  const html = panelHtml('insights');
  for (const id of ['cacheEco', 'latency', 'errors', 'ctxHealth', 'costForecast',
    'modelCompare', 'events'])
    assert.ok(hasId(html, id), id);
});

check('sections: 审计与优化分区分开, 钩子不丢', () => {
  const audit = panelHtml('audit');
  for (const id of ['auditEnabled', 'auditState', 'redactionEnabled', 'auditMode',
    'auditPerModel', 'auditPolicyModel', 'auditHits'])
    assert.ok(hasId(audit, id), id);
  assert.ok(!hasId(audit, 'optText'));
  const opt = panelHtml('optimize');
  for (const id of ['optType', 'optApply', 'optAnalyze', 'optApplyPreview',
    'optExportSplit', 'optExportOrca', 'optSendSplit', 'optText', 'optResult', 'optDiff'])
    assert.ok(hasId(opt, id), id);
  assert.ok(!hasId(opt, 'auditEnabled'));
});

check('sections: 设置分区含功能开关/策略/配置隐私清理/向导入口', () => {
  const html = panelHtml('settings');
  for (const id of ['features', 'concGlobal', 'maxOut', 'dailyBudget', 'savePolicy',
    'keepaliveInfo', 'settingsCard', 'exportCfg', 'importCfg', 'purge', 'privacyCats',
    'settingsWizardBtn', 'settingsDiagnoseBtn'])
    assert.ok(hasId(html, id), id);
  assert.ok(panel.includes("$('settingsWizardBtn').onclick=()=>$('wizardBtn').click()"));
  assert.ok(panel.includes("$('ringSettings').onclick=()=>setSection('settings')"));
});

check('sections: 选择记住 localStorage, 无效/首次回落接入页, ?section= 可深链', () => {
  assert.ok(panel.includes("const SECTIONS=['connect','overview','billing','insights','audit','optimize','settings']"));
  assert.ok(panel.includes("new URLSearchParams(location.search).get('section')||localStorage.getItem('ag-section')"));
  assert.ok(panel.includes("if(!SECTIONS.includes(section))section='connect'"));
  assert.ok(panel.includes("localStorage.setItem('ag-section',name)"));
  assert.ok(panel.includes("setSection('connect',false)"));
});

check('sections: 切换只展开一个分区并重绘图表, 页签键盘可达', () => {
  assert.ok(panel.includes('el.hidden=el.dataset.sectionPanel!==name'));
  assert.ok(panel.includes("b.setAttribute('aria-selected',on?'true':'false')"));
  assert.ok(panel.includes('b.tabIndex=on?0:-1'));
  // Charts drawn while hidden have zero width; switching must redraw.
  assert.ok(panel.includes("if(typeof S!=='undefined'&&S)refresh()"));
  assert.ok(panel.includes("['ArrowRight','ArrowLeft','Home','End']"));
  assert.ok(panel.includes("closest?.('#sectionTabs')"), 'global view arrows skip tablist');
  // Dual view still reachable from any section.
  assert.ok(panel.includes("section!=='overview'&&animate)setSection('overview')"));
});

check('sections: 分区文案双语齐全', () => {
  const dictSrc = panel.match(/const I18N=(\{[\s\S]*?\}\});/)[1];
  const I18N = vm.runInNewContext('(' + dictSrc + ')');
  for (const key of ['secTabsLabel', 'secConnect', 'secOverview', 'secBilling', 'secInsights',
    'secAudit', 'secOptimize', 'secSettings']) {
    assert.ok(I18N.zh[key]?.length, `zh ${key}`);
    assert.ok(I18N.en[key]?.length, `en ${key}`);
    assert.ok(!/[\u4e00-\u9fff]/.test(I18N.en[key]), `en ${key} no CJK`);
  }
});

check('sections: 监控墙紧凑一屏(小图表/摘要限高/页签吸顶), 无重复 id', () => {
  const canvasH = panel.match(/\.overview-charts canvas\{height:(\d+)px\}/);
  assert.ok(canvasH && +canvasH[1] <= 160, 'overview charts compact');
  assert.ok(panel.includes('.overview-summary #convs,.overview-summary #models{max-height:'));
  assert.ok(/\.section-tabs\{[^}]*position:sticky/.test(panel));
  const ids = [...panel.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'no duplicate ids');
});

console.log(`\n${passed} panel-sections tests passed`);
