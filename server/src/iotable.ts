// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { blocksSupported, bundledVersion } from './blocks.js';
import { boardChip, ensureCoreDefs } from './packages.js';
import { projectDir, type DeviceDef } from './store.js';
import { boardPins, checkIo, ioHeader, ioLibs, rowHasSensor, rowPins, usedBuses, type BoardPins, type IoContext, type IoIssue, type IoItem } from './io.js';
import { exists, UserError } from './util.js';
import { MODULES, onModulesChanged } from './modules.js';
import { getProfile, type Profile } from './profiles.js';
import { curLang, tr } from './i18n.js';
import type { Ctx } from './jobs.js';

/** Ab dieser Version hat die Geräte-Bibliothek die Pin-Tabelle (SketchyardIO.h). */
export const IO_MIN_LIB = '0.6.0';
/** Ab dieser Version kann eine Analog-Zeile in mV lesen (SyAnalog::setMillivolts, ESP32). */
export const ANALOG_MV_MIN_LIB = '0.16.0';
/** A33: Totband/Mindestabstand je Wert (HaSensor::setDeadband/setMinInterval). */
export const HA_SEND_LIMIT_MIN_LIB = '0.20.0';
const verLess = (a: string, b: string) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};

/** Quelltexte des Projekts (.ino/.h/.cpp …), ohne build/ und versteckte Ordner. */
export async function projectSources(project: string): Promise<string[]> {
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

/** Haupt-Header der Sensor-Bibliotheken (Manifeste libs[].header) – bindet der eigene Code einen ein, bleibt sie stehen. */
export const LIB_HEADER: Record<string, string> = {};
const refreshHeaders = () => {
  for (const k of Object.keys(LIB_HEADER)) delete LIB_HEADER[k];
  for (const m of MODULES) for (const l of m.libs ?? []) if (l.header) LIB_HEADER[l.lib.slice(0, l.lib.lastIndexOf('@'))] = l.header;
};
refreshHeaders();
onModulesChanged(refreshHeaders);

/**
 * Sensor-Bibliotheken, die nach dem Ändern der Tabelle niemand mehr braucht: nur genau die von der
 * Tabelle eingetragene Version, und nur wenn der eigene Code den Header nicht einbindet.
 */
export async function unusedIoLibs(def: DeviceDef, oldItems: IoItem[], newItems: IoItem[]): Promise<string[]> {
  const still = new Set(ioLibs(newItems));
  const cand = ioLibs(oldItems).filter((l) => !still.has(l) && (def.libraries ?? []).includes(l));
  if (!cand.length) return [];
  const code = (await projectSources(def.project)).join('\n');
  return cand.filter((l) => {
    const h = LIB_HEADER[l.slice(0, l.lastIndexOf('@'))];
    return !h || !new RegExp(`#\\s*include\\s*[<"]${h.replace('.', '\\.')}[>"]`).test(code);
  });
}

/** Pins des Boards (null = keine Pin-Daten für diesen Chip). Lädt bei Bedarf boards.txt des Cores. */
export async function devicePins(def: DeviceDef, ctx?: Ctx): Promise<{ chip: string; board: BoardPins | null }> {
  await ensureCoreDefs(def.board.core, ctx);
  const chip = await boardChip(def);
  const prof = getProfile(def.profile);
  const board = boardPins(chip, def.board.fqbn.split(':')[2], def.board.options ?? {}, prof?.layout);
  if (board && prof) applyProfilePins(board, prof);
  return { chip, board };
}

/** Hardware-Profil auf die Board-Pins: fest verbaute und nicht herausgeführte Pins zeigen (Auswahl, Bild),
 *  eigene Pin-Hinweise ersetzen die des Chips (Strapping-Hinweis, sonst Warnung). */
export function applyProfilePins(board: BoardPins, prof: Profile) {
  for (const p of board.pins) {
    if (prof.fixed[p.gpio]) p.fixed = prof.fixed[p.gpio];
    if (prof.absent[p.gpio]) p.absent = prof.absent[p.gpio];
    const note = prof.notes[p.gpio];
    if (note) {
      if (p.strap) p.strap = note;
      else p.warn = note;
    }
  }
}

/** sources: Quelltexte statt die des Projekts (Vorschau des Assistenten, Projekt gibt es noch nicht) */
export async function ioContext(def: DeviceDef, ctx?: Ctx, sources?: string[]): Promise<IoContext & { chip: string }> {
  const { chip, board } = await devicePins(def, ctx);
  const n = def.sketchyard?.network;
  const prof = getProfile(def.profile);
  return {
    // alle Pins der Profil-Zeilen (auch Zusatz-Pins wie Display-DC), je mit der Art der Zeile
    ...(prof ? { fixed: prof.fixed, absent: prof.absent, profileRows: prof.io.flatMap((r) => rowPins(r).map((x) => ({ pin: x.gpio, type: r.type }))) } : {}),
    chip,
    board,
    // LAN8720 (WT32-ETH01) hängt nicht am SPI: seine Pins sperrt das Board-Profil
    ethernetCs: n?.type === 'ethernet' && n.chip !== 'lan8720' ? (n.cs ?? 17) : undefined,
    wifi: n?.type === 'wifi' || (!n && /^esp/.test(def.board.fqbn)),
    // Netz aus dem Baustein network (nicht die ESP-Vermutung oben: die gilt für ADC2, wenn der Sketch selbst WLAN nutzt)
    net: !!n && !def.sketchyard?.lora,
    lora: !!def.sketchyard?.lora,
    ha: !!def.sketchyard?.ha,
    buses: usedBuses(sources ?? (await projectSources(def.project))),
  };
}

export async function ioIssues(def: DeviceDef, ctx?: Ctx): Promise<IoIssue[]> {
  const issues = checkIo(def.io ?? [], await ioContext(def, ctx));
  if ((def.io ?? []).length && blocksSupported(def.board.fqbn) && def.sketchyard && verLess(String(def.sketchyard.version ?? (await bundledVersion())), IO_MIN_LIB))
    issues.push({ row: -1, level: 'error', code: 'libversion', text: tr('The pin table needs the device library {v} or newer – update it in the tab Blocks', { v: IO_MIN_LIB }) });
  if (def.sketchyard) {
    const bundled = await bundledVersion();
    const lib = String(def.sketchyard.version ?? bundled);
    issues.push(...mvLibIssues(def.io ?? [], lib));
    issues.push(...sendLimitIssues(def.io ?? [], lib));
    issues.push(...minLibIssues(def.io ?? [], lib, bundled));
  }
  return issues;
}

/** Lesen in mV (ESP32): erst ab ANALOG_MV_MIN_LIB – eine ältere Bibliothek kennt setMillivolts() nicht. */
export function mvLibIssues(items: IoItem[], libVersion: string): IoIssue[] {
  if (!verLess(libVersion, ANALOG_MV_MIN_LIB)) return [];
  return items.flatMap((it, row) => (it.type === 'analog' && it.mv ? [{ row, level: 'error' as const, code: 'mvlib', text: tr('Read in mV needs the device library {v} or newer – update it in the tab Blocks or switch mV off', { v: ANALOG_MV_MIN_LIB }) }] : []));
}

/** A33: Totband/Mindestabstand – erst ab HA_SEND_LIMIT_MIN_LIB (setDeadband/setMinInterval); wirken nur an einem Zahlenwert in HA. */
export function sendLimitIssues(items: IoItem[], libVersion: string): IoIssue[] {
  return items.flatMap((it, row): IoIssue[] => {
    if (!it.deadband && !it.min_interval) return [];
    if (verLess(libVersion, HA_SEND_LIMIT_MIN_LIB))
      return [{ row, level: 'error' as const, code: 'sendlimitlib', text: tr('Deadband and minimum interval need the device library {v} or newer – update it in the tab Blocks or clear the fields', { v: HA_SEND_LIMIT_MIN_LIB }) }];
    if (!rowHasSensor(it)) return [{ row, level: 'warn' as const, code: 'sendlimit', text: tr('Deadband and minimum interval only act on a number value in Home Assistant – here they do nothing') }];
    return [];
  });
}

/**
 * Mindestversion je Modul (Manifest minLib): eine ältere Geräte-Bibliothek kennt die Klasse nicht – klarer Fehler je Zeile
 * statt eines Kompilierfehlers. Die mitgelieferte Bibliothek (bundled) hat jedes eingebaute Modul, auch auf einem
 * Entwicklungsstand, dessen library.properties noch die alte Nummer trägt. Diese Ausnahme gilt nur für eingebaute
 * Module: ein eigenes Modul mit minLib über der mitgelieferten Bibliothek blockiert immer.
 */
export function minLibIssues(items: IoItem[], libVersion: string, bundled: string): IoIssue[] {
  return items.flatMap((it, row) => {
    const m = MODULES.find((x) => x.id === it.type);
    if (!m?.minLib || (!m.own && libVersion === bundled) || !verLess(libVersion, m.minLib)) return [];
    return [{ row, level: 'error' as const, code: 'minlib', text: tr('Module {m} needs the device library {v} or newer (this device: {cur}) – update it in the tab Blocks', { m: m.title[curLang()], v: m.minLib, cur: libVersion }) }];
  });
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
  for (const w of issues.filter((i) => i.level === 'warn')) ctx?.log(`${tr('Pin table – note:')} ${rowName(w.row)}${w.text}`);
  const errs = issues.filter((i) => i.level === 'error');
  if (errs.length) throw new UserError(`Pin-Tabelle: ${errs.map((e) => rowName(e.row) + e.text).join(' · ')}`);
  const withLib = blocksSupported(def.board.fqbn);
  const { board } = await devicePins(def);
  ctx?.log(tr('Pin table: {n} entries ({board})', { n: items.length, board: board?.title ?? '?' }));
  // gleiche UART-Zuteilung wie in der Prüfung: vom eigenen Code genutzte Serial1/Serial2 meiden
  const buses = usedBuses(await projectSources(def.project));
  return { header: ioHeader(def, items, { withLib, ha: !!def.sketchyard?.ha, boardTitle: board?.title, family: board?.family, buses }), needsLib: withLib };
}
