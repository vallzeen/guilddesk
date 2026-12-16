import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  AgentProfileConfig, ChatGroup, ChatMessage, ClientWsEvent, EngineWsEvent, ModelProviderConfig,
} from '../../shared/protocol.js';
import type { EngineDatabase } from '../db/index.js';
import { loadAttachment, type LoadedAttachment } from '../tools/attachmentLoader.js';
import { ContextManager, estimateTokens } from '../tools/contextManager.js';
import { createFsSandbox } from '../tools/fsSandbox.js';
import { TerminalRunner } from '../tools/terminalRunner.js';
import { webResearch } from '../tools/webResearchTool.js';
import { complete, testModel, type ProviderMessage, type ProviderTool } from './provider.js';

type EventOf<T extends ClientWsEvent['type']> = Extract<ClientWsEvent, { type: T }>;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const pathArgument = z.object({ path: z.string() });
const stringProperty = { type: 'string' };

function tool(name: string, description: string, required: string[]): ProviderTool {
  return {
    type: 'function',
    function: {
      name, description,
      parameters: { type: 'object', properties: Object.fromEntries(required.map(key => [key, stringProperty])),
        required, additionalProperties: false },
    },
  };
}

export class LocalBridge {
  private active = new Map<string, { controller: AbortController; done?: Promise<void> }>();
  readonly terminal: TerminalRunner;
  readonly context: ContextManager;

  constructor(private db: EngineDatabase, private emit: (event: EngineWsEvent) => void) {
    this.terminal = new TerminalRunner(emit);
    this.context = new ContextManager(db, emit);
  }

  async dispatch(event: ClientWsEvent, reply: (event: EngineWsEvent) => void = this.emit) {
    switch (event.type) {
      case 'chat:send': return this.send(event);
      case 'chat:stop':
        this.active.get(event.groupId)?.controller.abort();
        this.terminal.stop(event.groupId);
        return;
      case 'plan:decide': return this.decidePlan(event);
      case 'terminal:decide':
        if (!this.terminal.decide(event.groupId, event.execId, event.decision)) {
          throw new Error('Terminal execution is no longer awaiting approval.');
        }
        return;
      case 'group:set_mode':
        this.db.groups.save({ ...this.group(event.groupId), executionMode: event.mode });
        return;
      case 'context:compact':
        if (this.active.has(event.groupId)) throw new Error('Wait for the current reply before compacting.');
        this.context.compactContext(event.groupId, event.agentId);
        return;
      case 'model:test': return this.test(event.config, reply);
    }
  }

  async close() {
    for (const run of this.active.values()) run.controller.abort();
    this.terminal.stop();
    await Promise.allSettled([...this.active.values()].map(run => run.done));
  }

  warn(groupId: string, agentId: string, error: unknown) {
    const item = this.db.warnings.save({
      id: randomUUID(), groupId, sourceAgentId: agentId, severity: 'warning',
      title: 'Engine', description: errorText(error), createdAt: new Date().toISOString(),
    });
    this.emit({ type: 'telemetry:warning', item });
  }

  private group(id: string) {
    const group = this.db.groups.get(id);
    if (!group) throw new Error('Chat group does not exist.');
    return group;
  }

  private createMessage(groupId: string, senderType: ChatMessage['senderType'], data: Partial<ChatMessage>) {
    return {
      id: randomUUID(), groupId, senderType, content: '', mentions: [], attachments: [],
      createdAt: new Date().toISOString(), ...data,
    };
  }

  private saveMessage(message: ChatMessage, preview = false) {
    this.db.transaction(() => {
      this.db.messages.save(message);
      if (preview) this.db.groups.save({
        ...this.group(message.groupId), lastMessagePreview: message.content.slice(0, 160), lastMessageAt: message.createdAt,
      });
    });
    this.emit({ type: 'message:upsert', message: { ...message } });
  }

  private notify(reason: 'agent_reply' | 'approval_required') {
    const options = this.db.notifications.get();
    if (options.enabled && (reason === 'agent_reply' ? options.notifyOnAgentReply : options.notifyOnApprovalNeeded)) {
      this.emit({ type: 'notify:sound', reason });
    }
  }

  private decidePlan(event: EventOf<'plan:decide'>) {
    const message = this.db.messages.forGroup(event.groupId).find(item => item.planProposal?.id === event.planId);
    if (message?.planProposal?.status !== 'pending') throw new Error('Plan is no longer awaiting a decision.');
    const approved = event.decision === 'approve';
    message.planProposal.status = approved ? 'approved' : 'revision_requested';
    const note = event.note?.trim() ? this.createMessage(event.groupId, 'user', { content: event.note }) : undefined;
    this.db.transaction(() => {
      this.db.groups.save({ ...this.group(event.groupId), planApproved: approved });
      this.db.messages.save(message);
      if (note) this.db.messages.save(note);
    });
    this.emit({ type: 'message:upsert', message });
    if (note) this.emit({ type: 'message:upsert', message: note });
  }

