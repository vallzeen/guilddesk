import { z } from 'zod';
import type { ModelProviderConfig, ReasoningLevel } from '../../shared/protocol.js';
import type { LoadedAttachment } from '../tools/attachmentLoader.js';

const toolCallSchema = z.object({
  id: z.string(),
  type: z.literal('function'),
  function: z.object({ name: z.string(), arguments: z.string() }),
});
type ToolCall = z.infer<typeof toolCallSchema>;
const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().optional(),
  completion_tokens: z.number().int().nonnegative().optional(),
  completion_tokens_details: z.object({ reasoning_tokens: z.number().int().nonnegative().optional() }).nullish(),
});
const responseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullish(), tool_calls: z.array(toolCallSchema).nullish() }),
  })).min(1),
  usage: usageSchema.nullish(),
});
const deltaSchema = z.object({
  choices: z.array(z.object({
    delta: z.object({
      content: z.string().nullish(),
      tool_calls: z.array(z.object({
        index: z.number().int().nonnegative().max(32), id: z.string().optional(),
        function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional(),
      })).nullish(),
    }).optional(),
    finish_reason: z.string().nullish(),
  })).optional(),
  usage: usageSchema.nullish(),
  error: z.unknown().optional(),
});

export type ProviderMessage =
  | { role: 'system' | 'user' | 'assistant'; content: string | LoadedAttachment[] | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ProviderTool {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}

function endpoint(config: ModelProviderConfig, resource: 'chat/completions' | 'models') {
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
    throw new Error('Invalid model provider URL.');
  }
  const base = url.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '');
  url.pathname = `${base || '/v1'}/${resource}`;
  return url;
}

async function request(config: ModelProviderConfig, resource: 'chat/completions' | 'models', init: RequestInit) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
  const response = await fetch(endpoint(config, resource), { ...init, headers, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Model provider returned HTTP ${response.status}.`);
  }
  return response;
}

async function readStream(response: Response, onDelta: (delta: string) => void) {
  if (!response.body) throw new Error('Model provider returned an empty stream.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const patches = new Map<number, ToolCall>();
  let pending = '';
  let content = '';
  let usage: z.infer<typeof usageSchema> | undefined;
  let finished = false;
  let finishReason = false;
  let received = false;

  function event(data: string) {
    if (data === '[DONE]') {
      finished = true;
      return;
    }
    const chunk = deltaSchema.parse(JSON.parse(data));
    if (chunk.error) throw new Error('Model provider reported a streaming error.');
    usage = chunk.usage ?? usage;
    const choice = chunk.choices?.[0];
    finishReason ||= Boolean(choice?.finish_reason);
    const delta = choice?.delta;
    if (!delta) return;
    received = true;
    if (delta.content) {
      content += delta.content;
      onDelta(delta.content);
    }
    for (const part of delta.tool_calls ?? []) {
      const previous = patches.get(part.index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
      previous.id += part.id ?? '';
      previous.function.name += part.function?.name ?? '';
      previous.function.arguments += part.function?.arguments ?? '';
      patches.set(part.index, previous);
    }
  }

  try {
    let size = 0;
    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) throw new Error('Model stream exceeds the size limit.');
      pending += value;
      for (let boundary = /\r?\n\r?\n/.exec(pending); boundary; boundary = /\r?\n\r?\n/.exec(pending)) {
        const data = pending.slice(0, boundary.index).split(/\r?\n/)
          .filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        pending = pending.slice(boundary.index + boundary[0].length);
        if (data) event(data);
        if (finished) break;
      }
    }
    if (!received) throw new Error('Model provider returned no completion.');
    if (!finished && !finishReason && !usage) throw new Error('Model stream ended before completion.');
    const toolCalls = [...patches.entries()].sort(([left], [right]) => left - right).map(([, call]) => call);
    if (toolCalls.some(call => !call.id || !call.function.name)) throw new Error('Incomplete model tool call.');
    return { content, toolCalls, usage };
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function complete(config: ModelProviderConfig, reasoning: ReasoningLevel, messages: ProviderMessage[],
  tools: ProviderTool[], maxTokens: number, signal: AbortSignal, onDelta: (delta: string) => void) {
  const response = await request(config, 'chat/completions', {
    method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    body: JSON.stringify({
      model: config.modelId, messages, max_completion_tokens: maxTokens,
      stream: true, stream_options: { include_usage: true },
      ...(tools.length ? { tools } : {}),
      ...(reasoning !== 'off' && config.supportedReasoning.includes(reasoning) ? { reasoning_effort: reasoning } : {}),
    }),
  });
  const result = await (async () => {
    if (response.headers.get('content-type')?.includes('text/event-stream')) return readStream(response, onDelta);
    const body = responseSchema.parse(await response.json());
    const message = body.choices[0].message;
    if (message.content) onDelta(message.content);
    return { content: message.content ?? '', toolCalls: message.tool_calls ?? [], usage: body.usage };
  })();
  return {
    content: result.content, toolCalls: result.toolCalls,
    usage: {
      promptTokens: result.usage?.prompt_tokens, completionTokens: result.usage?.completion_tokens,
      reasoningTokens: result.usage?.completion_tokens_details?.reasoning_tokens,
    },
  };
}

export async function testModel(config: ModelProviderConfig) {
  const response = await request(config, 'models', { signal: AbortSignal.timeout(10_000) });
  const list = z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await response.json());
  if (!list.data.some(model => model.id === config.modelId)) throw new Error('Configured model was not listed by the provider.');
}
