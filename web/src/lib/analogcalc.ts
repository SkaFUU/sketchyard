// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Rechner der Analog-Vorlagen (ACS712, Spannungsteiler): reine Rechnung, ohne Oberfläche – Tests in server/test/analogcalc.test.ts.

/** Ab dieser Version kann eine Analog-Zeile in mV lesen (wie ANALOG_MV_MIN_LIB im Server). */
export const ANALOG_MV_MIN_LIB = '0.16.0';

/** Normreihe E12 (eine Dekade). */
export const E12 = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];

/** Der Analog-Eingang des Boards, wie die Vorlage ihn rechnet. */
export interface AdcSpec {
  /** Rohwert bei Vollausschlag (mV-Lesen: 3300 = mV) */
  rawMax: number;
  /** Spannung am Pin bei Vollausschlag (V) */
  vMax: number;
  /** Messbereich laut Datenblatt: bis hierhin misst der Pin richtig (V); Teiler zielen darauf, darüber = abgeschnitten */
  use: number;
  /** Höchste Spannung, die der Pin verträgt (V) */
  limit: number;
  /** Lesen in mV (ESP32, werkskalibriert) */
  mv: boolean;
  /** Teiler auf dem Board gegen GND (NodeMCU/D1 mini: 220k + 100k), liegt parallel zu R2 */
  load?: number;
}

/**
 * Analog-Eingang je Board-Familie.
 * a0Max: ESP8266-Board mit Teiler (3,2 V) oder nacktes Modul (1,0 V); mvOk: Bibliothek kann mV lesen.
 */
export function adcSpec(family: string, adcMax: number, a0Max: number | undefined, mvOk: boolean): AdcSpec {
  // vMax bleibt die Bezugsgröße der Skalierung (Rohwert rawMax ↔ vMax); gemessen wird nur bis use
  if (family.startsWith('esp32')) {
    const use = esp32Range(family);
    return mvOk ? { rawMax: 3300, vMax: 3.3, use, limit: 3.6, mv: true } : { rawMax: adcMax, vMax: 3.3, use, limit: 3.6, mv: false };
  }
  if (family === 'esp8266') {
    const v = a0Max ?? 1.0;
    return v >= 3 ? { rawMax: adcMax, vMax: v, use: v, limit: 3.6, mv: false, load: 320_000 } : { rawMax: adcMax, vMax: v, use: v, limit: v, mv: false };
  }
  if (family.startsWith('avr')) return { rawMax: adcMax, vMax: 5.0, use: 5.0, limit: 5.5, mv: false };
  return { rawMax: adcMax, vMax: 3.3, use: 3.3, limit: 3.6, mv: false };
}

/**
 * ESP32-Familien: Messbereich am Pin bei größter Dämpfung (11/12 dB) laut Espressif (ESP-IDF-ADC-Doku, Datenblatt):
 * ESP32 150–2450 mV, ESP32-S2 und -C3 0–2500 mV, ESP32-S3 0–3100 mV. Darüber liest der Pin noch etwas,
 * aber ungenau und nicht zugesichert. Andere Familien (C2, C6, H2 …): vorsichtig wie der ESP32, 2,45 V.
 */
export function esp32Range(family: string): number {
  if (family === 'esp32s3') return 3.1;
  if (family === 'esp32c3' || family === 'esp32s2') return 2.5;
  return 2.45;
}

/** Teilerfaktor k = U_pin / U_ein; ohne Teiler 1. Die Last des Boards liegt parallel zu R2. */
export function divK(r1: number | undefined, r2: number | undefined, load?: number): number {
  if (!r1 || !r2) return 1;
  const r2e = load ? (r2 * load) / (r2 + load) : r2;
  return r2e / (r1 + r2e);
}

/** Auf sinnvolle Stellen runden (Skalierung in der Tabelle). */
export const round4 = (x: number) => Math.round(x * 10000) / 10000;

