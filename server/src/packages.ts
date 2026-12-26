// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { ARDUINO, INDEX_BASE, P } from './config.js';
import type { Ctx } from './jobs.js';
import { getSettings, getState, listDevices, type DeviceDef } from './store.js';
import { compareVersions, dirSize, download, ensureDir, exists, readJson, run, singleflight, UserError, writeJson } from './util.js';
import { curLang, tr } from './i18n.js';
import knownBad from './known-bad.json' with { type: 'json' };

/*
 * Boards/Cores: nur laden, was gebraucht wird.
 *
 * arduino-cli installiert über Profile Core-Versionen nebeneinander in einen gemeinsamen Cache
 * (data/internal), lädt aber immer ALLE Werkzeuge eines Cores (ESP32: ~1,7 GB für 9 Chips).
 * Deshalb liefert die App arduino-cli einen eigenen Index aus (http://127.0.0.1:<port>/pkgindex/…),
 * in dem der Core nur die Werkzeuge verlangt, die beim Kompilieren für die verwendeten Boards
 * vorkommen. Welche das sind, ergibt sich aus platform.txt + boards.txt (Platzhalter
 * {runtime.tools.X.path} in den Build-Rezepten). Ist etwas unklar → alle Werkzeuge.
 *
 * Erkenntnisse (getestet mit arduino-cli 1.6.0):
 *  - Die Index-URL fließt in den Ordnernamen des Cores ein → URL pro Core-Version fest halten.
 *  - Werkzeuge werden nur zusammen mit dem Core installiert. Braucht ein weiteres Gerät mehr
 *    Werkzeuge, wird der Core-Ordner gelöscht; arduino-cli installiert ihn dann aus dem
 *    Download-Cache neu und holt die fehlenden Werkzeuge.
 *  - file://-URLs gehen im Profil nicht, nur http(s).
 */

export interface ToolDep {
  packager: string;
  name: string;
  version: string;
}
export interface Platform {
  packager: string;
  arch: string;
  name: string;
  version: string;
  url: string;
  archiveFileName: string;
  checksum: string;
  size: number;
  toolsDependencies: ToolDep[];
  boards: { name: string }[];
  indexUrl: string;
  maintainer?: string;
  [k: string]: unknown;
}
interface ToolRelease {
  name: string;
  version: string;
  packager: string;
  systems: { host: string; url: string; archiveFileName: string; checksum: string; size: string | number }[];
}
interface PackageMeta {
  name: string;
  maintainer?: string;
  websiteURL?: string;
  email?: string;
  help?: unknown;
}

interface IndexCache {
  platforms: Platform[];
  tools: Map<string, ToolRelease>;
  packages: Map<string, PackageMeta>;
  errors: string[];
}
let cache: IndexCache | null = null;

const toolKey = (t: { packager: string; name: string; version: string }) => `${t.packager}:${t.name}@${t.version}`;
const origFile = (url: string) =>
  path.join(P.indexes, 'orig', `${crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)}-${path.basename(new URL(url).pathname)}`);

export function parseCore(core: string) {
  const m = /^([^:@\s]+):([^:@\s]+)@(\S+)$/.exec(core);
  if (!m) throw new UserError(tr('Core “{core}” invalid, example: rp2040:rp2040@5.6.1', { core }));
  return { packager: m[1], arch: m[2], version: m[3] };
}

// ---------- Paket-Indizes ----------

export async function loadIndexes(refresh = false, ctx?: Ctx): Promise<IndexCache> {
  if (cache && !refresh) return cache;
  return singleflight('indexes', async () => {
    const { indexUrls } = await getSettings();
    const c: IndexCache = { platforms: [], tools: new Map(), packages: new Map(), errors: [] };
    const seen = new Set<string>();
    for (const url of indexUrls) {
      const file = origFile(url);
      try {
        if (refresh || !(await exists(file))) {
          ctx?.log(tr('Loading index: {url}', { url }));
          await fsp.rm(file + '.new', { force: true });
          await download(url, file + '.new');
          JSON.parse(await fsp.readFile(file + '.new', 'utf8'));
          await fsp.rename(file + '.new', file);
        }
        const idx = JSON.parse(await fsp.readFile(file, 'utf8')) as { packages: (PackageMeta & { platforms?: Platform[]; tools?: ToolRelease[] })[] };
        for (const pkg of idx.packages ?? []) {
          if (!c.packages.has(pkg.name)) c.packages.set(pkg.name, { name: pkg.name, maintainer: pkg.maintainer, websiteURL: pkg.websiteURL, email: pkg.email, help: pkg.help });
          for (const pl of pkg.platforms ?? []) {
            const k = `${pkg.name}:${pl.architecture}@${pl.version}`;
            if (seen.has(k)) continue;
            seen.add(k);
            c.platforms.push({ ...pl, packager: pkg.name, arch: pl.architecture as string, indexUrl: url, toolsDependencies: pl.toolsDependencies ?? [], boards: pl.boards ?? [] });
          }
          for (const t of pkg.tools ?? []) {
            const k = toolKey({ ...t, packager: pkg.name });
            if (!c.tools.has(k)) c.tools.set(k, { ...t, packager: pkg.name });
          }
        }
      } catch (e) {
        c.errors.push(`${url}: ${(e as Error).message}`);
        ctx?.log(tr('Error at {url}: {msg}', { url, msg: (e as Error).message }));
      }
    }
    cache = c;
    return c;
  });
}

