// Billing reconciliation & usage suggestions. Pure functions, no I/O.
// Wording policy: data only, neutral phrasing, "for reference" — this module
// never characterizes a provider; it shows where amounts differ and suggests
// ways the user can adjust their own usage.

const r6 = n => +(+n || 0).toFixed(6);
const r2 = n => +(+n || 0).toFixed(2);

// Price detail for one request. Prices are $ per 1M tokens.
// model.price: {input, cached, output, ratio?, tier?}; model.ratio/tier override.
export function priceDetail(model, usage) {
  if (!model?.price || !usage) return null;
  const p = model.price;
  const ratio = model.ratio ?? p.ratio ?? 1;
  const tier = model.tier ?? p.tier ?? 'Standard';
  const input = usage.input || 0, cached = Math.min(usage.cached || 0, input), output = usage.output || 0;
  const uncached = Math.max(0, input - cached);
  const inputPrice = p.input || 0;
  const cachedPrice = p.cached ?? p.input ?? 0;
  const outputPrice = p.output || 0;
  const inputCost = uncached * inputPrice / 1e6;
  const cachedCost = cached * cachedPrice / 1e6;
  const outputCost = output * outputPrice / 1e6;
  const original = inputCost + cachedCost + outputCost;
  return {
    inputTokens: uncached, cachedTokens: cached, outputTokens: output,
    inputPrice, cachedPrice, outputPrice, tier, ratio,
    inputCost: r6(inputCost), cachedCost: r6(cachedCost), outputCost: r6(outputCost),
    original: r6(original), theoretical: r6(original * ratio),
    note: '理论费用按配置单价与倍率计算，仅供参考',
    noteEn: 'Theoretical cost is calculated from configured unit prices and ratio, for reference only',
  };
}

// Compare theoretical vs actual upstream charge. actual may be a number or
// {total, input?, output?, cached?} breakdown. Returns neutral difference data.
export function deviation(detail, actual) {
  if (!detail || actual == null) return null;
  const total = typeof actual === 'number' ? actual : actual.total;
  if (total == null || !isFinite(total)) return null;
  const diff = total - detail.theoretical;
  const pct = detail.theoretical > 0 ? diff / detail.theoretical * 100 : null;
  let byCategory = null, mainCategory = null;
  if (typeof actual === 'object' && (actual.input != null || actual.output != null || actual.cached != null)) {
    byCategory = {
      input: r6((actual.input || 0) - detail.inputCost * detail.ratio),
      output: r6((actual.output || 0) - detail.outputCost * detail.ratio),
      cached: r6((actual.cached || 0) - detail.cachedCost * detail.ratio),
    };
    mainCategory = Object.entries(byCategory).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]?.[0] || null;
  } else {
    // No breakdown: show which component dominates the theoretical amount,
    // so the user can see where to look first. This is composition, not blame.
    const parts = { input: detail.inputCost, output: detail.outputCost, cached: detail.cachedCost };
    mainCategory = Object.entries(parts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  }
  return {
    theoretical: detail.theoretical, actual: r6(total), diff: r6(diff),
    diffPct: pct == null ? null : r2(pct), byCategory, mainCategory,
    note: '差额为理论费用与上游扣费之差，仅供参考；实际计费规则以服务方说明为准',
    noteEn: 'The difference is upstream charge minus theoretical cost, for reference only; actual billing rules are as stated by the provider',
  };
}

// Aggregate deviation over records that carry both billing detail and actual charge.
export function deviationSummary(records) {
  const rows = (records || []).filter(r => r.billing && r.actualCharge != null);
  if (!rows.length) return { samples: 0, theoretical: 0, actual: 0, diff: 0, diffPct: null, series: [] };
  const theoretical = rows.reduce((s, r) => s + r.billing.theoretical, 0);
  const actual = rows.reduce((s, r) => s + r.actualCharge, 0);
  return {
    samples: rows.length, theoretical: r6(theoretical), actual: r6(actual),
    diff: r6(actual - theoretical),
    diffPct: theoretical > 0 ? r2((actual - theoretical) / theoretical * 100) : null,
    series: rows.map(r => ({ at: r.at, model: r.model, diff: r6(r.actualCharge - r.billing.theoretical),
      diffPct: r.billing.theoretical > 0 ? r2((r.actualCharge - r.billing.theoretical) / r.billing.theoretical * 100) : null })),
    note: '仅供参考', noteEn: 'For reference only',
  };
}

