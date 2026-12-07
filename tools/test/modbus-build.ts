// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Testbau Modbus TCP (mitgeliefertes Modul modbus_tcp) auf jeder erlaubten Board-Familie – vor jedem Release.
 * Legt je Board ein Gerät „mb-…“ mit Netz + HA und fünf Modbus-Zeilen an (alle Tabellen, 32-Bit, cdab,
 * Hostname), baut, prüft Warnungen aus Modul/Bibliothek und räumt wieder auf. Geflasht wird nichts.
 *
 *   npx tsx tools/test/modbus-build.ts [--url http://host:port] [--behalten]
 */
const args = process.argv.slice(2);
const BASE = (args.includes('--url') ? args[args.indexOf('--url') + 1] : 'http://localhost:6062').replace(/\/$/, '');
const BEHALTEN = args.includes('--behalten');

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!r.ok) throw new Error(j.error ?? j.message ?? `${r.status} ${path}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BOARDS = [
  { label: 'ESP32', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32', options: {} },
  { label: 'ESP32-C3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', options: {} },
  { label: 'ESP8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', options: {} },
  { label: 'WIZnet Pico', core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico', options: {} },
];

const TABLE = [
  { name: 'LEISTUNG', type: 'modbus_tcp', host: '192.168.1.50', table: 'holding', reg: 4, datatype: 'f32', unit: 'W', precision: 1, ha: true, device_class: 'power' },
  { name: 'ENERGIE', type: 'modbus_tcp', host: '192.168.1.50', table: 'holding', reg: 6, datatype: 'f32', word_order: 'cdab', unit: 'kWh', ha: true },
  { name: 'TEMP', type: 'modbus_tcp', host: 'wp.local', port: 1502, unit_id: 3, table: 'input', reg: 0, datatype: 's16', gain: 0.1, unit: '°C', interval_ms: 5000, ha: true },
  { name: 'PUMPE', type: 'modbus_tcp', host: '192.168.1.50', table: 'coil', reg: 0, ha: true },
  { name: 'STOERUNG', type: 'modbus_tcp', host: '192.168.1.50', table: 'discrete', reg: 0, ha: true },
];

const INO = (proj: string) => `// Testbau Modbus TCP (tools/test/modbus-build.ts)
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() { node.begin(); }

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < 10000) return;
  t = millis();
  if (io.LEISTUNG.ok() && !isnan(io.LEISTUNG.value())) node.log(SyLevel::Info, "${proj}: %.1f W", io.LEISTUNG.value());
  if (io.PUMPE.isOn() || io.STOERUNG.isOn()) (void)io.TEMP.value();
  (void)io.ENERGIE.ok();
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
for (const b of BOARDS) {
  const name = `mb-${b.fqbn.split(':')[2].replace(/_/g, '-')}`;
  const t0 = Date.now();
  let ok = false;
  let info = '';
  try {
    await fresh(name);
    await api('POST', 'api/devices', { name, project: name, newProject: true, template: 'empty', core: b.core, fqbn: b.fqbn, options: b.options, ota: { host: '' } });
    await api('PUT', `api/devices/${name}/blocks`, { enabled: true, ha: true }); // Vorschlag fürs Board (Netz) + ha
    const put = await api<{ issues: { level: string; text: string }[] }>('PUT', `api/devices/${name}/io`, { io: TABLE });
    const errs = put.issues.filter((i) => i.level === 'error');
    if (errs.length) throw new Error(`Prüfung: ${errs.map((e) => e.text).join(' · ')}`);
    await api('PUT', `api/projects/${name}/file?path=${encodeURIComponent(`${name}.ino`)}`, { content: INO(name) });
    const r = await build(name);
    ok = r.ok;
    const own = r.log.filter((l) => /warning:/.test(l) && /Sketchyard(@[^\\/]*)?[\\/]src|modbus_tcp|SyModbus|sketchyard_io\.h|sketchyard_config\.h/.test(l));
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
  console.log(`${ok ? '✔' : '✖'} ${name.padEnd(28)} ${b.label.padEnd(12)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${info}`);
}
console.log(`\n${BOARDS.length - bad}/${BOARDS.length} gebaut`);
process.exit(bad ? 1 : 0);
