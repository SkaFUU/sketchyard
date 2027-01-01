// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import YAML, { Scalar, type Tags } from 'yaml';
import { P } from './config.js';
import { setRedactor } from './jobs.js';
import { checkName, ensureDir, exists, readJson, safeJoin, UserError, writeFileAtomic, writeJson } from './util.js';
import { tr } from './i18n.js';
import { validateIo, type IoItem } from './io.js';
import { getProfile, listProfiles } from './profiles.js';
import { isReservedWord, masksValue } from './secretpolicy.js';

// ---------- Gerätedefinition ----------

export class Secret {
  constructor(public name: string) {}
  toString() {
    return `!secret ${this.name}`;
  }
}

const secretTag = {
  tag: '!secret',
  identify: (v: unknown) => v instanceof Secret,
  resolve: (str: string) => new Secret(str),
  stringify: (item: Scalar) => (item.value as Secret).name,
};
export const yamlTags: Tags = [secretTag as never];

export type LibSpec = string | { git: string } | { local: string };

export interface DeviceDef {
  name: string;
  project: string;
  board: {
    core: string; // packager:arch@version
    fqbn: string; // packager:arch:board (ohne Optionen)
    options?: Record<string, string>;
    all_tools?: boolean; // Notfall: alle Werkzeuge des Cores laden
  };
  libraries?: LibSpec[];
  defines?: Record<string, unknown>;
  ota?: { method?: 'espota' | 'http' | 'none'; host?: string; port?: number; password?: unknown };
  /** Geschützt (z. B. Heizung, Rollläden): Flashen nur in der Oberfläche nach Eintippen des Namens. */
  protected?: boolean;
  /** 1.1: Anzeigename nur in der App. `name` bleibt (Topics, Hostname, HA-Kennung, Ordner hängen daran). */
  friendly_name?: string;
  /** Bausteine der Geräte-Bibliothek Sketchyard (feste Bibliotheksversion je Gerät). */
  sketchyard?: Blocks;
  /** Pin-Tabelle (E/A) → sketchyard_io.h */
  io?: IoItem[];
  /** Hardware-Profil (heltec-tracker …): sperrt die Pins der fest verbauten Hardware in der Pin-Tabelle */
  profile?: string;
}

