// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Assistent „Neues Modul“ (I2C) und ZIP hin/zurück: erzeugtes Modul wird angenommen und gilt in
 * Prüfung und Header; ungültige Eingaben und belegte ids werden abgelehnt; ZIP-Upload mit denselben
 * Prüfungen wie ein Ordner, Überschreiben nur nach Rückfrage, böse ZIPs bleiben draußen.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-wizard-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

await import('./lang-de.js');
const io = await import('../src/io.js');
const own = await import('../src/ownmodules.js');
const wiz = await import('../src/modulewizard.js');
const { withLang } = await import('../src/i18n.js');
type DeviceDef = import('../src/store.js').DeviceDef;

const MOD = path.join(data, 'modules');
const clear = async () => {
  fs.rmSync(MOD, { recursive: true, force: true });
  await own.scanOwnModules();
};

const input = (extra: Record<string, unknown> = {}) => ({
  id: 'lux_demo',
  title: { en: 'Light demo', de: 'Licht-Demo' },
  addresses: ['0x23', '0x5C'],
  interval_ms: 5000,
  values: [
    { key: 'l', name: { en: 'Illuminance', de: 'Helligkeit' }, unit: 'lx', device_class: 'illuminance', decimals: 0 },
    { key: 't', name: { en: 'Temperature', de: 'Temperatur' }, unit: '°C', device_class: 'temperature' },
  ],
  author: 'Test Person',
  ...extra,
});

