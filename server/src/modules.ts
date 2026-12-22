// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Modul-Manifeste der Pin-Tabelle: je Zeilen-Art (input, relay, bme280 …) eine JSON-Datei in
 * src/modules/. Daraus kommen Pins, Konstruktor, Bibliotheken, HA-Entitäten und Texte; io.ts
 * erzeugt damit sketchyard_io.h. Format: docs/modul-manifest.md.
 *
 * Neues Modul: JSON-Datei anlegen und unten eine Import-Zeile ergänzen (Reihenfolge = Reihenfolge
 * in Auswahl, Doku und Tests). Der Loader prüft beim Start und bricht mit klarer Meldung ab.
 */
import input from './modules/input.json' with { type: 'json' };
import button from './modules/button.json' with { type: 'json' };
import output from './modules/output.json' with { type: 'json' };
import relay from './modules/relay.json' with { type: 'json' };
import pwm from './modules/pwm.json' with { type: 'json' };
import analog from './modules/analog.json' with { type: 'json' };
import pulse from './modules/pulse.json' with { type: 'json' };
import ds18b20 from './modules/ds18b20.json' with { type: 'json' };
import dht22 from './modules/dht22.json' with { type: 'json' };
import bme280 from './modules/bme280.json' with { type: 'json' };
import bmp280 from './modules/bmp280.json' with { type: 'json' };
import sht3x from './modules/sht3x.json' with { type: 'json' };
import power from './modules/power.json' with { type: 'json' };
import battery from './modules/battery.json' with { type: 'json' };
import gnss from './modules/gnss.json' with { type: 'json' };
import st7735 from './modules/st7735.json' with { type: 'json' };
import ssd1306 from './modules/ssd1306.json' with { type: 'json' };
import pcf8574 from './modules/pcf8574.json' with { type: 'json' };
import hx711 from './modules/hx711.json' with { type: 'json' };
import lcd from './modules/lcd.json' with { type: 'json' };
import dfplayer from './modules/dfplayer.json' with { type: 'json' };
import ld2410 from './modules/ld2410.json' with { type: 'json' };
import modbusRtu from './modules/modbus_rtu.json' with { type: 'json' };
import syExt from './modules/sy_ext.json' with { type: 'json' };
import servo from './modules/servo.json' with { type: 'json' };
import extDs18b20 from './modules/ext_ds18b20.json' with { type: 'json' };
import stepper from './modules/stepper.json' with { type: 'json' };
import ledstrip from './modules/ledstrip.json' with { type: 'json' };
import { EXT_CHANNELS, extBoardsForWeb } from './extboards.js';

const MANIFESTS: unknown[] = [input, button, output, relay, pwm, analog, pulse, ds18b20, dht22, bme280, bmp280, sht3x, power, battery, gnss, st7735, ssd1306, pcf8574, hx711, lcd, dfplayer, modbusRtu, ld2410, syExt, servo, extDs18b20, stepper, ledstrip];

