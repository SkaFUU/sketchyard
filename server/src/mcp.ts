// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { McpServer as McpServerT } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { StreamableHTTPServerTransport as TransportT } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { z as zT } from 'zod';
import { APP_VERSION, DATA, PORT } from './config.js';
import { jobs, redact } from './jobs.js';
import AdmZip from 'adm-zip';
import YAML from 'yaml';
import { hit, needle, projectNeedles, secretPairs, sensitivePaths } from './secretscan.js';
import { masksValue } from './secretpolicy.js';
import { getDevice, getSettings, parseDeviceYaml, Secret } from './store.js';
import { langOf, tr, withLang } from './i18n.js';
import { readJson, UserError, writeJson } from './util.js';
import { internalHeaders } from './internal.js';

/*
 * KI-Schnittstelle (MCP, A25): ein KI-Client (z. B. Claude Code) liest Geräte und Projekte, schreibt
 * Dateien und baut – flashen nur nach Klick in der Oberfläche. Standard aus; Schlüssel (Token) nur als
 * sha256 in DATA/mcp.json. Die Werkzeuge rufen die vorhandene API über app.inject (gleiche Prüfungen
 * wie die Oberfläche) und geben nichts heraus, ohne es vorher durch den Secret-Filter zu schicken.
 */

/** Zeichen für ausgeblendete Werte – wie store.redactSecrets */
export const MASK = '••••';
const LOCK_FAILS = 5;
const LOCK_MS = 5 * 60_000;
const REQUEST_MS = 10 * 60_000;
/** Unter dem üblichen Aufruf-Timeout der MCP-Clients (SDK: 60 s) bleiben – sonst bekommt die KI keine Job-Nummer */
const BUILD_WAIT_MS = 45_000;
const MAX_ACTIVITY = 100;
const MAX_FILE = 512 * 1024;

export interface McpSwitches {
  enabled: boolean;
  /** write_file und build */
  write: boolean;
  /** Flash-Anfragen (Freigabe in der Oberfläche) */
  flash: boolean;
  /** 0.25: Projekte importieren, Geräte anlegen/ändern, zuordnen, eigene Bibliotheken (kein Löschen) */
  create: boolean;
}
interface McpData extends McpSwitches {
  tokenHash?: string;
  tokenAt?: string;
  activity: Activity[];
}
export interface Activity {
  at: string;
  tool: string;
  /** Gerät oder Projekt/Datei – nie Inhalte */
  target?: string;
  ok: boolean;
}
export type RequestState = 'pending' | 'allowed' | 'rejected' | 'expired' | 'failed';
export interface FlashRequest {
  id: string;
  device: string;
  firmware: string;
  firmwareVersion?: string;
  builtAt?: string;
  createdAt: number;
  expiresAt: number;
  state: RequestState;
  job?: string;
  error?: string;
}

export interface McpDeps {
  /** Prüft vor dem Flashen (geschützt, Sammel-Update …) – wirft UserError */
  checkFlash(device: string): Promise<void>;
  /** Startet das Flashen (Quelle „mcp“), gibt die Aufgaben-ID zurück */
  startFlash(device: string, firmware: string): string;
  /** ZIP eines Sketch-Ordners bereitlegen (wie „Sketch importieren“), gibt die Upload-ID zurück */
  stageProjectZip?(buf: Buffer): Promise<string>;
  /** Eigene Bibliothek aus einer ZIP übernehmen (gleicher Inhalt → vorhandene, sonst Zusatz -2 …) */
  importLibraryZip?(buf: Buffer): Promise<{ id: string; name: string; version: string }>;
}

/** Ereignisse für die Oberfläche (SSE „mcp“): offene Flash-Anfragen, Aktivität, Zustand */
export const mcpEvents = new EventEmitter();

const FILE = () => path.join(DATA, 'mcp.json');
let data: McpData = { enabled: false, write: false, flash: false, create: false, activity: [] };
let loaded = false;
let saveTimer: NodeJS.Timeout | null = null;
const requests: FlashRequest[] = [];
const fails = new Map<string, { n: number; until: number }>();
let mcpBuild: string | undefined;
/** Platzhalter in mcpBuild, solange der Build-Auftrag gerade angelegt wird */
const STARTING = '\0starting';
let deps: McpDeps | undefined;
let mainApp: FastifyInstance | undefined;

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function load() {
  if (loaded) return;
  const d = await readJson<Partial<McpData>>(FILE(), {});
  data = { enabled: !!d.enabled, write: !!d.write, flash: !!d.flash, create: !!d.create, tokenHash: d.tokenHash, tokenAt: d.tokenAt, activity: Array.isArray(d.activity) ? d.activity.slice(0, MAX_ACTIVITY) : [] };
  loaded = true;
}
async function saveNow() {
  await writeJson(FILE(), data);
}
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveNow().catch((e) => console.error('mcp.json:', (e as Error).message));
  }, 1000);
}

// ---------- Port (zweiter Listener, nur /mcp) ----------

/** mcp_port: Umgebung (Docker) oder Option der HA-App (/data/options.json). Leer = aus. */
export function portSetting(): { port?: number; error?: string } {
  let raw: unknown = process.env.SKETCHYARD_MCP_PORT;
  if (raw === undefined || raw === '') {
    try {
      raw = JSON.parse(fs.readFileSync(path.join(DATA, 'options.json'), 'utf8')).mcp_port;
    } catch {
      raw = undefined;
    }
  }
  if (raw === undefined || raw === null || String(raw).trim() === '') return {};
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1024 || n > 65535) return { error: tr('MCP port {p}: allowed are 1024 to 65535', { p: String(raw) }) };
  if (n === PORT) return { error: tr('MCP port {p}: must differ from the app port', { p: n }) };
  return { port: n };
}

