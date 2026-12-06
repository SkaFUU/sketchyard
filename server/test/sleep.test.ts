// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-sleep-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));
fs.writeFileSync(path.join(data, 'secrets.yaml'), 'wifi_ssid: "MeinNetz"\nlora_test: "00112233445566778899aabbccddeeff"\n');

const store = await import('../src/store.js');
const blocks = await import('../src/blocks.js');
const { waitAwake, otaSleep } = await import('../src/flash.js');
const { devEvents } = await import('../src/devstate.js');
type Def = import('../src/store.js').DeviceDef;

const wifi = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid') };
const dev = (fqbn: string, sleep: unknown, extra: Record<string, unknown> = {}, io?: Def['io']) =>
  ({ name: 'Akku-Sensor', project: 'p', board: { core: `${fqbn.split(':').slice(0, 2).join(':')}@1.0.0`, fqbn, options: {} }, sketchyard: { version: blocks.SLEEP_MIN_LIB, network: wifi, sleep, ...extra }, ...(io ? { io } : {}) }) as unknown as Def;
const C3 = 'esp32:esp32:esp32c3';
const E8266 = 'esp8266:esp8266:nodemcuv2';

test('Baustein sleep: Standardwerte, Weck-Pin, Pegel', async () => {
  assert.deepEqual(await blocks.sleepDefines(dev(C3, true), 'esp32c3'), { SY_SLEEP: 1, SY_SLEEP_S: 300, SY_SLEEP_AWAKE_S: 30 });
  assert.deepEqual(await blocks.sleepDefines(dev(C3, { seconds: 0, awake_s: 60, wake_pin: 3, wake_level: 'high' }), 'esp32c3'),
    { SY_SLEEP: 1, SY_SLEEP_S: 0, SY_SLEEP_AWAKE_S: 60, SY_SLEEP_WAKE_PIN: 3, SY_SLEEP_WAKE_LEVEL: 1 });
  assert.equal((await blocks.sleepDefines(dev(C3, { wake_pin: '2' }), 'esp32c3')).SY_SLEEP_WAKE_LEVEL, 0);
  assert.equal((await blocks.sleepDefines(dev(E8266, { seconds: 10800 }))).SY_SLEEP_S, 10800);
  assert.equal((await blocks.sleepDefines(dev('esp32:esp32:esp32', { seconds: 86400 }), 'esp32')).SY_SLEEP_S, 86400);
});

test('Baustein sleep: Prüfungen', async () => {
  const no = (d: Def, re: RegExp, chip?: string) => assert.rejects(blocks.sleepDefines(d, chip), re);
  await no(dev('rp2040:rp2040:rpipico2w', true), /Baustein sleep: nicht für RP2040\/RP2350/);
  await no(dev('arduino:avr:mega', true), /nur ESP32- und ESP8266/);
  await no(dev(C3, true, { version: '0.12.0' }), /Geräte-Bibliothek 0\.13\.0 oder neuer \(dieses Gerät: 0\.12\.0\)/);
  await no(dev(C3, true, { lora: { key: new store.Secret('lora_test') } }), /nicht zusammen mit LoRa/);
  await no(dev(C3, true, { network: undefined }), /Baustein network/);
  await no(dev(C3, { seconds: 5 }), /10 bis 86400/);
  await no(dev(C3, { seconds: 1.5 }), /10 bis 86400/);
  await no(dev(E8266, { seconds: 10801 }), /höchstens 3 h/);
  await no(dev(C3, { awake_s: 601 }), /5 bis 600/);
  await no(dev(C3, { awake_s: 4 }), /5 bis 600/);
  await no(dev(C3, { wake_pin: 3, wake_level: 'mid' }), /low oder high/);
  await no(dev(C3, { seconds: 0 }), /Weck-Pin nötig/);
  await no(dev(C3, { wake_pin: 8 }), /GPIO 8 kann diesen Chip nicht.*0, 1, 2, 3, 4, 5/, 'esp32c3');
  await no(dev('esp32:esp32:esp32', { wake_pin: 5 }), /GPIO 5/, 'esp32');
  await no(dev(C3, { wake_pin: -1 }), /GPIO-Nummer/);
  await no(dev(E8266, { wake_pin: 4 }), /RST und GND/);
  // ESP8266: GPIO16 ist die Weck-Brücke zu RST
  await no(dev(E8266, true, {}, [{ name: 'Relais', pin: 16 }] as Def['io']), /GPIO16 \(D0\).*„Relais“/);
  // auch pin2 und weitere Pins der Zeile (pins.*, z. B. Reset eines Displays) – Abnahme A22 N2
  await no(dev(E8266, true, {}, [{ name: 'Zaehler', pin: 5, pin2: 16 }] as Def['io']), /GPIO16 \(D0\).*„Zaehler“/);
  await no(dev(E8266, true, {}, [{ name: 'Anzeige', pin: 4, pins: { rst: 16, dc: 12 } }] as Def['io']), /GPIO16 \(D0\).*„Anzeige“/);
  assert.equal((await blocks.sleepDefines(dev(E8266, true, {}, [{ name: 'Anzeige', pin: 4, pins: { rst: 15, dc: 12 } }] as Def['io']))).SY_SLEEP, 1);
  // ohne Timer (nur RST-Taster) ist GPIO16 frei
  assert.equal((await blocks.sleepDefines(dev(E8266, { seconds: 0 }, {}, [{ name: 'Relais', pin: 16 }] as Def['io']))).SY_SLEEP_S, 0);
  // unbekannter Chip: Pin nicht geprüft
  assert.equal((await blocks.sleepDefines(dev(C3, { wake_pin: 8 }))).SY_SLEEP_WAKE_PIN, 8);
});

