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
// minLib der Module und für alle Konstanten *_MIN_LIB (server/src und web/src).
// Jeder CHANGELOG-Abschnitt führt in einer festen Zeile „<!-- minLib: name, name -->“ genau die Module (id) und
// Konstanten, deren minLib seine Version ist – exakte Namen, kein Suchen im Fließtext. Ein minLib auf einer
// erschienenen Version muss in deren Liste stehen. Sonst kommt es erst noch: dann muss „## Unreleased – x.y.z“
// die Zielversion nennen, minLib genau diese sein und in der Liste von Unreleased stehen. Umgekehrt muss jeder
// Listeneintrag ein Modul bzw. eine Konstante mit genau dieser Version sein. Ohne „## Unreleased“ (Release-Stand)
// darf kein minLib über der Version von library.properties liegen.

const num = (v: string) => v.split('.').map(Number);
const cmp = (a: string, b: string) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

/** *_MIN_LIB-Konstanten in Quelltexten (beliebige Einrückung, Typangabe, ' oder "); Kopien müssen gleich sein. */
function scanMinLib(files: [string, string][]): { consts: Map<string, string>; errors: string[] } {
  const consts = new Map<string, string>(), where = new Map<string, string>(), errors: string[] = [];
  for (const [file, text] of files)
    for (const m of text.matchAll(/export\s+const\s+(\w+_MIN_LIB)\b[^=]*=\s*['"]([^'"]+)['"]/g)) {
      const prev = consts.get(m[1]);
      if (prev !== undefined && prev !== m[2]) errors.push(`${m[1]}: ${prev} in ${where.get(m[1])}, aber ${m[2]} in ${file}`);
      else { consts.set(m[1], m[2]); where.set(m[1], file); }
    }
  return { consts, errors };
}

/** Prüft die Release-Regel; liefert die Fehler (leer = in Ordnung). items: Modul-id bzw. Konstante → minLib. */
function releaseRuleErrors(log: string, lib: string, items: Map<string, string>): string[] {
  const errors: string[] = [];
  const heads = [...log.matchAll(/^## (.+)$/gm)];
  const unreleased = /^Unreleased/i.test(heads[0]?.[1] ?? '');
  const target = unreleased ? /(\d+\.\d+\.\d+)/.exec(heads[0][1])?.[1] : undefined;
  const lists = new Map<string, Set<string>>(); // Version → Namen aus „<!-- minLib: … -->“
  const released: string[] = [];
  heads.forEach((h, i) => {
    const v = i === 0 && unreleased ? target : /^(\d+\.\d+\.\d+)/.exec(h[1])?.[1];
    if (!v) return;
    if (!(i === 0 && unreleased)) released.push(v);
    const sec = log.slice(h.index!, heads[i + 1]?.index ?? log.length);
    const set = lists.get(v) ?? new Set<string>();
    for (const m of sec.matchAll(/^<!-- minLib: (.*?) -->$/gm)) for (const n of m[1].split(/[\s,]+/).filter(Boolean)) set.add(n);
    lists.set(v, set);
  });
  const last = [...released].sort(cmp).pop() ?? '0.0.0';
  if (unreleased && !target) errors.push('„## Unreleased“ ohne Zielversion – „## Unreleased – x.y.z“');
  if (target && cmp(target, last) <= 0) errors.push(`„## Unreleased – ${target}“ liegt nicht nach der letzten Version ${last}`);
  for (const [name, v] of items) {
    if (!unreleased && cmp(v, lib) > 0) errors.push(`${name}: minLib ${v} über library.properties ${lib}`);
    if (!released.includes(v) && v !== target) {
      errors.push(target ? `${name}: minLib ${v}, aber die nächste Version ist ${target} („## Unreleased – ${target}“)` : `${name}: minLib ${v} ist keine veröffentlichte Version`);
      continue;
    }
    if (!lists.get(v)?.has(name)) errors.push(`${name}: minLib ${v}, aber „<!-- minLib: … -->“ im CHANGELOG-Abschnitt ${v} führt es nicht – minLib = Release-Version, in der es erscheint`);
  }
  for (const [v, set] of lists)
    for (const n of set)
      if (items.get(n) !== v) errors.push(`CHANGELOG ${v}: „${n}“ in der minLib-Liste, aber ${items.has(n) ? `minLib ist ${items.get(n)}` : 'kein Modul und keine Konstante dieses Namens'}`);
  return errors;
}

/** Quelltexte, in denen *_MIN_LIB stehen können: server/src und web/src (*.ts, *.svelte). */
function sourceFiles(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|svelte)$/.test(e.name)) out.push([path.relative(root, p), fs.readFileSync(p, 'utf8')]);
    }
  };
  walk(path.join(root, 'server/src'));
  walk(path.join(root, 'web/src'));
  return out;
}

