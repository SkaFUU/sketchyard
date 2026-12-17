// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardPins, checkIo, checkIoName, i2cBuses, ioHeader, ioLibs, usedBuses, validateIo, type IoItem } from '../src/io.js';
import type { DeviceDef } from '../src/store.js';
import { setBackgroundLang } from '../src/i18n.js';

const def = { name: 'test', project: 'p', board: { core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico2' } } as DeviceDef;
const codes = (items: IoItem[], ctx: Parameters<typeof checkIo>[1]) => checkIo(items, ctx).map((i) => `${i.row}:${i.level}:${i.code}`);

test('Pin-Tabelle: Namen wie in der Symboltabelle, keine Arduino-Namen', () => {
  assert.equal(checkIoName('RELAIS_PUMPE'), null);
  assert.ok(checkIoName('relais'));
  assert.ok(checkIoName('1RELAIS'));
  for (const n of ['HIGH', 'LED_BUILTIN', 'A0', 'D5', 'B101', 'SDA', 'SY_TEST', 'PIN_LED', 'GPIO_NUM_4']) assert.ok(checkIoName(n), n);
  assert.ok(checkIoName('FW_VERSION'));
  assert.ok(checkIoName('PUMPE', ['PUMPE']), 'Kollision mit defines');
});

test('Pin-Tabelle: Struktur und Verriegelung', () => {
  validateIo([{ name: 'A_AUF', pin: 2, type: 'relay', interlock: 'A_AB' }, { name: 'A_AB', pin: 3, type: 'relay' }]);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'relais' }]), /type/);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'relay' }, { name: 'X', pin: 3, type: 'relay' }]), /doppelt/);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'relay', interlock: 'Y' }]), /gibt es nicht/);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'relay', interlock: 'Y' }, { name: 'Y', pin: 3, type: 'input' }]), /Ausgängen/);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'relay', interlock: 'Y' }, { name: 'Y', pin: 3, type: 'relay', interlock: 'Z' }, { name: 'Z', pin: 4, type: 'relay' }]), /verriegelt/);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'relay', start: 'on', interlock: 'Y' }, { name: 'Y', pin: 3, type: 'relay', start: 'on' }]), /beide/);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'analog', scale: [0, 1] }]), /scale/);
  assert.throws(() => validateIo([{ name: 'X', pin: 2, type: 'relay', label: 'a"b' }]), /Text/);
  assert.throws(() => validateIo({}), /Liste/);
});

test('Pin-Daten: Familien und Varianten', () => {
  const pico2 = boardPins('rp2350', 'wiznet_5500_evb_pico2')!;
  assert.equal(pico2.family, 'rp2350');
  assert.equal(pico2.pins.find((p) => p.gpio === 17)!.onboard, 'W5500 CS');
  assert.match(pico2.pins.find((p) => p.gpio === 24)!.error!, /intern/);
  const node = boardPins('esp8266', 'nodemcuv2')!;
  assert.equal(node.pins.find((p) => p.gpio === 5)!.label, 'D1 (GPIO5)');
  assert.ok(!node.pins.find((p) => p.gpio === 16)!.caps.includes('irq'));
  assert.ok(node.pins.find((p) => p.gpio === 17)!.caps.includes('adc'));
  assert.equal(boardPins('esp32c6', 'esp32c6'), null);
});

test('Pin-Daten 0.8.1: ESP32-S3 (oktaler PSRAM, USB, Strapping) und AVR (Nano, Uno, Mega)', () => {
  const codesOf = (items: IoItem[], board: ReturnType<typeof boardPins>, wifi = false) => checkIo(items, { board, wifi }).map((x) => `${x.row}:${x.level}:${x.code}`);
  // S3: GPIO35 frei bei Modulen ohne oktalen Speicher (Hinweis), Fehler bei PSRAM/Flash „OPI“
  const s3 = boardPins('esp32s3', 'esp32s3')!;
  const s3opi = boardPins('esp32s3', 'esp32s3', { PSRAM: 'opi' })!;
  const r35: IoItem[] = [{ name: 'R', pin: 35, type: 'relay' }];
  assert.deepEqual(codesOf(r35, s3), ['0:warn:pinwarn']);
  assert.deepEqual(codesOf(r35, s3opi), ['0:error:internal']);
  assert.deepEqual(codesOf(r35, boardPins('esp32s3', 'esp32s3', { FlashMode: 'opi' })), ['0:error:internal']);
  assert.ok(codesOf([{ name: 'U', pin: 19, type: 'input' }], s3).includes('0:warn:pinwarn'), 'USB D−');
  assert.ok(codesOf([{ name: 'B', pin: 0, type: 'input' }], s3).includes('0:warn:strap'));
  assert.deepEqual(codesOf([{ name: 'X', pin: 27, type: 'input' }], s3), ['0:error:internal']);
  assert.deepEqual(codesOf([{ name: 'X', pin: 23, type: 'input' }], s3), ['0:error:nopin']);
  assert.deepEqual(codesOf([{ name: 'A', pin: 12, type: 'analog' }], s3, true), ['0:error:adc2']);
  assert.deepEqual(codesOf([{ name: 'A', pin: 4, type: 'analog' }], s3, true), []);
  // zwei I2C-Busse wie beim ESP32
  assert.deepEqual(codesOf([{ name: 'S1', pin: 8, pin2: 9, type: 'bme280' }, { name: 'S2', pin: 1, pin2: 2, type: 'sht3x' }], s3), []);
  // Nano: PWM nur an 3/5/6/9/10/11, Impulse nur an D2/D3, kein Pull-down, A6/A7 nur analog, I2C fest an A4/A5
  const nano = boardPins('atmega328p', 'nano')!;
  assert.equal(nano.family, 'avr328');
  assert.equal(nano.layouts[0]?.id, 'nano');
  assert.deepEqual(codesOf([{ name: 'P', pin: 4, type: 'pwm' }], nano), ['0:error:noout']);
  assert.deepEqual(codesOf([{ name: 'P', pin: 9, type: 'pwm' }], nano), []);
  assert.deepEqual(codesOf([{ name: 'Z', pin: 4, type: 'pulse' }], nano), ['0:error:noirq']);
  assert.deepEqual(codesOf([{ name: 'Z', pin: 2, type: 'pulse' }], nano), []);
  assert.deepEqual(codesOf([{ name: 'I', pin: 5, type: 'input', pull: 'down' }], nano), ['0:error:nopd']);
  assert.deepEqual(codesOf([{ name: 'I', pin: 20, type: 'input' }], nano), ['0:error:noin']);
  assert.deepEqual(codesOf([{ name: 'A', pin: 21, type: 'analog' }], nano), []);
  assert.deepEqual(codesOf([{ name: 'A', pin: 5, type: 'analog' }], nano), ['0:error:noadc']);
  assert.deepEqual(codesOf([{ name: 'S', pin: 18, pin2: 19, type: 'bme280' }], nano), ['0:warn:avrnolib']);
  const i2c = checkIo([{ name: 'S', pin: 4, pin2: 5, type: 'bme280' }], { board: nano });
  assert.ok(i2c.some((x) => x.code === 'i2cpins' && /A4\/SCL A5|SDA A4/.test(x.text)), JSON.stringify(i2c));
  // Uno: gleicher Chip, ohne A6/A7, kein Nano-Bild vorgeschlagen
  const uno = boardPins('atmega328p', 'uno')!;
  assert.deepEqual(codesOf([{ name: 'A', pin: 20, type: 'analog' }], uno), ['0:error:internal']);
  assert.deepEqual(uno.suggest, []);
  assert.equal(uno.layouts.length, 0);
  // Mega: PWM D44–46, Impulse D18–21, I2C D20/D21
  const mega = boardPins('atmega2560', 'mega')!;
  assert.equal(mega.family, 'avr2560');
  assert.deepEqual(codesOf([{ name: 'P', pin: 45, type: 'pwm' }], mega), []);
  assert.deepEqual(codesOf([{ name: 'P', pin: 30, type: 'pwm' }], mega), ['0:error:noout']);
  assert.deepEqual(codesOf([{ name: 'Z', pin: 19, type: 'pulse' }], mega), []);
  assert.deepEqual(codesOf([{ name: 'S', pin: 20, pin2: 21, type: 'sht3x' }], mega), ['0:warn:avrnolib']);
  assert.deepEqual(codesOf([{ name: 'A', pin: 69, type: 'analog' }], mega), []);
});

