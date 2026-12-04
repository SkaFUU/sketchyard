// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Pin-Tabelle (E/A) eines Geräts – wie die E/A-Liste/Symboltabelle einer SPS.
 *
 *   io:
 *     - { name: TASTER_TUER, pin: 14, type: button, ha: true }
 *     - { name: RELAIS_PUMPE, pin: 15, type: relay, active: low, start: off, max_on_s: 600, ha: true }
 *
 * Daraus: sketchyard_io.h (constexpr-Konstanten + io.NAME-Objekte der Geräte-Bibliothek). Der
 * Anwender-Code wird nie umgeschrieben. Pin-Wissen je Board-Familie: src/pins/<familie>.json.
 */
import rp2040 from './pins/rp2040.json' with { type: 'json' };
import rp2350 from './pins/rp2350.json' with { type: 'json' };
import esp32 from './pins/esp32.json' with { type: 'json' };
import esp32c3 from './pins/esp32c3.json' with { type: 'json' };
import esp8266 from './pins/esp8266.json' with { type: 'json' };
import esp32s3 from './pins/esp32s3.json' with { type: 'json' };
import avr328 from './pins/avr328.json' with { type: 'json' };
import avr2560 from './pins/avr2560.json' with { type: 'json' };
import { UserError } from './util.js';
import { deviceLang, tr } from './i18n.js';
import type { DeviceDef } from './store.js';

// ---------- Datenmodell ----------

export const IO_TYPES = ['input', 'button', 'output', 'relay', 'pwm', 'analog', 'pulse', 'ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x', 'power', 'battery', 'gnss', 'st7735', 'ssd1306'] as const;
export type IoType = (typeof IO_TYPES)[number];
export const SENSOR_TYPES: IoType[] = ['ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x'];
export const I2C_TYPES: IoType[] = ['bme280', 'bmp280', 'sht3x', 'ssd1306'];
export const DISPLAY_TYPES: IoType[] = ['st7735', 'ssd1306'];
/** Nur ESP32-Familien (eigener UART/SPI mit frei wählbaren Pins) */
const ESP32_ONLY: IoType[] = ['gnss', 'st7735'];
const isSensor = (t: IoType) => SENSOR_TYPES.includes(t);
const isI2c = (t: IoType) => I2C_TYPES.includes(t);
/** Zeilen mit mehreren HA-Entitäten (Sensoren, Akku, GPS) */
const isMulti = (t: IoType) => isSensor(t) || t === 'battery' || t === 'gnss';

/** Messwerte je Sensor: t = Temperatur, h = Feuchte, p = Luftdruck */
export const SENSOR_VALUES: Partial<Record<IoType, ('t' | 'h' | 'p')[]>> = { ds18b20: ['t'], dht22: ['t', 'h'], bme280: ['t', 'h', 'p'], bmp280: ['t', 'p'], sht3x: ['t', 'h'] };
/** I2C-Adressen (erste = Standard) */
export const I2C_ADDR: Partial<Record<IoType, number[]>> = { bme280: [0x76, 0x77], bmp280: [0x76, 0x77], sht3x: [0x44, 0x45], ssd1306: [0x3c, 0x3d] };
/** ST7735-Panels (Bibliothek: INITR_…) – Versatz, Farbreihenfolge, Invertierung je Bauform */
export const ST7735_PANELS = ['mini160x80_plugin', 'mini160x80', 'greentab', 'redtab', 'blacktab', 'greentab128'] as const;
const PANEL_ENUM: Record<string, string> = { mini160x80_plugin: 'Mini160x80Plugin', mini160x80: 'Mini160x80', greentab: 'GreenTab', redtab: 'RedTab', blacktab: 'BlackTab', greentab128: 'GreenTab128' };
/** Zusatz-Pins je Art (pins.*) */
export const EXTRA_PINS: Partial<Record<IoType, ('dc' | 'rst' | 'sclk' | 'mosi' | 'bl')[]>> = { st7735: ['dc', 'rst', 'sclk', 'mosi', 'bl'], ssd1306: ['rst'], gnss: ['rst'] };

/**
 * Registry-Bibliotheken je Sensor, feste Versionen (geprüft: Lizenz MIT/BSD/Apache-2.0, siehe
 * THIRD_PARTY.md). Profile installieren keine Abhängigkeiten – deshalb alle aufgeführt.
 */
export const SENSOR_LIBS: Partial<Record<IoType, string[]>> = {
  ds18b20: ['OneWire@2.3.8', 'DallasTemperature@4.0.6'],
  dht22: ['DHT sensor library@1.4.7', 'Adafruit Unified Sensor@1.1.15'],
  bme280: ['Adafruit BME280 Library@2.3.0', 'Adafruit Unified Sensor@1.1.15', 'Adafruit BusIO@1.17.4'],
  bmp280: ['Adafruit BMP280 Library@3.0.0', 'Adafruit Unified Sensor@1.1.15', 'Adafruit BusIO@1.17.4'],
  sht3x: ['Adafruit SHT31 Library@2.2.2', 'Adafruit BusIO@1.17.4'],
  st7735: ['Adafruit ST7735 and ST7789 Library@1.12.0', 'Adafruit GFX Library@2.0.0', 'Adafruit BusIO@1.17.4'],
  ssd1306: ['Adafruit SSD1306@2.5.18', 'Adafruit GFX Library@2.0.0', 'Adafruit BusIO@1.17.4'],
};
const SENSOR_HEADER: Partial<Record<IoType, string>> = {
  ds18b20: 'SketchyardDS18B20.h',
  dht22: 'SketchyardDHT.h',
  bme280: 'SketchyardBME280.h',
  bmp280: 'SketchyardBMP280.h',
  sht3x: 'SketchyardSHT3x.h',
  power: 'SketchyardPower.h',
  battery: 'SketchyardPower.h',
  gnss: 'SketchyardGnss.h',
  st7735: 'SketchyardST7735.h',
  ssd1306: 'SketchyardSSD1306.h',
};

/** Bibliotheken (name@version), die die Sensoren der Tabelle brauchen – ohne Doppelte. */
export function ioLibs(items: IoItem[]): string[] {
  const s = new Set<string>();
  for (const it of items) for (const l of SENSOR_LIBS[it.type] ?? []) s.add(l);
  return [...s];
}

export interface IoItem {
  name: string;
  /** GPIO; bei I2C-Sensoren SDA */
  pin: number;
  type: IoType;
  /** I2C-Sensoren: SCL */
  pin2?: number;
  /** I2C-Adresse */
  address?: number;
  /** DS18B20: n-ter Fühler am Pin (0 = erster) oder feste ROM-Adresse (16 Hex-Zeichen) */
  index?: number;
  rom?: string;
  /** Sensoren: Korrektur der Temperatur in °C */
  offset?: number;
  /** Anzeigename (HA, Palette); Standard aus dem Namen */
  label?: string;
  /** Eingänge: Pull-Widerstand (Standard up) */
  pull?: 'up' | 'down' | 'none';
  /** Eingänge: true = „ein“ bei LOW (Kontakt gegen GND, Standard bei Pull-up) */
  invert?: boolean;
  debounce_ms?: number;
  /** Taster */
  long_ms?: number;
  multi_ms?: number;
  /** Ausgänge/PWM: Pegel für „an“ (Standard low) */
  active?: 'low' | 'high';
  start?: 'off' | 'on' | 'restore';
  /** Ausgänge: gegenseitige Verriegelung mit einem anderen Ausgang */
  interlock?: string;
  pause_ms?: number;
  max_on_s?: number;
  /** PWM */
  freq?: number;
  /** Analog: [roh_min, roh_max, wert_min, wert_max] */
  scale?: [number, number, number, number];
  filter?: number;
  interval_ms?: number;
  /** Analog/Impuls */
  unit?: string;
  precision?: number;
  /** Impuls: Impulse je Einheit, Sperrzeit */
  per_unit?: number;
  lockout_ms?: number;
  /** Impuls: Zählerstand über Neustart/OTA/Stromausfall halten (Standard true), Flash-Sicherung alle save_min Minuten (0 = nur vor OTA/Neustart) */
  keep?: boolean;
  save_min?: number;
  /** Hardware-Profil: Pin trotz fest verbauter Hardware nutzen */
  override?: boolean;
  /** Versorgung (power): Einschwingzeit nach dem Einschalten */
  settle_ms?: number;
  /** Akku: VBAT = Spannung am Pin × factor (pin2 = Teiler-Schalter, active = Pegel „Teiler ein“) */
  factor?: number;
  /** GPS: Baudrate (pin = RX des ESP, pin2 = TX des ESP, pins.rst = Reset, active = Pegel „läuft“) */
  baud?: number;
  /** GPS/Display: Name der Versorgungs-Zeile (power), die eingeschaltet wird */
  power?: string;
  /** Zusatz-Pins: Display DC/Reset/Takt/Daten/Licht, GPS-Reset */
  pins?: { dc?: number; rst?: number; sclk?: number; mosi?: number; bl?: number };
  /** Display */
  panel?: (typeof ST7735_PANELS)[number];
  rotation?: number;
  text_size?: number;
  width?: number;
  height?: number;
  /** Display: Taster-Zeile, die die Seiten weiterschaltet */
  button?: string;
  /** Home Assistant (braucht Baustein ha) */
  ha?: boolean;
  ha_as?: 'number' | 'light';
  device_class?: string;
  icon?: string;
}

