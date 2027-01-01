// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A33: LoRa-Protokoll 2 in der App – Netz-ID je Gerät, Gate „zuerst das Gateway“, Kurz-ID-Kollision sperrt.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-lorav2-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));
// Testschlüssel (keine echten Schlüssel)
const MASTER = '000102030405060708090a0b0c0d0e0f';
fs.writeFileSync(
  path.join(data, 'secrets.yaml'),
  `wifi_ssid: "MeinNetz"\nwifi_password: "WlanGeheim1"\nlora_net_dach: "${MASTER}"\nlora_a: "00112233445566778899aabbccddeeff"\nlora_b: "ffeeddccbbaa99887766554433221100"\nlora_c: "0123456789abcdef0123456789abcdef"\n`,
);

const store = await import('../src/store.js');
const blocks = await import('../src/blocks.js');
const ln = await import('../src/loranet.js');
const build = await import('../src/build.js');
await store.saveSettings({ indexUrls: [], deviceMqtt: { host: '10.0.0.5' } });

const TR = 'esp32:esp32:heltec_wireless_tracker';
const dev = (name: string, sketchyard: unknown) =>
  ({ name, project: 'p', board: { core: 'esp32:esp32@3.0.0', fqbn: TR, options: {} }, sketchyard }) as import('../src/store.js').DeviceDef;
const wifi = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid'), password: new store.Secret('wifi_password') };
const V2 = '0.20.0';
const V1 = '0.19.0';
const gw = (name: string, g: Record<string, unknown> = {}, ver = V2) => dev(name, { version: ver, network: wifi, ha: true, lora_gateway: { devices: [], ...g } });
const netGw = (g: Record<string, unknown> = {}, ver = V2) => gw('Dach', { net_key: new store.Secret('lora_net_dach'), ...g }, ver);
const node = (name: string, lora: Record<string, unknown> = { network: 'Dach' }, ver = V2) => dev(name, { version: ver, ha: true, lora });
const NET = ln.loraNetId(MASTER);
const clean = async (...names: string[]) => {
  for (const n of names) await store.deleteDevice(n).catch(() => undefined);
};

// Namen mit gleicher Kurz-ID (fnv16), aber verschiedener FNV-1a-32 – vorab gesucht, hier nachgeprüft
test('Testnamen: gleiche Kurz-ID, verschiedene Funk-ID v1', () => {
  assert.equal(ln.loraFnv16('funk_28'), ln.loraFnv16('funk_295'));
  assert.notEqual(ln.loraDevId('funk_28'), ln.loraDevId('funk_295'));
  assert.equal(ln.loraFnv16('funk_144912'), ln.loraFnv16('dach'));
  assert.notEqual(ln.loraDevId('funk_144912'), ln.loraDevId('dach'));
});

test('network: ab 0.20.0 Netz-ID aus dem Hauptschlüssel, Schlüssel v2, Hauptschlüssel nie im Build', async () => {
  await store.createDevice(netGw());
  const v = await blocks.blockDefines(node('Boje'));
  assert.equal(v.SY_LORA_NET_ID, NET);
  assert.equal(v.SY_LORA_KEY, ln.loraKdf2(MASTER, ln.loraDevId2(NET, 'boje')));
  assert.notEqual(v.SY_LORA_KEY, ln.loraKdf(MASTER, ln.loraDevId('boje')));
  assert.ok(!JSON.stringify(v).includes(MASTER));
  // v1-Gerät (0.19) am v2-Gateway: Schlüssel v1, keine Netz-ID
  const v1 = await blocks.blockDefines(node('Boje', { network: 'Dach' }, V1));
  assert.equal(v1.SY_LORA_NET_ID, undefined);
  assert.equal(v1.SY_LORA_KEY, ln.loraKdf(MASTER, ln.loraDevId('boje')));
  // Gateway mit Hauptschlüssel: keine gespeicherte Netz-ID nötig, kein SY_LORA_GW_NET_ID (rechnet selbst)
  const g = await blocks.blockDefines((await store.loadDevice('Dach'))!);
  assert.equal(g.SY_LORA_GW_NET_ID, undefined);
  assert.equal((await store.loadDevice('Dach'))!.sketchyard!.lora_gateway!.net_id, undefined);
  // Schwärzung/Export kennt beide Schlüssel
  await store.createDevice(node('Boje'));
  const d = await blocks.derivedLoraKeys();
  assert.ok(d.some(([n, k]) => n === 'lora_net_dach → Boje (v2)' && k === v.SY_LORA_KEY));
  assert.ok(d.some(([n, k]) => n === 'lora_net_dach → Boje' && k === v1.SY_LORA_KEY));
  assert.equal(store.redactSecrets(`k=${v.SY_LORA_KEY}`), 'k=••••');
  // Mitglieder mit devId2
  const ms = blocks.loraNetMembers((await store.loadDevice('Dach'))!, await store.listDevices(), NET);
  assert.deepEqual(ms.map((m) => [m.name, ln.devIdHex(m.devId2!)]), [['Boje', ln.devIdHex(ln.loraDevId2(NET, 'boje'))]]);
  assert.equal(await blocks.loraGatewayNetIdKnown((await store.loadDevice('Dach'))!), NET);
  await clean('Boje', 'Dach');
});

