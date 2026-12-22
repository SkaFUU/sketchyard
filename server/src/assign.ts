// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Projekt-Assistent (A35 Teil 1): Module ankreuzen → Pins automatisch vorschlagen.
 *
 * Deterministisch, in fester Reihenfolge: I2C (Standard-SDA/SCL des Boards, ein Bus für alle) →
 * UART-Module (Hardware-Paare zuerst) → mehrpolige Module (Display, Waage …) → Analog (ADC1 bei WLAN)
 * → 1-Wire/DHT → einfache Ein-/Ausgänge. Pins mit Bootfunktion, Warnung, Onboard-Belegung, fest
 * verbaut oder nicht herausgeführt nimmt der Vorschlag nie (Ausnahme: I2C auf den Standard-Pins).
 *
 * checkIo bleibt die Instanz: jede Zeile wird mit der ganzen Tabelle geprüft. Findet sich kein Pin
 * ohne Fehler, kommt die Zeile NICHT in die Tabelle, sondern mit Grund in skipped – nichts wird still
 * verschoben, vorhandene Zeilen (Profil) bleiben unverändert.
 */
import { checkIo, I2C_ADDR, rowPins, rpUartOf, type BoardPin, type IoContext, type IoItem } from './io.js';
import { MODULES, moduleOf, type ModuleDef } from './modules.js';
import { tr } from './i18n.js';
import { UserError } from './util.js';

export interface AssistPick {
  type: string;
  count: number;
}
export interface AssistResult {
  /** Vorhandene Zeilen (unverändert) + neue Zeilen */
  io: IoItem[];
  /** Zeilen ohne passenden Pin – mit Grund, nicht in io */
  skipped: { type: string; name: string; reason: string }[];
}

/** Höchstzahl je Modul und gesamt (Anlegen, nicht Massenproduktion) */
export const ASSIST_MAX_EACH = 8;
export const ASSIST_MAX_ROWS = 24;

/** Auswahl prüfen ({type, count}): nichts still kürzen oder weglassen – Unbekanntes und Anzahl außerhalb 1–8 abweisen (N1). */
export function checkPicks(list: unknown): AssistPick[] {
  if (!Array.isArray(list) || list.some((p) => !p || typeof p.type !== 'string' || !Number.isInteger(p.count))) throw new UserError(tr('modules: list of {type, count}'));
  if (list.length > ASSIST_MAX_ROWS) throw new UserError(tr('modules: at most {n} entries', { n: ASSIST_MAX_ROWS }));
  for (const p of list as AssistPick[]) {
    if (!moduleOf(p.type)) throw new UserError(tr('Unknown module type “{type}”', { type: p.type }));
    if (p.count < 1 || p.count > ASSIST_MAX_EACH) throw new UserError(tr('{type}: count must be 1–{n}', { type: p.type, n: ASSIST_MAX_EACH }));
  }
  return list as AssistPick[];
}

/** core/fqbn prüfen und keinen fehlenden Core mitten in der Anfrage nachladen – wie /api/pinout (A1). */
export async function checkAssistBoard(core: unknown, fqbn: unknown, hasCoreDefs: (core: string) => Promise<boolean>): Promise<void> {
  if (typeof core !== 'string' || typeof fqbn !== 'string' || !core || !fqbn || !fqbn.startsWith(core.split('@')[0] + ':')) throw new UserError(tr('core and fqbn needed'));
  if (!(await hasCoreDefs(core).catch(() => false))) throw new UserError(tr('Core {core} is not loaded yet – load it first via the board selection', { core }));
}

/** Vorgabenamen wie in der Pin-Tabelle (IoTable.svelte prefix) */
function prefix(type: string): string {
  const p: Record<string, string> = {
    relay: tr('RELAY'),
    button: tr('BUTTON'),
    input: tr('INPUT'),
    output: tr('OUTPUT'),
    pulse: tr('COUNTER'),
    battery: tr('BATTERY'),
    power: tr('POWER'),
    gnss: 'GPS',
    st7735: 'DISPLAY',
    ssd1306: 'DISPLAY',
    pcf8574: 'EXP',
    sy_ext: 'EXT',
  };
  const m = moduleOf(type);
  return p[type] ?? (m?.check === 'sensor' ? 'TEMP' : type.toUpperCase().replace(/[^A-Z0-9_]/g, ''));
}
function uniqueName(type: string, rows: IoItem[], skipped: { name: string }[]): string {
  // Präfix mit Ziffer am Ende bekommt einen Trenner: LD2410_1 statt LD24101
  const pre = /\d$/.test(prefix(type)) ? `${prefix(type)}_` : prefix(type);
  let n = 1;
  while (rows.some((r) => r.name === `${pre}${n}`) || skipped.some((r) => r.name === `${pre}${n}`)) n++;
  return `${pre}${n}`;
}

