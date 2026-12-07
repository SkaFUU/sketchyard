// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import type { JobSummary } from './live.svelte';

/** Nur was JobLog von EventSource braucht (im Test durch eine Attrappe ersetzt). */
export interface Source {
  addEventListener(type: string, fn: (e: Event) => void): void;
  close(): void;
}

export interface JobStreamHandlers {
  backlog(lines: string[]): void;
  log(line: string): void;
  job(j: JobSummary): void;
}

/**
 * Verfolgt eine Aufgabe über /api/jobs/:id/stream. Nach „fertig“/„fehlgeschlagen“ wird genau
 * DIESE Verbindung kurz danach geschlossen – nicht die gerade aktuelle der Anzeige: Wechselt die
 * Anzeige in der Zwischenzeit auf die nächste Aufgabe (Bauen fertig → Flash startet), darf deren
 * Verbindung nicht mit zugehen, sonst bleibt dort „läuft“ stehen.
 */
export function openJobStream(id: string, h: JobStreamHandlers, mk: (url: string) => Source = (u) => new EventSource(u), closeDelay = 500): () => void {
  const src = mk(`api/jobs/${id}/stream`);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const data = (e: Event) => JSON.parse((e as MessageEvent).data);
  src.addEventListener('backlog', (e) => h.backlog(data(e)));
  src.addEventListener('log', (e) => h.log(data(e)));
  src.addEventListener('job', (e) => {
    const j = data(e) as JobSummary;
    h.job(j);
    if ((j.state === 'done' || j.state === 'failed') && !timer) timer = setTimeout(() => src.close(), closeDelay);
  });
  return () => {
    if (timer) clearTimeout(timer);
    src.close();
  };
}
