// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Eigene Module (A23, Manifest 1b): ein Ordner je Modul, Format in docs/modul-manifest.md.
 *
 *   DATA/modules/<id>/                 von Hand abgelegt (Ordnername = id)
 *   DATA/modules/git/<repo>@<commit>/  aus Git, fest auf einen Commit (40 Hex-Zeichen)
 *
 *   <id>/module.json        Manifest wie die eingebauten + format 1, version, license
 *   <id>/library.properties Arduino-Bibliothek
 *   <id>/src/<include>      Gerätecode gegen die öffentliche API der Geräte-Bibliothek
 *   <id>/LICENSE
 *
 * Beim Laden läuft kein Code: nur JSON lesen und prüfen (loadModules wie bei den eingebauten).
 * Kompiliert wird der Ordner erst beim Bauen als dir:-Bibliothek. Ein abgelehntes Modul stoppt nie
 * den Server-Start; es steht mit Grund in der Liste, Zeilen damit melden das beim Prüfen.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import { DATA } from './config.js';
import { BUILTIN_IDS, MODULES, loadModules, ownUnavailable, setOwnModules, type ModuleDef } from './modules.js';
import { BUNDLED_DIR } from './blocks.js';
import { listDevices } from './store.js';
import { ensureDir, exists, singleflight, UserError } from './util.js';
import { curLang, tr, withLang } from './i18n.js';
import type { Ctx } from './jobs.js';

export const MODULES_DIR = () => path.join(DATA, 'modules');
const GIT_DIR = () => path.join(MODULES_DIR(), 'git');
const META = '.sketchyard.json';
/** Grenzen eines Modul-Ordners */
export const MAX_BYTES = 1024 * 1024;
const MAX_FILES = 300;
const NAME_RE = /^[A-Za-z0-9_.-]+$/;

export interface OwnModule {
  id: string;
  /** Ordner relativ zu DATA/modules (Kennung zum Entfernen) */
  folder: string;
  source: 'local' | 'git';
  url?: string;
  commit?: string;
  version?: string;
  license?: string;
  title?: { en: string; de: string };
  status: 'ok' | 'rejected';
  reason?: string;
}

type Reason = { en: string; de: string };
type Stored = Omit<OwnModule, 'reason'> & { why?: Reason };
let state: Stored[] = [];
/** Liste mit dem Ablehnungsgrund in der Sprache der Anfrage */
export const ownModules = (): OwnModule[] => state.map(({ why, ...m }) => (why ? { ...m, reason: why[curLang()] } : m));

class Reject extends Error {}
const no = (msg: string): never => {
  throw new Reject(msg);
};

/** Dateien und Klassen der Geräte-Bibliothek – ein eigenes Modul darf keine davon neu anlegen. */
let libNames: { files: Set<string>; classes: Set<string> } | undefined;
async function deviceLibNames() {
  if (libNames) return libNames;
  const files = new Set<string>();
  const classes = new Set<string>();
  const walk = async (d: string) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f);
      else if (/\.(h|hpp|c|cpp)$/.test(e.name)) {
        files.add(e.name.toLowerCase());
        for (const m of (await fsp.readFile(f, 'utf8')).matchAll(/\b(?:class|struct)\s+([A-Za-z_]\w*)\s*[:{]/g)) classes.add(m[1]);
      }
    }
  };
  await walk(path.join(BUNDLED_DIR, 'src'));
  libNames = { files, classes };
  return libNames;
}

/** Ordner ablaufen: nur zulässige Namen, keine Links, Grenzen für Größe und Anzahl. */
async function checkTree(root: string): Promise<string[]> {
  const out: string[] = [];
  let bytes = 0;
  const walk = async (d: string, rel: string) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      if (rel === '' && e.name === META) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (!NAME_RE.test(e.name) || e.name === '..' || e.name === '.') no(tr('file name not allowed: {name} (only A-Z a-z 0-9 _ . -)', { name: r }));
      if (e.isSymbolicLink()) no(tr('links are not allowed: {name}', { name: r }));
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f, r);
      else if (e.isFile()) {
        out.push(r);
        if (out.length > MAX_FILES) no(tr('more than {n} files', { n: MAX_FILES }));
        bytes += (await fsp.lstat(f)).size;
        if (bytes > MAX_BYTES) no(tr('larger than 1 MB'));
      } else no(tr('links are not allowed: {name}', { name: r }));
    }
  };
  await walk(root, '');
  return out;
}

