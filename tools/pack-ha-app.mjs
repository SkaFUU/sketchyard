// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Stellt den Ordner für die Home-Assistant-App zusammen: dist-ha/sketchyard
// (App-Dateien aus ha-app/sketchyard + gebaute Server-/Web-Dateien unter app/).
// Vorher: npm run build. Den Ordner dann nach /addons/sketchyard in HA kopieren (Samba/SSH).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { ADDON_PATH, APP_PATHS, assertExact, buildOutputs, changed, strayCode, tracked } from './pack-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist-ha', 'sketchyard');
const release = process.argv.includes('--release');
const need = ['server/dist/main.js', 'web/dist/index.html', 'package-lock.json'];
for (const n of need) if (!fs.existsSync(path.join(root, n))) throw new Error(`${n} fehlt – erst npm run build`);

// 1.1: nur versionierte Dateien und bekannte Build-Ausgaben (pack-files.mjs); am Ende wird das Paket genau dagegen geprüft
const stray = strayCode(root);
if (stray.length) throw new Error(`Unversionierte Dateien im Quellcode: ${stray.slice(0, 10).join(', ')}`);
if (release) {
  const c = changed(root);
  if (c.length) throw new Error(`Release nur aus einem Commit – geändert: ${c.slice(0, 10).join(', ')}`);
}
const built = buildOutputs(root);
if (built.bad.length) throw new Error(`Build-Ausgabe ohne versionierte Quelle: ${built.bad.slice(0, 10).join(', ')} – server/dist löschen und neu bauen`);
const addon = tracked(root, [ADDON_PATH]).map((f) => f.slice(ADDON_PATH.length + 1));
const appFiles = [...tracked(root, APP_PATHS), ...built.ok];

fs.rmSync(out, { recursive: true, force: true });
const app = path.join(out, 'app');
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
};
for (const f of addon) copy(path.join(root, ADDON_PATH, f), path.join(out, f));
// device-lib: Geräte-Bibliothek Sketchyard, wird mit der App ausgeliefert (Bausteine)
for (const f of appFiles) copy(path.join(root, f), path.join(app, f));
assertExact(out, [...addon, ...appFiles.map((f) => `app/${f}`)]);

// Version aus package.json in config.yaml übernehmen
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const cfg = path.join(out, 'config.yaml');
fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace(/^version: .*$/m, `version: "${version}"`));

let size = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else size += fs.statSync(p).size;
  }
};
walk(out);
console.log(`HA-App bereit: ${out} (${(size / 1024 / 1024).toFixed(1)} MB, Version ${version})`);

// --release: app/ als Archiv für das GitHub-Release v<version> (Installation über das Repo lädt es)
if (release) {
  const tgz = path.join(root, 'dist-ha', `sketchyard-app-${version}.tar.gz`);
  fs.rmSync(tgz, { force: true });
  // reproduzierbar (0.23): feste Zeit (SOURCE_DATE_EPOCH oder Zeit des letzten Commits) für alle
  // Dateien, kein gzip-Zeitstempel, Besitzer 0 – sonst unterscheidet sich jedes Archiv in den Bytes
  let epoch = Number(process.env.SOURCE_DATE_EPOCH);
  if (!Number.isFinite(epoch) || epoch <= 0) {
    const g = spawnSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8' });
    epoch = Number(String(g.stdout ?? '').trim()) || 0;
  }
  let args = ['-czf', tgz, '-C', app, '.'];
  if (epoch > 0) {
    const stamp = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) stamp(p);
        fs.utimesSync(p, epoch, epoch);
      }
    };
    stamp(app);
    fs.utimesSync(app, epoch, epoch);
    const bsd = /bsdtar/.test(String(spawnSync('tar', ['--version'], { encoding: 'utf8' }).stdout ?? ''));
    args = bsd
      ? ['--options', 'gzip:!timestamp', '--uid', '0', '--gid', '0', '--uname', '', '--gname', '', ...args]
      : ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', `--mtime=@${epoch}`, ...args];
    if (!bsd) process.env.GZIP = '-n';
  }
  const r = spawnSync('tar', args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('tar fehlgeschlagen');
  console.log(`Release-Archiv: ${tgz} (${(fs.statSync(tgz).size / 1024 / 1024).toFixed(1)} MB)`);
  // docker-compose.yml für die Docker-Installation hängt ebenfalls am Release
  fs.copyFileSync(path.join(root, 'docker-compose.yml'), path.join(root, 'dist-ha', 'docker-compose.yml'));
  console.log(`Release-Datei: ${path.join(root, 'dist-ha', 'docker-compose.yml')}`);
}
