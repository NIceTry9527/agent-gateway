// Orca compatibility: recognise Orca workspaces / tabs / manager-worker
// session divisions, map split subtasks onto Orca-style session names, and
// export a JSON manifest Orca-side tooling can import.
//
// Pure functions only: no I/O, no network, no model calls, no dependencies.
// Orca reaches the gateway the same way DSH / Codex do: point the provider
// baseURL in Orca's agent settings at http://127.0.0.1:57322/v1 (Chat
// Completions or Responses). Session identity is read, when present, from
// x-orca-* headers, an Orca user-agent, or body metadata — all optional;
// without them the gateway still works and simply shows no Orca division.

const clean = (v, max = 80) => {
  let raw = String(v ?? '');
  try { raw = decodeURIComponent(raw); } catch { /* plain value */ }
  const s = raw.replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};

// Read Orca session identity from headers / body metadata. Returns null
// when nothing Orca-shaped is present.
export function detectOrcaSession(req = {}, body = null) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers || {})) headers[String(k).toLowerCase()] = v;
  const meta = (body && typeof body === 'object' && body.metadata && typeof body.metadata === 'object')
    ? body.metadata : {};
  const orcaMeta = (meta.orca && typeof meta.orca === 'object') ? meta.orca : {};
  const ua = String(headers['user-agent'] || '').toLowerCase();
  const workspace = clean(headers['x-orca-workspace'] || orcaMeta.workspace || meta.orca_workspace);
  const session = clean(headers['x-orca-session'] || headers['x-orca-tab']
    || orcaMeta.session || orcaMeta.tab || meta.orca_session || meta.orca_tab);
  const role = clean(headers['x-orca-role'] || orcaMeta.role || meta.orca_role, 24);
  const isOrca = ua.includes('orca')
    || String(headers['x-agent'] || '').toLowerCase() === 'orca'
    || !!(workspace || session || headers['x-orca-workspace'] || headers['x-orca-session']);
  if (!isOrca) return null;
  return {
    agent: 'orca',
    workspace: workspace || 'default',
    session: session || null,
    tab: session || null,
    role: role || null,
    // Manager tabs coordinate; worker tabs own one fixed subtask each.
    kind: /经理|manager|lead|主/.test(role || session || '') ? 'manager' : 'worker',
  };
}

// Parse a manager/worker division written in prose, e.g.
//   两位员工分工
//   小黑负责：产品边界；用户流程；UI 验收。
//   小蓝负责：Rust workspace；音频引擎；测试基准 CI。
//   P1 离线 WAV 播放、时间线、混音、导出 … P6 VST3 插件隔离
// Returns { workers: [{name, responsibilities[]}], phases: [{id, title}] }.
export function parseOrcaDivision(text) {
  const src = String(text || '');
  const workers = [];
  const workerRe = /([^\s：:；;，,。\n]{1,16}?)(?:负责|responsible for)\s*[:：]?\s*([^\n]+)/gi;
  for (const m of src.matchAll(workerRe)) {
    const name = clean(m[1].replace(/^(?:两位|员工|分工|其中|由)+/, ''), 24);
    if (!name || /^(?:两位|员工|分工)$/.test(name)) continue;
    const responsibilities = m[2]
      .replace(/。\s*$/, '')
      .split(/[；;、,，]/)
      .map(s => clean(s.replace(/^[•\-*]\s*/, ''), 48))
      .filter(Boolean);
    if (responsibilities.length) workers.push({ name, responsibilities });
  }
  const phases = [];
  for (const m of src.matchAll(/\b(P\d{1,2})\b\s*[:：]?\s*([^\n↓]{2,60})/g)) {
    const title = clean(m[2], 60);
    if (title && !phases.some(p => p.id === m[1])) phases.push({ id: m[1], title });
  }
  phases.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return { workers, phases };
}

const WORKER_SUFFIX = ['小黑', '小蓝', '小青', '小紫', '小橙', '小绿', '小红', '小灰'];