/** Einen Modul-Ordner prüfen; wirft Reject mit Grund. Gibt das Manifest zurück (noch ohne Abgleich mit anderen Modulen). */
async function readModule(dir: string, folderId?: string): Promise<ModuleDef> {
  const files = await checkTree(dir);
  if (!files.includes('module.json')) no(tr('module.json missing'));
  let m: ModuleDef;
  try {
    m = JSON.parse(await fsp.readFile(path.join(dir, 'module.json'), 'utf8'));
  } catch (e) {
    return no(tr('module.json is not valid JSON: {msg}', { msg: (e as Error).message }));
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) no(tr('module.json is not an object'));
  if ('own' in m) no('own: not allowed in module.json');
  if (m.format !== 1) no('format: 1');
  if (m.version === undefined) no('version: x.y.z');
  if (m.license === undefined) no('license: SPDX name, e.g. MIT');
  if (typeof m.id === 'string' && BUILTIN_IDS.has(m.id)) no(tr('id “{id}”: must not replace a built-in module', { id: m.id }));
  if (folderId !== undefined && m.id !== folderId) no(tr('folder name “{folder}” must be the id “{id}”', { folder: folderId, id: String(m.id) }));
  if (!files.includes('library.properties')) no(tr('library.properties missing'));
  if (!files.includes('LICENSE')) no(tr('LICENSE missing'));
  if (typeof m.include !== 'string') no('include: file.h (in src/)');
  if (!files.includes(`src/${m.include}`)) no(tr('include: src/{file} missing', { file: m.include! }));
  const lib = await deviceLibNames();
  for (const f of files) if (/\.(h|hpp|c|cpp)$/i.test(f) && lib.files.has(path.basename(f).toLowerCase())) no(tr('{file}: same name as a file of the device library', { file: f }));
  if (typeof m.class === 'string' && lib.classes.has(m.class)) no(tr('class {name}: already exists in the device library', { name: m.class }));
  const props = await fsp.readFile(path.join(dir, 'library.properties'), 'utf8');
  if (/^name\s*=\s*Sketchyard\s*$/im.test(props)) no(tr('library.properties: the name Sketchyard is reserved'));
  return m;
}

async function readMeta(dir: string): Promise<{ url?: string; commit?: string }> {
  try {
    return JSON.parse(await fsp.readFile(path.join(dir, META), 'utf8'));
  } catch {
    return {};
  }
}

