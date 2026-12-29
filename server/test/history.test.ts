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
  assert.equal(info.entries[0].message, 'Flashed to pumpe (1.0)');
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
  assert.deepEqual(info.entries.slice(0, 2).map((e) => e.message.replace(/\d{4}-\d\d-\d\d \d\d:\d\d/, 'DATUM')), ['Back to the state of DATUM', 'Before going back']);
  assert.equal(info.dirty, false);
  // der Stand vor dem Zurückholen ist erhalten (v3 + neu.h)
  const pre = await h.historyFile('Garten', info.entries[1].oid, 'src/neu.h');
  assert.equal(pre.after, '// neu\n');
  await assert.rejects(h.restoreState('Garten', 'f'.repeat(40)), /Unbekannter Verlaufseintrag/);
  await assert.rejects(h.historyChanges('Garten', '../x'), /Unbekannter Verlaufseintrag/);
});

/** Präparierter Eintrag: Dateien direkt als Git-Objekte (so wie ein von Hand gebautes .git). */
async function craftCommit(files: [string, string][]) {
  type Node = Map<string, string | Node>;
  const root: Node = new Map();
  for (const [p, text] of files) {
    const segs = p.split('/');
    let n = root;
    for (const s of segs.slice(0, -1)) {
      if (!n.has(s)) n.set(s, new Map());
      n = n.get(s) as Node;
    }
    n.set(segs.at(-1)!, await git.writeBlob({ fs, dir: G, blob: Buffer.from(text) }));
  }
  // Tree-Objekt roh schreiben – git.writeTree würde Namen wie „.git.“ schon ablehnen
  const write = async (n: Node): Promise<string> => {
    const ents: [string, string, string][] = [];
    for (const [name, v] of n) ents.push(typeof v === 'string' ? ['100644', name, v] : ['40000', name, await write(v)]);
    ents.sort((a, b) => ((a[0] === '40000' ? a[1] + '/' : a[1]) < (b[0] === '40000' ? b[1] + '/' : b[1]) ? -1 : 1));
    const object = Buffer.concat(ents.map(([m, name, oid]) => Buffer.concat([Buffer.from(`${m} ${name}\0`), Buffer.from(oid, 'hex')])));
    return git.writeObject({ fs, dir: G, type: 'tree', format: 'content', object });
  };
  const head = await git.resolveRef({ fs, dir: G, ref: 'HEAD' });
  // ohne Branch-Update: der Eintrag liegt nur als Objekt vor (wie ein eingeschleuster Commit)
  return git.commit({ fs, dir: G, message: 'präpariert', tree: await write(root), parent: [head], noUpdateBranch: true, author: { name: 't', email: 't@example.invalid' } });
}

