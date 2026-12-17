import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageStream } from './MessageStream.tsx';
import { ToolLogPanel } from './ToolLogPanel.tsx';

function renderTerminal(overrides = {}) {
  return renderToStaticMarkup(createElement(ToolLogPanel, {
    agentProfiles: {}, activities: [], width: 310, onHide() {},
    messages: [{
      id: 'terminal', groupId: 'g', senderType: 'agent', agentId: 'coder', content: '',
      mentions: [], attachments: [], createdAt: '2026-12-18T00:00:00Z',
      terminalExecution: {
        id: 'exec', command: 'example-command', cwd: 'C:\\work\\guild',
        stdout: '', stderr: '', status: 'running', ...overrides,
      },
    }],
    onPlanDecision() {}, onTerminalDecision() {},
}));
}

test('chat moves persisted tool, terminal and diff messages to sidebar and keeps pending approval', () => {
  const base = { groupId: 'g', mentions: [], attachments: [], createdAt: '2026-12-18T00:00:00Z' };
  const messages = [
    { ...base, id: 'old', senderType: 'system', content: 'Tool read_file: {"preview":"legacy-output"}' },
    { ...base, id: 'new', senderType: 'system', content: '', toolLog: { tool: 'auto_compact', status: 'info', detail: 'compact-notice' } },
    { ...base, id: 'terminal', senderType: 'agent', agentId: 'coder', content: 'Terminal: run-done', terminalExecution: { id: 'e', command: 'run-done', cwd: 'C:\\work', stdout: 'terminal-output', stderr: '', status: 'success' } },
    { ...base, id: 'diff', senderType: 'agent', content: 'patch_file: app.txt', fileDiffs: [{ filePath: 'app.txt', action: 'modified', additions: 1, deletions: 0 }] },
    { ...base, id: 'text', senderType: 'agent', agentId: 'coder', content: 'Hasil pekerjaan', tokenUsage: { system: 300, context: 500, buffer: 600, output: 500, total: 1900, contextWindow: 10000, estimated: true } },
    { ...base, id: 'approval', senderType: 'agent', agentId: 'coder', content: 'Terminal: ask-run', terminalExecution: { id: 'pending', command: 'ask-run', cwd: 'C:\\work', stdout: '', stderr: '', status: 'waiting_approval' } },
  ];
  const chat = renderToStaticMarkup(createElement(MessageStream, { messages, onPlanDecision() {}, onTerminalDecision() {} }));
  assert.doesNotMatch(chat, /legacy-output|compact-notice|terminal-output|patch_file: app.txt|run-done/);
  assert.match(chat, /Hasil pekerjaan/);
  assert.match(chat, /~1.9k token/);
  assert.match(chat, /Sys: 300/);
  assert.match(chat, /--agent-accent/);
  assert.match(chat, /ask-run/);
  assert.match(chat, /Approve/);
  const panel = renderToStaticMarkup(createElement(ToolLogPanel, { messages, agentProfiles: {}, activities: [], width: 310, onHide() {}, onTerminalDecision() {} }));
  assert.match(panel, /legacy-output/);
  assert.match(panel, /compact-notice/);
  assert.match(panel, /terminal-output/);
  assert.match(panel, /app.txt/);
  assert.doesNotMatch(panel, /Context Window|Token Usage|Peringatan/);
});

test('terminal waits only while running with neither stdout nor stderr', () => {
  assert.match(renderTerminal(), /Menunggu output terminal\.\.\./);
  for (const status of ['success', 'error', 'rejected', 'waiting_approval']) {
    assert.doesNotMatch(renderTerminal({ status }), /Menunggu output terminal/);
  }
});

test('user text resembling a legacy tool log stays in chat and out of the sidebar', () => {
  const messages = [{ id: 'user-tool-text', groupId: 'g', senderType: 'user', content: 'Tool read_file: {"preview":"pertanyaan-pengguna"}', mentions: [], attachments: [], createdAt: '2026-12-18T00:00:00Z' }];
  const chat = renderToStaticMarkup(createElement(MessageStream, { messages, onPlanDecision() {}, onTerminalDecision() {} }));
  const panel = renderToStaticMarkup(createElement(ToolLogPanel, { messages, agentProfiles: {}, activities: [], width: 310, onHide() {}, onTerminalDecision() {} }));
  assert.match(chat, /pertanyaan-pengguna/);
  assert.doesNotMatch(panel, /pertanyaan-pengguna/);
});

test('terminal displays stderr without waiting text and preserves both output streams', () => {
  for (const status of ['running', 'error', 'success']) {
    const html = renderTerminal({ status, stderr: 'command failed' });
    assert.match(html, /command failed/);
    assert.doesNotMatch(html, /Menunggu output terminal|\(tidak ada output\)/);
  }
  const html = renderTerminal({ status: 'error', stdout: 'partial output', stderr: 'command failed' });
  assert.match(html, /partial output/);
  assert.match(html, /command failed/);
});

test('finished empty terminal shows no-output label and Windows uses the correct prompt', () => {
  for (const status of ['success', 'error', 'rejected']) {
    assert.match(renderTerminal({ status }), /\(tidak ada output\)/);
  }
  assert.match(renderTerminal(), /&gt; example-command/);
  assert.match(renderTerminal({ cwd: '/work/guild' }), /\$ example-command/);
});
