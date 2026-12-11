// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Schaltplan-Werkzeug: aus einer Runden-Datei (Board, Bauteile, Drähte) ein eigenständiges, druckbares
 * HTML – Board-Bild aus pinsvg.ts (eigene Zeichnung), eigene Bauteil-Bilder, rechtwinklige farbige
 * Drähte, Prüfung (Pin da, Doppelbelegung, I2C-Adresse, 5-V-Signal, Versorgung) und Abhakliste.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardPins } from '../../server/src/io.js';
import { boardSvg, type LayoutPin, type PinMark, type PinFacts } from '../../web/src/lib/pinsvg.js';
import { esp32Range } from '../../web/src/lib/analogcalc.js';

// ---------- Eingabe ----------
export interface CatPin {
  n: string;
  role: 'vcc' | 'gnd' | 'sda' | 'scl' | 'out' | 'in' | 'addr' | 'load' | 'nc';
  req?: boolean;
  /** vcc = Pegel folgt der Versorgung des Bauteils; 3v3 = Ausgang immer 3,3 V, auch bei 5 V Versorgung (DFPlayer TX) */
  level?: 'vcc' | '3v3';
  /** Braucht einen Widerstand dieses Werts (Ohm) in Reihe zum GPIO – z. B. 1 kΩ vor RX des DFPlayer */
  series?: number;
  /** Höchster Ausgang als Anteil der Versorgung (ACS712: 4,5 V bei 5 V = 0,9) – für die Bereichs-Prüfung am Analog-Pin */
  span?: number;
  /** Braucht einen externen Pull-up (Widerstand-Bauteil) nach der Versorgung – z. B. DATA des nackten DHT22 */
  pullup?: boolean;
  /** Kleinste erlaubte Last am Ausgang in Ohm (ACS712: RLOAD ≥ 4,7 kΩ) – gegen Teiler, Widerstände und A0-Teiler des Boards */
  minLoadOhm?: number;
  /** Pegelwandler: Pin auf der anderen Seite desselben Kanals (LV1 ↔ HV1) – die Prüfung folgt dem Signal hindurch */
  shift?: string;
  /** Pegelwandler: Pin der Hochvolt-Seite (Kanal oder Versorgung HV) */
  hv?: boolean;
  /** Gehört mit diesem Pin desselben Bauteils an denselben GPIO (MAX485: RE mit DE) – zählt dort nicht doppelt,
   *  getrennt verdrahtet ist eine Achtung */
  with?: string;
  hint?: string;
}
export interface CatPart {
  title: string;
  look: 'breakout' | 'hcsr04' | 'dht' | 'acs712' | 'divider' | 'resistor' | 'led' | 'button';
  pcb?: string;
  chip?: string;
  vcc?: { min: number; max: number };
  i2c?: { addrs: string[]; addrPin?: string; map?: Record<string, string>; open?: string[]; openHint?: string; openWarn?: boolean };
  pins: CatPin[];
  notes?: string[];
}
export interface RoundPart {
  id: string;
  type: string;
  label?: string;
  addr?: string;
  r1?: string;
  r2?: string;
  /** Wert des Widerstand-Bauteils (look resistor), z. B. "10k" */
  r?: string;
  side?:'left' | 'right';
}
export interface Round {
  id: string;
  title: string;
  /** Chip-Familie wie in der Pin-Tabelle (esp32c3, esp8266 …) */
  board: string;
  /** Board-ID (nologo_esp32c3_super_mini, nodemcuv2 …) */
  variant: string;
  parts: RoundPart[];
  /** „teil.PIN-ziel“: ziel = GPIO-Nummer, Aufdruck am Board (GND, 3V3, 5V, D5 …) oder teil.PIN */
  wires: string[];
  /** Zeilen für die Sketchyard-Pin-Tabelle (auch Negativtests ohne Draht) */
  table?: { name: string; type: string; pins: string; address?: string; expect?: string }[];
  notes?: string[];
}
export interface Issue {
  level: 'error' | 'warn' | 'info';
  text: string;
  wires?: number[];
  gpio?: number;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export function loadCatalog(file = path.join(HERE, 'parts.json')): Record<string, CatPart> {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, CatPart | string>;
  const cat = Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith('_'))) as Record<string, CatPart>;
  const bad = checkCatalog(cat);
  if (bad.length) throw new Error(`${path.basename(file)}:\n  ${bad.join('\n  ')}`);
  return cat;
}

/** Pin-Regeln im Katalog prüfen (Tippfehler fallen sonst still durch): level, series, with. Leere Liste = in Ordnung. */
export function checkCatalog(cat: Record<string, CatPart>): string[] {
  const out: string[] = [];
  for (const [k, c] of Object.entries(cat)) {
    const names = new Set<string>();
    for (const pin of c.pins) {
      const at = `${k}.${pin.n}`;
      if (names.has(pin.n)) out.push(`${at}: Pin doppelt`);
      names.add(pin.n);
      if (pin.level !== undefined) {
        if (pin.level !== 'vcc' && pin.level !== '3v3') out.push(`${at}: level „${pin.level}“ – erlaubt: vcc, 3v3`);
        else if (!['out', 'sda', 'scl'].includes(pin.role)) out.push(`${at}: level nur an Ausgängen (out, sda, scl), hier ${pin.role}`);
      }
      if (pin.series !== undefined) {
        if (typeof pin.series !== 'number' || !(pin.series >= 10 && pin.series <= 1e6)) out.push(`${at}: series ${JSON.stringify(pin.series)} – Ohm als Zahl, 10 … 1000000`);
        else if (pin.role !== 'in') out.push(`${at}: series nur an Eingängen (in), hier ${pin.role}`);
      }
      if (pin.with !== undefined) {
        const w = c.pins.find((q) => q.n === pin.with);
        if (!w) out.push(`${at}: with „${pin.with}“ – Pin gibt es an ${k} nicht`);
        else if (w === pin) out.push(`${at}: with zeigt auf sich selbst`);
        else if (w.role !== pin.role) out.push(`${at}: with „${pin.with}“ hat Rolle ${w.role}, ${pin.n} hat ${pin.role}`);
      }
    }
  }
  return out;
}

// ---------- Board ----------
interface BPos {
  idx: number;
  silk: string;
  kind: LayoutPin['kind'];
  gpio?: number;
  x: number;
  y: number;
  left: boolean;
  /** Versorgungs-Pin, der nur Eingang ist (z. B. VIN der NodeMCU hinter einer Diode) – Grund für Menschen */
  inOnly?: string;
}
/**
 * Versorgung je Board, wo der Aufdruck allein nicht reicht (nur hier im Schaltplan-Werkzeug, die Pin-Tabelle der App bleibt).
 * NodeMCU v3 (LoLin): 5 V aus USB liegen an VU; VIN geht über eine Diode und liefert als Ausgang nur ≈ 2 V.
 */
const POWER: Record<string, { out?: Record<string, string>; inOnly?: Record<string, string> }> = {
  nodemcuv2: {
    out: { 'RSV/VU': 'VU' },
    inOnly: { VIN: 'VIN ist nur Eingang (Diode, als Ausgang ≈ 2 V) – 5 V aus USB an VU; bei Boards ohne VU: 5 V extern' },
  },
};
const norm =(s: string) => s.toUpperCase().replace(/\s/g, '');
/** Spannung eines Versorgungs-Pins nach Aufdruck (USB-Versorgung) */
function supplyV(silk: string): number | undefined {
  const s = norm(silk);
  if (/^(3V3|3\.3V?|3V)$/.test(s)) return 3.3;
  if (/^(5V|VIN|VU|VBUS|VSYS)$/.test(s)) return 5;
  return undefined;
}
const hex = (n: number) => `0x${n.toString(16)}`;
const parseHex = (s: string) => parseInt(s, 16);
/** "1k", "2k2", "4.7k", "470" → Ohm; "1k+1k" = in Reihe (Summe) */
export function ohm(s: string | undefined, def: number): number {
  if (!s) return def;
  if (s.includes('+')) {
    const parts = s.split('+').map((q) => ohm(q, NaN));
    return parts.some((v) => Number.isNaN(v)) ? def : parts.reduce((a, v) => a + v, 0);
  }
  const m = /^(\d+)(?:[.,](\d+))?\s*([kKmM]?)(\d*)$/.exec(s.trim());
  if (!m) return def;
  const mul = m[3] === '' ? 1 : /k/i.test(m[3]) ? 1e3 : 1e6;
  const frac = m[2] ?? m[4] ?? '';
  return Number(`${m[1]}.${frac || 0}`) * mul;
}
const fmtV = (v: number) => `${v.toFixed(2).replace('.', ',')} V`;
const fmtOhm = (o: number) => (o >= 1000 ? `${(o / 1000).toFixed(o >= 1e5 ? 0 : 1).replace('.', ',')} kΩ` : `${Math.round(o)} Ω`);
/** Teiler auf dem Board vor A0 (NodeMCU/D1 mini: 220 kΩ + 100 kΩ nach GND) */
const A0_BOARD_OHM = 320e3;
const par = (a: number, b: number) => (a * b) / (a + b);

// ---------- Prüfen + Auflösen ----------
type End = { kind: 'board'; pos: BPos } | { kind: 'part'; part: RoundPart; cat: CatPart; pin: CatPin };
export interface Resolved {
  round: Round;
  family: string;
  logicV: number;
  /** ESP8266-A0: Vollausschlag am Pin (NodeMCU/D1 mini 3,2 V, nacktes Modul 1,0 V); unbekannt = undefined */
  a0Max?: number;
  layoutTitle: string;
  boardSvgFor: (marks: Record<number, PinMark>) => { svg: string; w: number; h: number };
  pos: BPos[];
  facts: Map<number, PinFacts>;
  wires: { n: number; spec: string; a: End; b: End }[];
  sides: Map<string, 'left' | 'right'>;
  cat: Record<string, CatPart>;
  issues: Issue[];
  /** belegte Bauteil-Pins: "id.PIN" */
  used: Set<string>;
  /** Board-Pin für Menschen: „GPIO8“, „D5 (GPIO14)“, „3V3“ */
  pinName: (p: BPos) => string;
}

