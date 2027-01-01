// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A2.7: Hinweis „neue Geräte-Bibliothek“ – nur bei Änderungen für das Gerät, nach dem, was darauf läuft.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-libchg-'));
process.env.SKETCHYARD_DATA = DATA;
const put = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(DATA, f)), { recursive: true });
  fs.writeFileSync(path.join(DATA, f), s);
};
// eigener Paket-Index mit einem Test-Core – nichts wird geladen
const url = 'http://127.0.0.1:9/package_t_index.json';
const platform = { name: 'T', architecture: 'esp32', version: '1.0.0', size: '1', url, archiveFileName: 't.zip', checksum: '' };
put('settings.json', JSON.stringify({ indexUrls: [url] }));
put(`indexes/orig/${createHash('sha1').update(url).digest('hex').slice(0, 10)}-package_t_index.json`, JSON.stringify({ packages: [{ name: 'esp32', platforms: [platform], tools: [] }] }));
// Ersatz für arduino-cli: legt die Firmware ab bzw. meldet einen Kompilierfehler (Sketch mit FEHLER)
process.env.SKETCHYARD_ARDUINO_CLI = path.join(DATA, 'cli.mjs');
fs.writeFileSync(process.env.SKETCHYARD_ARDUINO_CLI, `import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2);
if (!a.includes('compile')) process.exit(0);
const sketch = a.at(-1), ino = path.basename(sketch) + '.ino', out = a[a.indexOf('--build-path') + 1];
if (fs.readFileSync(path.join(sketch, ino), 'utf8').includes('FEHLER')) { console.error(path.join(sketch, ino) + ':1:1: error: FEHLER'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, ino + '.bin'), 'firmware');
`);
const { LIB_CHANGES, LISTED_SINCE, libUpdateFor, libUpdateOf, loraReservePollS, runningLib } = await import('../src/libchanges.js');
const { bundledVersion } = await import('../src/blocks.js');
const { startLibBuild, listFirmware } = await import('../src/build.js');
const { startUpdateAll } = await import('../src/bulk.js');
const { keepBuildVersions } = await import('../../web/src/lib/yamlkeep.js');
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
  // Tiefschlaf-Einträge für Home Assistant nur mit Baustein ha
  const sl = (o: object) => !!libUpdateOf(dev({ ...plain, sleep: true, ...o }), '1.1.0', '1.1.1')?.changes.length;
  assert.equal(sl({ ha: true }), true);
  assert.equal(sl({}), false);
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

test('LoRa-Hinweise 1.1.3: mit Tiefschlaf die Einträge, immer wach nur bei zu seltenen Abfragen', async () => {
  const hint = (lora: object, o: object = {}) => libUpdateOf(dev({ ha: true, lora, ...o }), '1.1.2', '1.1.3')?.changes.join('|') ?? '';
  const slow = { frequency: 868.1, spreading_factor: 12 };
  // von Hand: 27 Byte, SF12, 4/6 = 56,25 Symbole zu 32,768 ms = 1843,2 ms; halbe Reserve 3600 ms (1 %) bzw. 36000 ms (10 %)
  assert.equal(Math.round(loraReservePollS(slow)), 3777);
  assert.equal(Math.round(loraReservePollS({ spreading_factor: 12 })), 194);
  // immer wach
  assert.match(hint(slow), /nicht mehr als offline/);
  for (const lo of [{}, { spreading_factor: 12 }, { frequency: 868.1, spreading_factor: 11 }, { ...slow, cmd_reserve_pct: 0 }]) assert.equal(hint(lo), '', JSON.stringify(lo));
  // 0,1 %: SF8 und SF9 betroffen; ab SF10 passt keine Abfrage in die Reserve, daran ändert 1.1.3 nichts
  for (const [sf, yes] of [[7, false], [8, true], [9, true], [10, false]] as const) assert.equal(/nicht mehr als offline/.test(hint({ frequency: 868.9, spreading_factor: sf })), yes, 'SF' + sf);
  // Tiefschlaf: nur der eigene Eintrag
  for (const lo of [{}, slow]) assert.match(hint(lo, { sleep: true }), /^LoRa mit Tiefschlaf: Alle [^|]*$/);
  // Gateway selbst: nichts
  assert.equal(libUpdateOf(dev({ ...plain, lora_gateway: slow }), '1.1.2', '1.1.3'), undefined);

  // Funkwerte vom Gateway (lora.network)
  put('devices/funk-gw.yaml', 'name: funk-gw\nproject: x\nboard:\n  core: esp32:esp32@1.0.0\n  fqbn: esp32:esp32:esp32\nsketchyard:\n  lora_gateway:\n    net_key: !secret nk\n    frequency: 868.1\n    spreading_factor: 12\n');
  const at = async (network: string) => {
    const d = dev({ version: '1.1.2', ha: true, lora: { network } });
    return (await libUpdateFor(d, []))?.changes.join('|') ?? '';
  };
  assert.match(await at('Funk-GW'), /nicht mehr als offline/);
  assert.doesNotMatch(await at('fehlt'), /nicht mehr als offline/);
  fs.rmSync(path.join(DATA, 'devices', 'funk-gw.yaml'));
});

