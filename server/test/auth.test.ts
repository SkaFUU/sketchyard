// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Anmeldung ohne Home Assistant (Docker): Einrichtung, Anmelden, 401, pkgindex lokal, Passwort ändern, Sperre.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-auth-'));
process.env.SKETCHYARD_DATA = data;
process.env.SKETCHYARD_AUTH = '1';
delete process.env.SKETCHYARD_PASSWORD;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const { authOn, initAuth, registerAuth } = await import('../src/auth.js');
const { UserError } = await import('../src/util.js');
const { tr } = await import('../src/i18n.js');

// Einrichtungscode aus dem Log mitlesen
let log = '';
const orig = console.log;
console.log = (...a: unknown[]) => void (log += a.join(' ') + '\n');
await initAuth();
console.log = orig;
const code = /setup code: ([0-9A-F]{10})/.exec(log)?.[1] ?? '';

// Aufbau wie main.ts: Auth-Hook, Daten-Routen, statische Oberfläche mit 404-Handler
const web = path.join(data, 'web');
fs.mkdirSync(web);
fs.writeFileSync(path.join(web, 'index.html'), '<html>UI</html>');
const SECRET = 'GEHEIM-MARKER';
const app = Fastify();
// Absichtlich NACH registerAuth (A17 M2): die Auth-Routen müssen ihr Fehlerformat selbst mitbringen
await registerAuth(app);
app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  reply.status(err.statusCode ?? (err instanceof UserError ? 400 : 500)).send({ error: err.message });
});
app.get('/api/info', async () => ({ ok: 1, s: SECRET }));
app.get('/api/secrets', async () => ({ text: SECRET }));
app.get<{ Params: { id: string } }>('/api/devices/:id', async () => ({ s: SECRET }));
app.post('/api/devices', async () => ({ s: SECRET }));
app.get('/api/events', async () => SECRET);
app.get('/pkgindex/:file', async () => ({ ok: 1 }));
await app.register(fastifyStatic, { root: web, prefix: '/' });
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/') || req.url.startsWith('/pkgindex/')) return reply.status(404).send({ error: 'Not found' });
  return reply.sendFile('index.html');
});
await app.ready();
after(() => app.close());

const cookieFrom = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie'] ?? '').split(';')[0];
const remote = { remoteAddress: '192.168.1.50' };

test('authOn: nur ohne HA und mit SKETCHYARD_AUTH=1', () => {
  assert.equal(authOn(false), true);
  assert.equal(authOn(true), false);
});

test('ohne Passwort: Einrichtungscode im Log, Daten gesperrt, Oberfläche offen', async () => {
  assert.match(code, /^[0-9A-F]{10}$/);
  const s = await app.inject({ url: '/api/auth', ...remote });
  assert.deepEqual(s.json(), { on: true, setup: true, loggedIn: false, fixed: false });
  const i = await app.inject({ url: '/api/info', ...remote });
  assert.equal(i.statusCode, 401);
  assert.equal(i.json().auth, true);
  assert.equal((await app.inject({ url: '/index.html', ...remote })).statusCode, 200);
  assert.equal((await app.inject({ url: '/', ...remote })).statusCode, 200);
});