// Usage optimization suggestions from aggregate data. Threshold-based, neutral.
export function suggestions({ records = [], models = [], rpm = null } = {}) {
  const out = [];
  const reqs = records.filter(r => r.input != null);
  if (reqs.length >= 5) {
    const input = reqs.reduce((s, r) => s + (r.input || 0), 0);
    const cached = reqs.reduce((s, r) => s + (r.cached || 0), 0);
    const output = reqs.reduce((s, r) => s + (r.output || 0), 0);
    const cachePct = input ? cached / input * 100 : 0;
    if (input > 50000 && cachePct < 30) out.push({ type: 'cache', key: 'cache', level: 'info', params: { pct: r2(cachePct) },
      text: `缓存命中率约 ${r2(cachePct)}%，偏低。可尝试：同一会话多轮对话、保持系统提示词与工具定义不变、避免频繁切换模型，前缀稳定有助于命中缓存、降低输入费用。`,
      textEn: `Cache hit rate is about ${r2(cachePct)}%, on the low side. Try multi-turn conversations in one session, keep the system prompt and tool definitions unchanged, and avoid frequent model switching; a stable prefix improves cache hits and lowers input cost.` });
    const outShare = (input + output) ? output / (input + output) * 100 : 0;
    if (output > 20000 && outShare > 35) out.push({ type: 'output', key: 'output', level: 'info', params: { pct: r2(outShare) },
      text: `输出 Token 占比约 ${r2(outShare)}%。输出单价通常高于输入，可尝试限制输出长度、降低推理等级，或要求模型简洁回答。`,
      textEn: `Output tokens are about ${r2(outShare)}% of usage. Output is usually priced higher than input; try capping output length, lowering reasoning effort, or asking for concise answers.` });
    const reasoning = reqs.reduce((s, r) => s + (r.reasoning || 0), 0);
    if (output > 0 && reasoning / output > 0.6) out.push({ type: 'reasoning', key: 'reasoning', level: 'info', params: { pct: r2(reasoning / output * 100) },
      text: `推理 Token 占输出约 ${r2(reasoning / output * 100)}%。简单任务可降低推理等级，复杂任务再调高。`,
      textEn: `Reasoning tokens are about ${r2(reasoning / output * 100)}% of output. Lower reasoning effort for simple tasks and raise it for complex ones.` });
    const ttfts = reqs.map(r => r.ttftMs).filter(v => v != null);
    if (ttfts.length >= 5) {
      const avg = ttfts.reduce((a, b) => a + b, 0) / ttfts.length;
      if (avg > 5000) out.push({ type: 'ttft', key: 'ttft', level: 'info', params: { ms: Math.round(avg) },
        text: `平均首字延迟约 ${Math.round(avg)}ms。可尝试缩短上下文、开启分级压缩，或把简单请求切到响应更快的模型。`,
        textEn: `Average time to first token is about ${Math.round(avg)}ms. Try a shorter context, enable tiered compression, or route simple requests to a faster model.` });
    }
  }
  // Expensive-model share vs cheaper alternative configured.
  const priced = models.filter(m => m.price?.input != null);
  if (priced.length >= 2 && reqs.length >= 5) {
    const byModel = {};
    for (const r of reqs) byModel[r.model] = (byModel[r.model] || 0) + (r.cost || 0);
    const totalCost = Object.values(byModel).reduce((a, b) => a + b, 0);
    const sorted = [...priced].sort((a, b) => a.price.input - b.price.input);
    const cheapest = sorted[0], priciest = sorted[sorted.length - 1];
    if (totalCost > 0 && priciest.name !== cheapest.name && (byModel[priciest.name] || 0) / totalCost > 0.7
        && priciest.price.input >= cheapest.price.input * 3) {
      out.push({ type: 'model-choice', key: 'model-choice', level: 'info',
        params: { model: priciest.name, price: priciest.price.input, cheap: cheapest.name, multiple: r2(priciest.price.input / Math.max(cheapest.price.input, 1e-9)) },
        text: `费用主要来自 ${priciest.name}（输入单价 $${priciest.price.input}/1M，约为 ${cheapest.name} 的 ${r2(priciest.price.input / Math.max(cheapest.price.input, 1e-9))} 倍）。简单任务可考虑切到 ${cheapest.name}，复杂任务保留 ${priciest.name}。`,
        textEn: `Most cost comes from ${priciest.name} (input $${priciest.price.input}/1M, about ${r2(priciest.price.input / Math.max(cheapest.price.input, 1e-9))}x ${cheapest.name}). Consider ${cheapest.name} for simple tasks and keep ${priciest.name} for complex ones.` });
    }
  }
  if (rpm) {
    for (const [name, s] of Object.entries(rpm.byModel || {})) {
      if (s.limit && s.rpm >= s.limit * 0.8) out.push({ type: 'rpm', key: 'rpm-model', level: 'warn', params: { model: name, rpm: s.rpm, limit: s.limit, pct: r2(s.rpm / s.limit * 100) },
        text: `${name} 当前约 ${s.rpm} RPM，已达配置上限 ${s.limit} 的 ${r2(s.rpm / s.limit * 100)}%。可错峰发送、降低并发，或调高上限配置。`,
        textEn: `${name} is at about ${s.rpm} RPM, ${r2(s.rpm / s.limit * 100)}% of the configured limit ${s.limit}. Stagger requests, lower concurrency, or raise the limit.` });
    }
    if (rpm.limit && rpm.rpm >= rpm.limit * 0.8) out.push({ type: 'rpm', key: 'rpm-global', level: 'warn', params: { rpm: rpm.rpm, limit: rpm.limit, pct: r2(rpm.rpm / rpm.limit * 100) },
      text: `全局约 ${rpm.rpm} RPM，已达配置上限 ${rpm.limit} 的 ${r2(rpm.rpm / rpm.limit * 100)}%。可错峰发送或降低并发。`,
      textEn: `Global rate is about ${rpm.rpm} RPM, ${r2(rpm.rpm / rpm.limit * 100)}% of the configured limit ${rpm.limit}. Stagger requests or lower concurrency.` });
  }
  return out;
}

