// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * A35 Teil 1 – Golden-Test des Assistenten: auf JEDEM Board und Hardware-Profil ist der Pin-Vorschlag
 * checkIo-fehlerfrei und validateIo-gültig. Was nicht passt, steht mit Grund in skipped – nie in io.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardPins, checkIo, knownBoards, rowPins, validateIo, type IoContext, type IoItem } from '../src/io.js';
import { assignPins, assistModules, checkAssistBoard, checkPicks, type AssistPick } from '../src/assign.js';
import { applyProfilePins } from '../src/iotable.js';
import { listProfiles } from '../src/profiles.js';
import { tr } from '../src/i18n.js';
import { UserError } from '../src/util.js';

/** Kontext wie beim Anlegen (defaultBlocks): ESP WLAN, WT32 LAN8720, Pico W WLAN, übrige RP W5500 an CS 17, AVR ohne Netz */
function ctxFor(family: string, board: string, extra: Partial<IoContext> = {}): IoContext {
  const pins = boardPins(knownBoards().find((b) => b.family === family)!.chip, board);
  const esp = family.startsWith('esp');
  const rp = family.startsWith('rp');
  const picoW = /^rpipico2?w$/.test(board);
  return {
    board: pins,
    wifi: (esp && board !== 'wt32-eth01') || picoW,
    net: esp || rp,
    lora: false,
    ha: esp || rp,
    ...(rp && !picoW ? { ethernetCs: 17 } : {}),
    ...extra,
  };
}

const errors = (io: IoItem[], ctx: IoContext) => checkIo(io, ctx).filter((x) => x.level === 'error');

function verify(where: string, picks: AssistPick[], ctx: IoContext, existing: IoItem[] = []) {
  const before = errors(existing, ctx).length;
  const r = assignPins(picks, ctx, existing);
  const e = errors(r.io, ctx);
  assert.equal(e.length, before, `${where} ${JSON.stringify(picks)}: ${e.map((x) => `${r.io[x.row]?.name ?? '-'} ${x.text}`).join(' | ')}`);
  validateIo(r.io);
  // vorhandene Zeilen unverändert, in derselben Reihenfolge
  assert.deepEqual(r.io.slice(0, existing.length), existing, `${where}: existing rows changed`);
  const want = picks.reduce((s, p) => s + p.count, 0);
  assert.equal(r.io.length - existing.length + r.skipped.length, want, `${where}: rows lost`);
  for (const s of r.skipped) assert.ok(s.reason, `${where}: skipped without reason`);
  return r;
}

const boards = knownBoards();

test('Assistent: jedes angebotene Modul einzeln auf jedem Board – fehlerfrei und platziert', () => {
  let n = 0;
  for (const { family, board } of boards) {
    const ctx = ctxFor(family, board);
    for (const m of assistModules(family, ctx)) {
      const r = verify(`${family}/${board || 'generic'}`, [{ type: m.id, count: 1 }], ctx);
      assert.deepEqual(r.skipped, [], `${family}/${board || 'generic'} ${m.id}: ${r.skipped.map((s) => s.reason).join()}`);
      n++;
    }
  }
  assert.ok(n > 200, `only ${n} combinations`);
});

test('Assistent: Kombinationen (Bus geteilt, mehrere gleiche Module) auf jedem Board fehlerfrei', () => {
  const combos: AssistPick[][] = [
    [{ type: 'bme280', count: 1 }, { type: 'relay', count: 1 }, { type: 'button', count: 1 }],
    [{ type: 'bme280', count: 1 }, { type: 'lcd', count: 1 }, { type: 'ssd1306', count: 1 }, { type: 'sht3x', count: 2 }],
    [{ type: 'ds18b20', count: 3 }, { type: 'relay', count: 4 }, { type: 'analog', count: 2 }],
    [{ type: 'gnss', count: 1 }, { type: 'dfplayer', count: 1 }, { type: 'ld2410', count: 1 }, { type: 'modbus_rtu', count: 2 }],
    [{ type: 'hx711', count: 1 }, { type: 'st7735', count: 1 }, { type: 'pulse', count: 2 }, { type: 'pwm', count: 2 }, { type: 'dht22', count: 1 }],
    [{ type: 'input', count: 8 }, { type: 'output', count: 8 }, { type: 'button', count: 8 }],
  ];
  for (const { family, board } of boards) {
    const ctx = ctxFor(family, board);
    const offered = new Set(assistModules(family, ctx).map((m) => m.id));
    for (const c of combos) verify(`${family}/${board || 'generic'}`, c.filter((p) => offered.has(p.type)), ctx);
  }
});

