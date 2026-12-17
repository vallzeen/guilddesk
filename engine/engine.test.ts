import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import type { ChatGroup, ClientWsEvent, EngineWsEvent, ModelProviderConfig } from '../shared/protocol.js';
import { openDatabase } from './db/index.js';
import { startServer } from './server.js';
import { loadAttachment } from './tools/attachmentLoader.js';
import { ContextManager } from './tools/contextManager.js';
import { createFsSandbox } from './tools/fsSandbox.js';
import { discoverProviderModels, modelsEndpointUrl } from './tools/modelDiscovery.js';
import { webResearch } from './tools/webResearchTool.js';
import { resolveEnginePaths } from './runtimePaths.js';

test('desktop data paths preserve dev storage and isolate production from the install directory', () => {
  const cwd = resolve('installation');
  const roaming = resolve('roaming');
  assert.equal(resolveEnginePaths({}, cwd, 'win32').databasePath, join(cwd, 'data.local', 'guilddesk.sqlite'));
  const packaged = resolveEnginePaths({ NODE_ENV: 'production', APPDATA: roaming }, cwd, 'win32');
  assert.equal(packaged.databasePath, join(roaming, 'GuildDesk', 'guilddesk.sqlite'));
  assert.equal(packaged.configPath, join(roaming, 'GuildDesk', '.env'));
  const custom = resolve('custom-data');
  assert.equal(resolveEnginePaths({ GUILDDESK_DATA_DIR: custom }, cwd, 'win32').databasePath, join(custom, 'guilddesk.sqlite'));
  const legacy = join(cwd, 'legacy.sqlite');
  assert.equal(resolveEnginePaths({ NODE_ENV: 'production', APPDATA: roaming, GUILDDESK_DB_PATH: legacy }, cwd, 'win32').databasePath, legacy);
  assert.equal(resolveEnginePaths({ NODE_ENV: 'production', APPDATA: roaming, GUILDDESK_DB_PATH: 'custom.sqlite' }, cwd, 'win32').databasePath, join(roaming, 'GuildDesk', 'custom.sqlite'));
});

const groupFor = (directoryPath: string): ChatGroup => ({
  id: 'workspace', name: 'Workspace', directoryPath, initials: 'W', gradientClass: '',
  lastMessagePreview: '', lastMessageAt: '', unreadCount: 0, executionMode: 'safe', planApproved: false,
});
const modelFor = (baseUrl: string): ModelProviderConfig => ({
  id: 'test-model', label: 'Test', baseUrl, apiKey: 'test-key', modelId: 'example',
  supportedReasoning: ['off'], contextWindow: 8192,
});

