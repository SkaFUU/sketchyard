// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';

// Eigener Datenordner, bevor die App-Module geladen werden
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-mqtt-'));
process.env.SKETCHYARD_DATA = data;

const Aedes = (await import('aedes')).default as unknown as { createBroker: () => Promise<import('aedes').default> };
const mqtt = (await import('mqtt')).default;

const broker = await Aedes.createBroker();
const server = net.createServer(broker.handle);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = (server.address() as net.AddressInfo).port;

// Testgerät mit gebauter und geflashter Firmware
fs.mkdirSync(path.join(data, 'devices'), { recursive: true });
fs.writeFileSync(
  path.join(data, 'devices', 'heizung-keller.yaml'),
  'name: heizung-keller\nproject: p\nboard:\n  core: esp8266:esp8266@3.1.2\n  fqbn: esp8266:esp8266:nodemcuv2\n  options: {}\nota:\n  method: espota\n  host: ""\n',
);
// geschütztes Gerät: in HA sichtbar, aber ohne „Installieren“
fs.writeFileSync(
  path.join(data, 'devices', 'dach.yaml'),
  'name: dach\nproject: p\nprotected: true\nboard:\n  core: esp8266:esp8266@3.1.2\n  fqbn: esp8266:esp8266:nodemcuv2\n  options: {}\nota:\n  host: 127.0.0.1\n',
);
for (const [id, v] of [
  ['20261201-120000', '1.0.0'],
  ['20261201-130000', '1.0.1'],
]) {
  const d = path.join(data, 'firmware', 'heizung-keller', id);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ id, device: 'heizung-keller', project: 'p', version: v, core: 'esp8266:esp8266@3.1.2', fqbn: 'esp8266:esp8266:nodemcuv2', builtAt: '2026-12-01T12:00:00Z', files: ['firmware.bin'], sha256: '', md5: '' }));
}
fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ 'heizung-keller': { lastFlash: { id: '20261201-120000', version: '1.0.0', at: 1, ok: true } } }));
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ indexUrls: [], mqtt: { url: `mqtt://127.0.0.1:${port}` } }));

const { startMqtt, stopMqtt, mqttState, discoveryMessages } = await import('../src/mqtt.js');
const { jobs } = await import('../src/jobs.js');

const seen = new Map<string, string>();
const watcher = mqtt.connect(`mqtt://127.0.0.1:${port}`);
const gone = new Set<string>(); // leer überschriebene Topics unter ha2/
watcher.on('message', (t, b) => (t.startsWith('ha2/') ? !b.length && gone.add(t) : seen.set(t, b.toString())));
await once(watcher, 'connect');
await watcher.subscribeAsync(['homeassistant/#', 'ha2/#', 'sketchyard/#']);

after(() => {
  stopMqtt();
  watcher.end(true);
  server.close();
  void broker.close();
  fs.rmSync(data, { recursive: true, force: true });
});

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('Zeitüberschreitung');
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('Discovery: Online, Update, Bauen je Gerät', async () => {
  await startMqtt();
  await waitFor(() => mqttState.connected && seen.has('sketchyard/heizung_keller/update'));
  // Verfügbarkeit je Instanz (mehrere Instanzen am selben Broker stören sich nicht)
  const st = [...seen.keys()].find((k) => /^sketchyard\/app\/[0-9a-f]+\/status$/.test(k));
  assert.ok(st);
  assert.equal(seen.get(st!), 'online');
  const upd = JSON.parse(seen.get('homeassistant/update/sketchyard_heizung_keller/firmware/config')!);
  assert.equal(upd.command_topic, 'sketchyard/heizung_keller/update/install');
  assert.equal(upd.device.name, 'heizung-keller');
  assert.ok(seen.has('homeassistant/binary_sensor/sketchyard_heizung_keller/online/config'));
  assert.ok(seen.has('homeassistant/button/sketchyard_heizung_keller/build/config'));
});

test('Update-Zustand: installiert = zuletzt geflasht, neueste = letzter Build', async () => {
  const st = JSON.parse(seen.get('sketchyard/heizung_keller/update')!);
  assert.equal(st.installed_version, '1.0.0 (20261201-120000)');
  assert.equal(st.latest_version, '1.0.1 (20261201-130000)');
  assert.equal(seen.get('sketchyard/heizung_keller/online'), 'OFF');
});