test('pkgindex: von localhost offen, von außen gesperrt', async () => {
  assert.equal((await app.inject({ url: '/pkgindex/x.json', remoteAddress: '127.0.0.1' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/pkgindex/x.json', ...remote })).statusCode, 401);
  assert.equal((await app.inject({ url: '/pkgindex/x.json', remoteAddress: '127.0.0.1' })).body.includes(SECRET), false);
});

test('Umgehung (A17 M1): kodierte/verbogene Pfade liefern nie Daten', async () => {
  // Treffer auf eine Daten-Route (Router dekodiert) → 401
  for (const [method, url] of [
    ['GET', '/%61pi/secrets'],
    ['GET', '/%61%70%69/secrets'],
    ['GET', '/api/%73ecrets'],
    ['GET', '/%61pi/info'],
    ['GET', '/%61pi/events'],
    ['POST', '/%61pi/devices'],
    ['HEAD', '/api/secrets'],
    ['HEAD', '/%61pi/secrets'],
    ['GET', '/api/secrets?x=/api/auth'],
  ] as const) {
    const r = await app.inject({ method, url, ...remote });
    assert.equal(r.statusCode, 401, `${method} ${url} → ${r.statusCode}`);
    assert.equal(r.body.includes(SECRET), false, `${method} ${url} leakt`);
  }
  // Kein Treffer → nur Oberfläche oder 404, nie Daten
  for (const [method, url] of [
    ['GET', '/%41PI/secrets'],
    ['GET', '/API/secrets'],
    ['GET', '/Api/Secrets'],
    ['GET', '//api/secrets'],
    ['GET', '/./api/secrets'],
    ['GET', '/api/../api/secrets'],
    ['GET', '/api/auth/../secrets'],
    ['GET', '/api%2Fsecrets'],
    ['GET', '/api/secrets/'],
    ['GET', '/api/secrets;x=1'],
    ['GET', '/api/auth;/../secrets'],
    ['OPTIONS', '/api/secrets'],
    ['GET', '/api/devices/%2e%2e'],
    ['GET', '/api/devices/x%2Fy'],
    ['GET', '/pkgindex/%2e%2e%2fsecrets'],
  ] as const) {
    const r = await app.inject({ method, url, ...remote });
    assert.ok([401, 403, 404, 200].includes(r.statusCode), `${method} ${url} → ${r.statusCode}`);
    assert.equal(r.body.includes(SECRET), false, `${method} ${url} leakt`);
    if (r.statusCode === 200) assert.match(r.body, /<html>UI<\/html>/, `${method} ${url}: 200 nur mit Oberfläche`);
  }
});

let cookie = '';
test('Einrichtung: falscher Code abgelehnt, kurzes Passwort abgelehnt, richtig → Sitzung', async () => {
  const bad = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { code: 'FFFFFFFFFF', password: 'abcdefgh' }, ...remote });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, tr('Wrong setup code - it is in the log of the container (docker logs sketchyard)')); // eigenes Fehlerformat, nicht „Bad Request“ (M2)
  const short = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { code, password: 'kurz' }, ...remote });
  assert.equal(short.statusCode, 400);
  const ok = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { code: code.toLowerCase(), password: 'erstes-pw' }, ...remote });
  assert.equal(ok.statusCode, 200);
  cookie = cookieFrom(ok);
  assert.match(String(ok.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(String(ok.headers['set-cookie']), /Secure/);
  assert.equal((await app.inject({ url: '/api/info', headers: { cookie }, ...remote })).statusCode, 200);
  // zweite Einrichtung geht nicht mehr
  const again = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { code, password: 'anderes-pw' }, ...remote });
  assert.equal(again.statusCode, 400);
});

test('auth.json: kein Klartext, nur Hashes', () => {
  const raw = fs.readFileSync(path.join(data, 'auth.json'), 'utf8');
  assert.doesNotMatch(raw, /erstes-pw/);
  assert.doesNotMatch(raw, new RegExp(cookie.split('=')[1]));
  assert.match(raw, /scrypt\$16384\$/);
});

test('Anmelden: falsch → 400, richtig → Sitzung, hinter HTTPS mit Secure', async () => {
  const bad = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'falsch!!' }, ...remote });
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(bad.json(), { error: tr('Wrong password') });
  const ok = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'erstes-pw' }, headers: { 'x-forwarded-proto': 'https' }, ...remote });
  assert.equal(ok.statusCode, 200);
  assert.match(String(ok.headers['set-cookie']), /; Secure/);
});

