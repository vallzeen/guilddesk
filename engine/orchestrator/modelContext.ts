import type { FunctionMetadata, ModelMessage } from './ports.ts';
import { estimateTokens } from '../tools/contextManager.ts';
import { OrchestratorError } from './toolPolicy.ts';

export function redactDiagnostic(value: string, secrets: string[] = []): string {
  let text = value;
  for (const secret of secrets.filter(Boolean)) text = text.split(secret).join('[redacted]');
  return text.replace(/\b(Bearer\s+)[\w.\-]+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|token|password|secret|authorization)["']?\s*[:=]\s*["']?)[^\s,"'\]}]+/gi, '$1[redacted]')
    .replace(/\bsk-[a-zA-Z0-9_-]{8,}/g, '[redacted]');
}

export function modelTokens(messages: ModelMessage[], functions: FunctionMetadata[]): number {
  return estimateTokens(JSON.stringify(messages.map(({ isUserInput: _origin, ...message }) => message))) + (functions.length ? estimateTokens(JSON.stringify(functions)) : 0);
}

function clipTokens(text: string, budget: number): string {
  let result = '';
  for (const character of text) {
    budget -= estimateTokens(character);
    if (budget < 0) break;
    result += character;
  }
  return result;
}

/** Kompaksi lokal tidak menghapus transkrip; pasangan call/result dan instruksi aktif tetap utuh. */
export function prepareModelContext(messages: ModelMessage[], functions: FunctionMetadata[], contextWindow: number, lastUsage = 0) {
  const before = modelTokens(messages, functions);
  const threshold = Math.min(Math.floor(contextWindow * 0.8), contextWindow - Math.max(16, Math.floor(contextWindow * 0.15)));
  if (Math.max(before, lastUsage) < threshold) return { messages, tokens: before, before, compacted: false };
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.isUserInput ?? message.role === 'user') { lastUser = i; break; }
  }
  const boundary = Math.max(0, lastUser);
  const system = messages.filter(m => m.role === 'system');
  const current = messages.slice(boundary).filter(m => m.role !== 'system').map(m => structuredClone(m));
  const old = messages.slice(0, boundary).filter(m => m.role !== 'system');
  const decisions = old.flatMap(m => m.content.split('\n').filter(line => /keputusan|decision|setuju|approved|rencana|plan:|harus|must/i.test(line))).slice(-8).map(line => clipTokens(line, 240));
  const recent = old.slice(-6).map(m => `${m.role}: ${clipTokens(m.content, 160)}`);
  const summaryBudget = Math.min(2048, Math.floor(threshold / 4));
  const summary = clipTokens([...decisions, ...recent].join('\n'), summaryBudget);
  const next: ModelMessage[] = [...system, ...(summary ? [{ role: 'assistant' as const, content: `Ringkasan konteks sebelumnya:\n${summary}` }] : []), ...current];
  // Hasil tool besar dipotong dengan penanda eksplisit; id pasangan tetap dipertahankan.
  for (const message of next) {
    if (modelTokens(next, functions) < threshold) break;
    if (message.role !== 'tool') continue;
    const excess = modelTokens(next, functions) - threshold + 128;
    const marker = '\n[Output dipadatkan otomatis; baca ulang bagian file yang diperlukan.]';
    const keep = Math.max(0, estimateTokens(message.content) - excess - estimateTokens(marker));
    message.content = `${clipTokens(message.content, keep)}${marker}`;
  }
  const tokens = modelTokens(next, functions);
  if (tokens >= contextWindow - Math.max(16, Math.floor(contextWindow * 0.1))) {
    throw new OrchestratorError('Konteks instruksi/pesan terbaru terlalu besar sesudah auto-compact. Perkecil pesan atau lampiran sebelum melanjutkan.');
  }
  return { messages: next, tokens, before, compacted: true };
}
