// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Live-Zustand vom Server (Server-Sent Events): Hintergrund-Aufgaben und Gerätestatus.
import type { LogLine, Runtime } from './types';

export interface JobSummary {
  id: string;
  kind: string;
  title: string;
  device?: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  progress?: { done: number; total: number; text?: string };
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  error?: string;
  result?: any;
  logLines: number;
}
export interface DevStatus {
  online: boolean;
  ip?: string;
  via?: string;
  checkedAt: number;
  lastOnline?: number;
}

/** KI-Schnittstelle (MCP): Zustand, offene Flash-Anfragen, Aktivität */
export interface McpRequest {
  id: string;
  device: string;
  firmware: string;
  firmwareVersion?: string;
  builtAt?: string;
  createdAt: number;
  expiresAt: number;
  state: string;
}
export interface McpState {
  enabled: boolean;
  write: boolean;
  flash: boolean;
  create: boolean;
  hasToken: boolean;
  tokenAt?: string;
  port?: number;
  portError?: string;
  listening?: number;
  listenError?: string;
  sdk?: string;
  activity: { at: string; tool: string; target?: string; ok: boolean }[];
  requests: McpRequest[];
}

export const live = $state({
  jobs: [] as JobSummary[],
  status: {} as Record<string, DevStatus>,
  /** Meldungen der Geräte selbst (Baustein status) */
  runtime: {} as Record<string, Runtime>,
  connected: false,
  mcp: null as McpState | null,
});

type LogListener = (device: string, line: LogLine) => void;
const logListeners = new Set<LogListener>();
/** Live-Logzeilen der Geräte. Gibt Abmelde-Funktion zurück. */
export function onDevLog(fn: LogListener) {
  logListeners.add(fn);
  return () => logListeners.delete(fn);
}

type Listener = (j: JobSummary) => void;
const finished = new Set<Listener>();

/** Callback, wenn eine Aufgabe fertig wird (z. B. Liste neu laden). Gibt Abmelde-Funktion zurück. */
export function onJobFinished(fn: Listener) {
  finished.add(fn);
  return () => finished.delete(fn);
}

export function connect() {
  const es = new EventSource('api/events');
  es.onopen = () => (live.connected = true);
  es.onerror = () => (live.connected = false);
  es.addEventListener('jobs', (e) => (live.jobs = JSON.parse((e as MessageEvent).data)));
  es.addEventListener('status', (e) => (live.status = JSON.parse((e as MessageEvent).data)));
  es.addEventListener('runtime', (e) => (live.runtime = JSON.parse((e as MessageEvent).data)));
  es.addEventListener('devstate', (e) => {
    const { name, runtime } = JSON.parse((e as MessageEvent).data) as { name: string; runtime: Runtime };
    live.runtime[name] = runtime;
  });
  es.addEventListener('devlog', (e) => {
    const { name, line } = JSON.parse((e as MessageEvent).data) as { name: string; line: LogLine };
    for (const f of logListeners) f(name, line);
  });
  es.addEventListener('mcp', (e) => (live.mcp = JSON.parse((e as MessageEvent).data)));
  es.addEventListener('job', (e) => {
    const j = JSON.parse((e as MessageEvent).data) as JobSummary;
    const i = live.jobs.findIndex((x) => x.id === j.id);
    const before = i >= 0 ? live.jobs[i].state : undefined;
    if (i >= 0) live.jobs[i] = j;
    else live.jobs.unshift(j);
    if ((j.state === 'done' || j.state === 'failed') && before !== j.state) for (const f of finished) f(j);
  });
}

export const activeJobs = () => live.jobs.filter((j) => j.state === 'running' || j.state === 'queued');
export const jobFor = (device: string) => live.jobs.find((j) => j.device === device);