let listener: FastifyInstance | undefined;
let listenPort: number | undefined;
let listenError: string | undefined;

/** Zweiten Listener passend zu Port + Schalter + Schlüssel starten oder beenden. */
async function syncListener() {
  const { port, error } = portSetting();
  const want = !error && port && data.enabled && data.tokenHash ? port : undefined;
  if (want === listenPort && (listener || !want)) return;
  if (listener) {
    await listener.close().catch(() => undefined);
    listener = undefined;
    listenPort = undefined;
  }
  listenError = error;
  if (error) console.error(`Sketchyard: ${error}`);
  if (!want) return;
  const l = Fastify({ logger: false, bodyLimit: 4 * 1024 * 1024 });
  l.addHook('onRequest', (req, _reply, done) => withLang(langOf(req.headers), done));
  l.route({ method: ['GET', 'POST', 'DELETE'], url: '/mcp', handler: handleMcp });
  // Nur /mcp – alles andere gibt es auf diesem Port nicht
  l.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: tr('Not found') }));
  try {
    await l.listen({ port: want, host: process.env.SKETCHYARD_MCP_HOST || '0.0.0.0' });
    listener = l;
    listenPort = want;
    console.log(`Sketchyard: AI interface (MCP) on port ${want}, path /mcp`);
  } catch (e) {
    await l.close().catch(() => undefined);
    const code = (e as { code?: string }).code;
    listenError = code === 'EADDRINUSE' ? tr('MCP port {p} is already in use - AI interface not reachable on it', { p: want }) : tr('MCP port {p}: {msg}', { p: want, msg: (e as Error).message });
    console.error(`Sketchyard: ${listenError}`);
  }
  mcpEvents.emit('state');
}

// ---------- Schalter und Schlüssel (Oberfläche) ----------

export async function initMcp(app: FastifyInstance, d: McpDeps) {
  mainApp = app;
  deps = d;
  await load();
  await syncListener();
}

export async function stopMcp() {
  if (listener) await listener.close().catch(() => undefined);
  listener = undefined;
  listenPort = undefined;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    await saveNow();
  }
}

export async function mcpState() {
  await load();
  const ps = portSetting();
  return {
    enabled: data.enabled,
    write: data.write,
    flash: data.flash,
    create: data.create,
    hasToken: !!data.tokenHash,
    tokenAt: data.tokenAt,
    port: ps.port,
    portError: ps.error,
    listening: listenPort,
    listenError,
    sdk: sdkVersion,
    activity: data.activity,
    requests: openRequests(),
  };
}

export async function setSwitches(s: Partial<McpSwitches>) {
  await load();
  for (const k of ['enabled', 'write', 'flash', 'create'] as const) if (typeof s[k] === 'boolean') data[k] = s[k]!;
  await saveNow();
  await syncListener();
  mcpEvents.emit('state');
  return mcpState();
}

/** Neuer Schlüssel: 32 Byte Zufall, wird genau einmal gezeigt; der alte gilt ab sofort nicht mehr. */
export async function newToken(): Promise<string> {
  await load();
  const token = `sy_${crypto.randomBytes(32).toString('base64url')}`;
  data.tokenHash = sha(token);
  data.tokenAt = new Date().toISOString();
  await saveNow();
  await syncListener();
  mcpEvents.emit('state');
  return token;
}

export async function deleteToken() {
  await load();
  data.tokenHash = undefined;
  data.tokenAt = undefined;
  await saveNow();
  await syncListener();
  mcpEvents.emit('state');
}

export async function clearActivity() {
  await load();
  data.activity = [];
  await saveNow();
  mcpEvents.emit('state');
}

function logActivity(tool: string, target: string | undefined, ok: boolean) {
  data.activity.unshift({ at: new Date().toISOString(), tool, target: target ? scrub(target).slice(0, 200) : undefined, ok });
  data.activity.length = Math.min(data.activity.length, MAX_ACTIVITY);
  saveSoon();
  mcpEvents.emit('state');
}

// ---------- Flash-Anfragen ----------

function expire() {
  const now = Date.now();
  for (const r of requests)
    if (r.state === 'pending' && now > r.expiresAt) {
      r.state = 'expired';
      mcpEvents.emit('state');
    }
  // alte Anfragen nach einer Stunde vergessen
  for (let i = requests.length - 1; i >= 0; i--) if (requests[i].state !== 'pending' && now - requests[i].createdAt > 60 * 60_000) requests.splice(i, 1);
}
setInterval(expire, 15_000).unref();

export function openRequests(): FlashRequest[] {
  expire();
  return requests.filter((r) => r.state === 'pending');
}

/** Klick in der Oberfläche: freigeben (Flashen mit Quelle „mcp“) oder ablehnen. */
export async function decideRequest(id: string, allow: boolean): Promise<FlashRequest> {
  expire();
  const r = requests.find((x) => x.id === id);
  if (!r) throw new UserError(tr('Flash request not found'));
  if (r.state !== 'pending') throw new UserError(r.state === 'expired' ? tr('The flash request has expired') : tr('The flash request was already decided'));
  if (!allow) {
    r.state = 'rejected';
  } else {
    if (!deps) throw new UserError(tr('AI interface not ready'));
    try {
      await deps.checkFlash(r.device);
      r.job = deps.startFlash(r.device, r.firmware);
      r.state = 'allowed';
    } catch (e) {
      r.state = 'failed';
      r.error = scrub((e as Error).message);
      mcpEvents.emit('state');
      throw e;
    }
  }
  mcpEvents.emit('state');
  return r;
}

