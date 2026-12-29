// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Fastify from 'fastify';
import { internalHeaders } from '../src/internal.js';
import { _resetWatch, checkWrite, cleanWho, needsFull, onWatchMessage, watchSupport, watchView, watchWriterFor, writeEnabled } from '../src/watch.js';

const meta0 = '{"total":3,"from":0,"items":[{"n":"Pegel","t":"f32","rw":false},{"n":"Sollwert","t":"i32","rw":true,"min":0,"max":100}]}';
const meta1 = '{"total":3,"from":2,"items":[{"n":"Pumpe","t":"bool","rw":true,"min":0,"max":1}]}';

test('SY_WATCH: Liste aus Teilen, Werte zusammengeführt, Antwort', () => {
  _resetWatch();
  assert.equal(needsFull('d'), true);
  onWatchMessage('d', 'watch/meta', meta0, 1000);
  assert.equal(watchView('d').complete, false, 'erst Teil 1 von 2');
  onWatchMessage('d', 'watch/meta', meta1, 1001);
  let v = watchView('d', 1002);
  assert.equal(v.complete, true);
  assert.equal(needsFull('d'), false);
  assert.deepEqual(v.items.map((i) => i.n), ['Pegel', 'Sollwert', 'Pumpe']);
  assert.equal(v.items[1].min, 0);
  onWatchMessage('d', 'watch', '{"Pegel":12.5,"Sollwert":50,"Pumpe":false}', 1100);
  onWatchMessage('d', 'watch', '{"Pegel":13}', 1600); // nur Geänderte
  v = watchView('d', 1601);
  assert.deepEqual(v.items.map((i) => i.v), [13, 50, false]);
  assert.equal(v.lastAt, 1600);
  onWatchMessage('d', 'watch/ack', '{"n":"Sollwert","ok":true,"v":60}', 1700);
  v = watchView('d');
  assert.equal(v.items[1].v, 60);
  assert.deepEqual(v.ack, { n: 'Sollwert', ok: true, v: 60, at: 1700 });
  onWatchMessage('d', 'watch/ack', '{"n":"Sollwert","ok":false,"err":"range"}', 1800);
  assert.equal(watchView('d').ack?.err, 'range');
  assert.equal(watchView('d').items[1].v, 60);
});

test('SY_WATCH: neue Liste (Neustart des Geräts) ersetzt die alte, fremde Werte fallen weg', () => {
  _resetWatch();
  onWatchMessage('d', 'watch/meta', meta0, 1);
  onWatchMessage('d', 'watch/meta', meta1, 2);
  onWatchMessage('d', 'watch', '{"Pumpe":true}', 3);
  onWatchMessage('d', 'watch/meta', '{"total":1,"from":0,"items":[{"n":"Neu","t":"str","rw":true}]}', 4);
  const v = watchView('d');
  assert.deepEqual(v.items, [{ n: 'Neu', t: 'str', rw: false, v: null }], 'Text nie schreibbar');
});

test('SY_WATCH: ausgelassener Eintrag – Werte schließen die Liste ab', () => {
  _resetWatch();
  onWatchMessage('d', 'watch/meta', '{"total":3,"from":0,"items":[{"n":"A","t":"u8","rw":false}]}', 1);
  assert.equal(watchView('d').complete, false);
  onWatchMessage('d', 'watch', '{"A":1}', 2);
  assert.equal(watchView('d').complete, true);
});

test('SY_WATCH: kaputte Meldungen werden ignoriert', () => {
  _resetWatch();
  for (const p of ['', 'x', '[]', '{"total":99,"from":0,"items":[]}', '{"total":1,"from":0}', '{"total":1,"from":0,"items":[{"n":"A","t":"weird"}]}'])
    onWatchMessage('d', 'watch/meta', p);
  assert.equal(watchView('d').items.length, 0);
  onWatchMessage('d', 'watch/meta', '{"total":1,"from":0,"items":[{"n":"A","t":"i8","rw":true}]}'); // RW ohne Grenzen: weg
  assert.equal(watchView('d').items.length, 0);
  onWatchMessage('d', 'watch/ack', '{"n":1}');
  assert.equal(watchView('d').ack, undefined);
});

test('SY_WATCH: Prüfung vor dem Schreiben', () => {
  _resetWatch();
  onWatchMessage('d', 'watch/meta', meta0);
  onWatchMessage('d', 'watch/meta', meta1);
  assert.equal(checkWrite('d', 'Sollwert', 42), '');
  assert.equal(checkWrite('d', 'Sollwert', 101), 'range');
  assert.equal(checkWrite('d', 'Sollwert', 4.5), 'type');
  assert.equal(checkWrite('d', 'Sollwert', '5'), 'type');
  assert.equal(checkWrite('d', 'Sollwert', NaN), 'type');
  assert.equal(checkWrite('d', 'Pegel', 1), 'read_only');
  assert.equal(checkWrite('d', 'Nix', 1), 'unknown');
  assert.equal(checkWrite('d', 'Pumpe', true), '');
  assert.equal(checkWrite('d', 'Pumpe', 2), 'range');
  assert.equal(checkWrite('x', 'Pumpe', 1), 'unknown');
});

test('SY_WATCH: wer schreibt – ohne Steuerzeichen, kurz', () => {
  assert.equal(cleanWho('Michael'), 'Michael');
  assert.equal(cleanWho('a\nI|1|fake'), 'a?I|1|fake');
  assert.equal(cleanWho('x"y\\z'), 'x?y?z');
  assert.equal(cleanWho('0123456789012345678901234567'), '012345678901234567890123');
  assert.equal(cleanWho('  '), '?');
});

