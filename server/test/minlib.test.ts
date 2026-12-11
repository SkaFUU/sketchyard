// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// minLib je Modul über den echten Pfad (ioIssues → Pin-Tabelle in der Oberfläche, ioForBuild → Build):
// eine zu alte Geräte-Bibliothek blockiert mit klarer Meldung statt eines Kompilierfehlers.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-minlib-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

// kleiner Core, damit devicePins nichts herunterlädt
const core = path.join(data, 'cores', 'esp32', 'esp32', '9.9.9');
fs.mkdirSync(core, { recursive: true });
fs.writeFileSync(path.join(core, 'platform.txt'), '');
fs.writeFileSync(path.join(core, 'boards.txt'), ['esp32.name=ESP32 Dev Module', 'esp32.build.mcu=esp32', ''].join('\n'));

const { ioIssues, ioForBuild } = await import('../src/iotable.js');
const { bundledVersion } = await import('../src/blocks.js');
const { MODULES, setOwnModules } = await import('../src/modules.js');
type Def = import('../src/store.js').DeviceDef;
type IoItem = import('../src/io.js').IoItem;

const RTU: IoItem = { name: 'ZAEHLER', pin: 26, type: 'modbus_rtu' } as IoItem;
const dev = (io: IoItem[], version?: string) =>
  ({ name: 'x', project: 'x-minlib', board: { core: 'esp32:esp32@9.9.9', fqbn: 'esp32:esp32:esp32', options: {} }, sketchyard: { ...(version ? { version } : {}), network: { type: 'wifi' } }, io }) as unknown as Def;
const minlib = async (d: Def) => (await ioIssues(d)).filter((i) => i.code === 'minlib');

test('minLib über ioIssues: ältere Geräte-Bibliothek → Fehler je Zeile, neuere nicht', async () => {
  const bundled = await bundledVersion();
  assert.equal(MODULES.find((m) => m.id === 'modbus_rtu')?.minLib, '0.19.0');
  for (const v of ['0.12.0', '0.17.0', '0.18.0'].filter((v) => v !== bundled)) {
    const e = await minlib(dev([{ name: 'R', pin: 4, type: 'relay' }, RTU], v));
    assert.equal(e.length, 1, v);
    assert.equal(e[0].row, 1);
    assert.equal(e[0].level, 'error');
    assert.match(e[0].text, new RegExp(`0\\.19\\.0.*${v.replace(/\./g, '\\.')}`));
  }
  // Gerät ≠ mitgelieferte Bibliothek, aber neu genug
  for (const v of ['0.19.0', '0.19.1', '0.20.0'].filter((v) => v !== bundled)) assert.deepEqual(await minlib(dev([RTU], v)), [], v);
  // eingebautes Modul auf der mitgelieferten Bibliothek: immer ok (Entwicklungsstand mit alter Nummer)
  assert.deepEqual(await minlib(dev([RTU])), []);
  assert.deepEqual(await minlib(dev([RTU], bundled)), []);
});

test('minLib im Build-Pfad (ioForBuild) stoppt mit klarer Meldung', async () => {
  const bundled = await bundledVersion();
  const v = bundled === '0.12.0' ? '0.11.0' : '0.12.0';
  await assert.rejects(ioForBuild(dev([RTU], v)), /Pin-Tabelle:.*ZAEHLER: .*0\.19\.0/);
});

test('minLib eigener Module: 0.10.0 gegen 0.9.0, und über der mitgelieferten Bibliothek auch bei Gerät == bundled', async () => {
  const bundled = await bundledVersion();
  const relay = MODULES.find((m) => m.id === 'relay')!;
  const own = (id: string, minLib: string) => ({ ...relay, id, minLib, own: { dir: id, source: `local/${id}` } });
  setOwnModules([own('x_alt', '0.10.0'), own('x_neu', '99.0.0')]);
  try {
    const alt: IoItem = { name: 'A', pin: 4, type: 'x_alt' } as IoItem;
    const neu: IoItem = { name: 'N', pin: 5, type: 'x_neu' } as IoItem;
    const e = await minlib(dev([alt], '0.9.0'));
    assert.equal(e.length, 1);
    assert.match(e[0].text, /0\.10\.0.*0\.9\.0/);
    assert.deepEqual(await minlib(dev([alt], '0.10.0')), []);
    // eigenes Modul braucht mehr, als die App mitbringt: blockiert auch ohne eigene Geräte-Version
    for (const d of [dev([neu]), dev([neu], bundled)]) {
      const n = await minlib(d);
      assert.equal(n.length, 1);
      assert.match(n[0].text, new RegExp(`99\\.0\\.0.*${bundled.replace(/\./g, '\\.')}`));
    }
    await assert.rejects(ioForBuild(dev([neu])), /Pin-Tabelle:.*N: .*99\.0\.0/);
  } finally {
    setOwnModules([]);
  }
});
