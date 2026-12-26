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
fs.writeFileSync(path.join(data, 'secrets.yaml'), 'wifi_ssid: "MeinNetz"\nwifi_password: "WlanGeheim1"\nmqtt_geraete: "MqttGeheim1"\nap_password: "SetupGeheim1"\nap_kurz: "kurz"\nlora_test: "00112233445566778899aabbccddeeff"\nlora_test2: "ffeeddccbbaa99887766554433221100"\nlora_kurz: "0011"\n');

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

test('WT32-ETH01 (LAN8720): Vorschlag Ethernet, SY_ETH_CHIP 8720 ohne CS, Prüfungen', async () => {
  const wt = dev('esp32:esp32:wt32-eth01');
  assert.deepEqual((await blocks.defaultBlocks(wt)).network, { type: 'ethernet', chip: 'lan8720' });
  const lan = { type: 'ethernet' as const, chip: 'lan8720' as const };
  const v = await blocks.blockDefines({ ...wt, sketchyard: { network: lan } });
  assert.equal(v.SY_NETWORK, 2);
  assert.equal(v.SY_ETH_CHIP, 8720);
  assert.equal(v.SY_ETH_CS, undefined);
  // W5500 am ESP32, LAN8720 am Pico, Ethernet am ESP8266: klarer Fehler statt Fehler beim Kompilieren
  await assert.rejects(blocks.blockDefines({ ...wt, sketchyard: { network: { type: 'ethernet', chip: 'w5500', cs: 5 } } }), /am ESP32 nur der LAN8720/);
  await assert.rejects(blocks.blockDefines(dev('rp2040:rp2040:wiznet_5500_evb_pico2', { sketchyard: { network: lan } })), /LAN8720 nur am klassischen ESP32/);
  // N1/N3: Ethernet am ESP32 vorerst nur am WT32-ETH01 – Board-Prüfung vor der Chip-Prüfung (kein Rat im Kreis)
  await assert.rejects(blocks.blockDefines(dev('esp32:esp32:esp32', { sketchyard: { network: lan } })), /derzeit nur mit dem Board WT32-ETH01 – nimm WLAN/);
  await assert.rejects(blocks.blockDefines(dev('esp32:esp32:esp32', { sketchyard: { network: { type: 'ethernet', chip: 'w5500', cs: 5 } } })), /derzeit nur mit dem Board WT32-ETH01 – nimm WLAN/);
  await assert.rejects(blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { network: { type: 'ethernet' } } })), /nicht am ESP8266/);
  // ältere Bibliothek kann es nicht; die mitgelieferte immer
  // (Version knapp unter ETH_ESP32_MIN_LIB und nicht die mitgelieferte – sonst gälte sie immer)
  const [ma, mi] = blocks.ETH_ESP32_MIN_LIB.split('.').map(Number);
  const older = mi > 0 ? `${ma}.${mi - 1}.99` : `${ma - 1}.99.99`;
  assert.notEqual(older, await blocks.bundledVersion());
  await assert.rejects(blocks.blockDefines({ ...wt, sketchyard: { version: older, network: lan } }), new RegExp(`${blocks.ETH_ESP32_MIN_LIB.replace(/\./g, '\\.')} oder neuer`));
  // kein Tiefschlaf mit Ethernet (PHY bleibt an)
  await assert.rejects(blocks.sleepDefines({ ...wt, sketchyard: { network: lan, sleep: true } }, 'esp32'), /nicht mit Ethernet/);
  assert.equal(store.validateDevice(dev('esp32:esp32:wt32-eth01', { sketchyard: { network: lan } })), undefined);
  assert.throws(() => store.validateDevice(dev('esp32:esp32:wt32-eth01', { sketchyard: { network: { type: 'ethernet', chip: 'lan9999' as 'lan8720' } } })), /oder lan8720/);
});

