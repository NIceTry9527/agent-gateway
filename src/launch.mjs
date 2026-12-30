// App-style launcher for agent-gateway (Windows double-click friendly).
//
// What it does:
//   1. Reads the port from config.json (default: next to the repo root,
//      or a path passed as the first argument; default port 57322).
//   2. If nothing is listening on that port, starts the gateway detached
//      and hidden. If something already listens, it does NOT start a
//      second copy.
//   3. Waits for the port, reads the tokenized panel URL from
//      panel-url.txt (written by the gateway next to the config), and
//      opens it in a Microsoft Edge --app window (standalone app window,
//      no address bar). Without Edge it falls back to the default browser.
//   4. Exits. Closing the app window does not stop the gateway; the
//      gateway keeps running detached until stopped manually.
//
// Tray icon: not provided. Node has no built-in tray API, and a tray icon
// would need a native helper binary or an extra dependency, which this
// project deliberately avoids (zero dependencies, not a big app). The
// launcher + standalone app window is the substitute: double-click again
// any time to reopen the panel; an already-running gateway is reused.
//
// The panel token is never printed; it is only read from panel-url.txt
// and passed to the browser.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 57322;
const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.join(SRC_DIR, '..');
export const GATEWAY_ENTRY = path.join(SRC_DIR, 'gateway.mjs');

// Config path: explicit argument wins, else <root>/config.json (the same
// default the gateway itself uses).
export function resolveConfigPath(arg, rootDir = ROOT_DIR) {
  if (arg) return path.resolve(arg);
  return path.join(rootDir, 'config.json');
}

// Read config JSON tolerantly: a missing file means gateway defaults.
// Returns {} when missing/unreadable so the launcher can still probe the
// default port; a malformed config will surface when the gateway starts.
export function readConfig(configPath, readFile = p => fs.readFileSync(p, 'utf8')) {
  try {
    const cfg = JSON.parse(readFile(configPath));
    return cfg && typeof cfg === 'object' ? cfg : {};
  } catch { return {}; }
}

export function portFromConfig(cfg) {
  const port = Number(cfg?.port);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
}

export function panelUrlFilePath(configPath) {
  return path.join(path.dirname(path.resolve(configPath)), 'panel-url.txt');
}

// Accept only a loopback panel URL with a token, so a stale or edited
// panel-url.txt cannot send the launcher to some other address.
export function parsePanelUrl(text) {
  const url = String(text || '').trim().split(/\s+/)[0] || '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:') return null;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return null;
    if (u.pathname !== '/__panel') return null;
    if (!u.searchParams.get('token')) return null;
    return u.toString();
  } catch { return null; }
}

// panel-url.txt first; if it is missing but the config fixes a
// panelToken, the URL can be reconstructed exactly.
export function readPanelUrl(configPath, cfg = {}, readFile = p => fs.readFileSync(p, 'utf8')) {
  try {
    const url = parsePanelUrl(readFile(panelUrlFilePath(configPath)));
    if (url) return url;
  } catch { /* fall through to fixed-token reconstruction */ }
  if (typeof cfg.panelToken === 'string' && cfg.panelToken) {
    return `http://127.0.0.1:${portFromConfig(cfg)}/__panel?token=${encodeURIComponent(cfg.panelToken)}`;
  }
  return null;
}

