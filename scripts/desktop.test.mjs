import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runtime = join(root, 'src-tauri', 'resources', 'engine');
const baseUrl = 'http://127.0.0.1:47821';
const delay = ms => new Promise(done => setTimeout(done, ms));

test('bundled Node starts without tsx or system Node, persists production data, and shuts down over stdin', { timeout: 30_000 }, async t => {
  const port = createServer();
  try {
    await new Promise((ready, fail) => { port.once('error', fail); port.listen(47821, '127.0.0.1', ready); });
  } catch (error) {
    if (error.code === 'EADDRINUSE') return t.skip('Port 47821 sedang dipakai; engine yang ada tidak disentuh.');
    throw error;
  } finally {
    if (port.listening) await new Promise(done => port.close(done));
  }
  const tempBase = join(process.env.LOCALAPPDATA, 'Temp', 'opencode');
  await mkdir(tempBase, { recursive: true });
  const temp = await mkdtemp(join(tempBase, 'guilddesk-desktop-'));
  const data = join(temp, 'user data');
  const install = join(temp, 'install folder');
  await mkdir(data);
  await mkdir(install);
  await writeFile(join(data, '.env'), 'GUILDDESK_DB_PATH=custom.sqlite\n');
  let child;
  let output = '';
  const stop = async () => {
    if (!child || child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.stdin.end('shutdown\n');
    const timer = setTimeout(() => child.kill(), 5000);
    try {
      assert.deepEqual(await exited, [0, null], output);
    } finally {
      clearTimeout(timer);
    }
  };
  t.after(async () => {
    try { await stop(); } finally { await rm(temp, { recursive: true, force: true }); }
  });
  async function start() {
    const env = { ...process.env, NODE_ENV: 'production', GUILDDESK_DATA_DIR: data, GUILDDESK_MANAGED: '1', PATH: '' };
    delete env.GUILDDESK_DB_PATH;
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    child = spawn(join(runtime, 'node.exe'), [join(runtime, 'app', 'engine', 'index.js')], {
      cwd: install, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-8192); });
    child.stderr.on('data', chunk => { output = (output + chunk).slice(-8192); });
    child.on('error', error => { output += error.message; });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) assert.fail(`Engine keluar sebelum siap: ${output}`);
      try {
        const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) });
        if (response.ok && (await response.json()).ok) return;
      } catch { /* Ditunggu selama startup, maksimal sepuluh detik. */ }
      await delay(100);
    }
    assert.fail(`Engine tidak siap: ${output}`);
  }
  await start();
  const agents = await (await fetch(`${baseUrl}/api/agents`)).json();
  const lead = agents.find(agent => agent.id === 'lead');
  assert.ok(lead);
  const saved = await fetch(`${baseUrl}/api/agents/lead`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...lead, displayName: 'Persisted desktop lead' }),
  });
  assert.equal(saved.status, 200);
  await access(join(data, 'custom.sqlite'));
  assert.deepEqual(await readdir(install), []);
  await stop();
  await assert.rejects(fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) }));
  await start();
  const restored = await (await fetch(`${baseUrl}/api/agents/lead`)).json();
  assert.equal(restored.displayName, 'Persisted desktop lead');
  await stop();
});
