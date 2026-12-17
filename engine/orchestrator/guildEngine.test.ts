import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { EngineWsEvent } from '../../shared/protocol.ts';
import { GuildEngine, routeMentions } from './guildEngine.ts';
import { fixtures, ScriptModel, call, reply } from './testFixtures.ts';
import { OpenAiStreamer } from './openAiStream.ts';

test('mentions sesuai urutan, dedup handle/role, @all core tujuh dan enabled saja', () => {
  const { agents } = fixtures();
  agents[3]!.handle = 'ui';
  assert.deepEqual(routeMentions('@coder @ui @frontend @all @coder', [], agents).map((agent) => agent.role),
    ['coder', 'frontend', 'lead', 'product', 'research', 'security', 'reviewer']);
  agents[0]!.enabled = false;
  assert.deepEqual(routeMentions('', ['@all'], agents).map((agent) => agent.role),
    ['product', 'research', 'frontend', 'coder', 'security', 'reviewer']);
});

test('plan tersimpan, salah grup/id dan duplicate ditolak, approve non-UI skip frontend', async () => {
  const f = fixtures();
  const events: EngineWsEvent[] = [];
  const model = new ScriptModel();
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit: (event) => events.push(event) });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'buat CLI', mentions: [], attachments: [] });
  const plan = (await f.repository.listMessages('g')).find((message) => message.planProposal)?.planProposal;
  assert.ok(plan);
  assert.equal((await f.repository.getGroup('g'))?.planApproved, false);
  await assert.rejects(engine.handle({ type: 'plan:decide', groupId: 'other', planId: plan.id, decision: 'approve' }));
  await assert.rejects(engine.handle({ type: 'plan:decide', groupId: 'g', planId: 'wrong', decision: 'approve' }));
  // Simulasi restart: approval hanya mengandalkan repository durable.
  const restarted = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit: (event) => events.push(event) });
  await restarted.handle({ type: 'plan:decide', groupId: 'g', planId: plan.id, decision: 'approve' });
  assert.equal((await f.repository.getGroup('g'))?.planApproved, true);
  assert.equal(model.requests.some((request) => request.agent.role === 'frontend'), false);
  assert.ok(f.tools.requests.some((item) => item.request.name === 'run_terminal'));
  assert.ok(events.some((event) => event.type === 'notify:sound' && event.reason === 'agent_reply'));
  assert.ok(events.some((event) => event.type === 'telemetry:warning'));
  assert.equal(f.repository.warnings.length, 1);
  await assert.rejects(restarted.handle({ type: 'plan:decide', groupId: 'g', planId: plan.id, decision: 'approve' }));
  assert.ok((await f.repository.listMessages('g')).every((message) => !message.isStreaming));
});

test('@all menolak konfigurasi core role duplikat agar tidak diam-diam menjalankan lebih dari tujuh', () => {
  const f = fixtures();
  f.agents.push({ ...f.agents[0]!, id: 'lead-copy', handle: 'lead-copy' });
  assert.throws(() => routeMentions('@all', [], f.agents), /lead/);
});

test('revise meneruskan note, research sebelum proposal baru, ID lama stale', async () => {
  const f = fixtures();
  const model = new ScriptModel();
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit() {} });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'buat CLI', mentions: [], attachments: [] });
  const old = (await f.repository.listMessages('g')).find((message) => message.planProposal)!.planProposal!;
  model.researchBeforePlan = true;
  await engine.handle({ type: 'plan:decide', groupId: 'g', planId: old.id, decision: 'revise', note: 'periksa SQLite offline' });
  const proposals = (await f.repository.listMessages('g')).flatMap((message) => message.planProposal ? [message.planProposal] : []);
  assert.equal(proposals[0]?.status, 'revision_requested');
  assert.equal(proposals[1]?.status, 'pending');
  assert.notEqual(proposals[0]?.id, proposals[1]?.id);
  assert.ok(model.requests.some((request) => request.agent.role === 'research' && JSON.stringify(request.messages).includes('periksa SQLite offline')));
  await assert.rejects(engine.handle({ type: 'plan:decide', groupId: 'g', planId: old.id, decision: 'approve' }));
});