export const OUTPUT_TYPES: IoType[] = ['output', 'relay', 'pwm'];
export const INPUT_TYPES: IoType[] = ['input', 'button', 'pulse'];
const isOut = (t: IoType) => t === 'output' || t === 'relay';

/** Namen, die es im Arduino-Umfeld schon als Makro/Konstante gibt (Kollision beim Kompilieren). */
const RESERVED = new Set(
  'HIGH LOW INPUT OUTPUT INPUT_PULLUP INPUT_PULLDOWN INPUT_PULLDOWN_16 LED_BUILTIN BUILTIN_LED RGB_BUILTIN SDA SCL SS MOSI MISO SCK TX RX DAC1 DAC2 PI HALF_PI TWO_PI DEG_TO_RAD RAD_TO_DEG EULER SERIAL DISPLAY LSBFIRST MSBFIRST CHANGE FALLING RISING ONHIGH ONLOW DEFAULT EXTERNAL INTERNAL NULL TRUE FALSE FW_VERSION NUM_DIGITAL_PINS NUM_ANALOG_INPUTS F_CPU'.split(' '),
);
const RESERVED_RE = [/^A\d{1,2}$/, /^D\d{1,2}$/, /^T\d$/, /^B[01]{1,8}$/, /^(SY|SKETCHYARD|ARDUINO|PIN|ESP|GPIO|PICO|RP2040|RP2350|WIFI|ETH|MQTT|OTA)_/];

export function checkIoName(n: string, defines: string[] = []): string | null {
  if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(n)) return tr('Name: capital letters, digits and _, starts with a letter (like in the symbol table), max. 32 characters');
  if (RESERVED.has(n) || RESERVED_RE.some((r) => r.test(n))) return tr('“{name}” already exists in Arduino – choose another name', { name: n });
  if (defines.includes(n)) return tr('“{name}” is already a parameter (defines) of the device', { name: n });
  return null;
}

