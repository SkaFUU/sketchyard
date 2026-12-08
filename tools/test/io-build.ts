// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Testbau der Pin-Tabelle (E/A) auf jeder Board-Familie – vor jedem Release.
 * Legt je Board ein Gerät „iot-…“ mit allen Arten (Eingang, Taster, Ausgang, Relais mit
 * Verriegelung, PWM, Analog, Impuls) und HA an, baut, prüft die erzeugte sketchyard_io.h und räumt
 * wieder auf. Dazu ein Gerät ohne Bausteine (io.begin()/io.loop()). Geflasht wird nichts.
 *
 *   npx tsx tools/test/io-build.ts [--url http://host:port] [--behalten]
 */
const args = process.argv.slice(2);
const BASE = (args[args.indexOf('--url') + 1] && args.includes('--url') ? args[args.indexOf('--url') + 1] : 'http://localhost:6062').replace(/\/$/, '');
const BEHALTEN = args.includes('--behalten');

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!r.ok) throw new Error(j.error ?? j.message ?? `${r.status} ${path}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Pins {
  button: number;
  input: number;
  auf: number;
  ab: number;
  lampe: number;
  pwm: number;
  analog: number;
  pulse: number;
  /** Sensoren: I2C-Paar, 1-Wire-Pin, DHT22 (fehlt, wenn kein Pin frei) */
  sda: number;
  scl: number;
  ow: number;
  dht?: number;
  /** GPS am UART (A23c): RX, TX optional – erstes = GPS, zweites = GPS2 */
  gps: { rx: number; tx?: number }[];
  /** Waage HX711 (A23c): DOUT, SCK – fehlt, wenn keine zwei Pins frei */
  hx?: { dout: number; sck: number };
  /** DFPlayer Mini (A23c): RX, TX, BUSY optional – fehlt ohne freien UART */
  mp3?: { rx: number; tx: number; busy?: number };
}
const BOARDS: { label: string; core: string; fqbn: string; options: Record<string, string>; pins: Pins }[] = [
  {
    label: 'Pico 2 W5500',
    core: 'rp2040:rp2040@5.6.1',
    fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico2',
    options: { flash: '2097152_1048576' },
    pins: { button: 14, input: 13, auf: 2, ab: 3, lampe: 4, pwm: 6, analog: 26, pulse: 7, sda: 10, scl: 11, ow: 8, dht: 9, gps: [{ rx: 1, tx: 0 }, { rx: 27, tx: 28 }], hx: { dout: 12, sck: 15 }, mp3: { rx: 5, tx: 22 } },
  },
  { label: 'ESP32-C3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', options: {}, pins: { button: 10, input: 3, auf: 6, ab: 7, lampe: 4, pwm: 5, analog: 0, pulse: 1, sda: 8, scl: 9, ow: 2, dht: 21, gps: [{ rx: 20 }] } },
  { label: 'ESP8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', options: {}, pins: { button: 14, input: 12, auf: 5, ab: 4, lampe: 13, pwm: 16, analog: 17, pulse: 3, sda: 0, scl: 2, ow: 1, gps: [{ rx: 15 }] } },
];

const table = (p: Pins) => [
  { name: 'TASTER', pin: p.button, type: 'button', ha: true, label: 'Taster' },
  { name: 'EIN', pin: p.input, type: 'input', ha: true, device_class: 'door' },
  { name: 'AUF', pin: p.auf, type: 'relay', interlock: 'AB', pause_ms: 500, max_on_s: 60, ha: true },
  { name: 'AB', pin: p.ab, type: 'relay', max_on_s: 60, ha: true },
  { name: 'LAMPE', pin: p.lampe, type: 'output', active: 'high', start: 'restore', ha: true },
  { name: 'DIMMER', pin: p.pwm, type: 'pwm', active: 'high', freq: 1000, ha: true, ha_as: 'light' },
  { name: 'DRUCK', pin: p.analog, type: 'analog', scale: [0, 4095, 0, 10], unit: 'bar', precision: 2, filter: 0.5, ha: true },
  { name: 'ZAEHLER', pin: p.pulse, type: 'pulse', per_unit: 1000, unit: 'kWh', precision: 3, ha: true, device_class: 'energy', save_min: 15 },
  { name: 'KLIMA', pin: p.sda, pin2: p.scl, type: 'bme280', ha: true, offset: -0.3 },
  { name: 'DRUCK_AUSSEN', pin: p.sda, pin2: p.scl, type: 'bmp280', address: 0x77, ha: true },
  { name: 'RAUM', pin: p.sda, pin2: p.scl, type: 'sht3x', ha: true },
  { name: 'EXP', pin: p.sda, pin2: p.scl, type: 'pcf8574', address: 0x20 },
  { name: 'LCD', pin: p.sda, pin2: p.scl, type: 'lcd', size: '20x4', charset: 'a02', address: 0x3f, ha: true },
  { name: 'EXP_REL', exp: 'EXP', pin: 0, type: 'relay', max_on_s: 60, ha: true },
  { name: 'EXP_TASTER', exp: 'EXP', pin: 3, type: 'button', ha: true },
  { name: 'VORLAUF', pin: p.ow, type: 'ds18b20', ha: true, precision: 2 },
  { name: 'RUECKLAUF', pin: p.ow, type: 'ds18b20', rom: '28FF641E8316034A', ha: true },
  ...(p.dht !== undefined ? [{ name: 'LUFT', pin: p.dht, type: 'dht22', ha: true, interval_ms: 30000 }] : []),
  ...p.gps.map((g, i) => ({ name: i ? `GPS${i + 1}` : 'GPS', pin: g.rx, ...(g.tx !== undefined ? { pin2: g.tx } : {}), type: 'gnss', ha: true })),
  ...(p.hx ? [{ name: 'WAAGE', pin: p.hx.dout, pin2: p.hx.sck, type: 'hx711', cal_weight: 500, ha: true }] : []),
  ...(p.mp3 ? [{ name: 'MP3', pin: p.mp3.rx, pin2: p.mp3.tx, ...(p.mp3.busy !== undefined ? { pins: { busy: p.mp3.busy } } : {}), type: 'dfplayer', volume: 18, eq: 'rock', ha: true }] : []),
];

const INO_NODE = (proj: string) => `// Testbau Pin-Tabelle (tools/test/io-build.ts)
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/modul.h"

Sketchyard node;
plc::TON lang;

void setup() {
  node.begin();
  node.log(SyLevel::Info, "${proj}: AUF an GPIO %d", (int)AUF);
}

void loop() {
  node.loop();
  if (io.TASTER.clicked()) io.LAMPE.toggle();
  if (io.TASTER.doubleClicked()) io.AUF.on();
  if (io.TASTER.longPressed()) io.AB.on();
  if (lang(io.EIN, 2000)) io.AUF.off();  // SPS-Baustein direkt mit io.*
  io.DIMMER.set(io.DRUCK.value() * 10);
  modulUpdate();
  if (io.KLIMA.ok() && io.KLIMA.humidity() > 90 && io.VORLAUF.temperature() > io.RUECKLAUF.temperature() + 5) io.LAMPE.on();
  (void)io.RAUM.humidity();
  (void)io.DRUCK_AUSSEN.pressure();
  if (io.GPS.valid() && io.GPS.satellites() > 12) io.LAMPE.on();
  if (digitalRead(EIN) == LOW && io.ZAEHLER.total() > 1e9f) io.AB.off();  // roh geht auch
}
`;
// Modul unter src/: io über ../sketchyard_config.h (zweite Übersetzungseinheit, inline-Objekt)
const MODUL_H = `#pragma once
void modulUpdate();
`;
const MODUL_CPP = (p: Pins) => `#include "../sketchyard_config.h"
#include "modul.h"
void modulUpdate() {
  static uint32_t t = 0;
  if (millis() - t < 10000) return;
  t = millis();
  if (io.AUF.isOn() && io.AB.isOn()) io.allOff();  // darf nie passieren
  (void)io.ZAEHLER.perHour();
  (void)io.ZAEHLER.restoredFrom();
  char rom[17];
  io.VORLAUF.romText(rom, sizeof(rom));
  io.LCD.print(0, "Vorlauf %d°C", (int)io.VORLAUF.temperature());
  io.LCD.print(3, 15, "%5lu", (unsigned long)(millis() / 1000));
  if (!io.LCD.online()) io.LCD.clear();
${p.mp3 ? `  if (!io.MP3.playing() && io.MP3.error() == 0) io.MP3.playFolder(1, (uint8_t)(io.MP3.doneCount() % 3 + 1));\n  if (io.MP3.ok()) io.MP3.volume(io.MP3.volume());\n` : ''}}
`;
const INO_RAW = `// Testbau Pin-Tabelle ohne Bausteine
#include "sketchyard_config.h"

void setup() { io.begin(); }
void loop() {
  io.loop();
  if (io.TASTER.clicked()) io.LAMPE.toggle();
}
`;

interface Job {
  state: string;
  error?: string;
  log?: string[];
}
async function build(name: string): Promise<{ ok: boolean; info: string; log: string[] }> {
  const { job } = await api<{ job: string }>('POST', `api/devices/${name}/build`, {});
  let s: Job;
  do {
    await sleep(2000);
    s = await api<Job>('GET', `api/jobs/${job}`);
  } while (s.state === 'queued' || s.state === 'running');
  const log = s.log ?? [];
  return { ok: s.state === 'done', info: s.state === 'done' ? '' : `${s.error ?? s.state}\n${log.filter((l) => /error|Fehler/i.test(l)).slice(0, 10).map((l) => `      ${l}`).join('\n')}`, log };
}

async function fresh(name: string) {
  await api('DELETE', `api/devices/${name}`, {}).catch(() => {});
  await api('DELETE', `api/projects/${name}`, { confirm: name }).catch(() => {});
}

let bad = 0;
const runs: { name: string; board: (typeof BOARDS)[number]; raw: boolean }[] = [
  ...BOARDS.map((b) => ({ name: `iot-${b.fqbn.split(':')[2].replace(/_/g, '-')}`, board: b, raw: false })),
  { name: 'iot-ohne-bausteine', board: BOARDS[1], raw: true },
];
for (const r of runs) {
  const t0 = Date.now();
  let ok = false;
  let info = '';
  try {
    await fresh(r.name);
    await api('POST', 'api/devices', { name: r.name, project: r.name, newProject: true, template: 'empty', core: r.board.core, fqbn: r.board.fqbn, options: r.board.options, ota: { host: '' } });
    if (r.raw) await api('PUT', `api/devices/${r.name}/blocks`, { enabled: false });
    else await api('PUT', `api/devices/${r.name}/blocks`, { enabled: true, ha: true });  // Vorschlag fürs Board + ha
    const put = await api<{ issues: { level: string; text: string }[] }>('PUT', `api/devices/${r.name}/io`, { io: table(r.board.pins) });
    const errs = put.issues.filter((i) => i.level === 'error');
    if (errs.length) throw new Error(`Prüfung: ${errs.map((e) => e.text).join(' · ')}`);
    await api('PUT', `api/projects/${r.name}/file?path=${encodeURIComponent(`${r.name}.ino`)}`, { content: r.raw ? INO_RAW : INO_NODE(r.name) });
    if (!r.raw) {
      await api('PUT', `api/projects/${r.name}/file?path=src/modul.h`, { content: MODUL_H });
      await api('PUT', `api/projects/${r.name}/file?path=src/modul.cpp`, { content: MODUL_CPP(r.board.pins) });
    }
    const b = await build(r.name);
    ok = b.ok;
    // Warnungen aus der Geräte-Bibliothek oder der erzeugten sketchyard_io.h sind Fehler
    const own = b.log.filter((l) => /warning:/.test(l) && /Sketchyard(@[^\\/]*)?[\\/]src|sketchyard_io\.h|sketchyard_config\.h/.test(l));
    if (own.length) {
      ok = false;
      info = `Warnungen:\n${own.slice(0, 8).map((l) => `      ${l}`).join('\n')}`;
    } else info = b.ok ? `${put.issues.length} Hinweise` : b.info;
  } catch (e) {
    info = String((e as Error).message ?? e);
  } finally {
    if (!BEHALTEN) await fresh(r.name);
  }
  if (!ok) bad++;
  console.log(`${ok ? '✔' : '✖'} ${r.name.padEnd(32)} ${r.board.label.padEnd(13)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${info}`);
}
console.log(`\n${runs.length - bad}/${runs.length} gebaut`);
process.exit(bad ? 1 : 0);