test('Assistent: Hardware-Profile – Profil-Zeilen bleiben, fest verbaute Pins tabu', () => {
  for (const prof of listProfiles()) {
    const pins = boardPins(prof.chip, prof.fqbn.split(':')[2], prof.options, prof.layout)!;
    applyProfilePins(pins, prof);
    const ctx = ctxFor(pins.family, prof.fqbn.split(':')[2], {
      board: pins,
      fixed: prof.fixed,
      absent: prof.absent,
      profileRows: prof.io.flatMap((r) => rowPins(r).map((x) => ({ pin: x.gpio, type: r.type }))),
    });
    const existing = prof.io.map((r) => ({ ...r }));
    for (const m of assistModules(pins.family, ctx)) {
      const r = verify(`profile ${prof.id}`, [{ type: m.id, count: 1 }], ctx, existing);
      for (const it of r.io.slice(existing.length)) for (const p of rowPins(it)) assert.ok(!prof.fixed[p.gpio] && !prof.absent[p.gpio], `profile ${prof.id} ${it.name}: GPIO${p.gpio} locked`);
    }
    verify(`profile ${prof.id}`, [{ type: 'bme280', count: 1 }, { type: 'relay', count: 2 }, { type: 'button', count: 2 }], ctx, existing);
  }
});

test('Assistent: deterministisch, Namen wie in der Pin-Tabelle, I2C teilt einen Bus', () => {
  const ctx = ctxFor('esp32', 'esp32');
  const picks = [{ type: 'button', count: 1 }, { type: 'bme280', count: 1 }, { type: 'sht3x', count: 1 }, { type: 'relay', count: 2 }];
  const a = assignPins(picks, ctx);
  assert.deepEqual(assignPins(picks, ctx), a);
  const bme = a.io.find((r) => r.type === 'bme280')!;
  const sht = a.io.find((r) => r.type === 'sht3x')!;
  // Standard-I2C des ESP32: GPIO21/22
  assert.deepEqual([bme.pin, bme.pin2], [21, 22]);
  assert.deepEqual([sht.pin, sht.pin2], [21, 22]);
  assert.deepEqual(a.io.filter((r) => r.type === 'relay').map((r) => r.name), [tr('RELAY') + '1', tr('RELAY') + '2']);
  assert.ok(a.io.every((r) => r.ha === true));
});

test('Assistent: Präfix mit Ziffer am Ende bekommt „_“ vor die Nummer, vorhandene Namen bleiben', () => {
  const ctx = ctxFor('esp32', 'esp32');
  const a = assignPins([{ type: 'ld2410', count: 1 }, { type: 'gnss', count: 1 }], ctx);
  assert.deepEqual(a.io.map((r) => r.name).sort(), ['GPS1', 'LD2410_1']);
  // alte Zeile LD24101 bleibt unberührt, die neue zählt im eigenen Schema
  const b = assignPins([{ type: 'ld2410', count: 1 }], ctx, [{ name: 'LD24101', pin: 16, pin2: 17, type: 'ld2410', ha: true } as IoItem]);
  assert.deepEqual(b.io.map((r) => r.name), ['LD24101', 'LD2410_1']);
});

test('Assistent: Analog bei WLAN nur auf ADC1, DS18B20 an einem Pin mit Nummern', () => {
  const ctx = ctxFor('esp32', 'esp32');
  const r = assignPins([{ type: 'analog', count: 3 }, { type: 'ds18b20', count: 3 }], ctx);
  const pins = boardPins('esp32', 'esp32')!.pins;
  for (const it of r.io.filter((x) => x.type === 'analog')) assert.ok(!pins.find((p) => p.gpio === it.pin)!.adc2, `GPIO${it.pin} is ADC2`);
  const ow = r.io.filter((x) => x.type === 'ds18b20');
  assert.equal(new Set(ow.map((x) => x.pin)).size, 1);
  assert.deepEqual(ow.map((x) => x.index ?? 0), [0, 1, 2]);
});

