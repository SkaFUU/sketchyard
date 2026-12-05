// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { copyExample, getExample, type ExampleMeta } from './examples.js';
import { projectDir, projectPath, readProjectFile } from './store.js';
import { ensureDir, exists, safeJoin, UserError, writeFileAtomic } from './util.js';
import { tr } from './i18n.js';

/*
 * Projektvorlage und „Neues Modul“. Grundsatz: Hilfen sind Angebote – die App ändert Code nur auf
 * Knopfdruck, vorher sieht man den Unterschied (moduleChange liefert vorher/nachher).
 */

/** modules: Vorlage mit Modulen; ha-demo: = Beispiel AllFeatures (älterer Name, bleibt für die API) */
export type ProjectTemplate = 'modules' | 'empty' | 'ha-demo';

/** Hauptdatei. Mit Bibliothek: Netzwerk, OTA, Status, Logs kommen aus den Bausteinen (node). */
const ino = (name: string, withLib: boolean) =>
  withLib
    ? `// ${name} – main program
// Only include modules here, start them in setup() and call them in loop().
// The real work lives in the modules under src/ (one module per functional unit,
// like a function block in a PLC). loop() must never wait – use millis() for timing.
// Network, OTA, status and logs: tab “Blocks” (Sketchyard device library).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/blinker.h"

Sketchyard node;
Blinker blinker(LED_PIN, BLINK_MS);

void setup() {
  node.begin();  // network, OTA window, safe mode – then your own code
  blinker.begin();
  node.log(SyLevel::Info, "${name} %s started", FW_VERSION);
}

void loop() {
  node.loop();  // first: network, OTA, status, watchdog
  blinker.update();
}
`
    : `// ${name} – main program
// Only include modules here, start them in setup() and call them in loop().
// The real work lives in the modules under src/ (one module per functional unit,
// like a function block in a PLC). loop() must never wait – use millis() for timing.
// This board has no Sketchyard blocks: add network/OTA yourself if needed.
#include "src/config.h"
#include "src/blinker.h"

Blinker blinker(LED_PIN, BLINK_MS);

void setup() {
  Serial.begin(115200);
  blinker.begin();
}

void loop() {
  blinker.update();
}
`;

const CONFIG_H = `#pragma once
// Pins, constants and start values in one place (like a symbol table).
// Per-device values come from the device definition (parameters → sketchyard_config.h,
// generated when building). Anything missing there gets a default value here.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// LED for the example module
#ifndef LED_PIN
#ifdef LED_BUILTIN
#define LED_PIN LED_BUILTIN
#else
#define LED_PIN 2
#endif
#endif
#ifndef BLINK_MS
#define BLINK_MS 1000
#endif
`;

const moduleH = (cls: string, withPin: boolean) => `#pragma once
// ${cls}: a functional unit with its own interface (like a function block).
// Data belongs to the module (members instead of global variables).
#include "config.h"

class ${cls} {
public:
${withPin ? `  ${cls}(uint8_t pin, unsigned long intervalMs);\n` : ''}  void begin();   // once in setup()
  void update();  // in every loop() pass, never blocks

private:
${withPin ? '  uint8_t pin_;\n  unsigned long interval_;\n  bool state_ = false;\n' : ''}  unsigned long last_ = 0;
};
`;

const moduleCpp = (file: string, cls: string, blink: boolean) =>
  blink
    ? `#include "${file}.h"

${cls}::${cls}(uint8_t pin, unsigned long intervalMs) : pin_(pin), interval_(intervalMs) {}

void ${cls}::begin() {
  pinMode(pin_, OUTPUT);
}

void ${cls}::update() {
  // timing via millis() instead of delay() – like a TON timer, the cycle keeps running
  if (millis() - last_ < interval_) return;
  last_ = millis();
  state_ = !state_;
  digitalWrite(pin_, state_ ? HIGH : LOW);
}
`
    : `#include "${file}.h"

void ${cls}::begin() {
  // set pins and start values
}

void ${cls}::update() {
  // never wait: timing via millis(), e.g. every 1000 ms
  if (millis() - last_ < 1000) return;
  last_ = millis();
  // ...
}
`;

/** Neues Projekt. withLib: Vorlage mit Geräte-Bibliothek (Bausteine) – nur für unterstützte Boards.
 *  example: Beispiel der Bibliothek als Vorlage (template wird dann ignoriert). */
export async function createProjectFrom(name: string, template: ProjectTemplate, withLib = true, example?: ExampleMeta) {
  const dir = projectDir(name);
  if (await exists(dir)) throw new UserError(tr('Project “{name}” already exists', { name }));
  if (template === 'ha-demo' && !example) example = await getExample('AllFeatures');
  if (example && !withLib && !example.boards.includes('avr'))
    throw new UserError(tr('“{title}” needs the device library (RP2040/RP2350, ESP32, ESP8266)', { title: example.title }));
  await ensureDir(dir);
  if (example) {
    await copyExample(example, dir, name);
    return;
  }
  if (template === 'empty') {
    await fsp.writeFile(path.join(dir, `${name}.ino`), `void setup() {\n}\n\nvoid loop() {\n}\n`);
    return;
  }
  await ensureDir(path.join(dir, 'src'));
  await fsp.writeFile(path.join(dir, `${name}.ino`), ino(name, withLib));
  await fsp.writeFile(path.join(dir, 'src', 'config.h'), CONFIG_H);
  await fsp.writeFile(path.join(dir, 'src', 'blinker.h'), moduleH('Blinker', true));
  await fsp.writeFile(path.join(dir, 'src', 'blinker.cpp'), moduleCpp('blinker', 'Blinker', true));
}

