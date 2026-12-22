// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Prüfung der Doku-Seiten (A13) – vor jedem Release.
 *
 *   npx tsx tools/test/docs-check.ts                 Inhalt prüfen (ohne Server)
 *   npx tsx tools/test/docs-check.ts --bauen         dazu jeden Sketch der Doku bauen (laufende Instanz)
 *   npx tsx tools/test/docs-check.ts --bauen --voll  auf ESP32-C3, ESP8266 und Pico 2 (W5500) statt nur ESP32-C3
 *   [--url http://localhost:6062] [--nur component-relay,getting-started]
 *
 * Inhalt: jede Art der Pin-Tabelle und jeder Baustein hat eine Seite (EN + DE), die Seiten in site/
 * sind aktuell (tools/docs/build.ts), die Standardwerte der Komponenten-Seiten stimmen mit dem
 * Generator überein, alle internen Links und Anker gibt es, keine privaten Daten.
 * Bauen: wie tools/test/examples-build.ts – Gerät „doc-…“ anlegen (Vorlage, Bausteine + ha), Pin-Tabelle
 * und .ino setzen, bauen, aufräumen. Geflasht wird nichts. Exit 1 bei einem Fehler.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildAll, BLOCKS } from '../docs/build.js';
import { GALLERY_CSP, haAddonSlug, loadExamples } from '../docs/gallery.js';
import { STATIC_CSP } from '../../server/src/wiring/wiring.js';
import { COMPONENTS, rowFor } from '../docs/components.js';
import { ioHeader, IO_TYPES, type IoItem } from '../../server/src/io.js';
import type { DeviceDef } from '../../server/src/store.js';

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const BAUEN = args.includes('--bauen');
const VOLL = args.includes('--voll');
const NUR = opt('--nur')?.split(',');
const BASE = (opt('--url') ?? 'http://localhost:6062').replace(/\/$/, '');

const errors: string[] = [];
const ok = (cond: unknown, msg: string) => {
  if (!cond) errors.push(msg);
};

// ---------- 1. Vollständig und aktuell ----------
const { files, sketches, missing } = buildAll();
for (const m of missing) errors.push(`fehlt: ${m}`);
for (const t of IO_TYPES) ok(COMPONENTS.some((c) => c.type === t), `components.ts: keine Komponente „${t}“`);
for (const l of ['', 'de/'])
  for (const id of [...IO_TYPES.map((t) => `component-${t}`), ...BLOCKS.map((b) => `block-${b}`), 'getting-started', 'faq', 'migrate-arduinoha'])
    ok([...files.keys()].some((f) => f.replace(/\\/g, '/').endsWith(`site/${l}docs/${id}.html`)), `keine Seite site/${l}docs/${id}.html`);
let stale = 0;
for (const [f, c] of files) if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== c) stale++;
ok(!stale, `${stale} Seiten nicht aktuell – npx tsx tools/docs/build.ts ausführen`);
console.log(`Seiten: ${files.size}, Sketche: ${sketches.length}`);

// ---------- 2. Standardwerte = Generator ----------
const DEV = { name: 'd', project: 'd', board: { core: '', fqbn: 'esp32:esp32:esp32c3', options: {} } } as unknown as DeviceDef;
const hdr = (it: IoItem, pre: IoItem[] = []) => ioHeader(DEV, [...pre, it], { withLib: true, ha: true, family: 'esp32c3' });
let nDef = 0;
for (const c of COMPONENTS)
  for (const o of c.options) {
    if (o.ctor === undefined) continue;
    const base = rowFor(c.row, 'esp32c3') as unknown as Record<string, unknown>;
    const without = { ...base };
    delete without[o.key];
    const withDef = { ...base, [o.key]: o.ctor };
    nDef++;
    const pre = (c.pre ?? []).map((r) => rowFor(r, 'esp32c3'));
    ok(hdr(without as unknown as IoItem, pre) === hdr(withDef as unknown as IoItem, pre), `${c.type}.${o.key}: Standard ${String(o.ctor)} laut Doku ≠ Standard des Generators`);
  }
console.log(`Standardwerte geprüft: ${nDef}`);

