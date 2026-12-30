// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA } from './config.js';
import { redactSecrets } from './store.js';
import { ensureDir } from './util.js';

/*
 * Was die Geräte selbst melden (Baustein status/logs über MQTT): online, laufende Version,
 * Uptime, Reset-Grund, Safe-Mode … und die Live-Logs (Ringpuffer, letzte Zeilen als Datei).
 */

export interface DevReport {
  version?: string;
  lib?: string;
  uptime?: number;
  ip?: string;
  reset?: string;
  at?: string;
  safe_mode?: boolean;
  boots?: number;
  loop_max_ms?: number;
  rssi?: number;
  heap?: number;
  stable?: boolean;
  /** Baustein sleep: Weckgrund (start/timer/pin), Aufwachen seit dem Start, nächste Schlafdauer, „Wach bleiben“ */
  wake?: string;
  wakes?: number;
  sleep_s?: number;
  stay_awake?: boolean;
}
export interface Runtime {
  /** Gerät hat sich per MQTT gemeldet (avail online/offline) */
  online?: boolean;
  /** Zeitpunkt des letzten Wechsels auf online (für statusIp: nur Berichte danach zählen) */
  onlineAt?: number;
  report?: DevReport;
  reportAt?: number;
  /** Version aus dem mDNS-TXT-Eintrag (ESP mit Bibliothek) */
  mdnsVersion?: string;
}
export interface LogLine {
  t: number; // Empfangszeit
  lvl: 'D' | 'I' | 'W' | 'E';
  up?: number; // Sekunden seit Gerätestart
  msg: string;
}

export const runtime = new Map<string, Runtime>();
export const devEvents = new EventEmitter();
devEvents.setMaxListeners(200);

const RING = 500;
const logs = new Map<string, LogLine[]>();
const LOGDIR = path.join(DATA, 'logs');
const logFile = (name: string) => path.join(LOGDIR, `${name}.log`);

const rt = (name: string) => {
  let r = runtime.get(name);
  if (!r) runtime.set(name, (r = {}));
  return r;
};

/**
 * live: gerade vom Gerät gesendet, nicht der am Broker gehaltene Stand. Dafür gibt es zusätzlich 'live', auch
 * wenn sich der gespeicherte Stand nicht ändert (Geräte mit Baustein sleep bleiben am Broker immer „online“).
 */
export function setAvail(name: string, online: boolean, live = false) {
  const r = rt(name);
  if (r.online !== online) {
    r.online = online;
    if (online) r.onlineAt = Date.now();
    devEvents.emit('state', name, r);
  }
  if (live && online) devEvents.emit('live', name);
}

export function setReport(name: string, rep: DevReport, live = false) {
  const r = rt(name);
  r.report = rep;
  r.reportAt = Date.now();
  if (r.online === undefined) {
    r.online = true;
    r.onlineAt = r.reportAt;
  }
  devEvents.emit('state', name, r);
  if (live && r.online) devEvents.emit('live', name, rep);
}

export function setMdnsVersion(name: string, v: string | undefined) {
  const r = rt(name);
  if (r.mdnsVersion === v) return;
  r.mdnsVersion = v;
  devEvents.emit('state', name, r);
}

/** Zeile vom Gerät: „L|sekunden|text“. */
export function parseLog(raw: string): LogLine {
  const m = /^([DIWE])\|(\d+)\|([\s\S]*)$/.exec(raw);
  return m ? { t: Date.now(), lvl: m[1] as LogLine['lvl'], up: Number(m[2]), msg: m[3] } : { t: Date.now(), lvl: 'I', msg: raw };
}

const pending = new Map<string, string[]>();
let flushTimer: NodeJS.Timeout | null = null;

export function addLog(name: string, raw: string) {
  const line = parseLog(redactSecrets(raw));
  const list = logs.get(name) ?? loadLogsSync(name);
  list.push(line);
  if (list.length > RING) list.splice(0, list.length - RING);
  logs.set(name, list);
  devEvents.emit('log', name, line);
  pending.set(name, [...(pending.get(name) ?? []), JSON.stringify(line)]);
  if (!flushTimer) flushTimer = setTimeout(() => void flushLogs(), 2000);
}

async function flushLogs() {
  flushTimer = null;
  await ensureDir(LOGDIR);
  for (const [name, lines] of pending) {
    pending.delete(name);
    const f = logFile(name);
    await fsp.appendFile(f, lines.join('\n') + '\n');
    // Datei klein halten: ab 4000 Zeilen auf die letzten 2000 kürzen
    const st = await fsp.stat(f).catch(() => null);
    if (st && st.size > 600_000) {
      const all = (await fsp.readFile(f, 'utf8')).trim().split('\n');
      if (all.length > 4000) await fsp.writeFile(f, all.slice(-2000).join('\n') + '\n');
    }
  }
}

function loadLogsSync(name: string): LogLine[] {
  try {
    const all = fs.readFileSync(logFile(name), 'utf8').trim().split('\n').slice(-RING);
    return all.map((l) => JSON.parse(l) as LogLine);
  } catch {
    return [];
  }
}

export function getLogs(name: string, n = 300): LogLine[] {
  const list = logs.get(name) ?? loadLogsSync(name);
  logs.set(name, list);
  return list.slice(-n);
}

export async function clearLogs(name: string) {
  logs.set(name, []);
  await fsp.rm(logFile(name), { force: true });
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * IP, die das Gerät gerade selbst meldet (dev/state), als Ersatz für ein leeres ota.host. Nur eine gültige
 * IPv4 (kein Hostname aus MQTT), nur solange das Gerät online ist und nur aus einem Bericht, der nach dem
 * letzten Wechsel auf online kam – ein gehaltener alter Status zählt nicht. Wird nie gespeichert.
 * Genutzt wird sie nur beim Flash aus der Oberfläche, nach Bestätigung genau dieser IP (flash.ts otaTarget).
 */
export function statusIp(name: string): string | undefined {
  const r = runtime.get(name);
  const ip = r?.report?.ip;
  if (r?.online !== true || r.reportAt === undefined || r.onlineAt === undefined || r.reportAt < r.onlineAt) return undefined;
  return typeof ip === 'string' && IPV4.test(ip) && !/^(0|127)\./.test(ip) ? ip : undefined;
}

/**
 * „läuft“: nur was das Gerät selbst meldet (MQTT-Status oder mDNS). Sonst weiß die App nur, was
 * sie zuletzt geflasht hat.
 */
export function runningVersion(name: string): string | undefined {
  const r = runtime.get(name);
  return r?.report?.version ?? r?.mdnsVersion;
}
