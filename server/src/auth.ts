// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import crypto from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DATA } from './config.js';
import { tr } from './i18n.js';
import { readJson, UserError, writeFileAtomic } from './util.js';
import { isInternal } from './internal.js';

/*
 * Anmeldung für den Betrieb ohne Home Assistant (Docker): dort fehlt die HA-Anmeldung (Ingress).
 * An mit SKETCHYARD_AUTH=1 (setzt das Image); in der HA-App gilt weiter nur Ingress.
 * - Passwort: im Browser beim ersten Start festlegen (Einrichtungscode steht im Container-Log),
 *   oder fest über SKETCHYARD_PASSWORD (gilt dann bei jedem Start; auch der Weg bei „Passwort vergessen“).
 * - Gespeichert wird nur ein scrypt-Hash und Hashes der Sitzungen (DATA/auth.json), nie das Passwort.
 * - Sitzung: Cookie sy_session (HttpOnly, SameSite=Strict, 30 Tage, Secure hinter HTTPS).
 * - Ohne Anmeldung offen: Oberfläche (statische Dateien), /api/auth/*, /pkgindex/* nur von 127.0.0.1
 *   (arduino-cli im selben Container).
 */

const FILE = () => path.join(DATA, 'auth.json');
const COOKIE = 'sy_session';
const SESSION_DAYS = 30;
const MIN_LEN = 8;

interface AuthFile {
  hash?: string; // scrypt$N$salt$hash (base64)
  sessions?: Record<string, number>; // sha256(token) → gültig bis (ms)
  /** Altlast bis 0.10.0-Vorab: ungesalzener sha256 des Env-Passworts – wird beim Start gelöscht (A17-M1). */
  fromEnv?: string;
}

export const authOn = (inHa: boolean) => !inHa && process.env.SKETCHYARD_AUTH === '1';

let data: AuthFile = {};
let setupCode = '';
const fails = new Map<string, { n: number; until: number }>();

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');

