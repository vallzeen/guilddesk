import type { ApiProtocolFormat, ModelProviderConfig } from '../../shared/protocol.ts';
import type { ModelPort, ModelReply, ModelRequest, ModelToolCall } from './ports.ts';
import { isRecord } from './ports.ts';
import { abortError, checkAbort } from './turnManager.ts';

export class ProviderStreamError extends Error {
  constructor(message = 'Model stream invalid or incomplete') {
    super(message);
    this.name = 'ProviderStreamError';
  }
}

function httpErrorMessage(status: number): string {
  if (status === 429) return 'HTTP 429 Rate Limit';
  if (status === 401 || status === 403) return `HTTP ${status} Unauthorized`;
  if (status === 404) return 'HTTP 404 Endpoint Not Found';
  if (status === 502 || status === 503 || status === 504) return `HTTP ${status} Upstream Unavailable`;
  return `HTTP ${status} Model request failed`;
}

class HttpStatusError extends ProviderStreamError {
  constructor(readonly status: number) {
    super(httpErrorMessage(status));
    this.name = 'HttpStatusError';
  }
}

const MISMATCH_STATUS_CODES = new Set([400, 404, 405, 422, 502]);

export function adapterForProtocol(protocol: ApiProtocolFormat): string {
  switch (protocol) {
    case 'openai-responses':
      return 'aisdk:@opencode/ai/providers/openai-compatible/responses';
    case 'anthropic':
      return 'aisdk:@ai-sdk/anthropic';
    case 'google':
      return 'aisdk:@ai-sdk/google';
    default:
      return 'aisdk:@opencode/ai/providers/openai-compatible/chat';
  }
}

function alternateOpenAiProtocol(protocol: ApiProtocolFormat): ApiProtocolFormat | undefined {
  if (protocol === 'openai-chat') return 'openai-responses';
  if (protocol === 'openai-responses') return 'openai-chat';
  return undefined;
}

export function resolveApiProtocol(
  model: Pick<ModelProviderConfig, 'apiProtocol' | 'providerAdapter'>,
): ApiProtocolFormat {
  if (model.apiProtocol) return model.apiProtocol;
  const adapter = (model.providerAdapter ?? '').toLowerCase();
  if (adapter.includes('/responses') || adapter.includes('responses')) return 'openai-responses';
  if (adapter.includes('anthropic')) return 'anthropic';
  if (adapter.includes('google') || adapter.includes('gemini')) return 'google';
  return 'openai-chat';
}

function validateBaseUrl(baseUrl: string): URL {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ProviderStreamError('Model endpoint invalid');
  }
  return url;
}

export function completionUrl(baseUrl: string): string {
  const url = validateBaseUrl(baseUrl);
  let path = url.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/chat/completions')) path += path.endsWith('/v1') ? '/chat/completions' : '/v1/chat/completions';
  url.pathname = path;
  return url.toString();
}

export function responsesUrl(baseUrl: string): string {
  const url = validateBaseUrl(baseUrl);
  let path = url.pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) path = path.slice(0, -'/chat/completions'.length);
  if (!path.endsWith('/responses')) path += path.endsWith('/v1') ? '/responses' : '/v1/responses';
  url.pathname = path;
  return url.toString();
}

export function anthropicUrl(baseUrl: string): string {
  const url = validateBaseUrl(baseUrl);
  let path = url.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/messages')) path += path.endsWith('/v1') ? '/messages' : '/v1/messages';
  url.pathname = path;
  return url.toString();
}

