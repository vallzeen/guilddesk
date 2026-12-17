import { randomUUID } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  AgentProfileConfig, ChatGroup, ChatMessage, ClientWsEvent, CoreAgentRole, EngineWsEvent,
  FileDiffSummary, ModelProviderConfig, PlanProposal, TerminalExecution, WarningNoteItem,
} from '../../shared/protocol.ts';
import type { ModelMessage, ModelPort, RepositoryPort, ToolPort, ToolRequest, ToolResult } from './ports.ts';
import { isRecord } from './ports.ts';
import { OpenAiStreamer, ProviderStreamError, resolveApiProtocol } from './openAiStream.ts';
import { abortError, checkAbort, TurnManager } from './turnManager.ts';
import { argumentsObject, CANONICAL_ROLES, functionsFor, groupDirectory, OrchestratorError, parseTool, scopedPath, text, toolAllowed } from './toolPolicy.ts';
import type { Phase } from './toolPolicy.ts';
import { terminalEnvironmentContext, terminalFailureHint } from '../tools/terminalRunner.ts';
import { modelTokens, prepareModelContext, redactDiagnostic } from './modelContext.ts';
import { estimateTokens } from '../tools/contextManager.ts';

export interface GuildEngineOptions {
  repository: RepositoryPort;
  tools: ToolPort;
  emit: (event: EngineWsEvent) => void;
  model?: ModelPort;
  turns?: TurnManager;
  maxToolRounds?: number;
  maxToolSteps?: number;
  maxRepeatedToolFailures?: number;
}

interface Flow {
  groupId: string;
  signal: AbortSignal;
  diffs: FileDiffSummary[];
  terminals: TerminalExecution[];
  terminalRejected: boolean;
}
interface Delegation { ui: boolean; validationCommands: string[] }
interface AgentOutcome {
  content: string;
  delegation?: Delegation;
  audited: boolean;
  auditToolRejected?: boolean;
  proposedPlan?: boolean;
  handoffTarget?: string;
}
interface TerminalWaiter { execId: string; decide: (approved: boolean) => void }
interface CachedFileRead { mtimeMs: number; size: number; readAt: number; contentLength: number }

export const MAX_HANDOFF_HOPS = 8;
export const MAX_REPAIR_CYCLES = 2;
const READ_CACHE_TTL_MS = 10 * 60_000;
const STANDALONE_HANDOFF_REGEX =
  /^(?:[>*•\-]\s*)*(?:\*\*|__|`)?NEXT:\s*(USER|@?[\p{L}\p{N}_-]+)(?:\*\*|__|`)?\.?\s*$/iu;
const INLINE_HANDOFF_REGEX =
  /^(.*?)(?:\s*(?:->|→|\||—|–|;)\s*|\s+)(?:\*\*|__|`)?NEXT:\s*(USER|@?[\p{L}\p{N}_-]+)(?:\*\*|__|`)?\.?\s*$/iu;

export function parseDirectHandoff(content: string): { target: string; cleanedContent: string } | undefined {
  const lines = content.split(/\r?\n/);
  // Track fenced code blocks so NEXT: inside ``` ... ``` is never matched.
  const insideCodeBlock: boolean[] = new Array(lines.length).fill(false);
  let inFence = false;
  let fenceChar = '';
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        insideCodeBlock[i] = true;
      } else if (ch === fenceChar) {
        insideCodeBlock[i] = true;
        inFence = false;
        fenceChar = '';
      } else {
        insideCodeBlock[i] = true;
      }
    } else {
      insideCodeBlock[i] = inFence;
    }
  }

  // Inspect only the last 1-2 non-empty lines outside code blocks.
  const candidateIndices: number[] = [];
  for (let i = lines.length - 1; i >= 0 && candidateIndices.length < 2; i -= 1) {
    if (!lines[i]!.trim()) continue;
    if (insideCodeBlock[i]) break;
    candidateIndices.push(i);
  }

  for (const idx of candidateIndices) {
    const trimmed = lines[idx]!.trim();
    const standalone = STANDALONE_HANDOFF_REGEX.exec(trimmed);
    if (standalone) {
      const rawTarget = standalone[1]!.trim();
      const nextLines = [...lines];
      nextLines.splice(idx, 1);
      const cleanedContent = nextLines.join('\n').trimEnd();
      return {
        target: rawTarget.toUpperCase() === 'USER' ? 'USER' : rawTarget.replace(/^@/, '').toLowerCase(),
        cleanedContent,
      };
    }

    const inline = INLINE_HANDOFF_REGEX.exec(trimmed);
    if (inline) {
      const prefix = inline[1]!.trimEnd();
      const rawTarget = inline[2]!.trim();
      const nextLines = [...lines];
      if (prefix) nextLines[idx] = prefix;
      else nextLines.splice(idx, 1);
      const cleanedContent = nextLines.join('\n').trimEnd();
      return {
        target: rawTarget.toUpperCase() === 'USER' ? 'USER' : rawTarget.replace(/^@/, '').toLowerCase(),
        cleanedContent,
      };
    }
  }
  return undefined;
}

export interface ParsedSecurityAudit {
  recognized: boolean;
  status: 'safe' | 'needs_fix' | 'unknown';
  findings: Array<{ severity: WarningNoteItem['severity']; title: string; description: string }>;
}

export function parseSecurityAuditOutput(content: string): ParsedSecurityAudit {
  const trimmed = content.trim();
  if (!trimmed) {
    return { recognized: false, status: 'unknown', findings: [] };
  }

  // 1. Try structured JSON (direct or inside fenced json block)
  const jsonMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const jsonCandidate = jsonMatch ? jsonMatch[1]!.trim() : (trimmed.startsWith('{') ? trimmed : '');
  if (jsonCandidate) {
    try {
      const parsed: unknown = JSON.parse(jsonCandidate);
      if (isRecord(parsed) && Array.isArray(parsed.findings)) {
        const findings: ParsedSecurityAudit['findings'] = [];
        for (const entry of parsed.findings) {
          if (!isRecord(entry)) continue;
          const sevRaw = typeof entry.severity === 'string' ? entry.severity.toLowerCase() : 'info';
          const severity: WarningNoteItem['severity'] =
            sevRaw === 'critical' || sevRaw === 'kritis'
              ? 'critical'
              : sevRaw === 'warning' || sevRaw === 'high' || sevRaw === 'tinggi' || sevRaw === 'medium' || sevRaw === 'sedang'
                ? 'warning'
                : 'info';
          const title = typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : 'Catatan Keamanan';
          const description = typeof entry.description === 'string' && entry.description.trim() ? entry.description.trim() : title;
          findings.push({ severity, title, description });
        }
        const statusStr = typeof parsed.status === 'string' ? parsed.status.toLowerCase() : '';
        const hasBlocking = findings.some((f) => f.severity === 'critical' || f.severity === 'warning');
        const status = statusStr.includes('perbaikan') || statusStr.includes('fail') || hasBlocking ? 'needs_fix' : 'safe';
        return { recognized: true, status, findings };
      }
    } catch {
      // Not valid JSON; continue to Markdown/text parser
    }
  }

  // 2. Indonesian / English Markdown Audit Parser
  const cleanText = trimmed.replace(/\*\*|__/g, '');
  let recognized = false;
  let status: ParsedSecurityAudit['status'] = 'unknown';

  const statusLineMatch = /STATUS\s+AUDIT\s*:\s*\[?\s*([^\]\n→\->|]+?)\s*\]?(?=\s*(?:->|→|\||$|\n))/i.exec(cleanText);
  if (statusLineMatch) {
    recognized = true;
    const rawStatus = statusLineMatch[1]!.trim().toLowerCase();
    if (/perlu\s+perbaikan|tidak\s+aman|gagal|fail|blocked/i.test(rawStatus)) {
      status = 'needs_fix';
    } else if (/aman|lulus|pass|ok|bersih/i.test(rawStatus)) {
      status = 'safe';
    }
  }

  const safePhraseRegex =
    /(?:tidak\s+ditemukan\s+celah\s+keamanan|tidak\s+ada\s+temuan\s+(?:kritis|tinggi|sedang)|tidak\s+menghalangi\s+status\s+aman|aman\s+untuk\s+lanjut|siap\s+lanjut\s+ke\s+tahap\s+review|no\s+(?:critical|high|security)\s+(?:issues|findings|vulnerabilities))/i;
  if (safePhraseRegex.test(cleanText)) {
    recognized = true;
    if (status === 'unknown') status = 'safe';
  }

  if (/TEMUAN\s*(?:&|DAN)?\s*SARAN\s+PERBAIKAN/i.test(cleanText)) {
    recognized = true;
  }

  // Extract bullet findings with severity tags (Kritis / Tinggi / Sedang / Rendah / Info)
  const findings: ParsedSecurityAudit['findings'] = [];
  for (const rawLine of cleanText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/^(?:[-*•]|\d+[.)])\s+/.test(line)) continue;
    const sevMatch = /\b(kritis|critical|tinggi|high|sedang|medium|rendah|low|info|informasional)\b/i.exec(line);
    if (!sevMatch) continue;
    if (/tidak\s+ada\s+temuan/i.test(line)) continue;
    const sevWord = sevMatch[1]!.toLowerCase();
    const severity: WarningNoteItem['severity'] =
      sevWord === 'kritis' || sevWord === 'critical'
        ? 'critical'
        : sevWord === 'tinggi' || sevWord === 'high' || sevWord === 'sedang' || sevWord === 'medium'
          ? 'warning'
          : 'info';
    const stripped = line.replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim();
    const colonIdx = stripped.indexOf(':');
    const title = colonIdx > 0 && colonIdx < 80 ? stripped.slice(0, colonIdx).trim() : `Temuan ${sevMatch[1]}`;
    const description = colonIdx > 0 && colonIdx < 80 ? stripped.slice(colonIdx + 1).trim() || stripped : stripped;
    findings.push({ severity, title, description });
    recognized = true;
  }

  if (status === 'unknown' && recognized) {
    status = findings.some((f) => f.severity === 'critical' || f.severity === 'warning') ? 'needs_fix' : 'safe';
  }

  return { recognized, status, findings };
}