export async function findPlatform(core: string): Promise<Platform> {
  const { packager, arch, version } = parseCore(core);
  const c = await loadIndexes();
  const pl = c.platforms.find((p) => p.packager === packager && p.arch === arch && p.version === version);
  if (!pl) throw new UserError(tr('Core {core} is in no package index (check Boards → index URLs)', { core }));
  return pl;
}

/** Übersicht: alle Cores aus den Indizes, gruppiert, neueste Version zuerst. */
export async function listCores() {
  const c = await loadIndexes();
  const groups = new Map<string, { id: string; packager: string; arch: string; name: string; maintainer?: string; indexUrl: string; versions: { version: string; boards: number; size: number; ready?: boolean }[] }>();
  for (const p of c.platforms) {
    const id = `${p.packager}:${p.arch}`;
    let g = groups.get(id);
    if (!g) {
      g = { id, packager: p.packager, arch: p.arch, name: p.name, maintainer: c.packages.get(p.packager)?.maintainer, indexUrl: p.indexUrl, versions: [] };
      groups.set(id, g);
    }
    // ready: Board-Definitionen schon geladen (kein Download nötig) – für Vorschläge
    g.versions.push({ version: p.version, boards: p.boards.length, size: Number(p.size) || 0, ...((await hasCoreDefs(`${id}@${p.version}`)) ? { ready: true } : {}) });
  }
  const out = [...groups.values()];
  for (const g of out) g.versions.sort((a, b) => compareVersions(b.version, a.version));
  const dep = (n: string) => (/deprecated/i.test(n) ? 1 : 0);
  return { cores: out.sort((a, b) => dep(a.name) - dep(b.name) || a.name.localeCompare(b.name)), errors: c.errors };
}

/**
 * Bekannte Probleme einer Core-Version (known-bad.json): genaue Versionen (versions) und/oder ein
 * Bereich from ≤ v < before. Der Grund steht im Klartext je Sprache (M7: „W5500 geht ab Pico-Core 6.x nicht“).
 * only: gilt nur für Geräte mit dieser Hardware (w5500 = Baustein network ethernet/W5500 oder ein
 * W5500-Board). Ohne Gerät (Board-Auswahl) wird der Grund als Hinweis gezeigt.
 */
interface KnownBad {
  core: string;
  versions?: string[];
  from?: string;
  before?: string;
  only?: 'w5500';
  hint: { en: string; de: string };
}
type DevHw = Pick<DeviceDef, 'board' | 'sketchyard'>;
/** Verwendet das Gerät einen W5500? (Ethernet-Baustein mit Chip w5500 – Standard – oder ein W5500-Board) */
export function usesW5500(def: DevHw): boolean {
  const n = def.sketchyard?.network;
  return (n?.type === 'ethernet' && (n.chip ?? 'w5500') === 'w5500') || /5500/i.test(def.board.fqbn);
}
export function knownBadFor(core: string, def?: DevHw): string | undefined {
  const hit = knownBadEntry(core, def);
  return hit ? hit.hint[curLang()] : undefined;
}
function knownBadEntry(core: string, def?: DevHw): KnownBad | undefined {
  const { packager, arch, version } = parseCore(core);
  return (knownBad as KnownBad[]).find(
    (k) =>
      k.core === `${packager}:${arch}` &&
      (!def || !k.only || (k.only === 'w5500' && usesW5500(def))) &&
      (k.versions?.includes(version) || (!!(k.from || k.before) && (!k.from || compareVersions(version, k.from) >= 0) && (!k.before || compareVersions(version, k.before) < 0))),
  );
}

