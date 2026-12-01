import mqtt, { type MqttClient } from 'mqtt';
import { APP_VERSION } from './config.js';
import { listFirmware, startBuild } from './build.js';
import { events as discEvents, status } from './discovery.js';
import { otaPossible, startFlash } from './flash.js';
import { jobs, type Job } from './jobs.js';
import { getSettings, getState, installedOf, listDevices, loadSecrets } from './store.js';

/*
 * MQTT mit Home-Assistant-Discovery. Pro Gerät:
 *  - binary_sensor „Online“ (Verbindung)
 *  - update „Firmware“: installiert = zuletzt über Sketchyard geflasht, neueste = letzter Build;
 *    „Installieren“ in HA startet die Flash-Aufgabe (mit denselben Prüfungen wie in der App)
 *  - button „Bauen“
 * Zugang: in der HA-App automatisch über den Supervisor (Mosquitto-App), sonst Einstellungen.
 */

export interface MqttSettings {
  url: string; // z. B. mqtt://192.168.1.10:1883
  username?: string;
  passwordSecret?: string; // Name in secrets.yaml
  discoveryPrefix?: string;
}

interface Conn {
  url: string;
  username?: string;
  password?: string;
  source: string;
}

const BASE = 'sketchyard';
let client: MqttClient | null = null;
let prefix = 'homeassistant';
let known = new Set<string>();
export const mqttState: { connected: boolean; source?: string; error?: string } = { connected: false };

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
  return { url: s.url, username: s.username || undefined, password, source: 'Einstellungen' };
}

/** Kennung für Topics/IDs (Gerätenamen dürfen - enthalten). */
export const objectId = (name: string) => name.toLowerCase().replace(/[^a-z0-9_]/g, '_');

const fwLabel = (f?: { version?: string; id: string }) => (f ? `${f.version ?? '?'} (${f.id})` : null);

