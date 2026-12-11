// Aufschrift im Board-Bild: UART-Pins zeigen Richtung und Gegenstelle am Modul (Board-RX ← Modul-TX).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinLabel } from '../../web/src/lib/pinlabel.js';

const MODS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/modules');

test('pinLabel: UART mit Richtung und Gegenstelle, sonst Name + Rolle', () => {
  assert.equal(pinLabel('LD24101', 'RX'), '← LD24101 TX');
  assert.equal(pinLabel('LD24101', 'TX'), '→ LD24101 RX');
  assert.equal(pinLabel('LCD1', 'SDA'), 'LCD1 SDA');
  assert.equal(pinLabel('BAT', 'Ctrl'), 'BAT Ctrl');
  assert.equal(pinLabel('RELAY1', ''), 'RELAY1');
});

test('UART-Module: RX ist Board-Eingang, TX Board-Ausgang (sonst stimmt der Pfeil nicht)', () => {
  const uart: string[] = [];
  for (const f of fs.readdirSync(MODS).filter((x) => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(MODS, f), 'utf8'));
    for (const p of m.pins ?? []) {
      if (p.role === 'RX') assert.equal(p.need, 'in', `${m.id}.${p.key}: RX muss need "in" haben`);
      if (p.role === 'TX') assert.equal(p.need, 'out', `${m.id}.${p.key}: TX muss need "out" haben`);
      if (p.role === 'RX' || p.role === 'TX') uart.push(m.id);
    }
  }
  assert.deepEqual([...new Set(uart)].sort(), ['dfplayer', 'gnss', 'ld2410', 'modbus_rtu']);
});
