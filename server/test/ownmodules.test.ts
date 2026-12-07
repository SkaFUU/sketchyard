// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Eigene Module (A23, Manifest 1b): lokal aus DATA/modules und aus Git (fest auf einen Commit).
 * Jede Ablehnung einzeln; abgelehnte stoppen das Einlesen nie; eingebaute bleiben unverändert.
 * Git nur gegen einen Test-Server auf 127.0.0.1.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitServer, commitFiles, initRepo } from './git-server-helper.js';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-ownmod-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

await import('./lang-de.js');
const mods = await import('../src/modules.js');
const io = await import('../src/io.js');
const own = await import('../src/ownmodules.js');
const { LIB_HEADER } = await import('../src/iotable.js');
type DeviceDef = import('../src/store.js').DeviceDef;

const MOD = path.join(data, 'modules');
// Stand ohne eigene Module = eingebaute + mitgelieferte (device-lib/modules, z. B. modbus_tcp)
await own.scanOwnModules();
const localOnly = (l: Awaited<ReturnType<typeof own.scanOwnModules>>) => l.filter((m) => m.source !== 'bundled');
const builtinTypes = [...io.IO_TYPES];
const builtinMeta = JSON.stringify([io.SENSOR_TYPES, io.I2C_TYPES, io.SENSOR_VALUES, io.I2C_ADDR, io.EXTRA_PINS, io.SENSOR_LIBS, io.OUTPUT_TYPES, io.INPUT_TYPES, LIB_HEADER]);

const manifest = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  text: 'Demo light',
  title: { en: 'Demo light sensor', de: 'Demo-Lichtsensor' },
  group: 'sensor',
  class: 'DemoLight',
  include: 'DemoLight.h',
  check: 'kind',
  pins: [
    { key: 'pin', role: 'SDA', need: 'i2c', share: 'i2c' },
    { key: 'pin2', role: 'SCL', need: 'i2c', share: 'i2c' },
  ],
  i2c: { addresses: ['0x23', '0x5c'] },
  ctor: ['{@wire}', '{@addr}', '{interval_ms=2000}'],
  ha: { entities: [{ v: 'l', suffix: '', attach: 'attach' }] },
  format: 1,
  version: '1.0.0',
  license: 'MIT',
  ...extra,
});
const files = (id: string, extra: Record<string, unknown> = {}, more: Record<string, string> = {}): Record<string, string> => ({
  'module.json': JSON.stringify(manifest(id, extra), null, 2),
  'library.properties': `name=${id}\nversion=1.0.0\n`,
  LICENSE: 'MIT\n',
  'src/DemoLight.h': '#pragma once\n#include <SketchyardIO.h>\n',
  ...more,
});
function put(folder: string, f: Record<string, string | Buffer>) {
  const d = path.join(MOD, folder);
  fs.rmSync(d, { recursive: true, force: true });
  for (const [p, v] of Object.entries(f)) {
    fs.mkdirSync(path.dirname(path.join(d, p)), { recursive: true });
    fs.writeFileSync(path.join(d, p), v);
  }
}
const clear = () => fs.rmSync(MOD, { recursive: true, force: true });
const reason = async (folder: string) => (await own.scanOwnModules()).find((m) => m.folder === folder);

