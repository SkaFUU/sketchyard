// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import YAML from 'yaml';
import { APP_VERSION, P } from './config.js';
import { getSettings, getState, installedOf, loadSecrets, saveSettings, setSecret, updateState, yamlTags, type DeviceState, type Settings } from './store.js';
import { ensureDir, exists, gitLike, NAME_RE, UserError, writeFileAtomic } from './util.js';
import { tr } from './i18n.js';

/*
 * Sicherung als eine ZIP-Datei: Projekte, Gerätedefinitionen, secrets.yaml (wählbar), eigene
 * Bibliotheks-Kopien, Einstellungen, Gerätezustand und – wählbar – Firmware-Stände.
 * Nicht dabei: Cores, Werkzeuge, Build-Ordner (werden bei Bedarf neu geladen).
 * Hauptfall: Umzug PC → Home Assistant.
 */

export type FirmwareChoice = 'none' | 'flashed' | 'all';
export interface BackupOptions {
  secrets: boolean;
  firmware: FirmwareChoice;
}

const FORMAT = 'sketchyard-backup';
const SKIP_DIR_NAMES = new Set(['build', 'node_modules', '.vscode', '.pio']);
/** Groß/Klein und Punkt/Leerzeichen am Ende egal (Windows: „Build.“ = build), alles wie .git zählt als .git. */
const skipDir = (n: string) => gitLike(n) || SKIP_DIR_NAMES.has(n.toLowerCase().replace(/[. ]+$/, ''));
const SKIP_FILE = /\.(tmp|part)$|\.tmp-\d+/;

/**
 * Aus dem Verlauf einer Sicherung kommen nur reine Daten mit (Erlaubnisliste, keine Sperrliste):
 * Objekte (lose + Pack, ohne objects/info/ → keine alternates), Refs, HEAD und geprüfte packed-refs.
 * Nie: config, hooks/, info/, logs/, modules/, worktrees/ … – die config schreibt Sketchyard selbst.
 */
const GIT_KEEP = /^(HEAD|packed-refs|objects\/[0-9a-f]{2}\/[0-9a-f]{38}|objects\/pack\/pack-[0-9a-f]{40}\.(pack|idx)|refs\/[\w./-]+)$/;
/** Ref-Name ohne „..“, leere Teile oder Teile mit Punkt am Anfang. */
const refOk = (r: string) => /^refs\/[\w./-]+$/.test(r) && !r.split('/').some((s) => s === '' || s.startsWith('.'));
const PACKED_LINE = /^([0-9a-f]{40}) (\S+)$/;
/** Inhalt einer übernommenen .git-Datei passt zu ihrer Art (HEAD, Ref, packed-refs)? */
function gitDataOk(rel: string, b: Buffer) {
  if (rel.startsWith('objects/')) return true;
  const t = b.toString('utf8').trim();
  if (rel === 'HEAD') return /^[0-9a-f]{40}$/.test(t) || (t.startsWith('ref: refs/heads/') && refOk(t.slice(5)));
  if (rel === 'packed-refs') return t.split(/\r?\n/).every((l) => l === '' || l.startsWith('#') || /^\^[0-9a-f]{40}$/.test(l) || (PACKED_LINE.test(l) && refOk(PACKED_LINE.exec(l)![2])));
  return refOk(rel) && (/^[0-9a-f]{40}$/.test(t) || (t.startsWith('ref: ') && refOk(t.slice(5)))); // refs/…
}
/** Eigene, minimale config; „von Sketchyard verwaltet“ nur, wenn es die Sicherung auch war. */
const gitConfig = (managed: boolean) =>
  Buffer.from('[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n\tlogallrefupdates = true\n\tsymlinks = false\n\tignorecase = true\n' + (managed ? '[sketchyard]\n\tmanaged = true\n' : ''));