test('Prüfung: RP2350 (W5500-EVB-Pico2) mit Ethernet', () => {
  const board = boardPins('rp2350', 'wiznet_5500_evb_pico2');
  const items: IoItem[] = [
    { name: 'RELAIS', pin: 15, type: 'relay' },
    { name: 'CS', pin: 17, type: 'output' }, // W5500 CS
    { name: 'TASTER', pin: 14, type: 'button', pull: 'down' }, // Erratum E9
    { name: 'DRUCK', pin: 26, type: 'analog' },
    { name: 'FALSCH', pin: 5, type: 'analog' }, // kein ADC
    { name: 'INTERN', pin: 24, type: 'input' },
    { name: 'NIX', pin: 40, type: 'input' },
    { name: 'DOPPELT', pin: 15, type: 'input' },
  ];
  const c = codes(items, { board, ethernetCs: 17, ha: true });
  assert.deepEqual(c.filter((x) => x.startsWith('0:')), ['0:error:double'], 'GP15 Relais ok – nur doppelt belegt');
  assert.ok(c.includes('1:error:network'));
  assert.ok(c.includes('2:warn:pd-erratum'));
  assert.ok(!c.some((x) => x.startsWith('3:')), 'GP26 Analog ok');
  assert.ok(c.includes('4:error:noadc'));
  assert.ok(c.includes('5:error:internal'));
  assert.ok(c.includes('6:error:nopin'));
  assert.ok(c.includes('0:error:double') && c.includes('7:error:double'));
  // ohne Ethernet-Baustein: nur Hinweis „fest verbunden“
  assert.ok(codes([{ name: 'CS', pin: 17, type: 'output' }], { board }).includes('0:warn:onboard'));
});

test('Prüfung: ESP32-C3 und ESP32 (Strapping, ADC2, Flash, nur-Eingang)', () => {
  const c3 = boardPins('esp32c3', 'esp32c3');
  const c = codes(
    [
      { name: 'BOOT', pin: 9, type: 'button' },
      { name: 'FLASH', pin: 12, type: 'output' },
      { name: 'ADC2', pin: 5, type: 'analog' },
      { name: 'USB', pin: 19, type: 'output' },
    ],
    { board: c3, wifi: true },
  );
  assert.ok(c.includes('0:warn:strap'));
  assert.ok(c.includes('1:error:internal'));
  assert.ok(c.includes('2:error:adc2'), 'ADC2 mit WLAN = Fehler');
  assert.ok(c.includes('3:warn:pinwarn'));
  const e32 = boardPins('esp32', 'esp32');
  const d = codes(
    [
      { name: 'NUR_EIN', pin: 34, type: 'output' },
      { name: 'NUR_EIN2', pin: 35, type: 'input' }, // Pull-up Standard → geht nicht
      { name: 'OK_EIN', pin: 36, type: 'input', pull: 'none' },
      { name: 'MTDI', pin: 12, type: 'relay' },
    ],
    { board: e32, wifi: true },
  );
  assert.ok(d.includes('0:error:noout'));
  assert.ok(d.includes('1:error:nopu'));
  assert.ok(!d.some((x) => x.startsWith('2:')));
  assert.ok(d.includes('3:warn:strap'));
});