test('Passwort ändern: altes falsch → 400, sonst andere Sitzungen abgemeldet', async () => {
  const second = cookieFrom(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'erstes-pw' }, ...remote }));
  const wrong = await app.inject({ method: 'POST', url: '/api/auth/password', payload: { old: 'nein-nein', password: 'zweites-pw' }, headers: { cookie }, ...remote });
  assert.equal(wrong.statusCode, 400);
  assert.deepEqual(wrong.json(), { error: tr('Current password is wrong') });
  const ch = await app.inject({ method: 'POST', url: '/api/auth/password', payload: { old: 'erstes-pw', password: 'zweites-pw' }, headers: { cookie }, ...remote });
  assert.equal(ch.statusCode, 200);
  const mine = cookieFrom(ch);
  assert.equal((await app.inject({ url: '/api/info', headers: { cookie: second }, ...remote })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/info', headers: { cookie: mine }, ...remote })).statusCode, 200);
  cookie = mine;
});

test('Abmelden: Sitzung ungültig', async () => {
  await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie }, ...remote });
  assert.equal((await app.inject({ url: '/api/info', headers: { cookie }, ...remote })).statusCode, 401);
});

test('Sperre: nach 5 Fehlversuchen 429, auch mit richtigem Passwort', async () => {
  const other = { remoteAddress: '192.168.1.77' };
  for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'falsch!!' }, ...other });
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'zweites-pw' }, ...other });
  assert.equal(r.statusCode, 429);
  assert.deepEqual(r.json(), { error: tr('Too many wrong attempts - please wait {n} min', { n: 5 }) });
  // andere Adresse nicht betroffen
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'zweites-pw' }, ...remote })).statusCode, 200);
});

test('SKETCHYARD_PASSWORD: übernimmt Passwort, alte Sitzungen ungültig, Ändern im Browser gesperrt', async () => {
  const before = cookieFrom(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'zweites-pw' }, ...remote }));
  process.env.SKETCHYARD_PASSWORD = 'env-passwort';
  try {
    await initAuth();
    assert.equal((await app.inject({ url: '/api/info', headers: { cookie: before }, ...remote })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'zweites-pw' }, ...remote })).statusCode, 400);
    const ok = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'env-passwort' }, ...remote });
    assert.equal(ok.statusCode, 200);
    const c = cookieFrom(ok);
    assert.equal((await app.inject({ url: '/api/auth', headers: { cookie: c }, ...remote })).json().fixed, true);
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/password', payload: { old: 'env-passwort', password: 'xxxxxxxxxx' }, headers: { cookie: c }, ...remote })).statusCode, 400);
    // gleicher Neustart mit gleichem Env → Sitzung bleibt
    await initAuth();
    assert.equal((await app.inject({ url: '/api/info', headers: { cookie: c }, ...remote })).statusCode, 200);
    const raw = fs.readFileSync(path.join(data, 'auth.json'), 'utf8');
    assert.doesNotMatch(raw, /env-passwort/);
    // A17-M1: kein ungesalzener Hash des Env-Passworts neben dem scrypt-Hash
    assert.equal('fromEnv' in JSON.parse(raw), false);
    const fast = crypto.createHash('sha256').update('env-passwort').digest();
    for (const enc of ['base64url', 'base64', 'hex'] as const) assert.doesNotMatch(raw, new RegExp(fast.toString(enc).replace(/[+/=]/g, '.').slice(0, 20)));
  } finally {
    delete process.env.SKETCHYARD_PASSWORD;
  }
});

test('A17-M1: Altbestand fromEnv wird beim Start ohne Env gelöscht, Anmeldung bleibt', async () => {
  const file = path.join(data, 'auth.json');
  const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
  cur.fromEnv = crypto.createHash('sha256').update('env-passwort').digest('base64url');
  fs.writeFileSync(file, JSON.stringify(cur));
  const c = cookieFrom(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'env-passwort' }, ...remote }));
  await initAuth();
  assert.equal('fromEnv' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  assert.equal((await app.inject({ url: '/api/info', headers: { cookie: c }, ...remote })).statusCode, 200);
});