/** sketchyard.managed = true in der config der Sicherung? Zeilenweise, Kommentare zählen nicht. */
function wasManaged(cfg?: Buffer) {
  let sec = '';
  for (let line of cfg?.toString('utf8').split(/\r?\n/) ?? []) {
    line = line.replace(/(^|\s)[#;].*$/, '').trim();
    const h = /^\[\s*([^\]\s"]+)\s*\]\s*(.*)$/.exec(line);
    if (h) [sec, line] = [h[1].toLowerCase(), h[2]];
    if (sec === 'sketchyard' && /^managed\s*=\s*true$/i.test(line)) return true;
  }
  return false;
}

/**
 * Verlauf eines Projekts aus der Sicherung: undefined = keiner dabei; null = unbrauchbar (kein gültiger
 * HEAD, keine Objekte) → wird nicht übernommen; sonst die erlaubten Dateien samt eigener config.
 */
function historyFrom(all: Map<string, Buffer>): Map<string, Buffer> | null | undefined {
  if (![...all.keys()].some((k) => k.startsWith('.git/'))) return undefined;
  const keep = new Map<string, Buffer>();
  for (const [k, v] of all) if (k.startsWith('.git/') && GIT_KEEP.test(k.slice(5)) && gitDataOk(k.slice(5), v)) keep.set(k, v);
  const head = keep.get('.git/HEAD')?.toString('utf8').trim();
  if (!head || ![...keep.keys()].some((k) => k.startsWith('.git/objects/'))) return null;
  if (head.startsWith('ref: ')) {
    const ref = head.slice(5);
    const packed = keep.get('.git/packed-refs')?.toString('utf8') ?? '';
    if (!keep.has(`.git/${ref}`) && !packed.split(/\r?\n/).some((l) => l.endsWith(` ${ref}`))) return null;
  }
  keep.set('.git/config', gitConfig(wasManaged(all.get('.git/config'))));
  return keep;
}

/** Ordner ohne Ausnahmen (für .git). */
async function addAll(zip: AdmZip, abs: string, zipDir: string) {
  for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
    const f = path.join(abs, e.name);
    if (e.isDirectory()) await addAll(zip, f, `${zipDir}/${e.name}`);
    else if (e.isFile()) zip.addFile(`${zipDir}/${e.name}`, await fsp.readFile(f));
  }
}

/** keepGit: das .git direkt in diesem Ordner kommt vollständig mit (Verlauf eines Projekts). */
async function addTree(zip: AdmZip, abs: string, zipDir: string, keepGit = false) {
  if (!(await exists(abs))) return;
  for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
    const f = path.join(abs, e.name);
    const z = `${zipDir}/${e.name}`;
    if (keepGit && e.name === '.git' && e.isDirectory()) {
      await addAll(zip, f, z);
      continue;
    }
    if ((e.isDirectory() && skipDir(e.name)) || SKIP_FILE.test(e.name)) continue;
    if (e.isDirectory()) await addTree(zip, f, z);
    else if (e.isFile()) zip.addFile(z, await fsp.readFile(f));
  }
}

export async function createBackup(o: BackupOptions): Promise<{ buffer: Buffer; filename: string }> {
  // Firmware enthält die eingebauten Werte (WLAN-/OTA-Passwort) → „ohne Secrets“ heißt auch ohne Firmware
  if (!o.secrets) o = { ...o, firmware: 'none' };
  const zip = new AdmZip();
  // M7.4: Projekte mit ihrem Verlauf (.git)
  for (const p of (await exists(P.projects)) ? await fsp.readdir(P.projects, { withFileTypes: true }) : [])
    if (p.isDirectory()) await addTree(zip, path.join(P.projects, p.name), `projects/${p.name}`, true);
  await addTree(zip, P.devices, 'devices');
  await addTree(zip, path.join(P.libraries, 'git'), 'libraries/git');
  await addTree(zip, path.join(P.libraries, 'local'), 'libraries/local');
  if (await exists(P.settings)) zip.addFile('settings.json', await fsp.readFile(P.settings));
  zip.addFile('state.json', Buffer.from(JSON.stringify(await getState(), null, 2)));
  if (o.secrets && (await exists(P.secrets))) zip.addFile('secrets.yaml', await fsp.readFile(P.secrets));
  if (o.firmware !== 'none' && (await exists(P.firmware))) {
    const st = await getState();
    for (const dev of await fsp.readdir(P.firmware)) {
      const dir = path.join(P.firmware, dev);
      if (!(await fsp.stat(dir)).isDirectory()) continue;
      for (const id of await fsp.readdir(dir)) {
        if (o.firmware === 'flashed' && installedOf(st[dev])?.id !== id) continue;
        await addTree(zip, path.join(dir, id), `firmware/${dev}/${id}`);
      }
    }
  }
  const created = new Date();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({ format: FORMAT, version: 1, app: APP_VERSION, created: created.toISOString(), secrets: o.secrets, firmware: o.firmware }, null, 2)));
  const d = created.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return { buffer: zip.toBuffer(), filename: `sketchyard-sicherung-${d}${o.secrets ? '' : '-ohne-secrets'}.zip` };
}

