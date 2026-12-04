// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Echttest der Pin-Tabelle auf den Testboards (M6/S4) – gegen den Test-Broker, nicht gegen HA.
 * Je Board ein Gerät „s4-…“ (Board, Netzwerk, OTA wie das Testgerät ota-…), alle E/A-Arten + Sensoren,
 * dazu ein Prüf-Sketch, der Startpegel, Verriegelungsfehler und Zählerstand als Attribute meldet.
 *
 *   npx tsx tools/test/io-real.ts setup   <c3|esp8266|pico2>   Gerät anlegen, bauen, per USB flashen
 *   npx tsx tools/test/io-real.ts check   <board> [--restart]  Discovery, Befehle, Verriegelung, Zähler
 *   npx tsx tools/test/io-real.ts ota     <board>              neue Firmware per OTA, Zähler muss bleiben
 *   npx tsx tools/test/io-real.ts safe    <board> [--usb]      Safe-Mode per Befehl → neue Firmware → normal
 *   npx tsx tools/test/io-real.ts watch  <board> [schlüssel] [s]  Sensor beobachten (Kabel ab/dran)
 *   npx tsx tools/test/io-real.ts restore <board>              Testgerät ota-… zurückflashen, s4-… löschen
 *
 * Nur die Testboards (COM12/13/17). Zugang zum Broker wie bei ha-check.ts (Client „sketchyard-…“).
 */
import mqtt from 'mqtt';

const [cmd, boardKey] = process.argv.slice(2);
const BASE = 'http://localhost:6062';
const BROKER = process.env.BROKER ?? 'mqtt://127.0.0.1:1884';

