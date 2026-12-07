// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Testbau Assistent „Neues Modul“ (A23 Schritt 2): legt über die API ein I2C-Modul „wiztest“ an (zwei Werte,
 * einer mit °C), baut es je Board ungefüllt (wie frisch aus dem Assistenten) in einem Gerät „wiz-…“ mit HA,
 * prüft Warnungen aus Modul/Bibliothek und räumt Geräte, Projekte und das Modul wieder auf. Geflasht wird nichts.
 *
 *   npx tsx tools/test/wizard-build.ts [--url http://host:port] [--boards esp32,esp32c3,…] [--behalten]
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

const ALL = [
  { key: 'esp32', label: 'ESP32', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32', sda: 21, scl: 22 },
  { key: 'esp32c3', label: 'ESP32-C3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', sda: 8, scl: 9 },
  { key: 'esp8266', label: 'ESP8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', sda: 4, scl: 5 },
  { key: 'picow', label: 'Pico W', core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:rpipicow', sda: 4, scl: 5 },
];
const pick = arg('--boards')?.split(',');
const BOARDS = pick ? ALL.filter((b) => pick.includes(b.key)) : ALL;

const ID = 'wiztest';
const MODULE = {
  id: ID,
  title: { en: 'Wizard test', de: 'Assistent-Test' },
  addresses: ['0x5c', '0x5d'],
  interval_ms: 5000,
  values: [
    { key: 't', name: { en: 'Temperature', de: 'Temperatur' }, unit: '°C', device_class: 'temperature', decimals: 1 },
    { key: 'lux', name: { en: 'Light', de: 'Licht' }, unit: 'lx', device_class: 'illuminance', decimals: 0 },
  ],
  license: 'MIT',
  author: 'Build Test',
};

const INO = `// Testbau Assistent (tools/test/wizard-build.ts)
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() { node.begin(); }

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < 10000) return;
  t = millis();
  if (io.WIZ.ok()) node.log(SyLevel::Info, "%.1f / %.0f", io.WIZ.t(), io.WIZ.lux());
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
async function dropModule() {
  await api('DELETE', `api/modules/own?folder=${ID}`).catch(() => {});
}

await dropModule();
const made = await api<{ dir: string }>('POST', 'api/modules/own/new', MODULE);
console.log(`Modul angelegt: ${made.dir}`);

let bad = 0;
try {
  for (const b of BOARDS) {
    const name = `wiz-${b.key}`;
    const t0 = Date.now();
    let ok = false;
    let info = '';
    try {
      await fresh(name);
      await api('POST', 'api/devices', { name, project: name, newProject: true, template: 'empty', core: b.core, fqbn: b.fqbn, options: {}, ota: { host: '' } });
      await api('PUT', `api/devices/${name}/blocks`, { enabled: true, ha: true });
      const put = await api<{ issues: { level: string; text: string }[] }>('PUT', `api/devices/${name}/io`, { io: [{ name: 'WIZ', type: ID, pin: b.sda, pin2: b.scl, address: 0x5d, ha: true }] });
      const errs = put.issues.filter((i) => i.level === 'error');
      if (errs.length) throw new Error(`Prüfung: ${errs.map((e) => e.text).join(' · ')}`);
      await api('PUT', `api/projects/${name}/file?path=${encodeURIComponent(`${name}.ino`)}`, { content: INO });
      const r = await build(name);
      ok = r.ok;
      const own = r.log.filter((l) => /warning:/.test(l) && /Sketchyard(@[^\\/]*)?[\\/]src|wiztest|SyWiztest|sketchyard_io\.h|sketchyard_config\.h/.test(l));
      if (own.length) {
        ok = false;
        info = `Warnungen:\n${own.slice(0, 8).map((l) => `      ${l}`).join('\n')}`;
      } else info = r.ok ? `${put.issues.length} Hinweise` : r.info;
    } catch (e) {
      info = String((e as Error).message ?? e);
    } finally {
      if (!BEHALTEN) await fresh(name);
    }
    if (!ok) bad++;
    console.log(`${ok ? '✔' : '✖'} ${name.padEnd(16)} ${b.label.padEnd(10)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${info}`);
  }
} finally {
  if (!BEHALTEN) await dropModule();
}
console.log(`\n${BOARDS.length - bad}/${BOARDS.length} gebaut`);
process.exit(bad ? 1 : 0);
