// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import mqtt, { type MqttClient } from 'mqtt';
import { APP_VERSION } from './config.js';
import { listFirmware, startBuild } from './build.js';
import { haDeviceId, LORA_KDF_MIN_LIB, loraNetMembers, objectId } from './blocks.js';
import { isDevIdHex, LORA_BLOCK_MAX, unblockPayload } from './loranet.js';
import { addLog, devEvents, runningVersion, runtime, setAvail, setReport, type DevReport } from './devstate.js';
import { events as discEvents, status } from './discovery.js';
import { otaPossible, startFlash } from './flash.js';
import { boardChip } from './packages.js';
import { jobs, type Job } from './jobs.js';
import { deviceLang, tr } from './i18n.js';
import { getSettings, getState, installedOf, listDevices, loadSecrets, saveSettings, updateState, type DeviceDef } from './store.js';
import { UserError } from './util.js';
import { onWatchMessage } from './watch.js';
import { checkEnts, findOrphans, isGatewayDiag, parseEnts, searchIds } from './haorphans.js';

export { objectId };

/*
 * MQTT mit Home-Assistant-Discovery. Pro Gerät:
 *  - binary_sensor „Online“, update „Firmware“ (Installieren = OTA-Flash, nicht bei geschützten
 *    Geräten), button „Bauen“
 *  - mit Baustein status zusätzlich Diagnose: Version (läuft), Laufzeit, IP, Letzter Neustart,
 *    Safe-Mode, Knopf Neustart (nicht bei geschützten Geräten)
 * Geräte melden unter sketchyard/<id>/dev/{avail,state,log}, Befehle an sketchyard/<id>/dev/cmd.
 * Verfügbarkeit der App je Instanz: sketchyard/app/<instanz>/status. Mehrere Instanzen am selben
 * Broker: nur die in Home Assistant meldet an HA; andere hören nur zu (außer „trotzdem melden“).
 */

interface Conn {
  url: string;
  username?: string;
  password?: string;
  source: string;
}

const BASE = 'sketchyard';
const IN_HA = !!process.env.SUPERVISOR_TOKEN;
let client: MqttClient | null = null;
let prefix = 'homeassistant';
let known = new Set<string>();
let instanceId = '';
let statusTopic = `${BASE}/status`;
export const mqttState: { connected: boolean; source?: string; error?: string; passive?: boolean; passiveReason?: string } = { connected: false };