interface Board {
  src: string;
  port: string;
  pins: Record<string, number>;
  sensors: object[];
}
const BOARDS: Record<string, Board> = {
  c3: {
    src: 'ota-esp32c3',
    port: 'COM12',
    // echter DS18B20 am Test-C3 an GPIO4 (mit 4,7 kΩ nach 3,3 V)
    pins: { TASTER: 10, EIN: 3, AUF: 6, AB: 7, LAMPE: 20, DIMMER: 5, DRUCK: 0, ZAEHLER: 1 },
    sensors: [
      { name: 'KLIMA', pin: 8, pin2: 9, type: 'bme280', ha: true },
      { name: 'VORLAUF', pin: 4, type: 'ds18b20', ha: true },
    ],
  },
  pico2: {
    src: 'ota-pico2',
    port: 'COM13',
    pins: { TASTER: 14, EIN: 13, AUF: 8, AB: 3, LAMPE: 4, DIMMER: 6, DRUCK: 26, ZAEHLER: 7 },
    sensors: [
      { name: 'KLIMA', pin: 10, pin2: 11, type: 'bme280', ha: true },
      { name: 'VORLAUF', pin: 2, type: 'ds18b20', ha: true },
      { name: 'LUFT', pin: 9, type: 'dht22', ha: true },
    ],
  },
  esp8266: {
    src: 'ota-esp8266',
    port: 'COM17',
    pins: { TASTER: 14, EIN: 12, AUF: 5, AB: 4, LAMPE: 13, DIMMER: 16, DRUCK: 17, ZAEHLER: 0 },
    sensors: [{ name: 'VORLAUF', pin: 2, type: 'ds18b20', ha: true }],
  },
};
const B = BOARDS[boardKey];
if (!B || !['setup', 'check', 'ota', 'restore', 'watch', 'safe'].includes(cmd)) {
  console.log('npx tsx tools/test/io-real.ts <setup|check|ota|safe|watch|restore> <c3|esp8266|pico2> [--restart] [--usb]');
  process.exit(2);
}
const NAME = `s4-${boardKey}`;
const ID = NAME.replace(/[^a-z0-9_]/g, '_');

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!r.ok) throw new Error(j.error ?? j.message ?? `${r.status} ${path}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
interface Job {
  state: string;
  error?: string;
  log?: string[];
}
async function job(path: string, body: unknown, label: string) {
  const { job } = await api<{ job: string }>('POST', path, body);
  let s: Job;
  do {
    await sleep(2000);
    s = await api<Job>('GET', `api/jobs/${job}`);
  } while (s.state === 'queued' || s.state === 'running');
  console.log(`${s.state === 'done' ? '✔' : '✖'} ${label}: ${s.state}${s.error ? ` – ${s.error}` : ''}`);
  if (s.state !== 'done') {
    for (const l of (s.log ?? []).slice(-12)) console.log(`    | ${l}`);
    process.exit(1);
  }
}

const table = () => {
  const p = B.pins;
  return [
    { name: 'TASTER', pin: p.TASTER, type: 'button', ha: true },
    { name: 'EIN', pin: p.EIN, type: 'input', ha: true },
    { name: 'AUF', pin: p.AUF, type: 'relay', interlock: 'AB', pause_ms: 500, ha: true },
    { name: 'AB', pin: p.AB, type: 'relay', ha: true },
    { name: 'LAMPE', pin: p.LAMPE, type: 'output', active: 'high', start: 'restore', ha: true },
    { name: 'DIMMER', pin: p.DIMMER, type: 'pwm', active: 'high', ha: true, ha_as: 'light' },
    { name: 'DRUCK', pin: p.DRUCK, type: 'analog', ha: true, precision: 0 },
    { name: 'ZAEHLER', pin: p.ZAEHLER, type: 'pulse', per_unit: 1000, unit: 'kWh', precision: 3, ha: true, device_class: 'energy', save_min: 10 },
    ...B.sensors,
  ];
};

// Prüf-Sketch: meldet Startpegel, Verriegelungsfehler (beide Relais-Pins aktiv) und Zählerstand als
// Attribute von „s4_diag“; Knopf „puls_10“ erzeugt 10 Impulse am Zähler-Pin (Pull umschalten bzw.
// beim ESP8266 Ausgang – die Pins sind auf dem Testboard frei).
const INO = `// Echttest Pin-Tabelle (tools/test/io-real.ts) – nur für Testboards
#include "sketchyard_config.h"
#include <Sketchyard.h>
#if defined(ESP32)
#include <driver/gpio.h>
#elif defined(ARDUINO_ARCH_RP2040)
#include <hardware/gpio.h>
#endif

Sketchyard node;
HaSensor diag("s4_diag");
HaButton puls("puls_10");
volatile uint8_t offen = 0;
uint32_t fehler = 0;
char start[64];

static void zaehlerPin(bool low) {
#if defined(ESP32)
  gpio_set_pull_mode((gpio_num_t)ZAEHLER, low ? GPIO_PULLDOWN_ONLY : GPIO_PULLUP_ONLY);
#elif defined(ARDUINO_ARCH_RP2040)
  // aktiv auf LOW treiben (Eingang bleibt lesbar); Pull-down allein reicht beim RP2350 nicht (Erratum E9)
  gpio_put(ZAEHLER, 0);
  gpio_set_dir(ZAEHLER, low);
#else
  if (low) {
    pinMode(ZAEHLER, OUTPUT);
    digitalWrite(ZAEHLER, LOW);
  } else {
    digitalWrite(ZAEHLER, HIGH);
    pinMode(ZAEHLER, INPUT_PULLUP);
  }
#endif
}

// Dateisystem-Schutz (nur ESP8266/Pico): Anwender-Datei muss Updates überstehen; mit S4_FREMD
// werden vor node.begin() fremde Daten an den Anfang des Dateisystem-Bereichs geschrieben –
// Sketchyard darf dann NICHT formatieren und die Daten müssen bleiben.
int datei = -1, fremd = -1;
#if !defined(ESP32)
#include <LittleFS.h>
static const uint32_t MUSTER[4] = {0x46524D44, 0x12345678, 0xCAFEF00D, 0x00C0FFEE};
#if defined(ESP8266)
#include <flash_hal.h>
static bool fremdDa() {
  uint32_t b[4], c[4];
  return flash_hal_read(FS_PHYS_ADDR, sizeof(b), (uint8_t*)b) == FLASH_HAL_OK && !memcmp(b, MUSTER, sizeof(b)) &&
         flash_hal_read(FS_PHYS_ADDR + FS_PHYS_BLOCK, sizeof(c), (uint8_t*)c) == FLASH_HAL_OK && !memcmp(c, MUSTER, sizeof(c));
}
static void fremdSchreiben() {
  if (fremdDa()) return;
  // beide Superblöcke von LittleFS (Block 0 und 1) – sonst hängt es mit der Kopie trotzdem ein
  for (uint32_t b = 0; b < 2; b++) {
    flash_hal_erase(FS_PHYS_ADDR + b * FS_PHYS_BLOCK, 4096);
    flash_hal_write(FS_PHYS_ADDR + b * FS_PHYS_BLOCK, sizeof(MUSTER), (const uint8_t*)MUSTER);
  }
}
#else
#include <hardware/flash.h>
#include <hardware/sync.h>
extern uint8_t _FS_start;
static bool fremdDa() { return !memcmp(&_FS_start, MUSTER, sizeof(MUSTER)) && !memcmp(&_FS_start + 4096, MUSTER, sizeof(MUSTER)); }
static void fremdSchreiben() {
  if (fremdDa()) return;
  uint32_t off = (uint32_t)&_FS_start - XIP_BASE;
  static uint8_t page[256];
  memset(page, 0xFF, sizeof(page));
  memcpy(page, MUSTER, sizeof(MUSTER));
  noInterrupts();
  rp2040.idleOtherCore();
  flash_range_erase(off, 8192);  // beide Superblöcke von LittleFS
  flash_range_program(off, page, sizeof(page));
  flash_range_program(off + 4096, page, sizeof(page));
  rp2040.resumeOtherCore();
  interrupts();
}
#endif
#endif

void setup() {
#if defined(S4_FREMD) && !defined(ESP32)
  fremdSchreiben();
#endif
#if defined(S4_LEEREN) && defined(ESP8266)
  // Testdaten wieder weg: beide Superblöcke löschen → Bereich gilt wieder als leer
  if (fremdDa())
    for (uint32_t b = 0; b < 2; b++) flash_hal_erase(FS_PHYS_ADDR + b * FS_PHYS_BLOCK, FS_PHYS_BLOCK);
#endif
  // Pegel direkt nach dem Setzen der Ruhepegel (node.begin() macht das als Erstes)
  node.begin();
#if !defined(ESP32)
  fremd = fremdDa() ? 1 : 0;
  if (sy::keepFsState() >= 1) {
    if (!LittleFS.exists("/anwender.txt")) {
      File f = LittleFS.open("/anwender.txt", "w");
      if (f) {
        f.print("Daten des Anwenders");
        f.close();
        datei = 0;  // eben angelegt
      }
    } else datei = 1;  // war schon da
  }
#endif
  snprintf(start, sizeof(start), "AUF=%d AB=%d LAMPE=%d DIMMER=%d", digitalRead(AUF), digitalRead(AB), digitalRead(LAMPE), digitalRead(DIMMER));
  diag.setName("S4 Diagnose");
  diag.setEntityCategory(HaEntity::Diagnostic);
  puls.setName("10 Impulse");
  puls.onCommand([](HaButton*) { offen += 10; });
  node.log(SyLevel::Info, "S4 %s: %s, Zaehler %lu von %u", FW_VERSION, start, (unsigned long)io.ZAEHLER.count(), io.ZAEHLER.restoredFrom());
}

void loop() {
  node.loop();
  // Verriegelung am Pin: Relais aktiv LOW – beide LOW darf nie vorkommen
  if (digitalRead(AUF) == LOW && digitalRead(AB) == LOW) fehler++;
  static uint32_t tp = 0;
  static bool low = false;
  if (offen && millis() - tp >= 40) {
    tp = millis();
    low = !low;
    zaehlerPin(low);
    if (!low) offen--;
  }
  static uint32_t t = 0;
  if (millis() - t >= 2000) {
    t = millis();
    char a[220];
    int fs = -1;
#if !defined(ESP32)
    fs = sy::keepFsState();
#endif
    snprintf(a, sizeof(a), "{\\"start\\":\\"%s\\",\\"fehler\\":%lu,\\"count\\":%lu,\\"quelle\\":%u,\\"fw\\":\\"%s\\",\\"fs\\":%d,\\"datei\\":%d,\\"fremd\\":%d,\\"up\\":%lu}", start, (unsigned long)fehler, (unsigned long)io.ZAEHLER.count(), io.ZAEHLER.restoredFrom(), FW_VERSION, fs, datei, fremd, (unsigned long)(millis() / 1000));
    diag.setJsonAttributes(a);
    diag.setValue((unsigned long)fehler);
  }
}
`;

async function setup() {
  const src = await api<{ yaml: string }>('GET', `api/devices/${B.src}`);
  await api('DELETE', `api/devices/${NAME}`, {}).catch(() => {});
  await api('DELETE', `api/projects/${NAME}`, { confirm: NAME }).catch(() => {});
  const core = /^  core: (.+)$/m.exec(src.yaml)![1];
  const fqbn = /^  fqbn: (.+)$/m.exec(src.yaml)![1];
  await api('POST', 'api/devices', { name: NAME, project: NAME, newProject: true, template: 'empty', core, fqbn, options: {}, ota: { host: '' } });
  // Definition vom Testgerät übernehmen (Board-Optionen, Netzwerk, OTA-Zugang als !secret)
  const y = src.yaml
    .replace(/^name: .*$/m, `name: ${NAME}`)
    .replace(/^project: .*$/m, `project: ${NAME}`)
    .replace(/^(  host: )([a-z0-9-]+)\.local$/m, `$1${NAME}.local`)
    .replace(/^protected: true\n/m, '')
    .replace(/^libraries:\n(  - .*\n)+/m, 'libraries: []\n')
    .replace(/^  ha:\n    device_id: .*$/m, '  ha: true')
    .replace(/^(sketchyard:\n  version: ).*$/m, '$10.6.0')
    .replace(/^  FW_VERSION: .*$/m, '  FW_VERSION: s4-1')
    .replace(/^  LED_PIN: .*\n/m, '');
  await api('PUT', `api/devices/${NAME}`, { yaml: y });
  const put = await api<{ issues: { level: string; text: string }[]; addedLibs?: string[] }>('PUT', `api/devices/${NAME}/io`, { io: table() });
  const errs = put.issues.filter((i) => i.level === 'error');
  if (errs.length) throw new Error(errs.map((e) => e.text).join(' · '));
  console.log(`✔ ${NAME} angelegt (${put.issues.length} Hinweise, Bibliotheken ${put.addedLibs?.join(', ') || '–'})`);
  await api('PUT', `api/projects/${NAME}/file?path=${encodeURIComponent(`${NAME}.ino`)}`, { content: INO });
  await job(`api/devices/${NAME}/build`, {}, 'Build');
  await job(`api/devices/${NAME}/usb-flash`, { port: B.port }, `USB-Flash ${B.port}`);
}

/** Attribute von s4_diag lesen (gespeicherte Meldung am Broker), optional warten bis Firmware = fw. */
async function readAttr(fw?: string, ms = 10000) {
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-ioreal-a${process.pid}` });
  let a: { fw?: string; count?: number; quelle?: number; fs?: number; datei?: number; fremd?: number } = {};
  c.on('message', (_t, b) => {
    try {
      a = JSON.parse(b.toString());
    } catch {
      /* leer */
    }
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe(`sketchyard/${ID}/ha/s4_diag/s/attr`);
  const t0 = Date.now();
  while (Date.now() - t0 < ms && (a.fw === undefined || (fw && a.fw !== fw))) await sleep(200);
  c.end();
  return a;
}

async function ota() {
  const d = await api<{ yaml: string }>('GET', `api/devices/${NAME}`);
  const v = /^  FW_VERSION: s4-(\d+)$/m.exec(d.yaml);
  const next = `s4-${Number(v?.[1] ?? 1) + 1}`;
  // --fremd: fremde Daten in den Dateisystem-Bereich (Schutz-Test), sonst ohne
  let y = d.yaml.replace(/^  FW_VERSION: .*$/m, `  FW_VERSION: ${next}`).replace(/^  S4_FREMD: .*\n/m, '');
  if (process.argv.includes('--fremd')) y = y.replace(/^(  FW_VERSION: .*)$/m, '$1\n  S4_FREMD: 1');
  y = y.replace(/^  S4_LEEREN: .*\n/m, '');
  if (process.argv.includes('--leeren')) y = y.replace(/^(  FW_VERSION: .*)$/m, '$1\n  S4_LEEREN: 1');
  await api('PUT', `api/devices/${NAME}`, { yaml: y });
  // Projekt-Sketch auf den aktuellen Stand dieses Skripts bringen
  await api('PUT', `api/projects/${NAME}/file?path=${encodeURIComponent(`${NAME}.ino`)}`, { content: INO });
  await job(`api/devices/${NAME}/build`, {}, `Build ${next}`);
  const before = await readAttr();
  console.log(`  vor OTA: Firmware ${before.fw}, Zähler ${before.count}`);
  await job(`api/devices/${NAME}/flash`, {}, `OTA ${next}`);
  const after = await readAttr(next, 150000);
  const src = after.quelle === 1 ? 'RAM' : after.quelle === 2 ? 'Flash' : 'neu';
  const FS = ['kein Dateisystem', 'eingehängt', 'leer → angelegt'];
  console.log(`  Dateisystem: ${FS[after.fs ?? -1] ?? '– (ESP32: NVS)'}, Anwender-Datei ${after.datei === 1 ? 'erhalten' : after.datei === 0 ? 'neu angelegt' : '–'}, fremde Daten ${after.fremd === 1 ? 'vorhanden' : after.fremd === 0 ? 'keine' : '–'}`);
  if (process.argv.includes('--fremd')) {
    // fremde Daten im Bereich: nicht formatieren, Daten bleiben, nur RAM
    const good = after.fw === next && after.fs === 0 && after.fremd === 1;
    console.log(`${good ? '✔' : '✖'} fremde Daten: nicht formatiert, Daten erhalten, Zähler nur im RAM (Zähler ${after.count}, Quelle ${src})`);
    process.exit(good ? 0 : 1);
  }
  const good = after.fw === next && after.count === before.count && (before.count === 0 || after.quelle === 2);
  // Anwender-Datei: legt der Prüf-Sketch beim ersten Start an – ab dem zweiten Update muss sie „erhalten“ sein
  console.log(`${good ? '✔' : '✖'} nach OTA: Firmware ${after.fw}, Zähler ${after.count} (Quelle ${src}; erwartet ${before.count} aus dem Flash)`);
  process.exit(good ? 0 : 1);
}

/**
 * Safe-Mode-Merker gegen neue Firmware: Befehl „safe“ → Safe-Mode, Neustart → bleibt Safe-Mode (gleiche
 * Firmware), dann neue Firmware (OTA oder --usb) → muss normal starten (eigener loop() läuft).
 */
async function safeTest() {
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-ioreal-s${process.pid}`, reconnectPeriod: 1000 });
  type State = { version?: string; uptime?: number; reset?: string; safe_mode?: boolean; boots?: number };
  const log: { at: number; s: State }[] = [];
  c.on('message', (t, b) => {
    if (t !== `${base}/dev/state` || !b.length) return;
    try {
      log.push({ at: Date.now(), s: JSON.parse(b.toString()) as State });
    } catch {
      /* leer */
    }
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe(`${base}/dev/state`);
  // frischer Zustand nach t0: Laufzeit kleiner als die Zeit seit t0 (gespeicherte Meldungen zählen nicht)
  const freshAfter = async (t0: number, pred: (s: State) => boolean, ms: number) => {
    const hit = () => log.find((x) => x.at > t0 && (x.s.uptime ?? 1e9) <= (x.at - t0) / 1000 + 2 && pred(x.s));
    await waitFor(() => !!hit(), ms);
    return hit()?.s;
  };
  const show = (s?: State) => (s ? `Firmware ${s.version}, Safe-Mode ${s.safe_mode}, Start „${s.reset}“, Starts ${s.boots}` : 'keine Meldung');
  await waitFor(() => log.length > 0, 10000);
  const s0 = log.at(-1)?.s;
  console.log(`Vorher: ${show(s0)}`);
  if (s0?.safe_mode) {
    console.log('  Board ist schon im Safe-Mode – erst „normal“ senden');
    process.exit(1);
  }

  console.log('\n1. Befehl „safe“:');
  let t0 = Date.now();
  c.publish(`${base}/dev/cmd`, 'safe');
  let s = await freshAfter(t0, () => true, 90000);
  s?.safe_mode ? ok(`Safe-Mode: ${show(s)}`) : bad(`kein Safe-Mode: ${show(s)}`);

  console.log('\n2. Befehl „restart“ (gleiche Firmware → Safe-Mode bleibt):');
  t0 = Date.now();
  c.publish(`${base}/dev/cmd`, 'restart');
  s = await freshAfter(t0, () => true, 90000);
  s?.safe_mode ? ok(`weiter Safe-Mode: ${show(s)}`) : bad(`Safe-Mode weg: ${show(s)}`);

  const usb = process.argv.includes('--usb');
  console.log(`\n3. neue Firmware per ${usb ? `USB (${B.port})` : 'OTA'}:`);
  const d = await api<{ yaml: string }>('GET', `api/devices/${NAME}`);
  const v = /^  FW_VERSION: s4-(\d+)$/m.exec(d.yaml);
  const next = `s4-${Number(v?.[1] ?? 1) + 1}`;
  await api('PUT', `api/devices/${NAME}`, { yaml: d.yaml.replace(/^  FW_VERSION: .*$/m, `  FW_VERSION: ${next}`).replace(/^  S4_(FREMD|LEEREN): .*\n/gm, '') });
  await api('PUT', `api/projects/${NAME}/file?path=${encodeURIComponent(`${NAME}.ino`)}`, { content: INO });
  await job(`api/devices/${NAME}/build`, {}, `Build ${next}`);
  t0 = Date.now();
  await job(usb ? `api/devices/${NAME}/usb-flash` : `api/devices/${NAME}/flash`, usb ? { port: B.port } : {}, `${usb ? 'USB-Flash' : 'OTA'} ${next}`);
  s = await freshAfter(t0, (x) => x.version === next, 150000);
  s && !s.safe_mode ? ok(`normaler Start: ${show(s)}`) : bad(`nach neuer Firmware: ${show(s)}`);
  s?.reset === 'neue Firmware' ? ok('Start-Grund „neue Firmware“') : console.log(`  · Start-Grund „${s?.reset}“`);
  // eigener loop() läuft (nach dem OTA-Fenster): Diagnose-Meldung der neuen Firmware
  const a = await readAttr(next, 60000);
  a.fw === next ? ok(`eigener Sketch läuft (Diagnose ${a.fw}, Zähler ${a.count})`) : bad(`keine Diagnose von ${next}`);
  c.end();
  console.log(fails ? `\n${fails} Fehler` : '\nalles in Ordnung');
  process.exit(fails ? 1 : 0);
}

async function restore() {
  const fw = await api<{ id: string }[]>('GET', `api/devices/${B.src}/firmware`).catch(() => []);
  await job(`api/devices/${B.src}/usb-flash`, { port: B.port, confirm: B.src, ...(fw[0]?.id ? { firmware: fw[0].id } : {}) }, `${B.src} zurück (USB ${B.port})`);
  // Discovery des Testgeräts vom Broker nehmen, dann Gerät und Projekt löschen
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-ioreal-${process.pid}` });
  const topics = new Set<string>();
  c.on('message', (t, b) => {
    if (b.length && (t.startsWith(`sketchyard/${ID}/`) || b.toString().includes(`"sketchyard/${ID}/`))) topics.add(t);
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe(['homeassistant/#', `sketchyard/${ID}/#`]);
  await sleep(3000);
  for (const t of topics) c.publish(t, '', { retain: true });
  await sleep(1000);
  c.end();
  console.log(`✔ ${topics.size} gespeicherte Meldungen von ${NAME} am Broker gelöscht`);
  await api('DELETE', `api/devices/${NAME}`, {});
  await api('DELETE', `api/projects/${NAME}`, { confirm: NAME });
  console.log(`✔ ${NAME} gelöscht`);
}

// ---------------- Prüfung am Broker ----------------
let fails = 0;
const ok = (m: string) => console.log(`  ✔ ${m}`);
const bad = (m: string) => {
  fails++;
  console.log(`  ✖ ${m}`);
};
const base = `sketchyard/${ID}`;
const configs = new Map<string, Record<string, unknown>>(); // Schlüssel → Discovery
const states = new Map<string, string>();
const seen: { t: string; v: string; at: number; retained?: boolean }[] = [];
async function waitFor(pred: () => boolean, ms: number) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (pred()) return true;
    await sleep(100);
  }
  return pred();
}
const topic = (key: string, k: string) => {
  const p = configs.get(key);
  const v = p?.[k];
  return typeof v === 'string' ? v.replace(/^~/, p!['~'] as string) : '';
};
const st = (key: string, k = 'state_topic') => states.get(topic(key, k));
const attr = () => {
  try {
    return JSON.parse(states.get(`${base}/ha/s4_diag/s/attr`) ?? '{}') as { start?: string; fehler?: number; count?: number; quelle?: number; fw?: string };
  } catch {
    return {};
  }
};

