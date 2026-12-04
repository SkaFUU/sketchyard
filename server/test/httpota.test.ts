// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { hexToBin, httpOta } from '../src/httpota.js';

/** Nachbau des Servers der ArduinoOTA-Bibliothek (JAndrassy, WiFiOTA.cpp pollServer). */
function fakeDevice(password: string, maxSize = 1 << 20) {
  const got: Buffer[] = [];
  const srv = net.createServer((c) => {
    let buf = Buffer.alloc(0);
    let headDone = false;
    let need = -1;
    let body = 0;
    const reply = (code: number, status: string) => {
      c.end(`HTTP/1.1 ${code} ${status}\r\nConnection: close\r\nContent-type: text/plain\r\nContent-length: ${status.length}\r\n\r\n${status}`);
    };
    c.on('data', (d) => {
      if (!headDone) {
        buf = Buffer.concat([buf, d]);
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) return;
        headDone = true;
        const lines = buf.subarray(0, i).toString('latin1').split('\r\n');
        const len = lines.find((l) => l.startsWith('Content-Length: '));
        const auth = lines.find((l) => l.startsWith('Authorization: '))?.slice(15);
        if (lines[0] !== 'POST /sketch HTTP/1.1') return reply(404, 'Not Found');
        if (auth !== 'Basic ' + Buffer.from(`arduino:${password}`).toString('base64')) return reply(401, 'Unauthorized');
        need = Number(len?.slice(16));
        if (need > maxSize) return reply(413, 'Payload Too Large');
        d = buf.subarray(i + 4);
      }
      got.push(d);
      body += d.length;
      if (body >= need) reply(200, 'OK');
    });
  });
  return new Promise<{ port: number; close: () => void; data: () => Buffer }>((r) =>
    srv.listen(0, '127.0.0.1', () => r({ port: (srv.address() as net.AddressInfo).port, close: () => srv.close(), data: () => Buffer.concat(got) })),
  );
}

test('HTTP-OTA: Upload mit richtigem Passwort', async () => {
  const dev = await fakeDevice('geheim');
  const data = Buffer.alloc(50000, 7);
  let last = 0;
  await httpOta({ host: '127.0.0.1', port: dev.port, password: 'geheim', data, onProgress: (s) => (last = s) });
  assert.equal(dev.data().length, data.length);
  assert.equal(last, data.length);
  dev.close();
});

test('HTTP-OTA: falsches Passwort → verständliche Meldung', async () => {
  const dev = await fakeDevice('geheim');
  await assert.rejects(httpOta({ host: '127.0.0.1', port: dev.port, password: 'falsch', data: Buffer.alloc(1000) }), /Passwort falsch/);
  dev.close();
});

test('HTTP-OTA: zu groß → Meldung', async () => {
  const dev = await fakeDevice('pw', 100);
  await assert.rejects(httpOta({ host: '127.0.0.1', port: dev.port, password: 'pw', data: Buffer.alloc(1000) }), /zu groß/);
  dev.close();
});

test('HTTP-OTA: Gerät aus → nicht erreichbar', async () => {
  const dev = await fakeDevice('pw');
  dev.close();
  await assert.rejects(httpOta({ host: '127.0.0.1', port: dev.port, password: 'pw', data: Buffer.alloc(10), connectTimeoutMs: 2000 }), /abgelehnt|nicht erreichbar/);
});

test('Intel-HEX → bin mit Lücken und erweiterter Adresse', () => {
  const rec = (addr: number, type: number, data: number[]) => {
    const b = [data.length, addr >> 8, addr & 0xff, type, ...data];
    const sum = (0x100 - (b.reduce((a, x) => a + x, 0) & 0xff)) & 0xff;
    return ':' + Buffer.from([...b, sum]).toString('hex').toUpperCase();
  };
  const hex = [rec(0, 0, [1, 2, 3, 4]), rec(8, 0, [9]), rec(0, 4, [0, 1]), rec(0, 0, [0xaa]), rec(0, 1, [])].join('\n');
  const bin = hexToBin(hex);
  assert.equal(bin.length, 0x10001);
  assert.deepEqual([...bin.subarray(0, 9)], [1, 2, 3, 4, 0xff, 0xff, 0xff, 0xff, 9]);
  assert.equal(bin[0x10000], 0xaa);
  assert.throws(() => hexToBin(':0100000001FF'), /Prüfsumme/);
});
