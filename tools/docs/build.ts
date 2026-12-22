// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Doku-Seiten der Webseite erzeugen (A13): site/docs/*.html (Englisch) und site/de/docs/*.html (Deutsch).
 *
 *   npx tsx tools/docs/build.ts           schreiben
 *   npx tsx tools/docs/build.ts --check   nur prüfen, ob die Dateien aktuell sind (Exit 1 sonst)
 *
 * Handgeschriebene Seiten: tools/docs/pages/{en,de}/<seite>.md (Markdown, siehe md.ts).
 * Komponenten-Seiten (je Art der Pin-Tabelle eine) entstehen aus den Quellen – Texte der App
 * (web/src/lib/texts.ts + Übersetzung), Generator der Pin-Tabelle (server/src/io.ts) und den
 * Beispielen in components.ts. Keine Skripte, keine externen Anfragen auf den Seiten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { md, inline, esc, type MdBlock } from './md.js';
import { COMPONENTS, rowFor, type DocComponent, type DocOption, type L } from './components.js';
import { allLayouts, boardPins, ioHeader, IO_TYPES, SENSOR_LIBS, type IoItem } from '../../server/src/io.js';
import { listProfiles } from '../../server/src/profiles.js';
import { moduleOf } from '../../server/src/modules.js';
import { boardSvg, pinFunctions, pinState } from '../../server/src/shared/pinsvg.js';
import { setBackgroundLang } from '../../server/src/i18n.js';
import type { DeviceDef } from '../../server/src/store.js';
import { setLangSource } from '../../web/src/lib/i18n.js';
import { ioActions, ioCalls, ioText, paletteText } from '../../web/src/lib/texts.js';
import { ANALOG_MV_MIN_LIB } from '../../server/src/shared/analogcalc.js';
import { examplePage, examplePlans, examplesIndex, GALLERY_CSP, GALLERY_JS, loadExamples, type GalleryHelpers } from './gallery.js';

export type Lang = 'en' | 'de';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAGES_DIR = path.join(ROOT, 'tools', 'docs', 'pages');
const OUT: Record<Lang, string> = { en: path.join(ROOT, 'site', 'docs'), de: path.join(ROOT, 'site', 'de', 'docs') };
const SITE = 'https://skafuu.github.io/sketchyard/';

/** Seitenleiste: Gruppen und Seiten (Datei = <id>.html). Komponenten-Seiten heißen component-<art>. */
export const NAV: { group: L; pages: { id: string; title: L }[] }[] = [
  {
    group: { en: 'Start', de: 'Start' },
    pages: [
      { id: 'index', title: { en: 'Overview', de: 'Überblick' } },
      { id: 'getting-started', title: { en: 'Getting started', de: 'Erste Schritte' } },
      { id: 'docker', title: { en: 'Installation with Docker', de: 'Installation mit Docker' } },
      { id: 'your-code', title: { en: 'Your code', de: 'Dein Code' } },
      { id: 'watch', title: { en: 'Watch variables', de: 'Variablen beobachten' } },
      { id: 'examples', title: { en: 'Examples', de: 'Beispiele' } },
    ],
  },
  {
    group: { en: 'Pin table', de: 'Pin-Tabelle' },
    pages: [{ id: 'components', title: { en: 'All components', de: 'Alle Komponenten' } }, { id: 'own-modules', title: { en: 'Own modules', de: 'Eigene Module' } }, { id: 'module-wizard', title: { en: 'Own module in 10 minutes', de: 'Eigenes Modul in 10 Minuten' } }, { id: 'modbus-tcp', title: { en: 'Modbus TCP (read)', de: 'Modbus TCP (lesen)' } }, { id: 'sensor-modules', title: { en: 'Sensor modules', de: 'Sensor-Module' } }, ...IO_TYPES.map((t) => ({ id: `component-${t}`, title: { en: '', de: '' } }))],
  },
  {
    group: { en: 'Blocks', de: 'Bausteine' },
    pages: (['network', 'ota', 'status', 'logs', 'ha', 'ha_values', 'time', 'persist', 'sleep', 'lora', 'lora_gateway'] as const).map((b) => ({ id: `block-${b}`, title: { en: b, de: b } })),
  },
  {
    group: { en: 'Boards', de: 'Boards' },
    pages: [{ id: 'boards', title: { en: 'Board pinouts', de: 'Board-Pinouts' } }, ...allLayouts().map((b) => ({ id: `board-${b.layout.id}`, title: { en: b.layout.title, de: b.layout.title } }))],
  },
  {
    group: { en: 'Reference', de: 'Nachschlagen' },
    pages: [
      { id: 'ha-entities', title: { en: 'Home Assistant entities', de: 'Home-Assistant-Entitäten' } },
      { id: 'plc', title: { en: 'PLC helpers', de: 'SPS-Bausteine' } },
      { id: 'mcp', title: { en: 'AI interface (MCP)', de: 'KI-Schnittstelle (MCP)' } },
      { id: 'migrate-arduinoha', title: { en: 'Switching from ArduinoHA', de: 'Umstieg von ArduinoHA' } },
      { id: 'phone-flash', title: { en: 'Flashing from the phone', de: 'Flashen vom Handy' } },
      { id: 'faq', title: { en: 'FAQ', de: 'FAQ' } },
    ],
  },
];
export const BLOCKS = ['network', 'ota', 'status', 'logs', 'ha', 'ha_values', 'time', 'persist', 'sleep', 'lora'] as const;