test('Assistent: zu viele Module → Rest mit Grund in skipped, nicht in io', () => {
  const ctx = ctxFor('esp32c3', 'esp32c3');
  // C3: nur ein Hardware-UART für Module
  const r = assignPins([{ type: 'gnss', count: 1 }, { type: 'dfplayer', count: 1 }], ctx);
  assert.equal(r.io.length, 1);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /UART/);
  // Modul, das die Familie nicht kann
  const avr = assignPins([{ type: 'ld2410', count: 1 }], ctxFor('avr328', 'uno'));
  assert.equal(avr.io.length, 0);
  assert.equal(avr.skipped.length, 1);
});

test('Assistent N1: Auswahl wird geprüft, nicht still gekürzt', () => {
  assert.deepEqual(checkPicks([{ type: 'bme280', count: 2 }]), [{ type: 'bme280', count: 2 }]);
  assert.deepEqual(checkPicks([]), []);
  for (const bad of [
    'x',
    [{ type: 'bme280' }],
    [{ type: 'bme280', count: 1.5 }],
    [{ type: 'gibtsnicht', count: 1 }],
    [{ type: 'bme280', count: 0 }],
    [{ type: 'bme280', count: 9 }],
    [{ type: 'bme280', count: -1 }],
    Array.from({ length: 25 }, () => ({ type: 'button', count: 1 })),
  ])
    assert.throws(() => checkPicks(bad), (e) => e instanceof UserError, JSON.stringify(bad).slice(0, 60));
});

test('Assistent A1: core/fqbn geprüft, fehlender Core wird nicht nachgeladen', async () => {
  const asked: string[] = [];
  const has = (ok: boolean) => async (c: string) => (asked.push(c), ok);
  await checkAssistBoard('esp32:esp32@3.3.12', 'esp32:esp32:esp32', has(true));
  for (const [core, fqbn] of [
    [undefined, 'esp32:esp32:esp32'],
    ['esp32:esp32@3.3.12', 42],
    ['esp32:esp32@3.3.12', 'rp2040:rp2040:rpipico'],
    ['esp32:esp32@3.3.12', 'esp32:esp32x:esp32'],
    ['', ''],
  ] as [unknown, unknown][])
    await assert.rejects(checkAssistBoard(core, fqbn, has(true)), (e) => e instanceof UserError);
  await assert.rejects(checkAssistBoard('esp32:esp32@3.3.12', 'esp32:esp32:esp32', has(false)), /not loaded yet|noch nicht geladen/);
  assert.deepEqual(asked, ['esp32:esp32@3.3.12', 'esp32:esp32@3.3.12']);
});

test('Assistent N2: Taster/DFPlayer nehmen nicht die Standard-I2C-Pins, wenn es andere gibt', () => {
  for (const { family, board } of boards) {
    const ctx = ctxFor(family, board);
    const offered = new Set(assistModules(family, ctx).map((m) => m.id));
    const wire = new Set((ctx.board?.pins ?? []).filter((p) => p.bus && /^Wire\d* /.test(p.bus)).map((p) => p.gpio));
    // nur wo es genug saubere Nicht-Wire-Ausgänge gibt (WT32-ETH01: nur 4, 17, 32, 33 → ein Wire-Pin ist dort richtig)
    const spare = (ctx.board?.pins ?? []).filter((p) => !wire.has(p.gpio) && !p.error && !p.strap && !p.warn && !p.onboard && !p.fixed && !p.absent && p.caps.includes('out') && p.caps.includes('pu'));
    if (!wire.size || spare.length < 3) continue;
    const picks = ['button', 'dfplayer'].filter((t) => offered.has(t)).map((type) => ({ type, count: 1 }));
    const r = verify(`${family}/${board || 'generic'}`, picks, ctx);
    for (const row of r.io) for (const p of rowPins(row)) assert.ok(!wire.has(p.gpio), `${family}/${board || 'generic'} ${row.name} auf Wire-Pin ${p.gpio}`);
  }
});