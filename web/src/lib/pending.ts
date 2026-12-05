// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A15: offene Änderungen in Formularen (z. B. Pin-Tabelle), die „Installieren“ vor dem Bau mitspeichert.
// Eintrag liefert false, wenn das Speichern scheitert (dann wird nicht gebaut).
export const pendingSaves = new Map<string, () => Promise<boolean>>();

export async function savePending(): Promise<boolean> {
  for (const save of [...pendingSaves.values()]) if (!(await save())) return false;
  return true;
}
