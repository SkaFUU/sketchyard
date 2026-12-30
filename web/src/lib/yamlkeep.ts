// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A2.5: Ein erfolgreicher Bau stellt Core bzw. Geräte-Bibliothek in der Definition um. Steht im YAML-Editor
 * gerade ungespeicherter Text, würde das Speichern die alte Version zurückschreiben. Deshalb: diese Werte
 * nachziehen, solange der Anwender sie nicht selbst geändert hat.
 */
const KEYS = [
  ['board', 'core'],
  ['sketchyard', 'version'],
] as const;

/** Wert von section.key (Block- oder einzeilige Kurzschreibweise {…}): Zeilennummer, Text davor/danach und Wert. */
function find(lines: string[], section: string, key: string) {
  const flow = new RegExp(`^(${section}:\\s*\\{(?:[^#]*[,\\s])?${key}:\\s+)([^\\s,}]+)(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = flow.exec(lines[i]);
    if (m) return { i, pre: m[1], value: m[2], post: m[3] };
  }
  const start = lines.findIndex((l) => new RegExp(`^${section}:\\s*(#.*)?$`).test(l));
  if (start < 0) return undefined;
  let indent: string | undefined;
  for (let i = start + 1; i < lines.length; i++) {
    if (!lines[i].trim() || /^\s*#/.test(lines[i])) continue;
    const ind = /^\s*/.exec(lines[i])![0];
    if (!ind) return undefined; // nächster Abschnitt
    indent ??= ind;
    if (ind !== indent) continue; // tiefer verschachtelt
    const m = new RegExp(`^(\\s+${key}:\\s+)(\\S+)(.*)$`).exec(lines[i]);
    if (m) return { i, pre: m[1], value: m[2], post: m[3] };
  }
  return undefined;
}

/** edited: Text im Editor, base: Stand, auf dem er beruht, now: neuer Stand vom Server. */
export function keepBuildVersions(edited: string, base: string, now: string): string {
  const out = edited.split('\n');
  for (const [section, key] of KEYS) {
    const was = find(base.split('\n'), section, key);
    const is = find(now.split('\n'), section, key);
    const mine = find(out, section, key);
    if (was && is && mine && is.value !== was.value && mine.value === was.value) out[mine.i] = mine.pre + is.value + mine.post;
  }
  return out.join('\n');
}
