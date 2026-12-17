import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { EngineWsEvent } from '../../shared/protocol.ts';
import type { ModelPort, ToolPort } from './ports.ts';
import { GuildEngine } from './guildEngine.ts';
import { OpenAiStreamer } from './openAiStream.ts';
import { fixtures, ScriptModel, reply, call } from './testFixtures.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function plan(engine: GuildEngine, f: ReturnType<typeof fixtures>): Promise<string> {
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'Bangun fitur', mentions: [], attachments: [] });
  return (await f.repository.listMessages('g')).find((message) => message.planProposal)!.planProposal!.id;
}

test('safe terminal approve eksekusi sekali, output telemetry dan duplicate decision ditolak', async () => {
  const f = fixtures('safe');
  const events: EngineWsEvent[] = [];
  const approvals: Promise<void>[] = [];
  const seen = new Set<string>();
  let engine!: GuildEngine;
  engine = new GuildEngine({ repository: f.repository, tools: f.tools, model: new ScriptModel(), emit(event) {
    events.push(event);
    if (event.type === 'message:upsert' && event.message.terminalExecution?.status === 'waiting_approval') {
      const execId = event.message.terminalExecution.id;
      if (!seen.has(execId)) {
        seen.add(execId);
        approvals.push(engine.handle({ type: 'terminal:decide', groupId: 'g', execId, decision: 'approve' }));
      }
    }
  } });
  const planId = await plan(engine, f);
  await engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' });
  await Promise.all(approvals);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'run_terminal').length, 1);
  assert.ok(events.some((event) => event.type === 'terminal:output' && event.stream === 'stdout'));
  await assert.rejects(engine.handle({ type: 'terminal:decide', groupId: 'g', execId: [...seen][0]!, decision: 'approve' }));
});

test('safe terminal reject menghentikan cycle tanpa repair atau approval berulang', async () => {
  const f = fixtures('safe');
  const model = new ScriptModel((request) => request.agent.role === 'lead'
    && request.messages[0]!.content.includes('PHASE=execution')
    && !request.messages.some((message) => message.role === 'tool')
    ? reply('', [call('delegate_work', { ui: true, validationCommands: ['node --test', 'node build.js'] })]) : undefined);
  model.ui = true;
  model.writeCode = true;
  const events: EngineWsEvent[] = [];
  let engine!: GuildEngine;
  const approvals: Promise<void>[] = [];
  engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit(event) {
    events.push(event);
    if (event.type === 'message:upsert' && event.message.terminalExecution?.status === 'waiting_approval') {
      approvals.push(engine.handle({ type: 'terminal:decide', groupId: 'g', execId: event.message.terminalExecution.id, decision: 'reject' }));
    }
  } });
  const planId = await plan(engine, f);
  events.length = 0;
  await engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' });
  await Promise.all(approvals);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'run_terminal').length, 0);
  assert.equal(approvals.length, 1);
  for (const role of ['frontend', 'coder']) assert.equal(model.requests.filter((request) => request.agent.role === role && !request.messages.some((message) => message.role === 'tool')).length, 1);
  const messages = await f.repository.listMessages('g');
  assert.equal(messages.filter((message) => message.terminalExecution?.status === 'rejected').length, 1);
  assert.match(messages.at(-1)!.content, /FAILED/);
  assert.match(messages.at(-1)!.content, /rejected/);
  assert.equal(events.filter((event) => event.type === 'notify:sound' && event.reason === 'agent_reply').length, 1);
});

test('engine stop memberi signal terminal, queued dibatalkan, next turn menunggu adapter settle', async () => {
  const f = fixtures();
  const entered = deferred();
  const finish = deferred();
  let runningSignal!: AbortSignal;
  const tools: ToolPort = { async execute(request, context) {
    if (request.name !== 'run_terminal') return f.tools.execute(request, context);
    runningSignal = context.signal;
    entered.resolve();
    await finish.promise; // Sengaja resistan abort untuk menguji lock engine.
    return { kind: 'terminal', stdout: 'late', stderr: '', exitCode: 0 };
  } };
  const engine = new GuildEngine({ repository: f.repository, tools, model: new ScriptModel(), emit() {} });
  const planId = await plan(engine, f);
  const running = engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' });
  const runningRejected = assert.rejects(running, /stop|abort/i);
  await entered.promise;
  const queued = engine.handle({ type: 'chat:send', groupId: 'g', content: 'old queued', mentions: [], attachments: [] });
  const queuedRejected = assert.rejects(queued, /stop|abort/i);
  await engine.handle({ type: 'chat:stop', groupId: 'g' });
  assert.equal(runningSignal.aborted, true);
  assert.equal(engine.turns.isBusy('g'), true);
  let nextFinished = false;
  const next = engine.handle({ type: 'chat:send', groupId: 'g', content: 'new queued', mentions: [], attachments: [] }).then(() => { nextFinished = true; });
  await Promise.resolve();
  assert.equal(nextFinished, false);
  assert.equal((await f.repository.listMessages('g')).some((message) => message.content === 'new queued'), false);
  finish.resolve();
  await Promise.all([runningRejected, queuedRejected, next]);
  assert.ok((await f.repository.listMessages('g')).every((message) => !message.isStreaming));
  const terminal = (await f.repository.listMessages('g')).find((message) => message.terminalExecution)?.terminalExecution;
  assert.equal(terminal?.status, 'error');
});