export interface Blocks {
  version?: string;
  network?: { type: 'wifi' | 'ethernet'; chip?: 'w5500' | 'w5100s' | 'enc28j60' | 'lan8720'; cs?: number; ssid?: unknown; password?: unknown; restart_s?: number; tx_power?: number; /** 0.23: Ethernet (LAN8720) → WLAN-Rückfall nach so vielen s, mit ssid/password */ fallback_s?: number; hotspot?: { after_min?: number; password?: unknown }; improv?: boolean };
  ota?: boolean | { window_s?: number; watchdog_s?: number; safe_boots?: number };
  status?: boolean;
  logs?: boolean | { level?: 'debug' | 'info' | 'warn' | 'error' };
  /** 1.0: eigener MQTT-Zugang dieses Geräts statt „MQTT für Geräte“ aus den Einstellungen.
   *  Passwort nur als !secret (nie Klartext); user als Text oder !secret. */
  mqtt?: { host: string; port?: number; user?: unknown; password?: unknown };
  /** HA-Entitäten aus dem Sketch (HaSensor …). device_id: Kennung des HA-Geräts (Umzug: alte
   *  Kennung behalten), prefix: Discovery-Prefix (Standard homeassistant). */
  ha?: boolean | { device_id?: string; prefix?: string };
  /** Uhrzeit: Zeitzone als Name (Europe/Vienna), NTP-Server, Koordinaten für Sonnenzeiten,
   *  ha: Diagnose „Zeit gültig“/„letzte Synchronisation“ (Standard an, nur mit Baustein ha). */
  time?: boolean | { tz?: string; ntp?: string[]; lat?: number; lon?: number; ha?: boolean };
  /** Persist-Variablen (Persist<T>): Änderungen höchstens alle interval_s Sekunden sichern (Standard 60). */
  persist?: { interval_s?: number };
  /** Funk statt Netzwerk (SX1262, nur EU868): Frequenz MHz, Bandbreite kHz, SF, CR (4/5…4/8), Sync-Word,
   *  TCXO-Spannung (0 = Quarz), Sendeleistung dBm, Schlüssel als !secret (32 Hex-Zeichen), Pins. */
  lora?: {
    key?: unknown;
    /** A31: Name des Gateways – der Schlüssel wird aus dessen net_key abgeleitet (schließt key aus). */
    network?: string;
    frequency?: number;
    bandwidth?: number;
    spreading_factor?: number;
    coding_rate?: string | number;
    sync_word?: number;
    tcxo?: number;
    power?: number;
    /** A33 (ab 0.20): so viel % der Sendezeit bleiben Antworten auf Befehle vorbehalten (0–50, Standard 20). */
    cmd_reserve_pct?: number;
    /** 1.3: so oft (s) fragt das Gerät nach Befehlen, wenn es sonst nichts sendet (0 = aus, Standard 5). */
    poll_s?: number;
    /** 1.3: HA zeigt Befehle sofort als Zustand (Schalter springt nicht zurück); nicht für Cover und Lock. */
    assume_state?: boolean;
    pins?: { nss?: number; sck?: number; mosi?: number; miso?: number; rst?: number; busy?: number; dio1?: number };
  };
  /** LoRa-Gateway (mit network + ha): Funkgeräte (Baustein lora) an den Broker. devices: Name des Geräts
   *  (wie in der App) + Schlüssel als !secret (ohne key: der aus dem Baustein lora des Geräts in der App).
   *  Funkwerte wie bei lora – müssen bei Gateway und Geräten gleich sein. */
  lora_gateway?: Omit<NonNullable<Blocks['lora']>, 'key' | 'network' | 'cmd_reserve_pct' | 'poll_s' | 'assume_state'> & {
    /** 1.3: so lange (Minuten) wird ein unbestätigter Befehl wiederholt (0 = unbegrenzt, Standard 60). */
    cmd_valid_min?: number;
    /** A31: Hauptschlüssel des Netzes als !secret (32 Hex) – Geräte mit lora.network: <gateway> bekommen abgeleitete Schlüssel. */
    net_key?: unknown;
    devices?: { name?: string; key?: unknown }[];
    /** A31: nur ohne net_key – Sperrliste beim ersten Start der nächsten Firmware leeren (SY_LORA_GW_CLEAR_BLOCKS).
     *  Einmalig: nach einem erfolgreichen Bau entfernt die App den Eintrag wieder. */
    clear_blocks?: boolean;
    /** A33: Netz-ID (1…65535) für Gateways ohne net_key – die App würfelt sie einmal und speichert sie offen
     *  (kein Geheimnis). Mit net_key kommt die Netz-ID aus dem Hauptschlüssel. */
    net_id?: number;
  };
  /** Tiefschlaf zwischen den Meldungen (ESP32/ESP8266, mit network): seconds = Schlafdauer (0 = nur Weck-Pin
   *  bzw. ESP8266 nur Taster an RST), awake_s = höchstens so lange wach je Aufwachen, wake_pin/wake_level:
   *  Weck-Pin (ESP32: RTC-GPIO, C3: GPIO 0–5; ESP8266: keiner – Brücke GPIO16 → RST). */
  sleep?: boolean | { seconds?: number; awake_s?: number; wake_pin?: number; wake_level?: 'low' | 'high' };
  /** Werte aus Home Assistant aufs Gerät (A24): Name → Entity-ID oder { entity, attribute }. Die App
   *  publiziert sie retained auf sketchyard/<id>/in/<name> (mit network + ha). */
  ha_values?: Record<string, string | { entity: string; attribute?: string }>;
}

export interface DeviceEntry {
  file: string;
  yaml: string;
  def?: DeviceDef; // ungeprüfte Secrets (Secret-Objekte)
  error?: string;
}

export const checkDeviceName = (name: string) => checkName(name, tr('Device name'));
const devFile = (name: string) => path.join(P.devices, `${checkDeviceName(name)}.yaml`);

