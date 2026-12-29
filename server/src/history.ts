// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import git from 'isomorphic-git';
import { clearBlocksDelivered, listFirmware, firmwareDir, type FirmwareMeta } from './build.js';
import { hit, projectNeedles } from './secretscan.js';
import { getState, installedOf, listDevices, projectDir, updateState } from './store.js';
import { exists, gitLike, refNameOk, UserError, winSafe, writeFileAtomic, writeJson } from './util.js';
import { tr } from './i18n.js';

/*
 * M7.4 Verlauf: pro Projekt ein lokales Git-Repo (isomorphic-git, kein System-Git).
 * Feste Regeln (nicht abschaltbar):
 * - Nur lokal: kein Remote, kein Push, kein Fetch.
 * - Feste Ignore-Liste (Build-Ordner, Secrets-Dateien, erzeugte Dateien) – eine .gitignore im
 *   Projekt ändert daran nichts.
 * - Vor jedem Eintrag werden alle Dateien (und die Notiz) nach Secret-Werten durchsucht wie beim
 *   Projekt-Paket. Ein Treffer → kein Eintrag, es wird auch kein einziges Objekt geschrieben.
 * - Ein .git, das nicht von Sketchyard angelegt wurde (Kennung sketchyard.managed), wird nur
 *   gelesen: kein Eintrag, kein Zurückholen.
 * Einträge: „Stand merken“ von Hand, beim Flashen automatisch der Stand, aus dem die Firmware gebaut
 * wurde (beim Bauen werden nur die Objekte geschrieben, der Eintrag folgt erst nach dem Flashen).
 */

export type HistoryMode = 'own' | 'foreign' | 'none';

const AUTHOR = { name: 'Sketchyard', email: 'sketchyard@localhost' };
const MAX_FILE = 10 * 1024 * 1024;
const MAX_LOG = 200;

/** Ordner, die nie in den Verlauf kommen (Vergleich klein). */
const IGNORE_DIRS = new Set(['.git', 'build', 'builds', 'node_modules', '.vscode', '.idea', '.pio', '.sketchyard-beispiel', '__pycache__']);
/** Dateien, die nie in den Verlauf kommen: Secrets/Zugangsdaten, Schlüssel, erzeugte Dateien, Reste. */
const IGNORE_FILE = [
  /(^|[_.-])(secrets?|credentials?)([_.-]|$)/i, // secrets.h, arduino_secrets.h, wifi_credentials.h …
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^(sketchyard_config\.h|sketchyard_io\.h|sketch\.yaml|sketch\.json)$/i, // erzeugt beim Bauen (enthält Werte)
  /\.(tmp|part|bak|swp)$|\.tmp-\d+|~$/i,
  /^(desktop\.ini|thumbs\.db|\.ds_store)$/i,
];

/** true = Pfad (relativ, mit /) kommt nie in den Verlauf. */
export function historyIgnored(rel: string): boolean {
  const parts = rel.split('/');
  const name = parts[parts.length - 1];
  return parts.some((p) => IGNORE_DIRS.has(p.toLowerCase().replace(/[. ]+$/, '')) || /^git~\d+$/i.test(p)) || IGNORE_FILE.some((r) => r.test(name));
}

// ---------- Hilfen ----------

/** Aufgaben je Projekt nacheinander (Bauen, Flashen und Knöpfe können gleichzeitig kommen). */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(project: string, fn: () => Promise<T>): Promise<T> {
  const key = project.toLowerCase();
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(key, run.catch(() => undefined));
  return run;
}

export async function historyMode(project: string): Promise<HistoryMode> {
  const dir = projectDir(project);
  const st = await fsp.lstat(path.join(dir, '.git')).catch(() => null);
  if (!st) return 'none';
  if (!st.isDirectory()) return 'foreign'; // .git als Datei (Worktree, Submodul): fremd
  const v = await git.getConfig({ fs, dir, path: 'sketchyard.managed' }).catch(() => undefined);
  return v === true || v === 'true' ? 'own' : 'foreign';
}

