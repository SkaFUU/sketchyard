// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import { P } from './config.js';
import { cli } from './cli.js';
import type { Ctx } from './jobs.js';
import { bundledVersion, hasBlocks } from './blocks.js';
import { listDevices, type DeviceDef, type LibSpec } from './store.js';
import { compareVersions, ensureDir, exists, singleflight, UserError } from './util.js';
import { tr } from './i18n.js';

/*
 * Bibliotheken mit fester Version pro Gerät:
 *  - Registry:  "PubSubClient@2.8.0"          → arduino-cli installiert sie über das Profil
 *  - Git:       { git: "https://…/X.git#v1.0" } → libraries/git/<repo>@<ref>
 *  - Eigene:    { local: "MeineLib@1.2.0" }    → libraries/local/<name>@<version>
 *               (Ordner-Import oder ZIP-Upload; jede Version bleibt als eigene Kopie liegen)
 */

const GIT = () => path.join(P.libraries, 'git');
const LOCAL = () => path.join(P.libraries, 'local');

export interface OwnLib {
  kind: 'git' | 'local';
  id: string; // Ordnername = Angabe in der Gerätedefinition
  name: string; // Name aus library.properties
  version: string;
  sentence?: string;
  path: string;
  spec: LibSpec;
}

const clean = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'lib';

async function readProps(dir: string): Promise<Record<string, string>> {
  try {
    const t = await fsp.readFile(path.join(dir, 'library.properties'), 'utf8');
    const o: Record<string, string> = {};
    for (const l of t.split(/\r?\n/)) {
      const i = l.indexOf('=');
      if (i > 0 && !l.trim().startsWith('#')) o[l.slice(0, i).trim()] = l.slice(i + 1).trim();
    }
    return o;
  } catch {
    return {};
  }
}

