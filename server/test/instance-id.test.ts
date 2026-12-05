// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// M7.2 Nebenfund: Eine Kopie des Datenordners bekommt eine neue Instanz-ID – sonst teilen sich zwei
// Instanzen den Status-Topic sketchyard/app/<id>/status und setzen sich gegenseitig „offline“.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-instid-'));
process.env.SKETCHYARD_DATA = data;
// wie eine Kopie: ID und Ordner stammen von einer anderen Instanz
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ instanceId: 'aaaaaaaa', instanceDir: path.join(os.tmpdir(), 'sy-original') }));
const { startMqtt, mqttInfo } = await import('../src/mqtt.js');

test('Datenordner-Kopie bekommt neue Instanz-ID und merkt sich ihren Ordner', async () => {
  await startMqtt(); // ohne Broker-Einstellung: nur ID prüfen
  const id = mqttInfo().instance;
  assert.match(id, /^[0-9a-f]{8}$/);
  assert.notEqual(id, 'aaaaaaaa');
  const s = JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')) as { instanceId: string; instanceDir: string };
  assert.equal(s.instanceId, id);
  assert.equal(path.resolve(s.instanceDir), path.resolve(data));
});
