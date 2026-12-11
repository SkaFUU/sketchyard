// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Pin-Regeln der Pin-Tabelle, gemeinsam für E/A-Reiter und Pinout-Seite:
// welcher Pin welche Art kann, und wie belegte Pins im Board-Bild gefärbt werden.
// Arten, Pins und Fähigkeiten kommen aus den Modul-Manifesten (modules.svelte.ts, vorher loadModules()).
import { pinState, type PinFacts, type PinMark } from './pinsvg';
import { modOf, isI2c, extraPins, pinSpec } from './modules.svelte';
import { pinLabel } from './pinlabel';

/** Pin-Art ohne Zeile (Zusatz-Pins, Zweit-Pin): nur nach Bedarf in/out/adc */
const NEED_KINDS = ['in', 'out', 'adc'];
/** Aufschrift des Zweit-Pins im Bild, wo sie vom Manifest abweicht (Akku: Teiler-Schalter) */
const PIN2_LABEL: Record<string, string> = { battery: 'Ctrl' };

export interface MarkRow {
  name: string;
  pin?: number | null;
  pin2?: number;
  pins?: Record<string, number | undefined>;
  type: string;
  /** Port-Expander: Name der Expander-Zeile, pin ist dann dessen Kanal (kein GPIO) */
  exp?: string;
  ha?: boolean;
}
export interface MarkIssue {
  row: number;
  level: 'error' | 'warn';
}

/**
 * Kann der Pin diese Art? (sonst in der Auswahl gesperrt). type = Art der Zeile (Haupt-Pin) oder
 * in/out/adc für Zweit- und Zusatz-Pins. Sensoren und Bus-Pins (need i2c) brauchen Ein-/Ausgang mit Pull-up.
 */
export function fits(p: PinFacts, type: string): boolean {
  if (p.error) return false;
  const has = (...c: string[]) => c.every((x) => p.caps.includes(x));
  if (type === 'adc') return !!p.adc;
  if (type === 'out') return has('out');
  if (type === 'in') return has('in');
  const m = modOf(type);
  const p0 = m?.pins[0];
  if (!m || !p0) return has('in');
  if (m.check === 'sensor' || p0.need === 'i2c') return has('in', 'out', 'pu');
  if (p0.need === 'adc') return !!p.adc;
  if (p0.cap === 'pwm') return has('pwm');
  if (p0.need === 'out') return has('out');
  if (p0.cap === 'irq') return has('in', 'irq');
  return has('in');
}

/** Art für fits() eines Zweit-/Zusatz-Pins: Bus-Pin wie die Zeile, sonst nach need */
const kindOf = (type: string, key: string) => {
  const s = pinSpec(type, key);
  if (!s || s.share === 'i2c') return s ? type : 'out';
  return NEED_KINDS.includes(s.need) ? s.need : type;
};

/** Alle Pins einer Zeile: [GPIO, Aufgabe, Art für fits(), Gegenpin am Modul (nur UART, sonst '')] */
export function rowPinList(r: MarkRow): [number, string, string, string][] {
  const out: [number, string, string, string][] = [];
  // Expander-Kanal: belegt keinen GPIO (keine Markierung im Bild, keine Doppelbelegung)
  if (r.exp) return out;
  if (r.pin !== null && r.pin !== undefined) out.push([r.pin, pinSpec(r.type, 'pin')?.role ?? '', r.type, pinSpec(r.type, 'pin')?.peer ?? '']);
  if (r.pin2 !== undefined && r.pin2 !== null) out.push([r.pin2, PIN2_LABEL[r.type] ?? pinSpec(r.type, 'pin2')?.role ?? '', kindOf(r.type, 'pin2'), pinSpec(r.type, 'pin2')?.peer ?? '']);
  for (const k of extraPins(r.type)) {
    const g = r.pins?.[k];
    if (g !== undefined && g !== null) out.push([g, k.toUpperCase(), kindOf(r.type, `pins.${k}`), '']);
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
    const i2c = isI2c(r.type) && rows.some((x, k) => k !== i && isI2c(x.type) && x.pin === r.pin && x.pin2 === r.pin2);
    const ow = r.type === 'ds18b20' && rows.some((x, k) => k !== i && x.type === 'ds18b20' && x.pin === r.pin);
    const mine = rowPinList(r);
    for (const [g, role, kind, peer] of mine) {
      const p = pins.find((x) => x.gpio === g);
      let lv = level;
      if (!p || !fits(p, kind)) lv = 'error';
      else if ((pinState(p) === 'care' || ((r.type === 'analog' || r.type === 'battery') && p.adc2 && family.startsWith('esp32') && g === r.pin)) && lv === 'ok') lv = 'warn';
      const busShare = (i2c && (role === 'SDA' || role === 'SCL')) || ow;
      if (!busShare && rows.some((x, k) => k !== i && rowUses(x, g))) lv = 'error';
      if (mine.filter(([x]) => x === g).length > 1) lv = 'error';
      const nm = r.name || '?';
      put(g, isI2c(r.type) && (role === 'SDA' || role === 'SCL') ? `${i2c ? 'I2C' : nm} ${role}` : ow ? '1-Wire' : pinLabel(nm, role, peer), lv);
    }
  });
  return m;
}
