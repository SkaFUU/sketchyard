// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Echttest WLAN-Notfall (A11) – nur Testboards, gegen den Test-Broker. Das echte WLAN und der Router
 * werden nie geändert: „falsch“ heißt, das TESTGERÄT bekommt ein falsches Passwort einkompiliert.
 * Gerät „wf-<board>“ (Board, OTA wie ota-…), Hotspot nach 1 min, Passwort aus Secret ap_password.
 *
 *   npx tsx tools/test/wifi-real.ts setup   <c3|esp8266>   richtiges WLAN, Hotspot an, USB-Flash, online?
 *   npx tsx tools/test/wifi-real.ts falsch  <board>        falsches Passwort per OTA → offline → Hotspot
 *                                                          sichtbar (PC-Scan, nur lesen: verschlüsselt?)
 *   npx tsx tools/test/wifi-real.ts warten  <board>        wartet, bis das Gerät über das am Handy
 *                                                          eingegebene WLAN zurück ist (wifi_from_store)
 *   npx tsx tools/test/wifi-real.ts richtig <board>        richtiges WLAN per OTA (gespeichertes bleibt:
 *                                                          überlebt OTA?), dann „gespeichertes WLAN löschen“
 *   npx tsx tools/test/wifi-real.ts rueck   <board>        ESP32: falsches WLAN ohne Hotspot per OTA →
 *                                                          Neustart nach 60 s → vorige Firmware zurück?
 *   npx tsx tools/test/wifi-real.ts restore <board>       ota-… zurück (USB), wf-… löschen
 *   npx tsx tools/test/wifi-real.ts build-picow            nur bauen (Pico W, Pico 2 W)
 *
 * Secrets im Test-Server: ap_password (Hotspot), wifi_falsch (falsches WLAN-Passwort) – legt setup an,
 * ohne Werte auszugeben (außer dem Hotspot-Passwort, das braucht der Mensch am Handy).
 */
import mqtt from 'mqtt';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const [cmd, boardKey] = process.argv.slice(2);
const BASE = 'http://localhost:6062';
const BROKER = process.env.BROKER ?? 'mqtt://127.0.0.1:1884';
const BOARDS: Record<string, { src: string; port: string }> = {
  c3: { src: 'ota-esp32c3', port: 'COM12' },
  esp8266: { src: 'ota-esp8266', port: 'COM17' },
};
const CMDS = ['setup', 'falsch', 'warten', 'richtig', 'neustart', 'rueck', 'restore', 'build-picow'];
const B = BOARDS[boardKey];
if (!CMDS.includes(cmd) || (cmd !== 'build-picow' && !B)) {
  console.log(`npx tsx tools/test/wifi-real.ts <${CMDS.join('|')}> <c3|esp8266>`);
  process.exit(2);
}
const NAME = `wf-${boardKey}`;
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

/** Secrets ap_password und wifi_falsch anlegen (Werte des Anwenders bleiben, nichts wird ausgegeben). */
async function ensureSecrets(): Promise<string> {
  const names = await api<string[]>('GET', 'api/secrets/names');
  if (!names.includes('ap_password')) await api('PUT', 'api/secrets/entry', { key: 'ap_password', value: randomBytes(6).toString('hex') });
  if (!names.includes('wifi_falsch')) await api('PUT', 'api/secrets/entry', { key: 'wifi_falsch', value: `falsch-${randomBytes(4).toString('hex')}` });
  const { text } = await api<{ text: string }>('GET', 'api/secrets');
  return /^ap_password:\s*"?([^"\n]+)"?/m.exec(text)![1];
}

const INO = `// Echttest WLAN-Notfall (tools/test/wifi-real.ts) – nur für Testboards
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() { node.begin(); }
void loop() { node.loop(); }
`;

