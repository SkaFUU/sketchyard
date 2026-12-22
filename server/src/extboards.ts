// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * A34: Board-Profile des Erweiterungsboards (sy-ext über UART). Gleiche Regeln wie
 * firmware/sy-ext/ext_profiles.h – beide Seiten gleich halten (Test: ext-boards.test.ts liest die Datei).
 * Pinnummern wie in Arduino: Nano A0 = 14, Mega A0 = 54.
 */

export type ExtBoardId = 'nano' | 'uno' | 'promini5' | 'promini3' | 'mega';

export interface ExtProfile {
  id: ExtBoardId;
  title: string;
  /** Pins 0 … pins-1 (Uno: A6/A7 fehlen) */
  pins: number;
  /** erste A-Nummer (A0) */
  a0: number;
  pwm: number[];
  adc: number[];
  /** nur analog (A6/A7 am Nano/Pro Mini) */
  adcOnly: number[];
  /** Verbindung zum Hauptcontroller (und beim Mega Serial für Debug) – gesperrt */
  link: number[];
  /** PWM fällt weg, sobald ein Servo läuft (Timer der Servo-Bibliothek) */
  servoKill: number[];
  ledMax: number;
  maxServos: number;
  maxDs: number;
  /** Baudrate der Firmware (8 MHz: 57600) */
  baud: number;
  /** Logik mit 5 V – an 3,3-V-Hauptcontrollern Teiler/Pegelwandler auf Board-TX */
  v5: boolean;
  /** vorgebaute Firmware (firmware/sy-ext/prebuilt) */
  hex: string;
}

const P328 = { a0: 14, pwm: [3, 5, 6, 9, 10, 11], adc: [14, 15, 16, 17, 18, 19, 20, 21], adcOnly: [20, 21], link: [0, 1], servoKill: [9, 10], ledMax: 100, maxServos: 4, maxDs: 4 };

/** Firmware-Grenzen (ext_board.h MAX_STEPPERS/MAX_STRIPS) */
export const EXT_MAX_STEPPERS = 2;
export const EXT_MAX_STRIPS = 2;

export const EXT_BOARDS: Record<ExtBoardId, ExtProfile> = {
  nano: { id: 'nano', title: 'Arduino Nano', pins: 22, ...P328, baud: 115200, v5: true, hex: 'sy-ext-328p-16mhz.hex' },
  uno: { id: 'uno', title: 'Arduino Uno', pins: 20, ...P328, adc: [14, 15, 16, 17, 18, 19], adcOnly: [], baud: 115200, v5: true, hex: 'sy-ext-328p-16mhz.hex' },
  promini5: { id: 'promini5', title: 'Pro Mini 5 V / 16 MHz', pins: 22, ...P328, baud: 115200, v5: true, hex: 'sy-ext-328p-16mhz.hex' },
  promini3: { id: 'promini3', title: 'Pro Mini 3.3 V / 8 MHz', pins: 22, ...P328, baud: 57600, v5: false, hex: 'sy-ext-328p-8mhz.hex' },
  mega: {
    id: 'mega',
    title: 'Arduino Mega 2560',
    pins: 70,
    a0: 54,
    pwm: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 44, 45, 46],
    adc: Array.from({ length: 16 }, (_, k) => 54 + k),
    adcOnly: [],
    link: [0, 1, 18, 19],
    servoKill: [44, 45, 46],
    ledMax: 500,
    maxServos: 8,
    maxDs: 8,
    baud: 115200,
    v5: true,
    hex: 'sy-ext-mega2560.hex',
  },
};
export const EXT_BOARD_IDS = Object.keys(EXT_BOARDS) as ExtBoardId[];
/** Höchste Kanalzahl (Mega) – Grenze der Zeilen-Prüfung, das Profil prüft genauer */
export const EXT_CHANNELS = 70;

export const extProfile = (board: unknown): ExtProfile => EXT_BOARDS[(EXT_BOARD_IDS as string[]).includes(String(board)) ? (board as ExtBoardId) : 'nano'];

/** Beschriftung auf der Platine: D5, A0 */
export const extLabel = (p: ExtProfile, n: number): string => (n >= p.a0 ? `A${n - p.a0}` : `D${n}`);

/** Was eine Zeile auf dem Erweiterungsboard braucht: dio (Ein-/Ausgang), pwm, adc */
export type ExtNeed = 'dio' | 'pwm' | 'adc';

/** Pins, die für need nutzbar sind (ohne Verbindungs-Pins) */
export function extPins(p: ExtProfile, need: ExtNeed): number[] {
  const all = Array.from({ length: p.pins }, (_, n) => n).filter((n) => !p.link.includes(n));
  if (need === 'pwm') return all.filter((n) => p.pwm.includes(n));
  if (need === 'adc') return all.filter((n) => p.adc.includes(n));
  return all.filter((n) => !p.adcOnly.includes(n));
}

/** Für die Weboberfläche: je Board die Pins mit Beschriftung und Fähigkeit */
export function extBoardsForWeb() {
  return Object.fromEntries(
    EXT_BOARD_IDS.map((id) => {
      const p = EXT_BOARDS[id];
      const pins = Array.from({ length: p.pins }, (_, n) => n)
        .filter((n) => !p.link.includes(n))
        .map((n) => ({ n, label: extLabel(p, n), ...(p.pwm.includes(n) ? { pwm: true } : {}), ...(p.adc.includes(n) ? { adc: true } : {}), ...(p.adcOnly.includes(n) ? { adcOnly: true } : {}) }));
      return [id, { title: p.title, pins }];
    }),
  );
}