test('Geräteinfo aus einer Quelle: eigener Hersteller des Geräts bleibt, auch nach App-Neustart', async () => {
  const { publishAll } = await import('../src/mqtt.js');
  fs.writeFileSync(
    path.join(data, 'devices', 'ofen.yaml'),
    'name: ofen\nproject: p\nboard:\n  core: esp32:esp32@3.3.4\n  fqbn: esp32:esp32:esp32\n  options: {}\nsketchyard:\n  version: 0.8.1\n  ha: true\nota:\n  host: ""\n',
  );
  // das Gerät (Baustein ha, setManufacturer/setModel) meldet seine Geräteinfo selbst
  const own = { identifiers: ['sketchyard_ofen'], name: 'Pizzaofen', manufacturer: 'Acme', model: 'Ofen 3000', sw_version: '2.1.0', hw_version: 'Rev B' };
  watcher.publish('homeassistant/sensor/sketchyard_ofen/temp/config', JSON.stringify({ name: 'Temp', unique_id: 'sketchyard_ofen_temp', state_topic: 'x', device: own }), { retain: true });
  // wie HA: Felder aller Discovery-Nachrichten des Geräts nacheinander übernehmen (gesendete Felder überschreiben)
  const merged = () => {
    const reg: Record<string, unknown> = {};
    for (const [t, v] of seen) if (/^homeassistant\/\w+\/sketchyard_ofen\/\w+\/config$/.test(t) && v) Object.assign(reg, JSON.parse(v).device);
    return reg;
  };
  const check = () => {
    const app = [...seen].filter(([t, v]) => /^homeassistant\/\w+\/sketchyard_ofen\/(online|firmware|build)\/config$/.test(t) && v);
    assert.equal(app.length, 3);
    for (const [, v] of app) assert.deepEqual(JSON.parse(v).device, { identifiers: ['sketchyard_ofen'] }, 'App nennt nur die Kennung');
    const reg = merged();
    for (const k of ['name', 'manufacturer', 'model', 'sw_version', 'hw_version'] as const) assert.equal(reg[k], own[k], k);
  };
  // Bibliothek ≥ 0.8.1 (aus der Status-Meldung) → die App überlässt die Geräteinfo dem Gerät
  const { getState } = await import('../src/store.js');
  const libOf = async (n: string) => (await getState())[n]?.lib;
  const appDev = (n: string) => JSON.parse(seen.get(`homeassistant/button/sketchyard_${n}/build/config`) ?? '{}').device ?? {};
  watcher.publish('sketchyard/ofen/dev/state', JSON.stringify({ version: '2.1.0', lib: '0.8.1' }), { retain: true });
  for (let i = 0; i < 100 && (await libOf('ofen')) !== '0.8.1'; i++) await new Promise((r) => setTimeout(r, 50));
  await publishAll();
  await waitFor(() => seen.has('homeassistant/button/sketchyard_ofen/build/config') && appDev('ofen').manufacturer === undefined);
  check();
  // App-Neustart: dieselben Nachrichten, Hersteller des Geräts bleibt
  stopMqtt();
  for (const t of [...seen.keys()]) if (/sketchyard_ofen\/(online|firmware|build)\/config$/.test(t)) seen.delete(t);
  await startMqtt();
  await waitFor(() => seen.has('homeassistant/button/sketchyard_ofen/build/config'));
  check();
  // alte oder unbekannte Bibliothek (< 0.8.1): wie bisher nennt die App Hersteller und Modell
  fs.writeFileSync(path.join(data, 'devices', 'altofen.yaml'), 'name: altofen\nproject: p\nboard:\n  core: esp32:esp32@3.3.4\n  fqbn: esp32:esp32:esp32\n  options: {}\nsketchyard:\n  version: 0.6.0\n  ha: true\nota:\n  host: ""\n');
  await publishAll();
  await waitFor(() => seen.has('homeassistant/button/sketchyard_altofen/build/config'));
  assert.equal(appDev('altofen').manufacturer, 'Sketchyard', 'unbekannte Bibliothek');
  watcher.publish('sketchyard/altofen/dev/state', JSON.stringify({ version: '1.0.0', lib: '0.6.0' }), { retain: true });
  for (let i = 0; i < 100 && (await libOf('altofen')) !== '0.6.0'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await libOf('altofen'), '0.6.0');
  await publishAll();
  assert.deepEqual([appDev('altofen').manufacturer, appDev('altofen').model, appDev('altofen').hw_version], ['Sketchyard', 'esp32', 'Sketchyard library 0.6.0'], 'Bibliothek 0.6.0');
  const { libAtLeast } = await import('../src/mqtt.js');
  assert.deepEqual(['0.8.1', '0.8.10', '0.9.0', '1.0.0', '0.8.0', '0.7.9', '', undefined].map((v) => libAtLeast(v, '0.8.1')), [true, true, true, true, false, false, false, false]);
  // ohne Baustein ha bleibt die App die Quelle: Hersteller Sketchyard, Modell = Board, hw_version = Bibliothek
  const m = discoveryMessages('ofen', { board: 'esp32', libVersion: '0.8.1' }, 'ha', 'av');
  assert.deepEqual((m[0].payload as { device: object }).device, { identifiers: ['sketchyard_ofen'], name: 'ofen', manufacturer: 'Sketchyard', model: 'esp32', sw_version: undefined, hw_version: 'Sketchyard library 0.8.1' });
});

