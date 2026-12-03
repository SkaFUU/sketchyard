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
}
const BOARDS: { label: string; core: string; fqbn: string; options: Record<string, string>; pins: Pins }[] = [
  { label: 'Pico 2 W5500', core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico2', options: { flash: '2097152_1048576' }, pins: { button: 14, input: 13, auf: 2, ab: 3, lampe: 4, pwm: 6, analog: 26, pulse: 7 } },
  { label: 'ESP32-C3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', options: {}, pins: { button: 10, input: 3, auf: 6, ab: 7, lampe: 4, pwm: 5, analog: 0, pulse: 1 } },
  { label: 'ESP8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', options: {}, pins: { button: 14, input: 12, auf: 5, ab: 4, lampe: 13, pwm: 16, analog: 17, pulse: 3 } },
];

const table = (p: Pins) => [
  { name: 'TASTER', pin: p.button, type: 'button', ha: true, label: 'Taster' },
  { name: 'EIN', pin: p.input, type: 'input', ha: true, device_class: 'door' },
  { name: 'AUF', pin: p.auf, type: 'relay', interlock: 'AB', pause_ms: 500, max_on_s: 60, ha: true },
  { name: 'AB', pin: p.ab, type: 'relay', max_on_s: 60, ha: true },
  { name: 'LAMPE', pin: p.lampe, type: 'output', active: 'high', start: 'restore', ha: true },
  { name: 'DIMMER', pin: p.pwm, type: 'pwm', active: 'high', freq: 1000, ha: true, ha_as: 'light' },
  { name: 'DRUCK', pin: p.analog, type: 'analog', scale: [0, 4095, 0, 10], unit: 'bar', precision: 2, filter: 0.5, ha: true },
  { name: 'ZAEHLER', pin: p.pulse, type: 'pulse', per_unit: 1000, unit: 'kWh', precision: 3, ha: true, device_class: 'energy' },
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
  if (digitalRead(EIN) == LOW && io.ZAEHLER.total() > 1e9f) io.AB.off();  // roh geht auch
}
`;
// Modul unter src/: io über ../sketchyard_config.h (zweite Übersetzungseinheit, inline-Objekt)
const MODUL_H = `#pragma once
void modulUpdate();
`;
const MODUL_CPP = `#include "../sketchyard_config.h"
#include "modul.h"
void modulUpdate() {
  static uint32_t t = 0;
  if (millis() - t < 10000) return;
  t = millis();
  if (io.AUF.isOn() && io.AB.isOn()) io.allOff();  // darf nie passieren
  (void)io.ZAEHLER.perHour();
}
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
      await api('PUT', `api/projects/${r.name}/file?path=src/modul.cpp`, { content: MODUL_CPP });
    }
    const b = await build(r.name);
    ok = b.ok;
    info = b.ok ? `${put.issues.length} Hinweise` : b.info;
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