test('minLib je Modul und *_MIN_LIB passen zu CHANGELOG und library.properties (Release-Regel)', () => {
  const items = new Map<string, string>();
  const dir = path.join(root, 'server/src/modules');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (m.minLib) items.set(m.id, m.minLib);
  }
  const nModules = items.size;
  const { consts, errors } = scanMinLib(sourceFiles());
  assert.deepEqual(errors, []);
  for (const [k, v] of consts) items.set(k, v);
  assert.ok(nModules >= 1 && consts.size >= 7, `${nModules} Module, ${consts.size} Konstanten`);
  const lib = /^version=(.+)$/m.exec(read('device-lib/Sketchyard/library.properties'))![1].trim();
  assert.deepEqual(releaseRuleErrors(read('CHANGELOG.md'), lib, items), []);
});

test('Release-Regel: Fehlerfälle der Abnahme werden rot', () => {
  const log = '# Changelog\n\n## Unreleased – 0.19.0\n\n- LD2410C\n\n<!-- minLib: ld2410, ETH_ESP32_MIN_LIB -->\n\n## 0.18.0 – two cores\n\n- Example on LCD\n\n## 0.16.0 – x\n\n<!-- minLib: ANALOG_MV_MIN_LIB -->\n';
  const ok = new Map([['ld2410', '0.19.0'], ['ETH_ESP32_MIN_LIB', '0.19.0'], ['ANALOG_MV_MIN_LIB', '0.16.0']]);
  assert.deepEqual(releaseRuleErrors(log, '0.18.0', ok), []);
  const with_ = (k: string, v: string) => new Map([...ok, [k, v]]);
  // B: „LCD“ nur nebenbei im Abschnitt 0.18.0 reicht nicht
  assert.match(releaseRuleErrors(log, '0.18.0', with_('lcd', '0.18.0')).join('\n'), /lcd: minLib 0\.18\.0, aber .*führt es nicht/);
  // auf einer Version stehen geblieben, die nicht die nächste ist
  assert.match(releaseRuleErrors(log, '0.18.0', with_('lcd', '0.20.0')).join('\n'), /nächste Version ist 0\.19\.0/);
  // Nit: Listeneintrag ohne Modul/Konstante bzw. mit anderer Version
  assert.match(releaseRuleErrors(log, '0.18.0', new Map([...ok].filter(([k]) => k !== 'ld2410'))).join('\n'), /„ld2410“ in der minLib-Liste, aber kein Modul/);
  assert.match(releaseRuleErrors(log, '0.18.0', with_('ANALOG_MV_MIN_LIB', '0.19.0')).join('\n'), /„ANALOG_MV_MIN_LIB“ in der minLib-Liste, aber minLib ist 0\.19\.0/);
  // Release-Stand ohne Unreleased: nichts über library.properties
  assert.match(releaseRuleErrors(log.replace(/## Unreleased – 0\.19\.0[\s\S]*?(?=## 0\.18)/, ''), '0.18.0', with_('lcd', '0.19.0')).join('\n'), /über library\.properties/);
  // E/F: andere Schreibweisen werden gefunden (und landen damit in der Regel oben)
  const s = scanMinLib([
    ['a.ts', 'export const FOO_MIN_LIB = "0.18.0";'],
    ['b.ts', '  export const BAR_MIN_LIB: string = \'0.17.0\';'],
    ['c.svelte', '<script module lang="ts">\n  export const BAZ_MIN_LIB = \'0.14.0\';\n</script>'],
  ]);
  assert.deepEqual([...s.consts], [['FOO_MIN_LIB', '0.18.0'], ['BAR_MIN_LIB', '0.17.0'], ['BAZ_MIN_LIB', '0.14.0']]);
  assert.match(releaseRuleErrors(log, '0.18.0', new Map([...ok, ...s.consts])).join('\n'), /FOO_MIN_LIB: minLib 0\.18\.0, aber .*führt es nicht/);
  // web-Kopie mit abweichendem Wert
  const w = scanMinLib([['server/src/blocks.ts', "export const HA_VALUES_MIN_LIB = '0.14.0';"], ['web/src/components/HaValues.svelte', "  export const HA_VALUES_MIN_LIB = '0.13.0';"]]);
  assert.match(w.errors.join('\n'), /HA_VALUES_MIN_LIB: 0\.14\.0 in server.*aber 0\.13\.0 in web/);
});