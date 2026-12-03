import fsp from 'node:fs/promises';
import path from 'node:path';
import { BUNDLED_DIR } from './blocks.js';
import { safeJoin, UserError } from './util.js';

/*
 * Beispiele der Geräte-Bibliothek (device-lib/Sketchyard/examples/<Id>/) als Projektvorlagen.
 * Ein Beispiel ist ein vollständiges Projekt: <Id>.ino, src/…, README.md und example.json
 * (Titel, Kategorie, Beschreibung, Hardware, passende Board-Familien, nötige Bausteine).
 * Ordner ohne example.json (z. B. „Basic“ für die Arduino-IDE) erscheinen nicht in der Galerie.
 */

export type BoardFamily = 'esp32' | 'esp8266' | 'rp2040' | 'avr';

export interface ExampleMeta {
  id: string;
  title: string;
  category: string;
  description: string;
  hardware: string[];
  boards: BoardFamily[];
  blocks: string[];
  order: number;
  files: string[];
}

const EX_DIR = () => path.join(BUNDLED_DIR, 'examples');
const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

/** Board-Familie aus dem FQBN (für den Filter der Galerie) */
export function boardFamily(fqbn: string): BoardFamily | null {
  const m = /^([^:]+):([^:]+):/.exec(fqbn);
  if (!m) return null;
  if (m[1] === 'esp32' || m[1] === 'esp8266' || m[1] === 'rp2040') return m[1];
  if (m[2] === 'avr') return 'avr';
  return null;
}

async function walk(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(dir, r)));
    else if (r !== 'example.json') out.push(r);
  }
  return out;
}

async function readMeta(id: string): Promise<ExampleMeta | null> {
  const dir = path.join(EX_DIR(), id);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await fsp.readFile(path.join(dir, 'example.json'), 'utf8'));
  } catch {
    return null;
  }
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const files = (await walk(dir)).sort((a, b) => (a === `${id}.ino` ? -1 : b === `${id}.ino` ? 1 : a.localeCompare(b)));
  return {
    id,
    title: String(raw.title ?? id),
    category: String(raw.category ?? 'Sonstiges'),
    description: String(raw.description ?? ''),
    hardware: arr(raw.hardware),
    boards: arr(raw.boards) as BoardFamily[],
    blocks: arr(raw.blocks),
    order: Number(raw.order ?? 999),
    files,
  };
}

export async function listExamples(): Promise<ExampleMeta[]> {
  const dirs = await fsp.readdir(EX_DIR(), { withFileTypes: true }).catch(() => []);
  const all = await Promise.all(dirs.filter((d) => d.isDirectory() && ID_RE.test(d.name)).map((d) => readMeta(d.name)));
  return all.filter((m): m is ExampleMeta => !!m).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export async function getExample(id: string): Promise<ExampleMeta> {
  const m = ID_RE.test(id) ? await readMeta(id) : null;
  if (!m) throw new UserError(`Beispiel „${id}“ gibt es nicht`);
  return m;
}

/** Inhalt einer Datei des Beispiels (Vorschau in der Galerie) */
export async function exampleFile(id: string, rel: string): Promise<string> {
  const m = await getExample(id);
  if (!m.files.includes(rel)) throw new UserError(`„${rel}“ gehört nicht zum Beispiel`);
  return fsp.readFile(safeJoin(path.join(EX_DIR(), id), rel), 'utf8');
}

/** Passt das Beispiel zum Board? Fehlermeldung oder null */
export function exampleBoardProblem(m: ExampleMeta, fqbn: string): string | null {
  const fam = boardFamily(fqbn);
  if (fam && m.boards.includes(fam)) return null;
  const names: Record<string, string> = { esp32: 'ESP32', esp8266: 'ESP8266', rp2040: 'Pico (RP2040/RP2350)', avr: 'AVR (Uno, Nano, Mega)' };
  return `Das Beispiel „${m.title}“ läuft auf ${m.boards.map((b) => names[b] ?? b).join(', ')} – nicht auf diesem Board`;
}

/** Dateien ins neue Projekt kopieren; die Hauptdatei heißt danach wie das Projekt. */
export async function copyExample(m: ExampleMeta, dir: string, name: string) {
  const src = path.join(EX_DIR(), m.id);
  for (const rel of m.files) {
    const to = rel === `${m.id}.ino` ? `${name}.ino` : rel;
    const target = safeJoin(dir, to);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(path.join(src, rel), target);
  }
}
