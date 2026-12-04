// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Pin-Regeln der Pin-Tabelle, gemeinsam für E/A-Reiter und Pinout-Seite:
// welcher Pin welche Art kann, und wie belegte Pins im Board-Bild gefärbt werden.
import { pinState, type PinFacts, type PinMark } from './pinsvg';

export const SENSORS = ['ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x'];
export const I2C = ['bme280', 'bmp280', 'sht3x', 'ssd1306'];
export const OUT = ['output', 'relay'];
/** Versorgung, Akku, GPS, Displays */
export const HW = ['power', 'battery', 'gnss', 'st7735', 'ssd1306'];
/** Zusatz-Pins je Art (pins.*) */
export const EXTRA_PINS: Record<string, string[]> = { st7735: ['dc', 'rst', 'sclk', 'mosi', 'bl'], ssd1306: ['rst'], gnss: ['rst'] };

export interface MarkRow {
  name: string;
  pin?: number | null;
  pin2?: number;
  pins?: Record<string, number | undefined>;
  type: string;
  ha?: boolean;
}
export interface MarkIssue {
  row: number;
  level: 'error' | 'warn';
}

/** Kann der Pin diese Art? (sonst in der Auswahl gesperrt) */
export function fits(p: PinFacts, type: string): boolean {
  if (p.error) return false;
  if (SENSORS.includes(type) || I2C.includes(type)) return p.caps.includes('in') && p.caps.includes('out') && p.caps.includes('pu');
  if (type === 'analog' || type === 'battery') return !!p.adc;
  if (type === 'pwm') return p.caps.includes('pwm');
  if (OUT.includes(type) || type === 'power' || type === 'st7735' || type === 'out') return p.caps.includes('out');
  if (type === 'pulse') return p.caps.includes('in') && p.caps.includes('irq');
  return p.caps.includes('in');
}

/** Alle Pins einer Zeile: [GPIO, Aufgabe, Art für fits()] */
export function rowPinList(r: MarkRow): [number, string, string][] {
  const out: [number, string, string][] = [];
  if (r.pin !== null && r.pin !== undefined) out.push([r.pin, I2C.includes(r.type) ? 'SDA' : r.type === 'gnss' ? 'RX' : r.type === 'st7735' ? 'CS' : '', r.type]);
  if (r.pin2 !== undefined && r.pin2 !== null) out.push([r.pin2, I2C.includes(r.type) ? 'SCL' : r.type === 'gnss' ? 'TX' : r.type === 'battery' ? 'Ctrl' : '', I2C.includes(r.type) ? r.type : 'out']);
  for (const k of EXTRA_PINS[r.type] ?? []) {
    const g = r.pins?.[k];
    if (g !== undefined && g !== null) out.push([g, k.toUpperCase(), 'out']);
  }
  return out;
}
/** Benutzt eine Zeile den Pin (Haupt-, Zweit- oder Zusatz-Pin)? */
export const rowUses = (r: MarkRow, g: number) => rowPinList(r).some(([x]) => x === g);

const rank = { ok: 0, warn: 1, error: 2 } as const;

/**
 * Belegte Pins fürs Bild: Name und Stufe aus der Server-Prüfung (issues je Zeile) plus denselben
 * Regeln wie die Pin-Auswahl (passt der Pin, Vorsicht-Pins, ADC2 bei ESP32, doppelt belegt).
 * Ein gemeinsamer Bus ist erlaubt: I2C (SDA+SCL gleich) oder mehrere DS18B20 an einem Pin.
 */
export function pinMarks(rows: MarkRow[], pins: PinFacts[], issues: MarkIssue[], family = '', haBlock = true): Record<number, PinMark> {
  const m: Record<number, PinMark> = {};
  const put = (g: number, name: string, level: PinMark['level']) => {
    const old = m[g];
    m[g] = old ? { name: old.name === name ? name : `${old.name}+`, level: rank[level] > rank[old.level] ? level : old.level } : { name, level };
  };
  rows.forEach((r, i) => {
    const iss = issues.filter((x) => x.row === i);
    // HA-Haken ohne Baustein ha: Hinweis auch vor dem Speichern (wie die Server-Prüfung „noha“)
    const level: PinMark['level'] = iss.some((x) => x.level === 'error') ? 'error' : iss.length || (r.ha && !haBlock) ? 'warn' : 'ok';
    const i2c = I2C.includes(r.type) && rows.some((x, k) => k !== i && I2C.includes(x.type) && x.pin === r.pin && x.pin2 === r.pin2);
    const ow = r.type === 'ds18b20' && rows.some((x, k) => k !== i && x.type === 'ds18b20' && x.pin === r.pin);
    const mine = rowPinList(r);
    for (const [g, role, kind] of mine) {
      const p = pins.find((x) => x.gpio === g);
      let lv = level;
      if (!p || !fits(p, kind)) lv = 'error';
      else if ((pinState(p) === 'care' || ((r.type === 'analog' || r.type === 'battery') && p.adc2 && family.startsWith('esp32') && g === r.pin)) && lv === 'ok') lv = 'warn';
      const busShare = (i2c && (role === 'SDA' || role === 'SCL')) || ow;
      if (!busShare && rows.some((x, k) => k !== i && rowUses(x, g))) lv = 'error';
      if (mine.filter(([x]) => x === g).length > 1) lv = 'error';
      const nm = r.name || '?';
      put(g, I2C.includes(r.type) && (role === 'SDA' || role === 'SCL') ? `${i2c ? 'I2C' : nm} ${role}` : ow ? '1-Wire' : role ? `${nm} ${role}` : nm, lv);
    }
  });
  return m;
}
