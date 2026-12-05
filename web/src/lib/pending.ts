// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A15: offene Änderungen in Formularen (z. B. Pin-Tabelle), die „Installieren“ vor dem Bau mitspeichert.
// Eintrag liefert true oder ein Problem (dann wird nicht gebaut): Text für den Dialog und go() führt zum Feld.
import { ask } from './dialog.svelte';
import { t } from './i18n.svelte';
import { toast } from './toast.svelte';

export interface SaveProblem {
  text: string;
  go: () => void;
  /** Geändertes ist gespeichert, nur die Prüfung meldet noch einen Fehler */
  saved?: boolean;
}
export type SaveResult = true | SaveProblem;
/** Sprung in die Pin-Tabelle, wenn sie beim Fehler nicht offen war: IoTable übernimmt ihn nach dem Laden. */
export const ioFocus: { req: { device: string; row: number; field: 'name' | 'pin' } | null } = { req: null };
/** Vor dem Bau speichern/prüfen (geändert oder gespeicherter Prüffehler) */
export const pendingSaves = new Map<string, () => Promise<SaveResult>>();
/** Nur wirklich ungespeicherte Änderungen: verlassen nur nach Rückfrage (M2) */
export const unsaved = new Map<string, () => Promise<SaveResult>>();

export async function savePending(): Promise<SaveResult> {
  for (const save of [...pendingSaves.values()]) {
    const r = await save();
    if (r !== true) return r;
  }
  return true;
}

/**
 * Vor Reiter-/Seitenwechsel: bei ungespeicherten Änderungen „Speichern / Verwerfen / Abbrechen“.
 * true = weiter (gespeichert oder verworfen), false = bleiben.
 */
export async function leaveOk(): Promise<boolean> {
  if (!unsaved.size) return true;
  const r = await ask({
    title: t('Unsaved changes'),
    message: t('The pin table has changes that are not saved yet.'),
    ok: t('Save'),
    alt: t('Discard'),
  });
  if (r === null) return false;
  if (r === 'alt') {
    unsaved.clear();
    return true;
  }
  for (const save of [...unsaved.values()]) {
    const s = await save();
    if (s !== true && !s.saved) {
      toast(s.text, true);
      s.go();
      return false;
    }
  }
  return true;
}
