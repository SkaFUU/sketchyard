// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Mitgeliefertes Modul modbus_tcp (A23 Teil 2): Zeilen ohne Pin, Host-Prüfung, Pflicht-Parameter,
 * Familien, Netz-Pflicht, Header (Konstruktor, HA-Entität je Tabelle).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-modbus-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

await import('./lang-de.js');
const io = await import('../src/io.js');
const mods = await import('../src/modules.js');
const own = await import('../src/ownmodules.js');
await own.scanOwnModules();
type IoItem = import('../src/io.js').IoItem;
type DeviceDef = import('../src/store.js').DeviceDef;

const row = (extra: Record<string, unknown> = {}) => {
  const { params, ...rest } = extra as { params?: Record<string, unknown> };
  return { name: 'ZAEHLER', type: 'modbus_tcp', ...(params ?? { host: '192.168.1.50' }), ...rest } as unknown as IoItem;
};
const codes = (items: IoItem[], ctx: Parameters<typeof io.checkIo>[1]) => io.checkIo(items, ctx).map((i) => `${i.row}:${i.level}:${i.code}`);

test('Host-Prüfung: IPv4 oder Hostname, keine Adressen mit Schema, Port, Zugangsdaten', () => {
  for (const ok of ['192.168.1.50', '10.0.0.1', '0.0.0.0', 'wechselrichter', 'sma-tripower.local', 'a1.b2.example.com']) assert.ok(mods.isHost(ok), ok);
  for (const bad of ['', '192.168.1', '192.168.1.256', '192.168.01.5', '1.2.3.4.5', 'http://x', 'x:502', 'user@x', 'u:p@x', '-a', 'a-', 'a..b', '123', 'a b', 'x/y', 'a'.repeat(64)])
    assert.ok(!mods.isHost(bad), bad);
});

test('validateIo: Pflicht-Host, Format, kein Pin, Abfrage ≥ 100 ms', () => {
  io.validateIo([row()]);
  io.validateIo([row({ params: { host: 'zaehler.local', port: 1502, unit_id: 0, table: 'input', reg: 30001, datatype: 'f32', word_order: 'cdab', gain: 0.1 }, interval_ms: 100 })]);
  assert.throws(() => io.validateIo([row({ params: {} })]), /„host“ fehlt/);
  assert.throws(() => io.validateIo([row({ params: { host: '' } })]), /„host“ fehlt/);
  assert.throws(() => io.validateIo([row({ params: { host: 'http://192.168.1.50' } })]), /IPv4-Adresse/);
  assert.throws(() => io.validateIo([row({ params: { host: 'admin:geheim@192.168.1.50' } })]), /IPv4-Adresse/);
  assert.throws(() => io.validateIo([row({ pin: 4 })]), /hat keine Pins/);
  assert.throws(() => io.validateIo([row({ interval_ms: 99 })]), /interval_ms/);
  assert.throws(() => io.validateIo([row({ params: { host: '1.2.3.4', port: 0 } })]), /port/);
  assert.throws(() => io.validateIo([row({ params: { host: '1.2.3.4', unit_id: 256 } })]), /unit_id/);
  assert.throws(() => io.validateIo([row({ params: { host: '1.2.3.4', table: 'write' } })]), /table/);
  // andere Arten brauchen weiter einen Pin, 10 ms bleibt dort erlaubt
  assert.throws(() => io.validateIo([{ name: 'R', type: 'relay' }]), /pin/);
});