const UI: Record<string, L> = {
  docs: { en: 'Documentation', de: 'Dokumentation' },
  home: { en: 'Home', de: 'Startseite' },
  other: { en: 'Deutsch', de: 'English' },
  wiring: { en: 'Wiring', de: 'Anschluss' },
  table: { en: 'In the pin table', de: 'In der Pin-Tabelle' },
  tableIntro: {
    en: 'Device panel → tab **I/O** → **+ Row**: name, pin, type and the **HA** checkbox. Everything else is under **Options**. The app only offers pins that can do this type and warns about boot pins and conflicts.',
    de: 'Geräte-Panel → Reiter **E/A** → **+ Zeile**: Name, Pin, Art und das Häkchen **HA**. Alles andere steht unter **Optionen**. Die App bietet nur Pins an, die diese Art können, und warnt vor Boot-Pins und Konflikten.',
  },
  field: { en: 'Field in the app', de: 'Feld in der App' },
  key: { en: 'Key in the device file', de: 'Schlüssel in der Gerätedatei' },
  def: { en: 'Default', de: 'Standard' },
  ex: { en: 'Example', de: 'Beispiel' },
  options: { en: 'Options', de: 'Optionen' },
  code: { en: 'In your code', de: 'Im Code' },
  codeIntro: {
    en: 'The row becomes an object `io.{name}` and a constant `{name}` (the GPIO number). The calls also appear in the editor palette (tab I/O next to the files).',
    de: 'Aus der Zeile wird ein Objekt `io.{name}` und eine Konstante `{name}` (die GPIO-Nummer). Die Aufrufe stehen auch in der Palette im Editor (Reiter E/A neben den Dateien).',
  },
  call: { en: 'Call', de: 'Aufruf' },
  meaning: { en: 'Meaning', de: 'Bedeutung' },
  ha: { en: 'Home Assistant', de: 'Home Assistant' },
  haIntro: {
    en: 'With the **HA** checkbox (and the block [ha](block-ha.html) switched on) Sketchyard creates these entities on the device – no code needed:',
    de: 'Mit dem Häkchen **HA** (und eingeschaltetem Baustein [ha](block-ha.html)) legt Sketchyard diese Entitäten am Gerät an – ohne Code:',
  },
  entity: { en: 'Entity', de: 'Entität' },
  name: { en: 'Name', de: 'Name' },
  id: { en: 'Key (part of the unique_id)', de: 'Schlüssel (Teil der unique_id)' },
  example: { en: 'Example', de: 'Beispiel' },
  exampleIntro: {
    en: 'The row in the device file (pins for an ESP32-C3 – the app fills in the pins of your board):',
    de: 'Die Zeile in der Gerätedatei (Pins für einen ESP32-C3 – die App trägt die Pins deines Boards ein):',
  },
  sketch: { en: 'A complete sketch using it:', de: 'Ein vollständiger Sketch damit:' },
  generated: { en: 'What Sketchyard generates', de: 'Was Sketchyard erzeugt' },
  generatedIntro: {
    en: '`sketchyard_io.h` is created at every build from the pin table and included by `sketchyard_config.h`. You never edit it – it is shown here so nothing is hidden.',
    de: '`sketchyard_io.h` entsteht bei jedem Bauen aus der Pin-Tabelle und wird von `sketchyard_config.h` eingebunden. Du bearbeitest sie nie – sie steht hier, damit nichts versteckt ist.',
  },
  libs: { en: 'Libraries', de: 'Bibliotheken' },
  libsIntro: {
    en: 'Saving the pin table adds them to the device in a fixed version (tab Libraries):',
    de: 'Beim Speichern der Pin-Tabelle kommen sie in fester Version zum Gerät (Reiter Bibliotheken):',
  },
  none: { en: 'none', de: 'keine' },
  allTitle: { en: 'Components of the pin table', de: 'Komponenten der Pin-Tabelle' },
  allIntro: {
    en: 'The pin table (device panel → tab **I/O**) lists the inputs, outputs and sensors of a device, like the I/O list of a PLC. Sketchyard creates the objects, adds the libraries and – with the **HA** checkbox – the Home Assistant entities. Your code only uses `io.NAME`.',
    de: 'Die Pin-Tabelle (Geräte-Panel → Reiter **E/A**) listet die Eingänge, Ausgänge und Sensoren eines Geräts, wie die E/A-Liste einer SPS. Sketchyard legt die Objekte an, trägt die Bibliotheken ein und – mit dem Häkchen **HA** – die Home-Assistant-Entitäten. Dein Code nutzt nur `io.NAME`.',
  },
  type: { en: 'Type', de: 'Art' },
  what: { en: 'What it is for', de: 'Wofür' },
  haCol: { en: 'In Home Assistant', de: 'In Home Assistant' },
  generatedNote: {
    en: 'This page is generated from the Sketchyard sources (app texts, pin table generator, device library).',
    de: 'Diese Seite ist aus den Quellen von Sketchyard erzeugt (Texte der App, Generator der Pin-Tabelle, Geräte-Bibliothek).',
  },
  footer: { en: 'No cookies, no tracking, nothing loaded from third parties.', de: 'Keine Cookies, kein Tracking, nichts von Dritten geladen.' },
  imprint: { en: 'Imprint', de: 'Impressum' },
  madeBy: { en: 'Made by', de: 'Gemacht von' },
  edit: { en: 'Improve this page', de: 'Seite verbessern' },
};
const u = (k: string, l: Lang) => UI[k][l];