test('Weck-Pins je Chip', () => {
  assert.deepEqual(blocks.sleepWakePins('esp32c3'), [0, 1, 2, 3, 4, 5]);
  assert.ok(blocks.sleepWakePins('esp32s3')!.includes(21));
  assert.ok(!blocks.sleepWakePins('esp32')!.includes(5));
  assert.ok(blocks.sleepWakePins('esp32')!.includes(39));
  assert.equal(blocks.sleepWakePins('esp32h2'), undefined);
});

test('Gerätedatei: sleep nur true oder Zuordnung', () => {
  assert.throws(() => store.validateDevice(dev(C3, 5)), /sketchyard\.sleep: true oder eine Zuordnung/);
  assert.throws(() => store.validateDevice(dev(C3, [])), /sketchyard\.sleep/);
  store.validateDevice(dev(C3, true));
  store.validateDevice(dev(C3, { seconds: 600 }));
});

test('Build-Hinweise: HaButton, sleepWhenDone fehlt, sleepWhenDone(s) länger als Schlafdauer', async () => {
  const { sleepBuildNotes } = await import('../src/build.js');
  assert.deepEqual(sleepBuildNotes('node.sleepWhenDone();', true), []);
  assert.match(sleepBuildNotes('HaButton b("x"); node.sleepWhenDone();', true).join(), /HaButton-Drücke/);
  assert.match(sleepBuildNotes('// node.sleepWhenDone();', { awake_s: 45 }).join(), /ruft node\.sleepWhenDone\(\) nicht auf.*45 s/);
  assert.match(sleepBuildNotes('node.sleepWhenDone(3600);', { seconds: 600 }).join(), /sleepWhenDone\(3600\) schläft länger als die Schlafdauer \(600 s\)/);
  assert.match(sleepBuildNotes('node.sleepWhenDone( 900 );', true).join(), /\(300 s\)/);
  assert.deepEqual(sleepBuildNotes('node.sleepWhenDone(600);', { seconds: 600 }), []);
  assert.deepEqual(sleepBuildNotes('node.sleepWhenDone(60);', { seconds: 0, wake_pin: 3 }), []);
  assert.deepEqual(sleepBuildNotes('/* node.sleepWhenDone(9999); */ node.sleepWhenDone();', true), []);
});

test('OTA: Wecken nach der installierten Firmware, nicht nach der Konfiguration', () => {
  const fw = (id: string, sleep?: unknown) => ({ id, ...(sleep ? { sleep } : {}) }) as unknown as import('../src/build.js').FirmwareMeta;
  const list = [fw('2', { seconds: 600 }), fw('1')];
  // Erst-Umstellung: installiert ist die Firmware ohne sleep → nicht warten (alte Firmware kennt „awake“ nicht)
  assert.equal(otaSleep(list, '1'), undefined);
  // umgekehrt: installiert schläft (auch wenn die Konfiguration sleep inzwischen abgeschaltet hat) → warten
  assert.deepEqual(otaSleep(list, '2'), { seconds: 600 });
  assert.deepEqual(otaSleep([fw('3', true)], '3'), {});
  // installierte Firmware unbekannt: Statusbericht entscheidet (wake nur mit Baustein sleep)
  assert.equal(otaSleep(list, undefined), undefined);
  assert.equal(otaSleep(list, undefined, { version: '1' }), undefined);
  assert.deepEqual(otaSleep(list, 'weg', { wake: 'timer', sleep_s: 900 }), { seconds: 900 });
  // Gerät meldet längeren Schlaf (sleepWhenDone(s)) → so lange warten; nur Weck-Pin bleibt 0
  assert.deepEqual(otaSleep(list, '2', { wake: 'timer', sleep_s: 3600 }), { seconds: 3600 });
  assert.deepEqual(otaSleep(list, '2', { wake: 'timer', sleep_s: 60 }), { seconds: 600 });
  assert.deepEqual(otaSleep([fw('4', { seconds: 0, wake_pin: 3 })], '4', { wake: 'pin', sleep_s: 0 }), { seconds: 0, wake_pin: 3 });
});

test('OTA: Wach bleiben setzen, auf „awake“ warten, Zeitüberschreitung', async () => {
  const calls: string[] = [];
  const set = async (n: string, on: boolean) => { calls.push(`${n}=${on}`); if (on) setImmediate(() => { devEvents.emit('awake', 'Anderes'); devEvents.emit('awake', n); }); };
  const log: string[] = [];
  await waitAwake('Akku-Sensor', { seconds: 600 }, set, (s) => log.push(s));
  assert.deepEqual(calls, ['Akku-Sensor=true']);
  assert.match(log.join('\n'), /höchstens 12 min/);  // 600 + 30 + 60 s
  assert.match(log.join('\n'), /bleibt für das Update wach/);
  assert.equal(devEvents.listenerCount('awake'), 0);
  // nur Weck-Taster: Hinweis zum Drücken
  log.length = 0;
  await waitAwake('Akku-Sensor', { seconds: 0, wake_pin: 3 }, set, (s) => log.push(s));
  assert.match(log.join('\n'), /Weck-Taster drücken/);
  // keine Bestätigung → Fehler, Zuhörer weg
  const quiet = async () => undefined;
  await assert.rejects(waitAwake('Akku-Sensor', true, quiet, () => undefined, 50), /nicht innerhalb von 1 min aufgewacht/);
  assert.equal(devEvents.listenerCount('awake'), 0);
  // Fehler beim Setzen (MQTT getrennt) → kein hängender Zuhörer/Timer
  await assert.rejects(waitAwake('Akku-Sensor', true, async () => { throw new Error('MQTT nicht verbunden'); }, () => undefined, 60_000), /MQTT nicht verbunden/);
  assert.equal(devEvents.listenerCount('awake'), 0);
});