test('lokales Modul: gilt in Auswahl, Prüfung, Header und Build-Ordnern', async () => {
  clear();
  put('demo', files('demo'));
  const list = await own.scanOwnModules();
  assert.deepEqual(localOnly(list).map((m) => [m.id, m.status, m.source, m.version, m.license]), [['demo', 'ok', 'local', '1.0.0', 'MIT']]);
  assert.deepEqual(io.IO_TYPES, [...builtinTypes, 'demo']);
  assert.deepEqual(io.I2C_ADDR.demo, [0x23, 0x5c]);
  const web = mods.modulesForWeb().find((m) => m.id === 'demo')!;
  assert.equal(web.own, true);
  assert.equal(mods.modulesForWeb().find((m) => m.id === 'relay')!.own, undefined);
  const items = [{ name: 'LICHT', pin: 21, pin2: 22, type: 'demo', address: 0x5c, ha: true }];
  io.validateIo(items);
  const h = io.ioHeader({ name: 'dev' } as DeviceDef, items, { withLib: true, ha: true, family: 'esp32' });
  assert.match(h, /#include <DemoLight\.h>/);
  assert.match(h, /DemoLight LICHT\{Wire, 0x5c, 2000\};/);
  assert.match(h, /HaSensor licht\{"licht"\};/);
  assert.deepEqual(own.ownModuleDirs(['relay', 'demo', 'demo']), [{ id: 'demo', dir: path.join(MOD, 'demo') }]);
  const h1 = await own.moduleHash(path.join(MOD, 'demo'));
  fs.appendFileSync(path.join(MOD, 'demo', 'src', 'DemoLight.h'), '// x\n');
  assert.notEqual(await own.moduleHash(path.join(MOD, 'demo')), h1, 'geänderter Modul-Code = andere Firmware-Kennung');
});

test('eingebaute Module: nach Entfernen aller eigenen genau wie vorher (Reihenfolge, Listen)', async () => {
  clear();
  await own.scanOwnModules();
  assert.deepEqual([...io.IO_TYPES], builtinTypes);
  assert.equal(JSON.stringify([io.SENSOR_TYPES, io.I2C_TYPES, io.SENSOR_VALUES, io.I2C_ADDR, io.EXTRA_PINS, io.SENSOR_LIBS, io.OUTPUT_TYPES, io.INPUT_TYPES, LIB_HEADER]), builtinMeta);
});

test('Ablehnungen: je Grund eine klare Meldung, der Rest wird trotzdem geladen', async () => {
  const cases: [string, Record<string, string | Buffer>, RegExp][] = [
    ['relay', files('relay'), /darf kein eingebautes Modul ersetzen/],
    ['anders', files('demo2'), /Ordnername „anders“ muss die id „demo2“ sein/],
    ['nolic', (() => { const f = files('nolic'); delete (f as Record<string, string>).LICENSE; return f; })(), /LICENSE fehlt/],
    ['noprops', (() => { const f = files('noprops'); delete (f as Record<string, string>)['library.properties']; return f; })(), /library\.properties fehlt/],
    ['noformat', files('noformat', { format: undefined }), /format: 1/],
    ['badver', files('badver', { version: '1.0' }), /version: x\.y\.z/],
    ['nolicense', files('nolicense', { license: undefined }), /license: SPDX/],
    ['noinc', files('noinc', { include: 'Fehlt.h' }), /include: src\/Fehlt\.h fehlt/],
    ['badjson', { ...files('badjson'), 'module.json': '{ "id": ' }, /kein gültiges JSON/],
    ['badname', files('badname', {}, { 'src/a b.h': '' }), /Dateiname nicht erlaubt: src\/a b\.h/],
    ['big', { ...files('big'), 'src/big.bin': Buffer.alloc(own.MAX_BYTES + 1) }, /größer als 1 MB/],
    ['libfile', files('libfile', {}, { 'src/SketchyardIO.h': '' }), /src\/SketchyardIO\.h: gleicher Name wie eine Datei der Geräte-Bibliothek/],
    ['libclass', files('libclass', { class: 'SyDHT22' }), /Klasse SyDHT22: gibt es schon in der Geräte-Bibliothek/],
    ['reserved', { ...files('reserved'), 'library.properties': 'name=Sketchyard\nversion=1.0.0\n' }, /Name Sketchyard ist reserviert/],
    ['badhdr', files('badhdr', { libs: [{ lib: 'DHT sensor library@1.4.7', header: 'Other.h' }] }), /libs DHT sensor library: header differs/],
    ['badpin', files('badpin', { pins: [{ key: 'pin2', need: 'in' }] }), /pins: first entry is pin/],
    ['ownfield', files('ownfield', { own: { dir: 'C:/' } }), /own: not allowed/],
    ['corehdr', files('corehdr', {}, { 'src/WiFi.h': '' }), /src\/WiFi\.h: gleicher Name wie ein Header des Arduino-Cores/],
    ['corehdr2', files('corehdr2', {}, { 'src/util/wire.h': '' }), /src\/util\/wire\.h: gleicher Name wie ein Header/],
  ];
  clear();
  put('demo', files('demo'));
  for (const [folder, f] of cases) put(folder, f);
  const list = await own.scanOwnModules();
  for (const [folder, , re] of cases) {
    const m = list.find((x) => x.folder === folder)!;
    assert.equal(m?.status, 'rejected', folder);
    assert.match(m.reason!, re, `${folder}: ${m.reason}`);
  }
  assert.equal(list.find((x) => x.folder === 'demo')!.status, 'ok');
  assert.deepEqual(io.IO_TYPES, [...builtinTypes, 'demo'], 'nur das gültige Modul gilt');
  // Zeile mit einem abgelehnten Modul: klare Meldung statt „unbekannte Art“
  assert.throws(() => io.validateIo([{ name: 'X', pin: 4, type: 'nolic' }]), /eigenes Modul „nolic“ ist nicht verfügbar: LICENSE fehlt/);
  // Grund folgt der Sprache der Anfrage (Liste und Fehlermeldung)
  const { withLang } = await import('../src/i18n.js');
  assert.equal(withLang('en', () => own.ownModules().find((x) => x.folder === 'nolic')!.reason), 'LICENSE missing');
  assert.equal(withLang('de', () => own.ownModules().find((x) => x.folder === 'nolic')!.reason), 'LICENSE fehlt');
  assert.throws(() => withLang('en', () => io.validateIo([{ name: 'X', pin: 4, type: 'nolic' }])), /own module “nolic” is not available: LICENSE missing \(Settings → Modules\)/);
  assert.equal(list.find((x) => x.folder === 'anders')!.id, 'demo2', 'id aus module.json, auch wenn abgelehnt');
  // eingebaute Art bleibt die eingebaute
  assert.equal(mods.moduleOf('relay')!.own, undefined);
});

test('Beispiel aus der Doku-Seite „Eigene Module“ wird angenommen (en und de)', async () => {
  for (const l of ['en', 'de']) {
    clear();
    const md = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'tools', 'docs', 'pages', l, 'own-modules.md'), 'utf8');
    const json = /```json\n([\s\S]*?)\n```/.exec(md)![1];
    const m = JSON.parse(json);
    put(m.id, { 'module.json': json, 'library.properties': `name=${m.id}\nversion=1.0.0\n`, LICENSE: 'MIT\n', [`src/${m.include}`]: '#pragma once\n' });
    const r = (await own.scanOwnModules()).find((x) => x.id === m.id);
    assert.equal(r?.status, 'ok', `${l}: ${r?.reason}`);
  }
  clear();
  await own.scanOwnModules();
});