test('Gate: Gerät mit Protokoll 2 an älterem Gateway → zuerst das Gateway aktualisieren', async () => {
  // network:
  await store.createDevice(netGw({}, V1));
  await assert.rejects(blocks.blockDefines(node('Boje')), /zuerst das Gateway aktualisieren/);
  await blocks.blockDefines(node('Boje', { network: 'Dach' }, V1)); // v1 bleibt erlaubt
  // älteres Gateway mit einem v2-Gerät im Netz → Gateway-Build sperrt
  await store.createDevice(node('Boje'));
  await assert.rejects(blocks.blockDefines((await store.loadDevice('Dach'))!), /„Boje“ hat die Geräte-Bibliothek 0\.20\.0.*zuerst das Gateway aktualisieren/);
  await clean('Boje', 'Dach');
  // Liste
  await store.createDevice(gw('Tor', { net_id: 4660, devices: [{ name: 'Sensor', key: new store.Secret('lora_a') }] }, V1));
  await assert.rejects(blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a') })), /zuerst das Gateway aktualisieren/);
  assert.equal((await blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a') }, V1))).SY_LORA_NET_ID, undefined);
  await clean('Tor');
});

test('Kurz-ID (fnv16) doppelt im Netz sperrt – network:, Liste, gemischt und Gateway-Name', async () => {
  const fnv = ln.loraFnv16('funk_28').toString(16).padStart(4, '0');
  const kurz = new RegExp(`gleiche Kurz-ID ${fnv} wie`);
  // zwei network:-Geräte
  await store.createDevice(netGw());
  await store.createDevice(node('funk_28'));
  await assert.rejects(blocks.blockDefines(node('funk_295')), kurz);
  // Gateway-Build sieht es auch (zweites Gerät von Hand angelegt)
  await store.createDevice(node('funk_295', { network: 'Dach' }, V1));
  await assert.rejects(blocks.blockDefines((await store.loadDevice('Dach'))!), kurz);
  await clean('funk_295');
  // Listengerät gegen network:-Gerät
  await assert.rejects(blocks.blockDefines(netGw({ devices: [{ name: 'funk_295', key: new store.Secret('lora_a') }] })), kurz);
  // Gerät gegen den Namen des Gateways
  await assert.rejects(blocks.blockDefines(node('funk_144912')), /„funk_144912“ hat die gleiche Kurz-ID [0-9a-f]{4} wie „Dach“/);
  await clean('funk_28', 'Dach');
  // nur Liste, Gateway ohne Hauptschlüssel – Gateway-Build und Geräte-Build
  await store.createDevice(gw('Tor', { net_id: 4660, devices: [{ name: 'funk_28', key: new store.Secret('lora_a') }, { name: 'funk_295', key: new store.Secret('lora_b') }] }));
  await assert.rejects(blocks.blockDefines((await store.loadDevice('Tor'))!), kurz);
  await assert.rejects(blocks.blockDefines(node('funk_28', { key: new store.Secret('lora_a') })), kurz);
  await clean('Tor');
  // reines v1-Netz (Gateway und Geräte vor 0.20): Kurz-ID spielt keine Rolle
  await store.createDevice(netGw({}, V1));
  await store.createDevice(node('funk_28', { network: 'Dach' }, V1));
  await blocks.blockDefines(node('funk_295', { network: 'Dach' }, V1));
  // … sobald ein Gerät v2 wird, sperrt es
  await assert.rejects(blocks.blockDefines(node('funk_295')), kurz);
  await clean('funk_28', 'Dach');
});

test('Gateway ohne Hauptschlüssel: net_id einmal würfeln, speichern, gleich bleiben; Listengerät bekommt sie', async () => {
  await store.createDevice(gw('Tor', { devices: [{ name: 'Sensor', key: new store.Secret('lora_a') }] }));
  assert.equal((await store.loadDevice('Tor'))!.sketchyard!.lora_gateway!.net_id, undefined);
  assert.equal(await blocks.loraGatewayNetIdKnown((await store.loadDevice('Tor'))!), undefined); // Anzeige legt nichts an
  // Geräte-Build zuerst: legt die Netz-ID am Gateway an
  const s = await blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a') }));
  const id = (await store.loadDevice('Tor'))!.sketchyard!.lora_gateway!.net_id!;
  assert.ok(Number.isInteger(id) && id >= 1 && id <= 0xffff);
  assert.equal(s.SY_LORA_NET_ID, id);
  assert.equal(s.SY_LORA_KDF, undefined); // eigener Schlüssel, nichts abgeleitet
  // Gateway-Build: dieselbe
  const g = await blocks.blockDefines((await store.loadDevice('Tor'))!);
  assert.equal(g.SY_LORA_GW_NET_ID, id);
  assert.equal((await blocks.blockDefines((await store.loadDevice('Tor'))!)).SY_LORA_GW_NET_ID, id);
  // gleichzeitige Builds legen nicht zwei verschiedene an
  await clean('Tor');
  await store.createDevice(gw('Tor', { devices: [{ name: 'Sensor', key: new store.Secret('lora_a') }] }));
  const def = (await store.loadDevice('Tor'))!;
  const r = await Promise.all([blocks.blockDefines(def), blocks.blockDefines(def), blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a') }))]);
  const stored = (await store.loadDevice('Tor'))!.sketchyard!.lora_gateway!.net_id;
  assert.deepEqual([r[0].SY_LORA_GW_NET_ID, r[1].SY_LORA_GW_NET_ID, r[2].SY_LORA_NET_ID], [stored, stored, stored]);
  // nicht gespeichertes Gateway ohne net_id → Hinweis, nichts geschrieben
  await assert.rejects(blocks.loraGatewayDefines(gw('Neu', { devices: [] })), /noch keine Netz-ID – seine Bausteine einmal speichern/);
  // gespeicherte net_id wird genommen
  assert.equal((await blocks.loraGatewayDefines(gw('Neu', { net_id: 77, devices: [] }))).SY_LORA_GW_NET_ID, 77);
  // Gateway vor 0.20: kein SY_LORA_GW_NET_ID, nichts angelegt
  await clean('Tor');
  await store.createDevice(gw('Tor', { devices: [{ name: 'Fremd', key: new store.Secret('lora_a') }] }, V1));
  assert.equal((await blocks.blockDefines((await store.loadDevice('Tor'))!)).SY_LORA_GW_NET_ID, undefined);
  assert.equal((await store.loadDevice('Tor'))!.sketchyard!.lora_gateway!.net_id, undefined);
  await clean('Tor');
});

test('Listengerät: Netz-ID vom Gateway mit Hauptschlüssel; in keiner Liste 0 + Warnung; zwei Netze sperren', async () => {
  await store.createDevice(netGw({ devices: [{ name: 'Sensor', key: new store.Secret('lora_a') }] }));
  assert.equal((await blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a') }))).SY_LORA_NET_ID, NET);
  // zusätzlich in der Liste eines Gateways mit anderer Netz-ID
  await store.createDevice(gw('Tor', { net_id: (NET % 0xffff) + 1, devices: [{ name: 'Sensor', key: new store.Secret('lora_a') }] }));
  await assert.rejects(blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a') })), /„Dach“, „Tor“|„Tor“, „Dach“/);
  await clean('Tor', 'Dach');
  // in keiner Liste
  const v = await blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a') }));
  assert.equal(v.SY_LORA_NET_ID, 0);
  assert.match(build.loraBuildNotes(v).join('\n'), /in keiner Gateway-Liste dieser App.*Netz-ID 0/);
  assert.doesNotMatch(build.loraBuildNotes({ ...v, SY_LORA_NET_ID: 5 }).join('\n'), /Netz-ID 0/);
});

test('Kurz-ID über alle Gateways mit gleicher Netz-ID: gleicher Master/net_id sperrt, anderer erlaubt', async () => {
  const fnv = ln.loraFnv16('funk_28').toString(16).padStart(4, '0');
  const quer = new RegExp(`„funk_2(8|95)“ hat die gleiche Kurz-ID ${fnv} wie „funk_2(8|95)“ \\(Gateway „Dach2?“\\), und die Gateways „Dach2?“ und „Dach2?“ haben dieselbe Netz-ID`);
  // zwei Gateways mit demselben Master (gleiche Mehrfachabdeckung ist erlaubt), je ein network:-Gerät
  await store.createDevice(netGw());
  await store.createDevice(node('funk_28'));
  await store.createDevice(gw('Dach2', { net_key: new store.Secret('lora_net_dach') }));
  await assert.rejects(blocks.blockDefines(node('funk_295', { network: 'Dach2' })), quer);
  await store.createDevice(node('funk_295', { network: 'Dach2' }, V1));
  await assert.rejects(blocks.blockDefines((await store.loadDevice('Dach2'))!), /dieselbe Netz-ID – anderen Namen wählen/);
  // Listengerät am zweiten Gateway ebenso
  await clean('funk_295');
  await assert.rejects(blocks.blockDefines(gw('Dach2', { net_key: new store.Secret('lora_net_dach'), devices: [{ name: 'funk_295', key: new store.Secret('lora_a') }] })), quer);
  // ohne kollidierendes Gerät baut das zweite Gateway
  await blocks.blockDefines((await store.loadDevice('Dach2'))!);
  // anderer Master → andere Netz-ID → erlaubt
  await clean('Dach2');
  await store.createDevice(gw('Dach2', { net_key: new store.Secret('lora_c') }));
  assert.notEqual(ln.loraNetId('0123456789abcdef0123456789abcdef'), NET);
  assert.equal((await blocks.blockDefines(node('funk_295', { network: 'Dach2' }))).SY_LORA_NET_ID, ln.loraNetId('0123456789abcdef0123456789abcdef'));
  await clean('funk_28', 'Dach', 'Dach2');
  // gleiche net_id ohne Master: Listen über beide Gateways
  await store.createDevice(gw('Tor', { net_id: 4660, devices: [{ name: 'funk_28', key: new store.Secret('lora_a') }] }));
  await store.createDevice(gw('Tor2', { net_id: 4660, devices: [{ name: 'funk_295', key: new store.Secret('lora_b') }] }));
  await assert.rejects(blocks.blockDefines((await store.loadDevice('Tor2'))!), /dieselbe Netz-ID/);
  await assert.rejects(blocks.blockDefines(node('funk_28', { key: new store.Secret('lora_a') })), /dieselbe Netz-ID/);
  // andere net_id → erlaubt
  await clean('Tor2');
  await store.createDevice(gw('Tor2', { net_id: 4661, devices: [{ name: 'funk_295', key: new store.Secret('lora_b') }] }));
  assert.equal((await blocks.blockDefines((await store.loadDevice('Tor2'))!)).SY_LORA_GW_NET_ID, 4661);
  await clean('Tor', 'Tor2');
});

test('net_id würfeln: keine, die ein anderes Gateway schon hat (net_id oder aus dem Master)', async () => {
  await store.createDevice(netGw());
  await store.createDevice(gw('Tor', { net_id: 4660 }));
  const seq = [4660, NET, 4660, 99];
  const m = mock.method(crypto, 'randomInt', () => seq.shift()!);
  try {
    assert.equal(await blocks.loraFreshNetId('Neu'), 99);
    // eigene bisherige zählt nicht als belegt
    seq.push(4660);
    assert.equal(await blocks.loraFreshNetId('Tor'), 4660);
  } finally {
    m.mock.restore();
  }
  await clean('Tor', 'Dach');
});

test('cmd_reserve_pct: 0 … 50, nur ab 0.20, leer = Standard der Bibliothek', async () => {
  await store.createDevice(netGw());
  assert.equal((await blocks.blockDefines(node('Boje'))).SY_LORA_CMD_RESERVE_PCT, undefined);
  for (const p of [0, 35, 50]) assert.equal((await blocks.blockDefines(node('Boje', { network: 'Dach', cmd_reserve_pct: p }))).SY_LORA_CMD_RESERVE_PCT, p);
  for (const p of [-1, 51, 2.5, 'x']) await assert.rejects(blocks.blockDefines(node('Boje', { network: 'Dach', cmd_reserve_pct: p })), /cmd_reserve_pct: ganze Zahl von 0 bis 50/, String(p));
  await assert.rejects(blocks.blockDefines(node('Boje', { network: 'Dach', cmd_reserve_pct: 20 }, V1)), /cmd_reserve_pct braucht die Geräte-Bibliothek 0\.20\.0/);
  // Listengerät
  await store.createDevice(gw('Tor', { net_id: 4660, devices: [{ name: 'Sensor', key: new store.Secret('lora_a') }] }));
  assert.equal((await blocks.blockDefines(node('Sensor', { key: new store.Secret('lora_a'), cmd_reserve_pct: 10 }))).SY_LORA_CMD_RESERVE_PCT, 10);
  await clean('Tor', 'Dach');
});

test('1.3: poll_s, assume_state (lora) und cmd_valid_min (lora_gateway) – Grenzen, Mindestversion, leer = Standard', async () => {
  const V = '1.3.0';
  await store.createDevice(netGw());
  const d = async (o: Record<string, unknown>, v = V) => blocks.blockDefines(node('Boje', { network: 'Dach', ...o }, v));
  const leer = await d({});
  for (const k of ['SY_LORA_POLL_S', 'SY_HA_ASSUME_STATE']) assert.equal(leer[k], undefined, k);
  for (const p of [0, 5, 3600]) assert.equal((await d({ poll_s: p })).SY_LORA_POLL_S, p);
  for (const p of [-1, 3601, 2.5, 'x']) await assert.rejects(d({ poll_s: p }), /poll_s: ganze Zahl von 0 bis 3600/, String(p));
  assert.equal((await d({ assume_state: true })).SY_HA_ASSUME_STATE, 1);
  assert.equal((await d({ assume_state: false })).SY_HA_ASSUME_STATE, undefined);
  await assert.rejects(d({ assume_state: 'ja' }), /assume_state: true oder false/);
  await assert.rejects(d({ poll_s: 5 }, '1.2.0'), /poll_s braucht die Geräte-Bibliothek 1\.3\.0/);
  await assert.rejects(d({ assume_state: true }, '1.2.0'), /assume_state braucht die Geräte-Bibliothek 1\.3\.0/);

  const g = (o: Record<string, unknown>, v = V) => blocks.blockDefines(gw('Tor', { net_id: 4660, devices: [{ name: 'Sensor', key: new store.Secret('lora_a') }], ...o }, v));
  assert.equal((await g({})).SY_LORA_GW_CMD_TTL_S, undefined);
  for (const p of [0, 60, 10080]) assert.equal((await g({ cmd_valid_min: p })).SY_LORA_GW_CMD_TTL_S, p * 60);
  for (const p of [-1, 10081, 1.5, 'x']) await assert.rejects(g({ cmd_valid_min: p }), /cmd_valid_min: ganze Zahl von 0 bis 10080/, String(p));
  await assert.rejects(g({ cmd_valid_min: 5 }, '1.2.0'), /cmd_valid_min braucht die Geräte-Bibliothek 1\.3\.0/);
  await clean('Dach');
});

test('net_id in der Gerätedatei: ganze Zahl 1 … 65535', () => {
  for (const bad of [0, 65536, -1, 1.5, 'abc']) assert.throws(() => store.validateDevice(gw('Tor', { net_id: bad })), /net_id: ganze Zahl 1 bis 65535/, String(bad));
  for (const ok of [1, 4660, 65535]) store.validateDevice(gw('Tor', { net_id: ok }));
});