// Quota view per model/upstream. model.quota: {total?, balance?, lowPct?}
// balance (manual or queried) wins; otherwise remaining = total - spent.
export function quotaView(model, spent = 0) {
  const q = model?.quota;
  if (!q || (q.total == null && q.balance == null)) return null;
  const total = q.total ?? null;
  const remaining = q.balance != null ? q.balance : Math.max(0, total - spent);
  const used = total != null ? Math.max(0, total - remaining) : spent;
  const usedPct = total ? r2(used / total * 100) : null;
  const lowPct = q.lowPct ?? 20;
  const remainingPct = total ? r2(remaining / total * 100) : null;
  return { model: model.name, total, remaining: r6(remaining), used: r6(used), usedPct, remainingPct,
    low: remainingPct != null && remainingPct <= lowPct, source: q.balance != null ? 'balance' : 'total-spent',
    note: '额度为手动填写或接口查询值，仅供参考', noteEn: 'Quota is entered manually or queried via API, for reference only' };
}

// Exhaustion forecast: weighted burn rate from 1h / 24h / 7d windows.
export function forecast(remaining, records, now = Date.now()) {
  if (remaining == null) return null;
  const rows = (records || []).filter(r => r.cost != null);
  if (rows.length < 3) return { insufficient: true, samples: rows.length, note: '样本不足，暂无法预测', noteEn: 'Not enough samples to forecast yet' };
  const windows = [
    { ms: 3600000, weight: 0.5 }, { ms: 86400000, weight: 0.3 }, { ms: 7 * 86400000, weight: 0.2 },
  ];
  let ratePerDay = 0, weightSum = 0;
  for (const w of windows) {
    const inWin = rows.filter(r => r.at >= now - w.ms);
    if (!inWin.length) continue;
    // Use actual span covered (at least the window fraction observed) to avoid
    // understating rate when history is shorter than the window.
    const spanMs = Math.min(w.ms, Math.max(now - Math.min(...inWin.map(r => r.at)), 60000));
    const cost = inWin.reduce((s, r) => s + r.cost, 0);
    ratePerDay += (cost / (spanMs / 86400000)) * w.weight;
    weightSum += w.weight;
  }
  if (!weightSum || ratePerDay <= 0) return { insufficient: true, samples: rows.length, note: '样本不足，暂无法预测', noteEn: 'Not enough samples to forecast yet' };
  ratePerDay /= weightSum;
  const days = remaining / ratePerDay;
  return { insufficient: false, samples: rows.length, ratePerDay: r6(ratePerDay),
    remainingDays: r2(days), eta: new Date(now + days * 86400000).toISOString(),
    note: '按最近消耗速度加权推算，仅供参考', noteEn: 'Weighted estimate from recent spend rate, for reference only' };
}

// RPM / TPM over the last 60 seconds, global and per model.
export function rpmStats(records, models = [], cfgLimit = null, now = Date.now()) {
  const recent = (records || []).filter(r => r.at >= now - 60000);
  const byModel = {};
  for (const m of models) byModel[m.name] = { rpm: 0, tpm: 0, limit: m.rpmLimit ?? null, nearLimit: false };
  for (const r of recent) {
    if (!byModel[r.model]) byModel[r.model] = { rpm: 0, tpm: 0, limit: null, nearLimit: false };
    byModel[r.model].rpm++;
    byModel[r.model].tpm += (r.input || 0) + (r.output || 0);
  }
  for (const s of Object.values(byModel)) s.nearLimit = !!(s.limit && s.rpm >= s.limit * 0.8);
  const rpm = recent.length;
  return { rpm, tpm: recent.reduce((s, r) => s + (r.input || 0) + (r.output || 0), 0),
    limit: cfgLimit ?? null, nearLimit: !!(cfgLimit && rpm >= cfgLimit * 0.8), byModel };
}
