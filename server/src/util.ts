// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { tr } from './i18n.js';

// Unter Windows ungültig: < > : " | ? * und Steuerzeichen, Punkt/Leerzeichen am Ende, reservierte Gerätenamen
const WIN_BAD = /[<>:"|?*\x00-\x1f]/;
const WIN_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** Ein Pfadteil, der auf allen Systemen (auch Windows) gültig ist. */
export const winSafe = (seg: string) => seg !== '' && seg !== '.' && seg !== '..' && !WIN_BAD.test(seg) && !/[. ]$/.test(seg) && !WIN_RESERVED.test(seg.trim());
/** .git, „.git.“, „.git “, .GIT, GIT~1 … – alles, was Windows als .git öffnen könnte. */
export const gitLike = (seg: string) => {
  const x = seg.trim().toLowerCase().replace(/[. ]+$/, '');
  return x === '.git' || /^git~\d+$/.test(x);
};
/** Branch-/Ref-Name wie „refs/heads/main“: nur [\w./-], kein leerer Teil, kein Teil mit Punkt am Anfang/Ende, kein „..“, kein „.lock“. */
export const refNameOk = (r: string, prefix = 'refs/') =>
  r.startsWith(prefix) && /^[\w./-]+$/.test(r) && !r.includes('..') && !r.split('/').some((s) => s === '' || s.startsWith('.') || s.endsWith('.') || s.endsWith('.lock'));

export async function ensureDir(d: string): Promise<string> {
  await fsp.mkdir(d, { recursive: true });
  return d;
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function readJson<T>(p: string, def: T): Promise<T> {
  try {
    return JSON.parse(await fsp.readFile(p, 'utf8')) as T;
  } catch {
    return def;
  }
}

export async function writeFileAtomic(p: string, data: string | Buffer, mode?: number): Promise<void> {
  await ensureDir(path.dirname(p));
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
  // mode: Rechte schon beim Anlegen (z. B. 0o600 für Passwortdateien), nicht erst nachträglich
  await fsp.writeFile(tmp, data, mode !== undefined ? { mode } : undefined);
  // Windows: Ziel kurz gesperrt (Virenscanner, Indexer) → EPERM/EBUSY, nach kurzer Pause klappt es
  for (let i = 0; ; i++) {
    try {
      await fsp.rename(tmp, p);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 8 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
        await fsp.rm(tmp, { force: true });
        throw e;
      }
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
    }
  }
}

export const writeJson = (p: string, v: unknown) => writeFileAtomic(p, JSON.stringify(v, null, 2) + '\n');

/** Schreibt nur, wenn sich der Inhalt ändert (Zeitstempel bleibt sonst stehen → kein unnötiges Neukompilieren). */
export async function writeIfChanged(p: string, data: string): Promise<boolean> {
  try {
    if ((await fsp.readFile(p, 'utf8')) === data) return false;
  } catch {
    /* neu */
  }
  await writeFileAtomic(p, data);
  return true;
}

export async function hashFile(p: string, algo = 'sha256'): Promise<string> {
  const h = crypto.createHash(algo);
  for await (const chunk of fs.createReadStream(p)) h.update(chunk as Buffer);
  return h.digest('hex');
}

export interface DownloadOptions {
  sha256?: string;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Lädt eine Datei mit Fortsetzung: bricht der Download ab (App beendet, Netz weg), bleibt
 * `<datei>.part` liegen und der nächste Versuch macht dort weiter.
 */
export async function download(url: string, dest: string, o: DownloadOptions = {}): Promise<string> {
  const want = o.sha256?.replace(/^SHA-256:/i, '').toLowerCase();
  if (await exists(dest)) {
    if (!want || (await hashFile(dest)) === want) return dest;
    await fsp.rm(dest, { force: true });
  }
  await ensureDir(path.dirname(dest));
  const part = dest + '.part';
  let start = 0;
  try {
    start = (await fsp.stat(part)).size;
  } catch {
    /* kein Teil-Download */
  }
  const headers: Record<string, string> = { 'user-agent': 'sketchyard' };
  if (start > 0) headers.range = `bytes=${start}-`;
  const res = await fetch(url, { headers, signal: o.signal, redirect: 'follow' });
  if (res.status === 416 && start > 0) {
    await fsp.rm(part, { force: true });
    return download(url, dest, o);
  }
  if (!res.ok || !res.body) throw new Error(tr('Download failed (HTTP {status}): {url}', { status: res.status, url }));
  if (start > 0 && res.status !== 206) start = 0;
  const len = Number(res.headers.get('content-length')) || 0;
  const total = len ? len + start : 0;
  const out = fs.createWriteStream(part, { flags: start > 0 ? 'a' : 'w' });
  let done = start;
  let last = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (!out.write(chunk)) await once(out, 'drain');
      done += chunk.length;
      if (Date.now() - last > 250) {
        last = Date.now();
        o.onProgress?.(done, total);
      }
    }
  } finally {
    await new Promise<void>((resolve) => out.end(() => resolve()));
  }
  o.onProgress?.(done, total || done);
  if (want) {
    const got = await hashFile(part);
    if (got !== want) {
      await fsp.rm(part, { force: true });
      throw new Error(tr('Checksum does not match: {file}', { file: path.basename(dest) }));
    }
  }
  await fsp.rename(part, dest);
  return dest;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onLine?: (line: string, stream: 'out' | 'err') => void;
  signal?: AbortSignal;
}

