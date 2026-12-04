// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Einfache Hash-Navigation (#/device/xyz?tab=libs) – funktioniert ohne Server-Routing (Ingress).
function parse() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs ?? '')) as Record<string, string>, parts: path.split('/').filter(Boolean).map(decodeURIComponent) };
}

export const route = $state(parse());

window.addEventListener('hashchange', () => Object.assign(route, parse()));

export function go(path: string) {
  location.hash = path;
}
