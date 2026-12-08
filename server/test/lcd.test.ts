// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Text-LCD (A23c-7): Zeile, Prüfung, sketchyard_io.h, Entitäten je Größe (`if` im Manifest), Lader-Prüfung
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardPins, checkIo, ioHeader, validateIo, rowEntities, type IoItem } from '../src/io.js';
import { MODULES, loadModules, entityActive } from '../src/modules.js';
import type { DeviceDef } from '../src/store.js';

const def = { name: 'test', project: 'p', board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32' } } as DeviceDef;
const lcd = (extra: Record<string, unknown> = {}): IoItem => ({ name: 'LCD', pin: 21, pin2: 22, type: 'lcd', ...extra }) as IoItem;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

test('LCD: Felder werden geprüft', () => {
  assert.doesNotThrow(() => validateIo([lcd({ size: '20x4', pinmap: 'alt', backlight: 'low', charset: 'a02', address: 0x3f })]));
  assert.throws(() => validateIo([lcd({ size: '40x2' })]), /size/);
  assert.throws(() => validateIo([lcd({ pinmap: 'mjkdz' })]), /pinmap/);
  assert.throws(() => validateIo([lcd({ charset: 'a01' })]), /charset/);
});

test('LCD: sketchyard_io.h – Standardwerte, 16x2 = zwei Zeilen-Texte + Beleuchtung', () => {
  const items = [lcd({ ha: true })];
  validateIo(items);
  const h = ioHeader(def, items, { withLib: true, ha: true, family: 'esp32' });
  assert.match(h, /#include <SketchyardLCD.h>/);
  assert.match(h, /SyLcd LCD\{Wire, 21, 22, 0x27, SyLcd::S16x2, SyLcd::STANDARD, false, SyLcd::A00\};/);
  assert.match(h, /HaText lcd_l1\{"lcd_l1"\};/);
  assert.match(h, /HaText lcd_l2\{"lcd_l2"\};/);
  assert.match(h, /HaSwitch lcd_bl\{"lcd_bl"\};/);
  assert.doesNotMatch(h, /lcd_l3|lcd_l4/);
  for (const a of ['attachL1(ha.lcd_l1)', 'attachL2(ha.lcd_l2)', 'attachBacklight(ha.lcd_bl)']) assert.ok(h.includes(`LCD.${a}`), a);
});

test('LCD: 20x4 = vier Zeilen-Texte, eigene Werte im Konstruktor', () => {
  const items = [lcd({ ha: true, size: '20x4', pinmap: 'alt', backlight: 'low', charset: 'a02', address: 0x3f })];
  validateIo(items);
  const h = ioHeader(def, items, { withLib: true, ha: true, family: 'esp32' });
  assert.match(h, /SyLcd LCD\{Wire, 21, 22, 0x3f, SyLcd::S20x4, SyLcd::ALT, true, SyLcd::A02\};/i);
  for (const k of ['lcd_l1', 'lcd_l2', 'lcd_l3', 'lcd_l4', 'lcd_bl']) assert.ok(h.includes(`ha.${k})`), k);
  assert.deepEqual(rowEntities(items[0]).map((e) => e.key), ['lcd_l1', 'lcd_l2', 'lcd_l3', 'lcd_l4', 'lcd_bl']);
});

test('LCD: Pegelwandler-Hinweis an ESP, nicht an AVR', () => {
  const ctx = (fam: string, fqbn: string) => ({ board: boardPins(fam, fqbn)!, wifi: true, ha: true, buses: new Set<string>() }) as never;
  const esp = checkIo([lcd()], ctx('esp32', 'esp32:esp32:esp32'));
  assert.ok(esp.some((i) => i.code === 'lcdlevel' && i.level === 'warn'), JSON.stringify(esp));
  assert.deepEqual(esp.filter((i) => i.level === 'error'), []);
  const uno = checkIo([lcd({ pin: 18, pin2: 19 })], ctx('avr', 'arduino:avr:uno'));
  assert.ok(!uno.some((i) => i.code === 'lcdlevel'), JSON.stringify(uno));
});

test('Manifest-if: Standard aus ctor, nur eigene enum-Felder, nur bekannte Werte', () => {
  const m = MODULES.find((x) => x.id === 'lcd')!;
  const l3 = m.ha!.entities!.find((e) => e.suffix === '_l3')!;
  assert.equal(entityActive(m, l3, {}), false);  // Standard {size=16x2|map}
  assert.equal(entityActive(m, l3, { size: '20x4' }), true);
  assert.equal(entityActive(m, m.ha!.entities![0], {}), true);  // ohne if immer
  const bad = (f: (x: Record<string, any>) => void, re: RegExp) => {
    const x = clone(m) as unknown as Record<string, any>;
    f(x);
    assert.throws(() => loadModules([x]), (e: Error) => /^module manifest lcd: /.test(e.message) && re.test(e.message));
  };
  bad((x) => (x.ha.entities[2].if = { size: '40x2' }), /if size: one of 16x2, 20x4/);
  bad((x) => (x.ha.entities[2].if = { name: 'LCD' }), /if name: only own enum fields/);
  bad((x) => (x.ha.entities[2].if = {}), /if = \{field: value\}/);
  bad((x) => (x.ha.entities[2].if = 'size == 20x4'), /if = \{field: value\}/);
});
