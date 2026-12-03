import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { KEEP_FIRMWARE, P } from './config.js';
import { cli } from './cli.js';
import { hexToBin } from './httpota.js';
import { blockDefines, bundledVersion, ensureLibrary, hasBlocks } from './blocks.js';
import { ioForBuild, missingIoLibs, projectSources } from './iotable.js';
import { jobs, type Ctx, type Job } from './jobs.js';
import { resolveLibs } from './libraries.js';
import { ensureCoreDefs, indexUrlFor, knownBadFor, parseCore, prepareToolset } from './packages.js';
import { getState, installedOf, loadDevice, projectDir, resolveSecrets, updateState, type DeviceDef } from './store.js';
import { ensureDir, exists, hashFile, readJson, stamp, UserError, writeIfChanged, writeJson } from './util.js';

export interface Diagnostic {
  file: string;
  line: number;
  col?: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
}

export interface FirmwareMeta {
  id: string;
  device: string;
  project: string;
  version?: string;
  core: string;
  fqbn: string;
  flashBytes?: number;
  flashMax?: number;
  ramBytes?: number;
  /** Größe der übertragenen Datei (.bin), für OTA-Prüfungen */
  binBytes?: number;
  builtAt: string;
  files: string[];
  sha256: string;
  md5: string;
}

export const fqbnFull = (d: DeviceDef) => {
  const opts = Object.entries(d.board.options ?? {}).map(([k, v]) => `${k}=${v}`);
  return opts.length ? `${d.board.fqbn}:${opts.join(',')}` : d.board.fqbn;
};

const stageRoot = (dev: string) => path.join(P.builds, dev);
export const firmwareDir = (dev: string) => path.join(P.firmware, dev);

/** Projekt in den Build-Ordner des Geräts spiegeln (nur geänderte Dateien, Zeitstempel bleiben). */
async function mirror(src: string, dst: string, keep: Set<string>) {
  await ensureDir(dst);
  const seen = new Set<string>();
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'build' || e.name === 'sketch.yaml' || e.name === 'sketch.json') continue;
    seen.add(e.name);
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) await mirror(s, d, new Set());
    else if (e.isFile()) {
      const ss = await fsp.stat(s);
      const ds = await fsp.stat(d).catch(() => null);
      if (!ds || ds.size !== ss.size || Math.abs(ds.mtimeMs - ss.mtimeMs) > 1) await fsp.cp(s, d, { preserveTimestamps: true });
    }
  }
  for (const e of await fsp.readdir(dst, { withFileTypes: true })) {
    if (!seen.has(e.name) && !keep.has(e.name)) await fsp.rm(path.join(dst, e.name), { recursive: true, force: true });
  }
}