test('erzeugtes Modul wird angenommen und gilt in Prüfung und Header', async () => {
  await clear();
  const r = await own.createOwnModule(input());
  assert.equal(r.module.status, 'ok', r.module.reason);
  assert.equal(r.module.id, 'lux_demo');
  assert.equal(r.module.version, '0.1.0');
  assert.equal(r.module.license, 'MIT');
  assert.equal(r.dir, path.join(MOD, 'lux_demo'));
  for (const f of ['module.json', 'library.properties', 'LICENSE', 'README.md', 'src/SyLuxDemo.h']) assert.ok(fs.existsSync(path.join(r.dir, f)), f);
  assert.deepEqual(io.I2C_ADDR.lux_demo, [0x23, 0x5c]);

  const items = [{ name: 'LICHT', pin: 21, pin2: 22, type: 'lux_demo', address: 0x5c, ha: true }];
  io.validateIo(items);
  const h = io.ioHeader({ name: 'dev' } as DeviceDef, items, { withLib: true, ha: true, family: 'esp32' });
  assert.match(h, /#include <SyLuxDemo\.h>/);
  assert.match(h, /SyLuxDemo LICHT\{Wire, 21, 22, 0x5c, 5000\};/);
  assert.match(h, /LICHT\.attachL\(ha\.\w+\);/);
  assert.match(h, /LICHT\.attachT\(ha\.\w+\);/);

  // Autor nur, was eingegeben wurde – kein Name von uns
  const lic = fs.readFileSync(path.join(r.dir, 'LICENSE'), 'utf8');
  assert.match(lic, /^MIT License\n\nCopyright \(c\) \d{4} Test Person\n/);
  const all = ['module.json', 'library.properties', 'LICENSE', 'README.md', 'src/SyLuxDemo.h'].map((f) => fs.readFileSync(path.join(r.dir, f), 'utf8')).join('\n');
  assert.doesNotMatch(all, /Thallmayer|MT-Automation|SkaFUU/);

  // readValues() leer → false → Werte NAN, HA „nicht verfügbar“ (nie 0)
  const cpp = fs.readFileSync(path.join(r.dir, 'src/SyLuxDemo.h'), 'utf8');
  assert.match(cpp, /\/\/ TODO: fill readValues\(\)/);
  assert.match(cpp, /return false;\s+\/\/ TODO: return true once v\[\] is filled – until then HA shows "unavailable"/);
  assert.match(cpp, /s\.setAvailability\(false\);\s+\/\/ "unavailable" until the first valid measurement/);
  assert.match(cpp, /float l\(\) const \{ return v_\[0\]; \}/);
  assert.match(cpp, /void attachT\(HaSensor& s\) \{ prep\(1, s, "temperature", "\\xC2\\xB0" "C", 1\); \}/);
  assert.match(cpp, /SPDX-FileCopyrightText: \d{4} Test Person/);
  // README in der Sprache der Anfrage (Tests: Deutsch), mit TODO-Satz zu „nicht verfügbar“
  const md = fs.readFileSync(path.join(r.dir, 'README.md'), 'utf8');
  assert.match(md, /nicht verfügbar/);
  assert.match(md, /Prüfliste/);
});

test('ungültige Eingaben werden abgelehnt', () => {
  const bad = (extra: Record<string, unknown>, re: RegExp) => assert.throws(() => wiz.checkWizard(input(extra)), re);
  bad({ id: 'Lux' }, /id: a-z/);
  bad({ id: '1lux' }, /id: a-z/);
  bad({ id: 'x' }, /id: a-z/);
  bad({ id: 'a_very_long_id_17' }, /id: a-z/);
  bad({ addresses: ['0x80'] }, /I2C-Adresse „0x80“: 0x08–0x77/);
  bad({ addresses: [0x7f] }, /I2C-Adresse „127“: 0x08–0x77/);
  bad({ addresses: ['0xFF'] }, /0x08–0x77/);
  bad({ addresses: ['0x03'] }, /0x08–0x77/);
  bad({ addresses: [] }, /mindestens eine/);
  bad({ addresses: ['0x23', '35'] }, /0x23 doppelt/);
  bad({ values: [] }, /Werte: mindestens einer/);
  const v = (key: string) => ({ key, name: { en: 'V', de: 'W' } });
  bad({ values: [v('a'), v('b'), v('c'), v('d'), v('e')] }, /Werte: höchstens 4/);
  bad({ values: [v('a'), v('a')] }, /„a“ doppelt/);
  bad({ values: [v('ok')] }, /reserviert/);
  bad({ values: [v('min')] }, /reserviert/);
  bad({ values: [v('T1')] }, /Kennung des Werts/);
  bad({ values: [{ key: 't', name: { en: 'Temp', de: '' } }] }, /Englisch und Deutsch/);
  bad({ values: [{ ...v('t'), device_class: 'Temp' }] }, /HA-Geräteklasse/);
  bad({ values: [{ ...v('t'), decimals: 7 }] }, /Nachkommastellen/);
  bad({ author: '' }, /Autor/);
  bad({ author: undefined }, /Autor/);
  bad({ license: 'GPL-3.0' }, /Lizenz/);
  bad({ interval_ms: 50 }, /Messen alle ms/);
  bad({ class: 'Sketchyard' }, /reserviert/);
  bad({ class: '9Foo' }, /Klasse/);
  // Englisch auch
  assert.throws(() => withLang('en', () => wiz.checkWizard(input({ addresses: ['0x80'] }))), /I2C address “0x80”: 0x08–0x77 \(7 bit\)/);
  // Vorgaben
  const ok = wiz.checkWizard(input({ interval_ms: undefined, license: undefined, values: [v('p')] }));
  assert.equal(ok.interval_ms, 10000);
  assert.equal(ok.license, 'MIT');
  assert.equal(ok.class, 'SyLuxDemo');
  assert.equal(ok.values[0].decimals, 1);
});

test('belegte id wird abgelehnt: eingebaut, mitgeliefert, eigenes Modul, vorhandener Ordner', async () => {
  await clear();
  await assert.rejects(own.createOwnModule(input({ id: 'sht3x' })), /eingebautes Modul/);
  await assert.rejects(own.createOwnModule(input({ id: 'modbus_tcp' })), /gehört einem Modul, das mit Sketchyard kommt/);
  await own.createOwnModule(input());
  const before = fs.readFileSync(path.join(MOD, 'lux_demo', 'module.json'), 'utf8');
  await assert.rejects(own.createOwnModule(input({ title: { en: 'Other', de: 'Anders' } })), /ein eigenes Modul mit dieser id gibt es schon \(lux_demo\)/);
  assert.equal(fs.readFileSync(path.join(MOD, 'lux_demo', 'module.json'), 'utf8'), before, 'nie überschreiben');
  // gleiche Klasse wie ein anderes eigenes Modul
  await assert.rejects(own.createOwnModule(input({ id: 'lux_two', class: 'SyLuxDemo' })), /Klasse SyLuxDemo: nutzt schon das Modul lux_demo/);
  // Ordner ohne Modul (noch nicht eingelesen) bleibt unangetastet
  fs.mkdirSync(path.join(MOD, 'handmade'), { recursive: true });
  fs.writeFileSync(path.join(MOD, 'handmade', 'notes.txt'), 'x');
  await assert.rejects(own.createOwnModule(input({ id: 'handmade' })), /handmade/);
  assert.ok(fs.existsSync(path.join(MOD, 'handmade', 'notes.txt')));
  // keine .tmp-Reste
  assert.deepEqual(fs.readdirSync(MOD).filter((n) => n.endsWith('.tmp')), []);
});

test('ZIP: herunterladen, bearbeiten, hochladen – Überschreiben nur nach Rückfrage', async () => {
  await clear();
  await own.createOwnModule(input());
  const { buffer, filename } = await own.ownModuleZip('lux_demo');
  assert.equal(filename, 'lux_demo-0.1.0.zip');
  const zip = new AdmZip(buffer);
  assert.deepEqual(zip.getEntries().map((e) => e.entryName).sort(), ['lux_demo/LICENSE', 'lux_demo/README.md', 'lux_demo/library.properties', 'lux_demo/module.json', 'lux_demo/src/SyLuxDemo.h']);

  // bearbeiten: readValues füllen, Version erhöhen
  const h = zip.readAsText('lux_demo/src/SyLuxDemo.h').replace('return false;  // TODO', 'v[0] = 1; v[1] = 2; return true;  // done');
  const m = JSON.parse(zip.readAsText('lux_demo/module.json'));
  m.version = '0.2.0';
  zip.updateFile('lux_demo/src/SyLuxDemo.h', Buffer.from(h));
  zip.updateFile('lux_demo/module.json', Buffer.from(JSON.stringify(m)));
  const edited = zip.toBuffer();

  const ask = await own.importOwnModuleZip(edited);
  assert.deepEqual(ask, { exists: { id: 'lux_demo', folder: 'lux_demo' } });
  assert.match(fs.readFileSync(path.join(MOD, 'lux_demo', 'module.json'), 'utf8'), /"0\.1\.0"/, 'ohne Bestätigung unverändert');
  const r = await own.importOwnModuleZip(edited, true);
  assert.ok('module' in r && r.module.status === 'ok' && r.module.version === '0.2.0');
  assert.match(fs.readFileSync(path.join(MOD, 'lux_demo', 'src', 'SyLuxDemo.h'), 'utf8'), /v\[0\] = 1; v\[1\] = 2; return true;/);
  assert.deepEqual(fs.readdirSync(MOD).filter((n) => n.endsWith('.tmp')), []);

  // neues Modul ohne obersten Ordner
  const flat = new AdmZip();
  for (const e of new AdmZip(edited).getEntries()) {
    let body = e.getData();
    if (e.entryName.endsWith('module.json')) body = Buffer.from(JSON.stringify({ ...m, id: 'lux_copy', class: 'SyLuxCopy', include: 'SyLuxCopy.h' }));
    const name = e.entryName.replace(/^lux_demo\//, '').replace('SyLuxDemo.h', 'SyLuxCopy.h');
    flat.addFile(name, name.endsWith('.h') ? Buffer.from(body.toString().replace(/SyLuxDemo/g, 'SyLuxCopy')) : body);
  }
  const r2 = await own.importOwnModuleZip(flat.toBuffer());
  assert.ok('module' in r2 && r2.module.id === 'lux_copy' && r2.module.status === 'ok', JSON.stringify(r2));
});

test('ZIP: gleiche Prüfung wie ein Ordner, böse ZIPs werden abgelehnt', async () => {
  await clear();
  await own.createOwnModule(input());
  const base = new AdmZip((await own.ownModuleZip('lux_demo')).buffer);
  const rebuilt = (change: (z: AdmZip) => void) => {
    const z = new AdmZip(base.toBuffer());
    change(z);
    return z.toBuffer();
  };
  // id eines mitgelieferten / eingebauten Moduls
  const withId = (id: string) => rebuilt((z) => z.updateFile('lux_demo/module.json', Buffer.from(JSON.stringify({ ...JSON.parse(z.readAsText('lux_demo/module.json')), id }))));
  await assert.rejects(own.importOwnModuleZip(withId('modbus_tcp'), true), /gehört einem Modul, das mit Sketchyard kommt/);
  await assert.rejects(own.importOwnModuleZip(withId('sht3x'), true), /eingebautes Modul/);
  // Prüfungen des Loaders (1b): LICENSE fehlt
  await assert.rejects(own.importOwnModuleZip(rebuilt((z) => z.deleteFile('lux_demo/LICENSE'))), /LICENSE fehlt/);
  // kein module.json
  await assert.rejects(own.importOwnModuleZip(rebuilt((z) => z.deleteFile('lux_demo/module.json'))), /module\.json fehlt/);
  // Pfade: .. und absolute, Sondernamen
  const raw = (name: string) => {
    const z = new AdmZip(base.toBuffer());
    z.addFile('placeholder', Buffer.from('x'));
    const e = z.getEntry('placeholder')!;
    e.entryName = name;
    return z.toBuffer();
  };
  await assert.rejects(own.importOwnModuleZip(raw('../evil.h')), /nicht erlaubt/);
  await assert.rejects(own.importOwnModuleZip(raw('lux_demo/../../evil.h')), /nicht erlaubt/);
  await assert.rejects(own.importOwnModuleZip(raw('/abs.h')), /nicht erlaubt/);
  await assert.rejects(own.importOwnModuleZip(raw('lux_demo/src/aux.h')), /nicht erlaubt/);
  // Link
  await assert.rejects(
    own.importOwnModuleZip(
      rebuilt((z) => {
        z.addFile('lux_demo/src/link.h', Buffer.from('/etc/passwd'));
        z.getEntry('lux_demo/src/link.h')!.attr = (0o120777 << 16) >>> 0;
      }),
    ),
    /Verknüpfungen sind nicht erlaubt: lux_demo\/src\/link\.h/,
  );
  // zu groß (Zip-Bombe: wenig gepackt, viel ausgepackt) und zu viele Dateien
  await assert.rejects(own.importOwnModuleZip(rebuilt((z) => z.addFile('lux_demo/big.txt', Buffer.alloc(1100 * 1024, 0)))), /größer als 1 MB/);
  await assert.rejects(
    own.importOwnModuleZip(
      rebuilt((z) => {
        for (let i = 0; i < 301; i++) z.addFile(`lux_demo/n/f${i}.txt`, Buffer.from('x'));
      }),
    ),
    /mehr als 300 Dateien/,
  );
  await assert.rejects(own.importOwnModuleZip(Buffer.from('not a zip at all')), /keine ZIP-Datei/);
  // nichts liegen geblieben, Modul unverändert
  assert.deepEqual(fs.readdirSync(MOD).filter((n) => n.endsWith('.tmp')).sort(), []);
  assert.equal((await own.scanOwnModules()).find((m) => m.folder === 'lux_demo')?.status, 'ok');
});

test('ZIP-Download: unbekannter Ordner wird abgelehnt', async () => {
  await assert.rejects(own.ownModuleZip('../../etc'), /nicht gefunden/);
  const b = await own.ownModuleZip('bundled/modbus_tcp');
  assert.ok(new AdmZip(b.buffer).getEntry('modbus_tcp/module.json'));
});