export function resolve(round: Round, cat: Record<string, CatPart>): Resolved {
  const issues: Issue[] = [];
  const bp = boardPins(round.board, round.variant);
  if (!bp) throw new Error(`${round.id}: Board ${round.board}/${round.variant} unbekannt`);
  const layout = bp.layouts[0];
  if (!layout) throw new Error(`${round.id}: Board ${round.variant} hat kein Bild`);
  const pos: BPos[] = [];
  const draw = (marks: Record<number, PinMark>, collect: boolean) => {
    const svg = boardSvg(layout, bp.pins, {
      compact: true,
      marks,
      titles: Object.fromEntries(bp.pins.map((p) => [p.gpio, p.label])),
      onPin: collect
        ? ({ pin, x, y, left }) => {
            const pw = POWER[round.variant];
            const out = pw?.out?.[pin.silk];
            const inOnly = pw?.inOnly?.[pin.silk];
            pos.push({ idx: pos.length, silk: out ?? pin.silk, kind: out ? 'pwr' : pin.kind, gpio: pin.gpio, x, y, left, ...(inOnly ? { inOnly } : {}) });
          }
        : undefined,
    });
    const vb = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)!;
    return { svg, w: Number(vb[1]), h: Number(vb[2]) };
  };
  draw({}, true);
  const facts = new Map(bp.pins.map((p) => [p.gpio, p]));
  const family = bp.family;
  const logicV = /avr/.test(family) ? 5 : 3.3;

  // Bauteile
  const parts = new Map<string, RoundPart>();
  for (const p of round.parts) {
    if (parts.has(p.id)) issues.push({ level: 'error', text: `Bauteil „${p.id}“ doppelt` });
    if (!cat[p.type]) issues.push({ level: 'error', text: `${p.id}: Bauteil-Art „${p.type}“ nicht im Katalog (tools/wiring/parts.json)` });
    else parts.set(p.id, p);
  }
  const label = (p: RoundPart) => p.label ?? p.id;

  // Drähte zerlegen (Board-Ziele erst nach der Seitenwahl)
  type Raw = { n: number; spec: string; ends: ({ part: RoundPart; pin: CatPin } | { token: string })[] };
  const raws: Raw[] = [];
  round.wires.forEach((spec, i) => {
    const n = i + 1;
    // Trennstrich: Pin-Namen dürfen selbst „-“ enthalten (DHT „-“, ACS712 „IP-“) → die Stelle, an der beide Seiten gelten
    const valid = (s: string) => {
      const dot = s.indexOf('.');
      if (dot > 0 && parts.has(s.slice(0, dot))) return cat[parts.get(s.slice(0, dot))!.type].pins.some((x) => norm(x.n) === norm(s.slice(dot + 1)));
      return /^[A-Za-z0-9.+]+$/.test(s) && !s.includes('.');
    };
    const cuts = [...spec.matchAll(/-/g)].map((m) => m.index!).filter((k) => valid(spec.slice(0, k).trim()) && valid(spec.slice(k + 1).trim()));
    const at = cuts.length === 1 ? cuts[0] : spec.indexOf('-');
    const bits = at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [];
    if (cuts.length > 1 || bits.length !== 2 || !bits[0].trim() || !bits[1].trim()) {
      issues.push({ level: 'error', text: `Draht ${n} „${spec}“: Form „teil.PIN-ziel“` });
      return;
    }
    const ends: Raw['ends'] = [];
    for (const b of bits.map((s) => s.trim())) {
      const dot = b.indexOf('.');
      const pid = dot > 0 ? b.slice(0, dot) : '';
      if (dot > 0 && parts.has(pid)) {
        const part = parts.get(pid)!;
        const pn = b.slice(dot + 1);
        const pin = cat[part.type].pins.find((x) => norm(x.n) === norm(pn));
        if (!pin) {
          issues.push({ level: 'error', text: `Draht ${n}: ${label(part)} hat keinen Pin „${pn}“ (${cat[part.type].pins.map((x) => x.n).join(', ')})`, wires: [n] });
          return;
        }
        ends.push({ part, pin });
      } else if (dot > 0 && !/^\d+(\.\d+)?V?$/i.test(b)) {
        issues.push({ level: 'error', text: `Draht ${n}: Bauteil „${pid}“ gibt es in dieser Runde nicht`, wires: [n] });
        return;
      } else ends.push({ token: b });
    }
    raws.push({ n, spec, ends });
  });

  // Seite je Bauteil: dorthin, wo seine Board-Pins liegen (Strom zählt, wenn es ihn nur auf einer Seite gibt)
  const tokenPos = (t: string): BPos[] => {
    if (/^\d+$/.test(t)) return pos.filter((p) => p.kind === 'gpio' && p.gpio === Number(t));
    const want = supplyV(t);
    return pos.filter((p) => p.kind !== 'gap' && (norm(p.silk) === norm(t) || (want !== undefined && p.kind === 'pwr' && supplyV(p.silk) === want && norm(t) === norm(p.silk))));
  };
  const score = new Map<string, number>();
  const link = new Map<string, Set<string>>();
  for (const r of raws) {
    const [a, b] = r.ends;
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      if (!('part' in x)) continue;
      if ('part' in y) {
        if (!link.has(x.part.id)) link.set(x.part.id, new Set());
        link.get(x.part.id)!.add(y.part.id);
        continue;
      }
      const c = tokenPos(y.token);
      const l = c.filter((p) => p.left).length;
      const rr = c.length - l;
      if (l && rr) continue;
      const w = x.pin.role === 'vcc' || x.pin.role === 'gnd' ? 1 : 3;
      score.set(x.part.id, (score.get(x.part.id) ?? 0) + (l ? -w : rr ? w : 0));
    }
  }
  const sides = new Map<string, 'left' | 'right'>();
  for (const p of parts.values()) if (p.side) sides.set(p.id, p.side);
  for (const p of parts.values()) {
    if (sides.has(p.id)) continue;
    let s = score.get(p.id) ?? 0;
    if (!s) for (const o of link.get(p.id) ?? []) s += score.get(o) ?? 0;
    if (s) sides.set(p.id, s < 0 ? 'left' : 'right');
  }
  for (const p of parts.values()) {
    if (sides.has(p.id)) continue;
    const l = [...sides.values()].filter((s) => s === 'left').length;
    sides.set(p.id, l <= sides.size - l ? 'left' : 'right');
  }

  // Board-Ziele auflösen: Pin auf der Seite des Bauteils bevorzugen
  const wires: Resolved['wires'] = [];
  for (const r of raws) {
    const out: End[] = [];
    let ok = true;
    for (const e of r.ends) {
      if ('part' in e) {
        out.push({ kind: 'part', part: e.part, cat: cat[e.part.type], pin: e.pin });
        continue;
      }
      const c = tokenPos(e.token);
      if (!c.length) {
        ok = false;
        if (/^\d+$/.test(e.token)) {
          const f = facts.get(Number(e.token));
          issues.push({ level: 'error', text: f ? `Draht ${r.n}: ${f.label} ist auf diesem Board nicht herausgeführt` : `Draht ${r.n}: GPIO${e.token} gibt es auf diesem Board nicht`, wires: [r.n] });
        } else issues.push({ level: 'error', text: `Draht ${r.n}: Pin „${e.token}“ gibt es auf ${layout.title} nicht`, wires: [r.n] });
        continue;
      }
      const other = r.ends.find((x) => x !== e);
      const side = other && 'part' in other ? sides.get(other.part.id) : undefined;
      out.push({ kind: 'board', pos: c.find((p) => (side === 'left') === p.left) ?? c[0] });
    }
    if (ok && out.length === 2) wires.push({ n: r.n, spec: r.spec, a: out[0], b: out[1] });
  }

  const used = new Set<string>();
  for (const w of wires) for (const e of [w.a, w.b]) if (e.kind === 'part') used.add(`${e.part.id}.${e.pin.n}`);
  const pinName = (p: BPos) => (p.kind === 'gpio' && p.gpio !== undefined ? (facts.get(p.gpio)?.label ?? `GPIO${p.gpio}`) : p.silk);
  const res: Resolved = { round, family, logicV, a0Max: bp.a0Max, layoutTitle: layout.title, boardSvgFor: (m) => draw(m, false), pos, facts, wires, sides, cat, issues, used, pinName };
  check(res, parts, label);
  return res;
}

