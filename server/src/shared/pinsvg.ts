// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Board-Bild als SVG – eigene schematische Zeichnung aus der Pin-Datei (keine Herstellergrafik).
// Reine Funktionen ohne DOM: genutzt von der App (Pin-Tabelle, Board-Auswahl, Pinout-Seite)
// und vom Doku-Generator (Webseite).

export interface LayoutPin {
  silk: string;
  kind: 'gpio' | 'gnd' | 'pwr' | 'ctl' | 'gap';
  gpio?: number;
}
export interface BoardLayout {
  id: string;
  title: string;
  boards: Record<string, string>;
  source: string;
  /** Ausrichtung geprüft: real = am echten Board, wokwi = mit Wokwi-Daten abgeglichen, docs = nur Herstellerunterlagen */
  checked?: 'real' | 'wokwi' | 'docs';
  look: string;
  usb: 'top' | 'bottom';
  gap: number;
  left: LayoutPin[];
  right: LayoutPin[];
  /** Doppelte Stiftleiste (D1 Mini ESP32): innere Reihen; left/right sind dann die äußeren */
  leftIn?: LayoutPin[];
  rightIn?: LayoutPin[];
  absent: Record<string, string>;
}
/** Was das Bild über einen Board-Pin wissen muss (Teil von BoardPin der Pin-Tabelle) */
export interface PinFacts {
  gpio: number;
  label: string;
  caps: string[];
  adc?: string;
  adc2?: boolean;
  bus?: string;
  strap?: string;
  warn?: string;
  error?: string;
  note?: string;
  onboard?: string;
  /** Hardware-Profil: fest verbaut */
  fixed?: string;
  /** Hardware-Profil: am Modul nicht herausgeführt */
  absent?: string;
}
export interface PinMark {
  name: string;
  level: 'ok' | 'warn' | 'error';
}
export interface SvgOptions {
  /** Kleines Vorschaubild ohne Beschriftung */
  thumb?: boolean;
  /** Schmal (Handy): ohne GPIO-Spalte außen */
  compact?: boolean;
  /** Belegte Pins (Name, Prüfergebnis) */
  marks?: Record<number, PinMark>;
  /** Text außen neben dem Pin (z. B. Funktion auf der Pinout-Seite); Vorgabe: GPIO-Name */
  tags?: Record<number, string>;
  /** Hervorgehobener Pin */
  sel?: number | null;
  /** Tooltip je GPIO */
  titles?: Record<number, string>;
  /** Pins anklickbar (role=button, tabindex) */
  interactive?: boolean;
  /** Lage jedes Stifts im Bild (Schaltplan-Werkzeug tools/wiring: Drähte zum Pin); ändert nichts am Bild */
  onPin?: (p: { pin: LayoutPin; x: number; y: number; left: boolean }) => void;
}