test('Prüfung: ESP8266, Bus im Code, HA ohne Baustein, PWM-Frequenz', () => {
  const b = boardPins('esp8266', 'nodemcuv2');
  const c = codes(
    [
      { name: 'IMPULS', pin: 16, type: 'pulse' }, // kein Interrupt
      { name: 'SDA_EIN', pin: 4, type: 'input', ha: true },
      { name: 'L1', pin: 12, type: 'pwm', freq: 1000 },
      { name: 'L2', pin: 13, type: 'pwm', freq: 200 },
      { name: 'D8', pin: 15, type: 'input' }, // Name reserviert, aber Prüfung: Strapping + Pull-up
    ],
    { board: b, ha: false, buses: usedBuses(['void setup(){ Wire.begin(); }']) },
  );
  assert.ok(c.includes('0:error:nopu') || c.includes('0:error:noirq'));
  assert.ok(c.includes('1:warn:bus'));
  assert.ok(c.includes('1:warn:noha'));
  assert.ok(c.includes('-1:warn:pwmfreq'));
  assert.ok(c.includes('4:warn:strap'));
  assert.deepEqual([...usedBuses(['Serial1.begin(9600);', 'SPI.begin();'])].sort(), ['SPI', 'Serial1']);
  // unbekanntes Board
  assert.deepEqual(codes([{ name: 'X', pin: 2, type: 'input' }], { board: null }), ['-1:error:board']);
});

