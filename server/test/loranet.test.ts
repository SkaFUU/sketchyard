// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A31: LoRa-Netz mit abgeleiteten Schlüsseln – Referenzvektoren der Bibliothek, Netz-Prüfungen, Schwärzung.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-loranet-'));
process.env.SKETCHYARD_DATA = data;
after(() => fs.rmSync(data, { recursive: true, force: true }));
// Testschlüssel aus kdf_vectors.json (keine echten Schlüssel)
const MASTER = '000102030405060708090a0b0c0d0e0f';
fs.writeFileSync(
  path.join(data, 'secrets.yaml'),
  `wifi_ssid: "MeinNetz"\nwifi_password: "WlanGeheim1"\nlora_net_dach: "${MASTER}"\nlora_test: "00112233445566778899aabbccddeeff"\nlora_kurz: "0011"\n`,
);

const store = await import('../src/store.js');
const blocks = await import('../src/blocks.js');
const ln = await import('../src/loranet.js');
const mqtt = await import('../src/mqtt.js');

const vectors = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../device-lib/Sketchyard/test/kdf_vectors.json', import.meta.url)), 'utf8')) as {
  kdf: { vectors: { master_hex: string; id: string; dev_id: string; dev_id_le_hex: string; key_hex: string }[] };
  unblock: { vectors: { master_hex: string; id: string; dev_id: string; nonce_hex: string; mac_hex: string; payload: string }[] };
};

const TR = 'esp32:esp32:heltec_wireless_tracker';
const dev = (name: string, sketchyard: unknown) =>
  ({ name, project: 'p', board: { core: 'esp32:esp32@3.0.0', fqbn: TR, options: {} }, sketchyard }) as import('../src/store.js').DeviceDef;
const wifi = { type: 'wifi' as const, ssid: new store.Secret('wifi_ssid'), password: new store.Secret('wifi_password') };
const V = '0.17.0';
const gwDef = (g: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  dev('Dach', { version: V, network: wifi, ha: true, lora_gateway: { net_key: new store.Secret('lora_net_dach'), devices: [], ...g }, ...extra });
const node = (name: string, lora: Record<string, unknown> = { network: 'Dach' }, extra: Record<string, unknown> = {}) => dev(name, { version: V, ha: true, lora, ...extra });

test('A33-Referenzvektoren (lora_v2_vectors.json): fnv16, netId, devId2, Schlüssel', () => {
  const v2 = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../device-lib/Sketchyard/test/lora_v2_vectors.json', import.meta.url)), 'utf8')) as {
    vectors: { master_hex: string; id: string; fnv32: string; fnv16: string; net_id: string; dev_id2: string; dev_id2_le_hex: string; key_hex: string }[];
  };
  assert.equal(v2.vectors.length, 16);
  assert.ok(v2.vectors.some((v) => v.net_id === '0001')); // Regel 0 → 1
  for (const v of v2.vectors) {
    assert.equal(ln.devIdHex(ln.loraDevId(v.id)), v.fnv32, v.id);
    assert.equal(ln.loraFnv16(v.id).toString(16).padStart(4, '0'), v.fnv16, v.id);
    const net = ln.loraNetId(v.master_hex);
    assert.equal(net.toString(16).padStart(4, '0'), v.net_id);
    const d2 = ln.loraDevId2(net, v.id);
    assert.equal(ln.devIdHex(d2), v.dev_id2, v.id);
    const le = Buffer.alloc(4);
    le.writeUInt32LE(d2);
    assert.equal(le.toString('hex'), v.dev_id2_le_hex);
    assert.equal(ln.loraKdf2(v.master_hex, d2), v.key_hex, `${v.id} / ${v.master_hex}`);
    assert.notEqual(ln.loraKdf(v.master_hex, d2), v.key_hex); // v1-Label über dieselbe Zahl
  }
  assert.throws(() => ln.loraNetId('00'), /master/);
});

