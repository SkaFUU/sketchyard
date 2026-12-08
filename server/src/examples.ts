// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BUNDLED_DIR } from './blocks.js';
import type { IoItem } from './io.js';
import { safeJoin, UserError } from './util.js';
import { curLang, tr } from './i18n.js';

/*
 * Beispiele der Geräte-Bibliothek (device-lib/Sketchyard/examples/<Id>/) als Projektvorlagen.
 * Ein Beispiel ist ein vollständiges Projekt: <Id>.ino, src/…, README.md (+ README.de.md) und example.json
 * (Titel, Kategorie, Beschreibung, Hardware, passende Board-Familien, nötige Bausteine).
 * Texte der Galerie auf Englisch; "de": { title, category, description, hardware } für Deutsch.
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
  /** Bibliotheken (name@version), die das Gerät beim Anlegen bekommt (z. B. Ethernet auf dem Mega) */
  libraries: string[];
  /** Nur diese Boards (FQBN-Anfang, z. B. arduino:avr:mega) – leer: alle Boards der Familien */
  only: string[];
  order: number;
  files: string[];
  /**
   * Pin-Tabelle des Beispiels (optional). pin/pin2 je Pin-Familie: { esp32: 26, esp32c3: 4,
   * esp8266: 13, rp2040: 6 } – rp2350 nimmt rp2040, wenn es keinen eigenen Eintrag gibt.
   */
  io?: ExampleIoRow[];
}

type PinByFamily = number | Record<string, number>;
export type ExampleIoRow = Omit<IoItem, 'pin' | 'pin2' | 'pins'> & { pin: PinByFamily; pin2?: PinByFamily; pins?: Record<string, PinByFamily> };

const EX_DIR = () => path.join(BUNDLED_DIR, 'examples');
const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

/** Bis 0.6.x hießen die Beispiele deutsch – Projekte merken sich die alte Kennung. */
const OLD_IDS: Record<string, string> = {
  AllesDemo: 'AllFeatures',
  FuellstandAnalog: 'AnalogLevel',
  Gewaechshaus: 'Greenhouses',
  Grundgeruest: 'Skeleton',
  ImpulsZaehler: 'PulseCounter',
  KlimaSensoren: 'ClimateSensors',
  ParameterHA: 'ParametersHA',
  PwmLicht: 'PwmLight',
  RelaisHA: 'RelayHA',
  RolloHA: 'ShutterHA',
  Schrittkette: 'StepSequence',
  TasterHA: 'ButtonHA',
  Zeitschaltuhr: 'TimerSwitch',
};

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
  id = OLD_IDS[id] ?? id;
  const dir = path.join(EX_DIR(), id);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await fsp.readFile(path.join(dir, 'example.json'), 'utf8'));
  } catch {
    return null;
  }
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  const de = curLang() === 'de' && raw.de && typeof raw.de === 'object' ? (raw.de as Record<string, unknown>) : {};
  const files = (await walk(dir)).sort((a, b) => (a === `${id}.ino` ? -1 : b === `${id}.ino` ? 1 : a.localeCompare(b)));
  return {
    id,
    title: String(de.title ?? raw.title ?? id),
    category: String(de.category ?? raw.category ?? 'Other'),
    description: String(de.description ?? raw.description ?? ''),
    hardware: arr(de.hardware ?? raw.hardware),
    boards: arr(raw.boards) as BoardFamily[],
    blocks: arr(raw.blocks),
    libraries: arr(raw.libraries),
    only: arr(raw.only),
    order: Number(raw.order ?? 999),
    files,
    ...(Array.isArray(raw.io) ? { io: raw.io as ExampleIoRow[] } : {}),
  };
}

/**
 * Pin-Tabelle des Beispiels für eine Pin-Familie (esp32, esp32c3, esp8266, rp2040, rp2350).
 * null = das Beispiel hat für diese Familie keine Pins.
 */