// ---------- Import ----------

export type ItemKind = 'project' | 'device' | 'library' | 'secret' | 'settings' | 'firmware';
export interface BackupItem {
  key: string; // kind:name
  kind: ItemKind;
  name: string;
  status: 'new' | 'same' | 'different';
  detail?: string;
}

const staged = new Map<string, { zip: AdmZip; at: number }>();

function openZip(buf: Buffer) {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    throw new UserError(tr('Not a valid ZIP file'));
  }
  const m = zip.getEntry('manifest.json');
  const man = m ? (JSON.parse(m.getData().toString('utf8')) as { format?: string; version?: number }) : null;
  if (man?.format !== FORMAT) throw new UserError(tr('This is not a Sketchyard backup (manifest.json missing)'));
  if ((man.version ?? 0) > 1) throw new UserError(tr('Backup from a newer Sketchyard version – please update the app'));
  for (const e of zip.getEntries()) {
    const n = e.entryName;
    if (n.includes('..') || n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.includes('\\')) throw new UserError(tr('Invalid path in the backup: {p}', { p: n }));
    // .git nur genau so und nur direkt im Projektordner; „.git.“, „.GIT“, „git~1“ usw. nie
    const segs = n.split('/');
    if (segs.some((s, i) => gitLike(s) && !(s === '.git' && i === 2 && segs[0] === 'projects'))) throw new UserError(tr('Invalid path in the backup: {p}', { p: n }));
  }
  return { zip, manifest: man as Record<string, unknown> };
}

const hash = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

/** Inhalt eines Ordners als Name→Hash (für „gleich/anders“). */
async function dirHashes(abs: string, rel = ''): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!(await exists(abs))) return out;
  for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
    if ((e.isDirectory() && skipDir(e.name)) || SKIP_FILE.test(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) for (const [k, v] of await dirHashes(path.join(abs, e.name), r)) out.set(k, v);
    else if (e.isFile()) out.set(r, hash(await fsp.readFile(path.join(abs, e.name))));
  }
  return out;
}

/** Einträge der ZIP nach Gruppe (z. B. projects/<name>/…). */
function groups(zip: AdmZip, prefix: string, depth: number) {
  const g = new Map<string, Map<string, Buffer>>();
  for (const e of zip.getEntries()) {
    if (e.isDirectory || !e.entryName.startsWith(prefix + '/')) continue;
    const parts = e.entryName.slice(prefix.length + 1).split('/');
    if (parts.length <= depth) continue;
    const name = parts.slice(0, depth).join('/');
    const rest = parts.slice(depth).join('/');
    if (!g.has(name)) g.set(name, new Map());
    g.get(name)!.set(rest, e.getData());
  }
  return g;
}

async function compareTree(files: Map<string, Buffer>, abs: string): Promise<BackupItem['status']> {
  if (!(await exists(abs))) return 'new';
  const have = await dirHashes(abs);
  if (have.size !== files.size) return 'different';
  for (const [k, v] of files) if (have.get(k) !== hash(v)) return 'different';
  return 'same';
}

