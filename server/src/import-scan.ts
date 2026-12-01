import fsp from 'node:fs/promises';
import path from 'node:path';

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
  ota: { host: OtaField<string>; port: OtaField<number>; password: OtaField<string>; notes: string[] };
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
      if (/ArduinoOTA\.setPasswordHash\(/.test(text)) notes.push(`${file}: OTA-Passwort nur als Hash hinterlegt – Passwort bitte eingeben`);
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
  if (!hf.sources.length && nf.sources.length) hostField = { ...nf, value: nf.value ? `${nf.value}.local` : undefined };
  else if (hf.sources.length && nf.value) notes.push(`Hostname im Sketch: ${nf.value}.local (alternativ zur Adresse aus dem Skript)`);
  return { host: hostField, port: port.field(), password: password.field(), notes };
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
