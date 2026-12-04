// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
export const toasts = $state<{ id: number; text: string; err: boolean }[]>([]);
let n = 0;

/** Kurze Meldung unten rechts; Fehler bleiben länger stehen. */
export function toast(text: string, err = false) {
  const id = ++n;
  toasts.push({ id, text, err });
  setTimeout(() => {
    const i = toasts.findIndex((t) => t.id === id);
    if (i >= 0) toasts.splice(i, 1);
  }, err ? 9000 : 3500);
}

/** Führt eine Aktion aus und zeigt Fehler als Meldung. */
export async function tryDo<T>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (ok) toast(ok);
    return r;
  } catch (e) {
    toast((e as Error).message, true);
    return undefined;
  }
}
