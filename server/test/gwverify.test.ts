// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Rollback-Schutz (0.16): Hinweis „Gateway prüft noch das letzte Update“ nur beim LoRa-Gateway und nur
// kurz nach einem erfolgreichen Update.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-gwverify-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const { gatewayVerifyHint, GATEWAY_VERIFY_MS } = await import('../src/flash.js');
type Def = import('../src/store.js').DeviceDef;

const board = { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32s3', options: {} };
const gw = { name: 'gw', project: 'gw', board, sketchyard: { version: '0.16.0', lora_gateway: { devices: [] } } } as unknown as Def;
const node = { name: 'boje', project: 'boje', board, sketchyard: { version: '0.16.0', lora: {} } } as unknown as Def;
const now = 1_000_000_000;

test('Gateway, Update vor 1 min erfolgreich → Hinweis', () => {
  const h = gatewayVerifyHint(gw, { at: now - 60_000, ok: true }, now);
  assert.match(h ?? '', /(still checking the last update|prüft noch das letzte Update).*5 min/);
});

test('bis 5 min + Spielraum → Hinweis, danach nicht mehr', () => {
  assert.ok(gatewayVerifyHint(gw, { at: now - GATEWAY_VERIFY_MS, ok: true }, now));
  assert.equal(gatewayVerifyHint(gw, { at: now - GATEWAY_VERIFY_MS - 120_000, ok: true }, now), undefined);
});

test('kein Hinweis: letztes Update fehlgeschlagen, keins bekannt, kein Gateway', () => {
  assert.equal(gatewayVerifyHint(gw, { at: now - 60_000, ok: false }, now), undefined);
  assert.equal(gatewayVerifyHint(gw, undefined, now), undefined);
  assert.equal(gatewayVerifyHint(node, { at: now - 60_000, ok: true }, now), undefined);
});
