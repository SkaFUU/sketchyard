// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Dateiliste für pack-ha-app.mjs (1.1): ins Paket kommen nur versionierte Dateien (git ls-files) und die
// Build-Ausgaben, zu denen es eine versionierte Quelle gibt. Alles andere im Arbeitsordner (Testprogramme,
// private Notizen, alte Build-Reste) bleibt draußen oder bricht das Packen ab.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Quellen, die unverändert ins Paket gehen. */
export const APP_PATHS = ['package.json', 'package-lock.json', 'LICENSE', 'NOTICE', 'server/package.json', 'web/package.json', 'device-lib', 'firmware/sy-ext/prebuilt'];
export const ADDON_PATH = 'ha-app/sketchyard';
/** Build-Ausgaben ohne eigene Quelldatei (tools/bundle-mcp.mjs). */
const BUNDLES = ['server/dist/vendor/mcp.mjs', 'server/dist/vendor/mcp.licenses.txt'];

export function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]}: ${r.error?.message ?? String(r.stderr).trim()} – zum Packen ist ein Git-Arbeitsordner nötig`);
  return r.stdout;
}
/** Versionierte Dateien unter den Pfaden (mit / getrennt, relativ zu root). */
export const tracked = (root, paths) => git(root, ['ls-files', '-z', '--', ...paths]).split('\0').filter(Boolean);

/** Alle Dateien unter dir, relativ mit /. */
export function filesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replace(/\\/g, '/'))
    .sort();
}

/** Build-Ausgaben: { ok, bad } – bad = ohne versionierte Quelle (alter Rest oder unversionierte Datei im Quellordner). */
export function buildOutputs(root) {
  const src = new Set(tracked(root, ['server/src', 'web/public']));
  const ok = [];
  const bad = [];
  for (const f of filesIn(path.join(root, 'server/dist'))) {
    const rel = `server/dist/${f}`;
    const m = /^(.*)\.js(\.map)?$/.exec(f);
    const from = m ? [`server/src/${m[1]}.ts`, `server/src/${f}`] : [`server/src/${f}`];
    (BUNDLES.includes(rel) || from.some((s) => src.has(s)) ? ok : bad).push(rel);
  }
  for (const f of filesIn(path.join(root, 'web/dist'))) {
    // Vite leert web/dist bei jedem Build: index.html und assets/<name>-<hash>.<ext>, der Rest stammt aus web/public
    const vite = f === 'index.html' || /^assets\/[^/]+-[\w-]{8}\.(js|css|ttf|woff2?|svg|png|wasm)$/.test(f);
    (vite || src.has(`web/public/${f}`) ? ok : bad).push(`web/dist/${f}`);
  }
  return { ok, bad };
}

/** Geänderte versionierte Dateien, die im Paket landen oder aus denen es gebaut wird. */
export const changed = (root) =>
  git(root, ['status', '--porcelain', '--untracked-files=no', '--', ...APP_PATHS, ADDON_PATH, 'server/src', 'web/src', 'web/public', 'web/index.html', 'docker-compose.yml', 'tools'])
    .split('\n')
    .filter(Boolean);

/** Unversionierte (nicht ignorierte) Dateien in den Quellordnern, die der Build mit einbauen würde. */
export const strayCode = (root) => git(root, ['ls-files', '-z', '-o', '--exclude-standard', '--', 'server/src', 'web/src', 'web/public']).split('\0').filter(Boolean);

/** Paketordner gegen die erwartete Liste prüfen; Fehler bei jeder Abweichung. */
export function assertExact(dir, expected) {
  const want = new Set(expected);
  const have = filesIn(dir);
  const extra = have.filter((f) => !want.has(f));
  const got = new Set(have);
  const missing = [...want].filter((f) => !got.has(f));
  if (extra.length || missing.length)
    throw new Error(`Paket stimmt nicht – ${[extra.length ? `nicht erlaubt: ${extra.slice(0, 10).join(', ')}` : '', missing.length ? `fehlt: ${missing.slice(0, 10).join(', ')}` : ''].filter(Boolean).join('; ')}`);
}
