// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Pin-Tabelle → Schaltplan-Runde: je Modultyp eine feste Regel, welche Katalog-Bauteile mit welchen
 * Drähten gezeichnet werden (so wie in den HW-geprüften Runden r1–r16). Was keine Regel hat, wird nicht
 * gezeichnet, sondern als Hinweis unter dem Plan aufgeführt – nie geraten.
 */
import type { BoardPins } from '../io.js';
import type { IoItem } from '../io.js';
import { tr } from '../i18n.js';
import { fiveVoltPin, type CatPart, type Round, type RoundPart } from './wiring.js';

export interface Skipped {
  name: string;
  type: string;
  why: string;
}
export interface Mapped {
  round: Round;
  /** Zeilen ohne Zeichnung (mit Grund) – stehen auch in round.notes */
  skipped: Skipped[];
  /** dieselben Drähte wie round.wires, als [von, nach] (für die Drahtliste ohne Board-Bild) */
  pairs: [string, string][];
}

const hex = (a: number | undefined, part: CatPart | undefined) => {
  if (a === undefined) return undefined;
  const s = '0x' + a.toString(16);
  return part?.i2c?.addrs.find((x) => x.toLowerCase() === s.toLowerCase()) ?? s;
};

/** Runde aus den Zeilen der Pin-Tabelle. chip/variant wie in der Pin-Tabelle (esp32c3 / nologo_esp32c3_super_mini). */
export function ioToRound(items: IoItem[], cat: Record<string, CatPart>, bp: BoardPins, o: { id: string; title: string; chip: string; variant: string }): Mapped {
  const parts: RoundPart[] = [];
  const wires: string[] = [];
  const pairs: [string, string][] = [];
  const skipped: Skipped[] = [];
  const ids = new Set<string>();
  const v5 = fiveVoltPin(bp, o.variant);
  const V3 = '3V3';
  const add = (type: string, label: string, extra: Partial<RoundPart> = {}): string => {
    let id = label.toLowerCase().replace(/[^a-z0-9_]/g, '_') || 'p';
    while (ids.has(id)) id += '_';
    ids.add(id);
    parts.push({ id, type, label, ...extra });
    return id;
  };
  const w = (a: string, b: string | number) => {
    wires.push(`${a}-${b}`);
    pairs.push([a, String(b)]);
  };
  const skip = (it: IoItem, why: string) => skipped.push({ name: it.name, type: it.type, why });
  const missing = (it: IoItem, what: string) => skip(it, tr('{what} is not set in the pin table', { what }));
  // Port-Expander zuerst, damit Kanal-Zeilen ihr Bauteil finden
  const expId = new Map<string, string>();
  const pullUps = new Map<number, string>();

  // LED mit Vorwiderstand: aktiv low = 3V3 → R → LED → Pin, aktiv high = Pin → R → LED → GND
  const led = (it: IoItem, target: string) => {
    const r = add('resistor', `${it.name}_R`, { r: '330' });
    const l = add('led', it.name);
    if ((it.active ?? 'low') === 'low' || it.exp) {
      w(`${r}.1`, V3);
      w(`${r}.2`, `${l}.A`);
      w(`${l}.K`, target);
    } else {
      w(`${r}.1`, target);
      w(`${r}.2`, `${l}.A`);
      w(`${l}.K`, 'GND');
    }
  };
  // Kontakt/Taster: Pull-up (Standard) → gegen GND, Pull-down → gegen 3V3
  const contact = (it: IoItem, target: string) => {
    const b = add('button', it.name);
    w(`${b}.1`, target);
    w(`${b}.2`, it.pull === 'down' && !it.exp ? V3 : 'GND');
  };
  const i2c = (it: IoItem, type: string, vcc: string) => {
    if (it.pin2 === undefined) return missing(it, 'SCL'), undefined;
    const p = add(type, it.name, { addr: hex(it.address, cat[type]) });
    w(`${p}.VCC`, vcc);
    w(`${p}.GND`, 'GND');
    w(`${p}.SDA`, it.pin);
    w(`${p}.SCL`, it.pin2);
    return p;
  };

  for (const it of items) if (it.type === 'pcf8574') {
    const p = i2c(it, 'hw171', V3);
    if (!p) continue;
    expId.set(it.name, p);
    if (it.pins?.int !== undefined) w(`${p}.INT`, it.pins.int);
  }

  for (const it of items) {
    if (it.type === 'pcf8574') continue;
    let target = String(it.pin);
    if (it.exp) {
      const e = expId.get(it.exp);
      if (!e) {
        skip(it, tr('port expander {exp} is not in the plan', { exp: it.exp }));
        continue;
      }
      if (!['output', 'relay', 'input', 'button', 'pulse'].includes(it.type)) {
        skip(it, tr('no drawing for this type on a port expander'));
        continue;
      }
      target = `${e}.P${it.pin}`;
    }
    switch (it.type) {
      case 'input':
      case 'button':
      case 'pulse':
        contact(it, target);
        break;
      case 'output':
      case 'pwm':
        led(it, target);
        break;
      case 'relay': {
        if (it.exp) {
          led(it, target);
          break;
        }
        const p = add('relay_module', it.name);
        w(`${p}.IN`, target);
        w(`${p}.VCC`, v5 ?? V3);
        w(`${p}.GND`, 'GND');
        break;
      }
      case 'ds18b20': {
        const p = add('ds18b20', it.name);
        w(`${p}.VDD`, V3);
        w(`${p}.GND`, 'GND');
        w(`${p}.DQ`, it.pin);
        // ein Pull-up je Pin, auch bei mehreren Fühlern am selben Pin
        if (!pullUps.has(it.pin)) {
          const r = add('resistor', `${it.name}_PU`, { r: '4k7' });
          pullUps.set(it.pin, r);
          w(`${r}.1`, it.pin);
          w(`${r}.2`, V3);
        }
        break;
      }
      case 'dht22': {
        const p = add('dht22_4', it.name);
        w(`${p}.VCC`, V3);
        w(`${p}.DATA`, it.pin);
        w(`${p}.GND`, 'GND');
        const r = add('resistor', `${it.name}_PU`, { r: '10k' });
        w(`${r}.1`, it.pin);
        w(`${r}.2`, V3);
        break;
      }
      case 'bme280':
      case 'bmp280':
        i2c(it, 'bmx280_4', V3);
        break;
      case 'ssd1306':
        i2c(it, 'ssd1306_4', V3);
        break;
      case 'lcd': {
        if (it.pin2 === undefined) {
          missing(it, 'SCL');
          break;
        }
        const p = add('hw061', it.name, { addr: hex(it.address, cat.hw061) });
        w(`${p}.GND`, 'GND');
        if (v5) {
          // 5-V-Rucksack: SDA/SCL über den Pegelwandler (Runde 8)
          const s = add('bss138', `${it.name}_LS`);
          w(`${s}.LV`, V3);
          w(`${s}.HV`, v5);
          w(`${s}.GND`, 'GND');
          w(`${s}.LV1`, it.pin);
          w(`${s}.LV2`, it.pin2);
          w(`${p}.VCC`, v5);
          w(`${p}.SDA`, `${s}.HV1`);
          w(`${p}.SCL`, `${s}.HV2`);
        } else {
          w(`${p}.VCC`, V3);
          w(`${p}.SDA`, it.pin);
          w(`${p}.SCL`, it.pin2);
        }
        break;
      }
      case 'gnss': {
        const p = add('gy_gps6mv2', it.name);
        w(`${p}.VCC`, V3);
        w(`${p}.GND`, 'GND');
        w(`${p}.TX`, it.pin);
        if (it.pin2 !== undefined) w(`${p}.RX`, it.pin2);
        break;
      }
      case 'hx711': {
        if (it.pin2 === undefined) {
          missing(it, 'SCK');
          break;
        }
        const p = add('hx711', it.name);
        const c = add('loadcell', `${it.name}_CELL`);
        w(`${p}.VCC`, V3);
        w(`${p}.GND`, 'GND');
        w(`${p}.DT`, it.pin);
        w(`${p}.SCK`, it.pin2);
        w(`${p}.E+`, `${c}.rot`);
        w(`${p}.E-`, `${c}.schwarz`);
        w(`${p}.A-`, `${c}.weiß`); // i18n-ok: Pin-Name im Katalog (parts.json loadcell)
        w(`${p}.A+`, `${c}.grün`); // i18n-ok: Pin-Name im Katalog
        break;
      }
      case 'dfplayer': {
        if (it.pin2 === undefined) {
          missing(it, 'TX');
          break;
        }
        const p = add('dfplayer_mini', it.name);
        const r = add('resistor', `${it.name}_R`, { r: '1k' });
        const s = add('speaker', `${it.name}_SPK`);
        w(`${p}.VCC`, v5 ?? V3);
        w(`${p}.GND`, 'GND');
        w(`${p}.TX`, it.pin);
        w(`${r}.1`, it.pin2);
        w(`${r}.2`, `${p}.RX`);
        if (it.pins?.busy !== undefined) w(`${p}.BUSY`, it.pins.busy);
        w(`${p}.SPK_1`, `${s}.+`);
        w(`${p}.SPK_2`, `${s}.-`);
        break;
      }
      case 'ld2410': {
        if (it.pin2 === undefined) {
          missing(it, 'TX');
          break;
        }
        const p = add('ld2410c', it.name);
        w(`${p}.VCC`, v5 ?? V3);
        w(`${p}.GND`, 'GND');
        w(`${p}.TX`, it.pin);
        w(`${p}.RX`, it.pin2);
        if (it.pins?.out !== undefined) w(`${p}.OUT`, it.pins.out);
        break;
      }
      case 'modbus_rtu': {
        if (it.pin2 === undefined || it.pins?.de === undefined) {
          missing(it, it.pin2 === undefined ? 'TX' : 'DE');
          break;
        }
        const p = add('max485', it.name);
        w(`${p}.GND`, 'GND');
        if (v5) {
          // 5-V-MAX485: RO über Teiler 1k / 2 × 1k an RX (Runde 11)
          const d = add('divider', `${it.name}_DIV`, { r1: '1k', r2: '1k+1k' });
          w(`${p}.VCC`, v5);
          w(`${p}.RO`, `${d}.IN`);
          w(`${d}.OUT`, it.pin);
          w(`${d}.GND`, 'GND');
        } else {
          w(`${p}.VCC`, V3);
          w(`${p}.RO`, it.pin);
        }
        w(`${p}.DI`, it.pin2);
        w(`${p}.DE`, it.pins.de);
        w(`${p}.RE`, it.pins.de);
        break;
      }
      case 'analog':
        skip(it, tr('analog input – the wiring depends on what you measure; keep the voltage at the pin within the ADC range (divider for higher voltages)'));
        break;
      default:
        skip(it, tr('no drawing for this module yet – wire it as described in its manual page'));
    }
  }
  const notes = skipped.map((s) => tr('{name} ({type}) is not drawn: {why}', { name: s.name, type: s.type, why: s.why }));
  return { round: { id: o.id, title: o.title, board: o.chip, variant: o.variant, parts, wires, notes }, skipped, pairs };
}
