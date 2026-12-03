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

export const IO_TYPES = ['input', 'button', 'output', 'relay', 'pwm', 'analog', 'pulse'] as const;
export type IoType = (typeof IO_TYPES)[number];

export interface IoItem {
  name: string;
  pin: number;
  type: IoType;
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
    if (it.scale !== undefined && (!Array.isArray(it.scale) || it.scale.length !== 4 || it.scale.some((x) => typeof x !== 'number'))) throw new UserError(`${where}: „scale“ = [roh_min, roh_max, wert_min, wert_max]`);
    if (it.ha !== undefined && typeof it.ha !== 'boolean') throw new UserError(`${where}: „ha“ ist true oder false`);
    if (it.invert !== undefined && typeof it.invert !== 'boolean') throw new UserError(`${where}: „invert“ ist true oder false`);
    for (const k of ['label', 'unit', 'device_class', 'icon'] as const) {
      const v = it[k];
      if (v !== undefined && (typeof v !== 'string' || v.length > 64 || /["\\\n]/.test(v))) throw new UserError(`${where}: „${k}“ Text ohne " und \\, max. 64 Zeichen`);
    }
  }
  // Verriegelung: Partner muss ein Ausgang sein und darf nicht schon mit einem dritten verriegelt sein
  const items = list as IoItem[];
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

const TYPE_TEXT: Record<IoType, string> = { input: 'Eingang', button: 'Taster', output: 'Ausgang', relay: 'Relais', pwm: 'PWM', analog: 'Analog', pulse: 'Impuls' };
export const ioTypeText = (t: IoType) => TYPE_TEXT[t];

export function checkIo(items: IoItem[], ctx: IoContext): IoIssue[] {
  const out: IoIssue[] = [];
  const add = (row: number, level: IoIssue['level'], code: string, text: string) => out.push({ row, level, code, text });
  const b = ctx.board;
  if (!b) {
    if (items.length) add(-1, 'error', 'board', 'Für dieses Board gibt es noch keine Pin-Daten – die Pin-Tabelle geht mit RP2040/RP2350, ESP32, ESP32-C3 und ESP8266');
    return out;
  }
  const byPin = new Map<number, number[]>();
  items.forEach((it, i) => byPin.set(it.pin, [...(byPin.get(it.pin) ?? []), i]));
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
  items.forEach((it, i) => {
    const p = b.pins.find((x) => x.gpio === it.pin);
    if (!p) {
      add(i, 'error', 'nopin', `GPIO${it.pin} gibt es beim ${b.title} nicht`);
      return;
    }
    if (p.error) {
      add(i, 'error', 'internal', `${p.label}: ${p.error}`);
      return;
    }
    const need = (cap: string, code: string, text: string) => {
      if (!p.caps.includes(cap)) {
        add(i, 'error', code, `${p.label}: ${text}${p.note ? ` (${p.note})` : ''}`);
        return false;
      }
      return true;
    };
    const t = it.type;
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
    if (p.strap) add(i, 'warn', 'strap', `${p.label}: ${p.strap}`);
    if (p.warn) add(i, 'warn', 'pinwarn', `${p.label}: ${p.warn}`);
    const net = netPins.get(it.pin);
    if (net) add(i, 'error', 'network', `${p.label}: vom Baustein Netzwerk belegt (${net})`);
    else if (p.onboard) add(i, 'warn', 'onboard', `${p.label}: auf dem Board fest verbunden (${p.onboard})`);
    const bus = p.bus?.split(' ')[0];
    if (bus && ctx.buses?.has(bus)) add(i, 'warn', 'bus', `${p.label}: der Code nutzt ${bus} – Standard-Pin ${p.bus}`);
    if ((byPin.get(it.pin)?.length ?? 0) > 1) add(i, 'error', 'double', `${p.label} doppelt belegt (${byPin.get(it.pin)!.map((k) => items[k].name).join(', ')})`);
    if (it.ha && !ctx.ha) add(i, 'warn', 'noha', 'HA-Haken: dafür den Baustein „ha“ einschalten (sonst keine Entität)');
    if (t === 'pwm') pwmFreqs.add(it.freq ?? 1000);
  });
  if (pwmFreqs.size > 1 && (b.family === 'rp2040' || b.family === 'rp2350' || b.family === 'esp8266'))
    add(-1, 'warn', 'pwmfreq', `${b.title}: eine PWM-Frequenz für alle Pins – es gilt ${[...pwmFreqs].pop()} Hz`);
  return out;
}

// ---------- Erzeugung ----------

const cStr = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const num = (v: number) => (Number.isInteger(v) ? String(v) : `${v}f`);
export const defaultLabel = (name: string) => name.charAt(0) + name.slice(1).toLowerCase().replace(/_/g, ' ');
export const haKey = (name: string) => name.toLowerCase();

const CLASS: Record<IoType, string> = { input: 'SyInput', button: 'SyButton', output: 'SyOutput', relay: 'SyRelay', pwm: 'SyPwm', analog: 'SyAnalog', pulse: 'SyPulse' };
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
    case 'analog':
    case 'pulse':
      return 'HaSensor';
  }
}

/** Konstruktor-Argumente je Art (Standardwerte wie in SketchyardIO.h). */
function ctorArgs(it: IoItem): string {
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
  }
}

/**
 * sketchyard_io.h – nur Konstanten + Objekte; die Logik steckt in der Geräte-Bibliothek.
 * withLib=false (Board ohne Bibliothek): nur die Konstanten.
 */
export function ioHeader(def: DeviceDef, items: IoItem[], opts: { withLib: boolean; ha: boolean; boardTitle?: string }): string {
  const L: string[] = [
    '// Automatisch von Sketchyard erzeugt – nicht von Hand ändern.',
    `// Pin-Tabelle (E/A) des Geräts ${def.name}${opts.boardTitle ? ` (${opts.boardTitle})` : ''}.`,
    '// Im Code:  io.NAME.on() / .off() / .isOn() / .clicked() / .value() …   oder roh: digitalRead(NAME)',
    '// Ruhepegel setzt node.begin() ganz am Anfang (ohne Bausteine: io.begin() in setup(), io.loop() in loop()).',
    '#pragma once',
  ];
  if (!items.length) return L.join('\n') + '\n';
  if (opts.withLib) L.push('#include <SketchyardIO.h>');
  else L.push('#include <Arduino.h>');
  L.push('');
  const w = Math.max(...items.map((i) => i.name.length));
  for (const it of items) L.push(`static constexpr uint8_t ${it.name.padEnd(w)} = ${String(it.pin).padStart(2)};  // ${TYPE_TEXT[it.type]}${it.label && it.label !== TYPE_TEXT[it.type] ? ` – ${it.label}` : ''}`);
  if (!opts.withLib) return L.join('\n') + '\n';

  L.push('', 'struct SyIoTable : SyIoControl {');
  for (const it of items) L.push(`  ${CLASS[it.type]} ${it.name}{${ctorArgs(it)}};`);
  const ha = opts.ha ? items.filter((i) => haEntity(i)) : [];
  if (ha.length) {
    L.push('#if SY_HA', '  struct {');
    for (const it of ha) {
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
    if ((it.type === 'analog' || it.type === 'pulse') && it.precision !== undefined) L.push(`    ${it.name}.setPrecision(${it.precision});`);
  }
  if (ha.length) {
    L.push('#if SY_HA');
    for (const it of ha) {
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