// ---------- Neues Modul ----------

export interface ModuleChange {
  files: { path: string; content: string }[];
  ino: { path: string; before: string; after: string; changed: boolean; notes: string[] };
}

const pascal = (s: string) => s.replace(/(^|[_-])([a-z0-9])/gi, (_m, _p, c: string) => c.toUpperCase());

/** Unterschied berechnen, ohne etwas zu schreiben. */
export async function moduleChange(project: string, rawName: string): Promise<ModuleChange> {
  const name = rawName.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(name)) throw new UserError(tr('Module name: letters, digits and _, starts with a letter (e.g. pump)'));
  const file = name.toLowerCase();
  const cls = pascal(name);
  const obj = cls.charAt(0).toLowerCase() + cls.slice(1);
  if (cls === obj) throw new UserError(tr('Invalid module name'));
  const root = projectDir(project);
  for (const f of [`src/${file}.h`, `src/${file}.cpp`]) if (await exists(safeJoin(root, f))) throw new UserError(tr('{name} already exists', { name: f }));
  const hasConfig = await exists(path.join(root, 'src', 'config.h'));
  const h = moduleH(cls, false).replace('#include "config.h"', hasConfig ? '#include "config.h"' : '#include <Arduino.h>');
  const files = [
    { path: `src/${file}.h`, content: h },
    { path: `src/${file}.cpp`, content: moduleCpp(file, cls, false) },
  ];
  const inoPath = `${project}.ino`;
  const before = await readProjectFile(project, inoPath);
  const notes: string[] = [];
  let after = before;
  // 1. #include nach dem letzten #include
  const incs = [...after.matchAll(/^[ \t]*#include[^\n]*\n?/gm)];
  const incLine = `#include "src/${file}.h"\n`;
  let declAt: number;
  if (incs.length) {
    const last = incs[incs.length - 1];
    const at = last.index! + last[0].length;
    after = after.slice(0, at) + (last[0].endsWith('\n') ? '' : '\n') + incLine + after.slice(at);
    declAt = at + incLine.length + (last[0].endsWith('\n') ? 0 : 1);
  } else {
    after = incLine + after;
    declAt = incLine.length;
  }
  // 2. Objekt nach den Includes (nach vorhandenen Objekt-Zeilen direkt darunter)
  const rest = after.slice(declAt);
  const objs = /^(?:\n?(?:[A-Z]\w*(?:<[^>]*>)?\s+\w+(?:\([^;]*\))?;[^\n]*\n))*/.exec(rest.replace(/^\n/, ''));
  const skip = (rest.startsWith('\n') ? 1 : 0) + (objs?.[0].length ?? 0);
  const declLine = `${cls} ${obj};\n`;
  const hadObjs = (objs?.[0].length ?? 0) > 0;
  after = after.slice(0, declAt + skip) + (hadObjs ? declLine : `\n${declLine}`) + after.slice(declAt + skip);
  // 3. Aufrufe am Ende von setup() und loop()
  for (const [fn, call] of [
    ['setup', `${obj}.begin();`],
    ['loop', `${obj}.update();`],
  ] as const) {
    const m = new RegExp(`void\\s+${fn}\\s*\\(\\s*(?:void)?\\s*\\)\\s*\\{`).exec(after);
    if (!m) {
      notes.push(tr('{fn}() not found – please add “{call}” yourself', { fn, call }));
      continue;
    }
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < after.length; i++) {
      if (after[i] === '{') depth++;
      else if (after[i] === '}' && --depth === 0) break;
    }
    if (depth !== 0) {
      notes.push(tr('End of {fn}() not found – please add “{call}” yourself', { fn, call }));
      continue;
    }
    // vor der schließenden Klammer, eigene Zeile
    let j = i;
    while (j > 0 && (after[j - 1] === ' ' || after[j - 1] === '\t')) j--;
    const pre = after.slice(0, j).replace(/\n?$/, '\n');
    after = `${pre}  ${call}\n${after.slice(j)}`;
  }
  return { files, ino: { path: inoPath, before, after, changed: after !== before, notes } };
}

export async function applyModule(project: string, name: string, expectBefore: string) {
  const c = await moduleChange(project, name);
  if (c.ino.before !== expectBefore) throw new UserError(tr('{file} was changed in the meantime – please open the preview again', { file: c.ino.path }));
  const root = projectDir(project);
  await ensureDir(path.join(root, 'src'));
  for (const f of c.files) await writeFileAtomic(safeJoin(root, f.path), f.content);
  if (c.ino.changed) await writeFileAtomic(safeJoin(root, c.ino.path), c.ino.after);
  return { files: c.files.map((f) => f.path), notes: c.ino.notes };
}

// ---------- Dateien/Ordner ----------

export async function renamePath(project: string, from: string, to: string) {
  const root = projectDir(project);
  if (from === `${project}.ino`) throw new UserError(tr('The main file always has the project’s name'));
  const a = projectPath(project, from);
  const b = projectPath(project, to);
  if (!to || to.endsWith('/')) throw new UserError(tr('New name missing'));
  if (!(await exists(a))) throw new UserError(tr('“{name}” does not exist', { name: from }));
  if (await exists(b)) throw new UserError(tr('“{name}” already exists', { name: to }));
  await ensureDir(path.dirname(b));
  await fsp.rename(a, b);
}

export async function makeDir(project: string, rel: string) {
  if (!rel.trim()) throw new UserError(tr('Folder name missing'));
  await ensureDir(projectPath(project, rel));
}
