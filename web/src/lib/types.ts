// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { t } from './i18n';

export interface BoardValue {
  core: string;
  fqbn: string;
  options: Record<string, string>;
}

/** Standard-Zugangsdaten (api/defaults) – Passwörter nur als „gesetzt“ */
export interface Defaults {
  wifi: { ssid: string; passwordSet: boolean };
  mqtt: { host: string; port: number | null; username: string; passwordSet: boolean };
  missing: ('wifi_ssid' | 'wifi_password' | 'mqtt_host' | 'mqtt_user' | 'mqtt_password')[];
}

export interface DeviceSummary {
  name: string;
  /** 1.1: Anzeigename (friendly_name), nur in der App */
  friendlyName?: string;
  error?: string;
  project?: string;
  core?: string;
  fqbn?: string;
  board?: string;
  host?: string;
  /** ota.host leer: IP, die das Gerät gerade per MQTT meldet */
  hostState?: string;
  port?: number;
  ota: boolean;
  method?: 'espota' | 'http' | 'none';
  protected: boolean;
  installed?: { id: string; version?: string; at: number };
  version?: string;
  status?: { online: boolean; ip?: string; via?: string; lastOnline?: number };
  lastBuild?: { id: string; at: number; ok: boolean; version?: string };
  /** MQTT-Gerät, aber unter „MQTT für Geräte“ fehlen Benutzer oder Passwort-Secret */
  mqttNoAuth?: boolean;
  /** 1.0: eigener MQTT-Zugang; mqttForeign = anderer Broker als der Standard */
  mqttOwn?: boolean;
  mqttForeign?: boolean;
  /** WLAN aus den Standard-Zugangsdaten oder eigenes */
  wifiMode?: 'default' | 'own';
  lastFlash?: { id: string; at: number; ok: boolean; version?: string; esphome?: boolean };
  latestFirmware?: { id: string; version?: string; builtAt: string };
  updateDue: boolean;
  knownBad?: string;
  /** M7: neueste für dieses Gerät freie neuere Version desselben Cores */
  coreNewer?: string;
  /** M7: nur gesperrte neuere Versionen – Hinweis mit Grund statt Abzeichen */
  coreNewerBlocked?: string;
  /** M7: Core vor der letzten Umstellung, solange noch installiert (Rückweg) */
  corePrev?: string;
  running: { id: string; kind: string }[];
  /** was das Gerät selbst meldet (Baustein status, mDNS) */
  runtime?: Runtime;
  runningVersion?: string;
  blocks?: { status: boolean; logs: boolean; ota: boolean; network: boolean; version?: string; loraGw?: boolean; loraNet?: boolean; /** SY_WATCH möglich (0.21) */ watch?: boolean };
  /** Klarname des Boards (nur wenn der Core geladen ist) */
  boardName?: string;
  /** neuere Geräte-Bibliothek mit Änderungen für dieses Gerät */
  libUpdate?: LibUpdate;
  /** 0.26.1: OTA-Passwort geändert, auf dem Gerät gilt noch das bisherige (nächster Flash wechselt) */
  otaPwPending?: boolean;
}

/** pinned: Version steht fest in der Definition, ein Bau muss die neue ausdrücklich mitnehmen */
export interface LibUpdate {
  from: string;
  to: string;
  pinned: boolean;
  changes: string[];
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
  /** Baustein sleep: Weckgrund (start/timer/pin), Aufwachen seit dem Start, nächste Schlafdauer (s), „Wach bleiben“ aktiv */
  wake?: string;
  wakes?: number;
  sleep_s?: number;
  stay_awake?: boolean;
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

/** Startgrund der Geräte-Bibliothek → verständlich. Ältere Bibliotheken (bis 0.6.x) melden Deutsch. */
const RESET: Record<string, string> = {
  'power on': 'power on',
  Einschalten: 'power on', // i18n-ok
  watchdog: 'watchdog',
  Watchdog: 'watchdog',
  crash: 'crash',
  Absturz: 'crash', // i18n-ok
  restart: 'software restart',
  Neustart: 'software restart', // i18n-ok
  'reset button': 'reset button',
  'Reset-Taste': 'reset button', // i18n-ok
  brownout: 'brownout',
  Unterspannung: 'brownout', // i18n-ok
  'USB (flash/monitor)': 'USB (flash/monitor)',
  'USB (Flashen/Monitor)': 'USB (flash/monitor)', // i18n-ok
  'new firmware': 'new firmware',
  'neue Firmware': 'new firmware', // i18n-ok
  other: 'unknown',
  anderer: 'unknown', // i18n-ok
};
export const resetText = (s: string) => (RESET[s] ? t(RESET[s]) : s);

export function fmtUptime(s?: number) {
  if (s === undefined) return '–';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : m ? `${m} min` : `${s} s`;
}

/** „zuletzt gesehen vor …“ (B8) */
export function fmtAgo(at?: number) {
  if (!at) return '';
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return t('just now');
  if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} h ago', { n: Math.floor(s / 3600) });
  return t('{n} d ago', { n: Math.floor(s / 86400) });
}

export type LibSpec = string | { git: string } | { local: string };

export function specLabel(s: LibSpec) {
  if (typeof s === 'string') return s;
  if ('git' in s) return `git: ${s.git}`;
  return `local: ${s.local}`;
}