test('sandbox confines paths, measures unified diffs, and loads local attachments', t => {
  const parent = mkdtempSync(join(tmpdir(), 'guilddesk-fs-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const workspace = join(parent, 'workspace');
  const sibling = join(parent, 'workspace-other');
  mkdirSync(workspace);
  mkdirSync(sibling);
  writeFileSync(join(sibling, 'secret.txt'), 'outside');
  symlinkSync(sibling, join(workspace, 'linked'), 'junction');
  const group = groupFor(workspace);
  const files = createFsSandbox(group);
  assert.deepEqual(files.write_file('hello.txt', 'old\nkeep\n'), {
    filePath: 'hello.txt', action: 'created', additions: 2, deletions: 0,
  });
  assert.deepEqual(files.patch_file('hello.txt', '--- a/hello.txt\n+++ b/hello.txt\n@@ -1,2 +1,2 @@\n-old\n+new\n keep\n'), {
    filePath: 'hello.txt', action: 'modified', additions: 1, deletions: 1,
  });
  assert.equal(files.read_file('hello.txt'), 'new\nkeep\n');
  assert.throws(() => files.read_file('../workspace-other/secret.txt'));
  assert.throws(() => files.write_file(join(sibling, 'secret.txt'), 'escape'));
  assert.throws(() => files.read_file('linked/secret.txt'));
  assert.throws(() => files.write_file('linked/created.txt', 'escape'));
  if (process.platform === 'win32') assert.throws(() => files.write_file('hello.txt:stream', 'escape'));
  assert.deepEqual(files.list_dir(), [{ name: 'hello.txt', type: 'file' }]);
  assert.deepEqual(loadAttachment(group, {
    id: 'one', name: 'hello.txt', localPath: 'hello.txt', mimeType: 'text/plain', isImage: false,
  }), { type: 'text', text: 'Attachment: hello.txt\nnew\nkeep\n' });
  assert.deepEqual(files.patch_file('hello.txt', '--- a/hello.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-new\n-keep\n'), {
    filePath: 'hello.txt', action: 'deleted', additions: 0, deletions: 2,
  });
  assert.deepEqual(files.patch_file('created.txt', '--- /dev/null\n+++ b/created.txt\n@@ -0,0 +1 @@\n+new\n'), {
    filePath: 'created.txt', action: 'created', additions: 1, deletions: 0,
  });
  writeFileSync(join(workspace, 'tiny.gif'), Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64'));
  const image = loadAttachment(group, {
    id: 'two', name: 'tiny.gif', localPath: 'tiny.gif', mimeType: 'image/gif', isImage: true,
  });
  assert.match(image.type === 'image_url' ? image.image_url.url : '', /^data:image\/gif;base64,R0lGODlh/);
});

test('agents seed once and context compaction persists with scoped usage', t => {
  const directory = mkdtempSync(join(tmpdir(), 'guilddesk-db-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'guilddesk.sqlite');
  const db = openDatabase(filename);
  const group = db.groups.save(groupFor(directory));
  const model = db.models.save(modelFor('http://localhost:1234/v1'));
  const lead = db.agents.get('lead')!;
  assert.deepEqual(db.agents.list().map(agent => agent.handle), [
    '@lead', '@product', '@research', '@frontend', '@coder', '@security', '@reviewer',
  ]);
  db.agents.save({ ...lead, displayName: 'Coordinator' });
  for (let index = 0; index < 30; index++) {
    db.messages.save({ id: String(index), groupId: group.id, senderType: 'user', mentions: [], attachments: [],
      content: `Accepted decision ${index}. ${'notes '.repeat(50)}`, createdAt: new Date().toISOString() });
  }
  const events: EngineWsEvent[] = [];
  const context = new ContextManager(db, event => events.push(event));
  context.compactContext(group.id, lead.id);
  const prepared = context.prepare(group.id, lead, model);
  assert.equal(prepared.messages.length, 2);
  assert.match(prepared.summary, /Accepted decision 27/);
  assert.ok(prepared.telemetry.usedTokens < model.contextWindow * 0.75);
  assert.equal(db.snapshots.get(group.id, 'coder'), undefined);
  context.recordCompletion(group.id, model, prepared.telemetry, 'ok', { promptTokens: 320, completionTokens: 15, reasoningTokens: 5 });
  assert.equal(db.usage.filter({ groupId: group.id, agentId: lead.id, modelId: 'example' })[0].reasoningTokens, 5);
  assert.equal(events.at(-1)?.type, 'telemetry:context');
  db.close();
  const reopened = openDatabase(filename);
  try {
    assert.equal(reopened.agents.get('lead')?.displayName, 'Coordinator');
    assert.equal(reopened.messages.forGroup(group.id).length, 30);
    assert.match(reopened.snapshots.get(group.id, lead.id)?.summary ?? '', /Accepted decision/);
  } finally {
    reopened.close();
  }
});

test('web research is restricted to the research agent and public URLs', async () => {
  await assert.rejects(webResearch({ role: 'coder', handle: '@coder' }, 'SQLite'), /restricted/);
  await assert.rejects(webResearch({ role: 'research', handle: '@research' }, 'http://127.0.0.1/'), /public/);
});

test('REST and WebSocket bridge stream replies, gate terminal commands and stop jobs', { timeout: 30_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'guilddesk-bridge-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sse = (delta: Record<string, unknown>, finishReason: 'stop' | 'tool_calls') =>
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\r\n\r\n` +
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 2 } } })}\r\n\r\n` +
    `data: [DONE]\r\n\r\n`;

  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as { messages: Array<{ role: string; content: string }> };
    const sys = messages[0]?.content ?? '';
    const last = messages.at(-1);
    response.setHeader('content-type', 'text/event-stream');

    if (last?.role === 'user' && last.content === 'Reply OK.') {
      return response.end(sse({ content: 'OK' }, 'stop'));
    }
    if (sys.includes('PHASE=execution') && sys.includes('delegate_work') && last?.role !== 'tool') {
      return response.end(sse({
        tool_calls: [{
          index: 0, id: 'delegate-call',
          function: { name: 'delegate_work', arguments: JSON.stringify({ ui: false, validationCommands: ['node -e "console.log(789)"'] }) },
        }],
      }, 'tool_calls'));
    }
    if (sys.includes('PHASE=audit') && last?.role !== 'tool') {
      return response.end(sse({
        tool_calls: [{ index: 0, id: 'audit-call', function: { name: 'audit_findings', arguments: JSON.stringify({ findings: [] }) } }],
      }, 'tool_calls'));
    }
    if (sys.includes('PHASE=execution') && last?.role === 'user' && /terminal/.test(last.content)) {
      const command = last.content.includes('long')
        ? 'node -e "console.log(123); setInterval(() => {}, 1000)"'
        : 'node -e "console.log(123); console.error(456)"';
      return response.end(sse({
        tool_calls: [{ index: 0, id: 'terminal-call', function: { name: 'run_terminal', arguments: JSON.stringify({ command }) } }],
      }, 'tool_calls'));
    }
    response.end(sse({ content: 'Agent reply' }, 'stop'));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const model = modelFor(`http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`);
  const engine = await startServer({ databasePath: ':memory:', port: 0 });
  t.after(async () => {
    await engine.close();
    await new Promise<void>(done => provider.close(() => done()));
  });
  const base = `127.0.0.1:${(engine.server.address() as AddressInfo).port}`;
  const post = (path: string, data: unknown) => fetch(`http://${base}/api/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  });
  const group = groupFor(directory);
  assert.equal((await post('groups', group)).status, 201);
  assert.equal((await post('models', model)).status, 201);
  for (const agent of engine.db.agents.list()) {
    engine.db.agents.save({ ...agent, modelConfigId: model.id, reasoningLevel: 'off' });
  }
  assert.equal((await fetch(`http://${base}/health`, { headers: { origin: 'https://untrusted.example' } })).status, 403);
  const ws = new WebSocket(`ws://${base}/ws`);
  await once(ws, 'open');
  const events: EngineWsEvent[] = [];
  ws.on('message', data => events.push(JSON.parse(data.toString())));
  const send = (event: ClientWsEvent) => ws.send(JSON.stringify(event));
  const wait = async (predicate: (event: EngineWsEvent) => boolean) => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const index = events.findIndex(predicate);
      if (index !== -1) return events.splice(index, 1)[0];
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(`Expected event missing. Seen: ${events.map(event => event.type).join(', ')}`);
  };
  const terminal = async (status: string, execId?: string) => {
    const event = await wait(event => event.type === 'message:upsert' && event.message.terminalExecution?.status === status &&
      (!execId || event.message.terminalExecution.id === execId));
    assert.equal(event.type, 'message:upsert');
    return event.message.terminalExecution!;
  };

  send({ type: 'model:test', config: model });
  await wait(event => event.type === 'model:test_result' && event.ok);

  engine.db.messages.save({
    id: 'plan-card', groupId: group.id, senderType: 'agent', agentId: 'product', content: 'Plan',
    mentions: [], attachments: [], createdAt: new Date().toISOString(),
    planProposal: { id: 'plan-id', title: 'Verify', status: 'pending', steps: [{ id: 's1', title: 'Run', assignedTo: 'coder', done: false }] },
  });
  send({ type: 'plan:decide', groupId: group.id, planId: 'plan-id', decision: 'approve' });
  await wait(event => event.type === 'message:upsert' && event.message.planProposal?.status === 'approved');
  assert.equal(engine.db.groups.get(group.id)?.planApproved, true);

  const reviewPending = await terminal('waiting_approval');
  send({ type: 'terminal:decide', groupId: group.id, execId: reviewPending.id, decision: 'approve' });
  await wait(event => event.type === 'terminal:output' && event.execId === reviewPending.id && event.stream === 'stdout' && event.chunk.includes('789'));
  assert.equal((await terminal('success', reviewPending.id)).exitCode, 0);
  await wait(event => event.type === 'notify:sound' && event.reason === 'agent_reply');
  const reviewerLog = engine.db.messages.forGroup(group.id).find(message => message.terminalExecution?.id === reviewPending.id);
  assert.equal(reviewerLog?.toolLog?.status, 'ok');
  assert.ok(reviewerLog?.toolLog?.durationMs !== undefined);
  const reloaded = await (await fetch(`http://${base}/api/groups/${group.id}/messages`)).json();
  assert.ok(reloaded.some((message: { tokenUsage?: { lastRequest?: { promptTokens: number } } }) => message.tokenUsage?.lastRequest?.promptTokens === 30));

  send({ type: 'chat:send', groupId: group.id, content: 'terminal rejection', mentions: ['@coder'], attachments: [] });
  const rejected = await terminal('waiting_approval');
  send({ type: 'terminal:decide', groupId: group.id, execId: rejected.id, decision: 'reject' });
  assert.equal((await terminal('rejected', rejected.id)).stdout, '');
  await wait(event => event.type === 'notify:sound' && event.reason === 'agent_reply');

  send({ type: 'group:set_mode', groupId: group.id, mode: 'auto' });
  send({ type: 'chat:send', groupId: group.id, content: 'terminal long', mentions: ['@coder'], attachments: [] });
  const running = await wait(event => event.type === 'message:upsert' && event.message.terminalExecution?.status === 'running' &&
    event.message.terminalExecution.command.includes('setInterval'));
  assert.equal(running.type, 'message:upsert');
  const runningId = running.message.terminalExecution!.id;
  await wait(event => event.type === 'terminal:output' &&
    event.execId === runningId && event.stream === 'stdout' && event.chunk.includes('123'));
  send({ type: 'chat:stop', groupId: group.id });
  await terminal('error', runningId);

  events.splice(0);
  send({ type: 'context:compact', groupId: group.id, agentId: 'lead' });
  await wait(event => event.type === 'telemetry:context' && event.items.some(item => item.agentId === 'lead'));
  const usage = await (await fetch(`http://${base}/api/usage?groupId=${group.id}`)).json();
  assert.ok(usage.length > 0);
  assert.ok(usage.every((item: { promptTokens: number }) => item.promptTokens === 30));
});


test('model discovery normalizes URLs, detects metadata/fallbacks, and supports batch save', async t => {
  assert.equal(modelsEndpointUrl('https://api.example.com'), 'https://api.example.com/v1/models');
  assert.equal(modelsEndpointUrl('https://api.example.com/v1/'), 'https://api.example.com/v1/models');
  assert.equal(modelsEndpointUrl('https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/v1/models');
  assert.equal(modelsEndpointUrl('https://api.example.com/v1/models'), 'https://api.example.com/v1/models');

  const provider = createServer((request, response) => {
    if (request.url !== '/v1/models') {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== 'Bearer secret-key') {
      response.writeHead(401).end('Unauthorized');
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      data: [
        {
          id: 'google/gemini-3-pro:free',
          name: 'Gemini 3 Pro Free',
          context_length: 1000000,
          supported_parameters: ['temperature', 'reasoning'],
        },
        {
          id: 'anthropic/claude-sonnet-4',
          name: 'Claude Sonnet 4',
        },
        {
          id: 'openai/gpt-4o-mini',
          name: 'GPT-4o Mini',
          per_request_limits: { rpm: 120, tpm: 250000 },
        },
      ],
    }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const port = (provider.address() as AddressInfo).port;
  const engine = await startServer({ databasePath: ':memory:', port: 0 });
  t.after(async () => {
    await engine.close();
    await new Promise<void>(done => provider.close(() => done()));
  });

  const discovered = await discoverProviderModels({
    providerName: 'OpenRouter',
    baseUrl: `http://127.0.0.1:${port}`,
    apiKey: 'secret-key',
  });
  assert.equal(discovered.length, 3);
  const gemini = discovered.find(m => m.modelId === 'google/gemini-3-pro:free')!;
  assert.equal(gemini.contextWindow, 1000000);
  assert.deepEqual(gemini.supportedReasoning, ['off', 'low', 'medium', 'high']);
  assert.equal(gemini.isFree, true);
  assert.equal(gemini.rateLimitRpm, 20);
  assert.equal(gemini.metadataSource, 'api');

  const claude = discovered.find(m => m.modelId === 'anthropic/claude-sonnet-4')!;
  assert.equal(claude.contextWindow, 200000);
  assert.deepEqual(claude.supportedReasoning, ['off', 'low', 'medium', 'high']);
  assert.equal(claude.metadataSource, 'inferred');

  const mini = discovered.find(m => m.modelId === 'openai/gpt-4o-mini')!;
  assert.equal(mini.contextWindow, 128000);
  assert.deepEqual(mini.supportedReasoning, ['off']);
  assert.equal(mini.rateLimitRpm, 120);
  assert.equal(mini.tokenLimitTpm, 250000);

  const base = `127.0.0.1:${(engine.server.address() as AddressInfo).port}`;
  const discoverRes = await fetch(`http://${base}/api/providers/discover`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      providerName: 'OpenRouter',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'secret-key',
    }),
  });
  assert.equal(discoverRes.status, 201);
  const discoverJson = await discoverRes.json() as { ok: boolean; models: unknown[] };
  assert.equal(discoverJson.ok, true);
  assert.equal(discoverJson.models.length, 3);

  const batchRes = await fetch(`http://${base}/api/models/batch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify([
      {
        id: 'm1',
        label: 'Gemini 3 Pro Free',
        providerName: 'OpenRouter',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'secret-key',
        modelId: gemini.modelId,
        supportedReasoning: gemini.supportedReasoning,
        contextWindow: gemini.contextWindow,
        rateLimitRpm: gemini.rateLimitRpm,
      },
      {
        id: 'm2',
        label: 'GPT-4o Mini',
        providerName: 'OpenRouter',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'secret-key',
        modelId: mini.modelId,
        supportedReasoning: mini.supportedReasoning,
        contextWindow: mini.contextWindow,
        rateLimitRpm: mini.rateLimitRpm,
        tokenLimitTpm: mini.tokenLimitTpm,
      },
    ]),
  });
  assert.equal(batchRes.status, 201);
  assert.equal(engine.db.models.list().length, 2);
  assert.equal(engine.db.models.get('m1')?.providerName, 'OpenRouter');
});


test('SQLite persists apiProtocol/providerAdapter and model:test routes to /v1/responses', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'guilddesk-responses-'));
  const dbPath = join(directory, 'guilddesk.sqlite');
  let hitPath = '';
  let hitBody: Record<string, unknown> = {};

  const provider = createServer(async (request, response) => {
    hitPath = request.url ?? '';
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    hitBody = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    if (hitBody.stream !== true) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'stream_required', message: 'set stream to true' } }));
      return;
    }
    response.setHeader('content-type', 'text/event-stream');
    response.end('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"pong"}\n\n');
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const port = (provider.address() as AddressInfo).port;
  const engine = await startServer({ databasePath: dbPath, port: 0 });
  t.after(async () => {
    provider.closeAllConnections();
    engine.server.closeAllConnections();
    await engine.close();
    await new Promise<void>(done => provider.close(() => done()));
    rmSync(directory, { recursive: true, force: true });
  });

  const base = `127.0.0.1:${(engine.server.address() as AddressInfo).port}`;
  const model: ModelProviderConfig = {
    id: 'resp-model',
    label: 'Responses Model',
    providerName: 'OpenCode Router',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'secret',
    modelId: 'gpt-5-codex',
    apiProtocol: 'openai-responses',
    providerAdapter: 'aisdk:@opencode/ai/providers/openai-compatible/responses',
    supportedReasoning: ['off', 'low', 'medium', 'high'],
    contextWindow: 200000,
  };
  assert.equal((await fetch(`http://${base}/api/models`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(model),
  })).status, 201);

  const ws = new WebSocket(`ws://${base}/ws`);
  await once(ws, 'open');
  const resultPromise = new Promise<EngineWsEvent>((resolve) => {
    ws.on('message', data => {
      const ev = JSON.parse(data.toString()) as EngineWsEvent;
      if (ev.type === 'model:test_result') resolve(ev);
    });
  });
  ws.send(JSON.stringify({ type: 'model:test', config: model } satisfies ClientWsEvent));
  const result = await resultPromise;
  ws.close();

  assert.equal(result.type, 'model:test_result');
  assert.equal(result.ok, true);
  assert.equal(hitPath, '/v1/responses');
  assert.equal(hitBody.stream, true);
  assert.equal(hitBody.store, false);
  assert.equal(hitBody.instructions, 'You are a helpful assistant.');
  assert.deepEqual(hitBody.input, [{ role: 'user', content: 'ping' }]);

  const saved = engine.db.models.get('resp-model');
  assert.equal(saved?.apiProtocol, 'openai-responses');
  assert.equal(saved?.providerAdapter, 'aisdk:@opencode/ai/providers/openai-compatible/responses');
});


test('discovery auto-detects apiProtocol and model:test self-heals endpoint mismatch to SQLite', async t => {
  const provider = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        data: [
          { id: 'openai/gpt-5-codex', name: 'GPT-5 Codex' },
          { id: 'custom/fast-model', name: 'Fast Model', api_protocol: 'responses' },
          { id: 'openai/gpt-4o-mini', name: 'GPT-4o Mini' },
        ],
      }));
      return;
    }
    if (request.url === '/v1/chat/completions') {
      response.writeHead(404).end('Use /v1/responses');
      return;
    }
    if (request.url === '/v1/responses') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const parsed = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      if (parsed.stream !== true) {
        response.writeHead(400).end('stream_required');
        return;
      }
      response.setHeader('content-type', 'text/event-stream');
      response.end('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n');
      return;
    }
    response.writeHead(404).end();
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const port = (provider.address() as AddressInfo).port;

  const discovered = await discoverProviderModels({
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'secret',
  });
  const codex = discovered.find(m => m.modelId === 'openai/gpt-5-codex')!;
  const explicitResp = discovered.find(m => m.modelId === 'custom/fast-model')!;
  const mini = discovered.find(m => m.modelId === 'openai/gpt-4o-mini')!;
  assert.equal(codex.apiProtocol, 'openai-responses');
  assert.equal(codex.providerAdapter, 'aisdk:@opencode/ai/providers/openai-compatible/responses');
  assert.equal(explicitResp.apiProtocol, 'openai-responses');
  assert.equal(mini.apiProtocol, 'openai-chat');

  const engine = await startServer({ databasePath: ':memory:', port: 0 });
  t.after(async () => {
    provider.closeAllConnections();
    engine.server.closeAllConnections();
    await engine.close();
    await new Promise<void>(done => provider.close(() => done()));
  });

  const model: ModelProviderConfig = {
    id: 'heal-test',
    label: 'Heal Model',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'secret',
    modelId: 'openai/gpt-5-codex',
    apiProtocol: 'openai-chat',
    supportedReasoning: ['off', 'medium'],
    contextWindow: 128000,
  };
  engine.db.models.save(model);

  const base = `127.0.0.1:${(engine.server.address() as AddressInfo).port}`;
  const ws = new WebSocket(`ws://${base}/ws`);
  await once(ws, 'open');
  const resultPromise = new Promise<EngineWsEvent>((resolve) => {
    ws.on('message', data => {
      const ev = JSON.parse(data.toString()) as EngineWsEvent;
      if (ev.type === 'model:test_result') resolve(ev);
    });
  });
  ws.send(JSON.stringify({ type: 'model:test', config: model } satisfies ClientWsEvent));
  const result = await resultPromise;
  ws.close();

  assert.equal(result.type, 'model:test_result');
  assert.equal(result.ok, true);
  assert.equal(result.detectedProtocol, 'openai-responses');
  assert.equal(result.detectedAdapter, 'aisdk:@opencode/ai/providers/openai-compatible/responses');
  assert.equal(engine.db.models.get('heal-test')?.apiProtocol, 'openai-responses');
});