// Map split subtasks onto Orca tabs: one manager (main) session plus one
// fixed worker session per subtask. opts.names / opts.workspace /
// opts.managerName / opts.phases customise the naming; a parsed division
// (opts.division) supplies worker names and phases when present.
export function mapSubtasksToOrca(preview, opts = {}) {
  const subtasks = Array.isArray(preview) ? preview : (preview && preview.subtasks) || [];
  const division = opts.division || null;
  const workspace = clean(opts.workspace, 60) || 'default';
  const managerName = clean(opts.managerName, 40) || '经理（主会话）';
  const phases = Array.isArray(opts.phases) && opts.phases.length
    ? opts.phases : (division && division.phases) || [];
  const sessions = subtasks.map((t, i) => {
    const fromDivision = division && division.workers && division.workers[i];
    const name = clean((opts.names && opts.names[i]) || (fromDivision && `员工${fromDivision.name}`), 40)
      || `员工${WORKER_SUFFIX[i] || (i + 1)}`;
    return {
      id: t.id,
      name,
      tab: name,
      role: 'worker',
      workspace,
      responsibility: t.responsibility || {
        name: t.title,
        scope: (t.scope && (t.scope.files || t.scope.modules)) || [],
        fixed: true,
        status: 'pending',
      },
      goal: t.goal || t.title,
      goalEn: t.goalEn || null,
      dependsOn: Array.isArray(t.dependsOn) ? [...t.dependsOn] : [],
      status: 'pending',
    };
  });
  return {
    workspace,
    manager: { name: managerName, tab: managerName, role: 'manager', workspace, status: 'active' },
    sessions,
    phases,
  };
}

// JSON manifest for Orca-side import: workspace, session names, fixed
// responsibilities, shared prefix, phases and per-session request bodies.
// Building it sends nothing; splitting still needs panel confirmation.
export function toOrcaBundle(preview, opts = {}) {
  const subtasks = Array.isArray(preview) ? preview : (preview && preview.subtasks) || [];
  const sharedPrefix = (!Array.isArray(preview) && preview && preview.sharedPrefix) || opts.sharedPrefix || '';
  const mapped = mapSubtasksToOrca(preview, opts);
  const model = opts.model ?? (!Array.isArray(preview) && preview && preview.model) ?? 'default';
  return {
    kind: 'agent-gateway/orca-import',
    version: 1,
    workspace: mapped.workspace,
    manager: mapped.manager,
    sharedPrefix,
    phases: mapped.phases,
    sessions: mapped.sessions.map((s, i) => {
      const t = subtasks[i] || {};
      return {
        ...s,
        model,
        messages: [
          { role: 'system', content: sharedPrefix },
          {
            role: 'user',
            content: [
              `固定职责：只完成「${t.title || s.name}」这一项的开发和完善，范围外事项回主会话处理，不要扩大范围。`,
              t.goal ? `目标：${t.goal}` : '',
              s.dependsOn.length ? `依赖：${s.dependsOn.join('、')}（请在其结果基础上完成）` : '',
              '',
              t.content || '',
              '',
              '只完成本子任务并输出可直接汇总的结果；单轮可答完的短活不要拆分或凑轮数。',
              'Complete only this fixed subtask and return a result that can be summarised directly; do not pad rounds.',
            ].filter(line => line !== '').join('\n'),
          },
        ],
      };
    }),
    note: 'Orca 导入清单仅供导出与人工确认，不会自动发送或自动拆分；每个子会话固定只做一项，范围互不重叠',
    noteEn: 'Orca import manifest for export and manual review only; nothing is sent or split automatically. Each sub-session owns one fixed item with non-overlapping scope',
  };
}

// Group live conversations into an Orca workspace / division view for the
// panel. Conversations without Orca identity are grouped under their agent.
export function orcaView(conversations = []) {
  const workspaces = new Map();
  for (const c of conversations || []) {
    const o = c && c.orca;
    if (!o) continue;
    const ws = o.workspace || 'default';
    if (!workspaces.has(ws)) workspaces.set(ws, { workspace: ws, manager: null, sessions: [] });
    const entry = {
      conversation: c.id,
      name: o.session || c.id,
      role: o.role || null,
      kind: o.kind || 'worker',
      model: c.model || null,
      requests: c.requests || 0,
      cost: c.cost || 0,
      lastAt: c.lastAt || 0,
      archived: !!c.archived,
    };
    const group = workspaces.get(ws);
    if (entry.kind === 'manager' && !group.manager) group.manager = entry;
    else group.sessions.push(entry);
  }
  return [...workspaces.values()].map(g => ({
    ...g,
    sessions: g.sessions.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)),
  }));
}
