// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import YAML from 'yaml';
import { P } from './config.js';
import type { Ctx } from './jobs.js';
import { importLocal } from './libraries.js';
import { scanFolder, SKIP_DIRS, SKIP_FILES } from './import-scan.js';
import { createDevice, getSettings, projectDir, saveSettings, Secret, setSecret, type DeviceDef, type LibSpec } from './store.js';
import { checkName, ensureDir, exists, UserError } from './util.js';
import { deviceSecretKeys } from './devsecret.js';
import { tr } from './i18n.js';

export interface ImportOptions {
  name?: string;
  /** Dateien (relativ, mit /), die nicht übernommen werden */
  exclude?: string[];
  /** OTA-Angaben für das Gerät (aus der Vorschau, ggf. vom Anwender geändert) */
  ota?: { host?: string; port?: number; password?: string; method?: 'http' };
}

async function sketchRoot(src: string) {
  const st = await fsp.stat(src).catch(() => null);
  if (!st?.isDirectory()) throw new UserError(tr('Folder “{path}” not found', { path: src }));
  const folder = path.basename(src);
  if (!(await exists(path.join(src, `${folder}.ino`)))) throw new UserError(tr('The folder is missing {file} – not an Arduino sketch?', { file: `${folder}.ino` }));
  return folder;
}

/** Vorschau: Dateien (Sketch vorausgewählt) und erkannte OTA-Angaben. */
export async function previewImport(src: string) {
  await sketchRoot(src);
  return scanFolder(src);
}

/**
 * Bestehenden Sketch-Ordner als Kopie übernehmen (Original bleibt unverändert).
 * Eine vorhandene sketch.yaml (arduino-cli-Profil) wird zur Gerätedefinition.
 */
export async function importProject(src: string, opts: ImportOptions = {}, ctx?: Ctx) {
  const folder = await sketchRoot(src);
  const exclude = new Set((opts.exclude ?? []).filter((e) => e !== `${folder}.ino`));
  const name = checkName(opts.name ?? folder.replace(/[^A-Za-z0-9_-]/g, '_'), tr('Project name'));
  const dst = projectDir(name);
  if (await exists(dst)) throw new UserError(tr('Project “{name}” already exists', { name }));
  ctx?.log(tr('Copy project: {from} → {to}', { from: src, to: name }));
  await fsp.cp(src, dst, {
    recursive: true,
    filter: (s) => {
      const rel = path.relative(src, s);
      if (!rel) return true;
      const parts = rel.split(path.sep);
      if (parts.some((p) => SKIP_DIRS.has(p.toLowerCase()))) return false;
      if (rel === 'sketch.yaml' || rel === 'sketch.json') return false;
      if (exclude.has(parts.join('/'))) return false;
      return !SKIP_FILES.test(rel);
    },
  });
  if (name !== folder) await fsp.rename(path.join(dst, `${folder}.ino`), path.join(dst, `${name}.ino`));

  const notes: string[] = [];
  let device: string | undefined;
  const sy = path.join(src, 'sketch.yaml');
  if (await exists(sy)) {
    try {
      device = await deviceFromSketchYaml(await fsp.readFile(sy, 'utf8'), name, notes, opts.ota ?? {}, ctx);
    } catch (e) {
      notes.push(tr('sketch.yaml not taken over: {msg}', { msg: (e as Error).message }));
    }
  } else notes.push(tr('No sketch.yaml – please add the device by hand (choose the board).'));
  if (exclude.size) notes.push(tr('Not taken over: {list}', { list: [...exclude].join(', ') }));
  for (const n of notes) ctx?.log(n);
  return { project: name, device, notes };
}