test('model:test detects upstream SSE error inside HTTP 200 stream', async t => {
  const provider = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('event: error\ndata: {"type":"error","error":{"message":"Invalid model quota"}}\n\n');
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const port = (provider.address() as AddressInfo).port;
  const engine = await startServer({ databasePath: ':memory:', port: 0 });
  t.after(async () => {
    provider.closeAllConnections();
    engine.server.closeAllConnections();
    await engine.close();
    await new Promise<void>(done => provider.close(() => done()));
  });

  const base = `127.0.0.1:${(engine.server.address() as AddressInfo).port}`;
  const ws = new WebSocket(`ws://${base}/ws`);
  await once(ws, 'open');
  const resultPromise = new Promise<EngineWsEvent>((resolve) => {
    ws.on('message', data => {
      const ev = JSON.parse(data.toString()) as EngineWsEvent;
      if (ev.type === 'model:test_result') resolve(ev);
    });
  });
  ws.send(JSON.stringify({
    type: 'model:test',
    config: {
      id: 'err-stream',
      label: 'Err Stream',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'secret',
      modelId: 'gpt-5-codex',
      apiProtocol: 'openai-responses',
      supportedReasoning: ['off'],
      contextWindow: 128000,
    },
  } satisfies ClientWsEvent));
  const result = await resultPromise;
  ws.close();

  assert.equal(result.type, 'model:test_result');
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Invalid model quota/);
});


