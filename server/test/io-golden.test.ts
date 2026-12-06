// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Golden-Tests der Pin-Tabelle (A22): alles, was aus den Bausteinen der Pin-Tabelle entsteht, muss
 * byte-gleich bleiben – erzeugtes sketchyard_io.h, Bibliotheken, Pins je Zeile, Prüfmeldungen (DE/EN),
 * Strukturfehler, HA-Entitäten. Für alle Arten, alle Beispiele und alle Hardware-Profile.
 *
 * Neu schreiben (nur wenn sich das Ergebnis absichtlich ändert):
 *   $env:UPDATE_GOLDEN=1; npx tsx --import ./test/lang-de.ts --test test/io-golden.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-golden-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const io = await import('../src/io.js');
const iotable = await import('../src/iotable.js');
const ex = await import('../src/examples.js');
const { listProfiles } = await import('../src/profiles.js');
const { setBackgroundLang, withLang } = await import('../src/i18n.js');
const { projectDir } = await import('../src/store.js');
type IoItem = import('../src/io.js').IoItem;
type DeviceDef = import('../src/store.js').DeviceDef;

const GOLDEN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const LANGS = ['de', 'en'] as const;

function golden(name: string, text: string) {
  const f = path.join(GOLDEN, name);
  if (UPDATE) {
    fs.mkdirSync(GOLDEN, { recursive: true });
    fs.writeFileSync(f, text);
    return;
  }
  const want = fs.readFileSync(f, 'utf8');
  if (want === text) return;
  // erste abweichende Zeile zeigen (Datei ist groß)
  const a = want.split('\n'), b = text.split('\n');
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  assert.fail(`${name}: Zeile ${i + 1} weicht ab\n  erwartet: ${a[i] ?? '(Ende)'}\n  jetzt:    ${b[i] ?? '(Ende)'}`);
}

/** Boards je Pin-Familie: [chip, Board-ID, FQBN] */
const BOARDS: [string, string, string][] = [
  ['esp32', 'esp32', 'esp32:esp32:esp32'],
  ['esp32c3', 'nologo_esp32c3_super_mini', 'esp32:esp32:nologo_esp32c3_super_mini'],
  ['esp32s3', 'heltec_wifi_lora_32_V3', 'esp32:esp32:heltec_wifi_lora_32_V3'],
  ['esp8266', 'nodemcuv2', 'esp8266:esp8266:nodemcuv2'],
  ['rp2040', 'rpipico', 'rp2040:rp2040:rpipico'],
  ['rp2350', 'wiznet_5500_evb_pico2', 'rp2040:rp2040:wiznet_5500_evb_pico2'],
  ['atmega328p', 'nano', 'arduino:avr:nano'],
  ['atmega2560', 'mega', 'arduino:avr:mega'],
];

const def = (fqbn = 'esp32:esp32:esp32', name = 'golden') => ({ name, project: 'p', board: { core: 'x@1', fqbn } }) as DeviceDef;