// ---------- Netze + Regeln ----------
function check(r: Resolved, parts: Map<string, RoundPart>, label: (p: RoundPart) => string) {
  const { issues, wires, facts, logicV } = r;
  const key = (e: End) => (e.kind === 'board' ? `B${e.pos.idx}` : `P${e.part.id}.${e.pin.n}`);
  const up = new Map<string, string>();
  const find = (k: string): string => {
    const p = up.get(k) ?? k;
    if (p === k) return k;
    const root = find(p);
    up.set(k, root);
    return root;
  };
  const ends = new Map<string, End>();
  for (const w of wires) {
    ends.set(key(w.a), w.a);
    ends.set(key(w.b), w.b);
    up.set(find(key(w.a)), find(key(w.b)));
  }
  interface Net {
    ends: End[];
    wires: number[];
  }
  const nets = new Map<string, Net>();
  for (const [k, e] of ends) {
    const root = find(k);
    if (!nets.has(root)) nets.set(root, { ends: [], wires: [] });
    nets.get(root)!.ends.push(e);
  }
  for (const w of wires) nets.get(find(key(w.a)))!.wires.push(w.n);
  const netOf = (part: RoundPart, pin: string): Net | undefined => {
    const k = `P${part.id}.${pin}`;
    return ends.has(k) ? nets.get(find(k)) : undefined;
  };
  const boards = (n: Net) => n.ends.filter((e): e is Extract<End, { kind: 'board' }> => e.kind === 'board').map((e) => e.pos);
  const partEnds = (n: Net) => n.ends.filter((e): e is Extract<End, { kind: 'part' }> => e.kind === 'part');
  const netV = (n: Net | undefined) => {
    if (!n) return undefined;
    // ein reiner Eingang (VIN hinter Diode) versorgt nichts
    const v = boards(n)
      .filter((p) => !p.inOnly)
      .map((p) => supplyV(p.silk))
      .filter((x): x is number => x !== undefined);
    return v.length ? Math.max(...v) : undefined;
  };
  const hasGnd = (n: Net | undefined) => !!n && boards(n).some((p) => p.kind === 'gnd');
  const { pinName } = r;
  /** GPIO eines Signal-Netzes – direkt oder durch einen Pegelwandler-Kanal (LV1 ↔ HV1) */
  const gpioOf = (n: Net | undefined): BPos | undefined => {
    if (!n) return undefined;
    const g = boards(n).find((x) => x.kind === 'gpio');
    if (g) return g;
    for (const e of partEnds(n)) {
      if (!e.pin.shift) continue;
      const o = netOf(e.part, e.pin.shift);
      const og = o && boards(o).find((x) => x.kind === 'gpio');
      if (og) return og;
    }
    return undefined;
  };

  // Netz-Regeln: Kurzschluss, zwei GPIOs, GPIO an Strom, Doppelbelegung
  for (const n of nets.values()) {
    const b = boards(n);
    const volts = new Set(b.map((p) => supplyV(p.silk)).filter((x) => x !== undefined));
    const gnd = b.some((p) => p.kind === 'gnd');
    const gpios = b.filter((p) => p.kind === 'gpio');
    if (gnd && volts.size) issues.push({ level: 'error', text: `Kurzschluss: ${[...new Set(b.map(pinName))].join(' + ')} in einem Netz`, wires: n.wires });
    if (volts.size > 1) issues.push({ level: 'error', text: `3,3 V und 5 V verbunden (${[...new Set(b.map(pinName))].join(' + ')})`, wires: n.wires });
    if (new Set(gpios.map((p) => p.gpio)).size > 1) issues.push({ level: 'error', text: `Zwei GPIOs direkt verbunden: ${gpios.map(pinName).join(' + ')}`, wires: n.wires });
    const io = b.find((p) => p.inOnly);
    if (io && partEnds(n).length) issues.push({ level: 'error', text: `${partEnds(n).map((e) => `${label(e.part)}.${e.pin.n}`).join(', ')} an ${io.silk}: ${io.inOnly}`, wires: n.wires });
    if (gpios.length && (gnd || volts.size))issues.push({ level: 'error', text: `${pinName(gpios[0])} direkt an ${gnd ? 'GND' : 'Versorgung'}`, wires: n.wires, gpio: gpios[0].gpio });
    if (gpios.length) {
      // ein Widerstand (Pull-up) am GPIO belegt ihn nicht
      // Pins mit „with“ (MAX485 RE + DE) zählen zusammen einmal
      const ends = partEnds(n);
      const sig = ends.filter(
        (e) =>
          e.pin.role !== 'vcc' &&
          e.pin.role !== 'gnd' &&
          e.cat.look !== 'resistor' &&
          !(e.pin.with && ends.some((o) => o.part === e.part && o.pin.n === e.pin.with)),
      );
      const roles = new Set(sig.map((e) => (e.pin.role === 'addr' ? null : e.pin.role)).filter(Boolean));
      const bus = roles.size === 1 && (roles.has('sda') || roles.has('scl'));
      if (sig.length > 1 && !bus) issues.push({ level: 'error', text: `${pinName(gpios[0])} doppelt belegt: ${sig.map((e) => `${label(e.part)}.${e.pin.n}`).join(', ')}`, wires: n.wires, gpio: gpios[0].gpio });
      for (const e of sig) if (e.pin.role === 'load') issues.push({ level: 'error', text: `${label(e.part)}.${e.pin.n} ist Lastkreis – nie ans Board`, wires: n.wires });
    }
    // „frei lassen“-Pins (z. B. Reglerausgang 3.3 am GY-68): jeder Draht daran ist falsch
    for (const e of partEnds(n)) if (e.pin.role === 'nc') issues.push({ level: 'error', text: `${label(e.part)}.${e.pin.n} frei lassen${e.pin.hint ? ` (${e.pin.hint})` : ''}`, wires: n.wires });
  }

  // Board-Pins: nutzbar? Strapping, Hinweise
  const seen = new Set<number>();
  for (const w of wires)
    for (const e of [w.a, w.b]) {
      if (e.kind !== 'board' || e.pos.kind !== 'gpio' || e.pos.gpio === undefined || seen.has(e.pos.gpio)) continue;
      seen.add(e.pos.gpio);
      const f = facts.get(e.pos.gpio);
      const g = e.pos.gpio;
      const ws = wires.filter((x) => [x.a, x.b].some((y) => y.kind === 'board' && y.pos.gpio === g)).map((x) => x.n);
      if (f?.error) issues.push({ level: 'error', text: `${pinName(e.pos)}: ${f.error}`, wires: ws, gpio: g });
      if (f?.strap) {
        // I2C an einem Strapping-Pin: die Pull-ups der Module halten ihn HIGH – das ist der gewünschte Zustand
        const roles = wires.filter((x) => ws.includes(x.n)).flatMap((x) => [x.a, x.b]).flatMap((y) => (y.kind === 'part' ? [y.pin.role] : []));
        const bus = roles.length > 0 && roles.every((x) => x === 'sda' || x === 'scl');
        if (bus) issues.push({ level: 'info', text: `${pinName(e.pos)}: Strapping-Pin – ok: I2C-Pull-ups halten ihn HIGH; flasht er nicht, I2C-Drähte abziehen`, wires: ws, gpio: g });
        else issues.push({ level: 'warn', text: `${pinName(e.pos)}: ${f.strap}`, wires: ws, gpio: g });
      }
      if (f?.warn) issues.push({ level: 'warn', text: `${pinName(e.pos)}: ${f.warn}`, wires: ws, gpio: g });
      if (f?.onboard) issues.push({ level: 'info', text: `${pinName(e.pos)}: ${f.onboard}`, wires: ws, gpio: g });
    }

  // Bauteile: Pflicht-Pins, Versorgung, Pegel, I2C
  const i2c: { part: RoundPart; bus: string; set: number[]; sure: boolean }[] = [];
  for (const p of parts.values()) {
    const c = r.cat[p.type];
    const L = label(p);
    for (const pin of c.pins)
      if (pin.req && !netOf(p, pin.n)) issues.push({ level: 'error', text: `${L}.${pin.n} nicht angeschlossen` });
    for (const pin of c.pins) {
      if (!pin.with) continue;
      const a = netOf(p, pin.n);
      const b = netOf(p, pin.with);
      if (a && b && a !== b) issues.push({ level: 'warn', text: `${L}.${pin.n} und ${L}.${pin.with} gehören zusammen an denselben GPIO`, wires: [...a.wires, ...b.wires] });
    }
    const vccPin = c.pins.find((x) => x.role === 'vcc');
    const gndPin = c.pins.find((x) => x.role === 'gnd');
    const vNet = vccPin ? netOf(p, vccPin.n) : undefined;
    const v = netV(vNet);
    if (vNet && hasGnd(vNet)) issues.push({ level: 'error', text: `${L}.${vccPin!.n} an GND`, wires: vNet.wires });
    if (gndPin && netOf(p, gndPin.n) && netV(netOf(p, gndPin.n))) issues.push({ level: 'error', text: `${L}.${gndPin.n} an Versorgung`, wires: netOf(p, gndPin.n)!.wires });
    if (gndPin && netOf(p, gndPin.n) && !hasGnd(netOf(p, gndPin.n)!) && p.type !== 'divider') issues.push({ level: 'error', text: `${L}.${gndPin.n} nicht mit GND des Boards verbunden`, wires: netOf(p, gndPin.n)!.wires });
    if (c.vcc && v !== undefined) {
      if (v > c.vcc.max) issues.push({ level: 'error', text: `${L}: ${fmtV(v)} an ${vccPin!.n} – verträgt höchstens ${fmtV(c.vcc.max)} (an 3V3 anschließen)`, wires: vNet!.wires });
      else if (v < c.vcc.min) issues.push({ level: 'warn', text: `${L}: braucht mindestens ${fmtV(c.vcc.min)} an ${vccPin!.n}, hier ${fmtV(v)}`, wires: vNet!.wires });
    }
    // Pegel: Signal mit der Versorgung des Bauteils (5 V) an einem 3,3-V-Board
    for (const pin of c.pins) {
      if (pin.level !== 'vcc' || v === undefined || v <= logicV + 0.3) continue;
      const n = netOf(p, pin.n);
      if (!n) continue;
      const g = boards(n).find((x) => x.kind === 'gpio');
      if (g) {
        const bus = pin.role === 'sda' || pin.role === 'scl';
        issues.push({ level: 'warn', text: `${L}.${pin.n} gibt ${fmtV(v)} direkt an ${pinName(g)} (${fmtV(logicV)}-Board) – ${bus ? 'Pegelwandler nötig (BSS138, LV an 3V3, HV an die Versorgung des Bauteils)' : 'Spannungsteiler nötig (z. B. 1 kΩ in Reihe, 2 kΩ nach GND – ohne 2 kΩ: 2 × 1 kΩ in Reihe, r2 "1k+1k")'}`, wires: n.wires, gpio: g.gpio });
        continue;
      }
      const sh = partEnds(n).find((e) => e.pin.shift && e.pin.hv);
      const sg = sh && gpioOf(n);
      if (sh && sg) issues.push({ level: 'info', text: `${L}.${pin.n} ${fmtV(v)} über ${label(sh.part)} ${sh.pin.n}→${sh.pin.shift} an ${pinName(sg)}`, wires: n.wires });
      for (const d of partEnds(n).filter((e) => e.cat.look === 'divider' && norm(e.pin.n) === 'IN')) {
        const r1 = ohm(d.part.r1, 1000);
        const r2 = ohm(d.part.r2, 2000);
        const vo = (v * r2) / (r1 + r2);
        const on = netOf(d.part, 'OUT');
        const og = on && boards(on).find((x) => x.kind === 'gpio');
        if (!og) continue;
        if (vo > logicV + 0.3) issues.push({ level: 'warn', text: `${label(d.part)}: ${fmtV(v)} → ${fmtV(vo)} an ${pinName(og)} – noch zu hoch, R2 kleiner wählen`, wires: on!.wires, gpio: og.gpio });
        // über der Versorgung, aber unter dem Grenzwert (VDD + 0,3 V): geht, ist aber kein Zustand für Dauerbetrieb
        else if (vo > logicV + 0.05) issues.push({ level: 'warn', text: `${label(d.part)}: ${fmtV(v)} → ${fmtV(vo)} an ${pinName(og)} – über ${fmtV(logicV)}, nur im Grenzbereich, R2 kleiner wählen (z. B. 2 × 1 kΩ in Reihe statt 2,2 kΩ)`, wires: on!.wires, gpio: og.gpio });
        else issues.push({ level: 'info', text: `${label(d.part)}: ${L}.${pin.n} ${fmtV(v)} → ${fmtV(vo)} an ${pinName(og)}`, wires: on!.wires });
        // Bereich am ESP8266-A0: höchster Ausgang des Bauteils hinter dem Teiler (Board-Teiler 220k + 100k parallel zu R2) gegen den Vollausschlag
        const a0 = r.family === 'esp8266' && og.gpio === 17 ? r.a0Max : undefined;
        if (a0 !== undefined && vo <= logicV + 0.3) {
          const r2e = a0 >= 3 ? (r2 * 320e3) / (r2 + 320e3) : r2;
          const vm = (v * (pin.span ?? 1) * r2e) / (r1 + r2e);
          if (a0 < 3 && vm > a0 + 0.005) issues.push({ level: 'error', text: `${label(d.part)}: bis ${fmtV(vm)} an A0 – dieses Board hat keinen Teiler, A0 verträgt nur ${fmtV(a0)}`, wires: on!.wires, gpio: og.gpio });
          else if (vm > a0 + 0.005) issues.push({ level: 'warn', text: `${label(d.part)}: bis ${fmtV(vm)} an A0 – über dem Vollausschlag (${fmtV(a0)}): das obere Ende des Messbereichs fehlt, R2 kleiner wählen`, wires: on!.wires, gpio: og.gpio });
          else issues.push({ level: 'info', text: `${label(d.part)}: ${L}.${pin.n} höchstens ${fmtV(vm)} an A0 (Vollausschlag ${fmtV(a0)})`, wires: on!.wires });
        }
        // Analog-Ausgang (span) an einem ESP32: gegen den Messbereich der Familie (wie die Vorlage, z. B. C3 2,5 V)
        if (r.family.startsWith('esp32') && pin.span !== undefined && vo <= logicV + 0.3) {
          const use = esp32Range(r.family);
          const vm = (v * pin.span * r2) / (r1 + r2);
          if (vm > use + 0.005) issues.push({ level: 'warn', text: `${label(d.part)}: bis ${fmtV(vm)} an ${pinName(og)} – über dem Messbereich des ADC (${fmtV(use)}): das obere Ende fehlt, R2 kleiner wählen (z. B. 1 kΩ / 1 kΩ)`, wires: on!.wires, gpio: og.gpio });
          else issues.push({ level: 'info', text: `${label(d.part)}: ${L}.${pin.n} höchstens ${fmtV(vm)} an ${pinName(og)} (Messbereich ${fmtV(use)})`, wires: on!.wires });
        }
      }
    }
    // Ausgang mit festem 3,3-V-Pegel (DFPlayer TX) an einem 5-V-versorgten Bauteil: direkt am GPIO in Ordnung
    for (const pin of c.pins) {
      if (pin.level !== '3v3' || v === undefined || v <= logicV + 0.3) continue;
      const n = netOf(p, pin.n);
      const g = n && boards(n).find((x) => x.kind === 'gpio');
      if (g) issues.push({ level: 'info', text: `${L}.${pin.n} gibt 3,30 V (auch bei ${fmtV(v)} Versorgung) – direkt an ${pinName(g)} ohne Teiler`, wires: n!.wires });
    }
    // Widerstand in Reihe nötig (DFPlayer RX): GPIO direkt am Pin → Achtung; über ein Widerstand-Bauteil → Wert prüfen
    for (const pin of c.pins) {
      if (!pin.series) continue;
      const n = netOf(p, pin.n);
      if (!n) continue;
      const want = fmtOhm(pin.series);
      const g = boards(n).find((x) => x.kind === 'gpio');
      if (g) {
        issues.push({ level: 'warn', text: `${L}.${pin.n} direkt an ${pinName(g)} – ${want} in Reihe nötig${pin.hint ? ` (${pin.hint})` : ''}`, wires: n.wires, gpio: g.gpio });
        continue;
      }
      for (const e of partEnds(n).filter((x) => x.cat.look === 'resistor')) {
        const other = e.cat.pins.find((q) => q !== e.pin);
        const on = other && netOf(e.part, other.n);
        const og = on && boards(on).find((x) => x.kind === 'gpio');
        if (!og) continue;
        const rv = ohm(e.part.r, 10000);
        if (rv < pin.series * 0.5 || rv > pin.series * 2.2) issues.push({ level: 'warn', text: `${label(e.part)}: ${fmtOhm(rv)} in Reihe vor ${L}.${pin.n} – vorgesehen ${want}`, wires: on!.wires, gpio: og.gpio });
        else issues.push({ level: 'info', text: `${label(e.part)}: ${fmtOhm(rv)} in Reihe von ${pinName(og)} zu ${L}.${pin.n}`, wires: on!.wires });
      }
    }
    // Mindestlast am Ausgang (ACS712: RLOAD ≥ 4,7 kΩ): Teiler, Widerstände und der A0-Teiler des Boards parallel
    for (const pin of c.pins) {
      if (!pin.minLoadOhm) continue;
      const n = netOf(p, pin.n);
      if (!n) continue;
      const a0Board = (q: BPos | undefined) => r.family === 'esp8266' && q?.gpio === 17 && (r.a0Max ?? 0) >= 3;
      const loads: number[] = [];
      for (const e of partEnds(n)) {
        if (e.part === p) continue;
        if (e.cat.look === 'divider' && norm(e.pin.n) === 'IN') {
          const on = netOf(e.part, 'OUT');
          const r2 = ohm(e.part.r2, 2000);
          loads.push(ohm(e.part.r1, 1000) + (on && boards(on).some(a0Board) ? par(r2, A0_BOARD_OHM) : r2));
        } else if (e.cat.look === 'resistor') loads.push(ohm(e.part.r, 10000));
      }
      if (boards(n).some(a0Board)) loads.push(A0_BOARD_OHM);
      if (!loads.length) continue;
      const total = 1 / loads.reduce((s, x) => s + 1 / x, 0);
      if (total < pin.minLoadOhm) issues.push({ level: 'error', text: `${L}.${pin.n}: Last ${fmtOhm(total)} – braucht mindestens ${fmtOhm(pin.minLoadOhm)} (Datenblatt), sonst sackt der Ausgang ab; Teiler hochohmiger wählen (z. B. 10k / 2 × 10k)`, wires: n.wires });
      else issues.push({ level: 'info', text: `${L}.${pin.n}: Last ${fmtOhm(total)} (mindestens ${fmtOhm(pin.minLoadOhm)})`, wires: n.wires });
    }
    // Pull-up nötig (nackter DHT22): ein Widerstand-Bauteil vom Signal-Netz zur Versorgung
    for (const pin of c.pins) {
      if (!pin.pullup) continue;
      const n = netOf(p, pin.n);
      if (!n) continue;
      const ups = partEnds(n)
        .filter((e) => e.cat.look === 'resistor')
        .flatMap((e) => {
          const other = e.cat.pins.find((q) => q !== e.pin);
          const on = other && netOf(e.part, other.n);
          const ov = netV(on);
          return ov !== undefined ? [{ part: e.part, v: ov, wires: on!.wires }] : [];
        });
      const want = `Pull-up 10 kΩ (4,7 kΩ geht auch) von ${pin.n} nach ${v !== undefined && v > logicV + 0.3 ? fmtV(logicV) : 'VCC'}`;
      if (!ups.length) {
        issues.push({ level: 'warn', text: `${L}.${pin.n} braucht einen ${want} – ohne ihn liest der Sensor nichts`, wires: n.wires });
        continue;
      }
      const g = boards(n).find((x) => x.kind === 'gpio');
      for (const u of ups) {
        if (g && u.v > logicV + 0.3) issues.push({ level: 'warn', text: `${label(u.part)}: Pull-up an ${fmtV(u.v)} zieht ${pinName(g)} über ${fmtV(logicV)} – an 3V3 anschließen`, wires: u.wires, gpio: g.gpio });
        else issues.push({ level: 'info', text: `${label(u.part)}: Pull-up ${u.part.r ?? '10k'} von ${L}.${pin.n} nach ${fmtV(u.v)}`, wires: u.wires });
      }
    }
    // Pegelwandler: HV an der höheren Spannung, die HV-Seite nie an einem GPIO des (niedrigeren) Boards
    const hvPin = c.pins.find((x) => x.role === 'vcc' && x.hv);
    if (hvPin) {
      const hv = netV(netOf(p, hvPin.n));
      if (hv !== undefined && v !== undefined && hv < v) issues.push({ level: 'error', text: `${L}: ${hvPin.n} (${fmtV(hv)}) muss an die höhere Spannung, ${vccPin!.n} (${fmtV(v)}) an die niedrigere`, wires: netOf(p, hvPin.n)!.wires });
      for (const pin of c.pins) {
        if (!pin.shift || !pin.hv || hv === undefined || hv <= logicV + 0.3) continue;
        const n = netOf(p, pin.n);
        const g = n && boards(n).find((x) => x.kind === 'gpio');
        if (g) issues.push({ level: 'error', text: `${L}.${pin.n} (${fmtV(hv)}-Seite) an ${pinName(g)} – Seiten vertauscht: GPIO an ${pin.shift}, Bauteil an ${pin.n}`, wires: n!.wires, gpio: g.gpio });
      }
    }
    if (!c.i2c) continue;
    const sda =netOf(p, c.pins.find((x) => x.role === 'sda')!.n);
    const scl = netOf(p, c.pins.find((x) => x.role === 'scl')!.n);
    const gs = gpioOf(sda);
    const gc = gpioOf(scl);
    if (!gs || !gc) {
      if (sda && scl) issues.push({ level: 'error', text: `${L}: SDA und SCL müssen an GPIOs des Boards` });
      continue;
    }
    // Adresse aus der Verdrahtung des Adress-Pins
    let set = c.i2c.addrs.map(parseHex);
    let sure = set.length === 1;
    let how = '';
    if (c.i2c.addrPin) {
      const an = netOf(p, c.i2c.addrPin);
      let k: string | undefined;
      if (!an) k = undefined;
      else if (hasGnd(an)) k = 'GND';
      else if (netV(an)) k = 'VCC';
      else if (an === sda) k = 'SDA';
      else if (an === scl) k = 'SCL';
      const m = k ? c.i2c.map?.[k] : undefined;
      if (an && !m) issues.push({ level: 'error', text: `${L}.${c.i2c.addrPin}: an ${k ?? 'diesem Netz'} ergibt keine Adresse` });
      if (m) {
        set = [parseHex(m)];
        sure = true;
        how = `${c.i2c.addrPin} → ${k}`;
      } else if (!an) {
        set = (c.i2c.open ?? c.i2c.addrs).map(parseHex);
        sure = set.length === 1;
        how = `${c.i2c.addrPin} offen`;
        if (c.i2c.openWarn || !sure) issues.push({ level: c.i2c.openWarn ? 'warn' : 'info', text: `${L}: ${c.i2c.openHint ?? `${c.i2c.addrPin} offen`}` });
      }
    }
    if (p.addr !== undefined) {
      const want = parseHex(p.addr);
      if (!c.i2c.addrs.map(parseHex).includes(want)) issues.push({ level: 'error', text: `${L}: Adresse ${p.addr} gibt es nicht (${c.i2c.addrs.join(', ')})` });
      else if (!set.includes(want)) issues.push({ level: 'error', text: `${L}: Adresse ${p.addr} passt nicht zur Verdrahtung (${how} = ${set.map(hex).join('/')})` });
      else if (!sure) issues.push({ level: 'info', text: `${L}: geplant ${p.addr}, möglich ${set.map(hex).join(' oder ')} – erst der Scan zeigt es` });
    }
    i2c.push({ part: p, bus: `${gs.gpio}/${gc.gpio}`, set, sure });
  }
  // I2C-Adressen je Bus
  for (let i = 0; i < i2c.length; i++)
    for (let j = i + 1; j < i2c.length; j++) {
      const a = i2c[i];
      const b = i2c[j];
      if (a.bus !== b.bus) continue;
      const both = a.set.filter((x) => b.set.includes(x));
      if (!both.length) continue;
      const sure = a.sure && b.sure;
      issues.push({
        level: sure ? 'error' : 'warn',
        text: sure
          ? `I2C-Adresse ${both.map(hex).join('/')} doppelt am Bus (${label(a.part)}, ${label(b.part)}) – Adress-Pin umstecken`
          : `I2C: ${label(a.part)} und ${label(b.part)} können beide ${both.map(hex).join('/')} haben – Scan prüfen`,
      });
    }
}