export type Text = { en: string; de: string };
export type PinNeed = 'in' | 'out' | 'adc' | 'i2c';
export interface PinSpec {
  /** pin, pin2 oder pins.<name> */
  key: string;
  /** Aufgabe in Meldungen (SDA, CS, Reset …; englisch, wird übersetzt) */
  role?: string;
  /** Gegenpin am Modul, nur an pin/pin2 mit role RX/TX (Standard TX/RX; z. B. RO/DI beim MAX485) */
  peer?: string;
  need: PinNeed;
  /** Bus, den sich mehrere Zeilen teilen dürfen: i2c (gleiches SDA/SCL-Paar) oder ow (1-Wire) */
  share?: 'i2c' | 'ow';
  /** zusätzliche Fähigkeit: Art basic pwm oder irq am Haupt-Pin; Art kind irq an einem Eingang */
  cap?: 'pwm' | 'irq';
  /** Zusatz-Pin muss belegt sein */
  required?: boolean;
}
export interface EntitySpec {
  /** Messwert-Kennung (t/h/p …) – nur Sensoren */
  v?: string;
  /** Endung des HA-Schlüssels (≤ 8 Zeichen a-z 0-9 _) */
  suffix: string;
  /** Namenszusatz: englischer Text (übersetzt) oder {en, de} */
  name?: string | Text;
  /** HA-Klasse (Standard HaSensor) */
  cls?: string;
  attach: string;
  /** Symbol (Feld icon) gilt für diese Entität */
  icon?: boolean;
  /** Entität nur, wenn alle Felder diese Werte haben (eigene enum-Felder; ohne Wert gilt der Standard aus ctor) */
  if?: Record<string, string>;
}
export interface HaSpec {
  /** Eine Entität: HA-Klasse */
  entity?: string;
  variants?: { if: Record<string, string>; entity: string; extra?: string }[];
  unit?: boolean;
  precision?: boolean;
  stateClass?: string;
  /** Mehrere Entitäten (Sensoren, Akku, GPS) */
  entities?: EntitySpec[];
}
/** Modul hat eine HA-Entität der Klasse HaSensor (Grund-Entität oder eine von mehreren). */
export const haSensorModule = (m: { ha?: HaSpec }) => !!m.ha && (m.ha.entity === 'HaSensor' || !!m.ha.entities?.some((e) => (e.cls ?? 'HaSensor') === 'HaSensor'));
export interface ParamSpec {
  /** host: IPv4-Adresse oder Hostname (ohne Schema, Port, Benutzer) */
  type: 'int' | 'number' | 'enum' | 'bool' | 'text' | 'host';
  min?: number;
  max?: number;
  values?: string[];
  /** Feld muss in der Zeile stehen (Speichern lehnt sonst ab) */
  required?: boolean;
  title?: Text;
  help?: Text;
}
export interface ModuleDef {
  id: string;
  /** Deutscher Kurztext im Kommentar von sketchyard_io.h (wie bisher) */
  text: string;
  title: Text;
  help?: Text;
  group: 'basic' | 'sensor' | 'hardware';
  class: string;
  include?: string;
  libs?: { lib: string; header?: string }[];
  esp32Only?: boolean;
  /** Nur auf diesen Pin-Familien (esp32, esp32c3, esp8266, rp2040 …); ohne Angabe: alle */
  families?: string[];
  /** Pin-Prüfung: basic (ein Pin, Fähigkeit nach need/cap), sensor (bidirektional, Pull-up), kind (alle Pins nach need),
   *  net (keine Pins, braucht Netzwerk – z. B. Modbus TCP) */
  check: 'basic' | 'sensor' | 'kind' | 'net';
  /** expander: die Zeile kann statt eines GPIO einen Kanal eines Port-Expanders nutzen (exp + pin = Kanal) */
  /** ext: nur auf einem Erweiterungsboard (A34, sy_ext) statt eines GPIO – PWM, Analog */
  /** extonly: nur auf einem Erweiterungsboard (Servo, DS18B20, Schrittmotor, LED-Streifen) – alle Pins sind Kanäle */
  features?: ('switch' | 'precision' | 'offset' | 'keep' | 'rom' | 'expander' | 'ext' | 'extonly')[];
  refs?: ('power' | 'button')[];
  pins: PinSpec[];
  i2c?: { addresses: string[] };
  /** Port-Expander (PCF8574 …): stellt channels Kanäle für Zeilen mit feature expander bereit (exp = Name dieser Zeile).
   *  weakHigh: High ist nur ein schwacher Strom (quasi-bidirektional) – Hinweis bei Ausgängen „aktiv high“. */
  /** ext: Erweiterungsboard über UART (A34) – Kanal = Arduino-Pin, Fähigkeit je Board (extboards.ts) */
  expander?: { channels: number; weakHigh?: boolean; ext?: boolean };
  /** UART-Modul: pin = RX (Board empfängt), pin2 = TX (optional). Die App teilt einen UART zu ({@uart}).
   *  share: Zeilen am selben RX/TX-Paar teilen sich den UART (Bus, z. B. Modbus RTU). */
  uart?: { share?: boolean };
  ctor: string[];
  maps?: Record<string, Record<string, string>>;
  ha?: HaSpec;
  params?: Record<string, ParamSpec>;
  /** Aufrufe für Palette und Code-Hinweis neuer Module: code = Endung nach io.NAME, action = Anweisung (mit ;) */
  calls?: { code: string; text: Text; action?: boolean }[];
  /** Eigenes Modul (Manifest 1b, DATA/modules): Format, Version, Lizenz – eingebaute haben das nicht */
  format?: number;
  version?: string;
  license?: string;
  /** Kleinste Geräte-Bibliothek (x.y.z), die das Modul kennt – ältere ergeben in der Pin-Tabelle einen klaren Fehler
   *  statt eines Kompilierfehlers (z. B. "0.19.0" für Modbus RTU) */
  minLib?: string;
  /** Vom Loader gesetzt, nicht im Manifest: Ordner des eigenen Moduls (wird beim Bauen dir:-Bibliothek) */
  own?: { dir: string; source: string };
}

