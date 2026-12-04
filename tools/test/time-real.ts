// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Echttest Baustein time (A11) – gegen den Test-Broker, nicht gegen HA.
 * Gerät „tm-<board>“ (Board, Netzwerk, OTA wie das Testgerät ota-…), Baustein time mit Zeitzone
 * Europe/Vienna und Koordinaten Wien; der Prüf-Sketch meldet die Zeit als Attribute von „tm_diag“.
 *
 *   npx tsx tools/test/time-real.ts setup   <c3|esp8266|pico2> [--ohne-ntp]  anlegen, bauen, USB-Flash
 *   npx tsx tools/test/time-real.ts check   <board> [--ohne-ntp]  Neustart → gültig < 30 s (bzw. ungültig,
 *                                                                 dann Zeit per MQTT → gültig, Quelle mqtt)
 *   npx tsx tools/test/time-real.ts restore <board>               ota-… zurück, tm-… löschen
 *
 * --ohne-ntp: NTP-Server, den es nicht gibt (Zeit kommt nur über MQTT). Nur Testboards.
 */
import mqtt from 'mqtt';

const [cmd, boardKey] = process.argv.slice(2);
const BASE = 'http://localhost:6062';
const BROKER = process.env.BROKER ?? 'mqtt://127.0.0.1:1884';
const OHNE_NTP = process.argv.includes('--ohne-ntp');
const BOARDS: Record<string, { src: string; port: string }> = {
  c3: { src: 'ota-esp32c3', port: 'COM12' },
  esp8266: { src: 'ota-esp8266', port: 'COM17' },
  pico2: { src: 'ota-pico2', port: 'COM13' },
};
const B = BOARDS[boardKey];
if (!B || !['setup', 'check', 'restore'].includes(cmd)) {
  console.log('npx tsx tools/test/time-real.ts <setup|check|restore> <c3|esp8266|pico2> [--ohne-ntp]');
  process.exit(2);
}
const NAME = `tm-${boardKey}`;
const ID = NAME.replace(/[^a-z0-9_]/g, '_');
const base = `sketchyard/${ID}`;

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

const INO = `// Echttest Baustein time (tools/test/time-real.ts) – nur für Testboards
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
HaSensor diag("tm_diag");

void setup() {
  node.begin();
  diag.setName("Zeit-Test");
}

void loop() {
  node.loop();
  static uint32_t t0 = 0;
  if (millis() - t0 < 2000) return;
  t0 = millis();
  SyTime t = node.time();
  sy::SunTimes s = node.sun();
  char js[220];
  snprintf(js, sizeof(js),
           "{\\"valid\\":%d,\\"t\\":\\"%04u-%02u-%02u %02u:%02u:%02u\\",\\"wd\\":%u,\\"off\\":%d,\\"auf\\":%d,\\"unter\\":%d,\\"sync\\":%lu,\\"up\\":%lu,\\"fw\\":\\"%s\\",\\"q\\":\\"%s\\"}",
           t.valid, t.year, t.month, t.day, t.hour, t.minute, t.second, t.weekday, t.utcOffset, s.rise, s.set,
           (unsigned long)node.timeSinceSync(), (unsigned long)(millis() / 1000), FW_VERSION, node.timeSource());
  diag.setJsonAttributes(js);
  diag.setValue(t.valid ? "gueltig" : "ungueltig");
}
`;