/** Zugangsdaten: Supervisor-Dienst (HA-App) hat Vorrang vor den Einstellungen. */
async function connection(): Promise<Conn | null> {
  const token = process.env.SUPERVISOR_TOKEN;
  if (token) {
    try {
      const r = await fetch('http://supervisor/services/mqtt', { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) {
        const d = ((await r.json()) as { data?: { host: string; port: number; ssl?: boolean; username?: string; password?: string } }).data;
        if (d?.host) return { url: `${d.ssl ? 'mqtts' : 'mqtt'}://${d.host}:${d.port}`, username: d.username, password: d.password, source: 'Home Assistant (Mosquitto)' };
      }
    } catch {
      /* kein MQTT-Dienst → Einstellungen */
    }
  }
  const s = (await getSettings()).mqtt;
  if (!s?.url) return null;
  prefix = s.discoveryPrefix || 'homeassistant';
  const password = s.passwordSecret ? String((await loadSecrets())[s.passwordSecret] ?? '') : undefined;
  return { url: s.url, username: s.username || undefined, password, source: tr('Settings') };
}

async function ensureInstanceId() {
  if (instanceId) return;
  const s = (await getSettings()) as { instanceId?: string; instanceDir?: string } & Awaited<ReturnType<typeof getSettings>>;
  // instanceDir: Altlast der verworfenen Pfad-Erkennung (8f61ee4) – beim nächsten Start entfernen
  if (!s.instanceId || 'instanceDir' in s) {
    s.instanceId ||= crypto.randomBytes(4).toString('hex');
    delete s.instanceDir;
    await saveSettings(s);
  }
  setInstanceId(s.instanceId);
}

function setInstanceId(id: string) {
  instanceId = id;
  statusTopic = `${BASE}/app/${id}/status`;
  pingTopic = `${BASE}/app/${id}/ping`;
  pongTopic = `${BASE}/app/${id}/pong`;
}

// Sitzungskennung dieses Prozesses: unterscheidet eine andere laufende Instanz mit gleicher ID vom
// eigenen, noch gehaltenen Status eines früheren Laufs (Neustart, Container neu angelegt)
const SESSION = crypto.randomBytes(6).toString('hex');
let pingTopic = '';
let pongTopic = '';
// gehaltener Wert des eigenen Status-Topics beim Verbinden
let retainedStatus: string | undefined;
let foreignPong = false;

/**
 * Läuft gerade eine andere Instanz mit derselben ID (echte Kopie des Datenordners im Parallelbetrieb)?
 * Nur dann gibt es eine neue ID. Der Pfad zählt nicht: Neustart oder neu angelegter Container mit
 * demselben Datenordner behält die ID. Geprüft wird nur, wenn der Status gehalten auf „online“ steht:
 * Ping an die ID; antwortet eine andere Sitzung, läuft sie wirklich (ein alter Status nach Absturz
 * antwortet nicht).
 */
async function otherSessionOnline(cl: MqttClient): Promise<boolean> {
  if (retainedStatus !== 'online') return false;
  foreignPong = false;
  cl.publish(pingTopic, SESSION, { qos: 1 });
  for (let i = 0; i < 30 && !foreignPong; i++) await new Promise((r) => setTimeout(r, 100));
  return foreignPong;
}

async function newInstanceId() {
  const s = (await getSettings()) as { instanceId?: string } & Awaited<ReturnType<typeof getSettings>>;
  s.instanceId = crypto.randomBytes(4).toString('hex');
  await saveSettings(s);
  setInstanceId(s.instanceId);
}

const fwLabel = (f?: { version?: string; id: string }) => (f ? `${f.version ?? '?'} (${f.id})` : null);

export interface DiscoInfo {
  board?: string;
  installed?: string | null;
  protected?: boolean;
  /** Baustein status: Diagnose-Entitäten aus den Meldungen des Geräts */
  status?: boolean;
  /** Kennung des HA-Geräts (Baustein ha mit device_id, z. B. beim Umzug) */
  haDeviceId?: string;
  /** Gerät im WLAN (Signal, Neuverbindungen) */
  wifi?: boolean;
  /** Chip misst seine Temperatur (ESP32-C3/S2/S3/C6 …, RP2040/RP2350; ESP8266 und klassischer ESP32 nicht) */
  chipTemp?: boolean;
  /** Baustein ha: das Gerät meldet Name, Hersteller, Modell und Versionen selbst – die App überschreibt sie nie */
  haBlock?: boolean;
  /** Version der Geräte-Bibliothek (sketchyard.version) für hw_version ohne Baustein ha */
  libVersion?: string;
  /** nur Funk (Baustein lora ohne network): kein OTA → keine Update-Entität in HA */
  loraOnly?: boolean;
}

/** Discovery-Nachrichten eines Geräts (exportiert für Tests). */
export function discoveryMessages(name: string, info: DiscoInfo, pre = prefix, avTopic = statusTopic) {
  const L = (s: string) => tr(s, undefined, deviceLang());
  const id = objectId(name);
  const t = `${BASE}/${id}`;
  // Geräteinfo aus einer Quelle: Mit Baustein ha schickt das Gerät Name, Hersteller, Modell, sw_version und
  // hw_version (setManufacturer() usw.); die App nennt dann nur die Kennung, HA ändert nur gesendete Felder.
  const identifiers = [info.haDeviceId ?? `sketchyard_${id}`];
  const device = info.haBlock
    ? { identifiers }
    : { identifiers, name, manufacturer: 'Sketchyard', model: info.board, sw_version: info.installed ?? undefined, hw_version: info.libVersion ? `Sketchyard library ${info.libVersion}` : undefined };
  const avail = { availability_topic: avTopic, payload_available: 'online', payload_not_available: 'offline' };
  // Diagnose: verfügbar, wenn App und Gerät erreichbar sind
  const devAvail = {
    availability: [
      { topic: avTopic, payload_available: 'online', payload_not_available: 'offline' },
      { topic: `${t}/dev/avail`, payload_available: 'online', payload_not_available: 'offline' },
    ],
    availability_mode: 'all',
  };
  const diag = (component: string, key: string, payload: Record<string, unknown>) => ({
    topic: `${pre}/${component}/sketchyard_${id}/${key}/config`,
    payload: info.status ? { unique_id: `sketchyard_${id}_${key}`, object_id: `${id}_${key}`, entity_category: 'diagnostic', ...devAvail, device, ...payload } : '',
  });
  const st = { state_topic: `${t}/dev/state` };
  // Entität nur, wenn das Gerät den Wert haben kann – sonst leere Nachricht (aus HA entfernen)
  const only = (on: boolean | undefined, m: { topic: string; payload: unknown }) => (on ? m : { topic: m.topic, payload: '' });
  return [
    {
      topic: `${pre}/binary_sensor/sketchyard_${id}/online/config`,
      payload: { name: L('Online'), unique_id: `sketchyard_${id}_online`, object_id: `${id}_online`, device_class: 'connectivity', state_topic: `${t}/online`, ...avail, device },
    },
    only(!info.loraOnly, {
      topic: `${pre}/update/sketchyard_${id}/firmware/config`,
      payload: {
        name: L('Firmware'),
        unique_id: `sketchyard_${id}_firmware`,
        object_id: `${id}_firmware`,
        state_topic: `${t}/update`,
        // Geschützt: ohne command_topic zeigt HA die Version, aber keinen „Installieren“-Knopf
        ...(info.protected ? { icon: 'mdi:lock' } : { command_topic: `${t}/update/install`, payload_install: 'install' }),
        ...avail,
        device,
      },
    }),
    {
      topic: `${pre}/button/sketchyard_${id}/build/config`,
      payload: { name: L('Build'), unique_id: `sketchyard_${id}_build`, object_id: `${id}_build`, command_topic: `${t}/build`, payload_press: 'PRESS', icon: 'mdi:hammer-wrench', ...avail, device },
    },
    // ---- Baustein status (leere Nachricht = Entität entfernen, wenn der Baustein abgewählt ist)
    diag('sensor', 'version', { name: L('Version (running)'), ...st, value_template: '{{ value_json.version }}', icon: 'mdi:tag' }),
    diag('sensor', 'uptime', { name: L('Uptime'), ...st, value_template: '{{ value_json.uptime }}', device_class: 'duration', unit_of_measurement: 's', state_class: 'total_increasing' }),
    diag('sensor', 'ip', { name: L('IP address'), ...st, value_template: '{{ value_json.ip }}', icon: 'mdi:ip-network' }),
    diag('sensor', 'reset', {
      name: L('Last restart'),
      ...st,
      value_template: "{{ value_json.reset }}{% if value_json.at %} ({{ value_json.at }}){% endif %}",
      icon: 'mdi:restart-alert',
    }),
    diag('binary_sensor', 'safe_mode', { name: L('Safe mode'), ...st, value_template: "{{ 'ON' if value_json.safe_mode else 'OFF' }}", device_class: 'problem' }),
    // wie ESPHome: Signal, Chip-Temperatur, freier RAM, Neuverbindungen (Werte ab Bibliothek 0.6.1;
    // ältere Geräte melden sie nicht → HA zeigt „unbekannt“)
    only(info.wifi, diag('sensor', 'rssi', { name: L('WiFi signal'), ...st, value_template: '{{ value_json.rssi }}', device_class: 'signal_strength', unit_of_measurement: 'dBm', state_class: 'measurement' })),
    only(info.wifi, diag('sensor', 'rssi_pct', { name: L('WiFi signal (%)'), ...st, value_template: '{{ value_json.rssi_pct if value_json.rssi_pct is defined else None }}', unit_of_measurement: '%', state_class: 'measurement', icon: 'mdi:wifi' })),
    only(info.wifi, diag('sensor', 'reconnects', { name: L('WiFi reconnects'), ...st, value_template: '{{ value_json.reconnects if value_json.reconnects is defined else None }}', state_class: 'total_increasing', icon: 'mdi:wifi-refresh' })),
    only(info.chipTemp, diag('sensor', 'chip_temp', { name: L('Chip temperature'), ...st, value_template: '{{ value_json.temp if value_json.temp is defined else None }}', device_class: 'temperature', unit_of_measurement: '°C', state_class: 'measurement', suggested_display_precision: 1 })),
    diag('sensor', 'heap', { name: L('Free RAM'), ...st, value_template: '{{ value_json.heap }}', device_class: 'data_size', unit_of_measurement: 'B', state_class: 'measurement', icon: 'mdi:memory' }),
    // Neustart nur für ungeschützte Geräte (ein Neustart setzt auch Ausgänge neu)
    info.protected
      ? { topic: `${pre}/button/sketchyard_${id}/restart/config`, payload: '' }
      : diag('button', 'restart', { name: L('Restart'), command_topic: `${t}/dev/cmd`, payload_press: 'restart', device_class: 'restart', entity_category: 'config' }),
  ];
}

const pub = (topic: string, payload: unknown, retain = true) =>
  new Promise<void>((res) => {
    if (!client?.connected) return res();
    client.publish(topic, typeof payload === 'string' ? payload : JSON.stringify(payload), { retain, qos: 1 }, () => res());
  });

async function deviceInfo(name: string) {
  const st = (await getState())[name] ?? {};
  const fw = (await listFirmware(name))[0];
  const lf = installedOf(st);
  // installiert = was das Gerät meldet; sonst was Sketchyard zuletzt geflasht hat
  const running = runningVersion(name);
  const flashed = lf ? fwLabel({ version: lf.version, id: lf.id }) : null;
  const installed = running && running !== lf?.version ? running : flashed;
  return { st, fw, installed };
}

/**
 * Chip misst seine Temperatur? Nach dem Chip (build.mcu / build.chip), nicht nach Board-Namen:
 * RP2040/RP2350 und ESP32 mit Fühler (C3, S2, S3, C6, H2 …) ja, klassischer ESP32 und ESP8266 nie.
 */
export const chipHasTemp = (chip: string) => /^rp2\d{3}/i.test(chip) || /^esp32\w+$/i.test(chip);

async function chipTempOf(d: DeviceDef): Promise<boolean> {
  try {
    return chipHasTemp(await boardChip(d));
  } catch {
    return /^rp2040:/.test(d.board.fqbn); // Board-Daten fehlen: nur arduino-pico sicher
  }
}

/** Bibliothek a.b.c mindestens min? (unbekannt = nein) */
export function libAtLeast(v: string | undefined, min: string) {
  if (!v) return false;
  const a = v.split('.').map((x) => parseInt(x, 10) || 0), b = min.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

/** Gemeldete Bibliothek merken (auch über einen App-Neustart); bei Änderung Discovery neu senden. */
async function noteLib(name: string, lib: string | undefined) {
  if (!lib || (await getState())[name]?.lib === lib) return;
  await updateState(name, (s) => (s.lib = lib));
  void publishDevice(name);
}

const discoInfo = async (d: DeviceDef, installed: string | null): Promise<DiscoInfo> => ({
  board: d.board.fqbn.split(':')[2],
  installed,
  protected: !!d.protected,
  status: !!d.sketchyard?.status,
  haDeviceId: haDeviceId(d),
  wifi: d.sketchyard?.network?.type === 'wifi',
  chipTemp: await chipTempOf(d),
  // Geräteinfo vom Gerät erst ab Bibliothek 0.8.1 (ältere senden kein Modell/keine hw_version)
  haBlock: !!d.sketchyard?.ha && libAtLeast((await getState())[d.name]?.lib, '0.8.1'),
  libVersion: (await getState())[d.name]?.lib ?? d.sketchyard?.version,
  loraOnly: loraOnly(d),
});

/** Gerät nur über LoRa erreichbar: kein OTA über Funk → keine Update-Entität in HA. */
export const loraOnly = (d: DeviceDef) => !!d.sketchyard?.lora && !d.sketchyard?.network;

const active = () => !!client?.connected && !mqttState.passive;

/**
 * Ereignisse für die HA-Werte (A24, havalues-run.ts – so ohne Import-Kreis):
 *  - 'devices': Gerätedateien evtl. geändert (bei jedem publishAll, auch ohne Verbindung)
 *  - 'ready': diese Instanz meldet (verbunden, nicht passiv) – alle Werte neu senden
 *  - 'retainedIn' (topics[]): gehaltene sketchyard/+/in/#-Nachrichten beim Verbinden (nicht leer)
 */
export const mqttEvents = new EventEmitter();
let retainedIn: string[] = [];

/**
 * Wert fürs Gerät retained senden (QoS 0, wie mit Entwicklung 1 abgestimmt). Nur die führende Instanz
 * und erst nach der Entscheidung aktiv/passiv beim Verbinden. false = nicht gesendet.
 */
export function publishIn(topic: string, payload: string): boolean {
  if (!active() || !statusSent) return false;
  client!.publish(topic, payload, { retain: true, qos: 0 });
  return true;
}

/** Alles veröffentlichen: Discovery für alle Geräte, Zustände, entfernte Geräte abmelden. */
export async function publishAll() {
  mqttEvents.emit('devices');
  if (!active()) return;
  const devs = (await listDevices()).filter((d) => d.def);
  const now = new Set<string>();
  for (const d of devs) {
    const name = d.def!.name;
    now.add(name);
    const info = await deviceInfo(name);
    for (const m of discoveryMessages(name, await discoInfo(d.def!, info.installed))) await pub(m.topic, m.payload);
    await publishState(name);
  }
  for (const gone of known) if (!now.has(gone)) for (const m of discoveryMessages(gone, { status: false })) await pub(m.topic, '');
  known = now;
}

export async function publishState(name: string) {
  if (!active()) return;
  const id = objectId(name);
  const { fw, installed } = await deviceInfo(name);
  const dev = (await listDevices()).find((d) => d.def?.name === name)?.def;
  const online = runtime.get(name)?.online ?? status.get(name)?.online;
  await pub(`${BASE}/${id}/online`, online ? 'ON' : 'OFF');
  if (dev && loraOnly(dev)) return; // keine Update-Entität (Discovery leer)
  const latest = fwLabel(fw);
  await pub(`${BASE}/${id}/update`, {
    installed_version: installed,
    latest_version: latest ?? installed,
    title: `${name}${dev?.protected ? ` (${tr('protected – flash only in Sketchyard', undefined, deviceLang())})` : dev?.sketchyard?.lora ? ` (${tr('update waits for WiFi', undefined, deviceLang())})` : dev && !otaPossible(dev) ? ` (${tr('USB only', undefined, deviceLang())})` : dev && !dev.ota?.host?.trim() ? ` (${tr('address missing – enter it in Sketchyard', undefined, deviceLang())})` : ''}`,
    release_summary: fw ? `Gebaut ${fw.builtAt.slice(0, 16).replace('T', ' ')} · ${fw.core}` : undefined,
    in_progress: jobs.jobs.some((j) => j.device === name && j.kind === 'flash' && (j.state === 'running' || j.state === 'queued')),
  });
}

/** Befehl an ein Gerät mit Baustein status (restart, normal, safe, state). */
export async function sendDeviceCommand(name: string, cmd: 'restart' | 'normal' | 'safe' | 'state' | 'wifi_forget') {
  if (!client?.connected) throw new Error(tr('MQTT not connected'));
  await new Promise<void>((res, rej) => client!.publish(`${BASE}/${objectId(name)}/dev/cmd`, cmd, { qos: 1 }, (e) => (e ? rej(e) : res())));
}

/**
 * Baustein sleep: Merker „Wach bleiben“ am Broker setzen (retained "1") oder löschen (retained leer).
 * Das Gerät liest ihn beim nächsten Aufwachen (oder sofort, wenn es wach ist) und bestätigt mit
 * dev/sync "awake" (devEvents 'awake'). Das Gerät beendet „Wach bleiben“ selbst nach höchstens 15 min.
 */
export async function setStayAwake(name: string, on: boolean) {
  if (!client?.connected) throw new UserError(tr('MQTT not connected'));
  await new Promise<void>((res, rej) => client!.publish(`${BASE}/${objectId(name)}/dev/awake`, on ? '1' : '', { retain: true, qos: 1 }, (e) => (e ? rej(e) : res())));
}

/*
 * A31 „Gerät sperren“ (mit Entwicklung 1 abgestimmt): Das Gateway führt eine Sperrliste (NVS, höchstens
 * LORA_BLOCK_MAX) und meldet sie retained als JSON-Liste der devIds (%08x) auf sketchyard/<gw>/lora/blocked.
 * Sperren: devId auf …/lora/block/set (auch aus HA). Entsperren nur hier: …/lora/unblock/set mit
 * devId ‖ Nonce ‖ HMAC(Hauptschlüssel) – die Nonce meldet das Gateway retained auf …/lora/unblock/nonce
 * und wechselt sie nach jedem Versuch (Replay geht ins Leere).
 */
const loraBlocked = new Map<string, string[]>();
const loraNonce = new Map<string, string>();
/*
 * A31 N1 (HW-Test): Die Nonce bleibt bis das Gateway eine neue meldet. Ein Versuch innerhalb von 60 s nach dem
 * letzten gerechneten ignoriert das Gateway (EV_UNBLOCK_EARLY, nur Log) und behält die Nonce – dann kommt keine
 * neue. Der offene Versuch merkt sich die gesendete Nonce: neue Nonce = beantwortet; Log „ignored“ oder 60 s ohne
 * Antwort = später erneut versuchen.
 */
export const UNBLOCK_WAIT_MS = 60_000;
const loraUnblockTry = new Map<string, { devId: string; nonce: string; at: number; early?: boolean }>();

export type UnblockState = { devId: string; state: 'sent' | 'early' | 'timeout' };

/** Gemeldete Sperrliste, ob eine Entsperr-Nonce da ist (undefined = Gateway hat noch nichts gemeldet) und der offene Entsperr-Versuch. */
export function loraBlockState(gw: string, now = Date.now()) {
  const id = objectId(gw);
  const u = loraUnblockTry.get(id);
  const unblock: UnblockState | undefined = u && { devId: u.devId, state: u.early ? 'early' : now - u.at >= UNBLOCK_WAIT_MS ? 'timeout' : 'sent' };
  return { blocked: loraBlocked.get(id), nonce: loraNonce.has(id), connected: !!client?.connected, ...(unblock ? { unblock } : {}) };
}

function checkDevIdText(devId: string) {
  if (!isDevIdHex(devId)) throw new UserError(tr('Radio ID: exactly 8 hex digits, lowercase (e.g. 1a2b3c4d)'));
}

export async function loraBlock(gw: string, devId: string) {
  checkDevIdText(devId);
  if (!client?.connected) throw new UserError(tr('MQTT not connected'));
  const cur = loraBlocked.get(objectId(gw)) ?? [];
  if (!cur.includes(devId) && cur.length >= LORA_BLOCK_MAX) throw new UserError(tr('the gateway can block at most {n} devices', { n: LORA_BLOCK_MAX }));
  await new Promise<void>((res, rej) => client!.publish(`${BASE}/${objectId(gw)}/lora/block/set`, devId, { qos: 1 }, (e) => (e ? rej(e) : res())));
}

/** A31 Vergessen: Lernplatz frei, Name/Bezeichnung/HA-Kennung weg; der Replay-Wächter der devId bleibt im Gateway. */
export async function loraForget(gw: string, devId: string) {
  checkDevIdText(devId);
  if (!client?.connected) throw new UserError(tr('MQTT not connected'));
  await new Promise<void>((res, rej) => client!.publish(`${BASE}/${objectId(gw)}/lora/forget/set`, devId, { qos: 1 }, (e) => (e ? rej(e) : res())));
}

/** Entsperren: braucht den Hauptschlüssel (nur hier, nie in HA) und die aktuelle Nonce des Gateways. */
export async function loraUnblock(gw: string, devId: string, masterHex: string) {
  checkDevIdText(devId);
  if (!client?.connected) throw new UserError(tr('MQTT not connected'));
  const id = objectId(gw);
  const nonce = loraNonce.get(id);
  if (!nonce) throw new UserError(tr('the gateway has not reported an unlock code yet (needs the device library {v} and a connection to the broker)', { v: LORA_KDF_MIN_LIB }));
  const payload = unblockPayload(masterHex.toLowerCase(), parseInt(devId, 16), nonce);
  // Nonce NICHT löschen: ein ignorierter Versuch (60-s-Grenze) bringt keine neue, die alte gilt dann weiter
  await new Promise<void>((res, rej) => client!.publish(`${BASE}/${id}/lora/unblock/set`, payload, { qos: 1 }, (e) => (e ? rej(e) : res())));
  loraUnblockTry.set(id, { devId, nonce, at: Date.now() });
}

/** Log des Gateways (Sketchyard.h, EV_UNBLOCK_EARLY): der offene Versuch kam zu früh. */
function noteUnblockLog(id: string, line: string) {
  const u = loraUnblockTry.get(id);
  if (u && /LoRa gateway: unblock attempt ignored/.test(line)) u.early = true;
}

function onLoraMessage(topic: string, payload: string): boolean {
  const m = /^sketchyard\/([a-z0-9_]+)\/lora\/(blocked|unblock\/nonce)$/.exec(topic);
  if (!m) return false;
  if (m[2] === 'blocked') {
    try {
      const l = payload ? (JSON.parse(payload) as unknown) : [];
      if (Array.isArray(l)) loraBlocked.set(m[1], l.filter((x): x is string => typeof x === 'string' && isDevIdHex(x)));
    } catch {
      /* kaputte Meldung ignorieren */
    }
  } else if (/^[0-9a-f]{32}$/.test(payload)) {
    loraNonce.set(m[1], payload);
    if (loraUnblockTry.get(m[1])?.nonce !== payload) loraUnblockTry.delete(m[1]); // neue Nonce = Versuch beantwortet
  } else loraNonce.delete(m[1]);
  return true;
}

const nameById = async (id: string) => (await listDevices()).find((d) => d.def && objectId(d.def.name) === id)?.def;

// ---- 0.23: verwaiste HA-Einträge (haorphans.ts) ----
const ORPHAN_GRACE_MS = 30_000; // nach der ersten Liste warten: später angelegte Entitäten schicken eine neue
const ORPHAN_PENDING_MAX_MS = 3_600_000; // Merker nach dem Flash gilt höchstens 1 h
const ORPHAN_PENDING_LORA_MS = 24 * 3_600_000; // LoRa: Discovery und Liste brauchen je nach Sendezeit Stunden
const cleanTimers = new Map<string, NodeJS.Timeout>();
let collectChain: Promise<unknown> = Promise.resolve();

/** Gehaltene, nicht leere Nachrichten zu den Mustern einsammeln (kurz abonnieren, dann wieder abbestellen). */
function collectRetained(patterns: string[], ms = 1500): Promise<string[]> {
  const run = async () => {
    const cl = client;
    if (!cl?.connected) throw new UserError(tr('MQTT not connected'));
    const got = new Set<string>();
    const h = (topic: string, buf: Buffer, packet: { retain?: boolean }) => {
      if (packet.retain && buf.length) got.add(topic);
    };
    cl.on('message', h);
    try {
      await new Promise<void>((res) => cl.subscribe(patterns, { qos: 0 }, () => res()));
      await new Promise((r) => setTimeout(r, ms));
    } finally {
      cl.off('message', h);
      cl.unsubscribe(patterns);
    }
    return [...got];
  };
  const p = collectChain.then(run, run);
  collectChain = p.catch(() => undefined);
  return p;
}

/** B1: erlaubte HA-devIds eines Geräts – eigene haDeviceId, beim Gateway dazu die seiner LoRa-Knoten. */
async function allowedHaIds(def: DeviceDef): Promise<Set<string>> {
  const ids = new Set([haDeviceId(def)]);
  if (def.sketchyard?.lora_gateway) {
    const all = await listDevices();
    for (const m of loraNetMembers(def, all)) {
      const md = all.find((e) => e.def && objectId(e.def.name) === m.id)?.def;
      if (md) ids.add(haDeviceId(md));
    }
  }
  return ids;
}

/** HA-Präfix, unter dem das Gerät selbst seine Discovery schreibt (SY_HA_PREFIX aus dem Baustein ha). */
export function devHaPrefix(def: DeviceDef): string {
  const ha = def.sketchyard?.ha;
  const p = ha && typeof ha === 'object' ? ha.prefix : undefined;
  // kein + / # / Leerzeichen: sonst würde das Abo zur Wildcard
  return typeof p === 'string' && /^[A-Za-z0-9_\-/]+$/.test(p) ? p : 'homeassistant';
}

/** Gateway eines LoRa-Knotens (Liste oder network:), sonst undefined. */
const loraGatewayOf = (def: DeviceDef, all: Awaited<ReturnType<typeof listDevices>>) =>
  all.find((g) => g.def?.sketchyard?.lora_gateway && loraNetMembers(g.def, all).some((m) => m.id === objectId(def.name)))?.def;

/** Verwaiste HA-Einträge eines Geräts (Vorschau). known = das Gerät hat schon eine Liste gemeldet. */
export async function haOrphans(name: string): Promise<{ known: boolean; at?: number; orphans: string[] }> {
  const all = await getState();
  const def = (await listDevices()).find((d) => d.def?.name === name)?.def;
  // gespeicherte Liste noch einmal gegen die erlaubten devIds prüfen (Gerätedaten können sich geändert haben)
  // 1.1: nach einem Flash zählt erst die Liste der neuen Firmware – die alte kennt neue Einträge nicht
  const st = all[name];
  const stale = !!st?.haEnts && !!st.haCleanPending && st.haEnts.at < st.haCleanPending;
  const e = def && st?.haEnts && !stale ? checkEnts(all[name].haEnts!.e, await allowedHaIds(def)).ok : [];
  const ents = e.length ? { at: all[name].haEnts!.at, e } : undefined;
  if (!ents) return { known: false, orphans: [] };
  // das Gerät schreibt unter SEINEM Präfix (Baustein ha.prefix, Vorgabe homeassistant), nicht unter dem der App
  // (LoRa-Knoten: unter dem seines Gateways, es setzt die gekürzten Topics wieder zusammen)
  const devs = await listDevices();
  const gw = loraGatewayOf(def!, devs);
  const dp = devHaPrefix(gw ?? def!);
  // Einträge unter der Kennung eines anderen Geräts nur, wenn auch dessen Liste bekannt und aktuell ist
  const fresh = new Set<string>();
  const nodeIds = new Set<string>();
  for (const { def: d } of devs) {
    if (!d) continue;
    const s = all[d.name];
    if (s?.haEnts && !(s.haCleanPending && s.haEnts.at < s.haCleanPending)) fresh.add(haDeviceId(d));
    if (d.sketchyard?.lora || loraGatewayOf(d, devs)) nodeIds.add(haDeviceId(d));
  }
  const ids = searchIds(ents.e, haDeviceId(def!), fresh);
  const mine = ents.e.filter((x) => ids.includes(x.split('/')[1]));
  if (!mine.length) return { known: true, at: ents.at, orphans: [] };
  const retained = (await collectRetained(ids.map((id) => `${dp}/+/${id}/+/config`))).filter((t) => !isGatewayDiag(t, nodeIds));
  // behalten: eigene App-Einträge aller Geräte + Listen aller Geräte (falls sich zwei eine haDeviceId teilen)
  const own: string[] = [];
  for (const [n, s] of Object.entries(all)) {
    own.push(...discoveryMessages(n, {}, prefix).map((m) => m.topic));
    if (n !== name && s.haEnts) own.push(...s.haEnts.e.map((x) => `${dp}/${x}/config`));
  }
  return { known: true, at: ents.at, orphans: findOrphans(dp, mine, retained, own) };
}

/** Verwaiste Einträge löschen (leer + retained); only = nur diese (aus der Vorschau). Vorher Topic und Anzahl loggen. */
export async function removeHaOrphans(name: string, only?: string[]): Promise<string[]> {
  if (!active()) throw new UserError(tr('MQTT not connected or this instance does not report to Home Assistant'));
  let { orphans } = await haOrphans(name);
  if (only) orphans = orphans.filter((t) => only.includes(t));
  if (!orphans.length) return [];
  addLog(name, `I|0|${tr('HA cleanup: removing {n} orphaned entries', { n: orphans.length })}`);
  for (const t of orphans) {
    addLog(name, `I|0|${tr('HA cleanup: {topic}', { topic: t })}`);
    await pub(t, '');
  }
  return orphans;
}

// ---- 0.25: alte gehaltene Topics nach der Migration (z. B. ArduinoHA "aha/<Gerät>") ----
/** Präfix prüfen: mind. zwei Ebenen, keine Wildcards, nicht Sketchyard/HA-Discovery; letzte Ebene = ha.device_id
 *  oder Gerätename (sonst ließen sich fremde retained Topics am gemeinsamen Broker löschen). */
export function legacyBase(raw: unknown, def?: DeviceDef): string {
  const s = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)+$/.test(s)) throw new UserError(tr('Old topic prefix: e.g. aha/MyDevice (letters, digits, _ and -, at least two levels)'));
  const first = s.split('/')[0];
  const taken = [BASE, prefix, 'homeassistant', def ? devHaPrefix(def).split('/')[0] : ''];
  if (taken.includes(first)) throw new UserError(tr('This prefix belongs to Sketchyard or Home Assistant'));
  const last = s.split('/').pop();
  if (!def || (last !== def.name && last !== haDeviceId(def)))
    throw new UserError(tr('The last level of the prefix must be the device ID or the device name (e.g. aha/{device})', { device: def ? haDeviceId(def) : 'MyDevice' }));
  return s;
}

