// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Relative URLs (ohne führenden „/“) – funktioniert direkt und hinter HA-Ingress.
// Jede Anfrage sagt dem Server die Sprache (Fehlermeldungen, Build-Hinweise kommen dann passend).
import { lang, locale } from './i18n.svelte';

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: { 'x-sy-lang': lang() } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined || method === 'POST' || method === 'PUT' || method === 'PATCH') {
    init.headers = { 'content-type': 'application/json', 'x-sy-lang': lang() };
    init.body = JSON.stringify(body ?? {});
  }
  const r = await fetch(url.replace(/^\//, ''), init);
  const text = await r.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  // Sitzung abgelaufen/abgemeldet (Docker-Anmeldung) → neu laden zeigt die Anmeldung
  if (r.status === 401 && (data as { auth?: boolean })?.auth) location.reload();
  if (!r.ok) throw new Error((data as { error?: string })?.error ?? `${r.status} ${r.statusText}`);
  return data as T;
}

export const get = <T = any>(u: string) => call<T>('GET', u);
export const post = <T = any>(u: string, b?: unknown) => call<T>('POST', u, b);
export const put = <T = any>(u: string, b?: unknown) => call<T>('PUT', u, b);
export const patch = <T = any>(u: string, b?: unknown) => call<T>('PATCH', u, b);
export const del = <T = any>(u: string, b?: unknown) => call<T>('DELETE', u, b);
export const enc = encodeURIComponent;
/** Schaltplan eines Geräts (A35) – neuer Tab schickt kein x-sy-lang, darum die Sprache in der Adresse */
export const wiringUrl = (device: string) => `api/devices/${enc(device)}/wiring?lang=${lang()}`;

export function fmtBytes(n?: number) {
  if (n === undefined || n === null) return '–';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

export function fmtTime(t?: number | string) {
  if (!t) return '–';
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Firmware-Kennung 20261203-210700 → „03.12. 21:07“ (de) bzw. „3 Dec 21:07“ (en) */
export function fwDate(id: string) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(id);
  if (!m) return id;
  if (lang() === 'de') return `${m[3]}.${m[2]}. ${m[4]}:${m[5]}`;
  const mon = new Date(Date.UTC(+m[1], +m[2] - 1, 1)).toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  return `${+m[3]} ${mon} ${m[4]}:${m[5]}`;
}
