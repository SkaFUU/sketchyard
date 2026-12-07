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
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import { DATA } from './config.js';
import { BUILTIN_IDS, MODULES, loadModules, ownUnavailable, setOwnModules, type ModuleDef } from './modules.js';
import { BUNDLED_DIR } from './blocks.js';
import { listDevices } from './store.js';
import { ensureDir, exists, singleflight, UserError } from './util.js';
import { curLang, tr, withLang } from './i18n.js';
import type { Ctx } from './jobs.js';
import { checkWizard, wizardFiles } from './modulewizard.js';

/**
 * Ordner der eigenen Module: DATA/modules, in der HA-App /config/modules (SKETCHYARD_MODULES_DIR aus
 * config.yaml, Abbildung addon_config:rw → für den Nutzer über Samba „addon_configs“ erreichbar).
 * Docker und lokal setzen die Variable nicht.
 */
export const MODULES_DIR = () => path.resolve(process.env.SKETCHYARD_MODULES_DIR || path.join(DATA, 'modules'));
/** Wo die eigenen Module liegen, für den Hinweis in der Oberfläche: ha = HA-App mit addon_config */
export const modulesWhere = () => ({ dir: MODULES_DIR(), ha: !!process.env.SUPERVISOR_TOKEN && !!process.env.SKETCHYARD_MODULES_DIR });
const GIT_DIR = () => path.join(MODULES_DIR(), 'git');
/** Mitgelieferte Module (Format 1b, mit der App ausgeliefert, z. B. Modbus TCP): device-lib/modules/<id> */
export const BUNDLED_MODULES_DIR = path.resolve(BUNDLED_DIR, '..', 'modules');
const META = '.sketchyard.json';
/** Grenzen eines Modul-Ordners */
export const MAX_BYTES = 1024 * 1024;
const MAX_FILES = 300;
const NAME_RE = /^[A-Za-z0-9_.-]+$/;
/** Zulässiger Datei-/Ordnername: Zeichen wie NAME_RE, keine Windows-Sondernamen (CON, aux.h …), kein Punkt am Ende */
const okName = (n: string) => NAME_RE.test(n) && n !== '.' && n !== '..' && !n.endsWith('.') && !/^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(\.|$)/i.test(n);
/** Header des Arduino-Cores und gängiger Core-Bibliotheken: ein Modul darf sie nicht überdecken (dazu die Header der eingebauten Module) */
const CORE_HEADERS = ['Arduino.h', 'Wire.h', 'SPI.h', 'WiFi.h', 'WiFiClient.h', 'WiFiClientSecure.h', 'WiFiUdp.h', 'WiFiServer.h', 'ETH.h', 'Ethernet.h', 'EEPROM.h', 'Preferences.h', 'FS.h', 'LittleFS.h', 'SPIFFS.h', 'SD.h', 'Update.h', 'HTTPClient.h', 'WebServer.h', 'ESPmDNS.h', 'ArduinoOTA.h', 'ESP8266WiFi.h', 'ESP8266mDNS.h', 'SoftwareSerial.h', 'HardwareSerial.h', 'Stream.h', 'Print.h', 'Ticker.h', 'Server.h', 'Client.h', 'Udp.h', 'IPAddress.h', 'Printable.h', 'WString.h', 'pins_arduino.h', 'Esp.h', 'esp_sleep.h', 'math.h', 'string.h', 'stdint.h', 'stdlib.h', 'time.h'];
const coveredHeaders = () => new Set([...CORE_HEADERS, ...MODULES.filter((m) => !m.own).flatMap((m) => (m.libs ?? []).flatMap((l) => (l.header ? [l.header] : [])))].map((h) => h.toLowerCase()));

export interface OwnModule {
  id: string;
  /** Ordner relativ zu DATA/modules (Kennung zum Entfernen) */
  folder: string;
  /** bundled: mit der App geliefert (device-lib/modules), nicht entfernbar */
  source: 'local' | 'git' | 'bundled';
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
      if (!okName(e.name)) no(tr('file name not allowed: {name} (only A-Z a-z 0-9 _ . -)', { name: r }));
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
  const covered = coveredHeaders();
  for (const f of files) if (/\.(h|hpp)$/i.test(f) && covered.has(path.basename(f).toLowerCase())) no(tr('{file}: same name as a header of the Arduino core or a bundled library', { file: f }));
  if (typeof m.class === 'string' && lib.classes.has(m.class)) no(tr('class {name}: already exists in the device library', { name: m.class }));
  const props = await fsp.readFile(path.join(dir, 'library.properties'), 'utf8');
  if (/^name\s*=\s*Sketchyard\s*$/im.test(props)) no(tr('library.properties: the name Sketchyard is reserved'));
  return m;
}