async function setup() {
  const src = await api<{ yaml: string }>('GET', `api/devices/${B.src}`);
  await api('DELETE', `api/devices/${NAME}`, {}).catch(() => {});
  await api('DELETE', `api/projects/${NAME}`, { confirm: NAME }).catch(() => {});
  const core = /^  core: (.+)$/m.exec(src.yaml)![1].trim();
  const fqbn = /^  fqbn: (.+)$/m.exec(src.yaml)![1].trim();
  await api('POST', 'api/devices', { name: NAME, project: NAME, newProject: true, template: 'empty', core, fqbn, options: {}, ota: { host: '' } });
  const time = `time:\n    tz: Europe/Vienna\n    lat: 48.2082\n    lon: 16.3738${OHNE_NTP ? '\n    ntp:\n      - ntp.gibt-es-nicht.invalid' : ''}\n`;
  const y = src.yaml
    .replace(/^name: .*$/m, `name: ${NAME}`)
    .replace(/^project: .*$/m, `project: ${NAME}`)
    .replace(/^(  host: )([a-z0-9-]+)\.local$/m, `$1${NAME}.local`)
    .replace(/^protected: true\r?\n/m, '')
    .replace(/^libraries:\r?\n(  - .*\r?\n)+/m, 'libraries: []\n')
    .replace(/^  ha:\r?\n    device_id: .*$/m, '  ha: true')
    .replace(/^(sketchyard:\r?\n  version: ).*$/m, '$10.6.0')
    .replace(/^  FW_VERSION: .*$/m, `  FW_VERSION: tm-${OHNE_NTP ? 'ohne-ntp' : 'ntp'}`)
    .replace(/^  LED_PIN: .*\r?\n/m, '')
    // Quelle hat time evtl. schon (time: true oder Block) → ersetzen statt doppelt anhängen
    .replace(/^  time:.*\r?\n(    .*\r?\n)*/m, '')
    .replace(/^  ha: true\r?$/m, `  ha: true\n  ${time.trimEnd().replace(/\n/g, '\n  ')}`);
  await api('PUT', `api/devices/${NAME}`, { yaml: y });
  const now = (await api<{ yaml: string }>('GET', `api/devices/${NAME}`)).yaml;
  if (!/tz: Europe\/Vienna/.test(now)) throw new Error(`Baustein time fehlt in der Definition:\n${now}`);
  await api('PUT', `api/projects/${NAME}/file?path=${encodeURIComponent(`${NAME}.ino`)}`, { content: INO });
  await job(`api/devices/${NAME}/build`, {}, 'Build');
  await job(`api/devices/${NAME}/usb-flash`, { port: B.port }, `USB-Flash ${B.port}`);
}

type Diag = { valid?: number; t?: string; wd?: number; off?: number; auf?: number; unter?: number; sync?: number; up?: number; fw?: string; q?: string };