const GROUPS = ['basic', 'sensor', 'hardware'];
const CHECKS = ['basic', 'sensor', 'kind', 'net'];
/** Pin-Familien (server/src/pins/*.json) für families */
export const FAMILIES_ALL = ['esp32', 'esp32c3', 'esp32s3', 'esp8266', 'rp2040', 'rp2350', 'avr328', 'avr2560'];
/** Hostname-Teil oder IPv4: nur a-z 0-9 - und Punkte, keine Schema/Port/Benutzer-Zeichen */
export function isHost(v: unknown): boolean {
  if (typeof v !== 'string' || !v || v.length > 63) return false;
  if (/^[0-9.]+$/.test(v)) {
    const p = v.split('.');
    return p.length === 4 && p.every((x) => /^(0|[1-9]\d{0,2})$/.test(x) && Number(x) <= 255);
  }
  return v.split('.').every((l) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l)) && /[A-Za-z]/.test(v);
}
const NEEDS = ['in', 'out', 'adc', 'i2c'];
const FEATURES = ['switch', 'precision', 'offset', 'keep', 'rom', 'expander', 'ext', 'extonly'];
const REFS = ['power', 'button'];
const PARAM_TYPES = ['int', 'number', 'enum', 'bool', 'text', 'host'];
/** Hilfs-Platzhalter im Konstruktor ({@name}) */
export const CTOR_HELPERS = ['invert', 'power', 'rom', 'wire', 'addr', 'scale', 'uart'];
/** Platzhalter: {feld}, {feld=vorgabe}, {feld=vorgabe|f}, {feld=vorgabe|map}, {feld=vorgabe|is:wert}, {feld=|str}, {@hilfe} */
export const TOKEN_RE = /\{(@?[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)(?:=([^|}]*))?(?:\|(f|map|str|is:[a-z0-9_]+))?\}/g;
/** Längste Endung eines HA-Schlüssels: Name ≤ 32 + Endung ≤ 8 = 40 ≤ 42 (Topic-Puffer der Bibliothek, siehe docs/modul-manifest.md) */
export const MAX_SUFFIX = 8;
/** Grundfelder einer Zeile – eigene params dürfen sie nicht neu belegen */
const CORE_KEYS = new Set(
  'name pin type exp pin2 address index rom offset label pull invert debounce_ms long_ms multi_ms active start interlock pause_ms max_on_s freq scale filter interval_ms unit precision per_unit lockout_ms keep save_min override settle_ms factor baud power pins panel rotation text_size width height button ha ha_as device_class icon'.split(' '),
);

const isText = (v: unknown): v is Text => !!v && typeof v === 'object' && typeof (v as Text).en === 'string' && typeof (v as Text).de === 'string' && !!(v as Text).en && !!(v as Text).de;