/** HA-Klasse → Domäne und Beschreibung */
const HA_CLASS: Record<string, { domain: string; text: L }> = {
  HaSwitch: { domain: 'switch', text: { en: 'switch – on/off from HA, shows the real state', de: 'Schalter – an/aus aus HA, zeigt den echten Zustand' } },
  HaBinarySensor: { domain: 'binary_sensor', text: { en: 'binary sensor – on/off', de: 'Binärsensor – an/aus' } },
  HaButtonEvent: { domain: 'event', text: { en: 'event – pressed, double press, held, released', de: 'Ereignis – gedrückt, doppelt, gehalten, losgelassen' } },
  HaNumber: { domain: 'number', text: { en: 'number 0–100 %', de: 'Zahl 0–100 %' } },
  HaLight: { domain: 'light', text: { en: 'light with brightness', de: 'Licht mit Helligkeit' } },
  HaSensor: { domain: 'sensor', text: { en: 'sensor – measured value', de: 'Sensor – Messwert' } },
};

/** Standardwerte, die Wörter sind */
const DEF_DE: Record<string, string> = { 'true (false with pull-down)': 'true (false bei Pull-down)', 'raw = value': 'Rohwert = Wert', true: 'true', '–': '–' };

const DEVICE: DeviceDef = { name: 'my-device', project: 'my-device', board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', options: {} } } as DeviceDef;

function setLang(l: Lang) {
  setLangSource(() => l);
  setBackgroundLang(l);  // Gerätesprache → Namenszusatz der Sensor-Entitäten (Temperatur/Temperature)
}

/** Wert eines Feldes so, wie die App ihn zeigt */
function showValue(key: keyof IoItem, v: unknown, l: Lang): string {
  const f = ioText.f as Record<string, string>;
  const map: Record<string, Record<string, string>> = {
    pull: { up: f.pullUp, down: f.pullDown, none: f.pullNone },
    active: { low: f.activeLow, high: f.activeHigh },
    start: { off: f.startOff, on: f.startOn, restore: f.startRestore },
    ha_as: { number: f.haNumber, light: f.haLight },
  };
  if (map[key] && typeof v === 'string' && map[key][v]) return esc(map[key][v]);
  if (key === 'address' && typeof v === 'number') return `<code>0x${v.toString(16)}</code>`;
  if (key === 'scale' && Array.isArray(v)) return `<code>${v.join(', ')}</code>`;
  if (typeof v === 'string' && v in DEF_DE) return esc(l === 'de' ? DEF_DE[v] : v);
  return `<code>${esc(String(v))}</code>`;
}

function yamlRow(...items: IoItem[]): string {
  const val = (v: unknown): string => (Array.isArray(v) ? `[${v.join(', ')}]` : v && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${k}: ${val(x)}`).join(', ')} }` : typeof v === 'string' && /[:#\s]|^\d/.test(v) ? JSON.stringify(v) : String(v));
  const lines = items.flatMap((it) => Object.entries(it).map(([k, v], i) => `${i ? '    ' : '  - '}${k}: ${val(v)}`));
  return `io:\n${lines.join('\n')}\n`;
}

/** HA-Entitäten aus dem erzeugten Kopf: Klasse, Schlüssel, Name */
function entities(h: string) {
  const out: { cls: string; key: string; name: string }[] = [];
  for (const m of h.matchAll(/^\s+(Ha\w+) (\w+)\{"(\w+)"/gm)) {
    const name = new RegExp(`ha\\.${m[2]}\\.setName\\("([^"]*)"\\)`).exec(h)?.[1] ?? '';
    out.push({ cls: m[1], key: m[3], name });
  }
  return out;
}

/** Entitäten ohne die der Vorzeilen (z. B. Erweiterungsboard) */
function ownEntities(h: string, pre: IoItem[]) {
  const mine = (k: string) => !pre.some((p) => { const n = p.name.toLowerCase(); return k === n || k.startsWith(`${n}_`); });
  return entities(h).filter((e) => mine(e.key));
}

export interface DocSketch {
  page: string;
  lang: Lang;
  code: string;
  io: string[];
}

/** Name und Zweck einer Art: Texte der App, sonst aus dem Manifest (neue Module wie hx711 haben keine App-Texte) */
const typeName = (ty: string, l: Lang) => (ioText.types as Record<string, string>)[ty] ?? moduleOf(ty)?.title[l] ?? ty;
const typeHelpOf = (ty: string, l: Lang) => (ioText.typeHelp as Record<string, string>)[ty] ?? moduleOf(ty)?.help?.[l] ?? '';
/** Aufrufe: [Code, Text, Anweisung?] – App-Liste, sonst calls im Manifest */
function callsOf(ty: string, l: Lang): [string, string, boolean][] {
  const callText = paletteText.calls as Record<string, string>;
  if (ioCalls[ty]) return ioCalls[ty].map(([e, k]) => [e, callText[k] ?? '', ioActions.has(k)]);
  return (moduleOf(ty)?.calls ?? []).map((c) => [c.code, c.text[l], !!c.action]);
}

function componentPage(c: DocComponent, l: Lang, sketches: DocSketch[]): { title: string; body: string } {
  const it = rowFor(c.row, 'esp32c3');
  const pre = (c.pre ?? []).map((r) => rowFor(r, 'esp32c3'));
  const name = typeName(c.type, l);
  const title = `${name}${name !== c.type.toUpperCase() && name !== c.type ? ` <small>${c.type}</small>` : ''}`;
  const help = typeHelpOf(c.type, l);
  const wiring = c.wiring?.[l] ?? (ioText.sensorWiring as Record<string, string>)[c.type];
  const f = ioText.f as Record<string, string>;
  const P: string[] = [];
  P.push(`<h1>${title}</h1>`, `<p class="lead">${esc(help)}</p>`);
  P.push(`<h2 id="wiring">${u('wiring', l)}</h2>`, `<p>${inline(wiring)}</p>`);
  P.push(`<h2 id="pin-table">${u('table', l)}</h2>`, `<p>${inline(u('tableIntro', l))}</p>`);
  const optRows = c.options.map((o: DocOption) => {
    const exV = (it as unknown as Record<string, unknown>)[o.key];
    return `<tr><td>${esc(f[o.label] ?? moduleOf(c.type)?.params?.[o.key]?.title?.[l] ?? o.label)}</td><td><code>${o.key}</code></td><td>${showValue(o.key, o.def, l)}</td><td>${exV === undefined ? '' : showValue(o.key, exV, l)}</td></tr>`;
  });
  P.push(
    `<h3 id="options">${u('options', l)}</h3>`,
    `<div class="tablewrap"><table><tr><th>${u('field', l)}</th><th>${u('key', l)}</th><th>${u('def', l)}</th><th>${u('ex', l)}</th></tr>`,
    `<tr><td>${esc(f.label)}</td><td><code>label</code></td><td>${esc(f.labelPh)}</td><td>${it.label ? `<code>${esc(it.label)}</code>` : ''}</td></tr>`,
    ...optRows,
    '</table></div>',
  );
  if (c.note) P.push(`<div class="callout"><p>${inline(c.note[l])}</p></div>`);
  if (c.extra) {
    const x = c.extra;
    const t = (s: string | L) => inline((typeof s === 'string' ? s : s[l]).replace(/\{v\}/g, ANALOG_MV_MIN_LIB));
    P.push(`<h3 id="${x.id}">${esc(x.title[l])}</h3>`, ...x.paras.map((p) => `<p>${t(p)}</p>`));
    if (x.table) P.push(`<div class="tablewrap"><table><tr>${x.table.head.map((h) => `<th>${t(h)}</th>`).join('')}</tr>`, ...x.table.rows.map((r) => `<tr>${r.map((c2) => `<td>${t(c2)}</td>`).join('')}</tr>`), '</table></div>');
    P.push(...(x.after ?? []).map((p) => `<p>${t(p)}</p>`));
  }

  P.push(`<h2 id="code">${u('code', l)}</h2>`, `<p>${inline(u('codeIntro', l).replace(/\{name\}/g, it.name))}</p>`);
  P.push(
    `<div class="tablewrap"><table><tr><th>${u('call', l)}</th><th>${u('meaning', l)}</th></tr>`,
    ...callsOf(c.type, l).map(([e, txt, act]) => `<tr><td><code>io.${it.name}${esc(e)}${act ? ';' : ''}</code></td><td>${esc(txt)}</td></tr>`),
    '</table></div>',
  );

  const h = ioHeader(DEVICE, [...pre, it], { withLib: true, ha: true, boardTitle: 'ESP32-C3', family: 'esp32c3' });
  P.push(`<h2 id="home-assistant">${u('ha', l)}</h2>`, `<p>${inline(u('haIntro', l))}</p>`);
  P.push(
    `<div class="tablewrap"><table><tr><th>${u('entity', l)}</th><th>${u('name', l)}</th><th>${u('id', l)}</th></tr>`,
    ...ownEntities(h, pre).map((e) => `<tr><td><code>${HA_CLASS[e.cls]?.domain ?? e.cls}</code> – ${esc(HA_CLASS[e.cls]?.text[l] ?? '')}</td><td>${esc(e.name)}</td><td><code>${e.key}</code></td></tr>`),
    '</table></div>',
  );

  P.push(`<h2 id="example">${u('example', l)}</h2>`, `<p>${u('exampleIntro', l)}</p>`, `<pre><code class="lang-yaml">${esc(yamlRow(...pre, it))}</code></pre>`);
  P.push(`<p>${u('sketch', l)}</p>`, `<pre><code class="lang-cpp">${esc(c.sketch)}</code></pre>`);
  sketches.push({ page: `component-${c.type}`, lang: l, code: c.sketch, io: [c.type] });

  const libs = SENSOR_LIBS[c.type];
  if (libs?.length) P.push(`<h2 id="libraries">${u('libs', l)}</h2>`, `<p>${u('libsIntro', l)}</p>`, `<ul>${libs.map((x) => `<li><code>${esc(x)}</code></li>`).join('')}</ul>`);

  P.push(`<details class="gen"><summary>${u('generated', l)}</summary><p>${inline(u('generatedIntro', l))}</p><pre><code class="lang-cpp">${esc(h)}</code></pre></details>`);
  P.push(`<p class="muted small">${u('generatedNote', l)}</p>`);
  return { title: name, body: P.join('\n') };
}

function componentsIndex(l: Lang): string {
  const rows = COMPONENTS.map((c) => {
    const pre = (c.pre ?? []).map((r) => rowFor(r, 'esp32c3'));
    const h = ioHeader(DEVICE, [...pre, rowFor(c.row, 'esp32c3')], { withLib: true, ha: true, family: 'esp32c3' });
    const ents = [...new Set(ownEntities(h, pre).map((e) => HA_CLASS[e.cls]?.domain ?? e.cls))].join(', ');
    return `<tr><td><a href="component-${c.type}.html">${esc(typeName(c.type, l))}</a></td><td>${esc(typeHelpOf(c.type, l))}</td><td><code>${ents}</code></td></tr>`;
  });
  return [
    `<h1>${u('allTitle', l)}</h1>`,
    `<p class="lead">${inline(u('allIntro', l))}</p>`,
    `<div class="tablewrap"><table><tr><th>${u('type', l)}</th><th>${u('what', l)}</th><th>${u('haCol', l)}</th></tr>`,
    ...rows,
    '</table></div>',
    `<div class="callout"><p>${esc(ioText.bootNote)}</p></div>`,
    `<p class="muted small">${u('generatedNote', l)}</p>`,
  ].join('\n');
}

const BT: Record<string, L> = {
  boardsTitle: { en: 'Board pinouts', de: 'Board-Pinouts' },
  boardsIntro: {
    en: 'Sketchyard draws these boards itself from its pin files – the same data the pin table checks against. Top view; check the print on your board. In the app the picture is in the board selection and in tab **I/O**, with your pins marked.',
    de: 'Sketchyard zeichnet diese Boards selbst aus seinen Pin-Dateien – dieselben Daten, gegen die die Pin-Tabelle prüft. Ansicht von oben; vergleiche mit dem Aufdruck auf deinem Board. In der App steht das Bild in der Board-Auswahl und im Reiter **E/A**, mit deinen Pins markiert.',
  },
  other: {
    en: 'Other boards: the app shows the pin list of the chip and suggests a board with picture from the same family.',
    de: 'Andere Boards: Die App zeigt die Pin-Liste des Chips und schlägt ein Board mit Bild aus derselben Familie vor.',
  },
  inArduino: { en: 'In the board list', de: 'In der Board-Liste' },
  profile: { en: 'hardware profile', de: 'Hardware-Profil' },
  pin: { en: 'Pin', de: 'Pin' },
  print: { en: 'Print', de: 'Aufdruck' },
  fn: { en: 'Functions', de: 'Funktionen' },
  note: { en: 'Note', de: 'Hinweis' },
  care: { en: 'take care (boot/serial/onboard)', de: 'Vorsicht (Start/Seriell/auf dem Board belegt)' },
  off: { en: 'not usable', de: 'nicht nutzbar' },
  pwr: { en: 'supply (+)', de: 'Versorgung (+)' },
  absent: { en: 'Not on the header', de: 'Nicht an der Stiftleiste' },
  pos: { en: 'L = left, R = right header, counted from the top.', de: 'L = linke, R = rechte Stiftleiste, von oben gezählt.' },
  posIn: { en: 'Double header: L/R = outer row, Li/Ri = inner row.', de: 'Doppelte Stiftleiste: L/R = äußere Reihe, Li/Ri = innere Reihe.' },
  source: { en: 'Source', de: 'Quelle' },
  unchecked: { en: 'Orientation from the manufacturer documents, not checked on a real board.', de: 'Ausrichtung nach Herstellerunterlagen, nicht am echten Board geprüft.' },
  wokwi: { en: 'Orientation from the manufacturer documents, cross-checked with Wokwi data; not checked on a real board.', de: 'Ausrichtung nach Herstellerunterlagen, mit Wokwi-Daten abgeglichen; nicht am echten Board geprüft.' },
  printHint: { en: 'Printable (A4): print this page from the browser.', de: 'Druckbar (A4): diese Seite im Browser drucken.' },
};
const bt = (k: string, l: Lang) => BT[k][l];

function boardPage(chip: string, id: string, l: Lang): { title: string; body: string } {
  const lay = allLayouts().find((x) => x.layout.id === id)!.layout;
  const boardId = Object.keys(lay.boards)[0];
  const b = boardPins(chip, boardId, {}, id)!;
  const ly = b.layouts.find((x) => x.id === id)!;
  // Bild eines Hardware-Profils auf generischem Board (ESP-01): Profil, Flash-Hinweis und eigene Pin-Hinweise
  const prof = listProfiles().find((p) => p.layout === id);
  for (const p of b.pins) {
    const n = prof?.notes[p.gpio];
    if (n) {
      if (p.strap) p.strap = n;
      else p.warn = n;
    }
  }
  const titles = Object.fromEntries(b.pins.map((p) => [p.gpio, [p.label, pinFunctions(p)].filter(Boolean).join(' · ')]));
  const pins = (s: typeof ly.left) => s.filter((p) => p.kind !== 'gap');
  // doppelte Leiste (D1 Mini ESP32): außen L/R, innen Li/Ri
  const side = (s: typeof ly.left | undefined, k: string) => pins(s ?? []).map((p, i) => ({ p, pos: `${k}${i + 1}` }));
  const rows = [...side(ly.left, 'L'), ...side(ly.leftIn, 'Li'), ...side(ly.rightIn, 'Ri'), ...side(ly.right, 'R')].map(({ p, pos }) => {
    const f = p.gpio !== undefined ? b.pins.find((x) => x.gpio === p.gpio) : undefined;
    const note = f ? (f.error ?? f.onboard ?? f.strap ?? f.warn ?? f.note ?? '') : '';
    return `<tr${p.kind !== 'gpio' ? ' class="muted"' : ''}><td>${pos}</td><td><code>${esc(p.silk)}</code></td><td>${p.gpio ?? ''}</td><td>${f ? esc(pinFunctions(f)) : ''}</td><td>${esc(note)}</td></tr>`;
  });
  const absent = Object.entries(ly.absent).filter(([g]) => pinState(b.pins.find((p) => p.gpio === Number(g))) !== 'off');
  const P = [
    `<h1>Pinout: ${esc(ly.title)}</h1>`,
    `<p class="lead">${bt('inArduino', l)}: ${Object.values(ly.boards).map((n) => `<b>${esc(n)}</b>`).join(', ')}${prof ? ` + ${bt('profile', l)} <b>${esc(prof.title)}</b>` : ''} · Chip ${esc(b.title)}</p>`,
    prof?.flash ? `<p class="small">${esc(prof.flash)}</p>` : '',
    `<div class="pinimg">${boardSvg(ly, b.pins, { titles })}</div>`,
    `<p class="pinlegend small"><span><i class="ring"></i>${bt('care', l)}</span> <span><i class="off"></i>${bt('off', l)}</span> <span><i class="pwr"></i>${bt('pwr', l)}</span> <span><i class="gnd"></i>GND</span></p>`,
    absent.length ? `<p class="small">${bt('absent', l)}: ${absent.map(([g, w]) => `GPIO${g} – ${esc(w)}`).join('; ')}</p>` : '',
    `<p class="small muted">${bt('pos', l)} ${ly.leftIn ? `${bt('posIn', l)} ` : ''}${bt('printHint', l)}</p>`,
    `<div class="tablewrap"><table class="pintab"><tr><th>${bt('pin', l)}</th><th>${bt('print', l)}</th><th>GPIO</th><th>${bt('fn', l)}</th><th>${bt('note', l)}</th></tr>`,
    ...rows,
    '</table></div>',
    `<p class="muted small">${bt('source', l)}: ${esc(ly.source)} · ${esc(b.source)}${ly.checked === 'real' ? '' : ` <em>${bt(ly.checked === 'wokwi' ? 'wokwi' : 'unchecked', l)}</em>`}</p>`,
    `<p class="muted small">${u('generatedNote', l)}</p>`,
  ];
  return { title: `Pinout: ${ly.title}`, body: P.filter(Boolean).join('\n') };
}

function boardsIndex(l: Lang): string {
  const cards = allLayouts().map(({ chip, layout: ly }) => {
    const b = boardPins(chip, Object.keys(ly.boards)[0], {}, ly.id)!;
    return `<a class="boardcard" href="board-${ly.id}.html">${boardSvg(b.layouts.find((x) => x.id === ly.id)!, b.pins, { thumb: true })}<span>${esc(ly.title)}</span></a>`;
  });
  return [`<h1>${bt('boardsTitle', l)}</h1>`, `<p class="lead">${inline(bt('boardsIntro', l))}</p>`, `<div class="boardgrid">${cards.join('')}</div>`, `<p>${bt('other', l)}</p>`].join('\n');
}

function navTitle(id: string, l: Lang): string {
  if (id.startsWith('component-')) return typeName(id.slice(10), l);
  for (const g of NAV) for (const p of g.pages) if (p.id === id) return p.title[l];
  return id;
}

/** extra.gallery: Galerie-Seite – strenge CSP, auf Wunsch das eigene Skript gallery.js (sonst kein Skript) */
function layout(l: Lang, id: string, title: string, body: string, extra: { gallery?: boolean; script?: boolean } = {}): string {
  const up = l === 'en' ? '../' : '../../';
  const other = l === 'en' ? `../de/docs/${id}.html` : `../../docs/${id}.html`;
  const homeHref = l === 'en' ? '../' : '../';
  const nav = NAV.map(
    (g) =>
      `<div class="navgroup"><div class="navhead">${g.group[l]}</div>${g.pages
        .map((p) => `<a href="${p.id}.html"${p.id === id ? ' aria-current="page"' : ''}${p.id.startsWith('block-') ? ' class="mono"' : ''}>${esc(navTitle(p.id, l))}</a>`)
        .join('')}</div>`,
  ).join('\n');
  const plain = title.replace(/<[^>]+>/g, '').trim();
  const canon = `${SITE}${l === 'de' ? 'de/' : ''}docs/${id}.html`;
  return `<!DOCTYPE html>
<html lang="${l}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${extra.gallery ? `\n<meta http-equiv="Content-Security-Policy" content="${GALLERY_CSP}">` : ''}
<title>${esc(plain)} – Sketchyard ${u('docs', l)}</title>
<link rel="canonical" href="${canon}">
<link rel="alternate" hreflang="en" href="${SITE}docs/${id}.html">
<link rel="alternate" hreflang="de" href="${SITE}de/docs/${id}.html">
<link rel="icon" href="${up}img/logo.png">
<link rel="stylesheet" href="${up}style.css">${extra.script ? `\n<script src="${up}gallery.js" defer></script>` : ''}
</head>
<body class="docs">
<header class="top">
  <div class="wrap wide">
    <a class="brand" href="${homeHref}"><img src="${up}img/logo.png" alt="">Sketchyard</a>
    <nav class="menu">
      <a href="index.html">${u('docs', l)}</a>
      <a href="getting-started.html">${navTitle('getting-started', l)}</a>
      <a href="components.html">${navTitle('components', l)}</a>
      <a href="faq.html">FAQ</a>
      <a href="https://github.com/SkaFUU/sketchyard">GitHub</a>
    </nav>
    <a class="lang" href="${other}" hreflang="${l === 'en' ? 'de' : 'en'}" lang="${l === 'en' ? 'de' : 'en'}">${u('other', l)}</a>
  </div>
</header>
<div class="wrap wide docgrid">
<nav class="side" aria-label="${u('docs', l)}">
${nav}
</nav>
<main class="doc">
${body}
</main>
</div>
<footer>
  <div class="wrap wide">
    <span>${u('madeBy', l)} <a href="https://www.mt-automation.at/">MT-Automation</a> · <a href="https://www.mt-automation.at/impressum.html">${u('imprint', l)}</a></span>
    <span>${u('footer', l)}</span>
    <span><a href="https://github.com/SkaFUU/sketchyard">GitHub</a> · <a href="https://github.com/SkaFUU/sketchyard/issues">Issues</a></span>
  </div>
</footer>
</body>
</html>
`;
}

/** Alle Seiten erzeugen: Dateiname → Inhalt, dazu die Sketche für den Bau-Test. */
export function buildAll(): { files: Map<string, string>; sketches: DocSketch[]; missing: string[] } {
  const files = new Map<string, string>();
  const sketches: DocSketch[] = [];
  const missing: string[] = [];
  const examples = loadExamples();
  const pageIds = new Set(NAV.flatMap((g) => g.pages.map((p) => p.id)));
  for (const l of ['en', 'de'] as Lang[]) {
    setLang(l);
    const gh: GalleryHelpers = { inline, typeName, pageIds };
    for (const g of NAV)
      for (const p of g.pages) {
        let title: string;
        let body: string;
        if (p.id === 'examples') {
          files.set(path.join(OUT[l], 'examples.html'), layout(l, p.id, p.title[l], examplesIndex(examples, l, gh), { gallery: true }));
          continue;
        } else if (p.id.startsWith('component-')) {
          const c = COMPONENTS.find((x) => `component-${x.type}` === p.id);
          if (!c) {
            missing.push(`${l}: ${p.id} (components.ts)`);
            continue;
          }
          ({ title, body } = componentPage(c, l, sketches));
        } else if (p.id === 'components') {
          title = u('allTitle', l);
          body = componentsIndex(l);
        } else if (p.id === 'boards') {
          title = bt('boardsTitle', l);
          body = boardsIndex(l);
        } else if (p.id.startsWith('board-')) {
          const x = allLayouts().find((b) => `board-${b.layout.id}` === p.id)!;
          ({ title, body } = boardPage(x.chip, x.layout.id, l));
        } else {
          const file = path.join(PAGES_DIR, l, `${p.id}.md`);
          if (!fs.existsSync(file)) {
            missing.push(`${l}: ${path.relative(ROOT, file)}`);
            continue;
          }
          const blocks: MdBlock[] = [];
          body = md(fs.readFileSync(file, 'utf8'), blocks);
          title = /<h1>(.*?)<\/h1>/.exec(body)?.[1] ?? p.id;
          for (const b of blocks) if (b.lang === 'ino') sketches.push({ page: p.id, lang: l, code: b.code, io: b.io });
        }
        files.set(path.join(OUT[l], `${p.id}.html`), layout(l, p.id, title, body));
      }
    // Beispiel-Galerie (A35 Teil 4): je Beispiel eine Seite (nicht in der Seitenleiste) und statische Pläne
    for (const ex of examples) {
      const plans = examplePlans(ex, l, missing);
      for (const pl of plans) files.set(path.join(OUT[l], pl.file), pl.html);
      const { title, body } = examplePage(ex, l, plans, gh);
      files.set(path.join(OUT[l], `example-${ex.id}.html`), layout(l, `example-${ex.id}`, title, body, { gallery: true, script: true }));
    }
  }
  files.set(path.join(ROOT, 'site', 'gallery.js'), fs.readFileSync(GALLERY_JS, 'utf8'));
  setLang('en');
  return { files, sketches, missing };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const check = process.argv.includes('--check');
  const { files, missing } = buildAll();
  if (missing.length) {
    console.error(`Fehlende Seiten:\n  ${missing.join('\n  ')}`);
    process.exit(1);
  }
  const stale: string[] = [];
  for (const [f, c] of files) {
    const cur = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
    if (cur === c) continue;
    if (check) stale.push(path.relative(ROOT, f));
    else {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, c);
    }
  }
  // Dateien, die zu keiner Seite mehr gehören
  for (const dir of (['en', 'de'] as Lang[]).flatMap((l) => [OUT[l], path.join(OUT[l], 'plans')]))
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const full = path.join(dir, f);
      if (f.endsWith('.html') && !files.has(full)) {
        if (check) stale.push(`${path.relative(ROOT, full)} (übrig)`);
        else fs.unlinkSync(full);
      }
    }
  if (check) {
    if (stale.length) {
      console.error(`Doku nicht aktuell – npx tsx tools/docs/build.ts ausführen:\n  ${stale.join('\n  ')}`);
      process.exit(1);
    }
    console.log(`Doku aktuell (${files.size} Seiten)`);
  } else console.log(`${files.size} Seiten geschrieben`);
}
