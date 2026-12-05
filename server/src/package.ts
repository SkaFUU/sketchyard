// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import YAML, { Scalar } from 'yaml';
import { APP_VERSION, P } from './config.js';
import { bundledVersion, hasBlocks, LORA_LIB } from './blocks.js';
import { listFirmware, startBuild } from './build.js';
import { listOwn, specLabel } from './libraries.js';
import { getState, installedOf, listDevices, loadSecrets, parseDeviceYaml, projectDir, Secret, setSecret, yamlTags, type DeviceDef } from './store.js';
import { checkName, ensureDir, exists, NAME_RE, UserError, writeFileAtomic } from './util.js';
import { tr } from './i18n.js';

/*
 * M7 Projekt-Paket: ein Projekt mit seinen Geräten weitergeben (andere Instanz, anderer Rechner).
 * Inhalt: Projektordner, Gerätedefinitionen, lock.json (Core, Board, Bibliotheken je Gerät), eigene
 * Bibliotheks-Kopien, die die Geräte brauchen, und – wählbar – fertige Firmware.
 * Nie im Paket: Secret-Werte, WLAN-Daten, LoRa-Schlüssel. Wörtliche Zugangsdaten in einer
 * Gerätedatei werden zu !secret-Platzhaltern; danach wird jede Datei nach allen Secret-Werten
 * durchsucht. Treffer in Text → Export bricht ab (Datei + Secret-Name, nie der Wert);
 * Treffer in einer Firmware → diese Firmware bleibt draußen (wird beim Import neu gebaut).
 * Import: Vorschau, fehlende Secrets abfragen, gleichnamige Geräte nie still überschreiben,
 * danach Probebau je Gerät (installiert Core und Bibliotheken).
 */

const FORMAT = 'sketchyard-package';
const SKIP_DIRS = new Set(['.git', 'build', 'node_modules', '.vscode', '.pio', '.sketchyard-beispiel']);
const SKIP_FILE = /\.(tmp|part)$|\.tmp-\d+/;

export interface PackageOptions {
  devices?: string[]; // Standard: alle Geräte des Projekts
  firmware?: boolean;
}

interface Needle {
  name: string; // Secret-Name (oder Platzhalter) – nie der Wert
  bufs: Buffer[];
}

async function readTree(abs: string, zipDir: string, out: Map<string, Buffer>) {
  if (!(await exists(abs))) return;
  for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || SKIP_FILE.test(e.name)) continue;
    const f = path.join(abs, e.name);
    const z = `${zipDir}/${e.name}`;
    if (e.isDirectory()) await readTree(f, z, out);
    else if (e.isFile()) out.set(z, await fsp.readFile(f));
  }
}

/** Secret-Name aus Gerätename + Feld (Name muss mit Buchstabe oder _ beginnen). */
export const placeholderName = (dev: string, field: string) => `${/^[A-Za-z_]/.test(dev) ? '' : 'd_'}${dev.replace(/[^\w]/g, '_')}_${field}`;

/** Suchmuster je Wert: Text; 32-Hex-Schlüssel zusätzlich klein/groß und als 16 Bytes. */
function needle(name: string, value: string): Needle {
  const bufs = [Buffer.from(value, 'utf8')];
  if (/^[0-9a-fA-F]{32}$/.test(value)) bufs.push(Buffer.from(value.toLowerCase()), Buffer.from(value.toUpperCase()), Buffer.from(value, 'hex'));
  return { name, bufs };
}
const hit = (data: Buffer, needles: Needle[]) => needles.find((n) => n.bufs.some((b) => data.includes(b)));

/** Pfade in der Gerätedatei, an denen Zugangsdaten stehen (wörtlich → Platzhalter). */
function sensitivePaths(def: DeviceDef): { path: (string | number)[]; field: string }[] {
  const out: { path: (string | number)[]; field: string }[] = [
    { path: ['ota', 'password'], field: 'ota_password' },
    { path: ['sketchyard', 'network', 'ssid'], field: 'wifi_ssid' },
    { path: ['sketchyard', 'network', 'password'], field: 'wifi_password' },
    { path: ['sketchyard', 'network', 'hotspot', 'password'], field: 'hotspot_password' },
    { path: ['sketchyard', 'lora', 'key'], field: 'lora_key' },
  ];
  for (const [i, d] of (def.sketchyard?.lora_gateway?.devices ?? []).entries())
    out.push({ path: ['sketchyard', 'lora_gateway', 'devices', i, 'key'], field: `lora_gw_${String(d?.name ?? i).replace(/[^\w]/g, '_')}_key` });
  return out;
}

