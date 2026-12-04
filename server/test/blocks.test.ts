// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-blocks-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));
fs.writeFileSync(path.join(data, 'secrets.yaml'), 'wifi_ssid: "MeinNetz"\nwifi_password: "WlanGeheim1"\nmqtt_geraete: "MqttGeheim1"\nap_password: "SetupGeheim1"\nap_kurz: "kurz"\n');

const store = await import('../src/store.js');
const blocks = await import('../src/blocks.js');
const { configHeader } = await import('../src/build.js');

const dev = (fqbn: string, extra: Partial<import('../src/store.js').DeviceDef> = {}) =>
  ({ name: 'Pumpe-Keller', project: 'p', board: { core: `${fqbn.split(':').slice(0, 2).join(':')}@1.0.0`, fqbn, options: {} }, ...extra }) as import('../src/store.js').DeviceDef;

test('Vorschlag je Board: ESP → WLAN mit Secrets, W5500-Pico → Ethernet', async () => {
  const esp = await blocks.defaultBlocks(dev('esp8266:esp8266:nodemcuv2'));
  assert.equal(esp.network?.type, 'wifi');
  assert.ok(esp.network?.ssid instanceof store.Secret);
  assert.equal(esp.ota, true);
  assert.equal(esp.version, await blocks.bundledVersion());
  const pico = await blocks.defaultBlocks(dev('rp2040:rp2040:wiznet_5500_evb_pico2'));
  assert.deepEqual(pico.network, { type: 'ethernet', chip: 'w5500', cs: 17 });
  const picow = await blocks.defaultBlocks(dev('rp2040:rp2040:rpipico2w'));
  assert.equal(picow.network?.type, 'wifi');
});

test('SY_*-Werte: Secrets aufgelöst, Geräte-Broker aus den Einstellungen', async () => {
  const d = dev('esp32:esp32:esp32c3', { sketchyard: { network: { type: 'wifi', ssid: new store.Secret('wifi_ssid'), password: new store.Secret('wifi_password') }, ota: { window_s: 10 }, status: true, logs: { level: 'debug' } } });
  await assert.rejects(blocks.blockDefines(d), /MQTT für Geräte/);
  await store.saveSettings({ indexUrls: [], deviceMqtt: { host: '10.0.0.5', username: 'geraete', passwordSecret: 'mqtt_geraete' } });
  const v = await blocks.blockDefines(d);
  assert.equal(v.SKETCHYARD_ID, 'pumpe_keller');
  assert.equal(v.SY_NETWORK, 1);
  assert.equal(v.SY_WIFI_SSID, 'MeinNetz');
  assert.equal(v.SY_OTA_WINDOW_S, 10);
  assert.equal(v.SY_LOG_LEVEL, 0);
  assert.equal(v.SY_MQTT_HOST, '10.0.0.5');
  assert.equal(v.SY_MQTT_PORT, 1883);
  assert.equal(v.SY_MQTT_PASSWORD, 'MqttGeheim1');
  const h = configHeader(d, v);
  assert.match(h, /#define SY_WIFI_SSID "MeinNetz"/);
  assert.match(h, /#define SY_NETWORK 1/);
});

test('Ohne Bausteine: keine SY_*-Werte; nicht unterstützte Boards abgelehnt', async () => {
  assert.deepEqual(await blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2')), {});
  await assert.rejects(blocks.blockDefines(dev('arduino:avr:mega', { sketchyard: { ota: true } })), /RP2040/);
  assert.equal(blocks.blocksSupported('arduino:avr:mega'), false);
});

test('Baustein time: POSIX-Zeitzone, NTP-Server, Koordinaten, Prüfungen', async () => {
  const wifi = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid') };
  const v = await blocks.blockDefines(dev('esp32:esp32:esp32c3', { sketchyard: { network: wifi, time: { tz: 'Europe/Vienna', ntp: ['at.pool.ntp.org', 'time.cloudflare.com'], lat: 48.2, lon: 16.37 } } }));
  assert.equal(v.SY_TIME, 1);
  assert.equal(v.SY_TIME_TZ, 'CET-1CEST,M3.5.0,M10.5.0/3');
  assert.equal(v.SY_NTP1, 'at.pool.ntp.org');
  assert.equal(v.SY_NTP2, 'time.cloudflare.com');
  assert.equal(v.SY_LAT, 48.2);
  assert.match(configHeader(dev('esp32:esp32:esp32c3'), v), /#define SY_LAT 48.2\n#define SY_LON 16.37/);
  // ohne Angaben: Zeitzone der App, kein NTP-Define (Bibliothek nimmt pool.ntp.org), ohne Koordinaten
  const d = await blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { network: wifi, time: true } }));
  assert.equal(typeof d.SY_TIME_TZ, 'string');
  assert.equal(d.SY_NTP1, undefined);
  assert.equal(d.SY_LAT, undefined);
  // ohne time: SY_TIME 0
  assert.equal((await blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { network: wifi } }))).SY_TIME, 0);
  const bad = (time: unknown, re: RegExp) => assert.rejects(blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { network: wifi, time } as never })), re);
  await bad({ tz: 'Mond/Krater' }, /unbekannt/);
  await bad({ lat: 48 }, /Breite UND Länge/);
  await bad({ lat: 95, lon: 10 }, /Koordinaten ungültig/);
  await bad({ ntp: ['a b'] }, /kein gültiger Name/);
  await assert.rejects(blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { time: true } })), /braucht den Baustein network/);
});

