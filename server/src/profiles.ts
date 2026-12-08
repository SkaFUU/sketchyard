// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Hardware-Profile: Board + fest verbaute Hardware (Funk, Display, GPS, Akku-Messung, LED, Vext, Taster).
 * Ein Profil füllt beim Anlegen nur vor – Pin-Tabelle, Bausteine und Code bleiben frei änderbar.
 * Pins der fest verbauten Hardware sind in der Pin-Tabelle gesperrt (mit Grund), lassen sich aber je
 * Zeile übersteuern (override: true).
 */
import data from './profiles.json' with { type: 'json' };
import { tr } from './i18n.js';
import type { IoItem } from './io.js';

interface ProfileJson {
  title: string;
  fqbn: string;
  chip: string;
  source: string;
  levels?: 'config';
  hardware: string[];
  io: IoItem[];
  fixed: Record<string, string>;
  options?: Record<string, string>;
  layout?: string;
  flash?: string;
  absent?: Record<string, string>;
  notes?: Record<string, string>;
}
const PROFILES = data as Record<string, ProfileJson>;

export interface Profile {
  id: string;
  title: string;
  fqbn: string;
  chip: string;
  source: string;
  /** Pegel (Vext, ADC_Ctrl …) geprüft: config = aus laufender Konfiguration echter Geräte, docs = nur Herstellerunterlagen */
  levels: 'config' | 'docs';
  /** fest verbaute Hardware (Anzeige) */
  hardware: string[];
  /** vorbelegte Zeilen der Pin-Tabelle */
  io: IoItem[];
  /** GPIO → was dort fest verbaut ist */
  fixed: Record<number, string>;
  /** Board-Optionen, die das Profil beim Anlegen setzt (z. B. Flash-Größe, Flash-Modus) */
  options: Record<string, string>;
  /** Layout-Id aus pins/<chip>.json, wenn das Board kein eigenes Layout hat (generisches FQBN) */
  layout?: string;
  /** Hinweis zum ersten Flashen (USB-Adapter, Boot-Pin) */
  flash?: string;
  /** GPIO → warum er auf diesem Modul nicht herausgeführt ist */
  absent: Record<number, string>;
  /** GPIO → eigener Pin-Hinweis, ersetzt den Strapping-Hinweis bzw. die Warnung des Chips */
  notes: Record<number, string>;
}

export function getProfile(id: string | undefined): Profile | undefined {
  const p = id && Object.hasOwn(PROFILES, id) ? PROFILES[id] : undefined;
  if (!p) return undefined;
  return {
    id: id!,
    title: p.title,
    fqbn: p.fqbn,
    chip: p.chip,
    source: p.source,
    levels: p.levels === 'config' ? 'config' : 'docs',
    hardware: p.hardware.map((h) => tr(h)),
    io: p.io.map((r) => ({ ...r, ...(r.label ? { label: tr(r.label) } : {}) })),
    fixed: Object.fromEntries(Object.entries(p.fixed).map(([g, why]) => [Number(g), tr(why)])),
    options: { ...(p.options ?? {}) },
    ...(p.layout ? { layout: p.layout } : {}),
    ...(p.flash ? { flash: tr(p.flash) } : {}),
    absent: Object.fromEntries(Object.entries(p.absent ?? {}).map(([g, why]) => [Number(g), tr(why)])),
    notes: Object.fromEntries(Object.entries(p.notes ?? {}).map(([g, n]) => [Number(g), tr(n)])),
  };
}

export function listProfiles(): Profile[] {
  return Object.keys(PROFILES).map((id) => getProfile(id)!);
}
