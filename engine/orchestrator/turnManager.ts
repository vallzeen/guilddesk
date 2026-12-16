export function abortError(): Error {
  return new DOMException('Turn stopped', 'AbortError');
}

export function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

export interface TurnContext {
  readonly id: symbol;
  readonly groupId: string;
  readonly signal: AbortSignal;
}

interface Job {
  context: TurnContext;
  controller: AbortController;
  work: (context: TurnContext) => Promise<unknown>;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
}

interface GroupQueue {
  active?: Job;
  waiting: Job[];
}

/** Lock tetap dimiliki sampai work benar-benar settles, termasuk sesudah abort. */
export class TurnManager {
  private groups = new Map<string, GroupQueue>();
  private toolLocks = new Map<string, Promise<void>>();

  async runTool<T>(groupId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.toolLocks.get(groupId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current, () => current);
    this.toolLocks.set(groupId, chained);
    await previous.catch(() => {});
    try {
      return await work();
    } finally {
      release();
      if (this.toolLocks.get(groupId) === chained) {
        this.toolLocks.delete(groupId);
      }
    }
  }

  run<T>(groupId: string, work: (context: TurnContext) => Promise<T>): Promise<T> {
    let queue = this.groups.get(groupId);
    if (!queue) {
      queue = { waiting: [] };
      this.groups.set(groupId, queue);
    }
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        context: { id: Symbol(groupId), groupId, signal: controller.signal }, controller, work,
        resolve: (result) => resolve(result as T), reject,
      };
      queue.waiting.push(job);
      this.drain(groupId, queue);
    });
  }

  stop(groupId: string): void {
    const queue = this.groups.get(groupId);
    if (!queue) return;
    // Kosongkan snapshot sebelum abort listener dapat menambahkan giliran baru.
    const cancelled = queue.waiting.splice(0);
    for (const job of cancelled) {
      job.controller.abort();
      job.reject(abortError());
    }
    queue.active?.controller.abort();
  }

  stopAll(): void {
    for (const groupId of [...this.groups.keys()]) {
      this.stop(groupId);
    }
  }

  isBusy(groupId: string): boolean {
    return Boolean(this.groups.get(groupId)?.active);
  }

  private drain(groupId: string, queue: GroupQueue): void {
    if (queue.active) return;
    const job = queue.waiting.shift();
    if (!job) {
      if (this.groups.get(groupId) === queue) this.groups.delete(groupId);
      return;
    }
    queue.active = job;
    void (async () => {
      try {
        checkAbort(job.context.signal);
        const result = await job.work(job.context);
        checkAbort(job.context.signal);
        job.resolve(result);
      } catch (error) {
        job.reject(job.context.signal.aborted ? abortError() : error);
      } finally {
        if (queue.active === job) queue.active = undefined;
        this.drain(groupId, queue);
      }
    })();
  }
}