// ---------- Zeichnen ----------
const P = 20;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const COLORS: Record<string, [string, string]> = {
  vcc: ['#d32f2f', 'Rot'],
  gnd: ['#212121', 'Schwarz'],
  sda: ['#1e63d6', 'Blau'],
  scl: ['#f2c200', 'Gelb'],
};
const PALETTE: [string, string][] = [
  ['#2e9d43', 'Grün'],
  ['#ef7d00', 'Orange'],
  ['#8e44ad', 'Lila'],
  ['#f5f5f5', 'Weiß'],
  ['#8d5a2b', 'Braun'],
  ['#0097a7', 'Türkis'],
];
const LOOK: Record<CatPart['look'], { w: number; minH: number }> = {
  breakout: { w: 150, minH: 100 },
  hcsr04: { w: 160, minH: 150 },
  dht: { w: 130, minH: 110 },
  acs712: { w: 170, minH: 120 },
  divider: { w: 120, minH: 90 },
  resistor: { w: 110, minH: 60 },
  led: { w: 110, minH: 60 },
  button: { w: 110, minH: 60 },
};
/** Streifen mit Widerständen (Teiler, einzelner Widerstand): hell, ohne Befestigungslöcher */
const strip = (c: CatPart) => c.look === 'divider' || c.look === 'resistor' || c.look === 'led' || c.look === 'button';