/** Manifeste prüfen; wirft mit Modul und Feld. */
export function loadModules(list: unknown[]): ModuleDef[] {
  const out: ModuleDef[] = [];
  const ids = new Set<string>();
  const libHeader = new Map<string, string | undefined>();
  for (const [i, raw] of list.entries()) {
    const m = raw as ModuleDef;
    const at = `module manifest ${typeof m?.id === 'string' ? m.id : `#${i + 1}`}`;
    const fail = (msg: string): never => {
      throw new Error(`${at}: ${msg}`);
    };
    if (!m || typeof m !== 'object' || Array.isArray(m)) fail('not an object');
    if (typeof m.id !== 'string' || !/^[a-z][a-z0-9_]{1,15}$/.test(m.id)) fail('id: a-z, 0-9, _ (2-16 characters, starts with a letter)');
    if (ids.has(m.id)) fail('id twice');
    ids.add(m.id);
    if (typeof m.text !== 'string' || !m.text || m.text.length > 32 || /[\n\r]/.test(m.text)) fail('text: 1-32 characters');
    if (!isText(m.title)) fail('title: {en, de}');
    if (m.help !== undefined && !isText(m.help)) fail('help: {en, de}');
    if (!GROUPS.includes(m.group)) fail(`group: ${GROUPS.join(' | ')}`);
    if (typeof m.class !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(m.class)) fail('class: C++ name');
    if (m.include !== undefined && (typeof m.include !== 'string' || !/^[A-Za-z0-9_]+\.h$/.test(m.include))) fail('include: file.h');
    if (m.libs !== undefined) {
      if (!Array.isArray(m.libs)) fail('libs: list');
      for (const l of m.libs) {
        if (!l || typeof l.lib !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 _.-]*@\d+\.\d+\.\d+$/.test(l.lib)) fail(`libs: name@x.y.z (${String(l?.lib)})`);
        if (l.header !== undefined && (typeof l.header !== 'string' || !/^[A-Za-z0-9_]+\.h$/.test(l.header))) fail(`libs ${l.lib}: header file.h`);
        const name = l.lib.slice(0, l.lib.lastIndexOf('@'));
        if (libHeader.has(name) && libHeader.get(name) !== l.header) fail(`libs ${name}: header differs from another module`);
        libHeader.set(name, l.header);
      }
    }
    if (m.esp32Only !== undefined && typeof m.esp32Only !== 'boolean') fail('esp32Only: true/false');
    if (!CHECKS.includes(m.check)) fail(`check: ${CHECKS.join(' | ')}`);
    if (m.features !== undefined && !Array.isArray(m.features)) fail('features: list');
    for (const f of m.features ?? []) if (!FEATURES.includes(f)) fail(`features: ${FEATURES.join(', ')}`);
    if (m.refs !== undefined && !Array.isArray(m.refs)) fail('refs: list');
    for (const r of m.refs ?? []) if (!REFS.includes(r)) fail(`refs: ${REFS.join(', ')}`);
    if (m.families !== undefined && (!Array.isArray(m.families) || !m.families.length || m.families.some((f) => !FAMILIES_ALL.includes(f)))) fail(`families: list of ${FAMILIES_ALL.join(', ')}`);
    if (m.check === 'net') {
      if (!Array.isArray(m.pins) || m.pins.length) fail('check net: pins must be an empty list');
      if (m.features?.length || m.refs?.length || m.i2c || m.esp32Only) fail('check net: no features, refs, i2c or esp32Only');
    } else {
      if (!Array.isArray(m.pins) || !m.pins.length) fail('pins: at least one pin');
      if (m.pins[0]?.key !== 'pin') fail('pins: first entry is pin');
    }
    const pinKeys = new Set<string>();
    for (const p of m.pins) {
      if (!p || typeof p.key !== 'string' || !/^(pin|pin2|pins\.[a-z][a-z0-9_]{0,11})$/.test(p.key)) fail(`pins: key pin | pin2 | pins.<name> (${String(p?.key)})`);
      if (pinKeys.has(p.key)) fail(`pins: ${p.key} twice`);
      pinKeys.add(p.key);
      if (!NEEDS.includes(p.need)) fail(`pins ${p.key}: need ${NEEDS.join(' | ')}`);
      if (p.share !== undefined && p.share !== 'i2c' && p.share !== 'ow') fail(`pins ${p.key}: share i2c | ow`);
      // basic: pwm | irq am einen Pin; kind: irq an einem Eingang (z. B. ECHO des HC-SR04)
      if (p.cap !== undefined && !((m.check === 'basic' && (p.cap === 'pwm' || p.cap === 'irq')) || (m.check === 'kind' && p.cap === 'irq' && p.need === 'in')))
        fail(`pins ${p.key}: cap pwm | irq (check basic), or irq on an input (check kind)`);
      if (p.role !== undefined && (typeof p.role !== 'string' || !/^[A-Za-z0-9 ]{1,16}$/.test(p.role))) fail(`pins ${p.key}: role A-Z a-z 0-9, max. 16 characters`);
      if (p.peer !== undefined && (typeof p.peer !== 'string' || !/^[A-Za-z0-9]{1,8}$/.test(p.peer) || (p.role !== 'RX' && p.role !== 'TX') || (p.key !== 'pin' && p.key !== 'pin2')))
        fail(`pins ${p.key}: peer A-Z a-z 0-9, max. 8 characters, only on pin | pin2 with role RX | TX`);
      if (p.required !== undefined && (p.required !== true || p.key === 'pin')) fail(`pins ${p.key}: required: true only for pin2, pins.*`);
    }
    if (m.check === 'basic' && (m.pins.length !== 1 || m.pins[0].need === 'i2c')) fail('check basic: exactly one pin with need in | out | adc');
    const i2cPins = m.pins.filter((p) => p.share === 'i2c').map((p) => p.key);
    if (m.i2c !== undefined || i2cPins.length) {
      if (i2cPins.join() !== 'pin,pin2') fail('I2C: pin = SDA and pin2 = SCL, both with share i2c');
      if (!m.i2c || !Array.isArray(m.i2c.addresses) || !m.i2c.addresses.length) fail('i2c.addresses: at least one address');
      for (const a of m.i2c!.addresses) if (typeof a !== 'string' || !/^0x[0-7][0-9a-f]$/.test(a)) fail(`i2c.addresses: 0x08-0x77, lower case (${String(a)})`);
    }
    if (m.features?.includes('expander') && (m.check !== 'basic' || m.pins[0].cap || (m.pins[0].need !== 'in' && m.pins[0].need !== 'out'))) fail('features expander: only check basic with need in | out, no cap');
    if (m.features?.includes('ext') && (m.check !== 'basic' || m.features.includes('expander') || !((m.pins[0].need === 'out' && m.pins[0].cap === 'pwm') || m.pins[0].need === 'adc')))
      fail('features ext: only check basic PWM (need out, cap pwm) or analog (need adc), not together with expander');
    // nur Erweiterungsboard: eingebaut, check kind, alle Pins Ein-/Ausgänge (Kanäle), keine Busse
    if (m.features?.includes('extonly') && (m.check !== 'kind' || m.own || m.uart || m.i2c || m.expander || m.features.some((f) => f === 'ext' || f === 'expander') || m.pins.some((p) => p.share || p.cap || (p.need !== 'in' && p.need !== 'out'))))
      fail('features extonly: built-in only, check kind, pins need in | out without share/cap, no uart/i2c/expander/ext');
    if (m.expander !== undefined) {
      const e = m.expander;
      if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).some((k) => k !== 'channels' && k !== 'weakHigh' && k !== 'ext')) fail('expander: {channels, weakHigh?, ext?}');
      if (e.ext !== undefined && e.ext !== true) fail('expander.ext: true');
      const max = e.ext ? EXT_CHANNELS : 16;
      if (!Number.isInteger(e.channels) || e.channels < 1 || e.channels > max) fail(`expander.channels: 1-${max}`);
      if (e.weakHigh !== undefined && typeof e.weakHigh !== 'boolean') fail('expander.weakHigh: true/false');
      // Erweiterungsboard: Diagnose-Entitäten (online, Firmware) erlaubt
      if (m.check !== 'kind' || (m.ha && !(e.ext && m.ha.entities))) fail('expander: needs check kind and no ha (extension board: ha.entities only)');
      // Erweiterungsboard: nur eingebaut (Profile in extboards.ts), eigener UART, Feld board
      if (e.ext && (!m.uart || m.uart.share || m.params?.board?.type !== 'enum' || m.own)) fail('expander.ext: built-in only, needs uart (no share) and param board');
      if (!e.ext && !m.i2c) fail('expander: needs i2c');
    }
    if (m.uart !== undefined) {
      if (!m.uart || typeof m.uart !== 'object' || Array.isArray(m.uart) || Object.keys(m.uart).some((k) => k !== 'share') || (m.uart.share !== undefined && typeof m.uart.share !== 'boolean')) fail('uart: {share?: true/false}');
      if (m.check !== 'kind') fail('uart: needs check kind');
      const rx = m.pins.find((p) => p.key === 'pin');
      const tx = m.pins.find((p) => p.key === 'pin2');
      if (rx?.need !== 'in' || (tx && tx.need !== 'out') || m.pins.some((p) => p.share)) fail('uart: pin = RX (need in), pin2 = TX (need out, optional), no share on pins');
      if (!Array.isArray(m.ctor) || !m.ctor.some((a) => typeof a === 'string' && a.includes('{@uart}'))) fail('uart: ctor needs {@uart}');
    }
    if (m.maps !== undefined) {
      if (!m.maps || typeof m.maps !== 'object' || Array.isArray(m.maps)) fail('maps: object');
      for (const [k, v] of Object.entries(m.maps)) {
        if (!v || typeof v !== 'object' || !Object.keys(v).length) fail(`maps.${k}: object value -> C++`);
        for (const [a, b] of Object.entries(v)) if (typeof b !== 'string' || !/^[A-Za-z0-9_:]+$/.test(b)) fail(`maps.${k}.${a}: C++ name`);
      }
    }
    if (!Array.isArray(m.ctor) || !m.ctor.length) fail('ctor: list of arguments');
    for (const arg of m.ctor) {
      if (typeof arg !== 'string' || !arg) fail('ctor: strings');
      const rest = arg.replace(TOKEN_RE, '');
      if (/[{}]/.test(rest)) fail(`ctor '${arg}': unreadable placeholder`);
      if (!/^[A-Za-z0-9_:.&\- ]*$/.test(rest)) fail(`ctor '${arg}': only C++ names/numbers outside placeholders`);
      for (const t of arg.matchAll(TOKEN_RE)) {
        const [, key, , filter] = t;
        if (key.startsWith('@')) {
          if (!CTOR_HELPERS.includes(key.slice(1))) fail(`ctor {${key}}: helper ${CTOR_HELPERS.map((h) => '@' + h).join(', ')}`);
          if (key === '@addr' && !m.i2c) fail('ctor {@addr} needs i2c');
          if (key === '@power' && !m.refs?.includes('power')) fail('ctor {@power} needs refs power');
          if (key === '@uart' && !m.uart) fail('ctor {@uart} needs uart');
          continue;
        }
        if (filter === 'map' && !m.maps?.[key]) fail(`ctor {${key}|map}: maps.${key} missing`);
        if (filter === 'str' && !['text', 'host'].includes(m.params?.[key]?.type ?? '') && !['label', 'unit', 'name'].includes(key)) fail(`ctor {${key}|str}: only for text/host params, label, unit, name`);
        if (m.check === 'net' && /^(pin|pin2|pins\..*)$/.test(key)) fail(`ctor {${key}}: check net has no pins`);
        if (key.startsWith('pins.') && !pinKeys.has(key)) fail(`ctor {${key}}: pin not in pins`);
      }
    }
    if (m.ha !== undefined) {
      const h = m.ha;
      if (!h || typeof h !== 'object' || !!h.entity === !!h.entities) fail('ha: entity or entities');
      if (h.entity !== undefined && !/^Ha[A-Za-z]+$/.test(h.entity)) fail('ha.entity: HA class (Ha...)');
      for (const v of h.variants ?? []) if (!v?.if || typeof v.if !== 'object' || !/^Ha[A-Za-z]+$/.test(v.entity ?? '') || (v.extra !== undefined && !/^[A-Za-z0-9_:]+( \| [A-Za-z0-9_:]+)*$/.test(v.extra))) fail('ha.variants: {if, entity, extra?}');
      if (h.entities) {
        if (!Array.isArray(h.entities) || !h.entities.length) fail('ha.entities: list');
        const sfx = new Set<string>();
        for (const e of h.entities) {
          if (typeof e?.suffix !== 'string' || !/^[a-z0-9_]*$/.test(e.suffix) || e.suffix.length > MAX_SUFFIX) fail(`ha.entities: suffix max. ${MAX_SUFFIX} characters a-z 0-9 _ (HA key max. 42)`);
          if (sfx.has(e.suffix)) fail(`ha.entities: suffix '${e.suffix}' twice`);
          sfx.add(e.suffix);
          if (typeof e.attach !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(e.attach)) fail('ha.entities: attach = method');
          if (e.cls !== undefined && !/^Ha[A-Za-z]+$/.test(e.cls)) fail('ha.entities: cls = HA class');
          if (e.name !== undefined && (typeof e.name !== 'string' || !e.name) && !isText(e.name)) fail('ha.entities: name = text or {en, de}');
          if (e.v !== undefined && (typeof e.v !== 'string' || !/^[a-z]{1,4}$/.test(e.v))) fail('ha.entities: v = a-z, max. 4');
          if (e.if !== undefined) {
            if (!e.if || typeof e.if !== 'object' || Array.isArray(e.if) || !Object.keys(e.if).length) fail(`ha.entities ${e.suffix}: if = {field: value}`);
            for (const [k, val] of Object.entries(e.if)) {
              const ps = m.params?.[k];
              if (ps?.type !== 'enum' || !Array.isArray(ps.values)) fail(`ha.entities ${e.suffix}: if ${k}: only own enum fields (params)`);
              if (typeof val !== 'string' || !ps!.values!.includes(val)) fail(`ha.entities ${e.suffix}: if ${k}: one of ${ps!.values!.join(', ')}`);
            }
          }
        }
        if (h.entities.length > 1 && sfx.has('') && h.entities.filter((e) => e.suffix === '').length > 1) fail('ha.entities: only one entity without suffix');
      }
    }
    if (m.params !== undefined) {
      if (!m.params || typeof m.params !== 'object' || Array.isArray(m.params)) fail('params: object');
      for (const [k, p] of Object.entries(m.params)) {
        if (!/^[a-z][a-z0-9_]{0,23}$/.test(k) || CORE_KEYS.has(k)) fail(`params.${k}: own name a-z 0-9 _ (not a core field)`);
        if (!PARAM_TYPES.includes(p?.type)) fail(`params.${k}: type ${PARAM_TYPES.join(' | ')}`);
        if (p.type === 'enum' && (!Array.isArray(p.values) || !p.values.length || p.values.some((x) => typeof x !== 'string'))) fail(`params.${k}: values`);
        if ((p.min !== undefined && typeof p.min !== 'number') || (p.max !== undefined && typeof p.max !== 'number')) fail(`params.${k}: min/max numbers`);
        if (p.required !== undefined && p.required !== true) fail(`params.${k}: required: true`);
        if (p.title !== undefined && !isText(p.title)) fail(`params.${k}: title {en, de}`);
        if (p.help !== undefined && !isText(p.help)) fail(`params.${k}: help {en, de}`);
      }
    }
    if (m.format !== undefined && m.format !== 1) fail('format: 1');
    if (m.version !== undefined && (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version))) fail('version: x.y.z');
    if (m.minLib !== undefined && (typeof m.minLib !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.minLib))) fail('minLib: x.y.z');
    if (m.license !== undefined && (typeof m.license !== 'string' || !/^[A-Za-z0-9.+\-() ]{1,64}$/.test(m.license))) fail('license: SPDX name, e.g. MIT');
    for (const c of m.calls ?? []) if (typeof c?.code !== 'string' || !isText(c.text) || (c.action !== undefined && typeof c.action !== 'boolean') || !/^\.[A-Za-z_][A-Za-z0-9_]*\(/.test(c.code)) fail('calls: {code ".name(…)", text {en, de}, action?: true}');
    out.push(m);
  }
  return out;
}

