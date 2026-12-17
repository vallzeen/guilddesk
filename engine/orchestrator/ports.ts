import path from 'node:path';
import type {
  AgentProfileConfig, AttachmentItem, ChatGroup, ChatMessage, FileDiffSummary, ModelProviderConfig,
  UsageLogRecord, WarningNoteItem,
} from '../../shared/protocol.ts';
import type { EngineDatabase } from '../db/index.ts';
import { loadAttachment, type LoadedAttachment } from '../tools/attachmentLoader.ts';
import type { ContextManager } from '../tools/contextManager.ts';
import { createFsSandbox } from '../tools/fsSandbox.ts';
import type { SearchTextOptions } from '../tools/fsSandbox.ts';
import type { TerminalRunner } from '../tools/terminalRunner.ts';
import { webResearch } from '../tools/webResearchTool.ts';

/** Adapter wajib mengembalikan snapshot, upsert berdasarkan id, dan menjaga urutan pesan. */
export interface RepositoryPort {
  getGroup(id: string): Promise<ChatGroup | undefined>;
  saveGroup(group: ChatGroup): Promise<void>;
  listMessages(groupId: string): Promise<ChatMessage[]>;
  saveMessage(message: ChatMessage): Promise<void>;
  deleteMessage?(groupId: string, messageId: string): Promise<void>;
  listAgents(): Promise<AgentProfileConfig[]>;
  listModels(): Promise<ModelProviderConfig[]>;
  saveWarning(warning: WarningNoteItem): Promise<void>;
  saveUsage(usage: UsageLogRecord): Promise<void>;
  compactContext?(groupId: string, agentId?: string): Promise<void>;
}

export type ToolRequest =
  | { name: 'list_files'; path: string }
  | { name: 'read_file'; path: string }
  | ({ name: 'search_text' } & SearchTextOptions)
  | { name: 'write_file'; path: string; content: string }
  | { name: 'patch_file'; path: string; search: string; replace: string }
  | { name: 'run_terminal'; command: string };

export type ToolResult =
  | { kind: 'file'; content: string; fileDiffs?: FileDiffSummary[] }
  | { kind: 'terminal'; stdout: string; stderr: string; exitCode: number; hint?: string };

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

export function createSqliteRepositoryPort(
  db: EngineDatabase,
  contextManager?: ContextManager,
): RepositoryPort {
  return {
    async getGroup(id: string) {
      const group = db.groups.get(id);
      return group ? structuredClone(group) : undefined;
    },
    async saveGroup(group: ChatGroup) {
      db.groups.save(structuredClone(group));
    },
    async listMessages(groupId: string) {
      return structuredClone(db.messages.forGroup(groupId));
    },
    async saveMessage(message: ChatMessage) {
      db.messages.save(structuredClone(message));
    },
    async deleteMessage(_groupId: string, messageId: string) {
      db.messages.delete(messageId);
    },
    async listAgents() {
      return structuredClone(db.agents.list());
    },
    async listModels() {
      return structuredClone(db.models.list());
    },
    async saveWarning(warning: WarningNoteItem) {
      db.warnings.save(structuredClone(warning));
    },
    async saveUsage(usage: UsageLogRecord) {
      db.usage.save(structuredClone(usage));
    },
    ...(contextManager
      ? {
          async compactContext(groupId: string, agentId?: string) {
            contextManager.compactContext(groupId, agentId);
          },
        }
      : {}),
  };
}

export interface WorkspaceToolAdapterOptions {
  db: EngineDatabase;
  terminal: TerminalRunner;
  contextManager: ContextManager;
}

export interface WorkspaceToolAdapter extends ToolPort {
  loadAttachments(group: ChatGroup, attachments: AttachmentItem[]): LoadedAttachment[];
  research(agent: Pick<AgentProfileConfig, 'role' | 'handle'>, queryOrUrl: string, signal?: AbortSignal): Promise<unknown>;
  contextManager: ContextManager;
}

export function createWorkspaceToolPort(options: WorkspaceToolAdapterOptions): WorkspaceToolAdapter {
  const { terminal, contextManager } = options;

  return {
    contextManager,
    loadAttachments(group: ChatGroup, attachments: AttachmentItem[]): LoadedAttachment[] {
      return attachments.map((attachment) => loadAttachment(group, attachment));
    },
    research(agent: Pick<AgentProfileConfig, 'role' | 'handle'>, queryOrUrl: string, signal?: AbortSignal) {
      return webResearch(agent, queryOrUrl, signal);
    },
    async execute(request: ToolRequest, context: ToolContext): Promise<ToolResult> {
      if (context.signal.aborted) {
        throw new DOMException('Turn stopped', 'AbortError');
      }
      const sandbox = createFsSandbox({ directoryPath: context.cwd });
      switch (request.name) {
        case 'list_files': {
          const relPath = path.relative(context.cwd, request.path) || '.';
          const entries = sandbox.list_files(relPath);
          return {
            kind: 'file',
            content: JSON.stringify(entries),
          };
        }
        case 'read_file': {
          const relPath = path.relative(context.cwd, request.path) || request.path;
          const content = sandbox.read_file(relPath);
          return { kind: 'file', content };
        }
        case 'search_text': {
          return { kind: 'file', content: JSON.stringify(sandbox.search_text(request)) };
        }
        case 'write_file': {
          const relPath = path.relative(context.cwd, request.path) || request.path;
          const diff = sandbox.write_file(relPath, request.content);
          return { kind: 'file', content: `Wrote ${diff.filePath}`, fileDiffs: [diff] };
        }
        case 'patch_file': {
          const relPath = path.relative(context.cwd, request.path) || request.path;
          const previous = sandbox.read_file(relPath);
          const index = previous.indexOf(request.search);
          if (index === -1) {
            throw new Error('Search text not found in target file.');
          }
          const updated =
            previous.slice(0, index) +
            request.replace +
            previous.slice(index + request.search.length);
          const diff = sandbox.write_file(relPath, updated);
          return { kind: 'file', content: `Patched ${diff.filePath}`, fileDiffs: [diff] };
        }
        case 'run_terminal': {
          const result = await terminal.executeImmediate(context.cwd, request.command, {
            signal: context.signal,
            onOutput: context.onOutput,
          });
          return {
            kind: 'terminal',
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode: result.exitCode,
          };
        }
      }
    },
  };
}
