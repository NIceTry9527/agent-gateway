// Launcher: port detection, panel-url reading, Edge app-window command,
// and the "already running -> do not start a second gateway" decision.
// All side effects are injected; nothing real is spawned or opened.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PORT, resolveConfigPath, readConfig, portFromConfig,
  panelUrlFilePath, parsePanelUrl, readPanelUrl, isPortListening,
  planLaunch, edgeCandidates, findEdge, buildEdgeArgs, buildOpenCommand,
  launch,
} from '../src/launch.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const checkAsync = async (name, fn) => { await fn(); passed++; console.log('✔', name); };

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const URL_OK = 'http://127.0.0.1:57322/__panel?token=abc123';

// --- config path / port ---
check('默认配置路径为根目录 config.json，传参优先', () => {
  assert.equal(resolveConfigPath(null, '/gw'), path.join('/gw', 'config.json'));
  assert.equal(resolveConfigPath('/else/cfg.json', '/gw'), path.resolve('/else/cfg.json'));
});
check('端口从 config 读，非法/缺失回退 57322', () => {
  assert.equal(portFromConfig({ port: 60000 }), 60000);
  assert.equal(portFromConfig({}), DEFAULT_PORT);
  assert.equal(portFromConfig({ port: 0 }), DEFAULT_PORT);
  assert.equal(portFromConfig({ port: 99999 }), DEFAULT_PORT);
  assert.equal(portFromConfig({ port: 'x' }), DEFAULT_PORT);
  assert.equal(DEFAULT_PORT, 57322);
});
check('readConfig 缺文件返回空对象，有文件正常解析', () => {
  assert.deepEqual(readConfig('/nope.json', () => { throw new Error('ENOENT'); }), {});
  assert.deepEqual(readConfig('/c.json', () => '{"port":1234}'), { port: 1234 });
  assert.deepEqual(readConfig('/c.json', () => 'not json'), {});
});

// --- panel-url.txt ---
check('panel-url.txt 与 config 同目录', () => {
  assert.equal(panelUrlFilePath('/gw/config.json'), path.join('/gw', 'panel-url.txt'));
});
check('parsePanelUrl 只接受本机带令牌面板地址', () => {
  assert.equal(parsePanelUrl(URL_OK + '\n'), URL_OK);
  assert.equal(parsePanelUrl('https://evil.example/__panel?token=x'), null);
  assert.equal(parsePanelUrl('http://127.0.0.1:57322/__panel'), null);
  assert.equal(parsePanelUrl('http://127.0.0.1:57322/other?token=x'), null);
  assert.equal(parsePanelUrl('garbage'), null);
  assert.equal(parsePanelUrl(''), null);
});
check('readPanelUrl 读文件，缺文件时用固定 panelToken 拼地址', () => {
  assert.equal(readPanelUrl('/gw/config.json', {}, () => URL_OK + '\n'), URL_OK);
  const missing = () => { throw new Error('ENOENT'); };
  assert.equal(
    readPanelUrl('/gw/config.json', { port: 57322, panelToken: 'fixed' }, missing),
    'http://127.0.0.1:57322/__panel?token=fixed');
  assert.equal(readPanelUrl('/gw/config.json', {}, missing), null);
});

// --- port probe (injected connect) ---
const fakeSocket = event => () => {
  const s = new EventEmitter();
  s.setTimeout = () => {}; s.destroy = () => {};
  queueMicrotask(() => s.emit(event));
  return s;
};
await checkAsync('端口探测：连上=true，拒绝/超时=false', async () => {
  assert.equal(await isPortListening(57322, { connect: fakeSocket('connect') }), true);
  assert.equal(await isPortListening(57322, { connect: fakeSocket('error') }), false);
  assert.equal(await isPortListening(57322, { connect: fakeSocket('timeout') }), false);
  assert.equal(await isPortListening(57322, { connect: () => { throw new Error('x'); } }), false);
});

// --- decision: never start a second gateway ---
check('已运行不重复启动，未运行才启动', () => {
  assert.deepEqual(planLaunch({ running: true }),
    { startGateway: false, openPanel: true, reuseRunning: true });
  assert.deepEqual(planLaunch({ running: false }),
    { startGateway: true, openPanel: true, reuseRunning: false });
});

