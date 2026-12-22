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
import { extProfile, extLabel, extPins, EXT_MAX_STEPPERS, EXT_MAX_STRIPS, type ExtNeed, type ExtProfile } from './extboards.js';
import { curLang, deviceLang, tr } from './i18n.js';
import type { DeviceDef } from './store.js';
import { MODULES, moduleOf, hasFeature, parseAddr, onModulesChanged, ownUnavailable, TOKEN_RE, isHost, entityActive, type ModuleDef, type EntitySpec } from './modules.js';

// ---------- Datenmodell ----------

// Arten und ihr Wissen kommen aus den Modul-Manifesten (src/modules/*.json, docs/modul-manifest.md).
export type IoType = string;
const ids = (f: (m: ModuleDef) => unknown) => MODULES.filter(f).map((m) => m.id);
// Abgeleitete Listen: an Ort und Stelle befüllt (refreshTypes), damit eigene Module (A23) nach dem
// Einlesen überall gelten, ohne dass sich die exportierten Objekte ändern.
export const IO_TYPES: readonly IoType[] = [];
export const SENSOR_TYPES: IoType[] = [];
export const I2C_TYPES: IoType[] = [];
export const DISPLAY_TYPES: IoType[] = [];
const isSensor = (t: IoType) => SENSOR_TYPES.includes(t);
const isI2c = (t: IoType) => I2C_TYPES.includes(t);
/** Zeilen mit mehreren HA-Entitäten (Sensoren, Akku, GPS) */
const isMulti = (t: IoType) => !!moduleOf(t)?.ha?.entities;
const mod = (t: IoType) => moduleOf(t)!;

/** Messwerte je Sensor: t = Temperatur, h = Feuchte, p = Luftdruck */
export const SENSOR_VALUES: Record<IoType, string[]> = {};
/** I2C-Adressen (erste = Standard) */
export const I2C_ADDR: Record<IoType, number[]> = {};
/** ST7735-Panels (Bibliothek: INITR_…) – Versatz, Farbreihenfolge, Invertierung je Bauform */
export const ST7735_PANELS: readonly string[] = [];
/** Zusatz-Pins je Art (pins.*) */
export const EXTRA_PINS: Record<IoType, string[]> = {};

/**
 * Registry-Bibliotheken je Modul, feste Versionen (geprüft: Lizenz MIT/BSD/Apache-2.0, siehe
 * THIRD_PARTY.md). Profile installieren keine Abhängigkeiten – deshalb alle aufgeführt.
 */
export const SENSOR_LIBS: Record<IoType, string[]> = {};
export const OUTPUT_TYPES: IoType[] = [];
export const INPUT_TYPES: IoType[] = [];

const fill = <T>(a: readonly T[], v: T[]) => (a as T[]).splice(0, a.length, ...v);
const refill = <T>(o: Record<string, T>, e: [string, T][]) => {
  for (const k of Object.keys(o)) delete o[k];
  for (const [k, v] of e) o[k] = v;
};
function refreshTypes() {
  fill(IO_TYPES, MODULES.map((m) => m.id));
  fill(SENSOR_TYPES, ids((m) => m.check === 'sensor'));
  fill(I2C_TYPES, ids((m) => m.i2c));
  fill(DISPLAY_TYPES, ids((m) => m.refs?.includes('button')));
  refill(SENSOR_VALUES, MODULES.filter((m) => m.check === 'sensor').map((m) => [m.id, (m.ha?.entities ?? []).flatMap((e) => (e.v ? [e.v] : []))]));
  refill(I2C_ADDR, MODULES.filter((m) => m.i2c).map((m) => [m.id, m.i2c!.addresses.map(parseAddr)]));
  fill(ST7735_PANELS, [...new Set(MODULES.flatMap((m) => Object.keys(m.maps?.panel ?? {})))]);
  refill(EXTRA_PINS, MODULES.map((m) => [m.id, m.pins.filter((p) => p.key.startsWith('pins.')).map((p) => p.key.slice(5))] as [string, string[]]).filter(([, k]) => k.length));
  refill(SENSOR_LIBS, MODULES.filter((m) => m.libs?.length).map((m) => [m.id, m.libs!.map((l) => l.lib)]));
  fill(OUTPUT_TYPES, ids((m) => m.check === 'basic' && m.pins[0].need === 'out'));
  fill(INPUT_TYPES, ids((m) => m.check === 'basic' && m.pins[0].need === 'in'));
}
refreshTypes();
onModulesChanged(refreshTypes);

/** Bibliotheken (name@version), die die Sensoren der Tabelle brauchen – ohne Doppelte. */
export function ioLibs(items: IoItem[]): string[] {
  const s = new Set<string>();
  for (const it of items) for (const l of SENSOR_LIBS[it.type] ?? []) s.add(l);
  return [...s];
}

export interface IoItem {
  name: string;
  /** GPIO; bei I2C-Sensoren SDA; mit exp: Kanal des Port-Expanders */
  pin: number;
  type: IoType;
  /** Port-Expander: Name der Expander-Zeile (PCF8574 …), pin ist dann dessen Kanal */
  exp?: string;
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
  /** Analog, nur ESP32: Pin in Millivolt lesen (werkskalibriert) – scale rechnet dann ab mV */
  mv?: boolean;
  filter?: number;
  interval_ms?: number;
  /** Analog/Impuls */
  unit?: string;
  precision?: number;
  /** A33, Zahlenwerte in HA (HaSensor): Änderung unter deadband nicht senden; höchstens alle min_interval s senden.
   *  Zurückgehaltene Werte gehen nach der Mindestzeit raus. Fehlt/0 = aus. Ab Bibliothek 0.20.0. */
  deadband?: number;
  min_interval?: number;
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
  pins?: Record<string, number>;
  /** Display */
  panel?: string;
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
  /** Eigene Felder neuer Module (params im Manifest) */
  [param: string]: unknown;
}

