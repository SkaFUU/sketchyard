// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Analog-Vorlagen (Pin-Tabelle): ACS712 und Spannungsteiler – Rechnung der Weboberfläche.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acs712, acsSuggest, adcSpec, esp32Range, divider, dividerOwn, divK, ohm, parseOhm, verLess, ANALOG_MV_MIN_LIB, E12 } from '../../web/src/lib/analogcalc.js';
import { ANALOG_MV_MIN_LIB as SERVER_MV } from '../src/iotable.js';

const near = (a: number, b: number, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('Analog-Vorlage: Board-Eingang je Familie', () => {
  assert.equal(ANALOG_MV_MIN_LIB, SERVER_MV, 'Web und Server: gleiche Grenze');
  assert.deepEqual(adcSpec('esp32c3', 4095, undefined, true), { rawMax: 3300, vMax: 3.3, use: 2.5, limit: 3.6, mv: true });
  assert.deepEqual(adcSpec('esp32', 4095, undefined, false), { rawMax: 4095, vMax: 3.3, use: 2.45, limit: 3.6, mv: false }, 'alte Bibliothek: roh');
  // Messbereich je Familie (Espressif, 11/12 dB): ESP32 2,45 V, S2/C3 2,5 V, S3 3,1 V, Rest vorsichtig 2,45 V
  assert.deepEqual(['esp32', 'esp32s2', 'esp32s3', 'esp32c3', 'esp32c6'].map(esp32Range), [2.45, 2.5, 3.1, 2.5, 2.45]);
  assert.equal(adcSpec('esp8266', 1023, 3.2, false).use, 3.2);
  assert.equal(adcSpec('esp8266', 1023, 3.2, false).load, 320_000, 'NodeMCU/D1 mini: Teiler 220k+100k');
  assert.equal(adcSpec('esp8266', 1023, 1.0, false).limit, 1.0, 'nacktes Modul: 1 V');
  assert.equal(adcSpec('avr328', 1023, undefined, false).vMax, 5);
  assert.equal(adcSpec('rp2040', 4095, undefined, true).mv, false, 'mV nur ESP32');
});

test('Analog-Vorlage: ACS712 – Formel, Teiler, Warnungen', () => {
  const esp = adcSpec('esp32c3', 4095, undefined, true);
  // 5 A, 185 mV/A, Teiler 1k/2k (k = 2/3): 0 mV → −13,51 A, 3300 mV → 13,24 A
  const a = acs712(5, esp, 1000, 2000);
  assert.deepEqual(a.scale, [0, 3300, -13.5135, 13.2432]);
  near(a.k, 2 / 3, 1e-9);
  near(a.pinZero, 1.667);
  near(a.pinMax, (2.5 + 0.925) * (2 / 3));
  assert.deepEqual(a.checks, []);
  // 20 A: bis 4,5 V am Ausgang → 3,0 V am Pin: am C3 über dem Messbereich 2,5 V → abgeschnitten
  near(acs712(20, esp, 1000, 2000).pinMax, 3.0);
  assert.deepEqual(acs712(20, esp, 1000, 2000).checks.map((c) => c.code), ['clipped']);
  // Vorschlag am C3: 1k/1k → 2,25 V; 5 A (bis 3,425 V) geht mit 1k/2k
  assert.deepEqual(acsSuggest(20, esp), { r1: 1000, r2: 1000 });
  assert.deepEqual(acsSuggest(30, esp), { r1: 1000, r2: 1000 });
  assert.deepEqual(acsSuggest(5, esp), { r1: 1000, r2: 2000 });
  near(acs712(20, esp, 1000, 1000).pinMax, 2.25);
  assert.deepEqual(acs712(20, esp, 1000, 1000).checks, []);
  // ESP32-S3 (3,1 V) und NodeMCU (3,2 V): 1k/2k; ESP32 2,45 V: 1k/1k; nacktes ESP8266 (1 V): 4,7k/1k; AVR: keiner
  assert.deepEqual(acsSuggest(20, adcSpec('esp32s3', 4095, undefined, true)), { r1: 1000, r2: 2000 });
  assert.deepEqual(acsSuggest(20, adcSpec('esp8266', 1023, 3.2, false)), { r1: 1000, r2: 2000 });
  assert.deepEqual(acsSuggest(20, adcSpec('esp32', 4095, undefined, true)), { r1: 1000, r2: 1000 });
  assert.deepEqual(acsSuggest(20, adcSpec('esp8266', 1023, 1.0, false)), { r1: 4700, r2: 1000 });
  assert.equal(acsSuggest(20, adcSpec('avr328', 1023, undefined, false)), null);
  // ohne Teiler am ESP32: 4,5 V am Pin = Fehler
  assert.deepEqual(acs712(20, esp).checks.map((c) => `${c.level}:${c.code}`), ['error:overlimit']);
  // ESP8266 NodeMCU (3,2 V): 1k/2k + Board-Last 320k
  const node = adcSpec('esp8266', 1023, 3.2, false);
  const n = acs712(20, node, 1000, 2000);
  assert.equal(n.scale[1], 1023);
  assert.ok(n.k < 2 / 3 && n.k > 0.664, 'Board-Last senkt k ein wenig');
  assert.deepEqual(n.checks, []);
  // nacktes ESP8266-Modul: 3 V an 1 V-Eingang
  assert.equal(acs712(20, adcSpec('esp8266', 1023, 1.0, false), 1000, 2000).checks[0].code, 'overlimit');
  // eigener Teiler unter 1 kΩ gesamt
  assert.ok(acs712(5, esp, 330, 470).checks.some((c) => c.code === 'lowr'));
});

test('Analog-Vorlage: Spannungsteiler aus E12', () => {
  assert.equal(E12.length, 12);
  const esp = adcSpec('esp32', 4095, undefined, true);
  for (const uIn of [5, 10, 24]) {
    const d = divider(uIn, esp)!;
    assert.ok(d.pinMax <= 2.45 + 1e-9, `${uIn} V: nie über den Messbereich (${d.pinMax})`);
    assert.ok(d.pinMax > 2.05, `${uIn} V: nah am Messbereich (${d.pinMax})`);
    assert.ok(d.total >= 1000 && d.total <= 1_000_000);
    near(d.scale[3], 3.3 / d.k, 1e-3);
    assert.equal(d.scale[1], 3300);
    near(d.mA, (uIn / d.total) * 1000, 1e-9);
    assert.deepEqual(d.checks, []);
  }
  // 2 V an 2,45 V: kein Teiler; 3 V schon (über dem Messbereich)
  assert.equal(divider(2, esp)!.r1, 0);
  assert.ok(divider(3, esp)!.r1 > 0);
  // C3: 10 V nie über 2,5 V (Abnahme M1: vorher 56k/27k = 3,25 V)
  const c3 = divider(10, adcSpec('esp32c3', 4095, undefined, true))!;
  assert.ok(c3.pinMax <= 2.5 + 1e-9 && c3.pinMax > 2.35, String(c3.pinMax));
  assert.equal(c3.scale[1], 3300, 'Skalierung bleibt mV ↔ 3,3 V');
  near(c3.scale[3], 3.3 / c3.k, 1e-3);
  assert.equal(divider(0, esp), null);
  // eigene Widerstände: zu klein, zu groß, zu hoch
  assert.ok(dividerOwn(10, 330, 150, esp)!.checks.some((c) => c.code === 'lowr'));
  assert.ok(dividerOwn(10, 2_200_000, 1_000_000, esp)!.checks.some((c) => c.code === 'highr'));
  assert.equal(dividerOwn(10, 10_000, 10_000, esp)!.checks[0].code, 'overlimit');
  // NodeMCU: Board-Last wird mitgerechnet, 10 V bleiben unter 3,2 V
  const node = divider(10, adcSpec('esp8266', 1023, 3.2, false))!;
  assert.ok(node.pinMax <= 3.2 + 1e-9);
  near(divK(node.r1, node.r2, 320_000) * 10, node.pinMax, 1e-9);
});

test('Analog-Vorlage: Widerstände lesen und schreiben, Versionen', () => {
  assert.equal(parseOhm('2k2'), 2200);
  assert.equal(parseOhm('4.7k'), 4700);
  assert.equal(parseOhm('4,7k'), 4700);
  assert.equal(parseOhm('1M'), 1_000_000);
  assert.equal(parseOhm('330'), 330);
  assert.ok(Number.isNaN(parseOhm('abc')));
  assert.equal(ohm(2200), '2.2k');
  assert.equal(ohm(1_000_000), '1M');
  assert.equal(ohm(470), '470');
  assert.ok(verLess('0.15.9', '0.16.0'));
  assert.ok(!verLess('0.16.0', '0.16.0'));
  assert.ok(!verLess('0.18.0', '0.16.0'));
});