async function ensureOwn(project: string): Promise<string> {
  const dir = projectDir(project);
  if (!(await exists(dir))) throw new UserError(tr('Project “{name}” does not exist', { name: project }));
  const mode = await historyMode(project);
  if (mode === 'foreign') throw new UserError(tr('This project has its own Git repository – Sketchyard only reads its history'));
  if (mode === 'none') {
    await git.init({ fs, dir, defaultBranch: 'main' });
    await git.setConfig({ fs, dir, path: 'sketchyard.managed', value: 'true' });
  } else await healHead(dir);
  return dir;
}

const isCommit = (dir: string, oid: string) => git.readCommit({ fs, dir, oid }).then(() => true, () => false);

/** Beginnt das lose Objekt mit „commit “? Nur der Anfang wird gelesen und entpackt. */
async function looseIsCommit(file: string): Promise<boolean> {
  const h = await fsp.open(file, 'r').catch(() => null);
  if (!h) return false;
  try {
    const { buffer, bytesRead } = await h.read(Buffer.alloc(128), 0, 128, 0);
    return zlib.inflateSync(buffer.subarray(0, bytesRead), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('latin1', 0, 7) === 'commit ';
  } catch {
    return false;
  } finally {
    await h.close();
  }
}

/** Kennungen im Pack (Index v2), die Einträge sein können: Art laut Kopf des Objekts. Ein Unterschied hat die Art
 *  seines Grundobjekts (im selben Pack weiter vorn); steht das nur als Kennung da, entscheidet readCommit. */
async function packCommits(idx: string): Promise<string[]> {
  const b = await fsp.readFile(idx).catch(() => null);
  if (!b || b.length < 1032 || b.readUInt32BE(0) !== 0xff744f63 || b.readUInt32BE(4) !== 2) return [];
  const n = b.readUInt32BE(8 + 255 * 4);
  if (b.length < 1032 + n * 28) return [];
  const h = await fsp.open(idx.replace(/idx$/, 'pack'), 'r').catch(() => null);
  if (!h) return [];
  const out: string[] = [];
  try {
    const types = new Map<number, number>(); // Stelle im Pack → Art (1 = Eintrag, 0 = nicht lesbar)
    const head = Buffer.alloc(32);
    const typeAt = async (start: number): Promise<number> => {
      const chain: number[] = [];
      let type = 6;
      for (let off = start; type === 6; ) {
        const known = types.get(off);
        if (known !== undefined) {
          type = known;
          break;
        }
        chain.push(off);
        if ((await h.read(head, 0, 32, off)).bytesRead < 21) type = 0;
        else type = (head[0] >> 4) & 7;
        if (type !== 6) break;
        let p = 0;
        while (head[p] & 0x80 && p < 12) p++; // Größe
        let back = head[++p] & 0x7f;
        while (head[p] & 0x80 && p < 24) back = (back + 1) * 128 + (head[++p] & 0x7f);
        if (back <= 0 || back >= off) type = 0;
        else off -= back;
      }
      for (const o of chain) types.set(o, type);
      return type;
    };
    for (let i = 0; i < n; i++) {
      let off = b.readUInt32BE(1032 + n * 24 + i * 4);
      if (off & 0x80000000) {
        const p = 1032 + n * 28 + (off & 0x7fffffff) * 8;
        if (p + 8 > b.length) continue;
        off = Number(b.readBigUInt64BE(p));
      }
      const type = await typeAt(off);
      if (type === 1 || type === 7) out.push(b.toString('hex', 1032 + i * 20, 1052 + i * 20));
    }
  } finally {
    await h.close();
  }
  return out;
}

/** Kennungen aller Objekte, die Einträge sein können (lose + Packs). Ohne Obergrenze: läuft nur bei einer Reparatur. */
async function commitIds(dir: string): Promise<string[]> {
  const ids = new Set<string>();
  const od = path.join(dir, '.git', 'objects');
  for (const d of await fsp.readdir(od).catch(() => [] as string[])) {
    if (!/^[0-9a-f]{2}$/.test(d)) continue;
    const files = (await fsp.readdir(path.join(od, d)).catch(() => [] as string[])).filter((f) => /^[0-9a-f]{38}$/.test(f));
    for (let i = 0; i < files.length; i += 32)
      await Promise.all(files.slice(i, i + 32).map(async (f) => void ((await looseIsCommit(path.join(od, d, f))) && ids.add(d + f))));
  }
  for (const f of await fsp.readdir(path.join(od, 'pack')).catch(() => [] as string[])) {
    if (/^pack-[0-9a-f]{40}\.idx$/.test(f)) for (const o of await packCommits(path.join(od, 'pack', f))) ids.add(o);
  }
  return [...ids];
}

/**
 * Letzter gültiger Stand, wenn die Branch-Datei leer/Müll ist oder auf einen fehlenden Eintrag zeigt:
 * 1. Reflog (neueste gültige Zeile). Das schreibt nur ein Git von außen, Sketchyard nicht: Einträge, die danach
 *    darauf aufbauen und im Reflog nicht vorkommen, sind neuer und gewinnen (verlassene stehen dort in der alten Spalte).
 *    Nur Einträge von Sketchyard selbst: fremde neben dem Branch (stash, fetch) gehören nicht zu ihm.
 * 2. neuester Eintrag, der keinen Nachfolger hat. Ohne Reflog ist nicht erkennbar, was zum Branch gehört: Einträge
 *    von Sketchyard gehen vor (git fetch legt fremde daneben), fremde nur, wenn es keine eigenen gibt.
 */
async function lastGoodCommit(dir: string, branch: string): Promise<string | undefined> {
  let base: string | undefined;
  const logged = new Set<string>();
  // Repariert wird der Branch von HEAD: beide Reflogs betreffen ihn, die spätere Zeile zählt (bei Gleichstand HEAD)
  const rows: { oids: string[]; t: number }[] = [];
  for (const log of [path.join(dir, '.git', 'logs', 'refs', 'heads', ...branch.split('/')), path.join(dir, '.git', 'logs', 'HEAD')])
    for (const l of (await fsp.readFile(log, 'utf8').catch(() => '')).split('\n')) {
      const m = /^([0-9a-f]{40}) ([0-9a-f]{40}) [^\t]*?(\d+) [+-]\d{4}(?:\t|$)/.exec(l);
      if (m) rows.push({ oids: [m[2], m[1]].filter((o) => !/^0{40}$/.test(o)), t: Number(m[3]) });
    }
  rows.sort((x, y) => x.t - y.t); // stabil
  // Neue Spalte zuerst; ist sie nicht lesbar, war die alte der letzte gültige Stand. Die alte Spalte zeigt auch
  // Einträge der App, die bei reset/checkout verlassen wurden.
  for (const r of rows.reverse())
    for (const oid of r.oids) {
      logged.add(oid);
      if (!base && (await isCommit(dir, oid))) base = oid;
    }
  const cache = {}; // Pack-Index nur einmal lesen
  const commits = new Map<string, { parents: string[]; t: number; own: boolean }>();
  for (const oid of await commitIds(dir)) {
    const c = await git.readCommit({ fs, dir, oid, cache }).catch(() => null);
    if (c) commits.set(oid, { parents: c.commit.parent, t: c.commit.committer.timestamp, own: c.commit.author.email === AUTHOR.email });
  }
  let best: { oid: string; t: number } | undefined;
  // Verlassen: im Reflog genannte Einträge samt ihren Vorgängern bis base
  const left = new Set<string>();
  for (const l of logged) for (let o: string | undefined = l; o && o !== base && !left.has(o); o = commits.get(o)?.parents[0]) left.add(o);
  /** baut nur mit eigenen Einträgen auf base auf, ohne einen verlassenen */
  const after = (oid: string) => {
    let o: string | undefined = oid;
    while (o && o !== base && !left.has(o) && commits.get(o)?.own) o = commits.get(o)?.parents[0];
    return o === base;
  };
  const anyOwn = [...commits.values()].some((c) => c.own);
  const fit = [...commits].filter(([oid, c]) => (base ? after(oid) : c.own || !anyOwn));
  const parents = new Set(fit.flatMap(([, c]) => c.parents));
  for (const [oid, c] of fit) if (!parents.has(oid) && (!best || c.t > best.t)) best = { oid, t: c.t };
  return best?.oid ?? base;
}

/**
 * Eigener Verlauf beschädigt (z. B. kaputte Sicherung, Stromausfall beim Schreiben):
 * - HEAD fehlt/ungültig → neu auf einen vorhandenen Branch (main bevorzugt) bzw. ein leeres main.
 * - Branch-Datei leer/Müll oder zeigt auf einen fehlenden Eintrag → auf den letzten gültigen Eintrag
 *   setzen (Reflog, sonst neuester Eintrag ohne Nachfolger), nie still eine neue Kette beginnen.
 *   Gibt es gar keinen lesbaren Eintrag, wird die Branch-Datei entfernt (neuer Verlauf, mit Hinweis).
 * Rückgabe: Hinweis für die Anzeige, undefined = alles in Ordnung.
 */
export async function healHead(dir: string): Promise<string | undefined> {
  const g = path.join(dir, '.git');
  const f = path.join(g, 'HEAD');
  const cur = (await fsp.readFile(f, 'utf8').catch(() => '')).trim();
  const branches = await git.listBranches({ fs, dir }).catch(() => [] as string[]);
  // losgelöster HEAD auf einen vorhandenen Eintrag: in Ordnung
  if (/^[0-9a-f]{40}$/.test(cur) && (await isCommit(dir, cur))) return undefined;
  let headFixed = false;
  let branch = /^ref: (refs\/heads\/[\w./-]+)$/.exec(cur)?.[1];
  if (!branch || !refNameOk(branch, 'refs/heads/') || !(branches.includes(branch.slice(11)) || (!branches.length && branch === 'refs/heads/main'))) {
    branch = `refs/heads/${branches.includes('main') || !branches.length ? 'main' : branches[0]}`;
    await fsp.mkdir(path.join(g, 'objects'), { recursive: true });
    await fsp.mkdir(path.join(g, 'refs', 'heads'), { recursive: true });
    await writeFileAtomic(f, `ref: ${branch}\n`);
    headFixed = true;
  }
  const repaired = tr('The history of this project was damaged and has been repaired.');
  // Branch-Datei prüfen: gültig = zeigt auf einen lesbaren Eintrag
  const loose = path.join(g, ...branch.split('/'));
  const hasLoose = await exists(loose);
  // Vorhandene Datei ohne gültigen Inhalt ist beschädigt: resolveRef nähme bei einer leeren still den (alten) Stand
  // aus packed-refs, den ein „git gc“ von außen dort abgelegt hat.
  const text = await fsp.readFile(loose, 'utf8').catch(() => null);
  const bad = text !== null && !/^([0-9a-f]{40}|ref: \S+)\s*$/.test(text);
  const oid = bad ? undefined : await git.resolveRef({ fs, dir, ref: branch }).catch(() => undefined);
  if (oid && (await isCommit(dir, oid))) return headFixed ? repaired : undefined;
  // fehlt der Branch ganz und gibt es keinen Eintrag, ist es ein neuer, leerer Verlauf
  const good = await lastGoodCommit(dir, branch.slice(11));
  if (!oid && !hasLoose && !good) return headFixed ? repaired : undefined;
  if (good) {
    await fsp.mkdir(path.dirname(loose), { recursive: true });
    await writeFileAtomic(loose, `${good}\n`); // lose Ref geht vor packed-refs
    return repaired;
  }
  // kein lesbarer Eintrag: kaputten Verweis entfernen (lose Datei und Zeile in packed-refs)
  await fsp.rm(loose, { force: true });
  const pr = path.join(g, 'packed-refs');
  const packed = await fsp.readFile(pr, 'utf8').catch(() => null);
  if (packed !== null) {
    const lines = packed.split('\n');
    const keep = lines.filter((l, i) => !l.endsWith(` ${branch}`) && !(l.startsWith('^') && lines[i - 1]?.endsWith(` ${branch}`)));
    if (keep.length !== lines.length) await writeFileAtomic(pr, keep.join('\n'));
  }
  return tr('The history of this project was damaged and no readable entry was found. The next entry starts a new history.');
}

/** Einträge ab HEAD (nur erster Vorgänger, wie der eigene Verlauf entsteht); fehlt ein älterer, stoppt die Liste dort. */
async function ownLog(dir: string) {
  const out: { oid: string; commit: Awaited<ReturnType<typeof git.readCommit>>['commit'] }[] = [];
  let oid = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(() => undefined);
  let broken = false;
  while (oid && out.length < MAX_LOG) {
    const c = await git.readCommit({ fs, dir, oid }).catch(() => null);
    if (!c) {
      broken = true;
      break;
    }
    out.push({ oid, commit: c.commit });
    oid = c.commit.parent[0];
  }
  return { log: out, broken };
}

/** Dateien des Arbeitsstands ohne die festen Ausnahmen; zu große werden übersprungen. */
async function workFiles(root: string) {
  const files = new Map<string, Buffer>();
  const skipped: string[] = [];
  const walk = async (abs: string, rel: string) => {
    for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (historyIgnored(r)) continue;
      const f = path.join(abs, e.name);
      if (e.isDirectory()) await walk(f, r);
      else if (e.isFile()) {
        if ((await fsp.stat(f)).size > MAX_FILE) skipped.push(r);
        else files.set(r, await fsp.readFile(f));
      }
    }
  };
  await walk(root, '');
  return { files, skipped };
}

