// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Testbau aller Beispiele der Geräte-Bibliothek auf jedem passenden Board – vor jedem Release.
 * Läuft gegen eine laufende Sketchyard-Instanz (Standard http://localhost:6062): legt je Beispiel und
 * Board ein Gerät „bsp-…“ samt Projekt aus dem Beispiel an (wie die Galerie), baut, räumt wieder auf.
 * Geflasht wird nichts.
 *
 *   npx tsx tools/test/examples-build.ts [--url http://host:port] [--voll] [--nur RelayHA,ButtonHA] [--behalten] [--bytes]
 *
 * --voll: zusätzlich ESP32 (klassisch) und ESP8266 D1 mini; Standard ist ein Board je Familie.
 * Ergebnis: Tabelle + Exit-Code 1, wenn etwas nicht baut.
 */
const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const BASE = (opt('--url') ?? 'http://localhost:6062').replace(/\/$/, '');
const VOLL = args.includes('--voll');
const NUR = opt('--nur')?.split(',');
const BEHALTEN = args.includes('--behalten');
/** genaue Größen in Byte statt Prozent (Vergleich vorher/nachher) */
const BYTES = args.includes('--bytes');

interface Board {
  family: string;
  label: string;
  core: string;
  fqbn: string;
  options: Record<string, string>;
}
const BOARDS: Board[] = [
  { family: 'esp32', label: 'ESP32-C3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', options: {} },
  { family: 'esp8266', label: 'ESP8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', options: {} },
  { family: 'rp2040', label: 'Pico 2 W5500', core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico2', options: { flash: '2097152_1048576' } },
  { family: 'avr', label: 'Mega 2560', core: 'arduino:avr@1.8.6', fqbn: 'arduino:avr:mega', options: { cpu: 'atmega2560' } },
  ...(VOLL
    ? [
        { family: 'esp32', label: 'ESP32', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32', options: {} },
        { family: 'esp8266', label: 'D1 mini', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:d1_mini', options: {} },
        { family: 'esp32', label: 'D1 Mini ESP32', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:d1_mini32', options: {} },
      ]
    : []),
];

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}/${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!r.ok) throw new Error(j.error ?? j.message ?? `${r.status} ${path}`);
  return j;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Example {
  id: string;
  title: string;
  boards: string[];
}
interface Job {
  state: string;
  error?: string;
  log?: string[];
  result?: { firmware?: { flashBytes?: number; flashMax?: number; ramBytes?: number } };
}

const examples = (await api<Example[]>('GET', 'api/examples')).filter((e) => !NUR || NUR.includes(e.id));
if (!examples.length) {
  console.error('Keine Beispiele gefunden');
  process.exit(1);
}
console.log(`${examples.length} Beispiele × passende Boards gegen ${BASE}\n`);

const rows: { ex: string; board: string; ok: boolean; info: string }[] = [];
for (const ex of examples) {
  for (const b of BOARDS.filter((b) => ex.boards.includes(b.family))) {
    const name = `bsp-${ex.id.toLowerCase()}-${b.fqbn.split(':')[2].replace(/_/g, '-')}`.slice(0, 60);
    const t0 = Date.now();
    let ok = false;
    let info = '';
    try {
      // Reste eines abgebrochenen Laufs entfernen
      await api('DELETE', `api/devices/${name}`, {}).catch(() => {});
      await api('DELETE', `api/projects/${name}`, { confirm: name }).catch(() => {});
      await api('POST', 'api/devices', { name, project: name, newProject: true, example: ex.id, core: b.core, fqbn: b.fqbn, options: b.options, ota: { host: '' } });
      const { job } = await api<{ job: string }>('POST', `api/devices/${name}/build`, {});
      let s: Job;
      do {
        await sleep(2000);
        s = await api<Job>('GET', `api/jobs/${job}`);
      } while (s.state === 'queued' || s.state === 'running');
      ok = s.state === 'done';
      const f = s.result?.firmware;
      info = ok
        ? BYTES
          ? `Flash ${f?.flashBytes ?? '-'} B, RAM ${f?.ramBytes ?? '-'} B`
          : `${f?.flashBytes ? `Flash ${Math.round((f.flashBytes / (f.flashMax || f.flashBytes)) * 100)} %` : ''}${f?.ramBytes ? `, RAM ${Math.round(f.ramBytes / 1024)} KB` : ''}`
        : `${s.error ?? s.state}\n${(s.log ?? []).filter((l) => /error|Fehler/i.test(l)).slice(0, 8).map((l) => `      ${l}`).join('\n')}`;
    } catch (e) {
      info = String((e as Error).message ?? e);
    } finally {
      if (!BEHALTEN) {
        await api('DELETE', `api/devices/${name}`, {}).catch(() => {});
        await api('DELETE', `api/projects/${name}`, { confirm: name }).catch(() => {});
      }
    }
    const sec = Math.round((Date.now() - t0) / 1000);
    rows.push({ ex: ex.id, board: b.label, ok, info });
    console.log(`${ok ? '✔' : '✖'} ${ex.id.padEnd(14)} ${b.label.padEnd(13)} ${String(sec).padStart(4)} s  ${info}`);
  }
}

const bad = rows.filter((r) => !r.ok);
console.log(`\n${rows.length - bad.length}/${rows.length} gebaut${bad.length ? ` – NICHT gebaut: ${bad.map((r) => `${r.ex} (${r.board})`).join(', ')}` : ''}`);
process.exit(bad.length ? 1 : 0);
