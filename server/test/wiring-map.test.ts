// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * A35 Teil 2 – Schaltplan aus der Pin-Tabelle. Golden-Test: für jede Runde r1–r20 ergeben die
 * passenden Pin-Tabellen-Zeilen genau die Bauteile und Drähte der Runde (soweit es dafür eine Regel gibt).
 * Dazu: Assistenten-Vorschlag auf jedem Board mit Bild → Plan ohne Fehler; Namen werden escaped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardPins, knownBoards, type IoContext, type IoItem } from '../src/io.js';
import { assignPins, assistModules } from '../src/assign.js';
import { withLang } from '../src/i18n.js';
import { ioToRound } from '../src/wiring/map.js';
import { wiringMissingPage, wiringPage } from '../src/wiring/page.js';
import { esc, loadCatalog, resolve, STATIC_CSP, type Round } from '../src/wiring/wiring.js';

const rounds = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'wiring', 'rounds');
const cat = loadCatalog();
const R = (id: string) => JSON.parse(fs.readFileSync(path.join(rounds, `${id}.json`), 'utf8')) as Round;
const row = (name: string, type: string, pin: number, more: Partial<IoItem> = {}): IoItem => ({ name, type, pin, ...more });

/** Draht ohne Bauteil-IDs: „typ.PIN“ bzw. Board-Pin, beide Enden sortiert – IDs und Reihenfolge sind egal */
function canon(r: Round, keep?: Set<string>): string[] {
  const type = new Map(r.parts.map((p) => [p.id, p.type]));
  const out: string[] = [];
  for (const w of r.wires) {
    // Trennung wie in resolve: an dem „-“, an dem beide Seiten gelten
    const ok = (s: string) => {
      const d = s.indexOf('.');
      if (d > 0 && type.has(s.slice(0, d))) return cat[type.get(s.slice(0, d))!].pins.some((x) => x.n === s.slice(d + 1));
      return /^[A-Za-z0-9+]+$/.test(s);
    };
    const at = [...w.matchAll(/-/g)].map((m) => m.index!).find((k) => ok(w.slice(0, k)) && ok(w.slice(k + 1)));
    assert.ok(at !== undefined, `${r.id}: wire ${w}`);
    const ends = [w.slice(0, at), w.slice(at + 1)];
    if (keep && ends.some((e) => e.includes('.') && type.has(e.split('.')[0]) && !keep.has(e.split('.')[0]))) continue;
    out.push(ends.map((e) => (e.includes('.') && type.has(e.split('.')[0]) ? `${type.get(e.split('.')[0])}.${e.slice(e.indexOf('.') + 1)}` : e)).sort().join(' ~ '));
  }
  return out.sort();
}
const partSig = (r: Round, keep?: Set<string>) =>
  r.parts.filter((p) => !keep || keep.has(p.id)).map((p) => [p.type, p.addr, p.r, p.r1, p.r2].map((x) => x ?? '').join('|')).sort();

/** Pin-Tabelle je Runde (so wie sie der Tester eingetragen hat) und welche Bauteile der Runde sie abdeckt */
const GOLDEN: { id: string; io: IoItem[]; cover?: string[]; skipped?: number }[] = [
  { id: 'r1-c3-i2c', io: [row('BME', 'bme280', 8, { pin2: 9, address: 0x76 })], cover: ['bme'] },
  { id: 'r2-c3-sr04-dht', io: [row('KLIMA', 'dht22', 10)], cover: ['klima', 'pu'] },
  { id: 'r3-nodemcu-acs712', io: [row('STROM', 'analog', 17)], cover: [], skipped: 1 },
  { id: 'r4-nodemcu-gps', io: [row('GPS', 'gnss', 14, { pin2: 12 })] },
  { id: 'r5-pico2-gps', io: [row('GPS', 'gnss', 1, { pin2: 0 })] },
  { id: 'r6-c3-gps', io: [row('GPS', 'gnss', 20, { pin2: 21 })] },
  {
    id: 'r7-nodemcu-pcf8574',
    io: [row('EXP', 'pcf8574', 4, { pin2: 5, address: 0x20, pins: { int: 14 } }), row('LED', 'output', 0, { exp: 'EXP' }), row('TASTER', 'button', 3, { exp: 'EXP' })],
  },
  { id: 'r8-esp32-lcd', io: [row('LCD', 'lcd', 21, { pin2: 22, address: 0x27 })] },
  { id: 'r9-c3-hx711', io: [row('SCALE', 'hx711', 4, { pin2: 5 })] },
  { id: 'r10-c3-dfplayer', io: [row('MP3', 'dfplayer', 6, { pin2: 7, pins: { busy: 3 } }), row('TASTER', 'button', 10)] },
  { id: 'r11-esp32-modbus-rtu', io: [row('RS485', 'modbus_rtu', 26, { pin2: 25, pins: { de: 27 } })] },
  { id: 'r13-d1mini32-ld2410', io: [row('RADAR', 'ld2410', 16, { pin2: 17, pins: { out: 18 } })] },
  // r14–r16: „Relais als LED“ = Ausgang aktiv high (GPIO → 330 Ω → LED → GND)
  {
    id: 'r14-c3-assistent',
    io: [row('DISPLAY1', 'ssd1306', 6, { pin2: 7, address: 0x3c }), row('TEMP1', 'ds18b20', 10), row('BUTTON1', 'button', 0), row('RELAY1', 'output', 1, { active: 'high' })],
  },
  {
    id: 'r15-d1mini32-assistent',
    io: [row('TEMP1', 'bme280', 21, { pin2: 22, address: 0x76 }), row('TEMP2', 'ds18b20', 16), row('BUTTON1', 'button', 17), row('RELAY1', 'output', 18, { active: 'high' })],
  },
  {
    id: 'r16-pico2-assistent',
    io: [row('TEMP1', 'bme280', 4, { pin2: 5, address: 0x76 }), row('TEMP2', 'ds18b20', 2), row('BUTTON1', 'button', 3), row('RELAY1', 'output', 6, { active: 'high' })],
  },
  // r17/r18: Beispiel „Wetterstation“ (A35 Teil 3) – BME280 + LCD am selben Bus, LCD über Pegelwandler
  { id: 'r17-d1mini32-wetter', io: [row('WEATHER', 'bme280', 21, { pin2: 22, address: 0x76 }), row('LCD', 'lcd', 21, { pin2: 22, address: 0x27 })] },
  { id: 'r18-c3-wetter', io: [row('WEATHER', 'bme280', 6, { pin2: 7, address: 0x76 }), row('LCD', 'lcd', 6, { pin2: 7, address: 0x27 })] },
  // r19/r20: Beispiel „Präsenzmelder“ – LD2410C mit OUT + Relaismodul an 5 V
  { id: 'r19-d1mini32-praesenz', io: [row('RADAR', 'ld2410', 26, { pin2: 25, pins: { out: 27 } }), row('LIGHT', 'relay', 4, { active: 'low' })] },
  { id: 'r20-c3-praesenz', io: [row('RADAR', 'ld2410', 6, { pin2: 7, pins: { out: 5 } }), row('LIGHT', 'relay', 10, { active: 'low' })] },
];

