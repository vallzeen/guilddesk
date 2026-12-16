import type { ModelPort, ModelReply, ModelRequest, ModelToolCall } from './ports.ts';
import { isRecord } from './ports.ts';
import { abortError, checkAbort } from './turnManager.ts';

export class ProviderStreamError extends Error {
  constructor(message = 'Model stream invalid or incomplete') {
    super(message);
    this.name = 'ProviderStreamError';
  }
}

export function completionUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ProviderStreamError('Model endpoint invalid');
  }
  let path = url.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/chat/completions')) path += path.endsWith('/v1') ? '/chat/completions' : '/v1/chat/completions';
  url.pathname = path;
  return url.toString();
}

function count(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new ProviderStreamError();
  return value;
}

function responseOrAbort(pending: Promise<Response>, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => { settled = true; reject(abortError()); };
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then((response) => {
      signal.removeEventListener('abort', onAbort);
      if (settled || signal.aborted) {
        void response.body?.cancel().catch(() => {});
        reject(abortError());
      } else {
        settled = true;
        resolve(response);
      }
    }, (error: unknown) => {
      signal.removeEventListener('abort', onAbort);
      if (!settled) { settled = true; reject(error); }
    });
    if (signal.aborted) onAbort();
  });
}

/** Cleanup stream read-only boleh ditinggalkan saat abort; berbeda dari tool mutation. */
function cancellationOrAbort(pending: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    const settled = () => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) reject(abortError());
      else resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(settled, settled);
    if (signal.aborted) {
      signal.removeEventListener('abort', onAbort);
      onAbort();
    }
  });
}

/** Tidak memakai SDK. reasoningLevel off dipetakan ke provider-compatible none. */
export class OpenAiStreamer implements ModelPort {
  private fetcher: typeof fetch;

  constructor(fetcher: typeof fetch = fetch) {
    this.fetcher = fetcher;
  }

  async complete(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply> {
    const { signal } = request;
    checkAbort(signal);
    if (!request.model.supportedReasoning.includes(request.agent.reasoningLevel)) throw new ProviderStreamError('Model reasoning level unsupported');
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => { void reader?.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const response = await responseOrAbort(this.fetcher(completionUrl(request.model.baseUrl), {
        method: 'POST', signal,
        headers: { Authorization: `Bearer ${request.model.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: request.model.modelId, stream: true, stream_options: { include_usage: true },
          reasoning_effort: request.agent.reasoningLevel === 'off' ? 'none' : request.agent.reasoningLevel,
          messages: request.messages.map((message) => ({
            role: message.role, content: message.content,
            ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
            ...(message.toolCalls?.length ? { tool_calls: message.toolCalls.map((call) => ({
              id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments },
            })) } : {}),
          })),
          ...(request.functions.length ? { tools: request.functions.map((fn) => ({ type: 'function', function: fn })) } : {}),
        }),
      }), signal);
      if (!response.ok || !response.body) {
        if (response.body) await cancellationOrAbort(response.body.cancel(), signal);
        throw new ProviderStreamError('Model request failed');
      }
      reader = response.body.getReader();
      if (signal.aborted) { cancel(); throw abortError(); }
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const reply: ModelReply = { content: '', toolCalls: [] };
      const calls = new Map<number, ModelToolCall>();
      let buffer = '';
      let data: string[] = [];
      let done = false;
      let finished = false;
      let finishReason = '';
      let totalBytes = 0;
      const dispatch = () => {
        if (!data.length) return;
        const payload = data.join('\n');
        data = [];
        if (done) throw new ProviderStreamError();
        if (payload === '[DONE]') { done = true; return; }
        const value: unknown = JSON.parse(payload);
        if (!isRecord(value) || value.error !== undefined || !Array.isArray(value.choices)) throw new ProviderStreamError();
        if (value.usage !== undefined && value.usage !== null) {
          if (!isRecord(value.usage)) throw new ProviderStreamError();
          const details = value.usage.completion_tokens_details;
          if (details !== undefined && details !== null && !isRecord(details)) throw new ProviderStreamError();
          reply.usage = {
            promptTokens: count(value.usage.prompt_tokens), completionTokens: count(value.usage.completion_tokens),
            reasoningTokens: count(isRecord(details) ? details.reasoning_tokens : undefined),
          };
        }
        if (value.choices.length > 1) throw new ProviderStreamError();
        for (const choice of value.choices) {
          if (!isRecord(choice) || !isRecord(choice.delta) || finished) throw new ProviderStreamError();
          const delta = choice.delta;
          if (delta.content !== undefined && delta.content !== null) {
            if (typeof delta.content !== 'string') throw new ProviderStreamError();
            reply.content += delta.content;
            onDelta(delta.content);
          }
          if (delta.tool_calls !== undefined) {
            if (!Array.isArray(delta.tool_calls)) throw new ProviderStreamError();
            for (const part of delta.tool_calls) {
              if (!isRecord(part) || typeof part.index !== 'number' || !Number.isInteger(part.index) || part.index < 0 || part.index > 63) throw new ProviderStreamError();
              let call = calls.get(part.index);
              if (!call) { call = { id: '', name: '', arguments: '' }; calls.set(part.index, call); }
              if (part.id !== undefined) {
                if (typeof part.id !== 'string') throw new ProviderStreamError();
                call.id += part.id;
              }
              if (part.function !== undefined) {
                if (!isRecord(part.function)) throw new ProviderStreamError();
                for (const key of ['name', 'arguments'] as const) {
                  const fragment = part.function[key];
                  if (fragment !== undefined) {
                    if (typeof fragment !== 'string') throw new ProviderStreamError();
                    call[key] += fragment;
                  }
                }
              }
            }
          }
          if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
            if (choice.finish_reason !== 'stop' && choice.finish_reason !== 'tool_calls') throw new ProviderStreamError('Model completion failed');
            finished = true;
            finishReason = choice.finish_reason;
          }
        }
      };
      while (!done) {
        const item = await reader.read();
        checkAbort(signal);
        if (item.done) {
          buffer += decoder.decode();
          // SSE tanpa delimiter penutup dianggap terpotong, bukan completion sukses.
          break;
        }
        totalBytes += item.value.byteLength;
        if (totalBytes > 8 * 1024 * 1024) throw new ProviderStreamError('Model stream exceeds limit');
        buffer += decoder.decode(item.value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n')) >= 0) {
          let line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line === '') dispatch();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          if (done) break;
        }
      }
      if (!done || !finished) throw new ProviderStreamError();
      reply.toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
      const ids = new Set<string>();
      for (const call of reply.toolCalls) {
        if (!call.id || !call.name || ids.has(call.id) || !isRecord(JSON.parse(call.arguments))) throw new ProviderStreamError();
        ids.add(call.id);
      }
      if ((finishReason === 'tool_calls') !== (reply.toolCalls.length > 0)) throw new ProviderStreamError();
      checkAbort(signal);
      return reply;
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (error instanceof ProviderStreamError) throw error;
      throw new ProviderStreamError();
    } finally {
      try {
        if (reader) await cancellationOrAbort(reader.cancel(), signal);
      } finally {
        signal.removeEventListener('abort', cancel);
        reader?.releaseLock();
      }
    }
  }
}