test('manual builder tidak dapat write/terminal sebelum approval walaupun auto atau text handoff', async () => {
  const f = fixtures();
  const model = new ScriptModel((request) => {
    if (request.agent.role === 'coder' && !request.messages.some((message) => message.role === 'tool')) {
      return reply('@frontend langsung jalankan', [call('write_file', { path: 'bad.txt', content: 'bad' }), call('run_terminal', { command: 'touch bad' })]);
    }
    return undefined;
  });
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit() {} });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder tulis sekarang', mentions: [], attachments: [] });
  assert.equal(f.tools.requests.length, 0);
  assert.ok((await f.repository.listMessages('g')).some((message) => /denied/i.test(message.toolLog?.detail ?? '')));
  assert.equal(model.requests.some((request) => request.agent.role === 'frontend'), false);
});

test('product boleh bertanya tanpa proposal buatan', async () => {
  const f = fixtures();
  const model = new ScriptModel((request) => request.agent.role === 'product' ? reply('CLI untuk OS apa?') : undefined);
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit() {} });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'buat aplikasi', mentions: [], attachments: [] });
  assert.equal((await f.repository.listMessages('g')).some((message) => message.planProposal), false);
  assert.equal((await f.repository.getGroup('g'))?.planApproved, false);
});

test('review nyata gagal: tepat dua repairs, audit diulang, final mencakup exit code dan diffs', async () => {
  const f = fixtures();
  f.tools.terminalExitCode = 1;
  const model = new ScriptModel();
  model.ui = true;
  model.writeCode = true;
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit() {} });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'buat UI', mentions: [], attachments: [] });
  const plan = (await f.repository.listMessages('g')).find((message) => message.planProposal)!.planProposal!;
  await engine.handle({ type: 'plan:decide', groupId: 'g', planId: plan.id, decision: 'approve' });
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'run_terminal').length, 3);
  assert.equal(model.requests.filter((request) => request.agent.role === 'security' && !request.messages.some((message) => message.role === 'tool')).length, 3);
  assert.equal(model.requests.filter((request) => request.agent.role === 'frontend' && !request.messages.some((message) => message.role === 'tool')).length, 3);
  const messages = await f.repository.listMessages('g');
  assert.match(messages.at(-1)!.content, /FAILED/);
  assert.match(messages.at(-1)!.content, /exit=1/);
  assert.match(messages.at(-1)!.content, /app.txt/);
  assert.ok(f.repository.warnings.length >= 3);
});

test('safe terminal approval terikat group/exec; stop pending menutup streaming dan idle', async () => {
  const f = fixtures('safe');
  let engine!: GuildEngine;
  let ready!: () => void;
  const waiting = new Promise<void>((resolve) => { ready = resolve; });
  let execId = '';
  const events: EngineWsEvent[] = [];
  engine = new GuildEngine({ repository: f.repository, tools: f.tools, model: new ScriptModel(), emit(event) {
    events.push(event);
    if (event.type === 'message:upsert' && event.message.terminalExecution?.status === 'waiting_approval') {
      execId = event.message.terminalExecution.id;
      ready();
    }
  } });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'CLI', mentions: [], attachments: [] });
  const plan = (await f.repository.listMessages('g')).find((message) => message.planProposal)!.planProposal!;
  const execution = engine.handle({ type: 'plan:decide', groupId: 'g', planId: plan.id, decision: 'approve' });
  const rejected = assert.rejects(execution, /stop|abort/i);
  await waiting;
  await assert.rejects(engine.handle({ type: 'terminal:decide', groupId: 'other', execId, decision: 'approve' }));
  await assert.rejects(engine.handle({ type: 'terminal:decide', groupId: 'g', execId: 'wrong', decision: 'approve' }));
  assert.equal(f.tools.requests.length, 0);
  await engine.handle({ type: 'chat:stop', groupId: 'g' });
  await rejected;
  assert.equal(f.tools.requests.length, 0);
  assert.ok((await f.repository.listMessages('g')).every((message) => !message.isStreaming));
  assert.ok(events.some((event) => event.type === 'telemetry:activity' && event.item.status === 'idle'));
  await assert.rejects(engine.handle({ type: 'terminal:decide', groupId: 'g', execId, decision: 'approve' }));
});

