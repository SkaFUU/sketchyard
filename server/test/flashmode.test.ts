// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// ESP32-Builds im DIO-Modus (0.16): QIO-Builds liefen hinter einem ESPHome-Bootloader (DIO) nicht –
// esp_flash_read gab nur 0xFF (Tischtest 2026-12-07). OPI-Flash und andere Cores bleiben unverändert.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-flashmode-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

// Ausschnitt wie im echten Core esp32 3.3.12 (platform.txt + Boards mit den drei Arten von memory_type)
const core = path.join(data, 'cores', 'esp32', 'esp32', '9.9.9');
fs.mkdirSync(core, { recursive: true });
fs.writeFileSync(path.join(core, 'platform.txt'), ['build.flash_mode=dio', 'build.boot=qio', 'build.boot_freq={build.flash_freq}', 'build.memory_type={build.boot}_qspi', ''].join('\n'));
fs.writeFileSync(path.join(core, 'boards.txt'), [
  'menu.FlashMode=Flash Mode',
  'heltec_wifi_lora_32_V3.name=Heltec WiFi LoRa 32(V3)',
  'heltec_wifi_lora_32_V3.build.boot=qio',
  'heltec_wifi_lora_32_V3.build.flash_freq=80m',
  'heltec_wifi_lora_32_V3.build.psram_type=qspi',
  'heltec_wifi_lora_32_V3.build.memory_type={build.boot}_{build.psram_type}',
  'esp32c3.name=ESP32C3 Dev Module',
  'esp32c3.build.flash_freq=80m',
  'esp32c3.menu.FlashMode.qio=QIO',
  'esp32c3.menu.FlashMode.qio.build.boot=qio',
  'esp32c3.menu.FlashMode.dio=DIO',
  'esp32c3.menu.FlashMode.dio.build.boot=dio',
  'esp32.name=ESP32 Dev Module',
  'esp32.build.flash_freq=80m',
  'esp32.menu.FlashMode.qio=QIO',
  'esp32.menu.FlashMode.qio.build.boot=qio',
  'esp32.menu.FlashMode.dio=DIO',
  'esp32.menu.FlashMode.dio.build.boot=dio',
  'esp32.menu.FlashMode.qout=QOUT',
  'esp32.menu.FlashMode.qout.build.boot=qout',
  'esp32.menu.FlashMode.dout=DOUT',
  'esp32.menu.FlashMode.dout.build.boot=dout',
  'esp32s3.name=ESP32S3 Dev Module',
  'esp32s3.build.psram_type=qspi',
  'esp32s3.build.memory_type={build.boot}_{build.psram_type}',
  'esp32s3.menu.FlashMode.qio=QIO 80MHz',
  'esp32s3.menu.FlashMode.qio.build.boot=qio',
  'esp32s3.menu.FlashMode.qio.build.boot_freq=80m',
  'esp32s3.menu.FlashMode.qio120=QIO 120MHz',
  'esp32s3.menu.FlashMode.qio120.build.boot=qio',
  'esp32s3.menu.FlashMode.qio120.build.boot_freq=120m',
  'esp32s3.menu.FlashMode.dio=DIO 80MHz',
  'esp32s3.menu.FlashMode.dio.build.boot=dio',
  'esp32s3.menu.FlashMode.dio.build.boot_freq=80m',
  'esp32s3.menu.FlashMode.opi=OPI 80MHz',
  'esp32s3.menu.FlashMode.opi.build.boot=opi',
  'esp32s3.menu.FlashMode.opi.build.boot_freq=80m',
  'octal.name=Board mit Octal-Flash',
  'octal.build.memory_type=opi_opi',
  'fixedqio.name=Board mit festem memory_type',
  'fixedqio.build.memory_type=qio_opi',
  '',
].join('\n'));

const { flashModeProps, profileFlashMode } = await import('../src/packages.js');
const { profileYaml } = await import('../src/build.js');
type Def = import('../src/store.js').DeviceDef;
const def = (fqbn: string, options: Record<string, string> = {}, c = 'esp32:esp32@9.9.9') => ({ name: 'x', project: 'x', board: { core: c, fqbn, options } }) as unknown as Def;

test('ESP32 mit QIO-Libs: Build auf DIO umstellen (Boot + Libs)', async () => {
  assert.deepEqual(await flashModeProps(def('esp32:esp32:heltec_wifi_lora_32_V3')), ['build.boot=dio', 'build.memory_type=dio_qspi']);
  assert.deepEqual(await flashModeProps(def('esp32:esp32:esp32c3')), ['build.boot=dio', 'build.memory_type=dio_qspi']);
  // Menü: erste Option (QIO) wie die IDE, ausdrücklich QIO genauso
  assert.deepEqual(await flashModeProps(def('esp32:esp32:esp32s3')), ['build.boot=dio', 'build.memory_type=dio_qspi']);
  // fest eingetragenes qio_opi (PSRAM OPI): nur der Flash-Teil wird DIO
  assert.deepEqual(await flashModeProps(def('esp32:esp32:fixedqio')), ['build.boot=dio', 'build.memory_type=dio_opi']);
});

