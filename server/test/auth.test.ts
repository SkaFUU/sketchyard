// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Anmeldung ohne Home Assistant (Docker): Einrichtung, Anmelden, 401, pkgindex lokal, Passwort ändern, Sperre.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-auth-'));
process.env.SKETCHYARD_DATA = data;
process.env.SKETCHYARD_AUTH = '1';
delete process.env.SKETCHYARD_PASSWORD;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const { authOn, initAuth, registerAuth } = await import('../src/auth.js');
const { UserError } = await import('../src/util.js');

// Einrichtungscode aus dem Log mitlesen
let log = '';
const orig = console.log;
console.log = (...a: unknown[]) => void (log += a.join(' ') + '\n');
await initAuth();
console.log = orig;
const code = /setup code: ([0-9A-F]{10})/.exec(log)?.[1] ?? '';

const app = Fastify();
app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  reply.status(err instanceof UserError ? (err.statusCode ?? 400) : (err.statusCode ?? 500)).send({ error: err.message });
});
registerAuth(app);
app.get('/api/info', async () => ({ ok: 1 }));
app.get('/pkgindex/x.json', async () => ({ ok: 1 }));
app.get('/index.html', async () => 'html');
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
});

test('pkgindex: von localhost offen, von außen gesperrt', async () => {
  assert.equal((await app.inject({ url: '/pkgindex/x.json', remoteAddress: '127.0.0.1' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/pkgindex/x.json', ...remote })).statusCode, 401);
});

let cookie = '';
test('Einrichtung: falscher Code abgelehnt, kurzes Passwort abgelehnt, richtig → Sitzung', async () => {
  const bad = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { code: 'FFFFFFFFFF', password: 'abcdefgh' }, ...remote });
  assert.equal(bad.statusCode, 400);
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
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'falsch!!' }, ...remote })).statusCode, 400);
  const ok = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'erstes-pw' }, headers: { 'x-forwarded-proto': 'https' }, ...remote });
  assert.equal(ok.statusCode, 200);
  assert.match(String(ok.headers['set-cookie']), /; Secure/);
});

test('Passwort ändern: altes falsch → 400, sonst andere Sitzungen abgemeldet', async () => {
  const second = cookieFrom(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'erstes-pw' }, ...remote }));
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/password', payload: { old: 'nein-nein', password: 'zweites-pw' }, headers: { cookie }, ...remote })).statusCode, 400);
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
    assert.doesNotMatch(fs.readFileSync(path.join(data, 'auth.json'), 'utf8'), /env-passwort/);
  } finally {
    delete process.env.SKETCHYARD_PASSWORD;
  }
});
