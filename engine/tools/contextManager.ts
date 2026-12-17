import { randomUUID } from 'node:crypto';
import type {
  AgentContextTelemetry, AgentProfileConfig, ChatMessage, EngineWsEvent, ModelProviderConfig, UsageLogRecord,
} from '../../shared/protocol.js';
import type { EngineDatabase, HistoryEntry } from '../db/index.js';

// UTF-8 bytes are a conservative local proxy when the provider tokenizer is unknown.
export function estimateTokens(value: string): number {
  return Buffer.byteLength(value);
}

const messageTokens = (message: ChatMessage) => estimateTokens(message.content) + 8;
const budgetFor = (max: number) => Math.max(0, max - Math.max(16, Math.ceil(max * 0.25)));

export interface CompletionUsage {
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  estimatedCostIdr?: number;
}

function clip(value: string, maxTokens: number): string {
  let result = '';
  let remaining = maxTokens;
  for (const character of value) {
    remaining -= estimateTokens(character);
    if (remaining < 0) break;
    result += character;
  }
  return result;
}

function summarize(previous: string, entries: HistoryEntry[], budget: number): string {
  const lines = [
    ...previous.split('\n').filter(Boolean),
    ...entries.map(({ message }) => {
      const text = message.content.replace(/\s+/g, ' ').trim();
      const sentences = text.match(/[^.!?]+[.!?]*/g) ?? [];
      const decision = sentences.find(sentence => /\b(decid|approv|reject|revis|fail|block|decis|error|must|harus|perl[u]|setuju|gagal)/i.test(sentence));
      const excerpt = [sentences[0], decision !== sentences[0] ? decision : undefined].filter(Boolean).join(' ');
      const files = message.fileDiffs?.map(file => `${file.action} ${file.filePath}`).join(', ');
      return clip(`${message.agentId ?? message.senderType}: ${excerpt}${files ? ` [${files}]` : ''}`, 220);
    }),
  ];
  const selected: string[] = [];
  let remaining = budget;
  for (const line of lines.reverse()) {
    if (remaining <= 0) break;
    const excerpt = clip(line, remaining);
    if (!excerpt) break;
    selected.push(excerpt);
    remaining -= estimateTokens(excerpt) + 1;
  }
  return selected.reverse().join('\n');
}

export class ContextManager {
  constructor(private db: EngineDatabase, private emit: (event: EngineWsEvent) => void) {}

  private telemetry = new Map<string, Map<string, AgentContextTelemetry>>();

  removeGroup(groupId: string) {
    this.telemetry.delete(groupId);
  }

  resetGroup(groupId: string) {
    this.telemetry.delete(groupId);
    const items: AgentContextTelemetry[] = this.db.agents.list().map((agent) => {
      const model = agent.modelConfigId ? this.db.models.get(agent.modelConfigId) : undefined;
      return {
        agentId: agent.id,
        usedTokens: 0,
        maxTokens: model?.contextWindow ?? 128000,
        systemPromptTokens: 0,
        activeContextTokens: 0,
        fileBufferTokens: 0,
      };
    });
    this.emit({ type: 'telemetry:context', groupId, items });
  }

  compactContext(groupId: string, agentId?: string) {
    if (!this.db.groups.get(groupId)) throw new Error('Chat group does not exist.');
    const agents = agentId ? this.db.agents.list().filter(agent => agent.id === agentId) : this.db.agents.list();
    if (agentId && !agents.length) throw new Error('Agent does not exist.');
    const fallback = this.db.models.list()[0];
    const items = this.db.transaction(() => agents.flatMap(agent => {
      const model = agent.modelConfigId ? this.db.models.get(agent.modelConfigId) : fallback;
      this.compact(groupId, agent, model?.contextWindow ?? 8192, 0, 2);
      return model ? [this.build(groupId, agent, model, 0, 0, false).telemetry] : [];
    }));
    for (const item of items) this.publish(groupId, item, false);
    this.emitTelemetry(groupId);
  }