/** Jede Art mit Standardwerten */
const MIN: IoItem[] = [
  { name: 'IN1', pin: 4, type: 'input' },
  { name: 'BTN1', pin: 5, type: 'button' },
  { name: 'OUT1', pin: 12, type: 'output' },
  { name: 'REL1', pin: 13, type: 'relay' },
  { name: 'PWM1', pin: 14, type: 'pwm' },
  { name: 'ANA1', pin: 34, type: 'analog' },
  { name: 'CNT1', pin: 18, type: 'pulse' },
  { name: 'TEMP1', pin: 19, type: 'ds18b20' },
  { name: 'DHT1', pin: 23, type: 'dht22' },
  { name: 'BME1', pin: 21, pin2: 22, type: 'bme280' },
  { name: 'BMP1', pin: 21, pin2: 22, type: 'bmp280', address: 0x77 },
  { name: 'SHT1', pin: 21, pin2: 22, type: 'sht3x' },
  { name: 'PWR1', pin: 25, type: 'power' },
  { name: 'BAT1', pin: 35, type: 'battery' },
  { name: 'GPS1', pin: 16, type: 'gnss' },
  { name: 'TFT1', pin: 15, type: 'st7735', pins: { dc: 2, sclk: 26, mosi: 27 } },
  { name: 'OLED1', pin: 21, pin2: 22, type: 'ssd1306', address: 0x3d },
];
/** Jede Art mit allen Optionen, HA an */
const FULL: IoItem[] = [
  { name: 'IN_FULL', pin: 4, type: 'input', pull: 'down', invert: false, debounce_ms: 50, ha: true, label: 'Tür "Keller"', device_class: 'door', icon: 'mdi:door' },
  { name: 'BTN_FULL', pin: 5, type: 'button', pull: 'none', invert: true, debounce_ms: 20, long_ms: 800, multi_ms: 300, ha: true, label: 'Taster' },
  { name: 'OUT_FULL', pin: 12, type: 'output', active: 'high', start: 'restore', max_on_s: 1.5, ha: true, icon: 'mdi:valve' },
  { name: 'REL_A', pin: 13, type: 'relay', start: 'on', interlock: 'REL_B', pause_ms: 800, max_on_s: 600, ha: true, label: 'Rollo auf' },
  { name: 'REL_B', pin: 33, type: 'relay', pause_ms: 1200, ha: true },
  { name: 'PWM_FULL', pin: 14, type: 'pwm', active: 'high', freq: 5000, start: 'restore', ha: true, ha_as: 'light' },
  { name: 'PWM_NUM', pin: 32, type: 'pwm', ha: true, ha_as: 'number' },
  { name: 'ANA_FULL', pin: 34, type: 'analog', scale: [0, 4095, 0.5, 100], filter: 0.25, interval_ms: 500, unit: '%', precision: 1, ha: true, device_class: 'moisture' },
  { name: 'CNT_FULL', pin: 18, type: 'pulse', pull: 'down', invert: false, lockout_ms: 5, per_unit: 1000.5, unit: 'kWh', precision: 3, keep: true, save_min: 0, ha: true },
  { name: 'CNT_NOKEEP', pin: 17, type: 'pulse', keep: false, per_unit: 10 },
  { name: 'TEMP_ROM', pin: 19, type: 'ds18b20', rom: '28ff641e8316034a', offset: -0.5, precision: 2, interval_ms: 5000, ha: true, icon: 'mdi:thermometer' },
  { name: 'TEMP_IDX', pin: 19, type: 'ds18b20', index: 1, ha: true, label: 'Vorlauf' },
  { name: 'DHT_FULL', pin: 23, type: 'dht22', interval_ms: 3000, offset: 1, ha: true },
  { name: 'BME_FULL', pin: 21, pin2: 22, type: 'bme280', address: 0x77, interval_ms: 2000, precision: 1, ha: true, label: 'Klima' },
  { name: 'BMP_FULL', pin: 26, pin2: 27, type: 'bmp280', ha: true },
  { name: 'SHT_FULL', pin: 26, pin2: 27, type: 'sht3x', address: 0x45, ha: true, icon: 'mdi:water' },
  { name: 'PWR_FULL', pin: 25, type: 'power', active: 'low', start: 'off', settle_ms: 100, ha: true },
  { name: 'BAT_FULL', pin: 35, pin2: 2, type: 'battery', active: 'low', factor: 4.9, interval_ms: 30000, ha: true, label: 'Akku' },
  { name: 'GPS_FULL', pin: 16, pin2: 15, type: 'gnss', baud: 115200, power: 'PWR_FULL', pins: { rst: 0 }, active: 'low', interval_ms: 1000, ha: true, icon: 'mdi:map' },
  { name: 'TFT_FULL', pin: 3, type: 'st7735', pins: { dc: 1, rst: 10, sclk: 11, mosi: 9, bl: 8 }, panel: 'greentab128', rotation: 2, text_size: 1, power: 'PWR_FULL', button: 'BTN_FULL' },
  { name: 'OLED_FULL', pin: 21, pin2: 22, type: 'ssd1306', pins: { rst: 39 }, width: 128, height: 32, text_size: 2, rotation: 3, power: 'PWR_FULL', button: 'BTN_FULL', ha: true },
  { name: 'RETURN', pin: 36, type: 'input', ha: true, override: true },
];
/** RP2040: I2C-Paare auf beiden Controllern */
const RP_I2C: IoItem[] = [
  { name: 'BME_A', pin: 4, pin2: 5, type: 'bme280', ha: true },
  { name: 'SHT_B', pin: 2, pin2: 3, type: 'sht3x', ha: true },
  { name: 'BAD', pin: 3, pin2: 4, type: 'bmp280' },
];
const TABLES: Record<string, IoItem[]> = { min: MIN, full: FULL, 'rp-i2c': RP_I2C, empty: [] };
const fmtIssues = (l: { row: number; level: string; code: string; text: string }[]) => l.map((i) => `    ${i.row} ${i.level} ${i.code}: ${i.text}`).join('\n') || '    (keine)';

