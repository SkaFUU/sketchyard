// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Echttest Improv-Serial (A11) – nur Testboards. Gerät „iv-<board>“ mit FALSCHEM WLAN-Passwort
 * (Secret wifi_falsch) und Option improv; per USB geflasht. Dann spricht der Browser-Client
 * (web/src/lib/usb/improv.ts) über die Node-Schnittstelle mit dem Board:
 *   Zustand → Info → Netze suchen → falsches Passwort (muss abgelehnt werden) → richtiges WLAN
 *   (aus den Secrets des Test-Servers, wird nie ausgegeben) → Gerät per MQTT online mit wifi_from_store.
 * Das echte WLAN und der Router werden nicht geändert.
 *
 *   npx tsx tools/test/improv-real.ts run     <c3|esp8266>
 *   npx tsx tools/test/improv-real.ts prepare <c3|esp8266>   nur anlegen + bauen (Test im Browser von Hand)
 *   npx tsx tools/test/improv-real.ts restore <c3|esp8266>
 */
import mqtt from 'mqtt';
import { NodeSerialPort } from './webserial-node';
import { ImprovClient } from '../../web/src/lib/usb/improv';

const [cmd, boardKey] = process.argv.slice(2);
const BASE = 'http://localhost:6062';
const BROKER = process.env.BROKER ?? 'mqtt://127.0.0.1:1884';
const BOARDS: Record<string, { src: string; port: string }> = {
  c3: { src: 'ota-esp32c3', port: 'COM12' },
  esp8266: { src: 'ota-esp8266', port: 'COM17' },
};
const B = BOARDS[boardKey];
if (!B || !['run', 'prepare', 'restore'].includes(cmd)) {
  console.log('npx tsx tools/test/improv-real.ts <run|restore> <c3|esp8266>');
  process.exit(2);
}
const NAME = `iv-${boardKey}`;
const base = `sketchyard/${NAME.replace(/[^a-z0-9_]/g, '_')}`;

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!r.ok) throw new Error(j.error ?? j.message ?? `${r.status} ${path}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function job(path: string, body: unknown, label: string) {
  const { job } = await api<{ job: string }>('POST', path, body);
  let s: { state: string; error?: string; log?: string[] };
  do {
    await sleep(2000);
    s = await api('GET', `api/jobs/${job}`);
  } while (s.state === 'queued' || s.state === 'running');
  console.log(`${s.state === 'done' ? '✔' : '✖'} ${label}: ${s.state}${s.error ? ` – ${s.error}` : ''}`);
  if (s.state !== 'done') {
    for (const l of (s.log ?? []).slice(-12)) console.log(`    | ${l}`);
    process.exit(1);
  }
}
let fails = 0;
const ok = (m: string) => console.log(`  ✔ ${m}`);
const bad = (m: string) => {
  fails++;
  console.log(`  ✖ ${m}`);
};

const INO = `// Echttest Improv (tools/test/improv-real.ts) – nur für Testboards
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() { node.begin(); }
void loop() { node.loop(); }
`;

async function secret(name: string) {
  const { text } = await api<{ text: string }>('GET', 'api/secrets');
  const m = new RegExp(`^${name}:\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)'|(.+?))\\s*$`, 'm').exec(text);
  if (!m) throw new Error(`Secret ${name} fehlt`);
  return m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : (m[2] ?? m[3]);
}