  private async test(config: ModelProviderConfig, emit: (event: EngineWsEvent) => void) {
    const start = performance.now();
    let error: string | undefined;
    try {
      await testModel(config);
    } catch (failure) {
      error = errorText(failure);
    }
    const latencyMs = Math.round(performance.now() - start);
    const saved = this.db.models.get(config.id);
    if (saved && saved.baseUrl === config.baseUrl && saved.modelId === config.modelId && saved.apiKey === config.apiKey) {
      this.db.models.save({ ...saved, lastTestStatus: error ? 'error' : 'ok', lastLatencyMs: latencyMs });
    }
    emit({ type: 'model:test_result', configId: config.id, ok: !error, latencyMs, ...(error ? { error } : {}) });
  }

  private async send(event: EventOf<'chat:send'>) {
    const group = this.group(event.groupId);
    if (this.active.has(group.id)) throw new Error('This group already has an active reply.');
    const input = this.createMessage(group.id, 'user', {
      content: event.content, mentions: event.mentions, attachments: event.attachments,
    });
    this.saveMessage(input, true);
    const run: { controller: AbortController; done?: Promise<void> } = { controller: new AbortController() };
    this.active.set(group.id, run);
    run.done = this.reply(group, input, run.controller.signal);
    try {
      await run.done;
    } finally {
      this.active.delete(group.id);
    }
  }

  private async reply(group: ChatGroup, input: ChatMessage, signal: AbortSignal) {
    const enabled = this.db.agents.list().filter(agent => agent.enabled);
    const mentions = new Set(input.mentions.map(mention => mention.toLowerCase()));
    const selected = enabled.filter(agent => mentions.has(agent.handle.toLowerCase()) || mentions.has(agent.id.toLowerCase()));
    const lead = enabled.find(agent => agent.role === 'lead') ?? enabled[0];
    const agents = mentions.size ? selected : lead ? [lead] : [];
    if (!agents.length) throw new Error('No enabled agent matched this message.');
    const attachments = input.attachments.map(attachment => loadAttachment(group, attachment));
    for (const agent of agents) {
      if (signal.aborted) break;
      const model = agent.modelConfigId ? this.db.models.get(agent.modelConfigId) : this.db.models.list()[0];
      if (!model) {
        this.warn(group.id, agent.id, new Error('Configure a model before calling this agent.'));
        continue;
      }
      try {
        await this.runAgent(group, input, agent, model, attachments, signal);
      } catch (error) {
        if (!signal.aborted) this.warn(group.id, agent.id, error);
      }
    }
  }