export async function listOwn(): Promise<OwnLib[]> {
  const out: OwnLib[] = [];
  for (const [kind, base] of [['git', GIT()], ['local', LOCAL()]] as const) {
    await ensureDir(base);
    for (const e of await fsp.readdir(base, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.endsWith('.tmp')) continue;
      const dir = path.join(base, e.name);
      const p = await readProps(dir);
      const at = e.name.lastIndexOf('@');
      const meta = await readMeta(dir);
      out.push({
        kind,
        id: e.name,
        name: p.name ?? e.name.slice(0, at > 0 ? at : undefined),
        version: e.name.slice(at + 1),
        sentence: p.sentence,
        path: dir,
        spec: kind === 'git' ? { git: meta.source ?? e.name } : { local: e.name },
      });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const metaFile = (dir: string) => path.join(dir, '.sketchyard.json');
async function readMeta(dir: string): Promise<{ source?: string; imported?: string }> {
  try {
    return JSON.parse(await fsp.readFile(metaFile(dir), 'utf8'));
  } catch {
    return {};
  }
}

async function treeHash(dir: string): Promise<string> {
  const h = crypto.createHash('sha1');
  const walk = async (d: string) => {
    const entries = (await fsp.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (e.name === '.git' || e.name === '.sketchyard.json') continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f);
      else if (e.isFile()) {
        h.update(path.relative(dir, f));
        h.update(await fsp.readFile(f));
      }
    }
  };
  await walk(dir);
  return h.digest('hex');
}

/**
 * Eigene Bibliothek aus einem Ordner übernehmen (Kopie). Name = Ordnername, Version aus
 * library.properties. Gibt es diese Version schon mit anderem Inhalt, bekommt sie einen Zusatz (-2, -3 …).
 */
export async function importLocal(src: string, nameHint?: string, ctx?: Ctx): Promise<OwnLib> {
  const stat = await fsp.stat(src).catch(() => null);
  if (!stat?.isDirectory()) throw new UserError(tr('Folder “{name}” not found', { name: src }));
  const p = await readProps(src);
  const name = clean(nameHint ?? path.basename(src));
  const version = clean(p.version ?? '0.0.0');
  const hash = await treeHash(src);
  await ensureDir(LOCAL());
  for (let n = 1; n < 100; n++) {
    const id = n === 1 ? `${name}@${version}` : `${name}@${version}-${n}`;
    const dst = path.join(LOCAL(), id);
    if (await exists(dst)) {
      if ((await treeHash(dst)) === hash) {
        ctx?.log(tr('{id} already exists (same content)', { id }));
        return (await listOwn()).find((l) => l.id === id)!;
      }
      continue;
    }
    const tmp = dst + '.tmp';
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.cp(src, tmp, { recursive: true, filter: (s) => !/[\\/]\.git([\\/]|$)/.test(s) });
    await fsp.writeFile(metaFile(tmp), JSON.stringify({ source: src, imported: new Date().toISOString() }, null, 2));
    await fsp.rename(tmp, dst);
    ctx?.log(tr('Library added: {id}', { id }));
    return (await listOwn()).find((l) => l.id === id)!;
  }
  throw new UserError(tr('Too many variants of this version'));
}

export async function importZip(buf: Buffer, ctx?: Ctx): Promise<OwnLib> {
  const tmp = path.join(P.libraries, `upload-${Date.now()}.tmp`);
  await ensureDir(tmp);
  try {
    const zip = new AdmZip(buf);
    for (const e of zip.getEntries()) {
      const target = path.resolve(tmp, e.entryName);
      if (!target.startsWith(path.resolve(tmp) + path.sep)) throw new UserError(tr('ZIP contains invalid paths'));
    }
    zip.extractAllTo(tmp, true);
    // Ordner mit library.properties (oder einziger Unterordner)
    let root = tmp;
    const find = async (d: string, depth: number): Promise<string | null> => {
      if (await exists(path.join(d, 'library.properties'))) return d;
      if (depth > 2) return null;
      for (const e of await fsp.readdir(d, { withFileTypes: true })) if (e.isDirectory()) {
        const r = await find(path.join(d, e.name), depth + 1);
        if (r) return r;
      }
      return null;
    };
    const hit = await find(tmp, 0);
    if (hit) root = hit;
    else {
      const sub = (await fsp.readdir(tmp, { withFileTypes: true })).filter((e) => e.isDirectory());
      if (sub.length === 1) root = path.join(tmp, sub[0].name);
    }
    const p = await readProps(root);
    const hint = p.name ?? (root === tmp ? 'upload' : path.basename(root));
    return await importLocal(root, hint.replace(/-(main|master)$/, ''), ctx);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

function parseGit(spec: string) {
  const [url, ref] = spec.split('#');
  if (!/^https?:\/\//.test(url)) throw new UserError(tr('Git URL must start with https://'));
  const repo = clean(path.basename(new URL(url).pathname).replace(/\.git$/, ''));
  return { url, ref: ref || undefined, repo };
}

/** Git-Bibliothek an einem Tag/Branch/Commit holen (ohne installiertes git). */
export function fetchGit(spec: string, ctx?: Ctx): Promise<string> {
  const { url, ref, repo } = parseGit(spec);
  return singleflight(`git:${spec}`, async () => {
    await ensureDir(GIT());
    if (ref) {
      const dst = path.join(GIT(), `${repo}@${clean(ref)}`);
      if (await exists(dst)) return dst;
    }
    const tmp = path.join(GIT(), `${repo}-${Date.now()}.tmp`);
    ctx?.log(tr('Git: fetching {url} …', { url: `${url}${ref ? ` @ ${ref}` : ''}` }));
    try {
      await git.clone({ fs, http, dir: tmp, url, ref, singleBranch: true, depth: 1, onProgress: (e) => ctx?.progress(e.loaded, e.total ?? 0, e.phase) });
      const sha = (await git.resolveRef({ fs, dir: tmp, ref: 'HEAD' })).slice(0, 7);
      const dst = path.join(GIT(), `${repo}@${clean(ref ?? sha)}`);
      await fsp.rm(path.join(tmp, '.git'), { recursive: true, force: true });
      await fsp.writeFile(metaFile(tmp), JSON.stringify({ source: ref ? spec : `${url}#${sha}`, commit: sha, imported: new Date().toISOString() }, null, 2));
      if (await exists(dst)) await fsp.rm(tmp, { recursive: true, force: true });
      else await fsp.rename(tmp, dst);
      ctx?.log(tr('Git library ready: {name}', { name: path.basename(dst) }));
      return dst;
    } catch (e) {
      await fsp.rm(tmp, { recursive: true, force: true });
      throw new UserError(tr('Git library could not be fetched: {msg}', { msg: (e as Error).message }));
    }
  });
}

// ---------- Registry ----------

export interface RegistryLib {
  name: string;
  latest: string;
  versions: string[];
  sentence?: string;
  author?: string;
  architectures?: string[];
  dependencies?: { name: string; version_constraint?: string }[];
}

export async function searchRegistry(q: string, retry = true): Promise<RegistryLib[]> {
  const r = await cli(['lib', 'search', '--format', 'json', '--omit-releases-details', ...(q.trim() ? q.trim().split(/\s+/) : [])]);
  if (r.code !== 0) {
    if (!retry) throw new UserError(tr('Library search failed: {msg}', { msg: r.err.trim() }));
    // Index fehlt noch → laden und nochmal
    await cli(['lib', 'update-index']);
    return searchRegistry(q, false);
  }
  const j = JSON.parse(r.out || '{}') as { libraries?: { name: string; latest: { version: string; sentence?: string; author?: string; architectures?: string[]; dependencies?: { name: string; version_constraint?: string }[] }; available_versions?: string[] }[] };
  return (j.libraries ?? []).slice(0, 60).map((l) => ({
    name: l.name,
    latest: l.latest?.version,
    versions: [...(l.available_versions ?? [])].sort((a, b) => compareVersions(b, a)),
    sentence: l.latest?.sentence,
    author: l.latest?.author,
    architectures: l.latest?.architectures,
    dependencies: l.latest?.dependencies,
  }));
}

export async function registryInfo(name: string): Promise<RegistryLib | undefined> {
  const res = await searchRegistry(`name="${name}"`).catch(() => []);
  return res.find((l) => l.name === name) ?? (await searchRegistry(name)).find((l) => l.name === name);
}

export interface LibUpdate {
  name: string;
  current: string;
  latest: string;
}

/** Registry-Bibliotheken „Name@Version“ mit neuerer Version im Index. */
export function findUpdates(specs: LibSpec[], latest: Map<string, string | undefined>): LibUpdate[] {
  const out: LibUpdate[] = [];
  for (const s of specs) {
    if (typeof s !== 'string') continue;
    const at = s.lastIndexOf('@');
    if (at <= 0) continue;
    const name = s.slice(0, at);
    const current = s.slice(at + 1);
    const l = latest.get(name);
    if (l && compareVersions(l, current) > 0) out.push({ name, current, latest: l });
  }
  return out;
}

/** Update-Hinweis nur auf Klick: Index auffrischen (offline → lokaler Index), dann vergleichen.
 *  Ändert nichts am Gerät – aktualisiert wird erst mit „Aktualisieren“ in der Lib-Liste. */
export async function checkUpdates(def: DeviceDef): Promise<{ updates: LibUpdate[]; offline: boolean }> {
  const names = [...new Set((def.libraries ?? []).filter((s): s is string => typeof s === 'string' && s.lastIndexOf('@') > 0).map((s) => s.slice(0, s.lastIndexOf('@'))))];
  if (!names.length) return { updates: [], offline: false };
  const offline = (await cli(['lib', 'update-index'])).code !== 0;
  const latest = new Map<string, string | undefined>();
  for (const n of names) {
    const r = await searchRegistry(`name="${n}"`, false).catch(() => [] as RegistryLib[]);
    latest.set(n, r.find((l) => l.name === n)?.latest);
  }
  return { updates: findUpdates(def.libraries ?? [], latest), offline };
}

// ---------- Auflösen für den Build ----------

export function specLabel(s: LibSpec): string {
  if (typeof s === 'string') return s;
  if ('git' in s) return `git: ${s.git}`;
  return `local: ${s.local}`;
}

export type ProfileLib = { line: string; label: string };

export async function resolveLibs(def: DeviceDef, ctx?: Ctx): Promise<ProfileLib[]> {
  const out: ProfileLib[] = [];
  for (const s of def.libraries ?? []) {
    if (typeof s === 'string') {
      const at = s.lastIndexOf('@');
      if (at <= 0) throw new UserError(tr('Library “{name}”: version missing (Name@Version)', { name: s }));
      out.push({ line: `${s.slice(0, at)} (${s.slice(at + 1)})`, label: s });
    } else if (s && 'git' in s) {
      const dir = await fetchGit(s.git, ctx);
      out.push({ line: `dir: ${dir.split(path.sep).join('/')}`, label: specLabel(s) });
    } else if (s && 'local' in s) {
      const own = (await listOwn()).filter((l) => l.kind === 'local');
      let hit = own.find((l) => l.id === s.local);
      if (!hit && !s.local.includes('@')) hit = own.filter((l) => l.id.startsWith(`${s.local}@`)).sort((a, b) => compareVersions(b.version, a.version))[0];
      if (!hit) throw new UserError(tr('Own library “{name}” not available (Libraries → add)', { name: s.local }));
      out.push({ line: `dir: ${hit.path.split(path.sep).join('/')}`, label: specLabel(s) });
    } else throw new UserError(tr('Library entry not understood: {s}', { s: JSON.stringify(s) }));
  }
  return out;
}

/** Welches Gerät nutzt welche Bibliothek in welcher Version. */
/** Wer nutzt welche Bibliothek – auch die Geräte-Bibliothek Sketchyard über die Bausteine
 *  (steht nicht unter libraries:, wird beim Build dazugenommen). */
export async function usage() {
  const bv = await bundledVersion();
  const map = new Map<string, { devices: string[]; blocks: boolean }>();
  const add = (k: string, dev: string, blocks: boolean) => {
    const e = map.get(k) ?? { devices: [], blocks };
    if (!e.devices.includes(dev)) e.devices.push(dev);
    map.set(k, e);
  };
  for (const d of await listDevices()) {
    if (!d.def) continue;
    for (const s of d.def.libraries ?? []) add(specLabel(s), d.def.name, false);
    if (hasBlocks(d.def)) add(`local: Sketchyard@${String(d.def.sketchyard?.version ?? bv)}`, d.def.name, true);
  }
  return [...map.entries()].map(([lib, e]) => ({ lib, devices: e.devices, blocks: e.blocks })).sort((a, b) => a.lib.localeCompare(b.lib));
}

export async function removeOwn(kind: 'git' | 'local', id: string) {
  const u = await usage();
  const lib = (await listOwn()).find((l) => l.kind === kind && l.id === id);
  if (!lib) throw new UserError(tr('Library not found'));
  const label = specLabel(lib.spec);
  const users = u.filter((x) => x.lib === label || (kind === 'local' && (x.lib === `local: ${id}` || x.lib === `local: ${id.split('@')[0]}`))).flatMap((x) => x.devices);
  // Die mitgelieferte Version der Geräte-Bibliothek nie löschen (wird beim nächsten Build ohnehin neu angelegt)
  if (kind === 'local' && id === `Sketchyard@${await bundledVersion()}`) throw new UserError(tr('The app’s device library (current version) cannot be deleted'));
  if (users.length) throw new UserError(tr('Still used by: {list}', { list: users.join(', ') }));
  await fsp.rm(lib.path, { recursive: true, force: true });
}
