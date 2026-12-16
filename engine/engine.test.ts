import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import type { ChatGroup, ClientWsEvent, EngineWsEvent, ModelProviderConfig } from '../shared/protocol.js';
import { openDatabase } from './db/index.js';
import { startServer } from './server.js';
import { loadAttachment } from './tools/attachmentLoader.js';
import { ContextManager } from './tools/contextManager.js';
import { createFsSandbox } from './tools/fsSandbox.js';
import { webResearch } from './tools/webResearchTool.js';

const groupFor = (directoryPath: string): ChatGroup => ({
  id: 'workspace', name: 'Workspace', directoryPath, initials: 'W', gradientClass: '',
  lastMessagePreview: '', lastMessageAt: '', unreadCount: 0, executionMode: 'safe', planApproved: false,
});
const modelFor = (baseUrl: string): ModelProviderConfig => ({
  id: 'test-model', label: 'Test', baseUrl, apiKey: '', modelId: 'example',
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
  const provider = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      return response.end(JSON.stringify({ data: [{ id: 'example' }] }));
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString());
    const last = messages.at(-1);
    const tool = last.role === 'user' && /terminal/.test(last.content);
    response.setHeader('content-type', 'text/event-stream');
    const delta = tool ? { tool_calls: [{ index: 0, id: 'terminal-call', function: {
      name: 'terminal', arguments: JSON.stringify({ command: last.content.includes('long')
        ? 'node -e "console.log(123); setInterval(() => {}, 1000)"'
        : 'node -e "console.log(123); console.error(456)"' }),
    } }] } : { content: 'Agent reply' };
    response.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\r\n\r\ndata: ${JSON.stringify({
      choices: [], usage: { prompt_tokens: 30, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 2 } },
    })}\r\n\r\ndata: [DONE]\r\n\r\n`);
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
  assert.equal((await fetch(`http://${base}/health`, { headers: { origin: 'https://untrusted.example' } })).status, 403);
  const ws = new WebSocket(`ws://${base}/ws`);
  await once(ws, 'open');
  const events: EngineWsEvent[] = [];
  ws.on('message', data => events.push(JSON.parse(data.toString())));
  const send = (event: ClientWsEvent) => ws.send(JSON.stringify(event));
  const wait = async (predicate: (event: EngineWsEvent) => boolean) => {
    for (let attempt = 0; attempt < 200; attempt++) {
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
  const chat = (content: string) => send({ type: 'chat:send', groupId: group.id, content, mentions: ['@lead'], attachments: [] });
  const reply = () => wait(event => event.type === 'message:upsert' && event.message.isStreaming === false);
  send({ type: 'model:test', config: model });
  await wait(event => event.type === 'model:test_result' && event.ok);
  chat('terminal approval');
  const pending = await terminal('waiting_approval');
  assert.equal(events.some(event => event.type === 'terminal:output'), false);
  send({ type: 'terminal:decide', groupId: group.id, execId: pending.id, decision: 'approve' });
  await wait(event => event.type === 'terminal:output' && event.execId === pending.id && event.stream === 'stdout' && event.chunk.includes('123'));
  await wait(event => event.type === 'terminal:output' && event.execId === pending.id && event.stream === 'stderr' && event.chunk.includes('456'));
  assert.equal((await terminal('success')).exitCode, 0);
  await wait(event => event.type === 'message:chunk' && event.delta === 'Agent reply');
  await reply();
  chat('terminal rejection');
  const rejected = await terminal('waiting_approval');
  send({ type: 'terminal:decide', groupId: group.id, execId: rejected.id, decision: 'reject' });
  assert.equal((await terminal('rejected')).stdout, '');
  await reply();
  send({ type: 'group:set_mode', groupId: group.id, mode: 'auto' });
  chat('terminal long');
  const running = await wait(event => event.type === 'message:upsert' && event.message.terminalExecution?.status === 'running' &&
    event.message.terminalExecution.command.includes('setInterval'));
  assert.equal(running.type, 'message:upsert');
  const runningId = running.message.terminalExecution!.id;
  await wait(event => event.type === 'terminal:output' &&
    event.execId === runningId && event.stream === 'stdout' && event.chunk.includes('123'));
  send({ type: 'chat:stop', groupId: group.id });
  await terminal('error', runningId);
  await reply();
  engine.db.messages.save({
    id: 'plan-card', groupId: group.id, senderType: 'agent', agentId: 'lead', content: '',
    mentions: [], attachments: [], createdAt: new Date().toISOString(),
    planProposal: { id: 'plan-id', title: 'Verify', status: 'pending', steps: [] },
  });
  send({ type: 'plan:decide', groupId: group.id, planId: 'plan-id', decision: 'approve' });
  await wait(event => event.type === 'message:upsert' && event.message.planProposal?.status === 'approved');
  assert.equal(engine.db.groups.get(group.id)?.planApproved, true);
  events.splice(0);
  send({ type: 'context:compact', groupId: group.id, agentId: 'lead' });
  await wait(event => event.type === 'telemetry:context' && event.items.some(item => item.agentId === 'lead'));
  const usage = await (await fetch(`http://${base}/api/usage?groupId=${group.id}`)).json();
  assert.equal(usage.length, 5);
  assert.ok(usage.every((item: { promptTokens: number }) => item.promptTokens === 30));
});