test('sketchyard_io.h: Konstanten, Objekte, Verriegelung, HA', () => {
  const items: IoItem[] = [
    { name: 'TASTER', pin: 14, type: 'button', ha: true, label: 'Taster Tür' },
    { name: 'AUF', pin: 2, type: 'relay', interlock: 'AB', pause_ms: 800, max_on_s: 60, ha: true },
    { name: 'AB', pin: 3, type: 'relay', active: 'high', start: 'restore' },
    { name: 'DRUCK', pin: 26, type: 'analog', scale: [0, 4095, 0, 10], unit: 'bar', precision: 2, ha: true },
    { name: 'LICHT', pin: 6, type: 'pwm', ha: true, ha_as: 'light', freq: 500 },
    { name: 'ZAEHLER', pin: 7, type: 'pulse', per_unit: 1000, unit: 'kWh', ha: true, device_class: 'energy' },
  ];
  const h = ioHeader(def, items, { withLib: true, ha: true });
  assert.match(h, /#include <SketchyardIO.h>/);
  assert.match(h, /static constexpr uint8_t TASTER\s+= 14;/);
  assert.match(h, /SyButton TASTER\{14, SyPull::Up, true, 30, 500, 400\};/);
  assert.match(h, /SyRelay AUF\{2, false, SyStart::Off\};/);
  assert.match(h, /SyRelay AB\{3, true, SyStart::Restore\};/);
  assert.match(h, /AUF\.interlock\(AB, 800\);/);
  assert.equal(h.match(/interlock\(/g)!.length, 1, 'Verriegelung nur einmal (gilt für beide)');
  assert.match(h, /AUF\.setMaxOn\(60000UL\);/);
  assert.match(h, /SyAnalog DRUCK\{26, 0, 4095, 0, 10, 0, 200\};/);
  assert.match(h, /SyPwm LICHT\{6, false, 500, SyStart::Off\};/);
  assert.match(h, /HaLight licht\{"licht", HaLight::Brightness\};/);
  assert.match(h, /HaButtonEvent taster\{"taster"\};/);
  assert.match(h, /ha\.taster\.setName\("Taster Tür"\);/);
  assert.match(h, /ha\.zaehler\.setDeviceClass\("energy"\);/);
  assert.match(h, /ha\.druck\.setUnit\("bar"\);/);
  assert.ok(!/HaSwitch ab\b/.test(h), 'AB ohne HA-Haken');
  assert.match(h, /inline SyIoTable io;/);
  assert.match(h, /ZAEHLER\.setKeep\("zaehler", 10\);/, 'Impulszähler standardmäßig neustartfest');
  assert.ok(!ioHeader(def, [{ name: 'Z', pin: 7, type: 'pulse', keep: false }], { withLib: true, ha: false }).includes('setKeep'));
  // ohne Baustein ha: keine HA-Objekte
  assert.ok(!ioHeader(def, items, { withLib: true, ha: false }).includes('#if SY_HA'));
  // Board ohne Bibliothek: nur Konstanten
  const raw = ioHeader(def, items, { withLib: false, ha: false });
  assert.match(raw, /static constexpr uint8_t AUF/);
  assert.ok(!raw.includes('SyIoTable'));
});

test('C++-Schlüsselwort als Name (RETURN, NEW): HA-Objekt return_, Entitäts-ID bleibt return', () => {
  const items: IoItem[] = [
    { name: 'RETURN', pin: 4, type: 'ds18b20', ha: true },
    { name: 'NEW', pin: 5, type: 'relay', ha: true },
  ];
  const h = ioHeader(def, items, { withLib: true, ha: true });
  assert.match(h, /HaSensor return_\{"return"\};/);
  assert.match(h, /RETURN\.\w+\(ha\.return_\);/);
  assert.match(h, /HaSwitch new_\{"new"\};/);
  assert.match(h, /NEW\.attach\(ha\.new_\);/);
  assert.ok(!/ha\.return\b(?!_)/.test(h) && !/ha\.new\b(?!_)/.test(h));
});

test('Sensoren: Struktur, HA-Schlüssel, Bibliotheken', () => {
  validateIo([{ name: 'KLIMA', pin: 4, pin2: 5, type: 'bme280', address: 0x77 }]);
  assert.throws(() => validateIo([{ name: 'KLIMA', pin: 4, type: 'bme280' }]), /pin2/);
  assert.throws(() => validateIo([{ name: 'KLIMA', pin: 4, pin2: 4, type: 'sht3x' }]), /selben Pin/);
  assert.throws(() => validateIo([{ name: 'KLIMA', pin: 4, pin2: 5, type: 'sht3x', address: 0x76 }]), /0x44/);
  assert.throws(() => validateIo([{ name: 'F', pin: 4, type: 'ds18b20', rom: '28FF' }]), /rom/);
  assert.throws(() => validateIo([{ name: 'K', pin: 4, pin2: 5, type: 'dht22' }, { name: 'K_T', pin: 6, type: 'input' }]), /HA-Schlüssel/);
  assert.deepEqual(ioLibs([{ name: 'A', pin: 4, type: 'ds18b20' }, { name: 'B', pin: 4, pin2: 5, type: 'bme280' }, { name: 'C', pin: 4, pin2: 5, type: 'bmp280' }]), [
    'OneWire@2.3.8',
    'DallasTemperature@4.0.6',
    'Adafruit BME280 Library@2.3.0',
    'Adafruit Unified Sensor@1.1.15',
    'Adafruit BusIO@1.17.4',
    'Adafruit BMP280 Library@3.0.0',
  ]);
});

test('Sensoren: Pins, I2C-Busse, Adressen, 1-Wire', () => {
  const pico2 = boardPins('rp2350', 'wiznet_5500_evb_pico2');
  const ok: IoItem[] = [
    { name: 'KLIMA', pin: 4, pin2: 5, type: 'bme280' },
    { name: 'RAUM', pin: 4, pin2: 5, type: 'sht3x' }, // gleicher Bus, andere Adresse
    { name: 'AUSSEN', pin: 2, pin2: 3, type: 'bmp280' }, // I2C1
    { name: 'VORLAUF', pin: 6, type: 'ds18b20' },
    { name: 'RUECKLAUF', pin: 6, type: 'ds18b20', index: 1 }, // gleicher 1-Wire-Pin
    { name: 'LUFT', pin: 7, type: 'dht22' },
  ];
  assert.deepEqual(codes(ok, { board: pico2, ethernetCs: 17, ha: true }), []);
  const bus = i2cBuses(ok, 'rp2350');
  assert.equal(bus.rowWire.get(0), 'Wire');
  assert.equal(bus.rowWire.get(2), 'Wire1');
  const bad = codes(
    [
      { name: 'A', pin: 4, pin2: 5, type: 'bme280' },
      { name: 'B', pin: 4, pin2: 5, type: 'bmp280' }, // gleiche Adresse 0x76
      { name: 'C', pin: 5, pin2: 6, type: 'sht3x' }, // kein Paar (SDA ungerade)
      { name: 'D', pin: 8, pin2: 9, type: 'sht3x' }, // I2C0 schon auf 4/5
      { name: 'E', pin: 10, type: 'ds18b20' },
      { name: 'F', pin: 10, type: 'ds18b20' }, // gleiche Nummer
      { name: 'G', pin: 5, type: 'input' }, // SCL des Busses
      { name: 'H', pin: 18, type: 'dht22' }, // W5500 SCK
    ],
    { board: pico2, ethernetCs: 17 },
  );
  assert.ok(bad.includes('1:error:i2caddr'), 'Adresse doppelt');
  assert.ok(bad.includes('2:error:i2cpins'), 'kein I2C-Paar');
  assert.ok(bad.includes('3:error:i2cpins'), 'Controller schon belegt');
  assert.ok(bad.includes('5:error:owdouble'));
  assert.ok(bad.includes('6:error:double') && bad.includes('0:error:double'), 'GP5 = SCL und Eingang');
  assert.ok(bad.includes('7:error:network'));
  // ESP32: zwei Paare ok, drittes nicht; Nur-Eingang-Pin geht nicht
  const e32 = boardPins('esp32', 'esp32');
  const e = codes(
    [
      { name: 'A', pin: 21, pin2: 22, type: 'bme280' },
      { name: 'B', pin: 25, pin2: 26, type: 'sht3x' },
      { name: 'C', pin: 32, pin2: 33, type: 'sht3x' },
      { name: 'D', pin: 34, type: 'ds18b20' },
    ],
    { board: e32, wifi: true },
  );
  assert.ok(!e.some((x) => x.startsWith('0:') || x.startsWith('1:')), e.join(' '));
  assert.ok(e.includes('2:error:i2cpins'));
  assert.ok(e.includes('3:error:nobidir'));
  // ESP8266: GPIO16 kann kein I2C/1-Wire
  const n = codes([{ name: 'A', pin: 16, type: 'dht22' }], { board: boardPins('esp8266', 'nodemcuv2') });
  assert.ok(n.includes('0:error:nopu'), n.join(' '));
});

test('sketchyard_io.h: Sensoren', () => {
  const items: IoItem[] = [
    { name: 'KLIMA', pin: 4, pin2: 5, type: 'bme280', address: 0x77, ha: true, label: 'Stall', offset: -0.5 },
    { name: 'AUSSEN', pin: 2, pin2: 3, type: 'sht3x', ha: true },
    { name: 'VORLAUF', pin: 6, type: 'ds18b20', rom: '28ff641e8316034a', ha: true, precision: 2 },
    { name: 'RUECKLAUF', pin: 6, type: 'ds18b20', index: 1 },
    { name: 'LUFT', pin: 7, type: 'dht22', interval_ms: 30000 },
  ];
  const h = ioHeader(def, items, { withLib: true, ha: true, family: 'rp2350' });
  for (const inc of ['SketchyardBME280.h', 'SketchyardSHT3x.h', 'SketchyardDS18B20.h', 'SketchyardDHT.h']) assert.match(h, new RegExp(`#include <${inc}>`));
  assert.equal(h.match(/SketchyardDS18B20/g)!.length, 1, 'Kopf nur einmal');
  assert.match(h, /SyBME280 KLIMA\{Wire, 4, 5, 0x77, 10000\};/);
  assert.match(h, /SySHT3x AUSSEN\{Wire1, 2, 3, 0x44, 10000\};/);
  assert.match(h, /static const uint8_t sy_rom_VORLAUF\[8\] = \{0x28, 0xFF, 0x64, 0x1E, 0x83, 0x16, 0x03, 0x4A\};/);
  assert.match(h, /SyDS18B20 VORLAUF\{6, 0, sy_rom_VORLAUF, 10000\};/);
  assert.match(h, /SyDS18B20 RUECKLAUF\{6, 1, nullptr, 10000\};/);
  assert.match(h, /SyDHT22 LUFT\{7, 30000\};/);
  assert.match(h, /HaSensor klima_t\{"klima_t"\};/);
  assert.match(h, /HaSensor klima_p\{"klima_p"\};/);
  assert.match(h, /ha\.klima_h\.setName\("Stall Feuchte"\);/, 'Gerätesprache Deutsch (Tests: lang-de.ts)');
  setBackgroundLang('en');
  try {
    assert.match(ioHeader(def, items, { withLib: true, ha: true, family: 'rp2350' }), /ha\.klima_h\.setName\("Stall Humidity"\);/, 'Gerätesprache Englisch');
  } finally {
    setBackgroundLang('de');
  }
  assert.match(h, /KLIMA\.attachP\(ha\.klima_p\);/);
  assert.match(h, /HaSensor vorlauf\{"vorlauf"\};/, 'ein Wert: Schlüssel ohne Endung');
  assert.match(h, /KLIMA\.setOffset\(-0\.5f\);/);
  assert.match(h, /VORLAUF\.setPrecision\(2\);[\s\S]*VORLAUF\.attachT/, 'Nachkommastellen vor attach');
  assert.match(h, /AUSSEN\s+=\s+2;\s+\/\/ SHT3x SDA \(SCL 3\)/);
});

test('A33: Totband/Mindestabstand nur an HA-Zahlenwerten, ab 0.20', async () => {
  const { sendLimitIssues, HA_SEND_LIMIT_MIN_LIB } = await import('../src/iotable.js');
  const items: IoItem[] = [
    { name: 'KLIMA', pin: 4, pin2: 5, type: 'bme280', ha: true, deadband: 0.2, min_interval: 300 },
    { name: 'DRUCK', pin: 26, type: 'analog', scale: [0, 4095, 0, 10], ha: true, deadband: 1 },
    { name: 'PUMPE', pin: 2, type: 'relay', ha: true, min_interval: 60 },
    { name: 'LUFT', pin: 7, type: 'dht22', ha: true },
  ];
  validateIo(items);
  const h = ioHeader(def, items, { withLib: true, ha: true, family: 'rp2350' });
  for (const k of ['klima_t', 'klima_h', 'klima_p']) {
    assert.match(h, new RegExp(`ha\\.${k}\\.setDeadband\\(0\\.2f\\);\\s+ha\\.${k}\\.setMinInterval\\(300\\);[\\s\\S]*?KLIMA\\.attach`), k);
  }
  assert.match(h, /ha\.druck\.setDeadband\(1\);\s+DRUCK\.attach/, 'ganze Zahl ohne f');
  assert.doesNotMatch(h, /druck\.setMinInterval/);
  assert.doesNotMatch(h, /pumpe\.set(Deadband|MinInterval)/, 'Schalter: nichts');
  assert.doesNotMatch(h, /luft_[a-z]+\.set(Deadband|MinInterval)/, 'ohne Felder: Code wie bisher');
  // Grenzen
  assert.throws(() => validateIo([{ ...items[1], deadband: -1 }]), /deadband/);
  assert.throws(() => validateIo([{ ...items[1], min_interval: 70000 }]), /min_interval/);
  assert.throws(() => validateIo([{ ...items[1], min_interval: 1.5 }]), /min_interval/);
  // Bibliothek und Hinweis
  assert.equal(HA_SEND_LIMIT_MIN_LIB, '0.20.0');
  const c = (v: string) => sendLimitIssues(items, v).map((i) => `${i.row}:${i.level}:${i.code}`);
  assert.deepEqual(c('0.19.0'), ['0:error:sendlimitlib', '1:error:sendlimitlib', '2:error:sendlimitlib']);
  assert.deepEqual(c('0.20.0'), ['2:warn:sendlimit']);
  assert.deepEqual(sendLimitIssues([{ ...items[1], ha: false }], '0.20.0').map((i) => i.code), ['sendlimit'], 'ohne HA: Hinweis');
});

test('Analog in mV (ESP32): Code, Board-Familie, Bibliotheks-Version', async () => {
  const { mvLibIssues, ANALOG_MV_MIN_LIB } = await import('../src/iotable.js');
  const row = (mv?: boolean): IoItem => ({ name: 'STROM', pin: 3, type: 'analog', scale: [0, 3300, -13.5135, 13.2432], ...(mv === undefined ? {} : { mv }) });
  const esp = { ...def, board: { core: 'esp32:esp32@3.0.0', fqbn: 'esp32:esp32:esp32c3' } } as DeviceDef;
  const hdr = (it: IoItem) => ioHeader(esp, [it], { withLib: true, ha: false, family: 'esp32c3' });
  // ohne mv / mv false: Code genau wie vorher
  assert.equal(hdr(row(false)), hdr(row()));
  assert.doesNotMatch(hdr(row()), /setMillivolts/);
  assert.match(hdr(row(true)), /STROM\.setMillivolts\(\);/);
  assert.throws(() => validateIo([{ ...row(), mv: 'ja' }]), /mv/);
  // nur ESP32-Familien
  const c3 = boardPins('esp32c3', 'esp32c3')!;
  assert.deepEqual(codes([row(true)], { board: c3 }), []);
  assert.deepEqual(codes([{ ...row(true), pin: 17 }], { board: boardPins('esp8266', 'nodemcuv2') }), ['0:error:mv']);
  assert.deepEqual(codes([{ ...row(true), pin: 26 }], { board: boardPins('rp2040', 'rpipico') }), ['0:error:mv']);
  // Bibliothek: erst ab ANALOG_MV_MIN_LIB
  assert.equal(ANALOG_MV_MIN_LIB, '0.16.0');
  assert.deepEqual(mvLibIssues([row(true)], '0.15.9').map((i) => `${i.row}:${i.code}`), ['0:mvlib']);
  assert.deepEqual(mvLibIssues([row(true)], '0.16.0'), []);
  assert.deepEqual(mvLibIssues([row(), row(false)], '0.13.0'), [], 'ohne mv kein Hinweis');
  // A0 der ESP8266: Vollausschlag nur bei bekanntem Board
  assert.equal(boardPins('esp8266', 'nodemcuv2')!.a0Max, 3.2);
  assert.equal(boardPins('esp8266', 'd1_mini')!.a0Max, 3.2);
  assert.equal(boardPins('esp8266', 'generic')!.a0Max, undefined);
  assert.equal(c3.a0Max, undefined);
});

test('UART-Zuteilung (A23c): je Familie, Code-Nutzung, zu viele, geteilter Bus', async () => {
  const { uartBuses, rpUartOf } = await import('../src/io.js');
  const { loadModules, setOwnModules } = await import('../src/modules.js');
  const gps = (name: string, pin: number, pin2?: number, baud?: number): IoItem => ({ name, pin, type: 'gnss', ...(pin2 !== undefined ? { pin2 } : {}), ...(baud ? { baud } : {}) });
  const bus = (items: IoItem[], fam: string, code?: string[]) => {
    const r = uartBuses(items, fam, new Set(code ?? []));
    return { b: r.buses.map((u) => `${u.name}:${u.kind}${u.num}:${u.rx}/${u.tx ?? '-'}:${u.rows.join('+')}`), e: r.errors.map((x) => x.row), w: r.warnings.map((x) => `${x.row}:${x.code}`) };
  };
  // RP2040-Pinpaare: GP0/1 uart0, GP4/5 uart1, GP2/3 nur RP2350
  assert.deepEqual([rpUartOf(1, false, 'rp2040'), rpUartOf(0, true, 'rp2040'), rpUartOf(5, false, 'rp2040'), rpUartOf(8, true, 'rp2040'), rpUartOf(17, false, 'rp2040')], [0, 0, 1, 1, 0]);
  assert.deepEqual([rpUartOf(3, false, 'rp2040'), rpUartOf(3, false, 'rp2350'), rpUartOf(6, true, 'rp2350'), rpUartOf(0, false, 'rp2040'), rpUartOf(30, true, 'rp2350')], [-1, 0, 1, -1, -1]);
  // ESP32: Serial1, Serial2, dritte Zeile: kein UART mehr
  assert.deepEqual(bus([gps('A', 16, 17), gps('B', 18), gps('C', 21)], 'esp32'), { b: ['sy_uart0:HW1:16/17:0', 'sy_uart1:HW2:18/-:1'], e: [2], w: [] });
  // Code nutzt Serial1: zuerst Serial2; braucht die Tabelle beide, Hinweis
  assert.deepEqual(bus([gps('A', 16)], 'esp32', ['Serial1']), { b: ['sy_uart0:HW2:16/-:0'], e: [], w: [] });
  assert.deepEqual(bus([gps('A', 16), gps('B', 18)], 'esp32', ['Serial1']).w, ['1:uartcode']);
  // C3: nur Serial1
  assert.deepEqual(bus([gps('A', 4), gps('B', 5)], 'esp32c3').e, [1]);
  // ESP8266: SoftwareSerial, RX nicht GPIO16, Baud-Hinweis
  assert.deepEqual(bus([gps('A', 13, 15), gps('B', 16)], 'esp8266'), { b: ['sy_uart0:SOFT0:13/15:0'], e: [1], w: [] });
  assert.deepEqual(bus([gps('A', 13, undefined, 115200)], 'esp8266').w, ['0:uartbaud']);
  // RP2040: HW-Paar, sonst PIO; HW schon belegt → PIO; dritte PIO-Zeile: Fehler
  assert.deepEqual(bus([gps('A', 1, 0), gps('B', 5, 4), gps('C', 9), gps('D', 2, 3), gps('E', 6, 7)], 'rp2040'), {
    b: ['sy_uart0:HW0:1/0:0', 'sy_uart1:HW1:5/4:1', 'sy_uart2:PIO0:9/-:2', 'sy_uart3:PIO1:2/3:3'],
    e: [4],
    w: ['2:uartpio', '3:uartpio'],
  });
  assert.deepEqual(bus([gps('A', 1, 0)], 'rp2040', ['Serial1']), { b: ['sy_uart0:PIO0:1/0:0'], e: [], w: ['0:uartpio'] });
  // AVR: kein UART für Module
  assert.deepEqual(bus([gps('A', 2)], 'avr328').e, [0]);
  // Code: UART vor den Zeilen, Zeile bekommt ihn
  const h = ioHeader(def, [gps('GPS', 5, 4)], { withLib: true, ha: false, family: 'rp2040' });
  assert.match(h, /SyUart sy_uart0\{SyUart::HW, 1, 5, 4\};  \/\/ GPS\n  SyGnss GPS\{sy_uart0, 9600, nullptr, SyGnss::NO_PIN, true, 10000\};/);
  // Prüfung: GPS auf ESP8266 ohne Fehler; auf AVR Familien-Fehler (keine doppelte UART-Meldung)
  assert.deepEqual(codes([gps('GPS', 13, 14)], { board: boardPins('esp8266', 'nodemcuv2') }), []);
  assert.deepEqual(codes([gps('GPS', 2)], { board: boardPins('atmega328p', 'nano') }), ['0:error:family']);

  // Manifest: uart nur mit check kind, pin = RX in, {@uart} nur mit uart
  const base = { id: 'xu', text: 'X', title: { en: 'X', de: 'X' }, group: 'hardware', class: 'SyX', check: 'kind', pins: [{ key: 'pin', need: 'in' }, { key: 'pin2', need: 'out' }], ctor: ['{@uart}', '{baud=9600}'] };
  assert.equal(loadModules([{ ...base, uart: { share: true } }])[0].uart?.share, true);
  assert.throws(() => loadModules([base]), /\{@uart\} needs uart/);
  assert.throws(() => loadModules([{ ...base, uart: { share: 'ja' } }]), /uart: \{share/);
  assert.throws(() => loadModules([{ ...base, uart: {}, pins: [{ key: 'pin', need: 'out' }] }]), /pin = RX/);
  assert.throws(() => loadModules([{ ...base, uart: {}, ctor: ['{baud=9600}'] }]), /ctor needs \{@uart\}/);

  // geteilter Bus (uart.share, z. B. Modbus RTU): gleiche Pins = ein UART; andere Baudrate = Fehler
  setOwnModules(loadModules([{ ...base, uart: { share: true } }]));
  try {
    const x = (name: string, pin: number, pin2: number, baud?: number): IoItem => ({ name, pin, pin2, type: 'xu', ...(baud ? { baud } : {}) });
    assert.deepEqual(bus([x('A', 16, 17), x('B', 16, 17), gps('G', 18)], 'esp32'), { b: ['sy_uart0:HW1:16/17:0+1', 'sy_uart1:HW2:18/-:2'], e: [], w: [] });
    assert.deepEqual(bus([x('A', 16, 17), x('B', 16, 17, 19200)], 'esp32').e, [1]);
    const c3 = { board: boardPins('esp32c3', 'esp32c3') };
    assert.deepEqual(codes([x('A', 4, 5), x('B', 4, 5)], c3), [], 'gleiche Pins am Bus: nicht doppelt');
    assert.ok(codes([x('A', 4, 5), gps('G', 4)], c3).includes('1:error:double'), 'GPS am Bus-Pin: doppelt');
  } finally {
    setOwnModules([]);
  }

  // Modbus RTU: Zeilen am selben RX/TX teilen Bus und DE-Pin; anderer Rahmen oder DE-Pin = Fehler
  const rtu = (name: string, de?: number, extra: Record<string, unknown> = {}): IoItem => ({ name, pin: 16, pin2: 17, type: 'modbus_rtu', ...(de !== undefined ? { pins: { de } } : {}), ...extra }) as IoItem;
  assert.deepEqual(bus([rtu('A', 4), rtu('B', 4, { reg: 3 })], 'esp32'), { b: ['sy_uart0:HW1:16/17:0+1'], e: [], w: [] });
  assert.deepEqual(bus([rtu('A', 4), rtu('B', 4, { frame: '8E1' })], 'esp32').e, [1]);
  assert.deepEqual(bus([rtu('A', 4), rtu('B', 4, { frame: '8N1', baud: 9600 })], 'esp32').e, [], 'Vorgaben = gleich');
  assert.deepEqual(bus([rtu('A', 4), rtu('B', 5)], 'esp32').e, [1]);
  assert.deepEqual(bus([rtu('A', 4), rtu('B')], 'esp32').e, [1]);
  const s3 = { board: boardPins('esp32', 'esp32dev') };
  assert.deepEqual(codes([rtu('A', 4), rtu('B', 4)], s3).filter((c) => !c.endsWith(':pinwarn')), [], 'DE am selben Bus: nicht doppelt');
  assert.ok(codes([rtu('A', 4), { name: 'L', type: 'output', pin: 4 } as IoItem], s3).includes('1:error:double'), 'DE-Pin von anderer Zeile belegt');
  const hr = ioHeader(def, [rtu('ZAEHLER', 4, { unit_id: 3, table: 'input', reg: 12, datatype: 'f32', frame: '8E1' })], { withLib: true, ha: false, family: 'esp32' });
  assert.match(hr, /#include <SketchyardModbusRtu\.h>/);
  assert.match(hr, /SyModbusRtu ZAEHLER\{sy_uart0, 9600, SyUart::C8E1, 4, 3, SyModbusTable::Input, 12, SyModbusType::F32, false, 1, 1000, 200, "ZAEHLER"\};/);
});

test('LD2410C (A23d): HW-UART, OUT optional, kein ESP8266, HA-Entitäten', () => {
  const ld = (extra: Record<string, unknown> = {}): IoItem => ({ name: 'RADAR', pin: 16, pin2: 17, type: 'ld2410', ...extra }) as IoItem;
  const d1 = { board: boardPins('esp32', 'd1_mini32') };
  // Plan r13: TX → IO16, RX ← IO17, OUT → IO18
  assert.deepEqual(codes([ld({ pins: { out: 18 } })], d1), []);
  assert.deepEqual(codes([ld({ pin: 20, pin2: 21 })], { board: boardPins('esp32c3', 'esp32c3') }).filter((c) => !c.endsWith(':pinwarn')), []);
  // ESP8266: nur SoftwareSerial → 256000 Baud geht nicht
  assert.deepEqual(codes([{ name: 'RADAR', pin: 13, pin2: 15, type: 'ld2410' } as IoItem], { board: boardPins('esp8266', 'd1_mini') }), ['0:error:family']);
  // TX fehlt: Einstellungen gehen nicht → Fehler
  assert.ok(codes([{ name: 'RADAR', pin: 16, type: 'ld2410' } as IoItem], d1).some((c) => c.startsWith('0:error')));
  const h = ioHeader(def, [ld({ pins: { out: 18 }, ha: true })], { withLib: true, ha: true, family: 'esp32' });
  assert.match(h, /#include <SketchyardLD2410\.h>/);
  assert.match(h, /SyUart sy_uart0\{SyUart::HW, 1, 16, 17\};  \/\/ RADAR\n  SyLd2410 RADAR\{sy_uart0, 18, 1000, "RADAR"\};/);
  for (const a of ['attachPresence', 'attachMoving', 'attachStill', 'attachMovingCm', 'attachStillCm', 'attachHold', 'attachGate']) assert.match(h, new RegExp(`RADAR\\.${a}\\(`), a);
  const h2 = ioHeader(def, [ld()], { withLib: true, ha: false, family: 'esp32' });
  assert.match(h2, /SyLd2410 RADAR\{sy_uart0, SyLd2410::NO_PIN, 1000, "RADAR"\};/);
});

test('WT32-ETH01 (A23d): Ethernet-Pins gesperrt, Aufdruck CFG/485_EN, SPI 12/14/15, I2C 33/32', () => {
  const b = boardPins('esp32', 'wt32-eth01')!;
  const pin = (g: number) => b.pins.find((p) => p.gpio === g)!;
  for (const g of [0, 16, 18, 19, 21, 22, 23, 25, 26, 27]) assert.match(pin(g).error ?? '', /Ethernet-Chip/, `IO${g}`);
  for (const g of [13, 34]) assert.match(pin(g).error ?? '', /nicht auf der Stiftleiste/, `IO${g}`);
  assert.equal(pin(32).label, 'CFG (GPIO32)');
  assert.equal(pin(33).label, '485_EN (GPIO33)');
  assert.equal(pin(17).warn, undefined, 'kein WROVER/PSRAM');
  assert.deepEqual(b.spi, { miso: 15, sck: 12, mosi: 14 });
  assert.equal(pin(33).bus, 'Wire SDA');
  assert.equal(pin(5).bus, undefined);
  assert.deepEqual(b.layouts, []);
  assert.deepEqual(b.suggest, [], 'kein „Board genauer wählen“ mit fremden Bildern');
  const wt = { board: b };
  // freie Pins ohne Fehler (IO4 Taster, IO32 Relais); Ethernet-Pin = Fehler
  assert.deepEqual(codes([{ name: 'TASTER', type: 'input', pin: 4 } as IoItem, { name: 'RELAIS', type: 'output', pin: 32 } as IoItem], wt), []);
  assert.ok(codes([{ name: 'L', type: 'output', pin: 18 } as IoItem], wt).some((c) => c.startsWith('0:error')));
});

test('Pin-Dateien: jeder Hinweistext hat eine deutsche Übersetzung', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const { default: de } = await import('../src/i18n/de.js');
  const dir = new URL('../src/pins/', import.meta.url);
  // onboard = Bauteilnamen (W5500 MISO …), bleiben wie sie sind
  const keys = new Set(['strap', 'warn', 'error', 'note', 'opi', 'adc2Warn', 'pdWarn', 'absent']);
  const missing: string[] = [];
  const walk = (v: unknown, key = '') => {
    if (typeof v === 'string') {
      if (keys.has(key) && v && !de[v]) missing.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, keys.has(key) && !keys.has(k) ? key : k);
  };
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.json'))) walk(JSON.parse(await readFile(new URL(name, dir), 'utf8')));
  assert.deepEqual([...new Set(missing)], []);
});

test('Heltec (ESP32-S3): Onboard-Hardware als Hinweis, Bus-Pins des Board-Kerns', () => {
  const v3 = boardPins('esp32s3', 'heltec_wifi_lora_32_V3')!;
  const p = (b: typeof v3, g: number) => b.pins.find((x) => x.gpio === g)!;
  assert.equal(v3.layouts[0].id, 'heltec-lora32-v3');
  assert.deepEqual(v3.spi, { miso: 11, sck: 9, mosi: 10 });
  assert.equal(p(v3, 41).bus, 'Wire SDA');
  assert.equal(p(v3, 42).bus, 'Wire SCL');
  assert.equal(p(v3, 12).bus, undefined, 'SPI SCK des Familien-Standards gilt hier nicht');
  assert.match(p(v3, 36).warn!, /Vext/);
  assert.match(v3.layouts[0].absent['8'], /LoRa/);
  const tr = boardPins('esp32s3', 'heltec_wireless_tracker')!;
  assert.equal(tr.layouts[0].id, 'heltec-tracker');
  for (const g of [8, 9, 10, 11, 12, 13, 14, 33, 34, 38, 39, 40, 41, 42]) assert.match(p(tr, g).warn!, /^am Board/, `GPIO${g}`);
  // Lücke zwischen den beiden Leisten je Seite
  assert.equal(tr.layouts[0].left[8].kind, 'gap');
  // gewöhnliches S3-Board unverändert
  const dk = boardPins('esp32s3', 'esp32s3')!;
  assert.deepEqual(dk.spi, { miso: 13, sck: 12, mosi: 11 });
  assert.equal(p(dk, 8).bus, 'Wire SDA');
});

test('minLib je Modul (A23c): ältere Geräte-Bibliothek → klarer Fehler statt Kompilierfehler', async () => {
  const { minLibIssues } = await import('../src/iotable.js');
  const { MODULES, loadModules } = await import('../src/modules.js');
  for (const id of ['modbus_rtu', 'dfplayer', 'pcf8574', 'hx711', 'lcd', 'gnss', 'ld2410']) assert.equal(MODULES.find((m) => m.id === id)?.minLib, '0.19.0', id);
  assert.equal(MODULES.find((m) => m.id === 'relay')?.minLib, undefined);
  const rows: IoItem[] = [
    { name: 'RELAIS', pin: 4, type: 'relay' },
    { name: 'ZAEHLER', pin: 26, type: 'modbus_rtu' } as IoItem,
  ];
  // 0.18.0 (A32) hat die Module noch nicht
  const old = minLibIssues(rows, '0.18.0', '0.19.0');
  assert.equal(old.length, 1);
  assert.equal(old[0].row, 1);
  assert.equal(old[0].level, 'error');
  assert.equal(old[0].code, 'minlib');
  assert.match(old[0].text, /Modbus RTU.*0\.19\.0.*0\.18\.0/);
  assert.deepEqual(minLibIssues(rows, '0.19.0', '0.19.0'), []);
  assert.deepEqual(minLibIssues(rows, '0.19.1', '0.19.1'), []);
  assert.deepEqual(minLibIssues(rows, '0.20.0', '0.20.0'), []);
  // die mitgelieferte Bibliothek hat jedes eingebaute Modul (Entwicklungsstand mit alter Nummer)
  assert.deepEqual(minLibIssues(rows, '0.16.0', '0.16.0'), []);
  // Manifest-Prüfung
  const base = MODULES.find((m) => m.id === 'relay')!;
  assert.throws(() => loadModules([{ ...base, id: 'x_test', minLib: '0.18' }]), /minLib: x\.y\.z/);
});