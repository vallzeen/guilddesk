import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenAiStreamer, completionUrl } from './openAiStream.ts';
import type { ModelRequest } from './ports.ts';
import { functionsFor } from './toolPolicy.ts';

for (const apiProtocol of ['openai-chat', 'openai-responses'] as const) {
  test(`${apiProtocol} preserves search_text schema and round-trips optional search arguments`, async () => {
    const fn = functionsFor('research', 'planning').find(item => item.name === 'search_text');
    assert.ok(fn);
    for (const args of [{ query: 'prefers-reduced-motion' }, { query: '[security]', paths: ['src'], caseSensitive: true }]) {
      let body: Record<string, unknown> = {};
      const argumentsJson = JSON.stringify(args);
      const client = new OpenAiStreamer(async (_url, init) => {
        body = JSON.parse(String(init?.body));
        const stream = apiProtocol === 'openai-chat'
          ? event(chunk({ tool_calls: [{ index: 0, id: 'search-call', type: 'function', function: { name: 'search_text', arguments: argumentsJson } }] }, 'tool_calls')) + 'data: [DONE]\n\n'
          : event({ type: 'response.output_item.done', item: { type: 'function_call', id: 'search-item', call_id: 'search-call', name: 'search_text', arguments: argumentsJson } })
            + event({ type: 'response.completed', response: {} });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      });
      const input = request();
      const result = await client.complete({ ...input, model: { ...input.model, apiProtocol }, functions: [fn] }, () => {});
      const wireTool = (body.tools as Record<string, unknown>[])[0]!;
      const metadata = apiProtocol === 'openai-chat' ? wireTool.function as Record<string, unknown> : wireTool;
      assert.equal(metadata.name, 'search_text');
      assert.equal(metadata.description, fn.description);
      assert.deepEqual(metadata.parameters, fn.parameters);
      assert.deepEqual((metadata.parameters as Record<string, unknown>).required, ['query']);
      if (apiProtocol === 'openai-responses') assert.equal(metadata.strict, false);
      assert.deepEqual(result.toolCalls, [{ id: 'search-call', name: 'search_text', arguments: argumentsJson }]);
    }
  });
}

export function request(): ModelRequest {
  return {
    model: { id: 'm', label: 'Test', baseUrl: 'https://example.invalid/v1', apiKey: 'PRIVATE', modelId: 'demo', supportedReasoning: ['off', 'low', 'medium', 'high'], contextWindow: 1000 },
    agent: { id: 'p', role: 'product', handle: 'product', displayName: 'Product', accentColor: '', systemPrompt: '', modelConfigId: 'm', reasoningLevel: 'high', enabled: true },
    messages: [{ role: 'user', content: 'hello' }], functions: [], signal: new AbortController().signal,
  };
}

const event = (value: unknown) => `data: ${JSON.stringify(value)}\r\n\r\n`;
const chunk = (delta: unknown, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] });

test('URL origin, /v1, endpoint lengkap tidak digandakan', () => {
  for (const base of ['https://host', 'https://host/v1/', 'https://host/v1/chat/completions']) {
    assert.equal(completionUrl(base), 'https://host/v1/chat/completions');
  }
});

test('SSE arbitrary UTF8/CRLF/multiline, fragmented tool calls dan final usage', async () => {
  let body: Record<string, unknown> = {};
  const stream = event(chunk({ content: 'Halo 🌏' }))
    + event(chunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'read_', arguments: '{"pa' } }] }))
    + event(chunk({ tool_calls: [{ index: 0, function: { name: 'file', arguments: 'th":"a"}' } }] }, 'tool_calls'))
    + 'data: {"choices":[],\r\ndata: "usage":{"prompt_tokens":12,"completion_tokens":4,"completion_tokens_details":{"reasoning_tokens":2}}}\r\n\r\n'
    + 'data: [DONE]\r\n\r\n';
  const bytes = new TextEncoder().encode(stream);
  const client = new OpenAiStreamer(async (_url, init) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer PRIVATE');
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } }));
  });
  let text = '';
  const reply = await client.complete(request(), (delta) => { text += delta; });
  assert.equal(text, 'Halo 🌏');
  assert.deepEqual(reply.toolCalls, [{ id: 'c1', name: 'read_file', arguments: '{"path":"a"}' }]);
  assert.deepEqual(reply.usage, { promptTokens: 12, completionTokens: 4, reasoningTokens: 2 });
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.stream, true);
});

test('abort cancels reader segera meskipun fetch stub mengabaikan signal', async () => {
  const controller = new AbortController();
  let cancelled = false;
  let opened!: () => void;
  const ready = new Promise<void>((resolve) => { opened = resolve; });
  const client = new OpenAiStreamer(async () => new Response(new ReadableStream({
    start() { opened(); }, cancel() { cancelled = true; },
  })));
  const pending = client.complete({ ...request(), signal: controller.signal }, () => {});
  const rejected = assert.rejects(pending, /abort|stop/i);
  await ready;
  controller.abort();
  await rejected;
  assert.equal(cancelled, true);
});