type Entry = { mode: string; path: string; oid: string; type: 'blob' | 'tree' };
type Node = Map<string, Node | string>;

/** Git-Tree-Kennung ohne Schreiben (gleiche Bytes wie git/isomorphic-git). */
function hashTree(entries: Entry[]): string {
  const key = (e: Entry) => Buffer.from(e.type === 'tree' ? `${e.path}/` : e.path);
  const sorted = [...entries].sort((a, b) => Buffer.compare(key(a), key(b)));
  const body = Buffer.concat(sorted.flatMap((e) => [Buffer.from(`${e.mode.replace(/^0/, '')} ${e.path}\0`), Buffer.from(e.oid, 'hex')]));
  return crypto.createHash('sha1').update(`tree ${body.length}\0`).update(body).digest('hex');
}

/** Tree aus Dateien; write=false rechnet nur (für „geändert?“), write=true legt die Objekte ab. */
export async function buildTree(dir: string, files: Map<string, Buffer>, write: boolean): Promise<string> {
  const root: Node = new Map();
  for (const [rel, data] of files) {
    const parts = rel.split('/');
    let n = root;
    for (const p of parts.slice(0, -1)) {
      let c = n.get(p);
      if (typeof c !== 'object') n.set(p, (c = new Map()));
      n = c;
    }
    n.set(parts[parts.length - 1], write ? await git.writeBlob({ fs, dir, blob: data }) : (await git.hashBlob({ object: data })).oid);
  }
  const emit = async (n: Node): Promise<string> => {
    const entries: Entry[] = [];
    for (const [name, v] of n) entries.push(typeof v === 'string' ? { mode: '100644', path: name, oid: v, type: 'blob' } : { mode: '040000', path: name, oid: await emit(v), type: 'tree' });
    return write ? git.writeTree({ fs, dir, tree: entries }) : hashTree(entries);
  };
  return emit(root);
}

