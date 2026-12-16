import test from 'node:test';
import assert from 'node:assert/strict';
import { TurnManager } from './turnManager.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test('FIFO per grup, grup independen berjalan bersamaan, throw melepas giliran', async () => {
  const manager = new TurnManager();
  const gate = deferred();
  const started = deferred();
  const order: string[] = [];
  const a = manager.run('a', async () => { order.push('a1'); started.resolve(); await gate.promise; });
  await started.promise;
  const b = manager.run('a', async () => { order.push('a2'); throw new Error('expected'); });
  const bRejected = assert.rejects(b, /expected/);
  const c = manager.run('a', async () => { order.push('a3'); });
  await manager.run('b', async () => { order.push('b'); });
  assert.deepEqual(order, ['a1', 'b']);
  gate.resolve();
  await Promise.all([a, bRejected, c]);
  assert.deepEqual(order, ['a1', 'b', 'a2', 'a3']);
  assert.equal(manager.isBusy('a'), false);
});

test('stop abort langsung, menolak antrean, menahan lock sampai tool resistan selesai', async () => {
  const manager = new TurnManager();
  const gate = deferred();
  const started = deferred();
  let signal!: AbortSignal;
  const old = manager.run('a', async (context) => {
    signal = context.signal;
    started.resolve();
    await gate.promise;
  });
  const oldRejected = assert.rejects(old, /stop|abort/i);
  await started.promise;
  const queued = manager.run('a', async () => { assert.fail('antrean lama berjalan'); });
  const queuedRejected = assert.rejects(queued, /stop|abort/i);
  manager.stop('a');
  assert.equal(signal.aborted, true);
  assert.equal(manager.isBusy('a'), true);
  let nextStarted = false;
  const next = manager.run('a', async () => { nextStarted = true; });
  await Promise.resolve();
  assert.equal(nextStarted, false);
  gate.resolve();
  await Promise.all([oldRejected, queuedRejected, next]);
  assert.equal(nextStarted, true);
  assert.equal(manager.isBusy('a'), false);
});