test('truncated, malformed, provider errors dan finish length/filter gagal tanpa bocor rahasia', async () => {
  const cases = [
    '',
    'data: {bad}\n\n',
    event({ error: { message: 'PRIVATE provider secret' } }),
    event(chunk({}, 'length')) + 'data: [DONE]\n\n',
    event(chunk({}, 'content_filter')) + 'data: [DONE]\n\n',
    event({ choices: [{ delta: { content: 42 }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n',
  ];
  for (const value of cases) {
    const client = new OpenAiStreamer(async () => new Response(value));
    await assert.rejects(client.complete(request(), () => {}), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /PRIVATE|provider secret/);
      return true;
    });
  }
});

test('reasoning off -> none, level lain exact, unsupported level tidak dikirim', async () => {
  const sent: unknown[] = [];
  const client = new OpenAiStreamer(async (_url, init) => {
    sent.push((JSON.parse(String(init?.body)) as Record<string, unknown>).reasoning_effort);
    return new Response(event(chunk({ content: 'ok' }, 'stop')) + 'data: [DONE]\n\n');
  });
  for (const level of ['off', 'low', 'medium', 'high'] as const) {
    const input = request();
    input.agent.reasoningLevel = level;
    await client.complete(input, () => {});
  }
  assert.deepEqual(sent, ['none', 'low', 'medium', 'high']);
  const input = request();
  input.model.supportedReasoning = ['off'];
  await assert.rejects(client.complete(input, () => {}), /unsupported/);
  assert.equal(sent.length, 4);
});

test('abort menolak segera ketika fetch dan cancel promise mengabaikan abort', async () => {
  const controller = new AbortController();
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const client = new OpenAiStreamer(async () => new Response(new ReadableStream({
    pull() { open(); }, cancel() { return new Promise<void>(() => {}); },
  }, { highWaterMark: 0 })));
  const input = { ...request(), signal: controller.signal };
  const pending = client.complete(input, () => {});
  const rejection = assert.rejects(pending, /abort|stop/i);
  await opened;
  controller.abort();
  // Deadline adalah assertion agar regresi tidak membuat seluruh suite menggantung.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([rejection, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('abort did not settle promptly')), 1000);
    })]);
  } finally { clearTimeout(timeout); }
});

test('abort saat menunggu response fetch yang belum resolve', async () => {
  const controller = new AbortController();
  let respond!: (response: Response) => void;
  const client = new OpenAiStreamer(async () => new Promise<Response>((resolve) => { respond = resolve; }));
  const pending = client.complete({ ...request(), signal: controller.signal }, () => {});
  const rejection = assert.rejects(pending, /abort|stop/i);
  controller.abort();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([rejection, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('fetch abort did not settle promptly')), 1000);
    })]);
  } finally {
    clearTimeout(timeout);
    respond(new Response(''));
    await rejection;
  }
});

for (const status of [200, 503]) {
  test(`abort saat cleanup body HTTP ${status} menunggu cancel yang belum settle`, async () => {
    const controller = new AbortController();
    let cancelled!: () => void;
    const cancelling = new Promise<void>((resolve) => { cancelled = resolve; });
    let finishCancel!: () => void;
    const cancellation = new Promise<void>((resolve) => { finishCancel = resolve; });
    const client = new OpenAiStreamer(async () => new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        if (status === 200) stream.enqueue(new TextEncoder().encode(event(chunk({ content: 'done' }, 'stop')) + 'data: [DONE]\n\n'));
      },
      cancel() { cancelled(); return cancellation; },
    }), { status }));
    const pending = client.complete({ ...request(), signal: controller.signal }, () => {});
    const rejected = assert.rejects(pending, /abort|stop/i);
    await cancelling;
    controller.abort();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([rejected, new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('cleanup abort did not settle promptly')), 1000);
      })]);
    } finally {
      clearTimeout(timeout);
      finishCancel();
      await rejected.catch(() => {});
    }
  });
}