function scrypt(pw: string, salt: Buffer): Promise<Buffer> {
  return new Promise((res, rej) => crypto.scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));
}
export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return `scrypt$16384$${salt.toString('base64')}$${(await scrypt(pw, salt)).toString('base64')}`;
}
export async function checkPassword(pw: string, stored?: string): Promise<boolean> {
  const m = /^scrypt\$16384\$([^$]+)\$([^$]+)$/.exec(stored ?? '');
  if (!m) return false;
  const want = Buffer.from(m[2], 'base64');
  const got = await scrypt(pw, Buffer.from(m[1], 'base64'));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

async function save() {
  await writeFileAtomic(FILE(), JSON.stringify(data, null, 2));
}

function prune() {
  const now = Date.now();
  for (const [k, until] of Object.entries(data.sessions ?? {})) if (until < now) delete data.sessions![k];
}

/** Beim Start: Datei lesen, Env-Passwort übernehmen, sonst Einrichtungscode ins Log. */
export async function initAuth(): Promise<void> {
  data = await readJson<AuthFile>(FILE(), {});
  data.sessions ??= {};
  // Nur der gesalzene scrypt-Hash wird gespeichert. Ob sich das Env-Passwort geändert hat, zeigt der
  // Vergleich mit diesem Hash allein; ein schneller ungesalzener Hash daneben ließe sich offline raten.
  let dirty = 'fromEnv' in data;
  delete data.fromEnv;
  const env = process.env.SKETCHYARD_PASSWORD;
  if (env) {
    if (env.length < MIN_LEN) console.error(`SKETCHYARD_PASSWORD: at least ${MIN_LEN} characters - ignored`);
    else if (!(await checkPassword(env, data.hash))) {
      data.hash = await hashPassword(env);
      data.sessions = {};
      dirty = true;
    }
  }
  if (dirty) await save();
  prune();
  if (!data.hash) {
    setupCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    console.log(`Sketchyard: no password yet. Open the app in the browser and enter this setup code: ${setupCode}`);
  }
}

function cookieOf(req: FastifyRequest): string | undefined {
  const h = req.headers.cookie;
  if (!h) return undefined;
  for (const part of h.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return v.join('=');
  }
  return undefined;
}

function loggedIn(req: FastifyRequest): boolean {
  const t = cookieOf(req);
  if (!t) return false;
  const until = data.sessions?.[sha(t)];
  return !!until && until > Date.now();
}

const ipOf = (req: FastifyRequest) => (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
const isLocal = (req: FastifyRequest) => ['127.0.0.1', '::1'].includes(ipOf(req));
const secure = (req: FastifyRequest) => req.protocol === 'https' || String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https';

async function startSession(req: FastifyRequest, reply: FastifyReply) {
  const t = crypto.randomBytes(32).toString('base64url');
  prune();
  data.sessions![sha(t)] = Date.now() + SESSION_DAYS * 86400000;
  await save();
  reply.header('set-cookie', `${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure(req) ? '; Secure' : ''}`);
}

/** Zu viele Fehlversuche je Adresse: nach 5 Fehlern 5 Minuten Pause (Raten bremsen). */
function guard(req: FastifyRequest) {
  const f = fails.get(ipOf(req));
  if (f && f.until > Date.now()) {
    const min = Math.ceil((f.until - Date.now()) / 60000);
    throw Object.assign(new UserError(tr('Too many wrong attempts - please wait {n} min', { n: min })), { statusCode: 429 });
  }
}
function failed(req: FastifyRequest) {
  const ip = ipOf(req);
  const f = fails.get(ip) ?? { n: 0, until: 0 };
  f.n++;
  if (f.n >= 5) {
    f.n = 0;
    f.until = Date.now() + 5 * 60000;
  }
  fails.set(ip, f);
}

function checkNew(pw: unknown): string {
  const p = typeof pw === 'string' ? pw : '';
  if (p.length < MIN_LEN) throw new UserError(tr('Password: at least {n} characters', { n: MIN_LEN }));
  return p;
}

/** Ohne Anmeldung erreichbar – Routen-Muster (nach dem Routing, also nach dem Dekodieren des Pfads). */
const OPEN_ROUTES = new Set(['/api/auth', '/api/auth/setup', '/api/auth/login', '/api/auth/logout']);
/** Statische Oberfläche (@fastify/static mit prefix '/'): nur Dateien aus web/dist, keine Daten */
const UI_ROUTES = new Set(['/', '/*']);
const PKGINDEX_ROUTE = '/pkgindex/:file';
const MCP_ROUTE = '/mcp';

export async function registerAuth(root: FastifyInstance) {
  const app = root;
  // Grundsatz: gesperrt. Geprüft wird die vom Router gefundene Route, nie der rohe Pfad –
  // sonst führt z. B. /%61pi/… am Text-Vergleich vorbei zu /api/… (Abnahme A17 M1).
  // Ohne Treffer (404-Handler) gibt es nur die Oberfläche oder „nicht gefunden“, keine Daten.
  app.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url;
    if (route === undefined) return;
    if (OPEN_ROUTES.has(route) || UI_ROUTES.has(route)) return;
    // KI-Schnittstelle: eigener Schlüssel (mcp.ts prüft ihn), keine Sitzung
    if (route === MCP_ROUTE) return;
    // interne Anfrage der KI-Schnittstelle (app.inject mit Prozess-Zufallswert)
    if (isInternal(req)) return;
    if (route === PKGINDEX_ROUTE && isLocal(req)) return; // arduino-cli im selben Container
    if (loggedIn(req)) return;
    reply.code(401).send({ error: tr('Please sign in'), auth: true });
  });

  // Routen in eigenem Rahmen mit eigenem Fehlerformat {error}: unabhängig davon, wann main.ts seinen
  // Error-Handler setzt (Abnahme A17 M2: sonst kam „Bad Request“ statt der Meldung)
  await root.register(async (app) => {
  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    reply.status(err.statusCode ?? (err instanceof UserError ? 400 : 500)).send({ error: err.message });
  });

  app.get('/api/auth', async (req) => ({ on: true, setup: !data.hash, loggedIn: loggedIn(req), fixed: !!process.env.SKETCHYARD_PASSWORD }));

  app.post<{ Body: { code?: string; password?: string } }>('/api/auth/setup', async (req, reply) => {
    guard(req);
    if (data.hash) throw new UserError(tr('A password is already set'));
    if (String(req.body?.code ?? '').trim().toUpperCase() !== setupCode) {
      failed(req);
      throw new UserError(tr('Wrong setup code - it is in the log of the container (docker logs sketchyard)'));
    }
    data.hash = await hashPassword(checkNew(req.body?.password));
    setupCode = '';
    await startSession(req, reply);
    return { ok: true };
  });

  app.post<{ Body: { password?: string } }>('/api/auth/login', async (req, reply) => {
    guard(req);
    if (!data.hash || !(await checkPassword(String(req.body?.password ?? ''), data.hash))) {
      failed(req);
      throw new UserError(tr('Wrong password'));
    }
    fails.delete(ipOf(req));
    await startSession(req, reply);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const t = cookieOf(req);
    if (t && data.sessions?.[sha(t)]) {
      delete data.sessions[sha(t)];
      await save();
    }
    reply.header('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    return { ok: true };
  });

  app.post<{ Body: { old?: string; password?: string } }>('/api/auth/password', async (req, reply) => {
    if (!loggedIn(req)) return reply.code(401).send({ error: tr('Please sign in'), auth: true });
    if (process.env.SKETCHYARD_PASSWORD) throw new UserError(tr('The password is set with SKETCHYARD_PASSWORD - change it there'));
    guard(req);
    if (!(await checkPassword(String(req.body?.old ?? ''), data.hash))) {
      failed(req);
      throw new UserError(tr('Current password is wrong'));
    }
    data.hash = await hashPassword(checkNew(req.body?.password));
    data.sessions = {}; // alle anderen Sitzungen abmelden
    await startSession(req, reply);
    return { ok: true };
  });
  });
}
