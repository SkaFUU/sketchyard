// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// M7.2 H1: Während eines Sammel-Updates sind dessen Geräte für Einzel-Flashes gesperrt; andere
// Einzel-Flashes warten, bis das Sammel-Update ganz fertig ist – ohne die Schritte des
// Sammel-Updates (OTA-Lock) zu blockieren.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SKETCHYARD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-bulklock-'));
const { jobs } = await import('../src/jobs.js');
const { setBulkDevices, startFlash, startUsbFlash } = await import('../src/flash.js');

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('Sammel-Update: eigene Geräte gesperrt, andere warten bis zum Ende, keine Verklemmung', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let innerRan = false;
  setBulkDevices(['a', 'b']);
  const bulk = jobs.start('update-all', 'test bulk', { lock: ['update-all'] }, async () => {
    await gate;
    // simuliert Bau/Flash aus dem Sammel-Update (belegt „ota“ und „cli“) – NACH den wartenden Einzel-Flashes
    const inner = jobs.start('flash', 'inner', { lock: ['ota', 'cli'] }, async () => {
      innerRan = true;
    });
    await Promise.race([jobs.wait(inner), tick(2000)]);
    assert.equal(innerRan, true, 'Verklemmung: Schritt des Sammel-Updates wartet auf wartenden Einzel-Flash');
    setBulkDevices();
  });
  await tick();

  assert.throws(() => startFlash('a', undefined, { source: 'ui' }), /Update all|Sammel-Update/);
  assert.throws(() => startUsbFlash('b', 'COM99', undefined, { source: 'ui' }), /Update all|Sammel-Update/);
  assert.throws(() => startFlash('a', undefined, { source: 'mqtt' }), /Update all|Sammel-Update/);

  // anderes Gerät: angenommen, aber wartet
  const other = startFlash('c', undefined, { source: 'ui' });
  const otherUsb = startUsbFlash('d', 'COM99', undefined, { source: 'ui' });
  await tick();
  release();
  await tick(50);
  assert.equal(innerRan, true, 'Schritte des Sammel-Updates dürfen nicht blockiert werden');
  await jobs.wait(bulk);
  assert.equal(bulk.state, 'done');
  // erst nach dem Sammel-Update gestartet (Gerät „c“ gibt es nicht → schlägt fehl, aber erst danach)
  await jobs.wait(other);
  await jobs.wait(otherUsb);
  assert.ok((other.startedAt ?? 0) >= (bulk.endedAt ?? Infinity));
  assert.ok((otherUsb.startedAt ?? 0) >= (bulk.endedAt ?? Infinity));
});

test('Sammel-Update: eigener Flash (bulk) ist nicht gesperrt; ohne Sammel-Update keine Sperre', async () => {
  setBulkDevices(['a']);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const bulk = jobs.start('update-all', 'test bulk 2', { lock: ['update-all'] }, async () => {
    await gate;
    setBulkDevices();
  });
  await tick();
  const own = startFlash('a', undefined, { source: 'ui', bulk: true });
  assert.ok(own);
  release();
  await jobs.wait(bulk);
  await jobs.wait(own);
  // danach kein Sammel-Update mehr → Einzel-Flash direkt erlaubt
  const later = startFlash('a', undefined, { source: 'ui' });
  await jobs.wait(later);
  assert.equal(later.state, 'failed'); // Gerät gibt es nicht – entscheidend: nicht gesperrt
  assert.doesNotMatch(later.error ?? '', /Update all|Sammel-Update/);
});

test('Sammel-Update: unbekanntes Erstgerät → Fehlermeldung, kein Start', async () => {
  const { startUpdateAll, bulkActive } = await import('../src/bulk.js');
  assert.throws(() => startUpdateAll(['a', 'b'], true, 'zz'), /zz/);
  assert.equal(bulkActive(), undefined);
});