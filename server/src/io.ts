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
import { UserError } from './util.js';
import type { DeviceDef } from './store.js';

// ---------- Datenmodell ----------

export const IO_TYPES = ['input', 'button', 'output', 'relay', 'pwm', 'analog', 'pulse', 'ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x'] as const;
export type IoType = (typeof IO_TYPES)[number];
export const SENSOR_TYPES: IoType[] = ['ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x'];
export const I2C_TYPES: IoType[] = ['bme280', 'bmp280', 'sht3x'];
const isSensor = (t: IoType) => SENSOR_TYPES.includes(t);
const isI2c = (t: IoType) => I2C_TYPES.includes(t);

/** Messwerte je Sensor: t = Temperatur, h = Feuchte, p = Luftdruck */
export const SENSOR_VALUES: Partial<Record<IoType, ('t' | 'h' | 'p')[]>> = { ds18b20: ['t'], dht22: ['t', 'h'], bme280: ['t', 'h', 'p'], bmp280: ['t', 'p'], sht3x: ['t', 'h'] };
/** I2C-Adressen (erste = Standard) */
export const I2C_ADDR: Partial<Record<IoType, number[]>> = { bme280: [0x76, 0x77], bmp280: [0x76, 0x77], sht3x: [0x44, 0x45] };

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
};
const SENSOR_HEADER: Partial<Record<IoType, string>> = { ds18b20: 'SketchyardDS18B20.h', dht22: 'SketchyardDHT.h', bme280: 'SketchyardBME280.h', bmp280: 'SketchyardBMP280.h', sht3x: 'SketchyardSHT3x.h' };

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
  if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(n)) return 'Name: Großbuchstaben, Ziffern und _, beginnt mit Buchstaben (wie in der Symboltabelle), max. 32 Zeichen';
  if (RESERVED.has(n) || RESERVED_RE.some((r) => r.test(n))) return `„${n}“ gibt es in Arduino schon – anderen Namen wählen`;
  if (defines.includes(n)) return `„${n}“ ist schon ein Parameter (defines) des Geräts`;
  return null;
}

