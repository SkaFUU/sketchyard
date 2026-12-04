// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-webflash-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const w = (rel: string, content: string | Buffer) => {
  const f = path.join(data, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
};
/** Partitionstabelle wie arduino-esp32 „default“: nvs, otadata, app0 (ota_0), app1, spiffs */
function partitions() {
  const e = (type: number, sub: number, off: number, size: number, label: string) => {
    const b = Buffer.alloc(32);
    b.writeUInt16LE(0x50aa, 0);
    b[2] = type;
    b[3] = sub;
    b.writeUInt32LE(off, 4);
    b.writeUInt32LE(size, 8);
    b.write(label, 12, 'latin1');
    return b;
  };
  return Buffer.concat([e(1, 2, 0x9000, 0x5000, 'nvs'), e(1, 0, 0xe000, 0x2000, 'otadata'), e(0, 0x10, 0x10000, 0x140000, 'app0'), e(0, 0x11, 0x150000, 0x140000, 'app1'), e(1, 0x82, 0x290000, 0x160000, 'spiffs'), Buffer.alloc(32, 0xff)]);
}
const fw = (dev: string, id: string, fqbn: string, files: Record<string, Buffer | string>) => {
  for (const [f, c] of Object.entries(files)) w(`firmware/${dev}/${id}/${f}`, c);
  w(`firmware/${dev}/${id}/meta.json`, JSON.stringify({ id, device: dev, project: 'p', version: '2.0.0', core: 'x@1', fqbn, builtAt: '2026-12-02T10:00:00Z', files: Object.keys(files), sha256: '', md5: '' }));
};
const dev = (name: string, fqbn: string, core: string, extra = '', opts = '{}') =>
  w(`devices/${name}.yaml`, `name: ${name}\nproject: p\n${extra}board:\n  core: ${core}\n  fqbn: ${fqbn}\n  options: ${opts}\nota:\n  host: ""\n`);

dev('c3', 'esp32:esp32:esp32c3', 'esp32:esp32@3.3.12');
fw('c3', '20261202-100000', 'esp32:esp32:esp32c3', { 'firmware.bin': Buffer.alloc(1000), 'firmware.bootloader.bin': Buffer.alloc(100), 'firmware.partitions.bin': partitions() });
dev('esp8266', 'esp8266:esp8266:nodemcuv2', 'esp8266:esp8266@3.1.2');
fw('esp8266', '20261202-100000', 'esp8266:esp8266:nodemcuv2', { 'firmware.bin': Buffer.alloc(500) });
dev('pico', 'rp2040:rp2040:wiznet_5500_evb_pico2', 'rp2040:rp2040@5.6.1', '', '{ flash: 2097152_0 }');
fw('pico', '20261202-100000', 'rp2040:rp2040:wiznet_5500_evb_pico2:flash=2097152_0', { 'firmware.uf2': Buffer.alloc(512), 'firmware.bin': Buffer.alloc(256) });
dev('nano', 'arduino:avr:nano', 'arduino:avr@1.8.7', 'protected: true\n');
fw('nano', '20261202-100000', 'arduino:avr:nano', { 'firmware.hex': ':0400000001020304F2\n:00000001FF\n' });

const wf = await import('../src/webflash.js');
const { jobs } = await import('../src/jobs.js');
const store = await import('../src/store.js');

test('Partitionstabelle lesen', () => {
  const p = wf.parsePartitions(partitions());
  assert.equal(p.length, 5);
  assert.deepEqual(p.find((x) => x.label === 'otadata'), { type: 1, subtype: 0, offset: 0xe000, size: 0x2000, label: 'otadata' });
});

test('ESP32: Bootloader, Partitionen 0x8000, App an ota_0, otadata leeren (NVS bleibt)', async () => {
  const p = await wf.planWebFlash('c3');
  assert.equal(p.kind, 'esp32');
  assert.deepEqual(
    p.files.map((f) => [f.role, f.offset]),
    [
      ['bootloader', undefined],
      ['partitions', 0x8000],
      ['app', 0x10000],
    ],
  );
  assert.deepEqual(p.erase, [{ offset: 0xe000, size: 0x2000, what: 'otadata' }]);
  assert.ok(!p.erase.some((e) => e.offset === 0x9000), 'NVS nicht anfassen');
});

