import assert from 'node:assert';
import fs from 'node:fs';
import vm from 'node:vm';
import { suggestions, priceDetail, deviation } from '../src/billing.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };

const panel = fs.readFileSync(new URL('../src/panel.html', import.meta.url), 'utf8');
const dictSrc = panel.match(/const I18N=(\{[\s\S]*?\}\});/)[1];
const I18N = vm.runInNewContext('(' + dictSrc + ')');

check('i18n: 中英字典 key 一一对应', () => {
  assert.deepEqual(Object.keys(I18N.en).sort(), Object.keys(I18N.zh).sort());
  assert.ok(Object.keys(I18N.zh).length > 100);
});
check('i18n: 字典无空值、占位符两语一致', () => {
  for (const k of Object.keys(I18N.zh)) {
    assert.ok(I18N.zh[k].length && I18N.en[k].length, k);
    const ph = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
    assert.deepEqual(ph(I18N.en[k]), ph(I18N.zh[k]), k);
  }
});
check('i18n: 静态 data-i18n 引用全部存在于字典', () => {
  const refs = [...panel.matchAll(/data-i18n(?:-title|-ph)?="([^"]+)"/g)].map(m => m[1]);
  assert.ok(refs.length > 40);
  for (const r of refs) assert.ok(r in I18N.zh && r in I18N.en, r);
});
check('i18n: 顶部切换按钮 + 默认浏览器语言 + localStorage 记忆', () => {
  assert.ok(panel.includes('id="langZh"') && panel.includes('id="langEn"'));
  assert.ok(panel.includes("localStorage.getItem('ag-lang')"));
  assert.ok(panel.includes('navigator.language'));
  assert.ok(panel.includes("localStorage.setItem('ag-lang'"));
});
check('i18n: 英文版中性措辞, for reference only', () => {
  const en = Object.values(I18N.en).join(' ');
  assert.ok(en.includes('for reference only'));
  assert.ok(!/overcharg|scam|fraud|rip[- ]?off|cheat|steal/i.test(en));
  const zh = Object.values(I18N.zh).join(' ');
  assert.ok(!/偷扣|乱扣|欺诈|坑人|黑心/.test(zh));
});
check('i18n: 建议双语字段 key+params+textEn, text 兼容保留', () => {
  const records = Array.from({ length: 6 }, () => ({ input: 20000, cached: 1000, output: 15000, reasoning: 12000, ttftMs: 9000, model: 'm1', cost: 1 }));
  const s = suggestions({ records, models: [{ name: 'm1', price: { input: 2 } }], rpm: { rpm: 90, limit: 100, byModel: {} } });
  assert.ok(s.length >= 4);
  for (const x of s) {
    assert.ok(x.key && x.params && x.text && x.textEn, JSON.stringify(x));
    assert.ok(!/[\u4e00-\u9fff]/.test(x.textEn), x.textEn);
  }
});
check('i18n: 费用 note 双语', () => {
  const d = priceDetail({ price: { input: 2, cached: 0.2, output: 10 } }, { input: 1000, cached: 0, output: 100 });
  assert.ok(d.note.includes('仅供参考') && d.noteEn.includes('for reference only'));
  const v = deviation(d, 1);
  assert.ok(v.noteEn.includes('for reference only'));
});

console.log(`\n${passed} i18n tests passed`);
