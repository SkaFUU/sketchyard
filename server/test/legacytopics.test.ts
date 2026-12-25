// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.25: â€žAlt-Topics entfernenâ€œ â€“ nur PrÃ¤fixe, deren letzte Ebene zum GerÃ¤t gehÃ¶rt.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { legacyBase } from '../src/mqtt.js';
import type { DeviceDef } from '../src/store.js';

const def = { name: 'bettlicht', sketchyard: { ha: { device_id: 'BettLicht' } } } as unknown as DeviceDef;

test('legacyBase: letzte Ebene = GerÃ¤te-ID oder GerÃ¤tename', () => {
  assert.equal(legacyBase('aha/BettLicht', def), 'aha/BettLicht');
  assert.equal(legacyBase(' ArduinoHA/bettlicht/ ', def), 'ArduinoHA/bettlicht');
  assert.throws(() => legacyBase('zigbee2mqtt/bridge', def), /Geräte-ID oder der Gerätename/);
  assert.throws(() => legacyBase('aha/Pergola', def), /Geräte-ID oder der Gerätename/);
  assert.throws(() => legacyBase('aha/BettLicht', undefined), /Geräte-ID oder der Gerätename/);
  assert.throws(() => legacyBase('homeassistant/BettLicht', def), /gehört Sketchyard/);
  assert.throws(() => legacyBase('BettLicht', def), /mindestens zwei Ebenen/);
  assert.throws(() => legacyBase('aha/+', def), /mindestens zwei Ebenen/);
});