function secretNames(v: unknown, out = new Set<string>()): Set<string> {
  if (v instanceof Secret) out.add(v.name);
  else if (Array.isArray(v)) for (const x of v) secretNames(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) secretNames(x, out);
  return out;
}

/** Gerätedatei ohne Zugangsdaten: bekannte Secret-Werte → !secret Name, übrige wörtliche Zugangsdaten → Platzhalter. */
function sanitizeDevice(yaml: string, def: DeviceDef, secrets: [string, string][], literals: Map<string, string>) {
  const doc = YAML.parseDocument(yaml, { customTags: yamlTags });
  const byValue = new Map(secrets.filter(([, v]) => v.length >= 5).map(([k, v]) => [v, k]));
  YAML.visit(doc, {
    Scalar(key, node) {
      if (key === 'key' || node.value instanceof Secret || node.value === null || typeof node.value === 'boolean') return;
      const name = byValue.get(String(node.value));
      if (name) return new Scalar(new Secret(name));
    },
  });
  for (const s of sensitivePaths(def)) {
    const v = doc.getIn(s.path);
    if (v === undefined || v === null || v === '' || v instanceof Secret) continue;
    const name = placeholderName(def.name, s.field);
    literals.set(name, String(v));
    doc.setIn(s.path, new Secret(name));
  }
  const text = doc.toString({ lineWidth: 0 });
  return { text, def: parseDeviceYaml(text) };
}

interface Collected {
  files: Map<string, Buffer>;
  devices: string[];
  secrets: { name: string; devices: string[] }[];
  firmware: string[];
  notes: string[];
}

