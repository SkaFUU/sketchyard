// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// A24: Docker-Weg über die Einstellungen – Adresse + Token als Secret → Anmeldung an einem nachgebauten
// HA-WebSocket → Werte kommen retained am Broker an. Der Token ist ein Zufalls-Dummy im Test-Datenordner.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { once } from 'node:events';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-havalues-set-'));
process.env.SKETCHYARD_DATA = data;
delete process.env.SUPERVISOR_TOKEN;
delete process.env.SKETCHYARD_HA_URL;
delete process.env.SKETCHYARD_HA_TOKEN;

const Aedes = (await import('aedes')).default as unknown as { createBroker: () => Promise<import('aedes').default> };
const mqtt = (await import('mqtt')).default;
const broker = await Aedes.createBroker();
const mq = net.createServer(broker.handle);
mq.listen(0, '127.0.0.1');
await once(mq, 'listening');
const mqPort = (mq.address() as net.AddressInfo).port;

// ---- nachgebautes Home Assistant (WebSocket-API, nur was die App braucht) ----
const TOKEN = crypto.randomBytes(24).toString('hex');
const states: Record<string, { s: string; a: Record<string, unknown> }> = {
  'sensor.aussen': { s: '21.5', a: { unit_of_measurement: '°C', friendly_name: 'Außen' } },
  'sun.sun': { s: 'above_horizon', a: { elevation: 12.3, friendly_name: 'Sonne' } },
};
const got: Record<string, unknown>[] = []; // alles, was die App schickt
const authTokens: string[] = [];
let client: { send: (o: unknown) => void } | null = null;
let subId: number | undefined;

function frame(text: string) {
  const p = Buffer.from(text);
  const head = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
  return Buffer.concat([head, p]);
}
const ha = http.createServer((_q, r) => r.writeHead(404).end());
ha.on('upgrade', (req, sock: net.Socket) => {
  if (req.url !== '/api/websocket') return sock.destroy();
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const send = (o: unknown) => sock.writable && sock.write(frame(JSON.stringify(o)));
  let buf = Buffer.alloc(0);
  sock.on('error', () => undefined);
  sock.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 15;
      let len = buf[1] & 127;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const masked = buf[1] & 128;
      const mask = masked ? buf.subarray(off, off + 4) : null;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const p = Buffer.from(buf.subarray(off, off + len));
      buf = buf.subarray(off + len);
      if (mask) for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
      if (op === 8) return void sock.end(Buffer.from([0x88, 0]));
      if (op !== 1) continue;
      onMsg(JSON.parse(p.toString()) as Record<string, unknown>, send);
    }
  });
  send({ type: 'auth_required', ha_version: '2026.12.0' });
});
function onMsg(m: Record<string, unknown>, send: (o: unknown) => void) {
  got.push(m);
  if (m.type === 'auth') {
    authTokens.push(String(m.access_token));
    if (m.access_token === TOKEN) {
      client = { send };
      send({ type: 'auth_ok', ha_version: '2026.12.0' });
    } else send({ type: 'auth_invalid', message: 'Invalid access token or password' });
    return;
  }
  const id = m.id as number;
  if (m.type === 'subscribe_entities') {
    subId = id;
    send({ id, type: 'result', success: true, result: null });
    const ids = m.entity_ids as string[];
    send({ id, type: 'event', event: { a: Object.fromEntries(ids.filter((e) => e in states).map((e) => [e, states[e]])) } });
  } else if (m.type === 'get_states')
    send({ id, type: 'result', success: true, result: Object.entries(states).map(([entity_id, v]) => ({ entity_id, state: v.s, attributes: v.a })) });
  else if (m.type === 'unsubscribe_events') send({ id, type: 'result', success: true, result: null });
  else send({ id, type: 'result', success: false, error: { code: 'unknown_command', message: 'nicht im Test' } });
}
ha.listen(0, '127.0.0.1');
await once(ha, 'listening');
const haPort = (ha.address() as net.AddressInfo).port;

// ---- Daten: Gerät mit zwei Werten, Einstellungen mit Adresse + Secret-Name ----
fs.mkdirSync(path.join(data, 'devices'), { recursive: true });
fs.writeFileSync(
  path.join(data, 'devices', 'wetter.yaml'),
  'name: wetter\nproject: p\nboard:\n  core: esp32:esp32@3.3.4\n  fqbn: esp32:esp32:esp32\n  options: {}\nsketchyard:\n  version: 0.14.0\n  network:\n    type: wifi\n  ha: true\n  ha_values:\n    aussen: sensor.aussen\n    hoehe:\n      entity: sun.sun\n      attribute: elevation\nota:\n  host: ""\n',
);
const settings = (haApi?: object) =>
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ indexUrls: [], mqtt: { url: `mqtt://127.0.0.1:${mqPort}` }, ...(haApi ? { haApi } : {}) }));
const secrets = (tok?: string) => fs.writeFileSync(path.join(data, 'secrets.yaml'), `wifi_ssid: "x"\n${tok !== undefined ? `ha_token: "${tok}"\n` : ''}`);
settings({ url: `http://127.0.0.1:${haPort}`, tokenSecret: 'ha_token' });
secrets(TOKEN);