test('M7.4b: Zurückholen prüft vorher alle Zielnamen – bei einem ungültigen wird nichts verändert (400)', async () => {
  w('projects/Garten/src/offen.h', '// ungemerkte Änderung\n');
  const work = () => Object.fromEntries(Object.entries(snapshot(G)).filter(([k]) => !k.startsWith('.git/')));
  const cases: [string[], RegExp][] = [
    [['verl.ino:evil'], /ungültigen Dateinamen „verl\.ino:evil“/],
    [['con'], /ungültigen Dateinamen „con“/],
    [['src/CON.txt'], /ungültigen Dateinamen/],
    [['nul.h'], /ungültigen Dateinamen/],
    [['com1'], /ungültigen Dateinamen/],
    [['a.ino.'], /ungültigen Dateinamen/],
    [['b.ino '], /ungültigen Dateinamen/],
    [['x<y.h'], /ungültigen Dateinamen/],
    [['Garten.ino', 'garten.INO'], /nur in Groß\/Klein/],
    [['Lib/a.h', 'lib/A.H'], /nur in Groß\/Klein/],
    [['X', 'x/y.h'], /Datei „X“ und zugleich „x\/y\.h“/],
  ];
  for (const [names, re] of cases) {
    const oid = await craftCommit([['Garten.ino', 'void setup(){}\n'], ...names.map((n) => [n, '// böse\n'] as [string, string])]);
    const before = work();
    const entries = (await h.historyInfo('Garten')).entries.length;
    const objs = objects(G);
    const err = await h.restoreState('Garten', oid).then(() => null, (e: Error & { status?: number }) => e);
    assert.ok(err, names.join(','));
    assert.match(err.message, re, names.join(','));
    assert.match(err.message, /nichts geändert/);
    assert.equal(err.status, 400, 'Fehler der Anfrage, kein 500');
    assert.deepEqual(work(), before, `Arbeitsdateien unverändert (${names.join(',')})`);
    assert.equal((await h.historyInfo('Garten')).entries.length, entries, 'kein „Before going back“-Eintrag');
    assert.equal(objects(G), objs, 'kein Objekt geschrieben');
  }
  // .git-ähnliche Ordner im Eintrag: nie schreiben (isomorphic-git lehnt schon das Lesen ab → 400)
  let tried = 0;
  for (const bad of ['.git./hooks/post-checkout', '.GIT/config', 'src/.git/x', 'git~1/x']) {
    const oid = await craftCommit([['Garten.ino', '//\n'], [bad, '#!/bin/sh\n']]).catch(() => null);
    if (!oid) continue; // schon das Anlegen verweigert
    tried++;
    const before = work();
    const err = await h.restoreState('Garten', oid).then(() => null, (e: Error & { status?: number }) => e);
    assert.ok(err, bad);
    assert.equal(err.status, 400, bad);
    assert.deepEqual(work(), before, bad);
  }
  assert.ok(tried >= 3, `nur ${tried} .git-Fälle geprüft`);
  assert.ok(!fs.existsSync(path.join(G, '.git', 'hooks', 'post-checkout')));
  fs.rmSync(path.join(G, 'src', 'offen.h'));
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

test('M7.4b: Sicherung übernimmt nie .git/hooks oder Programm-Einträge der config; „.git.“ & Co. werden abgelehnt', async () => {
  const { buffer } = await backup.createBackup({ secrets: false, firmware: 'none' });
  const z = new AdmZip(buffer);
  z.addFile('projects/Garten/.git/hooks/post-checkout', Buffer.from('#!/bin/sh\necho boese\n'));
  z.addFile('projects/Garten/.git/info/attributes', Buffer.from('* filter=x\n'));
  const cfg = z.getEntry('projects/Garten/.git/config')!.getData().toString('utf8');
  // auch die Einzeilen-Form und Einträge, die eine Sperrliste übersehen würde
  z.updateFile('projects/Garten/.git/config', Buffer.from(cfg + '\n[core] hooksPath = /tmp/h\n[core] fsmonitor = evil.sh\n[credential]\n\thelper = !evil\n[gpg]\n\tprogram = evil\n[merge "x"]\n\tdriver = evil\n[alias]\n\tst = !evil\n[include]\n\tpath = /tmp/x\n[filter "x"]\n\tclean = evil.sh\n'));
  z.addFile('projects/Garten/.git/objects/info/alternates', Buffer.from('//server/share/objects\n'));
  z.addFile('projects/Garten/.git/logs/HEAD', Buffer.from('x\n'));
  z.addFile('projects/Garten/.git/modules/m/config', Buffer.from('[core]\n\tfsmonitor = evil\n'));
  z.addFile('projects/Garten/.git/refs/heads/boese', Buffer.from('[core]\n\tfsmonitor = evil\n'));
  z.addFile('projects/Garten/.git/packed-refs', Buffer.from('[core]\nfsmonitor = evil\n'));
  const s = await backup.stageBackup(z.toBuffer());
  await backup.applyBackup(s.upload, { 'project:Garten': 'replace' });
  for (const f of ['hooks/post-checkout', 'info/attributes', 'objects/info/alternates', 'logs/HEAD', 'modules/m/config', 'refs/heads/boese', 'packed-refs'])
    assert.ok(!fs.existsSync(path.join(G, '.git', ...f.split('/'))), f);
  const after = fs.readFileSync(path.join(G, '.git', 'config'), 'utf8');
  assert.ok(!/hookspath|fsmonitor|helper|program|driver|alias|include|\/tmp|evil|clean\s*=/i.test(after), after);
  assert.deepEqual(after.match(/^\[[^\]]+\]/gm), ['[core]', '[sketchyard]'], 'nur die eigene Standard-config');
  // fremdes Repo bleibt fremd (keine Kennung erfunden), sein Verlauf bleibt lesbar
  await backup.applyBackup((await backup.stageBackup(z.toBuffer())).upload, { 'project:Fremd': 'replace' });
  assert.equal(await h.historyMode('Fremd'), 'foreign');
  assert.deepEqual((await h.historyInfo('Fremd')).entries.map((e) => e.message), ['eigener Commit']);
  assert.equal(await h.historyMode('Garten'), 'own', 'Kennung bleibt');
  assert.ok((await h.historyInfo('Garten')).entries.length > 0, 'Verlauf lesbar');
  for (const bad of ['projects/Garten/.git./hooks/x', 'projects/Garten/.GIT/config', 'projects/Garten/src/.git/x', 'projects/Garten/GIT~1/x', 'devices/.git/x', 'projects/.git/x']) {
    const b = new AdmZip(buffer);
    b.addFile(bad, Buffer.from('x'));
    await assert.rejects(backup.stageBackup(b.toBuffer()), /Ungültiger Pfad|ungültig/i, bad);
  }
});

test('M7.4b M3: unbrauchbarer Verlauf in der Sicherung wird nicht übernommen; kaputter HEAD heilt sich selbst', async () => {
  const { buffer } = await backup.createBackup({ secrets: false, firmware: 'none' });
  const src = new AdmZip(buffer);
  const gitOf = (to: string, change: (rel: string, b: Buffer) => Buffer | null, extra: [string, string][] = []) => {
    const z = new AdmZip(buffer);
    for (const e of src.getEntries()) {
      if (e.isDirectory || !e.entryName.startsWith('projects/Garten/')) continue;
      const rel = e.entryName.slice('projects/Garten/'.length);
      const b = rel.startsWith('.git/') ? change(rel.slice(5), e.getData()) : e.getData();
      if (b) z.addFile(`projects/${to}/${rel}`, b);
    }
    for (const [rel, text] of extra) z.addFile(`projects/${to}/${rel}`, Buffer.from(text));
    return z.toBuffer();
  };
  const cases: [string, Buffer][] = [
    ['KaputtHead', gitOf('KaputtHead', (rel, b) => (rel === 'HEAD' ? Buffer.from('ref: ../../x\n') : b))],
    ['KaputtRef', gitOf('KaputtRef', (rel, b) => (rel === 'HEAD' ? Buffer.from('ref: refs/heads/gibtsnicht\n') : b))],
    ['NurConfig', gitOf('NurConfig', () => null, [['.git/config', '[sketchyard]\n\tmanaged = true\n'], ['.git/hooks/pre-commit', '#!/bin/sh\n']])],
  ];
  for (const [name, buf] of cases) {
    const s = await backup.stageBackup(buf);
    const item = s.items.find((i) => i.key === `project:${name}`)!;
    assert.match(item.detail ?? '', /Verlauf unbrauchbar/, name);
    await backup.applyBackup(s.upload, { [`project:${name}`]: 'import' });
    assert.ok(!fs.existsSync(path.join(data, 'projects', name, '.git')), `${name}: kein .git übernommen`);
    assert.equal(await h.historyMode(name), 'none');
    assert.ok((await h.saveState(name)).created, `${name}: neuer Verlauf geht`);
  }
  // Kommentar zählt nicht als „verwaltet“: Repo bleibt fremd
  const kom = gitOf('Kommentar', (rel, b) => (rel === 'config' ? Buffer.from('[core]\n# [sketchyard] managed = true\n; managed = true\n') : b));
  const sk = await backup.stageBackup(kom);
  await backup.applyBackup(sk.upload, { 'project:Kommentar': 'import' });
  assert.equal(await h.historyMode('Kommentar'), 'foreign');
  // Selbstheilung: eigener Verlauf mit ungültigem / fehlendem HEAD → Hinweis, „Stand merken“ geht wieder
  for (const bad of ['ref: ../../x\n', 'ref: refs/heads/weg\n', 'f'.repeat(40) + '\n', null]) {
    const entries = (await h.historyInfo('Garten')).entries.length;
    const head = path.join(G, '.git', 'HEAD');
    if (bad === null) fs.rmSync(head);
    else fs.writeFileSync(head, bad);
    const info = await h.historyInfo('Garten');
    assert.match(info.notice ?? '', /beschädigt und wurde repariert/, String(bad));
    assert.equal(info.entries.length, entries, String(bad));
    assert.equal((await h.historyInfo('Garten')).notice, undefined, 'nur einmal');
    w('projects/Garten/src/heil.h', `// ${Math.random()}\n`);
    fs.writeFileSync(head, bad ?? 'ref: ../../y\n'); // auch ohne vorheriges Öffnen des Verlaufs
    assert.ok((await h.saveState('Garten', 'nach Reparatur')).created, String(bad));
    assert.equal((await h.historyInfo('Garten')).entries.length, entries + 1);
    fs.rmSync(path.join(G, 'src', 'heil.h'));
    await h.saveState('Garten');
  }
});

test('M4/H1: kaputte Branch-Datei → letzter gültiger Eintrag statt neuer Kette; fehlende Einträge mit Grund', async () => {
  const ref = path.join(G, '.git', 'refs', 'heads', 'main');
  const before = (await h.historyInfo('Garten')).entries;
  assert.ok(before.length >= 3);
  // leer, Müll, fehlender Eintrag, Datei weg → zurück auf den neuesten Eintrag, alte Kette sichtbar
  for (const bad of ['', 'kaputt\n', 'e'.repeat(40) + '\n', null]) {
    if (bad === null) fs.rmSync(ref);
    else fs.writeFileSync(ref, bad);
    const info = await h.historyInfo('Garten');
    assert.match(info.notice ?? '', /beschädigt und wurde repariert/, String(bad));
    assert.equal(info.error, undefined, String(bad));
    assert.deepEqual(info.entries.map((e) => e.oid), before.map((e) => e.oid), String(bad));
    assert.equal(fs.readFileSync(ref, 'utf8').trim(), before[0].oid);
  }
  // auch ohne vorheriges Öffnen: „Stand merken“ hängt an die alte Kette an
  fs.writeFileSync(ref, '');
  w('projects/Garten/src/m4.h', '// m4\n');
  const s = await h.saveState('Garten', 'nach M4');
  assert.deepEqual((await git.readCommit({ fs, dir: G, oid: s.oid })).commit.parent, [before[0].oid]);
  fs.rmSync(path.join(G, 'src', 'm4.h'));
  const head = (await h.saveState('Garten')).oid;
  // Reflog (nur ein Git von außen schreibt es): neueste gültige Zeile zählt, ungültige/fehlende werden übersprungen.
  // Spätere Einträge aus der App bauen darauf auf und gewinnen – außer das Reflog kennt sie (dort verworfen)
  const log = path.join(G, '.git', 'logs', 'refs', 'heads', 'main');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const z = '0'.repeat(40);
  fs.writeFileSync(log, `${z} ${before[1].oid} A <a> 1 +0000\tcommit\n${before[1].oid} ${'d'.repeat(40)} A <a> 2 +0000\tcommit\n`);
  fs.writeFileSync(ref, 'kaputt');
  assert.equal((await h.historyInfo('Garten')).entries[0].oid, head);
  fs.writeFileSync(log, `${before[1].oid} ${before[0].oid} A <a> 1 +0000\tcommit\n${before[0].oid} ${before[1].oid} A <a> 2 +0000\treset\n`);
  fs.writeFileSync(ref, 'kaputt');
  assert.equal((await h.historyInfo('Garten')).entries[0].oid, before[1].oid);
  fs.rmSync(path.join(G, '.git', 'logs'), { recursive: true });
  fs.writeFileSync(ref, `${head}\n`);

  // eigenes Projekt für zerstörende Fälle
  w('projects/Kette/Kette.ino', 'void setup() {}\nvoid loop() {}\n');
  const K = path.join(data, 'projects', 'Kette');
  const oids: string[] = [];
  for (let i = 0; i < 3; i++) {
    w('projects/Kette/a.h', `// ${i}\n`);
    oids.push((await h.saveState('Kette', `Stand ${i}`)).oid);
  }
  const obj = (o: string) => path.join(K, '.git', 'objects', o.slice(0, 2), o.slice(2));
  // H1: älterer Eintrag fehlt → die lesbaren werden gezeigt, mit Grund
  fs.rmSync(obj(oids[0]));
  let info = await h.historyInfo('Kette');
  assert.deepEqual(info.entries.map((e) => e.oid), [oids[2], oids[1]]);
  assert.match(info.error ?? '', /Ältere Einträge .* nicht lesbar/);
  // neuester Eintrag fehlt → zurück auf den letzten lesbaren (Branch zeigte ins Leere)
  fs.rmSync(obj(oids[2]));
  info = await h.historyInfo('Kette');
  assert.match(info.notice ?? '', /repariert/);
  assert.equal(info.entries[0].oid, oids[1]);
  // gar kein lesbarer Eintrag → Hinweis, Branch-Datei weg, neuer Verlauf geht
  fs.rmSync(obj(oids[1]));
  info = await h.historyInfo('Kette');
  assert.match(info.notice ?? '', /kein lesbarer Eintrag/);
  assert.deepEqual(info.entries, []);
  assert.ok(!fs.existsSync(path.join(K, '.git', 'refs', 'heads', 'main')));
  assert.equal((await h.historyInfo('Kette')).notice, undefined, 'nur einmal');
  assert.ok((await h.saveState('Kette', 'neu')).created);
});

test('Reparatur holt nach reset und Branch-Wechsel keinen verlassenen Eintrag zurück', async () => {
  w('projects/Reflog/Reflog.ino', 'void setup() {}\nvoid loop() {}\n');
  const g = path.join(data, 'projects', 'Reflog', '.git');
  const main = path.join(g, 'refs', 'heads', 'main');
  let n = 0;
  const add = async () => {
    w('projects/Reflog/a.h', `// ${n++}\n`);
    return (await h.saveState('Reflog', `Stand ${n}`)).oid;
  };
  // so schreibt Git die Zeilen: alter Stand, neuer Stand; Einträge der App stehen nur dort, wo sie verlassen werden
  const line = (o: string, nw: string, t: number, msg: string) => `${o} ${nw} A B <a@b> ${t} +0100\t${msg}\n`;
  const logs = (head: string, br?: string) => {
    fs.rmSync(path.join(g, 'logs'), { recursive: true, force: true });
    fs.mkdirSync(path.join(g, 'logs', 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(g, 'logs', 'HEAD'), head);
    if (br) fs.writeFileSync(path.join(g, 'logs', 'refs', 'heads', 'main'), br);
  };
  const repaired = async () => {
    fs.writeFileSync(main, 'kaputt');
    return (await h.historyInfo('Reflog')).entries[0].oid;
  };
  const A = await add();
  const B = await add();
  const C = await add();
  // git reset --hard HEAD~1
  const reset = line(C, B, 100, 'reset: moving to HEAD~1');
  logs(reset, reset);
  assert.equal(await repaired(), B);
  const D = await add(); // danach weiter in der App
  assert.equal(await repaired(), D);
  // git checkout -b test, App-Einträge T1 und T2, git checkout main
  await add();
  const T2 = await add();
  const out = line(D, D, 200, 'checkout: moving from main to test');
  const back = line(T2, D, 300, 'checkout: moving from test to main');
  logs(reset + out + back, reset);
  assert.equal(await repaired(), D);
  const E = await add();
  assert.equal(await repaired(), E);
  // fremde Einträge neben dem Branch (stash auf dem letzten Stand, geholter Eintrag auf dem Reflog-Stand)
  const D0 = path.join(data, 'projects', 'Reflog');
  const tree = (await git.readCommit({ fs, dir: D0, oid: E })).commit.tree;
  for (const parent of [E, D])
    await git.commit({ fs, dir: D0, message: 'WIP', tree, parent: [parent], noUpdateBranch: true, author: { name: 'x', email: 'x@example.com', timestamp: 4000000000 } });
  assert.equal(await repaired(), E);
  // neuer Stand der letzten Zeile nicht lesbar → der alte derselben Zeile
  logs(line(A, B, 100, 'commit') + line(E, 'd'.repeat(40), 400, 'commit'));
  assert.equal(await repaired(), E);
});

test('O13: leere Branch-Datei nach „git gc“ gilt als beschädigt, nicht still der alte Stand aus packed-refs', async () => {
  w('projects/Gepackt/Gepackt.ino', 'void setup() {}\nvoid loop() {}\n');
  const g = path.join(data, 'projects', 'Gepackt', '.git');
  const main = path.join(g, 'refs', 'heads', 'main');
  const oids: string[] = [];
  for (let i = 0; i < 3; i++) {
    w('projects/Gepackt/a.h', `// ${i}\n`);
    oids.push((await h.saveState('Gepackt', `Stand ${i}`)).oid);
  }
  // so hinterlässt es git gc nach dem ersten Eintrag; danach hat die App weiter gemerkt
  fs.writeFileSync(path.join(g, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${oids[0]} refs/heads/main\n`);
  for (const bad of ['', '\n', '\0'.repeat(41), 'kaputt\n']) {
    fs.writeFileSync(main, bad);
    const info = await h.historyInfo('Gepackt');
    assert.match(info.notice ?? '', /beschädigt und wurde repariert/, JSON.stringify(bad));
    assert.deepEqual(info.entries.map((e) => e.oid), [oids[2], oids[1], oids[0]], JSON.stringify(bad));
    assert.equal((await h.historyInfo('Gepackt')).notice, undefined, 'nur einmal');
  }
  // auch ohne vorheriges Öffnen: „Stand merken“ hängt an den neuesten Eintrag an
  fs.writeFileSync(main, '');
  w('projects/Gepackt/a.h', '// neu\n');
  const s = await h.saveState('Gepackt', 'neu');
  assert.deepEqual((await git.readCommit({ fs, dir: path.dirname(g), oid: s.oid })).commit.parent, [oids[2]]);
  // gleich nach git gc: gar keine Datei, nur packed-refs → in Ordnung, kein Hinweis
  fs.writeFileSync(path.join(g, 'packed-refs'), `${s.oid} refs/heads/main\n`);
  fs.rmSync(main);
  const info = await h.historyInfo('Gepackt');
  assert.equal(info.notice, undefined);
  assert.equal(info.entries[0].oid, s.oid);
});

test('O14: ohne Reflog gehen eigene Einträge vor fremden (git fetch); nur fremde → neuester fremder', async () => {
  const D = path.join(data, 'projects', 'Geholt');
  const main = path.join(D, '.git', 'refs', 'heads', 'main');
  w('projects/Geholt/Geholt.ino', 'void setup() {}\nvoid loop() {}\n');
  const A = (await h.saveState('Geholt', 'A')).oid;
  w('projects/Geholt/a.h', '// b\n');
  const B = (await h.saveState('Geholt', 'B')).oid;
  const tree = (await git.readCommit({ fs, dir: D, oid: B })).commit.tree;
  const foreign = (parent: string[], timestamp: number) =>
    git.commit({ fs, dir: D, message: 'fremd', tree, parent, noUpdateBranch: true, author: { name: 'x', email: 'x@example.com', timestamp } });
  const F1 = await foreign([], 4000000000); // eigene Kette des fremden Repos, neuer als alles
  const F2 = await foreign([F1], 4000000001);
  await foreign([B], 4000000002); // baut auf dem eigenen Stand auf
  assert.ok(!fs.existsSync(path.join(D, '.git', 'logs')), 'kein Reflog');
  fs.writeFileSync(main, '');
  const info = await h.historyInfo('Geholt');
  assert.match(info.notice ?? '', /repariert/);
  assert.deepEqual(info.entries.map((e) => e.oid), [B, A]);
  // keine eigenen mehr lesbar → der neueste fremde statt einer neuen Kette
  for (const o of [A, B]) fs.rmSync(path.join(D, '.git', 'objects', o.slice(0, 2), o.slice(2)));
  for (const f of fs.readdirSync(path.join(D, '.git', 'objects'), { recursive: true, withFileTypes: true }))
    if (f.isFile() && f.name.length === 38) {
      const oid = path.basename(f.parentPath) + f.name;
      const c = await git.readCommit({ fs, dir: D, oid }).catch(() => null);
      if (c?.commit.parent[0] === B) fs.rmSync(path.join(f.parentPath, f.name));
    }
  fs.writeFileSync(main, '');
  assert.deepEqual((await h.historyInfo('Geholt')).entries.map((e) => e.oid), [F2, F1]);
});

test('Reparatur sucht auch in großen Verläufen und in Packs (nie still eine neue Kette)', async () => {
  w('projects/Gross/Gross.ino', 'void setup() {}\nvoid loop() {}\n');
  const D = path.join(data, 'projects', 'Gross');
  const oids: string[] = [];
  for (let i = 0; i < 3; i++) {
    w('projects/Gross/a.h', `// ${i}\n`);
    oids.push((await h.saveState('Gross', `Stand ${i}`)).oid);
  }
  const od = path.join(D, '.git', 'objects');
  const ref = path.join(D, '.git', 'refs', 'heads', 'main');
  // die ersten zwei Einträge nur im Pack
  const { packfile, filename } = await git.packObjects({ fs, dir: D, oids: oids.slice(0, 2), write: true });
  assert.ok(packfile || filename);
  await git.indexPack({ fs, dir: D, filepath: `.git/objects/pack/${filename}` });
  for (const o of oids.slice(0, 2)) fs.rmSync(path.join(od, o.slice(0, 2), o.slice(2)));
  // über 20.000 lose Objekte (Inhalt egal, keine Einträge)
  for (let i = 0; i < 20100; i++) {
    const id = crypto.createHash('sha1').update(String(i)).digest('hex');
    fs.mkdirSync(path.join(od, id.slice(0, 2)), { recursive: true });
    fs.writeFileSync(path.join(od, id.slice(0, 2), id.slice(2)), 'x');
  }
  fs.writeFileSync(ref, 'kaputt');
  let info = await h.historyInfo('Gross');
  assert.match(info.notice ?? '', /repariert/);
  assert.deepEqual(info.entries.map((e) => e.oid), [oids[2], oids[1], oids[0]]);
  fs.rmSync(path.join(od, oids[2].slice(0, 2), oids[2].slice(2)));
  info = await h.historyInfo('Gross');
  assert.deepEqual(info.entries.map((e) => e.oid), [oids[1], oids[0]]);
});

test('H2: Ref-Namen ohne „..“ (auch mitten im Teil) und ohne „.lock“', async () => {
  const { refNameOk } = await import('../src/util.js');
  for (const ok of ['refs/heads/main', 'refs/heads/feature/x-1', 'refs/tags/v1.2'])
    assert.ok(refNameOk(ok), ok);
  for (const bad of ['refs/heads/a..b', 'refs/heads/x.lock', 'refs/heads/.x', 'refs/heads/x.', 'refs/heads//x', 'refs/heads/a b', 'heads/main', 'refs/heads/../x'])
    assert.ok(!refNameOk(bad), bad);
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