const BUILTIN: readonly ModuleDef[] = loadModules(MANIFESTS);
export const BUILTIN_IDS: ReadonlySet<string> = new Set(BUILTIN.map((m) => m.id));
/** Eingebaute + gültige eigene Module (A23). Wird bei setOwnModules() an Ort und Stelle neu befüllt. */
export const MODULES: readonly ModuleDef[] = [...BUILTIN];
const BY_ID = new Map(MODULES.map((m) => [m.id, m]));
const listeners: (() => void)[] = [];
/** Eigene Module, die abgelehnt wurden (id → Grund) – Zeilen damit bekommen eine klare Meldung. */
/** Abgelehnte eigene Module: id → Grund je Sprache */
export const ownUnavailable = new Map<string, { en: string; de: string }>();
/** Abgeleitete Listen (io.ts, iotable.ts) neu berechnen, wenn sich die eigenen Module ändern. */
export const onModulesChanged = (f: () => void) => listeners.push(f);
/** Eigene Module setzen (schon geprüft, siehe ownmodules.ts). Eingebaute bleiben vorne, in ihrer Reihenfolge. */
export function setOwnModules(own: ModuleDef[]) {
  (MODULES as ModuleDef[]).splice(0, MODULES.length, ...BUILTIN, ...own);
  BY_ID.clear();
  for (const m of MODULES) BY_ID.set(m.id, m);
  for (const f of listeners) f();
}
export const moduleOf = (type: string): ModuleDef | undefined => BY_ID.get(type);
export const hasFeature = (type: string, f: NonNullable<ModuleDef['features']>[number]) => !!BY_ID.get(type)?.features?.includes(f);
export const parseAddr = (a: string) => parseInt(a, 16);