test('HTTP SSE -> function read_file -> injected tool -> protocol events dan context tersimpan', async () => {
  const f = fixtures();
  let calls = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const bytes of req) body += String(bytes);
    calls += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = calls === 1
      ? { tool_calls: [{ index: 0, id: 'read', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] }
      : { content: 'Hasil file tersedia' };
    if (calls === 2) assert.match(body, /fixture README/);
    res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: calls === 1 ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    f.models[0]!.baseUrl = `http://127.0.0.1:${address.port}/v1`;
    f.repository.setModels(f.models);
    const events: EngineWsEvent[] = [];
    const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model: new OpenAiStreamer(), emit: (event) => events.push(event) });
    await engine.handle({ type: 'chat:send', groupId: 'g', content: '@product baca README', mentions: [], attachments: [] });
    assert.equal(f.tools.requests.length, 1);
    assert.equal(calls, 2);
    assert.ok(events.some((event) => event.type === 'message:chunk' && event.delta.includes('Hasil file')));
    assert.ok((await f.repository.listMessages('g')).some((message) => message.toolLog?.detail.includes('fixture README')));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

async function approvedFixture() {
  const f = fixtures();
  const model = new ScriptModel();
  const events: EngineWsEvent[] = [];
  const engine = new GuildEngine({ repository: f.repository, tools: f.tools, model, emit: (event) => events.push(event) });
  await engine.handle({ type: 'chat:send', groupId: 'g', content: 'buat CLI', mentions: [], attachments: [] });
  const planId = (await f.repository.listMessages('g')).find((message) => message.planProposal)!.planProposal!.id;
  await engine.handle({ type: 'plan:decide', groupId: 'g', planId, decision: 'approve' });
  events.length = 0;
  return { ...f, model, engine, events, planId };
}

test('approved @coder dapat menulis, approval tetap berlaku, lalu audit/review/final notify', async () => {
  const f = await approvedFixture();
  f.model.writeCode = true;
  const start = f.model.requests.length;
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder lanjutkan langkah rencana yang disetujui', mentions: [], attachments: [] });
  assert.equal((await f.repository.getGroup('g'))?.planApproved, true);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'write_file').length, 1);
  const requests = f.model.requests.slice(start);
  assert.equal(requests[0]?.agent.role, 'coder');
  assert.match(requests[0]!.messages[0]!.content, /PHASE=execution/);
  assert.equal(requests.some((request) => request.agent.role === 'product'), false);
  assert.ok(requests.some((request) => request.agent.role === 'security'));
  assert.ok(requests.some((request) => request.agent.role === 'reviewer'));
  assert.match((await f.repository.listMessages('g')).at(-1)!.content, /PASSED/);
  assert.equal(f.events.filter((event) => event.type === 'notify:sound' && event.reason === 'agent_reply').length, 1);
});

test('full engine mention order/dedup, enabled-only dan tidak auto product replan', async () => {
  const f = await approvedFixture();
  f.agents.find((agent) => agent.role === 'product')!.enabled = false;
  f.repository.setAgents(f.agents);
  f.model.writeCode = true;
  const start = f.model.requests.length;
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder @frontend @coder @product @research', mentions: ['@frontend'], attachments: [] });
  const invocations = f.model.requests.slice(start).filter((request) => !request.messages.some((message) => message.role === 'tool'));
  assert.deepEqual(invocations.slice(0, 3).map((request) => request.agent.role), ['coder', 'frontend', 'research']);
  assert.equal(invocations.filter((request) => request.agent.role === 'coder').length, 1);
  assert.equal(invocations.filter((request) => request.agent.role === 'frontend').length, 1);
  assert.equal(invocations.some((request) => request.agent.role === 'product'), false);
  assert.equal((await f.repository.getGroup('g'))?.planApproved, true);
});