/** Text mention hanya memilih agent; isi balasan agent tidak pernah menjadi router. */
export function routeMentions(content: string, mentions: string[], agents: AgentProfileConfig[]): AgentProfileConfig[] {
  const tokens = [...content.matchAll(/@([\p{L}\p{N}_-]+)/gu)].map((match) => match[1]!.toLowerCase());
  tokens.push(...mentions.map((mention) => mention.replace(/^@/, '').toLowerCase()));
  const result: AgentProfileConfig[] = [];
  const add = (agent: AgentProfileConfig) => {
    if (agent.enabled && !result.some((previous) => previous.id === agent.id)) result.push(agent);
  };
  const addRole = (role: string) => {
    const matches = agents.filter((agent) => agent.enabled && agent.role === role);
    if (matches.length > 1 && role !== 'custom') throw new OrchestratorError(`Duplicate enabled core role: ${role}`);
    matches.forEach(add);
  };
  for (const token of tokens) {
    if (token === 'all') {
      for (const role of CANONICAL_ROLES) addRole(role);
    } else {
      // Handle eksplisit mempunyai prioritas; role dapat menunjuk profil dengan handle lain.
      const byHandle = agents.find((agent) => agent.enabled && agent.handle.replace(/^@/, '').toLowerCase() === token);
      if (byHandle) add(byHandle);
      else addRole(token);
    }
  }
  return result;
}