/** Vorschau: gehaltene, nicht leere Topics unter <base>/# */
export async function legacyTopics(name: string, base: unknown): Promise<string[]> {
  const def = (await listDevices()).find((d) => d.def?.name === name)?.def;
  const b = legacyBase(base, def);
  return (await collectRetained([`${b}/#`], 2000)).sort();
}

/** Löschen (leer + retained). Nur wenn das Gerät mit der neuen Firmware online ist – vorher bleibt der Rückweg zur alten. */
export async function removeLegacyTopics(name: string, base: unknown, only?: string[]): Promise<string[]> {
  if (!active()) throw new UserError(tr('MQTT not connected or this instance does not report to Home Assistant'));
  if (!runtime.get(name)?.online) throw new UserError(tr('“{device}” is not online – remove old topics only when the new firmware runs', { device: name }));
  let t = await legacyTopics(name, base);
  if (only) t = t.filter((x) => only.includes(x));
  if (!t.length) return [];
  addLog(name, `I|0|${tr('Old topics: removing {n} retained messages under {base}', { n: t.length, base: String(base).trim() })}`);
  for (const x of t) await pub(x, '');
  return t;
}

async function onEnts(dev: DeviceDef, payload: string) {
  const all = parseEnts(payload);
  if (!all) return; // unvollständig oder kaputt: nichts merken, nichts löschen
  const name = dev.name;
  // B1: fremde devIds / unbekannte Komponenten verwerfen und loggen (gesucht wird nur unter erlaubten devIds)
  const { ok: e, bad } = checkEnts(all, await allowedHaIds(dev));
  if (bad.length) addLog(name, `W|0|${tr('HA cleanup: {n} foreign entries ignored (e.g. {x})', { n: bad.length, x: bad[0] })}`);
  if (!e.length) return;
  await updateState(name, (s) => (s.haEnts = { at: Date.now(), e }));
  const pending = (await getState())[name]?.haCleanPending;
  if (!pending) return;
  if (Date.now() - pending > (dev.sketchyard?.lora ? ORPHAN_PENDING_LORA_MS : ORPHAN_PENDING_MAX_MS)) {
    await updateState(name, (s) => delete s.haCleanPending);
    return;
  }
  // nach dem Flash: einmal automatisch, mit Wartezeit (eine neue Liste startet sie neu)
  clearTimeout(cleanTimers.get(name));
  cleanTimers.set(
    name,
    setTimeout(() => {
      cleanTimers.delete(name);
      void (async () => {
        try {
          await removeHaOrphans(name);
        } catch (err) {
          addLog(name, `W|0|${tr('HA cleanup:')} ${(err as Error).message}`);
          return; // Merker bleibt: nächste Liste versucht es noch einmal (bis 1 h, LoRa 24 h)
        }
        await updateState(name, (s) => delete s.haCleanPending);
      })();
    }, ORPHAN_GRACE_MS),
  );
}