/** Startet ein Programm und liefert Ausgaben zeilenweise (auch \r-Fortschrittszeilen). */
export function run(cmd: string, args: string[], o: RunOptions = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: o.cwd, env: o.env ?? process.env, windowsHide: true, signal: o.signal });
    let out = '';
    let err = '';
    const rest = { out: '', err: '' };
    const split = (stream: 'out' | 'err') => (d: Buffer) => {
      const s = d.toString('utf8');
      if (stream === 'out') out += s;
      else err += s;
      const parts = (rest[stream] + s).split(/\r\n|\n|\r/);
      rest[stream] = parts.pop() ?? '';
      for (const l of parts) if (l.trim()) o.onLine?.(l, stream);
    };
    child.stdout.on('data', split('out'));
    child.stderr.on('data', split('err'));
    child.on('error', reject);
    child.on('close', (code) => {
      // letzte Zeile ohne Zeilenumbruch nicht verlieren (z. B. Fehlermeldung von esp8266 upload.py)
      for (const k of ['out', 'err'] as const) if (rest[k].trim()) o.onLine?.(rest[k], k);
      resolve({ code: code ?? -1, out, err });
    });
  });
}

export async function dirSize(p: string): Promise<number> {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(p, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const f = path.join(p, e.name);
    if (e.isDirectory()) total += await dirSize(f);
    else if (e.isFile()) total += (await fsp.stat(f)).size;
  }
  return total;
}

/** Gleicher Schlüssel → derselbe laufende Vorgang (z. B. ein Download nur einmal gleichzeitig). */
const inflight = new Map<string, Promise<unknown>>();
export function singleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const cur = inflight.get(key);
  if (cur) return cur as Promise<T>;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
export function checkName(n: string, what = tr('Name')): string {
  if (!NAME_RE.test(n)) throw new UserError(tr('{what} “{name}” invalid: only letters, digits, - and _', { what, name: n }));
  return n;
}

/** Fehler mit verständlicher Meldung für die Oberfläche (HTTP 400). */
export class UserError extends Error {
  status = 400;
}

/** Pfad innerhalb eines Basisordners auflösen, ohne aus ihm herauszukommen. */
export function safeJoin(base: string, rel: string): string {
  const p = path.resolve(base, rel);
  const b = path.resolve(base);
  if (p !== b && !p.startsWith(b + path.sep)) throw new UserError(tr('Invalid path'));
  return p;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.\-+]/);
  const pb = b.split(/[.\-+]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '';
    const y = pb[i] ?? '';
    const nx = /^\d+$/.test(x) ? Number(x) : NaN;
    const ny = /^\d+$/.test(y) ? Number(y) : NaN;
    if (!isNaN(nx) && !isNaN(ny)) {
      if (nx !== ny) return nx - ny;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
