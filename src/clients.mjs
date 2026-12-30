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

const NAME_KEYS=['x-client-name','x-app-name','x-title','x-client-type','x-agent'];
export function clientNameOf(headers){
  for(const k of NAME_KEYS){const v=headers[k];if(v&&typeof v==='string'){const n=v.trim().slice(0,48).replace(/[^\w .\-/]/g,'');if(n)return n;}}
  const ua=headers['user-agent']||'';
  const m=ua.match(/^([A-Za-z][\w.-]{1,30})[/ ]/);
  if(m&&!/^(mozilla|chrome|firefox|safari|edg|node|python|curl|wget)$/i.test(m[1]))return m[1];
  if(/mozilla\/|chrome\/|edg\//i.test(ua))return 'Browser';
  return null;
}
// Candidate software for manual pick when nothing was detected recently.
// protocol: wizard entrance to preselect. Examples only; any client that
// lets the user edit its API base URL works the same way.
export const CLIENT_CANDIDATES=[
 {id:'dsh',name:'DeepSeek Harness (DSH)',category:'agent',protocol:'chat'},
 {id:'codex',name:'Codex',category:'agent',protocol:'chat'},
 {id:'orca',name:'Orca',category:'agent',protocol:'chat'},
 {id:'claude-code',name:'Claude Code',category:'agent',protocol:'anthropic'},
 {id:'gemini-cli',name:'Gemini CLI',category:'agent',protocol:'gemini'},
 {id:'chatbox',name:'Chatbox / Cherry Studio',category:'chat',protocol:'chat'},
 {id:'obsidian',name:'Obsidian 写作插件',category:'writing',protocol:'chat'},
 {id:'immersive',name:'沉浸式翻译',category:'translation',protocol:'chat'},
 {id:'continue',name:'Continue / Cline (IDE)',category:'ide',protocol:'chat'},
 {id:'ollama-client',name:'Ollama 客户端',category:'chat',protocol:'ollama'},
 {id:'browser-ext',name:'浏览器扩展',category:'browser',protocol:'chat'},
 {id:'other',name:'其他可改地址的软件',category:'unknown',protocol:'chat'},
];
// Most recent software actually calling the gateway, newest first.
// Only bounded metadata already kept on request records is used.
export function activeClients(records,now=Date.now(),windowMs=30*60*1000){
  const groups=new Map();
  for(const r of records){
    if(!r.software||now-r.at>windowMs)continue;
    const proto=r.protocol==='responses'?'chat':(r.protocol||'chat').startsWith('ollama')?'ollama':(r.protocol||'chat');
    const key=(r.client||r.software)+'|'+proto;
    const g=groups.get(key)??{client:r.client||null,software:r.software,protocol:proto,model:r.model,requests:0,lastAt:0};
    g.requests++;if(r.at>=g.lastAt){g.lastAt=r.at;g.model=r.model;}
    groups.set(key,g);
  }
  return [...groups.values()].sort((a,b)=>b.lastAt-a.lastAt);
}