export function parseDeviceYaml(text: string): DeviceDef {
  let doc: DeviceDef;
  try {
    doc = YAML.parse(text, { customTags: yamlTags }) as DeviceDef;
  } catch (e) {
    // Syntaxfehler (z. B. Schlüssel doppelt) ist ein Eingabefehler, kein Serverfehler
    throw new UserError(tr('Device definition: {msg}', { msg: (e as Error).message }));
  }
  validateDevice(doc);
  return doc;
}

export const MAX_FRIENDLY = 60;
function checkFriendlyName(v: unknown) {
  if (typeof v !== 'string' || !v.trim() || [...v].length > MAX_FRIENDLY || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v))
    throw new UserError(tr('“friendly_name”: text with 1 to {n} characters in one line', { n: MAX_FRIENDLY }));
}

export function validateDevice(d: DeviceDef) {
  if (!d || typeof d !== 'object') throw new UserError(tr('Definition is empty'));
  if (!d.name) throw new UserError(tr('“{key}” missing', { key: 'name' }));
  checkName(d.name, tr('Device name'));
  if (!d.project) throw new UserError(tr('“{key}” missing', { key: 'project' }));
  checkName(d.project, tr('Project name'));
  if (!d.board?.core || !/^[^:@\s#]+:[^:@\s#]+@[\w.+-]+$/.test(d.board.core))
    throw new UserError(tr('“board.core” missing or wrong, example: rp2040:rp2040@5.6.1'));
  if (typeof d.board.fqbn !== 'string' || !/^[^:\s#]+:[^:\s#]+:[^:\s#]+$/.test(d.board.fqbn))
    throw new UserError(tr('“board.fqbn” missing or wrong, example: rp2040:rp2040:wiznet_5500_evb_pico2'));
  const [pk, ar] = d.board.fqbn.split(':');
  if (!d.board.core.startsWith(`${pk}:${ar}@`)) throw new UserError(tr('“board.core” does not match “board.fqbn”'));
  // Alles, was roh in die erzeugte sketch.yaml kommt, ohne Zeilenumbruch/Steuerzeichen und ohne YAML-Sonderzeichen
  for (const [k, v] of Object.entries(d.board.options ?? {}))
    if (!/^[\w.+-]+$/.test(k) || !/^[\w.+-]+$/.test(String(v))) throw new UserError(tr('Invalid board option “{name}”', { name: `${k}=${String(v)}` }));
  if (d.libraries && !Array.isArray(d.libraries)) throw new UserError(tr('“libraries” must be a list'));
  for (const l of d.libraries ?? []) {
    if (typeof l === 'string') {
      if (!/^[^\x00-\x1f\x7f:#]+@[\w.+-]+$/.test(l)) throw new UserError(tr('Library “{name}”: write Name@Version (no “:”, “#” or line breaks)', { name: l }));
    } else if (l && typeof l === 'object' && ('git' in l || 'local' in l)) {
      const v = 'git' in l ? l.git : l.local;
      if (typeof v !== 'string' || !v || /[\x00-\x1f\x7f]/.test(v)) throw new UserError(tr('Library entry not understood: {s}', { s: JSON.stringify(l) }));
    } else throw new UserError(tr('Library entry not understood: {s}', { s: JSON.stringify(l) }));
  }
  if (d.friendly_name !== undefined && d.friendly_name !== null) checkFriendlyName(d.friendly_name);
  if (d.protected !== undefined && typeof d.protected !== 'boolean') throw new UserError(tr('“protected” must be true or false'));
  if (d.defines && (typeof d.defines !== 'object' || Array.isArray(d.defines))) throw new UserError(tr('“defines” must be a mapping NAME: value'));
  for (const k of Object.keys(d.defines ?? {})) if (!/^[A-Za-z_]\w*$/.test(k)) throw new UserError(tr('Invalid define name “{name}”', { name: k }));
  const b = d.sketchyard;
  if (b !== undefined && b !== null) {
    if (typeof b !== 'object') throw new UserError(tr('“sketchyard” must be a mapping of the blocks'));
    if (b.network && !['wifi', 'ethernet'].includes(b.network.type)) throw new UserError(tr('sketchyard.network.type: wifi or ethernet'));
    if (b.network?.chip && !['w5500', 'w5100s', 'enc28j60', 'lan8720'].includes(b.network.chip)) throw new UserError(tr('sketchyard.network.chip: w5500, w5100s, enc28j60 or lan8720'));
    const mq = b.mqtt;
    if (mq !== undefined && mq !== null) {
      if (typeof mq !== 'object' || Array.isArray(mq) || typeof mq.host !== 'string' || !/^[A-Za-z0-9.:_-]+$/.test(mq.host.trim()))
        throw new UserError(tr('sketchyard.mqtt: needs host: (IP or name of the broker)'));
      if (mq.port !== undefined && mq.port !== null && !(Number.isInteger(mq.port) && mq.port >= 1 && mq.port <= 65535)) throw new UserError(tr('sketchyard.mqtt.port: whole number 1 to 65535'));
      if (mq.user !== undefined && mq.user !== null && !(mq.user instanceof Secret) && (typeof mq.user !== 'string' || /[\x00-\x1f\x7f]/.test(mq.user)))
        throw new UserError(tr('sketchyard.mqtt.user: text or !secret'));
      if (mq.password !== undefined && mq.password !== null && !(mq.password instanceof Secret)) throw new UserError(tr('sketchyard.mqtt.password: only as !secret (never plain text)'));
    }
    if (b.version !== undefined && !/^\d+\.\d+\.\d+$/.test(String(b.version))) throw new UserError(tr('sketchyard.version: e.g. 0.3.0'));
    if (b.lora !== undefined && b.lora !== null && (typeof b.lora !== 'object' || Array.isArray(b.lora))) throw new UserError(tr('sketchyard.lora must be a mapping (at least key: !secret …)'));
    if (b.lora && typeof b.lora === 'object' && b.lora.network !== undefined && b.lora.network !== null) {
      if (typeof b.lora.network !== 'string' || !b.lora.network) throw new UserError(tr('sketchyard.lora.network: name of the gateway'));
      if (b.lora.key !== undefined && b.lora.key !== null) throw new UserError(tr('sketchyard.lora: either key (own key) or network (derived key), not both'));
    }
    if (b.sleep !== undefined && b.sleep !== null && typeof b.sleep !== 'boolean' && (typeof b.sleep !== 'object' || Array.isArray(b.sleep)))
      throw new UserError(tr('sketchyard.sleep: true or a mapping (seconds, awake_s, wake_pin, wake_level)'));
    const g = b.lora_gateway;
    if (g !== undefined && g !== null) {
      const noList = g && typeof g === 'object' && (g.devices === undefined || g.devices === null);
      if (typeof g !== 'object' || Array.isArray(g) || (noList ? g.net_key === undefined || g.net_key === null : !Array.isArray(g.devices)))
        throw new UserError(tr('sketchyard.lora_gateway must be a mapping with devices: (list of name + key: !secret …) and/or net_key: !secret …'));
      for (const x of g.devices ?? []) if (!x || typeof x !== 'object' || typeof x.name !== 'string' || !x.name) throw new UserError(tr('sketchyard.lora_gateway.devices: each entry needs name: (device name)'));
      if (g.clear_blocks !== undefined && g.clear_blocks !== null && typeof g.clear_blocks !== 'boolean') throw new UserError(tr('sketchyard.lora_gateway.clear_blocks: true or false'));
      if (g.net_id !== undefined && g.net_id !== null && !(Number.isInteger(g.net_id) && g.net_id >= 1 && g.net_id <= 0xffff)) throw new UserError(tr('sketchyard.lora_gateway.net_id: whole number 1 to 65535'));
    }
  }
  if (d.profile !== undefined) {
    const p = getProfile(d.profile);
    if (!p) throw new UserError(tr('“profile”: unknown hardware profile – known: {list}', { list: listProfiles().map((x) => x.id).join(', ') }));
    if (p.fqbn !== d.board.fqbn) throw new UserError(tr('“profile” {id} belongs to the board {fqbn}', { id: p.id, fqbn: p.fqbn }));
  }
  validateIo(d.io, Object.keys(d.defines ?? {}));
}

export async function listDevices(): Promise<DeviceEntry[]> {
  await ensureDir(P.devices);
  const files = (await fsp.readdir(P.devices)).filter((f) => f.endsWith('.yaml')).sort();
  const out: DeviceEntry[] = [];
  for (const f of files) {
    const file = path.join(P.devices, f);
    let yaml: string;
    try {
      yaml = await fsp.readFile(file, 'utf8');
    } catch {
      continue; // inzwischen gelöscht (gleichzeitiger Aufruf)
    }
    try {
      out.push({ file, yaml, def: parseDeviceYaml(yaml) });
    } catch (e) {
      out.push({ file, yaml, error: (e as Error).message });
    }
  }
  return out;
}

export async function getDevice(name: string): Promise<DeviceEntry> {
  const file = devFile(name);
  if (!(await exists(file))) throw new UserError(tr('Device “{name}” does not exist', { name }));
  const yaml = await fsp.readFile(file, 'utf8');
  try {
    return { file, yaml, def: parseDeviceYaml(yaml) };
  } catch (e) {
    return { file, yaml, error: (e as Error).message };
  }
}

export async function loadDevice(name: string): Promise<DeviceDef> {
  const e = await getDevice(name);
  if (!e.def) throw new UserError(tr('Definition of “{name}” faulty: {err}', { name, err: e.error ?? '' }));
  return e.def;
}

export async function saveDeviceYaml(name: string, yaml: string): Promise<DeviceDef> {
  const def = parseDeviceYaml(yaml);
  if (def.name !== name) throw new UserError(tr('“name” in the file ({found}) must be “{name}”', { found: def.name, name }));
  await writeFileAtomic(devFile(name), yaml);
  return def;
}

export async function createDevice(def: DeviceDef, comment?: string): Promise<void> {
  validateDevice(def);
  const file = devFile(def.name);
  if (await exists(file)) throw new UserError(tr('Device “{name}” already exists', { name: def.name }));
  const doc = new YAML.Document(def, { customTags: yamlTags });
  if (comment) doc.commentBefore = comment;
  await writeFileAtomic(file, doc.toString({ lineWidth: 0 }));
}

export async function deleteDevice(name: string) {
  await fsp.rm(devFile(name), { force: true });
  // Build-Zwischenstand (nur Cache) mit weg; Firmware-Archiv bleibt
  await fsp.rm(path.join(P.builds, path.basename(name)), { recursive: true, force: true });
}

/** 1.1: Anzeigename setzen (leer oder gleich dem Gerätenamen = entfernen). Ändert nur die App-Anzeige. */
export async function setFriendlyName(name: string, value: unknown): Promise<string | undefined> {
  if (value !== undefined && value !== null && typeof value !== 'string') checkFriendlyName(value);
  const v = ((value as string | null | undefined) ?? '').trim();
  const set = v && v !== name ? v : undefined;
  if (set) checkFriendlyName(set);
  await patchDevice(name, (doc) => {
    if (set) doc.setIn(['friendly_name'], set);
    else doc.deleteIn(['friendly_name']);
  });
  return set;
}

async function dirBytes(dir: string): Promise<number> {
  let n = 0;
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) n += await dirBytes(f);
    else if (e.isFile()) n += (await fsp.stat(f)).size;
  }
  return n;
}

const TRASH = '_sy-trash-';
/** Beim Start: Reste eines abgebrochenen clearBuildFiles entfernen (Fehler, z. B. gesperrte Dateien: nächster Start). */
export async function cleanBuildTrash(): Promise<void> {
  for (const e of await fsp.readdir(P.builds, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !e.name.startsWith(TRASH) || (await exists(path.join(P.devices, `${e.name}.yaml`)))) continue;
    await fsp.rm(path.join(P.builds, e.name), { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * 1.1: nur den Build-Zwischenstand des Geräts löschen – das Firmware-Archiv (P.firmware, für den Rückweg) bleibt.
 * Erst umbenennen (ein Schritt), dann löschen: ein gleich danach gestarteter Build bekommt einen leeren Ordner.
 */
export async function clearBuildFiles(name: string, busy: () => boolean): Promise<{ bytes: number }> {
  await getDevice(name); // muss es geben, Name geprüft
  const dir = path.join(P.builds, path.basename(name));
  const check = () => {
    if (busy()) throw new UserError(tr('“{name}” is being built or flashed right now – try again afterwards', { name }));
  };
  check();
  if (!(await exists(dir))) return { bytes: 0 };
  const bytes = await dirBytes(dir);
  check(); // nochmals direkt vor dem Umbenennen, dazwischen kein await
  const trash = path.join(P.builds, `${TRASH}${path.basename(name)}-${Date.now().toString(36)}`);
  await fsp.rename(dir, trash);
  await fsp.rm(trash, { recursive: true, force: true });
  return { bytes };
}

/** „Löschen“ wie bei ESPHome (0.24): Gerät + Projekt. Das Projekt bleibt, wenn ein anderes Gerät es nutzt. */
export async function deleteDeviceAndProject(name: string, project: string | undefined): Promise<{ projectKept?: string; usedBy?: string[]; projectDeleted?: string; files?: string[] }> {
  await deleteDevice(name);
  if (!project) return {};
  const usedBy = (await listDevices()).map((d) => d.def).filter((d) => d?.project === project).map((d) => d!.name);
  if (usedBy.length) return { projectKept: project, usedBy };
  const dir = projectDir(project);
  const files = await listFilesRel(dir);
  await fsp.rm(dir, { recursive: true, force: true });
  return { projectDeleted: project, files };
}

async function listFilesRel(dir: string, base = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fsp.readdir(path.join(dir, base), { withFileTypes: true }).catch(() => [])) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFilesRel(dir, rel)));
    else out.push(rel);
  }
  return out;
}

/** Ändert einzelne Felder, Kommentare und !secret-Einträge bleiben erhalten. */
export async function patchDevice(name: string, fn: (doc: YAML.Document) => void | Promise<void>): Promise<DeviceDef> {
  const file = devFile(name);
  if (!(await exists(file))) throw new UserError(tr('Device “{name}” does not exist', { name }));
  const doc = YAML.parseDocument(await fsp.readFile(file, 'utf8'), { customTags: yamlTags });
  await fn(doc);
  const text = doc.toString({ lineWidth: 0 });
  return saveDeviceYaml(name, text);
}

// ---------- Secrets ----------

export async function loadSecrets(): Promise<Record<string, unknown>> {
  let s: Record<string, unknown> = {};
  try {
    s = (YAML.parse(await fsp.readFile(P.secrets, 'utf8')) as Record<string, unknown>) ?? {};
  } catch {
    /* keine Datei */
  }
  rememberSecrets(s);
  return s;
}

// ---- Secrets nie in Logs/Fehlermeldungen: bekannte Werte werden ersetzt ----
let secretValues: string[] = [];
function rememberSecrets(s: Record<string, unknown>) {
  // nur echte Geheimnisse (secretpolicy): kurze Werte, öffentliche Namen und App-Wörter nie
  secretValues = Object.entries(s)
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
    .map(([k, v]) => [k, String(v)] as const)
    .filter(([k, v]) => masksValue(k, v))
    .map(([, v]) => v)
    .sort((a, b) => b.length - a.length);
}
/** Abgeleitete Werte (A31: LoRa-Geräteschlüssel) – nicht in secrets.yaml, trotzdem nie in Logs/Fehlern. */
const derivedValues = new Set<string>();
export function addRedaction(v: string) {
  if (v.length < 5 || isReservedWord(v)) return;
  derivedValues.add(v.toLowerCase());
}
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function redactSecrets(text: string): string {
  let out = text;
  for (const v of secretValues) if (out.includes(v)) out = out.split(v).join('••••');
  // abgeleitete Schlüssel (Hex): jede Schreibweise, auch gemischt
  for (const v of derivedValues) if (out.toLowerCase().includes(v)) out = out.replace(new RegExp(reEsc(v), 'gi'), '••••');
  return out;
}
setRedactor(redactSecrets);
void loadSecrets().catch(() => undefined);

/** Ersetzt alle !secret-Einträge durch ihre Werte (nur für Build/Flash, nie zurückschreiben). */
export async function resolveSecrets<T>(v: T): Promise<T> {
  const secrets = await loadSecrets();
  const walk = (x: unknown): unknown => {
    if (x instanceof Secret) {
      if (!(x.name in secrets)) throw new UserError(tr('Secret “{name}” missing in secrets.yaml', { name: x.name }));
      return secrets[x.name];
    }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, val]) => [k, walk(val)]));
    return x;
  };
  return walk(v) as T;
}

