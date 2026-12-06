// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Modul-Manifeste (A22): die echten Manifeste laden fehlerfrei, kaputte Manifeste werfen mit Modul und Feld,
 * HA-Schlüssel bleiben unter der Grenze der Geräte-Bibliothek (42 Zeichen).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-modules-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const mods = await import('../src/modules.js');
const io = await import('../src/io.js');
const de = (await import('../src/i18n/de.js')).default as Record<string, string>;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const byId = (id: string) => clone(mods.MODULES.find((m) => m.id === id)!) as unknown as Record<string, any>;
const bad = (list: unknown[], re: RegExp) => assert.throws(() => mods.loadModules(list), (e: Error) => /^module manifest /.test(e.message) && re.test(e.message));

test('echte Manifeste: Reihenfolge = IO_TYPES, erneut ladbar', () => {
  assert.deepEqual(
    mods.MODULES.map((m) => m.id),
    [...io.IO_TYPES],
  );
  assert.equal(mods.loadModules(clone(mods.MODULES) as unknown[]).length, mods.MODULES.length);
});

test('HA-Schlüssel: Name 32 + Endung 8 <= 42', () => {
  for (const m of mods.MODULES) for (const e of m.ha?.entities ?? []) assert.ok(e.suffix.length <= mods.MAX_SUFFIX, `${m.id} ${e.suffix}`);
  assert.ok(32 + mods.MAX_SUFFIX <= 42);
});

test('Entitäts-Namen als Text haben eine deutsche Übersetzung', () => {
  for (const m of mods.MODULES)
    for (const e of m.ha?.entities ?? []) if (typeof e.name === 'string') assert.ok(de[e.name], `${m.id}: ${e.name} fehlt in i18n/de.ts`);
});

test('Bibliotheks-Header aus den Manifesten = bisherige Liste', async () => {
  const { LIB_HEADER } = await import('../src/iotable.js');
  assert.deepEqual(LIB_HEADER, {
    OneWire: 'OneWire.h',
    DallasTemperature: 'DallasTemperature.h',
    'DHT sensor library': 'DHT.h',
    'Adafruit Unified Sensor': 'Adafruit_Sensor.h',
    'Adafruit BME280 Library': 'Adafruit_BME280.h',
    'Adafruit BMP280 Library': 'Adafruit_BMP280.h',
    'Adafruit SHT31 Library': 'Adafruit_SHT31.h',
    'Adafruit BusIO': 'Adafruit_I2CDevice.h',
  });
});

test('modulesForWeb:Adressen als Zahlen, keine C++-Interna', () => {
  const w = mods.modulesForWeb();
  const bme = w.find((m) => m.id === 'bme280')!;
  assert.deepEqual(bme.addresses, [0x76, 0x77]);
  assert.equal('ctor' in bme, false);
});

test('kaputte Manifeste werfen mit Modul und Feld', () => {
  const base = () => mods.MODULES.map((m) => clone(m)) as unknown as Record<string, any>[];
  const one = (id: string, f: (m: Record<string, any>) => void) => {
    const m = byId(id);
    f(m);
    return [m];
  };
  bad([{ ...byId('input'), id: 'Input' }], /id:/);
  bad([...base(), byId('relay')], /module manifest relay: id twice/);
  bad(one('bme280', (m) => (m.ha.entities[0].suffix = '_temperat')), /suffix max\. 8/);
  bad(one('bme280', (m) => (m.ha.entities[1].suffix = m.ha.entities[0].suffix)), /twice/);
  bad(one('input', (m) => m.ctor.push('{@nope}')), /helper/);
  bad(one('input', (m) => delete m.maps), /maps\.pull missing/);
  bad(one('input', (m) => (m.pins[0].key = 'pin2')), /first entry is pin/);
  bad(one('input', (m) => m.pins.push({ key: 'pin2', need: 'in' })), /check basic/);
  bad(one('bme280', (m) => delete m.i2c), /i2c\.addresses/);
  bad(one('bme280', (m) => (m.i2c.addresses = ['0x76', '0x80'])), /0x08-0x77/);
  bad(one('input', (m) => (m.params = { pin: { type: 'int' } })), /core field/);
  bad(one('input', (m) => (m.params = { gain: { type: 'float' } })), /params\.gain: type/);
  bad(one('output', (m) => m.ctor.push('{@addr}')), /needs i2c/);
  bad(one('input', (m) => m.ctor.push('{@power}')), /needs refs power/);
  bad(one('st7735', (m) => m.ctor.push('{pins.foo}')), /pin not in pins/);
  bad(one('pwm', (m) => m.ctor.push('x;y')), /only C\+\+ names/);
  bad(one('input', (m) => (m.group = 'misc')), /group:/);
  bad(one('input', (m) => (m.ha = { entity: 'HaBinary', entities: [] })), /entity or entities/);
  bad(one('input', (m) => (m.calls = [{ code: '.isOn()', text: { en: 'on?', de: 'an?' }, action: 'yes' }])), /calls:/);
  bad(one('input', (m) => (m.calls = [{ code: 'isOn()', text: { en: 'on?', de: 'an?' } }])), /calls:/);
  // Gleiche Bibliothek, anderer Header in einem zweiten Modul
  const ds = byId('ds18b20');
  const other = { ...byId('dht22'), id: 'dht22b', libs: ds.libs.map((l: any) => ({ ...l, header: 'Other.h' })) };
  bad([ds, other], /header differs/);
});