function block(title: string, items: IoItem[], chip: string, board: string, fqbn: string, ctxExtra: Partial<import('../src/io.js').IoContext> = {}): string {
  const out: string[] = [`=== ${title} @ ${chip}/${board}`];
  const bp = io.boardPins(chip, board);
  out.push(`  libs: ${io.ioLibs(items).join(' | ')}`);
  out.push(`  missing(libs=[OneWire@1.0.0]): ${iotable.missingIoLibs({ ...def(fqbn), libraries: ['OneWire@1.0.0'] } as DeviceDef, items).join(' | ')}`);
  for (const [i, it] of items.entries()) out.push(`  pins[${i}] ${it.name}: ${JSON.stringify(io.rowPins(it))}`);
  for (const l of LANGS) {
    setBackgroundLang(l);
    withLang(l, () => {
      for (const ctx of [{ ha: true, wifi: true }, { ha: false, wifi: false, ethernetCs: 17, buses: new Set(['Wire', 'SPI', 'Serial1']) }]) {
        out.push(`  issues ${l} ${JSON.stringify({ ...ctx, buses: ctx.buses ? [...ctx.buses] : undefined })}:`);
        out.push(fmtIssues(io.checkIo(items, { board: bp, ...ctx, ...ctxExtra })));
      }
      for (const [withLib, ha] of [[true, true], [true, false], [false, true]] as const) {
        out.push(`  header ${l} withLib=${withLib} ha=${ha}:`);
        out.push(io.ioHeader(def(fqbn), items, { withLib, ha, boardTitle: bp?.title, family: bp?.family }));
      }
      for (const it of items) {
        const ents = io.rowEntities(it);
        if (ents.length) out.push(`  entities ${l} ${it.name}: ${JSON.stringify(ents)}`);
      }
    });
  }
  setBackgroundLang('de');
  return out.join('\n');
}

test('Golden: alle Arten (Standard + alle Optionen) auf allen Pin-Familien', () => {
  const parts: string[] = [];
  for (const [name, items] of Object.entries(TABLES)) for (const [chip, board, fqbn] of BOARDS) parts.push(block(name, items, chip, board, fqbn));
  // Hardware-Profil-Kontext: fest verbaute Pins, vorbelegte Zeilen
  parts.push(block('full+fixed', FULL, 'esp32', 'esp32', 'esp32:esp32:esp32', { fixed: { 4: 'LED', 36: 'Funk' }, profileRows: [{ pin: 5, type: 'button' }] }));
  golden('io-types.txt', parts.join('\n') + '\n');
});

test('Golden: Beispiele (Pin-Tabelle je Familie)', async () => {
  const parts: string[] = [];
  for (const m of await ex.listExamples()) {
    for (const [chip, board, fqbn] of BOARDS) {
      const fam = io.boardPins(chip, board)?.family ?? chip;
      const items = ex.exampleIo(m, fam);
      if (items === null) {
        parts.push(`=== example ${m.id} @ ${fam}: keine Pins`);
        continue;
      }
      if (!items.length) continue;
      parts.push(block(`example ${m.id}`, items, chip, board, fqbn));
    }
  }
  golden('io-examples.txt', parts.join('\n') + '\n');
});

test('Golden: Hardware-Profile', () => {
  const parts: string[] = [];
  for (const p of listProfiles()) {
    const board = p.fqbn.split(':')[2];
    parts.push(
      block(`profile ${p.id}`, p.io, p.chip, board, p.fqbn, {
        fixed: p.fixed,
        profileRows: p.io.flatMap((r) => io.rowPins(r).map((x) => ({ pin: x.gpio, type: r.type }))),
      }),
    );
  }
  golden('io-profiles.txt', parts.join('\n') + '\n');
});

