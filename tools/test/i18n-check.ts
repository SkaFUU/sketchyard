// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Übersetzungen prüfen (A10): jeder t('…')-Text in web/src (und tr('…') in server/src) muss im
 * deutschen Wörterbuch stehen; Platzhalter {x} müssen übereinstimmen; deutsche Reste außerhalb von t()
 * (Umlaute in Svelte-Markup und Strings) werden gemeldet. Ungenutzte Einträge: Hinweis.
 *
 *   npx tsx tools/test/i18n-check.ts [--verbose]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '../..');
const VERBOSE = process.argv.includes('--verbose');

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'i18n') out.push(...files(p, ext));
    } else if (ext.test(e.name) && !/^i18n\./.test(e.name)) out.push(p);
  }
  return out;
}

/** String-Literal nach t( / tr( lesen ('…', "…", `…` ohne ${}) */
function calls(src: string, fn: string): { key: string; line: number }[] {
  const out: { key: string; line: number }[] = [];
  const re = new RegExp(`\\b${fn}\\(\\s*(['"\`])`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const q = m[1];
    let i = re.lastIndex;
    let s = '';
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '\\') {
        const n = src[++i];
        s += n === 'n' ? '\n' : n;
        continue;
      }
      if (c === q) break;
      if (q === '`' && c === '$' && src[i + 1] === '{') {
        s = '';
        break;
      }
      s += c;
    }
    if (s) out.push({ key: s, line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}

async function dict(file: string): Promise<Record<string, string>> {
  return (await import(pathToFileURL(file).href)).default as Record<string, string>;
}
/** Häufige deutsche Wörter in Texten (in Strings oder Markup) – fängt Texte ohne Umlaut */
const GERMAN =
  /(['"`>]|\s)(der|die|das|und|nicht|mit|ist|ein|eine|einen|kein|keine|oder|auf|beim|vom|zum|zur|nach|noch|nur|auch|bitte|wird|werden|sind|Gerät|Geräte|Bauen|Speichern|Löschen|Abbrechen|Neu|neu|Fehler|Datei|Dateien|Bibliothek|Bibliotheken|Einstellungen|Projekt|Projekte|Schnittstelle|Firmware wurde|wählen|anlegen|starten|Neustart|zurück|Hinweis|gespeichert|gelöscht|fehlt|läuft|Zeile|Zeilen|Sekunden|Minuten)(?=[\s.,:;!?)'"`<]|$)/;

const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

let problems = 0;
const report = (m: string) => {
  problems++;
  console.log(`  ✖ ${m}`);
};

for (const part of [
  { name: 'App (web)', dir: 'web/src', ext: /\.(svelte|ts)$/, fn: 't', dict: 'web/src/lib/i18n/de.ts' },
  { name: 'Server', dir: 'server/src', ext: /\.ts$/, fn: 'tr', dict: 'server/src/i18n/de.ts' },
]) {
  if (!fs.existsSync(path.join(ROOT, part.dict))) continue;
  const de = await dict(path.join(ROOT, part.dict));
  const used = new Set<string>();
  let n = 0;
  console.log(`${part.name}:`);
  for (const f of files(path.join(ROOT, part.dir), part.ext)) {
    const src = fs.readFileSync(f, 'utf8');
    const rel = path.relative(ROOT, f);
    for (const c of calls(src, part.fn)) {
      n++;
      used.add(c.key);
      if (!(c.key in de)) report(`${rel}:${c.line} ohne Deutsch: ${JSON.stringify(c.key)}`);
      else if (ph(c.key) !== ph(de[c.key])) report(`${rel}:${c.line} Platzhalter passen nicht: ${JSON.stringify(c.key)}`);
    }
    // deutsche Reste: Umlaute/ß in Strings oder Markup, außerhalb von Kommentaren
    const lines = src.split('\n');
    let inBlock = false;
    lines.forEach((l, i) => {
      let s = l;
      if (inBlock) {
        const e = s.indexOf('*/');
        if (e < 0) return;
        s = s.slice(e + 2);
        inBlock = false;
      }
      s = s.replace(/\/\*.*?\*\//g, '').replace(/<!--.*?-->/g, '');
      const b = s.indexOf('/*');
      if (b >= 0) {
        inBlock = !s.includes('*/', b);
        s = s.slice(0, b);
      }
      s = s.replace(/(^|[^:'"`])\/\/.*$/, '$1');
      // Inhalt von t('…')-Aufrufen ignorieren
      s = s.replace(new RegExp(`\\b${part.fn}\\((['"\`])(?:\\\\.|(?!\\1).)*\\1`, 'g'), '');
      if (/i18n-ok/.test(l)) return;
      if (/[äöüÄÖÜß„]/.test(s) || GERMAN.test(s)) report(`${rel}:${i + 1} deutscher Text außerhalb von ${part.fn}(): ${s.trim().slice(0, 100)}`);
    });
  }
  const unused = Object.keys(de).filter((k) => !used.has(k));
  console.log(`  ${n} Aufrufe, ${Object.keys(de).length} Einträge${unused.length ? `, ${unused.length} ungenutzt` : ''}`);
  if (VERBOSE) for (const u of unused) console.log(`    ungenutzt: ${JSON.stringify(u)}`);
}
console.log(problems ? `\n${problems} Probleme` : '\nalles übersetzt');
process.exit(problems ? 1 : 0);
