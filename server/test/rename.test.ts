// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 1.1: Anzeigename (nur App, nie Firmware/HA) und Build-Dateien leeren.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-rename-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const store = await import('../src/store.js');
const { P } = await import('../src/config.js');
const { configHeader } = await import('../src/build.js');
const { blockDefines } = await import('../src/blocks.js');

const yaml = `# meine Pumpe
name: pumpe
project: p
board:
  core: esp32:esp32@3.3.12 # fest
  fqbn: esp32:esp32:esp32c3
sketchyard:
  network: { type: wifi, ssid: Netz, password: geheim123 }
  ota: true
`;
const file = path.join(P.devices, 'pumpe.yaml');
const reset = () => {
  fs.mkdirSync(P.devices, { recursive: true });
  fs.writeFileSync(file, yaml);
};

test('Anzeigename: setzen, ändern, entfernen – Rest der Datei bleibt', async () => {
  reset();
  assert.equal(await store.setFriendlyName('pumpe', '  Pumpe Keller „Süd“ '), 'Pumpe Keller „Süd“');
  let d = (await store.getDevice('pumpe')).def!;
  assert.equal(d.name, 'pumpe');
  assert.equal(d.friendly_name, 'Pumpe Keller „Süd“');
  const t = fs.readFileSync(file, 'utf8');
  assert.ok(t.startsWith('# meine Pumpe\n') && t.includes('# fest'));
  for (const leer of ['', '   ', null, undefined, 'pumpe']) {
    await store.setFriendlyName('pumpe', 'X');
    assert.equal(await store.setFriendlyName('pumpe', leer), undefined);
    d = (await store.getDevice('pumpe')).def!;
    assert.equal(d.friendly_name, undefined);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('friendly_name'));
  }
});

test('Anzeigename: zu lang, Zeilenumbruch, kein Text → Fehler, Datei unverändert', async () => {
  reset();
  for (const v of ['a'.repeat(61), 'a\nb', 'a\u202eb', 'a\u2028b', 5, {}, ['x'], true]) {
    await assert.rejects(store.setFriendlyName('pumpe', v), store.UserError, JSON.stringify(v));
    assert.equal(fs.readFileSync(file, 'utf8'), yaml);
  }
  assert.equal(await store.setFriendlyName('pumpe', '🌊'.repeat(60)), '🌊'.repeat(60));
  await assert.rejects(store.setFriendlyName('gibtsnicht', 'x'));
  await assert.rejects(store.setFriendlyName('../pumpe', 'x'));
});

test('Anzeigename ändert nichts an der Firmware (Topics, HA-Kennung, Hostname)', async () => {
  reset();
  const a = (await store.getDevice('pumpe')).def!;
  await store.setFriendlyName('pumpe', 'Pumpe Keller');
  const b = (await store.getDevice('pumpe')).def!;
  assert.deepEqual(await blockDefines(b), await blockDefines(a));
  assert.equal(configHeader(b, await blockDefines(b)), configHeader(a, await blockDefines(a)));
});

test('Build-Dateien leeren: nur der Zwischenstand, Firmware-Archiv bleibt', async () => {
  reset();
  const b = path.join(P.builds, 'pumpe', 'out', 'x');
  const other = path.join(P.builds, 'pumpe2');
  const fw = path.join(P.firmware, 'pumpe', '1');
  for (const d of [b, other, fw]) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'a.bin'), Buffer.alloc(1000));
  }
  // beschäftigt: vorher, und erst während des Zählens
  await assert.rejects(store.clearBuildFiles('pumpe', () => true), store.UserError);
  let n = 0;
  await assert.rejects(store.clearBuildFiles('pumpe', () => n++ > 0), store.UserError);
  assert.equal(n, 2);
  assert.ok(fs.existsSync(path.join(b, 'a.bin')));
  assert.deepEqual(await store.clearBuildFiles('pumpe', () => false), { bytes: 1000 });
  assert.deepEqual(fs.readdirSync(P.builds), ['pumpe2']); // auch kein Rest des umbenannten Ordners
  assert.ok(fs.existsSync(path.join(fw, 'a.bin')));
  assert.deepEqual(await store.clearBuildFiles('pumpe', () => false), { bytes: 0 });
  // Rest eines abgebrochenen Löschens: beim Start weg, alles andere bleibt
  fs.mkdirSync(path.join(P.builds, '_sy-trash-pumpe-abc', 'x'), { recursive: true });
  await store.cleanBuildTrash();
  assert.deepEqual(fs.readdirSync(P.builds), ['pumpe2']);
  await assert.rejects(store.clearBuildFiles('gibtsnicht', () => false));
  await assert.rejects(store.clearBuildFiles('..', () => false));
  assert.ok(fs.existsSync(file));
});