interface Box {
  part: RoundPart;
  cat: CatPart;
  side: 'left' | 'right';
  x: number;
  y: number;
  w: number;
  h: number;
  head: CatPin[];
  /** Abstand der Stifte – beim Teiler größer, wenn ein Widerstand aus mehreren in Reihe besteht */
  pitch: number;
}
/** "1k+1k" → ["1k", "1k"] */
const series = (s: string) => s.split('+').map((q) => q.trim());
interface Rail {
  key: string;
  label: string;
  role: string;
  feed: BPos;
  y: number;
  color: [string, string];
}
type PEnd = End | { kind: 'rail'; rail: Rail };
const headPins = (c: CatPart) => c.pins.filter((p) => p.role !== 'load');
const partPinXY = (b: Box, pin: CatPin) => {
  const i = b.head.indexOf(pin);
  if (i >= 0) return { x: b.side === 'right' ? b.x + 12 : b.x + b.w - 12, y: b.y + P + i * b.pitch };
  // Lastkreis-Klemme auf der anderen Seite
  const li = b.cat.pins.filter((p) => p.role === 'load').indexOf(pin);
  return { x: b.side === 'right' ? b.x + b.w - 14 : b.x + 14, y: b.y + b.h / 2 - 12 + li * 24 };
};

const partTitle = ({ part: p, cat: c }: Box) =>
  `${p.label ?? p.id} · ${c.title}${p.addr ? ` · ${p.addr}` : ''}${c.look === 'divider' ? ` · ${p.r1 ?? '1k'}/${p.r2 ?? '2k'}` : ''}${c.look === 'resistor' ? ` · ${p.r ?? '10k'}` : ''}`;
/** Breite der Überschrift (11 px, halbfett) grob geschätzt – damit sie nicht aus dem Bild ragt */
const titleW = (b: Box) => partTitle(b).length * 6.6 + 4;