async function analyse(zip: AdmZip): Promise<BackupItem[]> {
  const items: BackupItem[] = [];
  for (const [name, all] of groups(zip, 'projects', 1)) {
    if (!NAME_RE.test(name)) continue;
    // Vergleich und Anzahl nur über den Code; der Verlauf (.git) kommt beim Übernehmen mit
    const files = new Map([...all].filter(([k]) => !k.startsWith('.git/')));
    const hist = historyFrom(all);
    const histTxt = hist === undefined ? '' : ` · ${hist ? tr('with history') : tr('History not usable (no valid HEAD) – not taken over')}`;
    items.push({ key: `project:${name}`, kind: 'project', name, status: await compareTree(files, path.join(P.projects, name)), detail: tr('{n} files', { n: files.size }) + histTxt });
  }
  for (const e of zip.getEntries()) {
    const m = /^devices\/([^/]+)\.yaml$/.exec(e.entryName);
    if (!m || !NAME_RE.test(m[1])) continue;
    const f = path.join(P.devices, `${m[1]}.yaml`);
    const status = !(await exists(f)) ? 'new' : hash(await fsp.readFile(f)) === hash(e.getData()) ? 'same' : 'different';
    type Def = { project?: string; protected?: boolean };
    let def: Def | undefined;
    try {
      def = (YAML.parse(e.getData().toString('utf8'), { customTags: yamlTags }) as Def) ?? undefined;
    } catch {
      def = undefined; // fehlerhafte Definition: trotzdem übernehmbar, Fehler zeigt dann die Geräteseite
    }
    items.push({ key: `device:${m[1]}`, kind: 'device', name: m[1], status, detail: tr('Project {p}', { p: def?.project ?? '?' }) + (def?.protected ? ` · ${tr('protected')}` : '') });
  }
  for (const kind of ['git', 'local'])
    for (const [id, files] of groups(zip, `libraries/${kind}`, 1))
      if (/^[\w.@+-]+$/.test(id) && !id.startsWith('.')) items.push({ key: `library:${kind}/${id}`, kind: 'library', name: `${kind}/${id}`, status: await compareTree(files, path.join(P.libraries, kind, id)) });
  const se = zip.getEntry('secrets.yaml');
  if (se) {
    const theirs = (YAML.parse(se.getData().toString('utf8')) as Record<string, unknown>) ?? {};
    const mine = await loadSecrets();
    for (const [k, v] of Object.entries(theirs))
      items.push({ key: `secret:${k}`, kind: 'secret', name: k, status: !(k in mine) ? 'new' : String(mine[k]) === String(v) ? 'same' : 'different' });
  }
  const sj = zip.getEntry('settings.json');
  if (sj) {
    const theirs = JSON.parse(sj.getData().toString('utf8')) as Partial<Settings>;
    const mine = await getSettings();
    const newUrls = (theirs.indexUrls ?? []).filter((u) => !mine.indexUrls.includes(u));
    items.push({
      key: 'settings:main',
      kind: 'settings',
      name: tr('Settings'),
      status: !(await exists(P.settings)) ? 'new' : newUrls.length || (theirs.mqtt && JSON.stringify(theirs.mqtt) !== JSON.stringify(mine.mqtt)) ? 'different' : 'same',
      detail: [newUrls.length ? tr('{n} more package indexes', { n: newUrls.length }) : '', theirs.mqtt ? tr('MQTT access') : ''].filter(Boolean).join(', ') || tr('Package indexes'),
    });
  }
  for (const [name, files] of groups(zip, 'firmware', 2))
    if (name.split('/').every((p) => /^[\w-]+$/.test(p))) items.push({ key: `firmware:${name}`, kind: 'firmware', name, status: await compareTree(files, path.join(P.firmware, name)), detail: tr('{n} files', { n: files.size }) });
  return items;
}

export async function stageBackup(buf: Buffer) {
  const { zip, manifest } = openZip(buf);
  for (const [k, v] of staged) if (Date.now() - v.at > 3600_000) staged.delete(k);
  const id = crypto.randomBytes(8).toString('hex');
  staged.set(id, { zip, at: Date.now() });
  return { upload: id, manifest, items: await analyse(zip) };
}

export type Choice = 'import' | 'replace' | 'skip';

/** Standard: neu → übernehmen, gleich → überspringen, anders → überspringen (Anwender wählt „ersetzen“). */
export const defaultChoice = (i: BackupItem): Choice => (i.status === 'new' ? 'import' : 'skip');

async function writeTree(files: Map<string, Buffer>, abs: string, replace: boolean) {
  if (replace) await fsp.rm(abs, { recursive: true, force: true });
  await ensureDir(abs);
  for (const [rel, data] of files) await writeFileAtomic(path.join(abs, ...rel.split('/')), data);
}

