// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-deldev-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const store = await import('../src/store.js');
const { P } = await import('../src/config.js');

const devYaml = (name: string, project: string) => `name: ${name}\nproject: ${project}\nboard:\n  core: esp32:esp32@3.0.0\n  fqbn: esp32:esp32:esp32c3\n  options: {}\n`;
function setup(project: string, devices: string[]) {
  const pd = store.projectDir(project);
  fs.mkdirSync(path.join(pd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(pd, `${project}.ino`), 'void setup(){}\nvoid loop(){}\n');
  fs.writeFileSync(path.join(pd, 'src', 'a.h'), '');
  fs.mkdirSync(P.devices, { recursive: true });
  for (const d of devices) fs.writeFileSync(path.join(P.devices, `${d}.yaml`), devYaml(d, project));
}

test('Löschen mit Projekt: Gerät und Projekt weg, Dateien gemeldet', async () => {
  setup('solo', ['solo-dev']);
  const r = await store.deleteDeviceAndProject('solo-dev', 'solo');
  assert.equal(r.projectDeleted, 'solo');
  assert.deepEqual([...r.files!].sort(), ['solo.ino', 'src/a.h']);
  assert.equal(fs.existsSync(store.projectDir('solo')), false);
  assert.equal((await store.listDevices()).some((d) => d.def?.name === 'solo-dev'), false);
});

test('Löschen mit Projekt: geteiltes Projekt bleibt', async () => {
  setup('shared', ['a-dev', 'b-dev']);
  const r = await store.deleteDeviceAndProject('a-dev', 'shared');
  assert.equal(r.projectKept, 'shared');
  assert.deepEqual(r.usedBy, ['b-dev']);
  assert.equal(fs.existsSync(store.projectDir('shared')), true);
});

test('Gerät löschen ohne Projekt-Parameter: Projekt bleibt', async () => {
  setup('keep', ['k-dev']);
  await store.deleteDevice('k-dev');
  assert.equal(fs.existsSync(store.projectDir('keep')), true);
});