async function check() {
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-ioreal-${process.pid}`, reconnectPeriod: 1000 });
  c.on('message', (t, buf, pkt) => {
    const v = buf.toString();
    seen.push({ t, v, at: Date.now(), retained: pkt.retain });
    if (t.startsWith('homeassistant/') && t.endsWith('/config')) {
      if (!v) return;
      try {
        const p = JSON.parse(v) as Record<string, unknown>;
        if (typeof p['~'] === 'string' && (p['~'] as string).startsWith(`${base}/ha/`)) configs.set(t.split('/')[3], p);
      } catch {
        bad(`Discovery kein JSON: ${t}`);
      }
    } else states.set(t, v);
  });
  await new Promise<void>((r) => c.on('connect', () => r()));
  const send = (key: string, k: string, payload: string) => c.publish(topic(key, k), payload);

  async function collect(label: string) {
    configs.clear();
    states.clear();
    c.unsubscribe(['homeassistant/#', `${base}/#`]);
    await sleep(300);
    c.subscribe(['homeassistant/#', `${base}/#`]);
    await waitFor(() => configs.size > 0, 15000);
    let n = -1;
    while (n !== configs.size) {
      n = configs.size;
      await sleep(2500);
    }
    await waitFor(() => attr().fw !== undefined, 5000);
    console.log(`\n${label}: ${configs.size} Entitäten, Firmware ${attr().fw}, Start ${attr().start}, Zähler ${attr().count} (Quelle ${attr().quelle})`);
  }

  await collect('Discovery');
  states.get(`${base}/dev/avail`) === 'online' ? ok('Gerät online') : bad(`Gerät: ${states.get(`${base}/dev/avail`)}`);
  const sensorKeys = B.sensors.flatMap((s) => {
    const n = (s as { name: string; type: string }).name.toLowerCase();
    const t = (s as { type: string }).type;
    return t === 'ds18b20' ? [n] : t === 'dht22' ? [`${n}_t`, `${n}_h`] : [`${n}_t`, `${n}_h`, `${n}_p`];
  });
  const want = ['taster', 'ein', 'auf', 'ab', 'lampe', 'dimmer', 'druck', 'zaehler', 's4_diag', 'puls_10', ...sensorKeys];
  const missing = want.filter((k) => !configs.has(k));
  missing.length ? bad(`Entitäten fehlen: ${missing.join(', ')}`) : ok(`alle ${want.length} Entitäten da (${want.join(', ')})`);

  // Startpegel: Relais aktiv LOW → aus = 1; LAMPE/DIMMER aktiv HIGH → aus = 0 (LAMPE: restore, vom Broker)
  const s = attr().start ?? '';
  /AUF=1 AB=1/.test(s) && /DIMMER=0/.test(s) ? ok(`Startpegel nach node.begin(): ${s}`) : bad(`Startpegel: ${s}`);

  // Sensoren ohne Fühler → nach 3 Fehlversuchen „nicht verfügbar“ (eigene Verfügbarkeit in der Discovery)
  for (const k of sensorKeys) {
    const av = (configs.get(k)?.availability as { topic: string }[] | undefined)?.map((a) => a.topic.replace(/^~/, configs.get(k)!['~'] as string));
    if (!av?.some((t) => t.endsWith('/s/avail'))) {
      bad(`${k}: keine eigene Verfügbarkeit in der Discovery`);
      continue;
    }
    const at = av.find((t) => t.endsWith('/s/avail'))!;
    const got = await waitFor(() => states.get(at) !== undefined, 20000);
    got ? ok(`${k}: Verfügbarkeit ${states.get(at)}${st(k) !== undefined ? `, Wert ${st(k)}` : ''}`) : bad(`${k}: keine Verfügbarkeit gemeldet`);
  }

  // Befehle wie HA
  console.log('\nBefehle:');
  for (const [key, payload, k, expect] of [
    ['lampe', 'ON', 'state_topic', 'ON'],
    ['lampe', 'OFF', 'state_topic', 'OFF'],
    ['dimmer', 'ON', 'state_topic', 'ON'],
    ['auf', 'ON', 'state_topic', 'ON'],
    ['auf', 'OFF', 'state_topic', 'OFF'],
  ] as const) {
    const t0 = Date.now();
    send(key, 'command_topic', payload);
    (await waitFor(() => st(key, k) === expect && Date.now() - t0 > 600, 5000)) ? ok(`${key} ${payload} → ${st(key, k)}`) : bad(`${key} ${payload} → ${st(key, k)}`);
  }
  {
    const t0 = Date.now();
    send('dimmer', 'brightness_command_topic', '128');
    (await waitFor(() => st('dimmer', 'brightness_state_topic') === '128' && Date.now() - t0 > 600, 5000)) ? ok('dimmer Helligkeit 128') : bad(`dimmer Helligkeit → ${st('dimmer', 'brightness_state_topic')}`);
    send('dimmer', 'command_topic', 'OFF');
  }

  // Verriegelung: AUF an, dann AB an → AUF aus, AB erst nach der Pause; dann 40 schnelle Befehle
  console.log('\nVerriegelung:');
  const f0 = attr().fehler ?? 0;
  send('auf', 'command_topic', 'ON');
  await waitFor(() => st('auf') === 'ON', 3000);
  const tAb = Date.now();
  send('ab', 'command_topic', 'ON');
  await waitFor(() => st('ab') === 'ON', 4000);
  const offAt = seen.find((x) => x.at >= tAb && x.t === topic('auf', 'state_topic') && x.v === 'OFF')?.at;
  const onAt = seen.find((x) => x.at >= tAb && x.t === topic('ab', 'state_topic') && x.v === 'ON')?.at;
  offAt && onAt && onAt - offAt >= 400 ? ok(`AB an → AUF sofort aus, AB ${onAt - offAt} ms später an (Pause 500 ms)`) : bad(`Umschalten: AUF aus ${offAt ? offAt - tAb : '–'} ms, AB an ${onAt ? onAt - tAb : '–'} ms`);
  const tFast = Date.now();
  for (let i = 0; i < 40; i++) {
    send(i % 2 ? 'ab' : 'auf', 'command_topic', 'ON');
    await sleep(10 + (i % 4) * 15);
  }
  await sleep(4000);
  // nie beide „ON“ gemeldet (Zeitlinie der Zustände)
  let auf = st('auf') === 'ON';
  let ab = false;
  let both = 0;
  for (const x of seen.filter((x) => x.at >= tFast)) {
    if (x.t === topic('auf', 'state_topic')) auf = x.v === 'ON';
    else if (x.t === topic('ab', 'state_topic')) ab = x.v === 'ON';
    else continue;
    if (auf && ab) both++;
  }
  await waitFor(() => (attr().fehler ?? -1) >= 0 && Date.now() - tFast > 7000, 6000);
  const f1 = attr().fehler ?? -1;
  both === 0 ? ok('40 schnelle Befehle: nie beide an gemeldet') : bad(`${both}× beide an gemeldet`);
  f1 === f0 ? ok(`Pins: nie beide Relais aktiv (Zähler im Gerät ${f1})`) : bad(`Pins: ${f1 - f0}× beide Relais aktiv!`);
  st('auf') === 'ON' && st('ab') === 'ON' ? bad('am Ende beide an') : ok(`am Ende AUF=${st('auf')} AB=${st('ab')}`);
  send('auf', 'command_topic', 'OFF');
  send('ab', 'command_topic', 'OFF');

  // Impulse
  console.log('\nImpulszähler:');
  const n0 = attr().count ?? 0;
  c.publish(topic('puls_10', 'command_topic'), 'PRESS');
  (await waitFor(() => (attr().count ?? 0) === n0 + 10, 8000)) ? ok(`10 Impulse gezählt: ${n0} → ${attr().count}`) : bad(`Impulse: ${n0} → ${attr().count}`);

  if (process.argv.includes('--restart')) {
    console.log('\nNeustart (Befehl restart):');
    send('lampe', 'command_topic', 'ON');
    await waitFor(() => st('lampe') === 'ON', 3000);
    const before = attr().count;
    const t0 = Date.now();
    c.publish(`${base}/dev/cmd`, 'restart');
    await waitFor(() => seen.some((x) => x.at > t0 && x.t === `${base}/dev/avail` && x.v === 'offline'), 20000);
    await waitFor(() => seen.some((x) => x.at > t0 && x.t === `${base}/dev/avail` && x.v === 'online'), 120000);
    const tOn = Date.now();
    await sleep(3000);
    await collect('Nach dem Neustart');
    // frische Meldung des neu gestarteten Geräts abwarten (die gespeicherte ist noch von vorher)
    const attrTopic = `${base}/ha/s4_diag/s/attr`;
    // frisch = Laufzeit des Geräts kleiner als die Zeit seit dem Neustart-Befehl (Retain-Flag ist
    // dafür nicht verlässlich: der Test-Broker reicht es auch bei Live-Meldungen weiter)
    const live = (x: (typeof seen)[number]) => {
      if (x.at <= tOn || x.t !== attrTopic) return false;
      const up = Number(/"up":(\d+)/.exec(x.v)?.[1] ?? NaN);
      return up <= (x.at - t0) / 1000 + 2;
    };
    await waitFor(() => seen.some(live), 60000);  // eigener loop() läuft erst nach dem OTA-Fenster (30 s)
    const fresh = [...seen].reverse().find(live);
    if (!fresh) {
      bad('keine neue Diagnose-Meldung nach dem Neustart');
      for (const x of seen.filter((x) => x.t === attrTopic && x.at > t0).slice(-4)) console.log(`    · +${Math.round((x.at - t0) / 1000)} s ${x.retained ? '(r) ' : ''}${x.v}`);
    }
    const a = fresh ? (JSON.parse(fresh.v) as ReturnType<typeof attr>) : attr();
    a.count === before ? ok(`Zählerstand gleich: ${a.count} (Quelle ${a.quelle === 1 ? 'RAM' : a.quelle === 2 ? 'Flash' : 'neu'})`) : bad(`Zählerstand ${before} → ${a.count} (Quelle ${a.quelle})`);
    (await waitFor(() => st('lampe') === 'ON', 5000)) ? ok('LAMPE (Start: letzter Wert aus HA) wieder an') : bad(`LAMPE nach Neustart: ${st('lampe')}`);
    send('lampe', 'command_topic', 'OFF');
  }
  if (process.argv.includes('--nach-ota')) {
    const a = attr();
    console.log(`\nNach OTA: Firmware ${a.fw}, Zähler ${a.count}, Quelle ${a.quelle}`);
  }
  await sleep(500);
  c.end();
  console.log(fails ? `\n${fails} Fehler` : '\nalles in Ordnung');
  process.exit(fails ? 1 : 0);
}