/** Module, die der Assistent für dieses Board anbietet (Familie passt, Netz-Module nur mit Netz). */
export function assistModules(family: string, ctx: Pick<IoContext, 'net' | 'lora'>): ModuleDef[] {
  return MODULES.filter((m) => {
    if (m.own || m.features?.includes('extonly')) return false;
    if (m.esp32Only && !family.startsWith('esp32')) return false;
    if (m.families && !m.families.includes(family)) return false;
    if (m.check === 'net') return !!ctx.net && !ctx.lora;
    return true;
  });
}

/** Reihenfolge der Zuteilung: Busse zuerst, dann was wenige passende Pins hat, zuletzt einfache GPIO. */
function rank(m: ModuleDef): number {
  if (m.i2c) return 0;
  if (m.uart) return 1;
  if (m.check === 'kind') return m.pins.some((p) => p.need === 'adc') ? 3 : 2;
  if (m.check === 'net') return 6;
  if (m.pins[0]?.need === 'adc') return 3;
  if (m.check === 'sensor') return 4;
  return 5;
}

const errs = (items: IoItem[], ctx: IoContext, row: number) => checkIo(items, ctx).filter((x) => x.level === 'error' && (x.row === row || x.row === -1));

/**
 * Pins für die gewählten Module vorschlagen. existing (Profil-Zeilen) bleibt, wie es ist.
 * ctx: wie ioContext() des neuen Geräts (Board mit Profil, Netzwerk, ha).
 */