export async function readSecretsText(): Promise<string> {
  try {
    return await fsp.readFile(P.secrets, 'utf8');
  } catch {
    return '# Passwords and credentials, use them in device definitions with !secret name\n';
  }
}

export async function writeSecretsText(text: string) {
  const parsed = YAML.parse(text); // Syntax prüfen
  if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error(tr('secrets.yaml must consist of entries “name: value”'));
  await writeFileAtomic(P.secrets, text);
  rememberSecrets(parsed ?? {});
}

/** Einen Eintrag in secrets.yaml setzen (Rest der Datei samt Kommentaren bleibt). */
export async function setSecret(key: string, value: string, comment?: string) {
  if (!/^[A-Za-z_][\w-]*$/.test(key)) throw new UserError(tr('Invalid secret name “{name}”', { name: key }));
  let text = await readSecretsText();
  const line = `${key}: ${JSON.stringify(value)}`;
  const re = new RegExp(`^${key}:.*$`, 'm');
  if (re.test(text)) text = text.replace(re, () => line);
  else text = `${text.replace(/\n*$/, '\n')}${comment ? `\n# ${comment}\n` : ''}${line}\n`;
  await writeSecretsText(text);
}

export async function removeSecret(key: string) {
  if (!/^[A-Za-z_][\w-]*$/.test(key)) throw new UserError(tr('Invalid secret name “{name}”', { name: key }));
  const text = await readSecretsText();
  const re = new RegExp(`^${key}:.*(?:\\r?\\n)?`, 'm');
  if (!re.test(text)) throw new UserError(tr('“{name}” does not exist', { name: key }));
  await writeSecretsText(text.replace(re, ''));
}

