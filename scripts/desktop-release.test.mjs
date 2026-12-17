import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(root, 'src-tauri', 'target', 'release');
const execute = promisify(execFile);
const delay = ms => new Promise(done => setTimeout(done, ms));
const baseUrl = 'http://127.0.0.1:47821';

async function ready(child, data) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, 'Proses berhenti sebelum engine siap.');
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok && (await response.json()).ok) return;
    } catch { /* Tunggu engine menyelesaikan startup. */ }
    await delay(100);
  }
  const log = await readFile(join(data, 'engine.log'), 'utf8').catch(error => `Log belum tersedia (${error.code}).`);
  assert.fail(`Engine release tidak siap.\n${log}`);
}

test('release auto-manages its own engine and preserves a pre-existing engine', { timeout: 90_000 }, async t => {
  await access(join(release, 'tauri-app.exe'));
  const port = createServer();
  try {
    await new Promise((done, fail) => { port.once('error', fail); port.listen(47821, '127.0.0.1', done); });
  } catch (error) {
    if (error.code === 'EADDRINUSE') return t.skip('Port 47821 dipakai; engine yang ada tidak disentuh.');
    throw error;
  } finally {
    if (port.listening) await new Promise(done => port.close(done));
  }
  const temp = await mkdtemp(join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'guilddesk-release-'));
  const debugServer = createServer();
  await new Promise(done => debugServer.listen(0, '127.0.0.1', done));
  const debugPort = debugServer.address().port;
  await new Promise(done => debugServer.close(done));
  const data = join(temp, 'desktop data');
  await mkdir(data);
  const env = { ...process.env, GUILDDESK_DATA_DIR: data, NODE_ENV: 'production' };
  delete env.GUILDDESK_DB_PATH;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const children = [];
  function launch(executable, args = [], overrides = {}) {
    const child = spawn(executable, args, { cwd: temp, env: { ...env, ...overrides }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stderr.on('data', () => {});
    child.stdout.on('data', () => {});
    children.push(child);
    return child;
  }
  t.after(async () => {
    for (const child of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
    }
    await rm(temp, { recursive: true, force: true });
  });
  async function inspectUi() {
    let page;
    const deadline = Date.now() + 15_000;
    while (!page && Date.now() < deadline) {
      try {
        const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json`, { signal: AbortSignal.timeout(500) })).json();
        page = pages.find(item => item.type === 'page' && item.url.includes('tauri.localhost'));
      } catch { /* Tunggu WebView selesai dibuat. */ }
      if (!page) await delay(100);
    }
    assert.ok(page, 'Halaman WebView release tidak ditemukan.');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, 'open');
    let nextId = 0;
    const pending = new Map();
    const exceptions = [];
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text);
      const request = pending.get(message.id);
      if (request) {
        pending.delete(message.id);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
      }
    });
    function send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 5_000);
        pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    try {
      await send('Runtime.enable');
      let text = '';
      while (Date.now() < deadline) {
        // Badge koneksi tersedia pada halaman pengaturan; halaman awal adalah obrolan.
        await send('Runtime.evaluate', { expression: `document.querySelector('button[aria-label="Agent"]:not([aria-current="page"])')?.click()` });
        const result = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
        text = result.result.value ?? '';
        if (text.includes('Engine (connected)')) break;
        await delay(100);
      }
      assert.ok(text.includes('Engine (connected)'), `UI release belum tersambung ke engine. Exception: ${JSON.stringify(exceptions)}. Teks: ${text.slice(0, 2000)}`);
      assert.ok(!text.includes('Menghubungkan ke engine...'));
      assert.deepEqual(exceptions, []);
      const screenshot = await send('Page.captureScreenshot', { format: 'png' });
      const image = join(dirname(temp), `guilddesk-release-${Date.now()}.png`);
      await writeFile(image, Buffer.from(screenshot.data, 'base64'));
      t.diagnostic(`Screenshot UI release: ${image}`);
    } finally { socket.close(); }
  }
  async function closeWindow(child) {
    assert.equal(child.exitCode, null, 'Aplikasi sudah berhenti sebelum jendela ditutup.');
    const exited = once(child, 'exit');
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${child.pid}).CloseMainWindow()`], { windowsHide: true });
      if (stdout.trim() === 'True') {
        const timer = setTimeout(() => child.kill(), 8_000);
        try { assert.deepEqual(await exited, [0, null]); }
        finally { clearTimeout(timer); }
        return;
      }
      await delay(200);
    }
    assert.fail('Jendela release tidak tersedia untuk ditutup.');
  }
  let app = launch(join(release, 'tauri-app.exe'), [], {
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1`,
  });
  await ready(app, data);
  await inspectUi();
  await access(join(data, 'guilddesk.sqlite'));
  const agents = await (await fetch(`${baseUrl}/api/agents`)).json();
  const lead = agents.find(item => item.id === 'lead');
  assert.ok(lead);
  const saved = await fetch(`${baseUrl}/api/agents/lead`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...lead, displayName: 'Release persistence check' }),
  });
  assert.equal(saved.status, 200);
  await closeWindow(app);
  await assert.rejects(fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) }));
  app = launch(join(release, 'tauri-app.exe'));
  await ready(app, data);
  assert.equal((await (await fetch(`${baseUrl}/api/agents/lead`)).json()).displayName, 'Release persistence check');
  await closeWindow(app);
  const external = launch(join(release, 'engine', 'node.exe'), [join(release, 'engine', 'app', 'engine', 'index.js')], { GUILDDESK_MANAGED: '1' });
  await ready(external, data);
  app = launch(join(release, 'tauri-app.exe'));
  await closeWindow(app);
  assert.equal(external.exitCode, null);
  assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  const exited = once(external, 'exit');
  external.stdin.end('shutdown\n');
  assert.deepEqual(await exited, [0, null]);
});