if (cmd === 'run' || cmd === 'prepare') {
  const names = await api<string[]>('GET', 'api/secrets/names');
  if (!names.includes('wifi_falsch')) throw new Error('Secret wifi_falsch fehlt – erst wifi-real.ts setup');
  const src = await api<{ yaml: string }>('GET', `api/devices/${B.src}`);
  await api('DELETE', `api/devices/${NAME}`, {}).catch(() => {});
  await api('DELETE', `api/projects/${NAME}`, { confirm: NAME }).catch(() => {});
  const core = /^  core: (.+)$/m.exec(src.yaml)![1].trim();
  const fqbn = /^  fqbn: (.+)$/m.exec(src.yaml)![1].trim();
  await api('POST', 'api/devices', { name: NAME, project: NAME, newProject: true, template: 'empty', core, fqbn, options: {}, ota: { host: '' } });
  await api('PUT', `api/projects/${NAME}/file?path=${encodeURIComponent(`${NAME}.ino`)}`, { content: INO });
  const y = src.yaml
    .replace(/^name: .*$/m, `name: ${NAME}`)
    .replace(/^project: .*$/m, `project: ${NAME}`)
    .replace(/^(  host: )([a-z0-9-]+)\.local$/m, `$1${NAME}.local`)
    .replace(/^protected: true\r?\n/m, '')
    .replace(/^libraries:\r?\n(  - .*\r?\n)+/m, 'libraries: []\n')
    .replace(/^  ha:\r?\n    device_id: .*\r?\n/m, '')
    .replace(/^  ha: true\r?\n/m, '')
    .replace(/^(sketchyard:\r?\n  version: ).*$/m, '$10.6.0')
    .replace(/^  FW_VERSION: .*$/m, '  FW_VERSION: iv-test')
    .replace(/^  LED_PIN: .*\r?\n/m, '')
    .replace(/^(    password: )!secret wifi_password\r?$/m, '$1!secret wifi_falsch\n    improv: true');
  if (!/improv: true/.test(y)) throw new Error('improv nicht eingesetzt');
  await api('PUT', `api/devices/${NAME}`, { yaml: y });
  await job(`api/devices/${NAME}/build`, {}, 'Build (falsches WLAN-Passwort, improv)');
  if (cmd === 'prepare') {
    console.log(`  ${NAME} gebaut – jetzt im Browser (Edge) per USB flashen, dann „WLAN einrichten“`);
    process.exit(0);
  }
  await job(`api/devices/${NAME}/usb-flash`, { port: B.port }, `USB-Flash ${B.port}`);

  const port = await NodeSerialPort.find(B.port);
  const c = new ImprovClient(port as unknown as SerialPort);
  await c.open();
  try {
    const st = await c.state(15000);
    st === 'ready' ? ok('Gerät hört zu: Zustand ready') : bad(`Zustand: ${st}`);
    const info = await c.info();
    info?.firmware === 'Sketchyard' && info.name === NAME ? ok(`Info: ${info.firmware} ${info.version}, ${info.chip}, ${info.name}`) : bad(`Info: ${JSON.stringify(info)}`);
    const nets = await c.scan();
    const ssid = await secret('wifi_ssid');
    nets.find((n) => n.ssid === ssid) ? ok(`Suche: ${nets.length} Netze, das WLAN aus den Secrets ist dabei`) : bad(`Suche: ${nets.length} Netze, WLAN nicht dabei`);
    // falsches Passwort → abgelehnt, nichts bleibt gespeichert
    try {
      await c.provision(ssid, await secret('wifi_falsch'));
      bad('falsches Passwort angenommen');
    } catch (e) {
      /klappt nicht|does not work/.test((e as Error).message) ? ok(`falsches Passwort abgelehnt: ${(e as Error).message}`) : bad(`falsches Passwort: ${(e as Error).message}`);
    }
    const t0 = Date.now();
    await c.provision(ssid, await secret('wifi_password'), (s) => console.log(`    Zustand ${s} (${Math.round((Date.now() - t0) / 1000)} s)`));
    ok(`richtiges WLAN: verbunden nach ${Math.round((Date.now() - t0) / 1000)} s`);
    const pw = await secret('wifi_password');
    c.text.includes(pw) ? bad('PASSWORT in der seriellen Ausgabe!') : ok('Passwort nicht in der seriellen Ausgabe');
  } catch (e) {
    bad(`Improv: ${(e as Error).message}`);
    console.log(`  serielle Ausgabe:\n${c.text.slice(-800)}`);
  } finally {
    await c.close();
  }
  // per MQTT: online mit dem gespeicherten WLAN; kein Passwort in irgendeiner Meldung
  const m = mqtt.connect(BROKER, { clientId: `sketchyard-ivreal-${process.pid}` });
  let state: { wifi_from_store?: boolean; wifi_stored?: boolean } | null = null;
  let all = '';
  m.on('message', (t, b) => {
    all += b.toString();
    if (t === `${base}/dev/state`) state = JSON.parse(b.toString());
  });
  await new Promise<void>((r) => m.on('connect', () => r()));
  m.subscribe(`${base}/#`);
  const end = Date.now() + 90000;
  while (Date.now() < end && !(state as { wifi_from_store?: boolean } | null)?.wifi_from_store) {
    m.publish(`${base}/dev/cmd`, 'state');
    await sleep(3000);
  }
  const s = state as { wifi_from_store?: boolean; wifi_stored?: boolean } | null;
  s?.wifi_from_store ? ok('per MQTT online, wifi_from_store=true (ohne Neukompilieren)') : bad(`MQTT-Status: ${JSON.stringify(s)}`);
  all.includes(await secret('wifi_password')) ? bad('PASSWORT in einer MQTT-Meldung!') : ok('Passwort in keiner MQTT-Meldung');
  m.publish(`${base}/dev/cmd`, 'wifi_forget');
  await sleep(1500);
  m.end();
  console.log('  gespeichertes WLAN gelöscht (Befehl wifi_forget) – das Gerät fällt aufs falsche einkompilierte zurück; restore stellt ota-… her');
  console.log(fails ? `\n${fails} Fehler` : '\nalles in Ordnung');
  process.exit(fails ? 1 : 0);
} else {
  const fw = await api<{ id: string }[]>('GET', `api/devices/${B.src}/firmware`).catch(() => []);
  await job(`api/devices/${B.src}/usb-flash`, { port: B.port, confirm: B.src, ...(fw[0]?.id ? { firmware: fw[0].id } : {}) }, `${B.src} zurück (USB ${B.port})`);
  const m = mqtt.connect(BROKER, { clientId: `sketchyard-ivreal-r${process.pid}` });
  const topics = new Set<string>();
  m.on('message', (t, b) => {
    if (b.length) topics.add(t);
  });
  await new Promise<void>((r) => m.on('connect', () => r()));
  m.subscribe(`${base}/#`);
  await sleep(3000);
  for (const t of topics) m.publish(t, '', { retain: true });
  await sleep(1000);
  m.end();
  await api('DELETE', `api/devices/${NAME}`, {});
  await api('DELETE', `api/projects/${NAME}`, { confirm: NAME });
  console.log(`✔ ${NAME} gelöscht`);
}
