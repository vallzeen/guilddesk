import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFsSandbox } from '../tools/fsSandbox.ts';
import { argumentsObject, CANONICAL_ROLES, functionsFor, parseTool, toolAllowed } from './toolPolicy.ts';
import { TerminalRunner, terminalEnvironmentContext, terminalFailureHint } from '../tools/terminalRunner.ts';
import { GuildEngine } from './guildEngine.ts';
import { call, fixtures, reply } from './testFixtures.ts';
import { openDatabase } from '../db/index.ts';
import { ContextManager } from '../tools/contextManager.ts';
import { createWorkspaceToolPort } from './ports.ts';

test('patch_file matches LF against CRLF, preserves endings, rejects missing and ambiguous targets', async t => {
  const directoryPath = mkdtempSync(path.join(tmpdir(), 'guilddesk-patch-'));
  t.after(() => rmSync(directoryPath, { recursive: true, force: true }));
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const tools = createWorkspaceToolPort({ db, terminal: new TerminalRunner(() => {}), contextManager: new ContextManager(db, () => {}) });
  const target = path.join(directoryPath, 'app.txt');
  const context = { cwd: directoryPath, groupId: 'g', signal: new AbortController().signal, onOutput() {} };
  writeFileSync(target, 'one\r\ntwo\r\nthree\r\n');
  await tools.execute({ name: 'patch_file', path: target, search: 'one\ntwo', replace: 'first\nsecond' }, context);
  assert.equal(readFileSync(target, 'utf8'), 'first\r\nsecond\r\nthree\r\n');
  await assert.rejects(tools.execute({ name: 'patch_file', path: target, search: 'missing', replace: '' }, context),
    (error: any) => error.errorCode === 'target_not_found' && /baris file: 4.*read_file/.test(error.message));
  writeFileSync(target, 'same\nsame\n');
  await assert.rejects(tools.execute({ name: 'patch_file', path: target, search: 'same', replace: '' }, context),
    (error: any) => error.errorCode === 'ambiguous_match' && /2 lokasi/.test(error.message));
  assert.equal(readFileSync(target, 'utf8'), 'same\nsame\n');
  await assert.rejects(tools.execute({ name: 'patch_file', path: `${target}.missing`, search: 'x', replace: '' }, context),
    (error: any) => error.errorCode === 'file_not_found' && /ENOENT/.test(error.message));
  assert.throws(() => parseTool('patch_file', { path: 'app.txt', search: '', replace: '' }, directoryPath),
    (error: any) => error.errorCode === 'invalid_arguments' && /search/.test(error.message));
  for (const raw of ['{broken', 'null', '[]']) {
    assert.throws(() => argumentsObject(raw), (error: any) => error.errorCode === 'invalid_arguments');
  }
  await assert.rejects(tools.execute({ name: 'patch_file', path: target, search: 'same\nsame', replace: 'x'.repeat(1024 * 1024 + 1) }, context),
    (error: any) => error.errorCode === 'fs_write_error' && /IO_ERROR.*read_file/.test(error.message));
  assert.equal(readFileSync(target, 'utf8'), 'same\nsame\n');
});

test('search_text reaches the real workspace adapter in planning without approval and in execution', async t => {
  const directoryPath = mkdtempSync(path.join(tmpdir(), 'guilddesk-search-adapter-'));
  t.after(() => rmSync(directoryPath, { recursive: true, force: true }));
  writeFileSync(path.join(directoryPath, 'app.css'), 'body {}\n@media (prefers-reduced-motion: reduce) {}\n');
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const f = fixtures();
  const terminal = new TerminalRunner(() => {});
  const tools = createWorkspaceToolPort({ db, terminal, contextManager: new ContextManager(db, () => {}) });
  const seenPhases: string[] = [];
  const engine = new GuildEngine({
    repository: f.repository, tools,
    model: {
      async complete(req) {
        const toolResult = req.messages.find(message => message.role === 'tool');
        if (!toolResult) return reply('', [call('search_text', { query: 'prefers-reduced-motion', paths: ['.'] })]);
        assert.deepEqual(JSON.parse(JSON.parse(toolResult.content).content), {
          matches: [{ path: 'app.css', line: 2, text: '@media (prefers-reduced-motion: reduce) {}' }], truncated: false,
        });
        seenPhases.push(req.messages[0]!.content.includes('PHASE=planning') ? 'planning' : 'execution');
        return reply('Pencarian selesai.\nNEXT: USER');
      },
    }, emit() {},
  });
  for (const [planApproved, role] of [[false, 'research'], [true, 'coder']] as const) {
    await f.repository.saveGroup({ ...f.group, directoryPath, planApproved });
    await engine.handle({ type: 'chat:send', groupId: 'g', content: `@${role} cari pengaturan motion`, mentions: [`@${role}`], attachments: [] });
  }
  assert.deepEqual(seenPhases, ['planning', 'execution']);
});

