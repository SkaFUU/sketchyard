// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJobStream, type Source } from '../../web/src/lib/jobstream.js';

class FakeSource implements Source {
  closed = false;
  fns = new Map<string, (e: Event) => void>();
  constructor(public url: string) {}
  addEventListener(type: string, fn: (e: Event) => void) {
    this.fns.set(type, fn);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    if (!this.closed) this.fns.get(type)?.({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('Log-Bereich: „fertig“ der vorigen Aufgabe schließt nicht den Stream der nächsten (Bauen → Handy-Flash)', async () => {
  const srcs: FakeSource[] = [];
  const mk = (u: string) => {
    const s = new FakeSource(u);
    srcs.push(s);
    return s;
  };
  const shown: Record<string, string> = {};
  const h = (id: string) => ({ backlog: () => undefined, log: () => undefined, job: (j: { state: string }) => (shown[id] = j.state) });

  // Bauen läuft und wird fertig → Abschluss-Timer startet
  const closeBuild = openJobStream('build', h('build') as never, mk, 20);
  srcs[0].emit('job', { id: 'build', state: 'done' });
  // gleich danach wechselt die Anzeige auf den Flash (wie InstallDialog/UsbFlash → onjob)
  closeBuild();
  openJobStream('flash', h('flash') as never, mk, 20);
  assert.equal(srcs[1].url, 'api/jobs/flash/stream');
  srcs[1].emit('job', { id: 'flash', state: 'running' });
  await sleep(40); // alter Timer wäre jetzt abgelaufen
  assert.equal(srcs[1].closed, false, 'Stream des Flash-Jobs darf offen bleiben');
  srcs[1].emit('job', { id: 'flash', state: 'done' });
  assert.equal(shown.flash, 'done', 'Kopfzeile zeigt „fertig“, nicht „läuft“');
  await sleep(40);
  assert.equal(srcs[1].closed, true, 'nach „fertig“ schließt der eigene Stream');
});

test('Log-Bereich: Backlog und Zeilen kommen an, „fehlgeschlagen“ schließt ebenfalls', async () => {
  let s!: FakeSource;
  const lines: string[] = [];
  let state = '';
  openJobStream('x', { backlog: (l) => lines.push(...l), log: (l) => lines.push(l), job: (j) => (state = j.state) }, (u) => (s = new FakeSource(u)), 10);
  s.emit('backlog', ['a', 'b']);
  s.emit('log', 'c');
  s.emit('job', { id: 'x', state: 'failed' });
  assert.deepEqual(lines, ['a', 'b', 'c']);
  assert.equal(state, 'failed');
  await sleep(25);
  assert.equal(s.closed, true);
});