/** Secret-Prüfung vor jedem Schreiben: Treffer → Fehler mit Datei + Secret-Name (nie dem Wert). */
async function checkSecrets(project: string, files: Map<string, Buffer>, message?: string) {
  const needles = await projectNeedles(project);
  if (!needles.length) return;
  for (const [f, data] of files) {
    const h = hit(data, needles);
    if (h) throw new UserError(tr('“{file}” contains the value of the secret “{name}” – nothing was saved in the history. Replace it with !secret or remove it.', { file: f, name: h.name }));
  }
  if (message) {
    const h = hit(Buffer.from(message), needles);
    if (h) throw new UserError(tr('The note contains the value of the secret “{name}” – nothing was saved in the history.', { name: h.name }));
  }
}

async function headOf(dir: string) {
  const oid = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(() => undefined);
  if (!oid) return undefined;
  const c = await git.readCommit({ fs, dir, oid }).catch(() => {
    throw new UserError(tr('The history of this project is damaged (the latest entry is missing). Remove the .git folder in the project folder to start a new history.'));
  });
  return { oid, tree: c.commit.tree };
}

async function commitTree(dir: string, tree: string, message: string) {
  const head = await headOf(dir);
  return git.commit({ fs, dir, message, tree, parent: head ? [head.oid] : [], author: { ...AUTHOR, timestamp: Math.floor(Date.now() / 1000) } });
}