const isOut = (t: IoType) => hasFeature(t, 'switch');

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
    const netRow = moduleOf(String(it.type))?.check === 'net';
    if (netRow) {
      if (it.pin !== undefined || it.pin2 !== undefined || it.pins !== undefined) throw new UserError(`${where}: ${tr('this type uses the network and has no pins – remove “pin”')}`);
    } else if (!Number.isInteger(it.pin) || it.pin < 0 || it.pin > 99) throw new UserError(`${where}: ${tr('“pin” must be the GPIO number')}`);
    const off = ownUnavailable.get(String(it.type));
    if (off) throw new UserError(`${where}: ${tr('own module “{id}” is not available: {why} (Settings → Modules)', { id: String(it.type), why: off[curLang()] })}`);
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
    // Netz-Arten (Modbus TCP …): nicht öfter als alle 100 ms abfragen
    num('interval_ms', netRow ? 100 : 10, 3600000);
    num('precision', 0, 6);
    num('deadband', 0, 1e6);
    num('min_interval', 0, 65535);
    if (it.min_interval !== undefined && !Number.isInteger(it.min_interval)) throw new UserError(`${where}: ${tr('“{key}” is a whole number', { key: 'min_interval' })}`);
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
    if (it.mv !== undefined && typeof it.mv !== 'boolean') throw new UserError(`${where}: ${tr('“{key}” is true or false', { key: 'mv' })}`);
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
    if (!isI2c(it.type) && mod(it.type).pins.some((p) => p.key === 'pin2') && it.pin2 !== undefined &&(!Number.isInteger(it.pin2) || it.pin2 < 0 || it.pin2 > 99)) throw new UserError(`${where}: ${tr('“pin2” must be the GPIO number')}`);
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
    // eigene Felder neuer Module (params im Manifest)
    for (const [k, p] of Object.entries(mod(it.type).params ?? {})) {
      const v = it[k];
      if (v === undefined || v === '') {
        if (p.required) throw new UserError(`${where}: ${tr('“{key}” is missing', { key: k })}`);
        continue;
      }
      if (p.type === 'host' && !isHost(v)) throw new UserError(`${where}: ${tr('“{key}” = IPv4 address (192.168.1.50) or host name, without http://, port, user or password', { key: k })}`);
      if (p.type === 'bool' && typeof v !== 'boolean') throw new UserError(`${where}: ${tr('“{key}” is true or false', { key: k })}`);
      if (p.type === 'enum' && !p.values!.includes(String(v))) throw new UserError(`${where}: ${tr('“{key}” is one of {list}', { key: k, list: p.values!.join(', ') })}`);
      if (p.type === 'text' && (typeof v !== 'string' || v.length > 64 || /["\\\n]/.test(v))) throw new UserError(`${where}: ${tr('“{key}” text without " and \\, max. 64 characters', { key: k })}`);
      if (p.type === 'int' || p.type === 'number') {
        const min = p.min ?? -1e9, max = p.max ?? 1e9;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new UserError(`${where}: ${tr('“{key}” {min}–{max}', { key: k, min, max })}`);
        if (p.type === 'int' && !Number.isInteger(v)) throw new UserError(`${where}: ${tr('“{key}” is a whole number', { key: k })}`);
      }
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
    ref('power', 'power', ids((m) => m.refs?.includes('power')));
    ref('button', 'button', DISPLAY_TYPES);
  }
  // Port-Expander: exp = Name einer Expander-Zeile, pin = Kanal
  for (const it of items) {
    if (it.exp === undefined) continue;
    if (typeof it.exp !== 'string' || !it.exp) throw new UserError(`io ${it.name}: ${tr('“{key}” = name of another row', { key: 'exp' })}`);
    const x = items.find((r) => r.name === it.exp);
    const xe = x ? moduleOf(String(x.type))?.expander : undefined;
    // Erweiterungsboard (A34) nimmt zusätzlich PWM/Analog (feature ext)
    if (!hasFeature(it.type, 'expander') && !(xe?.ext && (hasFeature(it.type, 'ext') || hasFeature(it.type, 'extonly'))))
      throw new UserError(`io ${it.name}: ${tr('“exp” only for {list}', { list: ids((m) => !!m.features?.includes('expander') || (!!xe?.ext && (!!m.features?.includes('ext') || !!m.features?.includes('extonly')))).join(', ') })}`);
    const ch = xe?.channels;
    if (!x || !ch) throw new UserError(`io ${it.name}: ${tr('“exp” must name a port expander row – “{name}” is none', { name: it.exp })}`);
    if (!Number.isInteger(it.pin) || it.pin < 0 || it.pin >= ch) throw new UserError(`io ${it.name}: ${tr('{name} has channels 0–{max}', { name: it.exp, max: ch - 1 })}`);
    if (it.pull === 'down') throw new UserError(`io ${it.name}: ${tr('pull-down is not possible on a port expander – use pull “up” (contact to GND)')}`);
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
    { /** ESP8266: Spannung an A0 bei Vollausschlag (Teiler auf dem Board, NodeMCU/D1 mini 3,2 V) */ a0Max?: number; error?: Record<string, string>; warn?: Record<string, string>; onboard?: Record<string, string>; labels?: Record<string, string>; bus?: Record<string, string>; spi?: { miso: number; sck: number; mosi: number } }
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
  /** Doppelte Stiftleiste (D1 Mini ESP32): innere Reihen, gleich lang wie left/right; left/right sind dann die äußeren */
  leftIn?: (number | string | [number, string] | null)[];
  rightIn?: (number | string | [number, string] | null)[];
  absent?: Record<string, string>;
  /** Bild nur mit Hardware-Profil (layout im Profil), nicht für jedes Gerät mit diesem Board */
  profile?: boolean;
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
  /** Doppelte Stiftleiste: innere Reihen (left/right = äußere) */
  leftIn?: LayoutPin[];
  rightIn?: LayoutPin[];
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
  return { id, title: l.title, boards: l.for, source: l.source, checked: l.checked === 'real' || l.checked === 'wokwi' ? l.checked : 'docs', look: l.look, usb: l.usb, gap: l.gap, left: side(l.left), right: side(l.right), ...(l.leftIn && l.rightIn ? { leftIn: side(l.leftIn), rightIn: side(l.rightIn) } : {}), absent };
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
  /** Hardware-Profil: am Modul nicht herausgeführt (gesperrt, übersteuerbar) */
  absent?: string;
}
export interface BoardPins {
  family: string;
  title: string;
  adcMax: number;
  /** ESP8266: Spannung an A0 bei Vollausschlag, nur wenn das Board bekannt ist (NodeMCU/D1 mini 3,2 V); fehlt = fragen */
  a0Max?: number;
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

/** Alle bekannten Boards je Familie: generisch ('') + Varianten + Boards mit Bild (Golden-Tests). */
export function knownBoards(): { family: string; chip: string; board: string }[] {
  return FAMILIES.flatMap((f) => {
    const ids = new Set(['', ...Object.keys(f.variants ?? {}), ...Object.values(f.boards ?? {}).flatMap((l) => Object.keys(l.for))]);
    return [...ids].map((board) => ({ family: f.family, chip: f.chips[0], board }));
  });
}

export function familyForChip(chip: string): FamilyJson | undefined {
  return FAMILIES.find((f) => f.chips.includes(chip));
}

/** Pins eines Boards: Familie (aus build.chip/build.mcu) + Besonderheiten der Board-Variante. */
export function boardPins(chip: string, boardId: string, options: Record<string, string> = {}, layoutId?: string): BoardPins | null {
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
      // Variante: eigener Hinweis, "" = Familienhinweis gilt hier nicht (z. B. GPIO16/17 ohne PSRAM)
      ...((v?.warn?.[g] ?? p.warn) ? { warn: tr((v?.warn?.[g] ?? p.warn)!) } : {}),
      ...(p.error || v?.error?.[g] || (opi && p.opi) ? { error: tr((v?.error?.[g] ?? p.error ?? p.opi)!) } : {}),
      ...(p.note ? { note: tr(p.note) } : {}),
      ...(v?.onboard?.[g] ? { onboard: tr(v.onboard[g]) } : {}),
    };
  });
  // layoutId: nur dieses Bild (Hardware-Profil auf generischem Board wie ESP-01; Doku, Tests).
  // Bilder mit profile: true gibt es nur so – ein beliebiges generisches Modul bekommt sie nicht.
  const own = layoutId && f.boards && Object.hasOwn(f.boards, layoutId) ? [[layoutId, f.boards[layoutId]] as const] : undefined;
  const layouts = (own ?? Object.entries(f.boards ?? {}).filter(([, l]) => !l.profile && Object.hasOwn(l.for, boardId))).map(([id, l]) => boardLayout(f, id, l, boardId));
  const suggest = layouts.length || f.nopicture?.includes(boardId) ? [] : Object.values(f.boards ?? {}).filter((l) => !l.profile).flatMap((l) => Object.entries(l.for).map(([board, name]) => ({ board, name })));
  const uniq = suggest.filter((s, i) => suggest.findIndex((x) => x.board === s.board) === i);
  return { family: f.family, title: f.title, adcMax: f.adcMax, ...(v?.a0Max ? { a0Max: v.a0Max } : {}), pins, pdWarn: f.pdWarn && tr(f.pdWarn), adc2Warn: f.adc2Warn && tr(f.adc2Warn), source: f.source, spi: v?.spi ?? f.spi, layouts, suggest: uniq };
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
  /** Netzwerk vom Baustein network (WLAN oder Ethernet), nicht LoRa. undefined = wie früher aus wifi/ethernetCs */
  net?: boolean;
  /** LoRa-Gerät (Baustein lora): hat kein Netzwerk */
  lora?: boolean;
  ha?: boolean;
  buses?: Set<string>;
  /** Hardware-Profil: fest verbaute Hardware je GPIO (gesperrt, je Zeile übersteuerbar) */
  fixed?: Record<number, string>;
  /** Hardware-Profil: GPIO, die das Modul nicht herausführt (gesperrt, je Zeile übersteuerbar) */
  absent?: Record<number, string>;
  /** Hardware-Profil: vorbelegte Zeilen (Pin + Art) – deren Board-Hinweis ist dann kein Hinweis mehr */
  profileRows?: { pin: number; type: IoType }[];
}

/** Deutscher Kurztext der Art (Kommentar in sketchyard_io.h, wie bisher) */
export const ioTypeText = (t: IoType) => moduleOf(t)?.text ?? t;

/** Wert eines Pins der Zeile: pin, pin2 oder pins.<name> */
const pinValue = (it: IoItem, key: string): number | undefined => (key === 'pin' ? it.pin : key === 'pin2' ? it.pin2 : it.pins?.[key.slice(5)]);
/** Kanäle einer exp-Zeile (Schrittmotor: STEP, DIR, EN) – nur belegte Pins */
export const expChannels = (it: IoItem): { key: string; role: string; ch: number }[] =>
  !it.exp ? [] : (moduleOf(it.type)?.pins ?? []).map((s) => ({ key: s.key, role: s.role ?? '', ch: pinValue(it, s.key)! })).filter((x) => x.ch !== undefined);

/**
 * Alle Pins einer Zeile mit Aufgabe (role, für Meldungen), Fähigkeit (need) und Bus-Kennung (share:
 * „row“ = nur diese Zeile; I2C/1-Wire = Bus, den sich mehrere Zeilen teilen dürfen).
 */
export function rowPins(it: IoItem): { gpio: number; role: string; need: 'in' | 'out' | 'adc' | 'i2c'; share: string; cap?: 'irq' }[] {
  const out: ReturnType<typeof rowPins> = [];
  // Kanal eines Port-Expanders: belegt keinen GPIO
  if (it.exp) return out;
  const m = moduleOf(it.type);
  for (const p of m?.pins ?? []) {
    const gpio = pinValue(it, p.key);
    if (gpio === undefined || gpio === null) continue;
    // cap nur bei check kind (Interrupt-Eingang, z. B. Echo des HC-SR04); basic prüft pwm/irq selbst
    // UART-Bus (uart.share, z. B. Modbus RTU): Zeilen am selben RX/TX-Paar dürfen sich die Pins teilen
    // (weitere Pins wie DE der Bus-Zeilen: gleicher Pin am selben Bus erlaubt)
    const share =
      p.share === 'i2c'
        ? `i2c:${it.pin}/${it.pin2}`
        : m?.uart?.share
          ? p.key === 'pin' || p.key === 'pin2'
            ? `uart:${it.pin}/${it.pin2 ?? '-'}`
            : `uart:${it.pin}/${it.pin2 ?? '-'}:${p.role ?? p.key}`
          : (p.share ?? 'row');
    out.push({ gpio, role: p.role ?? '', need: p.need, share, ...(m?.check === 'kind' && p.cap === 'irq' ? { cap: 'irq' as const } : {}) });
  }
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
    const absent = ctx.absent?.[gpio];
    if (absent) {
      if (items[i].override) add(i, 'warn', 'absent', `${role}${p.label}: ${tr('not on the header of this board: {what} – overridden', { what: absent })}`);
      else add(i, 'error', 'absent', `${role}${p.label}: ${tr('not on the header of this board: {what} (hardware profile) – choose another pin or override', { what: absent })}`);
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
    const m = mod(it.type);
    // Arten, die (noch) nur auf ESP32 gehen: keine Pin-Prüfung, nur diese Meldung
    if (m.esp32Only && !b.family.startsWith('esp32')) add(i, 'error', 'esp32only', tr('{type} works only on ESP32 boards so far', { type: m.text }));
    else if (m.families && !m.families.includes(b.family)) add(i, 'error', 'family', tr('{type} does not work on this board ({board}) – possible: {list}', { type: m.text, board: b.title, list: m.families.join(', ') }));
    else if (m.check === 'net') {
      if (ctx.lora) add(i, 'error', 'nonet', tr('{type} needs WiFi or Ethernet – a LoRa device has no network', { type: m.text }));
      else if (!(ctx.net ?? (ctx.wifi || ctx.ethernetCs !== undefined))) add(i, 'error', 'nonet', tr('{type} needs a network connection – choose WiFi or Ethernet in the tab Blocks', { type: m.text }));
    } else if (m.features?.includes('extonly') && !it.exp) {
      add(i, 'error', 'extonly', tr('{type} works only on an extension board – add a row “{ext}” and choose NAME.D2 … as pin', { type: m.text, ext: moduleOf('sy_ext')?.text ?? 'sy_ext' }));
    } else if (it.exp) {
      // Kanal eines Port-Expanders: keine GPIO-Prüfung (Boot-Pin, fehlend/gesperrt, doppelt, ADC …) – pin ist der Kanal
      const x = items.find((r) => r.name === it.exp);
      if (x && moduleOf(String(x.type))?.expander?.ext) checkExtPin(i, it, x);
      else if (it.active === 'high' && isOut(it.type) && moduleOf(String(x?.type))?.expander?.weakHigh)
        add(i, 'warn', 'expweak', tr('{name}.{ch}: high gives only about 0.1 mA on this expander – connect the load against VCC and use “active low”', { name: it.exp, ch: it.pin }));
    } else if (m.check === 'sensor') checkSensorPins(i, it, m);
    else if (m.check === 'kind') checkKindPins(i, it, m);
    else if (!checkBasicPin(i, it, m)) return;
    if (it.type === 'analog' && it.mv && !b.family.startsWith('esp32') && !it.exp) add(i, 'error', 'mv', tr('Read in mV works only on ESP32 boards – switch it off (the value is then 0–{max})', { max: b.adcMax }));
    if (it.ha && !ctx.ha && m.ha) add(i, 'warn', 'noha', tr('HA checkbox: switch on the block “ha” for it (otherwise no entity)'));
    if (m.pins[0]?.cap === 'pwm' && !it.exp) pwmFreqs.add(it.freq ?? 1000);
  });

  /** Pin auf dem Erweiterungsboard (A34): gleiche Regeln wie die Firmware (ext_profiles.h), dazu die Grenzen der Bibliothek. */
  function checkExtPin(i: number, it: IoItem, x: IoItem) {
    const p = extProfile(x.board);
    const at = `${x.name}.${extLabel(p, it.pin)}`;
    if (it.pin >= p.pins) return add(i, 'error', 'nopin', tr('{pin} does not exist on the {board}', { pin: `${x.name}.${it.pin}`, board: p.title }));
    if (p.link.includes(it.pin)) return add(i, 'error', 'extlink', tr('{pin}: connection to the main controller (RX/TX) – choose another pin', { pin: at }));
    const list = (need: ExtNeed) => extPins(p, need).map((n) => extLabel(p, n)).join(', ');
    if (it.type === 'analog') {
      if (!p.adc.includes(it.pin)) add(i, 'error', 'noadc', `${at} ${tr('is not an analog pin –')} ${list('adc')}`);
      if (it.mv) add(i, 'error', 'mv', tr('Read in mV does not work on the extension board – switch it off (the value is then 0–1023)'));
      return;
    }
    if (hasFeature(it.type, 'extonly')) {
      // Servo, DS18B20, Schrittmotor, Streifen: jeder Pin der Zeile ist ein Kanal desselben Boards
      const miss = mod(it.type).pins.filter((s) => s.required && pinValue(it, s.key) === undefined).map((s) => s.role ?? s.key);
      if (miss.length) add(i, 'error', 'pinmissing', tr('pins missing: {list}', { list: miss.join(', ') }));
      for (const c of expChannels(it)) {
        const lab = `${x.name}.${extLabel(p, c.ch)}`;
        const role = c.role ? `${tr(c.role)} ` : '';
        if (c.ch >= p.pins) add(i, 'error', 'nopin', role + tr('{pin} does not exist on the {board}', { pin: `${x.name}.${c.ch}`, board: p.title }));
        else if (p.link.includes(c.ch)) add(i, 'error', 'extlink', role + tr('{pin}: connection to the main controller (RX/TX) – choose another pin', { pin: lab }));
        else if (p.adcOnly.includes(c.ch)) add(i, 'error', 'extadconly', role + tr('{pin} is analog only – choose another pin', { pin: lab }));
      }
      if (it.type !== 'ext_ds18b20') add(i, 'warn', 'extsupply', tr('Supply {type} from its own source, not from the 5 V pin of the extension board – common GND', { type: mod(it.type).text }));
      return;
    }
    if (p.adcOnly.includes(it.pin)) return add(i, 'error', 'extadconly', tr('{pin} is analog only – choose another pin', { pin: at }));
    if (mod(it.type).pins[0]?.cap === 'pwm') {
      if (!p.pwm.includes(it.pin)) add(i, 'error', 'noout', `${at}: ${tr('cannot do PWM')} (${list('pwm')})`);
      if (it.active !== 'high') add(i, 'error', 'extpwmhigh', tr('{pin}: PWM on the extension board is always active high – choose “active high” (low side: N-MOSFET)', { pin: at }));
      if (it.freq !== undefined && it.freq !== 1000) add(i, 'warn', 'extfreq', tr('{pin}: the extension board has a fixed PWM frequency (about 490/980 Hz) – the frequency is ignored', { pin: at }));
      return;
    }
    // Eingänge: Kontakt gegen GND (aktiv low) – vor der ersten Meldung des Boards liest die Bibliothek „offen“ = High
    if ((it.type === 'input' || it.type === 'button') && it.invert === false) add(i, 'error', 'extactive', tr('{pin}: inputs on the extension board switch against GND (active low) – an active-high input would read as pressed until the board answers', { pin: at }));
  }

  /** Ein Pin (Eingang, Ausgang, PWM, Analog, Impuls): Fähigkeit nach need/cap. false = Pin unbrauchbar. */
  function checkBasicPin(i: number, it: IoItem, m: ModuleDef): boolean {
    const p = pinOk(i, it.pin);
    if (!p) return false;
    const spec = m.pins[0];
    const need = (cap: string, code: string, text: string) => {
      if (!p.caps.includes(cap)) {
        add(i, 'error', code, `${p.label}: ${text}${p.note ? ` (${p.note})` : ''}`);
        return false;
      }
      return true;
    };
    if (spec.need === 'adc') {
      if (!p.adc) add(i, 'error', 'noadc', `${p.label} ${tr('is not an analog pin –')} ${b!.pins.filter((x) => x.adc && !x.error).map((x) => x.label).join(', ')}`);
      else if (p.adc2) add(i, ctx.wifi ? 'error' : 'warn', 'adc2', `${p.label}: ${b!.adc2Warn ?? tr('ADC2 – not usable with WiFi')}`);
    } else if (spec.need === 'out') {
      need(spec.cap === 'pwm' ? 'pwm' : 'out', 'noout', spec.cap === 'pwm' ? tr('cannot do PWM') : tr('cannot be an output'));
    } else {
      if (need('in', 'noin', tr('cannot be an input'))) {
        const pull = it.pull ?? 'up';
        if (pull === 'up') need('pu', 'nopu', tr('has no internal pull-up – use an external resistor and choose “Pull resistor: none (external resistor)”'));
        if (pull === 'down') {
          if (need('pd', 'nopd', tr('has no internal pull-down – use an external resistor and choose “Pull resistor: none (external resistor)”')) && b!.pdWarn) add(i, 'warn', 'pd-erratum', `${p.label}: ${b!.pdWarn}`);
        }
        if (spec.cap === 'irq') need('irq', 'noirq', tr('cannot do interrupts – use another pin for pulses'));
      }
    }
    return true;
  }

  /** Sensor-Pins: Daten-Pin (DS18B20/DHT22) oder SDA+SCL; brauchen Ein- und Ausgang (Open-Drain). */
  function checkSensorPins(i: number, it: IoItem, m: ModuleDef) {
    const i2c = isI2c(it.type);
    for (const spec of m.pins) {
      const g = pinValue(it, spec.key);
      if (g === undefined && spec.key.startsWith('pins.')) continue;
      const role = spec.role ? `${spec.role} ` : '';
      const p = pinOk(i, g!, role);
      if (!p) continue;
      if (!p.caps.includes('in') || !p.caps.includes('out')) add(i, 'error', 'nobidir', `${role}${p.label}: ${i2c ? tr('cannot send and receive – I2C needs an input/output') : tr('cannot send and receive – the sensor needs an input/output')}${p.note ? ` (${p.note})` : ''}`);
      else if (!p.caps.includes('pu')) add(i, 'error', 'nopu', `${role}${p.label}: ${i2c ? tr('does not work for I2C (no pull-up, no open drain)') : tr('does not work for this sensor (no pull-up, no open drain)')}`);
    }
  }

  /** Versorgung, Akku, GPS, Displays: alle Pins der Zeile mit ihrer Aufgabe prüfen. */
  function checkKindPins(i: number, it: IoItem, m: ModuleDef) {
    const miss = m.pins.filter((s) => s.required && pinValue(it, s.key) === undefined).map((s) => s.role ?? s.key);
    if (miss.length) add(i, 'error', 'pinmissing', tr('pins missing: {list}', { list: miss.join(', ') }));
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
      else if (rp.cap === 'irq' && !p.caps.includes('irq')) {
        const ok = b!.pins.filter((x) => !x.error && x.caps.includes('irq') && x.caps.includes('in')).map((x) => x.label);
        add(i, 'error', 'noirq', `${role}${p.label}: ${tr('cannot do interrupts – this pin needs one')}${ok.length && ok.length <= 12 ? ` (${ok.join(', ')})` : ''}`);
      }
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
  // UART: Bus je Zeile zuteilen (nur Zeilen, deren Familie passt – sonst gibt es schon die Familien-Meldung)
  const uart = uartBuses(
    items.map((it) => {
      const f = moduleOf(it.type)?.families;
      return f && !f.includes(b.family) ? { ...it, type: '' as IoType } : it;
    }),
    b.family,
    ctx.buses,
  );
  for (const e of uart.errors) add(e.row, 'error', 'uart', e.text);
  for (const w of uart.warnings) add(w.row, 'warn', w.code, w.text);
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
  items.forEach((it, i) => {
    // AVR: keine Geräte-Bibliothek – vom Modul bleibt nur die Pin-Konstante (Grundarten: digitalRead/-Write genügt;
    // Module, die AVR gar nicht kennen, haben schon die Familien-Meldung)
    const m = moduleOf(it.type);
    if (b.family.startsWith('avr') && m && m.group !== 'basic' && !m.esp32Only && (!m.families || m.families.includes(b.family)))
      add(i, 'warn', 'avrnolib', tr('{type}: Arduino AVR boards have no device library – only the pin constant is generated, the code for the module is yours', { type: m.text }));
    // Text-LCD: Rucksack an 5 V (PCF8574 erwartet dann High ≥ 3,5 V) – an 3,3-V-Boards Pegelwandler
    if (it.type === 'lcd' && !b.family.startsWith('avr'))
      add(i, 'warn', 'lcdlevel', tr('Level shifter needed: the LCD backpack runs on 5 V and expects 3.5 V as high – connect SDA/SCL through a level shifter (BSS138)'));
    // HX711: DOUT braucht den Pull-up (ohne Modul/abgesteckt sonst schwebend statt HIGH = „nicht bereit“)
    if (it.type === 'hx711') {
      const dp = b.pins.find((x) => x.gpio === it.pin);
      if (dp && !dp.error && dp.caps.includes('in') && !dp.caps.includes('pu'))
        add(i, 'warn', 'doutpu', `DOUT ${dp.label}: ${tr('no internal pull-up – put 10 kΩ from DOUT to 3.3 V')}`);
    }
  });
  // Port-Expander: jeder Kanal nur einmal; Versorgung 3,3 V bei 3,3-V-Boards
  const expUse = new Map<string, number>();
  items.forEach((it, i) => {
    if (it.exp) {
      // alle Kanäle der Zeile (Schrittmotor: STEP/DIR/EN), auch innerhalb der Zeile
      for (const ch of expChannels(it).map((c) => c.ch)) {
        const k = `${it.exp}.${ch}`;
        const other = expUse.get(k);
        if (other !== undefined) add(i, 'error', 'expdouble', tr('{pin} used twice ({list})', { pin: k, list: `${items[other].name}, ${it.name}` }));
        else expUse.set(k, i);
      }
    }
    if (!moduleOf(it.type)?.expander) return;
    if (moduleOf(it.type)!.expander!.ext) {
      const p = extProfile(it.board);
      checkExtLimits(it, p);
      // 5-V-AVR an einem 3,3-V-Hauptcontroller: Board-TX über Teiler/Pegelwandler
      if (p.v5) add(i, 'warn', 'extlevel', tr('{board} runs on 5 V: put a divider 1 kΩ / 2 kΩ (or a level shifter) in the line extension TX → RX {pin} – 5 V would damage this board', { board: p.title, pin: b.pins.find((x) => x.gpio === it.pin)?.label ?? String(it.pin) }));
      return;
    }
    if (!b.family.startsWith('avr')) add(i, 'warn', 'vcc33',tr('Supply the expander with 3.3 V – at 5 V its pull-ups put SDA/SCL at 5 V, too much for this board'));
    // INT ist Open-Drain: braucht den internen Pull-up (oder einen Widerstand)
    const ip = it.pins?.int !== undefined ? b.pins.find((x) => x.gpio === it.pins!.int) : undefined;
    if (ip && !ip.error && ip.caps.includes('in') && !ip.caps.includes('pu')) add(i, 'warn', 'intpu', `INT ${ip.label}: ${tr('no internal pull-up – put 10 kΩ from INT to 3.3 V')}`);
  });
  /** Grenzen je Erweiterungsboard (ext_board.h configure): Servos, DS18B20, Schrittmotoren, Streifen/LEDs, PWM neben Servo */
  function checkExtLimits(x: IoItem, p: ExtProfile) {
    const on = items.map((r, j) => ({ r, j })).filter((e) => e.r.exp === x.name);
    const of = (type: string) => on.filter((e) => e.r.type === type);
    const limit = (type: string, max: number) => {
      for (const e of of(type).slice(max)) add(e.j, 'error', 'extfull', tr('{board}: at most {n} of this type – {name} is one too many', { board: `${x.name} (${p.title})`, n: max, name: e.r.name }));
    };
    limit('servo', p.maxServos);
    limit('ext_ds18b20', p.maxDs);
    limit('stepper', EXT_MAX_STEPPERS);
    limit('ledstrip', EXT_MAX_STRIPS);
    const leds = of('ledstrip').reduce((s, e) => s + (Number(e.r.count) || 0), 0);
    if (leds > p.ledMax) for (const e of of('ledstrip')) add(e.j, 'error', 'extleds', tr('LED strips on {board} together {n} LEDs – at most {max}', { board: x.name, n: leds, max: p.ledMax }));
    // Servo-Bibliothek belegt den Timer dieser PWM-Pins
    if (of('servo').length)
      for (const e of on) if (mod(e.r.type).pins[0]?.cap === 'pwm' && p.servoKill.includes(e.r.pin))
        add(e.j, 'error', 'extservopwm', tr('{pin}: no PWM while a servo runs on this board (servo timer) – choose another PWM pin', { pin: `${x.name}.${extLabel(p, e.r.pin)}` }));
  }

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

export interface UartBus {
  /** C++-Name in SyIoTable (sy_uart0 …) */
  name: string;
  kind: 'HW' | 'SOFT' | 'PIO';
  /** HW: ESP32 1 = Serial1, 2 = Serial2; RP2040 0 = uart0 (Serial1), 1 = uart1 (Serial2). SOFT/PIO: laufende Nummer */
  num: number;
  rx: number;
  tx?: number;
  rows: number[];
}

/** UART-Pins des RP2040/RP2350: Nummer des UART (0/1) oder -1. RP2350 kann zusätzlich GP2/3, 6/7 … (UART auf CTS/RTS). */
export function rpUartOf(gpio: number, tx: boolean, family: string): number {
  if (gpio < 0 || gpio > 29 || gpio % 2 !== (tx ? 0 : 1)) return -1;
  if (family === 'rp2040' && gpio % 4 > 1) return -1;
  return ((gpio + 4) >> 3) & 1;
}

/** Baudrate (und Rahmen) einer UART-Zeile: Feld der Zeile, sonst Vorgabe aus dem Konstruktor. */
function uartSetting(it: IoItem): string {
  const m = moduleOf(it.type);
  const dflt = (k: string) => {
    for (const a of m?.ctor ?? []) for (const t of a.matchAll(TOKEN_RE)) if (t[1] === k && t[2]) return t[2];
    return '';
  };
  return ['baud', 'parity', 'stop', 'frame']
    .map((k) => String(it[k] ?? dflt(k)))
    .filter((s, i) => i === 0 || s)
    .join('/');
}
/** Weitere Pins einer Bus-Zeile (z. B. DE bei Modbus RTU) – am selben Bus überall gleich */
function uartExtraPins(it: IoItem): string {
  return (moduleOf(it.type)?.pins ?? [])
    .filter((p) => p.key !== 'pin' && p.key !== 'pin2')
    .map((p) => `${p.role ?? p.key} ${pinValue(it, p.key) ?? '-'}`)
    .join(', ');
}
// Erweiterungsboard: Baudrate fest nach Board (Firmware sy-ext)
const uartBaud = (it: IoItem) => (moduleOf(it.type)?.expander?.ext ? extProfile(it.board).baud : Number(uartSetting(it).split('/')[0]) || 0);

/** Höchste Baudrate, die SoftwareSerial auf dem ESP8266 neben WLAN sicher empfängt. */
export const ESP8266_SOFT_MAX_BAUD = 19200;

/**
 * UARTs der Tabelle zuteilen (Zeilen mit uart im Manifest). Zeilen am selben RX/TX-Paar teilen sich einen Bus.
 *  ESP32/S3: Serial1, Serial2 · ESP32-C3: Serial1 · ESP8266: SoftwareSerial (2) · RP2040/RP2350: Serial1/Serial2
 *  auf passenden Pin-Paaren, sonst PIO (2). UARTs, die der eigene Code nutzt (codeBuses), bleiben frei, solange es geht.
 */
export function uartBuses(items: IoItem[], family: string, codeBuses: Set<string> = new Set()) {
  const buses: UartBus[] = [];
  const rowUart = new Map<number, string>();
  const errors: { row: number; text: string }[] = [];
  const warnings: { row: number; code: string; text: string }[] = [];
  const rows = items.map((it, i) => ({ it, i })).filter(({ it }) => moduleOf(it.type)?.uart && it.pin !== undefined);
  if (!rows.length) return { buses, rowUart, errors, warnings };
  // Gruppen: gleiches RX/TX-Paar (nur Module mit uart.share teilen; sonst meldet die Pin-Prüfung „doppelt“)
  const groups: { rx: number; tx?: number; rows: number[] }[] = [];
  for (const { it, i } of rows) {
    const g = moduleOf(it.type)!.uart!.share ? groups.find((x) => x.rx === it.pin && x.tx === it.pin2 && moduleOf(items[x.rows[0]].type)!.uart!.share) : undefined;
    if (g) {
      const first = items[g.rows[0]];
      if (uartSetting(first) !== uartSetting(it)) errors.push({ row: i, text: tr('Same UART bus as {name} – baud rate and frame must be the same ({set})', { name: first.name, set: uartSetting(first).replace(/\/+$/, '') }) });
      else if (uartExtraPins(first) !== uartExtraPins(it)) errors.push({ row: i, text: tr('Same UART bus as {name} – the other pins must be the same too ({set})', { name: first.name, set: uartExtraPins(first) }) });
      g.rows.push(i);
    } else groups.push({ rx: it.pin, tx: it.pin2, rows: [i] });
  }
  const names = (g: { rows: number[] }) => g.rows.map((r) => items[r].name).join(', ');
  const tooMany = (g: { rows: number[] }, max: number, list: string) => {
    for (const r of g.rows) errors.push({ row: r, text: tr('No UART left on this board (at most {n}: {list})', { n: max, list }) });
  };
  const add = (g: { rx: number; tx?: number; rows: number[] }, kind: UartBus['kind'], num: number) => {
    const name = `sy_uart${buses.length}`;
    buses.push({ name, kind, num, rx: g.rx, ...(g.tx !== undefined ? { tx: g.tx } : {}), rows: g.rows });
    for (const r of g.rows) rowUart.set(r, name);
  };
  const allNames = () => groups.map((g) => names(g)).join(' · ');
  if (family === 'esp32' || family === 'esp32s3' || family === 'esp32c3') {
    const all = family === 'esp32c3' ? [1] : [1, 2];
    // freie zuerst, vom Code genutzte zuletzt
    const order = [...all.filter((n) => !codeBuses.has(`Serial${n}`)), ...all.filter((n) => codeBuses.has(`Serial${n}`))];
    groups.forEach((g, k) => {
      if (k >= order.length) return tooMany(g, all.length, allNames());
      const n = order[k];
      if (codeBuses.has(`Serial${n}`)) warnings.push({ row: g.rows[0], code: 'uartcode', text: tr('The code uses Serial{n} – the pin table needs it for this row', { n }) });
      add(g, 'HW', n);
    });
  } else if (family === 'esp8266') {
    groups.forEach((g, k) => {
      if (k >= 2) return tooMany(g, 2, allNames());
      if (g.rx === 16) {
        for (const r of g.rows) errors.push({ row: r, text: tr('RX on GPIO16 does not work (no interrupt) – choose another pin') });
        return;
      }
      for (const r of g.rows)
        if (uartBaud(items[r]) > ESP8266_SOFT_MAX_BAUD) warnings.push({ row: r, code: 'uartbaud', text: tr('ESP8266 receives via SoftwareSerial – above {max} baud data can get lost with WiFi', { max: ESP8266_SOFT_MAX_BAUD }) });
      add(g, 'SOFT', k);
    });
  } else if (family === 'rp2040' || family === 'rp2350') {
    const usedHw = new Set<number>([0, 1].filter((n) => codeBuses.has(`Serial${n + 1}`)));
    let pio = 0;
    for (const g of groups) {
      const u = rpUartOf(g.rx, false, family);
      const ok = u >= 0 && (g.tx === undefined || rpUartOf(g.tx, true, family) === u);
      if (ok && !usedHw.has(u)) {
        usedHw.add(u);
        add(g, 'HW', u);
        continue;
      }
      if (pio >= 2) {
        tooMany(g, 2, allNames());
        continue;
      }
      warnings.push({ row: g.rows[0], code: 'uartpio', text: ok ? tr('UART{n} is already in use – this row runs via PIO (works, uses a PIO state machine)', { n: u }) : tr('These pins are no hardware UART pair – this row runs via PIO (works, uses a PIO state machine)') });
      add(g, 'PIO', pio++);
    }
  } else for (const g of groups) for (const r of g.rows) errors.push({ row: r, text: tr('No UART for modules on this board') });
  return { buses, rowUart, errors, warnings };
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

/** Namenszusatz einer Entität in der Gerätesprache (wie die Status-Entitäten der Bibliothek) */
const entityName = (n: NonNullable<EntitySpec['name']>) => (typeof n === 'string' ? tr(n, undefined, deviceLang()) : deviceLang() === 'de' ? n.de : n.en);

/**
 * HA-Entitäten einer Zeile mit mehreren Werten (Sensoren, Akku, GPS): Schlüssel, Name, Klasse, attach.
 * Nur eine Entität im Manifest: Schlüssel ohne Endung, Name ohne Zusatz.
 */
export function rowEntities(it: IoItem): { key: string; name: string; cls: string; attach: string; v?: string }[] {
  const m = moduleOf(it.type);
  const es = m?.ha?.entities?.filter((e) => entityActive(m, e, it as unknown as Record<string, unknown>));
  if (!es) return [];
  const base = it.label ?? defaultLabel(it.name);
  const k = haKey(it.name);
  const one = es.length === 1;
  return es.map((e) => {
    const key = one ? k : k + e.suffix;
    const name = one || !e.name ? base : `${base} ${entityName(e.name)}`;
    const cls = e.cls ?? 'HaSensor';
    // Reihenfolge der Felder wie bisher (Sensoren mit Messwert-Kennung v)
    return e.v !== undefined ? { v: e.v, key, name, attach: e.attach, cls } : { key, name, cls, attach: e.attach };
  });
}

/** A33: Totband/Mindestabstand an einer HaSensor-Entität (nur gesetzte Werte > 0; ohne = Verhalten wie bisher). */
function sendLimits(e: string, it: IoItem): string[] {
  const L: string[] = [];
  if (it.deadband) L.push(`    ${e}.setDeadband(${num(it.deadband)});`);
  if (it.min_interval) L.push(`    ${e}.setMinInterval(${it.min_interval});`);
  return L;
}

/** Zeile hat eine HaSensor-Entität (Totband/Mindestabstand wirken nur dort). */
export function rowHasSensor(it: IoItem): boolean {
  if (!it.ha) return false;
  if (isMulti(it.type)) return rowEntities(it).some((s) => s.cls === 'HaSensor');
  return haEntity(it)?.cls === 'HaSensor';
}

/** HA-Klasse (und Zusatz-Argument) einer Zeile mit einer Entität; null = keine Entität. */
function haEntity(it: IoItem): { cls: string; extra?: string } | null {
  if (!it.ha) return null;
  const h = moduleOf(it.type)?.ha;
  if (!h) return null;
  if (h.entities) return { cls: '' };
  const v = h.variants?.find((x) => Object.entries(x.if).every(([k, val]) => it[k] === val));
  return v ? { cls: v.entity, ...(v.extra ? { extra: v.extra } : {}) } : { cls: h.entity! };
}

/** Konstruktor-Argumente aus dem Manifest (Standardwerte wie in SketchyardIO.h), siehe docs/modul-manifest.md. */
function ctorArgs(it: IoItem, wire?: string, uart?: string): string {
  const m = mod(it.type);
  const field = (key: string): unknown => (key.startsWith('pins.') ? it.pins?.[key.slice(5)] : it[key]);
  const helper = (h: string): string => {
    switch (h) {
      case 'invert':
        return String(it.invert ?? (it.pull ?? 'up') !== 'down');
      case 'power':
        // Zeiger auf die Versorgungs-Zeile (Mitglied derselben Tabelle) oder nullptr
        return it.power ? `&${it.power}` : 'nullptr';
      case 'rom':
        return it.rom ? `sy_rom_${it.name}` : 'nullptr';
      case 'wire':
        return wire ?? 'Wire';
      case 'uart':
        // ohne Zuteilung (Fehler in der Prüfung, Build stoppt vorher) ein Name, der nicht übersetzt
        return uart ?? 'sy_uart_missing';
      case 'addr':
        return `0x${(it.address ?? I2C_ADDR[it.type][0]).toString(16)}`;
      case 'scale': {
        const s = it.scale;
        // Erweiterungsboard (nur Analog über exp): 10 Bit, 0–1023 statt RAW_MAX des Hauptcontrollers
        if (!s && it.exp) return '0, 1023, 0, 1023';
        return s ? s.map(num).join(', ') : `0, ${m.class}::RAW_MAX, 0, ${m.class}::RAW_MAX`;
      }
    }
    return '';
  };
  return m.ctor
    .map((arg) =>
      arg.replace(TOKEN_RE, (_t, key: string, dflt: string | undefined, filter: string | undefined) => {
        if (key.startsWith('@')) return helper(key.slice(1));
        // Kanal eines Port-Expanders statt GPIO
        // Kanal eines Port-Expanders/Erweiterungsboards statt GPIO (Schrittmotor: auch DIR/EN; EN leer = 255 = kein Pin)
        if (it.exp && (key === 'pin' || key === 'pin2' || key.startsWith('pins.'))) {
          const ch = field(key) as number | undefined;
          return ch === undefined ? `SyPin(${dflt ?? 255})` : `SyPin(&${it.exp}, ${ch})`;
        }
        const raw = field(key);
        const v = raw ?? (dflt === undefined ? undefined : filter === 'f' && /^-?[\d.]+$/.test(dflt) ? Number(dflt) : dflt);
        if (filter === 'f') return num(v as number);
        if (filter === 'map') return m.maps![key][String(v)];
        if (filter?.startsWith('is:')) return String(v === filter.slice(3));
        if (filter === 'str') return cStr(String(v ?? ''));
        return String(v);
      }),
    )
    .join(', ');
}

/**
 * sketchyard_io.h – nur Konstanten + Objekte; die Logik steckt in der Geräte-Bibliothek.
 * withLib=false (Board ohne Bibliothek): nur die Konstanten.
 */
export function ioHeader(def: DeviceDef, items: IoItem[], opts: { withLib: boolean; ha: boolean; boardTitle?: string; family?: string; buses?: Set<string> }): string {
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
    for (const h of new Set(items.map((i) => moduleOf(i.type)?.include).filter(Boolean))) L.push(`#include <${h}>`);
  } else L.push('#include <Arduino.h>');
  L.push('');
  const w = Math.max(...items.map((i) => i.name.length));
  for (const it of items)
    if (it.exp) {
      // Erweiterungsboard: Beschriftung der Platine (ext1.D5) statt Kanalnummer
      const x = items.find((r) => r.name === it.exp);
      const ext = !!x && !!moduleOf(String(x.type))?.expander?.ext;
      const lab = (ch: number) => (ext ? `${it.exp}.${extLabel(extProfile(x!.board), ch)}` : `${it.exp}.${ch}`);
      const at = expChannels(it).map((c, k) => (k ? `${c.role} ${lab(c.ch)}` : lab(c.ch))).join(' ');
      L.push(`// ${it.name.padEnd(w)}   ${at}  // ${ioTypeText(it.type)} on the ${ext ? 'extension board' : 'port expander'} – only via io.${it.name}${it.label && it.label !== ioTypeText(it.type) ? ` – ${it.label}` : ''}`);
    }
    else if (it.pin === undefined) L.push(`// ${it.name.padEnd(w)}   (no pin)  // ${ioTypeText(it.type)}${it.label && it.label !== ioTypeText(it.type) ? ` – ${it.label}` : ''}`);
    else L.push(`static constexpr uint8_t ${it.name.padEnd(w)} = ${String(it.pin).padStart(2)};  // ${ioTypeText(it.type)}${isI2c(it.type) ? ` SDA (SCL ${it.pin2})` : ''}${it.label && it.label !== ioTypeText(it.type) ? ` – ${it.label}` : ''}`);
  if (!opts.withLib) return L.join('\n') + '\n';

  const roms = items.filter((i) => hasFeature(i.type, 'rom') && i.rom);
  if (roms.length) {
    L.push('');
    for (const it of roms) L.push(`static const uint8_t sy_rom_${it.name}[8] = {${it.rom!.match(/../g)!.map((x) => `0x${x.toUpperCase()}`).join(', ')}};`);
  }
  const wires = i2cBuses(items, opts.family ?? '').rowWire;
  const uarts = uartBuses(items, opts.family ?? '', opts.buses);
  L.push('', 'struct SyIoTable : SyIoControl {');
  // UARTs vor den Zeilen (Mitglieder werden in dieser Reihenfolge gebaut)
  for (const u of uarts.buses) L.push(`  SyUart ${u.name}{SyUart::${u.kind}, ${u.num}, ${u.rx}${u.tx !== undefined ? `, ${u.tx}` : ''}};  // ${u.rows.map((r) => items[r].name).join(', ')}`);
  // Port-Expander vor ihren Kanälen (Lesbarkeit; die Kanäle halten nur einen Zeiger)
  const order = [...items.keys()].sort((a, b) => Number(!moduleOf(items[a].type)?.expander) - Number(!moduleOf(items[b].type)?.expander));
  for (const i of order) L.push(`  ${mod(items[i].type).class} ${items[i].name}{${ctorArgs(items[i], wires.get(i), uarts.rowUart.get(i))}};`);
  const ha = opts.ha ? items.filter((i) => haEntity(i)) : [];
  if (ha.length) {
    L.push('#if SY_HA', '  struct {');
    for (const it of ha) {
      if (isMulti(it.type)) {
        for (const e of rowEntities(it)) L.push(`    ${e.cls} ${haVar(e.key)}{${cStr(e.key)}};`);
        continue;
      }
      const { cls, extra } = haEntity(it)!;
      L.push(`    ${cls} ${haVar(haKey(it.name))}{${cStr(haKey(it.name))}${extra ? `, ${extra}` : ''}};`);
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
    if (it.type === 'analog' && it.mv) L.push(`    ${it.name}.setMillivolts();`);
    if (hasFeature(it.type, 'precision') && it.precision !== undefined) L.push(`    ${it.name}.setPrecision(${it.precision});`);
    if (hasFeature(it.type, 'offset') && it.offset) L.push(`    ${it.name}.setOffset(${num(it.offset)});`);
    if (hasFeature(it.type, 'keep') && it.keep !== false) L.push(`    ${it.name}.setKeep(${cStr(haKey(it.name))}, ${Math.round(it.save_min ?? 10)});`);
    if (DISPLAY_TYPES.includes(it.type) && it.button) L.push(`    ${it.name}.attachButton(${it.button});`);
  }
  if (ha.length) {
    L.push('#if SY_HA');
    for (const it of ha) {
      if (isMulti(it.type)) {
        const m = mod(it.type);
        const specs = m.ha!.entities!.filter((e) => entityActive(m, e, it as unknown as Record<string, unknown>));
        for (const [j, s] of rowEntities(it).entries()) {
          const v = `ha.${haVar(s.key)}`;
          L.push(`    ${v}.setName(${cStr(s.name)});`);
          if (it.icon && specs[j].icon) L.push(`    ${v}.setIcon(${cStr(it.icon)});`);
          if (s.cls === 'HaSensor') L.push(...sendLimits(v, it));
          L.push(`    ${it.name}.${s.attach}(${v});`);
        }
        continue;
      }
      const h = mod(it.type).ha!;
      const e = `ha.${haVar(haKey(it.name))}`;
      L.push(`    ${e}.setName(${cStr(it.label ?? defaultLabel(it.name))});`);
      if (it.icon) L.push(`    ${e}.setIcon(${cStr(it.icon)});`);
      if (it.device_class) L.push(`    ${e}.setDeviceClass(${cStr(it.device_class)});`);
      // Einheit/Nachkommastellen/Zustandsklasse nur für die Grund-Entität (eine Variante wie HaBinarySensor hat sie nicht)
      const base = haEntity(it)!.cls === h.entity;
      if (base && h.unit && it.unit) L.push(`    ${e}.setUnit(${cStr(it.unit)});`);
      if (base && h.precision && it.precision !== undefined) L.push(`    ${e}.setPrecision(${it.precision});`);
      if (base && h.stateClass) L.push(`    ${e}.setStateClass(${cStr(h.stateClass)});`);
      if (haEntity(it)!.cls === 'HaSensor') L.push(...sendLimits(e, it));
      L.push(`    ${it.name}.attach(${e});`);
    }
    L.push('#endif');
  }
  L.push('  }', '};', '/** The pin table: io.NAME */', 'inline SyIoTable io;', '');
  return L.join('\n');
}