export type Level = 'error' | 'warn' | 'note';
export interface Check {
  level: Level;
  code: 'overlimit' | 'clipped' | 'lowr' | 'highr' | 'small' | 'lowload';
  /** Spannung am Pin (V) für den Text; bei lowload die Last (Ω) */
  v?: number;
}

/** Spannung am Pin prüfen: über der Grenze des Pins = Fehler, über Vollausschlag = abgeschnitten. */
function pinChecks(pinMax: number, a: AdcSpec): Check[] {
  if (pinMax > a.limit + 1e-9) return [{ level: 'error', code: 'overlimit', v: pinMax }];
  if (pinMax > a.use + 1e-9) return [{ level: 'warn', code: 'clipped', v: pinMax }];
  if (pinMax < a.use * 0.5) return [{ level: 'note', code: 'small', v: pinMax }];
  return [];
}

/** ACS712-Typen: Messbereich (A) → Empfindlichkeit (V/A) bei 5 V. */
export const ACS712: Record<number, number> = { 5: 0.185, 20: 0.1, 30: 0.066 };

export interface AcsResult {
  scale: [number, number, number, number];
  k: number;
  /** Spannung am Pin beim größten Strom des Messbereichs (V) */
  pinMax: number;
  /** Spannung am Pin bei 0 A (V) */
  pinZero: number;
  checks: Check[];
}

/**
 * ACS712: I = (U_adc / k − VCC/2) / S. Skalierung = Strom bei Rohwert 0 und bei Vollausschlag.
 * r1/r2 = Teiler zwischen OUT und Pin (ohne = direkt).
 */
export function acs712(range: number, a: AdcSpec, r1?: number, r2?: number, vcc = 5): AcsResult {
  const s = ACS712[range] ?? 0.1;
  const k = divK(r1, r2, a.load);
  const amp = (u: number) => (u / k - vcc / 2) / s;
  const sensMax = vcc / 2 + s * range;
  const pinMax = sensMax * k;
  const checks = pinChecks(pinMax, a).filter((c) => c.code !== 'small');
  // Datenblatt: OUT braucht mindestens 4,7 kΩ Last, sonst sackt OUT ab (Runde 3: 1k/2k an NodeMCU → 0,88 V statt 2,5 V)
  const load = acsLoad(a, r1, r2);
  if (load < ACS712_MIN_LOAD) checks.push({ level: 'warn', code: 'lowload', v: load });
  return { scale: [0, a.rawMax, round4(amp(0)), round4(amp(a.vMax))], k, pinMax, pinZero: (vcc / 2) * k, checks };
}

/** Mindestlast am ACS712-OUT (Datenblatt RLOAD min). */
export const ACS712_MIN_LOAD = 4700;

/** Last am ACS712-OUT (Ω): R1 + (R2 ∥ Board-Last), ohne Teiler nur die Board-Last (ohne = unendlich). */
export function acsLoad(a: AdcSpec, r1?: number, r2?: number): number {
  if (!r1 || !r2) return a.load ?? Infinity;
  return r1 + (a.load ? (r2 * a.load) / (r2 + a.load) : r2);
}

/** Teiler OUT → Pin für den ACS712, nur aus Werten, die man meist da hat (20k = 2 × 10k in Reihe); alle ≥ 4,7 kΩ Last. */
const ACS_PAIRS: [number, number][] = [
  [10_000, 20_000],
  [10_000, 10_000],
  [22_000, 10_000],
  [47_000, 10_000],
];

/** Vorschlag für den ACS712: größtes k, bei dem der volle Messbereich noch im Messbereich des Pins liegt; null = kein Teiler nötig. */
export function acsSuggest(range: number, a: AdcSpec, vcc = 5): { r1: number; r2: number } | null {
  const sensMax = vcc / 2 + (ACS712[range] ?? 0.1) * range;
  if (sensMax <= a.use + 1e-9) return null;
  const ok = ACS_PAIRS.find(([r1, r2]) => sensMax * divK(r1, r2, a.load) <= a.use + 1e-9);
  const [r1, r2] = ok ?? ACS_PAIRS[ACS_PAIRS.length - 1];
  return { r1, r2 };
}