// --- Edge discovery / command construction ---
const WIN_ENV = {
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramFiles: 'C:\\Program Files',
  LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
};
check('Edge 候选路径覆盖 Program Files 与 LOCALAPPDATA', () => {
  const c = edgeCandidates(WIN_ENV);
  assert.equal(c.length, 3);
  assert.ok(c.every(p => p.endsWith('Microsoft\\Edge\\Application\\msedge.exe')));
  assert.deepEqual(edgeCandidates({}), []);
});
check('findEdge 按存在性注入返回首个命中，无则 null', () => {
  const onlySecond = p => p.startsWith('C:\\Program Files\\');
  assert.equal(findEdge(WIN_ENV, onlySecond),
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.equal(findEdge(WIN_ENV, () => false), null);
});
check('Edge 参数为 --app 独立窗口', () => {
  const args = buildEdgeArgs(URL_OK);
  assert.equal(args[0], `--app=${URL_OK}`);
});
check('打开命令：有 Edge 用 app 窗口，无 Edge 回退默认浏览器', () => {
  const edge = buildOpenCommand({ url: URL_OK, edgePath: 'C:\\msedge.exe', platform: 'win32' });
  assert.equal(edge.kind, 'edge-app');
  assert.equal(edge.command, 'C:\\msedge.exe');
  assert.equal(edge.args[0], `--app=${URL_OK}`);
  const fallback = buildOpenCommand({ url: URL_OK, edgePath: null, platform: 'win32' });
  assert.equal(fallback.kind, 'default-browser');
  assert.equal(fallback.command, 'rundll32.exe');
  assert.ok(fallback.args.includes(URL_OK));
});

// --- full launch orchestration with injected deps ---
const fakeDeps = ({ probe, edgeExists = true, panelUrl = URL_OK, cfg = { port: 57322 } }) => {
  const spawns = [];
  return {
    spawns,
    deps: {
      probe,
      readFile: p => {
        if (p.endsWith('panel-url.txt')) {
          if (!panelUrl) throw new Error('ENOENT');
          return panelUrl + '\n';
        }
        return JSON.stringify(cfg);
      },
      exists: () => edgeExists,
      spawnFn: (command, args, options) => {
        const child = { unrefCalled: false, unref() { this.unrefCalled = true; } };
        spawns.push({ command, args, options, child });
        return child;
      },
      sleepFn: async () => {},
      gatewayEntry: '/gw/src/gateway.mjs',
      nodePath: 'node.exe',
      waitTimeoutMs: 60,
    },
  };
};
const launchOpts = { configArg: '/gw/config.json', rootDir: '/gw', env: WIN_ENV, platform: 'win32' };

await checkAsync('网关已运行时只开面板、不重复启动', async () => {
  const { spawns, deps } = fakeDeps({ probe: async () => true });
  const r = await launch(launchOpts, deps);
  assert.equal(r.started, false);
  assert.equal(r.reused, true);
  assert.equal(r.openedWith, 'edge-app');
  assert.equal(spawns.length, 1);
  assert.ok(spawns[0].command.endsWith('msedge.exe'));
  assert.equal(spawns[0].args[0], `--app=${URL_OK}`);
  assert.equal(spawns[0].options.detached, true);
  assert.equal(spawns[0].child.unrefCalled, true);
});

await checkAsync('网关未运行时 detached 隐藏启动，等就绪后开面板', async () => {
  let probes = 0;
  const { spawns, deps } = fakeDeps({ probe: async () => ++probes > 1 });
  const r = await launch(launchOpts, deps);
  assert.equal(r.started, true);
  assert.equal(r.reused, false);
  assert.equal(spawns.length, 2);
  const [gateway, browser] = spawns;
  assert.equal(gateway.command, 'node.exe');
  assert.ok(gateway.args.includes('/gw/src/gateway.mjs'));
  assert.ok(gateway.args.includes(path.resolve('/gw/config.json')));
  assert.equal(gateway.options.detached, true);
  assert.equal(gateway.options.windowsHide, true);
  assert.equal(gateway.options.stdio, 'ignore');
  assert.equal(gateway.child.unrefCalled, true); // launcher exits, gateway lives on
  assert.ok(browser.command.endsWith('msedge.exe'));
});

await checkAsync('无 Edge 时回退默认浏览器打开', async () => {
  const { spawns, deps } = fakeDeps({ probe: async () => true, edgeExists: false });
  const r = await launch(launchOpts, deps);
  assert.equal(r.openedWith, 'default-browser');
  assert.equal(spawns[0].command, 'rundll32.exe');
  assert.ok(spawns[0].args.includes(URL_OK));
});

await checkAsync('--no-open 只保证网关运行、不开浏览器', async () => {
  const { spawns, deps } = fakeDeps({ probe: async () => true });
  const r = await launch({ ...launchOpts, open: false }, deps);
  assert.equal(r.openedWith, null);
  assert.equal(r.url, URL_OK);
  assert.equal(spawns.length, 0);
});

await checkAsync('网关起不来时报错且不开浏览器', async () => {
  const { spawns, deps } = fakeDeps({ probe: async () => false });
  await assert.rejects(() => launch(launchOpts, deps), /57322/);
  assert.equal(spawns.length, 1); // gateway attempt only
});

await checkAsync('panel-url 缺失且无固定令牌时报错', async () => {
  const { spawns, deps } = fakeDeps({ probe: async () => true, panelUrl: null });
  await assert.rejects(() => launch(launchOpts, deps), /panel-url\.txt/);
  assert.equal(spawns.length, 0);
});

await checkAsync('自定义端口从 config 读取并用于探测', async () => {
  const probed = [];
  const { deps } = fakeDeps({
    probe: async p => { probed.push(p); return true; },
    cfg: { port: 60001 },
    panelUrl: 'http://127.0.0.1:60001/__panel?token=abc123',
  });
  const r = await launch(launchOpts, deps);
  assert.equal(r.port, 60001);
  assert.deepEqual(probed, [60001]);
});

// --- double-click entry files ---
check('Agent Gateway.cmd 最小化运行 launch.mjs', () => {
  const cmd = fs.readFileSync(path.join(ROOT, 'Agent Gateway.cmd'), 'utf8');
  assert.ok(cmd.includes('src\\launch.mjs'));
  assert.ok(/start .*\/min/.test(cmd));
  assert.ok(cmd.includes('%~dp0'));
});
check('快捷方式脚本用 WScript.Shell 建 .lnk 并设工作目录', () => {
  const ps1 = fs.readFileSync(path.join(ROOT, 'create-shortcut.ps1'), 'utf8');
  assert.ok(ps1.includes('WScript.Shell'));
  assert.ok(ps1.includes('CreateShortcut'));
  assert.ok(ps1.includes('WorkingDirectory'));
  assert.ok(ps1.includes('Agent Gateway.cmd'));
  assert.ok(fs.existsSync(path.join(ROOT, 'Create Desktop Shortcut.cmd')));
});

console.log(`launcher: ${passed} passed`);
