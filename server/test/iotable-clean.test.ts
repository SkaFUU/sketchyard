// Frisch geladene Pin-Tabelle gilt als gespeichert: kein Feld darf beim Anzeigen in die Zeilen zurückschreiben.
// Svelte setzt bei bind:checked einen fehlenden Wert (null/undefined) beim Einhängen auf input.checked (false).
// Neue Geräte ohne HA haben Zeilen ohne „ha“ (main.ts löscht es) – mit bind:checked hieß das sofort „Unsaved changes“.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web/src/components/IoTable.svelte'), 'utf8');

test('IoTable: kein bind:checked an Zeilenfeldern (schreibt beim Laden false zurück)', () => {
  assert.deepEqual(SRC.match(/bind:checked=\{r\.\w+\}/g) ?? [], []);
});

test('IoTable: HA-Haken liest !!r.ha und löscht ha beim Abwählen', () => {
  assert.match(SRC, /checked=\{!!r\.ha\} onchange=\{\(e\) => \(\(e\.target as HTMLInputElement\)\.checked \? \(r\.ha = true\) : delete r\.ha\)\}/);
});
