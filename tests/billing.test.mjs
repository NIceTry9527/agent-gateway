import http from 'node:http';
import assert from 'node:assert';
import { priceDetail, deviation, deviationSummary, suggestions, quotaView, forecast, rpmStats } from '../src/billing.mjs';
import { createGateway, defaultConfig, fetch } from './loopback.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const model = { name: 'm1', price: { input: 2, cached: 0.2, output: 10, ratio: 1, tier: 'Standard' } };

check('比率算价: 明细拆分与截图格式字段', () => {
  const d = priceDetail(model, { input: 100000, cached: 80000, output: 10000 });
  assert.equal(d.inputCost, 0.04); assert.equal(d.cachedCost, 0.016); assert.equal(d.outputCost, 0.1);
  assert.equal(d.original, 0.156); assert.equal(d.theoretical, 0.156);
  assert.equal(d.inputPrice, 2); assert.equal(d.outputPrice, 10); assert.equal(d.tier, 'Standard'); assert.equal(d.ratio, 1);
});
check('倍率参与理论费用', () => {
  const d = priceDetail({ ...model, ratio: 0.5 }, { input: 100000, cached: 0, output: 0 });
  assert.equal(d.original, 0.2); assert.equal(d.theoretical, 0.1);
});
check('偏差计算: 差额与偏差率中性数据', () => {
  const d = priceDetail(model, { input: 100000, cached: 80000, output: 10000 });
  const v = deviation(d, 0.1716);
  assert.equal(v.diff, 0.0156); assert.equal(v.diffPct, 10);
  assert.ok(v.note.includes('仅供参考'));
});
check('偏差分类: 有拆分时指出差额主要类别', () => {
  const d = priceDetail(model, { input: 100000, cached: 80000, output: 10000 });
  const v = deviation(d, { total: 0.2, input: 0.04, cached: 0.016, output: 0.144 });
  assert.equal(v.mainCategory, 'output');
  assert.ok(Math.abs(v.byCategory.output - 0.044) < 1e-9);
});
check('偏差汇总与走势序列', () => {
  const d = priceDetail(model, { input: 100000, cached: 0, output: 0 });
  const s = deviationSummary([
    { at: 1, model: 'm1', billing: d, actualCharge: 0.22 },
    { at: 2, model: 'm1', billing: d, actualCharge: 0.2 },
    { at: 3, model: 'm1', billing: d, actualCharge: null },
  ]);
  assert.equal(s.samples, 2); assert.equal(s.diff, 0.02); assert.equal(s.series.length, 2);
});
check('建议: 缓存命中率低给出优化建议', () => {
  const records = Array.from({ length: 6 }, (_, i) => ({ at: i, model: 'm1', input: 20000, cached: 1000, output: 500, cost: 0.04, ttftMs: 500 }));
  const s = suggestions({ records, models: [model] });
  assert.ok(s.some(x => x.type === 'cache' && x.text.includes('保持系统提示词')));
});
check('建议: 输出占比高与推理占比高', () => {
  const records = Array.from({ length: 6 }, (_, i) => ({ at: i, model: 'm1', input: 10000, cached: 9000, output: 10000, reasoning: 8000, cost: 0.1, ttftMs: 500 }));
  const s = suggestions({ records, models: [model] });
  assert.ok(s.some(x => x.type === 'output'));
  assert.ok(s.some(x => x.type === 'reasoning'));
});
check('建议: 贵模型占比高提示简单任务换便宜模型', () => {
  const cheap = { name: 'cheap', price: { input: 0.5, output: 1 } };
  const pricey = { name: 'pricey', price: { input: 5, output: 10 } };
  const records = Array.from({ length: 6 }, (_, i) => ({ at: i, model: 'pricey', input: 20000, cached: 18000, output: 500, cost: 0.1, ttftMs: 500 }));
  const s = suggestions({ records, models: [cheap, pricey] });
  assert.ok(s.some(x => x.type === 'model-choice' && x.text.includes('cheap')));
});
check('建议: RPM 接近上限提醒错峰', () => {
  const s = suggestions({ records: [], models: [], rpm: { rpm: 90, limit: 100, byModel: {} } });
  assert.ok(s.some(x => x.type === 'rpm' && x.text.includes('错峰')));
});
check('额度: 总额减已用与低额度提醒', () => {
  const q = quotaView({ name: 'm1', quota: { total: 100 } }, 85);
  assert.equal(q.remaining, 15); assert.equal(q.usedPct, 85); assert.equal(q.low, true);
});
check('额度: 余额优先', () => {
  const q = quotaView({ name: 'm1', quota: { total: 100, balance: 42 } }, 85);
  assert.equal(q.remaining, 42); assert.equal(q.source, 'balance');
});
check('耗尽预测: 加权速度推算日期', () => {
  const now = Date.now();
  const records = Array.from({ length: 24 }, (_, i) => ({ at: now - i * 3600000, cost: 1 }));
  const f = forecast(70, records, now);
  assert.equal(f.insufficient, false);
  assert.ok(f.remainingDays > 1 && f.remainingDays < 30, JSON.stringify(f));
  assert.ok(new Date(f.eta).getTime() > now);
});
check('耗尽预测: 样本不足如实显示', () => {
  assert.equal(forecast(10, [{ at: Date.now(), cost: 1 }]).insufficient, true);
});
check('RPM/TPM 统计与每模型上限', () => {
  const now = Date.now();
  const records = [
    { at: now - 1000, model: 'm1', input: 100, output: 50 },
    { at: now - 2000, model: 'm1', input: 100, output: 50 },
    { at: now - 120000, model: 'm1', input: 999, output: 999 },
  ];
  const s = rpmStats(records, [{ name: 'm1', rpmLimit: 2 }], 10, now);
  assert.equal(s.rpm, 2); assert.equal(s.tpm, 300);
  assert.equal(s.byModel.m1.rpm, 2); assert.equal(s.byModel.m1.nearLimit, true);
});