export interface DividerResult {
  r1: number;
  r2: number;
  k: number;
  /** Spannung am Pin bei der größten Eingangsspannung (V) */
  pinMax: number;
  /** Strom durch den Teiler bei der größten Eingangsspannung (mA) */
  mA: number;
  /** R1 + R2 (Ω) */
  total: number;
  scale: [number, number, number, number];
  checks: Check[];
}

/** E12-Werte von 1 kΩ bis 1 MΩ. */
const E12_VALUES = [1e3, 1e4, 1e5].flatMap((d) => E12.map((e) => Math.round(e * d))).concat([1e6]);

/**
 * Spannungsteiler aus E12: größtes k, bei dem uIn noch höchstens den Vollausschlag ergibt
 * (nie darüber); bei gleichem k (±1 %) der Teiler mit R gesamt nahe 47 kΩ.
 */
export function divider(uIn: number, a: AdcSpec): DividerResult | null {
  if (!(uIn > 0)) return null;
  const target = a.use;
  // passt schon: kein Teiler (r1 = r2 = 0)
  if (uIn <= target) return { r1: 0, r2: 0, k: 1, pinMax: uIn, mA: 0, total: 0, scale: [0, a.rawMax, 0, round4(a.vMax)], checks: pinChecks(uIn, a) };
  const cands: { r1: number; r2: number; k: number }[] = [];
  for (const r1 of E12_VALUES)
    for (const r2 of E12_VALUES) {
      const k = divK(r1, r2, a.load);
      if (uIn * k <= target + 1e-9) cands.push({ r1, r2, k });
    }
  const kBest = Math.max(...cands.map((c) => c.k));
  const near = cands.filter((c) => c.k >= kBest * 0.99);
  let best: { r1: number; r2: number; k: number } | null = null;
  const dist = (c: { r1: number; r2: number }) => Math.abs(Math.log((c.r1 + c.r2) / 47_000));
  for (const c of near) if (!best || dist(c) < dist(best)) best = c;
  if (!best) return null;
  return result(uIn, best.r1, best.r2, a);
}

/** Teiler mit eigenen Widerständen nachrechnen. */
export function dividerOwn(uIn: number, r1: number, r2: number, a: AdcSpec): DividerResult | null {
  if (!(uIn > 0) || !(r1 > 0) || !(r2 > 0)) return null;
  return result(uIn, r1, r2, a);
}

function result(uIn: number, r1: number, r2: number, a: AdcSpec): DividerResult {
  const k = divK(r1, r2, a.load);
  const pinMax = uIn * k;
  const total = r1 + r2;
  const checks = pinChecks(pinMax, a);
  if (total < 1000) checks.push({ level: 'warn', code: 'lowr' });
  else if (total > 1_000_000) checks.push({ level: 'note', code: 'highr' });
  return { r1, r2, k, pinMax, mA: (uIn / total) * 1000, total, scale: [0, a.rawMax, 0, round4(a.vMax / k)], checks };
}

/** Widerstand lesbar: 1k, 2.2k, 47k, 1M. */
export function ohm(r: number): string {
  if (r >= 1e6) return `${+(r / 1e6).toFixed(2)}M`;
  if (r >= 1e3) return `${+(r / 1e3).toFixed(2)}k`;
  return `${r}`;
}

/** Eingabe wie „2k2“, „4.7k“, „1M“, „330“ → Ω; NaN, wenn unlesbar. */
export function parseOhm(s: string): number {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*([kKmM]?)(\d*)\s*(?:Ω|ohm)?\s*$/.exec(s);
  if (!m) return NaN;
  let v = parseFloat(m[1].replace(',', '.'));
  if (m[3]) v = parseFloat(`${m[1]}.${m[3]}`);
  const mul = m[2].toLowerCase() === 'k' ? 1e3 : m[2] === 'M' || m[2] === 'm' ? 1e6 : 1;
  return Math.round(v * mul * 1000) / 1000;
}

/** Versionsvergleich a < b (x.y.z). */
export function verLess(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}