test('chat:clear WS and DELETE /api/groups/:groupId/messages clear history and preserve group/agents/models', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'guilddesk-clear-'));
  const engine = await startServer({ databasePath: ':memory:', port: 0 });
  t.after(async () => {
    engine.server.closeAllConnections();
    await engine.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const group: ChatGroup = { ...groupFor(directory), planApproved: true, runStatus: 'stopped' };
  engine.db.groups.save(group);
  engine.db.models.save(modelFor('http://127.0.0.1:1234/v1'));
  engine.db.warnings.save({ id: 'warning', groupId: group.id, sourceAgentId: 'security', severity: 'warning', title: 'Lama', description: 'Lama', createdAt: new Date().toISOString() });
  engine.db.messages.save({
    id: 'msg-clear-1',
    groupId: group.id,
    senderType: 'user',
    content: 'Pesan lama',
    mentions: [],
    attachments: [],
    createdAt: new Date().toISOString(),
  });

  const base = `127.0.0.1:${(engine.server.address() as AddressInfo).port}`;
  const ws = new WebSocket(`ws://${base}/ws`);
  await once(ws, 'open');
  const clearedPromise = new Promise<EngineWsEvent>((resolve) => {
    ws.on('message', (data) => {
      const ev = JSON.parse(data.toString()) as EngineWsEvent;
      if (ev.type === 'chat:cleared') resolve(ev);
    });
  });

  ws.send(JSON.stringify({ type: 'chat:clear', groupId: group.id } satisfies ClientWsEvent));
  const cleared = await clearedPromise;
  ws.close();

  assert.deepEqual(cleared, { type: 'chat:cleared', groupId: group.id });
  assert.equal(engine.db.messages.forGroup(group.id).length, 0);
  assert.equal(engine.db.groups.get(group.id)?.planApproved, false);
  assert.equal(engine.db.groups.get(group.id)?.runStatus, 'idle');
  assert.equal(engine.db.warnings.forGroup(group.id).length, 0);
  assert.equal(engine.db.agents.list().length, 7);
  assert.equal(engine.db.models.list().length, 1);

  engine.db.messages.save({
    id: 'msg-clear-2',
    groupId: group.id,
    senderType: 'user',
    content: 'Pesan baru',
    mentions: [],
    attachments: [],
    createdAt: new Date().toISOString(),
  });
  const delRes = await fetch(`http://${base}/api/groups/${group.id}/messages`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
  assert.equal(engine.db.messages.forGroup(group.id).length, 0);
  assert.deepEqual(await (await fetch(`http://${base}/api/groups/${group.id}/messages`)).json(), []);
});


test('sandbox normalizes leading slash on Windows and returns File not found in workspace for missing files', t => {
  const workspace = mkdtempSync(join(tmpdir(), 'guilddesk-norm-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  writeFileSync(join(workspace, 'package.json'), '{"name":"demo"}');
  const files = createFsSandbox(groupFor(workspace));
  assert.equal(files.read_file('/package.json'), '{"name":"demo"}');
  assert.equal(files.read_file('\\package.json'), '{"name":"demo"}');
  assert.deepEqual(files.list_dir('/'), [{ name: 'package.json', type: 'file' }]);
  assert.throws(() => files.read_file('/missing.json'), /File not found in workspace/);
});


test('deleteGroup removes only target group DB rows, preserves other group, and NEVER deletes project files on disk', async t => {
  const { existsSync, readFileSync } = await import('node:fs');
  const parent = mkdtempSync(join(tmpdir(), 'guilddesk-delgroup-'));
  const dir1 = join(parent, 'proj-one');
  const dir2 = join(parent, 'proj-two');
  mkdirSync(dir1);
  mkdirSync(dir2);
  const keepFile = join(dir1, 'keep-me.txt');
  writeFileSync(keepFile, 'do-not-delete', 'utf8');
  const dbPath = join(parent, 'guilddesk.sqlite');

  const engine = await startServer({ databasePath: dbPath, port: 0 });
  t.after(async () => {
    engine.server.closeAllConnections();
    await engine.close();
    rmSync(parent, { recursive: true, force: true });
  });

  const g1 = { ...groupFor(dir1), id: 'grp-one', name: 'Project One' };
  const g2 = { ...groupFor(dir2), id: 'grp-two', name: 'Project Two' };
  engine.db.groups.save(g1);
  engine.db.groups.save(g2);
  engine.db.messages.save({
    id: 'm-g1', groupId: g1.id, senderType: 'user', content: 'Hello G1',
    mentions: [], attachments: [], createdAt: new Date().toISOString(),
  });
  engine.db.messages.save({
    id: 'm-g2', groupId: g2.id, senderType: 'user', content: 'Hello G2',
    mentions: [], attachments: [], createdAt: new Date().toISOString(),
  });
  engine.db.warnings.save({
    id: 'w-g1', groupId: g1.id, sourceAgentId: 'security', severity: 'info',
    title: 'Note', description: 'Desc', createdAt: new Date().toISOString(),
  });

  const base = `127.0.0.1:${(engine.server.address() as AddressInfo).port}`;
  const ws = new WebSocket(`ws://${base}/ws`);
  await once(ws, 'open');
  const deletedEventPromise = new Promise<EngineWsEvent>((resolve) => {
    ws.on('message', (data) => {
      const ev = JSON.parse(data.toString()) as EngineWsEvent;
      if (ev.type === 'group:deleted') resolve(ev);
    });
  });

  const res = await fetch(`http://${base}/api/groups/${g1.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  const body = await res.json() as { ok: boolean; groupId: string; filesDeleted: boolean };
  assert.deepEqual(body, { ok: true, groupId: g1.id, filesDeleted: false });

  const deletedEvent = await deletedEventPromise;
  ws.close();
  assert.deepEqual(deletedEvent, { type: 'group:deleted', groupId: g1.id });

  // Group 1 & related rows are removed; second delete returns 404
  assert.equal(engine.db.groups.get(g1.id), undefined);
  assert.equal(engine.db.messages.forGroup(g1.id).length, 0);
  assert.equal(engine.db.warnings.forGroup(g1.id).length, 0);
  const secondRes = await fetch(`http://${base}/api/groups/${g1.id}`, { method: 'DELETE' });
  assert.equal(secondRes.status, 404);

  // Group 2 & its messages remain completely intact
  assert.equal(engine.db.groups.get(g2.id)?.name, 'Project Two');
  assert.equal(engine.db.messages.forGroup(g2.id).length, 1);

  // Local project directory and file on disk MUST remain 100% untouched
  assert.equal(existsSync(dir1), true);
  assert.equal(existsSync(keepFile), true);
  assert.equal(readFileSync(keepFile, 'utf8'), 'do-not-delete');
});
