// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Beispiel-Galerie der Webseite (A35 Teil 4): Übersicht, je Beispiel eine Seite und je Beispiel und
 * Pin-Familie ein statischer Schaltplan (gleicher Generator wie in der App, ohne Skript, strenge CSP).
 *
 * „In Sketchyard öffnen“: Die Adresse der eigenen Instanz steht nur im localStorage des Browsers
 * (site/gallery.js, Quelle tools/docs/gallery.js). Kein Abruf der Instanz, nichts an Dritte.
 * HA-App: Link über my.home-assistant.io (nur ein Link) plus Hinweis zum Klicken mit Kopierknopf.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boardPins, checkIo, type IoItem } from '../../server/src/io.js';
import { exampleIo, type ExampleMeta } from '../../server/src/examples.js';
import { wiringPage } from '../../server/src/wiring/page.js';
import { esc } from './md.js';
import type { L } from './components.js';

type Lang = 'en' | 'de';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..');
const EX_DIR = path.join(ROOT, 'device-lib', 'Sketchyard', 'examples');
const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
export const REPO = 'https://github.com/SkaFUU/sketchyard';

/** CSP der Galerie-Seiten: nur eigene Dateien (style.css, gallery.js, Logo), kein Abruf, keine Formulare */
export const GALLERY_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'";

/**
 * Slug der HA-App, wie der Supervisor ihn bildet: sha1(Repo-URL klein)[0:8] + "_" + slug aus config.yaml.
 * Gilt, wenn das Repository mit genau dieser Adresse hinzugefügt wurde (Installationsanleitung / Knopf der Startseite).
 */