test('„Installieren“ aus HA startet die Flash-Aufgabe', async () => {
  // B1: auch mit gemeldeter IP gibt es aus HA keinen Ersatz für ota.host
  const { statusIp } = await import('../src/devstate.js');
  watcher.publish('sketchyard/heizung_keller/dev/avail', 'online');
  watcher.publish('sketchyard/heizung_keller/dev/state', JSON.stringify({ version: '1.0.0', ip: '192.0.2.77' }));
  await waitFor(() => statusIp('heizung-keller') === '192.0.2.77');
  watcher.publish('sketchyard/heizung_keller/update/install', 'install');
  await waitFor(() => jobs.jobs.some((j) => j.kind === 'flash' && j.device === 'heizung-keller'));
  const j = jobs.jobs.find((x) => x.kind === 'flash')!;
  await jobs.wait(j);
  // ohne OTA-Adresse scheitert der Flash – mit verständlicher Meldung, obwohl eine Status-IP existiert
  assert.equal(j.state, 'failed');
  assert.match(j.error ?? '', /Adresse fehlt/);
  await waitFor(() => /Adresse fehlt|address missing/.test(JSON.parse(seen.get('sketchyard/heizung_keller/update') ?? '{}').title ?? ''));
  assert.doesNotMatch(j.log.join('\n'), /192\.0\.2\.77/);
});

test('Geschütztes Gerät: Update-Entität ohne Installieren, Befehl wird abgelehnt', async () => {
  await waitFor(() => seen.has('homeassistant/update/sketchyard_dach/firmware/config') && seen.has('sketchyard/dach/update'));
  const upd = JSON.parse(seen.get('homeassistant/update/sketchyard_dach/firmware/config')!);
  assert.equal(upd.command_topic, undefined);
  assert.match(JSON.parse(seen.get('sketchyard/dach/update')!).title, /geschützt/);
  const before = jobs.jobs.filter((j) => j.device === 'dach').length;
  watcher.publish('sketchyard/dach/update/install', 'install');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(jobs.jobs.filter((j) => j.device === 'dach').length, before);
});

test('Nur LoRa: keine Update-Entität (kein OTA über Funk), mit WLAN bleibt sie', async () => {
  const lo = discoveryMessages('boje', { loraOnly: true }, 'ha', 'av');
  assert.equal(lo.find((m) => m.topic === 'ha/update/sketchyard_boje/firmware/config')!.payload, '');
  const wl = discoveryMessages('boje', {}, 'ha', 'av');
  assert.notEqual(wl.find((m) => m.topic === 'ha/update/sketchyard_boje/firmware/config')!.payload, '');
  const { loraOnly } = await import('../src/mqtt.js');
  const def = (sy: object) => ({ name: 'boje', board: { core: 'esp32:esp32', fqbn: 'esp32:esp32:x', options: {} }, sketchyard: sy }) as Parameters<typeof loraOnly>[0];
  assert.equal(loraOnly(def({ lora: { key: 'k' } })), true);
  assert.equal(loraOnly(def({ lora: { key: 'k' }, network: { type: 'wifi' } })), false);
  assert.equal(loraOnly(def({ network: { type: 'wifi' } })), false);
});

