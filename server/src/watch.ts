// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import { DATA } from './config.js';
import { tr } from './i18n.js';
import { isInternal } from './internal.js';

/*
 * SY_WATCH (0.21): Live-Wertetabelle wie „Variable beobachten“ in TIA.
 * Das Gerät (device-lib sy/watch.h) sendet nur, solange die App es anfordert:
 *   sketchyard/<id>/dev/watch/set  ← {"on":60}  (s, höchstens 120; 0 = aus; "full":1 = alles neu)
 *   sketchyard/<id>/dev/watch/meta → {"total":N,"from":i,"items":[{"n","t","rw","min","max"}]} (in Teilen)
 *   sketchyard/<id>/dev/watch      → {"Name":Wert,…}  nur geänderte, höchstens 2×/s
 *   sketchyard/<id>/dev/watch/w    ← {"n":"Sollwert","v":42,"u":"<wer>"}  nur RW-Variablen, Grenzen prüft das Gerät
 *   sketchyard/<id>/dev/watch/ack  → {"n":…,"ok":true,"v":…} bzw. {"n":…,"ok":false,"err":"range"}
 * Hier: Zustand je Gerät (Liste aus den Teilen zusammengesetzt, Werte zusammengeführt, letzte Antwort).
 * Schreiben ist nur Administratoren erlaubt (HA: Ingress nur für Admins; Docker: Passwort) und lässt
 * sich abschalten (App-Option watch_write bzw. SKETCHYARD_WATCH_WRITE=0). Keine Werte auf Platte.
 */

export const WATCH_SECONDS = 60;
export const WATCH_MAX = 32;