async function deviceFromSketchYaml(text: string, name: string, notes: string[], ota: NonNullable<ImportOptions['ota']>, ctx?: Ctx) {
  type Prof = { fqbn?: string; platforms?: { platform: string; platform_index_url?: string }[]; libraries?: (string | { dir: string })[] };
  const y = YAML.parse(text) as { default_profile?: string; profiles?: Record<string, Prof> };
  const profName = y.default_profile ?? Object.keys(y.profiles ?? {})[0];
  const prof = profName ? y.profiles?.[profName] : undefined;
  if (!prof?.fqbn) throw new Error(tr('no profile with fqbn'));
  const parts = prof.fqbn.split(':');
  const fqbn = parts.slice(0, 3).join(':');
  const options: Record<string, string> = {};
  for (const kv of (parts[3] ?? '').split(',').filter(Boolean)) {
    const [k, v] = kv.split('=');
    options[k] = v;
  }
  const plat = prof.platforms?.find((p) => p.platform.startsWith(parts.slice(0, 2).join(':')));
  const pm = plat && /^(\S+)\s+\(([^)]+)\)$/.exec(plat.platform.trim());
  if (!pm) throw new Error(tr('core version missing in the profile'));
  const core = `${pm[1]}@${pm[2]}`;
  if (plat?.platform_index_url) {
    const s = await getSettings();
    if (!s.indexUrls.includes(plat.platform_index_url)) {
      s.indexUrls.push(plat.platform_index_url);
      await saveSettings(s);
      notes.push(tr('Package index added: {url}', { url: plat.platform_index_url }));
    }
  }
  const libraries: LibSpec[] = [];
  for (const l of prof.libraries ?? []) {
    if (typeof l === 'string') {
      const m = /^(.+?)\s*\(([^)]+)\)$/.exec(l.trim());
      if (m) libraries.push(`${m[1]}@${m[2]}`);
      else notes.push(tr('Library “{name}” without version – please set a version', { name: l }));
    } else if (l?.dir) {
      const lib = await importLocal(path.resolve(l.dir), undefined, ctx);
      libraries.push({ local: lib.id });
      notes.push(tr('Own library taken over: {id} (copy of {dir})', { id: lib.id, dir: l.dir }));
    }
  }
  const def: DeviceDef = {
    name,
    project: name,
    board: { core, fqbn, options },
    libraries,
    // Methode leer = automatisch je Board (siehe otaMethod); „http“ wenn JAndrassy-ArduinoOTA erkannt
    ota: { method: ota.method === 'http' ? 'http' : undefined, host: ota.host?.trim() ?? '', port: ota.port ?? (fqbn.startsWith('rp2040:') && ota.method !== 'http' ? 2040 : undefined) },
  };
  if (!def.ota!.port) delete def.ota!.port;
  if (!def.ota!.method) delete def.ota!.method;
  if (ota.password) {
    // nie im Klartext in der Gerätedefinition: in secrets.yaml, Verweis per !secret
    const { ota: key } = await deviceSecretKeys(name, ['ota'] as const);
    await setSecret(key, ota.password, `OTA password ${name} (taken over on import)`);
    def.ota!.password = new Secret(key);
    notes.push(tr('OTA password stored in secrets.yaml as “{key}”', { key }));
  }
  await createDevice(def, ` Device ${name} – taken over from sketch.yaml (profile ${profName})\n Passwords as  !secret name  (secrets.yaml)`);
  notes.push(tr('Device “{name}” created (core {core}).', { name, core }) + (def.ota!.host ? '' : ` ${tr('Still enter the OTA address.')}`));
  return name;
}

const uploadDir = (id: string) => {
  if (!/^[0-9a-z]+$/.test(id)) throw new UserError(tr('Invalid upload ID'));
  return path.join(P.projects, `.upload-${id}`);
};

/** ZIP auspacken (bis zum Import liegen lassen) und den Sketch-Ordner darin finden. */
export async function stageZip(buf: Buffer) {
  // alte, nicht abgeschlossene Uploads wegräumen
  for (const e of await fsp.readdir(P.projects).catch(() => [] as string[])) {
    if (!e.startsWith('.upload-')) continue;
    const st = await fsp.stat(path.join(P.projects, e)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 3600_000) await fsp.rm(path.join(P.projects, e), { recursive: true, force: true });
  }
  const id = Date.now().toString(36);
  const tmp = uploadDir(id);
  await ensureDir(tmp);
  try {
    const zip = new AdmZip(buf);
    for (const e of zip.getEntries()) {
      if (!path.resolve(tmp, e.entryName).startsWith(path.resolve(tmp) + path.sep)) throw new UserError(tr('ZIP contains invalid paths'));
    }
    zip.extractAllTo(tmp, true);
    await zipRoot(tmp);
    return id;
  } catch (e) {
    await fsp.rm(tmp, { recursive: true, force: true });
    throw e;
  }
}

async function zipRoot(tmp: string): Promise<string> {
  const find = async (d: string, depth: number): Promise<string | null> => {
    if (await exists(path.join(d, `${path.basename(d)}.ino`))) return d;
    if (depth > 2) return null;
    for (const e of await fsp.readdir(d, { withFileTypes: true }))
      if (e.isDirectory()) {
        const r = await find(path.join(d, e.name), depth + 1);
        if (r) return r;
      }
    return null;
  };
  const root = await find(tmp, 0);
  if (root) return root;
  // ZIP ohne Sketch-Ordner: .ino direkt drin
  const inos = (await fsp.readdir(tmp)).filter((f) => f.endsWith('.ino'));
  if (inos.length !== 1) throw new UserError(tr('No sketch found in the ZIP (folder with a .ino of the same name)'));
  const n = inos[0].slice(0, -4);
  const dir = path.join(tmp, '_', n);
  await ensureDir(dir);
  for (const f of await fsp.readdir(tmp)) if (f !== '_') await fsp.rename(path.join(tmp, f), path.join(dir, f));
  return dir;
}

export async function previewZip(id: string) {
  const tmp = uploadDir(id);
  if (!(await exists(tmp))) throw new UserError(tr('Upload no longer there – please upload again'));
  return previewImport(await zipRoot(tmp));
}

export async function importZip(id: string, opts: ImportOptions, ctx?: Ctx) {
  const tmp = uploadDir(id);
  if (!(await exists(tmp))) throw new UserError(tr('Upload no longer there – please upload again'));
  try {
    return await importProject(await zipRoot(tmp), opts, ctx);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}