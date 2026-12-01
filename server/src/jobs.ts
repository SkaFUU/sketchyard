import { EventEmitter } from 'node:events';

/**
 * Hintergrund-Aufgaben (Downloads, Builds, Flashen). Sie laufen im Server weiter, auch wenn der
 * Browser zu ist. Die Oberfläche holt sich den Stand über /api/events.
 */
export type JobState = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  id: string;
  kind: string;
  title: string;
  device?: string;
  state: JobState;
  progress?: { done: number; total: number; text?: string };
  log: string[];
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  error?: string;
  result?: unknown;
}

export interface Ctx {
  job: Job;
  log(line: string): void;
  progress(done: number, total: number, text?: string): void;
}

const MAX_LOG = 20000;
let seq = 0;

class JobManager extends EventEmitter {
  jobs: Job[] = [];
  private locks = new Map<string, Promise<unknown>>();

  summary(j: Job) {
    const { log, result, ...rest } = j;
    return { ...rest, logLines: log.length, result };
  }

  get(id: string) {
    return this.jobs.find((j) => j.id === id);
  }

  /** Läuft schon eine gleichartige Aufgabe (z. B. derselbe Download)? Dann diese zurückgeben. */
  findActive(kind: string, title: string) {
    return this.jobs.find((j) => j.kind === kind && j.title === title && (j.state === 'queued' || j.state === 'running'));
  }

  /**
   * Startet eine Aufgabe. `lock`: Schlüssel, die nacheinander laufen müssen (z. B. „cli“: arduino-cli
   * nie zweimal gleichzeitig auf demselben Datenordner).
   */
  start(kind: string, title: string, opts: { device?: string; lock?: string[]; dedupe?: boolean }, fn: (ctx: Ctx) => Promise<unknown>): Job {
    if (opts.dedupe) {
      const cur = this.findActive(kind, title);
      if (cur) return cur;
    }
    const job: Job = { id: `${Date.now().toString(36)}-${++seq}`, kind, title, device: opts.device, state: 'queued', log: [], createdAt: Date.now() };
    this.jobs.unshift(job);
    this.prune();
    let lastEmit = 0;
    const ctx: Ctx = {
      job,
      log: (line: string) => {
        if (job.log.length < MAX_LOG) job.log.push(line);
        else if (job.log.length === MAX_LOG) job.log.push('… (Log gekürzt)');
        this.emit('log', job.id, line);
      },
      progress: (done, total, text) => {
        job.progress = { done, total, text };
        if (Date.now() - lastEmit > 300) {
          lastEmit = Date.now();
          this.emitUpdate(job);
        }
      },
    };
    const locks = opts.lock ?? [];
    const prev = Promise.all(locks.map((k) => this.locks.get(k)?.catch(() => undefined)));
    const p = prev.then(async () => {
      job.state = 'running';
      job.startedAt = Date.now();
      this.emitUpdate(job);
      try {
        job.result = await fn(ctx);
        job.state = 'done';
      } catch (e) {
        job.state = 'failed';
        job.error = (e as Error).message;
        ctx.log(`FEHLER: ${job.error}`);
      } finally {
        job.endedAt = Date.now();
        job.progress = undefined;
        this.emitUpdate(job);
      }
    });
    for (const k of locks) this.locks.set(k, p);
    this.emitUpdate(job);
    return job;
  }

  /** Wartet, bis eine Aufgabe fertig ist (für Aufrufer, die das Ergebnis brauchen). */
  wait(job: Job): Promise<Job> {
    if (job.state === 'done' || job.state === 'failed') return Promise.resolve(job);
    return new Promise((resolve) => {
      const h = (j: Job) => {
        if (j.id === job.id && (j.state === 'done' || j.state === 'failed')) {
          this.off('update', h);
          resolve(j);
        }
      };
      this.on('update', h);
    });
  }

  private emitUpdate(job: Job) {
    this.emit('update', job);
  }

  private prune() {
    const finished = this.jobs.filter((j) => j.state === 'done' || j.state === 'failed');
    if (finished.length > 60) {
      const drop = new Set(finished.slice(60));
      this.jobs = this.jobs.filter((j) => !drop.has(j));
    }
  }
}

export const jobs = new JobManager();
jobs.setMaxListeners(200);
