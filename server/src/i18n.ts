// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Sprache der Servermeldungen (A10). Der englische Text ist der Schlüssel: tr('Device not found')
 * → „Gerät nicht gefunden“ auf Deutsch; Englisch ist die Rückfallsprache.
 *
 * Die Sprache gilt je Anfrage (Kopfzeile x-sy-lang der App, sonst Accept-Language) und wandert per
 * AsyncLocalStorage mit – auch in Aufgaben (Build, Flash), die eine Anfrage startet. Arbeit ohne
 * Anfrage (MQTT-Knopf aus HA, Gerätesuche, Start) nimmt die Gerätesprache aus den Einstellungen.
 * tools/test/i18n-check.ts prüft, dass jeder tr('…')-Text in i18n/de.ts steht.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import de from './i18n/de.js';

export type Lang = 'en' | 'de';
const DICTS: Record<Lang, Record<string, string>> = { en: {}, de };
const als = new AsyncLocalStorage<Lang>();
let background: Lang = 'en';

/** Sprache für Arbeit ohne Anfrage (aus den Einstellungen, deviceLang). */
export function setBackgroundLang(l: Lang | undefined) {
  background = l === 'de' ? 'de' : 'en';
}
/** Gerätesprache (Einstellungen) – für HA-Entitätsnamen, die die App anlegt. */
export function deviceLang(): Lang {
  return background;
}
export function curLang(): Lang {
  return als.getStore() ?? background;
}
/** fn in Sprache l ausführen (auch alles, was fn asynchron anstößt). */
export function withLang<T>(l: Lang, fn: () => T): T {
  return als.run(l, fn);
}
/** Sprache aus einer Anfrage: x-sy-lang, sonst Accept-Language, sonst die Hintergrundsprache. */
export function langOf(headers: Record<string, string | string[] | undefined>): Lang {
  const pick = (s: string | undefined): Lang | null => (!s ? null : /^\s*de\b/i.test(s) ? 'de' : /^\s*en\b/i.test(s) ? 'en' : null);
  const own = headers['x-sy-lang'];
  const al = headers['accept-language'];
  return pick(Array.isArray(own) ? own[0] : own) ?? pick(Array.isArray(al) ? al[0] : al) ?? background;
}

/** Text in der aktuellen Sprache; Platzhalter {name} werden ersetzt. */
export function tr(s: string, vars?: Record<string, string | number>, lang: Lang = curLang()): string {
  const out = DICTS[lang][s] ?? s;
  return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : out;
}
