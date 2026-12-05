// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A15: offene Änderungen in Formularen (z. B. Pin-Tabelle), die „Installieren“ vor dem Bau mitspeichert.
// Eintrag liefert true oder ein Problem (dann wird nicht gebaut): Text für den Dialog und go() führt zum Feld.
export interface SaveProblem {
  text: string;
  go: () => void;
}
export type SaveResult = true | SaveProblem;
/** Sprung in die Pin-Tabelle, wenn sie beim Fehler nicht offen war: IoTable übernimmt ihn nach dem Laden. */
export const ioFocus: { req: { device: string; row: number; field: 'name' | 'pin' } | null } = { req: null };
export const pendingSaves =new Map<string, () => Promise<SaveResult>>();

export async function savePending(): Promise<SaveResult> {
  for (const save of [...pendingSaves.values()]) {
    const r = await save();
    if (r !== true) return r;
  }
  return true;
}
