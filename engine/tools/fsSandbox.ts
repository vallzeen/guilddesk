import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { applyPatch, diffLines, parsePatch } from 'diff';
import type { ChatGroup, FileDiffSummary } from '../../shared/protocol.js';

const maxTextBytes = 1024 * 1024;

export interface SearchTextOptions {
  query: string;
  paths?: string[];
  caseSensitive?: boolean;
}

export interface SearchTextResult {
  matches: { path: string; line: number; text: string }[];
  truncated: boolean;
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function optionalStat(target: string) {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

export function resolveSandboxPath(group: Pick<ChatGroup, 'directoryPath'>, input: string, allowCreate = false) {
  const root = path.resolve(group.directoryPath);
  if (!path.isAbsolute(group.directoryPath) || !lstatSync(root).isDirectory()) {
    throw new Error('Workspace must be an absolute directory.');
  }
  const canonicalRoot = realpathSync(root);
  let normalizedInput = input;
  if (!normalizedInput || normalizedInput === '.' || normalizedInput === './' || normalizedInput === '/' || normalizedInput === '\\') {
    normalizedInput = '.';
  } else if (/^[\\/](?![\\/])/.test(normalizedInput) && (process.platform === 'win32' || !inside(root, path.resolve(root, normalizedInput)))) {
    normalizedInput = normalizedInput.slice(1);
  }
  if (process.platform === 'win32') {
    const segments = normalizedInput.slice(path.parse(normalizedInput).root.length).split(/[\\/]/);
    if (/^[\\/]{2}[?.][\\/]/.test(normalizedInput) || (path.parse(normalizedInput).root && !path.isAbsolute(normalizedInput)) ||
        segments.some(segment => /[:<>"|?*\x00-\x1f]/.test(segment) ||
          /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment) ||
          (segment !== '.' && segment !== '..' && /[ .]$/.test(segment)))) {
      throw new Error('Unsupported Windows path.');
    }
  }
  const target = path.resolve(root, normalizedInput);
  if (!inside(root, target)) throw new Error('Path is outside the workspace.');
  const relative = path.relative(root, target);
  const segments = relative ? relative.split(path.sep) : [];
  let current = canonicalRoot;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const info = optionalStat(current);
    if (!info && allowCreate && index === segments.length - 1) return { target: current, relative };
    if (!info) throw new Error('File not found in workspace');
    if (info.isSymbolicLink() || !inside(canonicalRoot, realpathSync(current)) ||
        (info.isFile() && info.nlink !== 1)) {
      throw new Error('Linked paths are not supported in the workspace.');
    }
  }
  return { target: current, relative };
}

export function readSandboxBytes(group: Pick<ChatGroup, 'directoryPath'>, input: string, maxBytes: number) {
  const { target } = resolveSandboxPath(group, input);
  if (!lstatSync(target).isFile()) throw new Error('Expected a regular file.');
  const fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) throw new Error('Expected a regular, unlinked file.');
    if (info.size > maxBytes) throw new Error('File exceeds the size limit.');
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) return bytes.subarray(0, length);
      length += count;
    }
    throw new Error('File grew while being read.');
  } finally {
    closeSync(fd);
  }
}

export function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (text.includes('\0')) throw new Error('Expected a UTF-8 text file.');
  return text;
}