// TCP probe: resolves true when something accepts a connection on
// 127.0.0.1:<port>. `connect` is injectable for tests.
export function isPortListening(port, {
  host = '127.0.0.1', timeoutMs = 800,
  connect = (p, h) => net.connect(p, h),
} = {}) {
  return new Promise(resolve => {
    let done = false;
    const finish = value => { if (!done) { done = true; resolve(value); } };
    let socket;
    try { socket = connect(port, host); } catch { return finish(false); }
    socket.setTimeout?.(timeoutMs);
    socket.once('connect', () => { socket.destroy?.(); finish(true); });
    socket.once('timeout', () => { socket.destroy?.(); finish(false); });
    socket.once('error', () => finish(false));
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function waitFor(check, { timeoutMs = 15000, intervalMs = 250, sleepFn = sleep } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleepFn(intervalMs);
  }
}

// Decision, kept pure for tests: reuse a running gateway, never start a
// second one on the same port.
export function planLaunch({ running }) {
  return { startGateway: !running, openPanel: true, reuseRunning: !!running };
}

export function edgeCandidates(env = process.env) {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  return roots.map(root => path.win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
}

export function findEdge(env = process.env, exists = p => fs.existsSync(p)) {
  return edgeCandidates(env).find(p => exists(p)) || null;
}

// Edge --app gives a standalone window with no address bar / tabs.
export function buildEdgeArgs(url) {
  return [`--app=${url}`, '--window-size=1280,860'];
}

// Command used to open the panel. Edge app window when available;
// otherwise the OS default browser (rundll32 on Windows avoids cmd.exe
// re-parsing the URL). Non-Windows fallbacks keep `npm run launch`
// usable on a dev machine, but Windows is the target.
export function buildOpenCommand({ url, edgePath = null, platform = process.platform }) {
  if (edgePath) return { command: edgePath, args: buildEdgeArgs(url), kind: 'edge-app' };
  if (platform === 'win32') {
    return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], kind: 'default-browser' };
  }
  if (platform === 'darwin') return { command: 'open', args: [url], kind: 'default-browser' };
  return { command: 'xdg-open', args: [url], kind: 'default-browser' };
}

function spawnDetached(command, args, options, spawnFn) {
  const child = spawnFn(command, args, {
    detached: true, stdio: 'ignore', windowsHide: true, ...options,
  });
  child.unref?.();
  return child;
}

// Full launch. Every side effect is injectable (deps) so tests never
// start a real gateway or browser. Returns a summary; throws with a
// short bilingual message when the gateway does not come up or no panel
// URL can be found.
export async function launch({
  configArg = null, rootDir = ROOT_DIR, open = true,
  env = process.env, platform = process.platform,
} = {}, deps = {}) {
  const {
    readFile, exists,
    probe = port => isPortListening(port),
    spawnFn = spawn,
    sleepFn = sleep,
    gatewayEntry = GATEWAY_ENTRY,
    nodePath = process.execPath,
    waitTimeoutMs = 15000,
  } = deps;

  const configPath = resolveConfigPath(configArg, rootDir);
  const cfg = readConfig(configPath, readFile);
  const port = portFromConfig(cfg);

  const running = await probe(port);
  const plan = planLaunch({ running });
  let started = false;
  if (plan.startGateway) {
    spawnDetached(nodePath,
      ['--max-old-space-size=128', gatewayEntry, configPath],
      { cwd: rootDir }, spawnFn);
    started = true;
    const up = await waitFor(() => probe(port), { timeoutMs: waitTimeoutMs, sleepFn });
    if (!up) {
      throw new Error(
        `网关在 ${waitTimeoutMs / 1000} 秒内没有监听端口 ${port}，请检查 config.json 后重试。` +
        ` / Gateway did not listen on port ${port} in time; check config.json and retry.`);
    }
  }

  // The gateway writes panel-url.txt before it starts listening, so by
  // the time the port answers the file holds the current token. Retry a
  // few times anyway for the already-running / slow-disk cases.
  const url = await waitFor(
    () => readPanelUrl(configPath, cfg, readFile),
    { timeoutMs: Math.min(waitTimeoutMs, 5000), intervalMs: 200, sleepFn });
  if (!url) {
    throw new Error(
      `找不到带令牌的面板地址（${panelUrlFilePath(configPath)}）。` +
      ` / No tokenized panel URL found in panel-url.txt next to the config.`);
  }

  let openedWith = null;
  if (open) {
    const edgePath = platform === 'win32' ? findEdge(env, exists) : null;
    const cmd = buildOpenCommand({ url, edgePath, platform });
    spawnDetached(cmd.command, cmd.args, {}, spawnFn);
    openedWith = cmd.kind;
  }
  return { configPath, port, started, reused: plan.reuseRunning, url, openedWith };
}

function parseArgs(argv) {
  const opts = { configArg: null, open: true, help: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--no-open') opts.open = false;
    else if (!opts.configArg) opts.configArg = arg;
  }
  return opts;
}

const HELP = `Agent Gateway launcher / 启动器
Usage: node src/launch.mjs [config.json] [--no-open]
  Starts the gateway if it is not already running on the config port
  (default 57322), then opens the panel in an Edge app window
  (default browser when Edge is absent). Closing the window does not
  stop the gateway. Double-click "Agent Gateway.cmd" instead of typing.
  网关未运行时自动启动，已运行则直接打开面板（Edge 独立窗口，
  无 Edge 时用默认浏览器）；关窗口不停止网关。`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(HELP); process.exit(0); }
  launch(opts).then(r => {
    const opened = r.openedWith ? '，面板已打开' : '';
    console.log(r.started
      ? `网关已启动（端口 ${r.port}）${opened}。/ Gateway started on port ${r.port}${r.openedWith ? '; panel opened' : ''}.`
      : `网关已在运行（端口 ${r.port}）${opened}。/ Gateway already running on port ${r.port}${r.openedWith ? '; panel opened' : ''}.`);
  }).catch(err => {
    console.error(err.message);
    process.exit(1);
  });
}