async function flattenRaw(dir: string, oid: string, prefix = '', out = new Map<string, string>()) {
  const { tree } = await git.readTree({ fs, dir, oid });
  for (const e of tree) {
    const p = `${prefix}${e.path}`;
    if (e.type === 'tree') await flattenRaw(dir, e.oid, `${p}/`, out);
    else if (e.type === 'blob') out.set(p, e.oid);
  }
  return out;
}
/** Dateien eines Trees; unlesbare/ungültige Einträge (z. B. präpariertes .git) → Hinweis statt 500. */
async function flatten(dir: string, oid: string) {
  try {
    return await flattenRaw(dir, oid);
  } catch (e) {
    throw new UserError(tr('The history entry cannot be read ({err})', { err: (e as Error).message.split('\n')[0].slice(0, 120) }));
  }
}

/**
 * Vor dem Zurückholen: jeder Zielpfad muss hier gültig sein (Windows-Namen, kein ':' / ADS,
 * kein Punkt/Leerzeichen am Ende, nichts wie .git) und darf nicht nur durch Groß/Klein doppelt sein.
 * Ein Fehler → nichts wird verändert.
 */
function checkTargets(paths: Iterable<string>) {
  const seen = new Map<string, string>();
  for (const p of paths) {
    const segs = p.split('/');
    const bad = segs.find((s) => !winSafe(s) || gitLike(s));
    if (bad !== undefined) throw new UserError(tr('The entry contains the invalid file name “{p}” – nothing was changed', { p }));
    const k = p.toLowerCase();
    if (seen.has(k)) throw new UserError(tr('The entry contains “{a}” and “{b}”, which differ only in upper/lower case – nothing was changed', { a: seen.get(k)!, b: p }));
    seen.set(k, p);
  }
  // Datei und Ordner gleichen Namens („a“ und „a/b“) gehen nicht
  for (const [k, p] of seen) {
    const segs = k.split('/');
    for (let i = 1; i < segs.length; i++) {
      const pre = seen.get(segs.slice(0, i).join('/'));
      if (pre) throw new UserError(tr('The entry contains the file “{a}” and also “{b}” – nothing was changed', { a: pre, b: p }));
    }
  }
}

