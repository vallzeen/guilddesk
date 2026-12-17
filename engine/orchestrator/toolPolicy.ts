import path from 'node:path';
import type { CoreAgentRole } from '../../shared/protocol.ts';
import type { FunctionMetadata, ToolRequest } from './ports.ts';
import { isRecord } from './ports.ts';
import { terminalEnvironmentContext } from '../tools/terminalRunner.ts';

export type Phase = 'planning' | 'execution' | 'audit' | 'review' | 'summary';

export class OrchestratorError extends Error {
  constructor(message: string, readonly errorCode?: string) { super(message); this.name = 'OrchestratorError'; }
}

export function text(record: Record<string, unknown>, key: string, allowEmpty = false): string {
  const value = record[key];
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new OrchestratorError(`Invalid argument: ${key}`, 'invalid_arguments');
  return value;
}

export function argumentsObject(raw: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new OrchestratorError('Invalid function arguments', 'invalid_arguments'); }
  if (!isRecord(value)) throw new OrchestratorError('Invalid function arguments', 'invalid_arguments');
  return value;
}

export function groupDirectory(directory: string): string {
  if (!directory || directory.includes('\0') || /^\\\\[?.]\\/.test(directory)) throw new OrchestratorError('Invalid group directory');
  const windows = /^[a-z]:[\\/]/i.test(directory) || directory.startsWith('\\\\');
  const api = windows ? path.win32 : path.posix;
  if (!api.isAbsolute(directory)) throw new OrchestratorError('Group directory must be absolute');
  return api.resolve(directory);
}