test('SY_WATCH: welche Geräte, Schreiben abschaltbar', () => {
  const b = (fqbn: string, s: object | undefined) => ({ board: { fqbn }, sketchyard: s }) as Parameters<typeof watchSupport>[0];
  assert.equal(watchSupport(b('esp32:esp32:esp32', { logs: true })), '');
  assert.equal(watchSupport(b('rp2040:rp2040:rpipicow', { ha: true })), '');
  assert.match(watchSupport(b('esp32:esp32:esp32', { lora: {}, logs: true })), /LoRa/);
  assert.match(watchSupport(b('arduino:avr:mega', { status: true })), /AVR/);
  assert.match(watchSupport(b('esp32:esp32:esp32', {})), /broker/);
  assert.match(watchSupport(b('esp32:esp32:esp32', undefined)), /library/);
  const old = process.env.SKETCHYARD_WATCH_WRITE;
  process.env.SKETCHYARD_WATCH_WRITE = '0';
  assert.equal(writeEnabled(false), false);
  delete process.env.SKETCHYARD_WATCH_WRITE;
  assert.equal(writeEnabled(false), true);
  if (old !== undefined) process.env.SKETCHYARD_WATCH_WRITE = old;
});

test('SY_WATCH: Schreibfreigabe (watchWriter) über echte Anfragen', async () => {
  let mode = { inHa: false, auth: false };
  const app = Fastify();
  app.get('/w', (req) => watchWriterFor(req, mode.inHa, mode.auth));
  const ask = async (o: { ip?: string; headers?: Record<string, string> } = {}) =>
    (await app.inject({ method: 'GET', url: '/w', remoteAddress: o.ip ?? '127.0.0.1', headers: o.headers })).json() as { who?: string; why?: string };
  delete process.env.SKETCHYARD_WATCH_WRITE;

  // Docker ohne Passwort: nur 127.0.0.1/::1
  assert.equal((await ask()).who, 'local');
  assert.equal((await ask({ ip: '::1' })).who, 'local');
  const far = await ask({ ip: '198.51.100.50' });
  assert.equal(far.who, undefined);
  assert.match(far.why ?? '', /SKETCHYARD_AUTH/);
  assert.equal((await ask({ ip: '172.17.0.1' })).who, undefined, 'Port-Mapping: Docker-Bridge ist nicht lokal');

  // interne Anfrage (MCP) → nie schreiben, auch lokal/mit Passwort/in HA
  for (const m of [{ inHa: false, auth: false }, { inHa: false, auth: true }, { inHa: true, auth: false }]) {
    mode = m;
    const r = await ask({ headers: internalHeaders() });
    assert.equal(r.who, undefined, JSON.stringify(m));
    assert.ok(r.why);
  }

  // mit Passwort: jede Adresse (Anmeldung prüft auth.ts davor)
  mode = { inHa: false, auth: true };
  assert.equal((await ask({ ip: '198.51.100.50' })).who, 'admin');

  // HA: Ingress-Benutzer, bereinigt
  mode = { inHa: true, auth: false };
  assert.equal((await ask({ headers: { 'x-remote-user-display-name': 'Mi"chael\\ \u0007Admin', 'x-remote-user-name': 'mi' } })).who, cleanWho('Mi"chael\\ \u0007Admin'));
  assert.doesNotMatch((await ask({ headers: { 'x-remote-user-display-name': 'A"B\\C' } })).who ?? '', /["\\]/);
  assert.equal((await ask({ headers: { 'x-remote-user-name': 'mi' } })).who, 'mi');
  assert.equal((await ask()).who, 'admin');
  assert.ok(((await ask({ headers: { 'x-remote-user-display-name': 'x'.repeat(80) } })).who ?? '').length <= 24);

  // watch_write aus → überall abgelehnt
  process.env.SKETCHYARD_WATCH_WRITE = '0';
  try {
    for (const m of [{ inHa: false, auth: false }, { inHa: false, auth: true }, { inHa: true, auth: false }]) {
      mode = m;
      const r = await ask();
      assert.equal(r.who, undefined, JSON.stringify(m));
      assert.match(r.why ?? '', /watch_write/);
    }
  } finally {
    delete process.env.SKETCHYARD_WATCH_WRITE;
  }
  await app.close();
});

test('O15: Bibliothek abonniert die Anfrage der App vor der Online-Meldung (Reihenfolge im Quelltext)', () => {
  // Sketchyard.h läuft nicht am PC; geprüft wird die Reihenfolge der Aufrufe nach dem Verbinden, ohne Kommentare
  const src = fs.readFileSync(new URL('../../device-lib/Sketchyard/src/Sketchyard.h', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const loop = src.slice(src.indexOf('void mqttLoop()'));
  const up = loop.indexOf('if (!up)');
  const sub = loop.indexOf('mqtt_.subscribe(watchSet_)');
  const online = loop.indexOf('mqtt_.publish(avail_, "online", true)');
  assert.ok(up > 0 && sub > up, 'Abo nach dem Verbinden');
  assert.ok(online > sub, 'Abo vor „online“');
  assert.equal(src.split('publish(avail_, "online"').length, 2, 'nur eine Online-Meldung');
});
