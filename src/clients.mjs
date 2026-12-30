// Classification is a display hint, never a routing/authorization decision.
// Keep the vocabulary bounded. Do not retain the headers or inspect prompts.
const rules = [
  ['translation', /immersive[-_ ]?translat|openai[-_ ]?translator|pot[-_ ]?app|bobplugin|\bbob\b|deepl|translate|translator|translation/i],
  ['writing', /obsidian|novelcrafter|sillytavern-writer|sudowrite|typora|scrivener|notion|logseq|writing|writer|muse[-_ ]?editor|pagekin/i],
  ['ide', /cursor|visual studio|vs[-_ ]?code|jetbrains|windsurf|\bcontinue\b|cline|roo[-_ ]?code|copilot|intellij|pycharm|\bide\b/i],
  ['agent', /\bagent\b|codex|claude[-_ ]?code|gemini[-_ ]?cli|opencode|\bdsh\b|deepseek[-_ ]?harness|\borca\b|aider|\bpi[-_ ]?agent\b/i],
  ['chat', /cherry[-_ ]?studio|chatbox|chatwise|chatgpt|chatbot|nextchat|lobe[-_ ]?chat|open[-_ ]?webui|sillytavern|typingmind|jan\.ai|\bchat\b/i],
  ['browser', /mozilla\/|chrome\/|firefox\/|safari\/|edg\/|browser|(?:chrome|moz|safari-web)-extension:/i],
];

export function softwareOf(headers, orca = false) {
  if (orca) return 'agent';
  for (const key of ['x-client-type', 'x-client-name', 'x-app-name', 'x-title', 'x-agent', 'user-agent', 'origin']) {
    const hint = headers[key];
    if (!hint) continue;
    const match = rules.find(([, re]) => re.test(hint));
    if (match) return match[0];
  }
  return 'unknown';
}

export function softwareStats(records) {
  const groups = Object.create(null);
  for (const r of records) {
    if (!r.software) continue; // disabled for this request
    const g = groups[r.software] ??= { requests: 0, cost: 0, input: 0, cached: 0, cachePct: null };
    g.requests++;
    g.cost += r.cost || 0;
    g.input += r.input || 0;
    g.cached += r.cached || 0;
  }
  for (const g of Object.values(groups)) {
    g.cost = +g.cost.toFixed(6);
    if (g.input) g.cachePct = +(100 * g.cached / g.input).toFixed(1);
  }
  return groups;
}
