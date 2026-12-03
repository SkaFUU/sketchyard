export interface BoardValue {
  core: string;
  fqbn: string;
  options: Record<string, string>;
}

export interface DeviceSummary {
  name: string;
  error?: string;
  project?: string;
  core?: string;
  fqbn?: string;
  board?: string;
  host?: string;
  port?: number;
  ota: boolean;
  method?: 'espota' | 'http' | 'none';
  protected: boolean;
  installed?: { id: string; version?: string; at: number };
  version?: string;
  status?: { online: boolean; ip?: string; via?: string; lastOnline?: number };
  lastBuild?: { id: string; at: number; ok: boolean; version?: string };
  lastFlash?: { id: string; at: number; ok: boolean; version?: string };
  latestFirmware?: { id: string; version?: string; builtAt: string };
  updateDue: boolean;
  knownBad?: string;
  running: { id: string; kind: string }[];
  /** was das Gerät selbst meldet (Baustein status, mDNS) */
  runtime?: Runtime;
  runningVersion?: string;
  blocks?: { status: boolean; logs: boolean; ota: boolean; network: boolean; version?: string };
}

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
  rssi_pct?: number;
  reconnects?: number;
  temp?: number;
  /** WLAN am Gerät eingegeben (Notfall-Hotspot/Improv) */
  wifi_stored?: boolean;
  /** verbunden mit dem am Gerät eingegebenen WLAN */
  wifi_from_store?: boolean;
}
export interface Runtime {
  online?: boolean;
  report?: DevReport;
  reportAt?: number;
  mdnsVersion?: string;
}
export interface LogLine {
  t: number;
  lvl: 'D' | 'I' | 'W' | 'E';
  up?: number;
  msg: string;
}

/** Startgrund der Geräte-Bibliothek → verständlich (Kaltstart heißt im Gerät „Einschalten“) */
const RESET: Record<string, string> = { Einschalten: 'Strom an', Neustart: 'Neustart per Software', anderer: 'unbekannt' };
export const resetText = (s: string) => RESET[s] ?? s;

export function fmtUptime(s?: number) {
  if (s === undefined) return '–';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`;
}

export type LibSpec = string | { git: string } | { local: string };

export function specLabel(s: LibSpec) {
  if (typeof s === 'string') return s;
  if ('git' in s) return `git: ${s.git}`;
  return `local: ${s.local}`;
}
