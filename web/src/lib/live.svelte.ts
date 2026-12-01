// Live-Zustand vom Server (Server-Sent Events): Hintergrund-Aufgaben und Gerätestatus.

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

export const live = $state({
  jobs: [] as JobSummary[],
  status: {} as Record<string, DevStatus>,
  connected: false,
});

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