/** Strukturprüfung: jede Meldung von validateIo (DE/EN) */
const BAD: unknown[] = [
  {},
  'x',
  [null],
  [{ name: 'x', pin: 1, type: 'input' }],
  [{ name: 'HIGH', pin: 1, type: 'input' }],
  [{ name: 'PUMPE', pin: 1, type: 'input' }],
  [{ name: 'A', pin: 1, type: 'input' }, { name: 'A', pin: 2, type: 'input' }],
  [{ name: 'A', pin: 100, type: 'input' }],
  [{ name: 'A', pin: 1.5, type: 'input' }],
  [{ name: 'A', pin: 1, type: 'relais' }],
  [{ name: 'A', pin: 1, type: 'input', pull: 'hoch' }],
  [{ name: 'A', pin: 1, type: 'relay', active: 'mid' }],
  [{ name: 'A', pin: 1, type: 'relay', start: 'maybe' }],
  [{ name: 'A', pin: 1, type: 'pwm', ha_as: 'fan' }],
  ...(['debounce_ms', 'long_ms', 'multi_ms', 'pause_ms', 'max_on_s', 'freq', 'filter', 'interval_ms', 'precision', 'per_unit', 'lockout_ms', 'save_min', 'offset', 'index', 'settle_ms', 'factor', 'baud', 'rotation', 'text_size', 'width', 'height'] as const).flatMap((k) => [
    [{ name: 'A', pin: 1, type: 'input', [k]: -1e12 }],
    [{ name: 'A', pin: 1, type: 'input', [k]: 1e12 }],
    [{ name: 'A', pin: 1, type: 'input', [k]: 'x' }],
  ]),
  [{ name: 'A', pin: 1, type: 'ds18b20', index: 1.5 }],
  [{ name: 'A', pin: 1, type: 'ds18b20', rom: '28FF' }],
  [{ name: 'A', pin: 1, type: 'bme280' }],
  [{ name: 'A', pin: 1, pin2: 1, type: 'bme280' }],
  [{ name: 'A', pin: 1, pin2: 2, type: 'bme280', address: 0x44 }],
  [{ name: 'A', pin: 1, pin2: 2, type: 'ssd1306', address: 0x76 }],
  [{ name: 'A', pin: 1, type: 'pulse', keep: 'ja' }],
  [{ name: 'A', pin: 1, type: 'analog', scale: [0, 1] }],
  [{ name: 'A', pin: 1, type: 'input', ha: 1 }],
  [{ name: 'A', pin: 1, type: 'input', override: 'x' }],
  [{ name: 'A', pin: 1, type: 'input', invert: 'x' }],
  ...(['rotation', 'text_size', 'width', 'height', 'baud', 'settle_ms'] as const).map((k) => [{ name: 'A', pin: 1, type: 'input', [k]: 10.5 }]),
  [{ name: 'A', pin: 1, type: 'st7735', panel: 'bluetab' }],
  [{ name: 'A', pin: 1, type: 'battery', pin2: 200 }],
  [{ name: 'A', pin: 1, type: 'gnss', pin2: -1 }],
  [{ name: 'A', pin: 1, type: 'st7735', pins: [] }],
  [{ name: 'A', pin: 1, type: 'st7735', pins: { foo: 1 } }],
  [{ name: 'A', pin: 1, type: 'gnss', pins: { dc: 1 } }],
  [{ name: 'A', pin: 1, type: 'st7735', pins: { dc: 1.5 } }],
  [{ name: 'A', pin: 1, type: 'gnss', power: '' }],
  [{ name: 'A', pin: 1, type: 'input', label: 'a"b' }],
  [{ name: 'A', pin: 1, type: 'input', unit: 'x'.repeat(65) }],
  [{ name: 'A', pin: 1, type: 'input', device_class: 'a\\b' }],
  [{ name: 'A', pin: 1, type: 'input', icon: 'a\nb' }],
  [{ name: 'A_T', pin: 1, type: 'input' }, { name: 'A', pin: 2, type: 'dht22' }],
  [{ name: 'A', pin: 1, type: 'input', power: 'P' }],
  [{ name: 'A', pin: 1, type: 'gnss', power: 'P' }],
  [{ name: 'A', pin: 1, type: 'gnss', power: 'B' }, { name: 'B', pin: 2, type: 'button' }],
  [{ name: 'A', pin: 1, type: 'ssd1306', pin2: 2, button: 'P' }, { name: 'P', pin: 3, type: 'power' }],
  [{ name: 'A', pin: 1, type: 'relay', interlock: 'Y' }],
  [{ name: 'A', pin: 1, type: 'relay', interlock: 'A' }],
  [{ name: 'A', pin: 1, type: 'relay', interlock: 'Y' }, { name: 'Y', pin: 3, type: 'input' }],
  [{ name: 'X', pin: 2, type: 'relay', interlock: 'Y' }, { name: 'Y', pin: 3, type: 'relay', interlock: 'Z' }, { name: 'Z', pin: 4, type: 'relay' }],
  [{ name: 'X', pin: 2, type: 'relay', interlock: 'Y' }, { name: 'Y', pin: 3, type: 'relay' }, { name: 'Z', pin: 4, type: 'relay', interlock: 'Y' }],
  [{ name: 'X', pin: 2, type: 'relay', start: 'on', interlock: 'Y' }, { name: 'Y', pin: 3, type: 'relay', start: 'on' }],
  MIN,
  FULL,
];