test('openai-responses streams text deltas, function calls, usage, and reports errors', async () => {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};
  const sseBody = [
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Halo "}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"dunia"}\n\n',
    'event: response.output_item.added\ndata: {"type":"response.output_item.added","item":{"id":"item_1","type":"function_call","call_id":"call_1","name":"read_file","arguments":""}}\n\n',
    'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"item_1","delta":"{\\"path\\":"}\n\n',
    'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"item_1","delta":"\\"README.md\\"}"}\n\n',
    'event: response.output_item.done\ndata: {"type":"response.output_item.done","item":{"id":"item_1","type":"function_call","call_id":"call_1","name":"read_file","arguments":"{\\"path\\":\\"README.md\\"}"}}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":42,"output_tokens":18,"output_tokens_details":{"reasoning_tokens":6}}}}\n\n',
  ].join('');

  const client = new OpenAiStreamer(async (input, init) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sseBody));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });

  const deltas: string[] = [];
  const baseReq = request();
  const reply = await client.complete({
    ...baseReq,
    model: {
      ...baseReq.model,
      apiProtocol: 'openai-responses',
      providerAdapter: 'aisdk:@opencode/ai/providers/openai-compatible/responses',
    },
    agent: { ...baseReq.agent, reasoningLevel: 'medium' },
    messages: [
      { role: 'system', content: 'System instruction' },
      { role: 'user', content: 'Read README' },
    ],
    functions: [{ name: 'read_file', description: 'Read file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
  }, (delta) => deltas.push(delta));

  assert.match(capturedUrl, /\/v1\/responses$/);
  assert.equal(capturedBody.instructions, 'System instruction');
  assert.deepEqual(capturedBody.reasoning, { effort: 'medium' });
  assert.equal(deltas.join(''), 'Halo dunia');
  assert.equal(reply.content, 'Halo dunia');
  assert.deepEqual(reply.toolCalls, [{ id: 'call_1', name: 'read_file', arguments: '{"path":"README.md"}' }]);
  assert.deepEqual(reply.usage, { promptTokens: 42, completionTokens: 18, reasoningTokens: 6 });

  const failingClient = new OpenAiStreamer(async () => new Response(
    'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"message":"Quota exceeded"}}}\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  ));
  await assert.rejects(
    failingClient.complete({
      ...baseReq,
      model: { ...baseReq.model, apiProtocol: 'openai-responses' },
    }, () => {}),
    /Quota exceeded/,
  );
});


test('OpenAiStreamer self-heals from openai-chat 404 to openai-responses and notifies callback', async () => {
  const urls: string[] = [];
  let healed: { id: string; protocol: string; adapter: string } | undefined;
  const sseBody = [
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Healed OK"}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":5}}}\n\n',
  ].join('');

  const client = new OpenAiStreamer(
    async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/chat/completions')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseBody));
          controller.close();
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    },
    {
      onProtocolHealed(id, protocol, adapter) {
        healed = { id, protocol, adapter };
      },
    },
  );

  const baseReq = request();
  const reply = await client.complete({
    ...baseReq,
    model: { ...baseReq.model, id: 'm-heal', apiProtocol: 'openai-chat' },
  }, () => {});

  assert.equal(urls.length, 2);
  assert.match(urls[0], /\/v1\/chat\/completions$/);
  assert.match(urls[1], /\/v1\/responses$/);
  assert.equal(reply.content, 'Healed OK');
  assert.deepEqual(healed, {
    id: 'm-heal',
    protocol: 'openai-responses',
    adapter: 'aisdk:@opencode/ai/providers/openai-compatible/responses',
  });
});


test('tolerates HTTP 200 proxy EOF without [DONE] when content received, emits diagnostic errors, and retries reasoning_only once', async () => {
  const proxyEofClient = new OpenAiStreamer(async () => new Response(event(chunk({ content: 'Jawaban lengkap tanpa DONE' }))));
  const eofReply = await proxyEofClient.complete(request(), () => {});
  assert.equal(eofReply.content, 'Jawaban lengkap tanpa DONE');

  const reasoningLevels: unknown[] = [];
  let attempt = 0;
  const retryClient = new OpenAiStreamer(async (_url, init) => {
    attempt += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    reasoningLevels.push(body.reasoning_effort);
    if (attempt === 1) {
      return new Response(event(chunk({ reasoning_content: 'Deep internal thoughts...' }, 'length')) + 'data: [DONE]\n\n');
    }
    return new Response(event(chunk({ content: 'Hasil akhir setelah retry' }, 'stop')) + 'data: [DONE]\n\n');
  });
  const retried = await retryClient.complete(request(), () => {});
  assert.equal(attempt, 2);
  assert.equal(reasoningLevels[0], 'high');
  assert.equal(reasoningLevels[1], 'low');
  assert.equal(retried.content, 'Hasil akhir setelah retry');

  const alwaysReasoningOnly = new OpenAiStreamer(async () =>
    new Response(event(chunk({ reasoning_content: 'Thinking only' }, 'stop')) + 'data: [DONE]\n\n'),
  );
  await assert.rejects(
    alwaysReasoningOnly.complete(request(), () => {}),
    /reasoning_only; chunks=\d+, bytes=\d+, elapsedMs=\d+, reasoning=true/,
  );
});
