import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardPins, checkIo, checkIoName, ioHeader, usedBuses, validateIo, type IoItem } from '../src/io.js';
import type { DeviceDef } from '../src/store.js';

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
  assert.equal(boardPins('esp32s3', 'esp32s3'), null);
  assert.equal(boardPins('atmega2560', 'mega'), null);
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
  // ohne Baustein ha: keine HA-Objekte
  assert.ok(!ioHeader(def, items, { withLib: true, ha: false }).includes('#if SY_HA'));
  // Board ohne Bibliothek: nur Konstanten
  const raw = ioHeader(def, items, { withLib: false, ha: false });
  assert.match(raw, /static constexpr uint8_t AUF/);
  assert.ok(!raw.includes('SyIoTable'));
});