// Gateway integration: billing detail recorded, actual charge from upstream cost,
// manual actual entry, stats billing block. All mock.
{
  const upstream = http.createServer((req, res) => {
    const c = []; req.on('data', x => c.push(x));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }],
        usage: { prompt_tokens: 100000, prompt_tokens_details: { cached_tokens: 80000 }, completion_tokens: 10000, cost: 0.1716 } }));
    });
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const cfg = { ...structuredClone(defaultConfig), mode: 'auto', rateLimit: { rpm: 100, warnPct: 80 },
    models: [{ name: 'm1', protocol: 'chat', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
      price: { input: 2, cached: 0.2, output: 10, ratio: 1, tier: 'Standard' }, quota: { total: 10 }, rpmLimit: 60 }] };
  const { server, state, stats } = createGateway(cfg);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(url + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm1', messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal(res.status, 200); await res.text();
  check('网关记录费用明细与上游扣费偏差', () => {
    const rec = state.requests[0];
    assert.equal(rec.billing.theoretical, 0.156);
    assert.equal(rec.actualCharge, 0.1716);
    assert.equal(rec.deviation.diff, 0.0156);
    assert.equal(rec.cost, 0.156);
  });
  check('stats 含对账/额度/RPM/建议区块', () => {
    const s = stats();
    assert.equal(s.version, '0.8.10');
    assert.equal(s.billing.deviation.samples, 1);
    assert.equal(s.billing.rpm.rpm, 1);
    assert.equal(s.billing.rpm.byModel.m1.limit, 60);
    assert.equal(s.billing.quotas[0].model, 'm1');
    assert.ok(Array.isArray(s.billing.suggestions));
  });
  const manual = await (await fetch(url + '/__panel/api/billing/actual', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm1', actualCharge: 0.156 }) })).json();
  check('手动录入实际扣费后偏差归零', () => {
    assert.equal(manual.ok, true); assert.equal(manual.deviation.diff, 0);
  });
  const quota = await (await fetch(url + '/__panel/api/billing/quota', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm1', quota: { balance: 9.5 } }) })).json();
  check('面板接口更新额度余额', () => {
    assert.equal(quota.ok, true); assert.equal(quota.quota.remaining, 9.5);
  });
  server.close(); upstream.close();
}

console.log(`\n${passed} billing tests passed`);