// ---------- Secret-Filter ----------

/** Muster für Zugangsdaten, die nicht in secrets.yaml stehen (Schlüssel, Tokens, Passwort-Zuweisungen). */
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, MASK],
  // JWT – darunter auch die langlebigen Zugangs-Tokens von Home Assistant
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, MASK],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, MASK],
  [/\b(?:sk-[A-Za-z0-9_-]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})/g, MASK],
  [/\bsy_[A-Za-z0-9_-]{43}\b/g, MASK],
  // password = "…" / token: '…' (Quelltext, JSON, YAML in Anführungszeichen)
  // Schlüsselname auch mit Ziffern (token2, pass_1, wifi2Password) – Abnahme A25 N1
  [/(["']?[A-Za-z0-9_]*(?:pass(?:word)?|passwd|pwd|token|secret|api_?key|apikey)[A-Za-z0-9_]*["']?\s*(?:=|:)\s*)"([^"\n]{3,})"/gi, `$1"${MASK}"`],
  [/(["']?[A-Za-z0-9_]*(?:pass(?:word)?|passwd|pwd|token|secret|api_?key|apikey)[A-Za-z0-9_]*["']?\s*(?:=|:)\s*)'([^'\n]{3,})'/gi, `$1'${MASK}'`],
  // YAML ohne Anführungszeichen (password: abc) – nicht „!secret name“
  // pass/pwd/secret nur am Ende des Namens (mqtt_pass, my_secret, ap_pwd2) – nicht passive_scan, compass – Abnahme A25 N4
  [/^(\s*-?\s*(?:[\w-]*(?:password|passwd|token|api_?key|apikey)[\w-]*|(?:[\w-]*[_-])?(?:pass|pwd|secret)[_-]?\d*)\s*:[ \t]+)(?!!secret\b|["'])([^\s#][^\n#]*)/gim, `$1${MASK}`],
];

/** Text ohne Secrets: Werte aus secrets.yaml (store), Muster oben, Datenordner als <data>. */
export function scrub(s: string): string {
  let t = redact(s);
  for (const [re, rep] of PATTERNS) t = t.replace(re, rep);
  const d = DATA.replace(/\\/g, '/');
  return t.split(DATA).join('<data>').split(d).join('<data>').split(JSON.stringify(DATA).slice(1, -1)).join('<data>');
}

/** Darf der Inhalt in eine Projektdatei? Nein bei bekanntem Secret-Wert, Muster-Treffer oder ••••. */
export async function checkWrite(project: string, content: string) {
  if (content.includes(MASK)) throw new UserError(tr('The content contains hidden values (••••) - read the file again and only change the parts you need'));
  // nur echte Geheimnisse ab MIN_SECRET_LEN (secretpolicy) – App-Wörter wie „sketchyard“ nie (0.26.2)
  const needles = [...(await projectNeedles(project, false)), ...(await secretPairs()).filter(([k, v]) => masksValue(k, v)).map(([k, v]) => needle(k, v))];
  const h = hit(Buffer.from(content, 'utf8'), needles);
  if (h) throw new UserError(tr('The content contains the value of the secret “{name}” - use the secret name instead (!secret / SECRET_…)', { name: h.name }));
  for (const [re] of PATTERNS.slice(0, 5)) {
    re.lastIndex = 0;
    if (re.test(content)) throw new UserError(tr('The content looks like a key or token - put it into secrets.yaml in the Sketchyard interface'));
  }
}

// ---------- Werkzeuge ----------

interface Sdk {
  McpServer: typeof McpServerT;
  StreamableHTTPServerTransport: typeof TransportT;
  z: typeof zT;
  versions?: { sdk?: string };
}
let sdkP: Promise<Sdk> | undefined;
let sdkVersion: string | undefined;

/** Das SDK kommt gebündelt aus dist/vendor/mcp.mjs (tools/bundle-mcp.mjs); in der Entwicklung aus den Paketen. */
export function loadSdk(): Promise<Sdk> {
  sdkP ??= (async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const forced = process.env.SKETCHYARD_MCP_BUNDLE;
    const bundle = forced ? path.resolve(forced) : path.join(here, 'vendor', 'mcp.mjs');
    let m: Sdk;
    if (forced || fs.existsSync(bundle)) m = (await import(pathToFileURL(bundle).href)) as Sdk;
    else {
      const sdkMod = '@modelcontextprotocol/sdk/server/mcp.js';
      const trMod = '@modelcontextprotocol/sdk/server/streamableHttp.js';
      const zMod = 'zod';
      const [a, b, c] = await Promise.all([import(sdkMod), import(trMod), import(zMod)]);
      m = { McpServer: a.McpServer, StreamableHTTPServerTransport: b.StreamableHTTPServerTransport, z: c.z };
    }
    sdkVersion = m.versions?.sdk;
    return m;
  })();
  return sdkP;
}

/** Interne API-Anfrage – dieselben Routen und Prüfungen wie die Oberfläche. */
async function api<T = unknown>(method: 'GET' | 'PUT' | 'POST' | 'PATCH', url: string, body?: unknown): Promise<T> {
  if (!mainApp) throw new UserError(tr('AI interface not ready'));
  const r = await mainApp.inject({ method, url, headers: { ...internalHeaders(), 'x-sy-lang': 'en' }, ...(body === undefined ? {} : { payload: body as object }) });
  const j = r.body ? JSON.parse(r.body) : undefined;
  if (r.statusCode >= 400) throw new UserError(String(j?.error ?? `HTTP ${r.statusCode}`));
  return j as T;
}
const enc = encodeURIComponent;

/** Pfad im Projekt: relativ, ohne .., nie secrets.yaml */
function checkPath(p: string) {
  const parts = p.replace(/\\/g, '/').split('/');
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || parts.some((s) => s === '..' || s === '')) throw new UserError(tr('Invalid path'));
  if (parts.some((s) => s.toLowerCase() === 'secrets.yaml')) throw new UserError(tr('secrets.yaml cannot be read or written through the AI interface'));
}

// ---------- Anlegen (0.25, Schalter „create“) ----------

const MAX_ZIP = 3 * 1024 * 1024;
const MAX_UNZIPPED = 20 * 1024 * 1024;
/** Offizielle Paketverzeichnisse der unterstützten Cores (sketch.yaml darf sie beim Import eintragen) */
const KNOWN_INDEX = [
  'https://arduino.esp8266.com/stable/package_esp8266com_index.json',
  'https://espressif.github.io/arduino-esp32/package_esp32_index.json',
  'https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json',
  'https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json',
];

/** Git-Bibliotheken über MCP nur von diesen Hosts (Planung 0.25), andere nur in der Oberfläche */
const GIT_HOSTS = /^https:\/\/(github\.com|gitlab\.com|codeberg\.org)\//i;

function zipFromBase64(b64: string): Buffer {
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new UserError(tr('The ZIP is empty or not base64'));
  if (buf.length > MAX_ZIP) throw new UserError(tr('ZIP too large for the AI interface (max. 3 MB)'));
  return buf;
}

function zipFromFiles(project: string, files: { path: string; content: string }[]): Buffer {
  const zip = new AdmZip();
  for (const f of files) {
    checkPath(f.path);
    if (f.content.length > MAX_FILE) throw new UserError(tr('File too large for the AI interface'));
    zip.addFile(`${project}/${f.path.replace(/\\/g, '/')}`, Buffer.from(f.content, 'utf8'));
  }
  return zip.toBuffer();
}

/**
 * ZIP vor dem Übernehmen prüfen: kein secrets.yaml (Projekt: auch kein secrets.h), keine Secret-Werte
 * oder Schlüssel in Textdateien, sketch.yaml ohne Bibliotheks-Ordner (dir: wäre ein Pfad auf dem Server).
 */
async function checkZip(project: string, buf: Buffer, kind: 'project' | 'library') {
  let zip: AdmZip;
  try {
    zip = new AdmZip(buf);
  } catch {
    throw new UserError(tr('Not a valid ZIP file'));
  }
  let total = 0;
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue;
    const name = e.entryName.replace(/\\/g, '/');
    const base = (name.split('/').pop() ?? '').toLowerCase();
    if (base === 'secrets.yaml' || (kind === 'project' && base === 'secrets.h'))
      throw new UserError(tr('{file}: not allowed through the AI interface - secrets belong into Sketchyard (Settings → Secrets)', { file: name }));
    total += e.header.size;
    if (total > MAX_UNZIPPED) throw new UserError(tr('ZIP too large for the AI interface (max. 20 MB unpacked)'));
    // Jede Datei prüfen, auch große: UTF-16 (BOM) als Text, Binärdateien byteweise (latin1) – Secret-Werte und Schlüssel fallen so auch dort auf
    const data = e.getData();
    const text =
      data[0] === 0xff && data[1] === 0xfe ? data.subarray(2).toString('utf16le')
      : data[0] === 0xfe && data[1] === 0xff ? Buffer.from(data.subarray(2)).swap16().toString('utf16le')
      : data.includes(0) ? data.toString('latin1')
      : data.toString('utf8');
    try {
      await checkWrite(project, text);
    } catch (err) {
      throw new UserError(`${name}: ${(err as Error).message}`);
    }
    if (kind === 'project' && base === 'sketch.yaml') {
      let y: { profiles?: Record<string, { libraries?: unknown[]; platforms?: { platform_index_url?: string }[] }> } | undefined;
      try {
        y = YAML.parse(text);
      } catch (err) {
        throw new UserError(`${name}: ${(err as Error).message}`);
      }
      const profs = Object.values(y?.profiles ?? {});
      const dirLib = profs.some((p) => (p?.libraries ?? []).some((l) => !!l && typeof l === 'object' && 'dir' in l));
      if (dirLib) throw new UserError(tr('sketch.yaml: libraries with “dir:” (a folder on the server) are not allowed through the AI interface - import the library as ZIP (import_library)'));
      // Paketverzeichnis = woher Sketchyard Compiler und Werkzeuge lädt: nur bekannte oder schon eingetragene
      const known = new Set([...KNOWN_INDEX, ...(await getSettings()).indexUrls]);
      const url = profs.flatMap((p) => (p?.platforms ?? []).map((x) => x?.platform_index_url)).find((u) => u && !known.has(u));
      if (url) throw new UserError(tr('sketch.yaml: package index {url} is new - add it in the Sketchyard interface (Settings) first', { url }));
    }
  }
}

const getIn = (o: unknown, p: (string | number)[]) => p.reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string | number, unknown>)[k] : undefined), o);

type Found = { instance: string; host?: string; ip?: string; port?: number; txt?: Record<string, string>; device?: string };

type Diag = { file?: string; line?: number; col?: number; severity: string; message: string };
const relFile = (f?: string) => (f ? f.replace(/\\/g, '/').replace(/^.*?\/(sketch|src|libraries)\//, '$1/') : f);

function buildResult(job: { id: string; state: string; error?: string; result?: unknown; log: string[] }) {
  const res = (job.result ?? {}) as { diags?: Diag[]; firmware?: { id?: string; version?: string; flashBytes?: number; flashMax?: number; ramBytes?: number } };
  const diags = (res.diags ?? []).slice(0, 60).map((d) => ({ ...d, file: relFile(d.file) }));
  const missing = diags.some((d) => /No such file or directory|file not found/i.test(d.message) && /\.h(pp)?\b/.test(d.message));
  return {
    job: job.id,
    state: job.state,
    ok: job.state === 'done',
    error: job.error,
    diagnostics: diags,
    ...(missing ? { hint: tr('A library seems to be missing: please install it in the Sketchyard interface (Libraries) - the AI interface cannot install libraries.') } : {}),
    firmware: res.firmware ? { id: res.firmware.id, version: res.firmware.version, flashBytes: res.firmware.flashBytes, flashMax: res.firmware.flashMax, ramBytes: res.firmware.ramBytes } : undefined,
    logTail: job.state === 'failed' && !diags.length ? job.log.slice(-15) : undefined,
  };
}

async function buildServer(): Promise<McpServerT> {
  const { McpServer, z } = await loadSdk();
  const server = new McpServer(
    { name: 'sketchyard', version: APP_VERSION },
    {
      instructions:
        'Sketchyard manages Arduino C++ firmware for ESP32/ESP8266/Pico devices. Devices belong to projects (sketch folders). ' +
        'Secrets never appear: values are shown as •••• and device files only name the secret (!secret name). Never write secret values into files. ' +
        'Flashing is not possible directly: request_flash asks the user, who must allow it in the Sketchyard interface. ' +
        'If allowed, new devices are added with import_project (sketch) and set_definition (device YAML); own libraries with import_library. Deleting is only possible in the interface.',
    },
  );
  const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: scrub(typeof v === 'string' ? v : JSON.stringify(v, null, 2)) }] });
  type Out = ReturnType<typeof text> & { isError?: boolean };
  /** Jeder Aufruf: Aktivität (ohne Inhalte), Fehler als Text, Ausgabe immer durch den Filter */
  const run = async (tool: string, target: string | undefined, fn: () => Promise<unknown>): Promise<Out> => {
    try {
      const r = await fn();
      logActivity(tool, target, true);
      return text(r);
    } catch (e) {
      logActivity(tool, target, false);
      return { ...text(tr('Error: {msg}', { msg: (e as Error).message })), isError: true };
    }
  };
  const ro = { readOnlyHint: true, openWorldHint: false };

  server.registerTool('list_devices', { description: 'List all devices with project, board, online status and firmware state. libUpdate: a newer Sketchyard device library has changes for this device; the user takes it over in the app (Install).', inputSchema: {}, annotations: ro }, () =>
    run('list_devices', undefined, async () => {
      const list = await api<Record<string, unknown>[]>('GET', '/api/devices');
      return list.map((d) => ({ name: d.name, friendlyName: d.friendlyName, project: d.project, board: d.boardName ?? d.board, fqbn: d.fqbn, status: d.status, protected: d.protected, version: d.version, runningVersion: d.runningVersion, installed: d.installed, latestFirmware: d.latestFirmware, updateDue: d.updateDue, libUpdate: d.libUpdate, error: d.error }));
    }),
  );

  server.registerTool('get_device', { description: 'Device details: board, options, libraries and the device YAML (secrets only by name).', inputSchema: { device: z.string() }, annotations: ro }, ({ device }) =>
    run('get_device', device, async () => {
      const d = await api<Record<string, unknown>>('GET', `/api/devices/${enc(device)}`);
      const { name, friendlyName, project, fqbn, board, boardName, status, protected: prot, version, runningVersion, latestFirmware, libraries, options, yaml, error } = d;
      return { name, friendlyName, project, fqbn, board: boardName ?? board, status, protected: prot, version, runningVersion, latestFirmware, libraries, options, yaml, error };
    }),
  );

  server.registerTool('list_files', { description: 'List the files of a project (sketch folder).', inputSchema: { project: z.string() }, annotations: ro }, ({ project }) =>
    run('list_files', project, async () => (await api<{ path: string; size: number; dir?: boolean }[]>('GET', `/api/projects/${enc(project)}/files`)).filter((f) => !/(^|\/)secrets\.yaml$/i.test(f.path))),
  );

  server.registerTool('read_file', { description: 'Read a text file of a project. Secret values are replaced by ••••.', inputSchema: { project: z.string(), path: z.string() }, annotations: ro }, ({ project, path: p }) =>
    run('read_file', `${project}/${p}`, async () => {
      checkPath(p);
      const r = await api<{ content: string }>('GET', `/api/projects/${enc(project)}/file?path=${enc(p)}`);
      if (r.content.length > MAX_FILE) return `${r.content.slice(0, MAX_FILE)}\n… (${tr('truncated')})`;
      return r.content;
    }),
  );

  server.registerTool('get_pin_table', { description: 'The pin table (inputs, outputs, sensors) of a device and its check results.', inputSchema: { device: z.string() }, annotations: ro }, ({ device }) =>
    run('get_pin_table', device, () => api('GET', `/api/devices/${enc(device)}/io`)),
  );

  server.registerTool('get_logs', { description: 'Latest log lines the device sent (log block).', inputSchema: { device: z.string(), lines: z.number().int().min(1).max(500).optional() }, annotations: ro }, ({ device, lines }) =>
    run('get_logs', device, () => api('GET', `/api/devices/${enc(device)}/logs?n=${lines ?? 100}`)),
  );

  server.registerTool(
    'get_watch',
    {
      description:
        'Live values of the variables the sketch marks with SY_WATCH / SY_WATCH_RW (read only; writing is only possible in the Sketchyard interface). Asks the device to send for 60 s and waits briefly for the values.',
      inputSchema: { device: z.string() },
      annotations: ro,
    },
    ({ device }) =>
      run('get_watch', device, async () => {
        type View = { supported: boolean; reason?: string; connected: boolean; complete: boolean; lastAt?: number; items: { n: string; t: string; rw: boolean; min?: number; max?: number; v: unknown }[] };
        let v = await api<View>('GET', `/api/devices/${enc(device)}/watch`);
        if (!v.supported || !v.connected) return { error: v.reason ?? tr('MQTT not connected') };
        const fresh = v.complete && v.lastAt && Date.now() - v.lastAt < 3000;
        if (!fresh) {
          await api('POST', `/api/devices/${enc(device)}/watch`, { on: true });
          for (let i = 0; i < 6 && !(v.complete && v.lastAt && Date.now() - v.lastAt < 3000); i++) {
            await new Promise((r) => setTimeout(r, 500));
            v = await api<View>('GET', `/api/devices/${enc(device)}/watch`);
          }
        }
        if (!v.complete) return { error: tr('no answer from the device (is it online and does the sketch use SY_WATCH?)') };
        return { items: v.items.map(({ n, t, rw, min, max, v: val }) => ({ name: n, type: t, value: val, ...(rw ? { writable: true, min, max } : {}) })) };
      }),
  );

  server.registerTool('list_libraries', { description: 'Installed Arduino libraries and which devices use them. Installing is only possible in the Sketchyard interface.', inputSchema: {}, annotations: ro }, () =>
    run('list_libraries', undefined, async () => ({ usage: await api('GET', '/api/libraries/usage'), own: await api('GET', '/api/libraries/own') })),
  );

  if (data.write) {
    server.registerTool(
      'write_file',
      { description: 'Write a text file of a project (creates or replaces it). Secret values are refused - use the secret name.', inputSchema: { project: z.string(), path: z.string(), content: z.string() }, annotations: { destructiveHint: true, openWorldHint: false } },
      ({ project, path: p, content }) =>
        run('write_file', `${project}/${p}`, async () => {
          checkPath(p);
          if (content.length > MAX_FILE) throw new UserError(tr('File too large for the AI interface'));
          await checkWrite(project, content);
          await api('PUT', `/api/projects/${enc(project)}/file?path=${enc(p)}`, { content });
          return { ok: true };
        }),
    );

    server.registerTool(
      'build',
      { description: 'Build (compile) the firmware of a device. Returns compiler diagnostics. Waits up to 45 seconds; if the build is still running, call build_status until it is finished.', inputSchema: { device: z.string() }, annotations: { openWorldHint: false } },
      ({ device }) =>
        run('build', device, async () => {
          const cur = mcpBuild ? jobs.get(mcpBuild) : undefined;
          const busy = mcpBuild === STARTING || (cur && (cur.state === 'queued' || cur.state === 'running'));
          if (busy) throw new UserError(tr('A build via the AI interface is already running ({device}, job {job}) - wait for it (build_status)', { device: cur?.device ?? '', job: cur?.id ?? '' }));
          // Platz synchron belegen: zwei gleichzeitige Aufrufe dürfen nicht beide durch die Prüfung kommen
          mcpBuild = STARTING;
          let id: string;
          try {
            id = (await api<{ job: string }>('POST', `/api/devices/${enc(device)}/build`)).job;
          } catch (e) {
            mcpBuild = undefined;
            throw e;
          }
          mcpBuild = id;
          const job = jobs.get(id)!;
          await Promise.race([jobs.wait(job), new Promise((r) => setTimeout(r, BUILD_WAIT_MS).unref())]);
          return buildResult(job);
        }),
    );

    server.registerTool('build_status', { description: 'State and diagnostics of a build started with build. Without job: the latest build started via this interface.', inputSchema: { job: z.string().optional() }, annotations: ro }, ({ job: id }) =>
      run('build_status', undefined, async () => {
        const last = mcpBuild === STARTING ? undefined : mcpBuild;
        const job = id || last ? jobs.get((id || last)!) : undefined;
        if (!job || job.kind !== 'build') throw new UserError(tr('Job not found'));
        return buildResult(job);
      }),
    );
  }

  if (data.create) {
    const cr = { openWorldHint: false };
    server.registerTool(
      'list_secrets',
      { description: 'Names of the secrets stored in Sketchyard - never values. Device definitions refer to them as !secret name. Only the user can set values (Sketchyard → Settings → Secrets).', inputSchema: {}, annotations: ro },
      () => run('list_secrets', undefined, () => api('GET', '/api/secrets/names')),
    );

    server.registerTool(
      'list_discovered',
      { description: 'Devices found in the network (OTA/mDNS) with address, port and the Sketchyard device they belong to (device), if any.', inputSchema: {}, annotations: ro },
      () =>
        run('list_discovered', undefined, async () =>
          (await api<Found[]>('GET', '/api/discovered')).map((f) => ({ instance: f.instance, host: f.host, ip: f.ip, port: f.port, board: f.txt?.board, device: f.device })),
        ),
    );

    server.registerTool(
      'import_library',
      {
        description:
          'Add an own Arduino library from a ZIP (base64, max. 3 MB), like Libraries → ZIP in the interface. Returns the id for the device definition (libraries: - local: <id>). The same library with the same content is not added twice. Libraries from the Arduino library manager need no import: name them in the definition as Name@Version.',
        inputSchema: { zip_base64: z.string() },
        annotations: cr,
      },
      ({ zip_base64 }) =>
        run('import_library', undefined, async () => {
          if (!deps?.importLibraryZip) throw new UserError(tr('AI interface not ready'));
          const buf = zipFromBase64(zip_base64);
          await checkZip('', buf, 'library');
          const lib = await deps.importLibraryZip(buf);
          return { id: lib.id, name: lib.name, version: lib.version, definition: `libraries:\n  - local: ${lib.id}` };
        }),
    );

    server.registerTool(
      'import_project',
      {
        description:
          'Import a sketch as a new project, like “Import sketch” in the interface. Give either zip_base64 (ZIP with the sketch folder, max. 3 MB) or files (paths relative to the sketch folder; the main file is <project>.ino). A sketch.yaml (arduino-cli profile) creates a device named like the project; then set its full definition with set_definition. Refused: secrets.yaml, secrets.h, secret values, library folders (dir:) in sketch.yaml. Existing projects are not overwritten.',
        inputSchema: { project: z.string(), zip_base64: z.string().optional(), files: z.array(z.object({ path: z.string(), content: z.string() })).max(200).optional() },
        annotations: cr,
      },
      ({ project, zip_base64, files }) =>
        run('import_project', project, async () => {
          if (!deps?.stageProjectZip) throw new UserError(tr('AI interface not ready'));
          if (!zip_base64 === !files?.length) throw new UserError(tr('Give either zip_base64 or files'));
          const buf = zip_base64 ? zipFromBase64(zip_base64) : zipFromFiles(project, files!);
          await checkZip(project, buf, 'project');
          const upload = await deps.stageProjectZip(buf);
          return api('POST', '/api/projects/import', { upload, name: project });
        }),
    );

    server.registerTool(
      'set_definition',
      {
        description:
          'Create a device or replace its definition (the device YAML, as in the “Definition” tab). Secrets only as !secret name (see list_secrets) - plain passwords and keys are refused. A protected device keeps its protection (removing it is only possible in the interface); replacing its definition is reported in the result. Never flashes.',
        inputSchema: { device: z.string(), yaml: z.string() },
        annotations: { destructiveHint: true, openWorldHint: false },
      },
      ({ device, yaml }) =>
        run('set_definition', device, async () => {
          if (yaml.length > MAX_FILE) throw new UserError(tr('File too large for the AI interface'));
          const def = parseDeviceYaml(yaml);
          if (def.name !== device) throw new UserError(tr('“name” in the file ({found}) must be “{name}”', { found: def.name, name: device }));
          for (const s of sensitivePaths(def)) {
            const v = getIn(def, s.path);
            if (v != null && v !== '' && !(v instanceof Secret)) throw new UserError(tr('“{field}” must be a secret (!secret name) - plain values are refused', { field: s.path.join('.') }));
          }
          for (const l of def.libraries ?? []) {
            const g = l && typeof l === 'object' && 'git' in l ? String(l.git) : undefined;
            if (g !== undefined && !GIT_HOSTS.test(g)) throw new UserError(tr('Git library {url}: through the AI interface only https://github.com, gitlab.com or codeberg.org - other sources only in the Sketchyard interface', { url: g }));
          }
          await checkWrite(def.project, yaml);
          const cur = await getDevice(device).catch(() => undefined);
          const wasProtected = !!cur && (cur.def ? !!cur.def.protected : /^protected:\s*true\b/m.test(cur.yaml));
          if (wasProtected && def.protected !== true) throw new UserError(tr('“{name}” is protected - the protection can only be removed in the Sketchyard interface', { name: device }));
          await api('PUT', `/api/devices/${enc(device)}`, { yaml });
          return {
            ok: true,
            created: !cur,
            ...(wasProtected ? { warning: tr('Protected device: its definition was replaced. Nothing was flashed - check the definition in the Sketchyard interface before the next flash.') } : {}),
          };
        }),
    );

    server.registerTool(
      'assign_discovered',
      {
        description:
          'Assign a device found in the network (list_discovered, by instance) to an existing Sketchyard device: writes only its OTA address and port into the definition, like “assign to existing device” in the interface. Never flashes.',
        inputSchema: { device: z.string(), instance: z.string() },
        annotations: cr,
      },
      ({ device, instance }) =>
        run('assign_discovered', device, async () => {
          const f = (await api<Found[]>('GET', '/api/discovered')).find((x) => x.instance === instance);
          if (!f) throw new UserError(tr('“{name}” was not found in the network (see list_discovered)', { name: instance }));
          // wie die Oberfläche: Name (mDNS) bevorzugt, bei HTTP-OTA (65280) oder ohne Namen die IP
          const host = f.port === 65280 || !f.host ? (f.ip ?? '') : f.host.replace(/\.$/, '');
          if (!host) throw new UserError(tr('“{name}” has no address', { name: instance }));
          const cur = await getDevice(device);
          await api('PATCH', `/api/devices/${enc(device)}/ota`, { host, port: f.port ?? null });
          return { ok: true, device, host, port: f.port, ...(cur.def?.protected ? { warning: tr('Protected device: OTA address changed. Nothing was flashed.') } : {}) };
        }),
    );
  }

  if (data.flash) {
    server.registerTool(
      'request_flash',
      { description: 'Ask the user to flash the latest firmware of a device. The user must allow it in the Sketchyard interface within 10 minutes; check with flash_status. Protected devices are refused.', inputSchema: { device: z.string() }, annotations: { openWorldHint: false } },
      ({ device }) =>
        run('request_flash', device, async () => {
          if (!deps) throw new UserError(tr('AI interface not ready'));
          await deps.checkFlash(device);
          const fw = await api<{ id: string; version?: string; builtAt?: string }[]>('GET', `/api/devices/${enc(device)}/firmware`);
          if (!fw.length) throw new UserError(tr('No firmware built yet - build first'));
          expire();
          if (requests.some((r) => r.state === 'pending' && r.device === device)) throw new UserError(tr('There is already an open flash request for “{device}”', { device }));
          const now = Date.now();
          const r: FlashRequest = { id: crypto.randomBytes(6).toString('hex'), device, firmware: fw[0].id, firmwareVersion: fw[0].version, builtAt: fw[0].builtAt, createdAt: now, expiresAt: now + REQUEST_MS, state: 'pending' };
          requests.unshift(r);
          mcpEvents.emit('state');
          return { request: r.id, state: r.state, firmware: r.firmwareVersion ?? r.firmware, hint: tr('The user must allow the flash in the Sketchyard interface within 10 minutes. Check with flash_status.') };
        }),
    );

    server.registerTool('flash_status', { description: 'State of a flash request: pending, allowed (with job state), rejected or expired.', inputSchema: { request: z.string() }, annotations: ro }, ({ request }) =>
      run('flash_status', undefined, async () => {
        expire();
        const r = requests.find((x) => x.id === request);
        if (!r) throw new UserError(tr('Flash request not found'));
        const job = r.job ? jobs.get(r.job) : undefined;
        return { request: r.id, device: r.device, state: r.state, error: r.error, flash: job ? { state: job.state, error: job.error } : undefined };
      }),
    );
  }
  return server;
}

// ---------- HTTP-Endpunkt /mcp ----------

const ipOf = (req: FastifyRequest) => (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');

/**
 * Schlüssel prüfen: 5 Fehlversuche je Adresse → 5 Minuten Pause für weitere FALSCHE Versuche.
 * Der richtige Schlüssel kommt immer durch (Abnahme A25 N3): hinter Ingress/Proxy teilen sich alle
 * Aufrufer eine Adresse, sonst könnte einer mit falschen Versuchen alle aussperren. Erraten ist bei
 * 256 Bit Zufall ohnehin aussichtslos; die Sperre bremst nur Müll-Anfragen. X-Forwarded-For wird
 * bewusst nicht ausgewertet (fälschbar, sobald die App direkt erreichbar ist).
 */
function checkToken(req: FastifyRequest): { code: number; error: string } | undefined {
  const ip = ipOf(req);
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization ?? ''));
  const got = m ? Buffer.from(sha(m[1]), 'hex') : undefined;
  const want = Buffer.from(data.tokenHash ?? '', 'hex');
  if (got && want.length === got.length && crypto.timingSafeEqual(got, want)) return undefined;
  const f = fails.get(ip);
  if (f && f.until > Date.now()) return { code: 429, error: tr('Too many wrong attempts - please wait {n} min', { n: Math.ceil((f.until - Date.now()) / 60000) }) };
  const n = (f?.n ?? 0) + 1; // nach einer abgelaufenen Pause ist n wieder 0
  fails.set(ip, n >= LOCK_FAILS ? { n: 0, until: Date.now() + LOCK_MS } : { n, until: 0 });
  return { code: 401, error: tr('Wrong or missing key for the AI interface') };
}

export async function handleMcp(req: FastifyRequest, reply: FastifyReply) {
  await load();
  // Aus, oder noch kein Schlüssel: es gibt keine Schnittstelle
  if (!data.enabled || !data.tokenHash) return reply.status(404).send({ error: tr('Not found') });
  const bad = checkToken(req);
  if (bad) return reply.status(bad.code).header('www-authenticate', 'Bearer').send({ jsonrpc: '2.0', error: { code: -32001, message: bad.error }, id: null });
  // Zustandslos: keine Sitzungen, kein Ereignis-Strom
  if (req.method !== 'POST') return reply.status(405).header('allow', 'POST').send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  const { StreamableHTTPServerTransport } = await loadSdk();
  const server = await buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  reply.hijack();
  const res = reply.raw as ServerResponse;
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req.raw as IncomingMessage, res, req.body);
  } catch (e) {
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: scrub((e as Error).message) }, id: null }));
    }
  }
}

/** Nur für Tests: Zustand zurücksetzen */
export function _resetForTest() {
  loaded = false;
  requests.length = 0;
  fails.clear();
  mcpBuild = undefined;
}
