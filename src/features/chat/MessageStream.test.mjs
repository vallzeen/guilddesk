import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageStream } from './MessageStream.tsx';

function renderTerminal(overrides = {}) {
  return renderToStaticMarkup(createElement(MessageStream, {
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

test('terminal waits only while running with neither stdout nor stderr', () => {
  assert.match(renderTerminal(), /Menunggu output terminal\.\.\./);
  for (const status of ['success', 'error', 'rejected', 'waiting_approval']) {
    assert.doesNotMatch(renderTerminal({ status }), /Menunggu output terminal/);
  }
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
