// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { boardFamily, copyExample, EXAMPLE_MARK, exampleBoardProblem, exampleFile, exampleIo, getExample, listExamples, projectExample } from '../src/examples.js';
import { boardPins, checkIo, validateIo } from '../src/io.js';

test('Galerie: alle Beispiele mit example.json, vollständig beschrieben', async () => {
  const list = await listExamples();
  assert.ok(list.length >= 8, `nur ${list.length} Beispiele`);
  assert.ok(!list.some((e) => e.id === 'Basic'), 'Basic hat kein example.json und gehört nicht in die Galerie');
  for (const e of list) {
    assert.ok(e.title && e.category && e.description, `${e.id}: Titel/Kategorie/Beschreibung fehlen`);
    assert.ok(e.hardware.length, `${e.id}: Hardware-Hinweis fehlt`);
    assert.ok(e.boards.length, `${e.id}: Boards fehlen`);
    assert.equal(e.files[0], `${e.id}.ino`, `${e.id}: Hauptdatei zuerst`);
    assert.ok(e.files.includes('README.md'), `${e.id}: README.md fehlt`);
    assert.ok(!e.files.includes('example.json'));
  }
  // sortiert nach order
  assert.deepEqual(list.map((e) => e.order), [...list.map((e) => e.order)].sort((a, b) => a - b));
});

test('Galerie: Board-Familie und Board-Prüfung', async () => {
  assert.equal(boardFamily('esp32:esp32:esp32c3'), 'esp32');
  assert.equal(boardFamily('esp8266:esp8266:nodemcuv2'), 'esp8266');
  assert.equal(boardFamily('rp2040:rp2040:wiznet_5500_evb_pico2'), 'rp2040');
  assert.equal(boardFamily('arduino:avr:mega'), 'avr');
  assert.equal(boardFamily('foo'), null);
  const e = await getExample('RelayHA');
  assert.equal(exampleBoardProblem(e, 'esp32:esp32:esp32'), null);
  assert.match(exampleBoardProblem(e, 'arduino:avr:mega') ?? '', /nicht auf diesem Board/);
});

test('Galerie: Pin-Tabelle des Beispiels je Pin-Familie, gültig für jede Familie', async () => {
  const fams: Record<string, string[]> = { esp32: ['esp32', 'esp32c3'], esp8266: ['esp8266'], rp2040: ['rp2040', 'rp2350'] };
  for (const e of await listExamples()) {
    if (!e.io) continue;
    for (const b of e.boards)
      for (const f of fams[b] ?? []) {
        const items = exampleIo(e, f);
        assert.ok(items, `${e.id}: keine Pins für ${f}`);
        assert.doesNotThrow(() => validateIo(items, ['FW_VERSION']), `${e.id} (${f})`);
        // gegen das Board geprüft: keine Fehler, keine Hinweise
        const board = boardPins(f, 'x');
        assert.ok(board, `Pin-Daten für ${f}`);
        // vcc33 / lcdlevel = feste Versorgungs-/Pegelhinweise bei Port-Expander bzw. LCD an 3,3-V-Boards (kein Pin-Problem)
        const iss = checkIo(items!, { board, wifi: f !== 'rp2040' && f !== 'rp2350', ha: true, buses: new Set<string>() } as never).filter((i) => i.code !== 'vcc33' && i.code !== 'lcdlevel');
        assert.deepEqual(iss, [], `${e.id} (${f}): ${iss.map((i) => i.text).join(' · ')}`);
      }
  }
  const r = await getExample('RelayHA');
  assert.equal(exampleIo(r, 'esp32c3')![0].pin, 4);
  assert.equal(exampleIo(r, 'rp2350')![0].pin, 6, 'rp2350 nimmt die Pins von rp2040');
  assert.equal(exampleIo(r, 'avr'), null);
  const k = await getExample('ClimateSensors');
  assert.equal(exampleIo(k, 'esp8266')!.find((i) => i.name === 'BASEMENT')!.pin2, 5);
});

test('Galerie: Beispiel nur für bestimmte Boards, mit Bibliotheken', async () => {
  const m = await getExample('MegaEthernet');
  assert.equal(exampleBoardProblem(m, 'arduino:avr:mega'), null);
  assert.equal(exampleBoardProblem(m, 'arduino:avr:mega:cpu=atmega2560'), null);
  assert.match(exampleBoardProblem(m, 'arduino:avr:uno') ?? '', /braucht arduino:avr:mega/);
  assert.match(exampleBoardProblem(m, 'esp32:esp32:esp32') ?? '', /nicht auf diesem Board/);
  assert.deepEqual(m.libraries, ['Ethernet@2.0.2']);
});

test('Galerie: Dateivorschau nur für Dateien des Beispiels', async () => {
  assert.match(await exampleFile('ShutterHA', 'src/output.h'), /class Output/);
  await assert.rejects(exampleFile('RelayHA', '../AllFeatures/AllFeatures.ino'), /gehört nicht/);
  await assert.rejects(exampleFile('RelayHA', 'example.json'), /gehört nicht/);
  await assert.rejects(getExample('../x'), /gibt es nicht/);
});

test('Galerie: Kopie benennt die Hauptdatei wie das Projekt', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sy-ex-'));
  try {
    const e = await getExample('StepSequence');
    await copyExample(e, dir, 'garten');
    const files = (await fsp.readdir(dir, { recursive: true })).map((f) => String(f).replace(/\\/g, '/')).sort();
    assert.ok(files.includes('garten.ino'));
    assert.ok(!files.includes('StepSequence.ino'));
    assert.ok(files.includes('src/irrigation.cpp') && files.includes('README.md'));
    assert.ok(!files.includes('example.json'));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('Galerie: Projekt merkt sich das Beispiel (Gerät später dazu bekommt die Pin-Tabelle)', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sy-ex-'));
  try {
    assert.equal(await projectExample(dir), undefined);
    await copyExample(await getExample('RelayHA'), dir, 'licht');
    const m = await projectExample(dir);
    assert.equal(m?.id, 'RelayHA');
    assert.ok(exampleIo(m!, 'esp8266')?.some((i) => i.name === 'RELAY'));
    // Projekte aus 0.6.x merken sich die alte deutsche Kennung
    await fsp.writeFile(path.join(dir, EXAMPLE_MARK), 'RelaisHA\n');
    assert.equal((await projectExample(dir))?.id, 'RelayHA');
    await fsp.writeFile(path.join(dir, EXAMPLE_MARK), 'GibtEsNicht\n');
    assert.equal(await projectExample(dir), undefined);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
