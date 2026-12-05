// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Einfache Hash-Navigation (#/device/xyz?tab=libs) – funktioniert ohne Server-Routing (Ingress).
import { leaveOk, unsaved } from './pending';

function parse() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs ?? '')) as Record<string, string>, parts: path.split('/').filter(Boolean).map(decodeURIComponent) };
}

export const route = $state(parse());

const pathOf = (h: string) => h.replace(/^#/, '').split('?')[0] || '/';
let last = location.hash;
// Seitenwechsel mit ungespeicherten Pin-Zeilen erst nach Rückfrage (M2): Adresse zurücksetzen, fragen, dann weiter
window.addEventListener('hashchange', async () => {
  const next = location.hash;
  if (unsaved.size && pathOf(next) !== pathOf(last)) {
    history.replaceState(null, '', last || '#/');
    if (!(await leaveOk())) return;
    history.replaceState(null, '', next);
  }
  last = next;
  Object.assign(route, parse());
});

export function go(path: string) {
  location.hash = path;
}