test('Golden r1–r20: Pin-Tabelle → genau die Bauteile und Drähte der Runde', () => {
  const files = fs.readdirSync(rounds).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  assert.deepEqual(GOLDEN.map((g) => g.id).sort(), files.sort(), 'jede Runde hat einen Golden-Fall');
  for (const g of GOLDEN) {
    const want = R(g.id);
    const bp = boardPins(want.board, want.variant)!;
    const { round, skipped } = ioToRound(g.io, cat, bp, { id: g.id, title: g.id, chip: want.board, variant: want.variant });
    const keep = g.cover ? new Set(g.cover) : undefined;
    assert.deepEqual(canon(round), canon(want, keep), `${g.id}: Drähte`);
    assert.deepEqual(partSig(round), partSig(want, keep), `${g.id}: Bauteile`);
    assert.equal(skipped.length, g.skipped ?? 0, `${g.id}: ${JSON.stringify(skipped)}`);
    if (round.parts.length) {
      const res = resolve(round, cat, bp);
      assert.deepEqual(res.issues.filter((i) => i.level === 'error').map((i) => i.text), [], g.id);
    }
  }
});

test('Relais → Relaismodul an 5 V (nicht HW-geprüft markiert); ohne 5-V-Pin an 3V3', () => {
  const want = R('r14-c3-assistent');
  const bp = boardPins(want.board, want.variant)!;
  const { round } = ioToRound([row('PUMP', 'relay', 1)], cat, bp, { id: 'x', title: 'x', chip: want.board, variant: want.variant });
  assert.deepEqual(round.wires, ['pump.IN-1', 'pump.VCC-5V', 'pump.GND-GND']);
  assert.ok(!cat.relay_module.hw);
  const html = wiringPage({ device: 'x', items: [row('PUMP', 'relay', 1)], chip: want.board, variant: want.variant, board: bp, errors: [] });
  assert.match(html, /Noch nicht an echter Hardware geprüft: Relaismodul/);
  // aktiv low (Standard): LED von 3V3 über 330 Ω zum Pin
  const lo = ioToRound([row('L', 'output', 1)], cat, bp, { id: 'x', title: 'x', chip: want.board, variant: want.variant });
  assert.deepEqual(lo.round.wires, ['l_r.1-3V3', 'l_r.2-l.A', 'l.K-1']);
});

/** Kontext wie in assign.test.ts (Anlegen mit Vorlage) */
function ctxFor(family: string, chip: string, board: string): IoContext {
  const pins = boardPins(chip, board);
  const esp = family.startsWith('esp');
  const rp = family.startsWith('rp');
  const picoW = /^rpipico2?w$/.test(board);
  return { board: pins, wifi: (esp && board !== 'wt32-eth01') || picoW, net: esp || rp, lora: false, ha: esp || rp, ...(rp && !picoW ? { ethernetCs: 17 } : {}) };
}

