// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 1.0: MQTT je Gerät (sketchyard.mqtt) und eindeutige Secret-Namen je Gerät (a-b / a_b)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-mqttdev-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));
fs.writeFileSync(path.join(data, 'secrets.yaml'), 'wifi_ssid: "Netz"\nmqtt_device_password: "StdGeheim1"\npumpe_mqtt_password: "EigenGeheim1"\nmq_user: "geheimuser"\n');

const store = await import('../src/store.js');
const blocks = await import('../src/blocks.js');
const { deviceSecretKeys } = await import('../src/devsecret.js');

const wifi = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid') };
const dev = (sy: store.Blocks, name = 'pumpe') => ({ name, project: 'p', board: { core: 'esp32:esp32@3.3.0', fqbn: 'esp32:esp32:esp32c3', options: {} }, sketchyard: sy }) as store.DeviceDef;
const std = { host: '192.0.2.10', username: 'geraete', passwordSecret: 'mqtt_device_password' };

test('ohne sketchyard.mqtt: Standard aus den Einstellungen (bestehende Geräte unverändert)', async () => {
  await store.saveSettings({ indexUrls: [], deviceMqtt: std });
  const v = await blocks.blockDefines(dev({ network: wifi, status: true }));
  assert.equal(v.SY_MQTT_HOST, '192.0.2.10');
  assert.equal(v.SY_MQTT_PORT, 1883);
  assert.equal(v.SY_MQTT_USER, 'geraete');
  assert.equal(v.SY_MQTT_PASSWORD, 'StdGeheim1');
});

test('eigener Zugang: Host/Port/Benutzer/Passwort aus dem Gerät, Benutzer auch als !secret', async () => {
  await store.saveSettings({ indexUrls: [], deviceMqtt: std });
  const own = { host: '192.0.2.10', port: 1884, user: 'pumpe', password: new store.Secret('pumpe_mqtt_password') };
  const v = await blocks.blockDefines(dev({ network: wifi, logs: true, mqtt: own }));
  assert.equal(v.SY_MQTT_HOST, '192.0.2.10');
  assert.equal(v.SY_MQTT_PORT, 1884);
  assert.equal(v.SY_MQTT_USER, 'pumpe');
  assert.equal(v.SY_MQTT_PASSWORD, 'EigenGeheim1');
  const s = await blocks.blockDefines(dev({ network: wifi, ha: true, mqtt: { host: 'b.example', user: new store.Secret('mq_user') } }));
  assert.equal(s.SY_MQTT_USER, 'geheimuser');
  assert.equal(s.SY_MQTT_PASSWORD, undefined);
  await assert.rejects(blocks.blockDefines(dev({ network: wifi, ha: true, mqtt: { host: 'b.example', password: new store.Secret('fehlt') } })), /MQTT des Geräts.*fehlt/);
  // eigener Zugang geht auch ohne Standard-Broker
  await store.saveSettings({ indexUrls: [] });
  assert.equal((await blocks.blockDefines(dev({ network: wifi, status: true, mqtt: own }))).SY_MQTT_HOST, '192.0.2.10');
});

test('Klartext-Passwort in sketchyard.mqtt wird abgelehnt, falscher Host/Port auch', () => {
  assert.throws(() => store.validateDevice(dev({ network: wifi, mqtt: { host: 'h', password: 'klartext' } })), /nur als !secret/);
  assert.throws(() => store.validateDevice(dev({ network: wifi, mqtt: { host: '' } })), /braucht host/);
  assert.throws(() => store.validateDevice(dev({ network: wifi, mqtt: { host: 'h', port: 70000 } })), /1 bis 65535/);
  assert.equal(store.validateDevice(dev({ network: wifi, mqtt: { host: 'h', user: 'u', password: new store.Secret('x') } })), undefined);
});

test('mqttAuthMissing prüft den wirksamen Zugang; Hinweis „fremder Broker“ nur bei anderem Host', () => {
  const own = { host: '192.0.2.10', user: 'pumpe', password: new store.Secret('pumpe_mqtt_password') };
  assert.equal(blocks.mqttAuthMissing(dev({ network: wifi, status: true, mqtt: own }), { host: '192.0.2.10' }), false);
  assert.equal(blocks.mqttAuthMissing(dev({ network: wifi, status: true, mqtt: { host: '192.0.2.10' } }), std), true);
  assert.equal(blocks.mqttForeignBroker(dev({ network: wifi, mqtt: own }), std), false, 'gleicher Host → kein Hinweis');
  assert.equal(blocks.mqttForeignBroker(dev({ network: wifi, mqtt: { ...own, host: '192.0.2.99' } }), std), true);
  assert.equal(blocks.mqttForeignBroker(dev({ network: wifi, mqtt: { ...own, port: 1883 } }), std), false, '1883 = Standard-Port');
  assert.equal(blocks.mqttForeignBroker(dev({ network: wifi, mqtt: { ...own, port: 8883 } }), std), true, 'anderer Port');
  assert.equal(blocks.mqttForeignBroker(dev({ network: wifi }), std), false);
});

test('mqtt-mode ohne neues Passwort: bisheriges !secret bleibt, verwaistes wird nicht übernommen', () => {
  const withPw = dev({ network: wifi, mqtt: { host: 'h', password: new store.Secret('handname_pw') } });
  assert.equal(blocks.mqttPasswordName(withPw, false, 'pumpe_mqtt_password'), 'handname_pw', 'bisheriger Name bleibt');
  assert.equal(blocks.mqttPasswordName(withPw, true, 'pumpe_mqtt_password'), 'pumpe_mqtt_password', 'neues Passwort → eigener Name');
  // pumpe_mqtt_password existiert in secrets.yaml (verwaist), Gerät hat aber keinen eigenen Zugang
  assert.equal(blocks.mqttPasswordName(dev({ network: wifi }), false, 'pumpe_mqtt_password'), undefined);
  assert.equal(blocks.mqttPasswordName(dev({ network: wifi, mqtt: { host: 'h' } }), false, 'pumpe_mqtt_password'), undefined);
});

test('deviceSecretKeys: a-b und a_b bekommen verschiedene Namen, vorhandene bleiben', async () => {
  const mk = async (name: string, extra = '') =>
    store.saveDeviceYaml(name, `name: ${name}\nproject: ${name.replace(/[^A-Za-z0-9_-]/g, '_')}\nboard:\n  core: esp32:esp32@3.3.0\n  fqbn: esp32:esp32:esp32c3\n${extra}`);
  await mk('a-b', 'ota:\n  password: !secret a_b_ota\n');
  assert.deepEqual(await deviceSecretKeys('a-b', ['ota'] as const), { ota: 'a_b_ota' }, 'eigener Name bleibt');
  await mk('a_b');
  assert.deepEqual(await deviceSecretKeys('a_b', ['ota'] as const), { ota: 'a_b_2_ota' }, 'Kollision → _2');
  assert.deepEqual(await deviceSecretKeys('neu', ['wifi_ssid', 'wifi_password'] as const), { wifi_ssid: 'neu_wifi_ssid', wifi_password: 'neu_wifi_password' });
});