/** Alle eigenen Module neu einlesen (Start, Knopf „Neu einlesen“, nach Hinzufügen/Entfernen). */
export function scanOwnModules(): Promise<readonly OwnModule[]> {
  return singleflight('own-modules', async () => {
    await ensureDir(GIT_DIR());
    const found: { dir: string; folder: string; source: 'local' | 'git'; folderId?: string }[] = [];
    for (const e of (await fsp.readdir(MODULES_DIR(), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name === 'git' || e.name.endsWith('.tmp')) continue;
      found.push({ dir: path.join(MODULES_DIR(), e.name), folder: e.name, source: 'local', folderId: e.name });
    }
    for (const e of (await fsp.readdir(GIT_DIR(), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.endsWith('.tmp')) continue;
      found.push({ dir: path.join(GIT_DIR(), e.name), folder: `git/${e.name}`, source: 'git' });
    }
    const builtin = MODULES.filter((m) => !m.own);
    const ok: ModuleDef[] = [];
    const list: Stored[] = [];
    const rejected = new Map<string, Reason>();
    const checkOne = async (f: (typeof found)[number]) => {
      const m = await readModule(f.dir, f.folderId);
      if (ok.some((x) => x.id === m.id)) no(tr('id “{id}” twice ({folder})', { id: m.id, folder: f.folder }));
      try {
        loadModules([...builtin, ...ok, m]);
      } catch (e) {
        no((e as Error).message.replace(/^module manifest [^:]+: /, ''));
      }
      return m;
    };
    const failed = (e: unknown) => {
      if (!(e instanceof Reject) && !(e as NodeJS.ErrnoException).code) throw e;
      return (e as Error).message;
    };
    for (const f of found) {
      const meta = f.source === 'git' ? await readMeta(f.dir) : {};
      const base: Stored = { id: f.folderId ?? f.folder, folder: f.folder, source: f.source, ...(meta.url ? { url: meta.url } : {}), ...(meta.commit ? { commit: meta.commit } : {}), status: 'ok' };
      try {
        const m = await checkOne(f);
        base.id = m.id;
        base.version = m.version;
        base.license = m.license;
        if (m.title && typeof m.title === 'object') base.title = m.title;
        ok.push({ ...m, own: { dir: f.dir, source: f.source === 'git' ? `${meta.url ?? ''}@${meta.commit ?? ''}` : f.folder } });
      } catch (e) {
        failed(e);
        // Grund in beiden Sprachen festhalten: Anzeige und Fehlermeldung folgen der Sprache der Anfrage
        const why = {} as Reason;
        for (const l of ['en', 'de'] as const) why[l] = await withLang(l, () => checkOne(f).then(() => '', failed));
        try {
          const m = JSON.parse(await fsp.readFile(path.join(f.dir, 'module.json'), 'utf8'));
          if (typeof m?.id === 'string') base.id = m.id;
          if (typeof m?.version === 'string') base.version = m.version;
          if (typeof m?.license === 'string') base.license = m.license;
        } catch {
          /* Grund steht schon da */
        }
        base.status = 'rejected';
        base.why = why;
        if (/^[a-z][a-z0-9_]{1,15}$/.test(base.id) && !BUILTIN_IDS.has(base.id)) rejected.set(base.id, why);
      }
      list.push(base);
    }
    ownUnavailable.clear();
    for (const [k, v] of rejected) if (!ok.some((m) => m.id === k)) ownUnavailable.set(k, v);
    setOwnModules(ok);
    state = list;
    return ownModules();
  });
}

/** Hash über die Dateien eines Modul-Ordners (Firmware-Kennung: geänderter Modul-Code = neuer Bau). */
export async function moduleHash(dir: string): Promise<string> {
  const h = crypto.createHash('sha1');
  for (const f of (await checkTree(dir)).sort()) {
    h.update(f);
    h.update(await fsp.readFile(path.join(dir, f)));
  }
  return h.digest('hex');
}

/** Ordner der eigenen Module, die eine Pin-Tabelle braucht (in Tabellen-Reihenfolge, ohne Doppelte). */
export function ownModuleDirs(types: string[]): { id: string; dir: string }[] {
  const out: { id: string; dir: string }[] = [];
  for (const t of types) {
    const m = MODULES.find((x) => x.id === t);
    if (m?.own && !out.some((o) => o.id === m.id)) out.push({ id: m.id, dir: m.own.dir });
  }
  return out;
}

// ---------- Git ----------

export function parseModuleGit(url: string, commit: string, localHttp = false) {
  const ok = typeof url === 'string' && (/^https:\/\/[^\s#?]+$/.test(url) || (localHttp && /^http:\/\/127\.0\.0\.1:\d+\/[^\s#?]+$/.test(url)));
  if (!ok) throw new UserError(tr('Git URL must start with https:// (no #, no ?)'));
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) throw new UserError(tr('Commit: the full hash (40 characters 0-9 a-f) – no branch, no tag'));
  const repo = path.basename(new URL(url).pathname).replace(/\.git$/, '').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[_.]+|_+$/g, '') || 'module';
  return { url, commit, repo };
}

/**
 * Modul aus Git holen, fest auf einen Commit. Ohne installiertes git (isomorphic-git); Dateien werden
 * aus dem Baum des Commits geschrieben (keine Links, keine Submodule, Größe begrenzt), dann wie ein
 * lokales Modul geprüft. Ungültig → nichts bleibt liegen. localHttp: nur Tests (Git-Server auf 127.0.0.1).
 */
export function addGitModule(url: string, commit: string, ctx?: Ctx, opts: { localHttp?: boolean } = {}): Promise<OwnModule> {
  const g = parseModuleGit(url, commit, opts.localHttp);
  return singleflight(`module-git:${g.url}@${g.commit}`, async () => {
    await ensureDir(GIT_DIR());
    const folder = `${g.repo}@${g.commit}`;
    const dst = path.join(GIT_DIR(), folder);
    if (await exists(dst)) {
      const hit = (await scanOwnModules()).find((m) => m.folder === `git/${folder}`);
      if (hit) return hit;
    }
    const stamp = `${Date.now()}-${process.pid}`;
    const clone = path.join(GIT_DIR(), `clone-${stamp}.tmp`);
    const out = path.join(GIT_DIR(), `${folder}-${stamp}.tmp`);
    try {
      ctx?.log(tr('Git: fetching {url} …', { url: g.url }));
      await git.clone({ fs, http, dir: clone, url: g.url, noCheckout: true, singleBranch: false, onProgress: (e) => ctx?.progress(e.loaded, e.total ?? 0, e.phase) });
      let tree: string;
      try {
        tree = (await git.readCommit({ fs, dir: clone, oid: g.commit })).commit.tree;
      } catch {
        throw new UserError(tr('Commit {commit} is not in this repository', { commit: g.commit.slice(0, 12) }));
      }
      let bytes = 0;
      let count = 0;
      const write = async (oid: string, rel: string) => {
        const { tree: entries } = await git.readTree({ fs, dir: clone, oid });
        for (const e of entries) {
          const r = rel ? `${rel}/${e.path}` : e.path;
          if (!NAME_RE.test(e.path) || e.path === '..' || e.path === '.' || (!rel && e.path === META)) throw new UserError(tr('Module {id}: {why}', { id: g.repo, why: tr('file name not allowed: {name} (only A-Z a-z 0-9 _ . -)', { name: r }) }));
          if (e.type === 'tree') {
            await fsp.mkdir(path.join(out, ...r.split('/')), { recursive: true });
            await write(e.oid, r);
          } else if (e.type === 'blob' && (e.mode === '100644' || e.mode === '100755')) {
            const { blob } = await git.readBlob({ fs, dir: clone, oid: e.oid });
            bytes += blob.length;
            if (++count > MAX_FILES) throw new UserError(tr('Module {id}: {why}', { id: g.repo, why: tr('more than {n} files', { n: MAX_FILES }) }));
            if (bytes > MAX_BYTES) throw new UserError(tr('Module {id}: {why}', { id: g.repo, why: tr('larger than 1 MB') }));
            await fsp.writeFile(path.join(out, ...r.split('/')), blob);
          } else throw new UserError(tr('Module {id}: {why}', { id: g.repo, why: tr('links are not allowed: {name}', { name: r }) }));
        }
      };
      await fsp.mkdir(out, { recursive: true });
      await write(tree, '');
      let m: ModuleDef;
      try {
        m = await readModule(out);
      } catch (e) {
        if (e instanceof Reject) throw new UserError(tr('Module {id}: {why}', { id: g.repo, why: e.message }));
        throw e;
      }
      const other = state.find((x) => x.id === m.id && x.status === 'ok');
      if (other) throw new UserError(tr('Module {id}: {why}', { id: m.id, why: tr('an own module with this id already exists ({folder})', { folder: other.folder }) }));
      try {
        loadModules([...MODULES.filter((x) => x.id !== m.id), m]);
      } catch (e) {
        throw new UserError(tr('Module {id}: {why}', { id: m.id, why: (e as Error).message.replace(/^module manifest [^:]+: /, '') }));
      }
      await fsp.writeFile(path.join(out, META), JSON.stringify({ url: g.url, commit: g.commit, imported: new Date().toISOString() }, null, 2));
      await fsp.rename(out, dst);
      ctx?.log(tr('Module ready: {id} ({folder})', { id: m.id, folder }));
      return (await scanOwnModules()).find((x) => x.folder === `git/${folder}`)!;
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError(tr('Git module could not be fetched: {msg}', { msg: (e as Error).message }));
    } finally {
      await fsp.rm(clone, { recursive: true, force: true });
      await fsp.rm(out, { recursive: true, force: true });
    }
  });
}

/** Geräte, deren Pin-Tabelle das Modul nutzt (auch Definitionen, die gerade nicht lesbar sind: Text-Suche). */
async function usersOf(id: string): Promise<string[]> {
  const out: string[] = [];
  const re = new RegExp(`\\btype:\\s*["']?${id}["']?\\s*[,}\\n]`);
  for (const d of await listDevices()) if (d.def ? (d.def.io ?? []).some((it) => it.type === id) : re.test(d.yaml)) out.push(d.def?.name ?? path.basename(d.file, '.yaml'));
  return out;
}

/** Eigenes Modul entfernen – nur, wenn kein Gerät es nutzt. */
export async function removeOwnModule(folder: string): Promise<void> {
  const m = state.find((x) => x.folder === folder);
  if (!m) throw new UserError(tr('Module not found'));
  const users = await usersOf(m.id);
  if (users.length) throw new UserError(tr('Still used by: {list}', { list: users.join(', ') }));
  const dir = path.join(MODULES_DIR(), ...folder.split('/'));
  if (!path.resolve(dir).startsWith(path.resolve(MODULES_DIR()) + path.sep)) throw new UserError(tr('Module not found'));
  await fsp.rm(dir, { recursive: true, force: true });
  await scanOwnModules();
}