// ---------- Projekte ----------

const SKIP = new Set(['.git', 'build', 'node_modules', '.vscode', '.pio', '.sketchyard-beispiel']);

export async function listProjects(): Promise<string[]> {
  await ensureDir(P.projects);
  return (await fsp.readdir(P.projects, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
}

export function projectDir(name: string) {
  return path.join(P.projects, checkName(name, tr('Project name')));
}

/** Dateien des Projekts; Ordner zusätzlich mit dir: true (damit leere Ordner sichtbar sind). */
export async function projectFiles(name: string): Promise<{ path: string; size: number; dir?: boolean }[]> {
  const root = projectDir(name);
  if (!(await exists(root))) throw new UserError(tr('Project “{name}” does not exist', { name }));
  const out: { path: string; size: number; dir?: boolean }[] = [];
  const walk = async (dir: string) => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name.toLowerCase())) continue;
      const f = path.join(dir, e.name);
      const rel = path.relative(root, f).split(path.sep).join('/');
      if (e.isDirectory()) {
        out.push({ path: rel, size: 0, dir: true });
        await walk(f);
      } else if (e.isFile()) out.push({ path: rel, size: (await fsp.stat(f)).size });
    }
  };
  await walk(root);
  const main = `${name}.ino`;
  return out.sort((a, b) => (a.path === main ? -1 : b.path === main ? 1 : a.path.localeCompare(b.path)));
}

