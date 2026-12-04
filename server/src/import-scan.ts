// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fsp from 'node:fs/promises';
import path from 'node:path';
import { tr } from './i18n.js';

/*
 * Vorschau für den Import: welche Dateien gehören zum Sketch, und was steht im Code bzw. in
 * vorhandenen Flash-Skripten zu OTA (Adresse, Port, Passwort)? Nur eindeutige Funde werden
 * vorgeschlagen; widersprüchliche fragt die Oberfläche ab.
 */

export const SKIP_DIRS = new Set(['.git', 'build', 'node_modules', '.vscode', '.pio', '__pycache__']);
export const SKIP_FILES = /\.(bin|uf2|elf|hex|map)$/i;
const SKETCH_EXT = /\.(ino|cpp|c|h|hpp|S)$/;
const SCRIPT_EXT = /\.(ps1|bat|cmd|sh|py)$/i;

export interface ScanFile {
  path: string; // relativ, mit /
  size: number;
  sketch: boolean; // vorausgewählt
}

export interface OtaField<T> {
  value?: T; // nur wenn eindeutig
  sources: string[]; // wo gefunden (Datei), ohne Werte
  ambiguous: boolean;
}

export interface ImportScan {
  folder: string;
  files: ScanFile[];
  hasSketchYaml: boolean;
  ota: { host: OtaField<string>; port: OtaField<number>; password: OtaField<string>; method?: 'http'; notes: string[] };
}

/** Gehört die Datei zum Sketch? .ino/.cpp/.c/.h/.hpp im Hauptordner, src/ und data/ vollständig. */
export function isSketchFile(rel: string) {
  const parts = rel.split('/');
  if (parts.length === 1) return SKETCH_EXT.test(rel) || rel === 'sketch.yaml';
  return parts[0] === 'src' || parts[0] === 'data';
}

async function walk(root: string, rel = ''): Promise<ScanFile[]> {
  const out: ScanFile[] = [];
  for (const e of await fsp.readdir(path.join(root, rel), { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(root, r)));
    else if (e.isFile() && !SKIP_FILES.test(e.name) && r !== 'sketch.json') {
      const st = await fsp.stat(path.join(root, r));
      out.push({ path: r, size: st.size, sketch: isSketchFile(r) });
    }
  }
  return out;
}

const unquote = (s: string) => s.replace(/^["']|["']$/g, '');

class Collector<T> {
  vals = new Map<string, { v: T; src: Set<string> }>();
  add(v: T | undefined, src: string) {
    if (v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v))) return;
    const k = String(v);
    const e = this.vals.get(k) ?? { v, src: new Set<string>() };
    e.src.add(src);
    this.vals.set(k, e);
  }
  field(): OtaField<T> {
    const all = [...this.vals.values()];
    const sources = [...new Set(all.flatMap((e) => [...e.src]))];
    return { value: all.length === 1 ? all[0].v : undefined, sources, ambiguous: all.length > 1 };
  }
}