test('terminal context identifies the actual default shell and Windows recovery hints stay platform-specific', () => {
  assert.match(terminalEnvironmentContext('win32'), /Windows \(cmd.exe\).*DILARANG.*grep.*search_text/);
  assert.match(terminalEnvironmentContext('linux'), /Linux \(\/bin\/sh\)/);
  assert.match(terminalEnvironmentContext('darwin'), /macOS \(\/bin\/sh\)/);
  const error = "'grep' is not recognized as an internal or external command,\r\noperable program or batch file.";
  assert.equal(terminalFailureHint(error, 'win32'), 'Command POSIX tidak tersedia di Windows cmd.exe. Gunakan search_text/read_file/list_files atau findstr/node -e.');
  assert.equal(terminalFailureHint(error, 'linux'), undefined);
  assert.equal(terminalFailureHint('Build failed', 'win32'), undefined);
});

test('Windows run_terminal sends recovery hint to the model for both nonzero exit and thrown errors', { skip: process.platform !== 'win32' }, async () => {
  for (const throws of [false, true]) {
    const f = fixtures();
    await f.repository.saveGroup({ ...f.group, planApproved: true });
    let seenResult: Record<string, unknown> | undefined;
    const engine = new GuildEngine({
      repository: f.repository,
      tools: {
        async execute() {
          const stderr = "'grep' is not recognized as an internal or external command";
          if (throws) throw new Error(stderr);
          return { kind: 'terminal', stdout: '', stderr, exitCode: 1 };
        },
      },
      model: {
        async complete(req) {
          assert.ok(req.messages[0]?.content.includes(terminalEnvironmentContext()));
          assert.ok(req.functions.find(fn => fn.name === 'run_terminal')?.description.includes(terminalEnvironmentContext()));
          const result = req.messages.find(message => message.role === 'tool');
          if (!result) return reply('', [call('run_terminal', { command: 'grep needle README.md' })]);
          seenResult = JSON.parse(result.content);
          return reply('Gunakan search_text.\nNEXT: USER');
        },
      },
      emit() {},
    });
    await engine.handle({ type: 'chat:send', groupId: 'g', content: '@coder cari needle', mentions: ['@coder'], attachments: [] });
    assert.equal(seenResult?.hint, terminalFailureHint('is not recognized as an internal or external command'));
    assert.equal((await f.repository.listMessages('g')).find(message => message.terminalExecution)?.terminalExecution?.status, 'error');
  }
});