export function googleStreamUrl(baseUrl: string, modelId: string, apiKey: string): string {
  const url = validateBaseUrl(baseUrl);
  let path = url.pathname.replace(/\/+$/, '');
  const cleanModel = modelId.replace(/^models\//, '');
  if (!path.includes(':streamGenerateContent')) {
    if (!path.endsWith('/v1beta') && !path.endsWith('/v1')) path += '/v1beta';
    path += `/models/${encodeURIComponent(cleanModel)}:streamGenerateContent`;
  }
  url.pathname = path;
  url.searchParams.set('alt', 'sse');
  if (apiKey.trim()) url.searchParams.set('key', apiKey.trim());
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

async function readSseStream(
  response: Response,
  signal: AbortSignal,
  onEvent: (eventType: string | undefined, payload: string) => boolean | void,
): Promise<void> {
  if (!response.body) throw new ProviderStreamError('Model request failed');
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const cancel = () => { void reader?.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    reader = response.body.getReader();
    if (signal.aborted) { cancel(); throw abortError(); }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    let eventName: string | undefined;
    let data: string[] = [];
    let totalBytes = 0;
    let stopped = false;

    const flush = () => {
      if (!data.length) {
        eventName = undefined;
        return;
      }
      const payload = data.join('\n');
      const currentEvent = eventName;
      data = [];
      eventName = undefined;
      if (onEvent(currentEvent, payload) === true) stopped = true;
    };

    while (!stopped) {
      const item = await reader.read();
      checkAbort(signal);
      if (item.done) {
        buffer += decoder.decode();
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
        if (line === '') flush();
        else if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        if (stopped) break;
      }
    }
  } finally {
    try {
      if (reader) await cancellationOrAbort(reader.cancel(), signal);
    } finally {
      signal.removeEventListener('abort', cancel);
      reader?.releaseLock();
    }
  }
}

function extractUpstreamError(value: Record<string, unknown>): string | undefined {
  if (value.error !== undefined && value.error !== null) {
    if (typeof value.error === 'string' && value.error.trim()) return value.error;
    if (isRecord(value.error) && typeof value.error.message === 'string' && value.error.message.trim()) {
      return value.error.message;
    }
    return 'Upstream provider returned an error.';
  }
  const type = typeof value.type === 'string' ? value.type : '';
  if (type === 'response.failed' || type === 'error') {
    const respErr = isRecord(value.response) && isRecord(value.response.error) ? value.response.error : undefined;
    if (typeof respErr?.message === 'string' && respErr.message.trim()) return respErr.message;
    if (typeof value.message === 'string' && value.message.trim()) return value.message;
    return 'Upstream provider reported stream failure.';
  }
  return undefined;
}

async function verifyStreamingProbe(
  response: Response,
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (!response.body) {
    return { ok: false, error: 'Provider returned an empty response body.' };
  }

  if (contentType.includes('application/json')) {
    try {
      const text = await response.text();
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) {
        const err = extractUpstreamError(parsed);
        if (err) return { ok: false, error: err };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'Invalid JSON response from provider.' };
    }
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];
  let sawValidChunk = false;

  const inspectEvent = (): { done: boolean; ok?: boolean; error?: string } => {
    if (!dataLines.length) {
      eventName = '';
      return { done: false };
    }
    const payload = dataLines.join('\n').trim();
    const currentEvent = eventName;
    dataLines = [];
    eventName = '';
    if (!payload) return { done: false };
    if (payload === '[DONE]') {
      sawValidChunk = true;
      return { done: true, ok: true };
    }
    try {
      const parsed: unknown = JSON.parse(payload);
      if (isRecord(parsed)) {
        const err = extractUpstreamError(parsed);
        if (err) return { done: true, ok: false, error: err };
        if (currentEvent === 'error') {
          return { done: true, ok: false, error: 'Upstream SSE error event.' };
        }
        sawValidChunk = true;
        return { done: true, ok: true };
      }
    } catch {
      if (currentEvent === 'error') {
        return { done: true, ok: false, error: payload.slice(0, 200) };
      }
    }
    sawValidChunk = true;
    return { done: true, ok: true };
  };

  try {
    while (true) {
      if (signal.aborted) return { ok: false, error: 'Connection probe timed out.' };
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          for (const rawLine of buffer.split(/\r?\n/)) {
            if (rawLine.startsWith('event:')) eventName = rawLine.slice(6).trim();
            else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).replace(/^ /, ''));
          }
        }
        const finalCheck = inspectEvent();
        if (finalCheck.done) {
          return finalCheck.ok ? { ok: true } : { ok: false, error: finalCheck.error ?? 'Upstream SSE error.' };
        }
        return sawValidChunk ? { ok: true } : { ok: false, error: 'Provider closed stream without sending any data.' };
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          const check = inspectEvent();
          if (check.done) {
            await reader.cancel().catch(() => {});
            return check.ok ? { ok: true } : { ok: false, error: check.error ?? 'Upstream SSE error.' };
          }
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function probeProtocol(
  config: ModelProviderConfig,
  protocol: ApiProtocolFormat,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; status?: number; error: string }> {
  let url: string;
  let headers: Record<string, string>;
  let body: Record<string, unknown>;

  if (protocol === 'openai-responses') {
    url = responsesUrl(config.baseUrl);
    headers = {
      'Content-Type': 'application/json',
      ...(config.apiKey.trim() ? { Authorization: `Bearer ${config.apiKey.trim()}` } : {}),
    };
    body = {
      model: config.modelId,
      instructions: 'You are a helpful assistant.',
      input: [{ role: 'user', content: 'ping' }],
      stream: true,
      store: false,
    };
  } else if (protocol === 'anthropic') {
    url = anthropicUrl(config.baseUrl);
    headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      ...(config.apiKey.trim() ? { 'x-api-key': config.apiKey.trim() } : {}),
    };
    body = {
      model: config.modelId,
      max_tokens: 16,
      messages: [{ role: 'user', content: 'ping' }],
      stream: true,
    };
  } else if (protocol === 'google') {
    url = googleStreamUrl(config.baseUrl, config.modelId, config.apiKey);
    headers = { 'Content-Type': 'application/json' };
    body = { contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 16 } };
  } else {
    url = completionUrl(config.baseUrl);
    headers = {
      'Content-Type': 'application/json',
      ...(config.apiKey.trim() ? { Authorization: `Bearer ${config.apiKey.trim()}` } : {}),
    };
    body = {
      model: config.modelId,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 16,
      stream: true,
    };
  }

  const response = await fetcher(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 200);
    } catch {
      // ignore
    }
    return {
      ok: false,
      status: response.status,
      error: `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
    };
  }
  return verifyStreamingProbe(response, signal);
}

export async function testModelConnection(
  config: ModelProviderConfig,
  fetcher: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
  detectedProtocol?: ApiProtocolFormat;
  detectedAdapter?: string;
}> {
  const start = Date.now();
  const protocol = resolveApiProtocol(config);
  const signal = AbortSignal.timeout(15_000);
  try {
    const first = await probeProtocol(config, protocol, fetcher, signal);
    if (first.ok) {
      return { ok: true, latencyMs: Date.now() - start };
    }

    const alt = alternateOpenAiProtocol(protocol);
    if (alt && first.status !== undefined && MISMATCH_STATUS_CODES.has(first.status)) {
      const second = await probeProtocol(config, alt, fetcher, signal);
      if (second.ok) {
        return {
          ok: true,
          latencyMs: Date.now() - start,
          detectedProtocol: alt,
          detectedAdapter: adapterForProtocol(alt),
        };
      }
    }

    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: first.error,
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: error instanceof Error ? error.message : 'Model connection test failed.',
    };
  }
}

export interface OpenAiStreamerOptions {
  onProtocolHealed?: (
    modelConfigId: string,
    apiProtocol: ApiProtocolFormat,
    providerAdapter: string,
  ) => void;
}

/** Tidak memakai SDK. Mendukung openai-chat, openai-responses, anthropic, dan google dengan auto-fallback. */
export class OpenAiStreamer implements ModelPort {
  private fetcher: typeof fetch;
  private onProtocolHealed?: OpenAiStreamerOptions['onProtocolHealed'];

  constructor(fetcher: typeof fetch = fetch, options: OpenAiStreamerOptions = {}) {
    this.fetcher = fetcher;
    this.onProtocolHealed = options.onProtocolHealed;
  }

  async complete(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply> {
    const { signal } = request;
    checkAbort(signal);
    if (!request.model.supportedReasoning.includes(request.agent.reasoningLevel)) {
      throw new ProviderStreamError('Model reasoning level unsupported');
    }
    const protocol = resolveApiProtocol(request.model);
    if (protocol === 'anthropic') return this.completeAnthropic(request, onDelta);
    if (protocol === 'google') return this.completeGoogle(request, onDelta);

    try {
      return protocol === 'openai-responses'
        ? await this.completeResponses(request, onDelta)
        : await this.completeChat(request, onDelta);
    } catch (error) {
      const alt = alternateOpenAiProtocol(protocol);
      if (
        alt &&
        !signal.aborted &&
        error instanceof HttpStatusError &&
        MISMATCH_STATUS_CODES.has(error.status)
      ) {
        const altAdapter = adapterForProtocol(alt);
        const healedRequest: ModelRequest = {
          ...request,
          model: {
            ...request.model,
            apiProtocol: alt,
            providerAdapter: altAdapter,
          },
        };
        const reply =
          alt === 'openai-responses'
            ? await this.completeResponses(healedRequest, onDelta)
            : await this.completeChat(healedRequest, onDelta);
        this.onProtocolHealed?.(request.model.id, alt, altAdapter);
        return reply;
      }
      throw error;
    }
  }

  private async completeChat(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply> {
    const { signal } = request;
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
        throw new HttpStatusError(response.status);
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

  private async completeResponses(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply> {
    const { signal } = request;
    try {
      const instructions = request.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n')
        .trim();

      const input: Record<string, unknown>[] = [];
      for (const msg of request.messages) {
        if (msg.role === 'system') continue;
        if (msg.role === 'tool') {
          input.push({
            type: 'function_call_output',
            call_id: msg.toolCallId ?? '',
            output: msg.content,
          });
        } else if (msg.role === 'assistant') {
          if (msg.content) {
            input.push({ role: 'assistant', content: msg.content });
          }
          if (msg.toolCalls?.length) {
            for (const call of msg.toolCalls) {
              input.push({
                type: 'function_call',
                call_id: call.id,
                name: call.name,
                arguments: call.arguments,
              });
            }
          }
        } else {
          input.push({ role: 'user', content: msg.content });
        }
      }

      const tools = request.functions.map((fn) => ({
        type: 'function',
        name: fn.name,
        description: fn.description,
        parameters: fn.parameters,
      }));
      const reasoningEffort = request.agent.reasoningLevel === 'off' ? 'none' : request.agent.reasoningLevel;

      const response = await responseOrAbort(this.fetcher(responsesUrl(request.model.baseUrl), {
        method: 'POST',
        signal,
        headers: {
          Authorization: `Bearer ${request.model.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: request.model.modelId,
          instructions: instructions || 'You are a helpful assistant.',
          input,
          ...(tools.length ? { tools } : {}),
          ...(reasoningEffort !== 'none' ? { reasoning: { effort: reasoningEffort } } : {}),
          stream: true,
          store: false,
        }),
      }), signal);

      if (!response.ok || !response.body) {
        if (response.body) await cancellationOrAbort(response.body.cancel(), signal);
        throw new HttpStatusError(response.status);
      }

      const reply: ModelReply = { content: '', toolCalls: [] };
      const callMap = new Map<string, ModelToolCall>();
      const callOrder: string[] = [];
      let completed = false;

      await readSseStream(response, signal, (eventType, payload) => {
        if (payload === '[DONE]') {
          completed = true;
          return true;
        }
        const value: unknown = JSON.parse(payload);
        if (!isRecord(value)) throw new ProviderStreamError();
        const type = typeof value.type === 'string' ? value.type : eventType ?? '';

        if (type === 'response.failed' || type === 'error') {
          const errObj = isRecord(value.error)
            ? value.error
            : isRecord(value.response) && isRecord(value.response.error)
              ? value.response.error
              : undefined;
          const msg = typeof errObj?.message === 'string' ? errObj.message : 'Upstream Responses API error';
          throw new ProviderStreamError(msg);
        }

        if (type === 'response.output_text.delta' && typeof value.delta === 'string') {
          reply.content += value.delta;
          onDelta(value.delta);
        } else if (type === 'response.output_item.added' && isRecord(value.item) && value.item.type === 'function_call') {
          const itemId = typeof value.item.id === 'string' ? value.item.id : String(callOrder.length);
          const callId = typeof value.item.call_id === 'string' ? value.item.call_id : itemId;
          const name = typeof value.item.name === 'string' ? value.item.name : '';
          const args = typeof value.item.arguments === 'string' ? value.item.arguments : '';
          if (!callMap.has(itemId)) {
            callOrder.push(itemId);
            callMap.set(itemId, { id: callId, name, arguments: args });
          }
        } else if (type === 'response.function_call_arguments.delta' && typeof value.delta === 'string') {
          const itemId = typeof value.item_id === 'string' ? value.item_id : callOrder.at(-1) ?? '0';
          let call = callMap.get(itemId);
          if (!call) {
            callOrder.push(itemId);
            call = { id: itemId, name: '', arguments: '' };
            callMap.set(itemId, call);
          }
          call.arguments += value.delta;
        } else if (type === 'response.output_item.done' && isRecord(value.item) && value.item.type === 'function_call') {
          const itemId = typeof value.item.id === 'string' ? value.item.id : String(callOrder.length);
          const callId = typeof value.item.call_id === 'string' ? value.item.call_id : itemId;
          const name = typeof value.item.name === 'string' ? value.item.name : '';
          const args = typeof value.item.arguments === 'string' ? value.item.arguments : '';
          if (!callMap.has(itemId)) callOrder.push(itemId);
          callMap.set(itemId, {
            id: callId,
            name: name || callMap.get(itemId)?.name || '',
            arguments: args || callMap.get(itemId)?.arguments || '{}',
          });
        } else if (type === 'response.completed') {
          completed = true;
          const resp = isRecord(value.response) ? value.response : undefined;
          const usage = resp && isRecord(resp.usage) ? resp.usage : undefined;
          if (usage) {
            const details = isRecord(usage.output_tokens_details) ? usage.output_tokens_details : undefined;
            reply.usage = {
              promptTokens: count(usage.input_tokens),
              completionTokens: count(usage.output_tokens),
              reasoningTokens: count(details?.reasoning_tokens),
            };
          }
          return true;
        }
        return false;
      });

      if (!completed) throw new ProviderStreamError('Responses API stream ended before completion');
      reply.toolCalls = callOrder
        .map((key) => callMap.get(key)!)
        .filter((call) => Boolean(call.id && call.name));
      for (const call of reply.toolCalls) {
        if (!isRecord(JSON.parse(call.arguments))) throw new ProviderStreamError('Invalid tool call arguments');
      }
      checkAbort(signal);
      return reply;
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (error instanceof ProviderStreamError) throw error;
      throw new ProviderStreamError();
    }
  }

  private async completeAnthropic(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply> {
    const { signal } = request;
    try {
      const system = request.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n')
        .trim();

      const messages: Record<string, unknown>[] = [];
      for (const msg of request.messages) {
        if (msg.role === 'system') continue;
        if (msg.role === 'tool') {
          messages.push({
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: msg.toolCallId ?? '', content: msg.content }],
          });
        } else if (msg.role === 'assistant' && msg.toolCalls?.length) {
          const blocks: Record<string, unknown>[] = [];
          if (msg.content) blocks.push({ type: 'text', text: msg.content });
          for (const call of msg.toolCalls) {
            blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: JSON.parse(call.arguments || '{}') });
          }
          messages.push({ role: 'assistant', content: blocks });
        } else {
          messages.push({ role: msg.role === 'assistant' ? 'assistant' : 'user', content: msg.content });
        }
      }

      const tools = request.functions.map((fn) => ({
        name: fn.name,
        description: fn.description,
        input_schema: fn.parameters,
      }));

      const response = await responseOrAbort(this.fetcher(anthropicUrl(request.model.baseUrl), {
        method: 'POST',
        signal,
        headers: {
          'x-api-key': request.model.apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: request.model.modelId,
          max_tokens: 4096,
          ...(system ? { system } : {}),
          messages,
          ...(tools.length ? { tools } : {}),
          stream: true,
        }),
      }), signal);

      if (!response.ok || !response.body) {
        if (response.body) await cancellationOrAbort(response.body.cancel(), signal);
        throw new ProviderStreamError('Anthropic model request failed');
      }

      const reply: ModelReply = { content: '', toolCalls: [] };
      const blocks = new Map<number, ModelToolCall>();
      let promptTokens = 0;
      let completionTokens = 0;
      let stopped = false;

      await readSseStream(response, signal, (eventType, payload) => {
        const value: unknown = JSON.parse(payload);
        if (!isRecord(value)) throw new ProviderStreamError();
        const type = typeof value.type === 'string' ? value.type : eventType ?? '';

        if (type === 'error') {
          const errMsg = isRecord(value.error) && typeof value.error.message === 'string'
            ? value.error.message
            : 'Anthropic stream error';
          throw new ProviderStreamError(errMsg);
        }
        if (type === 'message_start' && isRecord(value.message) && isRecord(value.message.usage)) {
          promptTokens = count(value.message.usage.input_tokens);
        } else if (type === 'content_block_start' && typeof value.index === 'number' && isRecord(value.content_block)) {
          if (value.content_block.type === 'tool_use') {
            blocks.set(value.index, {
              id: typeof value.content_block.id === 'string' ? value.content_block.id : String(value.index),
              name: typeof value.content_block.name === 'string' ? value.content_block.name : '',
              arguments: '',
            });
          }
        } else if (type === 'content_block_delta' && isRecord(value.delta)) {
          if (value.delta.type === 'text_delta' && typeof value.delta.text === 'string') {
            reply.content += value.delta.text;
            onDelta(value.delta.text);
          } else if (
            value.delta.type === 'input_json_delta' &&
            typeof value.delta.partial_json === 'string' &&
            typeof value.index === 'number'
          ) {
            const call = blocks.get(value.index);
            if (call) call.arguments += value.delta.partial_json;
          }
        } else if (type === 'message_delta' && isRecord(value.usage)) {
          completionTokens = count(value.usage.output_tokens);
        } else if (type === 'message_stop') {
          stopped = true;
          return true;
        }
        return false;
      });

      if (!stopped) throw new ProviderStreamError('Anthropic stream incomplete');
      reply.toolCalls = [...blocks.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, call]) => ({ ...call, arguments: call.arguments || '{}' }));
      if (promptTokens || completionTokens) {
        reply.usage = { promptTokens, completionTokens, reasoningTokens: 0 };
      }
      checkAbort(signal);
      return reply;
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (error instanceof ProviderStreamError) throw error;
      throw new ProviderStreamError();
    }
  }

  private async completeGoogle(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply> {
    const { signal } = request;
    try {
      const systemText = request.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n\n')
        .trim();

      const contents = request.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        }));

      const tools = request.functions.length
        ? [{ functionDeclarations: request.functions.map((fn) => ({ name: fn.name, description: fn.description, parameters: fn.parameters })) }]
        : undefined;

      const response = await responseOrAbort(
        this.fetcher(googleStreamUrl(request.model.baseUrl, request.model.modelId, request.model.apiKey), {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
            contents,
            ...(tools ? { tools } : {}),
          }),
        }),
        signal,
      );

      if (!response.ok || !response.body) {
        if (response.body) await cancellationOrAbort(response.body.cancel(), signal);
        throw new ProviderStreamError('Google model request failed');
      }

      const reply: ModelReply = { content: '', toolCalls: [] };
      await readSseStream(response, signal, (_eventType, payload) => {
        if (payload === '[DONE]') return true;
        const value: unknown = JSON.parse(payload);
        if (!isRecord(value)) throw new ProviderStreamError();
        if (isRecord(value.error)) {
          throw new ProviderStreamError(typeof value.error.message === 'string' ? value.error.message : 'Google stream error');
        }
        if (Array.isArray(value.candidates) && isRecord(value.candidates[0])) {
          const content = isRecord(value.candidates[0].content) ? value.candidates[0].content : undefined;
          const parts = content && Array.isArray(content.parts) ? content.parts : [];
          for (const part of parts) {
            if (!isRecord(part)) continue;
            if (typeof part.text === 'string' && part.thought !== true) {
              reply.content += part.text;
              onDelta(part.text);
            }
            if (isRecord(part.functionCall) && typeof part.functionCall.name === 'string') {
              reply.toolCalls.push({
                id: `google-call-${reply.toolCalls.length}`,
                name: part.functionCall.name,
                arguments: JSON.stringify(part.functionCall.args ?? {}),
              });
            }
          }
        }
        if (isRecord(value.usageMetadata)) {
          reply.usage = {
            promptTokens: count(value.usageMetadata.promptTokenCount),
            completionTokens: count(value.usageMetadata.candidatesTokenCount),
            reasoningTokens: count(value.usageMetadata.thoughtsTokenCount),
          };
        }
        return false;
      });

      checkAbort(signal);
      return reply;
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (error instanceof ProviderStreamError) throw error;
      throw new ProviderStreamError();
    }
  }
}
