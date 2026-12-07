// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Mitgelieferte Sensor-Module (A23 Schritt 3): bmp180, ads1115 – laden, Familien, Pin-Tabelle
 * (I2C-Adressen, ein Chip je Adresse), Header (Konstruktor, Zuordnungen, HA-Entitäten je Wert).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-sensors-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

await import('./lang-de.js');
const io = await import('../src/io.js');
const mods = await import('../src/modules.js');
const own = await import('../src/ownmodules.js');
const scan = await own.scanOwnModules();
type IoItem = import('../src/io.js').IoItem;
type DeviceDef = import('../src/store.js').DeviceDef;

const FAMILIES = ['esp32', 'esp32c3', 'esp32s3', 'esp8266', 'rp2040'];
const row = (r: Record<string, unknown>) => r as unknown as IoItem;
// nur Fehler: GPIO8/9 am C3 sind Strapping-Pins (Hinweis „strap“, wie bei jedem I2C-Gerät dort)
const codes = (items: IoItem[], ctx: Parameters<typeof io.checkIo>[1]) =>
  io
    .checkIo(items, ctx)
    .filter((i) => i.level === 'error')
    .map((i) => `${i.row}:${i.level}:${i.code}`);
const c3 = () => io.boardPins('esp32c3', 'esp32c3')!;

test('mitgeliefert, geladen, Familien ohne Uno/Mega', () => {
  for (const id of ['bmp180', 'ads1115', 'mpu6050', 'hc_sr04']) {
    const s = scan.find((m) => m.source === 'bundled' && m.folder === `bundled/${id}`);
    assert.equal(s?.status, 'ok', `${id}: ${s?.reason ?? 'fehlt'}`);
    const w = mods.modulesForWeb().find((m) => m.id === id)!;
    assert.equal(w.own, 'bundled');
    assert.deepEqual(w.families, FAMILIES, id);
  }
});

test('bmp180: Adresse fest 0x77, zwei Zeilen → Doppelbelegung der Adresse', () => {
  const b = row({ name: 'BARO', type: 'bmp180', pin: 8, pin2: 9, address: 0x77 });
  io.validateIo([b]);
  assert.deepEqual(codes([b], { board: c3(), wifi: true }), []);
  assert.throws(() => io.validateIo([row({ name: 'BARO', type: 'bmp180', pin: 8, pin2: 9, address: 0x76 })]), /address/);
  const two = codes([b, row({ name: 'BARO2', type: 'bmp180', pin: 8, pin2: 9, address: 0x77 })], { board: c3(), wifi: true });
  assert.ok(two.some((c) => /error/.test(c)), two.join(' '));
});

test('ads1115: 0x48–0x4b, ein Chip je Adresse (zwei Zeilen an 0x48 → Fehler, 0x48 + 0x49 → ok)', () => {
  const a = (name: string, address: number, extra: Record<string, unknown> = {}) => row({ name, type: 'ads1115', pin: 8, pin2: 9, address, ...extra });
  io.validateIo([a('ADC', 0x48), a('ADC2', 0x4b, { gain: '6.144' })]);
  assert.throws(() => io.validateIo([a('ADC', 0x50)]), /address/);
  assert.throws(() => io.validateIo([a('ADC', 0x48, { gain: '5' })]), /gain/);
  assert.deepEqual(codes([a('ADC', 0x48), a('ADC2', 0x49)], { board: c3(), wifi: true }), []);
  const same = io.checkIo([a('ADC', 0x48), a('ADC2', 0x48)], { board: c3(), wifi: true });
  assert.ok(same.some((i) => i.level === 'error' && /0x48/.test(i.text)), JSON.stringify(same));
});