  private compact(groupId: string, agent: AgentProfileConfig, max: number, extra: number,
    recent: number, keepFromMessageId?: string) {
    const snapshot = this.db.snapshots.get(groupId, agent.id);
    const history = this.db.messages.history(groupId, snapshot?.through);
    const available = Math.max(0, budgetFor(max) - estimateTokens(agent.systemPrompt) - 8 - extra);
    const summaryBudget = Math.min(2048, Math.max(0, Math.floor(available / 4) - 40));
    const protectedIndex = keepFromMessageId ? history.findIndex(entry => entry.message.id === keepFromMessageId) : -1;
    let count = history.length;
    let kept = 0;
    while (count && history.length - count < recent) {
      const cost = messageTokens(history[count - 1].message);
      if (kept + cost > available - summaryBudget - (summaryBudget ? 40 : 0)) break;
      kept += cost;
      count--;
    }
    const firstStreaming = history.findIndex(entry => entry.message.isStreaming);
    if (firstStreaming !== -1) count = Math.min(count, firstStreaming);
    if (protectedIndex !== -1) count = Math.min(count, protectedIndex);
    if (count === 0) return;
    const summary = summarize(snapshot?.summary ?? '', history.slice(0, count), summaryBudget);
    this.db.snapshots.save(groupId, { through: history[count - 1].sequence, summary }, agent.id);
  }

  private historyTokens(messages: ChatMessage[], summary: string) {
    return messages.reduce((total, message) => total + messageTokens(message), summary ? estimateTokens(summary) + 40 : 0);
  }

  prepare(groupId: string, agent: AgentProfileConfig, model: ModelProviderConfig, fileBufferTokens = 0,
    extraTokens = 0, keepFromMessageId?: string) {
    return this.build(groupId, agent, model, fileBufferTokens, extraTokens, true, keepFromMessageId);
  }

  private build(groupId: string, agent: AgentProfileConfig, model: ModelProviderConfig,
    fileBufferTokens: number, extraTokens: number, autoCompact: boolean, keepFromMessageId?: string) {
    const systemPromptTokens = estimateTokens(agent.systemPrompt) + 8;
    let snapshot = this.db.snapshots.get(groupId, agent.id);
    let messages = this.db.messages.history(groupId, snapshot?.through).map(entry => entry.message);
    const extra = fileBufferTokens + extraTokens;
    const limit = budgetFor(model.contextWindow);
    if (autoCompact && systemPromptTokens + this.historyTokens(messages, snapshot?.summary ?? '') + extra > limit) {
      this.compact(groupId, agent, model.contextWindow, extra, messages.length, keepFromMessageId ?? messages.at(-1)?.id);
      snapshot = this.db.snapshots.get(groupId, agent.id);
      messages = this.db.messages.history(groupId, snapshot?.through).map(entry => entry.message);
    }
    const room = limit - systemPromptTokens - extra - this.historyTokens(messages, '');
    const summary = clip(snapshot?.summary ?? '', Math.max(0, room - 40));
    const activeContextTokens = this.historyTokens(messages, summary) + extraTokens;
    const usedTokens = systemPromptTokens + activeContextTokens + fileBufferTokens;
    if (autoCompact && usedTokens > limit) throw new Error('The model context limit is too small for the current request.');
    return {
      messages, summary, maxCompletionTokens: Math.max(1, model.contextWindow - usedTokens),
      telemetry: { agentId: agent.id, usedTokens, maxTokens: model.contextWindow, systemPromptTokens, activeContextTokens, fileBufferTokens },
    };
  }

  recordCompletion(groupId: string, model: ModelProviderConfig, telemetry: AgentContextTelemetry,
    output: string, usage: CompletionUsage = {}): UsageLogRecord {
    const promptTokens = usage.promptTokens ?? telemetry.usedTokens;
    const completionTokens = usage.completionTokens ?? estimateTokens(output);
    const record = this.db.usage.save({
      id: randomUUID(), groupId, agentId: telemetry.agentId, modelId: model.modelId, promptTokens, completionTokens,
      reasoningTokens: usage.reasoningTokens ?? 0, estimatedCostIdr: usage.estimatedCostIdr ?? 0,
      createdAt: new Date().toISOString(),
    });
    const ratio = promptTokens / Math.max(1, telemetry.usedTokens);
    const systemPromptTokens = Math.floor(telemetry.systemPromptTokens * ratio);
    const fileBufferTokens = Math.floor(telemetry.fileBufferTokens * ratio);
    this.publish(groupId, {
      ...telemetry, systemPromptTokens, fileBufferTokens,
      usedTokens: promptTokens + completionTokens,
      activeContextTokens: Math.max(0, promptTokens - systemPromptTokens - fileBufferTokens) + completionTokens,
    });
    return record;
  }

  private publish(groupId: string, item: AgentContextTelemetry, broadcast = true) {
    const items = this.telemetry.get(groupId) ?? new Map<string, AgentContextTelemetry>();
    items.set(item.agentId, item);
    this.telemetry.set(groupId, items);
    if (broadcast) this.emitTelemetry(groupId);
  }

  private emitTelemetry(groupId: string) {
    this.emit({ type: 'telemetry:context', groupId, items: [...(this.telemetry.get(groupId)?.values() ?? [])] });
  }
}
