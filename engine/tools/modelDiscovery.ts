import type { DiscoveredModelItem, ReasoningLevel } from '../../shared/protocol.js';

export interface DiscoverProviderOptions {
  providerName?: string;
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}

const ALL_REASONING: ReasoningLevel[] = ['off', 'low', 'medium', 'high'];
const NO_REASONING: ReasoningLevel[] = ['off'];

export function modelsEndpointUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Base URL provider tidak valid.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Base URL harus menggunakan protokol http:// atau https://.');
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/chat/completions')) {
    pathname = pathname.slice(0, -'/chat/completions'.length);
  }
  if (pathname.endsWith('/models')) {
    url.pathname = pathname;
  } else if (!pathname || pathname === '') {
    url.pathname = '/v1/models';
  } else {
    url.pathname = `${pathname}/models`;
  }
  return url.toString();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed);
    }
  }
  return undefined;
}

function inferContextWindow(modelId: string): number {
  const lower = modelId.toLowerCase();
  if (/gemini|glm-5|nemotron/.test(lower)) return 1_000_000;
  if (/gemma-4|flint/.test(lower)) return 262_144;
  if (/claude/.test(lower)) return 200_000;
  if (/gpt|deepseek|qwen/.test(lower)) return 128_000;
  return 128_000;
}

function detectContextWindow(item: Record<string, unknown>, modelId: string): { value: number; fromApi: boolean } {
  const topProvider = asRecord(item.top_provider);
  const candidates = [
    item.context_length,
    item.context_window,
    item.max_context_length,
    item.input_token_limit,
    topProvider?.context_length,
  ];
  for (const candidate of candidates) {
    const num = positiveInt(candidate);
    if (num) return { value: num, fromApi: true };
  }
  return { value: inferContextWindow(modelId), fromApi: false };
}

function detectReasoning(item: Record<string, unknown>, modelId: string): { levels: ReasoningLevel[]; fromApi: boolean } {
  const supportedParams = Array.isArray(item.supported_parameters)
    ? item.supported_parameters.filter((p): p is string => typeof p === 'string').map((p) => p.toLowerCase())
    : undefined;
  const capabilities = asRecord(item.capabilities);

  if (supportedParams) {
    const hasReasoning = supportedParams.includes('reasoning') || supportedParams.includes('include_reasoning');
    return { levels: hasReasoning ? [...ALL_REASONING] : [...NO_REASONING], fromApi: true };
  }
  if (typeof capabilities?.reasoning === 'boolean') {
    return { levels: capabilities.reasoning ? [...ALL_REASONING] : [...NO_REASONING], fromApi: true };
  }
  if (typeof item.reasoning === 'boolean') {
    return { levels: item.reasoning ? [...ALL_REASONING] : [...NO_REASONING], fromApi: true };
  }

  const lower = modelId.toLowerCase();
  const inferred = /(^|[/:_-])(o1|o3|o4)($|[/:_-])|gpt-5|gpt-6|claude-opus|claude-sonnet|gemini-3|deepseek-r1|deepseek-v4|qwen|reasoning|thinking/.test(lower);
  return { levels: inferred ? [...ALL_REASONING] : [...NO_REASONING], fromApi: false };
}

function detectFree(item: Record<string, unknown>, modelId: string): boolean {
  if (modelId.toLowerCase().endsWith(':free')) return true;
  const pricing = asRecord(item.pricing);
  if (pricing) {
    const promptZero = pricing.prompt === 0 || pricing.prompt === '0' || pricing.prompt === '0.0';
    const completionZero = pricing.completion === 0 || pricing.completion === '0' || pricing.completion === '0.0';
    if (promptZero && completionZero) return true;
  }
  return false;
}

function detectLimits(item: Record<string, unknown>, isFree: boolean): { rateLimitRpm?: number; tokenLimitTpm?: number } {
  const perReq = asRecord(item.per_request_limits);
  const limits = asRecord(item.limits);

  const rateLimitRpm =
    positiveInt(perReq?.rpm) ??
    positiveInt(perReq?.requests_per_minute) ??
    positiveInt(perReq?.rate_limit_rpm) ??
    positiveInt(limits?.rpm) ??
    positiveInt(limits?.requests_per_minute) ??
    positiveInt(limits?.rate_limit_rpm) ??
    (isFree ? 20 : undefined);

  const tokenLimitTpm =
    positiveInt(perReq?.tpm) ??
    positiveInt(perReq?.tokens_per_minute) ??
    positiveInt(perReq?.token_limit_tpm) ??
    positiveInt(limits?.tpm) ??
    positiveInt(limits?.tokens_per_minute) ??
    positiveInt(limits?.token_limit_tpm);

  return {
    ...(rateLimitRpm !== undefined ? { rateLimitRpm } : {}),
    ...(tokenLimitTpm !== undefined ? { tokenLimitTpm } : {}),
  };
}

export async function discoverProviderModels(
  options: DiscoverProviderOptions,
): Promise<DiscoveredModelItem[]> {
  const endpoint = modelsEndpointUrl(options.baseUrl);
  const fetcher = options.fetcher ?? fetch;
  const timeout = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'HTTP-Referer': 'https://guilddesk.local',
    'X-Title': 'GuildDesk',
  };
  if (options.apiKey.trim()) {
    headers.Authorization = `Bearer ${options.apiKey.trim()}`;
  }

  let response: Response;
  try {
    response = await fetcher(endpoint, { method: 'GET', headers, signal });
  } catch (error) {
    throw new Error(
      `Gagal menghubungi ${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!response.ok) {
    let detail = '';
    try {
      const text = await response.text();
      if (text) detail = text.slice(0, 200);
    } catch {
      // ignore body read errors
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(`Autentikasi gagal (HTTP ${response.status}). Periksa API Key Anda.`);
    }
    throw new Error(
      `Provider mengembalikan HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Respons endpoint /models bukan JSON yang valid.');
  }

  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(asRecord(payload)?.data)
      ? (asRecord(payload)!.data as unknown[])
      : null;

  if (!rawList) {
    throw new Error('Format respons /models tidak dikenali (diharapkan array atau { data: [...] }).');
  }

  const seen = new Set<string>();
  const models: DiscoveredModelItem[] = [];

  for (const entry of rawList) {
    const item = asRecord(entry);
    if (!item) continue;
    const modelId =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : typeof item.name === 'string' && item.name.trim()
          ? item.name.trim()
          : '';
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);

    const displayName =
      (typeof item.name === 'string' && item.name.trim()) ||
      (typeof item.display_name === 'string' && item.display_name.trim()) ||
      modelId;

    const context = detectContextWindow(item, modelId);
    const reasoning = detectReasoning(item, modelId);
    const isFree = detectFree(item, modelId);
    const limits = detectLimits(item, isFree);

    models.push({
      modelId,
      displayName,
      contextWindow: context.value,
      supportedReasoning: reasoning.levels,
      ...limits,
      isFree,
      metadataSource: context.fromApi || reasoning.fromApi ? 'api' : 'inferred',
    });
  }

  models.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return models;
}
