import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchEngineWithRetry } from './engineConnection.ts';

test('startup GET recovers after connection failures while the engine boots', async t => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++attempts < 7) throw new TypeError('Connection refused');
    return Response.json({ ok: true });
  });
  assert.deepEqual(await (await fetchEngineWithRetry('http://localhost/health')).json(), { ok: true });
  assert.equal(attempts, 7);
});

test('mutations and HTTP validation errors are never replayed', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Connection refused'); });
  await assert.rejects(fetchEngineWithRetry('http://localhost/api/groups', { method: 'POST' }));
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => new Response('bad request', { status: 400 }));
  assert.equal((await fetchEngineWithRetry('http://localhost/api/groups')).status, 400);
  assert.equal(fetch.mock.callCount(), 2);
});

test('unavailable engine exhausts bounded retries and reports failure', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Connection refused'); });
  await assert.rejects(fetchEngineWithRetry('http://localhost/health'), /Connection refused/);
  assert.ok(fetch.mock.callCount() >= 20);
});

test('successful GET allows a slower response body to finish', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, init) => new Response(new ReadableStream({
    start(controller) {
      const timer = setTimeout(() => {
        controller.enqueue(new TextEncoder().encode('{"ok":true}'));
        controller.close();
      }, 1_300);
      init.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        controller.error(init.signal.reason);
      }, { once: true });
    },
  })));
  assert.deepEqual(await (await fetchEngineWithRetry('http://localhost/health')).json(), { ok: true });
});

test('GET retries a response whose body connection breaks', async t => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++attempts === 1) return new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('Connection reset')); },
    }));
    return Response.json({ ok: true });
  });
  assert.deepEqual(await (await fetchEngineWithRetry('http://localhost/health')).json(), { ok: true });
  assert.equal(attempts, 2);
});