export type PinState = 'off' | 'care' | '';
/** Gleiche Einstufung wie die Pin-Tabelle: Fehler = nicht nutzbar, Strapping/Warnung/belegt = Vorsicht */
export function pinState(p: PinFacts | undefined): PinState {
  if (!p || p.error) return 'off';
  if (p.strap || p.warn || p.onboard || p.fixed) return 'care';
  return '';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/**
 * Aufschrift auf n Zeichen kürzen. UART-Pfeil („← NAME TX“): Passt es nicht, fällt zuerst der Pfeil weg,
 * der Name hat Vorrang; erst wenn es dann noch nicht passt, wird mit … gekürzt. Der Tooltip zeigt immer alles.
 */
export const cut = (s: string, n: number) => {
  if (s.length > n && /^[←→] /.test(s)) s = s.slice(2);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
/** grobe Textbreite (px) für die Platzberechnung */
const tw = (s: string, size: number) => s.length * size * 0.6;
/** Namen: fett, oft Großbuchstaben → breiter */
const nw = (s: string, size: number) => s.length * size * 0.72;

const P = 20; // Raster 2,54 mm
const C = {
  pcb: '#dfe8df',
  pcbLine: '#56745c',
  silk: '#1f2e24',
  pad: '#9a9a9a',
  gnd: '#3a3a3a',
  pwr: '#4f6d8a',
  ctl: '#8a8a8a',
  off: '#c4c4c4',
  care: '#e08a00',
  ok: '#2e7d32',
  warn: '#e65100',
  error: '#c62828',
  sel: '#1565c0',
  part: '#9aa79c',
  partFill: '#c9d3ca',
};

export function boardSvg(l: BoardLayout, pins: PinFacts[], o: SvgOptions = {}): string {
  // Doppelte Leiste: äußere Reihe beschriftet außen (Aufdruck), innere Reihe innen (Aufdruck + Name)
  const dbl = !!(l.leftIn && l.rightIn);
  const n = Math.max(l.left.length, l.right.length, l.leftIn?.length ?? 0, l.rightIn?.length ?? 0);
  const look = l.look;
  const usbTop = l.usb === 'top';
  // Platz vor/nach den Stiftreihen: Modul mit Antenne (ESP), RJ45 (W5500), USB
  // esp01: Modul ohne USB, Antenne am fernen Ende, Stiftleiste am anderen Ende
  const esp01 = look === 'esp01';
  const farEnd = look === 'esp' ? 5.6 * P : esp01 ? 4.4 * P : look === 'pico-eth' ? 4.2 * P : look === 'mini' ? 0.9 * P : 1.1 * P;
  const usbEnd = look === 'esp' ? 1.6 * P : esp01 ? 0.8 * P : 1.3 * P;
  const headTop = usbTop ? usbEnd : farEnd;
  const headBottom = usbTop ? farEnd : usbEnd;
  const byPin = new Map(pins.map((p) => [p.gpio, p]));
  const marks = o.marks ?? {};
  const fs = 11;

  // außen: GPIO-Name (bzw. Tag) und belegter Name
  const tagOf = (lp: LayoutPin) => {
    if (dbl && !o.thumb && lp.kind !== 'gap') return lp.gpio !== undefined && o.tags?.[lp.gpio] ? `${lp.silk} · ${o.tags[lp.gpio]}` : lp.silk;
    if (lp.kind !== 'gpio' || lp.gpio === undefined || o.thumb) return '';
    if (byPin.get(lp.gpio)?.label === lp.silk && !o.tags?.[lp.gpio]) return '';
    // Arduino-Pinname, wo es keine GPIO-Nummern gibt (AVR: D0, A4 …)
    const pl = byPin.get(lp.gpio)?.label;
    const t = o.tags?.[lp.gpio] ?? (o.compact ? '' : pl && !/GPIO/.test(pl) ? pl : `GPIO${lp.gpio}`);
    return t === lp.silk ? '' : t;
  };
  const nameOf = (lp: LayoutPin) => (lp.gpio !== undefined && marks[lp.gpio] && !o.thumb ? cut(marks[lp.gpio].name, o.compact ? 10 : 14) : '');
  const sideW = (side: LayoutPin[]) => {
    const tagW = Math.max(0, ...side.map((p) => tw(tagOf(p), fs)));
    const nameW = Math.max(0, ...side.map((p) => nw(nameOf(p), fs) + (nameOf(p) ? 14 : 0)));
    return { tagW, nameW, w: (tagW ? tagW + 8 : 0) + nameW + (tagW || nameW ? 8 : 0) };
  };
  const sl = sideW(l.left);
  const sr = sideW(l.right);
  const margin = o.thumb ? 4 : 10;
  const boardW = l.gap * P + 1.6 * P;
  const bx = margin + sl.w;
  const lx = bx + 0.8 * P;
  const rx = lx + l.gap * P;
  const by = margin + (usbTop ? 0.4 * P : 0);
  const y0 = by + headTop;
  const boardH = headTop + (n - 1) * P + headBottom;
  const W = bx + boardW + sr.w + margin;
  const H = by + boardH + margin + (usbTop ? 0 : 0.4 * P);

  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" class="sy-board${o.thumb ? ' thumb' : ''}" role="img" aria-label="${esc(l.title)}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">`,
  );
  // Platine
  out.push(`<rect x="${bx}" y="${by}" width="${boardW}" height="${boardH}" rx="${0.5 * P}" fill="${C.pcb}" stroke="${C.pcbLine}" stroke-width="1.5"/>`);
  // Bauteile (schematisch)
  const cx = bx + boardW / 2;
  const usbY = usbTop ? by - 0.4 * P : by + boardH - 0.9 * P;
  const usbW = look === 'mini' ? 1.6 * P : 1.4 * P;
  if (!esp01) out.push(`<rect x="${cx - usbW / 2}" y="${usbY}" width="${usbW}" height="${1.3 * P}" rx="${look === 'mini' ? 6 : 2}" fill="${C.partFill}" stroke="${C.part}"/>`);
  const farY = usbTop ? y0 + (n - 1) * P + 0.6 * P : by + 0.3 * P;
  if (esp01) {
    // Antenne (Leiterbahn-Mäander) am fernen Ende, darunter Chip und Flash
    const aw = boardW - 1.2 * P;
    const ay = usbTop ? by + boardH - 1.1 * P : by + 0.4 * P;
    let d = `M${bx + 0.6 * P} ${ay + 0.5 * P}`;
    for (let i = 0, x = bx + 0.6 * P; x < bx + 0.6 * P + aw - 8; i++, x += 8) d += ` L${x + 4} ${ay + (i % 2 ? 0.5 * P : 0.1 * P)} L${x + 8} ${ay + 0.5 * P}`;
    out.push(`<path d="${d}" fill="none" stroke="${C.part}" stroke-width="1.5"/>`);
    const cs = 1.6 * P;
    const cyy = usbTop ? ay - 2.2 * P : ay + 1.2 * P;
    out.push(`<rect x="${cx - cs - 0.2 * P}" y="${cyy}" width="${cs}" height="${cs}" rx="2" fill="${C.part}"/>`);
    out.push(`<rect x="${cx + 0.4 * P}" y="${cyy + 0.3 * P}" width="${1.1 * P}" height="${1 * P}" rx="1" fill="${C.part}"/>`);
  } else if (look === 'esp') {
    // Modul: Blechdeckel + Antennenbereich am Ende
    const mw = Math.min(l.gap * P - 0.6 * P, 7 * P);
    const mh = 4.6 * P;
    const my = usbTop ? farY : by + 0.4 * P;
    out.push(`<rect x="${cx - mw / 2}" y="${my}" width="${mw}" height="${mh}" rx="3" fill="${C.partFill}" stroke="${C.part}"/>`);
    const ay = usbTop ? my + mh - 1.2 * P : my + 0.3 * P;
    let d = `M${cx - mw / 2 + 8} ${ay + 0.5 * P}`;
    for (let i = 0, x = cx - mw / 2 + 8; x < cx + mw / 2 - 12; i++, x += 8) d += ` L${x + 4} ${ay + (i % 2 ? 0.5 * P : 0.1 * P)} L${x + 8} ${ay + 0.5 * P}`;
    out.push(`<path d="${d}" fill="none" stroke="${C.part}" stroke-width="1.5"/>`);
    const sy = usbTop ? my : ay + 0.8 * P;
    out.push(`<rect x="${cx - mw / 2 + 6}" y="${sy + 4}" width="${mw - 12}" height="${mh - 1.2 * P - 8}" rx="2" fill="none" stroke="${C.part}" stroke-dasharray="3 3"/>`);
  } else {
    // Chip in der Mitte (Pico, SuperMini)
    const cs = look === 'mini' ? 1.6 * P : 2.2 * P;
    const cy = y0 + ((n - 1) * P) / 2 - cs / 2 - (look === 'mini' ? 0 : 1.5 * P);
    out.push(`<rect x="${cx - cs / 2}" y="${cy}" width="${cs}" height="${cs}" rx="2" fill="${C.part}"/>`);
    if (look === 'pico-eth') {
      const jw = Math.min(l.gap * P - 0.4 * P, 5.4 * P);
      out.push(`<rect x="${cx - jw / 2}" y="${farY + 0.2 * P}" width="${jw}" height="${3.2 * P}" rx="2" fill="${C.partFill}" stroke="${C.part}"/>`);
      out.push(`<rect x="${cx - jw / 4}" y="${farY + 1.6 * P}" width="${jw / 2}" height="${1.4 * P}" fill="none" stroke="${C.part}"/>`);
    }
  }

  // Stifte
  const pinSvg = (lp: LayoutPin, x: number, y: number, left: boolean, inner = false) => {
    o.onPin?.({ pin: lp, x, y, left });
    const g = lp.gpio;
    const facts = g !== undefined ? byPin.get(g) : undefined;
    const st = lp.kind === 'gpio' ? pinState(facts) : '';
    const mk = g !== undefined ? marks[g] : undefined;
    const fill = mk ? C[mk.level] : lp.kind === 'gnd' ? C.gnd : lp.kind === 'pwr' ? C.pwr : lp.kind === 'ctl' ? C.ctl : st === 'off' ? C.off : '#fff';
    const ring = st === 'care' && !mk ? C.care : st === 'off' ? C.off : C.pad;
    const r = o.thumb ? 5 : 5.5;
    const parts: string[] = [];
    // Trefferfläche: ganze Zeile vom Rand bis zur Platinenmitte (Finger am Handy)
    if (o.interactive && g !== undefined) {
      const x0 = dbl ? (inner ? (left ? x - P / 2 : cx) : left ? (o.thumb ? x - P / 2 : margin) : x - P / 2) : left ? (o.thumb ? x - P / 2 : margin) : x - (l.gap * P) / 2;
      const x1 = dbl ? (inner ? (left ? cx : x + P / 2) : left ? x + P / 2 : o.thumb ? x + P / 2 : W - margin) : left ? x + (l.gap * P) / 2 : o.thumb ? x + P / 2 : W - margin;
      parts.push(`<rect x="${x0}" y="${y - P / 2}" width="${x1 - x0}" height="${P}" fill="transparent"/>`);
    }
    if (g !== undefined && o.sel === g) parts.push(`<circle cx="${x}" cy="${y}" r="${r + 4.5}" fill="none" stroke="${C.sel}" stroke-width="2.5"/>`);
    parts.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${ring}" stroke-width="${st === 'care' && !mk ? 2.5 : 2}"/>`);
    if (lp.kind === 'pwr' && !o.thumb) parts.push(`<path d="M${x - 3} ${y}H${x + 3}M${x} ${y - 3}V${y + 3}" stroke="#fff" stroke-width="1.6"/>`);
    if (st === 'off' && !o.thumb) parts.push(`<path d="M${x - 3} ${y - 3}L${x + 3} ${y + 3}M${x + 3} ${y - 3}L${x - 3} ${y + 3}" stroke="#777" stroke-width="1.2"/>`);
    if (!o.thumb && dbl && inner) {
      // innere Reihe: Aufdruck und belegter Name zur Platinenmitte hin
      const ix = left ? x + 0.55 * P : x - 0.55 * P;
      parts.push(`<text x="${ix}" y="${y + 3.5}" font-size="9.5" fill="${C.silk}" text-anchor="${left ? 'start' : 'end'}" font-family="ui-monospace, Consolas, monospace">${esc(lp.silk)}</text>`);
      const nm = g !== undefined && marks[g] ? cut(marks[g].name, 7) : '';
      if (nm && mk) {
        const w = nw(nm, 10) + 8;
        const nx = left ? ix + tw(lp.silk, 9.5) + 5 : ix - tw(lp.silk, 9.5) - 5 - w;
        parts.push(`<rect x="${nx}" y="${y - 7}" width="${w}" height="14" rx="3" fill="${C[mk.level]}"/>`);
        parts.push(`<text x="${nx + 4}" y="${y + 3.5}" font-size="10" fill="#fff" font-weight="600">${esc(nm)}</text>`);
      }
    } else if (!o.thumb) {
      // Aufdruck innen (doppelte Leiste: äußere Reihe nur außen beschriftet)
      const ix = left ? x + 0.55 * P : x - 0.55 * P;
      if (!dbl) parts.push(`<text x="${ix}" y="${y + 3.5}" font-size="9.5" fill="${C.silk}" text-anchor="${left ? 'start' : 'end'}" font-family="ui-monospace, Consolas, monospace">${esc(lp.silk)}</text>`);
      // außen: GPIO/Tag, dann belegter Name
      const tag = tagOf(lp);
      const sd = left ? sl : sr;
      const ox = left ? bx - 8 : bx + boardW + 8;
      if (tag) parts.push(`<text x="${ox}" y="${y + 4}" font-size="${fs}" fill="currentColor" opacity=".75" text-anchor="${left ? 'end' : 'start'}">${esc(tag)}</text>`);
      const nm = nameOf(lp);
      if (nm && mk) {
        const nx = left ? ox - (sd.tagW ? sd.tagW + 8 : 0) : ox + (sd.tagW ? sd.tagW + 8 : 0);
        const w = nw(nm, fs) + 10;
        const rx0 = left ? nx - w : nx;
        parts.push(`<rect x="${rx0}" y="${y - 8}" width="${w}" height="16" rx="4" fill="${C[mk.level]}"/>`);
        parts.push(`<text x="${rx0 + 5}" y="${y + 4}" font-size="${fs}" fill="#fff" font-weight="600">${esc(nm)}</text>`);
      }
    }
    const title = g !== undefined ? o.titles?.[g] : undefined;
    const attrs = g !== undefined ? ` data-gpio="${g}"${o.interactive ? ' tabindex="0" role="button"' : ''}` : '';
    const cls = `pin ${lp.kind}${st ? ` ${st}` : ''}${mk ? ' used' : ''}`;
    return `<g class="${cls}"${attrs}>${title ? `<title>${esc(title)}</title>` : lp.kind !== 'gpio' ? `<title>${esc(lp.silk)}</title>` : ''}${parts.join('')}</g>`;
  };
  // gap = Lücke zwischen zwei Stiftleisten: kein Stift
  l.left.forEach((lp, i) => lp.kind !== 'gap' && out.push(pinSvg(lp, lx, y0 + i * P, true)));
  l.right.forEach((lp, i) => lp.kind !== 'gap' && out.push(pinSvg(lp, rx, y0 + i * P, false)));
  l.leftIn?.forEach((lp, i) => lp.kind !== 'gap' && out.push(pinSvg(lp, lx + P, y0 + i * P, true, true)));
  l.rightIn?.forEach((lp, i) => lp.kind !== 'gap' && out.push(pinSvg(lp, rx - P, y0 + i * P, false, true)));
  out.push('</svg>');
  return out.join('');
}

/** Kurzfassung der Funktionen eines Pins (Pinout-Seite, Tooltip). */
export function pinFunctions(p: PinFacts): string {
  const f: string[] = [];
  if (p.adc) f.push(p.adc);
  if (p.bus) f.push(p.bus);
  // gesperrte Pins (Flash, intern belegt): keine Funktionen anbieten, die es dort nicht gibt
  if (p.error) return f.join(' · ');
  if (p.caps.includes('pwm')) f.push('PWM');
  if (!p.caps.includes('out') && p.caps.includes('in')) f.push('in');
  return f.join(' · ');
}
