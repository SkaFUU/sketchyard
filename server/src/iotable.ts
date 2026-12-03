import fsp from 'node:fs/promises';
import path from 'node:path';
import { blocksSupported, bundledVersion } from './blocks.js';
import { boardChip, ensureCoreDefs } from './packages.js';
import { projectDir, type DeviceDef } from './store.js';
import { boardPins, checkIo, ioHeader, ioLibs, usedBuses, type BoardPins, type IoContext, type IoIssue, type IoItem } from './io.js';
import { exists, UserError } from './util.js';
import type { Ctx } from './jobs.js';

/** Ab dieser Version hat die Geräte-Bibliothek die Pin-Tabelle (SketchyardIO.h). */
export const IO_MIN_LIB = '0.6.0';
const verLess = (a: string, b: string) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};

async function projectSources(project: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string, depth: number) => {
    if (depth > 4) return;
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith('.') || e.name === 'build') continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f, depth + 1);
      else if (/\.(ino|h|hpp|c|cpp)$/i.test(e.name)) out.push(await fsp.readFile(f, 'utf8').catch(() => ''));
    }
  };
  const dir = projectDir(project);
  if (await exists(dir)) await walk(dir, 0);
  return out;
}

/**
 * Sensor-Bibliotheken, die dem Gerät noch fehlen (name@version). Eine schon eingetragene Bibliothek
 * gleichen Namens bleibt in ihrer Version (das Gerät legt sie fest).
 */
export function missingIoLibs(def: DeviceDef, items: IoItem[] = def.io ?? []): string[] {
  const have = new Set((def.libraries ?? []).filter((s): s is string => typeof s === 'string').map((s) => s.slice(0, s.lastIndexOf('@'))));
  return ioLibs(items).filter((l) => !have.has(l.slice(0, l.lastIndexOf('@'))));
}

/** Pins des Boards (null = keine Pin-Daten für diesen Chip). Lädt bei Bedarf boards.txt des Cores. */
export async function devicePins(def: DeviceDef, ctx?: Ctx): Promise<{ chip: string; board: BoardPins | null }> {
  await ensureCoreDefs(def.board.core, ctx);
  const chip = await boardChip(def);
  return { chip, board: boardPins(chip, def.board.fqbn.split(':')[2]) };
}

export async function ioContext(def: DeviceDef, ctx?: Ctx): Promise<IoContext & { chip: string }> {
  const { chip, board } = await devicePins(def, ctx);
  const n = def.sketchyard?.network;
  return {
    chip,
    board,
    ethernetCs: n?.type === 'ethernet' ? (n.cs ?? 17) : undefined,
    wifi: n?.type === 'wifi' || (!n && /^esp/.test(def.board.fqbn)),
    ha: !!def.sketchyard?.ha,
    buses: usedBuses(await projectSources(def.project)),
  };
}

export async function ioIssues(def: DeviceDef, ctx?: Ctx): Promise<IoIssue[]> {
  const issues = checkIo(def.io ?? [], await ioContext(def, ctx));
  if ((def.io ?? []).length && blocksSupported(def.board.fqbn) && def.sketchyard && verLess(String(def.sketchyard.version ?? (await bundledVersion())), IO_MIN_LIB))
    issues.push({ row: -1, level: 'error', code: 'libversion', text: `Die Pin-Tabelle braucht die Geräte-Bibliothek ab ${IO_MIN_LIB} – im Reiter Bausteine aktualisieren` });
  return issues;
}

/**
 * Für den Build: Tabelle prüfen (Fehler stoppen, Warnungen ins Log) und sketchyard_io.h erzeugen.
 * Gibt den Inhalt zurück ('' ohne Tabelle) und ob die Geräte-Bibliothek gebraucht wird.
 */
export async function ioForBuild(def: DeviceDef, ctx?: Ctx): Promise<{ header: string; needsLib: boolean }> {
  const items = def.io ?? [];
  if (!items.length) return { header: '', needsLib: false };
  const issues = await ioIssues(def, ctx);
  const rowName = (r: number) => (r >= 0 ? `${items[r].name}: ` : '');
  for (const w of issues.filter((i) => i.level === 'warn')) ctx?.log(`Pin-Tabelle – Hinweis: ${rowName(w.row)}${w.text}`);
  const errs = issues.filter((i) => i.level === 'error');
  if (errs.length) throw new UserError(`Pin-Tabelle: ${errs.map((e) => rowName(e.row) + e.text).join(' · ')}`);
  const withLib = blocksSupported(def.board.fqbn);
  const { board } = await devicePins(def);
  ctx?.log(`Pin-Tabelle: ${items.length} Einträge (${board?.title ?? '?'})`);
  return { header: ioHeader(def, items, { withLib, ha: !!def.sketchyard?.ha, boardTitle: board?.title, family: board?.family }), needsLib: withLib };
}