// ---- zweite Instanz am selben Broker (A24 M1): eigener Hub mit Gerät „fremd“, abonniert wie die App ----
const { HaValueHub } = await import('../src/havalues.js');
const other = mqtt.connect(`mqtt://127.0.0.1:${mqPort}`);
await once(other, 'connect');
const otherCleared: string[] = []; // was Instanz B leert
const hubB = new HaValueHub({
  publish: (t, p) => {
    if (p === '') otherCleared.push(t);
    other.publish(t, p, { retain: true, qos: 0 });
    return true;
  },
});
hubB.setOwnDevices(['fremd']);
hubB.setWanted([{ topic: 'sketchyard/fremd/in/x', device: 'fremd', name: 'x', entity: 'sensor.aussen' }]);
other.on('message', (t, b, pk) => pk.retain && hubB.retainedSeen(t, b.toString()));
hubB.setStates({ 'sensor.aussen': { s: '42', a: {} } });
// Altlast eines eigenen Geräts der App (Wert gibt es nicht mehr) → die App räumt sie ab
await other.publishAsync('sketchyard/wetter/in/alt', '1', { retain: true });
await other.subscribeAsync('sketchyard/+/in/#');

const { startMqtt, stopMqtt, mqttState } = await import('../src/mqtt.js');
const { startHaValues, haValuesInfo, haEntities } = await import('../src/havalues-run.js');
const { tr } = await import('../src/i18n.js');

const seen = new Map<string, { v: string; retain: boolean; t: number }>();
const watcher = mqtt.connect(`mqtt://127.0.0.1:${mqPort}`);
watcher.on('message', (t, b, pk) => seen.set(t, { v: b.toString(), retain: pk.retain, t: Date.now() }));
await once(watcher, 'connect');

after(async () => {
  settings();
  await startHaValues();
  stopMqtt();
  watcher.end(true);
  hubB.dispose();
  other.end(true);
  mq.close();
  ha.close();
  ha.closeAllConnections();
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

test('Einstellungen: Token aus secrets.yaml → Anmeldung → Werte retained am Broker', async () => {
  await startMqtt();
  await waitFor(() => mqttState.connected);
  await startHaValues();
  await waitFor(() => haValuesInfo().connected);
  assert.deepEqual(authTokens, [TOKEN], 'Token aus dem Secret, genau einmal angemeldet');
  const info = haValuesInfo();
  assert.equal(info.source, 'settings');
  assert.equal(info.version, '2026.12.0');
  assert.ok(!JSON.stringify(info).includes(TOKEN), 'Token nie im Zustand für die App');

  await waitFor(() => haValuesInfo().values.every((v) => v.sentAt));
  await watcher.subscribeAsync('sketchyard/+/in/#');
  await waitFor(() => seen.has('sketchyard/wetter/in/aussen') && seen.has('sketchyard/wetter/in/hoehe'));
  assert.equal(seen.get('sketchyard/wetter/in/aussen')!.v, '21.5');
  assert.equal(seen.get('sketchyard/wetter/in/hoehe')!.v, '12.3');
  assert.ok(seen.get('sketchyard/wetter/in/aussen')!.retain, 'gehalten am Broker (nach dem Senden abonniert)');

  // Auswahlliste über get_states
  const ents = await haEntities();
  assert.deepEqual(
    ents.map((e) => [e.id, e.name, e.state, e.unit]),
    [
      ['sensor.aussen', 'Außen', '21.5', '°C'],
      ['sun.sun', 'Sonne', 'above_horizon', undefined],
    ],
  );

  // Änderung über das Abo: kommt an (gedrosselt, höchstens 5 s nach dem ersten Wert)
  const t0 = seen.get('sketchyard/wetter/in/aussen')!.t;
  client!.send({ id: subId, type: 'event', event: { c: { 'sensor.aussen': { '+': { s: '22.0' } } } } });
  await waitFor(() => seen.get('sketchyard/wetter/in/aussen')!.v === '22.0', 7000);
  assert.ok(seen.get('sketchyard/wetter/in/aussen')!.t - t0 >= 4900, 'Drossel 5 s');

  // zwei Instanzen am selben Broker: jede räumt nur eigene Geräte ab (A24 M1)
  const fresh = await mqtt.connectAsync(`mqtt://127.0.0.1:${mqPort}`);
  const ret: Record<string, string> = {};
  fresh.on('message', (t, b, pk) => pk.retain && (ret[t] = b.toString()));
  await fresh.subscribeAsync('sketchyard/+/in/#');
  await new Promise((r) => setTimeout(r, 300));
  await fresh.endAsync(true);
  assert.equal(ret['sketchyard/fremd/in/x'], '42', 'Wert der anderen Instanz bleibt');
  assert.equal(ret['sketchyard/wetter/in/aussen'], '22.0', 'eigener Wert bleibt (auch für die andere Instanz)');
  assert.ok(!('sketchyard/wetter/in/alt' in ret), 'Altlast des eigenen Geräts abgeräumt');
  assert.deepEqual(otherCleared, [], 'andere Instanz löscht nichts von uns');

  // nur lesende Befehle
  const types = new Set(got.map((m) => m.type));
  for (const t of types) assert.ok(['auth', 'subscribe_entities', 'get_states', 'unsubscribe_events'].includes(String(t)), `unerwarteter Befehl ${String(t)}`);
});

test('Einstellungen: Secret fehlt → nicht verbunden, Hinweis mit Secret-Namen, kein Token-Versuch', async () => {
  const n = authTokens.length;
  secrets();
  await startHaValues();
  const info = haValuesInfo();
  assert.equal(info.configured, false);
  assert.equal(info.connected, false);
  assert.equal(info.error, tr('Secret “{name}” missing in secrets.yaml', { name: 'ha_token' }));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(authTokens.length, n);
});

test('Einstellungen: falscher Token → „abgelehnt“, Token nicht in der Meldung', async () => {
  const wrong = crypto.randomBytes(24).toString('hex');
  secrets(wrong);
  await startHaValues();
  await waitFor(() => authTokens.at(-1) === wrong && !!haValuesInfo().error);
  const info = haValuesInfo();
  assert.equal(info.connected, false);
  assert.equal(info.error, tr('Home Assistant rejected the token'));
  assert.ok(!JSON.stringify(info).includes(wrong));
});