export function haAddonSlug(): string {
  const cfg = fs.readFileSync(path.join(ROOT, 'ha-app', 'sketchyard', 'config.yaml'), 'utf8');
  const slug = /^slug:\s*["']?([\w-]+)/m.exec(cfg)?.[1] ?? 'sketchyard';
  return `${crypto.createHash('sha1').update(REPO.toLowerCase()).digest('hex').slice(0, 8)}_${slug}`;
}

/** Pin-Familie mit einem Board mit Bild, auf dem der statische Plan gezeichnet wird */
interface Fam {
  fam: string;
  chip: string;
  variant: string;
}
const FAMS: Record<string, Fam[]> = {
  esp32: [
    { fam: 'esp32', chip: 'esp32', variant: 'esp32doit-devkit-v1' },
    { fam: 'esp32c3', chip: 'esp32c3', variant: 'nologo_esp32c3_super_mini' },
  ],
  esp8266: [{ fam: 'esp8266', chip: 'esp8266', variant: 'nodemcuv2' }],
  rp2040: [{ fam: 'rp2350', chip: 'rp2350', variant: 'wiznet_5500_evb_pico2' }],
};

export interface GalleryExample {
  id: string;
  order: number;
  meta: Record<Lang, ExampleMeta>;
}

/** Alle Beispiele mit example.json (synchron, beide Sprachen), sortiert wie in der App */
export function loadExamples(): GalleryExample[] {
  const out: GalleryExample[] = [];
  for (const d of fs.readdirSync(EX_DIR, { withFileTypes: true })) {
    if (!d.isDirectory() || !ID_RE.test(d.name)) continue;
    const file = path.join(EX_DIR, d.name, 'example.json');
    if (!fs.existsSync(file)) continue;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    const of = (l: Lang): ExampleMeta => {
      const de = l === 'de' && raw.de && typeof raw.de === 'object' ? (raw.de as Record<string, unknown>) : {};
      return {
        id: d.name,
        title: String(de.title ?? raw.title ?? d.name),
        category: String(de.category ?? raw.category ?? 'Other'),
        description: String(de.description ?? raw.description ?? ''),
        hardware: arr(de.hardware ?? raw.hardware),
        boards: arr(raw.boards) as ExampleMeta['boards'],
        blocks: arr(raw.blocks),
        libraries: arr(raw.libraries),
        only: arr(raw.only),
        order: Number(raw.order ?? 999),
        files: [],
        ...(Array.isArray(raw.io) ? { io: raw.io as ExampleMeta['io'] } : {}),
      };
    };
    out.push({ id: d.name, order: Number(raw.order ?? 999), meta: { en: of('en'), de: of('de') } });
  }
  return out.sort((a, b) => a.order - b.order || a.meta.en.title.localeCompare(b.meta.en.title));
}

const G: Record<string, L> = {
  title: { en: 'Examples', de: 'Beispiele' },
  intro: {
    en: 'Ready-to-run projects from the device library. Each one brings its code, the needed blocks and – where there is hardware – the pin table. The wiring plans below are drawn from that pin table, the same way the app does it.',
    de: 'Fertige Projekte aus der Geräte-Bibliothek. Jedes bringt seinen Code, die nötigen Bausteine und – wo Hardware dabei ist – die Pin-Tabelle mit. Die Schaltpläne hier sind aus dieser Pin-Tabelle gezeichnet, genauso wie in der App.',
  },
  inApp: {
    en: 'In the app: **+ Device** → enter a name → *Advanced: project, template, protection* → **From example** → **Next** → choose the board → pick the example. Only examples that fit the board are offered.',
    de: 'In der App: **+ Gerät** → Namen eingeben → *Erweitert: Projekt, Vorlage, Schutz* → **Aus Beispiel** → **Weiter** → Board wählen → Beispiel wählen. Es erscheinen nur Beispiele, die zum Board passen.',
  },
  boards: { en: 'Boards', de: 'Boards' },
  hardware: { en: 'Hardware', de: 'Hardware' },
  noHw: { en: 'No extra hardware – the board alone is enough.', de: 'Keine zusätzliche Hardware – das Board allein reicht.' },
  blocks: { en: 'Blocks switched on', de: 'Eingeschaltete Bausteine' },
  pins: { en: 'Pin table', de: 'Pin-Tabelle' },
  pinsIntro: { en: 'Prefilled when the device is created; you can change every pin afterwards.', de: 'Wird beim Anlegen eingetragen; jeden Pin kannst du danach ändern.' },
  noPins: { en: 'No plan – for the wiring see Hardware.', de: 'Kein Plan – Verdrahtung siehe Hardware.' },
  name: { en: 'Name', de: 'Name' },
  type: { en: 'Type', de: 'Art' },
  wiring: { en: 'Wiring plans', de: 'Schaltpläne' },
  wiringIntro: {
    en: 'One plan per board family, on a common board. Check the print on your board; in the app the plan follows your real board and pins (tab **I/O** → **Wiring**).',
    de: 'Ein Plan je Board-Familie, auf einem gängigen Board. Vergleiche mit dem Aufdruck auf deinem Board; in der App folgt der Plan deinem echten Board und deinen Pins (Reiter **E/A** → **Schaltplan**).',
  },
  only: { en: 'Only for', de: 'Nur für' },
  noPlan: { en: 'No wiring plan for this board family.', de: 'Kein Schaltplan für diese Board-Familie.' },
  source: { en: 'Code and README on GitHub', de: 'Code und README auf GitHub' },
  open: { en: 'Open in Sketchyard', de: 'In Sketchyard öffnen' },
  openIntro: {
    en: 'Enter the address of your Sketchyard once (for example `http://sketchyard.local:6052`). It stays in this browser only (local storage) – this page never contacts your Sketchyard and sends nothing anywhere.',
    de: 'Trag einmal die Adresse deines Sketchyard ein (zum Beispiel `http://sketchyard.local:6052`). Sie bleibt nur in diesem Browser (lokaler Speicher) – diese Seite ruft dein Sketchyard nicht auf und sendet nichts irgendwohin.',
  },
  addr: { en: 'Address of your Sketchyard', de: 'Adresse deines Sketchyard' },
  save: { en: 'Save', de: 'Merken' },
  forget: { en: 'Forget', de: 'Vergessen' },
  openBtn: { en: 'Open “{t}” in Sketchyard', de: '„{t}“ in Sketchyard öffnen' },
  openNote: { en: 'Opens “add device” with this example chosen – you pick the board and confirm.', de: 'Öffnet „Gerät anlegen“ mit diesem Beispiel – Board wählen und bestätigen machst du.' },
  bad: { en: 'Not a valid address – only http:// or https://, without user name or password.', de: 'Keine gültige Adresse – nur http:// oder https://, ohne Benutzername oder Passwort.' },
  saved: { en: 'Saved in this browser.', de: 'In diesem Browser gemerkt.' },
  forgot: { en: 'Address removed from this browser.', de: 'Adresse aus diesem Browser entfernt.' },
  copied: { en: 'Copied.', de: 'Kopiert.' },
  ha: { en: 'Sketchyard as Home Assistant app', de: 'Sketchyard als Home-Assistant-App' },
  haIntro: {
    en: 'Home Assistant does not let a link pass the example on. Open the app and click:',
    de: 'Home Assistant lässt keinen Link das Beispiel weitergeben. Öffne die App und klicke:',
  },
  path: { en: '+ Device → Advanced: project, template, protection → From example → Next → choose the board → {t}', de: '+ Gerät → Erweitert: Projekt, Vorlage, Schutz → Aus Beispiel → Weiter → Board wählen → {t}' },
  copy: { en: 'Copy', de: 'Kopieren' },
  haLink: { en: 'Open Sketchyard in Home Assistant', de: 'Sketchyard in Home Assistant öffnen' },
  haLinkNote: {
    en: 'via my.home-assistant.io – works if you added the repository with the address from the installation guide. Otherwise open the app from the sidebar.',
    de: 'über my.home-assistant.io – klappt, wenn du das Repository mit der Adresse aus der Installationsanleitung hinzugefügt hast. Sonst öffne die App über die Seitenleiste.',
  },
  noJs: {
    en: 'Without JavaScript: open your Sketchyard and click **+ Device** → enter a name → *Advanced: project, template, protection* → **From example** → **Next** → choose the board → **{t}**.',
    de: 'Ohne JavaScript: Öffne dein Sketchyard und klicke **+ Gerät** → Namen eingeben → *Erweitert: Projekt, Vorlage, Schutz* → **Aus Beispiel** → **Weiter** → Board wählen → **{t}**.',
  },
  back: { en: 'All examples', de: 'Alle Beispiele' },
};
const g = (k: string, l: Lang, t = '') => G[k][l].replace(/\{t\}/g, t);

export interface GalleryHelpers {
  inline: (s: string) => string;
  typeName: (type: string, l: Lang) => string;
  /** Doku-Seiten, die es gibt (für Links auf Bausteine) */
  pageIds: Set<string>;
}

const FAM_TITLE: Record<string, string> = { esp32: 'ESP32', esp8266: 'ESP8266', rp2040: 'RP2040 / RP2350', avr: 'AVR' };

/** Pins einer Zeile als Text: „21 / 22“, am Port-Expander „EXP P3“ */
function pinText(r: IoItem): string {
  const p = r.exp ? `${r.exp} P${r.pin}` : String(r.pin);
  const extra = Object.entries(r.pins ?? {}).map(([k, v]) => `${k} ${v}`);
  return [r.pin2 !== undefined ? `${p} / ${r.pin2}` : p, ...extra].join(', ');
}

export interface GalleryPlan {
  file: string;
  html: string;
  label: string;
}

/** Statische Pläne eines Beispiels: plans/<id>-<fam>.html. Fehler der Pin-Tabelle landen in errors. */
export function examplePlans(ex: GalleryExample, l: Lang, errors: string[]): GalleryPlan[] {
  const m = ex.meta[l];
  const out: GalleryPlan[] = [];
  if (!m.io?.length) return out;
  for (const b of m.boards)
    for (const f of FAMS[b] ?? []) {
      const items = exampleIo(m, f.fam);
      if (!items) {
        errors.push(`${l}: ${ex.id}: keine Pins für ${f.fam}`);
        continue;
      }
      const board = boardPins(f.chip, f.variant);
      if (!board?.layouts[0]) {
        errors.push(`${l}: ${ex.id}: kein Board-Bild für ${f.chip}/${f.variant}`);
        continue;
      }
      const rp = f.chip.startsWith('rp');
      const errs = checkIo(items, { board, wifi: !rp, ha: true, buses: new Set<string>() } as never).filter((i) => i.level === 'error');
      for (const e of errs) errors.push(`${l}: ${ex.id} (${f.fam}): ${e.text}`);
      const html = wiringPage({ device: m.title, items, chip: f.chip, variant: f.variant, board, errors: errs, static: true });
      if (!errs.length && !/<svg/.test(html)) continue;  // nichts zu zeichnen (z. B. nur Analogeingang) – kein leerer Plan
      out.push({ file: `plans/${ex.id}-${f.fam}.html`, html, label: board.layouts[0].title });
    }
  return out;
}

export function examplesIndex(exs: GalleryExample[], l: Lang, h: GalleryHelpers): string {
  const cards = exs.map((ex) => {
    const m = ex.meta[l];
    const fams = m.only.length ? m.only.join(', ') : m.boards.map((b) => FAM_TITLE[b] ?? b).join(' · ');
    return `<a class="card link" href="example-${ex.id}.html"><h3>${esc(m.title)}</h3><p>${esc(m.description)}</p><span class="tag">${esc(m.category)}</span> <span class="tag">${esc(fams)}</span></a>`;
  });
  return [
    `<h1>${g('title', l)}</h1>`,
    `<p class="lead">${esc(g('intro', l))}</p>`,
    `<div class="callout"><p>${h.inline(g('inApp', l))}</p></div>`,
    `<div class="grid">${cards.join('\n')}</div>`,
  ].join('\n');
}

export function examplePage(ex: GalleryExample, l: Lang, plans: GalleryPlan[], h: GalleryHelpers): { title: string; body: string } {
  const m = ex.meta[l];
  const P: string[] = [];
  P.push(`<p class="small"><a href="examples.html">← ${g('back', l)}</a></p>`);
  P.push(`<h1>${esc(m.title)} <small>${esc(ex.id)}</small></h1>`, `<p class="lead">${esc(m.description)}</p>`);
  const fams = m.only.length ? `${g('only', l)} ${m.only.map((o) => `<code>${esc(o)}</code>`).join(', ')}` : m.boards.map((b) => esc(FAM_TITLE[b] ?? b)).join(' · ');
  P.push(`<p><b>${g('boards', l)}:</b> ${fams} · <span class="muted">${esc(m.category)}</span></p>`);
  P.push(`<h2 id="hardware">${g('hardware', l)}</h2>`, m.hardware.length ? `<ul>${m.hardware.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p>${g('noHw', l)}</p>`);
  if (m.blocks.length)
    P.push(`<p><b>${g('blocks', l)}:</b> ${m.blocks.map((b) => (h.pageIds.has(`block-${b}`) ? `<a class="mono" href="block-${b}.html"><code>${esc(b)}</code></a>` : `<code>${esc(b)}</code>`)).join(', ')}</p>`);

  // Pin-Tabelle: je Familie eine Spalte
  P.push(`<h2 id="pins">${g('pins', l)}</h2>`);
  if (!m.io?.length) P.push(`<p>${g('noPins', l)}</p>`);
  else {
    const cols = m.boards.flatMap((b) => FAMS[b] ?? []).map((f) => ({ f, items: exampleIo(m, f.fam) }));
    const head = cols.map((c) => `<th>${esc(boardPins(c.f.chip, c.f.variant)?.layouts[0]?.title ?? c.f.fam)}</th>`).join('');
    const rows = (m.io as unknown as IoItem[]).map((r, i) => `<tr><td><code>${esc(r.name)}</code></td><td>${esc(h.typeName(r.type, l))}</td>${cols.map((c) => `<td>${c.items?.[i] ? esc(pinText(c.items[i])) : '–'}</td>`).join('')}</tr>`);
    P.push(`<p>${esc(g('pinsIntro', l))}</p>`, `<div class="tablewrap"><table class="pintab"><tr><th>${g('name', l)}</th><th>${g('type', l)}</th>${head}</tr>`, ...rows, '</table></div>');
  }
  if (plans.length) {
    P.push(`<h2 id="wiring">${g('wiring', l)}</h2>`, `<p>${h.inline(g('wiringIntro', l))}</p>`);
    P.push(`<ul>${plans.map((p) => `<li><a href="${p.file}">${esc(p.label)}</a></li>`).join('')}</ul>`);
  }

  // In Sketchyard öffnen: ohne JavaScript nur der Hinweis, mit JavaScript das Feld für die Adresse
  const t = m.title;
  P.push(
    `<h2 id="open">${g('open', l)}</h2>`,
    `<noscript><p>${h.inline(g('noJs', l, t))}</p></noscript>`,
    `<div class="opener" id="sy-open-box" hidden data-example="${esc(ex.id)}" data-bad="${esc(g('bad', l))}" data-saved="${esc(g('saved', l))}" data-forgot="${esc(g('forgot', l))}" data-copied="${esc(g('copied', l))}">`,
    `<p>${h.inline(g('openIntro', l))}</p>`,
    `<p class="opener-row"><label for="sy-addr">${g('addr', l)}</label> <input id="sy-addr" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="http://sketchyard.local:6052"> <button type="button" id="sy-save">${g('save', l)}</button> <button type="button" id="sy-forget">${g('forget', l)}</button></p>`,
    `<p class="small" id="sy-msg" role="status"></p>`,
    `<p><a class="btn primary" id="sy-open" hidden>${esc(g('openBtn', l, t))}</a></p>`,
    `<p class="small muted">${esc(g('openNote', l))}</p>`,
    `<h3>${g('ha', l)}</h3>`,
    `<p>${esc(g('haIntro', l))}</p>`,
    `<p class="opener-row"><code id="sy-path">${esc(g('path', l, t))}</code> <button type="button" id="sy-copy">${g('copy', l)}</button></p>`,
    `<p><a href="https://my.home-assistant.io/redirect/supervisor_ingress/?addon=${haAddonSlug()}" rel="noreferrer">${g('haLink', l)}</a> <span class="small muted">${esc(g('haLinkNote', l))}</span></p>`,
    `</div>`,
  );
  P.push(`<p class="small"><a href="${REPO}/tree/main/device-lib/Sketchyard/examples/${ex.id}">${g('source', l)}</a></p>`);
  return { title: m.title, body: P.join('\n') };
}

export const GALLERY_JS = path.join(ROOT, 'tools', 'docs', 'gallery.js');
