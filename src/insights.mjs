// Insights layer: cache economics, latency distribution, error profile,
// context health, cost forecast, model comparison, request waterfall.
// Pure functions over recorded metrics, no I/O, neutral data only.

const r2 = n => +(+n || 0).toFixed(2);
const r6 = n => +(+n || 0).toFixed(6);

export function percentile(values, p) {
  const v = (values || []).filter(x => x != null && isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const idx = Math.min(v.length - 1, Math.max(0, Math.ceil(p / 100 * v.length) - 1));
  return v[idx];
}
const dist = values => {
  const v = (values || []).filter(x => x != null && isFinite(x));
  if (!v.length) return { samples: 0, p50: null, p95: null, max: null, avg: null };
  return { samples: v.length, p50: r2(percentile(v, 50)), p95: r2(percentile(v, 95)),
    max: r2(Math.max(...v)), avg: r2(v.reduce((a, b) => a + b, 0) / v.length) };
};

// 1. Cache economics: money saved by cached reads vs full input price,
// drop attribution counts, keepalive ping cost vs rebuild cost.
export function cacheEconomics(records = [], models = [], events = [], keepaliveCfg = {}) {
  const priceOf = name => models.find(m => m.name === name)?.price || null;
  let saved = 0, cachedTokens = 0, inputTokens = 0, priced = 0;
  for (const r of records) {
    cachedTokens += r.cached || 0; inputTokens += r.input || 0;
    const p = priceOf(r.model);
    if (p && r.cached) {
      const ratio = models.find(m => m.name === r.model)?.ratio ?? p.ratio ?? 1;
      saved += (r.cached * ((p.input || 0) - (p.cached ?? p.input ?? 0)) / 1e6) * ratio;
      priced++;
    }
  }
  const drops = { 'prefix-changed': 0, 'model-switched': 0, 'idle-expired': 0, 'upstream-miss': 0 };
  for (const r of records) if (r.dropReason && drops[r.dropReason] != null) drops[r.dropReason]++;
  for (const e of events) if (e.type === 'cache-drop' && e.reason && drops[e.reason] != null && !records.length) drops[e.reason]++;
  // Keepalive vs rebuild, based on the most recent priced request's prefix size.
  let keepalive = null;
  const lastPriced = [...records].reverse().find(r => priceOf(r.model) && (r.cached || r.input));
  if (lastPriced) {
    const m = models.find(x => x.name === lastPriced.model);
    const p = m.price, ratio = m.ratio ?? p.ratio ?? 1;
    const prefixTokens = lastPriced.cached || lastPriced.input || 0;
    const pingCost = prefixTokens * (p.cached ?? p.input ?? 0) / 1e6 * ratio;
    const rebuildCost = prefixTokens * (p.input || 0) / 1e6 * ratio;
    const intervalMin = (keepaliveCfg.intervalMs || 240000) / 60000;
    keepalive = { model: lastPriced.model, prefixTokens,
      pingCost: r6(pingCost), rebuildCost: r6(rebuildCost),
      costPerHour: r6(pingCost * 60 / intervalMin),
      breakEvenPings: pingCost > 0 ? r2(rebuildCost / pingCost) : null,
      note: '保活为周期性小请求维持缓存，重建为缓存过期后按输入价重新写入；按最近请求前缀规模估算，仅供参考',
      noteEn: 'Keepalive sends small periodic requests to hold the cache; rebuild re-writes it at input price after expiry. Estimated from the latest prefix size, for reference only' };
  }
  return { saved: r6(saved), cachedTokens, inputTokens,
    cachePct: inputTokens ? r2(cachedTokens / inputTokens * 100) : null,
    pricedSamples: priced, drops, dropTotal: Object.values(drops).reduce((a, b) => a + b, 0), keepalive,
    note: '节省金额为缓存读取与按输入价计费之差，仅供参考',
    noteEn: 'Savings are cached-read cost versus full input price, for reference only' };
}

// 2. Latency distribution + slow request marking (TTFT above P95 or threshold).
export function latencyStats(records = [], slowTtftMs = 5000) {
  const ttft = dist(records.map(r => r.ttftMs));
  const tps = dist(records.map(r => r.tps));
  const duration = dist(records.map(r => r.durationMs));
  const threshold = Math.max(slowTtftMs, ttft.p95 || 0);
  const slow = records.filter(r => r.ttftMs != null && r.ttftMs >= threshold && records.length >= 5)
    .map(r => ({ at: r.at, model: r.model, ttftMs: r.ttftMs, durationMs: r.durationMs, status: r.status }));
  return { ttft, tps, duration, slowThresholdMs: records.length >= 5 ? Math.round(threshold) : slowTtftMs, slow: slow.slice(-20) };
}

// 3. Error profile: status classes, circuit opens, failover records.
export function errorProfile(records = [], events = []) {
  const counts = { http429: 0, http5xx: 0, http4xx: 0, timeout: 0, network: 0, ok: 0, other: 0 };
  for (const r of records) {
    if (r.status === 429) counts.http429++;
    else if (r.status >= 500) counts.http5xx++;
    else if (r.status >= 400) counts.http4xx++;
    else if (r.status) counts.ok++;
    else counts.other++;
  }
  for (const e of events) {
    if (e.type === 'failover' || e.type === 'circuit-open') {
      const reason = String(e.reason || '');
      if (/TTFT_TIMEOUT|timeout/i.test(reason)) counts.timeout++;
      else if (reason && !/HTTP \d+/.test(reason)) counts.network++;
    }
  }
  const circuitOpens = events.filter(e => e.type === 'circuit-open')
    .map(e => ({ at: e.at, model: e.model, cooldownMs: e.cooldownMs }));
  const failovers = events.filter(e => e.type === 'failover' || e.type === 'manual-switch')
    .map(e => ({ at: e.at, from: e.from || null, to: e.to, reason: e.reason || e.type }));
  const total = records.length;
  const errors = counts.http429 + counts.http5xx + counts.http4xx;
  return { counts, total, errorRatePct: total ? r2(errors / total * 100) : null,
    circuitOpens: circuitOpens.slice(-20), circuitOpenCount: circuitOpens.length,
    failovers: failovers.slice(-20), failoverCount: failovers.length };
}

// 4. Context health per conversation: growth per request, rounds until the
// compression threshold, tool-result share of the composition.
export function contextHealth(conversations = [], records = [], models = [], compression = {}) {
  const limitOf = name => models.find(m => m.name === name)?.contextLimit || compression.contextLimit || 200000;
  const lightAt = compression.light ?? 0.6;
  return conversations.map(c => {
    const rows = records.filter(r => r.conversation === c.id && r.input != null);
    let growthPerRequest = null;
    if (rows.length >= 2) {
      const first = rows[0].input, last = rows[rows.length - 1].input;
      growthPerRequest = Math.round((last - first) / (rows.length - 1));
    }
    const limit = limitOf(c.model);
    const current = rows.length ? rows[rows.length - 1].input : (c.composition?.total || 0);
    const threshold = limit * lightAt;
    const roundsToCompression = growthPerRequest > 0
      ? Math.max(0, Math.ceil((threshold - current) / growthPerRequest)) : null;
    const comp = c.composition || {};
    const toolSharePct = comp.total ? r2((comp.toolResults || 0) / comp.total * 100) : null;
    return { id: c.id, agent: c.agent, model: c.model, requests: c.requests,
      currentTokens: current, contextLimit: limit,
      contextPct: limit ? r2(current / limit * 100) : null,
      growthPerRequest, roundsToCompression, toolSharePct, archived: !!c.archived };
  }).sort((a, b) => (b.contextPct || 0) - (a.contextPct || 0));
}

// 5. Cost forecast: projected today / this week from observed burn rate,
// plus per-conversation cost ranking.
export function costForecast(records = [], now = Date.now()) {
  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const weekStart = dayStart - ((new Date(now).getDay() + 6) % 7) * 86400000; // Monday
  const sum = rows => rows.reduce((s, r) => s + (r.cost || 0), 0);
  const todayRows = records.filter(r => r.at >= dayStart);
  const weekRows = records.filter(r => r.at >= weekStart);
  const elapsedDay = Math.max((now - dayStart) / 86400000, 1 / 24);
  const elapsedWeek = Math.max((now - weekStart) / 86400000, 1 / 24);
  const todaySpent = sum(todayRows), weekSpent = sum(weekRows);
  const byConv = {};
  for (const r of records) {
    const k = r.conversation || 'unknown';
    byConv[k] = byConv[k] || { conversation: k, agent: r.agent, model: r.model, cost: 0, requests: 0 };
    byConv[k].cost += r.cost || 0; byConv[k].requests++; byConv[k].model = r.model;
  }
  const ranking = Object.values(byConv).map(x => ({ ...x, cost: r6(x.cost) }))
    .sort((a, b) => b.cost - a.cost).slice(0, 10);
  return { todaySpent: r6(todaySpent),
    todayProjected: todayRows.length >= 3 ? r6(todaySpent / elapsedDay) : null,
    weekSpent: r6(weekSpent),
    weekProjected: weekRows.length >= 3 ? r6(weekSpent / elapsedWeek * 7) : null,
    samples: records.length, ranking,
    note: '按今日/本周已消耗速度线性推算，仅供参考',
    noteEn: 'Linear projection from today/this week spend rate, for reference only' };
}

// 6. Model comparison side by side.
export function modelCompare(records = [], models = []) {
  const names = [...new Set([...models.map(m => m.name), ...records.map(r => r.model)])];
  return names.map(name => {
    const rows = records.filter(r => r.model === name);
    const input = rows.reduce((s, r) => s + (r.input || 0), 0);
    const cached = rows.reduce((s, r) => s + (r.cached || 0), 0);
    const cost = rows.reduce((s, r) => s + (r.cost || 0), 0);
    const errors = rows.filter(r => r.status >= 400).length;
    const ttft = dist(rows.map(r => r.ttftMs));
    const tps = dist(rows.map(r => r.tps));
    return { model: name, requests: rows.length,
      ttftP50: ttft.p50, ttftP95: ttft.p95, tpsP50: tps.p50,
      cachePct: input ? r2(cached / input * 100) : null,
      cost: r6(cost), costPerRequest: rows.length ? r6(cost / rows.length) : null,
      errorRatePct: rows.length ? r2(errors / rows.length * 100) : null };
  }).sort((a, b) => b.requests - a.requests);
}

// 7. Single-request waterfall: queue wait / first token / generation.
export function waterfall(record) {
  if (!record) return null;
  const queueMs = Math.max(0, Math.round(record.queueMs || 0));
  const ttftMs = Math.max(0, Math.round(record.ttftMs || 0));
  const durationMs = Math.max(ttftMs, Math.round(record.durationMs || 0));
  return { queueMs, firstTokenMs: Math.max(0, ttftMs - queueMs),
    generationMs: Math.max(0, durationMs - ttftMs), totalMs: durationMs };
}

export function insights({ records = [], conversations = [], models = [], events = [], compression = {}, keepalive = {}, now = Date.now() } = {}) {
  return {
    cache: cacheEconomics(records, models, events, keepalive),
    latency: latencyStats(records),
    errors: errorProfile(records, events),
    context: contextHealth(conversations, records, models, compression),
    forecast: costForecast(records, now),
    models: modelCompare(records, models),
  };
}
