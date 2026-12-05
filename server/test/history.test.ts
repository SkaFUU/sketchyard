// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// M7.4 Verlauf: feste Ignore-Liste, Secret-Prüfung vor jedem Eintrag, fremdes .git nur lesen,
// Eintrag beim Flashen, Zurückholen, Sicherung mit .git, Pakete/Datei-API nie ins .git.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import git from 'isomorphic-git';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-hist-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

// Testdaten: alle Werte erfunden
const WLAN_PW = 'WlanGeheim1';
fs.writeFileSync(path.join(data, 'secrets.yaml'), `wifi_ssid: "TestNetz"\nwifi_password: "${WLAN_PW}"\n`);
const w = (rel: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(data, rel)), { recursive: true });
  fs.writeFileSync(path.join(data, rel), text);
};
const r = (rel: string) => fs.readFileSync(path.join(data, rel), 'utf8');
w('devices/pumpe.yaml', 'name: pumpe\nproject: Garten\nboard: { core: "esp32:esp32@3.3.0", fqbn: "esp32:esp32:esp32c3" }\nsketchyard:\n  network: { type: wifi, ssid: !secret wifi_ssid, password: !secret wifi_password }\n');
w('projects/Garten/Garten.ino', '#include "src/pumpe.h"\nvoid setup() {}\nvoid loop() {}\n');
w('projects/Garten/src/pumpe.h', '// Pumpe v1\n');
w('projects/Garten/arduino_secrets.h', `#define PW "${WLAN_PW}"\n`); // fest ausgenommen
w('projects/Garten/build/out.bin', 'BUILD');
w('projects/Garten/sketchyard_config.h', `#define X "${WLAN_PW}"\n`); // erzeugt, ausgenommen

const h = await import('../src/history.js');
const store = await import('../src/store.js');
const backup = await import('../src/backup.js');
const pkg = await import('../src/package.js');

const G = path.join(data, 'projects', 'Garten');
/** alle Dateien unter dir mit Hash (für „unverändert“) */
function snapshot(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const k = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, snapshot(p, k));
    else out[k] = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}
const objects = (dir: string) => Object.keys(snapshot(path.join(dir, '.git', 'objects'))).length;

test('Ignore-Liste: Build-Ordner, Secrets-Dateien, erzeugte Dateien – ohne Rücksicht auf Groß/Klein', () => {
  for (const p of ['build/x.bin', 'Build/x', 'src/.GIT/config', 'node_modules/a/b.js', '.vscode/s.json', 'arduino_secrets.h', 'secrets.yaml', 'wifi_credentials.h', 'SECRET.h', '.env', '.env.local', 'cert.pem', 'id.key', 'sketchyard_config.h', 'Sketch.yaml', 'a.tmp', 'a.bak', 'x~', 'Thumbs.db'])
    assert.ok(h.historyIgnored(p), p);
  for (const p of ['Garten.ino', 'src/pumpe.h', 'data/index.html', 'src/secretary.h', 'keyboard.h', 'src/builder.cpp', 'README.md'])
    assert.ok(!h.historyIgnored(p), p);
});