/** Einen Sensor beobachten (Kabel ab/dran): Wert und Verfügbarkeit jede Sekunde, Änderungen mit Zeit. */
async function watch(key: string, seconds: number) {
  const c = mqtt.connect(BROKER, { clientId: `sketchyard-ioreal-w${process.pid}` });
  const s = new Map<string, string>();
  c.on('message', (t, b) => s.set(t, b.toString()));
  await new Promise<void>((r) => c.on('connect', () => r()));
  c.subscribe([`sketchyard/${ID}/ha/${key}/#`, `sketchyard/${ID}/dev/avail`, `sketchyard/${ID}/ha/s4_diag/#`]);
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < seconds * 1000) {
    await sleep(1000);
    const vals = [...s].filter(([t]) => t.includes(`/ha/${key}/`)).map(([t, v]) => `${t.split(`/ha/${key}/`)[1]}=${v.replace(/,"up":\d+/, '')}`).join(' ');
    let diag = '';
    try {
      diag = `Zähler ${JSON.parse(s.get(`sketchyard/${ID}/ha/s4_diag/s/attr`) ?? '{}').count}`;
    } catch {
      /* leer */
    }
    const line = `${vals} · Gerät ${s.get(`sketchyard/${ID}/dev/avail`)} · ${diag}`;
    if (line !== last) console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${line}`);
    last = line;
  }
  c.end();
  process.exit(0);
}

if (cmd === 'setup') await setup();
else if (cmd === 'watch') await watch(process.argv[4] ?? 'vorlauf', Number(process.argv[5] ?? 120));
else if (cmd === 'ota') await ota();
else if (cmd === 'restore') await restore();
else if (cmd === 'safe') await safeTest();
else await check();