test('Baustein status: Diagnose-Entitäten, Neustart-Knopf nur ungeschützt; ohne Baustein entfernt', () => {
  const on = discoveryMessages('pumpe', { status: true }, 'ha', 'av');
  const restart = on.find((m) => m.topic === 'ha/button/sketchyard_pumpe/restart/config')!;
  assert.equal((restart.payload as { payload_press: string }).payload_press, 'restart');
  const reset = on.find((m) => m.topic.endsWith('/reset/config'))!.payload as { state_topic: string; availability: { topic: string }[] };
  assert.equal(reset.state_topic, 'sketchyard/pumpe/dev/state');
  assert.deepEqual(reset.availability.map((a) => a.topic), ['av', 'sketchyard/pumpe/dev/avail']);
  const prot = discoveryMessages('dach', { status: true, protected: true }, 'ha', 'av');
  assert.equal(prot.find((m) => m.topic === 'ha/button/sketchyard_dach/restart/config')!.payload, '');
  const off = discoveryMessages('pumpe', { status: false }, 'ha', 'av');
  assert.equal(off.find((m) => m.topic.endsWith('/safe_mode/config'))!.payload, '');
});

test('Gerät meldet Zustand und Logs → App kennt „läuft“-Version und Live-Log', async () => {
  const dev = await import('../src/devstate.js');
  watcher.publish('sketchyard/heizung_keller/dev/state', JSON.stringify({ version: '1.0.1', reset: 'Watchdog', at: 'pumpe', safe_mode: false }), { retain: true });
  watcher.publish('sketchyard/heizung_keller/dev/log', 'W|12|Druck niedrig');
  await waitFor(() => dev.runningVersion('heizung-keller') === '1.0.1' && dev.getLogs('heizung-keller').length > 0);
  const l = dev.getLogs('heizung-keller').at(-1)!;
  assert.equal(l.lvl, 'W');
  assert.equal(l.up, 12);
  assert.equal(l.msg, 'Druck niedrig');
  // installiert (HA) = gemeldete Version, wenn sie von der geflashten abweicht
  await waitFor(() => JSON.parse(seen.get('sketchyard/heizung_keller/update') ?? '{}').installed_version === '1.0.1');
});