  private async runAgent(group: ChatGroup, input: ChatMessage, agent: AgentProfileConfig,
    model: ModelProviderConfig, attachments: LoadedAttachment[], signal: AbortSignal) {
    const research = agent.role === 'research' && agent.handle === '@research';
    const tools = [
      tool('list_dir', 'List a directory in the workspace. Use . for the root.', ['path']),
      tool('read_file', 'Read a UTF-8 file in the workspace.', ['path']),
      tool('write_file', 'Write a UTF-8 file in the workspace.', ['path', 'content']),
      tool('patch_file', 'Apply a unified diff to one workspace file.', ['path', 'patch']),
      tool('terminal', 'Run a shell command in the workspace with the current approval mode.', ['command']),
    ];
    if (research) tools.push(tool('web_research', 'Search the web or read a public documentation URL.', ['query']));
    if (agent.role === 'lead') tools.push(tool('propose_plan', 'Submit a plan for approval. Put each step on its own line.', ['title', 'steps']));
    const schemas = estimateTokens(JSON.stringify(tools));
    const fileTokens = attachments.reduce((count, part) => count + (part.type === 'text' ? estimateTokens(part.text) : 1024), 0);
    const context = this.context.prepare(group.id, agent, model, fileTokens, schemas, input.id);
    const messages: ProviderMessage[] = [{ role: 'system', content: agent.systemPrompt }];
    if (context.summary) messages.push({ role: 'user', content: `Earlier conversation summary:\n${context.summary}` });
    for (const past of context.messages) {
      if (past.id === input.id && attachments.length) {
        messages.push({ role: 'user', content: [{ type: 'text', text: input.content }, ...attachments] });
      } else if (past.content.trim()) {
        messages.push({ role: past.senderType === 'user' ? 'user' : 'assistant', content: past.content });
      }
    }
    const reply = this.createMessage(group.id, 'agent', { agentId: agent.id, isStreaming: true });
    const activityId = randomUUID();
    const activity = (status: 'idle' | 'thinking' | 'running_cmd' | 'researching' | 'coding', detail = '') => {
      this.emit({ type: 'telemetry:activity', item: {
        id: activityId, groupId: group.id, agentId: agent.id, status, detail, updatedAt: new Date().toISOString(),
      } });
    };
    this.saveMessage(reply);
    let extra = 0;
    try {
      for (let step = 0; step < 8; step++) {
        signal.throwIfAborted();
        activity('thinking');
        const maxTokens = Math.min(4096, context.maxCompletionTokens - extra);
        if (maxTokens < 32) throw new Error('Tool output exhausted the remaining model context.');
        const result = await complete(model, agent.reasoningLevel, messages, tools, maxTokens, signal, delta => {
          reply.content += delta;
          this.emit({ type: 'message:chunk', groupId: group.id, messageId: reply.id, delta });
        });
        const telemetry = { ...context.telemetry, usedTokens: context.telemetry.usedTokens + extra,
          activeContextTokens: context.telemetry.activeContextTokens + extra };
        this.context.recordCompletion(group.id, model, telemetry,
          result.content + (result.toolCalls.length ? JSON.stringify(result.toolCalls) : ''), result.usage);
        if (!result.toolCalls.length) {
          this.notify('agent_reply');
          return;
        }
        const message: ProviderMessage = { role: 'assistant', content: result.content || null, tool_calls: result.toolCalls };
        messages.push(message);
        extra += estimateTokens(JSON.stringify(message));
        for (const call of result.toolCalls) {
          signal.throwIfAborted();
          const { name } = call.function;
          if (!tools.some(item => item.function.name === name)) throw new Error('Model requested an unavailable tool.');
          activity(name === 'terminal' ? 'running_cmd' : name === 'web_research' ? 'researching' : 'coding', name);
          let value: unknown;
          try {
            value = await this.useTool(group.id, agent, name, JSON.parse(call.function.arguments), signal);
          } catch (error) {
            signal.throwIfAborted();
            value = { error: errorText(error) };
          }
          const outputLimit = Math.max(0, Math.min(12_000, Math.floor((context.maxCompletionTokens - extra - 128) / 4)));
          const serialized = JSON.stringify(value);
          const output = serialized.length > outputLimit ? `${serialized.slice(0, outputLimit)}… [truncated]` : serialized;
          const toolResult: ProviderMessage = { role: 'tool', tool_call_id: call.id, content: output };
          messages.push(toolResult);
          extra += estimateTokens(JSON.stringify(toolResult));
        }
      }
      throw new Error('Agent reached the tool-call limit.');
    } finally {
      reply.isStreaming = false;
      this.saveMessage(reply, Boolean(reply.content));
      activity('idle');
    }
  }

  private async useTool(groupId: string, agent: AgentProfileConfig, name: string, args: unknown, signal: AbortSignal) {
    const group = this.group(groupId);
    const sandbox = createFsSandbox(group);
    switch (name) {
      case 'list_dir': return sandbox.list_dir(pathArgument.parse(args).path);
      case 'read_file': return sandbox.read_file(pathArgument.parse(args).path);
      case 'write_file': {
        const { path, content } = pathArgument.extend({ content: z.string() }).parse(args);
        const diff = sandbox.write_file(path, content);
        this.saveMessage(this.createMessage(groupId, 'agent', { agentId: agent.id, fileDiffs: [diff] }));
        return diff;
      }
      case 'patch_file': {
        const { path, patch } = pathArgument.extend({ patch: z.string() }).parse(args);
        const diff = sandbox.patch_file(path, patch);
        this.saveMessage(this.createMessage(groupId, 'agent', { agentId: agent.id, fileDiffs: [diff] }));
        return diff;
      }
      case 'terminal': {
        const { command } = z.object({ command: z.string().min(1).max(4096) }).parse(args);
        const card = this.createMessage(groupId, 'agent', { agentId: agent.id });
        return this.terminal.run(group, command, execution => {
          card.terminalExecution = execution;
          this.saveMessage(card);
          if (execution.status === 'waiting_approval') this.notify('approval_required');
        });
      }
      case 'web_research': return webResearch(agent, z.object({ query: z.string() }).parse(args).query, signal);
      case 'propose_plan': {
        const { title, steps } = z.object({ title: z.string().min(1).max(200), steps: z.string().max(2000) }).parse(args);
        const items = steps.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 20);
        if (!items.length) throw new Error('Plan requires at least one step.');
        const planProposal = {
          id: randomUUID(), title, status: 'pending' as const,
          steps: items.map(step => ({ id: randomUUID(), title: step, assignedTo: agent.id, done: false })),
        };
        this.db.groups.save({ ...group, planApproved: false });
        this.saveMessage(this.createMessage(groupId, 'agent', { agentId: agent.id, planProposal }));
        return planProposal;
      }
      default: throw new Error('Unknown tool.');
    }
  }
}