test('Referenzvektoren (kdf_vectors.json): devId, Schlüssel, Entsperr-Nachricht', () => {
  assert.ok(vectors.kdf.vectors.length >= 8 && vectors.unblock.vectors.length >= 4);
  for (const v of vectors.kdf.vectors) {
    const id = ln.loraDevId(v.id);
    assert.equal(ln.devIdHex(id), v.dev_id, v.id);
    const le = Buffer.alloc(4);
    le.writeUInt32LE(id);
    assert.equal(le.toString('hex'), v.dev_id_le_hex);
    assert.equal(ln.loraKdf(v.master_hex, id), v.key_hex, `${v.id} / ${v.master_hex}`);
  }
  for (const v of vectors.unblock.vectors) {
    const p = ln.unblockPayload(v.master_hex, ln.loraDevId(v.id), v.nonce_hex);
    assert.equal(p, v.payload);
    assert.equal(p, v.dev_id + v.nonce_hex + v.mac_hex);
    assert.equal(p.length, 104);
  }
  assert.throws(() => ln.unblockPayload(MASTER, 1, 'AB'.repeat(16)), /nonce/);
  // H1: ungültiger Hauptschlüssel wird abgelehnt, nicht still gekürzt
  for (const bad of ['', MASTER.slice(0, 31), MASTER + '0', 'zz' + MASTER.slice(2), MASTER.slice(0, 30) + ' 0'])
    assert.throws(() => ln.loraKdf(bad, 1), /master/, JSON.stringify(bad));
  assert.throws(() => ln.unblockPayload(MASTER.slice(0, 30), 1, 'ab'.repeat(16)), /master/);
  assert.equal(ln.loraKdf(MASTER.toUpperCase(), 1), ln.loraKdf(MASTER, 1));
});

test('Funk-ID nur 8 Hex-Ziffern klein – Großbuchstaben werden abgelehnt, nicht umgewandelt', async () => {
  assert.equal(ln.isDevIdHex('eb9b881b'), true);
  assert.equal(ln.isDevIdHex('EB9B881B'), false);
  assert.equal(ln.isDevIdHex('eb9b881'), false);
  await assert.rejects(mqtt.loraBlock('Dach', 'EB9B881B'), /Kleinbuchstaben/);
  await assert.rejects(mqtt.loraUnblock('Dach', 'xyz', MASTER), /Kleinbuchstaben/);
  await assert.rejects(mqtt.loraForget('Dach', 'EB9B881B'), /Kleinbuchstaben/);
  await assert.rejects(mqtt.loraForget('Dach', 'eb9b881b'), /MQTT nicht verbunden/);
  assert.deepEqual(mqtt.loraBlockState('Dach').blocked, undefined);  // noch nichts gemeldet
});

test('Gateway mit Netzschlüssel: SY_LORA_GW_NETKEY, ab Bibliothek 0.17.0', async () => {
  await store.saveSettings({ indexUrls: [], deviceMqtt: { host: '10.0.0.5' } });
  const v = await blocks.blockDefines(gwDef());
  assert.equal(v.SY_LORA_GW_NETKEY, MASTER);
  assert.equal(v.SY_LORA_GW_N, 0);
  await assert.rejects(blocks.blockDefines(gwDef({}, { version: '0.16.0' })), /0\.17\.0 oder neuer/);
  await assert.rejects(blocks.blockDefines(gwDef({ net_key: MASTER })), /als !secret/);
  await assert.rejects(blocks.blockDefines(gwDef({ net_key: new store.Secret('lora_kurz') })), /Netzschlüssel: .*32 Hex/);
  // Listen-Gerät darf nicht denselben Schlüssel wie der Netzschlüssel haben
  fs.appendFileSync(path.join(data, 'secrets.yaml'), `lora_gleich: "${MASTER}"\n`);
  await assert.rejects(blocks.blockDefines(gwDef({ devices: [{ name: 'Fremd', key: new store.Secret('lora_gleich') }] })), /derselbe Schlüssel/);
  // H4: noch nicht geschriebener Netzschlüssel (pending) besteht die Prüfung, secrets.yaml bleibt unverändert
  const neu = gwDef({ net_key: new store.Secret('lora_net_neu') });
  await assert.rejects(blocks.loraGatewayDefines(neu), /fehlt in secrets\.yaml/);
  assert.equal((await blocks.loraGatewayDefines(neu, { lora_net_neu: 'ab'.repeat(16) })).SY_LORA_GW_NETKEY, 'ab'.repeat(16));
  assert.ok(!('lora_net_neu' in (await store.loadSecrets())));
  // A31 „Sperrliste leeren“: nur ohne Netzschlüssel, dann SY_LORA_GW_CLEAR_BLOCKS
  const ohne = (g: Record<string, unknown>) => gwDef({ net_key: undefined, devices: [{ name: 'Fremd', key: new store.Secret('lora_test') }], ...g });
  assert.equal((await blocks.blockDefines(ohne({ clear_blocks: true }))).SY_LORA_GW_CLEAR_BLOCKS, 1);
  assert.equal((await blocks.blockDefines(ohne({}))).SY_LORA_GW_CLEAR_BLOCKS, undefined);
  await assert.rejects(blocks.blockDefines(gwDef({ clear_blocks: true })), /nur für Gateways ohne Netzschlüssel/);
  assert.throws(() => store.validateDevice(ohne({ clear_blocks: 'ja' })), /clear_blocks: true oder false/);
  // ohne Liste und ohne Netzschlüssel ist das Gateway leer
  assert.throws(() => store.validateDevice(dev('Dach', { network: wifi, ha: true, lora_gateway: {} })), /net_key/);
});

