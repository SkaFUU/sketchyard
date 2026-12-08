// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Port-Expander (PCF8574): Kanäle statt GPIO – keine GPIO-Prüfung auf pin, eigene Regeln
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardPins, checkIo, ioHeader, rowPins, validateIo, type IoItem } from '../src/io.js';
import { getProfile } from '../src/profiles.js';
import { applyProfilePins } from '../src/iotable.js';
import { loadModules, modulesForWeb } from '../src/modules.js';
import type { DeviceDef } from '../src/store.js';

const def = { name: 'test', project: 'p', board: { core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2' } } as DeviceDef;
const pcf = (name = 'EXP', sda = 4, scl = 5, extra: Partial<IoItem> = {}): IoItem => ({ name, pin: sda, pin2: scl, type: 'pcf8574', ...extra });

test('Expander: ESP-01-Profil – EXP.0/EXP.4 sind dort gesperrte GPIOs, am Expander kein Fehler', () => {
  const p = getProfile('esp01')!;
  const board = boardPins(p.chip, 'generic', {}, p.layout)!;
  applyProfilePins(board, p);
  const ctx = { board, absent: p.absent };
  // I2C an GPIO0 (SDA) / GPIO2 (SCL) – die einzigen freien Pins neben RX/TX
  const items: IoItem[] = [pcf('EXP', 0, 2), { name: 'LED', pin: 0, type: 'output', exp: 'EXP' }, { name: 'TASTER', pin: 4, type: 'button', exp: 'EXP' }, { name: 'RELAIS', pin: 5, type: 'relay', exp: 'EXP' }];
  validateIo(items);
  const iss = checkIo(items, ctx);
  // nur Hinweise an der Expander-Zeile (GPIO0/2 Strapping, Versorgung 3,3 V) – an den Kanälen nichts
  assert.deepEqual(iss.filter((i) => i.row > 0), []);
  assert.ok(!iss.some((i) => i.level === 'error'), JSON.stringify(iss));
  // zum Vergleich: als GPIO wären 4/5 dort gesperrt
  assert.deepEqual(checkIo([{ name: 'TASTER', pin: 4, type: 'button' }], ctx).map((i) => i.code), ['absent']);
});

test('Expander: Kanal belegt keinen GPIO – keine Doppelbelegung mit echtem GPIO gleicher Nummer, keine Bild-Markierung', () => {
  const board = boardPins('esp8266', 'nodemcuv2')!;
  const items: IoItem[] = [pcf(), { name: 'LED', pin: 4, type: 'output', exp: 'EXP' }, { name: 'B', pin: 14, type: 'input' }, { name: 'C', pin: 14, type: 'input', exp: 'EXP', pull: 'none' }];
  // pin 4 = SDA als GPIO, aber hier Kanal 4; pin 14 als GPIO und Kanal 14 gibt es nicht
  assert.throws(() => validateIo(items), /Kanäle 0–7/);
  items[3].pin = 6;
  validateIo(items);
  assert.deepEqual(rowPins(items[1]), []);
  const codes = checkIo(items, { board }).map((i) => `${i.row}:${i.level}:${i.code}`);
  assert.ok(!codes.some((c) => /^[13]:/.test(c)), codes.join());
  // GPIO16-Weckbrücke (ESP8266) stört ein Kanal 16 nicht – gibt es nicht; Kanal 0 auf GPIO0-Nummer: kein Strapping-Hinweis
  const s = checkIo([pcf(), { name: 'X', pin: 0, type: 'input', exp: 'EXP' }], { board });
  assert.deepEqual(s.filter((i) => i.row === 1), []);
});

test('Expander: Prüfungen – doppelt, Pull-down, falsche Art, unbekannter Expander, aktiv high, 3,3 V', () => {
  const board = boardPins('esp8266', 'nodemcuv2')!;
  const codes = (items: IoItem[]) => checkIo(items, { board }).map((i) => `${i.row}:${i.level}:${i.code}`);
  // gleicher Kanal zweimal
  assert.deepEqual(codes([pcf(), { name: 'A', pin: 3, type: 'input', exp: 'EXP' }, { name: 'B', pin: 3, type: 'output', exp: 'EXP' }]).filter((c) => !c.startsWith('0:')), ['2:error:expdouble']);
  // zwei Expander: gleicher Kanal an verschiedenen Expandern ist ok
  assert.deepEqual(codes([pcf(), pcf('EXP2', 4, 5, { address: 0x21 }), { name: 'A', pin: 3, type: 'input', exp: 'EXP' }, { name: 'B', pin: 3, type: 'input', exp: 'EXP2' }]).filter((c) => !/^[01]:/.test(c)), []);
  // gleiche Adresse am selben Bus: wie bei Sensoren
  assert.ok(codes([pcf(), pcf('EXP2')]).includes('1:error:i2caddr'));
  // Ausgang aktiv high: schwacher High-Pegel
  assert.deepEqual(codes([pcf(), { name: 'L', pin: 0, type: 'output', exp: 'EXP', active: 'high' }]).filter((c) => c.startsWith('1:')), ['1:warn:expweak']);
  assert.deepEqual(codes([pcf(), { name: 'L', pin: 0, type: 'output', exp: 'EXP' }]).filter((c) => c.startsWith('1:')), []);
  // Versorgungshinweis an der Expander-Zeile: ESP ja, AVR (5 V) nein
  assert.ok(codes([pcf()]).includes('0:warn:vcc33'));
  const uno = boardPins('avr328', 'uno');
  if (uno) assert.ok(!checkIo([pcf('EXP', 18, 19)], { board: uno }).some((i) => i.code === 'vcc33'));
  // INT ohne internen Pull-up (ESP8266 GPIO16) → Hinweis; GPIO14 hat einen
  assert.ok(codes([pcf('EXP', 4, 5, { pins: { int: 16 } })]).includes('0:warn:intpu'));
  assert.ok(!codes([pcf('EXP', 4, 5, { pins: { int: 14 } })]).includes('0:warn:intpu'));
  // Struktur
  assert.throws(() => validateIo([pcf(), { name: 'A', pin: 1, type: 'input', exp: 'EXP', pull: 'down' }]), /Pull-down geht am Port-Expander nicht/);
  assert.throws(() => validateIo([pcf(), { name: 'A', pin: 1, type: 'pwm', exp: 'EXP' }]), /„exp“ nur bei input, button, output, relay/);
  assert.throws(() => validateIo([{ name: 'A', pin: 1, type: 'input', exp: 'FEHLT' }]), /Port-Expander-Zeile/);
  assert.throws(() => validateIo([{ name: 'B', pin: 2, type: 'button' }, { name: 'A', pin: 1, type: 'input', exp: 'B' }]), /Port-Expander-Zeile/);
  assert.throws(() => validateIo([pcf(), { name: 'A', pin: 8, type: 'input', exp: 'EXP' }]), /Kanäle 0–7/);
  assert.throws(() => validateIo([pcf(), { name: 'A', pin: 1, type: 'input', exp: '' }]), /exp/);
});

test('Expander: sketchyard_io.h – Expander vor den Kanälen, SyPin(&EXP, n), Kommentar statt Konstante', () => {
  const items: IoItem[] = [{ name: 'LED', pin: 0, type: 'output', exp: 'EXP' }, pcf('EXP', 4, 5, { pins: { int: 14 } }), { name: 'T', pin: 3, type: 'button', exp: 'EXP' }, { name: 'G', pin: 12, type: 'input' }];
  validateIo(items);
  const h = ioHeader(def, items, { withLib: true, ha: false, family: 'esp8266' });
  assert.match(h, /#include <SketchyardPCF8574.h>/);
  assert.match(h, /\/\/ LED\s+EXP\.0 {2}\/\/ /);
  assert.ok(!/constexpr uint8_t LED\b/.test(h));
  assert.match(h, /static constexpr uint8_t G\s+= 12;/);
  const exp = h.indexOf('SyPcf8574 EXP{Wire, 4, 5, 0x20, 14};');
  const led = h.indexOf('SyOutput LED{SyPin(&EXP, 0), false, SyStart::Off};');
  const t = h.indexOf('SyButton T{SyPin(&EXP, 3), SyPull::Up, true, 30, 500, 400};');
  assert.ok(exp > 0 && led > exp && t > led, h);
  // ohne INT
  assert.match(ioHeader(def, [pcf()], { withLib: true, ha: false, family: 'esp8266' }), /SyPcf8574 EXP\{Wire, 4, 5, 0x20, SyPcf8574::NO_PIN\};/);
});

test('Expander: Manifest-Regeln und Web-Export', () => {
  const base = { id: 'x1', text: 'X', title: { en: 'X', de: 'X' }, group: 'hardware', class: 'SyX', check: 'kind', ctor: ['{pin}'] };
  const i2cPins = [
    { key: 'pin', role: 'SDA', need: 'i2c', share: 'i2c' },
    { key: 'pin2', role: 'SCL', need: 'i2c', share: 'i2c' },
  ];
  assert.throws(() => loadModules([{ ...base, pins: [{ key: 'pin', need: 'out' }], expander: { channels: 8 } }]), /expander: needs i2c/);
  assert.throws(() => loadModules([{ ...base, pins: i2cPins, i2c: { addresses: ['0x20'] }, expander: { channels: 0 } }]), /channels/);
  assert.throws(() => loadModules([{ ...base, pins: i2cPins, i2c: { addresses: ['0x20'] }, expander: { channels: 8, x: 1 } }]), /expander:/);
  loadModules([{ ...base, pins: i2cPins, i2c: { addresses: ['0x20'] }, expander: { channels: 16 } }]);
  assert.throws(() => loadModules([{ ...base, check: 'basic', features: ['expander'], pins: [{ key: 'pin', need: 'adc' }] }]), /features expander/);
  assert.throws(() => loadModules([{ ...base, check: 'basic', features: ['expander'], pins: [{ key: 'pin', need: 'out', cap: 'pwm' }] }]), /features expander/);
  const web = modulesForWeb();
  const by = (id: string) => web.find((m) => m.id === id) as Record<string, unknown> | undefined;
  assert.equal(by('pcf8574')?.expander, 8);
  for (const id of ['input', 'button', 'output', 'relay']) assert.equal(by(id)?.onExp, true, id);
  for (const id of ['pwm', 'analog', 'pulse']) assert.equal(by(id)?.onExp, undefined, id);
});
