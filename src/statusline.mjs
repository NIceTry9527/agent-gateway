#!/usr/bin/env node
// Codex custom status line provider (MCP stdio). One line:
// model · cache% · ctx% · TPS. Reads the gateway's local statusline endpoint.
// Usage in Codex: register as MCP server `agent-gateway-statusline` pointing at
// this file; enable Custom status line in /experimental, pick it in /statusline.
import readline from 'node:readline';

const gateway = process.env.AGENT_GATEWAY_URL || 'http://127.0.0.1:57322';
async function statusLine() {
  try {
    const token = process.env.AGENT_GATEWAY_PANEL_TOKEN;
    const local = new URL(gateway).hostname === '127.0.0.1';
    const r = await fetch(gateway + '/__panel/api/statusline', {
      headers: token && local ? { 'x-panel-token': token } : {}, redirect: 'error',
    });
    if (!r.ok) return 'agent-gateway · HTTP ' + r.status;
    return (await r.text()).trim();
  } catch { return 'agent-gateway · offline'; }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const reply = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  if (msg.method === 'initialize') {
    reply({ protocolVersion: msg.params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} }, serverInfo: { name: 'agent-gateway-statusline', version: '0.8.10' } });
  } else if (msg.method === 'tools/list') {
    reply({ tools: [{ name: 'statusline', description: 'One-line gateway status: model, cache %, context %, TPS',
      inputSchema: { type: 'object', properties: {} } }] });
  } else if (msg.method === 'tools/call') {
    reply({ content: [{ type: 'text', text: await statusLine() }] });
  } else if (msg.id != null) {
    reply({});
  }
});