/** Discovery-Nachrichten eines Geräts (exportiert für Tests). */
export function discoveryMessages(name: string, info: { board?: string; core?: string; installed?: string | null; protected?: boolean }, pre = prefix) {
  const id = objectId(name);
  const t = `${BASE}/${id}`;
  const device = { identifiers: [`sketchyard_${id}`], name, manufacturer: 'Sketchyard', model: info.board, sw_version: info.installed ?? undefined };
  const avail = { availability_topic: `${BASE}/status`, payload_available: 'online', payload_not_available: 'offline' };
  return [
    {
      topic: `${pre}/binary_sensor/sketchyard_${id}/online/config`,
      payload: { name: 'Online', unique_id: `sketchyard_${id}_online`, object_id: `${id}_online`, device_class: 'connectivity', state_topic: `${t}/online`, ...avail, device },
    },
    {
      topic: `${pre}/update/sketchyard_${id}/firmware/config`,
      payload: {
        name: 'Firmware',
        unique_id: `sketchyard_${id}_firmware`,
        object_id: `${id}_firmware`,
        state_topic: `${t}/update`,
        // Geschützt: ohne command_topic zeigt HA die Version, aber keinen „Installieren“-Knopf
        ...(info.protected ? { icon: 'mdi:lock' } : { command_topic: `${t}/update/install`, payload_install: 'install' }),
        ...avail,
        device,
      },
    },
    {
      topic: `${pre}/button/sketchyard_${id}/build/config`,
      payload: { name: 'Bauen', unique_id: `sketchyard_${id}_build`, object_id: `${id}_build`, command_topic: `${t}/build`, payload_press: 'PRESS', icon: 'mdi:hammer-wrench', ...avail, device },
    },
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
  return { st, fw, installed: lf ? fwLabel({ version: lf.version, id: lf.id }) : null };
}

/** Alles veröffentlichen: Discovery für alle Geräte, Zustände, entfernte Geräte abmelden. */
export async function publishAll() {
  if (!client?.connected) return;
  const devs = (await listDevices()).filter((d) => d.def);
  const now = new Set<string>();
  for (const d of devs) {
    const name = d.def!.name;
    now.add(name);
    const info = await deviceInfo(name);
    for (const m of discoveryMessages(name, { board: d.def!.board.fqbn.split(':')[2], installed: info.installed, protected: !!d.def!.protected })) await pub(m.topic, m.payload);
    await publishState(name);
  }
  for (const gone of known) if (!now.has(gone)) for (const m of discoveryMessages(gone, {})) await pub(m.topic, '');
  known = now;
}

export async function publishState(name: string) {
  if (!client?.connected) return;
  const id = objectId(name);
  const { fw, installed } = await deviceInfo(name);
  const dev = (await listDevices()).find((d) => d.def?.name === name)?.def;
  await pub(`${BASE}/${id}/online`, status.get(name)?.online ? 'ON' : 'OFF');
  const latest = fwLabel(fw);
  await pub(`${BASE}/${id}/update`, {
    installed_version: installed,
    latest_version: latest ?? installed,
    title: `${name}${dev?.protected ? ' (geschützt – flashen nur in Sketchyard)' : dev && !otaPossible(dev) ? ' (nur USB)' : ''}`,
    release_summary: fw ? `Gebaut ${fw.builtAt.slice(0, 16).replace('T', ' ')} · ${fw.core}` : undefined,
    in_progress: jobs.jobs.some((j) => j.device === name && j.kind === 'flash' && (j.state === 'running' || j.state === 'queued')),
  });
}

async function onCommand(topic: string, payload: string) {
  const m = /^sketchyard\/([a-z0-9_]+)\/(update\/install|build)$/.exec(topic);
  if (!m) return;
  const dev = (await listDevices()).find((d) => d.def && objectId(d.def.name) === m[1])?.def;
  if (!dev) return;
  try {
    if (m[2] === 'build' && payload === 'PRESS') startBuild(dev.name);
    else if (m[2] === 'update/install' && payload === 'install') {
      if (dev.protected) throw new Error('Gerät ist geschützt – Flashen nur in der Sketchyard-Oberfläche');
      if (!otaPossible(dev)) throw new Error('kein OTA für dieses Gerät');
      startFlash(dev.name, undefined, { source: 'mqtt' });
    }
    await publishState(dev.name);
  } catch (e) {
    console.error(`MQTT-Befehl ${topic}: ${(e as Error).message}`);
  }
}

export async function startMqtt() {
  const c = await connection();
  if (!c) {
    mqttState.connected = false;
    mqttState.source = undefined;
    return;
  }
  stopMqtt();
  mqttState.source = c.source;
  client = mqtt.connect(c.url, {
    username: c.username,
    password: c.password,
    clientId: `sketchyard-${Math.random().toString(16).slice(2, 8)}`,
    will: { topic: `${BASE}/status`, payload: Buffer.from('offline'), retain: true, qos: 1 },
    reconnectPeriod: 10_000,
  });
  client.on('connect', async () => {
    mqttState.connected = true;
    mqttState.error = undefined;
    await pub(`${BASE}/status`, 'online');
    client!.subscribe([`${BASE}/+/update/install`, `${BASE}/+/build`, `${prefix}/status`]);
    await publishAll();
  });
  client.on('message', (topic, buf) => {
    const p = buf.toString();
    if (topic === `${prefix}/status` && p === 'online') void publishAll(); // HA neu gestartet
    else void onCommand(topic, p);
  });
  client.on('close', () => (mqttState.connected = false));
  client.on('error', (e) => (mqttState.error = e.message));
}

export function stopMqtt() {
  if (!client) return;
  const c = client;
  client = null;
  mqttState.connected = false;
  void new Promise<void>((res) => c.publish(`${BASE}/status`, 'offline', { retain: true, qos: 1 }, () => res())).finally(() => c.end());
}

// Änderungen weitergeben
discEvents.on('status', (name: string) => void publishState(name));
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
  if (!client?.connected) return;
  const d = (await listDevices()).find((x) => x.def?.name === name)?.def;
  if (!d) return publishAll();
  const info = await deviceInfo(name);
  for (const m of discoveryMessages(name, { board: d.board.fqbn.split(':')[2], installed: info.installed, protected: !!d.protected })) await pub(m.topic, m.payload);
  known.add(name);
  await publishState(name);
}

export const mqttInfo = () => ({ ...mqttState, version: APP_VERSION });
