import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { boardFamily, copyExample, exampleBoardProblem, exampleFile, getExample, listExamples } from '../src/examples.js';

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
  const e = await getExample('RelaisHA');
  assert.equal(exampleBoardProblem(e, 'esp32:esp32:esp32'), null);
  assert.match(exampleBoardProblem(e, 'arduino:avr:mega') ?? '', /nicht auf diesem Board/);
});

test('Galerie: Dateivorschau nur für Dateien des Beispiels', async () => {
  assert.match(await exampleFile('RelaisHA', 'src/ausgang.h'), /class Ausgang/);
  await assert.rejects(exampleFile('RelaisHA', '../AllesDemo/AllesDemo.ino'), /gehört nicht/);
  await assert.rejects(exampleFile('RelaisHA', 'example.json'), /gehört nicht/);
  await assert.rejects(getExample('../x'), /gibt es nicht/);
});

test('Galerie: Kopie benennt die Hauptdatei wie das Projekt', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sy-ex-'));
  try {
    const e = await getExample('Schrittkette');
    await copyExample(e, dir, 'garten');
    const files = (await fsp.readdir(dir, { recursive: true })).map((f) => String(f).replace(/\\/g, '/')).sort();
    assert.ok(files.includes('garten.ino'));
    assert.ok(!files.includes('Schrittkette.ino'));
    assert.ok(files.includes('src/bewaesserung.cpp') && files.includes('README.md'));
    assert.ok(!files.includes('example.json'));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
