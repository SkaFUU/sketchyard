// Stellt den Ordner für die Home-Assistant-App zusammen: dist-ha/sketchyard
// (App-Dateien aus ha-app/sketchyard + gebaute Server-/Web-Dateien unter app/).
// Vorher: npm run build. Den Ordner dann nach /addons/sketchyard in HA kopieren (Samba/SSH).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist-ha', 'sketchyard');
const need = ['server/dist/main.js', 'web/dist/index.html', 'package-lock.json'];
for (const n of need) if (!fs.existsSync(path.join(root, n))) throw new Error(`${n} fehlt – erst npm run build`);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(root, 'ha-app', 'sketchyard'), out, { recursive: true });
const app = path.join(out, 'app');
const copy = (rel) => fs.cpSync(path.join(root, rel), path.join(app, rel), { recursive: true });
for (const rel of ['package.json', 'package-lock.json', 'LICENSE', 'server/package.json', 'server/dist', 'web/package.json', 'web/dist']) copy(rel);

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