/** Definition aus ota-…: Hotspot nach 1 min; falsch → Passwort-Secret wifi_falsch. */
async function define(falsch: boolean, fwTag: string, src = B?.src, name = NAME, fqbnOverride?: { core: string; fqbn: string }, hotspot = true) {
  const s = await api<{ yaml: string }>('GET', `api/devices/${src}`);
  let y = s.yaml
    .replace(/^name: .*$/m, `name: ${name}`)
    .replace(/^project: .*$/m, `project: ${name}`)
    .replace(/^(  host: )([a-z0-9-]+)\.local$/m, `$1${name}.local`)
    .replace(/^protected: true\r?\n/m, '')
    .replace(/^libraries:\r?\n(  - .*\r?\n)+/m, 'libraries: []\n')
    .replace(/^  ha:\r?\n    device_id: .*\r?\n/m, '')
    .replace(/^  ha: true\r?\n/m, '')
    .replace(/^(sketchyard:\r?\n  version: ).*$/m, '$10.6.0')
    .replace(/^  FW_VERSION: .*$/m, `  FW_VERSION: ${fwTag}`)
    .replace(/^  LED_PIN: .*\r?\n/m, '')
    .replace(/^(    password: )!secret wifi_password\r?$/m, `$1!secret ${falsch ? 'wifi_falsch' : 'wifi_password'}${hotspot ? '\n    improv: true\n    hotspot:\n      after_min: 1\n      password: !secret ap_password' : ''}`);
  if (fqbnOverride) y = y.replace(/^(  core: ).*$/m, `$1${fqbnOverride.core}`).replace(/^(  fqbn: ).*$/m, `$1${fqbnOverride.fqbn}`).replace(/^  options:\r?\n(    .*\r?\n)+/m, '  options: {}\n');
  if (!y.includes(`!secret ${falsch ? 'wifi_falsch' : 'wifi_password'}`) || (hotspot && !/hotspot:/.test(y)))
    throw new Error(`WLAN/Hotspot nicht eingesetzt – erwartet „password: !secret wifi_password“ unter network:\n${y}`);
  await api('PUT', `api/devices/${name}`, { yaml: y });
}

async function create(name: string, src: string) {
  const s = await api<{ yaml: string }>('GET', `api/devices/${src}`);
  await api('DELETE', `api/devices/${name}`, {}).catch(() => {});
  await api('DELETE', `api/projects/${name}`, { confirm: name }).catch(() => {});
  const core = /^  core: (.+)$/m.exec(s.yaml)![1].trim();
  const fqbn = /^  fqbn: (.+)$/m.exec(s.yaml)![1].trim();
  await api('POST', 'api/devices', { name, project: name, newProject: true, template: 'empty', core, fqbn, options: {}, ota: { host: '' } });
  await api('PUT', `api/projects/${name}/file?path=${encodeURIComponent(`${name}.ino`)}`, { content: INO });
}

type State = { version?: string; wifi_stored?: boolean; wifi_from_store?: boolean; uptime?: number; reset?: string; reconnects?: number };
async function watch(pred: (s: State) => boolean, ms: number, label: string, cmdAfterConnect?: string): Promise<State | undefined> {
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-wfreal-${process.pid}-${Date.now() % 1000}`, reconnectPeriod: 1000 });
  let last: State | undefined;
  let online = '';
  c.on('message', (t, b) => {
    if (t === `${base}/dev/avail`) online = b.toString();
    if (t === `${base}/dev/state`)
      try {
        last = JSON.parse(b.toString()) as State;
      } catch {
        /* leer */
      }
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe(`${base}/#`);
  await sleep(1500);
  if (cmdAfterConnect) c.publish(`${base}/dev/cmd`, cmdAfterConnect);
  const t0 = Date.now();
  let shown = 0;
  while (Date.now() - t0 < ms) {
    if (online === 'online') c.publish(`${base}/dev/cmd`, 'state');
    await sleep(3000);
    if (last && online === 'online' && pred(last)) break;
    if (Date.now() - shown > 30000) {
      shown = Date.now();
      console.log(`  … ${label} (${Math.round((Date.now() - t0) / 1000)} s, ${online || 'kein Status'})`);
    }
  }
  c.end();
  return last && online === 'online' && pred(last) ? last : undefined;
}

/** Hotspot vom PC aus sehen (nur Liste lesen, der PC verbindet sich nicht). */
function scanFor(ssid: string): { seen: boolean; auth?: string } {
  try {
    const out = execFileSync('netsh', ['wlan', 'show', 'networks', 'mode=bssid'], { encoding: 'utf8' });
    const blocks = out.split(/\r?\n(?=SSID \d+ :)/);
    const b = blocks.find((x) => new RegExp(`^SSID \\d+ : ${ssid}\\s*$`, 'm').test(x));
    if (!b) return { seen: false };
    const auth = /(Authentifizierung|Authentication)\s*:\s*(.+)/.exec(b)?.[2]?.trim();
    return { seen: true, auth };
  } catch {
    return { seen: false, auth: 'PC kann die WLAN-Liste nicht lesen' };
  }
}

let fails = 0;
const ok = (m: string) => console.log(`  ✔ ${m}`);
const bad = (m: string) => {
  fails++;
  console.log(`  ✖ ${m}`);
};
const done = () => {
  console.log(fails ? `\n${fails} Fehler` : '\nalles in Ordnung');
  process.exit(fails ? 1 : 0);
};