test('Golden: Strukturprüfung validateIo (alle Meldungen)', () => {
  const out: string[] = [];
  for (const l of LANGS)
    withLang(l, () => {
      BAD.forEach((v, i) => {
        let r = 'ok';
        try {
          io.validateIo(v, ['PUMPE']);
        } catch (e) {
          r = (e as Error).message;
        }
        out.push(`${l} ${i}: ${r}`);
      });
      for (const n of ['A', 'RELAIS_PUMPE', 'relais', '1A', 'A0', 'D5', 'B101', 'T1', 'SY_X', 'GPIO_NUM_4', 'NULL', 'X'.repeat(33), 'X'.repeat(32)]) out.push(`${l} name ${n}: ${io.checkIoName(n) ?? 'ok'}`);
    });
  golden('io-validate.txt', out.join('\n') + '\n');
});

test('Golden: Arten, Texte, Hilfswerte', () => {
  const out: string[] = [];
  out.push(`IO_TYPES ${JSON.stringify(io.IO_TYPES)}`);
  out.push(`SENSOR_TYPES ${JSON.stringify(io.SENSOR_TYPES)}`);
  out.push(`I2C_TYPES ${JSON.stringify(io.I2C_TYPES)}`);
  out.push(`DISPLAY_TYPES ${JSON.stringify(io.DISPLAY_TYPES)}`);
  out.push(`OUTPUT_TYPES ${JSON.stringify(io.OUTPUT_TYPES)}`);
  out.push(`INPUT_TYPES ${JSON.stringify(io.INPUT_TYPES)}`);
  out.push(`SENSOR_VALUES ${JSON.stringify(io.SENSOR_VALUES)}`);
  out.push(`I2C_ADDR ${JSON.stringify(io.I2C_ADDR)}`);
  out.push(`ST7735_PANELS ${JSON.stringify(io.ST7735_PANELS)}`);
  out.push(`EXTRA_PINS ${JSON.stringify(io.EXTRA_PINS)}`);
  out.push(`SENSOR_LIBS ${JSON.stringify(io.SENSOR_LIBS)}`);
  out.push(`IO_MIN_LIB ${iotable.IO_MIN_LIB}`);
  for (const t of io.IO_TYPES) out.push(`text ${t}: ${io.ioTypeText(t)}`);
  for (const n of ['RETURN', 'CLASS', 'PUMPE_1', 'A']) out.push(`key ${n}: ${io.haKey(n)} ${io.haVar(io.haKey(n))} ${io.defaultLabel(n)}`);
  golden('io-types-meta.txt', out.join('\n') + '\n');
});

test('Golden: nicht mehr gebrauchte Sensor-Bibliotheken (eigener Code bindet den Header ein)', async () => {
  const out: string[] = [];
  const all = io.ioLibs(MIN);
  const d = { ...def(), project: 'golden-libs', libraries: [...all, 'OneWire@9.9.9'] } as DeviceDef;
  const dir = projectDir(d.project);
  fs.mkdirSync(dir, { recursive: true });
  for (const h of ['', 'OneWire.h', 'DallasTemperature.h', 'DHT.h', 'Adafruit_Sensor.h', 'Adafruit_BME280.h', 'Adafruit_BMP280.h', 'Adafruit_SHT31.h', 'Adafruit_I2CDevice.h', 'Adafruit_ST7735.h', 'Adafruit_GFX.h', 'Adafruit_SSD1306.h']) {
    fs.writeFileSync(path.join(dir, 'golden-libs.ino'), h ? `#include <${h}>\nvoid setup(){}\nvoid loop(){}\n` : 'void setup(){}\n');
    out.push(`include ${h || '-'}: ${(await iotable.unusedIoLibs(d, MIN, [])).join(' | ')}`);
  }
  golden('io-unused-libs.txt', out.join('\n') + '\n');
});
