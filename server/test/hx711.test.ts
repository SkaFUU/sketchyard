// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Wägezelle HX711 (A23c-4): Zeile, Prüfung, sketchyard_io.h, Web-Felder
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardPins, checkIo, ioHeader, validateIo, type IoItem } from '../src/io.js';
import { modulesForWeb } from '../src/modules.js';
import type { DeviceDef } from '../src/store.js';

const def = { name: 'test', project: 'p', board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3' } } as DeviceDef;
const hx = (extra: Partial<IoItem> = {}): IoItem => ({ name: 'WAAGE', pin: 4, pin2: 5, type: 'hx711', ...extra });

test('HX711: Felder werden geprüft', () => {
  assert.doesNotThrow(() => validateIo([hx({ gain: '64', samples: 20, cal_weight: 1000, unit: 'kg', precision: 3, interval_ms: 500 } as never)]));
  assert.throws(() => validateIo([hx({ gain: '100' } as never)]), /gain/);
  assert.throws(() => validateIo([hx({ samples: 0 } as never)]), /samples/);
  assert.throws(() => validateIo([hx({ samples: 33 } as never)]), /samples/);
  assert.throws(() => validateIo([hx({ cal_weight: -1 } as never)]), /cal_weight/);
});

test('HX711: SCK fehlt = Fehler, DOUT braucht Eingang, SCK Ausgang', () => {
  const board = boardPins('esp32c3', 'x')!;
  const ctx = { board, wifi: true, ha: true, buses: new Set<string>() } as never;
  const ok = checkIo([hx()], ctx).filter((i) => i.level === 'error');
  assert.deepEqual(ok, []);
  const miss = checkIo([{ name: 'WAAGE', pin: 4, type: 'hx711' }], ctx);
  assert.ok(miss.some((i) => i.code === 'pinmissing' && /SCK/.test(i.text)), JSON.stringify(miss));
});

test('HX711: DOUT ohne internen Pull-up (ESP32 GPIO34–39, ESP8266 GPIO16) → Hinweis auf externen Widerstand', () => {
  const ctxOf = (fam: string) => ({ board: boardPins(fam, 'x')!, wifi: true, ha: true, buses: new Set<string>() }) as never;
  const codes = (fam: string, dout: number, sck: number) => checkIo([hx({ pin: dout, pin2: sck })], ctxOf(fam)).map((i) => `${i.level}:${i.code}`);
  for (const g of [34, 35, 36, 39]) assert.ok(codes('esp32', g, 33).includes('warn:doutpu'), `GPIO${g}`);
  assert.ok(!codes('esp32', 32, 33).includes('warn:doutpu'));
  assert.ok(codes('esp8266', 16, 14).includes('warn:doutpu'));
  assert.ok(!codes('esp8266', 12, 14).includes('warn:doutpu'));
  assert.ok(!codes('esp32c3', 4, 5).includes('warn:doutpu'));
});

test('AVR: Module außer den Grundarten → Hinweis „nur Pin-Konstante“ (keine Geräte-Bibliothek)', () => {
  const uno = boardPins('atmega328p', 'uno')!;
  const ctx = { board: uno, wifi: false, ha: false, buses: new Set<string>() } as never;
  const at = (items: IoItem[]) => checkIo(items, ctx).filter((i) => i.code === 'avrnolib').map((i) => i.row);
  assert.deepEqual(at([hx({ pin: 4, pin2: 5 }), { name: 'K', pin: 2, type: 'input' }, { name: 'R', pin: 7, type: 'relay' }]), [0]);
  assert.deepEqual(at([{ name: 'T', pin: 8, type: 'ds18b20' }]), [0]);
  // GPS kennt AVR nicht: dort nur die Familien-Meldung
  assert.deepEqual(at([{ name: 'GPS', pin: 8, pin2: 9, type: 'gnss' }]), []);
  const esp = boardPins('esp32', 'x')!;
  assert.ok(!checkIo([hx({ pin: 32, pin2: 33 })], { board: esp, wifi: true, ha: true, buses: new Set<string>() } as never).some((i) => i.code === 'avrnolib'));
});

test('HX711: sketchyard_io.h – Konstruktor mit Standardwerten, Name für die Schlüssel, vier HA-Entitäten', () => {
  const items = [hx({ ha: true })];
  validateIo(items);
  const h = ioHeader(def, items, { withLib: true, ha: true, family: 'esp32c3' });
  assert.match(h, /#include <SketchyardHX711.h>/);
  assert.match(h, /SyHx711 WAAGE\{4, 5, 128, 10, 0, "g", 1, 1000, "WAAGE"\};/);
  assert.match(h, /HaSensor waage\{"waage"\};/);
  assert.match(h, /HaButton waage_tare\{"waage_tare"\};/);
  assert.match(h, /HaButton waage_cal\{"waage_cal"\};/);
  assert.match(h, /HaNumber waage_factor\{"waage_factor"\};/);
  for (const a of ['attachWeight(ha.waage)', 'attachTare(ha.waage_tare)', 'attachCal(ha.waage_cal)', 'attachFactor(ha.waage_factor)']) assert.ok(h.includes(`WAAGE.${a}`), a);
  const own = ioHeader(def, [hx({ gain: '32', samples: 4, cal_weight: 500, unit: 'kg', precision: 3, interval_ms: 250 } as never)], { withLib: true, ha: false, family: 'esp32c3' });
  assert.match(own, /SyHx711 WAAGE\{4, 5, 32, 4, 500, "kg", 3, 250, "WAAGE"\};/);
});

test('HX711: Web-Form zeigt Einheit, Nachkommastellen, Abstand und die eigenen Felder', () => {
  const m = modulesForWeb().find((x) => x.id === 'hx711')!;
  assert.deepEqual([...(m.core ?? [])].sort(), ['interval_ms', 'precision', 'unit']);
  assert.deepEqual(Object.keys(m.params ?? {}), ['gain', 'samples', 'cal_weight']);
  assert.equal((m.params as Record<string, { default?: number }>).samples.default, 10);
  assert.ok(m.pins.find((p) => p.key === 'pin2')?.required);
  // eingebaute ohne eigene Felder bleiben ohne core (GPS nutzt seine eigene Form)
  assert.equal(modulesForWeb().find((x) => x.id === 'gnss')!.core, undefined);
});
