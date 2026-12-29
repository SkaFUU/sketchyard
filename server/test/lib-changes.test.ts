// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A2.7: Hinweis „neue Geräte-Bibliothek“ – nur bei Änderungen für das Gerät, nach dem, was darauf läuft.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-libchg-'));
process.env.SKETCHYARD_DATA = DATA;
const { LIB_CHANGES, LISTED_SINCE, libUpdateFor, libUpdateOf, runningLib } = await import('../src/libchanges.js');
const { bundledVersion } = await import('../src/blocks.js');
const { startLibBuild } = await import('../src/build.js');
const { jobs } = await import('../src/jobs.js');
const { runtime } = await import('../src/devstate.js');
const { updateState } = await import('../src/store.js');
const { withLang } = await import('../src/i18n.js');
const { compareVersions } = await import('../src/util.js');
type Def = Parameters<typeof libUpdateOf>[0];

const dev = (sketchyard: object, fqbn = 'esp32:esp32:esp32') => ({ name: 'demo', project: 'demo', board: { core: 'esp32:esp32@3.3.0', fqbn }, sketchyard }) as unknown as Def;
const plain = { network: { type: 'wifi' }, ota: true, status: true };

test('jede App-Version ab der ersten in der Liste hat einen Eintrag, auch die mitgelieferte', async () => {
  const log = fs.readFileSync(fileURLToPath(new URL('../../CHANGELOG.md', import.meta.url)), 'utf8');
  const all = [...log.matchAll(/^## (\d+\.\d+\.\d+)/gm)].map((m) => m[1]).filter((v) => compareVersions(v, LISTED_SINCE) >= 0);
  assert.ok(all.length > 10);
  assert.deepEqual([...all, await bundledVersion()].filter((v) => !LIB_CHANGES[v]), []);
  for (const c of Object.values(LIB_CHANGES).flat()) {
    const [en, de] = [withLang('en', c.text), withLang('de', c.text)];
    assert.ok(en && de && en !== de, en);
  }
});

test('Hinweis nur, wenn sich für das Gerät etwas geändert hat', () => {
  // 1.1.2 betrifft nur Gateways und SY_WATCH; ein Gerät ohne status hat beides nicht
  const quiet = dev({ network: { type: 'wifi' }, ota: true });
  assert.equal(libUpdateOf(quiet, '1.1.1', '1.1.2'), undefined);
  assert.equal(libUpdateOf(quiet, '0.26.0', '0.26.2'), undefined, 'nur die Nummer geändert');
  const gw = libUpdateOf(dev({ ...plain, lora_gateway: { devices: [] } }), '1.1.1', '1.1.2');
  assert.ok(gw?.changes.some((c) => /LoRa-Gateway/.test(c)));
  assert.ok(!libUpdateOf(dev(plain), '1.0.0', '1.1.2')?.changes.some((c) => /LoRa/.test(c)));
  // ohne Bausteine, gleich, neuer, unbekannt
  assert.equal(libUpdateOf(dev({ version: '0.18.0' }), undefined, '1.1.2'), undefined);
  assert.equal(libUpdateOf(dev(plain), '1.1.2', '1.1.2'), undefined);
  assert.equal(libUpdateOf(dev(plain), '1.2.0', '1.1.2'), undefined);
  assert.equal(libUpdateOf(dev(plain), undefined, '1.1.2'), undefined);
  // älter als die Liste: immer Hinweis; neueste Änderung zuerst
  assert.ok(libUpdateOf(quiet, '0.12.0', '0.18.0'));
  const old = libUpdateOf(dev(plain), '0.12.0', '1.1.2')!.changes;
  assert.ok(old.findIndex((c) => /gleichem Schlüssel/.test(c)) < old.findIndex((c) => /Zweiter Kern/.test(c)));
});

test('pinned: nur wenn die Definition selbst eine ältere Version festlegt', () => {
  assert.equal(libUpdateOf(dev({ ...plain, version: '1.0.0' }), '1.0.0', '1.1.2')?.pinned, true);
  assert.equal(libUpdateOf(dev(plain), '1.0.0', '1.1.2')?.pinned, false);
  // schon umgestellt, aber noch nicht geflasht → Hinweis bleibt, nichts mehr umzustellen
  assert.equal(libUpdateOf(dev({ ...plain, version: '1.1.2' }), '1.0.0', '1.1.2')?.pinned, false);
});

test('laufende Bibliothek: Meldung nach dem Flash, sonst geflashte Firmware, sonst letzte Meldung', () => {
  const installed = { id: 'x', at: 100 };
  assert.equal(runningLib({ reported: '1.0.0', reportAt: 200, installed, firmwareLib: '1.1.2' }), '1.0.0', 'Rückfall auf die alte Firmware');
  assert.equal(runningLib({ reported: '1.0.0', reportAt: 50, installed, firmwareLib: '1.1.2' }), '1.1.2');
  assert.equal(runningLib({ installed, lastReported: '1.0.0' }), '1.0.0');
  assert.equal(runningLib({ reported: '1.0.0' }), '1.0.0');
  assert.equal(runningLib({}), undefined);
});

test('libUpdateFor nimmt die geflashte Firmware und danach die Meldung des Geräts', async () => {
  const b = await bundledVersion();
  const d = dev({ ...plain, version: b });
  await updateState('demo', (s) => (s.installed = { id: 'f1', at: 1000 }));
  const fw = (lib: string) => [{ id: 'f1', lib }] as unknown as Parameters<typeof libUpdateFor>[1];
  assert.equal((await libUpdateFor(d, fw('1.0.0')))?.from, '1.0.0');
  assert.equal(await libUpdateFor(d, fw(b)), undefined);
  runtime.set('demo', { report: { lib: '0.25.0' }, reportAt: 2000 } as never);
  assert.equal((await libUpdateFor(d, fw(b)))?.from, '0.25.0');
  runtime.delete('demo');
});

test('fehlgeschlagener Bau mit neuer Bibliothek lässt die Definition unverändert', async () => {
  fs.mkdirSync(path.join(DATA, 'devices'), { recursive: true });
  const f = path.join(DATA, 'devices', 'probe.yaml');
  // Projekt gibt es nicht → Bau scheitert
  const yaml = 'name: probe\nproject: fehlt\nboard:\n  core: nix:nix@0.0.1\n  fqbn: nix:nix:nix\nsketchyard:\n  version: 1.0.0\n  ota: true\n';
  fs.writeFileSync(f, yaml);
  const job = await startLibBuild('probe');
  assert.match(job.title, /1\.0\.0 → /);
  await jobs.wait(job);
  assert.equal(job.state, 'failed');
  assert.equal(fs.readFileSync(f, 'utf8'), yaml);
});