/** Boards-Seite: Hinweis, wenn ein Gerät auf dem Core betroffen ist; ohne Geräte allgemein. */
function overviewKnownBad(core: string, users: DevHw[]): string | undefined {
  if (!users.length) return knownBadFor(core);
  for (const d of users) {
    const bad = knownBadFor(core, d);
    if (bad) return bad;
  }
  return undefined;
}

/** Core-Versionen eines Geräts zur Auswahl (M7): neueste zuerst, mit bekannten Problemen und „schon geladen“. */
export async function coreChoices(core: string, def?: DevHw) {
  const { packager, arch, version } = parseCore(core);
  const c = await loadIndexes();
  const list = c.platforms
    .filter((p) => p.packager === packager && p.arch === arch)
    .map((p) => p.version)
    .sort((a, b) => compareVersions(b, a));
  const out: { version: string; current?: boolean; installed?: boolean; knownBad?: string }[] = [];
  for (const v of list) {
    const id = `${packager}:${arch}@${v}`;
    const bad = knownBadFor(id, def);
    out.push({ version: v, ...(v === version ? { current: true } : {}), ...((await installedCoreDirs(id)).length ? { installed: true } : {}), ...(bad ? { knownBad: bad } : {}) });
  }
  return out;
}

/**
 * Neuere Version desselben Cores für das Gerät: version = neueste ohne bekanntes Problem für dieses
 * Gerät. Gibt es nur gesperrte neuere, kommt statt der Version blocked („6.x für W5500 gesperrt: Grund“).
 */
export async function newerCore(core: string, def?: DevHw): Promise<{ version?: string; blocked?: string }> {
  const { packager, arch } = parseCore(core);
  const c = await loadIndexes();
  return pickNewer(core, c.platforms.filter((p) => p.packager === packager && p.arch === arch).map((p) => p.version), def);
}
/** Auswahl zu newerCore aus den Versionen im Index (ohne Index testbar). */
export function pickNewer(core: string, versions: string[], def?: DevHw): { version?: string; blocked?: string } {
  const { packager, arch, version } = parseCore(core);
  const newer = versions.filter((v) => compareVersions(v, version) > 0).sort((a, b) => compareVersions(b, a));
  const free = newer.find((v) => !knownBadEntry(`${packager}:${arch}@${v}`, def));
  if (free) return { version: free };
  const hit = newer.length ? knownBadEntry(`${packager}:${arch}@${newer[0]}`, def) : undefined;
  if (!hit) return {};
  const range = hit.from && !hit.before ? `${hit.from.split('.')[0]}.x` : newer.length === 1 ? newer[0] : `${newer[newer.length - 1]}–${newer[0]}`;
  const blocked = hit.only === 'w5500' ? tr('{range} blocked for W5500', { range }) : tr('{range} blocked', { range });
  return { blocked: `${blocked} (${hit.hint[curLang()]})` };
}

// ---------- Board-Definitionen (boards.txt / platform.txt) ----------

const coreDir = (core: string) => {
  const { packager, arch, version } = parseCore(core);
  return path.join(P.cores, packager, arch, version);
};

export async function hasCoreDefs(core: string) {
  return exists(path.join(coreDir(core), 'boards.txt'));
}

/**
 * Lädt das Core-Archiv in den Download-Cache von arduino-cli (dort nutzt es arduino-cli später
 * selbst) und holt boards.txt + platform.txt heraus – dann kann man Boards und Optionen wählen.
 */
export function ensureCoreDefs(core: string, ctx?: Ctx): Promise<string> {
  return singleflight(`defs:${core}`, async () => {
    const dir = coreDir(core);
    if (await exists(path.join(dir, 'boards.txt'))) return dir;
    const pl = await findPlatform(core);
    const archive = path.join(ARDUINO.downloads, 'packages', pl.archiveFileName);
    ctx?.log(tr('Loading core {core} ({mb} MB) …', { core, mb: Math.round(Number(pl.size) / 1048576) }));
    await download(pl.url, archive, { sha256: pl.checksum, onProgress: (d, t) => ctx?.progress(d, t || Number(pl.size), `Core ${core}`) });
    ctx?.log(tr('Unpacking board definitions …'));
    const tmp = dir + '.tmp';
    await fsp.rm(tmp, { recursive: true, force: true });
    await ensureDir(tmp);
    const wanted = ['boards.txt', 'platform.txt', 'programmers.txt'];
    if (/\.zip$/i.test(archive)) {
      const zip = new AdmZip(archive);
      const entries = zip.getEntries().filter((e) => !e.isDirectory);
      const root = shallowestRoot(entries.map((e) => e.entryName));
      for (const w of wanted) {
        const e = entries.find((x) => x.entryName === root + w);
        if (e) await fsp.writeFile(path.join(tmp, w), e.getData());
      }
    } else {
      const list = await run('tar', ['-tf', archive]);
      if (list.code !== 0) throw new Error(tr('Reading the archive failed: {err}', { err: list.err }));
      const names = list.out.split(/\r?\n/).filter(Boolean);
      const root = shallowestRoot(names);
      const pick = wanted.map((w) => root + w).filter((n) => names.includes(n));
      const r = await run('tar', ['-xf', archive, '-C', tmp, ...pick]);
      if (r.code !== 0) throw new Error(tr('Unpacking the archive failed: {err}', { err: r.err }));
      for (const w of wanted) if (await exists(path.join(tmp, root, w))) await fsp.rename(path.join(tmp, root, w), path.join(tmp, w));
    }
    if (!(await exists(path.join(tmp, 'boards.txt')))) throw new Error(tr('boards.txt not found in the core archive'));
    await fsp.rm(dir, { recursive: true, force: true });
    await ensureDir(path.dirname(dir));
    await fsp.rename(tmp, dir);
    ctx?.log(tr('Board definitions ready'));
    return dir;
  });
}

