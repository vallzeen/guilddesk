import type {
  AgentProfileConfig, ChatGroup, ChatMessage, FileDiffSummary, ModelProviderConfig,
  UsageLogRecord, WarningNoteItem,
} from '../../shared/protocol.ts';

/** Adapter wajib mengembalikan snapshot, upsert berdasarkan id, dan menjaga urutan pesan. */
export interface RepositoryPort {
  getGroup(id: string): Promise<ChatGroup | undefined>;
  saveGroup(group: ChatGroup): Promise<void>;
  listMessages(groupId: string): Promise<ChatMessage[]>;
  saveMessage(message: ChatMessage): Promise<void>;
  listAgents(): Promise<AgentProfileConfig[]>;
  listModels(): Promise<ModelProviderConfig[]>;
  saveWarning(warning: WarningNoteItem): Promise<void>;
  saveUsage(usage: UsageLogRecord): Promise<void>;
}

export type ToolRequest =
  | { name: 'read_file'; path: string }
  | { name: 'write_file'; path: string; content: string }
  | { name: 'patch_file'; path: string; search: string; replace: string }
  | { name: 'run_terminal'; command: string };

export type ToolResult =
  | { kind: 'file'; content: string; fileDiffs?: FileDiffSummary[] }
  | { kind: 'terminal'; stdout: string; stderr: string; exitCode: number };

export interface ToolContext {
  groupId: string;
  cwd: string;
  signal: AbortSignal;
  execId?: string;
  onOutput: (stream: 'stdout' | 'stderr', chunk: string) => void;
}

/**
 * execute harus settle setelah semua efek samping selesai. Abort membunuh process tree,
 * menutup handle dan menghentikan writes. Adapter wajib sandbox OS/symlink/junction serta
 * command shell; validasi lexical orchestrator bukan sandbox terminal. Jangan fire-and-forget.
 */
export interface ToolPort {
  execute(request: ToolRequest, context: ToolContext): Promise<ToolResult>;
}

export interface FunctionMetadata {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ModelToolCall[];
  toolCallId?: string;
}

export interface ModelRequest {
  model: ModelProviderConfig;
  agent: AgentProfileConfig;
  messages: ModelMessage[];
  functions: FunctionMetadata[];
  signal: AbortSignal;
}

export interface ModelReply {
  content: string;
  toolCalls: ModelToolCall[];
  usage?: { promptTokens: number; completionTokens: number; reasoningTokens: number };
}

export interface ModelPort {
  complete(request: ModelRequest, onDelta: (delta: string) => void): Promise<ModelReply>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
