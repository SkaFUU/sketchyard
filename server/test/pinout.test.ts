// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allLayouts, boardPins } from '../src/io.js';
import { boardSvg, pinFunctions } from '../../web/src/lib/pinsvg.js';

const layouts = allLayouts();

test('Board-Bilder: es gibt welche, jede Board-ID nur einmal Vorgabe', () => {
  assert.ok(layouts.length >= 8);
  for (const { layout } of layouts) assert.ok(Object.keys(layout.boards).length, `${layout.id}: für welches Board?`);
});

for (const { family, chip, layout } of layouts) {
  test(`Board-Bild ${family}/${layout.id}: jeder nutzbare Pin genau einmal, Aufdruck wie in der Pin-Datei`, () => {
    for (const boardId of Object.keys(layout.boards)) {
      const b = boardPins(chip, boardId, {}, layout.id)!;
      assert.ok(b.layouts.some((l) => l.id === layout.id), `${boardId} zeigt ${layout.id} nicht`);
      const l = b.layouts.find((x) => x.id === layout.id)!;
      const all = [...l.left, ...l.right, ...(l.leftIn ?? []), ...(l.rightIn ?? [])];
      const gpios = all.filter((p) => p.kind === 'gpio').map((p) => p.gpio!);
      // kein Pin doppelt
      const dup = gpios.filter((g, i) => gpios.indexOf(g) !== i);
      assert.deepEqual(dup, [], `${boardId}: doppelt ${dup}`);
      // nur Pins, die es im Chip gibt
      for (const g of gpios) assert.ok(b.pins.some((p) => p.gpio === g), `${boardId}: GPIO${g} gibt es nicht`);
      // jeder nutzbare Pin hat eine Position (oder einen Grund, warum er nicht an der Leiste liegt)
      for (const p of b.pins.filter((x) => !x.error)) assert.ok(gpios.includes(p.gpio) || l.absent[p.gpio], `${boardId}: GPIO${p.gpio} hat keine Position`);
      // Aufdruck = Beschriftung der Pin-Datei (D1, TX …), wo die Datei eine hat
      for (const lp of all.filter((x) => x.kind === 'gpio')) {
        const lab = b.pins.find((p) => p.gpio === lp.gpio)!.label;
        const m = /^(.+) \(GPIO\d+\)$/.exec(lab);
        if (m) assert.equal(lp.silk, m[1], `${boardId}: GPIO${lp.gpio} Aufdruck`);
        assert.ok(lp.silk.length > 0 && lp.silk.length <= 8, `${boardId}: Aufdruck „${lp.silk}“`);
      }
      // beide Seiten etwa gleich lang (Stiftleisten)
      assert.ok(Math.abs(l.left.length - l.right.length) <= 1, `${boardId}: Leisten ${l.left.length}/${l.right.length}`);
      // doppelte Leiste: beide inneren Reihen gleich lang wie die äußeren
      if (l.leftIn || l.rightIn) assert.deepEqual([l.leftIn?.length, l.rightIn?.length], [l.left.length, l.right.length], `${boardId}: innere Reihen`);
    }
  });

  test(`Board-Bild ${family}/${layout.id}: SVG hat jeden GPIO genau einmal anklickbar`, () => {
    const b = boardPins(chip, Object.keys(layout.boards)[0], {}, layout.id)!;
    const svg = boardSvg(layout, b.pins, { interactive: true, marks: { [b.pins[0].gpio]: { name: 'TEST<&>', level: 'ok' } } });
    const ids = [...svg.matchAll(/data-gpio="(\d+)"/g)].map((m) => Number(m[1]));
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, [...layout.left, ...layout.right, ...(layout.leftIn ?? []), ...(layout.rightIn ?? [])].filter((p) => p.kind === 'gpio').length);
    assert.ok(!svg.includes('TEST<&>'), 'Namen werden maskiert');
    // Handy: schmale Fassung passt ohne Seitenspalten in 390 px Breite bei lesbarer Schrift (Faktor ≥ 0,8)
    const w = Number(/viewBox="0 0 (\d+)/.exec(boardSvg(layout, b.pins, { compact: true }))![1]);
    assert.ok(358 / w >= 0.8, `${layout.id}: ${w} px breit`);
  });
}

