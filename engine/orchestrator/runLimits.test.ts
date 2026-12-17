import test from 'node:test';
import assert from 'node:assert/strict';
import { GuildEngine } from './guildEngine.ts';
import { call, fixtures, reply } from './testFixtures.ts';
import type { EngineWsEvent } from '../../shared/protocol.ts';
import type { ModelRequest } from './ports.ts';
import { openDatabase } from '../db/index.ts';
import { modelTokens } from './modelContext.ts';

test('productive tools pass eight rounds; step limit invokes exactly one closing call without tools', async () => {
  const f = fixtures();
  const requests: ModelRequest[] = [];
  const events: EngineWsEvent[] = [];
  const engine = new GuildEngine({ ...f, emit: e => events.push(e), maxToolSteps: 18,
    model: { async complete(r) { requests.push(structuredClone(r)); return r.functions.length ? reply('', [call('read_file', { path: `file-${requests.length}.txt` })]) : reply('Batas langkah tercapai; baca file sudah selesai.'); } } });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@research periksa file proyek', mentions: [], attachments: [] });
  assert.equal(f.tools.requests.length, 18);
  assert.equal(requests.filter(r => !r.functions.length).length, 1);
  assert.ok(requests.at(-1)!.messages.some(m => /18.*langkah/.test(m.content)));
  assert.ok(events.some(e => e.type === 'run:status' && e.status === 'idle'));
});

test('three consecutive tool failures close once, keep error details in logs and persist message tokens', async t => {
  const f = fixtures();
  let tools = 0;
  let closing = 0;
  const events: EngineWsEvent[] = [];
  const engine = new GuildEngine({ ...f, emit: e => events.push(e),
    tools: { async execute() { tools++; throw new Error('read failed token=secret-value'); } },
    model: { async complete(r) { if (!r.functions.length) { closing++; return reply('Tidak dapat membaca file.'); } return reply('', [call('read_file', { path: `file-${tools}.txt` })]); } } });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@research periksa file proyek', mentions: [], attachments: [] });
  assert.equal(tools, 3);
  assert.equal(closing, 1);
  const messages = await f.repository.listMessages('g');
  assert.equal(messages.filter(m => m.toolLog?.status === 'error').length, 3);
  assert.ok(!JSON.stringify(messages).includes('secret-value'));
  const agent = messages.find(m => m.tokenUsage);
  assert.ok(agent?.tokenUsage?.estimated);
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.messages.save(agent!);
  assert.deepEqual(db.messages.forGroup('g')[0]!.tokenUsage, agent!.tokenUsage);
  assert.ok(events.some(e => e.type === 'run:status' && e.status === 'idle'));
});

test('fatal provider failure closes streaming and emits idle', async () => {
  const f = fixtures();
  const events: EngineWsEvent[] = [];
  const engine = new GuildEngine({ ...f, emit: e => events.push(e), model: { async complete() { throw new Error('provider failed'); } } });
  await assert.rejects(engine.handle({ type: 'chat:send', groupId: 'g', content: '@research periksa file proyek', mentions: [], attachments: [] }));
  assert.ok(events.some(e => e.type === 'run:status' && e.status === 'idle'));
  assert.ok(!(await f.repository.listMessages('g')).some(m => m.isStreaming));
});

test('user input resembling a legacy tool log remains in model history', async () => {
  const f = fixtures();
  let checked = false;
  const engine = new GuildEngine({ ...f, emit() {}, model: { async complete(request) {
    assert.ok(request.messages.some(message => message.isUserInput && message.content.includes('pertanyaan-pengguna')));
    checked = true;
    return reply('Pesan diterima.\nNEXT: USER');
  } } });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'Tool read_file: {"preview":"pertanyaan-pengguna"}', mentions: ['research'], attachments: [] });
  assert.equal(checked, true);
});

test('Stop finalizes running tool logs and persists stopped status', async () => {
  const f = fixtures();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const events: EngineWsEvent[] = [];
  const engine = new GuildEngine({ ...f, emit: e => events.push(e),
    model: { async complete() { return reply('', [call('read_file', { path: 'app.txt' })]); } },
    tools: { async execute(_request, context) {
      started();
      await new Promise<void>((_resolve, reject) => context.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true }));
      return { kind: 'file', content: '' };
    } },
  });
  const pending = engine.handle({ type: 'chat:send', groupId: 'g', content: '@research baca file', mentions: [], attachments: [] });
  const rejected = assert.rejects(pending, /stop|abort/i);
  await ready;
  await engine.handle({ type: 'chat:stop', groupId: 'g' });
  await rejected;
  assert.equal((await f.repository.getGroup('g'))!.runStatus, 'stopped');
  assert.ok(events.some(e => e.type === 'run:status' && e.status === 'stopped'));
  const logs = (await f.repository.listMessages('g')).filter(m => m.toolLog?.tool === 'read_file');
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.toolLog!.status, 'rejected');
  assert.ok(logs[0]!.toolLog!.durationMs !== undefined);
});