test('QIO 120 MHz: DIO-Bootloader gibt es nur bis 80 MHz', async () => {
  assert.deepEqual(await flashModeProps(def('esp32:esp32:esp32s3', { FlashMode: 'qio120' })), ['build.boot=dio', 'build.memory_type=dio_qspi', 'build.boot_freq=80m']);
});

test('Unverändert: schon DIO, Octal-Flash (OPI), andere Cores, unbekannter Core', async () => {
  assert.deepEqual(await flashModeProps(def('esp32:esp32:esp32s3', { FlashMode: 'dio' })), []);
  assert.deepEqual(await flashModeProps(def('esp32:esp32:esp32s3', { FlashMode: 'opi' })), []);
  assert.deepEqual(await flashModeProps(def('esp32:esp32:octal')), []);
  assert.deepEqual(await flashModeProps(def('esp8266:esp8266:nodemcuv2', {}, 'esp8266:esp8266@3.1.2')), []);
  assert.deepEqual(await flashModeProps(def('rp2040:rp2040:rpipico2', {}, 'rp2040:rp2040@5.6.1')), []);
  assert.deepEqual(await flashModeProps(def('esp32:esp32:esp32c3', {}, 'esp32:esp32@1.0.0')), []);  // Defs nicht geladen
});

// Abnahme-Nit 0.16: sketch.yaml (Build-Ordner, Arduino IDE / arduino-cli ohne App) baut ebenfalls DIO
const yamlOf = async (d: Def) => profileYaml(d, [], await profileFlashMode(d));
const prof = (fqbn: string, head: string[] = []) =>
  ['# Generated automatically by Sketchyard', ...head, 'profiles:', '  sketchyard:', `    fqbn: ${fqbn}`, '    platforms:', '      - platform: esp32:esp32 (9.9.9)'].join('\n');
const NOTE = [
  '# Note: Sketchyard builds this board in DIO mode (--build-property build.boot=dio and',
  '# build.memory_type=dio_...). Built from here without these, the firmware uses QIO and may',
  '# not start behind a DIO bootloader (e.g. after an OTA from ESPHome or Tasmota).',
];

test('sketch.yaml-Snapshot: S3, C3 und klassischer ESP32 mit FlashMode=dio in der FQBN', async () => {
  assert.ok((await yamlOf(def('esp32:esp32:esp32s3'))).startsWith(prof('esp32:esp32:esp32s3:FlashMode=dio')));
  assert.ok((await yamlOf(def('esp32:esp32:esp32c3'))).startsWith(prof('esp32:esp32:esp32c3:FlashMode=dio')));
  assert.ok((await yamlOf(def('esp32:esp32:esp32'))).startsWith(prof('esp32:esp32:esp32:FlashMode=dio')));
  // andere Optionen bleiben, FlashMode kommt dazu
  assert.ok((await yamlOf(def('esp32:esp32:esp32s3', { PSRAM: 'enabled' }))).startsWith(prof('esp32:esp32:esp32s3:PSRAM=enabled,FlashMode=dio')));
});

test('sketch.yaml: eigener FlashMode bleibt, Board ohne DIO-Menü bekommt Hinweis, OPI/andere Cores unverändert', async () => {
  assert.ok((await yamlOf(def('esp32:esp32:esp32s3', { FlashMode: 'qio120' }))).startsWith(prof('esp32:esp32:esp32s3:FlashMode=qio120', NOTE)));
  assert.ok((await yamlOf(def('esp32:esp32:heltec_wifi_lora_32_V3'))).startsWith(prof('esp32:esp32:heltec_wifi_lora_32_V3', NOTE)));
  assert.ok((await yamlOf(def('esp32:esp32:esp32s3', { FlashMode: 'dio' }))).startsWith(prof('esp32:esp32:esp32s3:FlashMode=dio')));
  assert.ok((await yamlOf(def('esp32:esp32:esp32s3', { FlashMode: 'opi' }))).startsWith(prof('esp32:esp32:esp32s3:FlashMode=opi')));
  assert.ok((await yamlOf(def('esp32:esp32:octal'))).startsWith(prof('esp32:esp32:octal')));
  assert.equal(await profileFlashMode(def('esp8266:esp8266:nodemcuv2', {}, 'esp8266:esp8266@3.1.2')), null);
});
