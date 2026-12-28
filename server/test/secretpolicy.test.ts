// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.26.2: Nur echte Geheimnisse werden ausgeblendet/blockiert – ein Secret mit dem Wert „sketchyard“
// darf Gerätedateien über MCP nicht unlesbar oder unschreibbar machen.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-secpol-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const store = await import('../src/store.js');
const mcp = await import('../src/mcp.js');
const pol = await import('../src/secretpolicy.js');

const REAL = 'Echt-Geheim-4711';
await store.writeSecretsText(
  [`mqtt_user: sketchyard`, `mqtt_host: broker-lan`, `ota_password: "${REAL}"`, `wlan_haus: "anderesGeheim9"`, `short_pass: "abcd"`, `cfg_name: sketchyard_config`].join('\n') + '\n',
);
await store.loadSecrets();

const YAML_DEF = [
  'name: testgeraet',
  'project: testgeraet',
  'board:',
  '  fqbn: esp32:esp32:esp32c3',
  'sketchyard:',
  '  network:',
  '    password: !secret wifi_password',
  '  ota:',
  '    password: !secret ota_password',
  '  mqtt:',
  '    user: !secret mqtt_user',
  '# Bausteine in sketchyard_config.h, broker-lan',
  '',
].join('\n');

test('Regel: geheime Namen ja, öffentliche Namen, App-Wörter und kurze Werte nein', () => {
  assert.equal(pol.masksValue('ota_password', REAL), true);
  assert.equal(pol.masksValue('wlan_haus', 'anderesGeheim9'), true, 'unbekannter Name = geheim');
  assert.equal(pol.masksValue('wifi_ssid', 'MeinNetz1'), true, 'WLAN-Name bleibt verdeckt');
  assert.equal(pol.masksValue('mqtt_user', 'sketchyard'), false);
  assert.equal(pol.masksValue('ota_password', 'sketchyard'), false, 'App-Wort auch bei geheimem Namen');
  assert.equal(pol.masksValue('mqtt_host', 'broker-lan'), false);
  assert.equal(pol.masksValue('short_pass', 'abcd'), false, 'unter 5 Zeichen');
  assert.equal(pol.masksValue('ota_password', 'admin'), true, '5 Zeichen bleiben verdeckt');
  for (const w of ['sketchyard', 'Sketchyard', 'sketchyard_config', 'sketchyard_config.h', 'lora_gateway', 'network']) assert.equal(pol.isReservedWord(w), true, w);
  assert.equal(pol.isReservedWord(REAL), false);
});

test('Lesen: App-Wörter bleiben, echtes Passwort wird ausgeblendet', () => {
  const s = mcp.scrub(`${YAML_DEF}// pw ${REAL} und anderesGeheim9`);
  assert.ok(s.includes('sketchyard:'));
  assert.ok(s.includes('sketchyard_config.h'));
  assert.ok(s.includes('broker-lan'));
  assert.equal(s.includes(REAL), false);
  assert.equal(s.includes('anderesGeheim9'), false);
  assert.equal(store.redactSecrets(`connect sketchyard@broker-lan with ${REAL}`), 'connect sketchyard@broker-lan with ••••');
});

test('Roundtrip: gelesene Definition unverändert zurückschreiben geht und ändert nichts', async () => {
  const read = mcp.scrub(YAML_DEF);
  assert.equal(read, YAML_DEF, 'Lesen ändert nichts');
  await mcp.checkWrite('testgeraet', read); // wirft nicht
});

test('Schreiben: Platzhalter •••• und echtes Passwort werden abgelehnt', async () => {
  await assert.rejects(mcp.checkWrite('testgeraet', `${YAML_DEF}# ${mcp.MASK}\n`), /••••/);
  await assert.rejects(mcp.checkWrite('testgeraet', `${YAML_DEF}# ${REAL}\n`), /ota_password/);
  await assert.rejects(mcp.checkWrite('testgeraet', `${YAML_DEF}# anderesGeheim9\n`), /wlan_haus/);
});