test('0.23: WLAN-Rückfall am WT32 – Defines nur mit SSID, am Pico abgelehnt, ältere Bibliothek abgelehnt', async () => {
  const wt = dev('esp32:esp32:wt32-eth01');
  const fb = { type: 'ethernet' as const, chip: 'lan8720' as const, ssid: new store.Secret('wifi_ssid'), password: new store.Secret('wifi_password'), fallback_s: 30 };
  const v = await blocks.blockDefines({ ...wt, sketchyard: { network: fb } });
  assert.equal(v.SY_ETH_CHIP, 8720);
  assert.equal(v.SY_ETH_WIFI_SSID, 'MeinNetz');
  assert.equal(v.SY_ETH_WIFI_PASSWORD, 'WlanGeheim1');
  assert.equal(v.SY_ETH_FALLBACK_S, 30);
  const plain = await blocks.blockDefines({ ...wt, sketchyard: { network: { type: 'ethernet', chip: 'lan8720' } } });
  assert.equal(plain.SY_ETH_WIFI_SSID, undefined);
  await assert.rejects(blocks.blockDefines(dev('rp2040:rp2040:wiznet_5500_evb_pico2', { sketchyard: { network: { type: 'ethernet', chip: 'w5500', cs: 17, ssid: new store.Secret('wifi_ssid') } } })), /WLAN-Rückfall nur am ESP32/);
  await assert.rejects(blocks.blockDefines({ ...wt, sketchyard: { version: '0.21.0', network: fb } }), /0\.23\.0 oder neuer/);
});