test('checkIo: Familien, Netz-Pflicht, keine Pin-Prüfung', () => {
  const esp32 = io.boardPins('esp32', 'esp32')!;
  const pico = io.boardPins('rp2040', 'wiznet_5500_evb_pico')!;
  const pico2 = io.boardPins('rp2350', 'wiznet_5500_evb_pico2')!;
  const node = io.boardPins('esp8266', 'nodemcuv2')!;
  assert.deepEqual(codes([row()], { board: esp32, wifi: true }), []);
  assert.deepEqual(codes([row()], { board: node, wifi: true }), []);
  assert.deepEqual(codes([row()], { board: pico, ethernetCs: 17 }), []);
  assert.deepEqual(codes([row()], { board: esp32 }), ['0:error:nonet']);
  assert.deepEqual(codes([row()], { board: pico2, ethernetCs: 17 }), ['0:error:family']);
  assert.match(io.checkIo([row()], { board: esp32 })[0].text, /braucht eine Netzwerkverbindung/);
  // M1: Bausteine ohne network (ESP-Vermutung wifi gilt nur für ADC2) und LoRa-Gerät → Fehler in der Pin-Tabelle
  assert.deepEqual(codes([row()], { board: esp32, wifi: true, net: false }), ['0:error:nonet']);
  assert.deepEqual(codes([row()], { board: esp32, wifi: true, net: true }), []);
  assert.deepEqual(codes([row()], { board: esp32, wifi: false, net: false, lora: true }), ['0:error:nonet']);
  assert.match(io.checkIo([row()], { board: esp32, net: false, lora: true })[0].text, /ein LoRa-Gerät hat kein Netzwerk/);
  // zwei Zeilen am selben Gerät, ohne Pins → keine Doppelbelegung
  assert.deepEqual(codes([row(), row({ name: 'LEISTUNG', params: { host: '192.168.1.50', reg: 2 } })], { board: esp32, wifi: true }), []);
});

test('ioHeader: Konstruktor mit Text, Zuordnungen, HA-Sensor bzw. Binär-Sensor je Tabelle', () => {
  const items = [
    row({ params: { host: '192.168.1.50', reg: 40083, datatype: 's32', word_order: 'cdab', gain: 0.1 }, unit: 'W', precision: 1, ha: true }),
    row({ name: 'STOERUNG', params: { host: 'sps.local', table: 'coil', reg: 7 }, interval_ms: 500, ha: true }),
  ];
  io.validateIo(items);
  const h = io.ioHeader({ name: 'dev' } as DeviceDef, items, { withLib: true, ha: true, family: 'esp32' });
  assert.match(h, /#include <SketchyardModbusTcp\.h>/);
  assert.match(h, /SyModbusTcp ZAEHLER\{"192\.168\.1\.50", 502, 1, SyModbusTable::Holding, 40083, SyModbusType::S32, true, 0\.1f?, 1000\};/);
  assert.match(h, /SyModbusTcp STOERUNG\{"sps\.local", 502, 1, SyModbusTable::Coil, 7, SyModbusType::U16, false, 1f?, 500\};/);
  assert.match(h, /HaSensor zaehler\{"zaehler"\};/);
  assert.match(h, /HaBinarySensor stoerung\{"stoerung"\};/);
  assert.match(h, /zaehler\.setUnit\("W"\)/);
  assert.doesNotMatch(h, /stoerung\.setUnit/);
  assert.doesNotMatch(h, /constexpr[^\n]*ZAEHLER/, 'keine Pin-Konstante für Zeilen ohne Pin');
  assert.match(h, /\/\/ ZAEHLER\s+\(no pin\)/);
});

test('modulesForWeb: Familien, Kernfelder, mitgeliefert', () => {
  const w = mods.modulesForWeb().find((m) => m.id === 'modbus_tcp')!;
  assert.equal(w.own, 'bundled');
  assert.equal(w.check, 'net');
  assert.deepEqual(w.families, ['esp32', 'esp32c3', 'esp32s3', 'esp8266', 'rp2040']);
  assert.ok(w.core?.includes('interval_ms'));
});

test('Modbus TCP: Fallback-Kopie SyModbusPdu.h = sy/modbus_pdu.h der Geräte-Bibliothek (byte-gleich)', () => {
  const root = path.join(import.meta.dirname, '..', '..', 'device-lib');
  const a = fs.readFileSync(path.join(root, 'Sketchyard', 'src', 'sy', 'modbus_pdu.h'));
  const b = fs.readFileSync(path.join(root, 'modules', 'modbus_tcp', 'src', 'SyModbusPdu.h'));
  assert.ok(a.equals(b), 'device-lib/modules/modbus_tcp/src/SyModbusPdu.h nach Änderungen an sy/modbus_pdu.h neu kopieren');
});
