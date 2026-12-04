// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Sprache der Oberfläche. Der englische Text ist der Schlüssel: t('Build') → „Bauen“ auf Deutsch.
// Englisch ist damit immer die Rückfallsprache; eine neue Sprache = eine Datei in i18n/ (Wörterbuch
// Englisch → Sprache) plus Eintrag in LANGS/DICTS. tools/test/i18n-check.ts findet fehlende Texte.
// Platzhalter: t('Flash {name}?', { name }) – in der Übersetzung dieselben {namen}.
import { setLangSource, t, type Lang } from './i18n';

export { t };
export type { Lang };
export const LANGS: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'de', label: 'Deutsch' },
];
const KEY = 'sketchyard.lang';

/** HA-Benutzersprache (Ingress läuft in einem iframe derselben Herkunft), sonst Browser. */
function detect(): Lang {
  const pick = (s: string | null | undefined): Lang | null => (!s ? null : /^de\b/i.test(s) ? 'de' : /^en\b/i.test(s) ? 'en' : null);
  try {
    const own = localStorage.getItem(KEY);
    if (own === 'en' || own === 'de') return own;
  } catch {
    /* kein Speicher */
  }
  try {
    if (window.parent !== window) {
      const p = window.parent;
      const ha = pick(JSON.parse(p.localStorage.getItem('selectedLanguage') ?? 'null')) ?? pick(p.document.documentElement.lang);
      if (ha) return ha;
    }
  } catch {
    /* andere Herkunft – nicht lesbar */
  }
  for (const l of navigator.languages ?? [navigator.language]) {
    const p = pick(l);
    if (p) return p;
  }
  return 'en';
}

const state = $state<{ lang: Lang }>({ lang: typeof window === 'undefined' ? 'en' : detect() });
setLangSource(() => state.lang);
if (typeof document !== 'undefined') document.documentElement.lang = state.lang;

export function lang(): Lang {
  return state.lang;
}
/** Sprache wählen (merkt sich der Browser); null = wieder automatisch. */
export function setLang(l: Lang | null) {
  try {
    if (l) localStorage.setItem(KEY, l);
    else localStorage.removeItem(KEY);
  } catch {
    /* egal */
  }
  state.lang = l ?? detect();
  document.documentElement.lang = state.lang;
}
export function langChosen(): boolean {
  try {
    return !!localStorage.getItem(KEY);
  } catch {
    return false;
  }
}

/** Zahl/Datum im Format der Sprache */
export const locale = () => (state.lang === 'de' ? 'de-AT' : 'en-GB');
