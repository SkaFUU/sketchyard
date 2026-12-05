// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Gemeinsamer Aufbau für die Instanz-ID-Tests: Datenordner mit vorhandener ID, Broker mit
// gehaltenem Status dieser ID; wahlweise läuft eine „andere Instanz“ mit derselben ID.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';

export const OLD_ID = 'aaaaaaaa';

/**
 * offline = sauber beendeter Vorlauf; stale = gehaltenes „online“ ohne laufende Instanz (Absturz,
 * Container gelöscht und sofort neu angelegt); live = andere Instanz mit gleicher ID läuft (Kopie).
 */
export async function startWithSameId(mode: 'offline' | 'stale' | 'live') {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sy-instid-'));
  process.env.SKETCHYARD_DATA = data;
  const Aedes = (await import('aedes')).default as unknown as { createBroker: () => Promise<import('aedes').default> };
  const mqtt = (await import('mqtt')).default;
  const broker = await Aedes.createBroker();
  const server = net.createServer(broker.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as net.AddressInfo).port;
  const other = mqtt.connect(`mqtt://127.0.0.1:${port}`);
  await once(other, 'connect');
  const seen = new Map<string, string>();
  other.on('message', (t, b, packet) => {
    // nur frisch gesendete Meldungen zählen, nicht die gehaltenen von vorher
    if (!packet.retain) seen.set(t, b.toString());
    // „andere Instanz“ antwortet auf Pings an ihre ID
    if (mode === 'live' && t === `sketchyard/app/${OLD_ID}/ping`) other.publish(`sketchyard/app/${OLD_ID}/pong`, 'original');
  });
  // erst halten, dann abonnieren – sonst käme die eigene Meldung als „frisch“ zurück
  await other.publishAsync(`sketchyard/app/${OLD_ID}/status`, mode === 'offline' ? 'offline' : 'online', { retain: true, qos: 1 });
  await other.subscribeAsync(['sketchyard/app/+/status', `sketchyard/app/${OLD_ID}/ping`]);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ indexUrls: [], mqtt: { url: `mqtt://127.0.0.1:${port}` }, instanceId: OLD_ID, instanceDir: 'C:/alt/pfad' }));
  const app = await import('../src/mqtt.js');
  await app.startMqtt();
  const t0 = Date.now();
  // fertig, sobald die App unter ihrer (ggf. neuen) ID „online“ gemeldet hat
  while (Date.now() - t0 < 15000) {
    const id = app.mqttInfo().instance;
    if (app.mqttState.connected && seen.get(`sketchyard/app/${id}/status`) === 'online' && (mode !== 'live' || id !== OLD_ID)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const settings = JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')) as { instanceId: string; instanceDir?: string };
  // Status der alten ID, wie er jetzt am Broker gehalten wird
  const check = mqtt.connect(`mqtt://127.0.0.1:${port}`);
  await once(check, 'connect');
  const held = new Promise<string>((r) => check.on('message', (_t, b) => r(b.toString())));
  await check.subscribeAsync(`sketchyard/app/${OLD_ID}/status`);
  const oldStatus = await Promise.race([held, new Promise<string>((r) => setTimeout(() => r(''), 1000))]);
  check.end(true);
  const result = { id: app.mqttInfo().instance, settings, oldStatus, statusSeen: seen.get(`sketchyard/app/${app.mqttInfo().instance}/status`) };
  app.stopMqtt();
  other.end(true);
  server.close();
  void broker.close();
  return result;
}