test('LoRa-Knoten: verwaiste Einträge entfernen, Diagnose des Gateways bleibt', async () => {
  const { haOrphans, removeHaOrphans } = await import('../src/mqtt.js');
  const { getState, updateState } = await import('../src/store.js');
  const yaml = (name: string, sy: string) =>
    fs.writeFileSync(path.join(data, 'devices', `${name}.yaml`), `name: ${name}\nproject: p\nboard:\n  core: esp32:esp32@3.3.4\n  fqbn: esp32:esp32:heltec_wireless_tracker\n  options: {}\nsketchyard:\n  version: 1.1.0\n${sy}`);
  yaml('funktor', '  network:\n    type: wifi\n  ha:\n    prefix: ha2\n  lora_gateway:\n    net_key: !secret lora_net\n    devices: []\n');
  yaml('boje', '  ha: true\n  lora:\n    network: funktor\n');
  const cfg = (t: string) => `ha2/${t}/config`;
  const topics = ['sensor/sketchyard_boje/temp', 'sensor/sketchyard_boje/alt', 'sensor/sketchyard_boje/lgw_rssi', 'sensor/sketchyard_funktor/up', 'sensor/sketchyard_funktor/weg'];
  for (const t of topics) watcher.publish(cfg(t), '{"name":"x"}', { retain: true });
  const ents = async (dev: string, e: string[]) => {
    const before = (await getState())[dev]?.haEnts?.at ?? 0;
    await new Promise((r) => setTimeout(r, 5));
    watcher.publish(`sketchyard/${dev}/dev/ents`, JSON.stringify({ n: e.length, e }));
    for (let i = 0; i < 100 && ((await getState())[dev]?.haEnts?.at ?? 0) <= before; i++) await new Promise((r) => setTimeout(r, 30));
    assert.ok(((await getState())[dev]?.haEnts?.at ?? 0) > before, `Liste von ${dev} angekommen`);
  };
  // Gateway meldet auch einen Eintrag unter der Kennung des Knotens; dessen eigene Liste fehlt noch
  await ents('funktor', ['sensor/sketchyard_funktor/up', 'sensor/sketchyard_boje/temp']);
  assert.equal((await haOrphans('boje')).known, false);
  assert.deepEqual((await haOrphans('funktor')).orphans, [cfg('sensor/sketchyard_funktor/weg')], 'Einträge des Knotens bleiben unberührt');
  // Liste des Knotens: der alte Eintrag ist verwaist (Präfix des Gateways), lgw_* nicht
  await ents('boje', ['sensor/sketchyard_boje/temp']);
  assert.deepEqual((await haOrphans('boje')).orphans, [cfg('sensor/sketchyard_boje/alt')]);
  // nach einem Flash zählt die alte Liste nicht mehr
  await new Promise((r) => setTimeout(r, 5));
  await updateState('boje', (s) => (s.haCleanPending = Date.now()));
  assert.equal((await haOrphans('boje')).known, false);
  await updateState('boje', (s) => delete s.haCleanPending);
  assert.deepEqual(await removeHaOrphans('boje'), [cfg('sensor/sketchyard_boje/alt')]);
  await waitFor(() => gone.has(cfg('sensor/sketchyard_boje/alt')));
  assert.deepEqual((await haOrphans('boje')).orphans, []);
  assert.ok(!gone.has(cfg('sensor/sketchyard_boje/lgw_rssi')) && !gone.has(cfg('sensor/sketchyard_boje/temp')));
  for (const t of topics) watcher.publish(cfg(t), '', { retain: true });
});

test('Andere Instanz in HA am selben Broker → diese Instanz wird passiv', async () => {
  watcher.publish('sketchyard/instance', JSON.stringify({ id: 'ha000001', ha: true }), { retain: true });
  await waitFor(() => !!mqttState.passive);
  assert.match(mqttState.passiveReason ?? '', /Home Assistant/);
  // Grund in der Sprache der Anfrage, nicht in der Hintergrundsprache (Abnahme-Hinweis A17)
  const { mqttInfo } = await import('../src/mqtt.js');
  const { withLang } = await import('../src/i18n.js');
  assert.match(withLang('de', () => mqttInfo().passiveReason) ?? '', /^Eine Sketchyard-Instanz/);
  assert.match(withLang('en', () => mqttInfo().passiveReason) ?? '', /^A Sketchyard instance/);
  // Befehle aus HA bedient jetzt nur noch die HA-Instanz
  const before = jobs.jobs.length;
  watcher.publish('sketchyard/heizung_keller/build', 'PRESS');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(jobs.jobs.length, before);
});

