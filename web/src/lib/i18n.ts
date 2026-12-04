// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Kern der Übersetzung ohne Svelte (läuft auch in Node-Tests, z. B. lib/usb/*). Die Sprache liefert
// i18n.svelte.ts (reaktiv); ohne sie gilt Englisch. Der englische Text ist der Schlüssel.
import de from './i18n/de';

export type Lang = 'en' | 'de';
export const DICTS: Record<Lang, Record<string, string>> = { en: {}, de };

let current: () => Lang = () => 'en';
/** Von i18n.svelte.ts gesetzt: liest die (reaktive) Sprache. */
export function setLangSource(f: () => Lang) {
  current = f;
}

/** Übersetzen; Platzhalter {name} aus p. */
export function t(s: string, p?: Record<string, string | number>): string {
  const r = DICTS[current()][s] ?? s;
  return p ? r.replace(/\{(\w+)\}/g, (m, k: string) => (k in p ? String(p[k]) : m)) : r;
}