test('error model memfinalisasi partial stream dan idle tanpa membocorkan provider error/API key', async () => {
  const f = fixtures();
  const events: EngineWsEvent[] = [];
  const model: ModelPort = { async complete(_request, onDelta) {
    onDelta('Partial answer');
    throw new Error('TEST-ONLY raw provider secret');
  } };
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit: (event) => events.push(event) });
  await assert.rejects(engine.handle({ type: 'chat:send', groupId: 'g', content: '@product halo', mentions: [], attachments: [] }));
  const messages = await f.repository.listMessages('g');
  assert.ok(messages.some((message) => message.content === 'Partial answer' && message.isStreaming === false));
  assert.doesNotMatch(JSON.stringify(events), /TEST-ONLY|raw provider secret/);
  assert.equal(events.filter((event) => event.type === 'telemetry:activity').at(-1)?.type, 'telemetry:activity');
  assert.ok(events.some((event) => event.type === 'telemetry:activity' && event.item.status === 'idle'));
});

test('roles/model hilang ditolak sebelum implementasi dan tidak ada false success', async () => {
  const f = fixtures();
  const model = new ScriptModel();
  model.writeCode = true;
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit() {} });
  const planId = await plan(engine, f);
  f.repository.setAgents(f.agents.filter((agent) => agent.role !== 'reviewer'));
  await assert.rejects(engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' }), /reviewer/);
  assert.equal(f.tools.requests.length, 0);
  assert.match((await f.repository.listMessages('g')).at(-1)!.content, /reviewer/);
});

test('planning, audit dan final summary dispatcher menolak mutation meskipun model meminta', async () => {
  const f = fixtures();
  const model = new ScriptModel((request) => {
    const phase = request.messages[0]!.content;
    if (request.agent.role === 'security' && !request.messages.some((message) => message.role === 'tool')) {
      return reply('', [call('audit_findings', { findings: [] }), call('write_file', { path: 'audit.txt', content: 'bad' }), call('run_terminal', { command: 'bad audit command' })]);
    }
    if (phase.includes('PHASE=summary') && !request.messages.some((message) => message.role === 'tool')) return reply('', [call('write_file', { path: 'summary.txt', content: 'bad' })]);
    return undefined;
  });
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit() {} });
  const planId = await plan(engine, f);
  await engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' });
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'write_file').length, 0);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'run_terminal').length, 1);
  assert.equal((await f.repository.listMessages('g')).filter((message) => message.toolLog?.detail.includes('denied')).length, 3);
});

test('bounded loop menutup sekali tanpa tool; semua pesan selesai streaming', async () => {
  const f = fixtures();
  const model = new ScriptModel((request) => request.agent.role === 'product' ? reply('', [call('read_file', { path: 'README.md' })]) : undefined);
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, maxToolRounds: 2, emit() {} });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@product baca', mentions: [], attachments: [] });
  const productCalls = model.requests.filter(request => request.agent.role === 'product');
  assert.equal(productCalls.length, 3);
  assert.equal(productCalls.at(-1)!.functions.length, 0);
  assert.equal(f.tools.requests.length, 2);
  assert.ok((await f.repository.listMessages('g')).every((message) => !message.isStreaming));
});

test('chat stop membatalkan HTTP SSE aktif dan memfinalisasi pesan partial', async () => {
  const f = fixtures();
  const received = deferred();
  const disconnected = deferred();
  const server = createServer((_req, res) => {
    res.on('close', () => disconnected.resolve());
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'partial SSE' }, finish_reason: null }] })}\n\n`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    f.models[0]!.baseUrl = `http://127.0.0.1:${address.port}`;
    f.repository.setModels(f.models);
    const engine = new GuildEngine({ repository: f.repository, tools: f.tools, emit(event) {
      if (event.type === 'message:chunk') received.resolve();
    } });
    const pending = engine.handle({ type: 'chat:send', groupId: 'g', content: '@product diskusi', mentions: [], attachments: [] });
    const rejected = assert.rejects(pending, /stop|abort/i);
    await received.promise;
    await engine.handle({ type: 'chat:stop', groupId: 'g' });
    await rejected;
    await disconnected.promise;
    assert.ok((await f.repository.listMessages('g')).some((message) => message.content === 'partial SSE' && !message.isStreaming));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('callback delta terlambat tidak mengubah pesan yang telah difinalisasi', async () => {
  const f = fixtures();
  const events: EngineWsEvent[] = [];
  let lateDelta!: (delta: string) => void;
  const model: ModelPort = { async complete(_request, onDelta) {
    lateDelta = onDelta;
    onDelta('done');
    return reply('done');
  } };
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit: (event) => events.push(event) });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@product halo', mentions: [], attachments: [] });
  const chunksBefore = events.filter((event) => event.type === 'message:chunk').length;
  lateDelta('stale');
  assert.equal(events.filter((event) => event.type === 'message:chunk').length, chunksBefore);
  assert.equal((await f.repository.listMessages('g')).at(-1)?.content, 'done');
});