export async function applyBackup(upload: string, choices: Record<string, Choice>) {
  const s = staged.get(upload);
  if (!s) throw new UserError(tr('Uploaded backup no longer available – please upload again'));
  const zip = s.zip;
  const items = await analyse(zip);
  const pick = (i: BackupItem) => choices[i.key] ?? defaultChoice(i);
  const done: string[] = [];
  const projects = groups(zip, 'projects', 1);
  const firmware = groups(zip, 'firmware', 2);
  const libs = { git: groups(zip, 'libraries/git', 1), local: groups(zip, 'libraries/local', 1) };
  const theirState = JSON.parse(zip.getEntry('state.json')?.getData().toString('utf8') ?? '{}') as Record<string, DeviceState>;
  // Leeres Ziel (Umzug): secrets.yaml und Einstellungen unverändert übernehmen (mit Kommentaren)
  const secretItems = items.filter((i) => i.kind === 'secret');
  if (secretItems.length && !(await exists(P.secrets)) && secretItems.every((i) => pick(i) !== 'skip')) {
    await writeFileAtomic(P.secrets, zip.getEntry('secrets.yaml')!.getData());
    await loadSecrets(); // Schwärzung kennt die neuen Werte
    for (const i of secretItems) done.push(`secret:${i.name}`);
    items.splice(0, items.length, ...items.filter((i) => i.kind !== 'secret'));
  }
  for (const i of items) {
    const c = pick(i);
    if (c === 'skip' || (c === 'import' && i.status !== 'new')) continue;
    const replace = c === 'replace';
    switch (i.kind) {
      case 'project': {
        const all = projects.get(i.name)!;
        const files = new Map([...all].filter(([k]) => !k.startsWith('.git/')));
        // unbrauchbarer Verlauf → wie eine Sicherung ohne Verlauf (hier vorhandener bleibt, sonst neu beim ersten Eintrag)
        for (const [k, v] of historyFrom(all) ?? []) files.set(k, v);
        const abs = path.join(P.projects, i.name);
        // Sicherung ohne Verlauf (ältere Version): beim Ersetzen bleibt der Verlauf hier erhalten
        if (replace && ![...files.keys()].some((k) => k.startsWith('.git/')) && (await exists(abs))) {
          for (const e of await fsp.readdir(abs)) if (e !== '.git') await fsp.rm(path.join(abs, e), { recursive: true, force: true });
          await writeTree(files, abs, false);
        } else await writeTree(files, abs, replace);
        break;
      }
      case 'device': {
        await writeFileAtomic(path.join(P.devices, `${i.name}.yaml`), zip.getEntry(`devices/${i.name}.yaml`)!.getData());
        // Zustand mitnehmen: „zuletzt geflasht“ ist die Grundlage für „Update bereit“ und HA
        if (theirState[i.name]) await updateState(i.name, (st) => Object.assign(st, theirState[i.name]));
        break;
      }
      case 'library': {
        const [kind, id] = i.name.split('/') as ['git' | 'local', string];
        await writeTree(libs[kind].get(id)!, path.join(P.libraries, kind, id), replace);
        break;
      }
      case 'secret': {
        const theirs = (YAML.parse(zip.getEntry('secrets.yaml')!.getData().toString('utf8')) as Record<string, unknown>) ?? {};
        await setSecret(i.name, String(theirs[i.name] ?? ''), 'restored from backup');
        break;
      }
      case 'settings': {
        if (i.status === 'new') {
          await writeFileAtomic(P.settings, zip.getEntry('settings.json')!.getData());
          break;
        }
        const theirs = JSON.parse(zip.getEntry('settings.json')!.getData().toString('utf8')) as Partial<Settings>;
        const mine = await getSettings();
        mine.indexUrls = [...new Set([...mine.indexUrls, ...(theirs.indexUrls ?? [])])];
        if (replace && theirs.mqtt) mine.mqtt = theirs.mqtt;
        await saveSettings(mine);
        break;
      }
      case 'firmware':
        await writeTree(firmware.get(i.name)!, path.join(P.firmware, ...i.name.split('/')), replace);
        break;
    }
    done.push(`${i.kind}:${i.name}${replace ? ' (ersetzt)' : ''}`);
  }
  staged.delete(upload);
  return { done };
}
