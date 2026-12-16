import test from 'node:test';
import assert from 'node:assert/strict';
import { scopedPath, groupDirectory } from './toolPolicy.ts';

test('sandbox lexical Windows menolak traversal, drive lain, drive-relative, UNC, ADS dan devices', () => {
  const root = 'C:\\work\\guild';
  assert.equal(scopedPath(root, 'src/main.ts'), 'C:\\work\\guild\\src\\main.ts');
  assert.equal(scopedPath(root, 'c:\\WORK\\guild\\ok.ts').toLowerCase(), 'c:\\work\\guild\\ok.ts');
  for (const input of ['../secret', 'src/../../secret', 'D:\\outside.txt', 'C:outside', 'C:\\work\\guild-other\\bad', '\\\\server\\share\\bad', '\\\\?\\C:\\work\\guild\\bad', 'ok.txt:stream', 'NUL.txt', 'src/.. /secret', 'src/foo.', 'C:\\work\\guild']) {
    assert.throws(() => scopedPath(root, input), { name: 'OrchestratorError' }, input);
  }
});

test('sandbox lexical POSIX menolak escape dan path Windows', () => {
  assert.equal(scopedPath('/workspace/guild', 'src/a.ts'), '/workspace/guild/src/a.ts');
  for (const input of ['../bad', '/etc/passwd', 'C:\\windows\\bad', '..\\bad', '/workspace/guild-other/a']) assert.throws(() => scopedPath('/workspace/guild', input));
});

test('cwd grup harus absolute dan bukan Windows device namespace', () => {
  assert.equal(groupDirectory('C:/work/guild'), 'C:\\work\\guild');
  assert.equal(groupDirectory('/work/guild'), '/work/guild');
  for (const input of ['relative', 'C:relative', '\\\\?\\C:\\work', 'bad\0path']) assert.throws(() => groupDirectory(input));
});