test('product proposal baru invalidates approval sebelum builder berikutnya; pending tidak boleh escalate', async () => {
  const f = await approvedFixture();
  f.model.writeCode = true;
  const start = f.model.requests.length;
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: '@product @coder rencana tambahan', mentions: [], attachments: [] });
  const proposals = (await f.repository.listMessages('g')).flatMap((message) => message.planProposal ? [message.planProposal] : []);
  assert.equal(proposals.at(-1)?.status, 'pending');
  assert.notEqual(proposals.at(-1)?.id, f.planId);
  assert.equal((await f.repository.getGroup('g'))?.planApproved, false);
  const requests = f.model.requests.slice(start);
  assert.match(requests.find((request) => request.agent.role === 'coder')!.messages[0]!.content, /PHASE=planning/);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'write_file').length, 0);
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder lanjutkan', mentions: [], attachments: [] });
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'write_file').length, 0);
  assert.equal((await f.repository.listMessages('g')).filter((message) => message.planProposal).length, 2);
});

test('approved read-only discussion mempertahankan plan dan mengirim agent_reply satu kali', async () => {
  const f = await approvedFixture();
  const start = f.model.requests.length;
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: '@research jelaskan trade-off', mentions: [], attachments: [] });
  assert.equal((await f.repository.getGroup('g'))?.planApproved, true);
  assert.deepEqual(f.model.requests.slice(start).map((request) => request.agent.role), ['research']);
  assert.equal(f.events.filter((event) => event.type === 'notify:sound' && event.reason === 'agent_reply').length, 1);
});

test('approved chat tanpa mention menjalankan lead cycle tanpa product replan', async () => {
  const f = await approvedFixture();
  f.model.writeCode = true;
  const start = f.model.requests.length;
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: 'lanjutkan rencana', mentions: [], attachments: [] });
  assert.equal((await f.repository.getGroup('g'))?.planApproved, true);
  assert.equal(f.model.requests.slice(start).some((request) => request.agent.role === 'product'), false);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'write_file').length, 1);
});

test('proposal baru setelah manual writes menutup terminal dan repair; final awaiting approval', async () => {
  const f = await approvedFixture();
  f.model.writeCode = true;
  const terminalCount = f.tools.requests.filter((item) => item.request.name === 'run_terminal').length;
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder @product @frontend perluas rencana', mentions: [], attachments: [] });
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'write_file').length, 1);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'run_terminal').length, terminalCount);
  assert.equal((await f.repository.getGroup('g'))?.planApproved, false);
  assert.match((await f.repository.listMessages('g')).at(-1)!.content, /AWAITING_APPROVAL/);
  assert.equal(f.events.filter((event) => event.type === 'notify:sound' && event.reason === 'agent_reply').length, 1);
});

test('flag approved tidak menaikkan phase jika proposal terkini masih pending', async () => {
  const f = await approvedFixture();
  const current = (await f.repository.listMessages('g')).find((message) => message.planProposal)!;
  current.planProposal!.status = 'pending';
  await f.repository.saveMessage(current);
  f.model.writeCode = true;
  const start = f.model.requests.length;
  await f.engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder lanjutkan', mentions: [], attachments: [] });
  assert.match(f.model.requests[start]!.messages[0]!.content, /PHASE=planning/);
  assert.equal(f.tools.requests.filter((item) => item.request.name === 'write_file').length, 0);
  assert.equal((await f.repository.listMessages('g')).filter((message) => message.planProposal).length, 1);
});