const cleanMessage = (m: string) => m.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 500);

// ---------- Ansicht ----------

export interface HistoryEntry {
  oid: string;
  message: string;
  at: number;
  /** Geräte, auf denen dieser Stand läuft (nur eigener Verlauf) */
  devices: string[];
}

export async function historyInfo(project: string) {
  const dir = projectDir(project);
  if (!(await exists(dir))) throw new UserError(tr('Project “{name}” does not exist', { name: project }));
  const mode = await historyMode(project);
  if (mode === 'none') return { mode, entries: [] as HistoryEntry[], dirty: true, skipped: [] as string[] };
  // eigener Verlauf beschädigt (HEAD, Branch-Datei) → selbst reparieren, Hinweis zeigen
  const notice = mode === 'own' ? await serial(project, () => healHead(dir)) : undefined;
  let log: { oid: string; commit: Awaited<ReturnType<typeof git.readCommit>>['commit'] }[] = [];
  let error: string | undefined;
  if (mode === 'own') {
    const r = await serial(project, () => ownLog(dir));
    log = r.log;
    if (r.broken) error = r.log.length ? tr('Older entries of this history cannot be read – only the {n} newest are shown.', { n: r.log.length }) : tr('The latest entry of this history cannot be read.');
  } else {
    try {
      log = await git.log({ fs, dir, depth: MAX_LOG });
    } catch (e) {
      return { mode, entries: [], dirty: undefined, skipped: [], error: tr('The Git repository of this project cannot be read ({err})', { err: (e as Error).message.split('\n')[0].slice(0, 120) }) };
    }
  }
  // Geräte-Marken: installierte Firmware → Tree, aus dem sie gebaut wurde → neuester Eintrag mit diesem Tree
  const marks = new Map<string, string[]>();
  if (mode === 'own') {
    const st = await getState();
    const p = project.toLowerCase();
    for (const e of await listDevices()) {
      if (!e.def || String(e.def.project).toLowerCase() !== p) continue;
      const id = installedOf(st[e.def.name])?.id;
      const tree = id ? (await listFirmware(e.def.name)).find((f) => f.id === id)?.tree : undefined;
      const c = tree ? log.find((l) => l.commit.tree === tree) : undefined;
      if (c) marks.set(c.oid, [...(marks.get(c.oid) ?? []), e.def.name]);
    }
  }
  const entries: HistoryEntry[] = log.map((l) => ({ oid: l.oid, message: l.commit.message.trim(), at: l.commit.committer.timestamp * 1000, devices: marks.get(l.oid) ?? [] }));
  let dirty: boolean | undefined;
  let skipped: string[] = [];
  if (mode === 'own') {
    const w = await workFiles(dir);
    skipped = w.skipped;
    dirty = (await buildTree(dir, w.files, false)) !== log[0]?.commit.tree;
  }
  return { mode, entries, dirty, skipped, ...(notice ? { notice } : {}), ...(error ? { error } : {}) };
}

