/** HANYA fixture pengujian; bukan database atau terminal produksi. */
import type {
  AgentProfileConfig, ChatGroup, ChatMessage, CoreAgentRole, ExecutionMode,
  ModelProviderConfig, UsageLogRecord, WarningNoteItem,
} from '../../shared/protocol.ts';
import type { ModelPort, ModelReply, ModelRequest, ModelToolCall, RepositoryPort, ToolContext, ToolPort, ToolRequest, ToolResult } from './ports.ts';
import { checkAbort } from './turnManager.ts';

export const CORE_ROLES: CoreAgentRole[] = ['lead', 'product', 'research', 'frontend', 'coder', 'security', 'reviewer'];

export class MemoryRepository implements RepositoryPort {
  private groups = new Map<string, ChatGroup>();
  private messages = new Map<string, ChatMessage>();
  private agents: AgentProfileConfig[];
  private models: ModelProviderConfig[];
  private warningItems: WarningNoteItem[] = [];
  private usageItems: UsageLogRecord[] = [];

  constructor(seed: { groups: ChatGroup[]; agents: AgentProfileConfig[]; models: ModelProviderConfig[]; messages?: ChatMessage[] }) {
    for (const group of seed.groups) this.groups.set(group.id, structuredClone(group));
    for (const message of seed.messages ?? []) this.messages.set(message.id, structuredClone(message));
    this.agents = structuredClone(seed.agents);
    this.models = structuredClone(seed.models);
  }
  async getGroup(id: string) { return structuredClone(this.groups.get(id)); }
  async saveGroup(group: ChatGroup) { this.groups.set(group.id, structuredClone(group)); }
  async listMessages(groupId: string) { return structuredClone([...this.messages.values()].filter((message) => message.groupId === groupId)); }
  async saveMessage(message: ChatMessage) { this.messages.set(message.id, structuredClone(message)); }
  async deleteMessage(_groupId: string, messageId: string) { this.messages.delete(messageId); }
  async listAgents() { return structuredClone(this.agents); }
  async listModels() { return structuredClone(this.models); }
  async saveWarning(item: WarningNoteItem) { this.warningItems.push(structuredClone(item)); }
  async saveUsage(item: UsageLogRecord) { this.usageItems.push(structuredClone(item)); }
  get warnings() { return structuredClone(this.warningItems); }
  get usage() { return structuredClone(this.usageItems); }
  setModels(models: ModelProviderConfig[]) { this.models = structuredClone(models); }
  setAgents(agents: AgentProfileConfig[]) { this.agents = structuredClone(agents); }
}

export class TestTools implements ToolPort {
  requests: { request: ToolRequest; context: ToolContext }[] = [];
  files = new Map<string, string>();
  terminalExitCode = 0;
  async execute(request: ToolRequest, context: ToolContext): Promise<ToolResult> {
    checkAbort(context.signal);
    this.requests.push({ request: structuredClone(request), context });
    if (request.name === 'run_terminal') {
      context.onOutput('stdout', 'test output\n');
      context.onOutput('stderr', this.terminalExitCode ? 'test failed\n' : '');
      return { kind: 'terminal', stdout: 'test output\n', stderr: this.terminalExitCode ? 'test failed\n' : '', exitCode: this.terminalExitCode };
    }
    if (request.name === 'list_files') return { kind: 'file', content: JSON.stringify([...this.files.keys()].map((name) => ({ name, type: 'file' }))) };
    if (request.name === 'read_file') return { kind: 'file', content: this.files.get(request.path) ?? 'fixture README' };
    if (request.name === 'search_text') return { kind: 'file', content: JSON.stringify({ matches: [], truncated: false }) };
    const previous = this.files.get(request.path);
    const content = request.name === 'write_file' ? request.content : (previous ?? '').replace(request.search, request.replace);
    this.files.set(request.path, content);
    return { kind: 'file', content, fileDiffs: [{ filePath: request.path, action: previous === undefined ? 'created' : 'modified', additions: 1, deletions: previous === undefined ? 0 : 1 }] };
  }
}

export function call(name: string, args: Record<string, unknown>): ModelToolCall {
  return { id: crypto.randomUUID(), name, arguments: JSON.stringify(args) };
}
export function reply(content = '', toolCalls: ModelToolCall[] = []): ModelReply { return { content, toolCalls }; }

/** Script deterministik; semua keputusan engine dan approval tetap memakai kode produksi. */
export class ScriptModel implements ModelPort {
  requests: ModelRequest[] = [];
  ui = false;
  writeCode = false;
  researchBeforePlan = false;
  private override?: (request: ModelRequest) => ModelReply | undefined;
  constructor(override?: (request: ModelRequest) => ModelReply | undefined) { this.override = override; }
  async complete(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply> {
    checkAbort(request.signal);
    this.requests.push({ ...request, messages: structuredClone(request.messages) });
    const custom = this.override?.(request);
    let result = custom;
    if (!result) {
      const phase = request.messages[0]?.content ?? '';
      const toolMessages = request.messages.filter((message) => message.role === 'tool');
      if (request.agent.role === 'product' && phase.includes('PHASE=planning')) {
        if (this.researchBeforePlan && !toolMessages.length) result = reply('', [call('request_research', { question: 'Periksa konteks revisi sebelum membuat plan.' })]);
        else if (!toolMessages.some((message) => message.content.includes('planId'))) result = reply('Rencana siap', [call('propose_plan', { title: 'Implementasi', steps: [{ title: 'Bangun fitur', assignedTo: 'coder' }] })]);
      } else if (request.agent.role === 'lead' && phase.includes('PHASE=execution') && !toolMessages.length) {
        result = reply('', [call('delegate_work', { ui: this.ui, validationCommands: ['node --test'] })]);
      } else if (request.agent.role === 'security' && !toolMessages.length) {
        result = reply('', [call('audit_findings', { findings: [{ severity: 'info', title: 'Audit selesai', description: 'Tidak ada temuan kritis pada fixture.' }] })]);
      } else if (this.writeCode && ['frontend', 'coder'].includes(request.agent.role) && phase.includes('PHASE=execution') && !toolMessages.length) {
        result = reply('', [call('write_file', { path: 'app.txt', content: 'implemented' })]);
      }
    }
    result ??= reply('Selesai');
    if (result.content) onDelta(result.content);
    return result;
  }
}

export function fixtures(mode: ExecutionMode = 'auto') {
  const agents: AgentProfileConfig[] = CORE_ROLES.map((role) => ({
    id: role, role, handle: role, displayName: role, accentColor: '#000000', systemPrompt: '',
    modelConfigId: 'm', reasoningLevel: 'off', enabled: true,
  }));
  const models: ModelProviderConfig[] = [{ id: 'm', label: 'Test model', baseUrl: 'https://example.invalid', apiKey: 'TEST-ONLY', modelId: 'fixture', supportedReasoning: ['off'], contextWindow: 10000 }];
  const group: ChatGroup = { id: 'g', name: 'Test', directoryPath: 'C:\\work\\guild', initials: 'T', gradientClass: '', lastMessagePreview: '', lastMessageAt: '', unreadCount: 0, executionMode: mode, planApproved: false };
  const repository = new MemoryRepository({ groups: [group, { ...group, id: 'other' }], agents, models });
  return { repository, tools: new TestTools(), agents, models, group };
}