test('@all preserves clientMessageId, streams concurrently with per-agent error isolation, strips [agent] prefix, and deletes empty bubbles', async () => {
  const f = fixtures();
  const events: EngineWsEvent[] = [];
  const { ProviderStreamError } = await import('./openAiStream.ts');
  const model = {
    async complete(req: import('./ports.ts').ModelRequest, onDelta: (delta: string) => void) {
      if (req.agent.role === 'security') {
        throw new ProviderStreamError('HTTP 429 Rate Limit');
      }
      if (req.agent.role === 'reviewer') {
        return { content: '   ', toolCalls: [] };
      }
      const raw = `[${req.agent.role}] Halo dari ${req.agent.role}`;
      onDelta(raw.slice(0, 6));
      onDelta(raw.slice(6));
      return { content: raw, toolCalls: [] };
    },
  };
  const engine = new GuildEngine({
    repository: f.repository,
    tools: f.tools,
    model,
    emit: (event) => events.push(event),
  });

  await engine.handle({
    type: 'chat:send',
    groupId: 'g',
    clientMessageId: 'client-msg-123',
    content: '@all halo semua',
    mentions: ['@all'],
    attachments: [],
  });

  const messages = await f.repository.listMessages('g');
  assert.equal(messages[0]?.id, 'client-msg-123');
  assert.equal(messages.filter((m) => m.senderType === 'user').length, 1);

  const leadMsg = messages.find((m) => m.agentId === 'lead');
  assert.equal(leadMsg?.content, 'Halo dari lead');

  const securityMsg = messages.find((m) => m.agentId === 'security');
  assert.match(securityMsg?.content ?? '', /Gagal merespons: HTTP 429 Rate Limit/);

  assert.ok(events.some((ev) => ev.type === 'message:delete'));
  const chunkText = events
    .filter((ev): ev is Extract<EngineWsEvent, { type: 'message:chunk' }> => ev.type === 'message:chunk')
    .map((ev) => ev.delta)
    .join('');
  assert.doesNotMatch(chunkText, /^\[lead\]/);
});


test('isConversationalGreeting and sanitizeModelOutput bypass tools/reasoning on greetings and strip <think>/meta-reasoning', async () => {
  const { isConversationalGreeting, sanitizeModelOutput } = await import('./guildEngine.ts');
  assert.equal(isConversationalGreeting('@all halo'), true);
  assert.equal(isConversationalGreeting('@lead selamat pagi tim!'), true);
  assert.equal(isConversationalGreeting('@all tes'), true);
  assert.equal(isConversationalGreeting('@coder buat API login sekarang'), false);
  assert.equal(isConversationalGreeting('perbaiki bug pada server.ts'), false);

  assert.equal(
    sanitizeModelOutput('<think>The user is greeting me.</think>\nHalo! Ada yang bisa saya bantu?'),
    'Halo! Ada yang bisa saya bantu?',
  );
  assert.equal(
    sanitizeModelOutput("Thinking Process:\nThe user greeted the team.\n\n[lead] Halo semua! Siap membantu."),
    'Halo semua! Siap membantu.',
  );

  const f = fixtures();
  const captured: import('./ports.ts').ModelRequest[] = [];
  const engine = new GuildEngine({
    repository: f.repository,
    tools: f.tools,
    model: {
      async complete(req, onDelta) {
        captured.push(req);
        const raw = '<think>Internal thought</think>Halo, siap membantu!';
        onDelta(raw);
        return { content: raw, toolCalls: [] };
      },
    },
    emit() {},
  });

  await engine.handle({
    type: 'chat:send',
    groupId: 'g',
    content: '@lead halo pagi!',
    mentions: ['@lead'],
    attachments: [],
  });

  assert.equal(captured.length, 1);
  assert.deepEqual(captured[0]!.functions, []);
  assert.equal(captured[0]!.agent.reasoningLevel, 'off');
  assert.doesNotMatch(captured[0]!.messages[0]!.content, /PHASE=/);
  const replyMsg = (await f.repository.listMessages('g')).find((m) => m.senderType === 'agent');
  assert.equal(replyMsg?.content, 'Halo, siap membantu!');
});


