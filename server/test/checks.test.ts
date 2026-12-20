// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preFlashChecks, runningBytes, usbFlashFailed } from '../src/flash.js';
import { run } from '../src/util.js';
import { configHeader, profileYaml, fqbnFull } from '../src/build.js';
import type { DeviceDef } from '../src/store.js';
import type { FirmwareMeta } from '../src/build.js';

const pico = (flash: string): DeviceDef => ({
  name: 'pico',
  project: 'p',
  board: { core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico2', options: { flash } },
});
const fw = (d: DeviceDef): FirmwareMeta => ({ id: 'x', device: d.name, project: 'p', core: d.board.core, fqbn: fqbnFull(d), builtAt: '', files: ['firmware.bin'], sha256: '', md5: '' });

test('Pico mit Dateisystem: flashbar', () => {
  const d = pico('2097152_1048576');
  assert.deepEqual(preFlashChecks(d, fw(d)), []);
});

test('Pico ohne Dateisystem (no FS): gesperrt mit Erklärung', () => {
  const d = pico('2097152_0');
  const p = preFlashChecks(d, fw(d));
  assert.equal(p.length, 1);
  assert.match(p[0], /kein Dateisystem/);
});

test('Firmware mit anderen Optionen gebaut: gesperrt', () => {
  const built = pico('2097152_1048576');
  const now = pico('2097152_65536');
  assert.match(preFlashChecks(now, fw(built))[0], /anderen Board-Optionen/);
});

test('ESP ohne flash-Option: keine Pico-Prüfung', () => {
  const d: DeviceDef = { name: 'e', project: 'p', board: { core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:d1_mini' } };
  assert.deepEqual(preFlashChecks(d, fw(d)), []);
});

test('ESP8266 1M64: OTA-Platz reicht für 368 KB, nicht für 480 KB', () => {
  const d: DeviceDef = { name: 'e', project: 'p', board: { core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:generic', options: { eesz: '1M64', FlashMode: 'dout' } } };
  const space = 0xeb000;
  assert.deepEqual(preFlashChecks(d, { ...fw(d), binBytes: 368 * 1024, otaSpace: space }), []);
  const p = preFlashChecks(d, { ...fw(d), binBytes: 480 * 1024, otaSpace: space });
  assert.equal(p.length, 1);
  assert.match(p[0], /zu groß.*940 KB/);
  // ohne otaSpace (alte Firmware) keine Prüfung
  assert.deepEqual(preFlashChecks(d, { ...fw(d), binBytes: 900 * 1024 }), []);
  // laufende Firmware bekannt: kleine laufende (300 KB) + neue 600 KB passen, große laufende (600 KB) + neue 368 KB nicht
  assert.deepEqual(preFlashChecks(d, { ...fw(d), binBytes: 600 * 1024, otaSpace: space }, 300 * 1024), []);
  assert.equal(preFlashChecks(d, { ...fw(d), binBytes: 368 * 1024, otaSpace: space }, 600 * 1024).length, 1);
});

test('runningBytes: Größe der laufenden Firmware aus der Liste', () => {
  const list = [{ ...fw({ name: 'e', project: 'p', board: { core: 'x', fqbn: 'a:b:c' } }), id: 'f1', binBytes: 1234 }];
  assert.equal(runningBytes(list, 'f1'), 1234);
  assert.equal(runningBytes(list, 'f2'), undefined);
  assert.equal(runningBytes(list, undefined), undefined);
});

test('sketchyard_config.h: Strings, Zahlen, bool, Escape', () => {
  const h = configHeader(pico('2097152_1048576'), { FW_VERSION: '2.0.6', PORT: 2040, DEBUG: true, TXT: 'a"b\\c' });
  assert.match(h, /#define FW_VERSION "2\.0\.6"/);
  assert.match(h, /#define PORT 2040/);
  assert.match(h, /#define DEBUG 1/);
  assert.match(h, /#define TXT "a\\"b\\\\c"/);
  assert.throws(() => configHeader(pico('x'), { 'bad-name': 1 }), /gültiger C-Name/);
});

test('Profil: fester Core, eigener Index, Bibliotheken', () => {
  const y = profileYaml(pico('2097152_1048576'), [{ line: 'PubSubClient (2.8.0)' }, { line: 'dir: C:/x/lib@1.0' }]);
  assert.match(y, /fqbn: rp2040:rp2040:wiznet_5500_evb_pico2:flash=2097152_1048576/);
  assert.match(y, /platform: rp2040:rp2040 \(5\.6\.1\)/);
  assert.match(y, /platform_index_url: http:\/\/127\.0\.0\.1:\d+\/pkgindex\/rp2040_rp2040_5\.6\.1\.json/);
  assert.match(y, /- PubSubClient \(2\.8\.0\)/);
  assert.match(y, /- dir: C:\/x\/lib@1\.0/);
});

test('USB-Flash: esp8266 upload.py meldet Fehler mit Exit 0', () => {
  assert.equal(usbFlashFailed('Connecting....\n\nA fatal esptool.py error occurred: Failed to connect to ESP8266: Timed out waiting for packet header'), true);
  assert.equal(usbFlashFailed('Wrote 365728 bytes\nHash of data verified.\nLeaving...'), false);
});

test('run: letzte Zeile ohne Zeilenumbruch kommt an', async () => {
  const lines: string[] = [];
  await run(process.execPath, ['-e', "process.stdout.write('a\\nb'); process.stderr.write('\\nfatal')"], { onLine: (l) => lines.push(l) });
  assert.deepEqual(lines.sort(), ['a', 'b', 'fatal']);
});