export function createFsSandbox(group: Pick<ChatGroup, 'directoryPath'>) {
  function read_file(filePath: string): string {
    return decodeText(readSandboxBytes(group, filePath, maxTextBytes));
  }

  function write_file(filePath: string, content: string): FileDiffSummary {
    if (Buffer.byteLength(content) > maxTextBytes || content.includes('\0')) {
      throw new Error('Expected a text file within the size limit.');
    }
    const { target, relative } = resolveSandboxPath(group, filePath, true);
    const info = optionalStat(target);
    const previous = info ? read_file(filePath) : '';
    const changes = diffLines(previous, content, { timeout: 500 });
    if (!changes) throw new Error('File diff exceeded the time limit.');
    if (!info || previous !== content) {
      const temporary = path.join(path.dirname(target), `.guilddesk-${randomUUID()}.tmp`);
      const fd = openSync(temporary, 'wx', info ? info.mode & 0o777 : 0o666);
      try {
        try {
          writeFileSync(fd, content, 'utf8');
        } finally {
          closeSync(fd);
        }
        if (resolveSandboxPath(group, filePath, true).target !== target) throw new Error('Path changed.');
        renameSync(temporary, target);
      } finally {
        rmSync(temporary, { force: true });
      }
    }
    return {
      filePath: relative.split(path.sep).join('/'), action: info ? 'modified' : 'created',
      additions: changes.reduce((sum, part) => sum + (part.added ? part.count : 0), 0),
      deletions: changes.reduce((sum, part) => sum + (part.removed ? part.count : 0), 0),
    };
  }

  function list_dir(directory = '.') {
    const { target } = resolveSandboxPath(group, directory);
    return readdirSync(target, { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isFile())
      .map(entry => ({ name: entry.name, type: entry.isDirectory() ? 'directory' as const : 'file' as const }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  function search_text({ query, paths = ['.'], caseSensitive = false }: SearchTextOptions): SearchTextResult {
    if (typeof query !== 'string' || !query.trim()) throw new Error('Search query must not be empty.');
    const roots = paths.map(input => resolveSandboxPath(group, input));
    const result: SearchTextResult = { matches: [], truncated: false };
    const excluded = new Set(['node_modules', '.git', 'dist']);
    const visited = new Set<string>();
    const needle = caseSensitive ? query : query.toLowerCase();
    let entries = 0;
    let bytesRead = 0;
    let stopped = false;

    function visit(input: string) {
      if (stopped) return;
      const { target, relative } = resolveSandboxPath(group, input);
      if (relative.split(path.sep).some(part => excluded.has(part.toLowerCase())) || visited.has(target)) return;
      visited.add(target);
      if (++entries > 10_000) {
        result.truncated = stopped = true;
        return;
      }
      const info = lstatSync(target);
      if (info.isDirectory()) {
        for (const entry of list_dir(relative || '.')) {
          if (stopped) break;
          if (!excluded.has(entry.name.toLowerCase())) visit(path.join(relative, entry.name));
        }
        return;
      }
      if (!info.isFile()) return;
      if (info.size > maxTextBytes) { result.truncated = true; return; }
      if (bytesRead + info.size > 32 * maxTextBytes) {
        result.truncated = stopped = true;
        return;
      }
      const bytes = readSandboxBytes(group, relative, maxTextBytes);
      bytesRead += bytes.length;
      let content: string;
      try { content = decodeText(bytes); } catch { return; } // Lewati file biner/non-UTF-8.
      if (/[\x00-\x08\x0e-\x1f]/.test(content)) return;
      for (const [index, line] of content.split(/\r?\n/).entries()) {
        if (!(caseSensitive ? line : line.toLowerCase()).includes(needle)) continue;
        if (result.matches.length === 100) {
          result.truncated = stopped = true;
          break;
        }
        result.matches.push({ path: relative.split(path.sep).join('/'), line: index + 1, text: line.slice(0, 1000) });
        if (line.length > 1000) result.truncated = true;
      }
    }

    for (const root of roots) visit(root.relative || '.');
    return result;
  }

  return {
    list_dir,
    list_files: list_dir,
    read_file,
    search_text,
    write_file,
    patch_file(filePath: string, source: string): FileDiffSummary {
      if (Buffer.byteLength(source) > maxTextBytes) throw new Error('Patch exceeds the size limit.');
      const patches = parsePatch(source);
      const patch = patches[0];
      if (patches.length !== 1 || !patch.hunks.length) throw new Error('Expected a unified diff for one file.');
      const create = patch.oldFileName === '/dev/null';
      const remove = patch.newFileName === '/dev/null';
      const { target, relative } = resolveSandboxPath(group, filePath, create);
      if (create && (remove || optionalStat(target))) throw new Error('Patch target already exists.');
      const previous = create ? '' : read_file(filePath);
      const updated = applyPatch(previous, patch);
      if (updated === false || (remove && updated !== '')) throw new Error('Patch does not match the file.');
      if (remove) {
        rmSync(target);
        const deletions = previous ? previous.split('\n').length - Number(previous.endsWith('\n')) : 0;
        return { filePath: relative.split(path.sep).join('/'), action: 'deleted', additions: 0, deletions };
      }
      return write_file(filePath, updated);
    },
  };
}