async function readMeta(dir: string): Promise<{ url?: string; commit?: string }> {
  try {
    const m = JSON.parse(await fsp.readFile(path.join(dir, META), 'utf8'));
    return {
      ...(typeof m?.url === 'string' && cleanUrl(m.url) ? { url: cleanUrl(m.url) } : {}),
      ...(typeof m?.commit === 'string' && /^[0-9a-f]{40}$/.test(m.commit) ? { commit: m.commit } : {}),
    };
  } catch {
    return {};
  }
}

/** Alle eigenen Module neu einlesen (Start, Knopf „Neu einlesen“, nach Hinzufügen/Entfernen). */
export function scanOwnModules(): Promise<readonly OwnModule[]> {
  return singleflight('own-modules', async () => {
    await ensureDir(GIT_DIR());
    const found: { dir: string; folder: string; source: OwnModule['source']; folderId?: string }[] = [];
    // mitgelieferte zuerst: ein eigenes Modul mit derselben id wird abgelehnt („id twice“)
    for (const e of (await fsp.readdir(BUNDLED_MODULES_DIR, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory()) continue;
      found.push({ dir: path.join(BUNDLED_MODULES_DIR, e.name), folder: `bundled/${e.name}`, source: 'bundled', folderId: e.name });
    }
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
      const same = ok.find((x) => x.id === m.id);
      if (same?.own?.source.startsWith('bundled/')) no(tr('id “{id}” belongs to a module that comes with Sketchyard', { id: m.id }));
      if (same) no(tr('id “{id}” twice ({folder})', { id: m.id, folder: f.folder }));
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

/** Grenzen für das Holen: ganzes Repo (alle Zweige, der Commit kann überall liegen), aber nicht beliebig groß/lang */
export const CLONE_LIMITS = { bytes: 50 * 1024 * 1024, ms: 120_000 };

/** http für isomorphic-git mit Byte-Grenze und Zeitlimit (Verbindung und Antwort) */
function limitedHttp(limits: { bytes: number; ms: number }): { http: typeof http; failed: () => UserError | undefined } {
  const deadline = Date.now() + limits.ms;
  let total = 0;
  // isomorphic-git verschluckt Fehler aus dem Antwort-Strom („Empty response“) → Grund hier merken
  let failed: UserError | undefined;
  const fail = (e: UserError) => (failed ??= e);
  const tooLate = () => fail(new UserError(tr('Git: no answer within {s} s', { s: Math.round(limits.ms / 1000) })));
  const withTimeout = <T>(p: Promise<T>): Promise<T> =>
    new Promise<T>((res, rej) => {
      const t = setTimeout(() => rej(tooLate()), Math.max(0, deadline - Date.now()));
      p.then((v) => (clearTimeout(t), res(v)), (e) => (clearTimeout(t), rej(e)));
    });
  return { failed: () => failed, http: {
    async request(req) {
      const r = await withTimeout(http.request(req));
      const src = r.body;
      if (!src) return r;
      async function* body() {
        const it = (src as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
        for (;;) {
          const n = await withTimeout(it.next());
          if (n.done) return;
          total += n.value.length;
          if (total > limits.bytes) throw fail(new UserError(tr('Git: repository larger than {n} MB – modules must be small repositories', { n: Math.round(limits.bytes / 1048576) })));
          yield n.value;
        }
      }
      return { ...r, body: body() };
    },
  } };
}

/** Adresse ohne Benutzer/Passwort (für alte Einträge in .sketchyard.json – neue werden abgelehnt) */
const cleanUrl = (u: string) => {
  try {
    const x = new URL(u);
    x.username = '';
    x.password = '';
    return x.toString();
  } catch {
    return '';
  }
};

export function parseModuleGit(url: string, commit: string, localHttp = false) {
  const ok = typeof url === 'string' && (/^https:\/\/[^\s#?]+$/.test(url) || (localHttp && /^http:\/\/127\.0\.0\.1:\d+\/[^\s#?]+$/.test(url)));
  if (!ok) throw new UserError(tr('Git URL must start with https:// (no #, no ?)'));
  // Kein Benutzer/Token in der Adresse: es stünde sonst in Aufgabe, Liste und .sketchyard.json
  if (url.slice(url.indexOf('//') + 2).split('/')[0].includes('@')) throw new UserError(tr('Git URL without user name or password – private repositories are not supported'));
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) throw new UserError(tr('Commit: the full hash (40 characters 0-9 a-f) – no branch, no tag'));
  const repo = path.basename(new URL(url).pathname).replace(/\.git$/, '').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[_.]+|_+$/g, '') || 'module';
  return { url, commit, repo };
}

/**
 * Modul aus Git holen, fest auf einen Commit. Ohne installiertes git (isomorphic-git); Dateien werden
 * aus dem Baum des Commits geschrieben (keine Links, keine Submodule, Größe begrenzt), dann wie ein
 * lokales Modul geprüft. Ungültig → nichts bleibt liegen. localHttp: nur Tests (Git-Server auf 127.0.0.1).
 */
export function addGitModule(url: string, commit: string, ctx?: Ctx, opts: { localHttp?: boolean; limits?: { bytes: number; ms: number } } = {}): Promise<OwnModule> {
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
    const net = limitedHttp(opts.limits ?? CLONE_LIMITS);
    try {
      ctx?.log(tr('Git: fetching {url} …', { url: g.url }));
      await git.clone({ fs, http: net.http, dir: clone, url: g.url, noCheckout: true, singleBranch: false, onProgress: (e) => ctx?.progress(e.loaded, e.total ?? 0, e.phase) });
      const limit = net.failed();
      if (limit) throw limit;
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
          if (!okName(e.path) || (!rel && e.path === META)) throw new UserError(tr('Module {id}: {why}', { id: g.repo, why: tr('file name not allowed: {name} (only A-Z a-z 0-9 _ . -)', { name: r }) }));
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
      const limit = net.failed();
      if (limit) throw limit;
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
  const re = new RegExp(`\\btype:\\s*["']?${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*[,}\\n]`);
  for (const d of await listDevices()) if (d.def ? (d.def.io ?? []).some((it) => it.type === id) : re.test(d.yaml)) out.push(d.def?.name ?? path.basename(d.file, '.yaml'));
  return out;
}

/** Eigenes Modul entfernen – nur, wenn kein Gerät es nutzt. */
export async function removeOwnModule(folder: string): Promise<void> {
  const m = state.find((x) => x.folder === folder);
  if (!m) throw new UserError(tr('Module not found'));
  if (m.source === 'bundled') throw new UserError(tr('A module that comes with Sketchyard cannot be removed'));
  const users = await usersOf(m.id);
  if (users.length) throw new UserError(tr('Still used by: {list}', { list: users.join(', ') }));
  const dir = path.join(MODULES_DIR(), ...folder.split('/'));
  if (!path.resolve(dir).startsWith(path.resolve(MODULES_DIR()) + path.sep)) throw new UserError(tr('Module not found'));
  await fsp.rm(dir, { recursive: true, force: true });
  await scanOwnModules();
}

// ---------- Assistent „Neues Modul“ und ZIP ----------

/** Wer hat die id schon? Eingebaut, mitgeliefert oder ein anderes eigenes Modul → klare Meldung. */
function idTaken(id: string): string | undefined {
  if (BUILTIN_IDS.has(id)) return tr('id “{id}”: must not replace a built-in module', { id });
  const b = state.find((x) => x.id === id && x.source === 'bundled');
  if (b) return tr('id “{id}” belongs to a module that comes with Sketchyard', { id });
  const o = state.find((x) => x.id === id);
  if (o) return tr('an own module with this id already exists ({folder})', { folder: o.folder });
  return undefined;
}

const stamp = () => `${Date.now()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

/** Geprüften Ordner wie ein von Hand abgelegtes Modul behandeln: Loader-Prüfung mit allen anderen Modulen */
async function checkAgainstOthers(dir: string, folderId?: string): Promise<ModuleDef> {
  let m: ModuleDef;
  try {
    m = await readModule(dir, folderId);
  } catch (e) {
    if (e instanceof Reject) throw new UserError(e.message);
    throw e;
  }
  try {
    loadModules([...MODULES.filter((x) => x.id !== m.id), m]);
  } catch (e) {
    throw new UserError((e as Error).message.replace(/^module manifest [^:]+: /, ''));
  }
  return m;
}

/**
 * Assistent „Neues Modul“: Ordner DATA/modules/<id> mit Manifest, Klasse (readValues() noch leer),
 * library.properties, LICENSE, README anlegen und sofort einlesen. Eine belegte id oder ein
 * vorhandener Ordner wird nie überschrieben.
 */
export async function createOwnModule(input: unknown): Promise<{ module: OwnModule; dir: string }> {
  const w = checkWizard(input);

  await scanOwnModules(); // auch von Hand abgelegte, noch nicht eingelesene Ordner kennen
  const taken = idTaken(w.id);
  if (taken) throw new UserError(taken);
  const dst = path.join(MODULES_DIR(), w.id);
  if (await exists(dst)) throw new UserError(tr('The folder modules/{id} already exists', { id: w.id }));
  for (const m of MODULES.filter((x) => x.own)) {
    if (m.class === w.class) throw new UserError(tr('Class {name}: already used by the module {id}', { name: w.class, id: m.id }));
    if (m.include?.toLowerCase() === `${w.class}.h`.toLowerCase()) throw new UserError(tr('{file}: already used by the module {id}', { file: `${w.class}.h`, id: m.id }));
  }
  const tmp = path.join(MODULES_DIR(), `${w.id}-${stamp()}.tmp`);
  try {
    for (const [rel, body] of Object.entries(wizardFiles(w, curLang()))) {
      const f = path.join(tmp, ...rel.split('/'));
      await ensureDir(path.dirname(f));
      await fsp.writeFile(f, body);
    }
    await checkAgainstOthers(tmp);
    await fsp.rename(tmp, dst);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
  const list = await scanOwnModules();
  return { module: list.find((x) => x.folder === w.id)!, dir: dst };

}

/** Modul-Ordner als ZIP (Ordner <id>/ darin) – zum Bearbeiten am PC und Weitergeben. */
export async function ownModuleZip(folder: string): Promise<{ buffer: Buffer; filename: string }> {
  const m = state.find((x) => x.folder === folder);
  if (!m) throw new UserError(tr('Module not found'));
  const dir = m.source === 'bundled' ? path.join(BUNDLED_MODULES_DIR, folder.slice('bundled/'.length)) : path.join(MODULES_DIR(), ...folder.split('/'));
  let files: string[];
  try {
    files = await checkTree(dir);
  } catch (e) {
    if (e instanceof Reject) throw new UserError(tr('Module {id}: {why}', { id: m.id, why: e.message }));
    throw e;
  }
  const top = /^[a-z][a-z0-9_]{1,15}$/.test(m.id) ? m.id : 'module';
  const zip = new AdmZip();
  for (const f of files.sort()) zip.addFile(`${top}/${f}`, await fsp.readFile(path.join(dir, ...f.split('/'))));
  const ver = m.version && /^\d+\.\d+\.\d+$/.test(m.version) ? `-${m.version}` : '';
  return { buffer: zip.toBuffer(), filename: `${top}${ver}.zip` };
}

/** Größte ZIP-Datei beim Hochladen (gepackt). Ausgepackt gelten die Grenzen des Modul-Ordners. */
export const MAX_ZIP_BYTES = 2 * 1024 * 1024;

/** Einträge einer ZIP prüfen und auspacken – ohne adm-zip extract: Namen, Links, Anzahl, Größe vor dem Schreiben. */
function zipFiles(buf: Buffer): { rel: string; data: Buffer }[] {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    throw new UserError(tr('This is not a ZIP file'));
  }
  const bad = (name: string) => new UserError(tr('file name not allowed: {name} (only A-Z a-z 0-9 _ . -)', { name }));
  const out: { parts: string[]; e: AdmZip.IZipEntry }[] = [];
  let declared = 0;
  for (const e of zip.getEntries()) {
    const name = e.entryName;
    if (name.startsWith('__MACOSX/')) continue; // Beigabe von macOS
    if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw bad(name);
    const parts = name.replace(/\/$/, '').split('/');
    if (parts.some((p) => !okName(p))) throw bad(name);
    if (((e.attr >>> 16) & 0o170000) === 0o120000) throw new UserError(tr('links are not allowed: {name}', { name }));
    if (e.isDirectory) continue;
    if (parts[parts.length - 1] === '.DS_Store') continue;
    if (e.header.flags & 1) throw new UserError(tr('ZIP with password is not supported'));
    out.push({ parts, e });
    if (out.length > MAX_FILES) throw new UserError(tr('more than {n} files', { n: MAX_FILES }));
    declared += e.header.size;
    if (declared > MAX_BYTES) throw new UserError(tr('larger than 1 MB'));
  }
  // Ein gemeinsamer oberster Ordner (z. B. my_sensor/…) ist erlaubt und fällt weg
  const tops = new Set(out.map((f) => f.parts[0]));
  const strip = tops.size === 1 && out.every((f) => f.parts.length > 1) ? 1 : 0;
  let total = 0;
  return out.map(({ parts, e }) => {
    const raw = e.getCompressedData();
    let data: Buffer;
    try {
      if (e.header.method === 0) data = raw;
      else if (e.header.method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_BYTES + 1 });
      else throw new UserError(tr('ZIP: compression method not supported ({name})', { name: e.entryName }));
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError(tr('ZIP is damaged ({name})', { name: e.entryName }));
    }
    total += data.length;
    if (total > MAX_BYTES) throw new UserError(tr('larger than 1 MB'));
    if (data.length !== e.header.size || zlib.crc32(data) !== e.header.crc >>> 0) throw new UserError(tr('ZIP is damaged ({name})', { name: e.entryName }));
    return { rel: parts.slice(strip).join('/'), data };
  });
}

export type ZipImport = { exists: { id: string; folder: string } } | { module: OwnModule };

/**
 * Bearbeitetes Modul als ZIP zurückholen (HA-App/Docker: kein Zugriff auf den Datenordner).
 * Gleiche Prüfung wie ein von Hand abgelegter Ordner. Gibt es das lokale Modul schon, kommt
 * { exists } zurück – erst mit overwrite = true wird es ersetzt. Eingebaute, mitgelieferte und
 * Git-Module werden nie ersetzt.
 */
export async function importOwnModuleZip(buf: Buffer, overwrite = false): Promise<ZipImport> {
  const files = zipFiles(buf);
  if (!files.some((f) => f.rel === 'module.json')) throw new UserError(tr('ZIP: module.json missing (at the top or in one folder)'));

  await ensureDir(MODULES_DIR());
  await scanOwnModules();
  const tmp = path.join(MODULES_DIR(), `upload-${stamp()}.tmp`);
  let old: string | undefined;
  try {
    for (const f of files) {
      const p = path.join(tmp, ...f.rel.split('/'));
      await ensureDir(path.dirname(p));
      await fsp.writeFile(p, f.data);
    }
    const m = await checkAgainstOthers(tmp);
    const why = (msg: string) => new UserError(tr('Module {id}: {why}', { id: m.id, why: msg }));
    const dst = path.join(MODULES_DIR(), m.id);
    const local = state.find((x) => x.source === 'local' && x.folder === m.id);
    const taken = state.find((x) => x.id === m.id && x !== local && (x.source !== 'local' || x.status === 'ok'));
    if (taken)
      throw why(
        taken.source === 'bundled'
          ? tr('id “{id}” belongs to a module that comes with Sketchyard', { id: m.id })
          : tr('an own module with this id already exists ({folder})', { folder: taken.folder }),
      );
    if (local || (await exists(dst))) {
      if (!overwrite) return { exists: { id: m.id, folder: m.id } };
      old = path.join(MODULES_DIR(), `${m.id}-old-${stamp()}.tmp`);
      await fsp.rename(dst, old);
    }
    try {
      await fsp.rename(tmp, dst);
    } catch (e) {
      if (old) await fsp.rename(old, dst).catch(() => undefined);
      old = undefined;
      throw e;
    }
    const list = await scanOwnModules();
    return { module: list.find((x) => x.folder === m.id)! };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
    if (old) await fsp.rm(old, { recursive: true, force: true });
  }

}