test('ESP8266: firmware.bin an 0; Pico: .uf2 mit Hinweis ohne Dateisystem', async () => {
  const e = await wf.planWebFlash('esp8266');
  assert.deepEqual(e.files.map((f) => [f.file, f.offset]), [['firmware.bin', 0]]);
  const p = await wf.planWebFlash('pico');
  assert.equal(p.kind, 'uf2');
  assert.equal(p.files[0].file, 'firmware.uf2');
  assert.ok(p.warnings.some((x) => /kein Dateisystem|OTA/.test(x)));
});

test('AVR: .bin wird aus alter .hex erzeugt, STK500v1 als Vorgabe', async () => {
  const p = await wf.planWebFlash('nano');
  assert.equal(p.kind, 'avr');
  assert.equal(p.protocol, 'stk500v1');
  assert.deepEqual([...fs.readFileSync(path.join(data, 'firmware', 'nano', '20261202-100000', 'firmware.bin'))], [1, 2, 3, 4]);
});

test('Geschützt: ohne Namen kein Start; mit Namen → Aufgabe, Ergebnis landet unter „geflasht“', async () => {
  await assert.rejects(wf.startWebFlash('nano', undefined, { source: 'ui' }), /geschützt/);
  await assert.rejects(wf.startWebFlash('nano', undefined, { source: 'mqtt', confirm: 'nano' }), /geschützt/);
  const s = await wf.startWebFlash('nano', undefined, { source: 'ui', confirm: 'nano' });
  await wf.reportWebFlash(s.job, { log: ['Signatur 1e950f'], progress: { done: 50, total: 100 } });
  await wf.reportWebFlash(s.job, { done: { ok: true } });
  const j = await jobs.wait(jobs.get(s.job)!);
  assert.equal(j.state, 'done');
  assert.ok(j.log.some((l) => /Signatur/.test(l)));
  assert.equal(store.installedOf((await store.getState()).nano)?.id, '20261202-100000');
  await assert.rejects(wf.reportWebFlash(s.job, { done: { ok: true } }), /nicht \(mehr\) aktiv/);
});

test('Hängender Browser-Flash (Seite verlassen): neuer Versuch beendet ihn, nichts reiht sich ein', async () => {
  const a = await wf.startWebFlash('esp8266', undefined, { source: 'ui' });
  const b = await wf.startWebFlash('esp8266', undefined, { source: 'ui' });
  const ja = await jobs.wait(jobs.get(a.job)!);
  assert.equal(ja.state, 'failed');
  assert.match(ja.error ?? '', /neuer Versuch/);
  assert.equal(jobs.get(b.job)!.state, 'running');
  await wf.reportWebFlash(b.job, { done: { ok: true } });
  assert.equal((await jobs.wait(jobs.get(b.job)!)).state, 'done');
  assert.equal(jobs.activeFor('esp8266', 'flash').length, 0);
});

test('Anderer Flash-Vorgang läuft (z. B. OTA): sofort abgelehnt, keine wartende Aufgabe', async () => {
  let release!: () => void;
  const ota = jobs.start('flash', 'Flash esp8266', { device: 'esp8266', lock: ['flash:esp8266'] }, () => new Promise<void>((r) => (release = r)));
  await new Promise((r) => setImmediate(r));
  await assert.rejects(wf.startWebFlash('esp8266', undefined, { source: 'ui' }), /anderer Flash-Vorgang/);
  assert.equal(jobs.activeFor('esp8266', 'flash').length, 1);
  release();
  await jobs.wait(ota);
});

test('Fehlgeschlagen im Browser: Aufgabe scheitert mit Meldung, „läuft“ bleibt', async () => {
  const before = store.installedOf((await store.getState()).esp8266);
  const s = await wf.startWebFlash('esp8266', undefined, { source: 'ui' });
  await wf.reportWebFlash(s.job, { done: { ok: false, error: 'Verbindung zum Board verloren' } });
  const j = await jobs.wait(jobs.get(s.job)!);
  assert.equal(j.state, 'failed');
  assert.match(j.error ?? '', /verloren/);
  assert.deepEqual(store.installedOf((await store.getState()).esp8266), before);
});