test('Assistent-Vorschlag auf jedem Board mit Bild: jedes Modul einzeln und alle zusammen → Plan ohne Fehler', () => {
  let n = 0;
  for (const { family, chip, board } of knownBoards()) {
    const ctx = ctxFor(family, chip, board);
    const bp = ctx.board;
    if (!bp?.layouts[0]) continue;
    const mods = assistModules(family, ctx).map((m) => m.id);
    const sets = [...mods.map((m) => [{ type: m, count: 1 }]), mods.map((m) => ({ type: m, count: 1 }))];
    for (const picks of sets) {
      const { io } = assignPins(picks, ctx);
      const { round } = ioToRound(io, cat, bp, { id: 'a', title: 'a', chip, variant: board });
      if (!round.parts.length) continue;
      const res = resolve(round, cat, bp);
      const e = res.issues.filter((i) => i.level === 'error').map((i) => i.text);
      assert.deepEqual(e, [], `${family}/${board} ${picks.map((p) => p.type).join('+')}: ${JSON.stringify(round.wires)}`);
      n++;
    }
  }
  assert.ok(n > 20, `nur ${n} Pläne geprüft`);
});

test('Seite: Namen escaped, Fehler statt Plan, ohne Bild Drahtliste, Englisch, keine externen Quellen', () => {
  const want = R('r14-c3-assistent');
  const bp = boardPins(want.board, want.variant)!;
  const evil = '<script>alert(1)</script>';
  const items = [row('BTN', 'button', 0, { name: `B${evil}` }), row('LED', 'output', 1)];
  const base = { device: `dev${evil}`, items, chip: want.board, variant: want.variant, board: bp, errors: [] };
  const html = wiringPage(base);
  assert.ok(!html.includes(evil), 'Name nicht escaped');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal((html.match(/<script>/g) ?? []).length, 1, 'nur das eigene Skript');
  assert.doesNotMatch(html, /(src|href)="(https?:)?\/\//, 'externe Quelle');
  // checkIo-Fehler → nur die Liste mit Hinweis, auch escaped
  const err = wiringPage({ ...base, errors: [{ row: 0, level: 'error', code: 'x', text: `Pin doppelt ${evil}` }] });
  assert.match(err, /erst in der Pin-Tabelle beheben/);
  assert.match(err, /<li class="err"><b>B&lt;script&gt;/);
  assert.ok(!err.includes(evil));
  assert.doesNotMatch(err, /<svg/);
  // Board ohne Bild → Drahtliste
  const flat = wiringPage({ ...base, board: { ...bp, layouts: [] } });
  assert.match(flat, /kein Bild – hier die Drähte als Liste/);
  assert.match(flat, /<td>B&lt;script&gt;alert\(1\)&lt;\/script&gt; 1<\/td><td>GPIO0<\/td>/);
  assert.ok(!flat.includes(evil));
  // leer / keine Pin-Daten / nichts zeichenbar
  assert.match(wiringPage({ ...base, items: [] }), /Pin-Tabelle ist leer/);
  assert.match(wiringPage({ ...base, board: null }), /keine Pin-Daten/);
  assert.match(wiringPage({ ...base, items: [row('U', 'analog', 2)] }), /U \(analog\) ist nicht gezeichnet/);
  // Englisch
  const en = withLang('en', () => wiringPage({ ...base, device: 'dev' }));
  assert.match(en, /<html lang="en"/);
  assert.match(en, /<title>Wiring – dev \(/);
  assert.match(en, /Unplug the board from USB while wiring/);
  // statisch (Website-Galerie): kein Skript, kein Löschknopf, strenge CSP – auch Fehler- und Listenseiten
  const st = wiringPage({ ...base, static: true });
  assert.match(st, /<svg/);
  assert.doesNotMatch(st, /<script|id="clr"/);
  assert.ok(st.includes(`<meta http-equiv="Content-Security-Policy" content="${STATIC_CSP}">`));
  for (const p of [wiringPage({ ...base, static: true, errors: [{ row: 0, level: 'error', code: 'x', text: 'x' }] }), wiringPage({ ...base, static: true, board: { ...bp, layouts: [] } })])
    assert.ok(p.includes(STATIC_CSP) && !/<script/.test(p));
  assert.doesNotMatch(html, /Content-Security-Policy/, 'App-Seite unverändert ohne CSP');
});

test('Unbekanntes/defektes Gerät: kleine HTML-Seite de/en, Name escaped; esc() auch für einfache Anführungszeichen', () => {
  const de = wiringMissingPage(`x'"<script>alert(1)</script>`);
  assert.match(de, /<html lang="de"/);
  assert.match(de, /gibt es nicht oder seine Definition ist nicht lesbar/);
  assert.doesNotMatch(de, /<script>|alert\(1\)<\/|'/);
  assert.ok(de.includes('&#39;') && de.includes('&quot;') && de.includes('&lt;script&gt;'));
  const en = withLang('en', () => wiringMissingPage('dev'));
  assert.match(en, /<html lang="en"/);
  assert.match(en, /was not found or its definition cannot be read/);
  assert.equal(esc(`a'b"c<d>&`), 'a&#39;b&quot;c&lt;d&gt;&amp;');
});