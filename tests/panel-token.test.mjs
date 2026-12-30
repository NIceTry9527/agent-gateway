// Panel token usability: panel-url.txt, no-token help page, fixed token.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGateway, defaultConfig, loadConfig, saveConfig, panelUrl } from '../src/gateway.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('✔', name); };
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-panel-'));
const cfgFile = path.join(dir, 'config.json');
fs.writeFileSync(cfgFile, JSON.stringify({ port: 0, models: [] }));

// 1. panel-url.txt generated next to config, contains full tokenized URL
{
  const cfg = loadConfig(cfgFile); cfg.port = 57399;
  const { server } = createGateway(cfg);
  check('panel-url.txt 生成且含完整令牌地址', () => {
    const file = path.join(dir, 'panel-url.txt');
    assert.ok(fs.existsSync(file));
    assert.equal(fs.readFileSync(file, 'utf8').trim(), panelUrl(cfg));
    assert.ok(panelUrl(cfg).includes('/__panel?token='));
  });
  await listen(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  // 2. no-token panel visit returns bilingual HTML help, not JSON
  const page = await fetch(base + '/__panel');
  const html = await page.text();
  check('无 token 返回双语提示页', () => {
    assert.equal(page.status, 401);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.ok(html.includes('panel-url.txt'));
    assert.ok(html.includes('Panel token required'));
    assert.ok(html.includes('需要面板令牌'));
  });
  // API without token stays JSON 401
  const api = await fetch(base + '/__panel/api/stats');
  check('无 token API 仍 JSON 401', async () => assert.equal(api.status, 401));
  // tokenized URL works
  const ok = await fetch(base + '/__panel?token=' + encodeURIComponent(cfg.panelToken));
  check('带 token 地址可打开面板', () => assert.equal(ok.status, 200));
  server.close();
}

// 3. fixed panelToken in config is kept, not randomized, survives save
{
  fs.writeFileSync(cfgFile, JSON.stringify({ port: 0, models: [], panelToken: 'fixed-test-token' }));
  const cfg = loadConfig(cfgFile); cfg.port = 57399;
  const { server } = createGateway(cfg);
  check('固定 panelToken 沿用不随机覆盖', () => {
    assert.equal(cfg.panelToken, 'fixed-test-token');
    assert.ok(fs.readFileSync(path.join(dir, 'panel-url.txt'), 'utf8').includes('token=fixed-test-token'));
  });
  saveConfig(cfg);
  check('保存配置后固定 token 仍在', () => {
    assert.equal(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).panelToken, 'fixed-test-token');
  });
  await listen(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const ok = await fetch(base + '/__panel?token=fixed-test-token');
  check('固定 token 可打开面板', () => assert.equal(ok.status, 200));
  server.close();
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} panel-token tests passed`);