test('Entfernen eines abgelehnten Moduls mit ungültiger id (Sonderzeichen) – kein Absturz (Abnahme M2)', async () => {
  clear();
  put('klammer', files('a(b'));
  fs.mkdirSync(path.join(data, 'devices'), { recursive: true });
  fs.writeFileSync(path.join(data, 'devices', 'kaputt.yaml'), 'name: kaputt\nio: [ { name: X, pin: 4, type: "a(b" } ]\n');
  try {
    const m = (await own.scanOwnModules()).find((x) => x.folder === 'klammer')!;
    assert.equal(m.status, 'rejected');
    assert.equal(m.id, 'a(b');
    await assert.rejects(own.removeOwnModule('klammer'), /Wird noch verwendet von: kaputt/);
    fs.rmSync(path.join(data, 'devices', 'kaputt.yaml'));
    await own.removeOwnModule('klammer');
    assert.ok(!fs.existsSync(path.join(MOD, 'klammer')));
  } finally {
    fs.rmSync(path.join(data, 'devices', 'kaputt.yaml'), { force: true });
  }
});

test('Link im Modul-Ordner wird abgelehnt', async (t) => {
  clear();
  put('linky', files('linky'));
  try {
    fs.symlinkSync(path.join(MOD, 'linky', 'LICENSE'), path.join(MOD, 'linky', 'src', 'x.h'), 'file');
  } catch {
    t.skip('keine Rechte für Links auf diesem System');
    return;
  }
  assert.match((await reason('linky'))!.reason!, /Verknüpfungen sind nicht erlaubt: src\/x\.h/);
});

test('zwei Module mit derselben id: das zweite wird abgelehnt', async () => {
  clear();
  put('demo', files('demo'));
  put('git/x@' + 'a'.repeat(40), files('demo'));
  const list = await own.scanOwnModules();
  assert.equal(list.find((m) => m.folder === 'demo')!.status, 'ok');
  assert.match(list.find((m) => m.source === 'git')!.reason!, /id „demo“ doppelt/);
});

