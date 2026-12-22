// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A34: /api/ext-flash – serverseitige Sperren (nur PC-Instanz, nur angeschlossene Ports, nie der Port eines geschützten Geräts)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-extflash-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const { registerExtFlash, protectedUsbPorts } = await import('../src/extflash.js');
const { UserError } = await import('../src/util.js');
const { updateState } = await import('../src/store.js');

const started: string[] = [];
async function appWith(inHa: boolean) {
  const app = Fastify();
  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    reply.status(err.statusCode ?? (err instanceof UserError ? 400 : 500)).send({ error: err.message });
  });
  registerExtFlash(app, {
    inHa,
    listPorts: async () => [{ address: 'COM7' }, { address: 'COM9' }],
    protectedPorts: async () => new Map([['com9', 'heizung']]),
    start: (board, port) => (started.push(`${board}@${port}`), { id: 'j1' }),
  });
  await app.ready();
  return app;
}
const post = (app: Awaited<ReturnType<typeof appWith>>, port: string) => app.inject({ method: 'POST', url: '/api/ext-flash', payload: { board: 'nano', port } });

test('ext-flash: in HA → 403, nichts gestartet', async () => {
  const app = await appWith(true);
  const r = await post(app, 'COM7');
  assert.equal(r.statusCode, 403);
  assert.match(r.json().error, /HEX/);
  assert.deepEqual(started, []);
  await app.close();
});

test('ext-flash: Port nicht angeschlossen → 403', async () => {
  const app = await appWith(false);
  const r = await post(app, 'COM3');
  assert.equal(r.statusCode, 403);
  assert.match(r.json().error, /COM3/);
  assert.deepEqual(started, []);
  await app.close();
});

test('ext-flash: Port eines geschützten Geräts → 403 (auch andere Schreibweise)', async () => {
  const app = await appWith(false);
  const r = await post(app, 'com9');
  assert.equal(r.statusCode, 403);
  assert.match(r.json().error, /heizung/);
  assert.deepEqual(started, []);
  await app.close();
});

test('ext-flash: freier, angeschlossener Port → Auftrag', async () => {
  const app = await appWith(false);
  const r = await post(app, 'COM7');
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json(), { job: 'j1' });
  assert.deepEqual(started, ['nano@COM7']);
  assert.equal((await post(app, '')).statusCode, 400);
  await app.close();
});

test('protectedUsbPorts: nur geschützte Geräte mit gemerktem USB-Port', async () => {
  fs.mkdirSync(path.join(data, 'devices'), { recursive: true });
  const yml = (name: string, prot: boolean) => `name: ${name}\nproject: ${name}\nboard:\n  core: arduino:avr@1.8.6\n  fqbn: arduino:avr:mega\n${prot ? 'protected: true\n' : ''}`;
  fs.writeFileSync(path.join(data, 'devices', 'pumpe.yaml'), yml('pumpe', true));
  fs.writeFileSync(path.join(data, 'devices', 'test.yaml'), yml('test', false));
  await updateState('pumpe', (s) => { s.usbPort = 'COM5'; });
  await updateState('test', (s) => { s.usbPort = 'COM6'; });
  assert.deepEqual([...(await protectedUsbPorts())], [['com5', 'pumpe']]);
});