/** SY_WATCH: an das Gerät (watch/set, watch/w), nie gehalten. */
export async function publishWatch(name: string, sub: 'watch/set' | 'watch/w', payload: object) {
  if (!client?.connected) throw new UserError(tr('MQTT not connected'));
  await new Promise<void>((res, rej) => client!.publish(`${BASE}/${objectId(name)}/dev/${sub}`, JSON.stringify(payload), { qos: 0 }, (e) => (e ? rej(e) : res())));
}

/** Verbindung zum Broker ist weg: was Geräte seither melden, geht an der App vorbei. */
function linkLost() {
  mqttState.connected = false;
  linkNo++;
  devEvents.emit('brokerLost');
}
let linkNo = 0;

/** live(): vom Gerät gerade gesendet (nicht gehalten) und die Verbindung besteht seit dem Empfang */
async function onMessage(topic: string, payload: string, live: () => boolean) {
  if (onLoraMessage(topic, payload)) return;
  const wm = /^sketchyard\/([a-z0-9_]+)\/dev\/(watch|watch\/meta|watch\/ack)$/.exec(topic);
  if (wm) return onWatchMessage(wm[1], wm[2], payload);
  // Meldungen der Geräte (auch im passiven Betrieb, für die Anzeige)
  const dm = /^sketchyard\/([a-z0-9_]+)\/dev\/(avail|state|log|sync|ents)$/.exec(topic);
  if (dm) {
    if (dm[2] === 'log') noteUnblockLog(dm[1], payload);
    const dev = await nameById(dm[1]);
    if (!dev) return;
    if (dm[2] === 'ents') await onEnts(dev, payload);
    else if (dm[2] === 'sync') {
      // Baustein sleep: das Gerät bestätigt „Wach bleiben“ (die Abgleich-Marken selbst sind nur Zahlen)
      if (payload === 'awake') devEvents.emit('awake', dev.name);
    } else if (dm[2] === 'avail') setAvail(dev.name, payload === 'online', live());
    else if (dm[2] === 'state') {
      try {
        if (payload) {
          const rep = JSON.parse(payload) as DevReport;
          setReport(dev.name, rep, live());
          await noteLib(dev.name, rep.lib);
        }
      } catch {
        /* kaputte Meldung ignorieren */
      }
    } else addLog(dev.name, payload);
    return;
  }
  if (topic === `${BASE}/instance`) return onInstance(payload);
  if (mqttState.passive) return; // Befehle aus HA bedient nur die führende Instanz
  const m = /^sketchyard\/([a-z0-9_]+)\/(update\/install|build)$/.exec(topic);
  if (!m) return;
  const dev = await nameById(m[1]);
  if (!dev) return;
  try {
    if (m[2] === 'build' && payload === 'PRESS') startBuild(dev.name);
    else if (m[2] === 'update/install' && payload === 'install') {
      if (dev.protected) throw new Error(tr('Device is protected – flashing only in the Sketchyard interface'));
      if (loraOnly(dev) || !otaPossible(dev)) throw new Error(tr('no OTA for this device'));
      startFlash(dev.name, undefined, { source: 'mqtt' });
    }
    await publishState(dev.name);
  } catch (e) {
    console.error(`MQTT-Befehl ${topic}: ${(e as Error).message}`);
  }
}

