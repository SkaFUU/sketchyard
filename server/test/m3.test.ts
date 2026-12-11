// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Eigener Datenordner, bevor die App-Module geladen werden
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-m3-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const w = (rel: string, content: string | Buffer) => {
  const f = path.join(data, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
};
const dev = (name: string, extra = '') =>
  `# Kommentar bleibt\nname: ${name}\nproject: blink\n${extra}board:\n  core: esp8266:esp8266@3.1.2\n  fqbn: esp8266:esp8266:nodemcuv2\n  options: {}\nota:\n  host: 127.0.0.1\n  port: 1\n  password: !secret dach_ota\n`;

w('devices/dach.yaml', dev('dach', 'protected: true\n'));
w('devices/werkstatt.yaml', dev('werkstatt'));
w('projects/blink/blink.ino', 'void setup() {\n}\n\nvoid loop() {\n}\n');
w('projects/blink/src/helfer.h', '#pragma once\n');
w('secrets.yaml', '# Zugangsdaten\ndach_ota: "Geheim-Dach-77"\nwifi_password: "WlanPasswort99"\n');
w('libraries/local/MeineLib@1.0.0/library.properties', 'name=MeineLib\nversion=1.0.0\n');
w('libraries/local/MeineLib@1.0.0/src/MeineLib.h', '#pragma once\n');
w('settings.json', JSON.stringify({ indexUrls: ['https://example.org/package_x_index.json'] }, null, 2));
w('state.json', JSON.stringify({ dach: { lastFlash: { id: '20261201-120000', version: '1.0.0', at: 1, ok: true } } }));
for (const id of ['20261201-120000', '20261201-130000']) {
  w(`firmware/dach/${id}/firmware.bin`, Buffer.from(id));
  w(`firmware/dach/${id}/meta.json`, JSON.stringify({ id, device: 'dach', project: 'blink', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', builtAt: '2026-12-01T12:00:00Z', files: ['firmware.bin'], sha256: '', md5: '' }));
}

// B1: Gerät ohne ota.host, meldet eine IP per MQTT
w('devices/ohneadr.yaml', dev('ohneadr').replace('host: 127.0.0.1', 'host: ""'));
w('firmware/ohneadr/20261201-120000/firmware.bin', Buffer.from('x'));
w('firmware/ohneadr/20261201-120000/meta.json', JSON.stringify({ id: '20261201-120000', device: 'ohneadr', project: 'blink', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', builtAt: '2026-12-01T12:00:00Z', files: ['firmware.bin'], sha256: '', md5: '' }));

const store = await import('../src/store.js');
const { jobs } = await import('../src/jobs.js');
const flash = await import('../src/flash.js');
const backup = await import('../src/backup.js');
const projects = await import('../src/projects.js');
await store.loadSecrets();

// ---------- Schutz ----------

const failOf = async (j: ReturnType<typeof flash.startFlash>) => (await jobs.wait(j)).error ?? '';

test('Geschützt: OTA ohne/mit falscher Bestätigung, aus HA und KI abgelehnt', async () => {
  const def = await store.loadDevice('dach');
  assert.throws(() => flash.checkProtection(def, { source: 'ui' }), /Gerätenamen genau eintippen/);
  assert.throws(() => flash.checkProtection(def, { source: 'ui', confirm: 'Dach' }), /eintippen/);
  assert.throws(() => flash.checkProtection(def, { source: 'mqtt', confirm: 'dach' }), /nicht aus Home Assistant/);
  assert.throws(() => flash.checkProtection(def, { source: 'mcp', confirm: 'dach' }), /KI/);
  assert.doesNotThrow(() => flash.checkProtection(def, { source: 'ui', confirm: ' dach ' }));
  await assert.rejects(flash.assertFlashAllowed('dach', { source: 'ui' }), /eintippen/);
  // Aufgaben selbst prüfen auch (falls ein Aufrufer die Vorab-Prüfung vergisst)
  assert.match(await failOf(flash.startFlash('dach', undefined, { source: 'ui' })), /geschützt/);
  assert.match(await failOf(flash.startFlash('dach', '20261201-120000', { source: 'mqtt', confirm: 'dach' })), /geschützt/); // Zurückrollen
  assert.match(await failOf(flash.startUsbFlash('dach', 'COM99', undefined, { source: 'ui' })), /geschützt/);
});

test('Geschützt mit richtiger Bestätigung: Schutz lässt durch (scheitert erst später)', async () => {
  const err = await failOf(flash.startFlash('dach', undefined, { source: 'ui', confirm: 'dach' }));
  assert.doesNotMatch(err, /geschützt/);
});

test('B1: Ersatz-IP nur mit passender bestätigter Adresse aus der Oberfläche', async () => {
  const { setReport } = await import('../src/devstate.js');
  setReport('ohneadr', { ip: '192.0.2.60' });
  // UI bestätigt eine andere IP, als das Gerät jetzt meldet → Abbruch vor jeder Übertragung
  const j = flash.startFlash('ohneadr', undefined, { source: 'ui', expectHost: '192.0.2.61' });
  assert.match(await failOf(j), /meldet jetzt 192\.0\.2\.60 statt der bestätigten 192\.0\.2\.61/);
  assert.doesNotMatch(j.log.join('\n'), /→ 192\.0\.2/);
  // HA und KI: kein Ersatz, auch wenn eine Status-IP existiert
  assert.match(await failOf(flash.startFlash('ohneadr', undefined, { source: 'mqtt' })), /Adresse fehlt/);
  assert.match(await failOf(flash.startFlash('ohneadr', undefined, { source: 'mcp' })), /Adresse fehlt/);
  // UI ohne Bestätigung: kein Ersatz
  assert.match(await failOf(flash.startFlash('ohneadr', undefined, { source: 'ui' })), /host fehlt/);
});

test('Ungeschütztes Gerät: keine Bestätigung nötig, auch aus HA', async () => {
  const def = await store.loadDevice('werkstatt');
  assert.doesNotThrow(() => flash.checkProtection(def, { source: 'mqtt' }));
});

// ---------- Secrets verdeckt ----------

test('Secrets erscheinen nie im Log, in Fehlern oder Ergebnissen', async () => {
  assert.equal(store.redactSecrets('Passwort Geheim-Dach-77 falsch'), 'Passwort •••• falsch');
  const j = jobs.start('test', 'Schwärzung', {}, async (ctx) => {
    ctx.log('sende WlanPasswort99 an Gerät');
    return { msg: 'x Geheim-Dach-77 y' };
  });
  await jobs.wait(j);
  assert.ok(!j.log.join('\n').includes('WlanPasswort99'));
  assert.equal((j.result as { msg: string }).msg, 'x •••• y');
  const j2 = jobs.start('test', 'Fehler', {}, async () => {
    throw new Error('abgelehnt: Geheim-Dach-77');
  });
  await jobs.wait(j2);
  assert.equal(j2.error, 'abgelehnt: ••••');
  // neue Werte nach dem Speichern ebenfalls
  await store.writeSecretsText('# Zugangsdaten\ndach_ota: "Geheim-Dach-77"\nwifi_password: "WlanPasswort99"\nneu: "GanzNeu123"\n');
  assert.equal(store.redactSecrets('GanzNeu123'), '••••');
});

// ---------- Sicherung ----------

function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string, rel: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (['jobs.json', 'builds', 'arduino', 'indexes', 'cores', 'bin'].includes(r)) continue;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else {
        let c = fs.readFileSync(path.join(d, e.name));
        if (r === 'state.json') c = Buffer.from(JSON.stringify(JSON.parse(c.toString())));
        out.set(r, crypto.createHash('sha256').update(c).digest('hex'));
      }
    }
  };
  walk(data, '');
  return out;
}

test('Sicherung: Export → leerer Datenordner → Import → identisch', async () => {
  const before = snapshot();
  const { buffer, filename } = await backup.createBackup({ secrets: true, firmware: 'all' });
  assert.match(filename, /^sketchyard-sicherung-.*\.zip$/);
  // Datenordner leeren
  for (const e of fs.readdirSync(data)) fs.rmSync(path.join(data, e), { recursive: true, force: true });
  const st = await backup.stageBackup(buffer);
  assert.ok(st.items.length >= 8);
  assert.ok(st.items.every((i) => i.status === 'new'), JSON.stringify(st.items.filter((i) => i.status !== 'new')));
  // Secret-Werte gehen nicht in die Vorschau
  assert.ok(!JSON.stringify(st).includes('Geheim-Dach-77'));
  await backup.applyBackup(st.upload, {});
  const afterSnap = snapshot();
  assert.deepEqual([...afterSnap.entries()].sort(), [...before.entries()].sort());
});

test('Sicherung erneut einlesen: alles „gleich“; geänderte Einträge nur auf Wunsch ersetzt', async () => {
  const { buffer } = await backup.createBackup({ secrets: true, firmware: 'flashed' });
  fs.writeFileSync(path.join(data, 'projects', 'blink', 'blink.ino'), '// lokal geändert\n');
  await store.setSecret('dach_ota', 'AnderesPasswort1');
  const st = await backup.stageBackup(buffer);
  const by = (k: string) => st.items.find((i) => i.key === k)!;
  assert.equal(by('device:dach').status, 'same');
  assert.equal(by('project:blink').status, 'different');
  assert.equal(by('secret:dach_ota').status, 'different');
  assert.equal(by('secret:wifi_password').status, 'same');
  // nur der geflashte Stand ist dabei
  assert.ok(st.items.some((i) => i.key === 'firmware:dach/20261201-120000'));
  assert.ok(!st.items.some((i) => i.key === 'firmware:dach/20261201-130000'));
  // Standard: Geändertes bleibt
  await backup.applyBackup(st.upload, {});
  assert.equal(fs.readFileSync(path.join(data, 'projects', 'blink', 'blink.ino'), 'utf8'), '// lokal geändert\n');
  // Ersetzen auf Wunsch
  const st2 = await backup.stageBackup(buffer);
  await backup.applyBackup(st2.upload, { 'project:blink': 'replace', 'secret:dach_ota': 'replace' });
  assert.match(fs.readFileSync(path.join(data, 'projects', 'blink', 'blink.ino'), 'utf8'), /void setup/);
  assert.equal((await store.loadSecrets()).dach_ota, 'Geheim-Dach-77');
});

test('Sicherung ohne Secrets enthält keine Passwörter', async () => {
  // auch wenn Firmware gewünscht: darin sind Passwörter eingebaut → nicht dabei
  w('firmware/dach/20261201-140000/firmware.bin', Buffer.from('WIFI WlanPasswort99 OTA Geheim-Dach-77'));
  const { buffer, filename } = await backup.createBackup({ secrets: false, firmware: 'all' });
  assert.match(filename, /ohne-secrets/);
  assert.ok(!buffer.includes('Geheim-Dach-77'));
  assert.ok(!buffer.includes('WlanPasswort99'));
  const st = await backup.stageBackup(buffer);
  assert.ok(!st.items.some((i) => i.kind === 'secret' || i.kind === 'firmware'));
});

test('Keine Sketchyard-Sicherung → verständlicher Fehler', async () => {
  await assert.rejects(backup.stageBackup(Buffer.from('kein zip')), /ZIP|Sicherung/);
});

// ---------- Projektvorlage und Neues Modul ----------

test('Vorlage: schlanke .ino, Module unter src/', async () => {
  await projects.createProjectFrom('vorlage', 'modules');
  const files = (await store.projectFiles('vorlage')).filter((f) => !f.dir).map((f) => f.path);
  assert.deepEqual(files.sort(), ['src/blinker.cpp', 'src/blinker.h', 'src/config.h', 'vorlage.ino'].sort());
  const main = fs.readFileSync(path.join(data, 'projects', 'vorlage', 'vorlage.ino'), 'utf8');
  assert.match(main, /#include <Sketchyard\.h>/);
  assert.match(main, /node\.begin\(\);[\s\S]*node\.loop\(\);/);
  await projects.createProjectFrom('leer', 'empty');
  assert.deepEqual((await store.projectFiles('leer')).map((f) => f.path), ['leer.ino']);
});

test('Neues Modul: Vorschau zeigt Änderung, erst „Anwenden“ schreibt', async () => {
  const c = await projects.moduleChange('vorlage', 'pumpe');
  assert.deepEqual(c.files.map((f) => f.path), ['src/pumpe.h', 'src/pumpe.cpp']);
  assert.match(c.ino.after, /#include "src\/blinker\.h"\n#include "src\/pumpe\.h"\n/);
  assert.match(c.ino.after, /Blinker blinker\(LED_PIN, BLINK_MS\);\nPumpe pumpe;\n/);
  assert.match(c.ino.after, /  pumpe\.begin\(\);\n\}/);
  assert.match(c.ino.after, /blinker\.update\(\);\n  pumpe\.update\(\);\n\}/);
  assert.ok(!fs.existsSync(path.join(data, 'projects', 'vorlage', 'src', 'pumpe.h')), 'Vorschau schreibt nichts');
  await projects.applyModule('vorlage', 'pumpe', c.ino.before);
  assert.ok(fs.existsSync(path.join(data, 'projects', 'vorlage', 'src', 'pumpe.cpp')));
  await assert.rejects(projects.moduleChange('vorlage', 'pumpe'), /gibt es schon/);
  // leere .ino ohne Includes
  const e = await projects.moduleChange('leer', 'heizkreis_1');
  assert.match(e.ino.after, /^#include "src\/heizkreis_1\.h"\n\nHeizkreis1 heizkreis1;\n/);
  assert.match(e.ino.after, /void setup\(\) \{\n  heizkreis1\.begin\(\);\n\}/);
  // veraltete Vorschau wird nicht angewendet
  await assert.rejects(projects.applyModule('leer', 'heizkreis_1', 'alt'), /inzwischen geändert/);
});

test('Umbenennen und Ordner', async () => {
  await projects.makeDir('leer', 'data');
  assert.ok((await store.projectFiles('leer')).some((f) => f.path === 'data' && f.dir));
  await store.writeProjectFile('leer', 'notiz.txt', 'x');
  await projects.renamePath('leer', 'notiz.txt', 'doc/notiz.md');
  assert.ok(fs.existsSync(path.join(data, 'projects', 'leer', 'doc', 'notiz.md')));
  await assert.rejects(projects.renamePath('leer', 'leer.ino', 'x.ino'), /Hauptdatei/);
  await assert.rejects(projects.renamePath('leer', 'doc/notiz.md', '../ausbruch.md'), /Ungültiger Pfad/);
});