function partSvg(b: Box, used: Set<string>): string {
  const { x, y, w, h, cat: c, part: p } = b;
  const right = b.side === 'right';
  const o: string[] = [];
  const pcb = c.pcb ?? '#2a6';
  const title = partTitle(b);
  o.push(`<text x="${right ? x : x + w}" y="${y - 6}" font-size="11" font-weight="600" text-anchor="${right ? 'start' : 'end'}" fill="#222">${esc(title)}</text>`);
  if (strip(c)) o.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#efe4c8" stroke="#b9a77a"/>`);
  else o.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${pcb}" stroke="#0005"/>`);
  // Befestigungslöcher auf der Seite gegenüber der Stiftleiste
  if (!strip(c)) {
    const hx = right ? x + w - 11 : x + 11;
    for (const hy of [y + 11, y + h - 11]) o.push(`<circle cx="${hx}" cy="${hy}" r="5" fill="#fff" stroke="#c9a24a" stroke-width="2.5"/>`);
  }
  // Fläche ohne Stiftleiste
  const fx0 = right ? x + 58 : x + 14;
  const fx1 = right ? x + w - 22 : x + w - 58;
  const fw = fx1 - fx0;
  const fcx = (fx0 + fx1) / 2;
  if (c.look === 'breakout' || c.look === 'acs712') {
    const cs = Math.min(fw - 10, 44);
    const cy = y + h / 2 - cs / 2 - (c.look === 'acs712' ? 0 : 6);
    const chipX = c.look === 'acs712' ? (right ? fx0 : fx1 - cs) : fcx - cs / 2;
    o.push(`<rect x="${chipX}" y="${cy}" width="${cs}" height="${c.look === 'acs712' ? cs * 0.6 : cs}" rx="2" fill="#222"/>`);
    o.push(`<circle cx="${chipX + 5}" cy="${cy + 5}" r="1.8" fill="#666"/>`);
    o.push(`<text x="${chipX + cs / 2}" y="${cy + (c.look === 'acs712' ? cs * 0.6 : cs) + 13}" font-size="9" fill="#fff" text-anchor="middle" font-family="ui-monospace, Consolas, monospace">${esc(c.chip ?? '')}</text>`);
    // kleine SMD-Teile
    for (let i = 0; i < 3; i++) o.push(`<rect x="${chipX + i * 13}" y="${cy - 14}" width="8" height="5" fill="#d8c7a0" stroke="#0004"/>`);
    if (c.look === 'acs712') {
      // Schraubklemme Lastkreis
      const tx = right ? x + w - 30 : x + 4;
      o.push(`<rect x="${tx}" y="${y + h / 2 - 26}" width="26" height="52" rx="2" fill="#1e88e5" stroke="#0005"/>`);
      c.pins
        .filter((q) => q.role === 'load')
        .forEach((q) => {
          const pt = partPinXY(b, q);
          o.push(`<circle cx="${pt.x}" cy="${pt.y}" r="7" fill="#cfd8dc" stroke="#555"/><path d="M${pt.x - 4} ${pt.y}H${pt.x + 4}" stroke="#555" stroke-width="1.6"/>`);
          o.push(`<text x="${right ? tx - 4 : tx + 30}" y="${pt.y + 4}" font-size="9" fill="#fff" text-anchor="${right ? 'end' : 'start'}" font-family="ui-monospace, Consolas, monospace">${esc(q.n)}</text>`);
        });
    }
  } else if (c.look === 'hcsr04') {
    const r = Math.min(fw / 2 - 4, 28);
    for (const cy of [y + h / 2 - r - 6, y + h / 2 + r + 6]) {
      o.push(`<circle cx="${fcx}" cy="${cy}" r="${r}" fill="#cfd4d8" stroke="#7d868c" stroke-width="2"/>`);
      o.push(`<circle cx="${fcx}" cy="${cy}" r="${r - 7}" fill="#3a3f44"/>`);
      for (let k = -2; k <= 2; k++) o.push(`<path d="M${fcx - (r - 9)} ${cy + k * 4}H${fcx + r - 9}" stroke="#555b60" stroke-width="1"/>`);
    }
    o.push(`<rect x="${fcx - 9}" y="${y + h / 2 - 5}" width="18" height="10" rx="4" fill="#d0d0d0" stroke="#888"/>`);
  } else if (c.look === 'dht') {
    const hw = Math.min(fw, 56);
    const hx = fcx - hw / 2;
    o.push(`<rect x="${hx}" y="${y + 8}" width="${hw}" height="${h - 16}" rx="3" fill="#f4f4f0" stroke="#bbb"/>`);
    for (let yy = y + 16; yy < y + h - 16; yy += 9) o.push(`<rect x="${hx + 7}" y="${yy}" width="${hw - 14}" height="4" rx="2" fill="#d6d6d0"/>`);
  } else if (c.look === 'divider') {
    // R1 zwischen IN und OUT, R2 zwischen OUT und GND – auf dem Streifen gezeichnet
    // Leitungen erst hinter der Pin-Beschriftung beginnen
    const px = right ? x + 46 : x + w - 46;
    const rx = right ? x + 70 : x + w - 70;
    const ys = b.head.map((q) => partPinXY(b, q).y);
    o.push(`<path d="M${px} ${ys[0]}H${rx}V${ys[2]}H${px}M${px} ${ys[1]}H${rx}" stroke="#9a8a5c" stroke-width="2" fill="none"/>`);
    // Ein Widerstand je Wert; "1k+1k" = zwei Widerstände in Reihe, jeder einzeln gezeichnet (R2a, R2b …)
    const res = (y0: number, y1: number, name: string, val: string) => {
      const vals = series(val);
      vals.forEach((v, k) => {
        const my = y0 + ((y1 - y0) * (k + 0.5)) / vals.length;
        o.push(`<rect x="${rx - 6}" y="${my - 9}" width="12" height="18" rx="5" fill="#d9b77e" stroke="#8a6d3b"/>`);
        o.push(`<path d="M${rx - 6} ${my - 4}h12M${rx - 6} ${my}h12M${rx - 6} ${my + 4}h12" stroke="#7a3b1f" stroke-width="1.6"/>`);
        const label = vals.length > 1 ? `${name}${String.fromCharCode(97 + k)} ${v}` : `${name} ${v}`;
        o.push(`<text x="${right ? rx + 10 : rx - 10}" y="${my + 4}" font-size="10" fill="#333" text-anchor="${right ? 'start' : 'end'}">${esc(label)}</text>`);
      });
    };
    res(ys[0], ys[1], 'R1', p.r1 ?? '1k');
    res(ys[1], ys[2], 'R2', p.r2 ?? '2k');
  } else if (c.look === 'resistor') {
    // ein Widerstand zwischen den beiden Stiften
    const px = right ? x + 40 : x + w - 40;
    const rx = right ? x + 62 : x + w - 62;
    const [y0, y1] = b.head.map((q) => partPinXY(b, q).y);
    const my = (y0 + y1) / 2;
    o.push(`<path d="M${px} ${y0}H${rx}V${y1}H${px}" stroke="#9a8a5c" stroke-width="2" fill="none"/>`);
    o.push(`<rect x="${rx - 6}" y="${my - 9}" width="12" height="18" rx="5" fill="#d9b77e" stroke="#8a6d3b"/>`);
    o.push(`<path d="M${rx - 6} ${my - 4}h12M${rx - 6} ${my}h12M${rx - 6} ${my + 4}h12" stroke="#7a3b1f" stroke-width="1.6"/>`);
    o.push(`<text x="${right ? rx + 10 : rx - 10}" y="${my + 4}" font-size="10" fill="#333" text-anchor="${right ? 'start' : 'end'}">${esc(p.r ?? '10k')}</text>`);
  } else if (c.look === 'led' || c.look === 'button') {
    // LED (Anode oben) bzw. Taster zwischen den beiden Stiften
    const px = right ? x + 40 : x + w - 40;
    const rx = right ? x + 62 : x + w - 62;
    const [y0, y1] = b.head.map((q) => partPinXY(b, q).y);
    const my = (y0 + y1) / 2;
    o.push(`<path d="M${px} ${y0}H${rx}V${y1}H${px}" stroke="#9a8a5c" stroke-width="2" fill="none"/>`);
    if (c.look === 'led') {
      o.push(`<circle cx="${rx}" cy="${my}" r="8" fill="#e53935" stroke="#8e1b1b" stroke-width="1.5"/><path d="M${rx - 4} ${my - 3}L${rx + 4} ${my - 3}L${rx} ${my + 3}ZM${rx - 4} ${my + 3}H${rx + 4}" stroke="#fff" stroke-width="1.2" fill="#fff"/>`);
    } else {
      o.push(`<rect x="${rx - 10}" y="${my - 10}" width="20" height="20" rx="2" fill="#555" stroke="#222"/><circle cx="${rx}" cy="${my}" r="6" fill="#222"/>`);
    }
  }
  // Stiftleiste: dunkle Schrift auf hellen Streifen/Gehäusen
  const silk = strip(c) || /^#[c-f]/i.test(pcb) ? '#333' : '#fff';
  for (const q of b.head) {
    const pt = partPinXY(b, q);
    const on = used.has(`${p.id}.${q.n}`);
    o.push(`<g opacity="${on ? 1 : 0.4}"><rect x="${pt.x - 6}" y="${pt.y - 6}" width="12" height="12" rx="1.5" fill="${on ? '#d4af37' : '#999'}" stroke="#0006"/><circle cx="${pt.x}" cy="${pt.y}" r="2.6" fill="#333"/>`);
    o.push(`<text x="${right ? pt.x + 12 : pt.x - 12}" y="${pt.y + 3.5}" font-size="10" fill="${silk}" text-anchor="${right ? 'start' : 'end'}" font-family="ui-monospace, Consolas, monospace">${esc(q.n)}</text>`);
    if (!on) o.push(`<title>${esc(`${q.n}: nicht angeschlossen${q.hint ? ` – ${q.hint}` : ''}`)}</title>`);
    o.push('</g>');
  }
  return o.join('');
}

/** Spuren-Reihenfolge je Kanal: wenige Kreuzungen (kleine lokale Suche) */
interface LaneWire {
  id: number;
  span: [number, number];
  stubs: { y: number; side: 'in' | 'out' }[];
}
function orderLanes(ws: LaneWire[]): LaneWire[] {
  const cost = (o: LaneWire[]) => {
    let c = 0;
    for (let i = 0; i < o.length; i++)
      for (let j = 0; j < o.length; j++) {
        if (i === j) continue;
        const [lo, hi] = o[j].span;
        for (const s of o[i].stubs) if ((s.side === 'in' ? j < i : j > i) && s.y > lo && s.y < hi) c++;
      }
    return c;
  };
  let best = [...ws].sort((a, b) => a.span[0] - b.span[0]);
  let bc = cost(best);
  for (let round = 0; round < 6 && bc; round++) {
    let better = false;
    for (let i = 0; i < best.length; i++)
      for (let j = i + 1; j < best.length; j++) {
        const t = [...best];
        [t[i], t[j]] = [t[j], t[i]];
        const tc = cost(t);
        if (tc < bc) {
          best = t;
          bc = tc;
          better = true;
        }
      }
    if (!better) break;
  }
  return best;
}