const AGENT_PREFIX_REGEX = /^\[(lead|product|research|frontend|coder|security|reviewer)\]\s*/i;
const THINK_BLOCK_REGEX = /<think>[\s\S]*?<\/think>\s*/gi;
const META_REASONING_PREFIX_REGEX =
  /^(?:thinking process:|let(?:'s| me) (?:think|respond|reply|see|check)|the user (?:is|just|said|greeted)|i (?:should|need to|will) (?:respond|reply|greet)|okay,\s*(?:the user|let's)|alright,\s*(?:the user|let's))[^\n]*(?:\n[^\n]+)*\n\n+/i;
const TASK_ACTION_KEYWORDS =
  /\b(buat|bikin|ubah|edit|hapus|perbaiki|fix|cek|periksa|audit|review|analisis|cari|riset|research|baca|tulis|jalankan|run|build|deploy|install|refactor|implement|kode|code|file|bug|error|fitur|plan|rencana|ui|api|cli|db|sql|tambah|update|jelaskan|explain|design|desain|perluas|lanjut|lanjutkan|kerjakan|terminal|bantu|tolong|migrasi|integrasi|setup|config|konfigurasi|setuju|acc|izinkan|eksekusi|gas|gaskeun|approve|approved)\b/i;
const EXPLICIT_APPROVAL_REGEX =
  /\b(setuju|acc|lanjut\s+buat|saya\s+izinkan|izinkan|eksekusi|gas|gaskeun|buat\s+langsung|langsung\s+buat|mulai\s+coding|mulai\s+kerjakan|kerjakan\s+sekarang|oke\s+(?:lanjut|buat|gas|kerjakan|eksekusi)|ok\s+(?:lanjut|buat|gas|kerjakan|eksekusi)|approve|approved)\b/i;

export function isExplicitUserApproval(content: string): boolean {
  const withoutMentions = content.replace(/@[\p{L}\p{N}_-]+/gu, ' ').trim();
  if (!withoutMentions) return false;
  return EXPLICIT_APPROVAL_REGEX.test(withoutMentions);
}
const DIRECT_GREETING_REGEX =
  /^(?:halo+|hai+|hi+|hello+|hey+|helo+|p|ping|tes+|test+|pagi|selamat pagi|siang|selamat siang|sore|selamat sore|malam|selamat malam|apa kabar|kabarmu|gimana kabar|yo|oy|oi|assalamualaikum|salam|permisi|bro|guys|tim|semua)(?:\s+(?:semua|tim|guys|bro|kak|bang|min|teman-teman|disini|di sini|ya|dong))?$/i;
const NOISE_MESSAGE_REGEX =
  /^(?:Gagal merespons:|Operation failed|Turn stopped by user\.|Tool [^:]+:\s*\{"error":)/i;
const REFUSAL_MESSAGE_REGEX =
  /(?:I cannot (?:pretend|roleplay|adopt|impersonate)|as an AI (?:language model|assistant),?\s*I (?:cannot|don't)|saya tidak dapat berpura-pura)/i;

export function isConversationalGreeting(content: string): boolean {
  const withoutMentions = content.replace(/@[\p{L}\p{N}_-]+/gu, ' ');
  const cleaned = withoutMentions.replace(/[!?.,;:~]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!cleaned) return true;
  if (DIRECT_GREETING_REGEX.test(cleaned)) return true;
  const words = cleaned.split(' ').filter(Boolean);
  if (words.length < 6 && !TASK_ACTION_KEYWORDS.test(cleaned)) {
    return true;
  }
  return false;
}

export function stripAgentPrefix(text: string): string {
  return text.replace(AGENT_PREFIX_REGEX, '');
}

export function sanitizeModelOutput(text: string): string {
  let cleaned = text.replace(THINK_BLOCK_REGEX, '');
  if (/<think>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<think>[\s\S]*$/i, '');
  }
  cleaned = cleaned.trimStart();
  if (META_REASONING_PREFIX_REGEX.test(cleaned)) {
    const stripped = cleaned.replace(META_REASONING_PREFIX_REGEX, '').trimStart();
    if (stripped) cleaned = stripped;
  }
  return stripAgentPrefix(cleaned);
}

function buildHistoryMessages(
  history: ChatMessage[],
  currentAgent: AgentProfileConfig,
  agentsById: Map<string, AgentProfileConfig>,
): ModelMessage[] {
  const result: ModelMessage[] = [];
  for (const item of history) {
    if (item.isStreaming || (item.senderType !== 'user' && (item.toolLog || /^Tool\s+[\w.-]+:/.test(item.content)))) continue;
    const rawContent = item.content.trim();
    if (!rawContent && !item.planProposal && !item.terminalExecution) continue;
    if (NOISE_MESSAGE_REGEX.test(rawContent) || REFUSAL_MESSAGE_REGEX.test(rawContent)) continue;

    let body = rawContent;
    if (item.planProposal) body += `${body ? '\n' : ''}Plan: ${JSON.stringify(item.planProposal)}`;
    if (item.terminalExecution) body += `${body ? '\n' : ''}Terminal: ${JSON.stringify(item.terminalExecution)}`;

    let role: 'user' | 'assistant';
    let formatted: string;
    if (item.senderType === 'user') {
      role = 'user';
      formatted = body;
    } else if (item.senderType === 'agent' && item.agentId === currentAgent.id) {
      role = 'assistant';
      formatted = body;
    } else if (item.senderType === 'agent') {
      const peer = item.agentId ? agentsById.get(item.agentId) : undefined;
      const peerName = peer?.displayName ?? item.agentId ?? 'Agent';
      role = 'user';
      formatted = `Rekan tim (${peerName}): ${body}`;
    } else {
      role = 'user';
      formatted = `Catatan sesi: ${body}`;
    }

    const prev = result.at(-1);
    if (prev && prev.role === role && item.senderType !== 'user') {
      prev.content = `${prev.content}\n\n${formatted}`;
    } else {
      result.push({ role, content: formatted, isUserInput: item.senderType === 'user' });
    }
  }
  return result;
}

function delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function readWorkspaceSummary(directoryPath: string): string | undefined {
  try {
    const entries = readdirSync(directoryPath, { withFileTypes: true })
      .filter((entry) => entry.name !== '.git' && entry.name !== 'node_modules')
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .sort((a, b) => a.localeCompare(b));
    if (entries.length === 0) {
      return 'Status Workspace: Direktori proyek saat ini masih KOSONG (belum ada file). Jangan panggil read_file sebelum file dibuat.';
    }
    const listed = entries.slice(0, 30);
    const suffix = entries.length > 30 ? `, ... (+${entries.length - 30} lainnya)` : '';
    return `Status Workspace: Berkas di root proyek -> ${listed.join(', ')}${suffix}.`;
  } catch {
    return undefined;
  }
}

function summarizeToolLog(toolName: string, rawArgs: string, result: unknown): string {
  let target: string | undefined;
  try {
    const parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
    if (typeof parsedArgs.path === 'string' && parsedArgs.path.trim()) {
      target = parsedArgs.path.trim();
    } else if (typeof parsedArgs.command === 'string' && parsedArgs.command.trim()) {
      target = parsedArgs.command.trim().slice(0, 80);
    } else if (typeof parsedArgs.question === 'string' && parsedArgs.question.trim()) {
      target = parsedArgs.question.trim().slice(0, 80);
    } else if (typeof parsedArgs.title === 'string' && parsedArgs.title.trim()) {
      target = parsedArgs.title.trim().slice(0, 80);
    }
  } catch {
    // ignore malformed args
  }

  const summary: Record<string, unknown> = {
    tool: toolName,
    ...(target ? { target } : {}),
  };

  if (isRecord(result)) {
    if (typeof result.error === 'string') {
      summary.status = 'error';
      summary.error = result.error;
    } else if (result.rejected === true) {
      summary.status = 'rejected';
    } else {
      summary.status = 'ok';
      if (toolName === 'write_file' || toolName === 'patch_file') {
        let totalLines = 0;
        let additions = 0;
        let deletions = 0;
        if (Array.isArray(result.fileDiffs) && result.fileDiffs.length > 0) {
          summary.fileDiffs = result.fileDiffs;
          for (const d of result.fileDiffs) {
            if (isRecord(d)) {
              if (typeof d.additions === 'number') additions += d.additions;
              if (typeof d.deletions === 'number') deletions += d.deletions;
            }
          }
          totalLines = additions + deletions;
        } else {
          try {
            const parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
            if (typeof parsedArgs.content === 'string') {
              totalLines = parsedArgs.content.split(/\r?\n/).length;
            }
          } catch {
            // ignore
          }
        }
        if (totalLines > 0) summary.lines = totalLines;
        if (additions > 0) summary.additions = additions;
        if (deletions > 0) summary.deletions = deletions;
      } else if (typeof result.content === 'string') {
        const maxPreview = 600;
        summary.preview = result.content.length > maxPreview
          ? `${result.content.slice(0, maxPreview)}\n… (${result.content.length} karakter)`
          : result.content;
      } else if (typeof result.stdout === 'string' || typeof result.stderr === 'string') {
        summary.exitCode = result.exitCode;
        const out = [result.stdout, result.stderr].filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join('\n');
        if (out) {
          summary.preview = out.length > 600 ? `${out.slice(0, 600)}\n…` : out;
        }
      } else if (typeof result.planId === 'string') {
        summary.planId = result.planId;
      } else if (typeof result.research === 'string') {
        summary.preview = result.research.slice(0, 600);
      }
      if (toolName !== 'write_file' && toolName !== 'patch_file' && Array.isArray(result.fileDiffs) && result.fileDiffs.length > 0) {
        summary.fileDiffs = result.fileDiffs;
      }
    }
  } else {
    summary.status = 'ok';
  }

  return `Tool ${toolName}: ${JSON.stringify(summary)}`;
}

function safeError(error: unknown): string {
  if (error instanceof OrchestratorError) return error.message;
  if (error instanceof ProviderStreamError) return `Gagal merespons: ${error.message}`;
  return 'Operation failed; check the local adapter configuration.';
}

export class GuildEngine {
  readonly turns: TurnManager;
  private repository: RepositoryPort;
  private tools: ToolPort;
  private model: ModelPort;
  private emitter: (event: EngineWsEvent) => void;
  private maxToolRounds: number;
  private maxRepeatedToolFailures: number;
  private terminalWaiters = new Map<string, TerminalWaiter>();
  private readFileCache = new Map<string, Map<string, CachedFileRead>>();

  constructor(options: GuildEngineOptions) {
    this.repository = options.repository;
    this.tools = options.tools;
    this.model = options.model ?? new OpenAiStreamer();
    this.emitter = options.emit;
    this.turns = options.turns ?? new TurnManager();
    this.maxToolRounds = options.maxToolSteps ?? options.maxToolRounds ?? 18;
    this.maxRepeatedToolFailures = options.maxRepeatedToolFailures ?? 3;
    if (!Number.isInteger(this.maxToolRounds) || this.maxToolRounds < 1 || this.maxToolRounds > 32) throw new OrchestratorError('Invalid tool round limit');
    if (!Number.isInteger(this.maxRepeatedToolFailures) || this.maxRepeatedToolFailures < 1) throw new OrchestratorError('Invalid repeated failure limit');
  }

  async handle(event: ClientWsEvent): Promise<void> {
    // Control events tidak boleh menunggu giliran yang sedang menunggu approval/IO.
    if (event.type === 'chat:stop') { this.turns.stop(event.groupId); return; }
    if (event.type === 'chat:clear' || event.type === 'group:delete') {
      this.readFileCache.delete(event.groupId);
      return;
    }
    if (event.type === 'terminal:decide') {
      const waiter = this.terminalWaiters.get(event.groupId);
      if (!waiter || waiter.execId !== event.execId) throw new OrchestratorError('Terminal approval is stale or belongs to another group');
      this.terminalWaiters.delete(event.groupId);
      waiter.decide(event.decision === 'approve');
      return;
    }
    if (event.type === 'model:test') {
      await this.testModel(event.config);
      return;
    }
    await this.turns.run(event.groupId, async ({ signal }) => {
      const flow: Flow = { groupId: event.groupId, signal, diffs: [], terminals: [], terminalRejected: false };
      const isRun = event.type === 'chat:send' || event.type === 'plan:decide';
      try {
        const group = await this.group(flow.groupId);
        if (isRun) await this.runStatus(flow.groupId, 'running');
        checkAbort(signal);
        if (event.type === 'chat:send') {
          await this.send(flow, event);
        } else if (event.type === 'plan:decide') {
          await this.decidePlan(flow, event);
        } else if (event.type === 'group:set_mode') {
          group.executionMode = event.mode;
          await this.repository.saveGroup(group);
        } else if (event.type === 'context:compact') {
          if (this.repository.compactContext) {
            await this.repository.compactContext(event.groupId, event.agentId);
          } else {
            // Kompaksi destruktif tidak diasumsikan tersedia pada kontrak repository.
            throw new OrchestratorError('Context compaction requires an explicit repository adapter');
          }
        }
        checkAbort(signal);
        if (event.type === 'chat:send' || event.type === 'plan:decide') this.emit({ type: 'notify:sound', reason: 'agent_reply' });
      } catch (error) {
        const message = signal.aborted ? 'Turn stopped by user.' : safeError(error);
        const item = this.message(flow.groupId, message);
        item.fatal = !signal.aborted;
        if (signal.aborted) item.toolLog = { tool: 'run', status: 'info', detail: message };
        await this.upsert(item);
        if (signal.aborted) throw abortError();
        throw new OrchestratorError(message);
      } finally {
        if (isRun) await this.runStatus(flow.groupId, signal.aborted ? 'stopped' : 'idle');
      }
    });
  }

  clearGroupCache(groupId: string): void {
    this.readFileCache.delete(groupId);
  }

  private emit(event: EngineWsEvent): void { this.emitter(structuredClone(event)); }

  private async runStatus(groupId: string, status: 'running' | 'idle' | 'stopped'): Promise<void> {
    const group = await this.repository.getGroup(groupId);
    if (group) await this.repository.saveGroup({ ...group, runStatus: status });
    this.emit({ type: 'run:status', groupId, status });
  }

  private async group(id: string): Promise<ChatGroup> {
    const group = await this.repository.getGroup(id);
    if (!group) throw new OrchestratorError('Group not found');
    group.directoryPath = groupDirectory(group.directoryPath);
    return group;
  }

  private message(groupId: string, content: string, agent?: AgentProfileConfig): ChatMessage {
    return { id: randomUUID(), groupId, senderType: agent ? 'agent' : 'system', ...(agent ? { agentId: agent.id } : {}), content, mentions: [], attachments: [], createdAt: new Date().toISOString(), isStreaming: false };
  }

  private async upsert(message: ChatMessage): Promise<void> {
    await this.repository.saveMessage(structuredClone(message));
    this.emit({ type: 'message:upsert', message });
  }

  private async system(groupId: string, content: string): Promise<void> { await this.upsert(this.message(groupId, content)); }

  private async role(role: CoreAgentRole): Promise<AgentProfileConfig> {
    const matches = (await this.repository.listAgents()).filter((agent) => agent.enabled && agent.role === role);
    if (matches.length !== 1) throw new OrchestratorError(`Exactly one enabled ${role} agent is required`);
    return matches[0]!;
  }

  private async modelConfig(agent: AgentProfileConfig): Promise<ModelProviderConfig> {
    const model = (await this.repository.listModels()).find((config) => config.id === agent.modelConfigId);
    if (!model || !model.apiKey || !model.modelId || !model.baseUrl) throw new OrchestratorError(`Model configuration missing for ${agent.role}`);
    if (!model.supportedReasoning.includes(agent.reasoningLevel)) throw new OrchestratorError(`Reasoning level unsupported for ${agent.role}`);
    return model;
  }

  private async currentProposal(groupId: string): Promise<ChatMessage | undefined> {
    return (await this.repository.listMessages(groupId)).filter((message) => message.planProposal).at(-1);
  }

  private async approved(flow: Flow): Promise<boolean> {
    const group = await this.group(flow.groupId);
    if (!group.planApproved) return false;
    const message = await this.currentProposal(flow.groupId);
    if (message?.planProposal) {
      return message.groupId === group.id && message.planProposal.status === 'approved';
    }
    return true;
  }

  private async assertApproved(flow: Flow): Promise<ChatGroup> {
    checkAbort(flow.signal);
    if (flow.terminalRejected) throw new OrchestratorError('Cycle stopped: terminal rejected by user');
    const group = await this.group(flow.groupId);
    if (!await this.approved(flow)) throw new OrchestratorError('Tool denied: current plan requires approval');
    checkAbort(flow.signal);
    return group;
  }

  private async closePending(groupId: string): Promise<void> {
    const previous = await this.currentProposal(groupId);
    if (previous?.planProposal?.status === 'pending') {
      previous.planProposal.status = 'revision_requested';
      await this.upsert(previous);
    }
  }

  private async send(flow: Flow, event: Extract<ClientWsEvent, { type: 'chat:send' }>): Promise<void> {
    const group = await this.group(flow.groupId);
    group.lastMessagePreview = event.content.slice(0, 160);
    group.lastMessageAt = new Date().toISOString();
    await this.repository.saveGroup(group);
    const user: ChatMessage = {
      ...this.message(group.id, event.content),
      ...(event.clientMessageId ? { id: event.clientMessageId } : {}),
      senderType: 'user',
      mentions: event.mentions,
      attachments: event.attachments,
    };
    await this.upsert(user);
    const agents = await this.repository.listAgents();
    const selected = routeMentions(event.content, event.mentions, agents);
    if (!selected.length && (event.mentions.length || /@[\p{L}\p{N}_-]+/u.test(event.content))) throw new OrchestratorError('Mention does not match an enabled agent');
    const greeting = event.attachments.length === 0 && isConversationalGreeting(event.content);

    if (!greeting && isExplicitUserApproval(event.content)) {
      const pendingProposal = await this.currentProposal(group.id);
      if (pendingProposal?.planProposal?.status === 'pending') {
        pendingProposal.planProposal.status = 'approved';
        await this.upsert(pendingProposal);
      }
      if (!group.planApproved) {
        group.planApproved = true;
        await this.repository.saveGroup(group);
      }
    }

    if (!selected.length) {
      if (greeting) {
        const lead = await this.role('lead');
        await this.runAgent(flow, lead, 'planning', '', { greeting: true });
      } else if (await this.approved(flow)) {
        await this.execute(flow);
      } else {
        await this.plan(flow, 'Diskusikan permintaan terbaru dengan pengguna. Lead mengarahkan product; jangan mulai implementasi.');
      }
    } else {
      const isApproved = await this.approved(flow);
      const hasExecutionBuilders = !greeting && isApproved && selected.some((item) => ['frontend', 'coder'].includes(item.role));

      if (selected.length > 1 && !hasExecutionBuilders) {
        const historySnapshot = (await this.repository.listMessages(flow.groupId)).filter(
          (m) => !m.isStreaming && (m.content.trim().length > 0 || Boolean(m.planProposal) || Boolean(m.terminalExecution)),
        );
        const staggerMs = 250;
        await Promise.allSettled(
          selected.map(async (agent, index) => {
            try {
              if (index > 0) await delayWithAbort(index * staggerMs, flow.signal);
              checkAbort(flow.signal);
              await this.runAgent(
                flow,
                agent,
                'planning',
                greeting
                  ? ''
                  : 'Tanggapi mention pengguna secara read-only. Product boleh mengusulkan plan baru; handoff teks bukan izin eksekusi.',
                { greeting, historySnapshot },
              );
            } catch (error) {
              if (flow.signal.aborted) return;
              const reason = safeError(error);
              const errMsg = this.message(
                flow.groupId,
                reason.startsWith('Gagal merespons:') ? reason : `Gagal merespons: ${reason}`,
                agent,
              );
              await this.upsert(errMsg);
            }
          }),
        );
        checkAbort(flow.signal);
        return;
      }

      if (greeting && selected.length === 1) {
        await this.runAgent(flow, selected[0]!, 'planning', '', { greeting: true });
        return;
      }

      const workers: AgentProfileConfig[] = [];
      let lastAgent: AgentProfileConfig | undefined;
      let lastOutcome: AgentOutcome | undefined;
      for (const agent of selected) {
        const execution = ['frontend', 'coder'].includes(agent.role) && await this.approved(flow);
        if (execution && !workers.length) await this.executionTeam(selected.filter((item) => ['frontend', 'coder'].includes(item.role)));
        const outcome = await this.runAgent(flow, agent, execution ? 'execution' : 'planning', execution
          ? 'Kerjakan mention pengguna dalam rencana yang sudah disetujui.'
          : 'Tanggapi mention pengguna secara read-only. Product boleh mengusulkan plan baru; handoff teks bukan izin eksekusi.');
        lastAgent = agent;
        lastOutcome = outcome;
        if (execution) workers.push(agent);
        if (flow.terminalRejected) break;
      }
      if (selected.length === 1 && lastAgent && lastOutcome?.handoffTarget) {
        if (lastOutcome.handoffTarget !== 'USER' && !lastOutcome.proposedPlan) {
          await this.runHandoffChain(flow, lastAgent, lastOutcome);
        }
      } else if (workers.length) {
        await this.execute(flow, workers);
      }
    }
  }

  private async resolveHandoffAgent(target: string): Promise<AgentProfileConfig | undefined> {
    const token = target.replace(/^@/, '').toLowerCase();
    const agents = (await this.repository.listAgents()).filter((a) => a.enabled);
    return (
      agents.find((a) => a.handle.replace(/^@/, '').toLowerCase() === token) ??
      agents.find((a) => a.role === token) ??
      agents.find((a) => a.id.toLowerCase() === token)
    );
  }

  private async runHandoffChain(flow: Flow, initialAgent: AgentProfileConfig, initialOutcome: AgentOutcome): Promise<void> {
    let currentAgent = initialAgent;
    let currentOutcome = initialOutcome;
    let hops = 0;
    let repairCycles = 0;
    let usedFinalLeadHop = false;

    while (hops <= MAX_HANDOFF_HOPS) {
      checkAbort(flow.signal);
      if (flow.terminalRejected || currentOutcome.proposedPlan) break;
      const target = currentOutcome.handoffTarget;
      if (!target || target === 'USER') break;

      const nextAgent = await this.resolveHandoffAgent(target);
      if (!nextAgent || nextAgent.id === currentAgent.id) break;

      if (hops >= MAX_HANDOFF_HOPS) {
        if (nextAgent.role === 'lead' && !usedFinalLeadHop) {
          usedFinalLeadHop = true;
        } else {
          break;
        }
      }

      const isQaToBuilder =
        ['security', 'reviewer'].includes(currentAgent.role) &&
        ['coder', 'frontend'].includes(nextAgent.role);
      if (isQaToBuilder) {
        repairCycles += 1;
        if (repairCycles > MAX_REPAIR_CYCLES) {
          const lead = await this.resolveHandoffAgent('lead');
          if (lead && lead.id !== currentAgent.id) {
            console.log(`[guild] handoff ${currentAgent.handle} -> ${lead.handle} (repair_cap_summary)`);
            await this.runAgent(
              flow,
              lead,
              'summary',
              'Batas siklus perbaikan otomatis (2x) telah tercapai. Ringkas progres terakhir dan langkah selanjutnya untuk pengguna, lalu akhiri dengan NEXT: USER.',
            );
          }
          break;
        }
      }

      const isApproved = await this.approved(flow);
      let nextPhase: Phase = 'planning';
      let nextInstruction = 'Lanjutkan hasil serah terima dari rekan tim sebelumnya sesuai peran Anda.';
      if (nextAgent.role === 'lead') {
        nextPhase = 'summary';
        nextInstruction = 'Rangkum hasil kerja seluruh tim untuk pengguna secara ringkas dan akhiri dengan NEXT: USER.';
      } else if (nextAgent.role === 'security' && isApproved) {
        nextPhase = 'audit';
        nextInstruction = 'Audit perubahan yang diserahkan rekan tim dan laporkan temuan keamanan.';
      } else if (nextAgent.role === 'reviewer' && isApproved) {
        nextPhase = 'review';
        nextInstruction = 'Tinjau kualitas dan verifikasi perubahan yang diserahkan rekan tim.';
      } else if (['frontend', 'coder'].includes(nextAgent.role) && isApproved) {
        nextPhase = 'execution';
        nextInstruction = 'Kerjakan bagian implementasi sesuai serah terima dalam rencana yang sudah disetujui.';
      } else if (nextAgent.role === 'product') {
        nextPhase = 'planning';
        nextInstruction = 'Susun rencana atau ajukan pertanyaan klarifikasi berdasarkan hasil rekan tim. Gunakan propose_plan bila konteks sudah cukup.';
      }

      hops += 1;
      console.log(
        `[guild] handoff ${currentAgent.handle} -> ${nextAgent.handle} (hop=${hops}/${MAX_HANDOFF_HOPS}, phase=${nextPhase})`,
      );
      currentAgent = nextAgent;
      currentOutcome = await this.runAgent(flow, currentAgent, nextPhase, nextInstruction);
      if (usedFinalLeadHop) break;
    }
  }

  private async plan(flow: Flow, note: string): Promise<void> {
    const lead = await this.role('lead');
    const leadOutcome = await this.runAgent(flow, lead, 'planning', `${note}\nPecah arah awal dan serahkan langsung ke spesialis pertama (mis. NEXT: @research atau NEXT: @product). Jangan delegasi builder sebelum rencana disetujui.`);
    if (leadOutcome.handoffTarget === 'USER' || leadOutcome.proposedPlan) return;
    if (leadOutcome.handoffTarget) {
      await this.runHandoffChain(flow, lead, leadOutcome);
      return;
    }
    const product = await this.role('product');
    const productOutcome = await this.runAgent(flow, product, 'planning', `${note}\nAjukan pertanyaan bila belum jelas. Gunakan request_research bila perlu. Hanya propose_plan yang membuat proposal, setelah konteks cukup.`);
    if (productOutcome.handoffTarget && productOutcome.handoffTarget !== 'USER' && !productOutcome.proposedPlan) {
      await this.runHandoffChain(flow, product, productOutcome);
    }
  }

  private async decidePlan(flow: Flow, event: Extract<ClientWsEvent, { type: 'plan:decide' }>): Promise<void> {
    const group = await this.group(flow.groupId);
    const message = await this.currentProposal(group.id);
    if (!message || message.groupId !== event.groupId || message.planProposal?.id !== event.planId || message.planProposal.status !== 'pending' || group.planApproved) {
      throw new OrchestratorError('Plan approval is stale or belongs to another group');
    }
    checkAbort(flow.signal);
    if (event.decision === 'revise') {
      message.planProposal.status = 'revision_requested';
      group.planApproved = false;
      await this.upsert(message);
      await this.repository.saveGroup(group);
      const note = `Revisi plan ${event.planId}: ${event.note ?? 'Diskusikan kembali kebutuhan pengguna.'}`;
      await this.system(group.id, note);
      await this.plan(flow, note);
      return;
    }
    message.planProposal.status = 'approved';
    await this.upsert(message);
    group.planApproved = true;
    await this.repository.saveGroup(group);
    await this.execute(flow);
  }

  private activity(flow: Flow, agent: AgentProfileConfig, phase: Phase, idle = false): void {
    const status = idle ? 'idle' : phase === 'audit' ? 'auditing' : phase === 'execution' && ['frontend', 'coder'].includes(agent.role) ? 'coding' : agent.role === 'research' ? 'researching' : 'thinking';
    this.emit({ type: 'telemetry:activity', item: { id: `${flow.groupId}:${agent.id}`, groupId: flow.groupId, agentId: agent.id, status, detail: idle ? '' : phase, updatedAt: new Date().toISOString() } });
  }

  private async runAgent(
    flow: Flow,
    agent: AgentProfileConfig,
    phase: Phase,
    instruction: string,
    options?: { greeting?: boolean; historySnapshot?: ChatMessage[] },
  ): Promise<AgentOutcome> {
    checkAbort(flow.signal);
    if (!agent.enabled) throw new OrchestratorError('Agent disabled');
    const isGreeting = Boolean(options?.greeting);
    const model = await this.modelConfig(agent);
    const effectiveAgent: AgentProfileConfig = isGreeting
      ? {
          ...agent,
          reasoningLevel: model.supportedReasoning.includes('off')
            ? 'off'
            : (model.supportedReasoning[0] ?? agent.reasoningLevel),
        }
      : agent;
    const allAgents = await this.repository.listAgents();
    const agentsById = new Map(allAgents.map((a) => [a.id, a]));
    const history = options?.historySnapshot ?? await this.repository.listMessages(flow.groupId);
    const groupInfo = await this.repository.getGroup(flow.groupId);
    const workspaceSummary = !isGreeting && groupInfo ? readWorkspaceSummary(groupInfo.directoryPath) : undefined;
    const customPrompt = agent.systemPrompt.trim();
    const roleIdentity = `Anda adalah ${agent.displayName} (${agent.handle}) dalam tim kolaborasi GuildDesk.`;
    const availableFunctions = isGreeting ? [] : functionsFor(agent.role, phase);
    const hasWriteTools = availableFunctions.some((fn) => fn.name === 'write_file' || fn.name === 'patch_file');
    const writeCodePolicy = hasWriteTools
      ? 'Aturan Kode: Tool tulis (write_file/patch_file) AKTIF. Selalu tulis atau ubah kode langsung lewat tool tersebut dan DILARANG menempelkan isi file/kode penuh berbaris-baris di dalam chat. Di chat cukup tulis nama/path file yang dibuat/diubah beserta ringkasan 1-2 kalimat per file.'
      : undefined;
    const handoffGuide =
      'Serah Terima (Handoff): Di baris paling akhir respons Anda, tulis tepat satu penanda: `NEXT: @nama_agent` untuk menyerahkan langsung ke spesialis berikutnya (mis. `@research` -> `NEXT: @product`, `@product` -> `NEXT: @coder`/`@frontend`, `@coder` -> `NEXT: @security`, `@security` -> `NEXT: @reviewer`), `NEXT: @lead` hanya bila seluruh kerja & QA selesai untuk kesimpulan akhir, atau `NEXT: USER` bila butuh jawaban/persetujuan pengguna.';
    const systemContent = isGreeting
      ? [
          customPrompt,
          roleIdentity,
          'Balas sapaan pengguna dalam 1-2 kalimat ramah berbahasa Indonesia sesuai peran Anda, tanpa membahas atau memeriksa file proyek.',
        ].filter(Boolean).join('\n\n')
      : [
          customPrompt,
          roleIdentity,
          `PHASE=${phase}`,
          terminalEnvironmentContext(),
          workspaceSummary,
          instruction,
          writeCodePolicy,
          handoffGuide,
          'Gunakan function calls yang tersedia sesuai kebutuhan. Jangan mengeksekusi blok kode secara langsung. Perencanaan, audit, dan ringkasan bersifat read-only.',
        ].filter(Boolean).join('\n\n');

    let messages: ModelMessage[] = [
      { role: 'system', content: systemContent },
      ...buildHistoryMessages(history, agent, agentsById),
    ];
    const activePlan = history.filter(m => m.planProposal).at(-1)?.planProposal;
    if (activePlan) messages[0]!.content += `\nRencana aktif: ${JSON.stringify(activePlan)}`;
    console.log(
      `[guild] turn=${agent.handle} phase=${phase} safeMode=${groupInfo?.executionMode === 'safe'} protocol=${resolveApiProtocol(model)} tools=${availableFunctions.map((fn) => fn.name).join(',') || 'none'}`,
    );
    const outcome: AgentOutcome = { content: '', audited: false };
    const message = this.message(flow.groupId, '', agent);
    message.isStreaming = true;
    await this.upsert(message);
    const consecutiveToolErrors = new Map<string, number>();
    let consecutiveFailures = 0;
    let toolSteps = 0;
    let closingReason = '';
    const priorRequest = history.filter(m => m.agentId === agent.id && m.tokenUsage?.lastRequest).at(-1)?.tokenUsage?.lastRequest;
    const matchingRequest = priorRequest?.modelConfigId === model.id && priorRequest.modelId === model.modelId ? priorRequest : undefined;
    let lastUsage = matchingRequest?.promptTokens ?? 0;
    let lastEstimate = matchingRequest?.estimatedPromptTokens ?? modelTokens(messages, availableFunctions);
    this.activity(flow, agent, phase);
    try {
      for (let round = 0; round <= this.maxToolRounds; round += 1) {
        checkAbort(flow.signal);
        if (toolSteps >= this.maxToolRounds && !closingReason) closingReason = `${toolSteps} langkah tool telah dijalankan; batas langkah produktif tercapai.`;
        const functions = closingReason ? [] : availableFunctions;
        if (closingReason) messages.push({ role: 'system', content: `${closingReason} Jangan panggil tool lagi. Berikan ringkasan hasil, kendala konkret, dan langkah berikutnya kepada pengguna.` });
        const estimate = modelTokens(messages, functions);
        const prepared = prepareModelContext(messages, functions, model.contextWindow, lastUsage ? lastUsage + Math.max(0, estimate - lastEstimate) : 0);
        messages = prepared.messages;
        if (prepared.compacted) {
          const detail = `Auto-compact: ${prepared.before} → ${prepared.tokens} token estimasi / ${model.contextWindow}. Instruksi, rencana aktif, pesan terbaru dan pasangan tool dipertahankan.`;
          console.log(`[guild] auto_compact agent=${agent.handle} ${detail}`);
          const log = this.message(flow.groupId, '');
          log.agentId = agent.id;
          log.toolLog = { tool: 'auto_compact', status: 'info', detail };
          await this.upsert(log);
        }
        let response;
        let prefixResolved = false;
        let prefixBuffer = '';
        let insideThink = false;
        const roundStartLen = message.content.length;
        const needsSeparator = round > 0 && message.content.trim().length > 0;
        let separatorEmitted = false;
        const appendChunk = (chunk: string) => {
          if (!chunk) return;
          const textToEmit = needsSeparator && !separatorEmitted ? `\n\n${chunk}` : chunk;
          separatorEmitted = true;
          message.content += textToEmit;
          this.emit({ type: 'message:chunk', groupId: flow.groupId, messageId: message.id, delta: textToEmit });
        };

        response = await this.model.complete(
          { model, agent: effectiveAgent, messages, functions, signal: flow.signal },
          (delta) => {
            if (flow.signal.aborted || !message.isStreaming) return;
            if (!prefixResolved) {
              prefixBuffer += delta;
              if (insideThink) {
                const endIdx = prefixBuffer.toLowerCase().indexOf('</think>');
                if (endIdx === -1) return;
                prefixBuffer = prefixBuffer.slice(endIdx + '</think>'.length).trimStart();
                insideThink = false;
                if (!prefixBuffer) return;
              }
              const trimmedStart = prefixBuffer.trimStart();
              if (trimmedStart.startsWith('<think>')) {
                insideThink = true;
                const endIdx = trimmedStart.toLowerCase().indexOf('</think>');
                if (endIdx === -1) return;
                prefixBuffer = trimmedStart.slice(endIdx + '</think>'.length).trimStart();
                insideThink = false;
                if (!prefixBuffer) return;
              } else if ('<think>'.startsWith(trimmedStart.toLowerCase()) && trimmedStart.length < 7) {
                return;
              }
              if (prefixBuffer.startsWith('[') && !prefixBuffer.includes(']') && prefixBuffer.length < 14) {
                return;
              }
              prefixResolved = true;
              const cleaned = sanitizeModelOutput(prefixBuffer);
              prefixBuffer = '';
              appendChunk(cleaned);
              return;
            }
            appendChunk(delta);
          },
        );
        checkAbort(flow.signal);
        if (!prefixResolved && prefixBuffer && !insideThink) {
          const cleaned = sanitizeModelOutput(prefixBuffer);
          prefixBuffer = '';
          appendChunk(cleaned);
        }
        const cleanedFinal = sanitizeModelOutput(response.content);
        const prefixText = message.content.slice(0, roundStartLen);
        message.content = cleanedFinal
          ? (prefixText.trim() ? `${prefixText}\n\n${cleanedFinal}` : cleanedFinal)
          : prefixText;
        outcome.content = message.content;

        const promptTokens = response.usage?.promptTokens ?? prepared.tokens;
        const outputTokens = response.usage?.completionTokens ?? estimateTokens(response.content);
        const systemEstimate = messages.filter(m => m.role === 'system').reduce((n, m) => n + estimateTokens(m.content), 0);
        const bufferEstimate = messages.filter(m => m.role === 'tool').reduce((n, m) => n + estimateTokens(m.content), 0);
        const ratio = promptTokens / Math.max(1, prepared.tokens);
        const systemTokens = Math.min(promptTokens, Math.floor(systemEstimate * ratio));
        const bufferTokens = Math.min(promptTokens - systemTokens, Math.floor(bufferEstimate * ratio));
        const previous = message.tokenUsage;
        message.tokenUsage = {
          system: (previous?.system ?? 0) + systemTokens,
          context: (previous?.context ?? 0) + promptTokens - systemTokens - bufferTokens,
          buffer: (previous?.buffer ?? 0) + bufferTokens,
          output: (previous?.output ?? 0) + outputTokens,
          total: (previous?.total ?? 0) + promptTokens + outputTokens,
          contextWindow: model.contextWindow,
          estimated: Boolean(previous?.estimated || !response.usage),
          lastRequest: { modelConfigId: model.id, modelId: model.modelId, promptTokens, outputTokens, estimatedPromptTokens: prepared.tokens },
        };
        // Pertumbuhan estimasi berikutnya sudah mencakup output dan hasil tool.
        lastUsage = promptTokens;
        lastEstimate = prepared.tokens;
        await this.upsert(message);

        if (response.usage) {
          await this.repository.saveUsage({ id: randomUUID(), groupId: flow.groupId, agentId: agent.id, modelId: model.modelId, ...response.usage, estimatedCostIdr: 0, createdAt: new Date().toISOString() });
          this.emit({ type: 'telemetry:context', groupId: flow.groupId, items: [{ agentId: agent.id, usedTokens: response.usage.promptTokens + response.usage.completionTokens, maxTokens: model.contextWindow, systemPromptTokens: Math.ceil(messages[0]!.content.length / 4), activeContextTokens: response.usage.promptTokens, fileBufferTokens: 0 }] });
        }
        if (closingReason || !response.toolCalls.length) return outcome;
        if (response.toolCalls.length > 32) throw new OrchestratorError('Too many tool calls');
        messages.push({ role: 'assistant', content: response.content, toolCalls: response.toolCalls });
        for (const call of response.toolCalls) {
          checkAbort(flow.signal);
          if (closingReason || toolSteps >= this.maxToolRounds) {
            closingReason ||= `${toolSteps} langkah tool telah dijalankan; batas langkah produktif tercapai.`;
            messages.push({ role: 'tool', content: JSON.stringify({ error: closingReason, skipped: true }), toolCallId: call.id });
            continue;
          }
          toolSteps++;
          const started = Date.now();
          const log = this.message(flow.groupId, '');
          log.agentId = agent.id;
          let target: string | undefined;
          try { const args = JSON.parse(call.arguments); target = args.path ?? args.command ?? args.query; } catch { /* Argumen ditangani di bawah. */ }
          log.toolLog = { tool: call.name, target: target ? redactDiagnostic(String(target), [model.apiKey]) : undefined, status: 'running', detail: 'Tool sedang berjalan.' };
          await this.upsert(log);
          const errorKey = `${call.name}:${call.arguments.trim()}`;
          let result: unknown;
          let failed = false;
          try {
            const args = argumentsObject(call.arguments);
            if (call.name === 'propose_plan' && agent.role === 'product' && phase === 'planning') {
              result = await this.propose(flow, agent, args);
              outcome.proposedPlan = true;
            } else if (call.name === 'request_research' && agent.role === 'product' && phase === 'planning') {
              const research = await this.runAgent(flow, await this.role('research'), 'planning', `Research read-only sebelum plan. Konteks revisi ada di transkrip. Pertanyaan product: ${text(args, 'question')}`);
              result = { research: research.content };
            } else if (call.name === 'delegate_work' && agent.role === 'lead' && phase === 'execution') {
              await this.assertApproved(flow);
              if (outcome.delegation || typeof args.ui !== 'boolean' || !Array.isArray(args.validationCommands) || !args.validationCommands.length || args.validationCommands.length > 10 || !args.validationCommands.every((command) => typeof command === 'string' && command.trim())) throw new OrchestratorError('Invalid structured delegation');
              outcome.delegation = { ui: args.ui, validationCommands: args.validationCommands as string[] };
              result = { accepted: true };
            } else if (call.name === 'audit_findings' && agent.role === 'security' && phase === 'audit') {
              try {
                await this.findings(flow, agent, args);
                outcome.audited = true;
                outcome.auditToolRejected = false;
                result = { persisted: true };
              } catch (auditErr) {
                outcome.auditToolRejected = true;
                throw auditErr;
              }
            } else {
              if (!toolAllowed(call.name, agent.role, phase)) throw new OrchestratorError(`Tool denied for ${agent.role} during ${phase}`);
              const group = await this.group(flow.groupId);
              const tool = parseTool(call.name, args, group.directoryPath);
              result = await this.performTool(flow, agent, phase, tool, log, [model.apiKey]);
            }
          } catch (error) {
            if (flow.signal.aborted) {
              log.toolLog = { ...log.toolLog!, status: 'rejected', detail: 'Tool dihentikan oleh pengguna.', durationMs: Date.now() - started };
              await this.upsert(log);
              throw abortError();
            }
            failed = true;
            const errText = redactDiagnostic(error instanceof Error ? error.message : String(error), [model.apiKey]);
            console.error(`[guild] tool_error tool=${call.name} ${redactDiagnostic(error instanceof Error ? (error.stack ?? error.message).split('\n').slice(0, 4).join('\n') : String(error), [model.apiKey])}`);
            const hint = call.name === 'run_terminal' && error instanceof Error ? terminalFailureHint(error.message) : undefined;
            result = { error: errText, errorCode: error instanceof OrchestratorError ? error.errorCode : 'tool_error', ...(hint ? { hint } : {}) };
          }
          if (isRecord(result) && typeof result.exitCode === 'number' && result.exitCode !== 0) failed = true;
          if (failed) {
            consecutiveFailures++;
            const count = (consecutiveToolErrors.get(errorKey) ?? 0) + 1;
            consecutiveToolErrors.set(errorKey, count);
            if (count >= this.maxRepeatedToolFailures || consecutiveFailures >= this.maxRepeatedToolFailures) {
              closingReason = `${consecutiveFailures} kegagalan tool berturut-turut; ${call.name}: ${isRecord(result) ? result.error ?? `exit code ${result.exitCode}` : 'tool gagal'}. Batas pengulangan error tercapai.`;
              result = {
                ...(result as { error: string; hint?: string }),
                error: `${(result as { error: string }).error} (Batas pengulangan error tool yang sama tercapai; hentikan percobaan ulang.)`,
              };
            }
          } else {
            consecutiveFailures = 0;
            consecutiveToolErrors.clear();
          }
          const content = redactDiagnostic(JSON.stringify(result), [model.apiKey]);
          const detail = !failed && (call.name === 'write_file' || call.name === 'patch_file') ? summarizeToolLog(call.name, call.arguments, result) : content;
          log.toolLog = { ...log.toolLog!, status: failed ? 'error' : isRecord(result) && result.rejected === true ? 'rejected' : 'ok', detail: redactDiagnostic(detail, [model.apiKey]), durationMs: Date.now() - started,
            ...(isRecord(result) && typeof result.errorCode === 'string' ? { errorCode: result.errorCode } : {}) };
          await this.upsert(log);
          messages.push({ role: 'tool', content, toolCallId: call.id });
          if (flow.terminalRejected && phase !== 'summary') return outcome;
        }
      }
      return outcome;
    } finally {
      if (agent.role === 'security' && phase === 'audit' && !outcome.audited && !outcome.auditToolRejected && message.content.trim()) {
        const parsedAudit = parseSecurityAuditOutput(message.content);
        if (parsedAudit.recognized) {
          for (const f of parsedAudit.findings) {
            const item: WarningNoteItem = {
              id: randomUUID(),
              groupId: flow.groupId,
              sourceAgentId: agent.id,
              severity: f.severity,
              title: f.title,
              description: f.description,
              createdAt: new Date().toISOString(),
            };
            await this.repository.saveWarning(item);
            this.emit({ type: 'telemetry:warning', item });
          }
          outcome.audited = true;
        } else {
          console.warn(
            `[guild] security audit returned free-form text without explicit markers (group=${flow.groupId}); continuing non-blocking`,
          );
          outcome.audited = true;
        }
      }
      if (message.content.trim()) {
        const parsedHandoff = parseDirectHandoff(message.content);
        if (parsedHandoff) {
          outcome.handoffTarget = parsedHandoff.target;
          if (parsedHandoff.target === 'USER') {
            message.content = parsedHandoff.cleanedContent;
          } else {
            const badgeLine = `→ diserahkan ke @${parsedHandoff.target}`;
            message.content = parsedHandoff.cleanedContent
              ? `${parsedHandoff.cleanedContent}\n\n${badgeLine}`
              : badgeLine;
          }
          outcome.content = message.content;
        }
      }
      message.isStreaming = false;
      const isEmpty =
        !message.content.trim() &&
        !message.planProposal &&
        !message.terminalExecution &&
        !(message.fileDiffs && message.fileDiffs.length > 0);
      if (isEmpty) {
        await this.repository.deleteMessage?.(flow.groupId, message.id);
        this.emit({ type: 'message:delete', groupId: flow.groupId, messageId: message.id });
      } else {
        await this.upsert(message);
      }
      this.activity(flow, agent, phase, true);
    }
  }

  private async propose(flow: Flow, agent: AgentProfileConfig, args: Record<string, unknown>): Promise<{ planId: string }> {
    const title = text(args, 'title');
    if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > 100) throw new OrchestratorError('Invalid plan steps');
    const agents = (await this.repository.listAgents()).filter((item) => item.enabled);
    const steps: PlanProposal['steps'] = args.steps.map((value: unknown) => {
      if (!isRecord(value)) throw new OrchestratorError('Invalid plan step');
      const assignedTo = text(value, 'assignedTo');
      if (!agents.some((item) => item.id === assignedTo || item.role === assignedTo || item.handle.replace(/^@/, '') === assignedTo.replace(/^@/, ''))) throw new OrchestratorError('Plan assignee missing or disabled');
      return { id: randomUUID(), title: text(value, 'title'), assignedTo, done: false };
    });
    checkAbort(flow.signal);
    const group = await this.group(flow.groupId);
    group.planApproved = false;
    await this.repository.saveGroup(group);
    await this.closePending(group.id);
    const message = this.message(group.id, title, agent);
    message.planProposal = { id: randomUUID(), title, steps, status: 'pending' };
    await this.upsert(message);
    this.emit({ type: 'notify:sound', reason: 'approval_required' });
    return { planId: message.planProposal.id };
  }

  private async findings(flow: Flow, agent: AgentProfileConfig, args: Record<string, unknown>): Promise<void> {
    if (!Array.isArray(args.findings) || args.findings.length > 100) throw new OrchestratorError('Invalid security findings');
    const findings = args.findings.map((value: unknown): WarningNoteItem => {
      if (!isRecord(value) || typeof value.severity !== 'string' || !['info', 'warning', 'critical'].includes(value.severity)) throw new OrchestratorError('Invalid security finding');
      return { id: randomUUID(), groupId: flow.groupId, sourceAgentId: agent.id, severity: value.severity as WarningNoteItem['severity'], title: text(value, 'title'), description: text(value, 'description'), createdAt: new Date().toISOString() };
    });
    for (const item of findings) {
      checkAbort(flow.signal);
      await this.repository.saveWarning(item);
      this.emit({ type: 'telemetry:warning', item });
    }
  }

  private async performTool(flow: Flow, agent: AgentProfileConfig, phase: Phase, request: ToolRequest, log?: ChatMessage, secrets: string[] = []): Promise<ToolResult | { rejected: true }> {
    checkAbort(flow.signal);
    if (!toolAllowed(request.name, agent.role, phase)) throw new OrchestratorError('Tool denied');
    const isMutating = request.name === 'write_file' || request.name === 'patch_file' || request.name === 'run_terminal';
    const run = async (): Promise<ToolResult | { rejected: true }> => {
      const group = request.name === 'read_file' || request.name === 'list_files' || request.name === 'search_text'
        ? await this.group(flow.groupId)
        : await this.assertApproved(flow);
      if (request.name === 'run_terminal') return this.terminal(flow, agent, request.command, group, log, secrets);
      if (request.name === 'search_text') {
        const scoped = parseTool(request.name, { ...request }, group.directoryPath);
        const result = await this.tools.execute(scoped, { groupId: flow.groupId, cwd: group.directoryPath, signal: flow.signal, onOutput() {} });
        checkAbort(flow.signal);
        if (result.kind !== 'file' || typeof result.content !== 'string' || result.fileDiffs?.length) throw new OrchestratorError('Invalid search tool result');
        return result;
      }
      // Parse ulang scope di titik dispatch agar port tidak pernah menerima path di luar grup.
      const scoped = request.name === 'list_files' && request.path === group.directoryPath
        ? { ...request, path: group.directoryPath }
        : { ...request, path: scopedPath(group.directoryPath, request.path) };
      if (scoped.name === 'read_file') {
        try {
          const stat = statSync(scoped.path);
          if (stat.isFile()) {
            const groupCache = this.readFileCache.get(flow.groupId);
            const cached = groupCache?.get(scoped.path);
            if (
              cached &&
              cached.mtimeMs === stat.mtimeMs &&
              cached.size === stat.size &&
              Date.now() - cached.readAt < READ_CACHE_TTL_MS
            ) {
              return {
                kind: 'file',
                content: `[Cached] File "${path.basename(scoped.path)}" (${cached.contentLength} karakter) baru saja dibaca dan belum berubah sejak terakhir dibaca. Gunakan konteks yang sudah ada tanpa membaca ulang.`,
              };
            }
          }
        } catch {
          // Non-existent or virtual file path; let tool adapter handle it
        }
      } else if (scoped.name === 'write_file' || scoped.name === 'patch_file') {
        this.readFileCache.get(flow.groupId)?.delete(scoped.path);
      }
      const result = await this.tools.execute(scoped, { groupId: flow.groupId, cwd: group.directoryPath, signal: flow.signal, onOutput() {} });
      checkAbort(flow.signal);
      if (result.kind !== 'file' || typeof result.content !== 'string') throw new OrchestratorError('Invalid file tool result');
      if (scoped.name === 'read_file') {
        try {
          const stat = statSync(scoped.path);
          if (stat.isFile()) {
            let groupCache = this.readFileCache.get(flow.groupId);
            if (!groupCache) {
              groupCache = new Map();
              this.readFileCache.set(flow.groupId, groupCache);
            }
            groupCache.set(scoped.path, {
              mtimeMs: stat.mtimeMs,
              size: stat.size,
              readAt: Date.now(),
              contentLength: result.content.length,
            });
          }
        } catch {
          // Virtual path in tests; ignore cache
        }
      }
      if (result.fileDiffs) {
        for (const diff of result.fileDiffs) {
          scopedPath(group.directoryPath, diff.filePath);
          if (!['created', 'modified', 'deleted'].includes(diff.action) || !Number.isSafeInteger(diff.additions) || diff.additions < 0 || !Number.isSafeInteger(diff.deletions) || diff.deletions < 0) throw new OrchestratorError('Invalid file diff result');
        }
        flow.diffs.push(...structuredClone(result.fileDiffs));
        const message = log ?? this.message(flow.groupId, `${request.name}: ${request.path}`, agent);
        message.fileDiffs = structuredClone(result.fileDiffs);
        await this.upsert(message);
      }
      return result;
    };
    return isMutating ? this.turns.runTool(flow.groupId, run) : run();
  }

  private async terminal(flow: Flow, agent: AgentProfileConfig, command: string, group: ChatGroup, log?: ChatMessage, secrets: string[] = []): Promise<ToolResult | { rejected: true }> {
    checkAbort(flow.signal);
    const execution: TerminalExecution = { id: randomUUID(), command: redactDiagnostic(command, secrets), cwd: group.directoryPath, stdout: '', stderr: '', status: group.executionMode === 'safe' ? 'waiting_approval' : 'running' };
    const message = log ?? this.message(flow.groupId, `Terminal: ${execution.command}`, agent);
    const started = Date.now();
    message.toolLog ??= { tool: 'run_terminal', target: execution.command, status: 'running', detail: 'Tool sedang berjalan.' };
    message.senderType = 'agent';
    message.terminalExecution = execution;
    flow.terminals.push(execution);
    let removeAbort = () => {};
    try {
      if (group.executionMode === 'safe') {
        const decision = new Promise<boolean>((resolve, reject) => {
          const onAbort = () => {
            if (this.terminalWaiters.get(flow.groupId)?.execId === execution.id) this.terminalWaiters.delete(flow.groupId);
            reject(abortError());
          };
          removeAbort = () => flow.signal.removeEventListener('abort', onAbort);
          flow.signal.addEventListener('abort', onAbort, { once: true });
          this.terminalWaiters.set(flow.groupId, { execId: execution.id, decide: resolve });
          if (flow.signal.aborted) onAbort();
        });
        void decision.catch(() => {});
        await this.upsert(message);
        this.emit({ type: 'notify:sound', reason: 'approval_required' });
        if (!await decision) {
          execution.status = 'rejected';
          flow.terminalRejected = true;
          return { rejected: true };
        }
      }
      checkAbort(flow.signal);
      // Jangan pakai race(signal, tool): lock wajib menunggu underlying operation settle.
      await this.assertApproved(flow);
      execution.status = 'running';
      await this.upsert(message);
      this.emit({ type: 'telemetry:activity', item: { id: `${flow.groupId}:${agent.id}`, groupId: flow.groupId, agentId: agent.id, status: 'running_cmd', detail: execution.command, updatedAt: new Date().toISOString() } });
      const pendingOutput = { stdout: '', stderr: '' };
      const result = await this.tools.execute({ name: 'run_terminal', command }, {
        groupId: flow.groupId, cwd: group.directoryPath, signal: flow.signal, execId: execution.id,
        onOutput: (stream, chunk) => {
          if (flow.signal.aborted || execution.status !== 'running') return;
          // Tahan baris parsial agar rahasia yang terbelah antar chunk tetap tersanitasi.
          pendingOutput[stream] += chunk;
          const boundary = pendingOutput[stream].lastIndexOf('\n') + 1;
          if (!boundary) return;
          const safeChunk = redactDiagnostic(pendingOutput[stream].slice(0, boundary), secrets);
          pendingOutput[stream] = pendingOutput[stream].slice(boundary);
          execution[stream] += safeChunk;
          this.emit({ type: 'terminal:output', groupId: flow.groupId, execId: execution.id, stream, chunk: safeChunk });
        },
      });
      checkAbort(flow.signal);
      if (result.kind !== 'terminal' || !Number.isSafeInteger(result.exitCode) || typeof result.stdout !== 'string' || typeof result.stderr !== 'string') throw new OrchestratorError('Invalid terminal result');
      execution.stdout = redactDiagnostic(result.stdout, secrets);
      execution.stderr = redactDiagnostic(result.stderr, secrets);
      execution.exitCode = result.exitCode;
      execution.status = result.exitCode === 0 ? 'success' : 'error';
      const hint = result.exitCode !== 0 ? terminalFailureHint(`${result.stdout}\n${result.stderr}`) : undefined;
      return { ...result, ...(hint ? { hint } : {}) };
    } catch (error) {
      execution.status = 'error';
      execution.stderr += flow.signal.aborted ? '\nStopped by user.' : '\nTerminal adapter failed.';
      if (!log) {
        message.toolLog.detail = redactDiagnostic(error instanceof Error ? error.message : String(error), secrets);
        console.error(`[guild] tool_error tool=run_terminal ${redactDiagnostic(error instanceof Error ? (error.stack ?? error.message).split('\n').slice(0, 4).join('\n') : String(error), secrets)}`);
      }
      throw error;
    } finally {
      removeAbort();
      if (this.terminalWaiters.get(flow.groupId)?.execId === execution.id) this.terminalWaiters.delete(flow.groupId);
      message.isStreaming = false;
      if (!log) message.toolLog = { ...message.toolLog!, durationMs: Date.now() - started,
        status: execution.status === 'success' ? 'ok' : execution.status === 'rejected' || flow.signal.aborted ? 'rejected' : 'error',
        detail: execution.status === 'error' ? message.toolLog!.detail : `Terminal ${execution.status}; exit code ${execution.exitCode ?? 'tidak tersedia'}.` };
      await this.upsert(message);
    }
  }

  private async executionTeam(workers: AgentProfileConfig[]) {
    const lead = await this.role('lead');
    const security = await this.role('security');
    const reviewer = await this.role('reviewer');
    for (const agent of [lead, security, reviewer, ...workers]) await this.modelConfig(agent);
    return { lead, security, reviewer };
  }

  private async execute(flow: Flow, manualWorkers?: AgentProfileConfig[]): Promise<void> {
    const lead = await this.role('lead');
    let delegation: Delegation | undefined;
    if (!flow.terminalRejected && await this.approved(flow)) {
      delegation = (await this.runAgent(flow, lead, 'execution', `Plan sudah disetujui. Wajib delegate_work terstruktur: ui=true hanya untuk UI, ui=false untuk CLI/backend. Tetapkan perintah build/test nyata.${manualWorkers ? ' Mention manual sudah dikerjakan; jangan mengulangnya.' : ''}`)).delegation;
      if (!delegation) throw new OrchestratorError('Lead did not provide structured delegation');
    } else if (!manualWorkers) await this.assertApproved(flow);
    const workers = manualWorkers ?? [...(delegation?.ui ? [await this.role('frontend')] : []), await this.role('coder')];
    // Verifikasi semua role yang dibutuhkan sebelum ada writes.
    const { security, reviewer } = await this.executionTeam(workers);
    let passed = false;
    let reviews = 0;
    for (let repair = 0; repair <= 2; repair += 1) {
      checkAbort(flow.signal);
      if (flow.terminalRejected) break;
      const instruction = repair === 0 ? 'Implementasikan plan yang disetujui.' : `Repair otomatis ${repair}/2. Perbaiki berdasarkan hasil terminal dan audit nyata di transkrip.`;
      if (!manualWorkers || repair > 0) {
        await this.assertApproved(flow);
        for (const worker of workers) {
          await this.runAgent(flow, worker, 'execution', instruction);
          if (flow.terminalRejected) break;
        }
      }
      if (flow.terminalRejected) break;
      const audit = await this.runAgent(flow, security, 'audit', 'Audit perubahan setelah implementasi/repair. Baca file bila perlu. Laporkan hasil audit keamanan (via audit_findings atau format Markdown STATUS AUDIT); tidak boleh menulis atau menjalankan terminal.');
      if (!audit.audited && audit.auditToolRejected) {
        throw new OrchestratorError('Security audit did not produce structured findings');
      }
      if (!await this.approved(flow)) {
        await this.runAgent(flow, reviewer, 'planning', 'Tinjau pekerjaan read-only. Proposal baru menunggu approval; jangan menjalankan terminal atau mengklaim build/test lulus.');
        break;
      }
      if (!delegation) throw new OrchestratorError('Lead did not provide structured delegation');
      const start = flow.terminals.length;
      this.activity(flow, reviewer, 'review');
      try {
        const reviewerModel = await this.modelConfig(reviewer);
        for (const command of delegation.validationCommands) {
          try {
            await this.performTool(flow, reviewer, 'review', { name: 'run_terminal', command }, undefined, [reviewerModel.apiKey]);
          } catch (error) {
            if (flow.signal.aborted) throw abortError();
            await this.system(flow.groupId, `Review validation failed: ${safeError(error)}`);
          }
          if (flow.terminalRejected) break;
        }
      } finally { this.activity(flow, reviewer, 'review', true); }
      reviews += 1;
      if (flow.terminalRejected) break;
      await this.runAgent(flow, reviewer, 'review', 'Ringkas hasil build/test terminal nyata yang baru dijalankan. Klaim teks tidak dapat menggantikan exit code. Tidak boleh menulis file.');
      if (flow.terminalRejected) break;
      const checks = flow.terminals.slice(start);
      passed = checks.length >= delegation.validationCommands.length && checks.every((item) => item.status === 'success' && item.exitCode === 0);
      if (passed) break;
      await this.system(flow.groupId, repair < 2 ? `Build/test FAILED. Mengembalikan frontend/coder untuk repair ${repair + 1}/2.` : 'Build/test FAILED setelah dua repair otomatis.');
    }
    const status = flow.terminalRejected ? 'FAILED (terminal rejected by user; cycle stopped)' : !await this.approved(flow) ? 'AWAITING_APPROVAL' : passed ? 'PASSED' : 'FAILED';
    const report = `Status: ${status}\nReview runs: ${reviews}; repair limit: 2\nCumulative diffs:\n${flow.diffs.map((diff) => `${diff.filePath} ${diff.action} +${diff.additions} -${diff.deletions}`).join('\n') || '(none)'}\nTerminal results:\n${flow.terminals.map((item) => `${item.command}: ${item.status}, exit=${item.exitCode ?? 'unavailable'}`).join('\n')}`;
    await this.runAgent(flow, lead, 'summary', `Ringkas hasil akhir berikut secara jujur. Tidak ada tool atau writes.\n${report}`);
    const final = this.message(flow.groupId, report, lead);
    final.fileDiffs = structuredClone(flow.diffs);
    await this.upsert(final);
  }

  private async testModel(config: ModelProviderConfig): Promise<void> {
    const start = Date.now();
    const agent: AgentProfileConfig = { id: 'model-test', role: 'custom', handle: 'model-test', displayName: 'Model test', accentColor: '', systemPrompt: '', modelConfigId: config.id, reasoningLevel: config.supportedReasoning[0] ?? 'off', enabled: true };
    try {
      await this.model.complete({ model: config, agent, messages: [{ role: 'user', content: 'Reply OK.' }], functions: [], signal: AbortSignal.timeout(15000) }, () => {});
      this.emit({ type: 'model:test_result', configId: config.id, ok: true, latencyMs: Date.now() - start });
    } catch {
      this.emit({ type: 'model:test_result', configId: config.id, ok: false, latencyMs: Date.now() - start, error: 'Model connection test failed.' });
    }
  }
}