test('Entsperren (A31 N1): Nonce bleibt nach dem Senden, zu früh/60 s → erneut versuchen', async () => {
  const { loraUnblock, loraBlockState, UNBLOCK_WAIT_MS } = await import('../src/mqtt.js');
  const MASTER = '00112233445566778899aabbccddeeff';
  const n1 = 'a'.repeat(32);
  const n2 = 'b'.repeat(32);
  watcher.publish('sketchyard/tor/lora/unblock/nonce', n1, { retain: true });
  await waitFor(() => loraBlockState('tor').nonce);
  const sent: string[] = [];
  const spy = (t: string, b: Buffer) => t === 'sketchyard/tor/lora/unblock/set' && sent.push(b.toString());
  watcher.on('message', spy);
  await loraUnblock('tor', 'eb9b881b', MASTER);
  await waitFor(() => sent.length === 1);
  assert.equal(sent[0].slice(8, 40), n1);
  // Nonce bleibt nach dem Senden, Zustand „gesendet, warte auf Antwort“
  let st = loraBlockState('tor');
  assert.equal(st.nonce, true);
  assert.deepEqual(st.unblock, { devId: 'eb9b881b', state: 'sent' });
  // nach 60 s ohne Antwort → später erneut versuchen
  assert.equal(loraBlockState('tor', Date.now() + UNBLOCK_WAIT_MS).unblock?.state, 'timeout');
  // Gateway ignoriert den Versuch (EV_UNBLOCK_EARLY): Nonce bleibt, Zustand „zu früh“
  watcher.publish('sketchyard/tor/dev/log', 'W|90|LoRa gateway: unblock attempt ignored (at most one per minute)');
  await waitFor(() => loraBlockState('tor').unblock?.state === 'early');
  // derselbe Nonce noch einmal (retained, z. B. nach Neuverbindung) beendet den Versuch nicht
  watcher.publish('sketchyard/tor/lora/unblock/nonce', n1, { retain: true });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(loraBlockState('tor').unblock?.state, 'early');
  // zweiter Versuch geht mit der alten Nonce (das Gateway hat sie behalten)
  await loraUnblock('tor', 'eb9b881b', MASTER);
  await waitFor(() => sent.length === 2);
  assert.equal(sent[1].slice(8, 40), n1);
  assert.equal(loraBlockState('tor').unblock?.state, 'sent');
  // neue Nonce = Versuch beantwortet, der nächste nimmt die neue
  watcher.publish('sketchyard/tor/lora/unblock/nonce', n2, { retain: true });
  await waitFor(() => loraBlockState('tor').unblock === undefined);
  st = loraBlockState('tor');
  assert.equal(st.nonce, true);
  await loraUnblock('tor', 'eb9b881b', MASTER);
  await waitFor(() => sent.length === 3);
  assert.equal(sent[2].slice(8, 40), n2);
  watcher.off('message', spy);
  watcher.publish('sketchyard/tor/lora/unblock/nonce', '', { retain: true });
});

test('Chip-Temperatur nach Chip, nicht nach Board-Namen (M18)', async () => {
  const { chipHasTemp } = await import('../src/mqtt.js');
  for (const c of ['esp32c3', 'esp32s2', 'esp32s3', 'esp32c6', 'esp32h2', 'rp2040', 'rp2350', 'rp2350-riscv']) assert.equal(chipHasTemp(c), true, c);
  // klassischer ESP32 (auch d1_mini32, m5stack_core, ttgo-t1, wesp32 …: build.mcu=esp32) und ESP8266 nie
  for (const c of ['esp32', 'esp8266', 'atmega2560', '']) assert.equal(chipHasTemp(c), false, c);
  const m = discoveryMessages('d', { status: true, chipTemp: false }, 'ha');
  assert.equal(m.find((x) => x.topic.endsWith('/chip_temp/config'))?.payload, '');
});

test('Gerätenamen mit Bindestrich ergeben gültige IDs', () => {
  const m = discoveryMessages('Garage-Tor 2', {}, 'ha');
  assert.ok(m.every((x) => /^ha\/\w+\/sketchyard_garage_tor_2\/\w+\/config$/.test(x.topic)));
});

test('Entitätsnamen der App folgen der Gerätesprache, unique_id bleibt gleich', async () => {
  const { setBackgroundLang } = await import('../src/i18n.js');
  const names = () => discoveryMessages('pumpe', { status: true, wifi: true }, 'ha', 'av').map((m) => (typeof m.payload === 'string' ? null : [m.payload.unique_id, m.payload.name]));
  try {
    setBackgroundLang('en');
    const en = names();
    setBackgroundLang('de');
    const de = names();
    assert.deepEqual(en.map((x) => x?.[0]), de.map((x) => x?.[0]), 'unique_id unabhängig von der Sprache');
    const pick = (l: typeof en, id: string) => l.find((x) => x?.[0] === id)?.[1];
    assert.equal(pick(en, 'sketchyard_pumpe_build'), 'Build');
    assert.equal(pick(de, 'sketchyard_pumpe_build'), 'Bauen');
    assert.equal(pick(en, 'sketchyard_pumpe_rssi'), 'WiFi signal');
    assert.equal(pick(de, 'sketchyard_pumpe_rssi'), 'WLAN-Signal');
  } finally {
    setBackgroundLang('de');
  }
});