test('Hinweis 1.2.0: node.loraGateway() nur für Gateways, auch bei fester Version', () => {
  const gw = libUpdateOf(dev({ ...plain, version: '1.1.3', lora_gateway: { devices: [] } }), '1.1.3', '1.2.0');
  assert.equal(gw?.changes.length, 1);
  assert.match(gw!.changes[0], /^LoRa-Gateway: node\.loraGateway\(\) sagt/);
  assert.equal(gw!.pinned, true);
  assert.equal(libUpdateOf(dev({ ...plain, ha: true, lora: {} }), '1.1.3', '1.2.0'), undefined);
  assert.equal(libUpdateOf(dev(plain), '1.1.3', '1.2.0'), undefined);
});

test('Hinweis 1.3.0: schnellere Befehle für Gateways und wache LoRa-Geräte', () => {
  const at = (d: object) => libUpdateOf(dev({ ...plain, ...d }), '1.2.0', '1.3.0')?.changes ?? [];
  assert.equal(at({ lora_gateway: { devices: [] } }).length, 2);
  assert.match(at({ ha: true, lora: {} }).join(), /kommen in Sekunden an/);
  assert.deepEqual(at({ ha: true, lora: {}, sleep: { seconds: 300 } }), []);
  assert.deepEqual(at({}), []);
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

/** Gerät mit eigenem Core im Test-Index (nichts wird geladen). */
function buildable(name: string, version: string, code = 'void setup() {}\nvoid loop() {}\n') {
  put('libraries/local/Sketchyard@1.0.0/library.properties', 'name=Sketchyard\nversion=1.0.0\n');
  put('cores/esp32/esp32/1.0.0/boards.txt', 'esp32.name=ESP32\nesp32.build.mcu=esp32\n');
  put(`projects/${name}/${name}.ino`, code);
  put(`devices/${name}.yaml`, `name: ${name}\nproject: ${name}\nboard:\n  core: esp32:esp32@1.0.0\n  fqbn: esp32:esp32:esp32\nsketchyard:\n  version: ${version} # fest\n  ota: true\n`);
  return () => fs.readFileSync(path.join(DATA, 'devices', `${name}.yaml`), 'utf8');
}

test('erfolgreicher Bau mit neuer Bibliothek stellt die Definition um, die Firmware kennt ihre Version', async () => {
  const b = await bundledVersion();
  const yaml = buildable('gut', '1.0.0');
  const job = await startLibBuild('gut');
  await jobs.wait(job);
  assert.equal(job.state, 'done', job.error);
  assert.ok(yaml().includes(`version: ${b} `), yaml());
  assert.equal((await listFirmware('gut'))[0].lib, b);
});

test('Kompilierfehler mit neuer Bibliothek: Definition unverändert, keine Firmware', async () => {
  const yaml = buildable('schlecht', '1.0.0', '// FEHLER\n');
  const before = yaml();
  const job = await startLibBuild('schlecht');
  await jobs.wait(job);
  assert.equal(job.state, 'failed');
  assert.match(JSON.stringify(job.result ?? null), /FEHLER/, 'gescheitert beim Kompilieren, nicht davor');
  assert.equal(yaml(), before);
  assert.equal((await listFirmware('schlecht')).length, 0);
});

test('Sammel-Update: neue Bibliothek nur, wenn sie gewählt ist', async () => {
  const b = await bundledVersion();
  const [one, two] = [buildable('sammel1', '1.0.0'), buildable('sammel2', b)];
  const run = async (lib: boolean) => {
    const job = startUpdateAll(['sammel1', 'sammel2'], true, undefined, lib);
    await jobs.wait(job);
    assert.equal(job.state, 'done', job.error);
  };
  await run(false);
  assert.match(one(), /version: 1\.0\.0 /);
  assert.equal((await listFirmware('sammel1'))[0].lib, '1.0.0');
  await run(true);
  assert.ok(one().includes(`version: ${b} `), one());
  assert.ok(two().includes(`version: ${b} `), two());
  assert.equal((await listFirmware('sammel1'))[0].lib, b);
});

test('offener YAML-Text übernimmt die vom Bau umgestellte Version', () => {
  const y = (core: string, v: string, extra = '') => `name: a\nboard:\n  core: ${core}\nsketchyard:\n  # Bausteine\n  mqtt:\n    version: 1.0.0\n  version: ${v} # fest\n  ota: true\n${extra}`;
  assert.equal(keepBuildVersions(y('x:x@1', '1.0.0', 'defines:\n  A: 1\n'), y('x:x@1', '1.0.0'), y('x:x@2', '1.1.2')), y('x:x@2', '1.1.2', 'defines:\n  A: 1\n'));
  // selbst geändert: bleibt
  assert.equal(keepBuildVersions(y('x:x@1', '1.1.0'), y('x:x@1', '1.0.0'), y('x:x@1', '1.1.2')), y('x:x@1', '1.1.0'));
  // Kurzschreibweise in einer Zeile
  const f = (v: string, extra = '') => `name: a\nsketchyard: {ha: {x: 1}, version: ${v}, status: true} # c\n${extra}`;
  assert.equal(keepBuildVersions(f('1.0.0', 'b: 1\n'), f('1.0.0'), f('1.1.2')), f('1.1.2', 'b: 1\n'));
  assert.equal(keepBuildVersions('sketchyard: {version: 1.0.0}\nb: 1\n', 'sketchyard: {version: 1.0.0}\n', 'sketchyard: {version: 1.1.2}\n'), 'sketchyard: {version: 1.1.2}\nb: 1\n');
  assert.equal(keepBuildVersions(f('1.1.0'), f('1.0.0'), f('1.1.2')), f('1.1.0'));
  assert.equal(keepBuildVersions('name: b\n', y('x:x@1', '1.0.0'), y('x:x@1', '1.1.2')), 'name: b\n');
});