export type WatchType = 'bool' | 'i8' | 'u8' | 'i16' | 'u16' | 'i32' | 'u32' | 'i64' | 'u64' | 'f32' | 'f64' | 'str';
const TYPES = new Set<string>(['bool', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32', 'i64', 'u64', 'f32', 'f64', 'str']);

export interface WatchItem {
  n: string;
  t: WatchType;
  rw: boolean;
  min?: number;
  max?: number;
}
export type WatchValue = number | boolean | string | null;
export interface WatchAck {
  n: string;
  ok: boolean;
  v?: WatchValue;
  err?: string;
  at: number;
}

interface DevWatch {
  total?: number;
  parts: Map<number, WatchItem[]>;
  items?: WatchItem[]; // vollständige Liste
  values: Record<string, WatchValue>;
  valuesAt?: number;
  metaAt?: number;
  ack?: WatchAck;
  requestedAt?: number;
}

const state = new Map<string, DevWatch>();
const get = (id: string) => {
  let s = state.get(id);
  if (!s) state.set(id, (s = { parts: new Map(), values: {} }));
  return s;
};

const isRec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function parseItem(x: unknown): WatchItem | null {
  if (!isRec(x) || typeof x.n !== 'string' || !x.n || typeof x.t !== 'string' || !TYPES.has(x.t)) return null;
  const it: WatchItem = { n: x.n.slice(0, 64), t: x.t as WatchType, rw: x.rw === true && x.t !== 'str' };
  if (it.rw) {
    if (typeof x.min !== 'number' || typeof x.max !== 'number') return null;
    it.min = x.min;
    it.max = x.max;
  }
  return it;
}

function assemble(s: DevWatch, now: number) {
  if (!s.parts.has(0)) return;
  s.items = [...s.parts.keys()].sort((a, b) => a - b).flatMap((k) => s.parts.get(k)!);
  s.metaAt = now;
  const names = new Set(s.items.map((i) => i.n));
  for (const k of Object.keys(s.values)) if (!names.has(k)) delete s.values[k];
}

/** Meldung des Geräts (kind: watch, watch/meta, watch/ack). Kaputte Meldungen werden ignoriert. */
export function onWatchMessage(id: string, kind: string, payload: string, now = Date.now()) {
  let js: unknown;
  try {
    js = JSON.parse(payload);
  } catch {
    return;
  }
  if (!isRec(js)) return;
  const s = get(id);
  if (kind === 'watch/meta') {
    const total = js.total, from = js.from;
    if (typeof total !== 'number' || typeof from !== 'number' || !Array.isArray(js.items) || total < 0 || total > WATCH_MAX || from < 0 || from > total) return;
    if (from === 0 || s.total !== total) {
      s.parts = new Map();
      s.total = total;
      s.metaAt = undefined;
    }
    const items = js.items.map(parseItem).filter((x): x is WatchItem => !!x);
    s.parts.set(from, items);
    // vollständig, sobald die Teile lückenlos bis total reichen (übergroße Einträge lässt das Gerät aus)
    if (from + js.items.length >= total) assemble(s, now);
  } else if (kind === 'watch') {
    // Werte kommen erst nach der ganzen Liste – auch wenn ein Teil Einträge ausgelassen hat
    if (s.parts.has(0) && !s.metaAt) assemble(s, now);
    for (const [k, v] of Object.entries(js)) {
      if (v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') s.values[k] = typeof v === 'string' ? v.slice(0, 64) : v;
    }
    s.valuesAt = now;
  } else if (kind === 'watch/ack') {
    if (typeof js.n !== 'string' || typeof js.ok !== 'boolean') return;
    const v = js.v;
    s.ack = { n: js.n, ok: js.ok, at: now, ...(js.ok && (typeof v === 'number' || typeof v === 'boolean' || v === null) ? { v } : {}), ...(typeof js.err === 'string' ? { err: js.err.slice(0, 16) } : {}) };
    if (js.ok && s.ack.v !== undefined) s.values[js.n] = s.ack.v;
  }
}

/** Anforderung gesendet (für „wartet auf das Gerät“). */
export function noteRequested(id: string, now = Date.now()) {
  get(id).requestedAt = now;
}
/** Liste fehlt: das Gerät soll alles neu senden. */
export const needsFull = (id: string) => !state.get(id)?.items;

/** Anzeige: Liste mit Werten; live = Werte oder Liste in den letzten 3 s (das Gerät sendet nur Änderungen). */
export function watchView(id: string, now = Date.now()) {
  const s = state.get(id);
  const items = (s?.items ?? []).map((i) => ({ ...i, v: s!.values[i.n] ?? null }));
  return {
    items,
    complete: !!s?.items,
    lastAt: Math.max(s?.valuesAt ?? 0, s?.metaAt ?? 0) || undefined,
    requestedAt: s?.requestedAt,
    ack: s?.ack,
    now,
  };
}

/** Prüfung vor dem Senden (das Gerät prüft selbst noch einmal). Fehlertext oder ''. */
export function checkWrite(id: string, n: string, v: unknown): string {
  const it = state.get(id)?.items?.find((i) => i.n === n);
  if (!it) return 'unknown';
  if (!it.rw) return 'read_only';
  const x = typeof v === 'boolean' ? (v ? 1 : 0) : v;
  if (typeof x !== 'number' || !Number.isFinite(x)) return 'type';
  if (it.t === 'bool') return x === 0 || x === 1 ? '' : 'range';
  if (it.t !== 'f32' && it.t !== 'f64' && !Number.isInteger(x)) return 'type';
  if (x < (it.min ?? -Infinity) || x > (it.max ?? Infinity)) return 'range';
  return '';
}

/** Wer schreibt (für das Log am Gerät und hier): ohne Steuerzeichen, höchstens 24 Zeichen. */
export const cleanWho = (s: string) => s.replace(/[\u0000-\u001f\u007f"\\]/g, '?').trim().slice(0, 24) || '?';

/** Schreiben eingeschaltet? HA-App: Option watch_write (fehlt = an); sonst SKETCHYARD_WATCH_WRITE (0 = aus). */
export function writeEnabled(inHa: boolean): boolean {
  if (process.env.SKETCHYARD_WATCH_WRITE === '0') return false;
  if (!inHa) return true;
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, 'options.json'), 'utf8')).watch_write !== false;
  } catch {
    return true;
  }
}

/** Kann das Gerät SY_WATCH? '' = ja, sonst der Grund (englischer Schlüssel für tr). */
export function watchSupport(def: { board: { fqbn: string }; sketchyard?: { lora?: unknown; status?: boolean; logs?: unknown; ha?: unknown } }): string {
  const b = def.sketchyard;
  if (!b) return 'SY_WATCH needs the Sketchyard library';
  if (b.lora) return 'SY_WATCH: not on LoRa devices (airtime)';
  if (def.board.fqbn.startsWith('arduino:avr:')) return 'SY_WATCH: not on AVR boards (Arduino Mega/Uno) in this version';
  if (!b.status && !b.logs && !b.ha) return 'SY_WATCH needs the connection to the broker – switch on the block logs, status or ha';
  return '';
}

/** Nur für Tests. */
export const _resetWatch = () => state.clear();

/** Wer darf schreiben? Nur die App (nie MCP); HA: Ingress-Benutzer; Docker: Passwort oder nur 127.0.0.1. */
export function watchWriterFor(req: FastifyRequest, inHa: boolean, auth: boolean): { who?: string; why?: string } {
  if (!writeEnabled(inHa)) return { why: tr('Writing is switched off in the app options (watch_write)') };
  if (isInternal(req)) return { why: tr('The AI interface can only read values') };
  if (inHa) {
    const h = req.headers['x-remote-user-display-name'] ?? req.headers['x-remote-user-name'];
    return { who: cleanWho(typeof h === 'string' && h ? h : 'admin') };
  }
  if (auth) return { who: 'admin' };
  const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return { who: 'local' };
  return { why: tr('Writing needs a password (SKETCHYARD_AUTH=1) or Home Assistant') };
}
