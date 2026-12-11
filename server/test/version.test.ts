// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

test('Versionen gleich: App, HA-App, Geräte-Bibliothek (library.properties und sy/version.h)', () => {
  const app = JSON.parse(read('package.json')).version as string;
  const found = {
    'server/package.json': JSON.parse(read('server/package.json')).version,
    'web/package.json': JSON.parse(read('web/package.json')).version,
    'ha-app/sketchyard/config.yaml': /^version:\s*"([^"]+)"/m.exec(read('ha-app/sketchyard/config.yaml'))?.[1],
    'library.properties': /^version=(.+)$/m.exec(read('device-lib/Sketchyard/library.properties'))?.[1]?.trim(),
    'sy/version.h': /SKETCHYARD_LIB_VERSION "([^"]+)"/.exec(read('device-lib/Sketchyard/src/sy/version.h'))?.[1],
  };
  for (const [f, v] of Object.entries(found)) assert.equal(v, app, f);
});

// minLib eines Moduls = die Version, in der sein Bibliotheks-Code wirklich ausgeliefert wird (Release-Regel).
// Geprüft über die CHANGELOG-Abschnitte: Steht minLib auf einer veröffentlichten Version, muss deren Abschnitt
// das Modul nennen; sonst muss minLib nach der letzten Version liegen (kommt erst noch). Ohne „## Unreleased“
// (Release-Stand) darf kein minLib über der Version von library.properties liegen.
test('minLib je Modul passt zu CHANGELOG und library.properties (Release-Regel)', () => {
  const num = (v: string) => v.split('.').map(Number);
  const cmp = (a: string, b: string) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
  const log = read('CHANGELOG.md');
  const heads = [...log.matchAll(/^## (.+)$/gm)];
  const unreleased = /^Unreleased/i.test(heads[0]?.[1] ?? '');
  const sections = new Map<string, string>();
  heads.forEach((h, i) => {
    const v = /^(\d+\.\d+\.\d+)/.exec(h[1])?.[1];
    if (v) sections.set(v, log.slice(h.index!, heads[i + 1]?.index ?? log.length).toLowerCase());
  });
  const last = [...sections.keys()].sort(cmp).pop()!;
  const lib = /^version=(.+)$/m.exec(read('device-lib/Sketchyard/library.properties'))![1].trim();
  const dir = path.join(root, 'server/src/modules');
  let n = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!m.minLib) continue;
    n++;
    if (!unreleased) assert.ok(cmp(m.minLib, lib) <= 0, `${m.id}: minLib ${m.minLib} über library.properties ${lib}`);
    const sec = sections.get(m.minLib);
    if (sec) {
      const names = [m.id, m.text, m.title?.en].filter(Boolean).map((s: string) => s.toLowerCase());
      assert.ok(names.some((s) => sec.includes(s)), `${m.id}: minLib ${m.minLib}, aber der CHANGELOG-Abschnitt ${m.minLib} nennt das Modul nicht – minLib = Release-Version, in der es erscheint`);
    } else assert.ok(cmp(m.minLib, last) > 0, `${m.id}: minLib ${m.minLib} ist keine veröffentlichte Version und liegt nicht nach ${last}`);
  }
  assert.ok(n >= 1);
});