test('terminal has one log entry and redacts secrets from stored and streamed output', async () => {
  const f = fixtures();
  await f.repository.saveGroup({ ...f.group, planApproved: true });
  const events: EngineWsEvent[] = [];
  let calls = 0;
  const engine = new GuildEngine({ ...f, emit: e => events.push(e),
    model: { async complete() { return ++calls === 1 ? reply('', [call('run_terminal', { command: 'echo token=private-value' })]) : reply('Terminal selesai.\nNEXT: USER'); } },
    tools: { async execute(_request, context) {
      context.onOutput('stdout', 'token=private-');
      context.onOutput('stdout', 'value TEST-ONLY\n');
      return { kind: 'terminal', exitCode: 0, stdout: 'token=private-value TEST-ONLY\n', stderr: '' };
    } },
  });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder jalankan perintah', mentions: [], attachments: [] });
  const messages = await f.repository.listMessages('g');
  assert.equal(messages.filter(m => m.toolLog?.tool === 'run_terminal' || m.terminalExecution).length, 1);
  assert.doesNotMatch(JSON.stringify(messages), /private-value|TEST-ONLY/);
  assert.doesNotMatch(JSON.stringify(events), /private-value|TEST-ONLY/);
});

test('auto compact runs before later model calls, preserves tool results and reports actual usage', async () => {
  const f = fixtures();
  let calls = 0;
  const events: EngineWsEvent[] = [];
  const engine = new GuildEngine({ ...f, emit: e => events.push(e),
    tools: { async execute() { return { kind: 'file', content: 'large output '.repeat(3000) }; } },
    model: { async complete(r) {
      calls++;
      if (calls > 1) {
        assert.ok(r.messages.some(m => m.content.includes('@research periksa file')));
        assert.match(r.messages.at(-1)!.content, /Output dipadatkan/);
        assert.equal(r.messages.at(-1)!.toolCallId, r.messages.at(-2)!.toolCalls![0]!.id);
      }
      return { ...reply(calls === 1 ? '' : 'Sudah diperiksa.', calls === 1 ? [call('read_file', { path: 'large.txt' })] : []), usage: { promptTokens: 1200, completionTokens: 30, reasoningTokens: 0 } };
    } },
  });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@research periksa file', mentions: [], attachments: [] });
  const messages = await f.repository.listMessages('g');
  assert.equal(messages.filter(m => m.toolLog?.tool === 'auto_compact').length, 1);
  const usage = messages.find(m => m.tokenUsage)!.tokenUsage!;
  assert.equal(usage.total, 2460);
  assert.equal(usage.estimated, false);
  assert.equal(usage.system + usage.context + usage.buffer + usage.output, usage.total);
  assert.ok(events.some(e => e.type === 'message:upsert' && e.message.tokenUsage?.total === 2460));
});

test('persisted provider usage triggers compact before the first call of the next run', async () => {
  const f = fixtures();
  let calls = 0;
  const engine = new GuildEngine({ ...f, emit() {}, model: { async complete() {
    calls++;
    return { ...reply('Keputusan: tetap gunakan SQLite.\nNEXT: USER'), usage: { promptTokens: calls === 1 ? 8200 : 1000, completionTokens: 20, reasoningTokens: 0 } };
  } } });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@research periksa penyimpanan', mentions: [], attachments: [] });
  const before = (await f.repository.listMessages('g')).filter(m => m.toolLog?.tool === 'auto_compact').length;
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@research lanjutkan keputusan tadi', mentions: [], attachments: [] });
  const messages = await f.repository.listMessages('g');
  assert.equal(messages.filter(m => m.toolLog?.tool === 'auto_compact').length, before + 1);
  const usage = messages.filter(m => m.tokenUsage).at(-1)!.tokenUsage!;
  assert.equal(usage.lastRequest?.promptTokens, 1000);
  assert.equal(usage.lastRequest?.modelConfigId, 'm');
});

test('context growth counts completion once instead of compacting prematurely', async () => {
  const f = fixtures();
  let calls = 0;
  const engine = new GuildEngine({ ...f, emit() {},
    model: { async complete(request) {
      calls++;
      assert.ok(modelTokens(request.messages, request.functions) < 8000);
      return { ...reply(calls === 1 ? 'x'.repeat(2000) : 'Selesai.\nNEXT: USER', calls === 1 ? [call('read_file', { path: 'a.txt' })] : []),
        usage: { promptTokens: 4500, completionTokens: calls === 1 ? 2000 : 10, reasoningTokens: 0 } };
    } },
  });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@research periksa file', mentions: [], attachments: [] });
  assert.equal(calls, 2);
  assert.equal((await f.repository.listMessages('g')).filter(m => m.toolLog?.tool === 'auto_compact').length, 0);
});