test('stop saat cleanup SSE tertahan memfinalisasi pesan, activity idle dan lock', async () => {
  const f = fixtures();
  const cancelling = deferred();
  const finish = deferred();
  const events: EngineWsEvent[] = [];
  const model = new OpenAiStreamer(async () => new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
    },
    cancel() { cancelling.resolve(); return finish.promise; },
  })));
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit: (event) => events.push(event) });
  const pending = engine.handle({ type: 'chat:send', groupId: 'g', content: '@research diskusi', mentions: [], attachments: [] });
  const rejected = assert.rejects(pending, /stop|abort/i);
  await cancelling.promise;
  await engine.handle({ type: 'chat:stop', groupId: 'g' });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([rejected, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('engine cleanup abort did not settle promptly')), 1000);
    })]);
    assert.equal(engine.turns.isBusy('g'), false);
    assert.ok((await f.repository.listMessages('g')).every((message) => !message.isStreaming));
    assert.ok(events.some((event) => event.type === 'telemetry:activity' && event.item.status === 'idle'));
  } finally {
    clearTimeout(timeout);
    finish.resolve();
    await rejected.catch(() => {});
  }
});

test('severity array ditolak atomik tanpa warning dan tidak mengesahkan audit', async () => {
  const f = fixtures();
  const events: EngineWsEvent[] = [];
  const model = new ScriptModel((request) => {
    if (request.agent.role === 'security' && !request.messages.some((message) => message.role === 'tool')) {
      return reply('', [call('audit_findings', { findings: [
        { severity: 'info', title: 'Valid', description: 'Belum boleh dipersist jika batch invalid.' },
        { severity: ['critical'], title: 'Invalid', description: 'Array bukan severity protokol.' },
      ] })]);
    }
    return undefined;
  });
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit: (event) => events.push(event) });
  const planId = await plan(engine, f);
  await assert.rejects(engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' }), /audit.*structured findings/i);
  assert.deepEqual(f.repository.warnings, []);
  assert.equal(events.some((event) => event.type === 'telemetry:warning'), false);
  assert.equal((await f.repository.listMessages('g')).some((message) => message.content.includes('PASSED')), false);
});

for (const manual of [false, true]) {
  test(`terminal reject pada worker menghentikan sisa tool batch dan worker berikutnya (manual=${manual})`, async () => {
    const f = fixtures('safe');
    let rejectWorker = !manual;
    const model = new ScriptModel((request) => {
      if (rejectWorker && request.agent.role === 'frontend' && request.messages[0]!.content.includes('PHASE=execution')
        && !request.messages.some((message) => message.role === 'tool')) {
        return reply('', [
          call('run_terminal', { command: 'worker-command' }),
          call('write_file', { path: 'must-not-exist.txt', content: 'bad' }),
          call('run_terminal', { command: 'must-not-run' }),
        ]);
      }
      return undefined;
    });
    model.ui = true;
    model.writeCode = true;
    let approvals = 0;
    let engine!: GuildEngine;
    const events: EngineWsEvent[] = [];
    engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit(event) {
      events.push(event);
      if (event.type === 'message:upsert' && event.message.terminalExecution?.status === 'waiting_approval') {
        approvals += 1;
        void engine.handle({ type: 'terminal:decide', groupId: 'g', execId: event.message.terminalExecution.id, decision: rejectWorker ? 'reject' : 'approve' });
      }
    } });
    const planId = await plan(engine, f);
    let start = model.requests.length;
    events.length = 0;
    await engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' });
    if (manual) {
      rejectWorker = true;
      approvals = 0;
      events.length = 0;
      start = model.requests.length;
      await engine.handle({ type: 'chat:send', groupId: 'g', content: '@frontend @coder lanjutkan', mentions: [], attachments: [] });
    }
    assert.equal(approvals, 1);
    assert.equal(f.tools.requests.some((item) => item.request.name === 'write_file' && item.request.path.endsWith('must-not-exist.txt')), false);
    assert.equal(model.requests.slice(start).some((request) => request.agent.role === 'coder'), false);
    const messages = await f.repository.listMessages('g');
    assert.equal(messages.filter((message) => message.terminalExecution?.status === 'rejected').length, 1);
    assert.match(messages.at(-1)!.content, /FAILED.*rejected/);
    assert.equal(events.filter((event) => event.type === 'notify:sound' && event.reason === 'agent_reply').length, 1);
  });
}
