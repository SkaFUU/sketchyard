// Aufschrift im Board-Bild: UART-Pins zeigen Richtung und Gegenstelle am Modul (Board-RX ← Modul-TX).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinLabel } from '../../web/src/lib/pinlabel.js';
import { MODULES, loadModules, modulesForWeb } from '../src/modules.js';
import { cut } from '../src/shared/pinsvg.js';

const MODS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/modules');

test('pinLabel: UART mit Richtung und Gegenstelle, sonst Name + Rolle', () => {
  assert.equal(pinLabel('LD2410_1', 'RX'), '← LD2410_1 TX');
  assert.equal(pinLabel('LD2410_1', 'TX'), '→ LD2410_1 RX');
  assert.equal(pinLabel('LCD1', 'SDA'), 'LCD1 SDA');
  assert.equal(pinLabel('BAT', 'Ctrl'), 'BAT Ctrl');
  assert.equal(pinLabel('RELAY1', ''), 'RELAY1');
  assert.equal(pinLabel('RTU1', 'RX', 'RO'), '← RTU1 RO');
  assert.equal(pinLabel('RTU1', 'TX', 'DI'), '→ RTU1 DI');
  assert.equal(pinLabel('LCD1', 'SDA', 'XX'), 'LCD1 SDA');
});

test('Board-Bild kürzt: erst fällt der Pfeil weg, dann wird der Name gekürzt; Tooltip ohne doppelten Pfeil', () => {
  assert.equal(cut('← MODBUS_RTU1 RO', 14), 'MODBUS_RTU1 RO');
  assert.equal(cut('← MODBUS_RTU1 RO', 16), '← MODBUS_RTU1 RO');
  assert.equal(cut('→ MODBUS_RTU1 DI', 10), 'MODBUS_RT…');
  assert.equal(cut('← GPS1 TX', 14), '← GPS1 TX');
  assert.equal(cut('RELAY_KITCHEN_LIGHT', 14), 'RELAY_KITCHEN…');
  const svelte = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web/src/components/BoardImage.svelte'), 'utf8');
  assert.match(svelte, /\/\^\[←→\]\/\.test\(m\.name\) \? m\.name : `→ \$\{m\.name\}`/);
});

test('peer: Modbus RTU nennt die MAX485-Pins RO/DI, auch in der Web-Liste; nur an RX/TX erlaubt', () => {
  const pinsOf = (id: string) => modulesForWeb().find((m) => m.id === id)!.pins;
  const rtu = pinsOf('modbus_rtu');
  assert.equal(pinLabel('RTU1', rtu[0].role!, rtu[0].peer), '← RTU1 RO');
  assert.equal(pinLabel('RTU1', rtu[1].role!, rtu[1].peer), '→ RTU1 DI');
  const ld = pinsOf('ld2410');
  assert.equal(pinLabel('LD2410_1', ld[0].role!, ld[0].peer), '← LD2410_1 TX');
  // Manifeste: peer nur an UART-Pins
  for (const m of MODULES) for (const p of m.pins) if (p.peer) assert.ok(p.role === 'RX' || p.role === 'TX', `${m.id}.${p.key}`);
  const base = JSON.parse(fs.readFileSync(path.join(MODS, 'modbus_rtu.json'), 'utf8'));
  const bad = structuredClone(base);
  bad.pins[2].peer = 'RE';
  assert.throws(() => loadModules([bad]), /peer .*only on pin \| pin2 with role RX \| TX/);
  // auch mit role RX/TX: an pins.* abgelehnt, nicht still ignoriert
  const bad3 = structuredClone(base);
  bad3.pins[2] = { key: 'pins.rx2', role: 'RX', peer: 'RO', need: 'in' };
  assert.throws(() => loadModules([bad3]), /pins pins\.rx2: peer .*only on pin \| pin2/);
  for (const m of MODULES) for (const p of m.pins) if (p.peer) assert.ok(p.key === 'pin' || p.key === 'pin2', `${m.id}.${p.key}`);
  const bad2 = structuredClone(base);
  bad2.pins[0].peer = 'R-O';
  assert.throws(() => loadModules([bad2]), /peer/);
  assert.equal(loadModules([base])[0].pins[0].peer, 'RO');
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
  assert.deepEqual([...new Set(uart)].sort(), ['dfplayer', 'gnss', 'ld2410', 'modbus_rtu', 'sy_ext']);
});
