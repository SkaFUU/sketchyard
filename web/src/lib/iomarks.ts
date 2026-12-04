// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Pin-Regeln der Pin-Tabelle, gemeinsam für E/A-Reiter und Pinout-Seite:
// welcher Pin welche Art kann, und wie belegte Pins im Board-Bild gefärbt werden.
import { pinState, type PinFacts, type PinMark } from './pinsvg';

export const SENSORS = ['ds18b20', 'dht22', 'bme280', 'bmp280', 'sht3x'];
export const I2C = ['bme280', 'bmp280', 'sht3x'];
export const OUT = ['output', 'relay'];

export interface MarkRow {
  name: string;
  pin?: number | null;
  pin2?: number;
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
  if (SENSORS.includes(type)) return p.caps.includes('in') && p.caps.includes('out') && p.caps.includes('pu');
  if (type === 'analog') return !!p.adc;
  if (type === 'pwm') return p.caps.includes('pwm');
  if (OUT.includes(type)) return p.caps.includes('out');
  if (type === 'pulse') return p.caps.includes('in') && p.caps.includes('irq');
  return p.caps.includes('in');
}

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
    for (const g of [r.pin, r.pin2]) {
      if (g === null || g === undefined) continue;
      const p = pins.find((x) => x.gpio === g);
      let lv = level;
      if (!p || !fits(p, r.type)) lv = 'error';
      else if ((pinState(p) === 'care' || (r.type === 'analog' && p.adc2 && family.startsWith('esp32'))) && lv === 'ok') lv = 'warn';
      if (!(i2c || ow) && rows.some((x, k) => k !== i && (x.pin === g || x.pin2 === g))) lv = 'error';
      const nm = r.name || '?';
      put(g, I2C.includes(r.type) ? `${i2c ? 'I2C' : nm} ${g === r.pin ? 'SDA' : 'SCL'}` : ow ? '1-Wire' : nm, lv);
    }
  });
  return m;
}
