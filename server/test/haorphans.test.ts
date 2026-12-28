// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.23: verwaiste HA-Einträge – Liste prüfen, Waisen finden (reine Funktionen).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEnts, entsDevIds, findOrphans, HA_COMPS, isGatewayDiag, parseEnts, searchIds } from '../src/haorphans.js';
import { devHaPrefix } from '../src/mqtt.js';

test('parseEnts: nur vollständige, wohlgeformte Listen', () => {
  assert.deepEqual(parseEnts('{"n":2,"e":["switch/sketchyard_t/relay","sensor/sketchyard_t/temp"]}'), ['switch/sketchyard_t/relay', 'sensor/sketchyard_t/temp']);
  assert.equal(parseEnts('{"n":3,"e":["switch/a/b","sensor/a/c"]}'), null, 'Anzahl passt nicht → nichts löschen');
  assert.equal(parseEnts('{"n":0,"e":[]}'), null);
  assert.equal(parseEnts('{"e":["switch/a/b"]}'), null);
  assert.equal(parseEnts('{"n":1,"e":["switch/a"]}'), null);
  assert.equal(parseEnts('{"n":1,"e":["switch/a/+"]}'), null, 'keine Wildcards');
  assert.equal(parseEnts('{"n":1,"e":["switch/../b"]}'), null);
  assert.equal(parseEnts('{"n":1,"e":[1]}'), null);
  assert.equal(parseEnts('kaputt'), null);
  assert.equal(parseEnts('null'), null);
});

test('entsDevIds: eindeutig', () => {
  assert.deepEqual(entsDevIds(['switch/a/x', 'sensor/a/y', 'sensor/b/z']), ['a', 'b']);
});

test('findOrphans: nur unter den devIds der Liste, ohne eigene und gelistete', () => {
  const ents = ['switch/sketchyard_t/relay', 'sensor/sketchyard_t/temp'];
  const retained = [
    'homeassistant/switch/sketchyard_t/relay/config', // gelistet
    'homeassistant/sensor/sketchyard_t/temp/config', // gelistet
    'homeassistant/binary_sensor/sketchyard_t/online/config', // eigener App-Eintrag
    'homeassistant/switch/sketchyard_t/old_pin/config', // verwaist
    'homeassistant/sensor/sketchyard_t/hum/config', // verwaist
    'homeassistant/sensor/anderes_geraet/hum/config', // fremde devId
    'homeassistant/sensor/sketchyard_t/x/y/config', // falsche Form
    'other/sensor/sketchyard_t/hum/config', // anderes Präfix
  ];
  const own = ['homeassistant/binary_sensor/sketchyard_t/online/config'];
  assert.deepEqual(findOrphans('homeassistant', ents, retained, own), ['homeassistant/sensor/sketchyard_t/hum/config', 'homeassistant/switch/sketchyard_t/old_pin/config']);
});

test('checkEnts: fremde devId und unbekannte Komponente werden verworfen', () => {
  const r = checkEnts(['switch/sketchyard_t/relay', 'sensor/zigbee2mqtt_0x00124b0012345678/temperature', 'vacuum2/sketchyard_t/x', 'sensor/sketchyard_t/temp'], new Set(['sketchyard_t']));
  assert.deepEqual(r.ok, ['switch/sketchyard_t/relay', 'sensor/sketchyard_t/temp']);
  assert.deepEqual(r.bad, ['sensor/zigbee2mqtt_0x00124b0012345678/temperature', 'vacuum2/sketchyard_t/x']);
  assert.ok(HA_COMPS.has('device_automation') && !HA_COMPS.has('vacuum2'));
});

test('checkEnts: Gateway darf die devIds seiner LoRa-Knoten melden, sonst nichts', () => {
  const allowed = new Set(['sketchyard_gw', 'sketchyard_knoten1']);
  const r = checkEnts(['sensor/sketchyard_gw/rssi', 'sensor/sketchyard_knoten1/temp', 'sensor/sketchyard_knoten9/temp'], allowed);
  assert.deepEqual(r.ok, ['sensor/sketchyard_gw/rssi', 'sensor/sketchyard_knoten1/temp']);
  assert.deepEqual(r.bad, ['sensor/sketchyard_knoten9/temp']);
});

test('findOrphans: retained configs fremder Komponenten bleiben unberührt', () => {
  const retained = ['homeassistant/vacuum/sketchyard_t/x/config', 'homeassistant/switch/sketchyard_t/old/config'];
  assert.deepEqual(findOrphans('homeassistant', ['switch/sketchyard_t/relay'], retained, []), ['homeassistant/switch/sketchyard_t/old/config']);
});

test('findOrphans: nichts gehalten → nichts verwaist', () => {
  assert.deepEqual(findOrphans('homeassistant', ['switch/a/b'], [], []), []);
});

test('devHaPrefix: eigener HA-Präfix des Geräts, sonst homeassistant', () => {
  assert.equal(devHaPrefix({ sketchyard: { ha: { prefix: 'ha2' } } } as any), 'ha2');
  assert.equal(devHaPrefix({ sketchyard: { ha: true } } as any), 'homeassistant');
  assert.equal(devHaPrefix({} as any), 'homeassistant');
  assert.equal(devHaPrefix({ sketchyard: { ha: { prefix: 'ha/#' } } } as any), 'homeassistant');
  assert.equal(devHaPrefix({ sketchyard: { ha: { prefix: '+' } } } as any), 'homeassistant');
});

test('searchIds: fremde devId nur, wenn die Liste dieses Geräts bekannt ist', () => {
  const ents = ['sensor/sketchyard_gw/rssi', 'sensor/sketchyard_knoten/temp'];
  assert.deepEqual(searchIds(ents, 'sketchyard_gw', new Set()), ['sketchyard_gw']);
  assert.deepEqual(searchIds(ents, 'sketchyard_gw', new Set(['sketchyard_knoten'])), ['sketchyard_gw', 'sketchyard_knoten']);
});

test('isGatewayDiag: nur lgw_* an einem LoRa-Knoten', () => {
  const nodes = new Set(['sketchyard_knoten']);
  assert.equal(isGatewayDiag('homeassistant/sensor/sketchyard_knoten/lgw_rssi/config', nodes), true);
  assert.equal(isGatewayDiag('mein/ha/sensor/sketchyard_knoten/lgw_seen/config', nodes), true, 'Präfix mit mehreren Ebenen');
  assert.equal(isGatewayDiag('homeassistant/sensor/sketchyard_knoten/temp/config', nodes), false);
  assert.equal(isGatewayDiag('homeassistant/switch/sketchyard_knoten/lgw_x/config', nodes), false);
  assert.equal(isGatewayDiag('homeassistant/sensor/sketchyard_t/lgw_rssi/config', nodes), false, 'kein LoRa-Knoten');
});
