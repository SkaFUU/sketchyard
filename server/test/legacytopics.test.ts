// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.25: „Alt-Topics entfernen“ – nur Präfixe, deren letzte Ebene zum Gerät gehört.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { legacyBase } from '../src/mqtt.js';
import type { DeviceDef } from '../src/store.js';

const def = { name: 'lampe', sketchyard: { ha: { device_id: 'Lampe' } } } as unknown as DeviceDef;

test('legacyBase: letzte Ebene = Geräte-ID oder Gerätename', () => {
  assert.equal(legacyBase('aha/Lampe', def), 'aha/Lampe');
  assert.equal(legacyBase(' ArduinoHA/lampe/ ', def), 'ArduinoHA/bettlicht');
  assert.throws(() => legacyBase('zigbee2mqtt/bridge', def), /Geräte-ID oder der Gerätename/);
  assert.throws(() => legacyBase('aha/Heizung', def), /Geräte-ID oder der Gerätename/);
  assert.throws(() => legacyBase('aha/Lampe', undefined), /Geräte-ID oder der Gerätename/);
  assert.throws(() => legacyBase('homeassistant/Lampe', def), /gehört Sketchyard/);
  assert.throws(() => legacyBase('Lampe', def), /mindestens zwei Ebenen/);
  assert.throws(() => legacyBase('aha/+', def), /mindestens zwei Ebenen/);
});