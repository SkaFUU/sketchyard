// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { tr } from './i18n.js';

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

/** Ersetzt Secret-Werte in Log-Zeilen und Fehlermeldungen (gesetzt von store.ts). */
let redactor: (s: string) => string = (s) => s;
export function setRedactor(fn: (s: string) => string) {
  redactor = fn;
}
export const redact = (s: string) => redactor(s);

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
  /** Laufende oder wartende Aufgaben einer Art für ein Gerät */
  activeFor(device: string, kind: string) {
    return this.jobs.filter((j) => j.device === device && j.kind === kind && (j.state === 'queued' || j.state === 'running'));
  }

  findActive(kind: string, title: string) {
    return this.jobs.find((j) => j.kind === kind && j.title === title && (j.state === 'queued' || j.state === 'running'));
  }

  /**
   * Startet eine Aufgabe. `lock`: Schlüssel, die nacheinander laufen müssen (z. B. „cli“: arduino-cli
   * nie zweimal gleichzeitig auf demselben Datenordner).
   */
  start(kind: string, title: string, opts: { device?: string; lock?: string[]; dedupe?: boolean; after?: Promise<unknown> }, fn: (ctx: Ctx) => Promise<unknown>): Job {
    if (opts.dedupe) {
      const cur = this.findActive(kind, title);
      if (cur) return cur;
    }
    const job: Job = { id: `${Date.now().toString(36)}-${++seq}`, kind, title, device: opts.device, state: 'queued', log: [], createdAt: Date.now() };
    this.jobs.unshift(job);
    this.prune();
    let lastEmit = 0;
    let later: NodeJS.Timeout | undefined;
    const ctx: Ctx = {
      job,
      log: (raw: string) => {
        const line = redactor(raw);
        if (job.log.length < MAX_LOG) job.log.push(line);
        else if (job.log.length === MAX_LOG) job.log.push(tr('… (log truncated)'));
        this.emit('log', job.id, line);
      },
      progress: (done, total, text) => {
        job.progress = { done, total, text };
        // höchstens alle 300 ms; der letzte Stand kommt immer an (sonst bliebe „Übertragen … %“ beim Warten stehen)
        if (later) return;
        later = setTimeout(() => {
          later = undefined;
          lastEmit = Date.now();
          if (job.state === 'running') this.emitUpdate(job);
        }, Math.max(0, lastEmit + 300 - Date.now()));
      },
    };
    const locks = opts.lock ?? [];
    // `after`: erst danach einreihen – die Locks werden erst dann belegt, sonst blockiert die wartende
    // Aufgabe (z. B. Einzel-Flash hinter dem Sammel-Update) dessen eigene Schritte (Verklemmung)
    const enqueue = () => {
      const prev = Promise.all(locks.map((k) => this.locks.get(k)?.catch(() => undefined)));
      const p = prev.then(async () => {
        job.state = 'running';
        job.startedAt = Date.now();
        this.emitUpdate(job);
        try {
          const r = await fn(ctx);
          // Ergebnis (z. B. Compiler-Meldungen) ebenfalls ohne Secrets
          job.result = r === undefined ? r : JSON.parse(redactor(JSON.stringify(r)));
          job.state = 'done';
        } catch (e) {
          job.state = 'failed';
          job.error = redactor((e as Error).message);
          ctx.log(tr('ERROR: {msg}', { msg: job.error }));
        } finally {
          clearTimeout(later);
          job.endedAt = Date.now();
          job.progress = undefined;
          this.emitUpdate(job);
        }
      });
      for (const k of locks) this.locks.set(k, p);
    };
    if (opts.after) void opts.after.catch(() => undefined).then(enqueue);
    else enqueue();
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
    if (job.state === 'done' || job.state === 'failed') this.scheduleSave();
  }

  // ---- Fertige Aufgaben samt Log überstehen einen Neustart ----
  private file: string | null = null;
  private saveTimer: NodeJS.Timeout | null = null;

  persistTo(file: string) {
    this.file = file;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Job[];
      this.jobs.push(...saved.filter((j) => j.state === 'done' || j.state === 'failed'));
    } catch {
      /* noch keine */
    }
  }

  private scheduleSave() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(async () => {
      this.saveTimer = null;
      const keep = this.jobs.filter((j) => j.state === 'done' || j.state === 'failed').slice(0, 40).map((j) => ({ ...j, log: j.log.slice(-3000) }));
      const tmp = `${this.file}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(keep));
      await fsp.rename(tmp, this.file!);
    }, 1000);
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