test('A31 „Sperrliste leeren“: erst nach Flash/Download einer Firmware damit aus, nicht schon nach dem Bau', async () => {
  const build = await import('../src/build.js');
  await store.createDevice(dev('Tor', { version: V, network: wifi, ha: true, lora_gateway: { devices: [{ name: 'Fremd', key: new store.Secret('lora_test') }], clear_blocks: true } }));
  const fw = (id: string, clearBlocks: boolean) => {
    const dir = path.join(build.firmwareDir('Tor'), id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'firmware.bin'), 'x');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, device: 'Tor', project: 'p', core: 'esp32:esp32@3.0.0', fqbn: TR, builtAt: '', files: ['firmware.bin'], sha256: '', md5: '', ...(clearBlocks ? { clearBlocks } : {}) }));
  };
  fw('20261208-100000', false);
  fw('20261208-110000', true);
  const flag = async () => (await store.loadDevice('Tor'))?.sketchyard?.lora_gateway?.clear_blocks;
  const log: string[] = [];
  // ältere Firmware ohne die Option ausgeliefert → Option bleibt an
  assert.equal(await build.clearBlocksDelivered('Tor', '20261208-100000', (s) => log.push(s)), false);
  assert.equal(await flag(), true);
  assert.equal(await build.clearBlocksDelivered('Tor', 'gibtsnicht'), false);
  // Firmware mit der Option ausgeliefert → Option aus, einmalig
  assert.equal(await build.clearBlocksDelivered('Tor', '20261208-110000', (s) => log.push(s)), true);
  assert.equal(await flag(), undefined);
  assert.match(log.join('\n'), /20261208-110000/);
  assert.equal(await build.clearBlocksDelivered('Tor', '20261208-110000'), false);
});

test('A31: Listengrenze je Chip aus loragw_radio.h (SLOTS_MAX, DYN_DEFAULT), nicht doppelt gepflegt', async () => {
  // fehlt eine der Zeilen in der Lib, schlägt dieser Test fehl
  const { slots, dyn } = await blocks.loraGwSlots();
  for (const c of ['esp32', 'esp32s2', 'esp32s3', 'esp32c3']) {
    assert.ok(Number.isInteger(slots[c]), `SLOTS_MAX ${c}`);
    assert.ok(Number.isInteger(dyn[c]) && dyn[c] < slots[c], `DYN_DEFAULT ${c}`);
  }
  const max = async (chip: string, net: boolean) => (await blocks.loraGwListMax(chip, net))!.max;
  assert.deepEqual([await max('esp32s3', true), await max('esp32c3', true), await max('esp32', true), await max('esp32s2', true)], [10, 10, 5, 3]);
  assert.deepEqual([await max('esp32s3', false), await max('esp32', false), await max('esp32s2', false)], [16, 9, 6]);
  assert.equal(await blocks.loraGwListMax('rp2040', true), null);
  assert.equal(await blocks.loraGwListMax(undefined, true), null);
});

