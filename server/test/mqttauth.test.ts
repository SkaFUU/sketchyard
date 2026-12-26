// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.25.1: fehlende MQTT-Anmeldung erkennen (Build-Warnung, Karte) und MQTT-Ergebnis über USB (Improv-Dialog)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SKETCHYARD_DATA ??= fs.mkdtempSync(path.join(os.tmpdir(), 'sy-mqttauth-'));
const { mqttAuthMissing } = await import('../src/blocks.js');
const { ImprovClient } = await import('../../web/src/lib/usb/improv.js');

const dev = (sy: Record<string, unknown> | undefined) => ({ name: 'd', project: 'p', board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32', options: {} }, ota: { host: '' }, ...(sy ? { sketchyard: sy } : {}) }) as never;

test('mqttAuthMissing: nur MQTT-Geräte mit Broker, aber ohne Benutzer oder Passwort-Secret', () => {
  const m = { host: '192.0.2.1', username: 'dev', passwordSecret: 'pw' };
  assert.equal(mqttAuthMissing(dev({ status: true }), m), false);
  assert.equal(mqttAuthMissing(dev({ status: true }), { ...m, username: undefined }), true);
  assert.equal(mqttAuthMissing(dev({ logs: true }), { ...m, passwordSecret: undefined }), true);
  assert.equal(mqttAuthMissing(dev({ ha: true }), { host: '192.0.2.1' }), true);
  assert.equal(mqttAuthMissing(dev({ status: true }), undefined), false, 'ohne Broker meldet der Build schon einen Fehler');
  assert.equal(mqttAuthMissing(dev({ ota: true }), { host: '192.0.2.1' }), false, 'kein MQTT-Baustein');
  assert.equal(mqttAuthMissing(dev(undefined), { host: '192.0.2.1' }), false);
});

test('ImprovClient.mqttLine: Zeilen der Lib → Ergebnis im Dialog „WLAN einrichten“', () => {
  assert.deepEqual(ImprovClient.mqttLine('[W] MQTT 192.0.2.1:1883 refused (rc 5)'), { rc: 5, broker: '192.0.2.1:1883' });
  assert.deepEqual(ImprovClient.mqttLine('x\n[W] MQTT ha.local:1883 not reachable\n'), { unreachable: 'ha.local:1883' });
  assert.deepEqual(ImprovClient.mqttLine('[I] MQTT connected'), { ok: true });
  assert.equal(ImprovClient.mqttLine('[I] WiFi connected'), null);
});