/** Pfad im Projekt. Der Ordner .git (Verlauf) ist über die Datei-Funktionen nie erreichbar. */
export function projectPath(name: string, rel: string) {
  const isGit = (s: string) => { const x = s.trim().toLowerCase().replace(/[. ]+$/, ''); return x === '.git' || /^git~\d+$/.test(x); };
  if (rel.split(/[\\/]/).some(isGit)) throw new UserError(tr('The .git folder belongs to the history and cannot be changed here'));
  return safeJoin(projectDir(name), rel);
}

export async function readProjectFile(name: string, rel: string) {
  return fsp.readFile(projectPath(name, rel), 'utf8');
}

export async function writeProjectFile(name: string, rel: string, content: string) {
  if (!rel || rel.endsWith('/')) throw new UserError(tr('File name missing'));
  await writeFileAtomic(projectPath(name, rel), content);
}

export async function deleteProjectFile(name: string, rel: string) {
  if (rel === `${name}.ino`) throw new UserError(tr('The main file cannot be deleted'));
  if (!rel.trim() || rel === '.' || rel === '/') throw new UserError(tr('Path missing'));
  await fsp.rm(projectPath(name, rel), { force: true, recursive: true });
}

export async function createProject(name: string) {
  const dir = projectDir(name);
  if (await exists(dir)) throw new UserError(tr('Project “{name}” already exists', { name }));
  await ensureDir(dir);
  await fsp.writeFile(
    path.join(dir, `${name}.ino`),
    `#include <ArduinoOTA.h>\n\nvoid setup() {\n  Serial.begin(115200);\n  // Netzwerk starten, dann:\n  // ArduinoOTA.begin();\n}\n\nvoid loop() {\n  // ArduinoOTA.handle();\n}\n`,
  );
}