/** Validasi lexical. Adapter masih wajib mencegah symlink/junction dan shell escape. */
export function scopedPath(directory: string, target: string): string {
  if (!target || target.includes('\0')) throw new OrchestratorError('Invalid tool path');
  const base = groupDirectory(directory);
  const windows = /^[a-z]:[\\/]/i.test(base) || base.startsWith('\\\\');
  const api = windows ? path.win32 : path.posix;
  // Tolak device namespace, ADS, drive-relative dan traversal sebelum normalisasi.
  if (/^(\\\\[?.]\\|[a-z]:(?![\\/]))/i.test(target) || target.split(/[\\/]/).includes('..')) throw new OrchestratorError('Tool path denied outside group directory');
  let candidate = target;
  if (windows && /^[\\/](?![\\/])/.test(candidate)) {
    candidate = candidate.slice(1);
  }
  const normalizedTarget = candidate.replace(/\\/g, '/');
  if (windows ? /:/.test(normalizedTarget.replace(/^[a-z]:/i, '')) : /:/.test(normalizedTarget)) throw new OrchestratorError('Invalid tool path');
  const resolved = api.resolve(base, normalizedTarget);
  const relative = api.relative(base, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${api.sep}`) || api.isAbsolute(relative)) throw new OrchestratorError('Tool path denied outside group directory');
  if (windows && relative.split(/[\\/]/).some((part) => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) || /[. ]$/.test(part))) throw new OrchestratorError('Invalid Windows tool path');
  return resolved;
}

export function parseTool(name: string, args: Record<string, unknown>, cwd: string): ToolRequest {
  if (name === 'run_terminal') return { name, command: text(args, 'command') };
  if (name === 'search_text') {
    if (args.paths !== undefined && (!Array.isArray(args.paths) || !args.paths.every(item => typeof item === 'string' && item.trim()))) {
      throw new OrchestratorError('Invalid argument: paths');
    }
    if (args.caseSensitive !== undefined && typeof args.caseSensitive !== 'boolean') throw new OrchestratorError('Invalid argument: caseSensitive');
    return {
      name, query: text(args, 'query'),
      ...(args.paths === undefined ? {} : { paths: (args.paths as string[]).map(input => {
        if (['.', './', '/', '\\'].includes(input)) return groupDirectory(cwd);
        if (input === groupDirectory(cwd)) return input;
        return scopedPath(cwd, input);
      }) }),
      ...(args.caseSensitive === undefined ? {} : { caseSensitive: args.caseSensitive as boolean }),
    };
  }
  if (name === 'list_files') {
    const raw = typeof args.path === 'string' ? args.path.trim() : '';
    if (!raw || raw === '.' || raw === './' || raw === '/' || raw === '\\') {
      return { name, path: groupDirectory(cwd) };
    }
    return { name, path: scopedPath(cwd, raw) };
  }
  const filePath = scopedPath(cwd, text(args, 'path'));
  if (name === 'read_file') return { name, path: filePath };
  if (name === 'write_file') return { name, path: filePath, content: text(args, 'content', true) };
  if (name === 'patch_file') return { name, path: filePath, search: text(args, 'search'), replace: text(args, 'replace', true) };
  throw new OrchestratorError('Unknown tool function');
}

export function toolAllowed(name: string, role: string, phase: Phase): boolean {
  if (phase === 'summary') return false;
  if (name === 'read_file' || name === 'list_files' || name === 'search_text') return true;
  if (name === 'run_terminal') {
    return (
      (phase === 'execution' && ['frontend', 'coder', 'reviewer'].includes(role)) ||
      (phase === 'review' && role === 'reviewer')
    );
  }
  return ['write_file', 'patch_file'].includes(name) && phase === 'execution' && ['frontend', 'coder'].includes(role);
}

const string = { type: 'string' };
function fn(name: string, description: string, properties: Record<string, unknown>, required = Object.keys(properties)): FunctionMetadata {
  return { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } };
}

export const TOOL_FUNCTIONS: FunctionMetadata[] = [
  fn('list_files', 'List files and directories inside the group directory. Omit path or pass "." for root.', { path: string }, []),
  fn('read_file', 'Read a file inside the group directory.', { path: string }),
  fn('search_text', 'Search literal text recursively inside the group directory without a shell. Returns matches {path,line,text} (1-based lines), capped at 100 matches and 1000 characters per line, plus truncated. Defaults to case-insensitive and the workspace root; skips node_modules, .git, dist and binary files.', {
    query: string, paths: { type: 'array', items: string }, caseSensitive: { type: 'boolean' },
  }, ['query']),
  fn('write_file', 'Write a file inside the approved plan.', { path: string, content: string }),
  fn('patch_file', 'Replace exact text inside a file.', { path: string, search: string, replace: string }),
  fn('run_terminal', `Run a command in the group directory; safe mode needs approval. ${terminalEnvironmentContext()}`, { command: string }),
];

export function functionsFor(role: string, phase: Phase): FunctionMetadata[] {
  const functions = TOOL_FUNCTIONS.filter((item) => toolAllowed(item.name, role, phase));
  if (phase === 'planning' && role === 'product') functions.push(
    fn('request_research', 'Ask the read-only researcher before proposing a plan.', { question: string }),
    fn('propose_plan', 'Persist a plan for explicit user approval. Ask clarification instead if requirements are unclear.', {
      title: string, steps: { type: 'array', minItems: 1, items: { type: 'object', properties: { title: string, assignedTo: string }, required: ['title', 'assignedTo'], additionalProperties: false } },
    }),
  );
  if (phase === 'execution' && role === 'lead') functions.push(fn('delegate_work', 'Choose UI or non-UI work and real validation commands. UI runs frontend then coder.', {
    ui: { type: 'boolean' }, validationCommands: { type: 'array', minItems: 1, items: string },
  }));
  if (phase === 'audit' && role === 'security') functions.push(fn('audit_findings', 'Report structured security findings; use an empty array when no findings.', {
    findings: { type: 'array', items: { type: 'object', properties: { severity: { type: 'string', enum: ['info', 'warning', 'critical'] }, title: string, description: string }, required: ['severity', 'title', 'description'], additionalProperties: false } },
  }));
  return functions;
}

export const CANONICAL_ROLES: readonly CoreAgentRole[] = ['lead', 'product', 'research', 'frontend', 'coder', 'security', 'reviewer'];