test('search_text finds literal text across files with line numbers and optional case sensitivity', t => {
  const directoryPath = mkdtempSync(path.join(tmpdir(), 'guilddesk-search-'));
  t.after(() => rmSync(directoryPath, { recursive: true, force: true }));
  mkdirSync(path.join(directoryPath, 'src'));
  writeFileSync(path.join(directoryPath, 'a.txt'), 'first\r\nNeedle [x]\r\nneedle\n');
  writeFileSync(path.join(directoryPath, 'src', 'b.ts'), 'NEEDLE\nno match\n');
  const sandbox = createFsSandbox({ directoryPath });
  assert.deepEqual(sandbox.search_text({ query: 'needle', paths: ['a.txt', 'src'] }), {
    matches: [
      { path: 'a.txt', line: 2, text: 'Needle [x]' },
      { path: 'a.txt', line: 3, text: 'needle' },
      { path: 'src/b.ts', line: 1, text: 'NEEDLE' },
    ], truncated: false,
  });
  assert.deepEqual(sandbox.search_text({ query: 'needle', caseSensitive: true }).matches,
    [{ path: 'a.txt', line: 3, text: 'needle' }]);
  assert.deepEqual(sandbox.search_text({ query: '[x]' }).matches,
    [{ path: 'a.txt', line: 2, text: 'Needle [x]' }]);
  assert.deepEqual(sandbox.search_text({ query: 'needle', paths: ['src', 'src/b.ts', 'src'] }), {
    matches: [{ path: 'src/b.ts', line: 1, text: 'NEEDLE' }], truncated: false,
  });
});

test('search_text skips excluded directories and binary files, deduplicates paths and bounds output', t => {
  const directoryPath = mkdtempSync(path.join(tmpdir(), 'guilddesk-search-limit-'));
  t.after(() => rmSync(directoryPath, { recursive: true, force: true }));
  for (const name of ['node_modules', '.git', 'dist']) {
    mkdirSync(path.join(directoryPath, name));
    writeFileSync(path.join(directoryPath, name, 'ignored.txt'), 'needle');
  }
  writeFileSync(path.join(directoryPath, 'binary.dat'), Buffer.from('needle\0'));
  writeFileSync(path.join(directoryPath, 'invalid.dat'), Buffer.from([0xff, 0xfe]));
  writeFileSync(path.join(directoryPath, 'large.txt'), 'needle\n'.repeat(200));
  const result = createFsSandbox({ directoryPath }).search_text({ query: 'needle', paths: ['.', 'large.txt'] });
  assert.equal(result.matches.length, 100);
  assert.equal(result.truncated, true);
  assert.ok(result.matches.every(match => match.path === 'large.txt'));
});

test('search_text rejects traversal and linked paths outside workspace, including Windows aliases', t => {
  const parent = mkdtempSync(path.join(tmpdir(), 'guilddesk-search-scope-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const directoryPath = path.join(parent, 'workspace');
  const outside = path.join(parent, 'outside');
  mkdirSync(directoryPath);
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'secret.txt'), 'needle');
  symlinkSync(outside, path.join(directoryPath, 'linked'), 'junction');
  const sandbox = createFsSandbox({ directoryPath });
  for (const target of ['../outside', path.join(outside, 'secret.txt'), 'linked']) {
    assert.throws(() => sandbox.search_text({ query: 'needle', paths: [target] }));
  }
  if (process.platform === 'win32') {
    for (const target of ['..\\outside', 'C:secret.txt', 'file.txt:stream', 'NUL']) {
      assert.throws(() => sandbox.search_text({ query: 'needle', paths: [target] }));
    }
  }
  assert.deepEqual(sandbox.search_text({ query: 'needle' }).matches, []);
  assert.throws(() => sandbox.search_text({ query: '' }));
});

test('search_text is read-only for all roles in planning and execution and validates arguments', () => {
  for (const role of CANONICAL_ROLES) {
    for (const phase of ['planning', 'execution'] as const) {
      assert.equal(toolAllowed('search_text', role, phase), true);
      assert.ok(functionsFor(role, phase).some(fn => fn.name === 'search_text'));
    }
  }
  const cwd = 'C:\\work\\guild';
  assert.deepEqual(parseTool('search_text', { query: 'needle' }, cwd), { name: 'search_text', query: 'needle' });
  assert.deepEqual(parseTool('search_text', { query: 'needle', paths: ['.', 'src'], caseSensitive: true }, cwd), {
    name: 'search_text', query: 'needle', paths: [cwd, `${cwd}\\src`], caseSensitive: true,
  });
  for (const args of [{ query: '' }, { query: 'x', paths: ['../secret'] }, { query: 'x', paths: 'src' }, { query: 'x', caseSensitive: 'false' }]) {
    assert.throws(() => parseTool('search_text', args, cwd));
  }
});
