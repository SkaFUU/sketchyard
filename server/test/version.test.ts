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

// minLib = die Version, in der der Bibliotheks-Code wirklich ausgeliefert wird (Release-Regel). Gilt für
// minLib der Module und für die Konstanten *_MIN_LIB im Server (Bausteine, Pin-Tabelle).
// Geprüft über die CHANGELOG-Abschnitte: Steht minLib auf einer veröffentlichten Version, muss deren Abschnitt
// das Modul bzw. die Funktion nennen. Sonst kommt es erst noch: dann muss „## Unreleased – x.y.z“ die
// Zielversion nennen, und minLib muss genau diese sein (nicht nur „irgendwann nach der letzten“ – so fällt ein
// minLib auf, das auf einer Version stehen blieb, die ohne das Modul erschienen ist). Ohne „## Unreleased“
// (Release-Stand) darf kein minLib über der Version von library.properties liegen.

/** Stichwort je *_MIN_LIB-Konstante, das der CHANGELOG-Abschnitt ihrer Version nennen muss (klein geschrieben). */
const MIN_LIB_KEYWORDS: Record<string, string> = {
  IO_MIN_LIB: 'pin table',
  LORA_MIN_LIB: 'lora',
  SLEEP_MIN_LIB: 'deep sleep',
  HA_VALUES_MIN_LIB: 'values from home assistant',
  LORA_SLEEP_MIN_LIB: 'lora with deep sleep',
  ANALOG_MV_MIN_LIB: 'mv',
  ETH_ESP32_MIN_LIB: 'lan8720',
};

/** Alle exportierten *_MIN_LIB-Konstanten aus server/src (rekursiv), Name → Version. */
function minLibConstants(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts'))
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/^export const (\w+_MIN_LIB) = '([^']+)'/gm)) {
          const prev = out.get(m[1]);
          assert.ok(!prev || prev === m[2], `${m[1]}: ${prev} und ${m[2]} an zwei Stellen`);
          out.set(m[1], m[2]);
        }
    }
  };
  walk(path.join(root, 'server/src'));
  return out;
}

test('minLib je Modul und *_MIN_LIB passen zu CHANGELOG und library.properties (Release-Regel)', () => {
  const num = (v: string) => v.split('.').map(Number);
  const cmp = (a: string, b: string) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
  const log = read('CHANGELOG.md');
  const heads = [...log.matchAll(/^## (.+)$/gm)];
  const unreleased = /^Unreleased/i.test(heads[0]?.[1] ?? '');
  const target = unreleased ? /(\d+\.\d+\.\d+)/.exec(heads[0][1])?.[1] : undefined;
  const sections = new Map<string, string>();
  heads.forEach((h, i) => {
    const v = /^(\d+\.\d+\.\d+)/.exec(h[1])?.[1];
    if (v) sections.set(v, log.slice(h.index!, heads[i + 1]?.index ?? log.length).toLowerCase());
  });
  const last = [...sections.keys()].sort(cmp).pop()!;
  if (target) assert.ok(cmp(target, last) > 0, `„## Unreleased – ${target}“ liegt nicht nach der letzten Version ${last}`);
  const lib = /^version=(.+)$/m.exec(read('device-lib/Sketchyard/library.properties'))![1].trim();

  const check = (what: string, minLib: string, names: string[]) => {
    if (!unreleased) assert.ok(cmp(minLib, lib) <= 0, `${what}: minLib ${minLib} über library.properties ${lib}`);
    const sec = sections.get(minLib);
    if (sec) {
      assert.ok(names.some((s) => sec.includes(s.toLowerCase())), `${what}: minLib ${minLib}, aber der CHANGELOG-Abschnitt ${minLib} nennt es nicht – minLib = Release-Version, in der es erscheint`);
      return;
    }
    assert.ok(cmp(minLib, last) > 0, `${what}: minLib ${minLib} ist keine veröffentlichte Version und liegt nicht nach ${last}`);
    assert.ok(target, `${what}: minLib ${minLib} kommt erst noch – „## Unreleased – x.y.z“ muss die Zielversion nennen`);
    assert.equal(minLib, target, `${what}: minLib ${minLib}, aber die nächste Version ist ${target} („## Unreleased – ${target}“)`);
  };

  const dir = path.join(root, 'server/src/modules');
  let n = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (!m.minLib) continue;
    n++;
    check(m.id, m.minLib, [m.id, m.text, m.title?.en].filter(Boolean));
  }
  assert.ok(n >= 1);

  const consts = minLibConstants();
  assert.ok(consts.size >= 1);
  for (const [name, v] of consts) {
    const kw = MIN_LIB_KEYWORDS[name];
    assert.ok(kw, `${name}: Stichwort in MIN_LIB_KEYWORDS (version.test.ts) eintragen`);
    check(name, v, [kw]);
  }
});

