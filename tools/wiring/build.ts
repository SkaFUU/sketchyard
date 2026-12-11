// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Schaltpläne bauen: jede Runden-Datei tools/wiring/rounds/*.json → tools/wiring/out/<id>.html
 *   npx tsx tools/wiring/build.ts            alle Runden
 *   npx tsx tools/wiring/build.ts r1-c3-i2c  nur diese
 * Ausgabe: eigenständiges HTML (offline, druckbar, Abhakliste im Browser gespeichert).
 * Exit 1, wenn eine Runde Fehler hat (Datei wird trotzdem geschrieben – Fehler stehen darin).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setBackgroundLang } from '../../server/src/i18n.js';
import { loadCatalog, render, resolve, type Round } from '../../server/src/wiring/wiring.js';

setBackgroundLang('de');
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'rounds');
const out = path.join(here, 'out');
fs.mkdirSync(out, { recursive: true });
const only = process.argv.slice(2);
const cat = loadCatalog();
let bad = 0;
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const round = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Round;
  if (only.length && !only.includes(round.id)) continue;
  const r = resolve(round, cat);
  const file = path.join(out, `${round.id}.html`);
  fs.writeFileSync(file, render(r));
  const n = (l: string) => r.issues.filter((i) => i.level === l).length;
  console.log(`${n('error') ? '✘' : '✔'} ${round.id}: ${r.wires.length} Drähte, ${n('error')} Fehler, ${n('warn')} Achtung, ${n('info')} Hinweise → ${file}`);
  for (const i of r.issues.filter((x) => x.level !== 'info')) console.log(`    ${i.level}: ${i.text}`);
  if (n('error')) bad++;
}
process.exit(bad ? 1 : 0);