function shallowestRoot(names: string[]): string {
  const hits = names.map((n) => n.replace(/\\/g, '/')).filter((n) => n === 'boards.txt' || n.endsWith('/boards.txt'));
  if (!hits.length) throw new Error(tr('boards.txt not found in the core archive'));
  hits.sort((a, b) => a.split('/').length - b.split('/').length);
  return hits[0].slice(0, -'boards.txt'.length);
}

function parseProps(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    const i = l.indexOf('=');
    if (i > 0) m.set(l.slice(0, i).trim(), l.slice(i + 1).trim());
  }
  return m;
}

export interface BoardInfo {
  id: string;
  name: string;
  menus: { id: string; label: string; options: { id: string; label: string }[] }[];
}

const boardsCache = new Map<string, { boards: BoardInfo[]; props: Map<string, string>; platform: Map<string, string> }>();

async function readDefs(core: string) {
  let d = boardsCache.get(core);
  if (d) return d;
  const dir = coreDir(core);
  if (!(await exists(path.join(dir, 'boards.txt')))) throw new UserError(tr('Board definitions for {core} not loaded yet', { core }));
  const props = parseProps(await fsp.readFile(path.join(dir, 'boards.txt'), 'utf8'));
  const platform = (await exists(path.join(dir, 'platform.txt'))) ? parseProps(await fsp.readFile(path.join(dir, 'platform.txt'), 'utf8')) : new Map<string, string>();
  const menuLabels = new Map<string, string>();
  const boards = new Map<string, BoardInfo>();
  for (const [k, v] of props) {
    const parts = k.split('.');
    if (parts[0] === 'menu' && parts.length === 2) {
      menuLabels.set(parts[1], v);
      continue;
    }
    if (parts.length === 2 && parts[1] === 'name') boards.set(parts[0], { id: parts[0], name: v, menus: [] });
  }
  for (const [k, v] of props) {
    const parts = k.split('.');
    if (parts.length !== 4 || parts[1] !== 'menu') continue;
    const b = boards.get(parts[0]);
    if (!b) continue;
    let m = b.menus.find((x) => x.id === parts[2]);
    if (!m) {
      m = { id: parts[2], label: menuLabels.get(parts[2]) ?? parts[2], options: [] };
      b.menus.push(m);
    }
    m.options.push({ id: parts[3], label: v });
  }
  for (const id of [...boards.keys()]) if (props.has(`${id}.hide`)) boards.delete(id);
  d = { boards: [...boards.values()], props, platform };
  boardsCache.set(core, d);
  return d;
}

export async function listBoards(core: string): Promise<BoardInfo[]> {
  return (await readDefs(core)).boards;
}

/** Board-Eigenschaften mit gewählten Optionen (sonst erste Option, wie die IDE). */
async function boardProps(core: string, boardId: string, options: Record<string, string> = {}) {
  const d = await readDefs(core);
  const b = d.boards.find((x) => x.id === boardId);
  if (!b) throw new UserError(tr('Board “{board}” does not exist in {core}', { board: boardId, core }));
  const props = new Map(d.platform);
  const pre = `${boardId}.`;
  for (const [k, v] of d.props) if (k.startsWith(pre) && !k.startsWith(`${pre}menu.`)) props.set(k.slice(pre.length), v);
  for (const m of b.menus) {
    const opt = options[m.id] ?? m.options[0]?.id;
    const mp = `${pre}menu.${m.id}.${opt}.`;
    for (const [k, v] of d.props) if (k.startsWith(mp)) props.set(k.slice(mp.length), v);
  }
  return props;
}

