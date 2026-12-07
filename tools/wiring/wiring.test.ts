// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Prüfregeln des Schaltplan-Werkzeugs:  npx tsx --test tools/wiring/wiring.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setBackgroundLang } from '../../server/src/i18n.js';
import { loadCatalog, render, resolve, type Round } from './wiring.js';

setBackgroundLang('de');
const here = path.dirname(fileURLToPath(import.meta.url));
const cat = loadCatalog();
const C3 = { board: 'esp32c3', variant: 'nologo_esp32c3_super_mini' };
const run = (r: Partial<Round>) => resolve({ id: 't', title: 't', ...C3, parts: [], wires: [], ...r } as Round, cat);
const lv = (res: ReturnType<typeof run>, level: string, re: RegExp) => res.issues.some((i) => i.level === level && re.test(i.text));
const errors = (res: ReturnType<typeof run>) => res.issues.filter((i) => i.level === 'error').map((i) => i.text);

test('alle Runden: keine Fehler, HTML wird erzeugt', () => {
  for (const f of fs.readdirSync(path.join(here, 'rounds')).filter((x) => x.endsWith('.json'))) {
    const round = JSON.parse(fs.readFileSync(path.join(here, 'rounds', f), 'utf8')) as Round;
    const res = resolve(round, cat);
    assert.deepEqual(errors(res), [], f);
    const html = render(res);
    assert.match(html, /<svg/);
    assert.equal((html.match(/class="badge"/g) ?? []).length, round.wires.length, `${f}: eine Nummer je Draht`);
  }
});

test('R1: BMP180 und offener BME → Achtung 0x77', () => {
  const round = JSON.parse(fs.readFileSync(path.join(here, 'rounds', 'r1-c3-i2c.json'), 'utf8')) as Round;
  assert.ok(lv(resolve(round, cat), 'warn', /0x77/));
});

const i2c = (id: string) => [`${id}.SDA-8`, `${id}.SCL-9`];
test('BME mit SDO → 3V3 neben BMP180 → Adresskollision (Fehler)', () => {
  const res = run({
    parts: [
      { id: 'baro', type: 'bmp180' },
      { id: 'bme', type: 'bmx280' },
    ],
    wires: ['baro.VIN-3V3', 'baro.GND-GND', ...i2c('baro'), 'bme.VCC-3V3', 'bme.GND-GND', ...i2c('bme'), 'bme.CSB-3V3', 'bme.SDO-3V3'],
  });
  assert.ok(lv(res, 'error', /0x77/), errors(res).join('\n'));
});

test('BME mit SDO → GND neben BMP180 → keine Kollision', () => {
  const res = run({
    parts: [
      { id: 'baro', type: 'bmp180' },
      { id: 'bme', type: 'bmx280' },
    ],
    wires: ['baro.VIN-3V3', 'baro.GND-GND', ...i2c('baro'), 'bme.VCC-3V3', 'bme.GND-GND', ...i2c('bme'), 'bme.CSB-3V3', 'bme.SDO-GND'],
  });
  assert.deepEqual(errors(res), []);
  assert.ok(!res.issues.some((i) => /0x77/.test(i.text) && i.level !== 'info'));
});

test('HC-SR04 Echo direkt an GPIO → Teiler-Warnung', () => {
  const res = run({ parts: [{ id: 'abst', type: 'hc_sr04' }], wires: ['abst.VCC-5V', 'abst.Gnd-GND', 'abst.Trig-3', 'abst.Echo-4'] });
  assert.ok(lv(res, 'warn', /teiler/i), JSON.stringify(res.issues));
});

test('BMP280 an 5V → Fehler', () => {
  const res = run({ parts: [{ id: 'bme', type: 'bmx280' }], wires: ['bme.VCC-5V', 'bme.GND-GND', ...i2c('bme')] });
  assert.ok(errors(res).some((t) => /5/.test(t)), JSON.stringify(res.issues));
});

test('GPIO doppelt belegt → Fehler', () => {
  const res = run({
    parts: [
      { id: 'a', type: 'hc_sr04' },
      { id: 'b', type: 'dht22' },
    ],
    wires: ['a.VCC-5V', 'a.Gnd-GND', 'a.Trig-3', 'b.+-3V3', 'b.--GND', 'b.OUT-3'],
  });
  assert.ok(errors(res).length > 0, JSON.stringify(res.issues));
});

test('unbekannter Pin → Fehler', () => {
  const res = run({ parts: [{ id: 'b', type: 'dht22' }], wires: ['b.+-3V3', 'b.--GND', 'b.OUT-99'] });
  assert.ok(errors(res).some((t) => /99/.test(t)), JSON.stringify(res.issues));
});

test('ADS1115 als 0x49 geplant, ADDR aber an GND → Fehler', () => {
  const res = run({ parts: [{ id: 'adc', type: 'ads1115', addr: '0x49' }], wires: ['adc.VDD-3V3', 'adc.GND-GND', ...i2c('adc'), 'adc.ADDR-GND'] });
  assert.ok(errors(res).some((t) => /0x48|0x49/.test(t)), JSON.stringify(res.issues));
});