export function exampleIo(m: ExampleMeta, family: string): IoItem[] | null {
  if (!m.io) return [];
  const pick = (p: PinByFamily | undefined): number | undefined | null => {
    if (p === undefined) return undefined;
    if (typeof p === 'number') return p;
    const v = p[family] ?? (family === 'rp2350' ? p.rp2040 : undefined);
    return typeof v === 'number' ? v : null;
  };
  const out: IoItem[] = [];
  for (const r of m.io) {
    const pin = pick(r.pin);
    const pin2 = pick(r.pin2);
    if (pin === null || pin === undefined || pin2 === null) return null;
    // Zusatz-Pins (z. B. pins.busy) je Familie; fehlt einer für die Familie, bleibt er weg (sie sind optional)
    const { pins: extra, ...rest } = r;
    const pins = Object.fromEntries(Object.entries(extra ?? {}).flatMap(([k, v]) => { const n = pick(v); return typeof n === 'number' ? [[k, n]] : []; }));
    out.push({ ...rest, pin, ...(pin2 !== undefined ? { pin2 } : {}), ...(Object.keys(pins).length ? { pins } : {}) } as IoItem);
  }
  return out;
}

export async function listExamples(): Promise<ExampleMeta[]> {
  const dirs = await fsp.readdir(EX_DIR(), { withFileTypes: true }).catch(() => []);
  const all = await Promise.all(dirs.filter((d) => d.isDirectory() && ID_RE.test(d.name)).map((d) => readMeta(d.name)));
  return all.filter((m): m is ExampleMeta => !!m).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export async function getExample(id: string): Promise<ExampleMeta> {
  const m = ID_RE.test(id) ? await readMeta(id) : null;
  if (!m) throw new UserError(tr('Example “{id}” does not exist', { id }));
  return m;
}

/** Inhalt einer Datei des Beispiels (Vorschau in der Galerie) */
export async function exampleFile(id: string, rel: string): Promise<string> {
  const m = await getExample(id);
  if (!m.files.includes(rel)) throw new UserError(tr('“{file}” does not belong to the example', { file: rel }));
  return fsp.readFile(safeJoin(path.join(EX_DIR(), id), rel), 'utf8');
}

/** Passt das Beispiel zum Board? Fehlermeldung oder null */
export function exampleBoardProblem(m: ExampleMeta, fqbn: string): string | null {
  const fam = boardFamily(fqbn);
  if (fam && m.boards.includes(fam) && m.only.length && !m.only.some((o) => fqbn === o || fqbn.startsWith(`${o}:`)))
    return tr('The example “{title}” needs {list} – not this board', { title: m.title, list: m.only.join(` ${tr('or')} `) });
  if (fam && m.boards.includes(fam)) return null;
  const names: Record<string, string> = { esp32: 'ESP32', esp8266: 'ESP8266', rp2040: 'Pico (RP2040/RP2350)', avr: 'AVR (Uno, Nano, Mega)' };
  return tr('The example “{title}” runs on {list} – not on this board', { title: m.title, list: m.boards.map((b) => names[b] ?? b).join(', ') });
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
  // Herkunft merken: ein später dazukommendes Gerät bekommt Pin-Tabelle, Bibliotheken und Bausteine
  // des Beispiels (Projekt über die Projektseite angelegt, Gerät erst danach)
  await fsp.writeFile(path.join(dir, EXAMPLE_MARK), `${m.id}\n`);
}

/** Datei im Projekt: aus welchem Beispiel es entstand (in der Dateiliste ausgeblendet). */
export const EXAMPLE_MARK = '.sketchyard-beispiel';

/** Beispiel, aus dem das Projekt entstand (oder undefined). */
export async function projectExample(dir: string): Promise<ExampleMeta | undefined> {
  const id = (await fsp.readFile(path.join(dir, EXAMPLE_MARK), 'utf8').catch(() => '')).trim();
  return id ? await getExample(id).catch(() => undefined) : undefined;
}