// ---------- 3. Links, Anker, private Daten ----------
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..');
// Allgemeine Muster (im Repo): private IPv4-Netze, Mail-Adressen, Windows-Benutzerpfade, Token-Formate,
// Klartext-Passwörter in YAML. Beispiele nutzen 192.0.2.x (RFC 5737).
const DENY: RegExp[] = [
  /\b192\.168\.\d{1,3}\.\d{1,3}\b/,
  /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/,
  /\b172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/,
  /[\w.+-]+@(?!users\.noreply\.github\.com)[a-z][\w-]*\.[a-z]{2,}\b/i,
  /[A-Z]:\\Users\\/i,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bsk-ant-[\w-]{10,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\./,
  /(wifi|mqtt|ota|ap)_password:\s*["']?(?!!secret)\w{4,}/,
];
// Private Begriffe (Namen, Hostnamen, MAC …) nur lokal: .private/deny.json { "patterns": [regex …] }
const denyFile = path.join(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..'), '.private', 'deny.json');
if (fs.existsSync(denyFile)) {
  const p = (JSON.parse(fs.readFileSync(denyFile, 'utf8')) as { patterns?: string[] }).patterns ?? [];
  for (const s of p) DENY.push(new RegExp(s, 'i'));
  console.log(`private Sperrliste: ${p.length} Muster`);
} else console.log('Hinweis: keine .private/deny.json – nur allgemeine Muster geprüft');
// Werte aus der secrets.yaml der lokalen Instanz (falls vorhanden): nur prüfen, nie ausgeben
const secFile = path.join(process.env.SKETCHYARD_DATA || path.join(process.env.LOCALAPPDATA || '', 'Sketchyard'), 'secrets.yaml');
const SECRETS: [string, string][] = fs.existsSync(secFile)
  ? [...fs.readFileSync(secFile, 'utf8').matchAll(/^(\w+):\s*["']?([^"'\r\n#]+?)["']?\s*$/gm)].map((m) => [m[1], m[2]] as [string, string]).filter(([, v]) => v.length >= 6)
  : [];
if (SECRETS.length) console.log(`Secret-Werte geprüft: ${SECRETS.length} (Werte werden nie ausgegeben)`);
let nLinks = 0;
for (const [f, c] of files) {
  const rel = path.relative(ROOT, f);
  for (const re of DENY) ok(!re.test(c), `${rel}: verbotener Inhalt ${re}`);
  for (const [k, v] of SECRETS) ok(!c.includes(v), `${rel}: enthält den Wert des Secrets „${k}“`);
  // einziges erlaubtes Skript: die eigene Datei gallery.js auf den Beispiel-Seiten (mit CSP), nie Inline-Code
  const own = /^<script src="(\.\.\/)+gallery\.js" defer><\/script>$/m;
  const isEx = /[\\/]example-[A-Za-z]\w*\.html$/.test(f);
  if (f.endsWith('.js')) ok(!/<|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|fetch\(|XMLHttpRequest|sendBeacon|WebSocket/.test(c), `${rel}: verbotener Aufruf im Skript`);
  else {
    ok(!/<script/i.test(isEx ? c.replace(own, '') : c), `${rel}: <script> auf der Seite`);
    if (isEx) ok(own.test(c), `${rel}: gallery.js fehlt`);
  }
  if (/[\\/](example-[A-Za-z]\w*|examples)\.html$/.test(f)) {
    ok(c.includes(`http-equiv="Content-Security-Policy" content="${GALLERY_CSP}"`), `${rel}: CSP fehlt`);
    ok(!/\sstyle="/.test(c), `${rel}: style-Attribut (CSP erlaubt nur style.css)`);
  }
  if (/[\\/]plans[\\/]/.test(f)) ok(c.includes(`content="${STATIC_CSP}"`) && !/<script|<button|href=/i.test(c), `${rel}: Plan nicht statisch`);
  ok(!/(src|href)="(https?:)?\/\/(?!skafuu\.github\.io)[^"]*\.(css|js|woff2?|png|svg)"/i.test(c), `${rel}: externe Ressource`);
  for (const m of c.matchAll(/href="([^"]+)"/g)) {
    const h = m[1];
    if (/^(https?:|mailto:)/.test(h)) continue;
    nLinks++;
    const [p, anchor] = h.split('#');
    let target = p ? path.resolve(path.dirname(f), p) : f;
    if (p.endsWith('/') || p === '..' || p === '../') target = path.join(target, 'index.html');
    const content = files.get(target) ?? (fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null);
    ok(content !== null, `${rel}: Link ins Leere: ${h}`);
    if (content && anchor) ok(new RegExp(`id="${anchor}"`).test(content), `${rel}: Anker fehlt: ${h}`);
  }
}
console.log(`Interne Links geprüft: ${nLinks}`);

// ---------- 3b. Beispiel-Galerie (A35 Teil 4) ----------
{
  const exs = loadExamples();
  const keys = [...files.keys()].map((f) => f.replace(/\\/g, '/'));
  const has = (rel: string) => keys.some((k) => k.endsWith(`/${rel}`));
  for (const ex of exs)
    for (const l of ['', 'de/']) ok(has(`site/${l}docs/example-${ex.id}.html`), `keine Galerie-Seite site/${l}docs/example-${ex.id}.html`);
  ok(has('site/gallery.js'), 'site/gallery.js fehlt');
  ok(has('site/docs/examples.html') && has('site/de/docs/examples.html'), 'Übersicht examples.html fehlt');
  const wx = exs.find((e) => e.id === 'WeatherStation');
  ok(wx && has('site/docs/plans/WeatherStation-esp32c3.html'), 'Plan WeatherStation (ESP32-C3) fehlt');
  // HA-Slug wie der Supervisor: sha1(Repo-URL)[0:8]_slug
  ok(haAddonSlug() === 'bf02809f_sketchyard', `HA-App-Slug ${haAddonSlug()}`);
  // Adressprüfung von gallery.js in einer leeren Umgebung (kein DOM)
  const sb: Record<string, unknown> = { URL };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'site', 'gallery.js'), 'utf8'), sb);
  const G = sb.SketchyardGallery as { base: (s: unknown) => string | null; openUrl: (b: string, id: string) => string };
  const good: [string, string][] = [
    ['http://sketchyard.local:6052', 'http://sketchyard.local:6052'],
    ['https://ha.example.org/sy/', 'https://ha.example.org/sy'],
    ['192.0.2.7:6052', 'http://192.0.2.7:6052'],
    ['localhost:6052', 'http://localhost:6052'],
    ['  HTTP://Example.org  ', 'http://example.org'],
  ];
  for (const [inp, want] of good) ok(G.base(inp) === want, `gallery.js: ${JSON.stringify(inp)} → ${G.base(inp)} statt ${want}`);
  const bad = ['javascript:alert(1)', 'JavaScript://x%0aalert(1)', 'data:text/html,<b>x</b>', 'file:///C:/x', 'ftp://x', 'http://user:pw@host', 'http://host/?a=1', 'http://host/#x', '//evil.example', '\\\\evil\\share', '/\\evil.example', '', null, 'x'.repeat(400)];
  for (const b of bad) ok(G.base(b) === null, `gallery.js: ${JSON.stringify(b)} nicht abgelehnt (${G.base(b)})`);
  const evil = G.base('http://host/"><script>x</script>');
  ok(!evil || !/[<>"]/.test(evil), `gallery.js: Sonderzeichen nicht maskiert: ${evil}`);
  ok(G.openUrl('http://h:1', 'Weather"<x>') === 'http://h:1/#/new?example=Weather%22%3Cx%3E', 'gallery.js: Beispiel-ID nicht kodiert');
  console.log(`Galerie geprüft: ${exs.length} Beispiele, ${good.length + bad.length + 2} Adressfälle`);
}

if (errors.length) {
  console.error(`\n✖ ${errors.length} Fehler:\n  ${errors.join('\n  ')}`);
  if (!BAUEN) process.exit(1);
} else console.log('✔ Inhalt in Ordnung');

// ---------- 4. Sketche bauen ----------
if (BAUEN) {
  interface Board {
    label: string;
    core: string;
    fqbn: string;
    options: Record<string, string>;
    family: 'esp32c3' | 'esp8266' | 'rp2040';
  }
  const BOARDS: Board[] = [
    { label: 'ESP32-C3', core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32c3', options: {}, family: 'esp32c3' },
    ...(VOLL
      ? [
          { label: 'ESP8266', core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', options: {}, family: 'esp8266' as const },
          { label: 'Pico 2 W5500', core: 'rp2040:rp2040@5.6.1', fqbn: 'rp2040:rp2040:wiznet_5500_evb_pico2', options: { flash: '2097152_1048576' }, family: 'rp2040' as const },
        ]
      : []),
  ];
  async function api<T>(method: string, p: string, body?: unknown): Promise<T> {
    const r = await fetch(`${BASE}/${p}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
    const j = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
    if (!r.ok) throw new Error(j.error ?? j.message ?? `${r.status} ${p}`);
    return j;
  }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // gleiche Sketche (EN/DE) nur einmal
  const uniq = new Map<string, { pages: string[]; code: string; io: string[] }>();
  for (const s of sketches) {
    const k = `${s.io.join(',')}\n${s.code}`;
    const u = uniq.get(k);
    if (u) u.pages.push(`${s.lang}:${s.page}`);
    else uniq.set(k, { pages: [`${s.lang}:${s.page}`], code: s.code, io: s.io });
  }
  const list = [...uniq.values()].filter((u) => !NUR || u.pages.some((p) => NUR.includes(p.split(':')[1])));
  console.log(`\n${list.length} Sketche × ${BOARDS.length} Board(s) gegen ${BASE}\n`);
  let bad = 0;
  let n = 0;
  let total = 0;
  for (const u of list) {
    n++;
    for (const b of BOARDS) {
      if (b.family !== 'esp32c3' && u.io.some((t) => COMPONENTS.find((x) => x.type === t)?.esp32Only)) continue;  // nur ESP32
      if (b.family === 'esp8266' && u.io.some((t) => COMPONENTS.find((x) => x.type === t)?.noEsp8266)) continue;
      total++;
      const name = `doc-${n}-${b.family}`;
      const t0 = Date.now();
      let info = '';
      let good = false;
      try {
        await api('DELETE', `api/devices/${name}`, {}).catch(() => {});
        await api('DELETE', `api/projects/${name}`, { confirm: name }).catch(() => {});
        await api('POST', 'api/devices', { name, project: name, newProject: true, core: b.core, fqbn: b.fqbn, options: b.options, ota: { host: '' } });
        const time = /node\.(time|timeValid|sun|timeSinceSync|timeSource)\(/.test(u.code);
        await api('PUT', `api/devices/${name}/blocks`, { enabled: true, ha: true, ...(time ? { time: true } : {}) });
        const rows = u.io.map((t) => {
          const c = COMPONENTS.find((x) => x.type === t);
          if (!c) throw new Error(`io=${t}: keine Komponente`);
          return [...(c.pre ?? []).map((r) => rowFor(r, b.family)), rowFor(c.row, b.family)];
        }).flat();
        if (rows.length) await api('PUT', `api/devices/${name}/io`, { io: rows });
        await api('PUT', `api/projects/${name}/file?path=${encodeURIComponent(`${name}.ino`)}`, { content: u.code });
        const { job } = await api<{ job: string }>('POST', `api/devices/${name}/build`, {});
        let s: { state: string; error?: string; log?: string[] };
        do {
          await sleep(2000);
          s = await api('GET', `api/jobs/${job}`);
        } while (s.state === 'queued' || s.state === 'running');
        good = s.state === 'done';
        if (!good) info = `${s.error ?? s.state}\n${(s.log ?? []).filter((l) => /error|Fehler/i.test(l)).slice(0, 8).map((l) => `      ${l}`).join('\n')}`;
      } catch (e) {
        info = String((e as Error).message ?? e);
      } finally {
        await api('DELETE', `api/devices/${name}`, {}).catch(() => {});
        await api('DELETE', `api/projects/${name}`, { confirm: name }).catch(() => {});
      }
      if (!good) bad++;
      console.log(`${good ? '✔' : '✖'} ${u.pages.join(' ').slice(0, 48).padEnd(48)} ${b.label.padEnd(13)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${info}`);
    }
  }
  console.log(`\n${total - bad}/${total} gebaut`);
  if (bad || errors.length) process.exit(1);
}
