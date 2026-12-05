// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// M7 Alle aktualisieren: feste Sperre – welche Geräte nie in der Liste stehen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bulkBlocked } from '../src/bulk.js';
import type { DeviceDef } from '../src/store.js';

const dev = (over: Partial<DeviceDef> = {}): DeviceDef => ({
  name: 'x',
  project: 'p',
  board: { core: 'esp32:esp32@3.3.0', fqbn: 'esp32:esp32:esp32' },
  ota: { host: 'x.local' },
  ...over,
});

test('Alle aktualisieren: normale ESP32/ESP8266/Pico mit OTA-Adresse dürfen', () => {
  assert.equal(bulkBlocked(dev()), undefined);
  assert.equal(bulkBlocked(dev({ board: { core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2' } })), undefined);
  assert.equal(bulkBlocked(dev({ board: { core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:rpipicow' } })), undefined);
});

test('Alle aktualisieren: feste Sperre', () => {
  assert.equal(bulkBlocked(dev({ protected: true })), 'protected');
  // Mega & Co. (HTTP-OTA, z. B. ein Mega mit Ethernet-Shield) – nie im Sammel-Update
  assert.equal(bulkBlocked(dev({ board: { core: 'arduino:avr@1.8.6', fqbn: 'arduino:avr:mega' } })), 'http-ota');
  assert.equal(bulkBlocked(dev({ board: { core: 'arduino:avr@1.8.6', fqbn: 'arduino:avr:nano' } })), 'usb');
  assert.equal(bulkBlocked(dev({ ota: { method: 'none', host: 'x.local' } })), 'usb');
  assert.equal(bulkBlocked(dev({ ota: undefined })), 'no-host');
  assert.equal(bulkBlocked(dev({ sketchyard: { lora: {} } as DeviceDef['sketchyard'] })), 'lora');
  assert.equal(bulkBlocked(dev({ sketchyard: { lora_gateway: { devices: [] } } as DeviceDef['sketchyard'] })), 'lora');
  // geschützt schlägt alles andere
  assert.equal(bulkBlocked(dev({ protected: true, sketchyard: { lora_gateway: { devices: [] } } as DeviceDef['sketchyard'] })), 'protected');
});