test('runAgent reuses single bubble across tool loops, caps repeated identical errors, and injects workspace summary', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const emptyDir = mkdtempSync(join(tmpdir(), 'guilddesk-empty-'));
  const populatedDir = mkdtempSync(join(tmpdir(), 'guilddesk-pop-'));
  writeFileSync(join(populatedDir, 'index.ts'), 'export {};');
  t.after(() => {
    rmSync(emptyDir, { recursive: true, force: true });
    rmSync(populatedDir, { recursive: true, force: true });
  });

  const f = fixtures();
  await f.repository.saveGroup({ ...(await f.repository.getGroup('g'))!, directoryPath: emptyDir });
  let round = 0;
  let capturedSystem = '';
  const engine = new GuildEngine({
    repository: f.repository,
    tools: {
      async execute() {
        throw new Error('File not found in workspace');
      },
    },
    model: {
      async complete(req) {
        capturedSystem = req.messages[0]!.content;
        round += 1;
        return reply('', [call('read_file', { path: 'missing.ts' })]);
      },
    },
    emit() {},
  });

  await engine.handle({
    type: 'chat:send',
    groupId: 'g',
    content: '@research periksa isi proyek ini',
    mentions: ['@research'],
    attachments: [],
  });

  assert.match(capturedSystem, /Direktori proyek saat ini masih KOSONG/);
  assert.equal(round, 4);
  const agentBubbles = (await f.repository.listMessages('g')).filter((m) => m.senderType === 'agent');
  assert.equal(agentBubbles.length, 0);

  await f.repository.saveGroup({ ...(await f.repository.getGroup('g'))!, directoryPath: populatedDir });
  let popSystem = '';
  let popRound = 0;
  const engine2 = new GuildEngine({
    repository: f.repository,
    tools: {
      async execute() {
        return { kind: 'file', content: 'export {};' };
      },
    },
    model: {
      async complete(req, onDelta) {
        popSystem = req.messages[0]!.content;
        popRound += 1;
        if (popRound === 1) {
          onDelta('Membaca file...');
          return reply('Membaca file...', [call('read_file', { path: 'index.ts' })]);
        }
        onDelta('Selesai membaca.');
        return reply('Selesai membaca.');
      },
    },
    emit() {},
  });

  await engine2.handle({
    type: 'chat:send',
    groupId: 'g',
    content: '@research baca file index.ts',
    mentions: ['@research'],
    attachments: [],
  });

  assert.match(popSystem, /Berkas di root proyek -> index\.ts/);
  const popBubbles = (await f.repository.listMessages('g')).filter((m) => m.senderType === 'agent');
  assert.equal(popBubbles.length, 1);
  assert.match(popBubbles[0]!.content, /Membaca file\.\.\./);
  assert.match(popBubbles[0]!.content, /Selesai membaca\./);
});