/** Für die Weboberfläche: was Auswahl, Pin-Markierung und Palette brauchen. */
export function modulesForWeb() {
  return MODULES.map((m) => ({
    id: m.id,
    title: m.title,
    ...(m.help ? { help: m.help } : {}),
    group: m.group,
    check: m.check,
    ha: !!m.ha,
    // Zahlenwert in HA (HaSensor): Totband/Mindestabstand (A33) möglich
    ...(haSensorModule(m) ? { sensor: true } : {}),
    ...(m.features?.includes('switch') ? { switch: true } : {}),
    ...(m.features?.includes('expander') ? { onExp: true } : {}),
    ...(m.features?.includes('ext') ? { onExt: true } : {}),
    ...(m.features?.includes('extonly') ? { extOnly: true } : {}),
    ...(m.expander ? { expander: m.expander.channels } : {}),
    // Erweiterungsboard: Pins je Board mit Beschriftung (D5, A0) und Fähigkeit
    ...(m.expander?.ext ? { ext: extBoardsForWeb() } : {}),
    pins: m.pins.map((p) => ({ key: p.key, ...(p.role ? { role: p.role } : {}), ...(p.peer ? { peer: p.peer } : {}), need: p.need, ...(p.share ? { share: p.share } : {}), ...(p.cap ? { cap: p.cap } : {}), ...(p.required ? { required: true } : {}) })),
    ...(m.i2c ? { addresses: m.i2c.addresses.map(parseAddr) } : {}),
    ...(m.refs ? { refs: m.refs } : {}),
    ...(m.params ? { params: paramsForWeb(m) } : {}),
    ...(m.calls ? { calls: m.calls } : {}),
    ...(m.families ? { families: m.families } : {}),
    ...(coreFields(m).length ? { core: coreFields(m) } : {}),
    // own: true = eigenes Modul (lokal/Git), 'bundled' = mit der App geliefert (device-lib/modules)
    ...(m.own ? { own: m.own.source.startsWith('bundled/') ? 'bundled' : true } : {}),
  }));
}