test('mpu6050: 0x68/0x69, zweiter Chip an 0x69; 7 Entitäten nur mit HA der Zeile', () => {
  const m = (name: string, address: number, ha = true) => row({ name, type: 'mpu6050', pin: 8, pin2: 9, address, ha });
  assert.throws(() => io.validateIo([m('IMU', 0x6a)]), /address/);
  assert.deepEqual(codes([m('IMU', 0x68), m('IMU2', 0x69)], { board: c3(), wifi: true }), []);
  assert.ok(codes([m('IMU', 0x68), m('IMU2', 0x68)], { board: c3(), wifi: true }).length > 0);
  const on = io.ioHeader({ name: 'dev' } as DeviceDef, [m('IMU', 0x68)], { withLib: true, ha: true, family: 'esp32c3' });
  assert.match(on, /SyMPU6050 IMU\{Wire, 8, 9, 0x68, 1000\};/);
  for (const k of ['ax', 'ay', 'az', 'gx', 'gy', 'gz', 't']) assert.match(on, new RegExp(`HaSensor imu_${k}\\{"imu_${k}"\\}`), k);
  assert.match(on, /IMU\.attachGz\(ha\.imu_gz\);/);
  // HA der Zeile aus: keine Entität, Werte im Sketch bleiben
  const off = io.ioHeader({ name: 'dev' } as DeviceDef, [m('IMU', 0x68, false)], { withLib: true, ha: true, family: 'esp32c3' });
  assert.match(off, /SyMPU6050 IMU\{/);
  assert.doesNotMatch(off, /imu_ax|attachAx/);
});

test('hc_sr04: ECHO braucht Interrupt (ESP8266 GPIO16 → Fehler mit Liste), TRIG Ausgang, eine Entität', () => {
  const node = io.boardPins('esp8266', 'nodemcuv2')!;
  const h = (trig: number, echo: number) => row({ name: 'ABST', type: 'hc_sr04', pin: trig, pin2: echo, ha: true });
  io.validateIo([h(12, 14)]);
  assert.deepEqual(codes([h(12, 14)], { board: node, wifi: true }), []);
  assert.deepEqual(codes([h(12, 16)], { board: node, wifi: true }), ['0:error:noirq']);
  const t = io.checkIo([h(12, 16)], { board: node, wifi: true }).find((i) => i.code === 'noirq')!.text;
  assert.match(t, /ECHO/);
  assert.match(t, /kann keinen Interrupt – dieser Pin braucht einen/);
  const list = t.split('braucht einen (')[1] ?? '';
  assert.match(list, /D5 \(GPIO14\)/);
  assert.doesNotMatch(list, /GPIO16/, 'Liste ohne GPIO16');
  // TRIG an GPIO16 ist erlaubt (nur Ausgang)
  assert.deepEqual(codes([h(16, 14)], { board: node, wifi: true }), []);
  // ESP32: alle Ein-Pins können Interrupt; Pico W ebenso
  assert.deepEqual(codes([h(25, 26)], { board: io.boardPins('esp32', 'esp32')!, wifi: true }), []);
  // Header: Konstruktor ohne Bus, eine Entität ohne Endung
  const hd = io.ioHeader({ name: 'dev' } as DeviceDef, [h(12, 14)], { withLib: true, ha: true, family: 'esp8266' });
  assert.match(hd, /#include <SketchyardHcSr04\.h>/);
  assert.match(hd, /SyHcSr04 ABST\{12, 14, 200\};/);
  assert.match(hd, /HaSensor abst\{"abst"\};/);
  assert.match(hd, /ABST\.attach\(ha\.abst\);/);
});

test('Header: Konstruktor (Bus, Pins, Adresse, Bereich), Zuordnung je Wert, HA-Entitäten', () => {
  const items = [
    row({ name: 'BARO', type: 'bmp180', pin: 8, pin2: 9, address: 0x77, ha: true }),
    row({ name: 'ADC', type: 'ads1115', pin: 8, pin2: 9, address: 0x49, gain: '2.048', ha: true }),
    row({ name: 'ADC2', type: 'ads1115', pin: 8, pin2: 9, address: 0x48, ha: true }),
  ];
  io.validateIo(items);
  const h = io.ioHeader({ name: 'dev' } as DeviceDef, items, { withLib: true, ha: true, family: 'esp32c3' });
  assert.match(h, /#include <SketchyardBMP180\.h>/);
  assert.match(h, /#include <SketchyardADS1115\.h>/);
  assert.match(h, /SyBMP180 BARO\{Wire, 8, 9, 0x77, 10000\};/);
  assert.match(h, /SyADS1115 ADC\{Wire, 8, 9, 0x49, SyAdsGain::FS2048, 1000\};/);
  assert.match(h, /SyADS1115 ADC2\{Wire, 8, 9, 0x48, SyAdsGain::FS4096, 1000\};/);
  for (const k of ['baro_t', 'baro_p', 'adc_a0', 'adc_a1', 'adc_a2', 'adc_a3']) assert.match(h, new RegExp(`HaSensor ${k}\\{"${k}"\\}`), k);
  assert.match(h, /BARO\.attachT\(ha\.baro_t\);/);
  assert.match(h, /ADC\.attachA3\(ha\.adc_a3\);/);
  assert.match(h, /ADC2\.attachA0\(ha\.adc2_a0\);/);
});