test('mitgeliefertes Modul modbus_tcp: gilt, nicht entfernbar, gleiche id lokal abgelehnt', async () => {
  clear();
  put('modbus_tcp', files('modbus_tcp'));
  const list = await own.scanOwnModules();
  const b = list.find((m) => m.source === 'bundled' && m.id === 'modbus_tcp')!;
  assert.deepEqual([b.status, b.folder], ['ok', 'bundled/modbus_tcp']);
  assert.match(list.find((m) => m.folder === 'modbus_tcp')!.reason!, /id „modbus_tcp“ gehört einem Modul, das mit Sketchyard kommt/);
  assert.ok(io.IO_TYPES.includes('modbus_tcp'));
  assert.equal(mods.modulesForWeb().find((m) => m.id === 'modbus_tcp')!.own, 'bundled');
  await assert.rejects(own.removeOwnModule('bundled/modbus_tcp'), /mit Sketchyard kommt, lässt sich nicht entfernen/);
  assert.deepEqual(own.ownModuleDirs(['modbus_tcp']).map((d) => d.dir), [path.join(own.BUNDLED_MODULES_DIR, 'modbus_tcp')]);
  clear();
  await own.scanOwnModules();
});

test('Git: richtiger Commit, auch wenn der Branch weiter ist; falscher Hash; Branch statt Hash; Link; Entfernen', async () => {
  clear();
  await own.scanOwnModules();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-ownmod-repo-'));
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-ownmod-bad-'));
  const srv = await gitServer({ lux: repo, bad });
  try {
    await initRepo(repo);
    const c1 = await commitFiles(repo, files('lux'));
    const c2 = await commitFiles(repo, { ...files('lux'), 'module.json': 'kaputt' }, c1);
    assert.notEqual(c1, c2);
    const url = `${srv.base}/lux.git`;
    // Branch, Tag, kurzer Hash: abgelehnt, bevor das Netz gefragt wird
    for (const c of ['main', 'v1.0.0', c1.slice(0, 7), c1.toUpperCase()]) assert.throws(() => own.parseModuleGit(url, c, true), /Commit: der volle Hash/);
    assert.throws(() => own.parseModuleGit(url, c1), /https:\/\//, 'http nur für Tests auf 127.0.0.1');
    assert.throws(() => own.parseModuleGit('https://example.invalid/x.git#main', c1), /https:\/\//);
    assert.equal(srv.hits.length, 0);

    const m = await own.addGitModule(url, c1, undefined, { localHttp: true });
    assert.deepEqual([m.id, m.status, m.source, m.commit, m.url, m.folder], ['lux', 'ok', 'git', c1, url, `git/lux@${c1}`]);
    const dir = path.join(MOD, 'git', `lux@${c1}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'module.json'), 'utf8')).id, 'lux', 'Inhalt von Commit 1, nicht vom Branch-Stand');
    assert.ok(!fs.existsSync(path.join(dir, '.git')));
    assert.ok(io.IO_TYPES.includes('lux'));

    // Commit 2 ist kaputt → abgelehnt, nichts bleibt liegen
    await assert.rejects(own.addGitModule(url, c2, undefined, { localHttp: true }), /Modul lux: module\.json ist kein gültiges JSON/);
    await assert.rejects(own.addGitModule(url, 'f'.repeat(40), undefined, { localHttp: true }), /Commit ffffffffffff gibt es in diesem Repository nicht/);
    assert.deepEqual(fs.readdirSync(path.join(MOD, 'git')), [`lux@${c1}`]);

    // Link im Baum (mode 120000) → abgelehnt, ohne etwas zu schreiben
    await initRepo(bad);
    const cl = await commitFiles(bad, { ...files('badlink'), 'src/x.h': { link: '../../../../etc/passwd' } });
    await assert.rejects(own.addGitModule(`${srv.base}/bad.git`, cl, undefined, { localHttp: true }), /Verknüpfungen sind nicht erlaubt: src\/x\.h/);
    assert.deepEqual(fs.readdirSync(path.join(MOD, 'git')), [`lux@${c1}`]);

    // M1: Benutzer/Token in der Adresse → abgelehnt, bevor das Netz gefragt wird
    const hits = srv.hits.length;
    for (const u of ['https://user:tok@example.invalid/x.git', 'https://tok@example.invalid/x.git'])
      assert.throws(() => own.parseModuleGit(u, c1, true), /private Repositories werden nicht unterstützt/, u);
    assert.throws(() => own.parseModuleGit(`${srv.base.replace('http://', 'http://u:p@')}/lux.git`, c1, true), /https:\/\//);
    assert.equal(srv.hits.length, hits);
    // eine alte .sketchyard.json mit Zugangsdaten zeigt sie nirgends
    const metaFile = path.join(dir, '.sketchyard.json');
    const meta = fs.readFileSync(metaFile, 'utf8');
    fs.writeFileSync(metaFile, JSON.stringify({ url: 'https://user:geheim@example.invalid/lux.git', commit: c1 }));
    const shown = (await own.scanOwnModules()).find((m) => m.id === 'lux')!;
    assert.equal(shown.url, 'https://example.invalid/lux.git');
    assert.ok(!JSON.stringify(own.ownModules()).includes('geheim'));
    fs.writeFileSync(metaFile, meta);
    await own.scanOwnModules();

    // N1: Größe und Zeit beim Holen begrenzt, nichts bleibt liegen
    await assert.rejects(own.addGitModule(`${srv.base}/bad.git`, cl, undefined, { localHttp: true, limits: { bytes: 100, ms: 60_000 } }), /Repository größer als/);
    await assert.rejects(own.addGitModule(`${srv.base}/bad.git`, cl, undefined, { localHttp: true, limits: { bytes: 1e9, ms: 0 } }), /keine Antwort innerhalb/);
    assert.deepEqual(fs.readdirSync(path.join(MOD, 'git')), [`lux@${c1}`]);

    // N3: Windows-Gerätenamen und Punkt am Ende → abgelehnt
    for (const bad3 of ['src/aux.h', 'CON', 'src/com1.txt', 'src/x.h.']) {
      const cw = await commitFiles(bad, { ...files('winname'), [bad3]: '// x' }, cl);
      await assert.rejects(own.addGitModule(`${srv.base}/bad.git`, cw, undefined, { localHttp: true }), /Dateiname nicht erlaubt/, bad3);
    }
    assert.deepEqual(fs.readdirSync(path.join(MOD, 'git')), [`lux@${c1}`]);

    // Entfernen nur ohne Nutzer
    fs.mkdirSync(path.join(data, 'devices'), { recursive: true });
    fs.writeFileSync(
      path.join(data, 'devices', 'licht.yaml'),
      'name: licht\nproject: licht\nboard:\n  core: esp32:esp32@3.0.0\n  fqbn: esp32:esp32:esp32\nio:\n  - { name: LUX, pin: 21, pin2: 22, type: lux }\n',
    );
    await assert.rejects(own.removeOwnModule(`git/lux@${c1}`), /Wird noch verwendet von: licht/);
    fs.rmSync(path.join(data, 'devices', 'licht.yaml'));
    await own.removeOwnModule(`git/lux@${c1}`);
    assert.ok(!io.IO_TYPES.includes('lux'));
    await assert.rejects(own.removeOwnModule('../projects'), /Modul nicht gefunden/);
  } finally {
    await srv.close();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(bad, { recursive: true, force: true });
  }
});

test('HA-App: SKETCHYARD_MODULES_DIR ersetzt DATA/modules (Lesen, Anlegen); ohne Variable wie vorher', async () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-cfg-'));
  const dir = path.join(cfg, 'modules');
  try {
    assert.equal(own.MODULES_DIR(), path.resolve(MOD));
    assert.deepEqual(own.modulesWhere(), { dir: path.resolve(MOD), ha: false });
    process.env.SKETCHYARD_MODULES_DIR = dir;
    process.env.SUPERVISOR_TOKEN = 'test';
    assert.deepEqual(own.modulesWhere(), { dir: path.resolve(dir), ha: true });
    for (const [p, v] of Object.entries(files('cfglight'))) {
      fs.mkdirSync(path.dirname(path.join(dir, 'cfglight', p)), { recursive: true });
      fs.writeFileSync(path.join(dir, 'cfglight', p), v);
    }
    assert.ok(localOnly(await own.scanOwnModules()).some((m) => m.id === 'cfglight'));
    const made = await own.createOwnModule({ id: 'cfgwiz', title: { en: 'Cfg', de: 'Cfg' }, addresses: ['0x40'], values: [{ key: 't', name: { en: 'T', de: 'T' }, unit: '', device_class: '', decimals: 1 }], license: 'MIT', author: 'Test' });
    assert.equal(path.dirname(made.dir), path.resolve(dir));
    assert.ok(!fs.existsSync(path.join(MOD, 'cfgwiz')), 'nichts im Datenordner');
  } finally {
    delete process.env.SKETCHYARD_MODULES_DIR;
    delete process.env.SUPERVISOR_TOKEN;
    fs.rmSync(cfg, { recursive: true, force: true });
    await own.scanOwnModules();
  }
  assert.ok(!io.IO_TYPES.includes('cfglight'));
});