/** params mit dem Standardwert aus dem Konstruktor ({port=502} → default 502) – die Web-Form zeigt ihn als Platzhalter. */
function paramsForWeb(m: ModuleDef): Record<string, unknown> {
  const defs = new Map<string, string>();
  for (const a of m.ctor) for (const t of a.matchAll(TOKEN_RE)) if (t[2] !== undefined && t[2] !== '') defs.set(t[1], t[2]);
  return Object.fromEntries(
    Object.entries(m.params ?? {}).map(([k, ps]) => {
      const d = defs.get(k);
      return [k, d !== undefined && (ps.type === 'int' || ps.type === 'number') && Number.isFinite(Number(d)) ? { ...ps, default: Number(d) } : ps];
    }),
  );
}

/** Grundfelder, die ein neues Modul nutzt (Konstruktor, HA) – die Web-Form zeigt sie an. Nur für eigene/mitgelieferte. */
function coreFields(m: ModuleDef): string[] {
  if (!m.own && !m.params) return [];  // eingebaute mit eigenen Feldern (HX711) nutzen die allgemeine Form
  const out = new Set<string>();
  for (const a of m.ctor) for (const t of a.matchAll(TOKEN_RE)) if (['interval_ms', 'unit', 'precision'].includes(t[1])) out.add(t[1]);
  if (m.ha?.unit) out.add('unit');
  if (m.ha?.precision) out.add('precision');
  return [...out];
}

/** Wert eines eigenen Feldes einer Zeile: Zeile, sonst Standard aus ctor ({size=16x2|map}), sonst erster enum-Wert. */
export function paramValue(m: ModuleDef, row: Record<string, unknown>, key: string): unknown {
  if (row[key] !== undefined) return row[key];
  for (const a of m.ctor) for (const t of a.matchAll(TOKEN_RE)) if (t[1] === key && t[2] !== undefined && t[2] !== '') return t[2];
  return m.params?.[key]?.values?.[0];
}

/** Entität mit `if` nur, wenn alle Felder passen (String-Vergleich, kein freier Ausdruck). */
export const entityActive = (m: ModuleDef, e: EntitySpec, row: Record<string, unknown>): boolean =>
  !e.if || Object.entries(e.if).every(([k, v]) => String(paramValue(m, row, k)) === v);