async function commitOid(dir: string, oid: string) {
  if (!/^[0-9a-f]{40}$/.test(oid)) throw new UserError(tr('Unknown history entry'));
  try {
    return (await git.readCommit({ fs, dir, oid })).commit;
  } catch {
    throw new UserError(tr('Unknown history entry'));
  }
}

/** Geänderte Dateien eines Eintrags gegenüber seinem Vorgänger. */
export async function historyChanges(project: string, oid: string) {
  const dir = projectDir(project);
  const c = await commitOid(dir, oid);
  const now = await flatten(dir, c.tree);
  const before = c.parent[0] ? await flatten(dir, (await git.readCommit({ fs, dir, oid: c.parent[0] })).commit.tree) : new Map<string, string>();
  const files: { path: string; status: 'added' | 'modified' | 'deleted' }[] = [];
  for (const [p, o] of now) if (!before.has(p)) files.push({ path: p, status: 'added' });
  else if (before.get(p) !== o) files.push({ path: p, status: 'modified' });
  for (const p of before.keys()) if (!now.has(p)) files.push({ path: p, status: 'deleted' });
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)) };
}

const asText = (b?: Uint8Array) => {
  if (!b) return { text: '' };
  const buf = Buffer.from(b);
  if (buf.length > 1024 * 1024 || buf.includes(0)) return { text: '', binary: true, size: buf.length };
  return { text: buf.toString('utf8') };
};

/** Inhalt einer Datei vor und nach einem Eintrag (für die Unterschied-Ansicht). */
export async function historyFile(project: string, oid: string, file: string) {
  const dir = projectDir(project);
  const c = await commitOid(dir, oid);
  const read = async (o: string | undefined) => (o ? (await git.readBlob({ fs, dir, oid: o, filepath: file }).catch(() => undefined))?.blob : undefined);
  const before = asText(await read(c.parent[0]));
  const after = asText(await read(oid));
  return { path: file, before: before.text, after: after.text, binary: !!(before.binary || after.binary) };
}

// ---------- Schreiben (nur eigener Verlauf) ----------

/** „Stand merken“: aktuellen Stand als Eintrag ablegen (unverändert → kein neuer Eintrag). */
export function saveState(project: string, note?: string) {
  return serial(project, async () => {
    const dir = await ensureOwn(project);
    const message = cleanMessage(note ?? '') || 'State saved';
    const { files, skipped } = await workFiles(dir);
    await checkSecrets(project, files, note);
    const head = await headOf(dir);
    const tree = await buildTree(dir, files, true);
    if (head && head.tree === tree) return { oid: head.oid, created: false, skipped };
    return { oid: await commitTree(dir, tree, message), created: true, skipped };
  });
}

/**
 * Beim Bauen: Stand der Quellen als Git-Objekte ablegen (noch kein Eintrag) und die Tree-Kennung
 * zurückgeben – sie kommt in die Firmware-Daten. Fremdes .git oder Secret-Treffer → undefined + Hinweis.
 */
export function snapshotForBuild(project: string): Promise<{ tree?: string; note?: string }> {
  return serial(project, async () => {
    if ((await historyMode(project)) === 'foreign') return { note: tr('History: the project has its own Git repository – no entry.') };
    const dir = await ensureOwn(project);
    const { files } = await workFiles(dir);
    try {
      await checkSecrets(project, files);
    } catch (e) {
      return { note: `${tr('History:')} ${(e as Error).message}` };
    }
    return { tree: await buildTree(dir, files, true) };
  });
}