// ---------- Einstellungen und Zustand ----------

export interface Settings {
  indexUrls: string[];
  mqtt?: { url: string; username?: string; passwordSecret?: string; discoveryPrefix?: string };
  /** Broker-Zugang, der in die Firmware der Geräte kommt (eigener Geräte-Benutzer). */
  deviceMqtt?: { host: string; port?: number; username?: string; passwordSecret?: string };
  /** Diese Instanz meldet trotz einer HA-Instanz am selben Broker an HA (nur Entwicklung). */
  mqttForce?: boolean;
  /** Sprache der Status-Entitäten, die die Bibliothek in HA anlegt (Build-Define SY_LANG); folgt der App-Sprache. */
  deviceLang?: 'en' | 'de';
  /** Home Assistant außerhalb der HA-App (Docker): Adresse + Long-Lived-Token als Secret-Name (A24). */
  haApi?: { url: string; tokenSecret?: string };
}
export const DEFAULT_INDEX_URLS = [
  'https://downloads.arduino.cc/packages/package_index.json',
  'https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json',
  'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
  'https://arduino.esp8266.com/stable/package_esp8266com_index.json',
];

export async function getSettings(): Promise<Settings> {
  const s = await readJson<Partial<Settings>>(P.settings, {});
  return { ...s, indexUrls: s.indexUrls?.length ? s.indexUrls : DEFAULT_INDEX_URLS };
}
export async function saveSettings(s: Settings) {
  await writeJson(P.settings, s);
}

