// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 1.2 Umstieg von ESPHome: Rückmeldung über einen echten Broker – gehaltener Stand, neue Meldung, Broker-Ausfall.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-esphmqtt-'));
process.env.SKETCHYARD_DATA = data;
const Aedes = (await import('aedes')).default as unknown as { createBroker: () => Promise<import('aedes').default> };
const mqtt = (await import('mqtt')).default;
const broker = await Aedes.createBroker();
const socks = new Set<net.Socket>();
const server = net.createServer((s) => { socks.add(s); s.on('close', () => socks.delete(s)); broker.handle(s); });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `mqtt://127.0.0.1:${(server.address() as net.AddressInfo).port}`;

const names = ['schlaf', 'gehalten', 'ausfall', 'neuverbunden', 'stau'];
fs.mkdirSync(path.join(data, 'devices'), { recursive: true });
for (const n of names) fs.writeFileSync(path.join(data, 'devices', `${n}.yaml`), `name: ${n}\nproject: p\nboard:\n  core: esp32:esp32@3.0.0\n  fqbn: esp32:esp32:esp32\n  options: {}\n`);
fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ indexUrls: [], mqtt: { url } }));

const { startMqtt, stopMqtt, setStayAwake, mqttState } = await import('../src/mqtt.js');
const { devEvents, runtime } = await import('../src/devstate.js');
const { waitAfterEsphome } = await import('../src/esphomeota.js');

let dev = mqtt.connect(url);
await once(dev, 'connect');
const send = (n: string, sub: 'avail' | 'state', p: string) => dev.publishAsync(`sketchyard/${n}/dev/${sub}`, p, { retain: true, qos: 1 });
const report = JSON.stringify({ version: '2.0' });
after(() => {
  stopMqtt();
  dev.end(true);
  server.close();
  void broker.close();
  fs.rmSync(data, { recursive: true, force: true });
});
const waitFor = async (f: () => boolean) => {
  for (let i = 0; i < 200; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error('Zeitüberschreitung');
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Port ohne ESPHome */
const free = await (async () => { const s = net.createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); const p = (s.address() as net.AddressInfo).port; s.close(); return p; })();
const wait = (device: string, timeoutMs = 700) => waitAfterEsphome({ device, host: '127.0.0.1', port: free, version: '2.0', timeoutMs, settleMs: 400, graceMs: 20, intervalMs: 20 });

// Stand von früher: alle sind am Broker noch „online“
for (const n of names) { await send(n, 'avail', 'online'); await send(n, 'state', report); }
await startMqtt();
await waitFor(() => names.every((n) => runtime.get(n)?.online === true && !!runtime.get(n)?.report));

test('gehaltenes „online“ und gehaltener Bericht sind keine Rückmeldung', async () => {
  assert.equal(await wait('gehalten'), 'unknown');
  // auch nicht, wenn die App sich mitten im Warten neu verbindet und beides noch einmal bekommt
  const at = runtime.get('gehalten')!.reportAt!;
  const p = wait('gehalten', 2500);
  await sleep(30);
  await startMqtt();
  await waitFor(() => runtime.get('gehalten')!.reportAt! > at);
  assert.equal(await p, 'unknown');
});

test('zweiter Umstieg, am Broker noch „online“: neue Meldung zählt', async () => {
  for (const [sub, msg] of [['avail', 'online'], ['state', report]] as const) {
    const p = wait('schlaf');
    await sleep(50);
    await send('schlaf', sub, msg);
    assert.equal(await p, 'sketchyard', sub);
  }
});

test('Baustein sleep: „Wach bleiben“ dient als Lebenszeichen – stirbt das Gerät nach der ersten Meldung, ist es nicht fertig', async () => {
  let left = Infinity; // so oft antwortet das Gerät noch – gezählt statt nach Zeit, sonst hängt der Test von der Last des PCs ab
  let asked = 0;
  await dev.subscribeAsync('sketchyard/schlaf/dev/awake');
  dev.on('message', (_t, p) => { if (String(p) === '1') { asked++; if (left-- > 0) dev.publish('sketchyard/schlaf/dev/sync', 'awake'); } });
  const run = () => waitAfterEsphome({ device: 'schlaf', host: '127.0.0.1', port: free, version: '2.0', timeoutMs: 700, settleMs: 400, graceMs: 20, intervalMs: 20, ping: () => setStayAwake('schlaf', true) });
  const p = run();
  await send('schlaf', 'avail', 'online');
  assert.equal(await p, 'sketchyard');
  left = 2;
  const q = run();
  await send('schlaf', 'avail', 'online');
  await send('schlaf', 'state', report);
  assert.equal(await q, 'unknown');
  assert.ok(asked > 5);
  await setStayAwake('schlaf', false);
});

test('Meldung kommt an, wird aber erst nach dem Abbruch der Verbindung verarbeitet: zählt nicht', async () => {
  const before = runtime.get('stau')!.reportAt!;
  let stopped = 0;
  // Protokollzeilen stauen die Verarbeitung; kurz nach der ersten ist die Verbindung weg, der Bericht dahinter ist empfangen und wartet noch
  let n = 0;
  const onLog = (name: string) => { if (name === 'stau' && ++n === 1) setTimeout(() => { stopped = Date.now(); stopMqtt(); }, 100); };
  devEvents.on('log', onLog);
  const p = wait('stau', 1500);
  for (let i = 0; i < 300; i++) dev.publish('sketchyard/stau/dev/log', `I|${i}|Zeile`);
  await send('stau', 'state', report);
  assert.equal(await p, 'unknown');
  await waitFor(() => runtime.get('stau')!.reportAt! > before);
  devEvents.off('log', onLog);
  assert.ok(stopped && n === 300 && runtime.get('stau')!.reportAt! > before && runtime.get('stau')!.reportAt! >= stopped, 'Bericht wurde nicht nach dem Abbruch verarbeitet – Test prüft nichts');
  await startMqtt();
  await waitFor(() => mqttState.connected);
});

test('Broker fällt während des Wartens aus: nicht „fertig“; nach dem Verbinden zählt erst die nächste Meldung', async () => {
  const p = wait('ausfall');
  await send('ausfall', 'avail', 'online');
  await sleep(150);
  for (const s of socks) s.destroy();
  assert.equal(await p, 'unknown');
  assert.equal(mqttState.connected, false);

  dev.end(true);
  dev = mqtt.connect(url);
  await once(dev, 'connect');
  await startMqtt();
  await waitFor(() => mqttState.connected);
  const t0 = Date.now();
  const q = wait('neuverbunden', 3000);
  await send('neuverbunden', 'avail', 'online');
  await sleep(150);
  const at = runtime.get('neuverbunden')!.reportAt!;
  await startMqtt();
  await waitFor(() => runtime.get('neuverbunden')!.reportAt! > at);
  await sleep(500); // länger als settleMs: gehalten zählt nicht
  await send('neuverbunden', 'state', report);
  assert.equal(await q, 'sketchyard');
  assert.ok(Date.now() - t0 >= 1050, 'zu früh fertig');
});