/** Struktur prüfen (beim Speichern der Definition). Board-Wissen prüft checkIo(). */
export function validateIo(list: unknown, defines: string[] = []) {
  if (list === undefined || list === null) return;
  if (!Array.isArray(list)) throw new UserError('„io“ muss eine Liste sein (Pin-Tabelle)');
  const names = new Set<string>();
  for (const [i, raw] of list.entries()) {
    const it = raw as IoItem;
    const where = `io Zeile ${i + 1}${it?.name ? ` (${it.name})` : ''}`;
    if (!it || typeof it !== 'object') throw new UserError(`${where}: Eintrag fehlt`);
    const ne = checkIoName(String(it.name ?? ''), defines);
    if (ne) throw new UserError(`${where}: ${ne}`);
    if (names.has(it.name)) throw new UserError(`${where}: Name doppelt`);
    names.add(it.name);
    if (!Number.isInteger(it.pin) || it.pin < 0 || it.pin > 99) throw new UserError(`${where}: „pin“ muss die GPIO-Nummer sein`);
    if (!IO_TYPES.includes(it.type)) throw new UserError(`${where}: „type“ ist eins von ${IO_TYPES.join(', ')}`);
    const oneOf = (k: keyof IoItem, vals: string[]) => {
      if (it[k] !== undefined && !vals.includes(String(it[k]))) throw new UserError(`${where}: „${k}“ ist eins von ${vals.join(', ')}`);
    };
    const num = (k: keyof IoItem, min: number, max: number) => {
      const v = it[k];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)) throw new UserError(`${where}: „${k}“ ${min}–${max}`);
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
    if (it.index !== undefined && !Number.isInteger(it.index)) throw new UserError(`${where}: „index“ ist eine ganze Zahl`);
    if (it.rom !== undefined && (typeof it.rom !== 'string' || !/^[0-9A-Fa-f]{16}$/.test(it.rom))) throw new UserError(`${where}: „rom“ = 16 Hex-Zeichen (z. B. 28FF641E8316034A)`);
    if (isI2c(it.type)) {
      if (!Number.isInteger(it.pin2) || it.pin2! < 0 || it.pin2! > 99) throw new UserError(`${where}: I2C braucht „pin2“ (SCL)`);
      if (it.pin2 === it.pin) throw new UserError(`${where}: SDA und SCL am selben Pin`);
      if (it.address !== undefined && !I2C_ADDR[it.type]!.includes(it.address))
        throw new UserError(`${where}: „address“ ist ${I2C_ADDR[it.type]!.map((a) => `0x${a.toString(16)}`).join(' oder ')}`);
    }
    if (it.keep !== undefined && typeof it.keep !== 'boolean') throw new UserError(`${where}: „keep“ ist true oder false`);
    if (it.scale !== undefined && (!Array.isArray(it.scale) || it.scale.length !== 4 || it.scale.some((x) => typeof x !== 'number'))) throw new UserError(`${where}: „scale“ = [roh_min, roh_max, wert_min, wert_max]`);
    if (it.ha !== undefined && typeof it.ha !== 'boolean') throw new UserError(`${where}: „ha“ ist true oder false`);
    if (it.invert !== undefined && typeof it.invert !== 'boolean') throw new UserError(`${where}: „invert“ ist true oder false`);
    for (const k of ['label', 'unit', 'device_class', 'icon'] as const) {
      const v = it[k];
      if (v !== undefined && (typeof v !== 'string' || v.length > 64 || /["\\\n]/.test(v))) throw new UserError(`${where}: „${k}“ Text ohne " und \\, max. 64 Zeichen`);
    }
  }
  const items = list as IoItem[];
  // HA-Schlüssel eindeutig (Sensoren haben mehrere: name_t, name_h …)
  const keys = new Map<string, string>();
  for (const it of items) {
    const ks = isSensor(it.type) ? sensorEntities(it).map((e) => e.key) : [haKey(it.name)];
    for (const k of ks) {
      if (keys.has(k) && keys.get(k) !== it.name) throw new UserError(`io ${it.name}: HA-Schlüssel „${k}“ gibt es schon (${keys.get(k)}) – anderen Namen wählen`);
      keys.set(k, it.name);
    }
  }
  // Verriegelung: Partner muss ein Ausgang sein und darf nicht schon mit einem dritten verriegelt sein
  for (const it of items) {
    if (!it.interlock) continue;
    const p = items.find((x) => x.name === it.interlock);
    if (!p) throw new UserError(`io ${it.name}: Verriegelung mit „${it.interlock}“ – den gibt es nicht`);
    if (p === it) throw new UserError(`io ${it.name}: Verriegelung mit sich selbst`);
    if (!isOut(it.type) || !isOut(p.type)) throw new UserError(`io ${it.name}: Verriegelung nur zwischen Ausgängen/Relais`);
    if (p.interlock && p.interlock !== it.name) throw new UserError(`io ${it.name}: ${p.name} ist schon mit ${p.interlock} verriegelt`);
    const third = items.find((x) => x !== it && x !== p && x.interlock === p.name);
    if (third) throw new UserError(`io ${p.name}: mit ${it.name} und ${third.name} verriegelt – nur Paare`);
    if (it.start === 'on' && p.start === 'on') throw new UserError(`io ${it.name}/${p.name}: verriegelt, aber beide „Start an“`);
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
  variants?: Record<string, { error?: Record<string, string>; warn?: Record<string, string>; onboard?: Record<string, string>; labels?: Record<string, string> }>;
}
const FAMILIES = [rp2040, rp2350, esp32, esp32c3, esp8266] as FamilyJson[];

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
}

export function familyForChip(chip: string): FamilyJson | undefined {
  return FAMILIES.find((f) => f.chips.includes(chip));
}

/** Pins eines Boards: Familie (aus build.chip/build.mcu) + Besonderheiten der Board-Variante. */
export function boardPins(chip: string, boardId: string): BoardPins | null {
  const f = familyForChip(chip);
  if (!f) return null;
  const v = f.variants?.[boardId];
  const pins = f.pins.map((p): BoardPin => {
    const g = String(p.gpio);
    const caps = [...(p.caps ?? f.caps)];
    if (p.adc) caps.push('adc');
    const label = v?.labels?.[g] ? `${v.labels[g]} (GPIO${p.gpio})` : p.label ?? f.label.replace('{n}', g);
    return {
      gpio: p.gpio,
      label,
      caps,
      ...(p.adc ? { adc: p.adc } : {}),
      ...(p.adc2 ? { adc2: true } : {}),
      ...(p.bus ? { bus: p.bus } : {}),
      ...(p.strap ? { strap: p.strap } : {}),
      ...(p.warn || v?.warn?.[g] ? { warn: v?.warn?.[g] ?? p.warn } : {}),
      ...(p.error || v?.error?.[g] ? { error: v?.error?.[g] ?? p.error } : {}),
      ...(p.note ? { note: p.note } : {}),
      ...(v?.onboard?.[g] ? { onboard: v.onboard[g] } : {}),
    };
  });
  return { family: f.family, title: f.title, adcMax: f.adcMax, pins, pdWarn: f.pdWarn, adc2Warn: f.adc2Warn, source: f.source, spi: f.spi };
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
};
export const ioTypeText = (t: IoType) => TYPE_TEXT[t];

export function checkIo(items: IoItem[], ctx: IoContext): IoIssue[] {
  const out: IoIssue[] = [];
  const add = (row: number, level: IoIssue['level'], code: string, text: string) => out.push({ row, level, code, text });
  const b = ctx.board;
  if (!b) {
    if (items.length) add(-1, 'error', 'board', 'Für dieses Board gibt es noch keine Pin-Daten – die Pin-Tabelle geht mit RP2040/RP2350, ESP32, ESP32-C3 und ESP8266');
    return out;
  }
  // Belegung je Pin. Teilen dürfen sich nur Zeilen desselben Busses: I2C mit gleichem SDA/SCL-Paar,
  // DS18B20 am selben 1-Wire-Pin.
  const byPin = new Map<number, { row: number; share: string }[]>();
  const use = (gpio: number, row: number, share: string) => byPin.set(gpio, [...(byPin.get(gpio) ?? []), { row, share }]);
  items.forEach((it, i) => {
    if (isI2c(it.type) && it.pin2 !== undefined) {
      const k = `i2c:${it.pin}/${it.pin2}`;
      use(it.pin, i, k);
      use(it.pin2, i, k);
    } else use(it.pin, i, it.type === 'ds18b20' ? 'ow' : `x${i}`);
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
      add(i, 'error', 'nopin', `${role}GPIO${gpio} gibt es beim ${b.title} nicht`);
      return null;
    }
    if (p.error) {
      add(i, 'error', 'internal', `${role}${p.label}: ${p.error}`);
      return null;
    }
    if (p.strap) add(i, 'warn', 'strap', `${role}${p.label}: ${p.strap}`);
    if (p.warn) add(i, 'warn', 'pinwarn', `${role}${p.label}: ${p.warn}`);
    const net = netPins.get(gpio);
    if (net) add(i, 'error', 'network', `${role}${p.label}: vom Baustein Netzwerk belegt (${net})`);
    else if (p.onboard) add(i, 'warn', 'onboard', `${role}${p.label}: auf dem Board fest verbunden (${p.onboard})`);
    const bus = p.bus?.split(' ')[0];
    if (bus && ctx.buses?.has(bus) && !(bus.startsWith('Wire') && isI2c(items[i].type))) add(i, 'warn', 'bus', `${role}${p.label}: der Code nutzt ${bus} – Standard-Pin ${p.bus}`);
    const dbl = doubleAt(gpio);
    if (dbl) add(i, 'error', 'double', `${role}${p.label} doppelt belegt (${dbl.join(', ')})`);
    return p;
  };
  items.forEach((it, i) => {
    const t = it.type;
    if (isSensor(t)) {
      checkSensorPins(i, it);
      if (it.ha && !ctx.ha) add(i, 'warn', 'noha', 'HA-Haken: dafür den Baustein „ha“ einschalten (sonst keine Entität)');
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
      if (!p.adc) add(i, 'error', 'noadc', `${p.label} ist kein Analog-Pin – ${b.pins.filter((x) => x.adc && !x.error).map((x) => x.label).join(', ')}`);
      else if (p.adc2) add(i, ctx.wifi ? 'error' : 'warn', 'adc2', `${p.label}: ${b.adc2Warn ?? 'ADC2 – mit WLAN nicht nutzbar'}`);
    } else if (OUTPUT_TYPES.includes(t)) {
      need(t === 'pwm' ? 'pwm' : 'out', 'noout', t === 'pwm' ? 'kann kein PWM' : 'kann kein Ausgang sein');
    } else {
      if (need('in', 'noin', 'kann kein Eingang sein')) {
        const pull = it.pull ?? 'up';
        if (pull === 'up') need('pu', 'nopu', 'hat keinen internen Pull-up – externen Widerstand und „Pull: keiner“ wählen');
        if (pull === 'down') {
          if (need('pd', 'nopd', 'hat keinen internen Pull-down – externen Widerstand und „Pull: keiner“ wählen') && b.pdWarn) add(i, 'warn', 'pd-erratum', `${p.label}: ${b.pdWarn}`);
        }
        if (t === 'pulse') need('irq', 'noirq', 'kann keinen Interrupt – für Impulse einen anderen Pin nehmen');
      }
    }
    if (it.ha && !ctx.ha) add(i, 'warn', 'noha', 'HA-Haken: dafür den Baustein „ha“ einschalten (sonst keine Entität)');
    if (t === 'pwm') pwmFreqs.add(it.freq ?? 1000);
  });

  /** Sensor-Pins: Daten-Pin (DS18B20/DHT22) oder SDA+SCL; brauchen Ein- und Ausgang (Open-Drain). */
  function checkSensorPins(i: number, it: IoItem) {
    const i2c = isI2c(it.type);
    const pins: [number, string][] = i2c ? [[it.pin, 'SDA '], [it.pin2!, 'SCL ']] : [[it.pin, '']];
    for (const [g, role] of pins) {
      const p = pinOk(i, g, role);
      if (!p) continue;
      if (!p.caps.includes('in') || !p.caps.includes('out')) add(i, 'error', 'nobidir', `${role}${p.label}: kann nicht senden und empfangen – ${i2c ? 'I2C' : 'Sensor'} braucht einen Ein-/Ausgang${p.note ? ` (${p.note})` : ''}`);
      else if (!p.caps.includes('pu')) add(i, 'error', 'nopu', `${role}${p.label}: geht für ${i2c ? 'I2C' : 'diesen Sensor'} nicht (kein Pull-up, kein Open-Drain)`);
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
    if (other !== undefined) add(i, 'error', 'i2caddr', `I2C-Adresse 0x${a.toString(16)} am selben Bus schon von ${items[other].name} belegt – Adresse am Sensor umstellen (z. B. SDO/ADDR-Pin)`);
    else seenAddr.set(k, i);
  });
  if (i2c.wires.size && ctx.buses?.has('Wire')) add(-1, 'warn', 'wire', `Der Code nutzt Wire – die Pin-Tabelle startet Wire mit ihren Pins (${[...i2c.wires.entries()].map(([w, p]) => `${w}: SDA ${p.sda}/SCL ${p.scl}`).join(', ')})`);
  // DS18B20: Fühler am selben Pin brauchen verschiedene Nummern/Adressen
  const ow = new Map<string, number>();
  const owPins = new Set<number>();
  items.forEach((it, i) => {
    if (it.type !== 'ds18b20') return;
    owPins.add(it.pin);
    const k = `${it.pin}:${it.rom ? it.rom.toUpperCase() : `#${it.index ?? 0}`}`;
    const other = ow.get(k);
    if (other !== undefined) add(i, 'error', 'owdouble', `Gleicher Fühler wie ${items[other].name} (Pin ${it.pin}, ${it.rom ? `ROM ${it.rom}` : `Nummer ${it.index ?? 0}`}) – andere Nummer oder ROM-Adresse eintragen`);
    else ow.set(k, i);
  });
  if (owPins.size > 4) add(-1, 'error', 'owpins', 'DS18B20 an höchstens 4 verschiedenen Pins – mehrere Fühler an einen Pin hängen');
  if (pwmFreqs.size > 1 && (b.family === 'rp2040' || b.family === 'rp2350' || b.family === 'esp8266'))
    add(-1, 'warn', 'pwmfreq', `${b.title}: eine PWM-Frequenz für alle Pins – es gilt ${[...pwmFreqs].pop()} Hz`);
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
  const maxPairs = family === 'esp32' ? 2 : 1;
  items.forEach((it, i) => {
    if (!isI2c(it.type) || it.pin2 === undefined) return;
    const sda = it.pin, scl = it.pin2;
    let w: 'Wire' | 'Wire1';
    if (family === 'rp2040' || family === 'rp2350') {
      const cs = (sda >> 1) & 1, cc = (scl >> 1) & 1;
      if (sda % 2 !== 0 || scl % 2 !== 1 || cs !== cc) {
        errors.push({ row: i, text: `GP${sda}/GP${scl} sind kein I2C-Paar – SDA gerade, SCL ungerade, gleicher Controller (z. B. GP4/GP5 = I2C0, GP2/GP3 = I2C1)` });
        return;
      }
      w = cs ? 'Wire1' : 'Wire';
    } else {
      const same = [...wires.entries()].find(([, p]) => p.sda === sda && p.scl === scl);
      if (same) w = same[0];
      else if (wires.size < maxPairs) w = wires.size ? 'Wire1' : 'Wire';
      else {
        errors.push({ row: i, text: `Nur ${maxPairs === 1 ? 'ein I2C-Bus' : 'zwei I2C-Busse'} möglich – alle I2C-Sensoren an dieselben SDA/SCL-Pins hängen` });
        return;
      }
    }
    const have = wires.get(w);
    if (have && (have.sda !== sda || have.scl !== scl)) {
      errors.push({ row: i, text: `${w === 'Wire' ? 'I2C0' : 'I2C1'} läuft schon auf SDA ${have.sda}/SCL ${have.scl} – alle Sensoren an einem Controller teilen dieselben Pins` });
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
};
/** HA-Entitäten der Sensoren: Schlüssel-Endung, Namenszusatz, attach-Funktion */
const SENSOR_HA: Record<'t' | 'h' | 'p', { suffix: string; name: string; attach: string }> = {
  t: { suffix: '_t', name: 'Temperatur', attach: 'attachT' },
  h: { suffix: '_h', name: 'Feuchte', attach: 'attachH' },
  p: { suffix: '_p', name: 'Luftdruck', attach: 'attachP' },
};
/** HA-Schlüssel und Namen der Sensor-Entitäten einer Zeile (ein Wert: ohne Endung). */
export function sensorEntities(it: IoItem): { v: 't' | 'h' | 'p'; key: string; name: string; attach: string }[] {
  const vals = SENSOR_VALUES[it.type] ?? [];
  const base = it.label ?? defaultLabel(it.name);
  return vals.map((v) => ({
    v,
    key: vals.length > 1 ? haKey(it.name) + SENSOR_HA[v].suffix : haKey(it.name),
    name: vals.length > 1 ? `${base} ${SENSOR_HA[v].name}` : base,
    attach: SENSOR_HA[v].attach,
  }));
}
const PULL: Record<string, string> = { up: 'SyPull::Up', down: 'SyPull::Down', none: 'SyPull::None' };
const START: Record<string, string> = { off: 'SyStart::Off', on: 'SyStart::On', restore: 'SyStart::Restore' };

function haEntity(it: IoItem): string | null {
  if (!it.ha) return null;
  switch (it.type) {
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
    '// Automatisch von Sketchyard erzeugt – nicht von Hand ändern.',
    `// Pin-Tabelle (E/A) des Geräts ${def.name}${opts.boardTitle ? ` (${opts.boardTitle})` : ''}.`,
    '// Im Code:  io.NAME.on() / .off() / .isOn() / .clicked() / .value() …   oder roh: digitalRead(NAME)',
    '// Ruhepegel setzt node.begin() ganz am Anfang (ohne Bausteine: io.begin() in setup(), io.loop() in loop()).',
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
      if (isSensor(it.type)) {
        for (const e of sensorEntities(it)) L.push(`    HaSensor ${e.key}{${cStr(e.key)}};`);
        continue;
      }
      const cls = haEntity(it)!;
      L.push(`    ${cls} ${haKey(it.name)}{${cStr(haKey(it.name))}${cls === 'HaLight' ? ', HaLight::Brightness' : ''}};`);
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
  }
  if (ha.length) {
    L.push('#if SY_HA');
    for (const it of ha) {
      if (isSensor(it.type)) {
        for (const s of sensorEntities(it)) {
          L.push(`    ha.${s.key}.setName(${cStr(s.name)});`);
          if (it.icon && s.v === 't') L.push(`    ha.${s.key}.setIcon(${cStr(it.icon)});`);
          L.push(`    ${it.name}.${s.attach}(ha.${s.key});`);
        }
        continue;
      }
      const e = `ha.${haKey(it.name)}`;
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
  L.push('  }', '};', '/** Die Pin-Tabelle: io.NAME */', 'inline SyIoTable io;', '');
  return L.join('\n');
}
