// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Testbau der mitgelieferten Sensor-Module (A23 Schritt 3: bmp180, ads1115, mpu6050, hc_sr04) auf jeder
 * Board-Familie, die das Modul erlaubt: je Board ein Gerät „sn-…“ mit allen gewählten Modulen als Zeilen
 * (mit Netz + HA), bauen, Warnungen aus Modul/Bibliothek prüfen, aufräumen. Uno/Mega fehlen: die Pin-Tabelle
 * (Bausteine) gibt es nur für ESP32, ESP8266 und RP2040.
 * Module, die eine Familie nicht erlauben, fehlen in deren Gerät; ein Board ohne passendes Modul wird übersprungen.
 * Geflasht wird nichts.
 *
 *   npx tsx tools/test/sensors-build.ts [--url http://host:port] [--boards esp32,picow,…] [--modules bmp180,…] [--behalten]
 */
const args = process.argv.slice(2);
const arg = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const BASE = (arg('--url') ?? 'http://localhost:6062').replace(/\/$/, '');
const BEHALTEN = args.includes('--behalten');

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!r.ok) throw new Error(j.error ?? j.message ?? `${r.status} ${path}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Board {
  key: string;
  family: string;
  label: string;
  core: string;
  fqbn: string;
  options?: Record<string, string>;
  sda: number;
  scl: number;
  trig: number;
  echo: number;
  net: boolean;
}
const ALL: Board[] = [
  { key: 'esp32', family: 'esp32', label: 'ESP32', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32', sda: 21, scl: 22, trig: 25, echo: 26, net: true },
  { key: 'esp32c3', family: 'esp32c3', label: 'ESP32-C3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', sda: 8, scl: 9, trig: 4, echo: 5, net: true },
  { key: 'esp32s3', family: 'esp32s3', label: 'ESP32-S3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32s3', sda: 8, scl: 9, trig: 4, echo: 5, net: true },
  { key: 'esp8266', family: 'esp8266', label: 'ESP8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', sda: 4, scl: 5, trig: 12, echo: 14, net: true },
  { key: 'picow', family: 'rp2040', label: 'Pico W', core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:rpipicow', sda: 4, scl: 5, trig: 14, echo: 15, net: true },
];

/** Zeilen + Aufrufe im Sketch je Modul (Name der Zeile = Modul-ID groß) */
const MODULES: Record<string, { row: (b: Board) => Record<string, unknown>; use: string }> = {
  bmp180: { row: (b) => ({ pin: b.sda, pin2: b.scl, address: 0x77 }), use: 'if (io.BMP180.ok()) log("%.1f %.1f", io.BMP180.t(), io.BMP180.p());' },
  ads1115: { row: (b) => ({ pin: b.sda, pin2: b.scl, address: 0x48, gain: '2.048' }), use: 'if (io.ADS1115.ok()) log("%.3f %.3f", io.ADS1115.a0(), io.ADS1115.a3());' },
  mpu6050: { row: (b) => ({ pin: b.sda, pin2: b.scl, address: 0x68 }), use: 'if (io.MPU6050.ok()) log("%.2f %.1f %.1f", io.MPU6050.az(), io.MPU6050.gx(), io.MPU6050.t());' },
  hc_sr04: { row: (b) => ({ pin: b.trig, pin2: b.echo }), use: 'if (io.HC_SR04.ok()) log("%.1f", io.HC_SR04.cm());' },
};

const pickB = arg('--boards')?.split(',');
const BOARDS = pickB ? ALL.filter((b) => pickB.includes(b.key)) : ALL;
const pickM = arg('--modules')?.split(',') ?? Object.keys(MODULES);

const INO = (uses: string[], net: boolean) => `// Testbau Sensor-Module (tools/test/sensors-build.ts)
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
${net ? '#define log(...) node.log(SyLevel::Info, __VA_ARGS__)' : 'static void log(const char* f, ...) { Serial.println(f); }'}

void setup() { node.begin(); }

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < 10000) return;
  t = millis();
${uses.map((u) => `  ${u}`).join('\n')}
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

const known = await api<{ id: string; families?: string[] }[]>('GET', 'api/modules');
const mods = pickM.map((id) => {
  const m = known.find((k) => k.id === id);
  if (!m) throw new Error(`Modul ${id} nicht in /api/modules`);
  return m;
});

let bad = 0,
  done = 0;
for (const b of BOARDS) {
  const here = mods.filter((m) => !m.families || m.families.includes(b.family));
  if (!here.length) {
    console.log(`– ${b.label.padEnd(10)} kein Modul für ${b.family}`);
    continue;
  }
  done++;
  const name = `sn-${b.key}`;
  const t0 = Date.now();
  let ok = false;
  let info = '';
  let size = '';
  try {
    await fresh(name);
    await api('POST', 'api/devices', { name, project: name, newProject: true, template: 'empty', core: b.core, fqbn: b.fqbn, options: b.options ?? {}, ota: { host: '' } });
    await api('PUT', `api/devices/${name}/blocks`, b.net ? { enabled: true, ha: true } : { enabled: true });
    const io = here.map((m) => ({ name: m.id.toUpperCase(), type: m.id, ...MODULES[m.id].row(b), ha: b.net }));
    const put = await api<{ issues: { level: string; text: string }[] }>('PUT', `api/devices/${name}/io`, { io });
    const errs = put.issues.filter((i) => i.level === 'error');
    if (errs.length) throw new Error(`Prüfung: ${errs.map((e) => e.text).join(' · ')}`);
    await api('PUT', `api/projects/${name}/file?path=${encodeURIComponent(`${name}.ino`)}`, { content: INO(here.map((m) => MODULES[m.id].use), b.net) });
    const r = await build(name);
    ok = r.ok;
    size = r.log.filter((l) => /Sketch uses|Global variables use|Der Sketch verwendet|Globale Variablen/.test(l)).map((l) => l.replace(/\s+/g, ' ').trim()).join(' | ');
    const own = r.log.filter((l) => /warning:/.test(l) && /Sketchyard(@[^\\/]*)?[\\/]src|bmp180|ads1115|mpu6050|hc_sr04|SyBMP180|SyADS1115|SyMPU6050|SyHcSr04|sketchyard_io\.h|sketchyard_config\.h/i.test(l));
    if (own.length) {
      ok = false;
      info = `Warnungen:\n${own.slice(0, 8).map((l) => `      ${l}`).join('\n')}`;
    } else info = r.ok ? `${here.map((m) => m.id).join('+')}, ${put.issues.length} Hinweise` : r.info;
  } catch (e) {
    info = String((e as Error).message ?? e);
  } finally {
    if (!BEHALTEN) await fresh(name);
  }
  if (!ok) bad++;
  console.log(`${ok ? '✔' : '✖'} ${name.padEnd(12)} ${b.label.padEnd(10)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${info}`);
  if (size) console.log(`      ${size}`);
}
console.log(`\n${done - bad}/${done} gebaut`);
process.exit(bad ? 1 : 0);
