// SPDX-FileCopyrightText: 2026 SkaFUU
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allLayouts, boardPins } from '../src/io.js';
import { boardSvg } from '../../web/src/lib/pinsvg.js';

const layouts = allLayouts();

test('Board-Bilder: es gibt welche, jede Board-ID nur einmal Vorgabe', () => {
  assert.ok(layouts.length >= 8);
  for (const { layout } of layouts) assert.ok(Object.keys(layout.boards).length, `${layout.id}: für welches Board?`);
});

for (const { family, chip, layout } of layouts) {
  test(`Board-Bild ${family}/${layout.id}: jeder nutzbare Pin genau einmal, Aufdruck wie in der Pin-Datei`, () => {
    for (const boardId of Object.keys(layout.boards)) {
      const b = boardPins(chip, boardId)!;
      assert.ok(b.layouts.some((l) => l.id === layout.id), `${boardId} zeigt ${layout.id} nicht`);
      const l = b.layouts.find((x) => x.id === layout.id)!;
      const all = [...l.left, ...l.right];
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
    }
  });

  test(`Board-Bild ${family}/${layout.id}: SVG hat jeden GPIO genau einmal anklickbar`, () => {
    const b = boardPins(chip, Object.keys(layout.boards)[0])!;
    const svg = boardSvg(layout, b.pins, { interactive: true, marks: { [b.pins[0].gpio]: { name: 'TEST<&>', level: 'ok' } } });
    const ids = [...svg.matchAll(/data-gpio="(\d+)"/g)].map((m) => Number(m[1]));
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, [...layout.left, ...layout.right].filter((p) => p.kind === 'gpio').length);
    assert.ok(!svg.includes('TEST<&>'), 'Namen werden maskiert');
    // Handy: schmale Fassung passt ohne Seitenspalten in 390 px Breite bei lesbarer Schrift (Faktor ≥ 0,8)
    const w = Number(/viewBox="0 0 (\d+)/.exec(boardSvg(layout, b.pins, { compact: true }))![1]);
    assert.ok(358 / w >= 0.8, `${layout.id}: ${w} px breit`);
  });
}

test('Board ohne Bild: Vorschlag „Board genauer wählen“ aus derselben Familie', () => {
  const c3 = boardPins('esp32c3', 'esp32c3')!;
  assert.equal(c3.layouts.length, 0);
  assert.ok(c3.suggest.some((s) => s.board === 'nologo_esp32c3_super_mini'));
  const e32 = boardPins('esp32', 'esp32')!;
  assert.deepEqual(e32.layouts.map((l) => l.id), ['devkitc38', 'devkit30']);
  assert.equal(e32.suggest.length, 0);
  const d1 = boardPins('esp8266', 'd1_mini')!;
  assert.deepEqual(d1.layouts[0].left.map((p) => p.silk), ['RST', 'A0', 'D0', 'D5', 'D6', 'D7', 'D8', '3V3']);
});
