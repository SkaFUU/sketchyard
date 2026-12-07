// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// CSRF (Abnahme H1, 2026-12-07): ändernde Anfragen – JSON, Multipart-Upload (Modul-ZIP), ohne Inhalt – nur von
// der eigenen Oberfläche; fremde Seite → 403, eigene Oberfläche, HA-Ingress, Kommandozeile → durch.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { foreignRequest, registerCsrf } from '../src/csrf.js';

// Aufbau wie main.ts: Hook vor allen Routen, Multipart registriert
let uploads = 0,
  jsons = 0,
  empties = 0;
const app = Fastify();
registerCsrf(app);
await app.register(multipart);
app.post('/api/modules/own/upload', async (req) => {
  const f = await req.file();
  await f?.toBuffer();
  uploads++;
  return { ok: true };
});
app.put('/api/devices/x/io', async () => (jsons++, { ok: true }));
app.post('/api/modules/own/rescan', async () => (empties++, { ok: true }));
app.get('/api/info', async () => ({ ok: true }));
await app.ready();
after(() => app.close());

const B = '----syb';
const zipBody = `--${B}\r\nContent-Disposition: form-data; name="file"; filename="evil.zip"\r\nContent-Type: application/zip\r\n\r\nPK\x03\x04\r\n--${B}--\r\n`;
const upload = (h: Record<string, string>) =>
  app.inject({ method: 'POST', url: '/api/modules/own/upload', headers: { host: '127.0.0.1:6062', 'content-type': `multipart/form-data; boundary=${B}`, ...h }, payload: zipBody });
const json = (h: Record<string, string>) => app.inject({ method: 'PUT', url: '/api/devices/x/io', headers: { host: '127.0.0.1:6062', ...h }, payload: { io: [] } });
const empty = (h: Record<string, string>) => app.inject({ method: 'POST', url: '/api/modules/own/rescan', headers: { host: '127.0.0.1:6062', ...h } });

test('fremde Seite: Multipart-Upload (Modul-ZIP), JSON und Anfrage ohne Inhalt → 403, nichts ausgeführt', async () => {
  for (const h of [
    { origin: 'https://evil.example' },
    { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    { origin: 'http://127.0.0.1:8080', 'sec-fetch-site': 'same-site' }, // andere Seite auf demselben Rechner
    { origin: 'null' }, // Sandbox-iframe, file://
    { 'sec-fetch-site': 'cross-site' }, // ohne Origin
    { 'sec-fetch-site': 'same-site' },
  ]) {
    for (const send of [upload, json, empty]) {
      const r = await send(h);
      assert.equal(r.statusCode, 403, `${JSON.stringify(h)} ${send === upload ? 'upload' : send === json ? 'json' : 'leer'}`);
      assert.match(r.json().error, /Sketchyard/);
    }
  }
  assert.deepEqual([uploads, jsons, empties], [0, 0, 0]);
});

test('eigene Oberfläche: gleicher Host, Vite-Proxy, same-origin → durch', async () => {
  for (const h of [
    { origin: 'http://127.0.0.1:6062', 'sec-fetch-site': 'same-origin' },
    { origin: 'http://127.0.0.1:6062' }, // älterer Browser ohne Sec-Fetch-Site
    { 'sec-fetch-site': 'same-origin' },
  ]) {
    for (const send of [upload, json, empty]) assert.equal((await send(h)).statusCode, 200, JSON.stringify(h));
  }
  assert.deepEqual([uploads, jsons, empties], [3, 3, 3]);
});

test('HA-Ingress und Proxy: Host am Server ≠ Browser-Host', async () => {
  // Supervisor leitet weiter: Host = App im Container, Browser-Origin = Home Assistant (auch Nabu Casa)
  const ingress = { host: '172.30.33.5:6062', 'x-forwarded-host': 'homeassistant.local:8123', 'x-ingress-path': '/api/hassio_ingress/abc' };
  assert.equal((await upload({ ...ingress, origin: 'http://homeassistant.local:8123', 'sec-fetch-site': 'same-origin' })).statusCode, 200);
  assert.equal((await upload({ ...ingress, origin: 'http://homeassistant.local:8123' })).statusCode, 200); // über X-Forwarded-Host
  assert.equal((await json({ host: '172.30.33.5:6062', origin: 'https://abcd.ui.nabu.casa', 'sec-fetch-site': 'same-origin' })).statusCode, 200);
  // fremde Seite auch hinter Ingress abgewiesen
  assert.equal((await upload({ ...ingress, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).statusCode, 403);
});

test('kein Browser (Kommandozeile, Geräte, KI-Client): ohne Origin und Sec-Fetch-Site → durch; Lesen immer', async () => {
  assert.equal((await upload({})).statusCode, 200);
  assert.equal((await json({})).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/info', headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })).statusCode, 200);
});

test('foreignRequest: Kantenfälle', () => {
  assert.equal(foreignRequest('DELETE', { host: 'a:1', origin: 'http://b:1' }), 'origin b:1');
  assert.equal(foreignRequest('PATCH', { host: 'a:1', origin: 'kaputt' }), 'origin invalid');
  assert.equal(foreignRequest('POST', { host: 'A:1', origin: 'http://a:1' }), null); // Groß/klein
  assert.equal(foreignRequest('POST', { host: 'a:1', origin: 'http://a:2' }), 'origin a:2'); // anderer Port
  assert.equal(foreignRequest('OPTIONS', { origin: 'https://evil.example' }), null);
});