/** Andere Sketchyard-Instanz am Broker: die in HA führt, andere werden passiv. */
async function onInstance(payload: string) {
  let other: { id?: string; ha?: boolean } = {};
  try {
    other = JSON.parse(payload || '{}');
  } catch {
    return;
  }
  if (!other.id || other.id === instanceId) return;
  lastPeer = other;
  if (other.ha && !IN_HA && !(await getSettings()).mqttForce && !mqttState.passive) {
    mqttState.passive = true;
    mqttState.passiveReason = tr('A Sketchyard instance in Home Assistant is active on the same broker – this instance reports nothing to HA (only reads device messages).', undefined, 'en'); // Schlüssel; mqttInfo übersetzt je Anfrage
  }
}

export async function startMqtt() {
  await ensureInstanceId();
  const c = await connection();
  if (!c) {
    linkLost();
    mqttState.source = undefined;
    return;
  }
  stopMqtt();
  mqttState.source = c.source;
  mqttState.passive = false;
  mqttState.passiveReason = undefined;
  const cl = mqtt.connect(c.url, {
    username: c.username,
    password: c.password,
    clientId: `sketchyard-${instanceId}-${Math.random().toString(16).slice(2, 6)}`,
    will: { topic: statusTopic, payload: Buffer.from('offline'), retain: true, qos: 1 },
    reconnectPeriod: 10_000,
    keepalive: 30, // einen Ausfall ohne Verbindungsende früher merken (Umstieg von ESPHome wartet darauf)
  });
  client = cl;
  cl.on('connect', async () => {
    mqttState.connected = true;
    mqttState.error = undefined;
    statusSent = false;
    retainedStatus = undefined;
    retainedIn = [];
    cl.subscribe([statusTopic, pingTopic, pongTopic, `${BASE}/instance`, `${BASE}/+/update/install`, `${BASE}/+/build`, `${BASE}/+/dev/avail`, `${BASE}/+/dev/state`, `${BASE}/+/dev/log`, `${BASE}/+/dev/sync`, `${BASE}/+/dev/ents`, `${BASE}/+/dev/watch`, `${BASE}/+/dev/watch/meta`, `${BASE}/+/dev/watch/ack`, `${BASE}/+/lora/blocked`, `${BASE}/+/lora/unblock/nonce`, `${BASE}/+/in/#`, `${prefix}/status`]);
    // gehaltene Instanz-Meldung abwarten, dann entscheiden, ob diese Instanz meldet
    await new Promise((r) => setTimeout(r, 1500));
    if (client !== cl) return;
    if (!statusSent && (await otherSessionOnline(cl))) {
      if (client !== cl) return;
      console.warn(tr('Another running instance uses the same ID (copied data folder?) – this instance gets a new ID.'));
      await newInstanceId();
      // ohne „offline“ trennen (der Topic gehört der anderen Instanz), mit neuer ID neu verbinden
      client = null;
      linkLost();
      cl.end();
      return void startMqtt();
    }
    if (!mqttState.passive) {
      await pub(statusTopic, 'online');
      statusSent = true;
      if (IN_HA || !(await peerIsHa())) await pub(`${BASE}/instance`, { id: instanceId, ha: IN_HA, version: APP_VERSION, at: new Date().toISOString() });
      await publishAll();
      startTimeBeacon(cl);
      if (client === cl) {
        mqttEvents.emit('ready');
        mqttEvents.emit('retainedIn', retainedIn);
      }
    }
    retainedIn = [];
  });
  cl.on('message', (topic, buf, packet) => {
    const p = buf.toString();
    // HA-Werte (A24): eigene Sendungen kommen zurück – nur gehaltene beim Verbinden zählen (Aufräumen)
    if (/^sketchyard\/[a-z0-9_]+\/in\//.test(topic)) {
      if (packet.retain && p !== '' && !statusSent) retainedIn.push(topic);
      return;
    }
    // Ping einer anderen Sitzung mit gleicher ID: antworten, damit sie sich eine neue ID nimmt
    if (topic === pingTopic) {
      if (p !== SESSION && statusSent && client === cl) cl.publish(pongTopic, SESSION, { qos: 1 });
      return;
    }
    if (topic === pongTopic) {
      if (p !== SESSION) foreignPong = true;
      return;
    }
    if (topic === statusTopic) {
      if (packet.retain && !statusSent) retainedStatus = p;
      // Eigener Status wurde während der Verbindung auf „offline“ gesetzt – meist eine zweite Instanz
      // mit derselben ID (Datenkopie), deren Testament gegriffen hat. Gehaltene Altmeldungen beim
      // Abonnieren (retain) zählen nicht.
      if (p === 'offline' && !packet.retain && statusSent && client === cl && cl.connected && !mqttState.passive) {
        console.warn(tr('MQTT: the app status was set to “offline” while connected – “online” sent again. Another instance with the same ID?'));
        void pub(statusTopic, 'online');
      }
      return;
    }
    if (topic === `${prefix}/status` && p === 'online') void publishAll(); // HA neu gestartet
    // nacheinander verarbeiten – sonst überholen sich Logzeilen (onMessage wartet auf die Geräteliste)
    else {
      const no = linkNo;
      msgChain = msgChain.then(() => onMessage(topic, p, () => !packet.retain && no === linkNo)).catch(() => undefined);
    }
  });
  // eine schon abgelöste Verbindung schließt später – das betrifft die neue nicht
  cl.on('close', () => client === cl && linkLost());
  cl.on('error', (e) => (mqttState.error = e.message));
}