/** 32-Bit-Kennung aus den Projektdateien (ohne erzeugte) und weiteren Angaben. */
async function firmwareId(sketch: string, parts: string[]): Promise<number> {
  const h = createHash('sha256');
  for (const p of parts) h.update(p).update('\0');
  const walk = async (d: string, rel: string) => {
    for (const e of (await fsp.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!rel && ['sketch.yaml', 'sketchyard_config.h', 'sketchyard_io.h'].includes(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f, `${rel}${e.name}/`);
      else if (e.isFile()) h.update(`${rel}${e.name}\0`).update(await fsp.readFile(f));
    }
  };
  await walk(sketch, '');
  return parseInt(h.digest('hex').slice(0, 8), 16);
}

function cString(v: string) {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

export function configHeader(def: DeviceDef, defines: Record<string, unknown>, withIo = false): string {
  const lines = [
    '// Automatisch von Sketchyard erzeugt – nicht von Hand ändern.',
    '// Werte stammen aus der Gerätedefinition (defines:).',
    '#pragma once',
    '#define SKETCHYARD 1',
    `#define SKETCHYARD_DEVICE ${cString(def.name)}`,
  ];
  for (const [k, v] of Object.entries(defines)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new UserError(`define „${k}“ ist kein gültiger C-Name`);
    const val = typeof v === 'string' ? cString(v) : typeof v === 'boolean' ? (v ? '1' : '0') : v === null || v === undefined ? '' : String(v);
    lines.push(`#define ${k} ${val}`);
  }
  // Pin-Tabelle (io.NAME) – Pfad relativ zu dieser Datei, klappt auch aus src/ über ../sketchyard_config.h
  if (withIo) lines.push('#include "sketchyard_io.h"');
  return lines.join('\n') + '\n';
}

export function profileYaml(def: DeviceDef, libs: { line: string }[]): string {
  const { packager, arch, version } = parseCore(def.board.core);
  const out = [
    '# Automatisch von Sketchyard erzeugt',
    'profiles:',
    '  sketchyard:',
    `    fqbn: ${fqbnFull(def)}`,
    '    platforms:',
    `      - platform: ${packager}:${arch} (${version})`,
    `        platform_index_url: ${indexUrlFor(def.board.core)}`,
  ];
  if (libs.length) {
    out.push('    libraries:');
    for (const l of libs) out.push(`      - ${l.line}`);
  }
  out.push('default_profile: sketchyard', '');
  return out.join('\n');
}

/** Gerät für den Build vorbereiten: Projekt spiegeln, sketch.yaml und sketchyard_config.h erzeugen. */
export async function stage(def: DeviceDef, ctx?: Ctx) {
  const src = projectDir(def.project);
  if (!(await exists(path.join(src, `${def.project}.ino`)))) throw new UserError(`Projekt „${def.project}“ hat keine ${def.project}.ino`);
  const sketch = path.join(stageRoot(def.name), 'sketch', def.project);
  const generated = new Set(['sketch.yaml', 'sketchyard_config.h', 'sketchyard_io.h']);
  await mirror(src, sketch, generated);
  // Pin-Tabelle zuerst: Fehler (falscher Pin, doppelt …) stoppen vor dem Kompilieren
  const io = await ioForBuild(def, ctx);
  // Nur die defines brauchen Secrets – ein fehlendes OTA-Passwort soll den Build nicht stoppen
  const defines = await resolveSecrets((def.defines ?? {}) as Record<string, unknown>);
  // OTA-Passwort/-Port aus der Definition, damit der Sketch dasselbe verwendet wie das Flashen
  const otaPw = await resolveSecrets({ p: def.ota?.password }).then((r) => r.p, () => undefined);
  const extra: Record<string, unknown> = {};
  if (otaPw !== undefined && otaPw !== null && otaPw !== '') extra.SKETCHYARD_OTA_PASSWORD = String(otaPw);
  if (def.ota?.port) extra.SKETCHYARD_OTA_PORT = def.ota.port;
  // Bausteine: SY_*-Werte und die Geräte-Bibliothek in der festen Version des Geräts
  Object.assign(extra, await blockDefines(def));
  let libDef = def;
  if (hasBlocks(def)) {
    const id = await ensureLibrary(String(def.sketchyard!.version ?? (await bundledVersion())));
    libDef = { ...def, libraries: [...(def.libraries ?? []), { local: id }] };
    ctx?.log(`Bausteine: ${['network', 'ota', 'status', 'logs', 'ha'].filter((k) => def.sketchyard![k as 'ota']).join(', ')} (Bibliothek ${id})`);
  } else if (io.needsLib) {
    // Pin-Tabelle ohne Bausteine: Bibliothek nur für io.* (kein Netzwerk, kein OTA-Fenster)
    const id = await ensureLibrary(String(def.sketchyard?.version ?? (await bundledVersion())));
    libDef = { ...def, libraries: [...(def.libraries ?? []), { local: id }] };
    extra.SY_OTA = 0;
    ctx?.log(`Pin-Tabelle ohne Bausteine: io.begin() in setup() und io.loop() in loop() aufrufen (Bibliothek ${id})`);
  } else if (!(def.libraries ?? []).some((l) => typeof l === 'object' && 'local' in l && /^Sketchyard@/.test(l.local))) {
    // Ohne Bausteine, aber der Code bindet Teile der Geräte-Bibliothek ein (SketchyardHA.h auf dem
    // Mega, SketchyardPLC.h …) → Bibliothek in der mitgelieferten Version dazu
    const code = (await projectSources(def.project)).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');  // ohne Kommentare
    const inc = /^\s*#\s*include\s*[<"](Sketchyard\w*\.h)[>"]/m.exec(code);
    if (inc) {
      const id = await ensureLibrary(String(def.sketchyard?.version ?? (await bundledVersion())));
      libDef = { ...def, libraries: [...(def.libraries ?? []), { local: id }] };
      extra.SY_OTA = 0;
      ctx?.log(`Geräte-Bibliothek ohne Bausteine (${inc[1]}): ${id}`);
    }
  }
  // Sensoren der Pin-Tabelle: fehlende Bibliotheken (Definition von Hand geändert) für diesen Build dazu
  const ioMiss = missingIoLibs(def);
  if (ioMiss.length) {
    libDef = { ...libDef, libraries: [...(libDef.libraries ?? []), ...ioMiss] };
    ctx?.log(`Pin-Tabelle: Sensor-Bibliotheken ergänzt (nur für diesen Build, beim Speichern der Tabelle werden sie eingetragen): ${ioMiss.join(', ')}`);
  }
  const libs = await resolveLibs(libDef, ctx);
  // Kennung der Firmware: Reset-fester RAM (Zähler, Safe-Mode-Merker) gilt nur für dieselbe Firmware –
  // nach einem Update kommen Zähler aus dem Flash, ein Safe-Mode-Befehl ist vergessen.
  // Fester Hash über alles, was die Firmware bestimmt – gleiche Quellen = gleiche Kennung, kein Neubau.
  if (libs.some((l) => /^local: Sketchyard@/.test(l.label))) extra.SY_FW_ID = await firmwareId(sketch, [def.board.core, fqbnFull(def), io.header, JSON.stringify(defines), JSON.stringify(extra), ...libs.map((l) => l.line)]);
  await writeIfChanged(path.join(sketch, 'sketch.yaml'), profileYaml(def, libs));
  await writeIfChanged(path.join(sketch, 'sketchyard_io.h'), io.header || '// Keine Pin-Tabelle\n#pragma once\n');
  await writeIfChanged(path.join(sketch, 'sketchyard_config.h'), configHeader(def, { ...extra, ...defines }, !!io.header));
  return { sketch, buildPath: path.join(stageRoot(def.name), 'cache'), libs };
}

const DIAG = /^(.*?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.*)$/;

export function startBuild(device: string): Job {
  return jobs.start('build', `Build ${device}`, { device, lock: ['cli'] }, async (ctx) => {
    const def = await loadDevice(device);
    const bad = knownBadFor(def.board.core);
    if (bad) ctx.log(`WARNUNG: ${def.board.core} ist als problematisch bekannt – ${bad}`);
    ctx.log(`Gerät ${def.name}: Projekt ${def.project}, ${fqbnFull(def)} (Core ${def.board.core})`);
    if (def.board.fqbn.startsWith('rp2040:') && /_0$/.test(def.board.options?.flash ?? ''))
      ctx.log('WARNUNG: Flash-Option ohne Dateisystem – mit dieser Firmware kann das Gerät danach kein OTA mehr. Flashen wird gesperrt.');
    await ensureCoreDefs(def.board.core, ctx);
    await prepareToolset(def, ctx);
    const { sketch, buildPath, libs } = await stage(def, ctx);
    if (libs.length) ctx.log(`Bibliotheken: ${libs.map((l) => l.label).join(', ')}`);
    const diags: Diagnostic[] = [];
    let flashBytes: number | undefined;
    let flashMax: number | undefined;
    let ramBytes: number | undefined;
    const prefix = path.resolve(sketch) + path.sep;
    const toProject = (f: string) => {
      const abs = path.resolve(f);
      if (abs.startsWith(prefix)) return abs.slice(prefix.length).split(path.sep).join('/');
      return f;
    };
    ctx.log('Kompilieren …');
    const t0 = Date.now();
    const r = await cli(['compile', '--profile', 'sketchyard', '--build-path', buildPath, '--jobs', '0', '--warnings', 'default', sketch], {
      onLine: (line) => {
        // Download-Fortschritt von arduino-cli nicht zeilenweise ins Log
        const dl = /^(.+?)\s+([\d.]+ [KMG]?i?B) \/ ([\d.]+ [KMG]?i?B)\s+([\d.]+)%/.exec(line);
        if (dl) {
          ctx.progress(Number(dl[4]), 100, dl[1]);
          return;
        }
        const m = DIAG.exec(line);
        if (m && !line.startsWith('In file included')) {
          const sev = m[4] === 'warning' ? 'warning' : m[4] === 'note' ? 'note' : 'error';
          const file = toProject(m[1]);
          diags.push({ file, line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined, severity: sev, message: m[5] });
          ctx.log(`${file}:${m[2]}${m[3] ? ':' + m[3] : ''}: ${m[4]}: ${m[5]}`);
          return;
        }
        const s = /Sketch uses (\d+) bytes .*Maximum is (\d+) bytes/.exec(line);
        if (s) {
          flashBytes = Number(s[1]);
          flashMax = Number(s[2]);
        }
        const g = /Global variables use (\d+) bytes/.exec(line);
        if (g) ramBytes = Number(g[1]);
        // ESP8266 meldet die Größen in eigenem Format
        const ef = /Code in flash.*used (\d+) \/ (\d+) bytes/.exec(line);
        if (ef && flashBytes === undefined) {
          flashBytes = Number(ef[1]);
          flashMax = Number(ef[2]);
        }
        const er = /Variables and constants in RAM.*used (\d+) \//.exec(line);
        if (er && ramBytes === undefined) ramBytes = Number(er[1]);
        ctx.log(line.split(prefix).join(''));
      },
    });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (r.code !== 0) {
      const out = r.out + r.err;
      if (out.includes('{runtime.tools.')) ctx.log('HINWEIS: Ein Werkzeug fehlt. In der Gerätedefinition „board: all_tools: true“ setzen und neu bauen.');
      // Code nutzt io.*, das Gerät hat aber keine Pin-Tabelle → verständlicher als der Compiler-Fehler
      const noIo = !def.io?.length && diags.some((d) => d.severity === 'error' && /'io' (was not declared|has not been declared)/.test(d.message));
      const hint = noIo ? ' – der Code nutzt io.… (Pin-Tabelle), dieses Gerät hat aber keine. Im Reiter „E/A“ die Pins eintragen (Namen wie im Code)' : '';
      if (noIo) ctx.log(`HINWEIS: D${hint.slice(4)}`);
      await updateState(device, (s) => (s.lastBuild = { id: '', at: Date.now(), ok: false, version: String(def.defines?.FW_VERSION ?? '') || undefined }));
      const err = new Error(`Build fehlgeschlagen nach ${secs} s${diags.filter((d) => d.severity === 'error').length ? ` (${diags.filter((d) => d.severity === 'error').length} Fehler)` : ''}${hint}`);
      ctx.job.result = { diags };
      throw Object.assign(err, { diags });
    }
    ctx.log(`Fertig in ${secs} s`);
    const meta = await saveFirmware(def, buildPath, { flashBytes, flashMax, ramBytes });
    ctx.log(`Firmware ${meta.id} gespeichert${meta.version ? ` (Version ${meta.version})` : ''}: ${meta.files.join(', ')}`);
    await updateState(device, (s) => (s.lastBuild = { id: meta.id, at: Date.now(), ok: true, version: meta.version }));
    return { diags, firmware: meta };
  });
}

async function saveFirmware(def: DeviceDef, buildPath: string, size: { flashBytes?: number; flashMax?: number; ramBytes?: number }): Promise<FirmwareMeta> {
  const id = stamp();
  const dir = path.join(firmwareDir(def.name), id);
  await ensureDir(dir);
  const base = `${def.project}.ino`;
  const files: string[] = [];
  for (const ext of ['bin', 'uf2', 'hex', 'elf']) {
    const f = path.join(buildPath, `${base}.${ext}`);
    if (await exists(f)) {
      await fsp.copyFile(f, path.join(dir, `firmware.${ext}`));
      files.push(`firmware.${ext}`);
    }
  }
  // ESP32: Bootloader/Partitionen für die Erstinstallation
  for (const extra of [`${base}.bootloader.bin`, `${base}.partitions.bin`, `${base}.merged.bin`]) {
    const f = path.join(buildPath, extra);
    if (await exists(f)) {
      await fsp.copyFile(f, path.join(dir, extra.replace(base, 'firmware')));
      files.push(extra.replace(base, 'firmware'));
    }
  }
  if (!files.includes('firmware.bin') && !files.includes('firmware.hex')) throw new Error('Build lieferte keine .bin/.hex');
  // AVR liefert nur .hex – für OTA (ArduinoOTA/JAndrassy) wird die .bin gebraucht
  if (!files.includes('firmware.bin')) {
    await fsp.writeFile(path.join(dir, 'firmware.bin'), hexToBin(await fsp.readFile(path.join(dir, 'firmware.hex'), 'utf8')));
    files.push('firmware.bin');
  }
  const main = path.join(dir, files.includes('firmware.bin') ? 'firmware.bin' : 'firmware.hex');
  const meta: FirmwareMeta = {
    id,
    device: def.name,
    project: def.project,
    version: def.defines?.FW_VERSION !== undefined ? String(def.defines.FW_VERSION) : undefined,
    core: def.board.core,
    fqbn: fqbnFull(def),
    ...size,
    binBytes: (await fsp.stat(main)).size,
    builtAt: new Date().toISOString(),
    files,
    sha256: await hashFile(main),
    md5: await hashFile(main, 'md5'),
  };
  await writeJson(path.join(dir, 'meta.json'), meta);
  await pruneFirmware(def.name);
  return meta;
}

export async function listFirmware(device: string): Promise<FirmwareMeta[]> {
  const dir = firmwareDir(device);
  if (!(await exists(dir))) return [];
  const out: FirmwareMeta[] = [];
  for (const e of await fsp.readdir(dir)) {
    const m = await readJson<FirmwareMeta | null>(path.join(dir, e, 'meta.json'), null);
    if (m) out.push(m);
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}

/** Die letzten Stände behalten; der zuletzt geflashte bleibt immer (zum Zurückgehen). */
async function pruneFirmware(device: string) {
  const list = await listFirmware(device);
  const flashed = installedOf((await getState())[device])?.id;
  let kept = 0;
  for (const f of list) {
    if (kept < KEEP_FIRMWARE || f.id === flashed) {
      kept++;
      continue;
    }
    await fsp.rm(path.join(firmwareDir(device), f.id), { recursive: true, force: true });
  }
}
