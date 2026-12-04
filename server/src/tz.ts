// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Zeitzone (IANA-Name wie Europe/Vienna) → POSIX-Regel für das Gerät (TZ-Variable, z. B.
 * "CET-1CEST,M3.5.0,M10.5.0/3"). Abgeleitet aus den Zeitzonendaten von Node (Intl): Abstand zu UTC
 * im Winter/Sommer und die beiden Umstellungen eines Jahres als „n-ter Wochentag im Monat“.
 * Zonen ohne feste Regel (Umstellung je Jahr verschieden) bekommen die Regel des aktuellen Jahres.
 */
import { UserError } from './util.js';
import { tr } from './i18n.js';

const MIN = 60_000;

/** Abstand zu UTC in Minuten zu einem Zeitpunkt. */
function offsetAt(tz: string, ms: number): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(ms));
  const s = p.find((x) => x.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(s);
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

/** Abkürzung (CET, CEST, EST …) – nur Buchstaben, sonst null. */
function abbr(tz: string, ms: number): string | null {
  for (const loc of ['en-GB', 'en-US', 'en-AU', 'en-IN', 'en-NZ']) {
    const p = new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms));
    const s = p.find((x) => x.type === 'timeZoneName')?.value ?? '';
    if (/^[A-Z]{3,6}$/.test(s)) return s;
  }
  return null;
}

/** POSIX-Abstand: Stunden WESTLICH von UTC positiv, z. B. +60 min → "-1", -210 → "3:30". */
function posixOffset(min: number): string {
  const w = -min;
  const a = Math.abs(w);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `${w < 0 ? '-' : ''}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** Umstellungen im Jahr y: Zeitpunkt (UTC ms) und Abstand davor/danach. */
function transitions(tz: string, y: number) {
  const out: { at: number; from: number; to: number }[] = [];
  const start = Date.UTC(y, 0, 1);
  const end = Date.UTC(y + 1, 0, 1);
  let prev = offsetAt(tz, start);
  for (let t = start + 6 * 60 * MIN; t <= end; t += 6 * 60 * MIN) {
    const o = offsetAt(tz, t);
    if (o !== prev) {
      // auf die Minute genau suchen
      let lo = t - 6 * 60 * MIN;
      let hi = t;
      while (hi - lo > MIN) {
        const mid = lo + Math.floor((hi - lo) / 2 / MIN) * MIN;
        if (offsetAt(tz, mid) === prev) lo = mid;
        else hi = mid;
      }
      out.push({ at: hi, from: prev, to: o });
      prev = o;
    }
  }
  return out;
}

/** Umstellung als POSIX-Regel Mm.w.d/zeit (Ortszeit VOR der Umstellung). */
function rule(at: number, before: number): string {
  const l = new Date(at + before * MIN);  // Ortszeit als UTC-Felder
  const y = l.getUTCFullYear();
  const mo = l.getUTCMonth();
  const day = l.getUTCDate();
  const dim = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const week = day + 7 > dim ? 5 : Math.ceil(day / 7);
  const mins = l.getUTCHours() * 60 + l.getUTCMinutes();
  const time = mins === 120 ? '' : `/${Math.floor(mins / 60)}${mins % 60 ? `:${String(mins % 60).padStart(2, '0')}` : ''}`;
  return `M${mo + 1}.${week}.${l.getUTCDay()}${time}`;
}

/** Alle Zeitzonen-Namen, die Node kennt (für die Auswahl in der App). */
export function timeZones(): string[] {
  const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  return list.includes('UTC') ? list : ['UTC', ...list];
}

/** POSIX-Regel für eine Zeitzone, year: Bezugsjahr (Standard: aktuelles). */
export function posixTz(tz: string, year = new Date().getUTCFullYear()): string {
  if (tz === 'UTC' || tz === 'Etc/UTC') return 'UTC0';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new UserError(tr('Time zone “{tz}” unknown (example: Europe/Vienna)', { tz }));
  }
  const trans = transitions(tz, year);
  const jan = Date.UTC(year, 0, 15);
  if (trans.length < 2) {
    const o = offsetAt(tz, jan);
    return `${abbr(tz, jan) ?? 'STD'}${posixOffset(o)}`;
  }
  // Normalzeit = kleinerer Abstand; Beginn der Sommerzeit = Umstellung auf den größeren
  const toDst = trans.find((t) => t.to > t.from)!;
  const toStd = trans.find((t) => t.to < t.from)!;
  const std = toStd.to;
  const dst = toDst.to;
  const stdName = abbr(tz, toStd.at + MIN) ?? 'STD';
  let dstName = abbr(tz, toDst.at + MIN) ?? 'DST';
  if (dstName === stdName) dstName = 'DST';
  const dstOff = dst - std === 60 ? '' : posixOffset(dst);
  return `${stdName}${posixOffset(std)}${dstName}${dstOff},${rule(toDst.at, toDst.from)},${rule(toStd.at, toStd.from)}`;
}