let msgChain: Promise<void> = Promise.resolve();
// „online“ ist für diese Verbindung gesendet (erst dann wird ein fremdes „offline“ korrigiert)
let statusSent = false;

/** Zeit für Geräte mit Baustein time ohne NTP-Zugang: Sekunden UTC, jede Minute, nicht gehalten
 *  (eine gehaltene, alte Zeit wäre falsch). */
export const TIME_TOPIC = `${BASE}/time`;
let timeTimer: NodeJS.Timeout | null = null;
function startTimeBeacon(cl: MqttClient) {
  if (timeTimer) clearInterval(timeTimer);
  const send = () => {
    if (client === cl && cl.connected && !mqttState.passive) cl.publish(TIME_TOPIC, String(Math.floor(Date.now() / 1000)));
  };
  send();
  timeTimer = setInterval(send, 60_000);
  timeTimer.unref();
}

// zuletzt gesehene Instanz-Meldung (für „trotzdem melden“ ohne die HA-Meldung zu überschreiben)
let lastPeer: { id?: string; ha?: boolean } = {};
const peerIsHa = async () => !!lastPeer.ha && lastPeer.id !== instanceId;

export function stopMqtt() {
  if (!client) return;
  const c = client;
  client = null;
  linkLost();
  if (timeTimer) clearInterval(timeTimer);
  timeTimer = null;
  void new Promise<void>((res) => c.publish(statusTopic, 'offline', { retain: true, qos: 1 }, () => res())).finally(() => c.end());
}

