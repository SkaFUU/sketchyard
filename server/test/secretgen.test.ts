// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A28: Secrets selbst erzeugen – Format, Zufall, nie still überschreiben, Wert nie in der Antwort,
// erzeugter LoRa-Schlüssel passt zur Bausteinprüfung, OTA-Passwort mit - und _ im Config-Header.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-secretgen-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));

const store = await import('../src/store.js');
const { randomSecret, kindOfName, generateSecret, ensureSecret } = await import('../src/secretgen.js');
const { loraDefines } = await import('../src/blocks.js');
const { configHeader } = await import('../src/build.js');

test('randomSecret: LoRa 32 Hex, OTA 24 Zeichen base64url, jedes Mal anders', () => {
  const lora = new Set<string>();
  const ota = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const l = randomSecret('lora');
    assert.match(l, /^[0-9a-f]{32}$/);
    lora.add(l);
    const o = randomSecret('ota');
    assert.match(o, /^[A-Za-z0-9_-]{24}$/);
    ota.add(o);
  }
  assert.equal(lora.size, 500);
  assert.equal(ota.size, 500);
  assert.throws(() => randomSecret('wifi' as never));
});

test('kindOfName: nur lora_key*/ota_password*', () => {
  assert.equal(kindOfName('lora_key_boje'), 'lora');
  assert.equal(kindOfName('ota_password'), 'ota');
  assert.equal(kindOfName('ota_password_pumpe'), 'ota');
  assert.equal(kindOfName('wifi_password'), null);
  assert.equal(kindOfName('mqtt_password'), null);
});

test('generateSecret: legt an, Antwort ohne Wert; vorhandenes nur mit overwrite', async () => {
  await store.writeSecretsText('wifi_password: "bleibt"\n');
  const r = await generateSecret('lora_key_boje', 'lora');
  assert.deepEqual(r, { key: 'lora_key_boje', created: true });
  const s1 = await store.loadSecrets();
  const v1 = String(s1.lora_key_boje);
  assert.match(v1, /^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(r).includes(v1));
  // vorhanden → Fehler 409, Wert unverändert
  await assert.rejects(generateSecret('lora_key_boje', 'lora'), (e: Error & { statusCode?: number }) => e.statusCode === 409);
  assert.equal(String((await store.loadSecrets()).lora_key_boje), v1);
  // mit overwrite → neuer Wert
  const r2 = await generateSecret('lora_key_boje', 'lora', true);
  assert.deepEqual(r2, { key: 'lora_key_boje', created: false });
  const v2 = String((await store.loadSecrets()).lora_key_boje);
  assert.notEqual(v2, v1);
  // andere Einträge bleiben, Kommentar ohne Wert
  const text = fs.readFileSync(path.join(data, 'secrets.yaml'), 'utf8');
  assert.match(text, /wifi_password: "bleibt"/);
  assert.match(text, /# LoRa key \(generated\)/);
  // keine Art für WLAN/MQTT, ungültiger Name
  await assert.rejects(generateSecret('wifi_password', 'wifi' as never, true));
  assert.equal((await store.loadSecrets()).wifi_password, 'bleibt');
  await assert.rejects(generateSecret('', 'ota'));
  await assert.rejects(generateSecret('a b', 'ota'));
});

test('OTA-Passwort: bleibt String in secrets.yaml, auch mit führendem - und _', async () => {
  const r = await generateSecret('ota_password_pumpe', 'ota');
  assert.equal(r.created, true);
  const v = (await store.loadSecrets()).ota_password_pumpe;
  assert.equal(typeof v, 'string');
  assert.match(String(v), /^[A-Za-z0-9_-]{24}$/);
  // Grenzfall: so ein Wert darf in YAML nicht zur Liste/Zahl werden
  await store.setSecret('ota_password_rand', '-_0e12-_ab');
  assert.equal((await store.loadSecrets()).ota_password_rand, '-_0e12-_ab');
});

test('ensureSecret: fehlt → erzeugt, vorhanden → unverändert', async () => {
  assert.equal(await ensureSecret('lora_key_neu', 'lora'), true);
  const v = String((await store.loadSecrets()).lora_key_neu);
  assert.equal(await ensureSecret('lora_key_neu', 'lora'), false);
  assert.equal(String((await store.loadSecrets()).lora_key_neu), v);
});

test('erzeugter LoRa-Schlüssel besteht die Bausteinprüfung (SY_LORA_KEY = Wert)', async () => {
  await generateSecret('lora_key_tracker', 'lora');
  const v = String((await store.loadSecrets()).lora_key_tracker);
  const def: import('../src/store.js').DeviceDef = {
    name: 'tracker',
    project: 'tracker',
    board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32s3', options: {} },
    sketchyard: { version: '0.16.0', ha: true, lora: { key: new store.Secret('lora_key_tracker') } },
  };
  const d = await loraDefines(def);
  assert.equal(d.SY_LORA_KEY, v);
});

test('Nit Abnahme: Prüfung mit noch nicht geschriebenem Schlüssel legt nichts an', async () => {
  const def = (sy: Record<string, unknown>): import('../src/store.js').DeviceDef => ({
    name: 'boje2',
    project: 'boje2',
    board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32s3', options: {} },
    sketchyard: { version: '0.16.0', lora: { key: new store.Secret('lora_key_boje2') }, ...sy } as never,
  });
  const pending = { lora_key_boje2: randomSecret('lora') };
  // bestanden: Wert aus pending, secrets.yaml unverändert
  const d = await loraDefines(def({ ha: true }), pending);
  assert.equal(d.SY_LORA_KEY, pending.lora_key_boje2);
  assert.ok(!('lora_key_boje2' in (await store.loadSecrets())));
  // abgelehnt (ohne ha): Fehler, weiterhin kein Schlüssel angelegt
  await assert.rejects(loraDefines(def({}), pending));
  assert.ok(!('lora_key_boje2' in (await store.loadSecrets())));
  // ohne pending fehlt das Secret wie bisher
  await assert.rejects(loraDefines(def({ ha: true })), /fehlt in secrets\.yaml/);
});

test('OTA-Passwort mit - und _ kommt unverändert als C-String in den Config-Header', () => {
  const pw = '-aB_9-xY_Z0-_qrsTUVwxy12';
  const h = configHeader({ name: 'x', project: 'x', board: { core: 'esp32:esp32@3.3.12', fqbn: 'esp32:esp32:esp32', options: {} } }, { SKETCHYARD_OTA_PASSWORD: pw });
  assert.ok(h.includes(`#define SKETCHYARD_OTA_PASSWORD "${pw}"`));
});