test('direct peer handoff routes @lead -> @research -> @product -> USER without bouncing to @lead, ignores mid-text mentions, and caches unchanged read_file', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { parseDirectHandoff } = await import('./guildEngine.ts');

  assert.equal(parseDirectHandoff('Sesuai rencana @product sebelumnya, mari lanjut.'), undefined);
  assert.deepEqual(
    parseDirectHandoff('Riset selesai.\nNEXT: @product'),
    { target: 'product', cleanedContent: 'Riset selesai.' },
  );
  assert.deepEqual(
    parseDirectHandoff('Apakah sudah sesuai?\nNEXT: USER'),
    { target: 'USER', cleanedContent: 'Apakah sudah sesuai?' },
  );

  const dir = mkdtempSync(join(tmpdir(), 'guilddesk-handoff-'));
  writeFileSync(join(dir, 'app.ts'), 'export const x = 1;\n');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const f = fixtures();
  await f.repository.saveGroup({ ...(await f.repository.getGroup('g'))!, directoryPath: dir });
  const order: string[] = [];
  let toolExecCount = 0;

  const engine = new GuildEngine({
    repository: f.repository,
    tools: {
      async execute() {
        toolExecCount += 1;
        return { kind: 'file', content: 'export const x = 1;\n' };
      },
    },
    model: {
      async complete(req, onDelta) {
        order.push(req.agent.role);
        if (req.agent.role === 'lead') {
          const text = 'Arahan awal siap, silakan mulai riset.\nNEXT: @research';
          onDelta(text);
          return reply(text);
        }
        if (req.agent.role === 'research') {
          const alreadyRead = req.messages.filter((m) => m.role === 'tool').length;
          if (alreadyRead < 2) {
            return reply('', [call('read_file', { path: 'app.ts' })]);
          }
          const text = 'Riset selesai (mengacu masukan @coder sebelumnya).\nNEXT: @product';
          onDelta(text);
          return reply(text);
        }
        if (req.agent.role === 'product') {
          const text = 'Apakah fitur ini perlu autentikasi?\nNEXT: USER';
          onDelta(text);
          return reply(text);
        }
        return reply('Unexpected');
      },
    },
    emit() {},
  });

  await engine.handle({
    type: 'chat:send',
    groupId: 'g',
    content: 'buat fitur laporan baru',
    mentions: [],
    attachments: [],
  });

  assert.deepEqual(order, ['lead', 'research', 'research', 'research', 'product']);
  assert.equal(toolExecCount, 1);

  const msgs = await f.repository.listMessages('g');
  const leadMsg = msgs.find((m) => m.agentId === 'lead');
  const productMsg = msgs.find((m) => m.agentId === 'product');
  assert.match(leadMsg?.content ?? '', /→ diserahkan ke @research$/);
  assert.doesNotMatch(productMsg?.content ?? '', /NEXT:\s*USER/i);
});


test('chat approval transitions planning -> execution, exposes role tools in Safe Mode, preserves execution on handoff, and logs concise write_file summary', async () => {
  const { functionsFor } = await import('./toolPolicy.ts');
  const { isExplicitUserApproval } = await import('./guildEngine.ts');

  assert.equal(isExplicitUserApproval('setuju, gas buat langsung'), true);
  assert.equal(isExplicitUserApproval('acc mulai coding'), true);
  assert.equal(isExplicitUserApproval('@coder tulis sekarang'), false);

  assert.deepEqual(
    functionsFor('coder', 'execution').map((f) => f.name),
    ['list_files', 'read_file', 'search_text', 'write_file', 'patch_file', 'run_terminal'],
  );
  assert.deepEqual(
    functionsFor('frontend', 'execution').map((f) => f.name),
    ['list_files', 'read_file', 'search_text', 'write_file', 'patch_file', 'run_terminal'],
  );
  assert.deepEqual(
    functionsFor('reviewer', 'execution').map((f) => f.name),
    ['list_files', 'read_file', 'search_text', 'run_terminal'],
  );
  assert.deepEqual(
    functionsFor('security', 'execution').map((f) => f.name),
    ['list_files', 'read_file', 'search_text'],
  );

  const f = fixtures('safe');
  const seenTools: Record<string, string[]> = {};
  const engine = new GuildEngine({
    repository: f.repository,
    tools: f.tools,
    model: {
      async complete(req, onDelta) {
        seenTools[req.agent.role] = req.functions.map((fn) => fn.name);
        if (req.agent.role === 'coder' && !req.messages.some((m) => m.role === 'tool')) {
          return reply('', [call('write_file', { path: 'game.js', content: 'line1\nline2\nline3\n' })]);
        }
        if (req.agent.role === 'coder') {
          const text = 'File game.js selesai dibuat.\nNEXT: USER';
          onDelta(text);
          return reply(text);
        }
        return reply('OK');
      },
    },
    emit() {},
  });

  await engine.handle({
    type: 'chat:send',
    groupId: 'g',
    content: '@coder setuju, buat langsung game.js',
    mentions: ['@coder'],
    attachments: [],
  });

  assert.equal((await f.repository.getGroup('g'))?.planApproved, true);
  assert.deepEqual(seenTools.coder, ['list_files', 'read_file', 'search_text', 'write_file', 'patch_file', 'run_terminal']);
  const toolLog = (await f.repository.listMessages('g')).find((m) => m.toolLog?.tool === 'write_file');
  assert.ok(toolLog?.toolLog);
  assert.match(toolLog.toolLog.detail, /"lines":/);
  assert.doesNotMatch(toolLog.toolLog.detail, /line1/);
});