test('Tree-Kennung ohne Schreiben = geschriebener Tree (Sortierung Datei/Ordner gleichen Namens)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-tree-'));
  try {
    await git.init({ fs, dir });
    const files = new Map<string, Buffer>([
      ['a.h', Buffer.from('1')],
      ['a/x.h', Buffer.from('2')],
      ['a-b.h', Buffer.from('3')],
      ['a0', Buffer.from('4')],
      ['src/z.cpp', Buffer.from('5')],
      ['Z.ino', Buffer.from('6')],
    ]);
    const calc = await h.buildTree(dir, files, false);
    assert.equal(objects(dir), 0, 'Rechnen schreibt nichts');
    assert.equal(await h.buildTree(dir, files, true), calc);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

let first = '';
test('Stand merken: eigenes Repo mit Kennung, ausgenommene Dateien nicht im Stand, unverändert = kein neuer Eintrag', async () => {
  assert.equal(await h.historyMode('Garten'), 'none');
  const s = await h.saveState('Garten', 'Erster Stand');
  assert.ok(s.created);
  first = s.oid;
  assert.equal(await h.historyMode('Garten'), 'own');
  const ch = await h.historyChanges('Garten', first);
  assert.deepEqual(ch.files.map((f) => f.path), ['Garten.ino', 'src/pumpe.h']);
  const again = await h.saveState('Garten', 'nochmal');
  assert.equal(again.created, false);
  assert.equal(again.oid, first);
  const info = await h.historyInfo('Garten');
  assert.equal(info.entries.length, 1);
  assert.equal(info.entries[0].message, 'Erster Stand');
  assert.equal(info.dirty, false);
  // kein Remote, nie
  assert.deepEqual(await git.listRemotes({ fs, dir: G }), []);
});

test('Secret-Wert in einer Datei oder Notiz → kein Eintrag, kein einziges Objekt geschrieben', async () => {
  w('projects/Garten/src/netz.h', `const char* pw = "${WLAN_PW}";\n`);
  const before = objects(G);
  await assert.rejects(h.saveState('Garten'), /src\/netz\.h.*wifi_password/);
  assert.equal(objects(G), before);
  const snap = await h.snapshotForBuild('Garten');
  assert.equal(snap.tree, undefined);
  assert.match(snap.note ?? '', /^Verlauf: .*wifi_password/);
  assert.ok(!(snap.note ?? '').includes(WLAN_PW), 'Hinweis nennt nie den Wert');
  assert.equal(objects(G), before);
  fs.rmSync(path.join(G, 'src', 'netz.h'));
  await assert.rejects(h.saveState('Garten', `Passwort ist ${WLAN_PW}`), /Notiz.*wifi_password/);
  assert.equal(objects(G), before);
  assert.equal((await h.historyInfo('Garten')).entries.length, 1);
});

let builtTree = '';
test('Bauen merkt den Stand der Quellen, nach dem Flashen entsteht der Eintrag mit Geräte-Marke', async () => {
  w('projects/Garten/src/pumpe.h', '// Pumpe v2\n');
  const snap = await h.snapshotForBuild('Garten');
  assert.ok(snap.tree && !snap.note);
  builtTree = snap.tree!;
  assert.equal((await h.historyInfo('Garten')).entries.length, 1, 'Bauen allein macht keinen Eintrag');
  // nach dem Bauen weiter geändert – der Eintrag muss trotzdem den gebauten Stand zeigen
  w('projects/Garten/src/pumpe.h', '// Pumpe v3 (nicht gebaut)\n');
  const id = '20261205-1300';
  const meta = { id, device: 'pumpe', project: 'Garten', version: '1.0', core: 'esp32:esp32@3.3.0', fqbn: 'esp32:esp32:esp32c3', builtAt: '', files: [], sha256: '', md5: '', tree: builtTree };
  w(`firmware/pumpe/${id}/meta.json`, JSON.stringify(meta));
  await store.updateState('pumpe', (s) => (s.installed = { id, version: '1.0', at: Date.now() }));
  const log: string[] = [];
  await h.historyAfterFlash('pumpe', { id }, (s) => log.push(s));
  assert.match(log.join('\n'), /^Verlauf: Stand [0-9a-f]{7} ist jetzt auf pumpe\.$/);
  const info = await h.historyInfo('Garten');
  assert.equal(info.entries.length, 2);
  assert.equal(info.entries[0].message, 'Geflasht auf pumpe (1.0)');
  assert.deepEqual(info.entries[0].devices, ['pumpe']);
  assert.deepEqual(info.entries[1].devices, []);
  assert.equal(info.dirty, true, 'v3 ist noch nicht im Verlauf');
  const c = await git.readCommit({ fs, dir: G, oid: info.entries[0].oid });
  assert.equal(c.commit.tree, builtTree);
  assert.equal(JSON.parse(r(`firmware/pumpe/${id}/meta.json`)).commit, info.entries[0].oid);
  const f = await h.historyFile('Garten', info.entries[0].oid, 'src/pumpe.h');
  assert.deepEqual([f.before, f.after, f.binary], ['// Pumpe v1\n', '// Pumpe v2\n', false]);
  // noch einmal geflasht (gleicher Stand): kein zweiter Eintrag
  await h.historyAfterFlash('pumpe', { id }, () => undefined);
  assert.equal((await h.historyInfo('Garten')).entries.length, 2);
});

test('Zurück auf einen Stand: aktueller Stand wird vorher gemerkt, ausgenommene Dateien bleiben', async () => {
  w('projects/Garten/src/neu.h', '// neu\n');
  const res = await h.restoreState('Garten', first);
  assert.ok(res.changed >= 2);
  assert.equal(r('projects/Garten/src/pumpe.h'), '// Pumpe v1\n');
  assert.ok(!fs.existsSync(path.join(G, 'src', 'neu.h')), 'Datei, die es im Stand nicht gab, ist weg');
  assert.ok(fs.existsSync(path.join(G, 'arduino_secrets.h')) && fs.existsSync(path.join(G, 'build', 'out.bin')) && fs.existsSync(path.join(G, 'sketchyard_config.h')));
  const info = await h.historyInfo('Garten');
  assert.deepEqual(info.entries.slice(0, 2).map((e) => e.message.replace(/\d{4}-\d\d-\d\d \d\d:\d\d/, 'DATUM')), ['Zurück auf den Stand vom DATUM', 'Vor dem Zurückholen']);
  assert.equal(info.dirty, false);
  // der Stand vor dem Zurückholen ist erhalten (v3 + neu.h)
  const pre = await h.historyFile('Garten', info.entries[1].oid, 'src/neu.h');
  assert.equal(pre.after, '// neu\n');
  await assert.rejects(h.restoreState('Garten', 'f'.repeat(40)), /Unbekannter Verlaufseintrag/);
  await assert.rejects(h.historyChanges('Garten', '../x'), /Unbekannter Verlaufseintrag/);
});

test('Fremdes .git wird nur gelesen: kein Eintrag, kein Zurückholen, nichts verändert', async () => {
  const F = path.join(data, 'projects', 'Fremd');
  w('projects/Fremd/Fremd.ino', 'void setup() {}\nvoid loop() {}\n');
  await git.init({ fs, dir: F });
  await git.add({ fs, dir: F, filepath: 'Fremd.ino' });
  const oid = await git.commit({ fs, dir: F, message: 'eigener Commit', author: { name: 'Jemand', email: 'j@example.invalid' } });
  const before = snapshot(path.join(F, '.git'));
  assert.equal(await h.historyMode('Fremd'), 'foreign');
  const info = await h.historyInfo('Fremd');
  assert.deepEqual(info.entries.map((e) => e.message), ['eigener Commit']);
  w('projects/Fremd/Fremd.ino', '// geändert\n');
  await assert.rejects(h.saveState('Fremd'), /eigenes Git-Repository/);
  await assert.rejects(h.restoreState('Fremd', oid), /eigenes Git-Repository/);
  const snap = await h.snapshotForBuild('Fremd');
  assert.equal(snap.tree, undefined);
  assert.match(snap.note ?? '', /eigenes Git-Repository/);
  assert.deepEqual(snapshot(path.join(F, '.git')), before);
  assert.deepEqual((await h.historyChanges('Fremd', oid)).files, [{ path: 'Fremd.ino', status: 'added' }]);
  // .git als Datei (Worktree/Submodul) zählt auch als fremd
  w('projects/Wt/Wt.ino', '');
  w('projects/Wt/.git', 'gitdir: ../anderswo\n');
  assert.equal(await h.historyMode('Wt'), 'foreign');
  fs.rmSync(path.join(data, 'projects', 'Wt'), { recursive: true });
});

test('Datei-Funktionen erreichen das .git nie', async () => {
  for (const p of ['.git/config', '.GIT/HEAD', 'src/../.git/x', '.git./x', '.git /x', 'GIT~1/config', '.git'])
    await assert.rejects(store.writeProjectFile('Garten', p, 'x'), /\.git/, p);
  await assert.rejects(store.deleteProjectFile('Garten', '.git'), /\.git/);
  await assert.rejects(store.readProjectFile('Garten', '.git/config'), /\.git/);
  assert.ok(!(await store.projectFiles('Garten')).some((f) => f.path.toLowerCase().includes('.git')));
  assert.equal(await h.historyMode('Garten'), 'own');
});

test('Sicherung nimmt das .git mit; Ersetzen mit einer Sicherung ohne Verlauf lässt den Verlauf hier', async () => {
  const { buffer } = await backup.createBackup({ secrets: false, firmware: 'none' });
  const zip = new AdmZip(buffer);
  const names = zip.getEntries().map((e) => e.entryName);
  assert.ok(names.includes('projects/Garten/.git/config') && names.includes('projects/Garten/.git/HEAD'));
  assert.ok(names.some((n) => n.startsWith('projects/Garten/.git/objects/')));
  assert.ok(!names.some((n) => n.startsWith('projects/Garten/build/')));
  const staged = await backup.stageBackup(buffer);
  const item = staged.items.find((i) => i.key === 'project:Garten')!;
  assert.equal(item.status, 'same', 'Vergleich nur über den Code');
  assert.match(item.detail ?? '', /mit Verlauf/);
  // Sicherung ohne .git (ältere Version) mit geändertem Code
  const old = new AdmZip();
  for (const e of zip.getEntries()) if (!e.entryName.startsWith('projects/Garten/.git/') && !e.isDirectory) old.addFile(e.entryName, e.getData());
  old.updateFile('projects/Garten/src/pumpe.h', Buffer.from('// aus der Sicherung\n'));
  const headBefore = await git.resolveRef({ fs, dir: G, ref: 'HEAD' });
  const s2 = await backup.stageBackup(old.toBuffer());
  await backup.applyBackup(s2.upload, { 'project:Garten': 'replace' });
  assert.equal(r('projects/Garten/src/pumpe.h'), '// aus der Sicherung\n');
  assert.equal(await h.historyMode('Garten'), 'own');
  assert.equal(await git.resolveRef({ fs, dir: G, ref: 'HEAD' }), headBefore);
  assert.equal((await h.historyInfo('Garten')).dirty, true);
});

test('Projekt-Paket: enthält nie ein .git, ein .git im Paket wird abgelehnt', async () => {
  // (das Paket verweigert Dateien mit Secret-Werten ohnehin – hier geht es nur ums .git)
  for (const f of ['arduino_secrets.h', 'sketchyard_config.h']) fs.rmSync(path.join(G, f));
  const { buffer } = await pkg.createPackage('Garten', {});
  const zip = new AdmZip(buffer);
  assert.ok(!zip.getEntries().some((e) => /(^|\/)\.git(\/|$)/i.test(e.entryName)));
  for (const bad of ['project/.git/config', 'project/src/.GIT/HEAD', 'project/GIT~1/x']) {
    const z = new AdmZip(buffer);
    z.addFile(bad, Buffer.from('[core]\n'));
    await assert.rejects(pkg.stagePackage(z.toBuffer()), /\.git|GIT~1/i, bad);
  }
});
