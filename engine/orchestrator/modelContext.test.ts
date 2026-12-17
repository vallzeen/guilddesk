import assert from 'node:assert/strict';
import test from 'node:test';
import { modelTokens, prepareModelContext } from './modelContext.ts';
import type { ModelMessage } from './ports.ts';

test('auto compact triggers at 80%, preserves system, latest user, decisions and current tool pairs', () => {
  const messages: ModelMessage[] = [
    { role: 'system', content: 'system instructions; active plan: implement approved plan' },
    { role: 'user', content: 'old request' },
    { role: 'assistant', content: `Keputusan: gunakan SQLite.\n${'old detail '.repeat(1000)}` },
    { role: 'user', content: 'latest user request' },
    { role: 'assistant', content: '', toolCalls: [{ id: 't', name: 'read_file', arguments: '{}' }] },
    { role: 'tool', toolCallId: 't', content: 'current tool output' },
  ];
  const prepared = prepareModelContext(messages, [], 10000);
  assert.equal(prepared.compacted, true);
  assert.deepEqual(prepared.messages[0], messages[0]);
  assert.deepEqual(prepared.messages.slice(-3), messages.slice(-3));
  assert.ok(prepared.messages.some(m => m.content.includes('Keputusan: gunakan SQLite')));
  assert.ok(prepared.tokens < 8000);
  assert.equal(prepareModelContext([{ role: 'system', content: 'x' }, { role: 'user', content: 'hi' }], [], 10000, 7999).compacted, false);
  assert.equal(prepareModelContext(messages.slice(0, 1).concat(messages.slice(-3)), [], 10000, 8000).compacted, true);
});

test('compact preserves the actual latest user when peer messages use the user role', () => {
  const messages: ModelMessage[] = [
    { role: 'system', content: 'instructions' },
    { role: 'assistant', content: 'old detail '.repeat(2000) },
    { role: 'user', content: 'original user request', isUserInput: true },
    { role: 'assistant', content: 'current work' },
    { role: 'user', content: 'peer handoff', isUserInput: false },
  ];
  const prepared = prepareModelContext(messages, [], 10000);
  assert.deepEqual(prepared.messages.slice(-3), messages.slice(-3));
});

test('compact budgets UTF-8 tool output plus schemas without orphaning current calls', () => {
  const messages: ModelMessage[] = [
    { role: 'system', content: 'instructions' },
    { role: 'assistant', content: 'Keputusan: simpan SQLite.\n' + 'old '.repeat(2000) },
    { role: 'user', content: 'latest request' },
    { role: 'assistant', content: '', toolCalls: [{ id: 't', name: 'read_file', arguments: '{}' }] },
    { role: 'tool', toolCallId: 't', content: '漢'.repeat(20000) },
  ];
  const functions = [{ name: 'read_file', description: 'file reader', parameters: { type: 'object' } }];
  const prepared = prepareModelContext(messages, functions, 10000);
  assert.ok(prepared.tokens < 8000);
  assert.equal(prepared.tokens, modelTokens(prepared.messages, functions));
  assert.ok(prepared.messages.some(m => m.content.includes('Keputusan: simpan SQLite.')));
  assert.equal(prepared.messages.at(-1)!.toolCallId, 't');
  assert.equal(prepared.messages.at(-2)!.toolCalls![0]!.id, 't');
  assert.match(prepared.messages.at(-1)!.content, /Output dipadatkan/);
  assert.equal(messages.at(-1)!.content, '漢'.repeat(20000));
});