test('security Markdown audit parser accepts Indonesian format non-blocking and inline NEXT handoff chains @security -> @reviewer -> @lead', async () => {
  const { parseDirectHandoff, parseSecurityAuditOutput } = await import('./guildEngine.ts');

  assert.deepEqual(
    parseDirectHandoff('KEPUTUSAN QA: [LULUS] -> NEXT: @lead'),
    { target: 'lead', cleanedContent: 'KEPUTUSAN QA: [LULUS]' },
  );
  assert.deepEqual(
    parseDirectHandoff('STATUS AUDIT: [AMAN] -> NEXT: @reviewer'),
    { target: 'reviewer', cleanedContent: 'STATUS AUDIT: [AMAN]' },
  );
  assert.deepEqual(
    parseDirectHandoff('Semua beres.\n**NEXT: @lead**'),
    { target: 'lead', cleanedContent: 'Semua beres.' },
  );
  assert.equal(
    parseDirectHandoff('Contoh di dalam blok kode:\n```txt\nNEXT: @lead\n```'),
    undefined,
  );
  assert.equal(
    parseDirectHandoff('Kita mengacu pada catatan @lead sebelumnya tanpa penanda akhir.'),
    undefined,
  );

  const mdAudit = [
    '### TEMUAN & SARAN PERBAIKAN (tidak ada temuan kritis/tinggi/sedang)',
    '- **Rendah**: Pertimbangkan menambahkan header CSP tambahan untuk produksi.',
    '',
    'Tidak ditemukan celah keamanan yang memerlukan perbaikan sebelum lanjut ke tahap review.',
    'STATUS AUDIT: [AMAN] -> NEXT: @reviewer',
  ].join('\n');

  const parsed = parseSecurityAuditOutput(mdAudit);
  assert.equal(parsed.recognized, true);
  assert.equal(parsed.status, 'safe');
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0]!.severity, 'info');

  const f = fixtures('auto');
  await f.repository.saveGroup({ ...(await f.repository.getGroup('g'))!, planApproved: true });
  const order: string[] = [];
  const engine = new GuildEngine({
    repository: f.repository,
    tools: f.tools,
    model: {
      async complete(req, onDelta) {
        order.push(req.agent.role);
        if (req.agent.role === 'security') {
          onDelta(mdAudit);
          return reply(mdAudit);
        }
        if (req.agent.role === 'reviewer') {
          const text = 'Seluruh skenario terverifikasi.\nKEPUTUSAN QA: [LULUS] -> NEXT: @lead';
          onDelta(text);
          return reply(text);
        }
        if (req.agent.role === 'lead') {
          const text = 'Proyek selesai dan siap digunakan.\nNEXT: USER';
          onDelta(text);
          return reply(text);
        }
        return reply('OK');
      },
    },
    emit() {},
  });

  await engine.handle({
    type: 'chat:send',
    groupId: 'g',
    content: '@security audit proyek ini sekarang',
    mentions: ['@security'],
    attachments: [],
  });

  assert.deepEqual(order, ['security', 'reviewer', 'lead']);
  const msgs = await f.repository.listMessages('g');
  assert.equal(msgs.some((m) => /did not produce structured findings/i.test(m.content)), false);
  const reviewerMsg = msgs.find((m) => m.agentId === 'reviewer');
  assert.match(reviewerMsg?.content ?? '', /KEPUTUSAN QA: \[LULUS\]/);
  assert.match(reviewerMsg?.content ?? '', /→ diserahkan ke @lead$/);
});