/** Platzhalter {x} eines Werts aus den Board-Eigenschaften auflösen (ohne runtime.*). */
function expandProp(props: Map<string, string>, val: string, depth = 0): string {
  if (depth > 20) return val;
  return val.replace(/\{([^{}]+)\}/g, (all, k: string) => (props.has(k) ? expandProp(props, props.get(k)!, depth + 1) : all));
}

/**
 * ESP32-Familie im DIO-Modus bauen: Die Board-Definitionen linken die Libs für QIO (build.boot=qio →
 * qio_qspi). Ein fremder Bootloader in DIO (ESPHome, Tasmota) setzt das QE-Bit im Flash nicht; dann
 * liefert esp_flash_read ESP_OK, aber nur 0xFF (NVS, Rollback-Prüfung, OTA kaputt) – Tischtest
 * 2026-12-07. Mit DIO läuft die Firmware hinter jedem Bootloader. OPI-Flash und andere Cores bleiben.
 * Ergebnis: zusätzliche --build-property-Werte für arduino-cli compile.
 */
export async function flashModeProps(def: DeviceDef): Promise<string[]> {
  if (!def.board.fqbn.startsWith('esp32:')) return [];
  let p: Map<string, string>;
  try {
    p = await boardProps(def.board.core, def.board.fqbn.split(':')[2], def.board.options);
  } catch {
    return [];
  }
  const mem = expandProp(p, p.get('build.memory_type') ?? '');
  if (!/^qio_\w+$/.test(mem)) return [];
  const out = ['build.boot=dio', `build.memory_type=dio_${mem.slice(4)}`];
  // einen DIO-Bootloader gibt es nur bis 80 MHz (S3 „QIO 120 MHz“)
  if (expandProp(p, p.get('build.boot_freq') ?? '') === '120m') out.push('build.boot_freq=80m');
  return out;
}

/**
 * DIO auch außerhalb der App (sketch.yaml für Arduino IDE / arduino-cli ohne --build-property):
 * 'menu' → FQBN mit FlashMode=dio (Board bietet das Menü an, User hat keinen FlashMode gesetzt),
 * 'note' → Board ohne DIO-Menü oder eigener FlashMode: nur ein Hinweis-Kommentar,
 * null → nichts zu tun (schon DIO, OPI, andere Cores – wie flashModeProps).
 */
export async function profileFlashMode(def: DeviceDef, props?: string[]): Promise<'menu' | 'note' | null> {
  if (!(props ?? (await flashModeProps(def))).length) return null;
  if (def.board.options?.FlashMode) return 'note';
  try {
    const b = (await readDefs(def.board.core)).boards.find((x) => x.id === def.board.fqbn.split(':')[2]);
    return b?.menus.find((m) => m.id === 'FlashMode')?.options.some((o) => o.id === 'dio') ? 'menu' : 'note';
  } catch {
    return 'note';
  }
}

/** Chip und serielles Upload-Verfahren eines Boards (für das Flashen im Browser). */
export async function uploadInfo(def: DeviceDef) {
  const p = await boardProps(def.board.core, def.board.fqbn.split(':')[2], def.board.options);
  return {
    mcu: p.get('build.mcu') ?? '',
    protocol: p.get('upload.protocol') ?? '',
    speed: Number(p.get('upload.speed')) || undefined,
    maxSize: Number(p.get('upload.maximum_size')) || undefined,
    /** Arduino Due: Native-USB-Port (SAM-BA meldet sich als neues Gerät) statt Programming Port */
    nativeUsb: p.get('upload.native_usb') === 'true',
  };
}

/**
 * ESP8266: Platz für OTA = Anfang des Dateisystems (build.spiffs_start der Flash-Option eesz). Das Update
 * legt die neue Firmware hinter die laufende – beide müssen zusammen davor passen (Updater.cpp, 3.1.2).
 * Ohne Dateisystem (eesz ohne FS) oder andere Cores: undefined (keine Prüfung).
 */