/** OTA-Angaben aus Sketch-Quellen und Skripten lesen. Exportiert für Tests. */
export function detectOta(texts: { file: string; text: string }[]) {
  const host = new Collector<string>();
  const hostname = new Collector<string>();
  const port = new Collector<number>();
  const password = new Collector<string>();
  const notes: string[] = [];
  let http = false;

  // Konstanten aus dem Sketch: #define X "…" / X 123, const char* X = "…", String X = "…"
  const consts = new Map<string, string>();
  for (const { file, text } of texts) {
    if (!SKETCH_EXT.test(file)) continue;
    for (const m of text.matchAll(/^\s*#define\s+(\w+)\s+("(?:[^"\\]|\\.)*"|\d+)\s*(?:\/\/.*)?$/gm)) consts.set(m[1], unquote(m[2]));
    for (const m of text.matchAll(/(?:char\s*\*?\s*(?:const\s+)?|String\s+|char\s+)(\w+)\s*(?:\[\s*\d*\s*\])?\s*=\s*"((?:[^"\\]|\\.)*)"/g)) consts.set(m[1], m[2]);
  }
  const arg = (a: string) => (a.startsWith('"') ? unquote(a) : consts.get(a));

  for (const { file, text } of texts) {
    if (SKETCH_EXT.test(file)) {
      for (const m of text.matchAll(/ArduinoOTA\.setPassword\(\s*("(?:[^"\\]|\\.)*"|\w+)\s*\)/g)) password.add(arg(m[1]), file);
      for (const m of text.matchAll(/ArduinoOTA\.setHostname\(\s*("(?:[^"\\]|\\.)*"|\w+)\s*\)/g)) hostname.add(arg(m[1]), file);
      for (const m of text.matchAll(/ArduinoOTA\.setPort\(\s*(\d+|\w+)\s*\)/g)) port.add(Number(/^\d+$/.test(m[1]) ? m[1] : consts.get(m[1])), file);
      if (/ArduinoOTA\.setPasswordHash\(/.test(text)) notes.push(tr('{file}: OTA password only stored as a hash – please enter the password', { file }));
      // ArduinoOTA von JAndrassy: begin(ip, name, passwort, InternalStorage) → HTTP-Upload
      for (const m of text.matchAll(/ArduinoOTA\.begin\(([^;]*)\)\s*;/g)) {
        const args = splitArgs(m[1]);
        if (args.length >= 4 && /Storage/.test(args[3])) {
          http = true;
          hostname.add(arg(args[1]), file);
          password.add(arg(args[2]), file);
        }
      }
      continue;
    }
    // Skripte: espota-Aufrufe und PowerShell-/Shell-Variablen mit festem Wert
    const vars = new Map<string, string>();
    for (const m of text.matchAll(/\$(\w+)\s*=\s*("[^"$]*"|'[^']*'|\d+)/g)) vars.set(m[1].toLowerCase(), unquote(m[2]));
    for (const m of text.matchAll(/^\s*(?:set\s+)?(\w+)=("[^"%$]*"|[^\s%$]+)\s*$/gim)) vars.set(m[1].toLowerCase(), unquote(m[2]));
    const val = (raw: string) => {
      const s = unquote(raw);
      const v = /^[$%](\w+)%?$/.exec(s) ?? /^\$\{?(\w+)\}?$/.exec(s);
      return v ? vars.get(v[1].toLowerCase()) : s.includes('$') || s.includes('%') ? undefined : s;
    };
    for (const line of text.split(/\r?\n/)) {
      if (!/espota|upload_flags|upload_port/i.test(line) || /^\s*(#|::|rem\b|\/\/)/i.test(line)) continue;
      const i = /(?:\s-i\s+|--ip[= ]|upload_port\s*=\s*)("[^"]*"|\S+)/.exec(line);
      if (i) host.add(val(i[1]), file);
      const p = /(?:\s-p\s+|--port[= ])("?\$?\w+"?)/.exec(line);
      if (p) port.add(Number(val(p[1])), file);
      const a = /(?:\s-a\s+|--auth[= ])("[^"]*"|\S+)/.exec(line.replace(/"--auth=/, '--auth="'));
      if (a) password.add(val(a[1]), file);
    }
  }
  // Adresse: festes Ziel aus einem Skript vor Hostname (mDNS)
  const hf = host.field();
  const nf = hostname.field();
  let hostField: OtaField<string> = hf;
  if (http) {
    // JAndrassy-ArduinoOTA beantwortet nur die Gerätesuche, nicht „name.local“ → IP nötig
    if (!hf.sources.length) notes.push(tr('ArduinoOTA (JAndrassy, upload via HTTP port 65280): please enter the IP address (fixed DHCP reservation)') + (nf.value ? `, ${tr('name in the sketch: {n}', { n: nf.value })}` : ''));
  } else if (!hf.sources.length && nf.sources.length) hostField = { ...nf, value: nf.value ? `${nf.value}.local` : undefined };
  else if (hf.sources.length && nf.value) notes.push(tr('Host name in the sketch: {n}.local (alternative to the address from the script)', { n: nf.value }));
  return { host: hostField, port: port.field(), password: password.field(), method: http ? ('http' as const) : undefined, notes };
}

/** Argumente eines Aufrufs auf oberster Ebene trennen (Klammern/Strings beachten). */
function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      cur += c;
      if (c === '\\') cur += s[++i] ?? '';
      else if (c === '"') q = false;
      continue;
    }
    if (c === '"') q = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export async function scanFolder(root: string): Promise<ImportScan> {
  const files = await walk(root);
  const texts: { file: string; text: string }[] = [];
  for (const f of files) {
    if (f.size > 512 * 1024) continue;
    const top = !f.path.includes('/');
    if ((top && SKETCH_EXT.test(f.path)) || f.path.startsWith('src/') || SCRIPT_EXT.test(f.path) || /platformio\.ini$/i.test(f.path))
      texts.push({ file: f.path, text: await fsp.readFile(path.join(root, f.path), 'utf8') });
  }
  return { folder: path.basename(root), files, hasSketchYaml: files.some((f) => f.path === 'sketch.yaml'), ota: detectOta(texts) };
}