test('Funktionsspalte: gesperrte Pins (Flash 6–11) ohne PWM/in', () => {
  const b = boardPins('esp32', 'esp32')!;
  for (const g of [6, 7, 8, 9, 10, 11]) assert.equal(pinFunctions(b.pins.find((p) => p.gpio === g)!), '', `GPIO${g}`);
  assert.equal(pinFunctions(b.pins.find((p) => p.gpio === 4)!), 'ADC2_0 · PWM');
});

test('Board ohne Bild: Vorschlag „Board genauer wählen“ aus derselben Familie', () => {
  const c3 = boardPins('esp32c3', 'esp32c3')!;
  assert.equal(c3.layouts.length, 0);
  assert.ok(c3.suggest.some((s) => s.board === 'nologo_esp32c3_super_mini'));
  const e32 = boardPins('esp32', 'esp32')!;
  assert.deepEqual(e32.layouts.map((l) => l.id), ['devkitc38', 'devkit30']);
  assert.equal(e32.suggest.length, 0);
  // ESP-01-Bild nur mit Hardware-Profil, nicht für jedes generische ESP8266-Modul
  const gen = boardPins('esp8266', 'generic')!;
  assert.ok(!gen.layouts.some((l) => l.id === 'esp01'));
  assert.ok(!gen.suggest.some((s) => s.board === 'generic'));
  assert.deepEqual(boardPins('esp8266', 'generic', {}, 'esp01')!.layouts.map((l) => l.id), ['esp01']);
  const d1 = boardPins('esp8266', 'd1_mini')!;
  assert.deepEqual(d1.layouts[0].left.map((p) => p.silk), ['RST', 'A0', 'D0', 'D5', 'D6', 'D7', 'D8', '3V3']);
});

/**
 * Soll-Belegung je Board, Ansicht von oben (Bauteilseite zum Betrachter), Ausrichtung wie in der
 * Quelle der Pin-Datei: links/rechts jeweils von oben nach unten, als Aufdruck. Eine Änderung an
 * der Pin-Datei muss hier bewusst mitgezogen werden (A14-3: SuperMini war gespiegelt).
 */
const SOLL: Record<string, { view: string; left: string; right: string; leftIn?: string; rightIn?: string }> = {
  // D1 Mini ESP32: innere Reihen = ESP8266-D1-mini (gleiche Lage), äußere Reihen = zusätzliche GPIOs
  d1mini32: {
    view: 'antenna top, USB bottom, outer + inner rows',
    left: 'GND NC SVN IO35 IO33 IO34 IO14 NC SD2 CMD',
    leftIn: 'RST SVP D0 D5 D6 D7 D8 3V3 IO13 SD3',
    rightIn: 'TX RX D1 D2 D3 D4 GND 5V IO15 SD0',
    right: 'GND IO27 IO25 IO32 IO12 IO4 IO0 IO2 SD1 CLK',
  },
  devkitc38: { view: 'antenna top', left: '3V3 EN VP VN 34 35 32 33 25 26 27 14 12 GND 13 SD2 SD3 CMD 5V', right: 'GND 23 22 TX RX 21 GND 19 18 5 17 16 4 0 2 15 SD1 SD0 CLK' },
  devkit30: { view: 'antenna top', left: 'EN VP VN D34 D35 D32 D33 D25 D26 D27 D14 D12 D13 GND VIN', right: 'D23 D22 TX0 RX0 D21 D19 D18 D5 TX2 RX2 D4 D2 D15 GND 3V3' },
  supermini: { view: 'USB-C top (checked on a real board)', left: '5 6 7 8 9 10 20 21', right: '5V GND 3V3 4 3 2 1 0' },
  d1mini: { view: 'antenna top, USB bottom', left: 'RST A0 D0 D5 D6 D7 D8 3V3', right: 'TX RX D1 D2 D3 D4 GND 5V' },
  nodemcu: { view: 'antenna top, USB bottom', left: 'A0 RSV/G RSV/VU SD3 SD2 SD1 CMD SD0 CLK GND 3V3 EN RST GND VIN', right: 'D0 D1 D2 D3 D4 3V3 GND D5 D6 D7 D8 RX TX GND 3V3' },
  pico: { view: 'USB top', left: 'GP0 GP1 GND GP2 GP3 GP4 GP5 GND GP6 GP7 GP8 GP9 GND GP10 GP11 GP12 GP13 GND GP14 GP15', right: 'VBUS VSYS GND 3V3_EN 3V3 ADC_VREF GP28 AGND GP27 GP26 RUN GP22 GND GP21 GP20 GP19 GP18 GND GP17 GP16' },
  devkitc1: { view: 'antenna top, USB bottom', left: '3V3 3V3 RST 4 5 6 7 15 16 17 18 8 3 46 9 10 11 12 13 14 5V GND', right: 'GND TX RX 1 2 42 41 40 39 38 37 36 35 0 45 48 47 21 20 19 GND GND' },
  // ESP-01: 2×4-Leiste als zwei Spalten, Paare nebeneinander (TX–GND, CH_PD–IO2, RST–IO0, 3V3–RX); Ausrichtung prüft E1 am echten Modul
  esp01: { view: 'antenna top, header rows as columns', left: 'TX CH_PD RST 3V3', right: 'GND IO2 IO0 RX' },
  nano: { view: 'USB top, checked on a real board: D13 top left, D12 top right', left: 'D13 3V3 AREF A0 A1 A2 A3 A4 A5 A6 A7 5V RST GND VIN', right: 'D12 D11 D10 D9 D8 D7 D6 D5 D4 D3 D2 GND RST RX0 TX1' },
  // Heltec (Herstellerunterlagen): | = Lücke zwischen zwei Stiftleisten
  'heltec-lora32-v3': { view: 'antenna top, USB-C bottom', left: '7 6 5 4 3 2 1 38 39 40 41 42 45 46 37 3V3 3V3 GND', right: '19 20 21 26 48 47 33 34 35 36 0 RST 43 44 Ve Ve 5V GND' },
  'heltec-tracker': { view: 'USB-C top', left: '5V GND 3V3 GND 3V3 GND Vext GND | RST 0 1 2 3 19 20 21 26 48 47 33 34 35 36 37', right: '18 17 16 15 7 6 5 4 | 46 45 44 43 14 13 12 11 10 9 8 40 41 42 39 38' },
};
SOLL['pico-w5500'] = SOLL.pico;
SOLL.pico2 = SOLL.pico;
SOLL['pico2-w5500'] = SOLL.pico;