async function collect(project: string, o: PackageOptions): Promise<Collected> {
  const dir = projectDir(project);
  if (!(await exists(dir))) throw new UserError(tr('Project “{name}” does not exist', { name: project }));
  const secretsRaw = await loadSecrets();
  const secrets: [string, string][] = Object.entries(secretsRaw)
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
    .map(([k, v]) => [k, String(v)]);
  const files = new Map<string, Buffer>();
  const notes: string[] = [];
  await readTree(dir, 'project', files);

  const all = (await listDevices()).filter((e) => e.def?.project === project || (!e.def && new RegExp(`^project:\\s*${project}\\s*$`, 'm').test(e.yaml)));
  const want = o.devices ? new Set(o.devices) : null;
  const literals = new Map<string, string>();
  const required = new Map<string, string[]>();
  const lock: Record<string, unknown> = {};
  const devices: string[] = [];
  const localLibs = new Set<string>();
  const own = (await listOwn()).filter((l) => l.kind === 'local');
  const bv = await bundledVersion();
  const seen = new Set<string>();
  for (const e of all) {
    const name = e.def?.name ?? path.basename(e.file, '.yaml');
    if (want && !want.has(name)) continue;
    seen.add(name);
    if (!e.def) {
      notes.push(tr('Device {name} left out: definition faulty ({err})', { name, err: e.error ?? '' }));
      continue;
    }
    const { text, def } = sanitizeDevice(e.yaml, e.def, secrets, literals);
    files.set(`devices/${name}.yaml`, Buffer.from(text, 'utf8'));
    devices.push(name);
    for (const s of secretNames(def)) required.set(s, [...(required.get(s) ?? []), name]);
    const libs: string[] = [];
    for (const s of def.libraries ?? []) {
      libs.push(specLabel(s));
      if (s && typeof s === 'object' && 'local' in s) {
        let lib = own.find((l) => l.id === s.local);
        if (!lib && !s.local.includes('@')) lib = own.filter((l) => l.id.startsWith(`${s.local}@`)).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
        if (lib) localLibs.add(lib.id);
        else notes.push(tr('Own library {name} of {dev} is missing here – the receiver must add it', { name: s.local, dev: name }));
      }
    }
    const sv = hasBlocks(def) ? String(def.sketchyard?.version ?? bv) : undefined;
    if (sv && sv !== bv) {
      if (own.some((l) => l.id === `Sketchyard@${sv}`)) localLibs.add(`Sketchyard@${sv}`);
      else notes.push(tr('Device library Sketchyard {v} of {dev} is missing here', { v: sv, dev: name }));
    }
    if (def.sketchyard?.lora || def.sketchyard?.lora_gateway) libs.push(LORA_LIB);
    lock[name] = { core: def.board.core, fqbn: def.board.fqbn, options: def.board.options ?? {}, libraries: libs, ...(sv ? { sketchyard: sv } : {}) };
  }
  if (want) for (const n of want) if (!seen.has(n)) throw new UserError(tr('Device “{name}” does not belong to project {p}', { name: n, p: project }));
  for (const id of localLibs) await readTree(path.join(P.libraries, 'local', id), `libraries/local/${id}`, files);

  // Suchliste: alle Secret-Werte dieser Instanz (wie die Log-Schwärzung ab 5 Zeichen), die von den
  // Geräten benutzten schon ab 3 Zeichen, dazu die wörtlichen Zugangsdaten aus den Gerätedateien
  const needles: Needle[] = [
    ...secrets.filter(([k, v]) => v.length >= 5 || (required.has(k) && v.length >= 3)).map(([k, v]) => needle(k, v)),
    ...[...literals].filter(([, v]) => v.length >= 3).map(([k, v]) => needle(k, v)),
  ];
  for (const [f, data] of files) {
    const h = hit(data, needles);
    if (h) throw new UserError(tr('“{file}” contains the value of the secret “{name}” – replace it with !secret or remove it, then export again', { file: f.replace(/^project\//, ''), name: h.name }));
  }

  const firmware: string[] = [];
  if (o.firmware) {
    const st = await getState();
    for (const dev of devices) {
      const list = await listFirmware(dev);
      const fw = list.find((f) => f.id === installedOf(st[dev])?.id) ?? list[0];
      if (!fw) continue;
      const fwFiles = new Map<string, Buffer>();
      await readTree(path.join(P.firmware, dev, fw.id), `firmware/${dev}/${fw.id}`, fwFiles);
      const h = [...fwFiles.values()].map((d) => hit(d, needles)).find(Boolean);
      if (h) {
        notes.push(tr('Firmware of {dev} left out: it contains built-in access data ({name}) – it is built again at import', { dev, name: h.name }));
        continue;
      }
      for (const [k, v] of fwFiles) files.set(k, v);
      firmware.push(`${dev}/${fw.id}`);
    }
  }
  const secretList = [...required].map(([name, devs]) => ({ name, devices: devs })).sort((a, b) => a.name.localeCompare(b.name));
  files.set('lock.json', Buffer.from(JSON.stringify({ devices: lock, secrets: secretList.map((s) => s.name) }, null, 2)));
  return { files, devices, secrets: secretList, firmware, notes };
}

/** Was käme ins Paket (für die Oberfläche vor dem Herunterladen). */
export async function packagePreview(project: string, o: PackageOptions) {
  const c = await collect(project, o);
  return { devices: c.devices, secrets: c.secrets, firmware: c.firmware, notes: c.notes, files: c.files.size };
}

export async function createPackage(project: string, o: PackageOptions): Promise<{ buffer: Buffer; filename: string }> {
  const c = await collect(project, o);
  const zip = new AdmZip();
  for (const [k, v] of c.files) zip.addFile(k, v);
  const created = new Date();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify({ format: FORMAT, version: 1, app: APP_VERSION, created: created.toISOString(), project, devices: c.devices, firmware: c.firmware, secrets: c.secrets.map((s) => s.name) }, null, 2)));
  const d = created.toISOString().slice(0, 10).replace(/-/g, '');
  return { buffer: zip.toBuffer(), filename: `sketchyard-paket-${project}-${d}.zip` };
}

// ---------- Import ----------

interface Staged {
  zip: AdmZip;
  manifest: { project: string; devices?: string[] };
  at: number;
}
const staged = new Map<string, Staged>();

function openPackage(buf: Buffer) {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    throw new UserError(tr('Not a valid ZIP file'));
  }
  const m = zip.getEntry('manifest.json');
  let man: { format?: string; version?: number; project?: string } | null = null;
  try {
    man = m ? JSON.parse(m.getData().toString('utf8')) : null;
  } catch {
    man = null;
  }
  if (man?.format !== FORMAT) throw new UserError(tr('This is not a Sketchyard project package (manifest.json missing)'));
  if ((man.version ?? 0) > 1) throw new UserError(tr('Package from a newer Sketchyard version – please update the app'));
  if (!man.project || !NAME_RE.test(man.project)) throw new UserError(tr('Package without valid project name'));
  for (const e of zip.getEntries()) {
    const n = e.entryName;
    if (n.includes('..') || n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.includes('\\')) throw new UserError(tr('Invalid path in the package: {p}', { p: n }));
  }
  return { zip, manifest: man as Staged['manifest'] };
}

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

function entries(zip: AdmZip, prefix: string) {
  const out = new Map<string, Buffer>();
  for (const e of zip.getEntries()) if (!e.isDirectory && e.entryName.startsWith(prefix + '/')) out.set(e.entryName.slice(prefix.length + 1), e.getData());
  return out;
}

async function treeStatus(files: Map<string, Buffer>, abs: string): Promise<'new' | 'same' | 'different'> {
  if (!(await exists(abs))) return 'new';
  const have = new Map<string, Buffer>();
  await readTree(abs, '', have);
  if (have.size !== files.size) return 'different';
  for (const [k, v] of files) {
    const h = have.get(`/${k}`);
    if (!h || sha(h) !== sha(v)) return 'different';
  }
  return 'same';
}

function pkgDevices(zip: AdmZip) {
  const out: { name: string; yaml: string; def?: DeviceDef; error?: string }[] = [];
  for (const e of zip.getEntries()) {
    const m = /^devices\/([^/]+)\.yaml$/.exec(e.entryName);
    if (!m || !NAME_RE.test(m[1])) continue;
    const yaml = e.getData().toString('utf8');
    try {
      out.push({ name: m[1], yaml, def: parseDeviceYaml(yaml) });
    } catch (err) {
      out.push({ name: m[1], yaml, error: (err as Error).message });
    }
  }
  return out;
}

async function analyse(s: Staged) {
  const { zip, manifest } = s;
  const project = manifest.project;
  const pfiles = entries(zip, 'project');
  const mine = await loadSecrets();
  const localDevs = new Map((await listDevices()).map((e) => [path.basename(e.file, '.yaml'), e]));
  const devices = pkgDevices(zip).map((d) => {
    const ex = localDevs.get(d.name);
    return {
      name: d.name,
      status: ex ? ('exists' as const) : ('new' as const),
      protected: !!ex?.def?.protected || /^protected:\s*true\s*$/m.test(ex?.yaml ?? ''),
      core: d.def?.board.core,
      error: d.error,
      secrets: d.def ? [...secretNames(d.def)] : [],
    };
  });
  const req = new Map<string, string[]>();
  for (const d of devices) for (const n of d.secrets) req.set(n, [...(req.get(n) ?? []), d.name]);
  const libraries: { id: string; status: 'new' | 'same' | 'different' }[] = [];
  const libIds = new Set([...entries(zip, 'libraries/local').keys()].map((k) => k.split('/')[0]));
  for (const id of libIds) if (/^[\w.@+-]+$/.test(id) && !id.startsWith('.')) libraries.push({ id, status: await treeStatus(entries(zip, `libraries/local/${id}`), path.join(P.libraries, 'local', id)) });
  const firmware = [...new Set([...entries(zip, 'firmware').keys()].map((k) => k.split('/').slice(0, 2).join('/')))].filter((n) => n.split('/').length === 2);
  return {
    project: { name: project, status: await treeStatus(pfiles, projectDir(project)), files: pfiles.size },
    devices,
    secrets: [...req].map(([name, devs]) => ({ name, devices: devs, have: name in mine })).sort((a, b) => a.name.localeCompare(b.name)),
    libraries,
    firmware,
    cores: [...new Set(devices.map((d) => d.core).filter(Boolean))] as string[],
  };
}

export async function stagePackage(buf: Buffer) {
  const { zip, manifest } = openPackage(buf);
  for (const [k, v] of staged) if (Date.now() - v.at > 3600_000) staged.delete(k);
  const id = crypto.randomBytes(8).toString('hex');
  const s = { zip, manifest, at: Date.now() };
  staged.set(id, s);
  return { upload: id, ...(await analyse(s)) };
}

export type ProjectAction = 'import' | 'replace' | 'skip' | 'rename';
export type DeviceAction = 'import' | 'replace' | 'skip' | 'rename';
export interface PackageChoices {
  project?: { action?: ProjectAction; name?: string };
  devices?: Record<string, { action?: DeviceAction; name?: string }>;
  secrets?: Record<string, string>;
  build?: boolean; // Probebau nach dem Import (Standard ja)
}

export async function applyPackage(upload: string, c: PackageChoices) {
  const s = staged.get(upload);
  if (!s) throw new UserError(tr('Uploaded package no longer available – please upload again'));
  const a = await analyse(s);
  const zip = s.zip;

  // --- erst alles prüfen, dann schreiben ---
  const pAction: ProjectAction = c.project?.action ?? (a.project.status === 'new' ? 'import' : 'skip');
  const project = pAction === 'rename' ? checkName(String(c.project?.name ?? '').trim(), tr('Project name')) : a.project.name;
  const pExists = await exists(projectDir(project));
  if ((pAction === 'import' || pAction === 'rename') && pExists) throw new UserError(tr('Project “{name}” already exists – choose replace, keep or another name', { name: project }));
  if (pAction === 'skip' && !pExists) throw new UserError(tr('Project “{name}” does not exist here – import it', { name: project }));

  const plan: { from: string; to: string; replace: boolean }[] = [];
  const targets = new Set<string>();
  for (const d of a.devices) {
    const ch = c.devices?.[d.name] ?? {};
    const act: DeviceAction = ch.action ?? (d.status === 'new' ? 'import' : 'skip');
    if (act === 'skip') continue;
    if (d.error) throw new UserError(tr('Device {name} in the package is faulty: {err}', { name: d.name, err: d.error }));
    const to = act === 'rename' ? checkName(String(ch.name ?? '').trim(), tr('Device name')) : d.name;
    const local = (await listDevices()).find((e) => path.basename(e.file, '.yaml') === to);
    if (act === 'replace') {
      if (!local) throw new UserError(tr('Device “{name}” does not exist here – import it', { name: to }));
      if (d.protected || local.def?.protected) throw new UserError(tr('Device “{name}” is protected here – it is never replaced by a package; import it under another name', { name: to }));
    } else if (local) throw new UserError(tr('Device “{name}” already exists – it is never overwritten silently: skip it, replace it or give another name', { name: to }));
    if (targets.has(to)) throw new UserError(tr('Device name “{name}” chosen twice', { name: to }));
    targets.add(to);
    plan.push({ from: d.name, to, replace: act === 'replace' });
  }
  const given = Object.fromEntries(Object.entries(c.secrets ?? {}).filter(([, v]) => typeof v === 'string' && v !== ''));
  for (const k of Object.keys(given)) if (!a.secrets.some((x) => x.name === k)) throw new UserError(tr('Secret “{name}” is not needed by this package', { name: k }));

  // --- schreiben ---
  const done: string[] = [];
  if (pAction !== 'skip') {
    const root = projectDir(project);
    if (pAction === 'replace') await fsp.rm(root, { recursive: true, force: true });
    await ensureDir(root);
    for (const [rel, data] of entries(zip, 'project')) {
      // Umbenennen: Hauptdatei heißt wie das Projekt
      const r = pAction === 'rename' && rel === `${a.project.name}.ino` ? `${project}.ino` : rel;
      await writeFileAtomic(path.join(root, ...r.split('/')), data);
    }
    done.push(`project:${project}${pAction === 'replace' ? ' (replaced)' : ''}`);
  }
  for (const l of a.libraries) {
    if (l.status !== 'new') continue; // gleiche Kopie schon da; andere Kopie mit gleicher Kennung bleibt
    const dst = path.join(P.libraries, 'local', l.id);
    for (const [rel, data] of entries(zip, `libraries/local/${l.id}`)) await writeFileAtomic(path.join(dst, ...rel.split('/')), data);
    done.push(`library:${l.id}`);
  }
  for (const [k, v] of Object.entries(given)) {
    await setSecret(k, v, 'from project package');
    done.push(`secret:${k}`);
  }
  const secretsNow = await loadSecrets();
  const imported: string[] = [];
  const incomplete: { device: string; missing: string[] }[] = [];
  for (const p of plan) {
    const doc = YAML.parseDocument(zip.getEntry(`devices/${p.from}.yaml`)!.getData().toString('utf8'), { customTags: yamlTags });
    doc.set('name', p.to);
    doc.set('project', project);
    const text = doc.toString({ lineWidth: 0 });
    parseDeviceYaml(text);
    await writeFileAtomic(path.join(P.devices, `${p.to}.yaml`), text);
    imported.push(p.to);
    done.push(`device:${p.to}${p.replace ? ' (replaced)' : ''}`);
    const fw = a.firmware.find((f) => f.startsWith(`${p.from}/`));
    if (fw) {
      const id = fw.split('/')[1];
      const dst = path.join(P.firmware, p.to, id);
      for (const [rel, data] of entries(zip, `firmware/${fw}`)) {
        let out = data;
        if (rel === 'meta.json') out = Buffer.from(JSON.stringify({ ...JSON.parse(data.toString('utf8')), device: p.to, project }, null, 2) + '\n');
        await writeFileAtomic(path.join(dst, ...rel.split('/')), out);
      }
      done.push(`firmware:${p.to}/${id}`);
    }
    const missing = (a.devices.find((d) => d.name === p.from)?.secrets ?? []).filter((n) => !(n in secretsNow));
    if (missing.length) incomplete.push({ device: p.to, missing });
  }
  staged.delete(upload);
  // Probebau: installiert Core und Bibliotheken (Profil), läuft nacheinander (Sperre „cli“)
  const builds = c.build === false ? [] : imported.filter((d) => !incomplete.some((x) => x.device === d)).map((d) => ({ device: d, job: startBuild(d).id }));
  return { done, project, devices: imported, incomplete, builds };
}