// Änderungen weitergeben
discEvents.on('status', (name: string) => void publishState(name));
devEvents.on('state', (name: string) => void publishState(name));
const lastJobState = new Map<string, string>();
jobs.on('update', (j: Job) => {
  // nur bei Zustandswechseln (Fortschritt kommt sehr oft)
  if (!j.device || lastJobState.get(j.id) === j.state) return;
  lastJobState.set(j.id, j.state);
  if (lastJobState.size > 200) lastJobState.delete(lastJobState.keys().next().value!);
  if (j.state === 'done' || j.state === 'failed') void publishDevice(j.device);
  else if (j.state === 'running') void publishState(j.device);
});

/** Discovery (Version im Gerät) und Zustand eines Geräts neu senden. */
async function publishDevice(name: string) {
  if (!active()) return;
  const d = (await listDevices()).find((x) => x.def?.name === name)?.def;
  if (!d) return publishAll();
  const info = await deviceInfo(name);
  for (const m of discoveryMessages(name, await discoInfo(d, info.installed))) await pub(m.topic, m.payload);
  known.add(name);
  await publishState(name);
}

// passiveReason wird im Hintergrund gesetzt (Hintergrundsprache) – hier in der Sprache der Anfrage übersetzen
export const mqttInfo = () => ({
  ...mqttState,
  passiveReason: mqttState.passiveReason ? tr(mqttState.passiveReason) : undefined,
  version: APP_VERSION,
  instance: instanceId,
  ha: IN_HA,
});