export function assignPins(picks: AssistPick[], ctx: IoContext, existing: IoItem[] = []): AssistResult {
  const b = ctx.board;
  const rows: IoItem[] = existing.map((r) => ({ ...r }));
  const skipped: AssistResult['skipped'] = [];
  if (!b) {
    for (const p of picks) for (let i = 0; i < p.count; i++) skipped.push({ type: p.type, name: '', reason: tr('There is no pin data for this board yet') });
    return { io: rows, skipped };
  }
  const offered = new Set(assistModules(b.family, ctx).map((m) => m.id));
  // Wunschliste in fester Reihenfolge (Rang, dann Reihenfolge der Module), Anzahl begrenzt
  const want: ModuleDef[] = [];
  const order = MODULES.map((m) => m.id);
  const sorted = [...picks].filter((p) => moduleOf(p.type)).sort((x, y) => rank(moduleOf(x.type)!) - rank(moduleOf(y.type)!) || order.indexOf(x.type) - order.indexOf(y.type));
  for (const p of sorted) {
    const m = moduleOf(p.type)!;
    const n = Math.max(0, Math.min(ASSIST_MAX_EACH, Math.floor(Number(p.count) || 0)));
    for (let i = 0; i < n; i++) {
      if (!offered.has(m.id)) skipped.push({ type: m.id, name: '', reason: tr('{type} does not work on this board ({board})', { type: m.text, board: b.title }) });
      else if (want.length >= ASSIST_MAX_ROWS) skipped.push({ type: m.id, name: '', reason: tr('At most {n} rows at once – add more in the pin table', { n: ASSIST_MAX_ROWS }) });
      else want.push(m);
    }
  }

  // Pins, die ein neuer Pin nie sein darf (Vorsicht-Pins, Board/Profil, schon belegt)
  const used = (g: number) => rows.some((r) => rowPins(r).some((x) => x.gpio === g));
  // Board mit Bild: nur Pins, die auf der Stiftleiste liegen (sonst nicht verdrahtbar – Heltec V3 ohne Profil: GPIO8, 12–18)
  const lay = b.layouts[0];
  const header = lay ? new Set([...lay.left, ...lay.right, ...(lay.leftIn ?? []), ...(lay.rightIn ?? [])].flatMap((x) => (x.kind === 'gpio' && x.gpio !== undefined ? [x.gpio] : []))) : null;
  const shown = (p: BoardPin) => !header || header.has(p.gpio);
  const clean = (p: BoardPin) => !p.error && !p.strap && !p.warn && !p.onboard && !p.fixed && !p.absent && shown(p);
  const capOk = (p: BoardPin, need: string, cap?: string) => {
    if (need === 'adc') return !!p.adc && !(p.adc2 && ctx.wifi);
    if (need === 'i2c') return p.caps.includes('in') && p.caps.includes('out') && p.caps.includes('pu');
    if (!p.caps.includes(need)) return false;
    return !cap || p.caps.includes(cap);
  };
  // Einfache Pins zuerst: keine ADC-Fähigkeit und keine Standard-Bus-Belegung verbrauchen, wenn es anders geht
  // N2: die Standard-I2C-Pins (Wire SDA/SCL) sind teurer als ADC-/SPI-Pins – sie bleiben für I2C-Module frei
  const wire = (p: BoardPin) => !!p.bus && /^Wire\d* /.test(p.bus);
  const cost = (p: BoardPin, need: string) => (p.adc && need !== 'adc' ? 2 : 0) + (p.bus ? 1 : 0) + (wire(p) && need !== 'i2c' ? 3 : 0);
  const candidates = (need: string, cap?: string) =>
    b.pins
      .filter((p) => clean(p) && capOk(p, need, cap) && !used(p.gpio))
      .sort((x, y) => cost(x, need) - cost(y, need) || x.gpio - y.gpio)
      .map((p) => p.gpio);

  /** Zeile übernehmen, wenn sie keinen Fehler bringt; unter mehreren die mit den wenigsten Hinweisen. */
  const tryRows = (opts: IoItem[]): IoItem | null => {
    let best: IoItem | null = null;
    let bestW = Infinity;
    const before = checkIo(rows, ctx).filter((x) => x.level === 'error').length;
    for (const it of opts) {
      const all = [...rows, it];
      const iss = checkIo(all, ctx);
      // keine Fehler an der neuen Zeile, und keine neuen an vorhandenen Zeilen
      if (iss.some((x) => x.level === 'error' && x.row === all.length - 1)) continue;
      if (iss.filter((x) => x.level === 'error').length > before) continue;
      const w = iss.filter((x) => x.level === 'warn' && x.row === all.length - 1).length;
      if (w < bestW) {
        best = it;
        bestW = w;
        if (w === 0) break;
      }
    }
    return best;
  };

  for (const m of want) {
    const name = uniqueName(m.id, rows, skipped);
    const base: IoItem = { name, type: m.id, pin: 0, ...(m.ha ? { ha: true } : {}) };
    // Pins, die belegt werden: Haupt-Pin, I2C-Paar, Pflicht-Zusatzpins (optionale bleiben leer)
    const specs = m.pins.filter((s) => s.key === 'pin' || s.share === 'i2c' || s.required);
    const extras = specs.filter((s) => s.key !== 'pin' && s.share !== 'i2c');
    const opts: IoItem[] = [];
    /** Zusatzpins der Reihe nach mit den ersten freien passenden Pins belegen (ohne die schon gewählten). */
    const withExtras = (it: IoItem, taken: number[]): IoItem | null => {
      const out: IoItem = { ...it, ...(it.pins ? { pins: { ...it.pins } } : {}) };
      const t = [...taken];
      for (const s of extras) {
        // SPI-Display: Hardware-SPI-Pins des Boards bevorzugen
        const pref = s.key === 'pins.sclk' ? b.spi?.sck : s.key === 'pins.mosi' ? b.spi?.mosi : undefined;
        const list = candidates(s.need, s.cap).filter((g) => !t.includes(g));
        const g = pref !== undefined && list.includes(pref) ? pref : list[0];
        if (g === undefined) return null;
        t.push(g);
        if (s.key === 'pin2') out.pin2 = g;
        else out.pins = { ...(out.pins ?? {}), [s.key.slice(5)]: g };
      }
      return out;
    };

    if (m.check === 'net') {
      const { pin: _p, ...rest } = base;
      const it = rest as IoItem;
      if (!errs([...rows, it], ctx, rows.length).length) rows.push(it);
      else skipped.push({ type: m.id, name, reason: errs([...rows, it], ctx, rows.length)[0].text });
      continue;
    }
    if (m.i2c) {
      // vorhandenen I2C-Bus der Tabelle mitbenutzen, sonst Standard-Pins des Boards, sonst freie Paare
      const bus = rows.find((r) => moduleOf(r.type)?.i2c && r.pin2 !== undefined && !r.exp);
      const pairs: [number, number][] = [];
      if (bus) pairs.push([bus.pin, bus.pin2!]);
      else {
        const sda = b.pins.find((p) => p.bus?.startsWith('Wire SDA'));
        const scl = b.pins.find((p) => p.bus?.startsWith('Wire SCL'));
        const okDef = (p?: BoardPin) => !!p && !p.error && !p.fixed && !p.absent && !p.onboard && shown(p) && !used(p.gpio) && capOk(p, 'i2c');
        if (okDef(sda) && okDef(scl)) pairs.push([sda!.gpio, scl!.gpio]);
        const c = candidates('i2c');
        // RP2040/RP2350: SDA gerade, SCL = SDA + 1 (gleicher Controller); sonst die nächsten zwei freien
        for (const g of c) if (g % 2 === 0 && c.includes(g + 1)) pairs.push([g, g + 1]);
        for (let i = 0; i + 1 < c.length; i++) pairs.push([c[i], c[i + 1]]);
      }
      const addrs = I2C_ADDR[m.id] ?? [];
      for (const [sda, scl] of pairs) {
        const taken = rows.filter((r) => moduleOf(r.type)?.i2c && r.pin === sda && r.pin2 === scl).map((r) => r.address ?? I2C_ADDR[r.type]![0]);
        const a = addrs.find((x) => !taken.includes(x));
        if (a === undefined) continue;
        const it = withExtras({ ...base, pin: sda, pin2: scl, ...(a !== addrs[0] ? { address: a } : {}) }, [sda, scl]);
        if (it) opts.push(it);
      }
      const ok = tryRows(opts);
      if (ok) rows.push(ok);
      else
        skipped.push({
          type: m.id,
          name,
          reason: addrs.every((a) => rows.some((r) => moduleOf(r.type)?.i2c && (r.address ?? I2C_ADDR[r.type]![0]) === a)) ? tr('All I2C addresses of this module are already used on the bus') : tr('No free I2C pins on this board'),
        });
      continue;
    }
    if (m.id === 'ds18b20') {
      // weitere Fühler an denselben 1-Wire-Pin (Nummer 1, 2 …)
      const same = rows.filter((r) => r.type === 'ds18b20');
      if (same.length) {
        const idx = Math.max(...same.filter((r) => r.pin === same[0].pin).map((r) => r.index ?? 0)) + 1;
        const it = tryRows([{ ...base, pin: same[0].pin, index: idx }]);
        if (it) {
          rows.push(it);
          continue;
        }
      }
    }
    if (m.uart) {
      const rxSpec = m.pins.find((s) => s.key === 'pin')!;
      const txSpec = m.pins.find((s) => s.key === 'pin2');
      const wantTx = !!txSpec?.required;
      // Bus-Module (Modbus RTU): zweites Gerät an denselben Bus
      if (m.uart.share) {
        const bus = rows.find((r) => r.type === m.id);
        if (bus) {
          const it = tryRows([{ ...base, pin: bus.pin, ...(bus.pin2 !== undefined ? { pin2: bus.pin2 } : {}), ...(bus.pins ? { pins: { ...bus.pins } } : {}) }]);
          if (it) {
            rows.push(it);
            continue;
          }
        }
      }
      const rx = candidates(rxSpec.need, rxSpec.cap);
      const tx = txSpec ? candidates(txSpec.need) : [];
      // RP2040/RP2350: Hardware-UART-Paare zuerst (TX gerade, RX = TX + 1)
      const rp = b.family === 'rp2040' || b.family === 'rp2350';
      const pairs: [number, number | undefined][] = [];
      if (rp) for (const r of rx) if (rpUartOf(r, false, b.family) >= 0 && tx.includes(r - 1) && rpUartOf(r - 1, true, b.family) === rpUartOf(r, false, b.family)) pairs.push([r, r - 1]);
      for (const r of rx) {
        if (!wantTx) pairs.push([r, undefined]);
        else for (const t of tx.filter((g) => g !== r).slice(0, 3)) pairs.push([r, t]);
      }
      for (const [r, t] of pairs.slice(0, 40)) {
        const it = withExtras({ ...base, pin: r, ...(t !== undefined ? { pin2: t } : {}) }, t !== undefined ? [r, t] : [r]);
        if (it) opts.push(it);
      }
      const ok = tryRows(opts);
      if (ok) rows.push(ok);
      else skipped.push({ type: m.id, name, reason: firstReason(opts, rows, ctx) ?? tr('No free pin without conflicts for {type} – choose one by hand in the pin table', { type: m.text }) });
      continue;
    }
    // übrige: Haupt-Pin der Reihe nach, Zusatzpins dazu
    const main = specs[0];
    for (const g of candidates(main.need, main.cap).slice(0, 40)) {
      const it = withExtras({ ...base, pin: g }, [g]);
      if (it) opts.push(it);
    }
    const ok = tryRows(opts);
    if (ok) rows.push(ok);
    else skipped.push({ type: m.id, name, reason: firstReason(opts, rows, ctx) ?? tr('No free pin without conflicts for {type} – choose one by hand in the pin table', { type: m.text }) });
  }
  return { io: rows, skipped };
}

/** Gemeinsamer Grund aller Versuche (z. B. „kein UART mehr frei“); sonst undefined = allgemeiner Text */
function firstReason(opts: IoItem[], rows: IoItem[], ctx: IoContext): string | undefined {
  if (!opts.length) return undefined;
  const per = opts.map((it) => errs([...rows, it], ctx, rows.length));
  const code = per[0][0]?.code;
  return code && per.every((e) => e.some((x) => x.code === code)) && ['uart', 'family', 'esp32only', 'nonet'].includes(code) ? per[0].find((x) => x.code === code)!.text : undefined;
}
