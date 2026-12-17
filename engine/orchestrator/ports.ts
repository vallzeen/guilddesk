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
import { OrchestratorError } from './toolPolicy.ts';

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
  /** Asal pengguna asli; role user juga dipakai untuk catatan dan pesan rekan agent. */
  isUserInput?: boolean;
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
          if (!request.search.trim()) throw new OrchestratorError('Invalid argument: search', 'invalid_arguments');
          let previous: string;
          try { previous = sandbox.read_file(relPath); } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ENOENT' || (error instanceof Error && error.message === 'File not found in workspace')) {
              throw new OrchestratorError(`patch_file: file tidak ditemukan (ENOENT): ${relPath}. Gunakan list_files lalu read_file.`, 'file_not_found');
            }
            throw error;
          }
          const normalized = previous.replace(/\r\n/g, '\n');
          const search = request.search.replace(/\r\n/g, '\n');
          const index = normalized.indexOf(search);
          const hint = `baris file: ${normalized.split('\n').length}; baris target: ${search.split('\n').length}. Gunakan read_file ulang dan sertakan konteks unik.`;
          if (index === -1) {
            throw new OrchestratorError(`patch_file: target tidak ditemukan; ${hint}`, 'target_not_found');
          }
          let count = 0;
          for (let start = index; start !== -1; start = normalized.indexOf(search, start + 1)) count++;
          if (count > 1) throw new OrchestratorError(`patch_file: target cocok di ${count} lokasi; ${hint}`, 'ambiguous_match');
          // Offset asli menjaga line ending di bagian file yang tidak diganti.
          const originalOffset = (offset: number) => {
            let cursor = 0;
            for (let i = 0; i < offset; i++, cursor++) {
              if (previous[cursor] === '\r' && previous[cursor + 1] === '\n') cursor++;
            }
            return cursor;
          };
          const ending = previous.includes('\r\n') ? '\r\n' : '\n';
          const updated = previous.slice(0, originalOffset(index)) + request.replace.replace(/\r\n/g, '\n').replace(/\n/g, ending) + previous.slice(originalOffset(index + search.length));
          let diff: FileDiffSummary;
          try { diff = sandbox.write_file(relPath, updated); } catch (error) {
            throw new OrchestratorError(`patch_file: gagal menyimpan ${relPath} (${(error as NodeJS.ErrnoException).code ?? 'IO_ERROR'}): ${error instanceof Error ? error.message : String(error)}. Baca ulang dengan read_file sebelum mencoba lagi.`, 'fs_write_error');
          }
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