test('Board-Bilder: Prüfstufe je Bild (echtes Board / Wokwi-Abgleich / Herstellerunterlagen) und in der Quelle genannt', () => {
  const level = Object.fromEntries(layouts.map((x) => [x.layout.id, x.layout.checked]));
  assert.deepEqual(level, {
    nano: 'real', nodemcu: 'real', 'pico2-w5500': 'real', supermini: 'real',
    pico: 'wokwi', 'pico-w5500': 'wokwi', pico2: 'wokwi', devkitc38: 'wokwi', devkitc1: 'wokwi', devkit30: 'wokwi',
    d1mini: 'docs', d1mini32: 'docs', esp01: 'docs', 'heltec-lora32-v3': 'docs', 'heltec-tracker': 'docs',
  });
  for (const { layout } of layouts) {
    if (layout.checked === 'real') assert.match(layout.source, /real board/, `${layout.id}: Quelle nennt die Prüfung`);
    if (layout.checked === 'wokwi') assert.match(layout.source, /cross-checked with (Wokwi|wokwi-elements)/, `${layout.id}: Quelle nennt den Abgleich`);
  }
});

test('Board-Bilder: Belegung links/rechts von oben wie festgelegt (Ansicht von oben)', () => {
  assert.deepEqual(Object.keys(SOLL).sort(), layouts.map((x) => x.layout.id).sort(), 'jedes Board braucht eine Soll-Belegung');
  for (const { chip, layout } of layouts) {
    const l = boardPins(chip, Object.keys(layout.boards)[0], {}, layout.id)!.layouts.find((x) => x.id === layout.id)!;
    const s = SOLL[layout.id];
    const silk = (p: { kind: string; silk: string }) => (p.kind === 'gap' ? '|' : p.silk);
    assert.equal(l.left.map(silk).join(' '), s.left, `${layout.id} links (${s.view})`);
    assert.equal(l.right.map(silk).join(' '), s.right, `${layout.id} rechts (${s.view})`);
    assert.equal(l.leftIn?.map(silk).join(' '), s.leftIn, `${layout.id} links innen (${s.view})`);
    assert.equal(l.rightIn?.map(silk).join(' '), s.rightIn, `${layout.id} rechts innen (${s.view})`);
    assert.match(layout.source, /top view/, `${layout.id}: Quelle nennt die Ansicht`);
  }
});