async function check() {
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-tmreal-${process.pid}`, reconnectPeriod: 1000 });
  const seen: { at: number; d: Diag }[] = [];
  const st = new Map<string, string>();
  const timeMsgs: number[] = [];
  c.on('message', (t, b) => {
    if (t === 'sketchyard/time') timeMsgs.push(Date.now());
    st.set(t, b.toString());
    if (t === `${base}/ha/tm_diag/s/attr`)
      try {
        seen.push({ at: Date.now(), d: JSON.parse(b.toString()) as Diag });
      } catch {
        /* leer */
      }
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe([`${base}/#`, 'sketchyard/time']);
  let fails = 0;
  const ok = (m: string) => console.log(`  ✔ ${m}`);
  const bad = (m: string) => {
    fails++;
    console.log(`  ✖ ${m}`);
  };
  const hm = (m?: number) => (m === undefined || m < 0 ? '–' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  await sleep(3000);
  console.log('Neustart (Befehl restart) …');
  const t0 = Date.now();
  c.publish(`${base}/dev/cmd`, 'restart');
  // frische Meldungen: Laufzeit kleiner als die Zeit seit dem Neustart
  const fresh = () => seen.filter((x) => x.at > t0 && (x.d.up ?? 1e9) <= (x.at - t0) / 1000 + 2);
  const until = async (pred: (d: Diag) => boolean, ms: number) => {
    const s = Date.now();
    while (Date.now() - s < ms) {
      const hit = fresh().find((x) => pred(x.d));
      if (hit) return hit;
      await sleep(250);
    }
    return undefined;
  };
  // eigener loop() läuft erst nach dem OTA-Fenster (30 s) – die Uhr läuft aber ab dem Start
  const first = await until(() => true, 120000);
  if (!first) {
    bad('keine Meldung nach dem Neustart');
    process.exit(1);
  }
  console.log(`  erste Meldung: ${JSON.stringify(first.d)}`);
  if (!OHNE_NTP) {
    const v = await until((d) => d.valid === 1, 60000);
    if (!v) bad('Zeit nicht gültig');
    else {
      // Zeitpunkt der Synchronisation (Laufzeit − Sekunden seit Sync)
      const syncAt = (v.d.up ?? 0) - (v.d.sync ?? 0);
      syncAt < 30 ? ok(`Zeit gültig ${syncAt} s nach dem Start (Ziel < 30 s)`) : bad(`Zeit erst ${syncAt} s nach dem Start gültig`);
      // Vergleich mit der PC-Uhr (Wien)
      const pc = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(v.at - 0));
      const dev = v.d.t ?? '';
      const diff = Math.abs(new Date(pc.replace(' ', 'T')).getTime() - new Date(dev.replace(' ', 'T')).getTime()) / 1000;
      diff <= 3 ? ok(`Ortszeit ${dev} = PC (Europe/Vienna) ${pc}`) : bad(`Ortszeit ${dev}, PC ${pc} (${diff} s)`);
      const offPc = -new Date().getTimezoneOffset();
      ok(`UTC-Abstand ${v.d.off} min (PC ${offPc}), Wochentag ${v.d.wd}`);
      v.d.auf! > 0 && v.d.unter! > v.d.auf! ? ok(`Sonne Wien heute: auf ${hm(v.d.auf)}, unter ${hm(v.d.unter)}`) : bad(`Sonnenzeiten ${v.d.auf}/${v.d.unter}`);
    }
    // HA-Diagnose
    await sleep(2000);
    const okSt = [...st].find(([t]) => t.includes('/ha/sy_zeit_gueltig/') && t.endsWith('/st'))?.[1];
    const sync = [...st].find(([t]) => t.includes('/ha/sy_letzte_sync/') && t.endsWith('/st'))?.[1];
    okSt === 'ON' ? ok('HA-Diagnose „Zeit gültig“ = ON') : bad(`HA-Diagnose „Zeit gültig“: ${okSt}`);
    sync && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00$/.test(sync) ? ok(`HA-Diagnose „letzte Synchronisation“ = ${sync}`) : bad(`letzte Synchronisation: ${sync}`);
  } else {
    // ohne NTP: ungültig, bis Zeit per MQTT kommt (die App sendet sie jede Minute; zur Sicherheit
    // sendet der Test selbst, falls die App nicht am Test-Broker hängt)
    // Gültig wird die Uhr erst mit der ersten MQTT-Zeit nach dem Start (vorher: ungültig).
    let v = await until((d) => d.valid === 1, 70000);
    if (!v) {
      console.log('  keine Zeit von der App am Test-Broker – Test sendet sie selbst');
      c.publish('sketchyard/time', String(Math.floor(Date.now() / 1000)));
      v = await until((d) => d.valid === 1, 15000);
    }
    if (!v) bad('per MQTT nicht gültig');
    else {
      const start = v.at - (v.d.up ?? 0) * 1000;  // Startzeitpunkt des Geräts (Wanduhr)
      const syncWall = start + ((v.d.up ?? 0) - (v.d.sync ?? 0)) * 1000;
      const beacons = timeMsgs.filter((b) => b > start);
      const match = beacons.find((b) => Math.abs(b - syncWall) < 3500);
      v.d.q === 'mqtt' ? ok(`Quelle mqtt (kein NTP): ${v.d.t}`) : bad(`Quelle ${v.d.q}`);
      match && match === beacons[0]
        ? ok(`ungültig bis zur ersten MQTT-Zeit ${Math.round((match - start) / 1000)} s nach dem Start, dann gültig`)
        : bad(`gültig ${Math.round((syncWall - start) / 1000)} s nach dem Start, MQTT-Zeiten bei ${beacons.map((b) => Math.round((b - start) / 1000)).join(', ')} s`);
    }
  }
  c.end();
  console.log(fails ? `\n${fails} Fehler` : '\nalles in Ordnung');
  process.exit(fails ? 1 : 0);
}

async function restore() {
  const fw = await api<{ id: string }[]>('GET', `api/devices/${B.src}/firmware`).catch(() => []);
  await job(`api/devices/${B.src}/usb-flash`, { port: B.port, confirm: B.src, ...(fw[0]?.id ? { firmware: fw[0].id } : {}) }, `${B.src} zurück (USB ${B.port})`);
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-tmreal-r${process.pid}` });
  const topics = new Set<string>();
  c.on('message', (t, b) => {
    if (b.length && (t.startsWith(`${base}/`) || b.toString().includes(`"${base}/`))) topics.add(t);
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe(['homeassistant/#', `${base}/#`]);
  await sleep(3000);
  for (const t of topics) c.publish(t, '', { retain: true });
  await sleep(1000);
  c.end();
  console.log(`✔ ${topics.size} gespeicherte Meldungen von ${NAME} am Broker gelöscht`);
  await api('DELETE', `api/devices/${NAME}`, {});
  await api('DELETE', `api/projects/${NAME}`, { confirm: NAME });
  console.log(`✔ ${NAME} gelöscht`);
}

if (cmd === 'setup') await setup();
else if (cmd === 'check') await check();
else await restore();