/** Nach erfolgreichem Flash: Stand der Firmware als Eintrag „Geflasht auf …“, falls er noch fehlt. */
export function recordFlash(device: string, fw: FirmwareMeta): Promise<string | undefined> {
  const tree = fw.tree;
  if (!tree) return Promise.resolve(undefined);
  return serial(fw.project, async () => {
    if ((await historyMode(fw.project)) !== 'own') return undefined;
    const dir = projectDir(fw.project);
    await healHead(dir);
    // Objekte müssen noch da sein (Projekt-Ordner ersetzt?)
    if (!(await git.readTree({ fs, dir, oid: tree }).then(() => true, () => false))) return undefined;
    const log = await git.log({ fs, dir, depth: 50 }).catch(() => []);
    let oid = log.find((l) => l.commit.tree === tree)?.oid;
    if (!oid) oid = await commitTree(dir, tree, `Flashed to ${device}${fw.version ? ` (${fw.version})` : ''}`);
    if (fw.commit !== oid) await writeJson(path.join(firmwareDir(device), fw.id, 'meta.json'), { ...fw, commit: oid });
    return oid;
  });
}

/** Für die Flash-Wege (OTA, USB, Browser): nie ein Fehler für den Flash, nur eine Logzeile. */
export async function historyAfterFlash(device: string, fw: { id: string }, log: (s: string) => void) {
  try {
    const meta = (await listFirmware(device)).find((f) => f.id === fw.id);
    const oid = meta ? await recordFlash(device, meta) : undefined;
    if (oid) log(tr('History: state {id} is now on {device}.', { id: oid.slice(0, 7), device }));
  } catch (e) {
    log(`${tr('History:')} ${(e as Error).message.split('\n')[0]}`);
  }
  await clearBlocksDelivered(device, fw.id, log);
  // 0.23: nach dem Flash einmal verwaiste HA-Einträge entfernen, sobald das Gerät seine Liste meldet (mqtt.ts)
  try {
    await updateState(device, (s) => (s.haCleanPending = Date.now()));
  } catch {
    /* nur ein Merker */
  }
}

/** Zurück auf einen Stand: vorher den aktuellen merken, dann Dateien wie im Eintrag (ausgenommene bleiben). */
export function restoreState(project: string, oid: string) {
  return serial(project, async () => {
    if ((await historyMode(project)) !== 'own') throw new UserError(tr('This project has its own Git repository – Sketchyard only reads its history'));
    const dir = projectDir(project);
    await healHead(dir);
    const target = await commitOid(dir, oid);
    // 0) alle Zielnamen prüfen, bevor irgendetwas geändert wird
    const want = await flatten(dir, target.tree);
    checkTargets(want.keys());
    // 1) aktuellen Stand sichern (Secret-Treffer → Abbruch, nichts wird geändert)
    const { files } = await workFiles(dir);
    await checkSecrets(project, files);
    const head = await headOf(dir);
    const cur = await buildTree(dir, files, true);
    if (!head || head.tree !== cur) await commitTree(dir, cur, 'Before going back');
    if (cur === target.tree) return { changed: 0 };
    // 2) Dateien angleichen
    let changed = 0;
    for (const rel of files.keys()) {
      if (want.has(rel) || historyIgnored(rel)) continue;
      await fsp.rm(path.join(dir, ...rel.split('/')), { force: true });
      changed++;
    }
    for (const [rel, blobOid] of want) {
      if (historyIgnored(rel)) continue; // nie Secrets-Dateien o. Ä. überschreiben
      const data = Buffer.from((await git.readBlob({ fs, dir, oid: blobOid })).blob);
      const cur = files.get(rel);
      if (cur && cur.equals(data)) continue;
      const abs = path.join(dir, ...rel.split('/'));
      const st = await fsp.lstat(abs).catch(() => null);
      if (st?.isDirectory()) await fsp.rm(abs, { recursive: true, force: true });
      await writeFileAtomic(abs, data);
      changed++;
    }
    await pruneEmpty(dir, '');
    const d = new Date(target.committer.timestamp * 1000);
    const two = (n: number) => String(n).padStart(2, '0');
    const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
    await commitTree(dir, target.tree, `Back to the state of ${date}`);
    return { changed };
  });
}

/** Leere Ordner entfernen, die festen Ausnahmen (.git, build …) bleiben unberührt. */
async function pruneEmpty(abs: string, rel: string): Promise<boolean> {
  let empty = true;
  for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory() && !historyIgnored(r)) {
      if (await pruneEmpty(path.join(abs, e.name), r)) await fsp.rmdir(path.join(abs, e.name)).catch(() => undefined);
      else empty = false;
    } else empty = false;
  }
  return empty && rel !== '';
}