/** Struktur prüfen (beim Speichern der Definition). Board-Wissen prüft checkIo(). */
export function validateIo(list: unknown, defines: string[] = []) {
  if (list === undefined || list === null) return;
  if (!Array.isArray(list)) throw new UserError(tr('“io” must be a list (pin table)'));
  const names = new Set<string>();
  for (const [i, raw] of list.entries()) {
    const it = raw as IoItem;
    const where = tr('io row {n}', { n: i + 1 }) + (it?.name ? ` (${it.name})` : '');
    if (!it || typeof it !== 'object') throw new UserError(`${where}: ${tr('entry missing')}`);
    const ne = checkIoName(String(it.name ?? ''), defines);
    if (ne) throw new UserError(`${where}: ${ne}`);
    if (names.has(it.name)) throw new UserError(`${where}: ${tr('name twice')}`);
    names.add(it.name);
    if (!Number.isInteger(it.pin) || it.pin < 0 || it.pin > 99) throw new UserError(`${where}: ${tr('“pin” must be the GPIO number')}`);
    if (!IO_TYPES.includes(it.type)) throw new UserError(`${where}: ${tr('“{key}” is one of {list}', { key: 'type', list: IO_TYPES.join(', ') })}`);
    const oneOf = (k: keyof IoItem, vals: string[]) => {
      if (it[k] !== undefined && !vals.includes(String(it[k]))) throw new UserError(`${where}: ${tr('“{key}” is one of {list}', { key: k, list: vals.join(', ') })}`);
    };
    const num = (k: keyof IoItem, min: number, max: number) => {
      const v = it[k];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)) throw new UserError(`${where}: ${tr('“{key}” {min}–{max}', { key: k, min, max })}`);
    };
    oneOf('pull', ['up', 'down', 'none']);
    oneOf('active', ['low', 'high']);
    oneOf('start', ['off', 'on', 'restore']);
    oneOf('ha_as', ['number', 'light']);
    num('debounce_ms', 0, 1000);
    num('long_ms', 100, 10000);
    num('multi_ms', 50, 2000);
    num('pause_ms', 0, 60000);
    num('max_on_s', 0, 86400);
    num('freq', 1, 100000);
    num('filter', 0, 0.99);
    num('interval_ms', 10, 3600000);
    num('precision', 0, 6);
    num('per_unit', 0.0001, 1e9);
    num('lockout_ms', 0, 10000);
    num('save_min', 0, 1440);
    num('offset', -20, 20);
    num('index', 0, 15);
    if (it.index !== undefined && !Number.isInteger(it.index)) throw new UserError(`${where}: ${tr('“index” is a whole number')}`);
    if (it.rom !== undefined && (typeof it.rom !== 'string' || !/^[0-9A-Fa-f]{16}$/.test(it.rom))) throw new UserError(`${where}: ${tr('“rom” = 16 hex characters (e.g. 28FF641E8316034A)')}`);
    if (isI2c(it.type)) {
      if (!Number.isInteger(it.pin2) || it.pin2! < 0 || it.pin2! > 99) throw new UserError(`${where}: ${tr('I2C needs “pin2” (SCL)')}`);
      if (it.pin2 === it.pin) throw new UserError(`${where}: ${tr('SDA and SCL on the same pin')}`);
      if (it.address !== undefined && !I2C_ADDR[it.type]!.includes(it.address))
        throw new UserError(`${where}: ${tr('“address” is {list}', { list: I2C_ADDR[it.type]!.map((a) => `0x${a.toString(16)}`).join(` ${tr('or')} `) })}`);
    }
    if (it.keep !== undefined && typeof it.keep !== 'boolean') throw new UserError(`${where}: ${tr('“{key}” is true or false', { key: 'keep' })}`);
    if (it.scale !== undefined && (!Array.isArray(it.scale) || it.scale.length !== 4 || it.scale.some((x) => typeof x !== 'number'))) throw new UserError(`${where}: ${tr('“scale” = [raw_min, raw_max, value_min, value_max]')}`);
    if (it.ha !== undefined && typeof it.ha !== 'boolean') throw new UserError(`${where}: ${tr('“{key}” is true or false', { key: 'ha' })}`);
    if (it.override !== undefined && typeof it.override !== 'boolean') throw new UserError(`${where}: ${tr('“{key}” is true or false', { key: 'override' })}`);
    if (it.invert !== undefined && typeof it.invert !== 'boolean') throw new UserError(`${where}: ${tr('“{key}” is true or false', { key: 'invert' })}`);
    num('settle_ms', 0, 10000);
    num('factor', 0.1, 100);
    num('baud', 1200, 921600);
    num('rotation', 0, 3);
    num('text_size', 1, 4);
    num('width', 8, 320);
    num('height', 8, 320);
    for (const k of ['rotation', 'text_size', 'width', 'height', 'baud', 'settle_ms'] as const)
      if (it[k] !== undefined && !Number.isInteger(it[k])) throw new UserError(`${where}: ${tr('“{key}” is a whole number', { key: k })}`);
    oneOf('panel', [...ST7735_PANELS]);
    if ((it.type === 'battery' || it.type === 'gnss') && it.pin2 !== undefined && (!Number.isInteger(it.pin2) || it.pin2 < 0 || it.pin2 > 99)) throw new UserError(`${where}: ${tr('“pin2” must be the GPIO number')}`);
    if (it.pins !== undefined) {
      if (!it.pins || typeof it.pins !== 'object' || Array.isArray(it.pins)) throw new UserError(`${where}: ${tr('“pins” = additional pins, e.g. {dc: 40, rst: 39}')}`);
      const allowed = EXTRA_PINS[it.type] ?? [];
      for (const [k, v] of Object.entries(it.pins)) {
        if (!(allowed as string[]).includes(k)) throw new UserError(`${where}: ${tr('“pins.{key}” does not exist for this type', { key: k })}`);
        if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 99) throw new UserError(`${where}: ${tr('“pins.{key}” must be the GPIO number', { key: k })}`);
      }
    }
    for (const k of ['power', 'button'] as const) if (it[k] !== undefined && (typeof it[k] !== 'string' || !it[k])) throw new UserError(`${where}: ${tr('“{key}” = name of another row', { key: k })}`);
    for (const k of ['label', 'unit', 'device_class', 'icon'] as const) {
      const v = it[k];
      if (v !== undefined && (typeof v !== 'string' || v.length > 64 || /["\\\n]/.test(v))) throw new UserError(`${where}: ${tr('“{key}” text without " and \\, max. 64 characters', { key: k })}`);
    }
  }
  const items = list as IoItem[];
  // HA-Schlüssel eindeutig (Sensoren haben mehrere: name_t, name_h …)
  const keys = new Map<string, string>();
  for (const it of items) {
    const ks = isMulti(it.type) ? rowEntities(it).map((e) => e.key) : [haKey(it.name)];
    for (const k of ks) {
      if (keys.has(k) && keys.get(k) !== it.name) throw new UserError(`io ${it.name}: ${tr('HA key “{key}” already exists ({other}) – choose another name', { key: k, other: keys.get(k) ?? '' })}`);
      keys.set(k, it.name);
    }
  }
  // Verweise: Versorgung (power) und Seiten-Taster (button) müssen passende Zeilen sein
  for (const it of items) {
    const ref = (k: 'power' | 'button', type: IoType, allowedFor: IoType[]) => {
      const n = it[k];
      if (n === undefined) return;
      if (!allowedFor.includes(it.type)) throw new UserError(`io ${it.name}: ${tr('“{key}” only for {list}', { key: k, list: allowedFor.join(', ') })}`);
      const p = items.find((x) => x.name === n);
      if (!p || p.type !== type) throw new UserError(`io ${it.name}: ${tr('“{key}” must name a row of type {type} – “{name}” is none', { key: k, type, name: n })}`);
    };
    ref('power', 'power', ['gnss', ...DISPLAY_TYPES]);
    ref('button', 'button', DISPLAY_TYPES);
  }
  // Verriegelung: Partner muss ein Ausgang sein und darf nicht schon mit einem dritten verriegelt sein
  for (const it of items) {
    if (!it.interlock) continue;
    const p = items.find((x) => x.name === it.interlock);
    if (!p) throw new UserError(`io ${it.name}: ${tr('interlock with “{name}” – it does not exist', { name: it.interlock ?? '' })}`);
    if (p === it) throw new UserError(`io ${it.name}: ${tr('interlock with itself')}`);
    if (!isOut(it.type) || !isOut(p.type)) throw new UserError(`io ${it.name}: ${tr('interlock only between outputs/relays')}`);
    if (p.interlock && p.interlock !== it.name) throw new UserError(`io ${it.name}: ${tr('{a} is already interlocked with {b}', { a: p.name, b: p.interlock })}`);
    const third = items.find((x) => x !== it && x !== p && x.interlock === p.name);
    if (third) throw new UserError(`io ${p.name}: ${tr('interlocked with {a} and {b} – pairs only', { a: it.name, b: third.name })}`);
    if (it.start === 'on' && p.start === 'on') throw new UserError(`io ${it.name}/${p.name}: ${tr('interlocked, but both “start on”')}`);
  }
}

// ---------- Board-Wissen ----------

interface PinJson {
  gpio: number;
  label?: string;
  caps?: string[];
  adc?: string;
  adc2?: boolean;
  bus?: string;
  strap?: string;
  warn?: string;
  error?: string;
  note?: string;
  /** Fehler, wenn das Modul oktalen PSRAM/Flash nutzt (Board-Option PSRAM/FlashMode = opi) */
  opi?: string;
}
interface FamilyJson {
  family: string;
  title: string;
  chips: string[];
  label: string;
  adcMax: number;
  caps: string[];
  pdWarn?: string;
  adc2Warn?: string;
  source: string;
  pins: PinJson[];
  spi?: { miso: number; sck: number; mosi: number };
  /** Besonderheiten je Board-ID. bus: andere Standard-Bus-Pins des Board-Kerns ("" = keiner); spi: andere SPI-Pins */
  variants?: Record<
    string,
    { error?: Record<string, string>; warn?: Record<string, string>; onboard?: Record<string, string>; labels?: Record<string, string>; bus?: Record<string, string>; spi?: { miso: number; sck: number; mosi: number } }
  >;
  /** Board-Bilder: Stiftleisten von oben gesehen (Zahl = GPIO, Text = Versorgung/Steuerung, [GPIO, "Aufdruck"]) */
  boards?: Record<string, LayoutJson>;
  /** Feste I2C-Pins (AVR): nur diese Paare */
  i2c?: { sda: number; scl: number }[];
  /** Boards der Familie ohne eigenes Bild, für die kein anderes Board vorgeschlagen wird (Uno …) */
  nopicture?: string[];
}
export type CheckLevel = 'real' | 'wokwi' | 'docs';
interface LayoutJson {
  title: string;
  for: Record<string, string>;
  source: string;
  /** Ausrichtung geprüft: real = am echten Board, wokwi = mit Wokwi-Daten abgeglichen, docs = nur Herstellerunterlagen */
  checked: CheckLevel;
  look: string;
  usb: 'top' | 'bottom';
  gap: number;
  silk: string;
  /** null = Lücke zwischen zwei Stiftleisten */
  left: (number | string | [number, string] | null)[];
  right: (number | string | [number, string] | null)[];
  absent?: Record<string, string>;
}
const FAMILIES = [rp2040, rp2350, esp32, esp32c3, esp32s3, esp8266, avr328, avr2560] as FamilyJson[];

/** Ein Stift der Stiftleiste. kind: gpio | gnd | pwr (Versorgung) | ctl (EN, RST, RUN …) | gap (kein Stift, Lücke zwischen Leisten) */
export interface LayoutPin {
  silk: string;
  kind: 'gpio' | 'gnd' | 'pwr' | 'ctl' | 'gap';
  gpio?: number;
}
export interface BoardLayout {
  id: string;
  title: string;
  /** Board-IDs (FQBN-Teil) → Name in der Board-Liste */
  boards: Record<string, string>;
  source: string;
  /** Ausrichtung geprüft: real = am echten Board, wokwi = mit Wokwi-Daten abgeglichen, docs = nur Herstellerunterlagen */
  checked: CheckLevel;
  look: string;
  usb: 'top' | 'bottom';
  /** Abstand der Stiftleisten in Rastern (2,54 mm) */
  gap: number;
  left: LayoutPin[];
  right: LayoutPin[];
  /** GPIOs, die nicht an der Stiftleiste liegen (mit Grund) */
  absent: Record<string, string>;
}

function layoutPin(f: FamilyJson, l: LayoutJson, boardId: string | undefined, e: number | string | [number, string] | null): LayoutPin {
  if (e === null) return { silk: '', kind: 'gap' };
  if (typeof e === 'string') return { silk: e, kind: /GND/.test(e) ? 'gnd' : /^(3V3|5V|VIN|VBUS|VSYS|Vext|Ve)$/.test(e) ? 'pwr' : 'ctl' };
  const [gpio, own] = Array.isArray(e) ? e : [e, undefined];
  const labels = f.variants?.[boardId ?? Object.keys(l.for)[0]]?.labels;
  const silk = own ?? labels?.[String(gpio)] ?? f.pins.find((p) => p.gpio === gpio)?.label ?? l.silk.replace('{n}', String(gpio));
  return { silk, kind: 'gpio', gpio };
}

function boardLayout(f: FamilyJson, id: string, l: LayoutJson, boardId?: string): BoardLayout {
  const side = (s: LayoutJson['left']) => s.map((e) => layoutPin(f, l, boardId && Object.hasOwn(l.for, boardId) ? boardId : undefined, e));
  const absent = Object.fromEntries(Object.entries(l.absent ?? {}).map(([k, v]) => [k, tr(v)]));
  return { id, title: l.title, boards: l.for, source: l.source, checked: l.checked === 'real' || l.checked === 'wokwi' ? l.checked : 'docs', look: l.look, usb: l.usb, gap: l.gap, left: side(l.left), right: side(l.right), absent };
}

/** Alle Board-Bilder (für Doku, Webseite und Tests). */
export function allLayouts(): { family: string; chip: string; layout: BoardLayout }[] {
  return FAMILIES.flatMap((f) => Object.entries(f.boards ?? {}).map(([id, l]) => ({ family: f.family, chip: f.chips[0], layout: boardLayout(f, id, l) })));
}

export interface BoardPin {
  gpio: number;
  label: string;
  caps: string[]; // in out pwm pu pd irq adc
  adc?: string;
  adc2?: boolean;
  bus?: string;
  strap?: string;
  warn?: string;
  error?: string;
  note?: string;
  onboard?: string;
  /** Hardware-Profil: hier fest verbaut (gesperrt, übersteuerbar) */
  fixed?: string;
}
export interface BoardPins {
  family: string;
  title: string;
  adcMax: number;
  pins: BoardPin[];
  pdWarn?: string;
  adc2Warn?: string;
  source: string;
  spi?: { miso: number; sck: number; mosi: number };
  /** Bilder für dieses Board (erstes = Vorgabe); leer = kein Bild */
  layouts: BoardLayout[];
  /** Ohne Bild: Boards dieser Familie mit Bild (Vorschlag „Board genauer wählen“) */
  suggest: { board: string; name: string }[];
}

export function familyForChip(chip: string): FamilyJson | undefined {
  return FAMILIES.find((f) => f.chips.includes(chip));
}

/** Pins eines Boards: Familie (aus build.chip/build.mcu) + Besonderheiten der Board-Variante. */
export function boardPins(chip: string, boardId: string, options: Record<string, string> = {}): BoardPins | null {
  const f = familyForChip(chip);
  if (!f) return null;
  const v = f.variants?.[boardId];
  const opi = options.PSRAM === 'opi' || options.FlashMode === 'opi';
  const pins = f.pins.map((p): BoardPin => {
    const g = String(p.gpio);
    const caps = [...(p.caps ?? f.caps)];
    if (p.adc) caps.push('adc');
    const label = v?.labels?.[g] ? `${v.labels[g]} (GPIO${p.gpio})` : p.label ?? f.label.replace('{n}', g);
    // Board-Kern mit anderen Standard-Bus-Pins (Heltec: Wire auf 41/42, SPI auf 8–11)
    const bus = v?.bus && Object.hasOwn(v.bus, g) ? v.bus[g] : p.bus;
    return {
      gpio: p.gpio,
      label,
      caps,
      ...(p.adc ? { adc: p.adc } : {}),
      ...(p.adc2 ? { adc2: true } : {}),
      ...(bus ? { bus } : {}),
      // Hinweise aus den Pin-Dateien (englisch) in der Sprache der Anfrage
      ...(p.strap ? { strap: tr(p.strap) } : {}),
      ...(p.warn || v?.warn?.[g] ? { warn: tr((v?.warn?.[g] ?? p.warn)!) } : {}),
      ...(p.error || v?.error?.[g] || (opi && p.opi) ? { error: tr((v?.error?.[g] ?? p.error ?? p.opi)!) } : {}),
      ...(p.note ? { note: tr(p.note) } : {}),
      ...(v?.onboard?.[g] ? { onboard: tr(v.onboard[g]) } : {}),
    };
  });
  const layouts = Object.entries(f.boards ?? {})
    .filter(([, l]) => Object.hasOwn(l.for, boardId))
    .map(([id, l]) => boardLayout(f, id, l, boardId));
  const suggest = layouts.length || f.nopicture?.includes(boardId) ? [] : Object.values(f.boards ?? {}).flatMap((l) => Object.entries(l.for).map(([board, name]) => ({ board, name })));
  const uniq = suggest.filter((s, i) => suggest.findIndex((x) => x.board === s.board) === i);
  return { family: f.family, title: f.title, adcMax: f.adcMax, pins, pdWarn: f.pdWarn && tr(f.pdWarn), adc2Warn: f.adc2Warn && tr(f.adc2Warn), source: f.source, spi: v?.spi ?? f.spi, layouts, suggest: uniq };
}

// ---------- Prüfung gegen das Board ----------

export interface IoIssue {
  /** Zeile (Index in io) oder -1 für die ganze Tabelle */
  row: number;
  level: 'error' | 'warn';
  /** Kennung für Übersetzung/Tests */
  code: string;
  text: string;
}

/** Bus-Nutzung im Projekt-Code (Serial1, Wire, SPI …) – deren Standard-Pins sind dann belegt. */
export function usedBuses(sources: string[]): Set<string> {
  const s = new Set<string>();
  const all = sources.join('\n');
  for (const b of ['Serial1', 'Serial2', 'Wire1', 'SPI1']) if (new RegExp(`\\b${b}\\b`).test(all)) s.add(b);
  if (/\bWire\s*\./.test(all)) s.add('Wire');
  if (/\bSPI\s*\./.test(all)) s.add('SPI');
  return s;
}

export interface IoContext {
  board: BoardPins | null;
  /** Baustein network = Ethernet (W5500 o. ä. am SPI) mit CS-Pin */
  ethernetCs?: number;
  wifi?: boolean;
  ha?: boolean;
  buses?: Set<string>;
  /** Hardware-Profil: fest verbaute Hardware je GPIO (gesperrt, je Zeile übersteuerbar) */
  fixed?: Record<number, string>;
  /** Hardware-Profil: vorbelegte Zeilen (Pin + Art) – deren Board-Hinweis ist dann kein Hinweis mehr */
  profileRows?: { pin: number; type: IoType }[];
}

const TYPE_TEXT: Record<IoType, string> = {
  input: 'Eingang',
  button: 'Taster',
  output: 'Ausgang',
  relay: 'Relais',
  pwm: 'PWM',
  analog: 'Analog',
  pulse: 'Impuls',
  ds18b20: 'DS18B20',
  dht22: 'DHT22',
  bme280: 'BME280',
  bmp280: 'BMP280',
  sht3x: 'SHT3x',
  power: 'Versorgung',
  battery: 'Akku',
  gnss: 'GPS',
  st7735: 'TFT ST7735',
  ssd1306: 'OLED SSD1306',
};
export const ioTypeText = (t: IoType) => TYPE_TEXT[t];

const NEW_KINDS: IoType[] = ['power', 'battery', 'gnss', 'st7735', 'ssd1306'];
const PIN_ROLE: Record<string, string> = { dc: 'DC', rst: 'Reset', sclk: 'SCLK', mosi: 'MOSI', bl: 'Backlight' };

/**
 * Alle Pins einer Zeile mit Aufgabe (role, für Meldungen), Fähigkeit (need) und Bus-Kennung (share:
 * „row“ = nur diese Zeile; I2C/1-Wire = Bus, den sich mehrere Zeilen teilen dürfen).
 */
export function rowPins(it: IoItem): { gpio: number; role: string; need: 'in' | 'out' | 'adc' | 'i2c'; share: string }[] {
  const out: ReturnType<typeof rowPins> = [];
  const add = (gpio: number | undefined, role: string, need: 'in' | 'out' | 'adc' | 'i2c', share = 'row') => {
    if (gpio !== undefined && gpio !== null) out.push({ gpio, role, need, share });
  };
  if (isI2c(it.type)) {
    const k = `i2c:${it.pin}/${it.pin2}`;
    add(it.pin, 'SDA', 'i2c', k);
    add(it.pin2, 'SCL', 'i2c', k);
  } else if (it.type === 'ds18b20') add(it.pin, '', 'i2c', 'ow');
  else if (it.type === 'battery') {
    add(it.pin, '', 'adc');
    add(it.pin2, 'Divider', 'out');
  } else if (it.type === 'gnss') {
    add(it.pin, 'RX', 'in');
    add(it.pin2, 'TX', 'out');
  } else if (it.type === 'st7735') add(it.pin, 'CS', 'out');
  else add(it.pin, '', it.type === 'analog' ? 'adc' : OUTPUT_TYPES.includes(it.type) || it.type === 'power' ? 'out' : 'in');
  for (const k of EXTRA_PINS[it.type] ?? []) add(it.pins?.[k], PIN_ROLE[k], 'out');
  return out;
}

export function checkIo(items: IoItem[], ctx: IoContext): IoIssue[] {
  const out: IoIssue[] = [];
  const add = (row: number, level: IoIssue['level'], code: string, text: string) => out.push({ row, level, code, text });
  const b = ctx.board;
  if (!b) {
    if (items.length) add(-1, 'error', 'board', tr('There is no pin data for this board yet – the pin table works with RP2040/RP2350, ESP32, ESP32-C3, ESP32-S3, ESP8266, ATmega328P (Nano, Uno) and ATmega2560 (Mega)'));
    return out;
  }
  // Belegung je Pin. Teilen dürfen sich nur Zeilen desselben Busses: I2C mit gleichem SDA/SCL-Paar,
  // DS18B20 am selben 1-Wire-Pin.
  const byPin = new Map<number, { row: number; share: string }[]>();
  const use = (gpio: number, row: number, share: string) => byPin.set(gpio, [...(byPin.get(gpio) ?? []), { row, share }]);
  items.forEach((it, i) => {
    for (const rp of rowPins(it)) use(rp.gpio, i, rp.share === 'row' ? `x${i}:${rp.role}` : rp.share);
  });
  const doubleAt = (gpio: number) => {
    const u = byPin.get(gpio) ?? [];
    return u.length > 1 && new Set(u.map((x) => x.share)).size > 1 ? u.map((x) => items[x.row].name) : null;
  };
  // vom Netzwerk-Baustein belegte Pins
  const netPins = new Map<number, string>();
  if (ctx.ethernetCs !== undefined) {
    const onboard = b.pins.filter((p) => p.onboard);
    if (onboard.length) for (const p of onboard) netPins.set(p.gpio, p.onboard!);
    else if (b.spi) {
      netPins.set(b.spi.miso, 'Ethernet SPI MISO');
      netPins.set(b.spi.sck, 'Ethernet SPI SCK');
      netPins.set(b.spi.mosi, 'Ethernet SPI MOSI');
    }
    netPins.set(ctx.ethernetCs, 'Ethernet CS');
  }
  const pwmFreqs = new Set<number>();
  /** Pin prüfen, der zu Zeile i gehört (Board, Netzwerk, Boot-Pin, doppelt). role: „SDA “ o. ä. */
  const pinOk = (i: number, gpio: number, role = ''): BoardPin | null => {
    const p = b.pins.find((x) => x.gpio === gpio);
    if (!p) {
      add(i, 'error', 'nopin', `${role}${tr('GPIO{n} does not exist on the {board}', { n: gpio, board: b.title })}`);
      return null;
    }
    if (p.error) {
      add(i, 'error', 'internal', `${role}${p.label}: ${p.error}`);
      return null;
    }
    const fixed = ctx.fixed?.[gpio];
    // Zeile, wie das Profil sie vorbelegt (LED an der Onboard-LED …): Board-Hinweise sind dann erwartet
    const asProfile = !!ctx.profileRows?.some((r) => r.pin === gpio && r.type === items[i].type);
    if (fixed) {
      if (items[i].override) add(i, 'warn', 'fixed', `${role}${p.label}: ${tr('fixed on the board: {what} – overridden, the onboard hardware no longer works', { what: fixed })}`);
      else add(i, 'error', 'fixed', `${role}${p.label}: ${tr('fixed on the board: {what} (hardware profile) – choose another pin or override', { what: fixed })}`);
    }
    if (p.strap && !asProfile) add(i, 'warn', 'strap', `${role}${p.label}: ${p.strap}`);
    if (p.warn && !fixed && !asProfile) add(i, 'warn', 'pinwarn', `${role}${p.label}: ${p.warn}`);
    const net = netPins.get(gpio);
    if (net) add(i, 'error', 'network', `${role}${p.label}: ${tr('used by the network block ({what})', { what: net })}`);
    else if (p.onboard) add(i, 'warn', 'onboard', `${role}${p.label}: ${tr('fixed connection on the board ({what})', { what: p.onboard })}`);
    const bus = p.bus?.split(' ')[0];
    if (bus && ctx.buses?.has(bus) && !(bus.startsWith('Wire') && isI2c(items[i].type))) add(i, 'warn', 'bus', `${role}${p.label}: ${tr('the code uses {bus} – default pin {pin}', { bus, pin: p.bus ?? '' })}`);
    const dbl = doubleAt(gpio);
    if (dbl) add(i, 'error', 'double', `${role}${p.label} ${tr('used twice ({list})', { list: dbl.join(', ') })}`);
    return p;
  };
  items.forEach((it, i) => {
    const t = it.type;
    if (isSensor(t)) {
      checkSensorPins(i, it);
      if (it.ha && !ctx.ha) add(i, 'warn', 'noha', tr('HA checkbox: switch on the block “ha” for it (otherwise no entity)'));
      return;
    }
    if (NEW_KINDS.includes(t)) {
      checkKindPins(i, it);
      if (it.ha && !ctx.ha && (t === 'battery' || t === 'gnss')) add(i, 'warn', 'noha', tr('HA checkbox: switch on the block “ha” for it (otherwise no entity)'));
      return;
    }
    const p = pinOk(i, it.pin);
    if (!p) return;
    const need = (cap: string, code: string, text: string) => {
      if (!p.caps.includes(cap)) {
        add(i, 'error', code, `${p.label}: ${text}${p.note ? ` (${p.note})` : ''}`);
        return false;
      }
      return true;
    };
    if (t === 'analog') {
      if (!p.adc) add(i, 'error', 'noadc', `${p.label} ${tr('is not an analog pin –')} ${b.pins.filter((x) => x.adc && !x.error).map((x) => x.label).join(', ')}`);
      else if (p.adc2) add(i, ctx.wifi ? 'error' : 'warn', 'adc2', `${p.label}: ${b.adc2Warn ?? tr('ADC2 – not usable with WiFi')}`);
    } else if (OUTPUT_TYPES.includes(t)) {
      need(t === 'pwm' ? 'pwm' : 'out', 'noout', t === 'pwm' ? tr('cannot do PWM') : tr('cannot be an output'));
    } else {
      if (need('in', 'noin', tr('cannot be an input'))) {
        const pull = it.pull ?? 'up';
        if (pull === 'up') need('pu', 'nopu', tr('has no internal pull-up – use an external resistor and choose “Pull resistor: none (external resistor)”'));
        if (pull === 'down') {
          if (need('pd', 'nopd', tr('has no internal pull-down – use an external resistor and choose “Pull resistor: none (external resistor)”')) && b.pdWarn) add(i, 'warn', 'pd-erratum', `${p.label}: ${b.pdWarn}`);
        }
        if (t === 'pulse') need('irq', 'noirq', tr('cannot do interrupts – use another pin for pulses'));
      }
    }
    if (it.ha && !ctx.ha) add(i, 'warn', 'noha', tr('HA checkbox: switch on the block “ha” for it (otherwise no entity)'));
    if (t === 'pwm') pwmFreqs.add(it.freq ?? 1000);
  });

  /** Sensor-Pins: Daten-Pin (DS18B20/DHT22) oder SDA+SCL; brauchen Ein- und Ausgang (Open-Drain). */
  function checkSensorPins(i: number, it: IoItem) {
    const i2c = isI2c(it.type);
    const pins: [number, string][] = i2c ? [[it.pin, 'SDA '], [it.pin2!, 'SCL ']] : [[it.pin, '']];
    for (const [g, role] of pins) {
      const p = pinOk(i, g, role);
      if (!p) continue;
      if (!p.caps.includes('in') || !p.caps.includes('out')) add(i, 'error', 'nobidir', `${role}${p.label}: ${i2c ? tr('cannot send and receive – I2C needs an input/output') : tr('cannot send and receive – the sensor needs an input/output')}${p.note ? ` (${p.note})` : ''}`);
      else if (!p.caps.includes('pu')) add(i, 'error', 'nopu', `${role}${p.label}: ${i2c ? tr('does not work for I2C (no pull-up, no open drain)') : tr('does not work for this sensor (no pull-up, no open drain)')}`);
    }
  }

  /** Versorgung, Akku, GPS, Displays: alle Pins der Zeile mit ihrer Aufgabe prüfen. */
  function checkKindPins(i: number, it: IoItem) {
    if (ESP32_ONLY.includes(it.type) && !b!.family.startsWith('esp32')) {
      add(i, 'error', 'esp32only', tr('{type} works only on ESP32 boards so far', { type: TYPE_TEXT[it.type] }));
      return;
    }
    if (it.type === 'st7735') {
      const miss = (['dc', 'sclk', 'mosi'] as const).filter((k) => it.pins?.[k] === undefined).map((k) => PIN_ROLE[k]);
      if (miss.length) add(i, 'error', 'pinmissing', tr('pins missing: {list}', { list: miss.join(', ') }));
    }
    for (const rp of rowPins(it)) {
      const role = rp.role ? `${tr(rp.role)} ` : '';
      const p = pinOk(i, rp.gpio, role);
      if (!p) continue;
      if (rp.need === 'i2c') {
        if (!p.caps.includes('in') || !p.caps.includes('out')) add(i, 'error', 'nobidir', `${role}${p.label}: ${tr('cannot send and receive – I2C needs an input/output')}${p.note ? ` (${p.note})` : ''}`);
        else if (!p.caps.includes('pu')) add(i, 'error', 'nopu', `${role}${p.label}: ${tr('does not work for I2C (no pull-up, no open drain)')}`);
      } else if (rp.need === 'adc') {
        if (!p.adc) add(i, 'error', 'noadc', `${role}${p.label} ${tr('is not an analog pin –')} ${b!.pins.filter((x) => x.adc && !x.error).map((x) => x.label).join(', ')}`);
        else if (p.adc2) add(i, ctx.wifi ? 'error' : 'warn', 'adc2', `${p.label}: ${b!.adc2Warn ?? tr('ADC2 – not usable with WiFi')}`);
      } else if (!p.caps.includes(rp.need)) add(i, 'error', rp.need === 'out' ? 'noout' : 'noin', `${role}${p.label}: ${rp.need === 'out' ? tr('cannot be an output') : tr('cannot be an input')}${p.note ? ` (${p.note})` : ''}`);
    }
  }

  // I2C: Busse zuordnen (Wire/Wire1) und Adressen prüfen
  const i2c = i2cBuses(items, b.family);
  for (const e of i2c.errors) add(e.row, 'error', 'i2cpins', e.text);
  const seenAddr = new Map<string, number>();
  items.forEach((it, i) => {
    if (!isI2c(it.type)) return;
    const a = it.address ?? I2C_ADDR[it.type]![0];
    const k = `${it.pin}/${it.pin2}@${a}`;
    const other = seenAddr.get(k);
    if (other !== undefined) add(i, 'error', 'i2caddr', tr('I2C address {addr} on the same bus already used by {name} – change the address on the sensor (e.g. SDO/ADDR pin)', { addr: `0x${a.toString(16)}`, name: items[other].name }));
    else seenAddr.set(k, i);
  });
  if (i2c.wires.size && ctx.buses?.has('Wire')) add(-1, 'warn', 'wire', tr('The code uses Wire – the pin table starts Wire with its pins ({list})', { list: [...i2c.wires.entries()].map(([w, p]) => `${w}: SDA ${p.sda}/SCL ${p.scl}`).join(', ') }));
  // DS18B20: Fühler am selben Pin brauchen verschiedene Nummern/Adressen
  const ow = new Map<string, number>();
  const owPins = new Set<number>();
  items.forEach((it, i) => {
    if (it.type !== 'ds18b20') return;
    owPins.add(it.pin);
    const k = `${it.pin}:${it.rom ? it.rom.toUpperCase() : `#${it.index ?? 0}`}`;
    const other = ow.get(k);
    if (other !== undefined) add(i, 'error', 'owdouble', tr('Same sensor as {name} (pin {pin}, {which}) – enter another number or ROM address', { name: items[other].name, pin: it.pin, which: it.rom ? `ROM ${it.rom}` : tr('number {n}', { n: it.index ?? 0 }) }));
    else ow.set(k, i);
  });
  if (owPins.size > 4) add(-1, 'error', 'owpins', tr('DS18B20 on at most 4 different pins – put several sensors on one pin'));
  if (pwmFreqs.size > 1 && (b.family === 'rp2040' || b.family === 'rp2350' || b.family === 'esp8266'))
    add(-1, 'warn', 'pwmfreq', `${b.title}: ${tr('one PWM frequency for all pins – {hz} Hz applies', { hz: [...pwmFreqs].pop() ?? '' })}`);
  return out;
}

/**
 * I2C-Busse der Tabelle: welches SDA/SCL-Paar läuft über Wire bzw. Wire1.
 * RP2040/RP2350: Paar muss zu einem Controller passen (SDA gerade, SCL ungerade, I2C0/I2C1 nach Pin).
 * ESP32: zwei Paare (Wire, Wire1); ESP32-C3 und ESP8266: ein Paar.
 */
export function i2cBuses(items: IoItem[], family: string) {
  const wires = new Map<'Wire' | 'Wire1', { sda: number; scl: number }>();
  const rowWire = new Map<number, 'Wire' | 'Wire1'>();
  const errors: { row: number; text: string }[] = [];
  const maxPairs = family === 'esp32' || family === 'esp32s3' ? 2 : 1;
  const fam = FAMILIES.find((f) => f.family === family);
  const fixed = fam?.i2c;
  const lbl = (g: number) => fam?.pins.find((p) => p.gpio === g)?.label ?? String(g);
  items.forEach((it, i) => {
    if (!isI2c(it.type) || it.pin2 === undefined) return;
    const sda = it.pin, scl = it.pin2;
    let w: 'Wire' | 'Wire1';
    if (fixed && !fixed.some((x) => x.sda === sda && x.scl === scl)) {
      errors.push({ row: i, text: tr('I2C only on the fixed pins SDA {sda}/SCL {scl}', { sda: fixed.map((x) => lbl(x.sda)).join('/'), scl: fixed.map((x) => lbl(x.scl)).join('/') }) });
      return;
    }
    if (family === 'rp2040' || family === 'rp2350') {
      const cs = (sda >> 1) & 1, cc = (scl >> 1) & 1;
      if (sda % 2 !== 0 || scl % 2 !== 1 || cs !== cc) {
        errors.push({ row: i, text: tr('GP{sda}/GP{scl} are not an I2C pair – SDA even, SCL odd, same controller (e.g. GP4/GP5 = I2C0, GP2/GP3 = I2C1)', { sda, scl }) });
        return;
      }
      w = cs ? 'Wire1' : 'Wire';
    } else {
      const same = [...wires.entries()].find(([, p]) => p.sda === sda && p.scl === scl);
      if (same) w = same[0];
      else if (wires.size < maxPairs) w = wires.size ? 'Wire1' : 'Wire';
      else {
        errors.push({ row: i, text: maxPairs === 1 ? tr('Only one I2C bus possible – put all I2C sensors on the same SDA/SCL pins') : tr('Only two I2C buses possible – put all I2C sensors on the same SDA/SCL pins') });
        return;
      }
    }
    const have = wires.get(w);
    if (have && (have.sda !== sda || have.scl !== scl)) {
      errors.push({ row: i, text: tr('{bus} already runs on SDA {sda}/SCL {scl} – all sensors on one controller share the same pins', { bus: w === 'Wire' ? 'I2C0' : 'I2C1', sda: have.sda, scl: have.scl }) });
      return;
    }
    wires.set(w, { sda, scl });
    rowWire.set(i, w);
  });
  return { wires, rowWire, errors };
}

// ---------- Erzeugung ----------

const cStr = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const num = (v: number) => (Number.isInteger(v) ? String(v) : `${v}f`);
export const defaultLabel = (name: string) => name.charAt(0) + name.slice(1).toLowerCase().replace(/_/g, ' ');
export const haKey = (name: string) => name.toLowerCase();
/** C++-Name des HA-Objekts: wie haKey, aber nie ein C++-Schlüsselwort (RETURN → return_); die
 *  Entitäts-ID bleibt haKey. */
const CPP_KW = new Set(
  'alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t char32_t class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq'.split(' '),
);
export const haVar = (key: string) => (CPP_KW.has(key) ? key + '_' : key);

const CLASS: Record<IoType, string> = {
  input: 'SyInput',
  button: 'SyButton',
  output: 'SyOutput',
  relay: 'SyRelay',
  pwm: 'SyPwm',
  analog: 'SyAnalog',
  pulse: 'SyPulse',
  ds18b20: 'SyDS18B20',
  dht22: 'SyDHT22',
  bme280: 'SyBME280',
  bmp280: 'SyBMP280',
  sht3x: 'SySHT3x',
  power: 'SyPower',
  battery: 'SyBattery',
  gnss: 'SyGnss',
  st7735: 'SyST7735',
  ssd1306: 'SySSD1306',
};
/** HA-Entitäten der Sensoren: Schlüssel-Endung, Namenszusatz, attach-Funktion */
const SENSOR_HA: Record<'t' | 'h' | 'p', { suffix: string; name: string; attach: string }> = {
  t: { suffix: '_t', name: 'Temperature', attach: 'attachT' },
  h: { suffix: '_h', name: 'Humidity', attach: 'attachH' },
  p: { suffix: '_p', name: 'Pressure', attach: 'attachP' },
};
/** HA-Schlüssel und Namen der Sensor-Entitäten einer Zeile (ein Wert: ohne Endung). */
export function sensorEntities(it: IoItem): { v: 't' | 'h' | 'p'; key: string; name: string; attach: string }[] {
  const vals = SENSOR_VALUES[it.type] ?? [];
  const base = it.label ?? defaultLabel(it.name);
  return vals.map((v) => ({
    v,
    key: vals.length > 1 ? haKey(it.name) + SENSOR_HA[v].suffix : haKey(it.name),
    // Namenszusatz in der Gerätesprache (wie die Status-Entitäten der Bibliothek)
    name: vals.length > 1 ? `${base} ${tr(SENSOR_HA[v].name, undefined, deviceLang())}` : base,
    attach: SENSOR_HA[v].attach,
  }));
}
/** HA-Entitäten einer Zeile mit mehreren Werten (Sensoren, Akku, GPS): Schlüssel, Name, Klasse, attach. */
export function rowEntities(it: IoItem): { key: string; name: string; cls: string; attach: string; v?: string }[] {
  if (isSensor(it.type)) return sensorEntities(it).map((e) => ({ ...e, cls: 'HaSensor' }));
  const base = it.label ?? defaultLabel(it.name);
  const k = haKey(it.name);
  const sub = (s: string) => `${base} ${tr(s, undefined, deviceLang())}`;
  if (it.type === 'battery')
    return [
      { key: `${k}_v`, name: sub('Voltage'), cls: 'HaSensor', attach: 'attachV' },
      { key: `${k}_pct`, name: sub('Charge'), cls: 'HaSensor', attach: 'attachP' },
    ];
  if (it.type === 'gnss')
    return [
      { key: k, name: base, cls: 'HaDeviceTracker', attach: 'attachTracker' },
      { key: `${k}_alt`, name: sub('Altitude'), cls: 'HaSensor', attach: 'attachAlt' },
      { key: `${k}_sats`, name: sub('Satellites'), cls: 'HaSensor', attach: 'attachSats' },
    ];
  return [];
}
const PULL: Record<string, string> = { up: 'SyPull::Up', down: 'SyPull::Down', none: 'SyPull::None' };
const START: Record<string, string> = { off: 'SyStart::Off', on: 'SyStart::On', restore: 'SyStart::Restore' };

function haEntity(it: IoItem): string | null {
  if (!it.ha) return null;
  switch (it.type) {
    case 'power':
    case 'st7735':
    case 'ssd1306':
      return null;
    case 'input':
      return 'HaBinarySensor';
    case 'button':
      return 'HaButtonEvent';
    case 'output':
    case 'relay':
      return 'HaSwitch';
    case 'pwm':
      return it.ha_as === 'light' ? 'HaLight' : 'HaNumber';
    default:
      return 'HaSensor';
  }
}

/** Zeiger auf die Versorgungs-Zeile (Mitglied derselben Tabelle) oder nullptr. */
const pwr = (it: IoItem) => (it.power ? `&${it.power}` : 'nullptr');

/** Konstruktor-Argumente je Art (Standardwerte wie in SketchyardIO.h). */
function ctorArgs(it: IoItem, wire?: string): string {
  const pull = PULL[it.pull ?? 'up'];
  const inv = String(it.invert ?? (it.pull ?? 'up') !== 'down');
  const high = String(it.active === 'high');
  switch (it.type) {
    case 'input':
      return `${it.pin}, ${pull}, ${inv}, ${it.debounce_ms ?? 30}`;
    case 'button':
      return `${it.pin}, ${pull}, ${inv}, ${it.debounce_ms ?? 30}, ${it.long_ms ?? 500}, ${it.multi_ms ?? 400}`;
    case 'output':
    case 'relay':
      return `${it.pin}, ${high}, ${START[it.start ?? 'off']}`;
    case 'pwm':
      return `${it.pin}, ${high}, ${it.freq ?? 1000}, ${START[it.start ?? 'off']}`;
    case 'analog': {
      const s = it.scale;
      return s ? `${it.pin}, ${num(s[0])}, ${num(s[1])}, ${num(s[2])}, ${num(s[3])}, ${num(it.filter ?? 0)}, ${it.interval_ms ?? 200}` : `${it.pin}, 0, SyAnalog::RAW_MAX, 0, SyAnalog::RAW_MAX, ${num(it.filter ?? 0)}, ${it.interval_ms ?? 200}`;
    }
    case 'pulse':
      return `${it.pin}, ${pull}, ${inv}, ${it.lockout_ms ?? 30}, ${num(it.per_unit ?? 1)}`;
    case 'ds18b20':
      return `${it.pin}, ${it.index ?? 0}, ${it.rom ? `sy_rom_${it.name}` : 'nullptr'}, ${it.interval_ms ?? 10000}`;
    case 'dht22':
      return `${it.pin}, ${it.interval_ms ?? 10000}`;
    case 'power':
      return `${it.pin}, ${String((it.active ?? 'high') === 'high')}, ${START[it.start ?? 'on']}, ${it.settle_ms ?? 500}`;
    case 'battery':
      return `${it.pin}, ${it.pin2 ?? 'SyBattery::NO_PIN'}, ${String((it.active ?? 'high') === 'high')}, ${num(it.factor ?? 2)}, ${it.interval_ms ?? 60000}`;
    case 'gnss':
      return `${it.pin}, ${it.pin2 ?? 'SyGnss::NO_PIN'}, ${it.baud ?? 9600}, ${pwr(it)}, ${it.pins?.rst ?? 'SyGnss::NO_PIN'}, ${String((it.active ?? 'high') === 'high')}, ${it.interval_ms ?? 10000}`;
    case 'st7735': {
      const p = it.pins ?? {};
      const np = 'SyST7735::NO_PIN';
      return `${it.pin}, ${p.dc ?? np}, ${p.rst ?? np}, ${p.sclk ?? np}, ${p.mosi ?? np}, ${p.bl ?? np}, SyST7735::${PANEL_ENUM[it.panel ?? 'mini160x80_plugin']}, ${it.rotation ?? 1}, ${it.text_size ?? 2}, ${pwr(it)}`;
    }
    case 'ssd1306':
      return `${wire ?? 'Wire'}, ${it.pin}, ${it.pin2}, 0x${(it.address ?? 0x3c).toString(16)}, ${it.pins?.rst ?? 'SySSD1306::NO_PIN'}, ${it.width ?? 128}, ${it.height ?? 64}, ${it.text_size ?? 1}, ${pwr(it)}, ${it.rotation ?? 0}`;
    default: {
      const addr = it.address ?? I2C_ADDR[it.type]![0];
      return `${wire ?? 'Wire'}, ${it.pin}, ${it.pin2}, 0x${addr.toString(16)}, ${it.interval_ms ?? 10000}`;
    }
  }
}

/**
 * sketchyard_io.h – nur Konstanten + Objekte; die Logik steckt in der Geräte-Bibliothek.
 * withLib=false (Board ohne Bibliothek): nur die Konstanten.
 */
export function ioHeader(def: DeviceDef, items: IoItem[], opts: { withLib: boolean; ha: boolean; boardTitle?: string; family?: string }): string {
  const L: string[] = [
    '// Generated automatically by Sketchyard – do not edit by hand.',
    `// Pin table (I/O) of device ${def.name}${opts.boardTitle ? ` (${opts.boardTitle})` : ''}.`,
    '// In code:  io.NAME.on() / .off() / .isOn() / .clicked() / .value() …   or raw: digitalRead(NAME)',
    '// node.begin() sets the idle levels first thing (without blocks: io.begin() in setup(), io.loop() in loop()).',
    '#pragma once',
  ];
  if (!items.length) return L.join('\n') + '\n';
  if (opts.withLib) {
    L.push('#include <SketchyardIO.h>');
    // Sensoren: nur die gebrauchten Köpfe (jeder zieht seine Bibliothek nach)
    for (const h of new Set(items.map((i) => SENSOR_HEADER[i.type]).filter(Boolean))) L.push(`#include <${h}>`);
  } else L.push('#include <Arduino.h>');
  L.push('');
  const w = Math.max(...items.map((i) => i.name.length));
  for (const it of items)
    L.push(`static constexpr uint8_t ${it.name.padEnd(w)} = ${String(it.pin).padStart(2)};  // ${TYPE_TEXT[it.type]}${isI2c(it.type) ? ` SDA (SCL ${it.pin2})` : ''}${it.label && it.label !== TYPE_TEXT[it.type] ? ` – ${it.label}` : ''}`);
  if (!opts.withLib) return L.join('\n') + '\n';

  const roms = items.filter((i) => i.type === 'ds18b20' && i.rom);
  if (roms.length) {
    L.push('');
    for (const it of roms) L.push(`static const uint8_t sy_rom_${it.name}[8] = {${it.rom!.match(/../g)!.map((x) => `0x${x.toUpperCase()}`).join(', ')}};`);
  }
  const wires = i2cBuses(items, opts.family ?? '').rowWire;
  L.push('', 'struct SyIoTable : SyIoControl {');
  items.forEach((it, i) => L.push(`  ${CLASS[it.type]} ${it.name}{${ctorArgs(it, wires.get(i))}};`));
  const ha = opts.ha ? items.filter((i) => haEntity(i)) : [];
  if (ha.length) {
    L.push('#if SY_HA', '  struct {');
    for (const it of ha) {
      if (isMulti(it.type)) {
        for (const e of rowEntities(it)) L.push(`    ${e.cls} ${haVar(e.key)}{${cStr(e.key)}};`);
        continue;
      }
      const cls = haEntity(it)!;
      L.push(`    ${cls} ${haVar(haKey(it.name))}{${cStr(haKey(it.name))}${cls === 'HaLight' ? ', HaLight::Brightness' : ''}};`);
    }
    L.push('  } ha;', '#endif');
  }
  L.push('  SyIoTable() {');
  const done = new Set<string>();
  for (const it of items) {
    if (isOut(it.type)) L.push(`    ${it.name}.setName(${cStr(it.label ?? defaultLabel(it.name))});`);
    if (it.interlock && !done.has(it.name)) {
      const p = items.find((x) => x.name === it.interlock)!;
      const pause = Math.max(it.pause_ms ?? 0, p.pause_ms ?? 0) || 500;
      L.push(`    ${it.name}.interlock(${p.name}, ${pause});`);
      done.add(it.name).add(p.name);
    }
    if (isOut(it.type) && it.max_on_s) L.push(`    ${it.name}.setMaxOn(${Math.round(it.max_on_s * 1000)}UL);`);
    if ((it.type === 'analog' || it.type === 'pulse' || isSensor(it.type)) && it.precision !== undefined) L.push(`    ${it.name}.setPrecision(${it.precision});`);
    if (isSensor(it.type) && it.offset) L.push(`    ${it.name}.setOffset(${num(it.offset)});`);
    if (it.type === 'pulse' && it.keep !== false) L.push(`    ${it.name}.setKeep(${cStr(haKey(it.name))}, ${Math.round(it.save_min ?? 10)});`);
    if (DISPLAY_TYPES.includes(it.type) && it.button) L.push(`    ${it.name}.attachButton(${it.button});`);
  }
  if (ha.length) {
    L.push('#if SY_HA');
    for (const it of ha) {
      if (isMulti(it.type)) {
        for (const s of rowEntities(it)) {
          const v = `ha.${haVar(s.key)}`;
          L.push(`    ${v}.setName(${cStr(s.name)});`);
          if (it.icon && (s.v === 't' || s.cls === 'HaDeviceTracker')) L.push(`    ${v}.setIcon(${cStr(it.icon)});`);
          L.push(`    ${it.name}.${s.attach}(${v});`);
        }
        continue;
      }
      const e = `ha.${haVar(haKey(it.name))}`;
      L.push(`    ${e}.setName(${cStr(it.label ?? defaultLabel(it.name))});`);
      if (it.icon) L.push(`    ${e}.setIcon(${cStr(it.icon)});`);
      if (it.device_class) L.push(`    ${e}.setDeviceClass(${cStr(it.device_class)});`);
      if ((it.type === 'analog' || it.type === 'pulse') && it.unit) L.push(`    ${e}.setUnit(${cStr(it.unit)});`);
      if ((it.type === 'analog' || it.type === 'pulse') && it.precision !== undefined) L.push(`    ${e}.setPrecision(${it.precision});`);
      if (it.type === 'analog') L.push(`    ${e}.setStateClass("measurement");`);
      L.push(`    ${it.name}.attach(${e});`);
    }
    L.push('#endif');
  }
  L.push('  }', '};', '/** The pin table: io.NAME */', 'inline SyIoTable io;', '');
  return L.join('\n');
}
