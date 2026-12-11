// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Schaltplan-Seite eines Geräts (GET /api/devices/:name/wiring): eine HTML-Datei ohne externe Quellen.
 * Fehler in der Pin-Tabelle → nur die Fehler; Board ohne Bild → nur die Drahtliste; sonst der Plan.
 */
import type { BoardPins, IoIssue, IoItem } from '../io.js';
import { curLang, tr } from '../i18n.js';
import { ioToRound } from './map.js';
import { esc, loadCatalog, render, resolve, STATIC_CSP, type Round } from './wiring.js';

export interface WiringInput {
  device: string;
  items: IoItem[];
  chip: string;
  /** Board-ID aus dem FQBN (nologo_esp32c3_super_mini …) */
  variant: string;
  board: BoardPins | null;
  /** Fehler aus checkIo (nur level error) */
  errors: IoIssue[];
  /** Für die Website (Galerie): ohne Skript, mit strenger CSP */
  static?: boolean;
}

/** Einfache Seite (Fehler, Drahtliste) im selben Stil wie der Plan */
function simplePage(title: string, body: string, isStatic = false): string {
  return `<!doctype html>
<html lang="${curLang()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${isStatic ? `
<meta http-equiv="Content-Security-Policy" content="${STATIC_CSP}">` : ''}
<title>${esc(title)}</title>
<style>
:root{color-scheme:light}
body{font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:16px auto;max-width:900px;padding:0 12px;color:#1d1d1d;background:#fff}
h1{font-size:20px;margin:0 0 8px}h2{font-size:16px;margin:18px 0 6px}
.err{color:#b71c1c}.hint{font-weight:600}
table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:3px 8px;text-align:left}
</style></head><body>
<h1>${esc(title)}</h1>
${body}
</body></html>
`;
}

/** Gerät unbekannt oder Definition defekt: kleine Seite statt rohem JSON (ohne Pfade oder Details) */
export function wiringMissingPage(device: string): string {
  return simplePage(tr('Wiring – {device}', { device }), `<p class="err">${esc(tr('The device “{device}” was not found or its definition cannot be read.', { device }))}</p>`);
}

export function wiringPage(inp: WiringInput): string {
  const title = tr('Wiring – {device}', { device: inp.device });
  const st = !!inp.static;
  if (inp.errors.length) {
    const li = inp.errors.map((e) => `<li class="err">${e.row >= 0 && inp.items[e.row] ? `<b>${esc(inp.items[e.row].name)}</b>: ` : ''}${esc(e.text)}</li>`).join('');
    return simplePage(title, `<p class="hint">${esc(tr('The pin table has errors – fix them in the pin table first, then open the wiring again.'))}</p><ul>${li}</ul>`, st);
  }
  if (!inp.items.length) return simplePage(title, `<p>${esc(tr('The pin table is empty – there is nothing to wire yet.'))}</p>`, st);
  if (!inp.board) return simplePage(title, `<p>${esc(tr('There is no pin data for this board – no wiring can be drawn.'))}</p>`, st);
  const cat = loadCatalog();
  const { round, pairs } = ioToRound(inp.items, cat, inp.board, { id: inp.device, title: `${title} (${inp.board.title})`, chip: inp.chip, variant: inp.variant });
  const notes = round.notes?.length ? `<h2>${esc(tr('Notes'))}</h2><ul>${round.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
  if (!round.parts.length) return simplePage(title, `<p>${esc(tr('No row of the pin table can be drawn yet.'))}</p>${notes}`, st);
  if (inp.board.layouts[0]) {
    try {
      return render(resolve(round, cat, inp.board), { static: st });
    } catch (e) {
      return wireList(round, pairs, title, notes, (e as Error).message, st);
    }
  }
  return wireList(round, pairs, title, notes, tr('There is no picture of this board – here are the wires as a list.'), st);
}

function wireList(round: Round, pairs: [string, string][], title: string, notes: string, why: string, st = false): string {
  const label = new Map(round.parts.map((p) => [p.id, p.label ?? p.id]));
  const end = (s: string) => {
    const i = s.indexOf('.');
    if (i > 0 && label.has(s.slice(0, i))) return `${label.get(s.slice(0, i))} ${s.slice(i + 1)}`;
    return /^\d+$/.test(s) ? `GPIO${s}` : s;
  };
  const rows = pairs.map(([a, b], i) => `<tr><td>${i + 1}</td><td>${esc(end(a))}</td><td>${esc(end(b))}</td></tr>`).join('');
  return simplePage(title, `<p class="hint">${esc(why)}</p><table><thead><tr><th>${esc(tr('No.'))}</th><th>${esc(tr('From'))}</th><th>${esc(tr('To'))}</th></tr></thead><tbody>${rows}</tbody></table>${notes}`, st);
}