export async function esp8266OtaSpace(def: DeviceDef): Promise<number | undefined> {
  if (!def.board.fqbn.startsWith('esp8266:')) return undefined;
  try {
    const p = await boardProps(def.board.core, def.board.fqbn.split(':')[2], def.board.options);
    const v = Number(p.get('build.spiffs_start'));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Chip des Boards (für die Pin-Daten): build.chip (arduino-pico, mit Menü-Auswahl) oder build.mcu (ESP). */
export async function boardChip(def: DeviceDef): Promise<string> {
  const p = await boardProps(def.board.core, def.board.fqbn.split(':')[2], def.board.options);
  return p.get('build.chip') ?? p.get('build.mcu') ?? '';
}

/** Kennung am Ende der arduino-cli-Ordnernamen; bei langen Namen gekürzt (z. B. 13 Zeichen). */
const HASH_RE = /^[0-9a-f]{6,16}$/;

const BUILTIN_TOOLS = new Set(['ctags', 'serial-discovery', 'mdns-discovery', 'dfu-discovery', 'serial-monitor', 'arduino-preprocessor']);

/**
 * Welche Werkzeuge braucht dieses Board beim Kompilieren? Verfolgt die Platzhalter in allen
 * recipe.*-Einträgen plus das serielle Upload-Werkzeug (für „Per USB flashen“). Debug-Werkzeuge
 * fallen weg; OTA macht die App selbst.
 */
export async function requiredTools(def: DeviceDef): Promise<{ deps: ToolDep[]; all: boolean; reason?: string }> {
  const pl = await findPlatform(def.board.core);
  const all = (reason: string) => ({ deps: pl.toolsDependencies, all: true, reason });
  if (def.board.all_tools) return all('board.all_tools set');
  let props: Map<string, string>;
  try {
    props = await boardProps(def.board.core, def.board.fqbn.split(':')[2], def.board.options);
  } catch (e) {
    return all((e as Error).message);
  }
  const found = new Set<string>();
  const expand = (val: string, depth: number): string => {
    if (depth > 40) return '';
    let s = val;
    for (let guard = 0; guard < 500; guard++) {
      const m = /\{([^{}]*)\}/.exec(s);
      if (!m) break;
      const key = m[1];
      let rep = '';
      const t = /^runtime\.tools\.(.+)\.path$/.exec(key);
      if (t) {
        found.add(t[1]);
        rep = 'TOOL';
      } else if (props.has(key)) {
        rep = expand(props.get(key)!, depth + 1);
        for (const os of ['windows', 'linux', 'macosx']) if (props.has(`${key}.${os}`)) expand(props.get(`${key}.${os}`)!, depth + 1);
      }
      s = s.slice(0, m.index) + rep + s.slice(m.index + m[0].length);
    }
    return s;
  };
  for (const [k, v] of props) if (k.startsWith('recipe.')) expand(v, 0);
  // USB-Upload (lokal): Werkzeug aus upload.tool mitnehmen – klein (avrdude, esptool, picotool …)
  const upTool = props.get('upload.tool.serial') ?? props.get('upload.tool.default') ?? props.get('upload.tool');
  if (upTool) {
    const pre = `tools.${upTool}.`;
    const saved = new Map(props);
    for (const [k, v] of saved) if (k.startsWith(pre)) props.set(k.slice(pre.length), v);
    for (const key of ['upload.pattern', 'upload.pattern.windows', 'upload.pattern.linux']) if (props.has(key)) expand(props.get(key)!, 0);
    for (const [k] of props) if (!saved.has(k)) props.delete(k);
    for (const [k, v] of saved) props.set(k, v);
  }

  const deps = pl.toolsDependencies;
  const keep = new Set<ToolDep>();
  for (const name of found) {
    if (BUILTIN_TOOLS.has(name)) continue;
    const hit = deps.find((d) => d.name === name || `${d.name}-${d.version}` === name);
    if (!hit) return all(`tool “${name}” ambiguous`);
    keep.add(hit);
  }
  if (!keep.size) return all('no tools detected');
  return { deps: deps.filter((d) => keep.has(d)), all: false };
}

// ---------- Eigener Index für arduino-cli ----------

interface ToolsetState {
  [core: string]: string[]; // toolKeys, mit denen der Core installiert wurde
}
const toolsetFile = () => path.join(P.indexes, 'toolsets.json');

export const indexUrlFor = (core: string) => {
  const { packager, arch, version } = parseCore(core);
  return `${INDEX_BASE}/${encodeURIComponent(`${packager}_${arch}_${version}`)}.json`;
};

/** Werkzeuge, die alle Geräte mit diesem Core zusammen brauchen (+ ein zusätzliches Gerät). */
export async function wantedTools(core: string, extra?: DeviceDef): Promise<ToolDep[]> {
  const defs = (await listDevices()).map((d) => d.def).filter((d): d is DeviceDef => !!d && d.board.core === core);
  if (extra && !defs.some((d) => d.name === extra.name)) defs.push(extra);
  const set = new Map<string, ToolDep>();
  for (const d of defs) for (const t of (await requiredTools(d)).deps) set.set(toolKey(t), t);
  return [...set.values()];
}

export async function installedCoreDirs(core: string): Promise<string[]> {
  const { packager, arch, version } = parseCore(core);
  const pre = `${packager}_${arch}_${version}_`;
  try {
    return (await fsp.readdir(ARDUINO.internal)).filter((n) => n.startsWith(pre) && HASH_RE.test(n.slice(pre.length)));
  } catch {
    return [];
  }
}

/**
 * Vor jedem Build: Reichen die installierten Werkzeuge? Wenn nicht, Core-Ordner löschen –
 * arduino-cli installiert ihn beim Build aus dem Cache neu und holt die fehlenden Werkzeuge.
 */
export async function prepareToolset(def: DeviceDef, ctx?: Ctx) {
  const core = def.board.core;
  const wanted = await wantedTools(core, def);
  const state = await readJson<ToolsetState>(toolsetFile(), {});
  const dirs = await installedCoreDirs(core);
  const have = new Set(state[core] ?? []);
  const missing = wanted.filter((t) => !have.has(toolKey(t)));
  if (dirs.length && missing.length) {
    ctx?.log(tr('Additional tools needed ({list}) – the core is set up again from the cache', { list: missing.map((t) => t.name).join(', ') }));
    for (const d of dirs) await fsp.rm(path.join(ARDUINO.internal, d), { recursive: true, force: true });
  }
  if (!dirs.length) {
    state[core] = wanted.map(toolKey); // Neuinstallation mit genau diesen Werkzeugen
    await writeJson(toolsetFile(), state);
  } else if (missing.length) {
    state[core] = [...new Set([...have, ...wanted.map(toolKey)])]; // bisherige behalten, neue dazu
    await writeJson(toolsetFile(), state);
  }
  const req = await requiredTools(def);
  if (req.all) ctx?.log(tr('Tools: all of the core ({why})', { why: req.reason ?? '' }));
  else ctx?.log(tr('Tools: {list} (instead of {n})', { list: req.deps.map((d) => d.name).join(', '), n: (await findPlatform(core)).toolsDependencies.length }));
}

/** Sind Core und alle Werkzeuge dieses Geräts schon da? (sonst lädt der nächste Bau sie – „erster Bau“, A15) */
export async function toolsReady(def: DeviceDef): Promise<boolean> {
  try {
    if (!(await installedCoreDirs(def.board.core)).length) return false;
    const have = new Set((await readJson<ToolsetState>(toolsetFile(), {}))[def.board.core] ?? []);
    return (await requiredTools(def)).deps.every((t) => have.has(toolKey(t)));
  } catch {
    return false;
  }
}

/** Inhalt des Index, den arduino-cli für einen Core abholt. */
export async function servedIndex(file: string) {
  const m = /^(.+)_([^_]+)_([^_]+)\.json$/.exec(decodeURIComponent(file));
  if (!m) throw new UserError(tr('Unknown index'));
  // Packager kann „_“ enthalten → von hinten zerlegen; Version und Arch enthalten keinen „_“
  const core = `${m[1]}:${m[2]}@${m[3]}`;
  const pl = await findPlatform(core);
  const state = await readJson<ToolsetState>(toolsetFile(), {});
  const keys = new Set(state[core] ?? (await wantedTools(core)).map(toolKey));
  const deps = keys.size ? pl.toolsDependencies.filter((d) => keys.has(toolKey(d))) : pl.toolsDependencies;
  const c = await loadIndexes();
  const pkgs = new Map<string, { name: string; maintainer?: string; websiteURL?: string; email?: string; help?: unknown; platforms: unknown[]; tools: ToolRelease[] }>();
  const pkgOf = (name: string) => {
    let p = pkgs.get(name);
    if (!p) {
      const meta = c.packages.get(name) ?? { name };
      p = { ...meta, help: meta.help ?? { online: '' }, platforms: [], tools: [] };
      pkgs.set(name, p);
    }
    return p;
  };
  const { indexUrl, packager, arch, ...rest } = pl;
  void indexUrl;
  void packager;
  pkgOf(pl.packager).platforms.push({ ...rest, architecture: arch, toolsDependencies: deps });
  for (const d of deps) {
    const t = c.tools.get(toolKey(d));
    if (!t) continue;
    const { packager: tp, ...tr } = t;
    pkgOf(tp).tools.push(tr as ToolRelease);
  }
  return { packages: [...pkgs.values()] };
}

// ---------- Toolchain-Übersicht (was ist installiert, wer nutzt es) ----------

/** Installierte Ordner ändern sich nicht mehr → Größe einmal zählen (Ordnername enthält Version + Kennung). */
const sizeCache = new Map<string, number>();
async function internalSize(dir: string) {
  let s = sizeCache.get(dir);
  if (s === undefined) {
    s = await dirSize(path.join(ARDUINO.internal, dir));
    sizeCache.set(dir, s);
  }
  return s;
}

export async function toolchainOverview() {
  const c = await loadIndexes();
  const devices = (await listDevices()).map((d) => d.def).filter((d): d is DeviceDef => !!d);
  const state = await readJson<ToolsetState>(toolsetFile(), {});
  let dirs: string[] = [];
  try {
    dirs = (await fsp.readdir(ARDUINO.internal, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    /* noch nichts installiert */
  }
  const cores: { core: string; dir: string; size: number; devices: string[]; tools: string[]; knownBad?: string; newest?: string; fallbackFor?: string[] }[] = [];
  const devState = await getState();
  const tools: { tool: string; dir: string; size: number; usedBy: string[] }[] = [];
  const libs: { dir: string; size: number }[] = [];
  const claimed = new Set<string>();
  for (const pl of c.platforms) {
    const pre = `${pl.packager}_${pl.arch}_${pl.version}_`;
    for (const d of dirs.filter((x) => x.startsWith(pre) && HASH_RE.test(x.slice(pre.length)))) {
      const core = `${pl.packager}:${pl.arch}@${pl.version}`;
      claimed.add(d);
      const newest = c.platforms
        .filter((p) => p.packager === pl.packager && p.arch === pl.arch)
        .map((p) => p.version)
        .sort((a, b) => compareVersions(b, a))[0];
      cores.push({ core, dir: d, size: await internalSize(d), devices: devices.filter((x) => x.board.core === core).map((x) => x.name), tools: state[core] ?? [], knownBad: overviewKnownBad(core, devices.filter((x) => x.board.core === core)), newest, fallbackFor: devices.filter((x) => x.board.core !== core && devState[x.name]?.prevCore === core).map((x) => x.name) });
    }
  }
  for (const t of c.tools.values()) {
    const pre = `${t.packager}_${t.name}_${t.version}_`;
    for (const d of dirs.filter((x) => x.startsWith(pre) && HASH_RE.test(x.slice(pre.length)))) {
      claimed.add(d);
      const k = toolKey(t);
      tools.push({ tool: k, dir: d, size: await internalSize(d), usedBy: cores.filter((x) => x.tools.includes(k)).map((x) => x.core) });
    }
  }
  for (const d of dirs) if (!claimed.has(d)) libs.push({ dir: d, size: await internalSize(d) });
  const downloads = await dirSize(ARDUINO.downloads);
  return { cores, tools, other: libs, downloads };
}

/** Core-Version entfernen, die kein Gerät mehr nutzt; Werkzeuge, die dann niemand mehr braucht, auch. */
export async function removeCore(core: string) {
  const devices = (await listDevices()).map((d) => d.def).filter((d): d is DeviceDef => !!d);
  const users = devices.filter((d) => d.board.core === core).map((d) => d.name);
  if (users.length) throw new UserError(tr('{core} is still used by: {list}', { core, list: users.join(', ') }));
  for (const d of await installedCoreDirs(core)) await fsp.rm(path.join(ARDUINO.internal, d), { recursive: true, force: true });
  const state = await readJson<ToolsetState>(toolsetFile(), {});
  delete state[core];
  await writeJson(toolsetFile(), state);
  await fsp.rm(coreDir(core), { recursive: true, force: true });
  boardsCache.delete(core);
  try {
    const pl = await findPlatform(core);
    await fsp.rm(path.join(ARDUINO.downloads, 'packages', pl.archiveFileName), { force: true });
  } catch {
    /* nicht mehr im Index */
  }
  await removeOrphanTools();
}

/** Werkzeuge entfernen, die kein installierter Core mehr braucht (inkl. Download-Archiv). */
export async function removeOrphanTools(): Promise<number> {
  const state = await readJson<ToolsetState>(toolsetFile(), {});
  const stillUsed = new Set(Object.values(state).flat());
  const ov = await toolchainOverview();
  const c = await loadIndexes();
  let freed = 0;
  for (const t of ov.tools) {
    if (stillUsed.has(t.tool)) continue;
    freed += t.size;
    await fsp.rm(path.join(ARDUINO.internal, t.dir), { recursive: true, force: true });
    const rel = c.tools.get(t.tool);
    for (const s of rel?.systems ?? []) await fsp.rm(path.join(ARDUINO.downloads, 'packages', s.archiveFileName), { force: true });
  }
  return freed;
}