test('WLAN-Notfall-Hotspot: Minuten → Sekunden, Passwort nur als Secret mit 8–63 Zeichen, nie offen', async () => {
  const net = (hotspot: unknown) => dev('esp8266:esp8266:nodemcuv2', { sketchyard: { network: { type: 'wifi', ssid: new store.Secret('wifi_ssid'), hotspot } as never } });
  const v = await blocks.blockDefines(net({ after_min: 3, password: new store.Secret('ap_password') }));
  assert.equal(v.SY_AP_AFTER_S, 180);
  assert.equal(v.SY_AP_PASSWORD, 'SetupGeheim1');
  assert.match(configHeader(net({}), v), /#define SY_AP_AFTER_S 180/);
  // Standard 3 min
  assert.equal((await blocks.blockDefines(net({ password: new store.Secret('ap_password') }))).SY_AP_AFTER_S, 180);
  // ohne Hotspot: keine Defines (bestehende Geräte unverändert)
  const off = await blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { network: { type: 'wifi', ssid: new store.Secret('wifi_ssid') } } }));
  assert.equal(off.SY_AP_AFTER_S, undefined);
  assert.equal(off.SY_AP_PASSWORD, undefined);
  await assert.rejects(blocks.blockDefines(net({ after_min: 3 })), /braucht ein Passwort/);
  await assert.rejects(blocks.blockDefines(net({ password: new store.Secret('ap_kurz') })), /8 bis 63 Zeichen/);
  await assert.rejects(blocks.blockDefines(net({ password: 'Klartext123' })), /als !secret/);
  await assert.rejects(blocks.blockDefines(net({ password: new store.Secret('fehlt') })), /fehlt in secrets\.yaml/);
  await assert.rejects(blocks.blockDefines(net({ after_min: 0, password: new store.Secret('ap_password') })), /1 bis 60 Minuten/);
});

test('Bibliothek: mitgelieferte Version wird als feste Kopie bereitgestellt', async () => {
  const v = await blocks.bundledVersion();
  const id = await blocks.ensureLibrary(v);
  assert.equal(id, `Sketchyard@${v}`);
  assert.ok(fs.existsSync(path.join(data, 'libraries', 'local', id, 'src', 'Sketchyard.h')));
  await assert.rejects(blocks.ensureLibrary('0.0.1'), /nicht vorhanden/);
});

test('Baustein ha: SY_HA, Kennung des HA-Geräts (Umzug), Prefix; App-Discovery nutzt dieselbe Kennung', async () => {
  const plain = await blocks.blockDefines(dev('esp32:esp32:esp32c3', { sketchyard: { ha: true } }));
  assert.equal(plain.SY_HA, 1);
  assert.equal(plain.SY_HA_DEVICE_ID, undefined);
  assert.equal(plain.SY_MQTT_HOST, '10.0.0.5'); // ha allein braucht auch den Broker
  const moved = dev('rp2040:rp2040:wiznet_5500_evb_pico2', { sketchyard: { ha: { device_id: 'heatpump', prefix: 'ha' } } });
  const v = await blocks.blockDefines(moved);
  assert.equal(v.SY_HA_DEVICE_ID, 'heatpump');
  assert.equal(v.SY_HA_PREFIX, 'ha');
  assert.match(configHeader(moved, v), /#define SY_HA_DEVICE_ID "heatpump"/);
  assert.equal(blocks.haDeviceId(moved), 'heatpump');
  assert.equal(blocks.haDeviceId(dev('esp32:esp32:esp32c3')), 'sketchyard_pumpe_keller');
  await assert.rejects(blocks.blockDefines(dev('esp32:esp32:esp32c3', { sketchyard: { ha: { device_id: 'a b"c' } } })), /Geräte-Kennung/);
  const { discoveryMessages } = await import('../src/mqtt.js');
  const m = discoveryMessages('Pumpe-Keller', { status: true, haDeviceId: 'heatpump' }, 'homeassistant', 'x/status');
  for (const x of m) if (x.payload && typeof x.payload === 'object') assert.deepEqual((x.payload as { device: { identifiers: string[] } }).device.identifiers, ['heatpump']);
});

test('Vorlage Alles-Demo: Hauptdatei aus dem Bibliotheksbeispiel', async () => {
  const { createProjectFrom } = await import('../src/projects.js');
  await createProjectFrom('demo', 'ha-demo', true);
  const ino = fs.readFileSync(path.join(data, 'projects', 'demo', 'demo.ino'), 'utf8');
  assert.match(ino, /HaClimate heating/);
  await assert.rejects(createProjectFrom('demo2', 'ha-demo', false), /Geräte-Bibliothek/);
});

test('Gerätedefinition prüft den Block', () => {
  assert.throws(() => store.validateDevice(dev('esp32:esp32:esp32', { sketchyard: { network: { type: 'lte' as 'wifi' } } })), /wifi oder ethernet/);
  assert.throws(() => store.validateDevice(dev('esp32:esp32:esp32', { sketchyard: { version: 'neu' } })), /version/);
});

test('Bibliotheks-Verwendung: Geräte-Bibliothek über Bausteine zählt als verwendet', async () => {
  const libs = await import('../src/libraries.js');
  const bv = await blocks.bundledVersion();
  await store.createDevice(dev('esp8266:esp8266:nodemcuv2', { name: 'mit-bausteinen', sketchyard: { version: bv, ota: true } }));
  await store.createDevice(dev('esp8266:esp8266:nodemcuv2', { name: 'ohne-bausteine' }));
  const u = await libs.usage();
  const e = u.find((x) => x.lib === `local: Sketchyard@${bv}`);
  assert.ok(e, 'Sketchyard fehlt in der Verwendung');
  assert.equal(e.blocks, true);
  assert.deepEqual(e.devices, ['mit-bausteinen']);
  await assert.rejects(libs.removeOwn('local', `Sketchyard@${bv}`), /verwendet|nicht gefunden|nicht gelöscht/);
});
