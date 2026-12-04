// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Echter Test des Browser-Flash-Codes gegen ein Board, über den laufenden Sketchyard-Server
// (Plan, Aufgabe, Dateien) – wie die Oberfläche, nur ohne Auswahldialog.
//   npx tsx tools/test/usbflash-real.ts <gerät> <COMx> [bestätigung] [--bootsel-drive=E:]
import fs from 'node:fs';
import path from 'node:path';
import { NodeSerialPort } from './webserial-node';
import type { Plan } from '../../web/src/lib/usb/types';

const [device, com, confirm] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const base = 'http://localhost:6062';
const j = async <T>(m: string, u: string, b?: unknown): Promise<T> => {
  const r = await fetch(base + u, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error ?? r.statusText);
  return d as T;
};

const t0 = Date.now();
const s = await j<{ job: string; plan: Plan }>('POST', `/api/devices/${device}/webflash`, { confirm });
console.log(`Aufgabe ${s.job}, Plan ${s.plan.kind} (${s.plan.mcu}), Dateien: ${s.plan.files.map((f) => `${f.file}@${f.offset ?? '?'}`).join(', ')}${s.plan.erase.length ? `, leeren: ${s.plan.erase.map((e) => `${e.what}@0x${e.offset.toString(16)}`).join(',')}` : ''}`);
const files: Record<string, Uint8Array> = {};
for (const f of s.plan.files) files[f.file] = new Uint8Array(await (await fetch(`${base}/api/devices/${device}/firmware/${s.plan.firmware.id}/${f.file}`)).arrayBuffer());
let lastPct = -1;
const lines: string[] = [];
const cb = {
  log: (l: string) => {
    console.log('  ' + l);
    lines.push(l);
  },
  status: (l: string) => {
    console.log('  » ' + l);
    lines.push(l);
  },
  progress: (d: number, t: number) => {
    const p = Math.floor((100 * d) / t / 10) * 10;
    if (p !== lastPct) process.stdout.write(`  ${p}%`);
    lastPct = p;
  },
};
const report = (done?: { ok: boolean; error?: string }) => j('POST', `/api/jobs/${s.job}/webflash`, { log: lines.splice(0), done });
try {
  // „BOOTSEL“ als Schnittstelle: Pico ist schon im Laufwerk-Modus (kein COM-Port)
  const port = com === 'BOOTSEL' ? null : await NodeSerialPort.find(com);
  if (s.plan.kind === 'avr') {
    const { flashAvr } = await import('../../web/src/lib/usb/avr');
    await flashAvr(port as unknown as SerialPort, s.plan, files, cb);
  } else if (s.plan.kind === 'uf2') {
    const { touch1200, uf2Family } = await import('../../web/src/lib/usb/pico');
    cb.log(`UF2 ${uf2Family(files[s.plan.files[0].file])}`);
    if (port) await touch1200(port as unknown as SerialPort);
    // Im Browser wählt der Anwender das Laufwerk; hier warten wir auf INFO_UF2.TXT
    const drive = (process.argv.find((a) => a.startsWith('--bootsel-drive=')) ?? '').split('=')[1];
    let target = '';
    for (let i = 0; i < 40 && !target; i++) {
      await new Promise((r) => setTimeout(r, 500));
      for (const d of drive ? [drive] : 'DEFGHIJK'.split('').map((c) => `${c}:`)) if (fs.existsSync(path.join(d + '\\', 'INFO_UF2.TXT'))) target = d;
    }
    if (!target) throw new Error('BOOTSEL-Laufwerk erschien nicht');
    cb.log(`Laufwerk ${target} – schreibe firmware.uf2`);
    fs.writeFileSync(path.join(target + '\\', 'firmware.uf2'), files[s.plan.files[0].file]);
  } else {
    const { flashEsp } = await import('../../web/src/lib/usb/esp');
    await flashEsp(port as unknown as SerialPort, s.plan, files, cb);
  }
  await report({ ok: true });
  console.log(`\nOK nach ${((Date.now() - t0) / 1000).toFixed(1)} s`);
} catch (e) {
  console.log(`\nFEHLER: ${(e as Error).message}`);
  await report({ ok: false, error: (e as Error).message }).catch(() => undefined);
  process.exitCode = 1;
}
process.exit();