export function render(r: Resolved): string {
  const { round, wires, issues, cat, used } = r;
  const { pinName } = r;
  // Markierung der Board-Pins nach Prüfergebnis
  const marks: Record<number, PinMark> = {};
  for (const w of wires)
    for (const e of [w.a, w.b])
      if (e.kind === 'board' && e.pos.gpio !== undefined && e.pos.kind === 'gpio') {
        const lv = issues.filter((i) => i.gpio === e.pos.gpio).map((i) => i.level);
        marks[e.pos.gpio] = { name: '', level: lv.includes('error') ? 'error' : lv.includes('warn') ? 'warn' : 'ok' };
      }
  const board = r.boardSvgFor(marks);

  // Bauteile je Seite stapeln, nach mittlerer Höhe ihrer Board-Pins sortiert
  const M = 24;
  const top = M + 34;
  const boxes: Box[] = [];
  for (const side of ['left', 'right'] as const) {
    const list = round.parts.filter((p) => cat[p.type] && r.sides.get(p.id) === side);
    const avg = (p: RoundPart) => {
      const ys = wires.flatMap((w) => {
        const [a, b] = [w.a, w.b];
        const mine = (e: End) => e.kind === 'part' && e.part.id === p.id && e.pin.role !== 'vcc' && e.pin.role !== 'gnd';
        if (mine(a) && b.kind === 'board') return [b.pos.y];
        if (mine(b) && a.kind === 'board') return [a.pos.y];
        return [];
      });
      return ys.length ? ys.reduce((s, v) => s + v, 0) / ys.length : 1e6;
    };
    list.sort((a, b) => avg(a) - avg(b));
    let y = top;
    for (const p of list) {
      const c = cat[p.type];
      const head = headPins(c);
      const n = c.look === 'divider' ? Math.max(series(p.r1 ?? '1k').length, series(p.r2 ?? '2k').length) : 1;
      const pitch = n > 1 ? P * 1.5 * n : P;
      const h = Math.max(LOOK[c.look].minH, (head.length - 1) * pitch + 2 * P);
      boxes.push({ part: p, cat: c, side, x: 0, y, w: LOOK[c.look].w, h, head, pitch });
      y += h + 40;
    }
  }
  const box = (id: string) => boxes.find((b) => b.part.id === id)!;

  // Endpunkte (Board-Koordinaten erst nach x-Lage des Boards)
  type Pt = { x: number; y: number; side: 'left' | 'right'; onBoard: boolean };
  const leftW = Math.max(0, ...boxes.filter((b) => b.side === 'left').map((b) => Math.max(b.w, titleW(b))));
  const rightW = Math.max(0, ...boxes.filter((b) => b.side === 'right').map((b) => Math.max(b.w, titleW(b))));
  // Steckbrett-Schienen: Board-Pin mit mehreren Drähten → ein Draht vom Board zur Schiene, die Bauteile an die Schiene
  let pal = 0;
  const railKey = (e: End) =>
    e.kind !== 'board' ? undefined : e.pos.kind === 'gnd' ? 'GND' : e.pos.kind === 'pwr' ? (e.pos.inOnly ? `I${norm(e.pos.silk)}` : `V${supplyV(e.pos.silk) ?? norm(e.pos.silk)}`) : e.pos.kind === 'gpio' ? `G${e.pos.gpio}` : undefined;
  const byKey = new Map<string, (typeof wires)[number][]>();
  for (const w of wires)
    for (const e of [w.a, w.b]) {
      const k = railKey(e);
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k)!.push(w);
    }
  const rails = new Map<string, Rail>();
  for (const [k, ws] of byKey) {
    if (ws.length < 2) continue;
    const all = ws.flatMap((w) => [w.a, w.b]);
    const feed = all.find((e) => railKey(e) === k) as Extract<End, { kind: 'board' }>;
    const roles = new Set(all.filter((e): e is Extract<End, { kind: 'part' }> => e.kind === 'part').map((e) => e.pin.role));
    let role = 'sig';
    let lbl = pinName(feed.pos);
    if (k === 'GND') [role, lbl] = ['gnd', 'GND'];
    else if (k.startsWith('V')) [role, lbl] = ['vcc', `+${feed.pos.silk}`];
    else if (roles.size === 1 && (roles.has('sda') || roles.has('scl'))) {
      role = [...roles][0];
      lbl = `${role.toUpperCase()} (${pinName(feed.pos)})`;
    }
    rails.set(k, { key: k, label: lbl, role, feed: feed.pos, y: 0, color: COLORS[role] ?? PALETTE[pal++ % PALETTE.length] });
  }
  const rank: Record<string, number> = { sda: 0, scl: 1, sig: 2, vcc: 3, gnd: 4 };
  const railList = [...rails.values()].sort((a, b) => rank[a.role] - rank[b.role] || a.key.localeCompare(b.key));

  // Kanal je Draht bestimmen
  interface WPlan {
    id: number;
    /** Nummer des Drahts in der Runden-Datei (Prüfergebnisse); fehlt beim Schienen-Draht */
    orig?: number;
    ends: [PEnd, PEnd];
    chans: ('left' | 'right')[];
  }
  const sideOf = (e: End): 'left' | 'right' => (e.kind === 'board' ? (e.pos.left ? 'left' : 'right') : r.sides.get(e.part.id)!);
  const toRail = (e: End): PEnd => {
    const k = railKey(e);
    return k && rails.has(k) ? { kind: 'rail', rail: rails.get(k)! } : e;
  };
  const mk = (id: number, orig: number | undefined, a: PEnd, b: PEnd): WPlan => ({
    id,
    orig,
    ends: [a, b],
    chans: [...new Set([a, b].filter((e): e is End => e.kind !== 'rail').map(sideOf))],
  });
  const plans: WPlan[] = [
    ...railList.map((rl, i) => mk(1000 + i, undefined, { kind: 'board', pos: rl.feed }, { kind: 'rail', rail: rl })),
    ...wires.map((w) => mk(w.n, w.n, toRail(w.a), toRail(w.b))),
  ];
  // Anzeige-Nummern: erst die Schienen, dann je Bauteil (Reihenfolge der Runde) – so lässt sich Teil für Teil abhaken
  const partIdx = (p: WPlan) => {
    const ix = p.ends.filter((e): e is Extract<End, { kind: 'part' }> => e.kind === 'part').map((e) => round.parts.findIndex((x) => x.id === e.part.id));
    return p.orig === undefined || !ix.length ? -1 : Math.min(...ix);
  };
  const ordered = [...plans].sort((a, b) => partIdx(a) - partIdx(b) || a.id - b.id);
  const disp = new Map(ordered.map((p, i) => [p.id, i + 1]));
  const dispOf = (orig: number) => disp.get(orig) ?? orig;
  const nL = plans.filter((p) => p.chans.includes('left')).length;
  const nR = plans.filter((p) => p.chans.includes('right')).length;
  const LANE = 10;
  const chanL = 30 + nL * LANE;
  const chanR = 30 + nR * LANE;
  const xBoard = M + leftW + chanL;
  const xRight = xBoard + board.w + chanR;
  const W = xRight + rightW + M;
  for (const b of boxes) b.x = b.side === 'left' ? M + leftW - b.w : xRight;
  const yBoard = top;
  const ptOf = (e: End): Pt => {
    if (e.kind === 'board') return { x: xBoard + e.pos.x, y: yBoard + e.pos.y, side: e.pos.left ? 'left' : 'right', onBoard: true };
    const b = box(e.part.id);
    const q = partPinXY(b, e.pin);
    return { ...q, side: b.side, onBoard: false };
  };
  // Querverbindungen unter dem Board, darunter die Schienen
  const cross = plans.filter((p) => p.chans.length === 2);
  const busY0 = yBoard + board.h + 16;
  const busY = new Map(cross.map((p, i) => [p.id, busY0 + i * LANE]));
  // Schienen unter allem (wie die Stromleisten unten am Steckbrett): keine Bauteil-Stichleitung kreuzt sie
  const railY0 = Math.max(busY0 + cross.length * LANE, ...boxes.map((b) => b.y + b.h)) + 30;
  railList.forEach((rl, i) => (rl.y = railY0 + i * 24));
  // Spuren je Kanal ordnen
  const laneX = new Map<string, number>();
  for (const side of ['left', 'right'] as const) {
    const lw: LaneWire[] = [];
    for (const p of plans.filter((q) => q.chans.includes(side))) {
      const ys: { y: number; side: 'in' | 'out' }[] = [];
      const extra: number[] = [];
      for (const e of p.ends) {
        if (e.kind === 'rail') {
          extra.push(e.rail.y);
          continue;
        }
        if (sideOf(e) !== side) continue;
        const pt = ptOf(e);
        ys.push({ y: pt.y, side: pt.onBoard ? 'in' : 'out' });
      }
      if (p.chans.length === 2) ys.push({ y: busY.get(p.id)!, side: 'in' });
      const all = [...ys.map((s) => s.y), ...extra];
      lw.push({ id: p.id, span: [Math.min(...all), Math.max(...all)], stubs: ys });
    }
    orderLanes(lw).forEach((l, i) => laneX.set(`${side}:${l.id}`, side === 'left' ? xBoard - 16 - i * LANE : xBoard + board.w + 16 + i * LANE));
  }

  // Farbe je Draht
  const colorOf = (p: WPlan): [string, string] => {
    const rl = p.ends.find((e): e is Extract<PEnd, { kind: 'rail' }> => e.kind === 'rail');
    if (rl) return rl.rail.color;
    const roles = p.ends.map((e) => (e.kind === 'part' ? e.pin.role : e.kind === 'board' ? (e.pos.kind === 'gnd' ? 'gnd' : e.pos.kind === 'pwr' ? 'vcc' : 'gpio') : ''));
    for (const k of ['gnd', 'vcc', 'sda', 'scl'] as const) if (roles.includes(k)) return COLORS[k];
    return PALETTE[pal++ % PALETTE.length];
  };
  const drawn: string[] = [];
  const badges: string[] = [];
  const rows: { n: number; group: number; color: [string, string]; from: string; to: string }[] = [];
  const endName = (e: PEnd) => (e.kind === 'rail' ? `Schiene ${e.rail.label}` : e.kind === 'board' ? pinName(e.pos) : `${e.part.label ?? e.part.id} ${e.pin.n}`);
  for (const p of plans) {
    const n = disp.get(p.id)!;
    const col = colorOf(p);
    const [ea, eb] = p.ends;
    let pts: { x: number; y: number }[];
    let a: Pt;
    let b: Pt;
    if (p.chans.length === 1) {
      const lx = laneX.get(`${p.chans[0]}:${p.id}`)!;
      const at = (e: PEnd): Pt => (e.kind === 'rail' ? { x: lx, y: e.rail.y, side: p.chans[0], onBoard: true } : ptOf(e));
      [a, b] = [at(ea), at(eb)];
      pts = [a, { x: lx, y: a.y }, { x: lx, y: b.y }, b];
    } else {
      [a, b] = [ptOf(ea as End), ptOf(eb as End)];
      const la = laneX.get(`${a.side}:${p.id}`)!;
      const lb = laneX.get(`${b.side}:${p.id}`)!;
      const by = busY.get(p.id)!;
      pts = [a, { x: la, y: a.y }, { x: la, y: by }, { x: lb, y: by }, { x: lb, y: b.y }, b];
    }
    const d = `M${pts.map((q) => `${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join('L')}`;
    const lv = p.orig === undefined ? [] : issues.filter((i) => i.wires?.includes(p.orig!)).map((i) => i.level);
    const t = `${n}: ${endName(ea)} → ${endName(eb)}`;
    drawn.push(
      `<g class="wire" data-n="${n}"><title>${esc(t)}</title><path d="${d}" fill="none" stroke="#000" stroke-opacity=".55" stroke-width="5.5" stroke-linejoin="round" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${col[0]}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round"${lv.includes('error') ? ' stroke-dasharray="7 4"' : ''}/><circle cx="${a.x}" cy="${a.y}" r="3.2" fill="${col[0]}" stroke="#000"/><circle cx="${b.x}" cy="${b.y}" r="3.2" fill="${col[0]}" stroke="#000"/></g>`,
    );
    // Nummer am Bauteil-Ende; Schienen-Draht: auf halber Höhe der Spur
    const pe = [a, b].find((q) => !q.onBoard);
    const bp = pe ? { x: pe.side === 'right' ? pe.x - 26 : pe.x + 26, y: pe.y } : { x: a.side === 'left' ? xBoard - 8 : xBoard + board.w + 8, y: a.y };
    badges.push(`<g class="badge"><circle cx="${bp.x}" cy="${bp.y}" r="8" fill="#fff" stroke="${lv.includes('error') ? '#c62828' : lv.includes('warn') ? '#e65100' : '#444'}" stroke-width="1.5"/><text x="${bp.x}" y="${bp.y + 3.5}" font-size="10" text-anchor="middle" font-weight="700" fill="#222">${n}</text></g>`);
    // Tabelle: Bauteil-Seite zuerst
    const [f, to] = ea.kind !== 'part' && eb.kind === 'part' ? [eb, ea] : [ea, eb];
    rows.push({ n, group: partIdx(p), color: col, from: endName(f), to: endName(to) });
  }
  // Schienen zeichnen (unter den Drähten)
  const rx0 = xBoard - chanL + 10;
  const rx1 = xBoard + board.w + chanR - 10;
  const railSvg = railList.map((rl) => {
    const lw = rl.label.length * 6.6 + 12;
    const cx = xBoard + board.w / 2;
    return `<g class="rail"><rect x="${rx0}" y="${rl.y - 8}" width="${rx1 - rx0}" height="16" rx="3" fill="#f1ede2" stroke="#b9b29c"/><path d="M${rx0 + 4} ${rl.y - 5}H${rx1 - 4}" stroke="${rl.color[0]}" stroke-width="2"/><rect x="${cx - lw / 2}" y="${rl.y - 7}" width="${lw}" height="14" fill="#f1ede2"/><text x="${cx}" y="${rl.y + 4}" font-size="11" font-weight="700" text-anchor="middle" fill="#333">${esc(rl.label)}</text></g>`;
  });
  const H = Math.max(yBoard + board.h, ...boxes.map((b) => b.y + b.h), ...[...busY.values()], ...railList.map((rl) => rl.y + 8)) + M;
  const boardInner = board.svg.replace('<svg ', `<svg x="${xBoard}" y="${yBoard}" width="${board.w}" height="${board.h}" `);
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" class="plan" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">`,
    `<text x="${xBoard + board.w / 2}" y="${yBoard - 12}" font-size="12" font-weight="700" text-anchor="middle" fill="#222">${esc(r.layoutTitle)}</text>`,
    boardInner,
    ...boxes.map((b) => partSvg(b, used)),
    ...railSvg,
    ...drawn,
    ...badges,
    '</svg>',
  ].join('');

  // Nicht angeschlossene Pins mit Hinweis
  const free: string[] = [];
  for (const p of round.parts) {
    const c = cat[p.type];
    if (!c) continue;
    const f = c.pins.filter((q) => !used.has(`${p.id}.${q.n}`));
    if (f.length) free.push(`<li><b>${esc(p.label ?? p.id)}</b>: ${f.map((q) => `${esc(q.n)}${q.hint ? ` <span class="dim">(${esc(q.hint)})</span>` : ''}`).join(', ')}</li>`);
    for (const n of c.notes ?? []) free.push(`<li><b>${esc(p.label ?? p.id)}</b>: ${esc(n)}</li>`);
  }
  const row = (w: (typeof rows)[number]) =>
    `<tr data-n="${w.n}"><td class="c"><input type="checkbox" data-n="${w.n}" aria-label="Draht ${w.n} gesteckt"></td><td>${w.n}</td><td><i class="sw" style="background:${w.color[0]}"></i>${esc(w.color[1])}</td><td>${esc(w.from)}</td><td>${esc(w.to)}</td></tr>`;
  const lvName = { error: 'Fehler', warn: 'Achtung', info: 'Hinweis' };
  const order = { error: 0, warn: 1, info: 2 };
  const iss = [...issues].sort((a, b) => order[a.level] - order[b.level]);
  const cnt = (l: Issue['level']) => issues.filter((i) => i.level === l).length;
  const used5 = [...new Set(wires.flatMap((w) => [w.a, w.b]).filter((e) => e.kind === 'board' && e.pos.kind === 'pwr').map((e) => (e as { pos: BPos }).pos.silk))];
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(round.title)}</title>
<style>
:root{color-scheme:light}
body{font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:16px auto;max-width:1200px;padding:0 12px;color:#1d1d1d;background:#fff}
h1{font-size:20px;margin:0 0 2px}h2{font-size:16px;margin:18px 0 6px}
.sub{color:#555;margin:0 0 10px}
.plan{width:100%;height:auto;border:1px solid #ddd;border-radius:8px;background:#fafaf7}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top}th{background:#f2f2f2}
td.c{width:28px;text-align:center}.sw{display:inline-block;width:26px;height:10px;border:1px solid #000;border-radius:3px;vertical-align:middle;margin-right:6px}
.error{color:#b71c1c}.warn{color:#c25100}.info{color:#33691e}.dim{color:#666}
ul.iss{list-style:none;padding:0;margin:0}ul.iss li{padding:3px 0 3px 8px;border-left:4px solid #ccc;margin:3px 0}
ul.iss li.error{border-color:#c62828}ul.iss li.warn{border-color:#e65100}ul.iss li.info{border-color:#7cb342}
.legend span{margin-right:14px;white-space:nowrap}
button{font:inherit;padding:3px 10px}
input[type=checkbox]{width:18px;height:18px}
tr.done td{background:#eef7ee}
tr.grp th{background:#e8eef6;text-align:left}
.usb{font-weight:700;color:#b71c1c;margin:4px 0 8px}
@media print{body{margin:0;max-width:none}button{display:none}.plan{border:none;background:#fff}h2{break-after:avoid}table,ul{break-inside:auto}tr{break-inside:avoid}@page{size:A4 landscape;margin:10mm}}
</style></head><body>
<h1>${esc(round.title)}</h1>
<p class="usb">Board vom USB trennen beim Stecken.</p>
<p class="sub">${esc(r.layoutTitle)} · ${plans.length} Drähte${railList.length ? ` (${railList.length} ${railList.length === 1 ? 'Schiene' : 'Schienen'})` : ''} · ${cnt('error') ? `<b class="error">${cnt('error')} Fehler</b> · ` : ''}${cnt('warn')} Achtung · ${cnt('info')} ${cnt('info') === 1 ? 'Hinweis' : 'Hinweise'} · Versorgung: ${used5.map(esc).join(', ') || '–'}</p>
<p class="legend"><span><i class="sw" style="background:${COLORS.vcc[0]}"></i>VCC</span><span><i class="sw" style="background:${COLORS.gnd[0]}"></i>GND</span><span><i class="sw" style="background:${COLORS.sda[0]}"></i>SDA</span><span><i class="sw" style="background:${COLORS.scl[0]}"></i>SCL</span><span>andere: Signal · Leiste = Steckbrett-Schiene · gestrichelt = Fehler · graue Pins = frei lassen</span></p>
${svg}
<h2>Prüfung</h2>
${iss.length ? `<ul class="iss">${iss.map((i) => `<li class="${i.level}"><b class="${i.level}">${lvName[i.level]}:</b> ${esc(i.text)}${i.wires?.length ? ` <span class="dim">(Draht ${[...new Set(i.wires.map(dispOf))].sort((x, y) => x - y).join(', ')})</span>` : ''}</li>`).join('')}</ul>` : '<p class="info">Alles in Ordnung.</p>'}
<h2>Drähte <button type="button" id="clr">Häkchen löschen</button></h2>
<table><thead><tr><th>✓</th><th>Nr.</th><th>Farbe</th><th>Von (Bauteil)</th><th>Nach</th></tr></thead><tbody>
${rows
  .sort((a, b) => a.n - b.n)
  .map((w, i, all) => {
    const head = i === 0 || all[i - 1].group !== w.group;
    if (!head) return row(w);
    const k = [...new Set(all.slice(0, i + 1).map((x) => x.group))].length;
    const cntG = all.filter((x) => x.group === w.group).length;
    const part = round.parts[w.group];
    const name = w.group < 0 ? 'Schienen (Steckbrett)' : `${part.label ?? part.id} · ${cat[part.type]?.title ?? part.type}`;
    return `<tr class="grp"><th colspan="5">${k}. ${esc(name)} (${cntG} ${cntG === 1 ? 'Draht' : 'Drähte'})</th></tr>\n${row(w)}`;
  })
  .join('\n')}
</tbody></table>
${free.length ? `<h2>Nicht angeschlossen / zu beachten</h2><ul>${free.join('')}</ul>` : ''}
${round.table?.length ? `<h2>Sketchyard-Pin-Tabelle</h2><table><thead><tr><th>Name</th><th>Art</th><th>Pins</th><th>Adresse</th><th>Erwartung</th></tr></thead><tbody>${round.table.map((t) => `<tr><td>${esc(t.name)}</td><td>${esc(t.type)}</td><td>${esc(t.pins)}</td><td>${esc(t.address ?? '')}</td><td>${esc(t.expect ?? '')}</td></tr>`).join('')}</tbody></table>` : ''}
${round.notes?.length ? `<h2>Notizen</h2><ul>${round.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
<script>
(()=>{const k=${JSON.stringify(`sy-wiring:${round.id}:`)};
const sync=(c)=>c.closest('tr').classList.toggle('done',c.checked);
document.querySelectorAll('input[type=checkbox][data-n]').forEach(c=>{try{c.checked=localStorage.getItem(k+c.dataset.n)==='1'}catch(e){}sync(c);
c.addEventListener('change',()=>{try{c.checked?localStorage.setItem(k+c.dataset.n,'1'):localStorage.removeItem(k+c.dataset.n)}catch(e){}sync(c)})});
document.getElementById('clr').addEventListener('click',()=>{document.querySelectorAll('input[type=checkbox][data-n]').forEach(c=>{c.checked=false;try{localStorage.removeItem(k+c.dataset.n)}catch(e){}sync(c)})});})();
</script>
</body></html>
`;
}
