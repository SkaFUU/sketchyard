import fsp from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import YAML from 'yaml';
import { P } from './config.js';
import type { Ctx } from './jobs.js';
import { importLocal } from './libraries.js';
import { createDevice, getSettings, projectDir, saveSettings, type DeviceDef, type LibSpec } from './store.js';
import { checkName, ensureDir, exists, UserError } from './util.js';

const SKIP_DIRS = new Set(['.git', 'build', 'node_modules', '.vscode', '.pio', '__pycache__']);
const SKIP_FILES = /\.(bin|uf2|elf|hex|map)$/i;

/**
 * Bestehenden Sketch-Ordner als Kopie übernehmen (Original bleibt unverändert).
 * Eine vorhandene sketch.yaml (arduino-cli-Profil) wird zur Gerätedefinition.
 */
export async function importProject(src: string, opts: { name?: string } = {}, ctx?: Ctx) {
  const st = await fsp.stat(src).catch(() => null);
  if (!st?.isDirectory()) throw new UserError(`Ordner „${src}“ nicht gefunden`);
  const folder = path.basename(src);
  if (!(await exists(path.join(src, `${folder}.ino`)))) throw new UserError(`Im Ordner fehlt ${folder}.ino – kein Arduino-Sketch?`);
  const name = checkName(opts.name ?? folder.replace(/[^A-Za-z0-9_-]/g, '_'), 'Projektname');
  const dst = projectDir(name);
  if (await exists(dst)) throw new UserError(`Projekt „${name}“ gibt es schon`);
  ctx?.log(`Projekt kopieren: ${src} → ${name}`);
  await fsp.cp(src, dst, {
    recursive: true,
    filter: (s) => {
      const rel = path.relative(src, s);
      if (!rel) return true;
      const parts = rel.split(path.sep);
      if (parts.some((p) => SKIP_DIRS.has(p))) return false;
      if (rel === 'sketch.yaml' || rel === 'sketch.json') return false;
      return !SKIP_FILES.test(rel);
    },
  });
  if (name !== folder) await fsp.rename(path.join(dst, `${folder}.ino`), path.join(dst, `${name}.ino`));

  const notes: string[] = [];
  let device: string | undefined;
  const sy = path.join(src, 'sketch.yaml');
  if (await exists(sy)) {
    try {
      device = await deviceFromSketchYaml(await fsp.readFile(sy, 'utf8'), name, notes, ctx);
    } catch (e) {
      notes.push(`sketch.yaml nicht übernommen: ${(e as Error).message}`);
    }
  } else notes.push('Keine sketch.yaml – Gerät bitte von Hand anlegen (Board wählen).');
  for (const n of notes) ctx?.log(n);
  return { project: name, device, notes };
}

async function deviceFromSketchYaml(text: string, name: string, notes: string[], ctx?: Ctx) {
  type Prof = { fqbn?: string; platforms?: { platform: string; platform_index_url?: string }[]; libraries?: (string | { dir: string })[] };
  const y = YAML.parse(text) as { default_profile?: string; profiles?: Record<string, Prof> };
  const profName = y.default_profile ?? Object.keys(y.profiles ?? {})[0];
  const prof = profName ? y.profiles?.[profName] : undefined;
  if (!prof?.fqbn) throw new Error('kein Profil mit fqbn');
  const parts = prof.fqbn.split(':');
  const fqbn = parts.slice(0, 3).join(':');
  const options: Record<string, string> = {};
  for (const kv of (parts[3] ?? '').split(',').filter(Boolean)) {
    const [k, v] = kv.split('=');
    options[k] = v;
  }
  const plat = prof.platforms?.find((p) => p.platform.startsWith(parts.slice(0, 2).join(':')));
  const pm = plat && /^(\S+)\s+\(([^)]+)\)$/.exec(plat.platform.trim());
  if (!pm) throw new Error('Core-Version im Profil fehlt');
  const core = `${pm[1]}@${pm[2]}`;
  if (plat?.platform_index_url) {
    const s = await getSettings();
    if (!s.indexUrls.includes(plat.platform_index_url)) {
      s.indexUrls.push(plat.platform_index_url);
      await saveSettings(s);
      notes.push(`Paket-Index ergänzt: ${plat.platform_index_url}`);
    }
  }
  const libraries: LibSpec[] = [];
  for (const l of prof.libraries ?? []) {
    if (typeof l === 'string') {
      const m = /^(.+?)\s*\(([^)]+)\)$/.exec(l.trim());
      if (m) libraries.push(`${m[1]}@${m[2]}`);
      else notes.push(`Bibliothek „${l}“ ohne Version – bitte Version festlegen`);
    } else if (l?.dir) {
      const lib = await importLocal(path.resolve(l.dir), undefined, ctx);
      libraries.push({ local: lib.id });
      notes.push(`Eigene Bibliothek übernommen: ${lib.id} (Kopie von ${l.dir})`);
    }
  }
  const def: DeviceDef = { name, project: name, board: { core, fqbn, options }, libraries, ota: { method: 'espota', host: '', port: fqbn.startsWith('rp2040:') ? 2040 : undefined } };
  if (!def.ota!.port) delete def.ota!.port;
  await createDevice(def, ` Gerät ${name} – übernommen aus sketch.yaml (Profil ${profName})\n OTA: host eintragen; Passwort als  password: !secret name  (secrets.yaml)`);
  notes.push(`Gerät „${name}“ angelegt (Core ${core}). OTA-Adresse noch eintragen.`);
  return name;
}

export async function importProjectZip(buf: Buffer, name?: string, ctx?: Ctx) {
  const tmp = path.join(P.projects, `.upload-${Date.now()}`);
  await ensureDir(tmp);
  try {
    const zip = new AdmZip(buf);
    for (const e of zip.getEntries()) {
      if (!path.resolve(tmp, e.entryName).startsWith(path.resolve(tmp) + path.sep)) throw new UserError('ZIP enthält ungültige Pfade');
    }
    zip.extractAllTo(tmp, true);
    const find = async (d: string, depth: number): Promise<string | null> => {
      if (await exists(path.join(d, `${path.basename(d)}.ino`))) return d;
      if (depth > 2) return null;
      for (const e of await fsp.readdir(d, { withFileTypes: true })) if (e.isDirectory()) {
        const r = await find(path.join(d, e.name), depth + 1);
        if (r) return r;
      }
      return null;
    };
    let root = await find(tmp, 0);
    if (!root) {
      // ZIP ohne Sketch-Ordner: .ino direkt drin
      const inos = (await fsp.readdir(tmp)).filter((f) => f.endsWith('.ino'));
      if (inos.length !== 1) throw new UserError('Kein Sketch im ZIP gefunden (Ordner mit gleichnamiger .ino)');
      const n = inos[0].slice(0, -4);
      root = path.join(tmp, '_', n);
      await ensureDir(path.dirname(root));
      await fsp.mkdir(root);
      for (const f of await fsp.readdir(tmp)) if (f !== '_') await fsp.rename(path.join(tmp, f), path.join(root, f));
    }
    return await importProject(root, { name }, ctx);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}