export interface FirmwareRef {
  id: string;
  version?: string;
  at: number;
}
export interface DeviceState {
  lastBuild?: FirmwareRef & { ok: boolean };
  /** letzter Flash-Versuch (auch fehlgeschlagen); esphome: Umstieg nicht gelungen, dort kann noch ESPHome laufen */
  lastFlash?: FirmwareRef & { ok: boolean; esphome?: boolean };
  /** USB-Port des letzten USB-Flashs (A34: /api/ext-flash verweigert ihn bei geschützten Geräten) */
  usbPort?: string;
  /** letzter erfolgreicher Flash = was auf dem Gerät läuft (soweit Sketchyard es weiß) */
  installed?: FirmwareRef;
  /** Version der Geräte-Bibliothek, die das Gerät zuletzt gemeldet hat (Baustein status) */
  lib?: string;
  /** 0.23: zuletzt gemeldete Liste der eigenen Discovery-Topics ("comp/devId/key", dev/ents) */
  haEnts?: { at: number; e: string[] };
  /** 0.23: nach einem Flash verwaiste HA-Einträge einmal automatisch entfernen (bis die Liste kommt) */
  haCleanPending?: number;
  /** M7: Core-Version vor der letzten Umstellung – Rückweg „alte Version wieder verwenden“ */
  prevCore?: string;
}

/** Stand auf dem Gerät; ältere state.json kennen nur lastFlash. */
export const installedOf = (s?: DeviceState): FirmwareRef | undefined => s?.installed ?? (s?.lastFlash?.ok ? s.lastFlash : undefined);
let stateCache: Record<string, DeviceState> | null = null;
export async function getState(): Promise<Record<string, DeviceState>> {
  if (!stateCache) stateCache = await readJson<Record<string, DeviceState>>(P.state, {});
  return stateCache;
}
export async function updateState(device: string, fn: (s: DeviceState) => void) {
  const st = await getState();
  st[device] ??= {};
  fn(st[device]);
  await writeJson(P.state, st);
}