if (cmd === 'setup') {
  const ap = await ensureSecrets();
  await create(NAME, B.src);
  await define(false, 'wf-richtig');
  await job(`api/devices/${NAME}/build`, {}, 'Build (richtiges WLAN, Hotspot an)');
  await job(`api/devices/${NAME}/usb-flash`, { port: B.port }, `USB-Flash ${B.port}`);
  const s = await watch((x) => x.version === 'wf-richtig', 120000, 'warte auf Status');
  s ? ok(`online, wifi_stored=${s.wifi_stored}, wifi_from_store=${s.wifi_from_store}`) : bad('nicht online');
  console.log(`  Hotspot-Name: ${NAME}-setup, Hotspot-Passwort (Secret ap_password, nur Test): ${ap}`);
  done();
} else if (cmd === 'falsch') {
  await define(true, 'wf-falsch');
  await job(`api/devices/${NAME}/build`, {}, 'Build (FALSCHES WLAN-Passwort am Testgerät)');
  await job(`api/devices/${NAME}/flash`, {}, 'OTA-Flash');
  console.log('  Gerät startet mit falschem Passwort – Hotspot nach 1 min ohne WLAN …');
  const t0 = Date.now();
  let r = scanFor(`${NAME}-setup`);
  while (!r.seen && Date.now() - t0 < 240000 && r.auth !== 'PC kann die WLAN-Liste nicht lesen') {
    await sleep(10000);
    r = scanFor(`${NAME}-setup`);
  }
  if (r.auth === 'PC kann die WLAN-Liste nicht lesen') console.log('  (PC kann die WLAN-Liste nicht lesen – kein Adapter oder Standortdienste aus; Hotspot am Handy oder seriell prüfen)');
  else if (!r.seen) bad(`Hotspot ${NAME}-setup nach ${Math.round((Date.now() - t0) / 1000)} s nicht zu sehen`);
  else {
    ok(`Hotspot ${NAME}-setup sichtbar nach ${Math.round((Date.now() - t0) / 1000)} s (inkl. Neustart)`);
    r.auth && !/offen|open/i.test(r.auth) ? ok(`verschlüsselt: ${r.auth}`) : bad(`Hotspot NICHT verschlüsselt: ${r.auth}`);
  }
  done();
} else if (cmd === 'warten') {
  console.log('  warte, bis das Gerät mit dem am Handy eingegebenen WLAN zurück ist (bis 20 min) …');
  const s = await watch((x) => x.version === 'wf-falsch' && !!x.wifi_from_store, 1200000, 'warte auf Gerät');
  s ? ok(`zurück ohne Kompilieren: wifi_stored=${s.wifi_stored}, wifi_from_store=${s.wifi_from_store}, Start: ${s.reset}`) : bad('Gerät nicht zurück');
  const r = scanFor(`${NAME}-setup`);
  if (r.auth !== 'PC kann die WLAN-Liste nicht lesen') {
    await sleep(75000);
    const r2 = scanFor(`${NAME}-setup`);
    !r2.seen ? ok('Hotspot aus (1 min nach dem Verbinden)') : bad('Hotspot noch an');
  }
  done();
} else if (cmd === 'richtig') {
  await define(false, 'wf-richtig2');
  await job(`api/devices/${NAME}/build`, {}, 'Build (richtiges WLAN)');
  await job(`api/devices/${NAME}/flash`, {}, 'OTA-Flash');
  const s = await watch((x) => x.version === 'wf-richtig2', 180000, 'warte auf neue Firmware');
  if (!s) bad('nicht zurück');
  else {
    s.wifi_stored ? ok('gespeichertes WLAN hat das OTA-Update überlebt (wifi_stored)') : bad('gespeichertes WLAN nach OTA weg');
    s.wifi_from_store ? ok('verbunden mit dem gespeicherten (zuerst gespeicherte, dann einkompilierte)') : bad('nicht mit dem gespeicherten verbunden');
  }
  console.log('  Befehl „gespeichertes WLAN löschen“ …');
  const f = await watch((x) => x.version === 'wf-richtig2' && x.wifi_stored === false, 180000, 'warte nach wifi_forget', 'wifi_forget');
  f ? ok(`gelöscht, verbunden mit dem einkompilierten (wifi_from_store=${f.wifi_from_store})`) : bad('nach dem Löschen nicht zurück');
  done();
} else if (cmd === 'neustart') {
  // ESP32: Neustart per Befehl in den ersten 60 s nach OTA darf nicht zur alten Firmware zurückspringen
  await define(false, 'wf-neustart');
  await job(`api/devices/${NAME}/build`, {}, 'Build');
  await job(`api/devices/${NAME}/flash`, {}, 'OTA-Flash');
  const s = await watch((x) => x.version === 'wf-neustart' && (x.uptime ?? 0) >= 20, 180000, 'warte auf neue Firmware (20 s Laufzeit)');
  if (!s) bad('neue Firmware nicht online');
  else {
    ok(`neue Firmware online, Laufzeit ${s.uptime} s – sofort Befehl restart`);
    const r = await watch((x) => (x.uptime ?? 1e9) < 15, 120000, 'warte nach restart', 'restart');
    r && r.version === 'wf-neustart' ? ok('nach dem Neustart weiter wf-neustart (kein Rücksprung)') : bad(`nach dem Neustart: ${r?.version ?? 'keine Meldung'}`);
  }
  done();
} else if (cmd === 'rueck') {
  // ESP32: neue Firmware ohne Netz (falsches WLAN, kein Hotspot) startet nach 60 s neu – gewollt, zählt
  // nicht als Fehlstart, macht die Firmware aber auch nicht gültig → Bootloader springt zur vorigen zurück
  const before = await watch((x) => !!x.version, 60000, 'warte auf laufende Firmware');
  if (!before) bad('Gerät vorher nicht online');
  else {
    ok(`vorher: ${before.version}`);
    await define(true, 'wf-rueck', B.src, NAME, undefined, false);
    // aktuelle Bibliothek (der geänderte Neustart ohne Netz steckt dort)
    const lib = process.env.SY_LIB ?? '0.8.2';
    const y = (await api<{ yaml: string }>('GET', `api/devices/${NAME}`)).yaml;
    await api('PUT', `api/devices/${NAME}`, { yaml: y.replace(/^(sketchyard:\r?\n  version: ).*$/m, `$1${lib}`) });
    await job(`api/devices/${NAME}/build`, {}, 'Build (FALSCHES WLAN-Passwort, kein Hotspot)');
    await job(`api/devices/${NAME}/flash`, {}, 'OTA-Flash');
    console.log('  neue Firmware findet kein WLAN – nach 60 s Neustart, dann muss die vorige zurück sein …');
    const s = await watch((x) => x.version === before.version, 300000, 'warte auf Rücksprung');
    s ? ok(`Rücksprung: wieder ${s.version}, Start: ${s.reset}`) : bad('vorige Firmware nicht zurück');
    // Gerätedefinition wieder auf richtiges WLAN (für weitere Befehle)
    await define(false, before.version ?? 'wf-richtig');
  }
  done();
} else if (cmd === 'restore') {
  const fw = await api<{ id: string }[]>('GET', `api/devices/${B.src}/firmware`).catch(() => []);
  await job(`api/devices/${B.src}/usb-flash`, { port: B.port, confirm: B.src, ...(fw[0]?.id ? { firmware: fw[0].id } : {}) }, `${B.src} zurück (USB ${B.port})`);
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-wfreal-r${process.pid}` });
  const topics = new Set<string>();
  c.on('message', (t, b) => {
    if (b.length && t.startsWith(`${base}/`)) topics.add(t);
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe(`${base}/#`);
  await sleep(3000);
  for (const t of topics) c.publish(t, '', { retain: true });
  await sleep(1000);
  c.end();
  await api('DELETE', `api/devices/${NAME}`, {});
  await api('DELETE', `api/projects/${NAME}`, { confirm: NAME });
  console.log(`✔ ${NAME} gelöscht, ${topics.size} Meldungen am Broker gelöscht`);
  console.log('  Hinweis: Das gespeicherte WLAN im Flash des Boards bleibt, bis „gespeichertes WLAN löschen“ oder Flash löschen.');
} else {
  // Pico W / Pico 2 W: nur bauen (kein Board da)
  await ensureSecrets();
  for (const [n, fqbn, flash] of [
    ['wf-picow', 'rp2040:rp2040:rpipicow', '2097152_1048576'],
    ['wf-pico2w', 'rp2040:rp2040:rpipico2w', '4194304_1048576'],
  ] as const) {
    await create(n, 'ota-esp8266');
    await define(true, 'wf-build', 'ota-esp8266', n, { core: 'rp2040:rp2040@5.6.1', fqbn });
    const y = (await api<{ yaml: string }>('GET', `api/devices/${n}`)).yaml;
    await api('PUT', `api/devices/${n}`, { yaml: y.replace(/^  options: \{\}\r?$/m, `  options:\n    flash: '${flash}'`) });
    await job(`api/devices/${n}/build`, {}, `Build ${fqbn}`);
    await api('DELETE', `api/devices/${n}`, {});
    await api('DELETE', `api/projects/${n}`, { confirm: n });
  }
}
