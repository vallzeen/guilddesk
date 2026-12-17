import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ChatGroup, EngineWsEvent, TerminalExecution } from '../../shared/protocol.js';
import { resolveSandboxPath } from './fsSandbox.js';

export function terminalEnvironmentContext(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return 'Lingkungan Terminal: Windows (cmd.exe). DILARANG memakai perintah POSIX/Linux seperti grep, cat, ls, head, tail, sed, awk, touch, rm -rf, atau test -f. Gunakan tool internal (list_files, read_file, search_text) atau perintah Windows/lintas platform seperti findstr /n, dir, type, atau node -e.';
  }
  const os = platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform;
  const shell = platform === 'android' ? '/system/bin/sh' : '/bin/sh';
  return `Lingkungan Terminal: ${os} (${shell}). Gunakan tool internal (list_files, read_file, search_text) untuk membaca dan mencari file, atau perintah yang sesuai dengan shell ini.`;
}

export function terminalFailureHint(output: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === 'win32' && /is not recognized as an internal or external command/i.test(output)) {
    return 'Command POSIX tidak tersedia di Windows cmd.exe. Gunakan search_text/read_file/list_files atau findstr/node -e.';
  }
  return undefined;
}

interface Job {
  group: ChatGroup;
  execution: TerminalExecution;
  update: (execution: TerminalExecution) => void;
  finish: (execution: TerminalExecution) => void;
  child?: ChildProcess;
  stopped: boolean;
}

export class TerminalRunner {
  private jobs = new Map<string, Job>();

  constructor(private emit: (event: EngineWsEvent) => void) {}

  run(group: ChatGroup, command: string, update: Job['update']): Promise<TerminalExecution> {
    if (!command.trim() || command.includes('\0')) throw new Error('Invalid terminal command.');
    const execution: TerminalExecution = {
      id: randomUUID(), command, cwd: group.directoryPath, stdout: '', stderr: '',
      status: group.executionMode === 'safe' ? 'waiting_approval' : 'running',
    };
    return new Promise(resolve => {
      const job: Job = { group, execution, update, finish: resolve, stopped: false };
      this.jobs.set(execution.id, job);
      try {
        update({ ...execution });
        if (execution.status === 'running') this.start(job);
      } catch (error) {
        this.jobs.delete(execution.id);
        throw error;
      }
    });
  }

  executeImmediate(
    cwd: string,
    command: string,
    options: {
      signal?: AbortSignal;
      onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void;
    } = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    if (!command.trim() || command.includes('\0')) throw new Error('Invalid terminal command.');
    resolveSandboxPath({ directoryPath: cwd }, '.');
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let stopped = false;

      const child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const killTree = () => {
        if (stopped) return;
        stopped = true;
        if (process.platform === 'win32' && child.pid) {
          execFile('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, error => {
            if (error) child.kill('SIGKILL');
          });
        } else if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
        } else {
          child.kill('SIGKILL');
        }
      };

      const onAbort = () => killTree();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) killTree();

      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout = (stdout + chunk).slice(-128 * 1024);
        options.onOutput?.('stdout', chunk);
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-128 * 1024);
        options.onOutput?.('stderr', chunk);
      });
      child.once('error', error => {
        const msg = `${error.message}\n`;
        stderr = (stderr + msg).slice(-128 * 1024);
        options.onOutput?.('stderr', msg);
      });
      child.once('close', code => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', onAbort);
        resolve({ stdout, stderr, exitCode: stopped ? 1 : (code ?? 1) });
      });
    });
  }

  decide(groupId: string, execId: string, decision: 'approve' | 'reject'): boolean {
    const job = this.jobs.get(execId);
    if (!job || job.group.id !== groupId || job.execution.status !== 'waiting_approval') return false;
    if (decision === 'reject') this.complete(job, 'rejected');
    else {
      job.execution.status = 'running';
      job.update({ ...job.execution });
      this.start(job);
    }
    return true;
  }

  stop(groupId?: string) {
    for (const job of this.jobs.values()) {
      if ((groupId !== undefined && groupId !== job.group.id) || job.stopped) continue;
      job.stopped = true;
      if (!job.child) {
        this.complete(job, 'rejected');
        continue;
      }
      this.output(job, 'stderr', 'Execution cancelled.\n');
      const child = job.child;
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, error => {
          if (error) child.kill('SIGKILL');
        });
      } else if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      } else child.kill('SIGKILL');
    }
  }

  private output(job: Job, stream: 'stdout' | 'stderr', chunk: string) {
    job.execution[stream] = (job.execution[stream] + chunk).slice(-128 * 1024);
    this.emit({ type: 'terminal:output', groupId: job.group.id, execId: job.execution.id, stream, chunk });
  }

  private complete(job: Job, status: TerminalExecution['status'], exitCode?: number) {
    if (!this.jobs.delete(job.execution.id)) return;
    job.execution.status = status;
    if (exitCode !== undefined) job.execution.exitCode = exitCode;
    const result = { ...job.execution };
    try {
      job.update(result);
    } finally {
      job.finish(result);
    }
  }

  private start(job: Job) {
    if (!this.jobs.has(job.execution.id) || job.child || job.stopped) return;
    try {
      resolveSandboxPath(job.group, '.');
      const child = spawn(job.execution.command, {
        cwd: job.group.directoryPath, shell: true, windowsHide: true,
        detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
      });
      job.child = child;
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => this.output(job, 'stdout', chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => this.output(job, 'stderr', chunk));
      child.once('error', error => this.output(job, 'stderr', `${error.message}\n`));
      child.once('close', code => {
        this.complete(job, code === 0 && !job.stopped ? 'success' : 'error', code ?? undefined);
      });
    } catch (error) {
      this.output(job, 'stderr', `${error instanceof Error ? error.message : String(error)}\n`);
      this.complete(job, 'error');
    }
  }
}