test('Gerät mit network: abgeleiteter Schlüssel, Funkwerte vom Gateway, Hauptschlüssel nie im Gerätebuild', async () => {
  await store.createDevice(gwDef({ frequency: 868.1, spreading_factor: 9 }));
  const boje = vectors.kdf.vectors.find((v) => v.master_hex === MASTER && v.id === 'boje')!;
  const v = await blocks.blockDefines(node('Boje', { network: 'Dach', power: 10 }));
  assert.equal(v.SY_LORA, 1);
  assert.equal(v.SY_LORA_KDF, 1);
  assert.equal(v.SY_LORA_KEY, boje.key_hex);
  assert.equal(v.SY_LORA_FREQ_HZ, 868100000);
  assert.equal(v.SY_LORA_SF, 9);
  assert.equal(v.SY_LORA_DBM, 10);
  assert.ok(!JSON.stringify(v).includes(MASTER), 'Hauptschlüssel im Gerätebuild');
  assert.equal(v.SY_LORA_GW_NETKEY, undefined);
  // Anzeigename meldet das Gerät dem Gateway selbst: höchstens 32 UTF-8-Bytes, ganze Zeichen
  assert.equal(v.SY_LORA_LABEL, 'Boje');
  const lang = await blocks.blockDefines(node('Ölpumpe-Hinterhof-Garage-Süd-1234'));
  assert.equal(lang.SY_LORA_LABEL, 'Ölpumpe-Hinterhof-Garage-Süd-1');
  assert.ok(Buffer.byteLength(String(lang.SY_LORA_LABEL)) <= 32);
  // Gateway-Build ohne Liste der abgeleiteten Geräte (dynamische Slots)
  assert.ok(!Object.keys(await blocks.blockDefines((await store.loadDevice('Dach'))!)).some((k) => /^SY_LORA_GW_(NET_|NAME_|LABEL_)/.test(k)));
  // abgeleiteter Schlüssel wird in Logs/Fehlern geschwärzt
  assert.equal(store.redactSecrets(`key=${boje.key_hex} KEY=${boje.key_hex.toUpperCase()}`), 'key=•••• KEY=••••');
  // H3: auch gemischte Schreibweise
  const mixed = [...boje.key_hex].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join('');
  assert.ok(mixed !== boje.key_hex && mixed !== boje.key_hex.toUpperCase());
  assert.equal(store.redactSecrets(`k=${mixed}.`), 'k=••••.');
  // Prüfungen
  await assert.rejects(blocks.blockDefines(node('Boje', { network: 'Dach' }, { version: '0.16.0' })), /network .*0\.17\.0 oder neuer/);
  await assert.rejects(blocks.blockDefines(node('Boje', { network: 'Gibtsnicht' })), /gibt es in dieser App nicht/);
  await assert.rejects(blocks.blockDefines(node('Dach', { network: 'Dach' })), /eigenes Gateway/);
  assert.throws(() => store.validateDevice(node('Boje', { network: 'Dach', key: new store.Secret('lora_test') })), /nicht beides/);
  assert.throws(() => store.validateDevice(node('Boje', { network: '' })), /Name des Gateways/);
  // A31: haId erzwingt das Gateway – abweichende HA-Geräte-ID wird abgelehnt, die passende geht durch
  await assert.rejects(blocks.blockDefines(node('Boje', { network: 'Dach' }, { ha: { device_id: 'boje_alt' } })), /HA-Geräte-ID sketchyard_boje/);
  await blocks.blockDefines(node('Boje', { network: 'Dach' }, { ha: { device_id: 'sketchyard_boje' } }));
  await store.createDevice(node('Kein-Gw', { key: new store.Secret('lora_test') }));
  await assert.rejects(blocks.blockDefines(node('Boje', { network: 'Kein-Gw' })), /kein LoRa-Gateway/);
  await store.deleteDevice('Kein-Gw');
  await store.deleteDevice('Dach');
  await store.createDevice(gwDef({ net_key: undefined, devices: [{ name: 'Fremd', key: new store.Secret('lora_test') }] }));
  await assert.rejects(blocks.blockDefines(node('Boje')), /keinen Netzschlüssel/);
  await store.deleteDevice('Dach');
});

test('Netz-Regeln: Liste oder network, Funk-ID-Kollision, Mitglieder, Export-Nadeln', async () => {
  await store.createDevice(gwDef());
  await store.createDevice(node('Boje'));
  // Mitglieder: abgeleitet, mit devId (nie Schlüssel)
  const gw = (await store.loadDevice('Dach'))!;
  const ms = blocks.loraNetMembers(gw, await store.listDevices());
  assert.deepEqual(ms.map((m) => [m.name, m.kind, ln.devIdHex(m.devId)]), [['Boje', 'net', 'eb9b881b']]);
  // dasselbe Gerät in der Liste und mit network: → Fehler (am Gateway und am Gerät)
  await assert.rejects(blocks.blockDefines(gwDef({ devices: [{ name: 'Boje', key: new store.Secret('lora_test') }] })), /network: \(abgeleiteter Schlüssel\)|nicht beides/);
  // zwei Namen mit derselben FNV-1a-devId (f77ef080)
  assert.equal(ln.loraDevId('funk_996448'), ln.loraDevId('funk_1308826'));
  await store.createDevice(node('funk_996448'));
  await assert.rejects(blocks.blockDefines(node('funk_1308826')), /dieselbe Funk-ID f77ef080/);
  await assert.rejects(blocks.blockDefines(gwDef({ devices: [{ name: 'funk_1308826', key: new store.Secret('lora_test') }] })), /dieselbe Funk-ID f77ef080/);
  // Export: abgeleitete Schlüssel sind Nadeln für die Paket-Prüfung, Name ohne Wert
  const d = await blocks.derivedLoraKeys();
  const boje = vectors.kdf.vectors.find((v) => v.master_hex === MASTER && v.id === 'boje')!;
  assert.ok(d.some(([n, k]) => n === 'lora_net_dach → Boje' && k === boje.key_hex));
  assert.ok(d.every(([n]) => !n.includes(MASTER)));
  for (const n of ['funk_996448', 'Boje', 'Dach']) await store.deleteDevice(n);
});