test('SY_*-Werte: Secrets aufgelöst, Geräte-Broker aus den Einstellungen', async () => {
  const d = dev('esp32:esp32:esp32c3', { sketchyard: { network: { type: 'wifi', ssid: new store.Secret('wifi_ssid'), password: new store.Secret('wifi_password') }, ota: { window_s: 10 }, status: true, logs: { level: 'debug' } } });
  await assert.rejects(blocks.blockDefines(d), /Standard-Zugangsdaten/);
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

test('Persist-Variablen: Speicherintervall 10…86400 s als SY_PERSIST_S, ohne Angabe kein Define', async () => {
  const wifi = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid') };
  const v = await blocks.blockDefines(dev('esp32:esp32:esp32c3', { sketchyard: { network: wifi, persist: { interval_s: 600 } } }));
  assert.equal(v.SY_PERSIST_S, 600);
  assert.match(configHeader(dev('esp32:esp32:esp32c3'), v), /#define SY_PERSIST_S 600\n/);
  assert.equal((await blocks.blockDefines(dev('esp32:esp32:esp32c3', { sketchyard: { network: wifi } }))).SY_PERSIST_S, undefined);
  for (const bad of [5, 100000, 30.5, 'x'])
    await assert.rejects(blocks.blockDefines(dev('esp32:esp32:esp32c3', { sketchyard: { network: wifi, persist: { interval_s: bad as number } } })), /Speicherintervall 10 bis 86400/);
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

test('Baustein lora: EU868-Teilband, Leistung, Schlüssel nur als Secret, kein Netzwerk/status/logs', async () => {
  const tr = 'esp32:esp32:heltec_wireless_tracker';
  const lo = (lora: unknown, extra: Record<string, unknown> = {}) => dev(tr, { sketchyard: { ha: true, lora, ...extra } as never });
  const key = new store.Secret('lora_test');
  const v = await blocks.blockDefines(lo({ key }));
  assert.equal(v.SY_LORA, 1);
  assert.equal(v.SY_NETWORK, 0);
  assert.equal(v.SY_LORA_FREQ_HZ, 869525000);
  assert.equal(v.SY_LORA_BW_HZ, 125000);
  assert.equal(v.SY_LORA_SF, 7);
  assert.equal(v.SY_LORA_CR, 6);
  assert.equal(v.SY_LORA_SYNC, 0x12);
  assert.equal(v.SY_LORA_TCXO_MV, 1800);
  assert.equal(v.SY_LORA_DBM, 22);
  assert.equal(v.SY_MQTT_HOST, undefined);  // kein Broker auf dem Funkgerät
  const w = await blocks.blockDefines(lo({ key, frequency: 868.1, spreading_factor: 9, coding_rate: '4/5', sync_word: 0x34, tcxo: 0, power: 14, pins: { nss: 5 } }));
  assert.equal(w.SY_LORA_FREQ_HZ, 868100000);
  assert.equal(w.SY_LORA_SF, 9);
  assert.equal(w.SY_LORA_CR, 5);
  assert.equal(w.SY_LORA_TCXO_MV, 0);
  assert.equal(w.SY_LORA_DBM, 14);
  assert.equal(w.SY_LORA_NSS, 5);
  assert.equal((await blocks.blockDefines(lo({ key, frequency: 868.1 }))).SY_LORA_DBM, 14);  // Standard = Grenze des Teilbands
  // Außerhalb EU868 oder über den Rand des Teilbands: nicht bauen
  await assert.rejects(blocks.blockDefines(lo({ key, frequency: 915 })), /EU868-Teilband/);
  await assert.rejects(blocks.blockDefines(lo({ key, frequency: 869.6, bandwidth: 125 })), /EU868-Teilband/);
  await assert.rejects(blocks.blockDefines(lo({ key, frequency: 868.1, power: 20 })), /mehr, als dieses Teilband erlaubt/);
  await assert.rejects(blocks.blockDefines(lo({ key, power: 23 })), /-9 bis 22/);
  await assert.rejects(blocks.blockDefines(lo({ key, spreading_factor: 6 })), /7 bis 12/);
  await assert.rejects(blocks.blockDefines(lo({ key, bandwidth: 100 })), /bandwidth/);
  await assert.rejects(blocks.blockDefines(lo({ key, coding_rate: '4/9' })), /coding_rate/);
  await assert.rejects(blocks.blockDefines(lo({ key, tcxo: 2 })), /tcxo/);
  // Schlüssel: nur !secret, genau 32 Hex-Zeichen
  await assert.rejects(blocks.blockDefines(lo({ key: '00112233445566778899aabbccddeeff' })), /als !secret/);
  await assert.rejects(blocks.blockDefines(lo({ key: new store.Secret('lora_kurz') })), /32 Hex-Zeichen/);
  await assert.rejects(blocks.blockDefines(lo({})), /als !secret/);
  // Bausteine, die nicht über Funk gehen
  await assert.rejects(blocks.blockDefines(lo({ key }, { network: { type: 'wifi', ssid: new store.Secret('wifi_ssid') } })), /network entfernen/);
  await assert.rejects(blocks.blockDefines(lo({ key }, { status: true })), /status und logs/);
  await assert.rejects(blocks.blockDefines(lo({ key }, { ha: false })), /braucht den Baustein ha/);
  await assert.rejects(blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { ha: true, lora: { key } } as never })), /nur ESP32/);
  // Der Schlüssel landet nur im erzeugten Kopf, nie im Gerätefile
  assert.match(configHeader(lo({ key }), v), /#define SY_LORA_FREQ_HZ 869525000\b/);
  assert.throws(() => store.validateDevice(lo(5)), /Zuordnung/);
  // Bibliothek ohne LoRa: klare Meldung statt eines fremden Build-Fehlers
  await assert.rejects(blocks.blockDefines(lo({ key }, { version: '0.8.3' })), /Geräte-Bibliothek 0\.9\.0 oder neuer \(dieses Gerät: 0\.8\.3\)/);
  await assert.rejects(blocks.blockDefines(lo({ key }, { time: true })), /time/);
});

test('Baustein lora_gateway: Geräteliste mit Schlüssel und HA-Kennung, gleiche Funkwerte, Prüfungen', async () => {
  const tr = 'esp32:esp32:heltec_wireless_tracker';
  await store.saveSettings({ indexUrls: [], deviceMqtt: { host: '10.0.0.5' } });
  const wifi = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid'), password: new store.Secret('wifi_password') };
  // Funkgerät in der App: Schlüssel und HA-Kennung kommen aus seiner Gerätedatei
  await store.createDevice(dev(tr, { name: 'Funk-Garten', sketchyard: { ha: { device_id: 'alt_garten' }, lora: { key: new store.Secret('lora_test') } } }));
  // ab Bibliothek 0.20.0 braucht das Gateway eine Netz-ID (sonst setzt sie das Speichern der Bausteine)
  const gw = (g: unknown, extra: Record<string, unknown> = {}) => dev(tr, { name: 'Gateway-Dach', sketchyard: { network: wifi, ha: true, lora_gateway: { net_id: 4660, ...(g as object) }, ...extra } as never });
  const v = await blocks.blockDefines(gw({ devices: [{ name: 'Funk-Garten' }, { name: 'Fremd-Teich', key: new store.Secret('lora_test2') }] }));
  assert.equal(v.SY_LORA_GW, 1);
  assert.equal(v.SY_LORA_GW_N, 2);
  assert.equal(v.SY_NETWORK, 1);
  assert.equal(v.SY_MQTT_HOST, '10.0.0.5');
  assert.equal(v.SY_LORA, undefined);
  assert.equal(v.SY_LORA_FREQ_HZ, 869525000);
  assert.equal(v.SY_LORA_GW_NAME_0, 'funk_garten');
  assert.equal(v.SY_LORA_GW_KEY_0, '00112233445566778899aabbccddeeff');
  assert.equal(v.SY_LORA_GW_HA_0, 'alt_garten');
  assert.equal(v.SY_LORA_GW_NAME_1, 'fremd_teich');
  assert.equal(v.SY_LORA_GW_HA_1, '');  // nicht in der App: Standard der Bibliothek
  // Gerätename in HA = Gerätename des Funkgeräts (SKETCHYARD_DEVICE), nicht der Topic-Name
  assert.equal(v.SY_LORA_GW_LABEL_0, 'Funk-Garten');
  assert.equal(v.SY_LORA_GW_LABEL_1, 'Fremd-Teich');
  assert.match(configHeader(gw({ devices: [] }), v), /#define SY_LORA_GW_LABEL_0 "Funk-Garten"/);
  assert.match(configHeader(gw({ devices: [] }), v), /#define SY_LORA_GW_HA_1 ""/);
  assert.equal((await blocks.blockDefines(gw({ devices: [] }))).SY_LORA_GW_N, 0);
  // Prüfungen
  await assert.rejects(blocks.blockDefines(gw({ devices: [{ name: 'Fremd-Teich' }] })), /Schlüssel fehlt/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [{ name: 'Fremd-Teich', key: 'ffeeddccbbaa99887766554433221100' }] })), /als !secret/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [{ name: 'Funk-Garten' }, { name: 'funk_garten', key: new store.Secret('lora_test2') }] })), /zweimal/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [{ name: 'Funk-Garten' }, { name: 'Teich', key: new store.Secret('lora_test') }] })), /eigenen/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [{ name: 'Gateway-Dach', key: new store.Secret('lora_test2') }] })), /eigenen Geräteliste/);
  await assert.rejects(blocks.blockDefines(gw({ spreading_factor: 9, devices: [{ name: 'Funk-Garten' }] })), /gleich sein/);
  await assert.rejects(blocks.blockDefines(gw({ frequency: 915, devices: [] })), /EU868-Teilband/);
  await assert.rejects(blocks.blockDefines(gw({ devices: Array.from({ length: 17 }, (_, i) => ({ name: `d${i}`, key: new store.Secret('lora_test') })) })), /höchstens 16/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [] }, { network: undefined })), /Baustein network/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [] }, { ha: false })), /Baustein ha/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [] }, { lora: { key: new store.Secret('lora_test2') } })), /nicht beides|network entfernen/);
  await assert.rejects(blocks.blockDefines(gw({ devices: [] }, { version: '0.8.3' })), /0\.9\.0 oder neuer/);
  await assert.rejects(blocks.blockDefines(dev('esp8266:esp8266:nodemcuv2', { sketchyard: { network: wifi, ha: true, lora_gateway: { devices: [] } } as never })), /nur ESP32/);
  // Gerät ohne Baustein lora in der Liste
  await store.createDevice(dev(tr, { name: 'Ohne-Funk' }));
  await assert.rejects(blocks.blockDefines(gw({ devices: [{ name: 'Ohne-Funk', key: new store.Secret('lora_test2') }] })), /keinen Baustein lora/);
  assert.throws(() => store.validateDevice(gw({ devices: [{}] })), /name:/);
  assert.throws(() => store.validateDevice(gw([])), /devices:/);
  await store.deleteDevice('Funk-Garten');
  await store.deleteDevice('Ohne-Funk');
});

test('EU868: 863–865 MHz 0,1 %, 865–868 MHz 1 %; Tabelle in sy/duty.h gleich wie im Server', () => {
  assert.equal(blocks.eu868Band(864100000, 125000)?.dutyPermille, 1);
  assert.equal(blocks.eu868Band(865100000, 125000)?.dutyPermille, 10);
  assert.equal(blocks.eu868Band(864950000, 125000), null);  // Kanal über die Grenze bei 865 MHz
  assert.equal(blocks.eu868Band(869525000, 125000)?.dutyPermille, 100);
  const h = fs.readFileSync(path.join(blocks.BUNDLED_DIR, 'src', 'sy', 'duty.h'), 'utf8');
  const rows = [...h.matchAll(/\{(\d{9}), (\d{9}), (\d+), (\d+), "/g)].map((m) => ({ lo: +m[1], hi: +m[2], dutyPermille: +m[3], maxDbm: +m[4] }));
  assert.deepEqual(rows, blocks.EU868);
});